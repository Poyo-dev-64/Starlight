use serde::Serialize;
use std::f32::consts::TAU;
use std::ptr;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use windows::Win32::Media::Audio::{
    eConsole, eRender, IAudioCaptureClient, IAudioClient, IMMDeviceEnumerator, MMDeviceEnumerator,
    AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK,
    WAVEFORMATEX,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CLSCTX_ALL, COINIT_MULTITHREADED,
};

#[derive(Clone, Copy, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioLevels {
    pub bass: f32,
    pub mid: f32,
    pub treble: f32,
    pub rms: f32,
    pub beat: f32,
    pub kick: f32,
    pub instrumental: f32,
    pub guitar: f32,
    pub snare: f32,
    pub hihat: f32,
    pub vocal: f32,
    pub drop: f32,
}

struct CoTaskMemGuard(*mut WAVEFORMATEX);
impl Drop for CoTaskMemGuard {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { CoTaskMemFree(Some(self.0.cast())) };
        }
    }
}

pub fn start_wasapi_thread(app: AppHandle) {
    std::thread::spawn(move || {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }

        loop {
            match run_capture_loop(&app) {
                Ok(()) => break,
                Err(err) => {
                    eprintln!("[starlight] wasapi loopback reconnecting: {err:?}");
                    std::thread::sleep(Duration::from_millis(1000));
                }
            }
        }
    });
}

struct AudioNormalizer {
    rms_env: f32,
    gain: f32,
}

impl Default for AudioNormalizer {
    fn default() -> Self {
        Self {
            rms_env: 0.08,
            gain: 1.0,
        }
    }
}

impl AudioNormalizer {
    const TARGET_RMS: f32 = 0.16;
    const NOISE_GATE: f32 = 0.0025;
    const MIN_GAIN: f32 = 0.45;
    const MAX_GAIN: f32 = 6.0;

    #[inline(always)]
    fn normalize_sample(&self, s: f32) -> f32 {
        let x = s * self.gain;
        x / (1.0 + 0.18 * x.abs())
    }

    fn update_block(&mut self, raw_sq_sum: f32, frames: usize) {
        if frames == 0 {
            self.reset_on_silence();
            return;
        }
        let block_rms = (raw_sq_sum / (frames as f32)).sqrt();
        if block_rms > Self::NOISE_GATE {
            let env_alpha = if block_rms > self.rms_env { 0.18 } else { 0.035 };
            self.rms_env = self.rms_env * (1.0 - env_alpha) + block_rms * env_alpha;
            let desired =
                (Self::TARGET_RMS / self.rms_env.max(0.004)).clamp(Self::MIN_GAIN, Self::MAX_GAIN);
            let gain_alpha = if desired < self.gain { 0.28 } else { 0.045 };
            self.gain = self.gain * (1.0 - gain_alpha) + desired * gain_alpha;
        } else {
            self.gain = self.gain * 0.96 + 0.04;
        }
    }

    fn reset_on_silence(&mut self) {
        self.rms_env = self.rms_env * 0.96 + 0.08 * 0.04;
        self.gain = self.gain * 0.96 + 0.04;
    }
}

const FFT_SIZE: usize = 1024;
const HOP_SIZE: usize = 256;
const BINS: usize = FFT_SIZE / 2 + 1;
const HPSS_FRAMES: usize = 9;
// Parseval scale for Hann-windowed real FFT: N * sqrt(mean(hann^2) / 2) = N * sqrt(0.375 / 2)
const INV_PARSEVAL: f32 = 1.0 / ((FFT_SIZE as f32) * 0.4330127);

#[inline]
fn hz_to_bin(hz: f32, sample_rate: f32) -> usize {
    let b = ((hz * (FFT_SIZE as f32)) / sample_rate.max(8000.0)).round() as isize;
    b.clamp(1, (BINS - 1) as isize) as usize
}

#[inline]
fn median_slice(vals: &mut [f32; HPSS_FRAMES], len: usize) -> f32 {
    if len <= 1 {
        return vals[0];
    }
    for i in 1..len {
        let key = vals[i];
        let mut j = i;
        while j > 0 && vals[j - 1] > key {
            vals[j] = vals[j - 1];
            j -= 1;
        }
        vals[j] = key;
    }
    vals[len / 2]
}

#[inline]
fn band_rms_energy(mag: &[f32], lo: usize, hi: usize) -> f32 {
    let hi_clamped = hi.min(BINS - 1);
    if lo > hi_clamped {
        return 0.0;
    }
    let mut sum = 0.0f32;
    for &m in &mag[lo..=hi_clamped] {
        sum += m * m;
    }
    sum.sqrt()
}

/// Spectral Flatness Measure (Wiener entropy): 0 = pure harmonic/tonal peaks, 1 = flat broadband noise.
#[inline]
fn band_sfm(mag: &[f32], lo: usize, hi: usize) -> f32 {
    let hi_clamped = hi.min(BINS - 1);
    if lo > hi_clamped {
        return 0.0;
    }
    let count = (hi_clamped - lo + 1) as f32;
    let mut log_sum = 0.0f32;
    let mut arith_sum = 0.0f32;
    const EPS: f32 = 1e-10;
    for &m in &mag[lo..=hi_clamped] {
        let p = m * m + EPS;
        log_sum += p.ln();
        arith_sum += p;
    }
    let arith_mean = arith_sum / count;
    if arith_mean <= EPS * 4.0 {
        return 0.0;
    }
    let geom_mean = (log_sum / count).exp();
    (geom_mean / arith_mean).clamp(0.0, 1.0)
}

/// SuperFlux positive onset energy (compares against local frequency neighborhood of previous frame).
#[inline]
fn band_superflux(curr: &[f32], prev: &[f32], lo: usize, hi: usize) -> f32 {
    let hi_clamped = hi.min(BINS - 1);
    if lo > hi_clamped {
        return 0.0;
    }
    let mut sum_sq = 0.0f32;
    for k in lo..=hi_clamped {
        let p_mid = prev[k];
        let p_lo = if k > 0 { prev[k - 1] } else { p_mid };
        let p_hi = if k + 1 < BINS { prev[k + 1] } else { p_mid };
        let local_max = p_mid.max(p_lo).max(p_hi);
        let diff = (curr[k] - local_max).max(0.0);
        sum_sq += diff * diff;
    }
    sum_sq.sqrt()
}

fn fft_in_place(re: &mut [f32], im: &mut [f32], tw_cos: &[f32], tw_sin: &[f32]) {
    let n = FFT_SIZE;
    let mut j = 0usize;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j ^= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }

    let mut half = 1usize;
    let mut step = n >> 1;
    while half < n {
        let size = half << 1;
        let mut i = 0usize;
        while i < n {
            for k in 0..half {
                let tw_idx = k * step;
                let wr = tw_cos[tw_idx];
                let wi = tw_sin[tw_idx];
                let a = i + k;
                let b = a + half;
                let tr = re[b] * wr - im[b] * wi;
                let ti = re[b] * wi + im[b] * wr;
                re[b] = re[a] - tr;
                im[b] = im[a] - ti;
                re[a] += tr;
                im[a] += ti;
            }
            i += size;
        }
        half = size;
        step >>= 1;
    }
}

struct SpectralAnalyzer {
    sample_rate: f32,
    hann: Vec<f32>,
    tw_cos: Vec<f32>,
    tw_sin: Vec<f32>,
    ring_l: Vec<f32>,
    ring_r: Vec<f32>,
    write_pos: usize,
    hop_counter: usize,
    samples_processed: u64,
    frames_seen: usize,

    // Reusable FFT & HPSS buffers (heap-backed to keep stack minimal)
    re_l: Vec<f32>,
    im_l: Vec<f32>,
    re_r: Vec<f32>,
    im_r: Vec<f32>,
    mag_mid: Vec<f32>,
    mag_side: Vec<f32>,
    mag_tot: Vec<f32>,
    center_mask: Vec<f32>,
    side_mask: Vec<f32>,
    harm: Vec<f32>,
    perc: Vec<f32>,
    prev_perc: Vec<f32>,
    hist: Vec<Vec<f32>>,
    hist_idx: usize,

    // Smoothed outputs & adaptive transient states
    sm_bass: f32,
    sm_mid: f32,
    sm_treble: f32,
    sm_rms: f32,
    sm_kick: f32,
    sm_inst: f32,
    sm_guitar: f32,
    sm_snare: f32,
    sm_hihat: f32,
    sm_vocal: f32,
    sm_drop: f32,

    bass_avg: f32,
    kick_avg: f32,
    snare_avg: f32,
    hihat_avg: f32,
    drop_baseline: f32,

    beat_env: f32,
    kick_env: f32,
    snare_env: f32,
    hihat_env: f32,
    drop_env: f32,

    last_kick_sec: f64,
    last_snare_sec: f64,
    last_hihat_sec: f64,
    last_drop_sec: f64,
}

impl SpectralAnalyzer {
    fn new(sample_rate: f32) -> Self {
        let mut hann = Vec::with_capacity(FFT_SIZE);
        for i in 0..FFT_SIZE {
            hann.push(0.5 * (1.0 - (TAU * (i as f32) / (FFT_SIZE as f32)).cos()));
        }
        let half = FFT_SIZE / 2;
        let mut tw_cos = Vec::with_capacity(half);
        let mut tw_sin = Vec::with_capacity(half);
        for k in 0..half {
            let ang = -TAU * (k as f32) / (FFT_SIZE as f32);
            tw_cos.push(ang.cos());
            tw_sin.push(ang.sin());
        }

        Self {
            sample_rate: sample_rate.max(8000.0),
            hann,
            tw_cos,
            tw_sin,
            ring_l: vec![0.0; FFT_SIZE],
            ring_r: vec![0.0; FFT_SIZE],
            write_pos: 0,
            hop_counter: 0,
            samples_processed: 0,
            frames_seen: 0,

            re_l: vec![0.0; FFT_SIZE],
            im_l: vec![0.0; FFT_SIZE],
            re_r: vec![0.0; FFT_SIZE],
            im_r: vec![0.0; FFT_SIZE],
            mag_mid: vec![0.0; BINS],
            mag_side: vec![0.0; BINS],
            mag_tot: vec![0.0; BINS],
            center_mask: vec![0.0; BINS],
            side_mask: vec![0.0; BINS],
            harm: vec![0.0; BINS],
            perc: vec![0.0; BINS],
            prev_perc: vec![0.0; BINS],
            hist: vec![vec![0.0; BINS]; HPSS_FRAMES],
            hist_idx: 0,

            sm_bass: 0.0,
            sm_mid: 0.0,
            sm_treble: 0.0,
            sm_rms: 0.0,
            sm_kick: 0.0,
            sm_inst: 0.0,
            sm_guitar: 0.0,
            sm_snare: 0.0,
            sm_hihat: 0.0,
            sm_vocal: 0.0,
            sm_drop: 0.0,

            bass_avg: 0.04,
            kick_avg: 0.03,
            snare_avg: 0.03,
            hihat_avg: 0.02,
            drop_baseline: 0.08,

            beat_env: 0.0,
            kick_env: 0.0,
            snare_env: 0.0,
            hihat_env: 0.0,
            drop_env: 0.0,

            last_kick_sec: -10.0,
            last_snare_sec: -10.0,
            last_hihat_sec: -10.0,
            last_drop_sec: -10.0,
        }
    }

    #[inline(always)]
    fn push_stereo(&mut self, l: f32, r: f32) {
        self.ring_l[self.write_pos] = l;
        self.ring_r[self.write_pos] = r;
        self.write_pos = (self.write_pos + 1) & (FFT_SIZE - 1);
        self.samples_processed += 1;
        self.hop_counter += 1;
        if self.hop_counter >= HOP_SIZE {
            self.hop_counter = 0;
            self.process_frame();
        }
    }

    fn process_frame(&mut self) {
        // 1. Copy windowed stereo ring buffer into FFT buffers
        for i in 0..FFT_SIZE {
            let idx = (self.write_pos + i) & (FFT_SIZE - 1);
            let w = self.hann[i];
            self.re_l[i] = self.ring_l[idx] * w;
            self.im_l[i] = 0.0;
            self.re_r[i] = self.ring_r[idx] * w;
            self.im_r[i] = 0.0;
        }

        fft_in_place(&mut self.re_l, &mut self.im_l, &self.tw_cos, &self.tw_sin);
        fft_in_place(&mut self.re_r, &mut self.im_r, &self.tw_cos, &self.tw_sin);

        // 2. Per-bin stereo Mid/Side magnitudes & Center/Side Coherence masks
        for k in 0..BINS {
            let rl = self.re_l[k];
            let il = self.im_l[k];
            let rr = self.re_r[k];
            let ir = self.im_r[k];

            let mid_re = 0.5 * (rl + rr);
            let mid_im = 0.5 * (il + ir);
            let side_re = 0.5 * (rl - rr);
            let side_im = 0.5 * (il - ir);

            let mag_l = (rl * rl + il * il).sqrt() * INV_PARSEVAL;
            let mag_r = (rr * rr + ir * ir).sqrt() * INV_PARSEVAL;
            let m_mid = (mid_re * mid_re + mid_im * mid_im).sqrt() * INV_PARSEVAL;
            let m_side = (side_re * side_re + side_im * side_im).sqrt() * INV_PARSEVAL;

            self.mag_mid[k] = m_mid;
            self.mag_side[k] = m_side;
            let m_tot = 0.5 * (mag_l + mag_r);
            self.mag_tot[k] = m_tot;
            self.hist[self.hist_idx][k] = m_tot;

            // Squared center-coherence ratio strongly suppresses panned instruments from center vocals
            let c = ((m_mid - m_side) / (m_mid + m_side + 1e-6)).clamp(0.0, 1.0);
            let cm = c * c;
            self.center_mask[k] = cm;
            self.side_mask[k] = 1.0 - cm;
        }

        self.frames_seen += 1;
        let hist_len = self.frames_seen.min(HPSS_FRAMES);
        self.hist_idx = (self.hist_idx + 1) % HPSS_FRAMES;

        // 3. Causal Real-Time HPSS (Fitzgerald 2010): horizontal time median vs vertical freq median
        let mut scratch = [0.0f32; HPSS_FRAMES];
        for k in 0..BINS {
            for h_i in 0..hist_len {
                scratch[h_i] = self.hist[h_i][k];
            }
            let h_med = median_slice(&mut scratch, hist_len);

            let v_half = if k < 4 { 2 } else { 4 };
            let v_lo = k.saturating_sub(v_half);
            let v_hi = (k + v_half).min(BINS - 1);
            let mut v_len = 0usize;
            for fk in v_lo..=v_hi {
                scratch[v_len] = self.mag_tot[fk];
                v_len += 1;
            }
            let p_med = median_slice(&mut scratch, v_len);

            let h2 = h_med * h_med;
            let p2 = p_med * p_med;
            let denom = h2 + p2 + 1e-10;
            let m_h = h2 / denom;
            let m_p = p2 / denom;
            let tot = self.mag_tot[k];
            self.harm[k] = tot * m_h;
            self.perc[k] = tot * m_p;
        }

        // 4. MIR Band Separation + Spectral Flatness (SFM) + SuperFlux
        let sr = self.sample_rate;
        let b_35 = hz_to_bin(35.0, sr);
        let b_40 = hz_to_bin(40.0, sr);
        let b_125 = hz_to_bin(125.0, sr);
        let b_180 = hz_to_bin(180.0, sr);
        let b_260 = hz_to_bin(260.0, sr);
        let b_480 = hz_to_bin(480.0, sr);
        let b_1500 = hz_to_bin(1500.0, sr);
        let b_1800 = hz_to_bin(1800.0, sr);
        let b_2200 = hz_to_bin(2200.0, sr);
        let b_3400 = hz_to_bin(3400.0, sr);
        let b_3600 = hz_to_bin(3600.0, sr);
        let b_5500 = hz_to_bin(5500.0, sr);
        let b_6000 = hz_to_bin(6000.0, sr);
        let b_14000 = hz_to_bin(14000.0, sr);
        let b_16000 = hz_to_bin(16000.0, sr);

        let raw_bass = (band_rms_energy(&self.mag_tot, b_35, b_180) * 3.4).min(1.2);
        let raw_mid = (band_rms_energy(&self.mag_tot, b_180, b_2200) * 3.8).min(1.2);
        let raw_treble = (band_rms_energy(&self.mag_tot, b_2200, b_14000) * 4.4).min(1.2);
        let raw_rms = (band_rms_energy(&self.mag_tot, 1, BINS - 1) * 3.0).min(1.2);

        // Kick & Snare shared percussive features
        let kick_perc_e = band_rms_energy(&self.perc, b_40, b_125);
        let kick_flux = band_superflux(&self.perc, &self.prev_perc, b_40, b_125);
        let kick_sfm = band_sfm(&self.mag_tot, b_40, b_180);
        let kick_tonality = (1.0 - 0.55 * kick_sfm).clamp(0.35, 1.0);

        let snare_body_e = band_rms_energy(&self.perc, b_180, b_480);
        let snare_crack_e = band_rms_energy(&self.perc, b_1800, b_5500);
        let snare_crack_flux = band_superflux(&self.perc, &self.prev_perc, b_1800, b_5500);
        let snare_sfm = band_sfm(&self.mag_tot, b_1500, b_6000);

        let is_snare_spill = snare_crack_e > kick_perc_e * 1.15 && snare_sfm > 0.22;
        let raw_kick_sig = if is_snare_spill {
            0.0
        } else {
            (kick_perc_e * 3.2 + kick_flux * 4.2) * kick_tonality
        };

        let wire_noise_weight = ((snare_sfm - 0.08) * 2.8).clamp(0.0, 1.0);
        let kick_dominates = kick_perc_e > snare_crack_e * 2.8 && snare_sfm < 0.25;
        let raw_snare_sig = if kick_dominates {
            0.0
        } else {
            ((snare_crack_e * 3.6 + snare_crack_flux * 4.6) * wire_noise_weight
                + snare_body_e * 1.4 * wire_noise_weight)
                .min(1.2)
        };

        // Hi-Hat: percussive >6 kHz weighted by high spectral flatness (rejects tonal high harmonics)
        let hihat_perc_e = band_rms_energy(&self.perc, b_6000, b_16000);
        let hihat_flux = band_superflux(&self.perc, &self.prev_perc, b_6000, b_16000);
        let hihat_sfm = band_sfm(&self.mag_tot, b_6000, b_16000);
        let hihat_noise_weight = ((hihat_sfm - 0.10) * 2.4).clamp(0.0, 1.0);
        let raw_hihat_sig = ((hihat_perc_e * 4.2 + hihat_flux * 4.8) * hihat_noise_weight).min(1.2);

        // Vocal: strictly harmonic * center-coherent spectrum (260-3400 Hz), rejecting percussive drums & broadband noise
        let mut vocal_sq = 0.0f32;
        for k in b_260..=b_3400.min(BINS - 1) {
            let v_bin = self.harm[k] * self.center_mask[k];
            vocal_sq += v_bin * v_bin;
        }
        let vocal_sfm = band_sfm(&self.harm, b_260, b_3400);
        let vocal_tonality = (1.0 - 0.85 * vocal_sfm).clamp(0.15, 1.0);
        let raw_vocal = (vocal_sq.sqrt() * 3.8 * vocal_tonality).min(1.2);

        // Guitar: strictly harmonic * stereo-wide spectrum (180-3600 Hz), rejecting centered vocals & percussive drums
        let mut guitar_sq = 0.0f32;
        for k in b_180..=b_3600.min(BINS - 1) {
            let g_bin = self.harm[k] * self.side_mask[k];
            guitar_sq += g_bin * g_bin;
        }
        let guitar_sfm = band_sfm(&self.harm, b_180, b_3600);
        let guitar_tonality = (1.0 - 0.80 * guitar_sfm).clamp(0.15, 1.0);
        let raw_guitar = (guitar_sq.sqrt() * 4.0 * guitar_tonality).min(1.2);

        let raw_inst = (raw_guitar * 0.68 + raw_kick_sig * 0.36 + raw_hihat_sig * 0.24).min(1.2);

        self.prev_perc.copy_from_slice(&self.perc);

        // 5. Sample-clock deterministic envelope followers & transient detectors
        let now_sec = (self.samples_processed as f64) / (self.sample_rate as f64);

        self.sm_bass = self.sm_bass * 0.56 + raw_bass * 0.44;
        self.sm_mid = self.sm_mid * 0.58 + raw_mid * 0.42;
        self.sm_treble = self.sm_treble * 0.55 + raw_treble * 0.45;
        self.sm_rms = self.sm_rms * 0.60 + raw_rms * 0.40;
        self.sm_vocal = self.sm_vocal * 0.58 + raw_vocal * 0.42;
        self.sm_guitar = if raw_guitar > self.sm_guitar {
            self.sm_guitar * 0.45 + raw_guitar * 0.55
        } else {
            self.sm_guitar * 0.72 + raw_guitar * 0.28
        };
        self.sm_inst = if raw_inst > self.sm_inst {
            self.sm_inst * 0.45 + raw_inst * 0.55
        } else {
            self.sm_inst * 0.72 + raw_inst * 0.28
        };

        self.bass_avg = self.bass_avg * 0.94 + raw_bass * 0.06;
        if raw_bass > self.bass_avg * 1.40 && raw_bass > 0.14 {
            self.beat_env = 1.0;
        } else {
            self.beat_env *= 0.82;
        }

        // Kick onset (130 ms refractory)
        self.kick_avg = self.kick_avg * 0.93 + raw_kick_sig * 0.07;
        if (now_sec - self.last_kick_sec) >= 0.130
            && raw_kick_sig > 0.16
            && (raw_kick_sig > self.kick_avg * 1.38 || kick_flux > 0.055)
        {
            self.kick_env = (raw_kick_sig * 1.15).clamp(0.25, 1.0);
            self.last_kick_sec = now_sec;
        } else {
            self.kick_env *= 0.76;
        }
        self.sm_kick = if self.kick_env > self.sm_kick {
            self.kick_env
        } else {
            (self.sm_kick * 0.78 + self.kick_env * 0.22).max(raw_kick_sig * 0.35)
        };

        // Snare onset (110 ms refractory)
        self.snare_avg = self.snare_avg * 0.92 + raw_snare_sig * 0.08;
        if (now_sec - self.last_snare_sec) >= 0.110
            && raw_snare_sig > 0.12
            && (raw_snare_sig > self.snare_avg * 1.35 || snare_crack_flux > 0.045)
        {
            self.snare_env = (raw_snare_sig * 1.2).clamp(0.55, 1.0);
            self.last_snare_sec = now_sec;
        } else {
            self.snare_env *= 0.75;
        }
        self.sm_snare = if self.snare_env > self.sm_snare {
            self.snare_env
        } else {
            (self.sm_snare * 0.74 + self.snare_env * 0.26).max(raw_snare_sig * 0.45)
        };

        // Hi-Hat onset + short metallic shimmer (55 ms refractory)
        self.hihat_avg = self.hihat_avg * 0.91 + raw_hihat_sig * 0.09;
        if (now_sec - self.last_hihat_sec) >= 0.055
            && raw_hihat_sig > 0.09
            && (raw_hihat_sig > self.hihat_avg * 1.32 || hihat_flux > 0.035)
        {
            self.hihat_env = (raw_hihat_sig * 1.25).clamp(0.50, 1.0);
            self.last_hihat_sec = now_sec;
        } else {
            self.hihat_env *= 0.70;
        }
        self.sm_hihat = (self.hihat_env * 0.65 + raw_hihat_sig * 0.60).clamp(0.0, 1.0);

        // Beat-drop detector (420 ms refractory)
        let drop_energy = raw_bass * 0.55 + raw_rms * 0.45;
        self.drop_baseline = self.drop_baseline * 0.986 + drop_energy * 0.014;
        if (now_sec - self.last_drop_sec) >= 0.420
            && raw_bass > 0.18
            && drop_energy > 0.28
            && drop_energy > self.drop_baseline * 1.42
        {
            self.drop_env = 1.0;
            self.last_drop_sec = now_sec;
        } else {
            self.drop_env *= 0.85;
        }
        self.sm_drop = if self.drop_env > self.sm_drop {
            self.drop_env
        } else {
            self.sm_drop * 0.82 + self.drop_env * 0.18
        };
    }

    fn decay_on_silence(&mut self) {
        self.sm_bass *= 0.84;
        self.sm_mid *= 0.84;
        self.sm_treble *= 0.84;
        self.sm_rms *= 0.84;
        self.sm_inst *= 0.80;
        self.sm_kick *= 0.74;
        self.sm_guitar *= 0.80;
        self.sm_snare *= 0.74;
        self.sm_hihat *= 0.72;
        self.sm_vocal *= 0.82;
        self.sm_drop *= 0.78;
        self.beat_env *= 0.78;
        self.kick_env *= 0.70;
        self.snare_env *= 0.70;
        self.hihat_env *= 0.66;
        self.drop_env *= 0.78;
    }

    fn is_silent(&self) -> bool {
        self.sm_rms < 0.004
            && self.beat_env < 0.01
            && self.kick_env < 0.01
            && self.sm_hihat < 0.01
            && self.sm_snare < 0.01
    }

    fn levels(&self) -> AudioLevels {
        if self.is_silent() {
            AudioLevels::default()
        } else {
            AudioLevels {
                bass: self.sm_bass.clamp(0.0, 1.0),
                mid: self.sm_mid.clamp(0.0, 1.0),
                treble: self.sm_treble.clamp(0.0, 1.0),
                rms: self.sm_rms.clamp(0.0, 1.0),
                beat: self.beat_env.clamp(0.0, 1.0),
                kick: self.sm_kick.clamp(0.0, 1.0),
                instrumental: self.sm_inst.clamp(0.0, 1.0),
                guitar: self.sm_guitar.clamp(0.0, 1.0),
                snare: self.sm_snare.clamp(0.0, 1.0),
                hihat: self.sm_hihat.clamp(0.0, 1.0),
                vocal: self.sm_vocal.clamp(0.0, 1.0),
                drop: self.sm_drop.clamp(0.0, 1.0),
            }
        }
    }
}

fn run_capture_loop(app: &AppHandle) -> windows::core::Result<()> {
    unsafe {
        let enumerator: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        let device = enumerator.GetDefaultAudioEndpoint(eRender, eConsole)?;
        let audio_client: IAudioClient = device.Activate(CLSCTX_ALL, None)?;

        let mix_ptr = audio_client.GetMixFormat()?;
        let _guard = CoTaskMemGuard(mix_ptr);
        let fmt = ptr::read_unaligned(mix_ptr);

        let channels = (fmt.nChannels as usize).max(1);
        let inv_channels = 1.0f32 / (channels as f32);
        let sample_rate = (fmt.nSamplesPerSec as f32).max(8000.0);
        let bits = fmt.wBitsPerSample;

        // Detect IEEE float (tag 3 or WAVE_FORMAT_EXTENSIBLE 0xFFFE with SubFormat Data1 == 3)
        let is_float = if fmt.wFormatTag == 3 {
            true
        } else if fmt.wFormatTag == 0xFFFE && fmt.cbSize >= 22 {
            let subformat_tag = ptr::read_unaligned((mix_ptr as *const u8).add(24) as *const u32);
            subformat_tag == 3
        } else {
            false
        };

        audio_client.Initialize(
            AUDCLNT_SHAREMODE_SHARED,
            AUDCLNT_STREAMFLAGS_LOOPBACK,
            10_000_000,
            0,
            mix_ptr,
            None,
        )?;

        let capture: IAudioCaptureClient = audio_client.GetService()?;
        audio_client.Start()?;
        eprintln!(
            "[starlight] wasapi loopback started ({} Hz, {} ch, {}-bit {}, STFT+HPSS+SFM)",
            sample_rate as u32,
            channels,
            bits,
            if is_float { "float" } else { "pcm" }
        );

        const INV_PCM16: f32 = 1.0 / 32768.0;
        let mut normalizer = AudioNormalizer::default();
        let mut analyzer = Box::new(SpectralAnalyzer::new(sample_rate));
        let mut last_emit = Instant::now();
        let mut was_silent = false;
        let mut silent_polls: u32 = 0;

        loop {
            let sleep_ms = if silent_polls >= 36 { 55 } else { 16 };
            std::thread::sleep(Duration::from_millis(sleep_ms));

            let mut raw_sq_sum = 0.0f32;
            let mut total_frames = 0usize;

            loop {
                let packet_frames = capture.GetNextPacketSize()?;
                if packet_frames == 0 {
                    break;
                }

                let mut data_ptr: *mut u8 = ptr::null_mut();
                let mut num_frames: u32 = 0;
                let mut flags: u32 = 0;
                capture.GetBuffer(&mut data_ptr, &mut num_frames, &mut flags, None, None)?;

                let frames = num_frames as usize;
                let silent =
                    (flags & (AUDCLNT_BUFFERFLAGS_SILENT.0 as u32)) != 0 || data_ptr.is_null();

                if !silent && frames > 0 {
                    if is_float && bits == 32 {
                        let samples = std::slice::from_raw_parts(
                            data_ptr as *const f32,
                            frames * channels,
                        );
                        if channels == 2 {
                            let mut idx = 0;
                            let end = samples.len() & !1;
                            while idx < end {
                                let l = samples[idx];
                                let r = samples[idx + 1];
                                let raw_mono = (l + r) * 0.5;
                                raw_sq_sum += raw_mono * raw_mono;
                                analyzer.push_stereo(
                                    normalizer.normalize_sample(l),
                                    normalizer.normalize_sample(r),
                                );
                                idx += 2;
                            }
                        } else if channels == 1 {
                            for &s in &samples[..frames] {
                                raw_sq_sum += s * s;
                                let ns = normalizer.normalize_sample(s);
                                analyzer.push_stereo(ns, ns);
                            }
                        } else {
                            for frame in samples.chunks_exact(channels) {
                                let mut sum = 0.0f32;
                                for &s in frame {
                                    sum += s;
                                }
                                let raw_mono = sum * inv_channels;
                                raw_sq_sum += raw_mono * raw_mono;
                                analyzer.push_stereo(
                                    normalizer.normalize_sample(frame[0]),
                                    normalizer.normalize_sample(frame[1]),
                                );
                            }
                        }
                    } else if !is_float && bits == 16 {
                        let samples = std::slice::from_raw_parts(
                            data_ptr as *const i16,
                            frames * channels,
                        );
                        if channels == 2 {
                            let mut idx = 0;
                            let end = samples.len() & !1;
                            while idx < end {
                                let l = (samples[idx] as f32) * INV_PCM16;
                                let r = (samples[idx + 1] as f32) * INV_PCM16;
                                let raw_mono = (l + r) * 0.5;
                                raw_sq_sum += raw_mono * raw_mono;
                                analyzer.push_stereo(
                                    normalizer.normalize_sample(l),
                                    normalizer.normalize_sample(r),
                                );
                                idx += 2;
                            }
                        } else if channels == 1 {
                            for &s in &samples[..frames] {
                                let raw_mono = (s as f32) * INV_PCM16;
                                raw_sq_sum += raw_mono * raw_mono;
                                let ns = normalizer.normalize_sample(raw_mono);
                                analyzer.push_stereo(ns, ns);
                            }
                        } else {
                            let scale = INV_PCM16 * inv_channels;
                            for frame in samples.chunks_exact(channels) {
                                let mut sum = 0.0f32;
                                for &s in frame {
                                    sum += s as f32;
                                }
                                let raw_mono = sum * scale;
                                raw_sq_sum += raw_mono * raw_mono;
                                analyzer.push_stereo(
                                    normalizer.normalize_sample((frame[0] as f32) * INV_PCM16),
                                    normalizer.normalize_sample((frame[1] as f32) * INV_PCM16),
                                );
                            }
                        }
                    }
                    total_frames += frames;
                }

                capture.ReleaseBuffer(num_frames)?;
            }

            if total_frames > 0 {
                normalizer.update_block(raw_sq_sum, total_frames);
                silent_polls = 0;
            } else {
                normalizer.reset_on_silence();
                analyzer.decay_on_silence();
                silent_polls = silent_polls.saturating_add(1);
            }

            let is_silent = analyzer.is_silent();
            if last_emit.elapsed() >= Duration::from_millis(22) && (!is_silent || !was_silent) {
                let _ = app.emit("audio-levels", analyzer.levels());
                last_emit = Instant::now();
                was_silent = is_silent;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn analyze_stream(samples_lr: &[(f32, f32)], sr: f32) -> (AudioLevels, AudioLevels) {
        let mut analyzer = Box::new(SpectralAnalyzer::new(sr));
        let mut peak = AudioLevels::default();
        for (idx, &(l, r)) in samples_lr.iter().enumerate() {
            analyzer.push_stereo(l, r);
            if idx % HOP_SIZE == HOP_SIZE - 1 {
                let lv = analyzer.levels();
                peak.bass = peak.bass.max(lv.bass);
                peak.mid = peak.mid.max(lv.mid);
                peak.treble = peak.treble.max(lv.treble);
                peak.rms = peak.rms.max(lv.rms);
                peak.kick = peak.kick.max(lv.kick);
                peak.snare = peak.snare.max(lv.snare);
                peak.hihat = peak.hihat.max(lv.hihat);
                peak.vocal = peak.vocal.max(lv.vocal);
                peak.guitar = peak.guitar.max(lv.guitar);
                peak.instrumental = peak.instrumental.max(lv.instrumental);
            }
        }
        (analyzer.levels(), peak)
    }

    fn lcg_noise(seed: &mut u32) -> f32 {
        *seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        ((*seed >> 8) as f32 / 8388608.0) - 1.0
    }

    #[test]
    fn kick_isolates_from_snare_and_hihat() {
        let sr = 48_000.0f32;
        let mut samples = vec![(0.0f32, 0.0f32); 2048];
        // Damped 65 Hz kick burst over ~60 ms
        for i in 0..3072 {
            let t = (i as f32) / sr;
            let env = (-t * 28.0).exp();
            let s = 0.48 * env * (TAU * 65.0 * t).sin();
            samples.push((s, s));
        }

        let (_, peak) = analyze_stream(&samples, sr);
        assert!(peak.kick > 0.50, "expected strong kick onset, got {}", peak.kick);
        assert!(peak.snare < 0.12, "expected kick not to trigger snare, got {}", peak.snare);
        assert!(peak.hihat < 0.08, "expected kick not to trigger hihat, got {}", peak.hihat);
    }

    #[test]
    fn snare_burst_isolates_from_vocal_and_kick() {
        let sr = 48_000.0f32;
        let mut samples = vec![(0.0f32, 0.0f32); 2048];
        let mut seed = 0x12345678u32;
        // 220 Hz snare shell + broadband noise burst (band-limited via 1-pole diff to emphasize 2-5 kHz wires)
        let mut lp = 0.0f32;
        let a_hi = 1.0 - (-TAU * 5000.0 / sr).exp();
        let mut hp_lp = 0.0f32;
        let a_lo = 1.0 - (-TAU * 1800.0 / sr).exp();

        for i in 0..3072 {
            let t = (i as f32) / sr;
            let env = (-t * 32.0).exp();
            let n = lcg_noise(&mut seed);
            lp += a_hi * (n - lp);
            hp_lp += a_lo * (lp - hp_lp);
            let wire = lp - hp_lp;
            let body = 0.30 * (TAU * 220.0 * t).sin();
            let s = env * (body + wire * 0.95);
            samples.push((s, s));
        }

        let (_, peak) = analyze_stream(&samples, sr);
        assert!(peak.snare > 0.40, "expected strong snare onset, got {}", peak.snare);
        assert!(peak.kick < 0.15, "expected snare not to trigger kick, got {}", peak.kick);
        assert!(peak.vocal < 0.18, "expected transient noisy snare not to trigger harmonic vocal, got {}", peak.vocal);
    }

    #[test]
    fn hihat_burst_isolates_from_bass_and_vocal() {
        let sr = 48_000.0f32;
        let mut samples = vec![(0.0f32, 0.0f32); 2048];
        let mut seed = 0x9e3779b9u32;
        let mut lp1 = 0.0f32;
        let mut lp2 = 0.0f32;
        let a = 1.0 - (-TAU * 7500.0 / sr).exp();

        for i in 0..2560 {
            let t = (i as f32) / sr;
            let env = (-t * 40.0).exp();
            let n = lcg_noise(&mut seed);
            lp1 += a * (n - lp1);
            let hp1 = n - lp1;
            lp2 += a * (hp1 - lp2);
            let s = env * (hp1 - lp2) * 0.90;
            samples.push((s, s));
        }

        let (_, peak) = analyze_stream(&samples, sr);
        assert!(peak.hihat > 0.45, "expected strong hihat response, got {}", peak.hihat);
        assert!(peak.kick < 0.08, "expected hihat not to trigger kick, got {}", peak.kick);
        assert!(peak.vocal < 0.10, "expected hihat not to trigger vocal, got {}", peak.vocal);
    }

    #[test]
    fn center_harmonic_vocal_isolates_from_guitar_and_drums() {
        let sr = 48_000.0f32;
        // 160 ms sustained centered harmonic vocal formants (380 + 760 + 1140 Hz)
        let n = 8192usize;
        let samples: Vec<(f32, f32)> = (0..n)
            .map(|i| {
                let t = (i as f32) / sr;
                let s = 0.24 * (TAU * 380.0 * t).sin()
                    + 0.18 * (TAU * 760.0 * t).sin()
                    + 0.12 * (TAU * 1140.0 * t).sin();
                (s, s)
            })
            .collect();

        let (end_lv, _) = analyze_stream(&samples, sr);
        assert!(end_lv.vocal > 0.45, "expected strong centered harmonic vocal, got {}", end_lv.vocal);
        assert!(end_lv.guitar < 0.05, "expected centered vocal to leave guitar near zero, got {}", end_lv.guitar);
        assert!(end_lv.snare < 0.10, "expected harmonic vocal not to trigger snare, got {}", end_lv.snare);
        assert!(end_lv.hihat < 0.05, "expected harmonic vocal not to trigger hihat, got {}", end_lv.hihat);
        assert!(end_lv.kick < 0.08, "expected vocal not to trigger kick, got {}", end_lv.kick);
    }

    #[test]
    fn stereo_harmonic_guitar_isolates_from_vocal_and_drums() {
        let sr = 48_000.0f32;
        // 160 ms sustained wide-stereo harmonic guitar riff (330 + 660 + 990 + 1320 Hz, L/R phase offset)
        let n = 8192usize;
        let samples: Vec<(f32, f32)> = (0..n)
            .map(|i| {
                let t = (i as f32) / sr;
                let l = 0.22 * (TAU * 330.0 * t).sin()
                    + 0.16 * (TAU * 660.0 * t).sin()
                    + 0.12 * (TAU * 990.0 * t).sin();
                let r = 0.22 * (TAU * 330.0 * t + 1.8).sin()
                    + 0.16 * (TAU * 660.0 * t + 1.8).sin()
                    + 0.12 * (TAU * 990.0 * t + 1.8).sin();
                (l, r)
            })
            .collect();

        let (end_lv, _) = analyze_stream(&samples, sr);
        assert!(end_lv.guitar > 0.45, "expected strong stereo harmonic guitar, got {}", end_lv.guitar);
        assert!(end_lv.vocal < 0.12, "expected wide-stereo guitar to suppress center vocal, got {}", end_lv.vocal);
        assert!(end_lv.snare < 0.10, "expected harmonic guitar not to trigger snare, got {}", end_lv.snare);
        assert!(end_lv.hihat < 0.05, "expected harmonic guitar not to trigger hihat, got {}", end_lv.hihat);
        assert!(end_lv.kick < 0.08, "expected guitar not to trigger kick, got {}", end_lv.kick);
    }

    #[test]
    fn audio_normalizer_levels_quiet_and_loud_signals_and_gates_silence() {
        let sr = 48_000.0f32;
        let block_len = 768usize;

        let run_blocks = |amp: f32| -> (f32, f32) {
            let mut norm = AudioNormalizer::default();
            let mut last_out_rms = 0.0f32;
            for b in 0..80 {
                let mut raw_sq = 0.0f32;
                let mut out_sq = 0.0f32;
                for i in 0..block_len {
                    let s = amp * (TAU * 100.0 * ((b * block_len + i) as f32) / sr).sin();
                    raw_sq += s * s;
                    let n = norm.normalize_sample(s);
                    out_sq += n * n;
                }
                norm.update_block(raw_sq, block_len);
                last_out_rms = (out_sq / (block_len as f32)).sqrt();
            }
            (last_out_rms, norm.gain)
        };

        let (quiet_rms, quiet_gain) = run_blocks(0.04);
        let (loud_rms, loud_gain) = run_blocks(0.40);
        let (silent_rms, silent_gain) = run_blocks(0.0004);

        assert!(
            quiet_gain > 3.0,
            "expected quiet signal to receive strong gain boost, got {quiet_gain}"
        );
        assert!(
            loud_gain < 0.85,
            "expected loud signal to be attenuated, got {loud_gain}"
        );
        let diff_ratio = (quiet_rms - loud_rms).abs() / loud_rms.max(1e-5);
        assert!(
            diff_ratio < 0.25,
            "expected quiet ({quiet_rms}) and loud ({loud_rms}) normalized RMS within 25% (diff {diff_ratio})"
        );
        assert!(
            silent_gain <= 1.05,
            "expected noise gate to avoid boosting silence, got {silent_gain}"
        );
        assert!(
            silent_rms < 0.002,
            "expected near-zero normalized output for silence, got {silent_rms}"
        );
    }
}
