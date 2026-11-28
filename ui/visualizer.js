import { CONSTELLATIONS } from './constellations.js';
import {
  DEEP_SKY_OBJECTS,
  computeLiveSolarSystem,
  computeOrbitingSatellites,
  computeSpacecraft,
  raDecToVec3,
  resolveConstellationWikiUrl,
  resolveDeepSkyWikiUrl,
  resolveObjectWikiUrl,
  resolveStarWikiUrl,
} from './celestial.js';

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function hashString32(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function easeOutCubic(t) {
  const x = t < 0 ? 0 : t > 1 ? 1 : t;
  const inv = 1 - x;
  return 1 - inv * inv * inv;
}

function easeInOutQuart(t) {
  const x = t < 0 ? 0 : t > 1 ? 1 : t;
  if (x < 0.5) {
    const x2 = x * x;
    return 8 * x2 * x2;
  }
  const u = -2 * x + 2;
  const u2 = u * u;
  return 1 - (u2 * u2) * 0.5;
}

function expSmoothing(dt, rate) {
  return 1 - Math.exp(-dt * rate);
}

function normalize3(x, y, z) {
  const len = Math.sqrt(x * x + y * y + z * z) || 1;
  return [x / len, y / len, z / len];
}

function cross3(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function dot3(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function slerpVec3(a, b, t) {
  const d = clamp(dot3(a, b), -1, 1);
  if (d > 0.9995) {
    return normalize3(
      a[0] + (b[0] - a[0]) * t,
      a[1] + (b[1] - a[1]) * t,
      a[2] + (b[2] - a[2]) * t
    );
  }
  const theta = Math.acos(d);
  const sinT = Math.sin(theta) || 1;
  const w1 = Math.sin((1 - t) * theta) / sinT;
  const w2 = Math.sin(t * theta) / sinT;
  return normalize3(
    a[0] * w1 + b[0] * w2,
    a[1] * w1 + b[1] * w2,
    a[2] * w1 + b[2] * w2
  );
}

// Quaternion utilities: [x, y, z, w]
function quatNormalize(q) {
  const len = Math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]) || 1;
  return [q[0] / len, q[1] / len, q[2] / len, q[3] / len];
}

function quatMul(a, b) {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

function quatMulInto(out, a, b) {
  const ax = a[0], ay = a[1], az = a[2], aw = a[3];
  const bx = b[0], by = b[1], bz = b[2], bw = b[3];
  out[0] = aw * bx + ax * bw + ay * bz - az * by;
  out[1] = aw * by - ax * bz + ay * bw + az * bx;
  out[2] = aw * bz + ax * by - ay * bx + az * bw;
  out[3] = aw * bw - ax * bx - ay * by - az * bz;
  return out;
}

function quatFromAxisAngle(axis, angle) {
  const half = angle * 0.5;
  const s = Math.sin(half);
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(half)];
}

/**
 * Builds a camera quaternion that maps world basis `(U, V, C)` -> screen `(X, Y, Z)`.
 */
function quatFromWorldToScreenRows(U, V, C) {
  const m00 = U[0], m01 = U[1], m02 = U[2];
  const m10 = V[0], m11 = V[1], m12 = V[2];
  const m20 = C[0], m21 = C[1], m22 = C[2];
  const trace = m00 + m11 + m22;
  let x, y, z, w;

  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1.0);
    w = 0.25 / s;
    x = (m21 - m12) * s;
    y = (m02 - m20) * s;
    z = (m10 - m01) * s;
  } else if (m00 > m11 && m00 > m22) {
    const s = 2.0 * Math.sqrt(1.0 + m00 - m11 - m22);
    w = (m21 - m12) / s;
    x = 0.25 * s;
    y = (m01 + m10) / s;
    z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = 2.0 * Math.sqrt(1.0 + m11 - m00 - m22);
    w = (m02 - m20) / s;
    x = (m01 + m10) / s;
    y = 0.25 * s;
    z = (m12 + m21) / s;
  } else {
    const s = 2.0 * Math.sqrt(1.0 + m22 - m00 - m11);
    w = (m10 - m01) / s;
    x = (m02 + m20) / s;
    y = (m12 + m21) / s;
    z = 0.25 * s;
  }
  return quatNormalize([x, y, z, w]);
}

function quatSlerp(a, b, t) {
  let bx = b[0], by = b[1], bz = b[2], bw = b[3];
  let dot = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
  if (dot < 0) {
    dot = -dot;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }
  if (dot > 0.9995) {
    return quatNormalize([
      a[0] + (bx - a[0]) * t,
      a[1] + (by - a[1]) * t,
      a[2] + (bz - a[2]) * t,
      a[3] + (bw - a[3]) * t,
    ]);
  }
  const theta0 = Math.acos(clamp(dot, -1, 1));
  const theta = theta0 * t;
  const sinTheta = Math.sin(theta);
  const sinTheta0 = Math.sin(theta0);
  const s0 = Math.cos(theta) - (dot * sinTheta) / sinTheta0;
  const s1 = sinTheta / sinTheta0;
  return quatNormalize([
    s0 * a[0] + s1 * bx,
    s0 * a[1] + s1 * by,
    s0 * a[2] + s1 * bz,
    s0 * a[3] + s1 * bw,
  ]);
}

function rotateVecByQuat(v, q) {
  const vx = v[0], vy = v[1], vz = v[2];
  const qx = q[0], qy = q[1], qz = q[2], qw = q[3];
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ];
}

/**
 * Converts unit quaternion `[x, y, z, w]` into a 3x3 row-major rotation matrix `out` (length 9)
 * algebraically identical to `rotateVecByQuat`. Eliminates ~1,400 array allocations per frame.
 */
function quatToMat3(q, out) {
  const x = q[0], y = q[1], z = q[2], w = q[3];
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;

  out[0] = 1 - (yy + zz);
  out[1] = xy - wz;
  out[2] = xz + wy;
  out[3] = xy + wz;
  out[4] = 1 - (xx + zz);
  out[5] = yz - wx;
  out[6] = xz - wy;
  out[7] = yz + wx;
  out[8] = 1 - (xx + yy);
  return out;
}

// Pre-allocated RGBA lookup tables: eliminates string formatting & parseInt in 60-144 FPS loops
const ALPHA_STEPS = 250;
const ALPHA_SUFFIX = new Array(ALPHA_STEPS + 1);
const WHITE_RGBA = new Array(ALPHA_STEPS + 1);
const BLACK_RGBA = new Array(ALPHA_STEPS + 1);

for (let i = 0; i <= ALPHA_STEPS; i++) {
  const a = (i / ALPHA_STEPS).toFixed(3);
  ALPHA_SUFFIX[i] = `${a})`;
  WHITE_RGBA[i] = `rgba(255,255,255,${a})`;
  BLACK_RGBA[i] = `rgba(0,0,0,${a})`;
}

function buildRgbaLut(r, g, b) {
  const lut = new Array(ALPHA_STEPS + 1);
  const prefix = `rgba(${r},${g},${b},`;
  for (let i = 0; i <= ALPHA_STEPS; i++) {
    lut[i] = prefix + ALPHA_SUFFIX[i];
  }
  return lut;
}

function alphaIdx(a) {
  if (a <= 0) return 0;
  if (a >= 1) return ALPHA_STEPS;
  return (a * ALPHA_STEPS + 0.5) | 0;
}

const HEX_PREFIX_MAP = new Map();
function fastHexRgba(hex, alpha) {
  let prefix = HEX_PREFIX_MAP.get(hex);
  if (prefix === undefined) {
    const clean = hex.charCodeAt(0) === 35 ? hex.slice(1) : hex;
    const n = parseInt(clean, 16) || 0xffffff;
    prefix = `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},`;
    HEX_PREFIX_MAP.set(hex, prefix);
  }
  return prefix + ALPHA_SUFFIX[alphaIdx(alpha)];
}

function hexToRgb(hex) {
  if (!hex || typeof hex !== 'string') return [207, 228, 255];
  const clean = hex.charCodeAt(0) === 35 ? hex.slice(1) : hex;
  const n = parseInt(clean, 16);
  if (Number.isNaN(n)) return [207, 228, 255];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex(r, g, b) {
  const cr = clamp(Math.round(r), 0, 255);
  const cg = clamp(Math.round(g), 0, 255);
  const cb = clamp(Math.round(b), 0, 255);
  return `#${((1 << 24) + (cr << 16) + (cg << 8) + cb).toString(16).slice(1)}`;
}

function rgbToHexQuantized(r, g, b) {
  const cr = clamp(Math.round(r / 16) * 16, 0, 255);
  const cg = clamp(Math.round(g / 16) * 16, 0, 255);
  const cb = clamp(Math.round(b / 16) * 16, 0, 255);
  return `#${((1 << 24) + (cr << 16) + (cg << 8) + cb).toString(16).slice(1)}`;
}

function lerpHex(hexA, hexB, t, quantize = false) {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  const r = a[0] + (b[0] - a[0]) * t;
  const g = a[1] + (b[1] - a[1]) * t;
  const bl = a[2] + (b[2] - a[2]) * t;
  return quantize ? rgbToHexQuantized(r, g, bl) : rgbToHex(r, g, bl);
}

function lerpRgbTuple(a, b, t) {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ];
}

function rgbaFromTuple(rgb, alpha) {
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
}

const DEFAULT_PALETTE = ['#f4f7ff', '#cfe4ff', '#fff3d6', '#b9d4ff', '#ffd6a3'];
const BG_ALPHA_MULTS = [0.22, 0.45, 0.70, 0.94];
const BG_BUCKET_COUNT = DEFAULT_PALETTE.length * 4;
const DEFAULT_STAR_HEXES = ['#cfe4ff', '#b9d4ff', '#edf4ff', '#fff3d6', '#ffd6a3', '#ffb98a'];

export const MUSIC_MODES = {
  full: { id: 'full', label: 'Full Mix (Balanced)', accent: null, secondary: null },
  bass: { id: 'bass', label: 'Bass & Sub-Kick Only (Coral Red)', accent: '#ff6b7a', secondary: '#ff9466' },
  guitar: { id: 'guitar', label: 'Guitar Riffs & Leads (Molten Gold)', accent: '#ffbf47', secondary: '#ffe082' },
  snare: { id: 'snare', label: 'Snares & Claps (Electric Violet)', accent: '#c084fc', secondary: '#e879f9' },
  hihat: { id: 'hihat', label: 'Hi-Hats & Cymbals (Glacial Cyan)', accent: '#5eead4', secondary: '#7dd3fc' },
  vocals: { id: 'vocals', label: 'Vocals & Melody (Soft Rose)', accent: '#fda4af', secondary: '#fbcfe8' },
  multiband: { id: 'multiband', label: 'Multi-Band Spectrum (All Instruments)', accent: '#ffbf47', secondary: '#5eead4' },
};

export const COLOR_THEMES = {
  starlight: {
    id: 'starlight',
    label: 'Starlight (Pure Black & Ice Blue)',
    bg: '#000000',
    brand: '#cfe4ff',
    text: '#eef4ff',
    textMuted: '#9aa9c4',
    hudBorder: 'rgba(207, 228, 255, 0.22)',
    hudBorderStrong: 'rgba(207, 228, 255, 0.58)',
    hudHover: 'rgba(207, 228, 255, 0.14)',
    hudActive: 'rgba(207, 228, 255, 0.20)',
    panelBg: 'rgba(10, 15, 24, 0.85)',
    panelSolid: 'rgba(8, 13, 22, 0.93)',
    inputBg: '#070a10',
    wordIdle: 'rgba(220, 234, 255, 0.28)',
    wordGlow: 'rgba(195, 226, 255, 0.72)',
    wordPastGlow: 'rgba(175, 210, 255, 0.30)',
    ambLineRgb: [160, 196, 248],
    heroLineRgb: [170, 206, 255],
    bridgeLineRgb: [180, 214, 255],
    heroGlowRgb: [225, 242, 255],
    starLabelRgb: [180, 210, 255],
    ambLabelHex: '#9dbce8',
    titleFill: 'rgba(175, 202, 240, 0.44)',
    wordStroke: 'rgba(175, 218, 255, 0.26)',
    wordPastFill: 'rgba(214, 232, 255, 0.78)',
    palette: DEFAULT_PALETTE,
    bridgeTints: ['#cfe4ff', '#fff3d6', '#b9d4ff'],
    starMap: null,
    _luts: null,
  },
  nebula: {
    id: 'nebula',
    label: 'Cosmic Nebula (Deep Violet & Orchid)',
    bg: '#04010a',
    brand: '#dfb8ff',
    text: '#f6eeff',
    textMuted: '#b49cc9',
    hudBorder: 'rgba(223, 184, 255, 0.24)',
    hudBorderStrong: 'rgba(223, 184, 255, 0.58)',
    hudHover: 'rgba(223, 184, 255, 0.15)',
    hudActive: 'rgba(223, 184, 255, 0.22)',
    panelBg: 'rgba(16, 9, 26, 0.86)',
    panelSolid: 'rgba(13, 7, 22, 0.93)',
    inputBg: '#0b0612',
    wordIdle: 'rgba(232, 208, 255, 0.28)',
    wordGlow: 'rgba(218, 170, 255, 0.74)',
    wordPastGlow: 'rgba(198, 148, 255, 0.32)',
    ambLineRgb: [188, 146, 246],
    heroLineRgb: [205, 164, 255],
    bridgeLineRgb: [224, 180, 255],
    heroGlowRgb: [244, 220, 255],
    starLabelRgb: [216, 180, 255],
    ambLabelHex: '#bfa0e8',
    titleFill: 'rgba(210, 176, 248, 0.45)',
    wordStroke: 'rgba(214, 162, 255, 0.28)',
    wordPastFill: 'rgba(235, 214, 255, 0.78)',
    palette: ['#ffffff', '#e2bfff', '#ffc8ec', '#c59bff', '#ffe3c8'],
    bridgeTints: ['#e2bfff', '#ffc8ec', '#c59bff'],
    starMap: {
      '#cfe4ff': '#e2bfff',
      '#b9d4ff': '#c59bff',
      '#edf4ff': '#f5e8ff',
      '#fff3d6': '#ffd6f0',
      '#ffd6a3': '#ffc2e2',
      '#ffb98a': '#ffa8d8',
    },
    _luts: null,
  },
  aurora: {
    id: 'aurora',
    label: 'Aurora Borealis (Emerald & Cyan)',
    bg: '#010807',
    brand: '#9ef5d8',
    text: '#ecfff8',
    textMuted: '#8fbdb0',
    hudBorder: 'rgba(158, 245, 216, 0.23)',
    hudBorderStrong: 'rgba(158, 245, 216, 0.56)',
    hudHover: 'rgba(158, 245, 216, 0.14)',
    hudActive: 'rgba(158, 245, 216, 0.20)',
    panelBg: 'rgba(7, 20, 18, 0.86)',
    panelSolid: 'rgba(6, 17, 15, 0.93)',
    inputBg: '#040e0c',
    wordIdle: 'rgba(195, 248, 232, 0.28)',
    wordGlow: 'rgba(138, 245, 212, 0.72)',
    wordPastGlow: 'rgba(120, 228, 198, 0.30)',
    ambLineRgb: [112, 218, 190],
    heroLineRgb: [130, 238, 208],
    bridgeLineRgb: [156, 246, 222],
    heroGlowRgb: [216, 255, 244],
    starLabelRgb: [158, 240, 216],
    ambLabelHex: '#86d6bf',
    titleFill: 'rgba(152, 232, 208, 0.44)',
    wordStroke: 'rgba(130, 242, 208, 0.26)',
    wordPastFill: 'rgba(206, 250, 236, 0.78)',
    palette: ['#ffffff', '#a6f7dc', '#b8f0ff', '#7ce8c8', '#d8ffea'],
    bridgeTints: ['#a6f7dc', '#b8f0ff', '#7ce8c8'],
    starMap: {
      '#cfe4ff': '#a6f7dc',
      '#b9d4ff': '#7ce8c8',
      '#edf4ff': '#e2fff5',
      '#fff3d6': '#c4f5ff',
      '#ffd6a3': '#9ee8ff',
      '#ffb98a': '#88dfd2',
    },
    _luts: null,
  },
  amber: {
    id: 'amber',
    label: 'Solar Amber (Warm Gold & Champagne)',
    bg: '#080400',
    brand: '#ffd89b',
    text: '#fff7eb',
    textMuted: '#c4ad8c',
    hudBorder: 'rgba(255, 216, 155, 0.24)',
    hudBorderStrong: 'rgba(255, 216, 155, 0.58)',
    hudHover: 'rgba(255, 216, 155, 0.14)',
    hudActive: 'rgba(255, 216, 155, 0.20)',
    panelBg: 'rgba(22, 14, 7, 0.86)',
    panelSolid: 'rgba(18, 12, 6, 0.93)',
    inputBg: '#100a04',
    wordIdle: 'rgba(255, 232, 196, 0.28)',
    wordGlow: 'rgba(255, 208, 138, 0.72)',
    wordPastGlow: 'rgba(255, 194, 118, 0.30)',
    ambLineRgb: [232, 182, 116],
    heroLineRgb: [250, 200, 132],
    bridgeLineRgb: [255, 214, 154],
    heroGlowRgb: [255, 242, 216],
    starLabelRgb: [255, 214, 158],
    ambLabelHex: '#dfb47c',
    titleFill: 'rgba(242, 202, 146, 0.44)',
    wordStroke: 'rgba(255, 204, 132, 0.27)',
    wordPastFill: 'rgba(255, 236, 206, 0.78)',
    palette: ['#ffffff', '#ffe0ad', '#fff2d6', '#ffc778', '#ffad75'],
    bridgeTints: ['#ffe0ad', '#fff2d6', '#ffc778'],
    starMap: {
      '#cfe4ff': '#ffe0ad',
      '#b9d4ff': '#ffc778',
      '#edf4ff': '#fff5e4',
      '#fff3d6': '#fff0cc',
      '#ffd6a3': '#ffbe78',
      '#ffb98a': '#ffa463',
    },
    _luts: null,
  },
  crimson: {
    id: 'crimson',
    label: 'Crimson Nova (Rose Giant & Ruby)',
    bg: '#090103',
    brand: '#ffb3c6',
    text: '#fff0f4',
    textMuted: '#c496a3',
    hudBorder: 'rgba(255, 179, 198, 0.24)',
    hudBorderStrong: 'rgba(255, 179, 198, 0.58)',
    hudHover: 'rgba(255, 179, 198, 0.14)',
    hudActive: 'rgba(255, 179, 198, 0.20)',
    panelBg: 'rgba(24, 8, 13, 0.86)',
    panelSolid: 'rgba(20, 7, 11, 0.93)',
    inputBg: '#110508',
    wordIdle: 'rgba(255, 210, 222, 0.28)',
    wordGlow: 'rgba(255, 158, 184, 0.74)',
    wordPastGlow: 'rgba(245, 138, 168, 0.30)',
    ambLineRgb: [232, 136, 162],
    heroLineRgb: [252, 158, 184],
    bridgeLineRgb: [255, 180, 200],
    heroGlowRgb: [255, 228, 236],
    starLabelRgb: [255, 182, 202],
    ambLabelHex: '#e094aa',
    titleFill: 'rgba(245, 172, 192, 0.44)',
    wordStroke: 'rgba(255, 152, 180, 0.28)',
    wordPastFill: 'rgba(255, 218, 228, 0.78)',
    palette: ['#ffffff', '#ffbfd0', '#ffe0cc', '#ff94b2', '#ffb899'],
    bridgeTints: ['#ffbfd0', '#ffe0cc', '#ff94b2'],
    starMap: {
      '#cfe4ff': '#ffbfd0',
      '#b9d4ff': '#ff94b2',
      '#edf4ff': '#ffeef3',
      '#fff3d6': '#ffe0d4',
      '#ffd6a3': '#ffb89e',
      '#ffb98a': '#ff9685',
    },
    _luts: null,
  },
  ocean: {
    id: 'ocean',
    label: 'Abyssal Sapphire (Deep Navy & Cyan)',
    bg: '#00050d',
    brand: '#8ee8ff',
    text: '#ebfbff',
    textMuted: '#8cb4c7',
    hudBorder: 'rgba(142, 232, 255, 0.23)',
    hudBorderStrong: 'rgba(142, 232, 255, 0.56)',
    hudHover: 'rgba(142, 232, 255, 0.14)',
    hudActive: 'rgba(142, 232, 255, 0.20)',
    panelBg: 'rgba(6, 16, 28, 0.86)',
    panelSolid: 'rgba(5, 13, 24, 0.93)',
    inputBg: '#040b14',
    wordIdle: 'rgba(192, 240, 255, 0.28)',
    wordGlow: 'rgba(124, 228, 255, 0.74)',
    wordPastGlow: 'rgba(104, 206, 248, 0.30)',
    ambLineRgb: [98, 196, 242],
    heroLineRgb: [118, 216, 255],
    bridgeLineRgb: [148, 230, 255],
    heroGlowRgb: [214, 248, 255],
    starLabelRgb: [150, 228, 255],
    ambLabelHex: '#7cc8eb',
    titleFill: 'rgba(144, 218, 248, 0.44)',
    wordStroke: 'rgba(116, 224, 255, 0.27)',
    wordPastFill: 'rgba(204, 244, 255, 0.78)',
    palette: ['#ffffff', '#9cecff', '#cce8ff', '#6bd4ff', '#b8fff4'],
    bridgeTints: ['#9cecff', '#cce8ff', '#6bd4ff'],
    starMap: {
      '#cfe4ff': '#9cecff',
      '#b9d4ff': '#6bd4ff',
      '#edf4ff': '#e4faff',
      '#fff3d6': '#d4f2ff',
      '#ffd6a3': '#a8e6ff',
      '#ffb98a': '#8ad8ff',
    },
    _luts: null,
  },
  monochrome: {
    id: 'monochrome',
    label: 'Silver Monochrome (Pure Black & Crisp White)',
    bg: '#000000',
    brand: '#ffffff',
    text: '#f5f5f7',
    textMuted: '#a0a0a8',
    hudBorder: 'rgba(255, 255, 255, 0.22)',
    hudBorderStrong: 'rgba(255, 255, 255, 0.58)',
    hudHover: 'rgba(255, 255, 255, 0.13)',
    hudActive: 'rgba(255, 255, 255, 0.20)',
    panelBg: 'rgba(12, 12, 14, 0.86)',
    panelSolid: 'rgba(10, 10, 12, 0.93)',
    inputBg: '#08080a',
    wordIdle: 'rgba(255, 255, 255, 0.26)',
    wordGlow: 'rgba(255, 255, 255, 0.68)',
    wordPastGlow: 'rgba(255, 255, 255, 0.26)',
    ambLineRgb: [196, 198, 204],
    heroLineRgb: [220, 222, 228],
    bridgeLineRgb: [232, 234, 240],
    heroGlowRgb: [255, 255, 255],
    starLabelRgb: [224, 226, 232],
    ambLabelHex: '#bcbec6',
    titleFill: 'rgba(220, 222, 228, 0.42)',
    wordStroke: 'rgba(255, 255, 255, 0.24)',
    wordPastFill: 'rgba(235, 236, 240, 0.78)',
    palette: ['#ffffff', '#e8e9ed', '#f4f4f6', '#cfd1d8', '#dcdde2'],
    bridgeTints: ['#ffffff', '#e8e9ed', '#cfd1d8'],
    starMap: {
      '#cfe4ff': '#eceef2',
      '#b9d4ff': '#d8dae0',
      '#edf4ff': '#f7f8fa',
      '#fff3d6': '#f0f0f2',
      '#ffd6a3': '#e2e3e8',
      '#ffb98a': '#d2d4dc',
    },
    _luts: null,
  },
  christmas: {
    id: 'christmas',
    label: 'Christmas (Red, Green & Snowfall)',
    bg: '#020508',
    brand: '#ff6b7a',
    text: '#f5f8ff',
    textMuted: '#9db8ae',
    hudBorder: 'rgba(255, 118, 132, 0.25)',
    hudBorderStrong: 'rgba(110, 231, 164, 0.55)',
    hudHover: 'rgba(255, 118, 132, 0.14)',
    hudActive: 'rgba(110, 231, 164, 0.20)',
    panelBg: 'rgba(10, 18, 16, 0.86)',
    panelSolid: 'rgba(8, 14, 13, 0.94)',
    inputBg: '#060c0b',
    wordIdle: 'rgba(244, 248, 255, 0.28)',
    wordGlow: 'rgba(255, 118, 132, 0.72)',
    wordPastGlow: 'rgba(110, 231, 164, 0.34)',
    ambLineRgb: [116, 196, 150],
    heroLineRgb: [240, 112, 128],
    bridgeLineRgb: [126, 226, 166],
    heroGlowRgb: [255, 238, 242],
    starLabelRgb: [176, 236, 200],
    ambLabelHex: '#8fd2ac',
    titleFill: 'rgba(248, 186, 194, 0.48)',
    wordStroke: 'rgba(255, 108, 124, 0.28)',
    wordPastFill: 'rgba(220, 248, 232, 0.80)',
    palette: ['#f4f8ff', '#ff6474', '#58dc8c', '#ff949e', '#92f0b6'],
    bridgeTints: ['#ff6474', '#58dc8c', '#f4f8ff'],
    starMap: {
      '#cfe4ff': '#f4f8ff',
      '#b9d4ff': '#58dc8c',
      '#edf4ff': '#f8fbff',
      '#fff3d6': '#ff949e',
      '#ffd6a3': '#ff6474',
      '#ffb98a': '#92f0b6',
    },
    _luts: null,
  },
  auto: {
    id: 'auto',
    label: 'Auto (Seamless Colour Cycle)',
    dynamic: true,
    bg: '#000000',
    brand: '#cfe4ff',
    text: '#eef4ff',
    textMuted: '#9aa9c4',
    hudBorder: 'rgba(207, 228, 255, 0.22)',
    hudBorderStrong: 'rgba(207, 228, 255, 0.58)',
    hudHover: 'rgba(207, 228, 255, 0.14)',
    hudActive: 'rgba(207, 228, 255, 0.20)',
    panelBg: 'rgba(10, 15, 24, 0.85)',
    panelSolid: 'rgba(8, 13, 22, 0.93)',
    inputBg: '#070a10',
    wordIdle: 'rgba(220, 234, 255, 0.28)',
    wordGlow: 'rgba(195, 226, 255, 0.72)',
    wordPastGlow: 'rgba(175, 210, 255, 0.30)',
    ambLineRgb: [160, 196, 248],
    heroLineRgb: [170, 206, 255],
    bridgeLineRgb: [180, 214, 255],
    heroGlowRgb: [225, 242, 255],
    starLabelRgb: [180, 210, 255],
    ambLabelHex: '#9dbce8',
    titleFill: 'rgba(175, 202, 240, 0.44)',
    wordStroke: 'rgba(175, 218, 255, 0.26)',
    wordPastFill: 'rgba(214, 232, 255, 0.78)',
    palette: DEFAULT_PALETTE,
    bridgeTints: ['#cfe4ff', '#fff3d6', '#b9d4ff'],
    starMap: null,
    _luts: null,
  },
  disco: {
    id: 'disco',
    label: 'Disco (Beat-Drop Colour Shifts)',
    dynamic: true,
    bg: '#04010a',
    brand: '#f472b6',
    text: '#f8f2ff',
    textMuted: '#b89ec9',
    hudBorder: 'rgba(244, 114, 182, 0.25)',
    hudBorderStrong: 'rgba(244, 114, 182, 0.58)',
    hudHover: 'rgba(244, 114, 182, 0.15)',
    hudActive: 'rgba(244, 114, 182, 0.22)',
    panelBg: 'rgba(16, 9, 26, 0.86)',
    panelSolid: 'rgba(13, 7, 22, 0.93)',
    inputBg: '#0b0612',
    wordIdle: 'rgba(245, 220, 255, 0.28)',
    wordGlow: 'rgba(244, 114, 182, 0.74)',
    wordPastGlow: 'rgba(198, 148, 255, 0.32)',
    ambLineRgb: [198, 136, 236],
    heroLineRgb: [244, 128, 198],
    bridgeLineRgb: [134, 214, 255],
    heroGlowRgb: [255, 228, 248],
    starLabelRgb: [232, 184, 255],
    ambLabelHex: '#d29be8',
    titleFill: 'rgba(244, 166, 218, 0.46)',
    wordStroke: 'rgba(244, 114, 182, 0.28)',
    wordPastFill: 'rgba(245, 224, 255, 0.80)',
    palette: ['#f4f7ff', '#f472b6', '#7dd3fc', '#c084fc', '#fde08d'],
    bridgeTints: ['#f472b6', '#7dd3fc', '#c084fc'],
    starMap: {
      '#cfe4ff': '#f472b6',
      '#b9d4ff': '#7dd3fc',
      '#edf4ff': '#f6edff',
      '#fff3d6': '#fde08d',
      '#ffd6a3': '#c084fc',
      '#ffb98a': '#fb7185',
    },
    _luts: null,
  },
};

const AUTO_CYCLE_THEMES = ['starlight', 'nebula', 'aurora', 'amber', 'crimson', 'ocean'];

const DISCO_PALETTES = [
  { brand: '#f472b6', sec: '#7dd3fc', tri: '#c084fc', bg: '#050109', rgb: [244, 114, 182], secRgb: [125, 211, 252] },
  { brand: '#38bdf8', sec: '#f472b6', tri: '#fde08d', bg: '#01050b', rgb: [56, 189, 248], secRgb: [244, 114, 182] },
  { brand: '#fbbf24', sec: '#fb7185', tri: '#a78bfa', bg: '#070401', rgb: [251, 191, 36], secRgb: [251, 113, 133] },
  { brand: '#a78bfa', sec: '#34d399', tri: '#f472b6', bg: '#04020b', rgb: [167, 139, 250], secRgb: [52, 211, 153] },
  { brand: '#34d399', sec: '#38bdf8', tri: '#fbbf24', bg: '#010705', rgb: [52, 211, 153], secRgb: [56, 189, 248] },
  { brand: '#fb7185', sec: '#fde08d', tri: '#60a5fa', bg: '#080204', rgb: [251, 113, 133], secRgb: [253, 224, 141] },
  { brand: '#60a5fa', sec: '#c084fc', tri: '#5eead4', bg: '#01040b', rgb: [96, 165, 250], secRgb: [192, 132, 252] },
];

function makeDiscoThemeObj(idx) {
  const p = DISCO_PALETTES[idx % DISCO_PALETTES.length];
  return {
    id: `disco:${idx}`,
    bg: p.bg,
    brand: p.brand,
    text: '#f5f2ff',
    textMuted: '#b8a8cc',
    hudBorder: rgbaFromTuple(p.rgb, 0.25),
    hudBorderStrong: rgbaFromTuple(p.rgb, 0.58),
    hudHover: rgbaFromTuple(p.rgb, 0.14),
    hudActive: rgbaFromTuple(p.rgb, 0.22),
    panelBg: 'rgba(12, 8, 20, 0.86)',
    panelSolid: 'rgba(10, 7, 17, 0.94)',
    inputBg: '#080510',
    wordIdle: 'rgba(244, 232, 255, 0.28)',
    wordGlow: rgbaFromTuple(p.rgb, 0.72),
    wordPastGlow: rgbaFromTuple(p.secRgb, 0.34),
    ambLineRgb: lerpRgbTuple(p.rgb, p.secRgb, 0.45),
    heroLineRgb: p.rgb,
    bridgeLineRgb: p.secRgb,
    heroGlowRgb: lerpRgbTuple(p.rgb, [248, 248, 255], 0.65),
    starLabelRgb: lerpRgbTuple(p.rgb, [235, 242, 255], 0.4),
    ambLabelHex: p.sec,
    titleFill: rgbaFromTuple(p.rgb, 0.48),
    wordStroke: rgbaFromTuple(p.rgb, 0.28),
    wordPastFill: 'rgba(242, 236, 255, 0.80)',
    palette: ['#f4f7ff', p.brand, p.sec, p.tri, '#f6e8ff'],
    bridgeTints: [p.brand, p.sec, p.tri],
    starMap: {
      '#cfe4ff': p.brand,
      '#b9d4ff': p.sec,
      '#edf4ff': '#f4f7ff',
      '#fff3d6': p.tri,
      '#ffd6a3': p.brand,
      '#ffb98a': p.sec,
    },
  };
}

function getThemeLuts(theme) {
  if (!theme._luts) {
    theme._luts = {
      ambLine: buildRgbaLut(theme.ambLineRgb[0], theme.ambLineRgb[1], theme.ambLineRgb[2]),
      heroLine: buildRgbaLut(theme.heroLineRgb[0], theme.heroLineRgb[1], theme.heroLineRgb[2]),
      bridgeLine: buildRgbaLut(theme.bridgeLineRgb[0], theme.bridgeLineRgb[1], theme.bridgeLineRgb[2]),
      heroGlow: buildRgbaLut(theme.heroGlowRgb[0], theme.heroGlowRgb[1], theme.heroGlowRgb[2]),
      starLabel: buildRgbaLut(theme.starLabelRgb[0], theme.starLabelRgb[1], theme.starLabelRgb[2]),
    };
  }
  return theme._luts;
}

const CONSTELLATION_ANGULAR_RADIUS = 0.29; // ~16.6 deg half-width on the real celestial sphere
const EQUATOR_DASH = [5, 7];
const NO_DASH = [];
const EQUATOR_SEGMENTS = 144;

export class StarVisualizer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas ? canvas.getContext('2d', { alpha: false }) : null;
    this.width = 1;
    this.height = 1;
    this.dpr = 1;
    this.renderScale = 1;
    this.effectiveScale = 1;
    this.emaCostMs = 4.0;
    this.slowFrames = 0;
    this.fastFrames = 0;

    this.settings = {
      colorTheme: 'starlight',
      starBrightness: 1.15,
      effectsIntensity: 1.0,
      lineOpacity: 1.0,
      audioReactivity: 1.0,
      musicMode: 'full',
      zoom: 1.0,
      rotationSpeed: 1.0,
      wordFontSize: 20,
      fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
      fontStyle: 'normal',
      fontWeight: 600,
      fontCase: 'none',
      fontLetterSpacing: 0.0,
      fontStrokeWidth: 4.8,
      fontStrokeColor: '#000000',
      fontGlowStrength: 1.0,
      fontCustomColors: false,
      fontColor: '#f4f7ff',
      fontPastColor: '#cfe4ff',
      fontGlowColor: '#9cc8ff',
      showDeepSky: true,
      showSatellites: true,
      showEquator: true,
      showBloomGodrays: true,
      bloomStrength: 1.0,
      instrumentalMode: true,
      hoverInspector: true,
      proportionalSizes: false,
      freeExplore: false,
      lyricDecaySec: 2.5,
      wordEffect: 'rise',
    };
    this.theme = COLOR_THEMES.starlight;
    this.themeLuts = getThemeLuts(this.theme);
    this._liveTheme = {
      id: 'live',
      bg: '#000000',
      brand: '#cfe4ff',
      text: '#eef4ff',
      textMuted: '#9aa9c4',
      hudBorder: 'rgba(207, 228, 255, 0.22)',
      hudBorderStrong: 'rgba(207, 228, 255, 0.58)',
      hudHover: 'rgba(207, 228, 255, 0.14)',
      hudActive: 'rgba(207, 228, 255, 0.20)',
      panelBg: 'rgba(10, 15, 24, 0.85)',
      panelSolid: 'rgba(8, 13, 22, 0.93)',
      inputBg: '#070a10',
      wordIdle: 'rgba(220, 234, 255, 0.28)',
      wordGlow: 'rgba(195, 226, 255, 0.72)',
      wordPastGlow: 'rgba(175, 210, 255, 0.30)',
      ambLineRgb: [160, 196, 248],
      heroLineRgb: [170, 206, 255],
      bridgeLineRgb: [180, 214, 255],
      heroGlowRgb: [225, 242, 255],
      starLabelRgb: [180, 210, 255],
      ambLabelHex: '#9dbce8',
      titleFill: 'rgba(175, 202, 240, 0.44)',
      wordStroke: 'rgba(175, 218, 255, 0.26)',
      wordPastFill: 'rgba(214, 232, 255, 0.78)',
      palette: [...DEFAULT_PALETTE],
      bridgeTints: ['#cfe4ff', '#fff3d6', '#b9d4ff'],
      starMap: {},
      _luts: null,
    };
    this._discoIdx = 0;
    this._discoFromIdx = 0;
    this._discoBlend = 1;
    this._discoLastSwitchAt = -10;
    this._discoDropFlash = 0;
    this._lastDynamicLutAt = -10;
    this.currentZoom = 1.0;
    this.pausedIdleSec = 0;
    this.lastDomeRadius = 400;
    this.isDragging = false;
    this.dragVelocity = { x: 0, y: 0 };

    // Reusable math scratch buffers (zero per-frame allocations)
    this.rotMat = new Float64Array(9);
    this._qBreathZ = [0, 0, 0, 1];
    this._qBreathX = [0, 0, 0, 1];
    this._qBreathY = [0, 0, 0, 1];
    this._qTemp = [0, 0, 0, 1];
    this._qTemp2 = [0, 0, 0, 1];
    this._qRender = [0, 0, 0, 1];

    // Precompute permanent 3D sky placements + flat typed buffers for all 88 constellations
    this.skyConstellations = this._buildSkyConstellations();
    this.skyDeepSky = DEEP_SKY_OBJECTS.map((obj) => ({
      ...obj,
      dir: raDecToVec3(obj.ra, obj.dec),
      metaStr: `Mag ${obj.mag.toFixed(1)} · ${obj.distance} · ${obj.constellation}`,
      titleName: `${obj.id} · ${obj.name}`,
      wikiUrl: resolveDeepSkyWikiUrl(obj),
    }));
    this.starSprites = this._buildStarSprites();
    this.bloomSprites = new Map();
    this.flareSprites = new Map();
    this.godraySprites = new Map();
    this.dsoBitmapCache = new Map();
    this.planetCache = new Map();
    this.snowSprites = [];
    this._godrayAnchor = { x: 0, y: 0, hasPos: false };
    this._bloomBufA = null;
    this._bloomBufB = null;
    this._bloomBufCtxA = null;
    this._bloomBufCtxB = null;

    // Offscreen caches for expensive software-Canvas2D text outlines & lunar phase clip
    this.wordBitmapCache = new Map();
    this.wordCacheSignature = '';
    this.titleBitmapCache = new Map();
    this.titleCacheFont = '';
    this.miniLabelCache = new Map();
    this.miniLabelSig = '';
    this.moonCache = { canvas: null, key: '', size: 0 };

    // Cached real-time planetary & spacecraft ephemeris (refreshed every 30s)
    const nowDate = new Date();
    this.solarSystem = computeLiveSolarSystem(nowDate);
    this.spacecraft = computeSpacecraft(nowDate, this.solarSystem);
    this.lastEphemerisAt = typeof performance !== 'undefined' ? performance.now() / 1000 : 0;

    // Flat SoA background starfield + Milky Way clouds + Christmas snowfall + reusable batch buckets
    this._initSphereStars(320, 120);
    this._initMilkyWayClouds(24);
    this._initCelestialEquator();
    this._initSnowflakes(110);
    this.bgBuckets = Array.from({ length: BG_BUCKET_COUNT }, () => new Float32Array(450 * 3));
    this.bgBucketCounts = new Int32Array(BG_BUCKET_COUNT);

    // 3 sky-wide ambient constellation line batch buffers (low / mid / high limbFade)
    this.ambLineSegs = [
      new Float32Array(800),
      new Float32Array(800),
      new Float32Array(800),
    ];
    this.ambLineCounts = new Int32Array(3);

    this.shootingStars = [];
    this.nextShootingStarAt = 3.5;
    this.lastBeatShootingStarAt = 0;
    this.audioEnergy = {
      bass: 0,
      mid: 0,
      treble: 0,
      rms: 0,
      beat: 0,
      kick: 0,
      instrumental: 0,
      guitar: 0,
      snare: 0,
      hihat: 0,
      vocal: 0,
      drop: 0,
    };
    this._musicState = {
      mode: 'full',
      energy: 0,
      punch: 0,
      accentHex: null,
      secondaryHex: null,
      isIsolated: false,
      isMultiband: false,
    };
    this.ambientMotionEnv = 0.35;
    this.kickBobY = 0;
    this.kickBobVel = 0;
    this.kickZoomPulse = 0;
    this.prevKickRaw = 0;
    this.lastKickRippleAt = 0;
    this.lastCx = 0;
    this.lastCy = 0;

    this.heroIndex = 0;
    this.qCamera = [...this.skyConstellations[0].qTarget];
    this.transition = null;
    this.transitionStep = 0;
    this._bridgeProjPool = [];

    this.starGlow = new Float32Array(32);
    this.ripples = [];
    this.comets = [];
    this.embers = [];
    this.prevIgnitedStarIdx = -1;

    // Instrumental Solo Mode state
    this.lastLyricActivitySec = 0;
    this.lastInstrumentalPulseSec = 0;
    this.instrumentalStep = 0;
    this.isInstrumentalActive = false;

    // Hover Star Inspector hit targets (populated only when pointer active)
    this.hitTargets = [];
    this.hoveredTarget = null;
    this.pointerActiveUntil = 0;
    this.collectHitTargets = false;

    this.wordBubbles = new Map();
    this.lastActiveWordKey = '';
    this.lastLineKey = '';

    this.showLabels = true;
    this.lastFrameTime = typeof performance !== 'undefined' ? performance.now() : 0;

    if (this.canvas) {
      this.resize();
    }
  }

  _buildSkyConstellations() {
    return CONSTELLATIONS.map((c) => {
      const C = raDecToVec3(c.ra, c.dec);
      const pole = Math.abs(C[2]) < 0.94 ? [0, 0, 1] : [0, 1, 0];
      const U = normalize3(...cross3(C, pole));
      const V = normalize3(...cross3(C, U));
      const qTarget = quatFromWorldToScreenRows(U, V, C);

      const n = c.stars.length;
      const starDirs = new Array(n);
      const starDirsFlat = new Float32Array(n * 3);
      let maxAng = 0.12;

      for (let i = 0; i < n; i++) {
        const s = c.stars[i];
        const px = C[0] + s.x * CONSTELLATION_ANGULAR_RADIUS * U[0] + s.y * CONSTELLATION_ANGULAR_RADIUS * V[0];
        const py = C[1] + s.x * CONSTELLATION_ANGULAR_RADIUS * U[1] + s.y * CONSTELLATION_ANGULAR_RADIUS * V[1];
        const pz = C[2] + s.x * CONSTELLATION_ANGULAR_RADIUS * U[2] + s.y * CONSTELLATION_ANGULAR_RADIUS * V[2];
        const dir = normalize3(px, py, pz);
        starDirs[i] = dir;
        starDirsFlat[i * 3] = dir[0];
        starDirsFlat[i * 3 + 1] = dir[1];
        starDirsFlat[i * 3 + 2] = dir[2];
        const ang = Math.acos(clamp(dot3(C, dir), -1, 1));
        if (ang > maxAng) maxAng = ang;
      }

      const eCount = c.edges.length;
      const edgesFlat = new Uint16Array(eCount * 2);
      for (let e = 0; e < eCount; e++) {
        edgesFlat[e * 2] = c.edges[e][0];
        edgesFlat[e * 2 + 1] = c.edges[e][1];
      }

      const cWikiUrl = resolveConstellationWikiUrl(c.name);
      const projPool = c.stars.map((s, idx) => ({
        ...s,
        renderColor: s.color,
        sx: 0,
        sy: 0,
        z: 0,
        colorIdx: Math.max(0, DEFAULT_PALETTE.indexOf(s.color)),
        metaAmbient: `Mag ${s.mag.toFixed(1)} · ${c.title}`,
        fallbackHeroName: `${c.name} Star #${idx + 1}`,
        fallbackAmbName: s.name || `${c.name} Star`,
        wikiUrl: resolveStarWikiUrl(s.name, c.name),
      }));

      return {
        constellation: c,
        wikiUrl: cWikiUrl,
        centerDir: C,
        uDir: U,
        vDir: V,
        qTarget,
        starDirs,
        starDirsFlat,
        edgesFlat,
        projPool,
        boundScale: Math.sin(Math.min(Math.PI * 0.48, maxAng)) * 1.18,
      };
    });
  }

  _buildStarSprites() {
    if (typeof document === 'undefined') return new Map();
    const colors = ['#f4f7ff', '#ffffff', '#cfe4ff', '#b9d4ff', '#edf4ff', '#fff3d6', '#ffd6a3', '#ffb98a'];
    const map = new Map();
    for (const hex of colors) {
      map.set(hex, this._createOpticalGlowCanvas(hex, 128, false));
    }
    return map;
  }

  _createOpticalGlowCanvas(hex, size, wideBloom) {
    const half = size * 0.5;
    const off = document.createElement('canvas');
    off.width = size;
    off.height = size;
    const octx = off.getContext('2d');
    const grad = octx.createRadialGradient(half, half, 0, half, half, half);
    if (wideBloom) {
      grad.addColorStop(0, fastHexRgba(hex, 0.44));
      grad.addColorStop(0.18, fastHexRgba(hex, 0.27));
      grad.addColorStop(0.44, fastHexRgba(hex, 0.11));
      grad.addColorStop(0.74, fastHexRgba(hex, 0.03));
      grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    } else {
      grad.addColorStop(0, 'rgba(248, 250, 255, 0.96)');
      grad.addColorStop(0.09, 'rgba(244, 247, 255, 0.84)');
      grad.addColorStop(0.21, fastHexRgba(hex, 0.72));
      grad.addColorStop(0.38, fastHexRgba(hex, 0.30));
      grad.addColorStop(0.66, fastHexRgba(hex, 0.08));
      grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    }
    octx.fillStyle = grad;
    octx.fillRect(0, 0, size, size);
    return off;
  }

  _initMilkyWayClouds(count) {
    this.mwCloudCount = count;
    this.mwCloudDirX = new Float32Array(count);
    this.mwCloudDirY = new Float32Array(count);
    this.mwCloudDirZ = new Float32Array(count);
    this.mwCloudSize = new Float32Array(count);
    this.mwCloudAlpha = new Float32Array(count);
    this.mwCloudColorIdx = new Uint8Array(count);

    const riftCount = 12;
    this.mwRiftCount = riftCount;
    this.mwRiftDirX = new Float32Array(riftCount);
    this.mwRiftDirY = new Float32Array(riftCount);
    this.mwRiftDirZ = new Float32Array(riftCount);
    this.mwRiftSize = new Float32Array(riftCount);

    const galPole = normalize3(0.45, -0.78, 0.43);
    const galU = normalize3(...cross3([0, 0, 1], galPole));
    const galV = normalize3(...cross3(galPole, galU));
    let seed = 0x9e3779b9;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    for (let i = 0; i < count; i++) {
      const lon = (i / count) * Math.PI * 2 + (rand() - 0.5) * 0.25;
      const lat = (rand() - 0.5) * 0.20;
      const cosL = Math.cos(lat);
      const lx = cosL * Math.cos(lon);
      const ly = cosL * Math.sin(lon);
      const lz = Math.sin(lat);
      const dir = normalize3(
        lx * galU[0] + ly * galV[0] + lz * galPole[0],
        lx * galU[1] + ly * galV[1] + lz * galPole[1],
        lx * galU[2] + ly * galV[2] + lz * galPole[2]
      );
      this.mwCloudDirX[i] = dir[0];
      this.mwCloudDirY[i] = dir[1];
      this.mwCloudDirZ[i] = dir[2];
      this.mwCloudSize[i] = 0.095 + rand() * 0.085;
      this.mwCloudAlpha[i] = 0.038 + rand() * 0.048;
      this.mwCloudColorIdx[i] = i % 3 === 0 ? 2 : 1;
    }

    for (let i = 0; i < riftCount; i++) {
      const lon = (i / riftCount) * Math.PI * 2 + (rand() - 0.5) * 0.18;
      const lat = (rand() - 0.5) * 0.055;
      const cosL = Math.cos(lat);
      const lx = cosL * Math.cos(lon);
      const ly = cosL * Math.sin(lon);
      const lz = Math.sin(lat);
      const dir = normalize3(
        lx * galU[0] + ly * galV[0] + lz * galPole[0],
        lx * galU[1] + ly * galV[1] + lz * galPole[1],
        lx * galU[2] + ly * galV[2] + lz * galPole[2]
      );
      this.mwRiftDirX[i] = dir[0];
      this.mwRiftDirY[i] = dir[1];
      this.mwRiftDirZ[i] = dir[2];
      this.mwRiftSize[i] = 0.05 + rand() * 0.04;
    }
  }

  _initSnowflakes(count) {
    this.snowCount = count;
    this.snowX = new Float32Array(count);
    this.snowY = new Float32Array(count);
    this.snowLayer = new Uint8Array(count);
    this.snowSpeed = new Float32Array(count);
    this.snowDrift = new Float32Array(count);
    this.snowPhase = new Float32Array(count);
    this.snowSize = new Float32Array(count);
    this.snowTint = new Uint8Array(count);
    let seed = 0x12252026;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < count; i++) {
      const layer = i % 3;
      this.snowX[i] = rand();
      this.snowY[i] = rand();
      this.snowLayer[i] = layer;
      this.snowSpeed[i] = (0.022 + rand() * 0.024) * (1 + layer * 0.52);
      this.snowDrift[i] = 0.008 + rand() * 0.015;
      this.snowPhase[i] = rand() * Math.PI * 2;
      this.snowSize[i] = (1.8 + rand() * 1.6) * (1 + layer * 0.45);
      this.snowTint[i] = i % 9 === 0 ? 1 : i % 11 === 0 ? 2 : 0; // mostly snow-white, rare soft festive red/green glint
    }
  }

  _getSnowflakeSprite(tintIdx) {
    if (typeof document === 'undefined') return null;
    if (this.snowSprites[tintIdx]) return this.snowSprites[tintIdx];
    const colors = ['#f4f8ff', '#ffd6dc', '#c6f7d8'];
    const hex = colors[tintIdx] || '#f4f8ff';
    const size = 32;
    const half = size * 0.5;
    const off = document.createElement('canvas');
    off.width = size;
    off.height = size;
    const octx = off.getContext('2d');
    const g = octx.createRadialGradient(half, half, 0, half, half, half);
    g.addColorStop(0, fastHexRgba(hex, 0.92));
    g.addColorStop(0.28, fastHexRgba(hex, 0.56));
    g.addColorStop(0.65, fastHexRgba(hex, 0.14));
    g.addColorStop(1, 'rgba(0, 0, 0, 0)');
    octx.fillStyle = g;
    octx.fillRect(0, 0, size, size);
    this.snowSprites[tintIdx] = off;
    return off;
  }

  _initSphereStars(fieldCount, milkyWayCount) {
    const total = fieldCount + milkyWayCount;
    this.bgCount = total;
    this.bgDirX = new Float32Array(total);
    this.bgDirY = new Float32Array(total);
    this.bgDirZ = new Float32Array(total);
    this.bgSize = new Float32Array(total);
    this.bgAlpha = new Float32Array(total);
    this.bgPhase = new Float32Array(total);
    this.bgSpeed = new Float32Array(total);
    this.bgColorIdx = new Uint8Array(total);

    for (let i = 0; i < fieldCount; i++) {
      const z = Math.random() * 2 - 1;
      const phi = Math.random() * Math.PI * 2;
      const r = Math.sqrt(Math.max(0, 1 - z * z));
      const brightness = Math.pow(Math.random(), 2.4);
      this.bgDirX[i] = r * Math.cos(phi);
      this.bgDirY[i] = r * Math.sin(phi);
      this.bgDirZ[i] = z;
      this.bgSize[i] = 0.45 + brightness * 1.45;
      this.bgAlpha[i] = 0.16 + brightness * 0.66;
      this.bgPhase[i] = Math.random() * Math.PI * 2;
      this.bgSpeed[i] = 0.75 + Math.random() * 2.0;
      this.bgColorIdx[i] = i % DEFAULT_PALETTE.length;
    }

    const galPole = normalize3(0.45, -0.78, 0.43);
    const galU = normalize3(...cross3([0, 0, 1], galPole));
    const galV = normalize3(...cross3(galPole, galU));

    for (let j = 0; j < milkyWayCount; j++) {
      const idx = fieldCount + j;
      const lon = Math.random() * Math.PI * 2;
      const lat = ((Math.random() + Math.random() + Math.random()) / 3 - 0.5) * 0.42;
      const cosL = Math.cos(lat);
      const lx = cosL * Math.cos(lon);
      const ly = cosL * Math.sin(lon);
      const lz = Math.sin(lat);
      const dir = normalize3(
        lx * galU[0] + ly * galV[0] + lz * galPole[0],
        lx * galU[1] + ly * galV[1] + lz * galPole[1],
        lx * galU[2] + ly * galV[2] + lz * galPole[2]
      );
      const brightness = Math.pow(Math.random(), 2.8);
      this.bgDirX[idx] = dir[0];
      this.bgDirY[idx] = dir[1];
      this.bgDirZ[idx] = dir[2];
      this.bgSize[idx] = 0.4 + brightness * 1.0;
      this.bgAlpha[idx] = 0.10 + brightness * 0.34;
      this.bgPhase[idx] = Math.random() * Math.PI * 2;
      this.bgSpeed[idx] = 0.6 + Math.random() * 1.5;
      this.bgColorIdx[idx] = j % 3 === 0 ? 2 : 1; // #fff3d6 or #cfe4ff
    }
  }

  _syncConstellationThemeColors(themeObj) {
    const starMap = themeObj.starMap;
    for (let i = 0; i < this.skyConstellations.length; i++) {
      const pool = this.skyConstellations[i].projPool;
      for (let j = 0; j < pool.length; j++) {
        const s = pool[j];
        s.renderColor = (starMap && starMap[s.color]) || s.color;
      }
    }
  }

  _blendThemesIntoLive(a, b, t, quantizeSprites) {
    const live = this._liveTheme;
    live.id = `${this.settings.colorTheme}`;
    live.bg = lerpHex(a.bg, b.bg, t, false);
    live.brand = lerpHex(a.brand, b.brand, t, quantizeSprites);
    live.text = lerpHex(a.text, b.text, t, false);
    live.textMuted = lerpHex(a.textMuted, b.textMuted, t, false);
    live.ambLineRgb = lerpRgbTuple(a.ambLineRgb, b.ambLineRgb, t);
    live.heroLineRgb = lerpRgbTuple(a.heroLineRgb, b.heroLineRgb, t);
    live.bridgeLineRgb = lerpRgbTuple(a.bridgeLineRgb, b.bridgeLineRgb, t);
    live.heroGlowRgb = lerpRgbTuple(a.heroGlowRgb, b.heroGlowRgb, t);
    live.starLabelRgb = lerpRgbTuple(a.starLabelRgb, b.starLabelRgb, t);
    live.ambLabelHex = lerpHex(a.ambLabelHex, b.ambLabelHex, t, true);
    live.hudBorder = rgbaFromTuple(live.heroLineRgb, 0.24);
    live.hudBorderStrong = rgbaFromTuple(live.heroLineRgb, 0.56);
    live.hudHover = rgbaFromTuple(live.heroLineRgb, 0.14);
    live.hudActive = rgbaFromTuple(live.heroLineRgb, 0.20);
    live.panelBg = a.panelBg;
    live.panelSolid = a.panelSolid;
    live.inputBg = a.inputBg;
    live.wordIdle = a.wordIdle;
    live.wordGlow = rgbaFromTuple(live.heroLineRgb, 0.72);
    live.wordPastGlow = rgbaFromTuple(live.bridgeLineRgb, 0.32);
    live.titleFill = rgbaFromTuple(live.starLabelRgb, 0.45);
    live.wordStroke = rgbaFromTuple(live.heroLineRgb, 0.27);
    live.wordPastFill = a.wordPastFill;

    for (let i = 0; i < DEFAULT_PALETTE.length; i++) {
      live.palette[i] = lerpHex(
        a.palette[i] || DEFAULT_PALETTE[i],
        b.palette[i] || DEFAULT_PALETTE[i],
        t,
        quantizeSprites
      );
    }
    for (let i = 0; i < 3; i++) {
      live.bridgeTints[i] = lerpHex(
        a.bridgeTints[i] || a.brand,
        b.bridgeTints[i] || b.brand,
        t,
        quantizeSprites
      );
    }
    for (let i = 0; i < DEFAULT_STAR_HEXES.length; i++) {
      const k = DEFAULT_STAR_HEXES[i];
      const ca = (a.starMap && a.starMap[k]) || k;
      const cb = (b.starMap && b.starMap[k]) || k;
      live.starMap[k] = lerpHex(ca, cb, t, quantizeSprites);
    }
    live._luts = null;
    return live;
  }

  _updateDynamicTheme(dt, nowSec, isPlaying) {
    const mode = this.settings.colorTheme;
    if (mode !== 'auto' && mode !== 'disco') return;

    this._discoDropFlash *= Math.exp(-dt * 5.2);

    if (mode === 'auto') {
      const count = AUTO_CYCLE_THEMES.length;
      const cyclePos = (nowSec / 16) % count;
      const idxA = Math.floor(cyclePos) % count;
      const idxB = (idxA + 1) % count;
      const rawFrac = cyclePos - Math.floor(cyclePos);
      const t = 0.5 - 0.5 * Math.cos(Math.PI * rawFrac);
      const themeA = COLOR_THEMES[AUTO_CYCLE_THEMES[idxA]];
      const themeB = COLOR_THEMES[AUTO_CYCLE_THEMES[idxB]];
      this._blendThemesIntoLive(themeA, themeB, t, true);
      this.theme = this._liveTheme;
      if (nowSec - this._lastDynamicLutAt >= 0.09) {
        this._lastDynamicLutAt = nowSec;
        this.themeLuts = getThemeLuts(this._liveTheme);
        this._syncConstellationThemeColors(this._liveTheme);
      }
    } else if (mode === 'disco') {
      const dropVal = this.audioEnergy.drop || 0;
      const kickBeat = Math.max(this.audioEnergy.kick || 0, this.audioEnergy.beat || 0);
      const elapsed = nowSec - this._discoLastSwitchAt;
      const triggered =
        (dropVal > 0.52 && elapsed >= 0.42) ||
        (isPlaying && kickBeat > 0.78 && elapsed >= 2.6);

      if (triggered) {
        this._discoLastSwitchAt = nowSec;
        this._discoFromIdx = this._discoIdx;
        const step = 1 + Math.floor(Math.random() * (DISCO_PALETTES.length - 1));
        this._discoIdx = (this._discoIdx + step) % DISCO_PALETTES.length;
        this._discoBlend = 0;
        this._discoDropFlash = 1.0;
      }

      if (this._discoBlend < 1) {
        this._discoBlend = Math.min(1, this._discoBlend + dt * 5.8);
      }
      const t = easeOutCubic(this._discoBlend);
      const themeA = makeDiscoThemeObj(this._discoFromIdx);
      const themeB = makeDiscoThemeObj(this._discoIdx);
      this._blendThemesIntoLive(themeA, themeB, t, true);
      this.theme = this._liveTheme;
      if (this._discoBlend < 1 || nowSec - this._lastDynamicLutAt >= 0.08) {
        this._lastDynamicLutAt = nowSec;
        this.themeLuts = getThemeLuts(this._liveTheme);
        this._syncConstellationThemeColors(this._liveTheme);
      }
    }
  }

  getDynamicThemeCss() {
    if (this.settings.colorTheme === 'auto' || this.settings.colorTheme === 'disco') {
      return this._liveTheme;
    }
    return this.theme;
  }

  _computeMusicState() {
    const mode = this.settings.musicMode || 'full';
    const meta = MUSIC_MODES[mode] || MUSIC_MODES.full;
    const ae = this.audioEnergy;
    const ms = this._musicState;
    ms.mode = mode;
    ms.accentHex = meta.accent;
    ms.secondaryHex = meta.secondary;
    ms.isMultiband = mode === 'multiband';
    ms.isIsolated = mode !== 'full' && mode !== 'multiband';

    if (mode === 'bass') {
      ms.energy = clamp(Math.max(ae.kick, ae.bass * 0.92), 0, 1.4);
      ms.punch = clamp(ae.kick, 0, 1.4);
    } else if (mode === 'guitar') {
      ms.energy = clamp(Math.max(ae.guitar, ae.mid * 0.55), 0, 1.4);
      ms.punch = clamp(ae.guitar, 0, 1.4);
    } else if (mode === 'snare') {
      ms.energy = clamp(ae.snare, 0, 1.4);
      ms.punch = clamp(ae.snare, 0, 1.4);
    } else if (mode === 'hihat') {
      ms.energy = clamp(ae.hihat, 0, 1.4);
      ms.punch = clamp(ae.hihat, 0, 1.4);
    } else if (mode === 'vocals') {
      ms.energy = clamp(ae.vocal, 0, 1.4);
      ms.punch = clamp(ae.vocal * 0.92, 0, 1.4);
    } else if (mode === 'multiband') {
      ms.energy = clamp(Math.max(ae.kick, ae.guitar * 0.92, ae.snare * 0.92, ae.hihat * 0.85, ae.vocal * 0.8), 0, 1.4);
      ms.punch = clamp(Math.max(ae.kick, ae.snare * 0.88), 0, 1.4);
    } else {
      ms.energy = clamp(Math.max(ae.kick, ae.instrumental * 0.9, ae.beat * 0.72), 0, 1.4);
      ms.punch = clamp(ae.kick, 0, 1.4);
    }
    return ms;
  }

  _applyTheme(themeId) {
    const nextTheme = COLOR_THEMES[themeId] || COLOR_THEMES.starlight;
    if (themeId === 'auto' || themeId === 'disco') {
      this._lastDynamicLutAt = -10;
      const nowSec = typeof performance !== 'undefined' ? performance.now() * 0.001 : 0;
      this._updateDynamicTheme(0.016, nowSec, false);
    } else {
      this.theme = nextTheme;
      this.themeLuts = getThemeLuts(nextTheme);
      this._syncConstellationThemeColors(nextTheme);
    }
    this.wordBitmapCache.clear();
    this.titleBitmapCache.clear();
    this.miniLabelCache.clear();
  }

  applySettings(next) {
    const fontChanged =
      (next.wordFontSize !== undefined && next.wordFontSize !== this.settings.wordFontSize) ||
      (next.fontFamily !== undefined && next.fontFamily !== this.settings.fontFamily) ||
      (next.fontStyle !== undefined && next.fontStyle !== this.settings.fontStyle);
    const wordStyleChanged =
      fontChanged ||
      (next.fontWeight !== undefined && next.fontWeight !== this.settings.fontWeight) ||
      (next.fontCase !== undefined && next.fontCase !== this.settings.fontCase) ||
      (next.fontLetterSpacing !== undefined && next.fontLetterSpacing !== this.settings.fontLetterSpacing) ||
      (next.fontStrokeWidth !== undefined && next.fontStrokeWidth !== this.settings.fontStrokeWidth) ||
      (next.fontStrokeColor !== undefined && next.fontStrokeColor !== this.settings.fontStrokeColor) ||
      (next.fontGlowStrength !== undefined && next.fontGlowStrength !== this.settings.fontGlowStrength) ||
      (next.fontCustomColors !== undefined && next.fontCustomColors !== this.settings.fontCustomColors) ||
      (next.fontColor !== undefined && next.fontColor !== this.settings.fontColor) ||
      (next.fontPastColor !== undefined && next.fontPastColor !== this.settings.fontPastColor) ||
      (next.fontGlowColor !== undefined && next.fontGlowColor !== this.settings.fontGlowColor);
    const themeChanged =
      next.colorTheme !== undefined && next.colorTheme !== this.settings.colorTheme;

    this.settings = { ...this.settings, ...next };
    if (themeChanged) {
      this._applyTheme(this.settings.colorTheme);
    } else if (wordStyleChanged) {
      this.wordBitmapCache.clear();
      if (fontChanged) {
        this.titleBitmapCache.clear();
        this.miniLabelCache.clear();
      }
    }
  }

  resize() {
    if (!this.canvas || !this.ctx) return;
    const isWallpaper = typeof document !== 'undefined' && document.body?.classList.contains('wallpaper-mode');
    this.dpr = isWallpaper ? 1 : Math.min(window.devicePixelRatio || 1, 2);
    this.width = Math.max(1, window.innerWidth || 1);
    this.height = Math.max(1, window.innerHeight || 1);
    this._applyCanvasScale();
  }

  _applyCanvasScale() {
    if (!this.canvas || !this.ctx) return;
    const scale = this.dpr * this.renderScale;
    this.effectiveScale = scale;
    const cw = Math.max(1, Math.floor(this.width * scale));
    const ch = Math.max(1, Math.floor(this.height * scale));
    if (this.canvas.width !== cw || this.canvas.height !== ch) {
      this.canvas.width = cw;
      this.canvas.height = ch;
      this.canvas.style.width = `${this.width}px`;
      this.canvas.style.height = `${this.height}px`;
    }
    this.ctx.setTransform(scale, 0, 0, scale, 0, 0);
  }

  getNextTourConstellation(currentIndex, visitedSet) {
    const cur = this.skyConstellations[currentIndex];
    if (!cur) return (currentIndex + 1) % CONSTELLATIONS.length;

    let bestIdx = -1;
    let bestScore = Infinity;

    for (let i = 0; i < this.skyConstellations.length; i++) {
      if (i === currentIndex || visitedSet.has(i)) continue;
      const ang = Math.acos(clamp(dot3(cur.centerDir, this.skyConstellations[i].centerDir), -1, 1));
      const penalty = ang < 0.32 ? 0.8 : 0;
      const score = ang + penalty;
      if (score < bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }

    if (bestIdx === -1) {
      visitedSet.clear();
      visitedSet.add(currentIndex);
      return this.getNextTourConstellation(currentIndex, visitedSet);
    }
    return bestIdx;
  }

  setConstellation(index) {
    const next = ((index % CONSTELLATIONS.length) + CONSTELLATIONS.length) % CONSTELLATIONS.length;
    this.heroIndex = next;
    this.qCamera = [...this.skyConstellations[next].qTarget];
    this.transition = null;
    this.starGlow.fill(0);
    this.prevIgnitedStarIdx = -1;
    this.instrumentalStep = 0;
    this.wordBubbles.clear();
    this.lastActiveWordKey = '';
  }

  rotateToConstellation(index) {
    const next = ((index % CONSTELLATIONS.length) + CONSTELLATIONS.length) % CONSTELLATIONS.length;
    if (next === this.heroIndex && !this.transition) return CONSTELLATIONS[next];

    const fromIndex = this.transition ? this.transition.toIndex : this.heroIndex;
    const fromSky = this.skyConstellations[fromIndex];
    const toSky = this.skyConstellations[next];

    const qFrom = [...this.qCamera];
    const qTo = [...toSky.qTarget];

    this.transitionStep += 1;
    const fromConst = fromSky.constellation;
    const toConst = toSky.constellation;

    const fromExitStarIdx =
      this.prevIgnitedStarIdx >= 0 && this.prevIgnitedStarIdx < fromConst.stars.length
        ? this.prevIgnitedStarIdx
        : fromConst.sequence[fromConst.sequence.length - 1];
    const toEntryStarIdx = toConst.sequence[0];

    const exitDir = fromSky.starDirs[fromExitStarIdx] || fromSky.centerDir;
    const entryDir = toSky.starDirs[toEntryStarIdx] || toSky.centerDir;

    let arcPerp = cross3(exitDir, entryDir);
    if (Math.hypot(...arcPerp) < 1e-4) {
      arcPerp = fromSky.uDir;
    } else {
      arcPerp = normalize3(...arcPerp);
    }

    const sepRad = Math.acos(clamp(dot3(fromSky.centerDir, toSky.centerDir), -1, 1));
    let bridgeCount = 0;
    if (sepRad >= 2.05) bridgeCount = 4;
    else if (sepRad >= 1.35) bridgeCount = 3;
    else if (sepRad >= 0.90) bridgeCount = 2;
    else if (sepRad >= 0.55) bridgeCount = 1;

    const tints = this.theme.bridgeTints;
    const bridgeStars = [];
    for (let i = 0; i < bridgeCount; i++) {
      const frac = (i + 1) / (bridgeCount + 1);
      const arcPt = slerpVec3(exitDir, entryDir, frac);
      const scatter = (i % 2 === 0 ? 1 : -1) * (0.045 + i * 0.018);
      const dir = normalize3(
        arcPt[0] + arcPerp[0] * scatter,
        arcPt[1] + arcPerp[1] * scatter,
        arcPt[2] + arcPerp[2] * scatter
      );
      bridgeStars.push({
        dir,
        mag: 1.65 + (i % 2) * 0.42,
        color: tints[(this.transitionStep + i) % tints.length],
        sx: 0,
        sy: 0,
        z: 0,
      });
    }

    const baseDuration = bridgeCount === 0
      ? 0.95 + (sepRad / Math.PI) * 0.75
      : 1.35 + (sepRad / Math.PI) * 0.95;

    this.transition = {
      fromIndex,
      toIndex: next,
      qFrom,
      qTo,
      progress: 0,
      duration: baseDuration,
      bridgeStars,
      bridgeGlow: new Float32Array(bridgeCount),
      bridgeWordCount: 0,
      fromExitStarIdx,
      toEntryStarIdx,
      lastIgnitedScreenPt: null,
    };

    this.starGlow.fill(0);
    this.prevIgnitedStarIdx = -1;
    this.instrumentalStep = 0;
    this.lastActiveWordKey = '';
    this.comets.length = 0;

    return CONSTELLATIONS[next];
  }

  nextConstellation() {
    const base = this.transition ? this.transition.toIndex : this.heroIndex;
    return this.rotateToConstellation(base + 1);
  }

  prevConstellation() {
    const base = this.transition ? this.transition.toIndex : this.heroIndex;
    return this.rotateToConstellation(base - 1);
  }

  getCurrentConstellation() {
    const idx = this.transition ? this.transition.toIndex : this.heroIndex;
    return CONSTELLATIONS[idx];
  }

  toggleLabels() {
    this.showLabels = !this.showLabels;
    return this.showLabels;
  }

  setFreeExplore(enabled) {
    const next = Boolean(enabled);
    this.settings.freeExplore = next;
    this.dragVelocity.x = 0;
    this.dragVelocity.y = 0;
    this.isDragging = false;
    if (next) {
      this.transition = null;
    } else {
      this.rotateToConstellation(this.heroIndex);
    }
  }

  setDragging(dragging) {
    this.isDragging = Boolean(dragging);
    if (this.isDragging) {
      this.dragVelocity.x = 0;
      this.dragVelocity.y = 0;
    }
  }

  panBy(dx, dy, dtSec = 0.016) {
    const scale = 1.65 / Math.max(240, this.lastDomeRadius);
    const yawAngle = dx * scale;
    const pitchAngle = -dy * scale;
    const qYaw = quatFromAxisAngle([0, 1, 0], yawAngle);
    const qPitch = quatFromAxisAngle([1, 0, 0], pitchAngle);
    this.qCamera = quatNormalize(quatMul(quatMul(qYaw, qPitch), this.qCamera));
    this.transition = null;

    const invDt = 1 / Math.max(0.008, dtSec);
    const vx = clamp(yawAngle * invDt, -3.5, 3.5);
    const vy = clamp(pitchAngle * invDt, -3.5, 3.5);
    this.dragVelocity.x = this.dragVelocity.x * 0.55 + vx * 0.45;
    this.dragVelocity.y = this.dragVelocity.y * 0.55 + vy * 0.45;
  }

  getNearestConstellationIndex() {
    const m = quatToMat3(this.qCamera, this.rotMat);
    const m20 = m[6], m21 = m[7], m22 = m[8];
    let bestIdx = 0;
    let bestZ = -Infinity;
    for (let i = 0; i < this.skyConstellations.length; i++) {
      const c = this.skyConstellations[i].centerDir;
      const z = m20 * c[0] + m21 * c[1] + m22 * c[2];
      if (z > bestZ) {
        bestZ = z;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  _pruneSpriteMap(map, maxSize = 64) {
    if (map.size >= maxSize) {
      const oldestKey = map.keys().next().value;
      if (oldestKey !== undefined) map.delete(oldestKey);
    }
  }

  _getGlowSprite(hex) {
    const key = hex || '#cfe4ff';
    const existing = this.starSprites.get(key);
    if (existing) return existing;
    if (typeof document === 'undefined') return null;
    this._pruneSpriteMap(this.starSprites, 72);
    const off = this._createOpticalGlowCanvas(key, 128, false);
    this.starSprites.set(key, off);
    return off;
  }

  _getBloomSprite(hex) {
    const key = hex || '#cfe4ff';
    const existing = this.bloomSprites.get(key);
    if (existing) return existing;
    if (typeof document === 'undefined') return null;
    this._pruneSpriteMap(this.bloomSprites, 72);
    const off = this._createOpticalGlowCanvas(key, 128, true);
    this.bloomSprites.set(key, off);
    return off;
  }

  _getFlareSprite(hex) {
    const key = hex || '#cfe4ff';
    const existing = this.flareSprites.get(key);
    if (existing) return existing;
    if (typeof document === 'undefined') return null;
    this._pruneSpriteMap(this.flareSprites, 64);

    const w = 256;
    const h = 32;
    const off = document.createElement('canvas');
    off.width = w;
    off.height = h;
    const octx = off.getContext('2d');

    const hGrad = octx.createLinearGradient(0, 0, w, 0);
    hGrad.addColorStop(0, 'rgba(0, 0, 0, 0)');
    hGrad.addColorStop(0.18, fastHexRgba(key, 0.12));
    hGrad.addColorStop(0.42, fastHexRgba(key, 0.50));
    hGrad.addColorStop(0.5, 'rgba(246, 249, 255, 0.84)');
    hGrad.addColorStop(0.58, fastHexRgba(key, 0.50));
    hGrad.addColorStop(0.82, fastHexRgba(key, 0.12));
    hGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    octx.fillStyle = hGrad;
    octx.fillRect(0, 0, w, h);

    // Vertically feather to a needle-sharp optical streak
    octx.globalCompositeOperation = 'destination-in';
    const vGrad = octx.createLinearGradient(0, 0, 0, h);
    vGrad.addColorStop(0, 'rgba(0, 0, 0, 0)');
    vGrad.addColorStop(0.38, 'rgba(0, 0, 0, 0.52)');
    vGrad.addColorStop(0.5, 'rgba(0, 0, 0, 1)');
    vGrad.addColorStop(0.62, 'rgba(0, 0, 0, 0.52)');
    vGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    octx.fillStyle = vGrad;
    octx.fillRect(0, 0, w, h);
    octx.globalCompositeOperation = 'source-over';

    this.flareSprites.set(key, off);
    return off;
  }

  _getGodraySprite(hex) {
    const key = hex || '#cfe4ff';
    const existing = this.godraySprites.get(key);
    if (existing) return existing;
    if (typeof document === 'undefined') return null;
    this._pruneSpriteMap(this.godraySprites, 64);

    const w = 256;
    const h = 72;
    const off = document.createElement('canvas');
    off.width = w;
    off.height = h;
    const octx = off.getContext('2d');

    const cy = h * 0.5;
    const rays = [
      { ang: -0.07, halfH: 22, a0: 0.36 },
      { ang: 0.0, halfH: 30, a0: 0.58 },
      { ang: 0.065, halfH: 20, a0: 0.32 },
    ];
    for (let i = 0; i < rays.length; i++) {
      const r = rays[i];
      octx.save();
      octx.translate(0, cy);
      octx.rotate(r.ang);
      const grad = octx.createLinearGradient(0, 0, w, 0);
      grad.addColorStop(0, fastHexRgba(key, r.a0));
      grad.addColorStop(0.28, fastHexRgba(key, r.a0 * 0.45));
      grad.addColorStop(0.7, fastHexRgba(key, r.a0 * 0.12));
      grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      octx.fillStyle = grad;
      octx.beginPath();
      octx.moveTo(0, -3);
      octx.lineTo(w, -r.halfH);
      octx.lineTo(w, r.halfH);
      octx.lineTo(0, 3);
      octx.closePath();
      octx.fill();
      octx.restore();
    }

    // Soft vertical edge vignette so shafts never clip against canvas bounds
    octx.globalCompositeOperation = 'destination-in';
    const mask = octx.createLinearGradient(0, 0, 0, h);
    mask.addColorStop(0, 'rgba(0, 0, 0, 0)');
    mask.addColorStop(0.26, 'rgba(0, 0, 0, 0.85)');
    mask.addColorStop(0.5, 'rgba(0, 0, 0, 1)');
    mask.addColorStop(0.74, 'rgba(0, 0, 0, 0.85)');
    mask.addColorStop(1, 'rgba(0, 0, 0, 0)');
    octx.fillStyle = mask;
    octx.fillRect(0, 0, w, h);
    octx.globalCompositeOperation = 'source-over';

    this.godraySprites.set(key, off);
    return off;
  }

  _drawStarSprite(ctx, x, y, radius, color, alpha) {
    if (alpha <= 0.005 || radius <= 0.2) return;
    const sprite = this._getGlowSprite(color);
    if (!sprite) return;
    const d = radius * 2;
    ctx.globalAlpha = alpha > 1 ? 1 : alpha;
    ctx.drawImage(sprite, x - radius, y - radius, d, d);
    ctx.globalAlpha = 1;
  }

  _drawBloomSprite(ctx, x, y, radius, color, alpha) {
    if (alpha <= 0.004 || radius <= 0.4) return;
    const sprite = this._getBloomSprite(color);
    if (!sprite) return;
    const d = radius * 2;
    ctx.globalAlpha = alpha > 1 ? 1 : alpha;
    ctx.drawImage(sprite, x - radius, y - radius, d, d);
    ctx.globalAlpha = 1;
  }

  _drawFlareSprite(ctx, x, y, halfW, halfH, color, alpha) {
    if (alpha <= 0.006 || halfW <= 2) return;
    const sprite = this._getFlareSprite(color);
    if (!sprite) return;
    ctx.globalAlpha = alpha > 1 ? 1 : alpha;
    ctx.drawImage(sprite, x - halfW, y - halfH, halfW * 2, halfH * 2);
    ctx.globalAlpha = 1;
  }

  _drawTaperedSpikes(ctx, x, y, len, thick, colorStyle, diagonal) {
    const drawDiamond = (l, t) => {
      ctx.beginPath();
      if (diagonal) {
        const dl = l * 0.7071;
        const dt = t * 0.7071;
        ctx.moveTo(x - dl, y - dl);
        ctx.lineTo(x, y - dt * 1.35);
        ctx.lineTo(x + dl, y - dl);
        ctx.lineTo(x + dt * 1.35, y);
        ctx.lineTo(x + dl, y + dl);
        ctx.lineTo(x, y + dt * 1.35);
        ctx.lineTo(x - dl, y + dl);
        ctx.lineTo(x - dt * 1.35, y);
      } else {
        ctx.moveTo(x - l, y);
        ctx.lineTo(x - t, y - t);
        ctx.lineTo(x, y - l);
        ctx.lineTo(x + t, y - t);
        ctx.lineTo(x + l, y);
        ctx.lineTo(x + t, y + t);
        ctx.lineTo(x, y + l);
        ctx.lineTo(x - t, y + t);
      }
      ctx.closePath();
      ctx.fill();
    };

    const prevAlpha = ctx.globalAlpha;
    ctx.fillStyle = colorStyle;
    // Soft outer optical diffraction sheath + fine inner core filament
    ctx.globalAlpha = prevAlpha * 0.34;
    drawDiamond(len * 1.06, thick * 1.45);
    ctx.globalAlpha = prevAlpha * 0.82;
    drawDiamond(len * 0.88, thick * 0.65);
    ctx.globalAlpha = prevAlpha;
  }

  _getBloomStrength() {
    if (!this.settings.showBloomGodrays) return 0;
    return clamp(this.settings.bloomStrength ?? 1.0, 0, 2.0);
  }

  _drawVolumetricGodrays(ctx, heroSky, proj, fadeIn, dt, nowSec, frameState) {
    const bloomAmt = this._getBloomStrength();
    const fx = this.settings.effectsIntensity;
    if (bloomAmt <= 0.02 || fx <= 0.08 || fadeIn <= 0.04 || !proj || proj.length === 0) return;

    const hero = heroSky.constellation;
    const activeStarIdx =
      frameState.hasSyncedLyrics && frameState.activeWordIndex >= 0
        ? hero.sequence[frameState.activeWordIndex % hero.sequence.length]
        : -1;

    let target = activeStarIdx >= 0 ? proj[activeStarIdx] : null;
    if (!target || target.z <= 0.04) {
      let bestScore = -Infinity;
      for (let i = 0; i < proj.length; i++) {
        const s = proj[i];
        if (s.z <= 0.04) continue;
        const score = (this.starGlow[i] || 0) * 2.5 + (4.5 - s.mag) * 0.45;
        if (score > bestScore) {
          bestScore = score;
          target = s;
        }
      }
    }
    if (!target) return;

    const anchor = this._godrayAnchor;
    if (!anchor.hasPos) {
      anchor.x = target.sx;
      anchor.y = target.sy;
      anchor.hasPos = true;
    } else {
      const k = expSmoothing(dt, 5.5);
      anchor.x += (target.sx - anchor.x) * k;
      anchor.y += (target.sy - anchor.y) * k;
    }

    const ax = anchor.x;
    const ay = anchor.y;
    const ms = this._musicState;
    const punch = ms.isIsolated ? ms.punch : clamp(this.audioEnergy.kick, 0, 1.3);
    const flow = ms.isIsolated ? ms.energy : clamp(this.audioEnergy.instrumental, 0, 1.3);
    const fxScale = clamp(fx, 0.25, 1.5) * clamp(bloomAmt, 0.15, 2.0);
    const rayCol = ms.accentHex || target.renderColor || this.theme.brand;

    ctx.save();
    ctx.globalCompositeOperation = 'screen';

    const auraR = (88 + punch * 48 + flow * 34) * clamp(bloomAmt, 0.3, 1.8) * clamp(fx, 0.35, 1.4);
    this._drawBloomSprite(
      ctx,
      ax,
      ay,
      auraR,
      rayCol,
      clamp((0.09 + punch * 0.08 + flow * 0.05) * fadeIn * clamp(bloomAmt, 0.2, 1.7), 0, 0.34)
    );

    const sprite = this._getGodraySprite(ms.accentHex || this.theme.brand);
    if (sprite) {
      const minDim = Math.min(this.width, this.height);
      const baseLen = minDim * (0.42 + clamp(bloomAmt, 0.2, 2.0) * 0.15 + punch * 0.10);
      const baseAlpha = clamp((0.042 + flow * 0.038 + punch * 0.032) * fadeIn * fxScale, 0, 0.22);

      for (let r = 0; r < 6; r++) {
        const ang = r * (Math.PI / 3) + Math.sin(nowSec * (0.14 + r * 0.025) + r * 1.3) * 0.24 + nowSec * 0.03;
        const len = baseLen * (0.78 + 0.28 * Math.sin(nowSec * 0.42 + r * 1.9));
        const thickness = len * 0.28;
        ctx.save();
        ctx.translate(ax, ay);
        ctx.rotate(ang);
        ctx.globalAlpha = baseAlpha * (0.65 + 0.35 * Math.cos(nowSec * 0.55 + r * 2.1));
        ctx.drawImage(sprite, 0, -thickness * 0.5, len, thickness);
        ctx.restore();
      }
    }

    ctx.restore();
    ctx.globalAlpha = 1;
  }

  _applyGlobalBloomAndGodrays(ctx, w, h, nowSec) {
    const bloomAmt = this._getBloomStrength();
    if (bloomAmt <= 0.02 || !this.canvas || typeof document === 'undefined') return;
    if (typeof this.canvas.width !== 'number' || this.canvas.width < 4 || this.canvas.height < 4) return;

    const aw = Math.max(32, Math.floor(w * 0.25));
    const ah = Math.max(24, Math.floor(h * 0.25));
    const bw = Math.max(16, Math.floor(w * 0.125));
    const bh = Math.max(12, Math.floor(h * 0.125));

    if (!this._bloomBufA) {
      this._bloomBufA = document.createElement('canvas');
      this._bloomBufCtxA = this._bloomBufA.getContext('2d');
      this._bloomBufB = document.createElement('canvas');
      this._bloomBufCtxB = this._bloomBufB.getContext('2d');
    }
    if (!this._bloomBufCtxA || !this._bloomBufCtxB) return;

    if (this._bloomBufA.width !== aw || this._bloomBufA.height !== ah) {
      this._bloomBufA.width = aw;
      this._bloomBufA.height = ah;
    }
    if (this._bloomBufB.width !== bw || this._bloomBufB.height !== bh) {
      this._bloomBufB.width = bw;
      this._bloomBufB.height = bh;
    }

    const bctxA = this._bloomBufCtxA;
    const bctxB = this._bloomBufCtxB;

    // 1. Downsample rendered sky scene into 1/4 buffer
    bctxA.globalCompositeOperation = 'source-over';
    bctxA.globalAlpha = 1;
    bctxA.clearRect(0, 0, aw, ah);
    bctxA.drawImage(this.canvas, 0, 0, this.canvas.width, this.canvas.height, 0, 0, aw, ah);

    // 2. Further downsample & 4-tap soften into 1/8 buffer (zero ctx.filter dependency, ultra-fast)
    bctxB.globalCompositeOperation = 'source-over';
    bctxB.clearRect(0, 0, bw, bh);
    bctxB.globalAlpha = 0.55;
    bctxB.drawImage(this._bloomBufA, 0, 0, aw, ah, 0, 0, bw, bh);
    bctxB.globalCompositeOperation = 'lighter';
    bctxB.globalAlpha = 0.22;
    bctxB.drawImage(this._bloomBufA, 0, 0, aw, ah, -1.2, 0, bw, bh);
    bctxB.drawImage(this._bloomBufA, 0, 0, aw, ah, 1.2, 0, bw, bh);
    bctxB.drawImage(this._bloomBufA, 0, 0, aw, ah, 0, -1.2, bw, bh);
    bctxB.drawImage(this._bloomBufA, 0, 0, aw, ah, 0, 1.2, bw, bh);
    bctxB.globalCompositeOperation = 'source-over';
    bctxB.globalAlpha = 1;

    // 3. Global Radial Godrays from tracked focal point across every star, planet, Moon, & nebula
    const focalX = this._godrayAnchor.hasPos ? this._godrayAnchor.x : w * 0.5;
    const focalY = this._godrayAnchor.hasPos ? this._godrayAnchor.y : h * 0.46;
    const ms = this._musicState;
    const rayPulse = 1 + ms.energy * 0.22 + (this._discoDropFlash || 0) * 0.35;
    const rayAlphaBase = clamp(0.11 * bloomAmt * rayPulse, 0, 0.32);

    ctx.save();
    ctx.setTransform(this.effectiveScale, 0, 0, this.effectiveScale, 0, 0);
    ctx.globalCompositeOperation = 'screen';

    for (let pass = 1; pass <= 5; pass++) {
      const s = 1 + pass * 0.048 * clamp(bloomAmt, 0.35, 1.7);
      const decay = 1 - pass * 0.14;
      ctx.globalAlpha = rayAlphaBase * decay;
      ctx.drawImage(
        this._bloomBufB,
        focalX - focalX * s,
        focalY - focalY * s,
        w * s,
        h * s
      );
    }

    // 4. Soft screen-blended global bloom (easy on the eyes, never clips harshly)
    const tightBloomAlpha = clamp(0.22 * bloomAmt + (this._discoDropFlash || 0) * 0.10, 0, 0.52);
    const wideBloomAlpha = clamp(0.18 * bloomAmt + ms.punch * 0.05 * bloomAmt, 0, 0.46);
    ctx.globalAlpha = tightBloomAlpha;
    ctx.drawImage(this._bloomBufA, 0, 0, w, h);
    ctx.globalAlpha = wideBloomAlpha;
    ctx.drawImage(this._bloomBufB, 0, 0, w, h);

    if (ms.accentHex && ms.energy > 0.16 && ms.isIsolated) {
      const tintAlpha = clamp(0.055 * ms.energy * clamp(bloomAmt, 0.25, 1.5), 0, 0.16);
      if (tintAlpha > 0.005) {
        ctx.fillStyle = fastHexRgba(ms.accentHex, tintAlpha);
        ctx.fillRect(0, 0, w, h);
      }
    } else if (this._discoDropFlash > 0.08 && this.settings.colorTheme === 'disco') {
      ctx.fillStyle = fastHexRgba(this.theme.brand, clamp(this._discoDropFlash * 0.08, 0, 0.12));
      ctx.fillRect(0, 0, w, h);
    }

    ctx.restore();
    ctx.globalAlpha = 1;
  }

  _drawChristmasEffects(ctx, dt, nowSec, w, h) {
    if (this.settings.colorTheme !== 'christmas' || this.snowCount <= 0) return;

    const ms = this._musicState;
    const windBoost = 1 + ms.energy * 0.55;
    const bloomAmt = this._getBloomStrength();

    // Subtle winter aurora shimmer near top & festive red/green glow corners
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    const topGlow = ctx.createLinearGradient(0, 0, 0, h * 0.34);
    topGlow.addColorStop(0, `rgba(52, 211, 153, ${0.045 + ms.energy * 0.03})`);
    topGlow.addColorStop(0.55, `rgba(255, 100, 116, ${0.025 + ms.punch * 0.02})`);
    topGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = topGlow;
    ctx.fillRect(0, 0, w, h * 0.34);

    for (let i = 0; i < this.snowCount; i++) {
      this.snowY[i] += this.snowSpeed[i] * dt * (0.85 + ms.energy * 0.35);
      this.snowX[i] += Math.sin(nowSec * 0.65 + this.snowPhase[i]) * this.snowDrift[i] * dt * windBoost;
      if (this.snowY[i] > 1.03) {
        this.snowY[i] = -0.03;
        this.snowX[i] = (this.snowX[i] + 0.37) % 1;
      }
      if (this.snowX[i] < -0.03) this.snowX[i] += 1.06;
      else if (this.snowX[i] > 1.03) this.snowX[i] -= 1.06;

      const sx = this.snowX[i] * w;
      const sy = this.snowY[i] * h;
      const layer = this.snowLayer[i];
      const sprite = this._getSnowflakeSprite(this.snowTint[i]);
      if (!sprite) continue;
      const rad = this.snowSize[i] * (1 + bloomAmt * 0.12);
      const alpha = (0.30 + layer * 0.18) * (0.8 + 0.2 * Math.sin(nowSec * 1.4 + this.snowPhase[i]));
      ctx.globalAlpha = clamp(alpha, 0.15, 0.78);
      ctx.drawImage(sprite, sx - rad, sy - rad, rad * 2, rad * 2);
    }
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  _drawEyeComfortVignette(ctx, w, h) {
    if (this._vignetteW !== w || this._vignetteH !== h || !this._vignetteGrad) {
      this._vignetteW = w;
      this._vignetteH = h;
      const rOuter = Math.hypot(w * 0.5, h * 0.5);
      const g = ctx.createRadialGradient(w * 0.5, h * 0.48, rOuter * 0.52, w * 0.5, h * 0.48, rOuter * 1.02);
      g.addColorStop(0, 'rgba(0, 0, 0, 0)');
      g.addColorStop(0.74, 'rgba(0, 0, 0, 0.10)');
      g.addColorStop(1, 'rgba(0, 0, 0, 0.34)');
      this._vignetteGrad = g;
    }
    ctx.fillStyle = this._vignetteGrad;
    ctx.fillRect(0, 0, w, h);
  }

  _projectSkyConstellation(sky, m, cx, cy, domeRadius) {
    const pts = sky.projPool;
    const flat = sky.starDirsFlat;
    const m00 = m[0], m01 = m[1], m02 = m[2];
    const m10 = m[3], m11 = m[4], m12 = m[5];
    const m20 = m[6], m21 = m[7], m22 = m[8];

    for (let i = 0, j = 0; i < pts.length; i++, j += 3) {
      const dx = flat[j], dy = flat[j + 1], dz = flat[j + 2];
      const vz = m20 * dx + m21 * dy + m22 * dz;
      const p = pts[i];
      p.z = vz;
      if (vz > -0.22) {
        const vx = m00 * dx + m01 * dy + m02 * dz;
        const vy = m10 * dx + m11 * dy + m12 * dz;
        const k = domeRadius / (1 + (vz < 1.22 ? (1 - vz) * 0.28 : -0.0616));
        p.sx = cx + vx * k;
        p.sy = cy + vy * k;
      }
    }
    return pts;
  }

  _spawnShootingStar(nowSec) {
    const startX = Math.random() * this.width * 0.8 + this.width * 0.1;
    const startY = Math.random() * this.height * 0.35 + this.height * 0.05;
    const angle = Math.PI * 0.15 + Math.random() * (Math.PI * 0.25);
    const speed = 540 + Math.random() * 400;
    this.shootingStars.push({
      x: startX,
      y: startY,
      vx: Math.cos(angle) * speed * (Math.random() > 0.5 ? 1 : -1),
      vy: Math.sin(angle) * speed,
      life: 0,
      maxLife: 0.65 + Math.random() * 0.35,
      length: 80 + Math.random() * 70,
    });
    this.nextShootingStarAt = nowSec + 6.5 + Math.random() * 10;
  }

  _spawnEmberBurst(x, y, color) {
    const fx = this.settings.effectsIntensity;
    if (fx <= 0.05 || this.embers.length >= 64) return;
    const count = Math.round(7 + fx * 4);
    for (let i = 0; i < count; i++) {
      const ang = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.45;
      const spd = (24 + Math.random() * 52) * (0.7 + fx * 0.35);
      this.embers.push({
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        size: 0.8 + Math.random() * 1.4,
        life: 0,
        maxLife: 0.55 + Math.random() * 0.45,
        color,
      });
    }
  }

  render(frameState) {
    const tRenderStart = performance.now();
    const nowMs = tRenderStart;
    const dt = clamp((nowMs - this.lastFrameTime) / 1000, 0.001, 0.05);
    this.lastFrameTime = nowMs;
    const nowSec = nowMs * 0.001;

    if (frameState.isPlaying) {
      this.pausedIdleSec = 0;
    } else {
      this.pausedIdleSec += dt;
    }

    this.hitTargets.length = 0;
    this.collectHitTargets =
      Boolean(this.settings.hoverInspector) &&
      (nowMs <= this.pointerActiveUntil || Boolean(this.hoveredTarget));

    if (nowSec - this.lastEphemerisAt >= 30) {
      this.lastEphemerisAt = nowSec;
      const nowDate = new Date();
      this.solarSystem = computeLiveSolarSystem(nowDate);
      this.spacecraft = computeSpacecraft(nowDate, this.solarSystem);
    }

    const ctx = this.ctx;
    if (!ctx) return;
    const w = this.width;
    const h = this.height;
    const simDt = dt < 0.05 ? dt : 0.05;

    this.bottomClearY = frameState.bottomClearY;
    const react = clamp(this.settings.audioReactivity ?? 1.0, 0, 2);
    const rawAudio = frameState.audio || { bass: 0, mid: 0, treble: 0, rms: 0, beat: 0, kick: 0, instrumental: 0 };
    const aLerp = expSmoothing(dt, 18);
    this.audioEnergy.bass += (rawAudio.bass * react - this.audioEnergy.bass) * aLerp;
    this.audioEnergy.mid += (rawAudio.mid * react - this.audioEnergy.mid) * aLerp;
    this.audioEnergy.treble += (rawAudio.treble * react - this.audioEnergy.treble) * aLerp;
    this.audioEnergy.rms += (rawAudio.rms * react - this.audioEnergy.rms) * aLerp;
    this.audioEnergy.beat += (rawAudio.beat * react - this.audioEnergy.beat) * expSmoothing(dt, 24);
    this.audioEnergy.guitar += ((rawAudio.guitar || 0) * react - this.audioEnergy.guitar) * expSmoothing(dt, 20);
    this.audioEnergy.snare += ((rawAudio.snare || 0) * react - this.audioEnergy.snare) * expSmoothing(dt, 28);
    this.audioEnergy.hihat += ((rawAudio.hihat || 0) * react - this.audioEnergy.hihat) * expSmoothing(dt, 30);
    this.audioEnergy.vocal += (Math.min(1.5, (rawAudio.vocal || 0) * 2.0) * react - this.audioEnergy.vocal) * expSmoothing(dt, 16);
    this.audioEnergy.drop += ((rawAudio.drop || 0) * react - this.audioEnergy.drop) * expSmoothing(dt, 32);

    const kickTarget = (rawAudio.kick !== undefined ? rawAudio.kick : rawAudio.beat) * react;
    const instTarget =
      (rawAudio.instrumental !== undefined
        ? rawAudio.instrumental
        : rawAudio.mid * 0.5 + rawAudio.bass * 0.3) * react;
    const kickLerp = expSmoothing(dt, kickTarget > this.audioEnergy.kick ? 42 : 11);
    const instLerp = expSmoothing(dt, instTarget > this.audioEnergy.instrumental ? 22 : 8);
    this.audioEnergy.kick += (kickTarget - this.audioEnergy.kick) * kickLerp;
    this.audioEnergy.instrumental += (instTarget - this.audioEnergy.instrumental) * instLerp;

    this._updateDynamicTheme(dt, nowSec, Boolean(frameState.isPlaying));
    const musicState = this._computeMusicState();

    // 1. Sky void background (pure pitch-black or dark theme void)
    ctx.fillStyle = this.theme.bg;
    ctx.fillRect(0, 0, w, h);

    const punchSource = musicState.isIsolated ? musicState.punch : kickTarget;
    const clampedPunch = clamp(punchSource, 0, 1.4);
    const kickImpulse = clamp(clampedPunch - this.prevKickRaw, 0, 1);
    this.prevKickRaw = this.prevKickRaw * 0.45 + clampedPunch * 0.55;
    if (kickImpulse > 0.14 && !this.isDragging) {
      this.kickBobVel += kickImpulse * 42;
      this.kickZoomPulse = Math.max(this.kickZoomPulse, kickImpulse * 0.85);
    }
    this.kickBobVel += (-72 * this.kickBobY - 15 * this.kickBobVel) * simDt;
    this.kickBobY = clamp(this.kickBobY + this.kickBobVel * simDt, -10, 14);
    this.kickZoomPulse *= Math.exp(-dt * 7.5);

    const targetMotionEnv = this.isDragging ? 0 : (frameState.isPlaying ? 1.0 : 0.48);
    this.ambientMotionEnv += (targetMotionEnv - this.ambientMotionEnv) * expSmoothing(dt, 3.2);

    const bobX = (Math.sin(nowSec * 0.37) * 5.5 + Math.cos(nowSec * 0.23) * 3.0) * this.ambientMotionEnv;
    const bobY = (Math.cos(nowSec * 0.43) * 6.5 + Math.sin(nowSec * 0.19) * 3.5) * this.ambientMotionEnv + this.kickBobY;
    const cx = w * 0.5 + bobX;
    const cy = h * 0.48 + bobY;
    this.lastCx = cx;
    this.lastCy = cy;

    const minDim = w < h ? w : h;
    const targetZoom = clamp(this.settings.zoom ?? 1.0, 0.45, 2.4);
    this.currentZoom += (targetZoom - this.currentZoom) * expSmoothing(dt, 10);
    const domeRadius =
      ((minDim * 0.30) / CONSTELLATION_ANGULAR_RADIUS) *
      this.currentZoom *
      (1 + this.kickZoomPulse * 0.014);
    this.lastDomeRadius = domeRadius;

    if (
      musicState.punch > 0.65 &&
      nowSec - this.lastBeatShootingStarAt > 3.2 &&
      this.settings.effectsIntensity > 0.2
    ) {
      this.lastBeatShootingStarAt = nowSec;
      this._spawnShootingStar(nowSec);
    }

    // 2. Smooth Quaternion SLERP camera update
    if (this.transition) {
      const speed = clamp(this.settings.rotationSpeed, 0.4, 2.5);
      this.transition.progress = Math.min(1, this.transition.progress + (dt * speed) / this.transition.duration);
      const eased = easeInOutQuart(this.transition.progress);
      this.qCamera = quatSlerp(this.transition.qFrom, this.transition.qTo, eased);

      if (this.transition.progress >= 1) {
        this.heroIndex = this.transition.toIndex;
        this.qCamera = [...this.skyConstellations[this.heroIndex].qTarget];
        this.transition = null;
      }
    } else if (this.settings.freeExplore && !this.isDragging) {
      const speedMag = Math.hypot(this.dragVelocity.x, this.dragVelocity.y);
      if (speedMag > 0.002) {
        const qYaw = quatFromAxisAngle([0, 1, 0], this.dragVelocity.x * dt);
        const qPitch = quatFromAxisAngle([1, 0, 0], this.dragVelocity.y * dt);
        this.qCamera = quatNormalize(quatMul(quatMul(qYaw, qPitch), this.qCamera));
        const damp = Math.exp(-dt * 5.2);
        this.dragVelocity.x *= damp;
        this.dragVelocity.y *= damp;
      } else {
        this.dragVelocity.x = 0;
        this.dragVelocity.y = 0;
      }
    }

    // Build single 3x3 rotation matrix for this frame with smooth 3-axis ambient drift
    const inst = clamp(this.audioEnergy.instrumental, 0, 1.3);
    const driftScale = this.ambientMotionEnv * (1 + inst * 0.35);
    const halfZ = (Math.sin(nowSec * 0.21) * 0.014 + Math.sin(nowSec * 0.09) * 0.008) * driftScale * 0.5;
    const halfX = (Math.cos(nowSec * 0.16) * 0.010 + Math.sin(nowSec * 0.27) * 0.005) * driftScale * 0.5;
    const halfY = (Math.sin(nowSec * 0.13) * 0.011 + Math.cos(nowSec * 0.31) * 0.004) * driftScale * 0.5;
    this._qBreathZ[2] = Math.sin(halfZ);
    this._qBreathZ[3] = Math.cos(halfZ);
    this._qBreathX[0] = Math.sin(halfX);
    this._qBreathX[3] = Math.cos(halfX);
    this._qBreathY[1] = Math.sin(halfY);
    this._qBreathY[3] = Math.cos(halfY);
    quatMulInto(this._qTemp, this._qBreathZ, this._qBreathX);
    quatMulInto(this._qTemp2, this._qTemp, this._qBreathY);
    quatMulInto(this._qRender, this._qTemp2, this.qCamera);
    const m = quatToMat3(this._qRender, this.rotMat);

    // 3. Batched 3D hemisphere starfield + Milky Way band (subtle 0.62x parallax against foreground bobbing)
    const bgCx = w * 0.5 + bobX * 0.62;
    const bgCy = h * 0.48 + bobY * 0.62;
    this._drawSphereBackgroundStars(ctx, nowSec, bgCx, bgCy, domeRadius, m);

    if (this.settings.showEquator) {
      this._drawCelestialEquator(ctx, m, cx, cy, domeRadius);
    }

    // 3b. Deep-sky objects
    if (this.settings.showDeepSky) {
      this._drawDeepSkyObjects(ctx, m, cx, cy, domeRadius, nowSec);
    }

    // 4. Shooting stars
    if (nowSec >= this.nextShootingStarAt) {
      this._spawnShootingStar(nowSec);
    }
    if (this.shootingStars.length > 0) {
      this._drawShootingStars(ctx, dt);
    }

    // 5. Frustum-culled & batched ambient constellations
    this._drawAllAmbientConstellations(ctx, m, cx, cy, domeRadius, nowSec);

    // 5b. Live Solar System bodies & spacecraft
    if (this.settings.showDeepSky) {
      this._drawSolarSystem(ctx, m, cx, cy, domeRadius);
    }
    if (this.settings.showSatellites) {
      this._drawSpacecraftAndSatellites(ctx, m, cx, cy, domeRadius, nowSec);
    }

    // 6. Active & transitioning hero constellations + bridge stars
    let titleHero = null;
    let titleAlpha = 0;
    let wordBubbleAlpha = 0;
    if (this.transition) {
      const fromSky = this.skyConstellations[this.transition.fromIndex];
      const toSky = this.skyConstellations[this.transition.toIndex];
      const outProj = this._projectSkyConstellation(fromSky, m, cx, cy, domeRadius);
      const inProj = this._projectSkyConstellation(toSky, m, cx, cy, domeRadius);

      const fc = fromSky.centerDir;
      const tc = toSky.centerDir;
      const outZ = m[6] * fc[0] + m[7] * fc[1] + m[8] * fc[2];
      const inZ = m[6] * tc[0] + m[7] * tc[1] + m[8] * tc[2];

      const outAlpha = clamp((1 - this.transition.progress * 0.92) * clamp((outZ + 0.1) * 1.5, 0, 1), 0, 1);
      const inAlpha = clamp(easeOutCubic(this.transition.progress) * clamp((inZ + 0.15) * 1.5, 0, 1), 0, 1);

      if (outAlpha > 0.02) {
        this._drawSingleAmbientConstellation(ctx, fromSky, outProj, outAlpha * 1.35, nowSec);
      }

      const bridgeProj = this._projectBridgeStars(this.transition, m, cx, cy, domeRadius);
      this._updateTransitionIgnition(dt, nowSec, outProj, bridgeProj, toSky.constellation, inProj, cx, cy, frameState);
      this._drawBridgeConstellation(ctx, this.transition, outProj, bridgeProj, inProj, outAlpha, inAlpha, nowSec);
      this._drawVolumetricGodrays(ctx, toSky, inProj, Math.max(inAlpha, 0.25), dt, nowSec, frameState);
      this._drawHeroConstellation(ctx, toSky, inProj, Math.max(inAlpha, 0.25), nowSec, frameState);
      if (this.comets.length > 0) this._drawComets(ctx, dt);
      if (this.embers.length > 0) this._drawEmbers(ctx, dt);
      if (this.ripples.length > 0) this._drawRipples(ctx, dt);

      wordBubbleAlpha = Math.max(inAlpha, 0.88);
      if (this.showLabels && inAlpha > 0.28) {
        titleHero = toSky.constellation;
        titleAlpha = inAlpha;
      }
    } else {
      const heroSky = this.skyConstellations[this.heroIndex];
      const hc = heroSky.centerDir;
      const heroZ = m[6] * hc[0] + m[7] * hc[1] + m[8] * hc[2];
      const projected = this._projectSkyConstellation(heroSky, m, cx, cy, domeRadius);

      this._updateLyricIgnition(dt, nowSec, heroSky.constellation, projected, cx, cy, frameState);
      if (heroZ > -0.14) {
        const heroLimb = clamp((heroZ + 0.12) * 1.45, 0, 1);
        this._drawVolumetricGodrays(ctx, heroSky, projected, heroLimb, dt, nowSec, frameState);
        this._drawHeroConstellation(ctx, heroSky, projected, heroLimb, nowSec, frameState);
      }
      if (this.comets.length > 0) this._drawComets(ctx, dt);
      if (this.embers.length > 0) this._drawEmbers(ctx, dt);
      if (this.ripples.length > 0) this._drawRipples(ctx, dt);

      wordBubbleAlpha = heroZ > 0.05 ? 1 : 0;
      if (this.showLabels) {
        const titleConst = this.settings.freeExplore
          ? this.skyConstellations[this.getNearestConstellationIndex()].constellation
          : heroSky.constellation;
        if (this.settings.freeExplore || heroZ > 0.25) {
          titleHero = titleConst;
          titleAlpha = 1;
        }
      }
    }

    // 6b. Christmas snowfall & global post-process Bloom & Radial Godrays (before crisp typography)
    this._drawChristmasEffects(ctx, dt, nowSec, w, h);
    this._applyGlobalBloomAndGodrays(ctx, w, h, nowSec);
    this._drawEyeComfortVignette(ctx, w, h);

    if (this.wordBubbles.size > 0) {
      this._drawWordBubbles(ctx, dt, wordBubbleAlpha, frameState);
    }
    if (titleHero) {
      const labelY = cy + minDim * 0.30 * clamp(this.currentZoom, 0.65, 1.28) + 34;
      this._drawConstellationTitle(ctx, titleHero, cx, labelY, titleAlpha, cy, minDim, frameState.bottomClearY);
    }

    // 7. Subtle Hover Star Inspector reticle
    if (this.settings.hoverInspector && this.hoveredTarget) {
      this._drawHoverReticle(ctx, this.hoveredTarget, nowSec);
    }

    // 8. Adaptive resolution governor for software rasterizers / ultra-high-res screens
    const costMs = performance.now() - tRenderStart;
    this.emaCostMs = this.emaCostMs * 0.9 + costMs * 0.1;
    if (this.emaCostMs > 12.0 && this.renderScale > 0.72) {
      this.slowFrames += 1;
      this.fastFrames = 0;
      if (this.slowFrames >= 36) {
        this.slowFrames = 0;
        this.renderScale = Math.max(0.72, Math.round((this.renderScale - 0.14) * 100) / 100);
        this._applyCanvasScale();
      }
    } else if (this.emaCostMs < 4.5 && this.renderScale < 1.0) {
      this.fastFrames += 1;
      this.slowFrames = 0;
      if (this.fastFrames >= 120) {
        this.fastFrames = 0;
        this.renderScale = Math.min(1.0, Math.round((this.renderScale + 0.14) * 100) / 100);
        this._applyCanvasScale();
      }
    } else {
      this.slowFrames = 0;
      this.fastFrames = 0;
    }
  }

  _initCelestialEquator() {
    this.equatorDirs = new Float32Array(EQUATOR_SEGMENTS * 3);
    for (let i = 0; i < EQUATOR_SEGMENTS; i++) {
      const ra = (i / EQUATOR_SEGMENTS) * Math.PI * 2;
      const o = i * 3;
      this.equatorDirs[o] = Math.cos(ra);
      this.equatorDirs[o + 1] = Math.sin(ra);
      this.equatorDirs[o + 2] = 0;
    }

    this.equatorTicks = new Float32Array(24 * 6);
    this.equatorLabels = [];
    for (let h = 0; h < 24; h++) {
      const decSpan = h % 6 === 0 ? 1.35 : 0.9;
      const a = raDecToVec3(h, -decSpan);
      const b = raDecToVec3(h, decSpan);
      const o = h * 6;
      this.equatorTicks[o] = a[0];
      this.equatorTicks[o + 1] = a[1];
      this.equatorTicks[o + 2] = a[2];
      this.equatorTicks[o + 3] = b[0];
      this.equatorTicks[o + 4] = b[1];
      this.equatorTicks[o + 5] = b[2];
      if (h % 2 === 0) {
        this.equatorLabels.push({
          text: `${h}h`,
          dir: raDecToVec3(h, 2.1),
        });
      }
    }
  }

  _drawSphereBackgroundStars(ctx, nowSec, cx, cy, domeRadius, m) {
    const bright = this.settings.starBrightness;
    const ms = this._musicState;
    const bloomAmt = this._getBloomStrength();
    const sparkleEnergy = ms.isIsolated ? ms.energy : ms.isMultiband ? this.audioEnergy.hihat : this.audioEnergy.treble;
    const bodyEnergy = ms.isIsolated ? ms.punch : ms.isMultiband ? this.audioEnergy.kick : this.audioEnergy.kick;
    const trebleBoost = 1 + clamp(this.audioEnergy.instrumental * 0.24 + sparkleEnergy * 0.28, 0, 0.72);
    const bassBoost = 1 + clamp(bodyEnergy * 0.28 + this.audioEnergy.bass * 0.06, 0, 0.42);
    const alphaMult = (0.55 + bright * 0.40) * trebleBoost;
    const sizeMult = (0.85 + bright * 0.15) * bassBoost;

    const m00 = m[0], m01 = m[1], m02 = m[2];
    const m10 = m[3], m11 = m[4], m12 = m[5];
    const m20 = m[6], m21 = m[7], m22 = m[8];

    const w = this.width + 8;
    const h = this.height + 8;

    // Luminous Milky Way dust clouds & Great Rift dark dust wisps behind background starfield
    if (this.mwCloudCount > 0 && (bloomAmt > 0.02 || this.settings.effectsIntensity > 0.1)) {
      const mwGlow = bloomAmt > 0.02 ? clamp(0.45 + bloomAmt * 0.55, 0.35, 1.55) : 0.35;
      const mwBoost = (0.70 + bright * 0.32) * mwGlow * (1 + clamp(ms.energy * 0.22, 0, 0.35));
      const palette = this.theme.palette;
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      for (let i = 0; i < this.mwCloudCount; i++) {
        const dx = this.mwCloudDirX[i];
        const dy = this.mwCloudDirY[i];
        const dz = this.mwCloudDirZ[i];
        const vz = m20 * dx + m21 * dy + m22 * dz;
        if (vz <= -0.1) continue;
        const k = domeRadius / (1 + (vz < 1.22 ? (1 - vz) * 0.28 : -0.0616));
        const sx = cx + (m00 * dx + m01 * dy + m02 * dz) * k;
        const sy = cy + (m10 * dx + m11 * dy + m12 * dz) * k;
        const rad = domeRadius * this.mwCloudSize[i];
        if (sx + rad < 0 || sx - rad > w || sy + rad < 0 || sy - rad > h) continue;
        const limb = clamp((vz + 0.1) * 1.4, 0, 1);
        const cloudTint = (ms.isMultiband && this.audioEnergy.bass > 0.32 && i % 3 === 0)
          ? '#ff6b7a'
          : (ms.isIsolated && ms.accentHex && i % 2 === 0 ? ms.accentHex : (palette[this.mwCloudColorIdx[i]] || this.theme.brand));
        this._drawBloomSprite(
          ctx,
          sx,
          sy,
          rad,
          cloudTint,
          clamp(this.mwCloudAlpha[i] * limb * mwBoost, 0, 0.20)
        );
      }
      ctx.restore();

      // Dark Great Rift dust lanes across galactic equator for realistic Milky Way depth
      if (this.mwRiftCount > 0) {
        for (let i = 0; i < this.mwRiftCount; i++) {
          const dx = this.mwRiftDirX[i];
          const dy = this.mwRiftDirY[i];
          const dz = this.mwRiftDirZ[i];
          const vz = m20 * dx + m21 * dy + m22 * dz;
          if (vz <= -0.05) continue;
          const k = domeRadius / (1 + (vz < 1.22 ? (1 - vz) * 0.28 : -0.0616));
          const sx = cx + (m00 * dx + m01 * dy + m02 * dz) * k;
          const sy = cy + (m10 * dx + m11 * dy + m12 * dz) * k;
          const rad = domeRadius * this.mwRiftSize[i];
          if (sx + rad < 0 || sx - rad > w || sy + rad < 0 || sy - rad > h) continue;
          const limb = clamp((vz + 0.05) * 1.5, 0, 1);
          ctx.fillStyle = BLACK_RGBA[alphaIdx(0.24 * limb)];
          ctx.beginPath();
          ctx.arc(sx, sy, rad, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    const dirX = this.bgDirX;
    const dirY = this.bgDirY;
    const dirZ = this.bgDirZ;
    const sizes = this.bgSize;
    const alphas = this.bgAlpha;
    const phases = this.bgPhase;
    const speeds = this.bgSpeed;
    const cIdxs = this.bgColorIdx;
    const buckets = this.bgBuckets;
    const counts = this.bgBucketCounts;
    counts.fill(0);

    const hihatTint = (ms.isMultiband && this.audioEnergy.hihat > 0.28)
      ? '#5eead4'
      : (ms.isIsolated ? ms.accentHex : null);

    for (let i = 0, n = this.bgCount; i < n; i++) {
      const dx = dirX[i], dy = dirY[i], dz = dirZ[i];
      const vz = m20 * dx + m21 * dy + m22 * dz;
      if (vz <= 0.02) continue;

      const k = domeRadius / (1 + (vz < 1.22 ? (1 - vz) * 0.28 : -0.0616));
      const sx = cx + (m00 * dx + m01 * dy + m02 * dz) * k;
      if (sx < -8 || sx > w) continue;
      const sy = cy + (m10 * dx + m11 * dy + m12 * dz) * k;
      if (sy < -8 || sy > h) continue;

      const limbFade = vz > 0.377 ? 1 : (vz - 0.02) * 2.8;
      const twinkle = 0.58 + 0.42 * Math.sin(nowSec * speeds[i] + phases[i]);
      const alpha = clamp(alphas[i] * twinkle * limbFade * alphaMult, 0, 1);
      if (alpha < 0.03) continue;

      const r = sizes[i] * sizeMult;
      const cIdx = cIdxs[i];
      const starTint = hihatTint && i % 4 === 0 ? hihatTint : this.theme.palette[cIdx];

      if (r > 1.28) {
        this._drawStarSprite(ctx, sx, sy, r * 3.0, starTint, alpha * 0.50);
      }
      if (bloomAmt > 0.04 && r > 0.85) {
        this._drawBloomSprite(
          ctx,
          sx,
          sy,
          r * (3.6 + bloomAmt * 1.4),
          starTint,
          clamp(alpha * 0.16 * bloomAmt, 0, 0.38)
        );
      }

      const band = alpha < 0.32 ? 0 : alpha < 0.58 ? 1 : alpha < 0.82 ? 2 : 3;
      const bIdx = cIdx * 4 + band;
      const offset = counts[bIdx];
      const arr = buckets[bIdx];
      arr[offset] = sx - r;
      arr[offset + 1] = sy - r;
      arr[offset + 2] = r * 2;
      counts[bIdx] = offset + 3;
    }

    // Flush all 440 background stars in <= 20 batched Canvas path draws
    const palette = this.theme.palette;
    for (let cIdx = 0; cIdx < palette.length; cIdx++) {
      let styleSet = false;
      for (let band = 0; band < 4; band++) {
        const bIdx = cIdx * 4 + band;
        const len = counts[bIdx];
        if (len === 0) continue;
        if (!styleSet) {
          ctx.fillStyle = palette[cIdx];
          styleSet = true;
        }
        ctx.globalAlpha = BG_ALPHA_MULTS[band];
        const arr = buckets[bIdx];
        ctx.beginPath();
        for (let j = 0; j < len; j += 3) {
          ctx.rect(arr[j], arr[j + 1], arr[j + 2], arr[j + 2]);
        }
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }

  _drawAllAmbientConstellations(ctx, m, cx, cy, domeRadius, nowSec) {
    const activeIdx = this.transition ? this.transition.toIndex : this.heroIndex;
    const outgoingIdx = this.transition ? this.transition.fromIndex : -1;
    const nameThreshold = this.settings.freeExplore ? 0.28 : (this.currentZoom < 0.85 ? 0.32 : 0.45);
    const bright = this.settings.starBrightness;
    const lineMult = this.settings.lineOpacity;
    const starBrightMult = 0.6 + bright * 0.36;

    const m00 = m[0], m01 = m[1], m02 = m[2];
    const m10 = m[3], m11 = m[4], m12 = m[5];
    const m20 = m[6], m21 = m[7], m22 = m[8];
    const w = this.width;
    const h = this.height;
    const bgClearY = Number.isFinite(this.bottomClearY) ? this.bottomClearY : h - 60;

    const lineSegs = this.ambLineSegs;
    const lineCounts = this.ambLineCounts;
    lineCounts[0] = 0;
    lineCounts[1] = 0;
    lineCounts[2] = 0;

    const starBuckets = this.bgBuckets;
    const starCounts = this.bgBucketCounts;
    starCounts.fill(0);

    const labelsToDraw = [];

    for (let i = 0; i < this.skyConstellations.length; i++) {
      if (i === activeIdx || i === outgoingIdx) continue;
      const sky = this.skyConstellations[i];
      const cd = sky.centerDir;
      const cz = m20 * cd[0] + m21 * cd[1] + m22 * cd[2];
      if (cz <= -0.14) continue;

      // Fast O(1) screen-space bounding-circle frustum cull before projecting stars
      const ck = domeRadius / (1 + (cz < 1.22 ? (1 - cz) * 0.28 : -0.0616));
      const csx = cx + (m00 * cd[0] + m01 * cd[1] + m02 * cd[2]) * ck;
      const csy = cy + (m10 * cd[0] + m11 * cd[1] + m12 * cd[2]) * ck;
      const boundPx = ck * sky.boundScale + 40;
      if (csx + boundPx < 0 || csx - boundPx > w || csy + boundPx < 0 || csy - boundPx > h) {
        continue;
      }

      const proj = this._projectSkyConstellation(sky, m, cx, cy, domeRadius);
      const limbFade = clamp((cz + 0.12) * 1.45, 0, 1);

      // Batch edges into 1 of 3 sky-wide opacity bands
      const lBand = limbFade < 0.38 ? 0 : limbFade < 0.72 ? 1 : 2;
      let lArr = lineSegs[lBand];
      let lOff = lineCounts[lBand];
      const edgesFlat = sky.edgesFlat;
      for (let e = 0; e < edgesFlat.length; e += 2) {
        const pa = proj[edgesFlat[e]];
        const pb = proj[edgesFlat[e + 1]];
        if (pa.z <= -0.15 && pb.z <= -0.15) continue;
        if (lOff + 4 > lArr.length) {
          const grown = new Float32Array(lArr.length * 2);
          grown.set(lArr);
          lineSegs[lBand] = grown;
          lArr = grown;
        }
        lArr[lOff] = pa.sx;
        lArr[lOff + 1] = pa.sy;
        lArr[lOff + 2] = pb.sx;
        lArr[lOff + 3] = pb.sy;
        lOff += 4;
      }
      lineCounts[lBand] = lOff;

      let sumX = 0;
      let sumY = 0;
      let visibleCount = 0;
      const cObj = sky.constellation;

      const bloomAmt = this._getBloomStrength();
      for (let si = 0; si < proj.length; si++) {
        const s = proj[si];
        if (s.z <= 0.01) continue;
        const starLimb = (s.z > 0.41 ? 1 : (s.z - 0.01) * 2.5) * limbFade;
        const twinkle = 0.76 + 0.24 * Math.sin(nowSec * 1.4 + si * 1.7);
        const r = this._computeStarRadius(s.mag, false, bright);
        const alpha = clamp(0.36 * twinkle * starLimb * starBrightMult, 0, 0.90);

        if (starLimb > 0.25 && (r > 1.05 || s.mag < 2.4)) {
          this._drawStarSprite(ctx, s.sx, s.sy, r * 3.3, s.renderColor, alpha * 0.46);
          if (bloomAmt > 0.04) {
            this._drawBloomSprite(
              ctx,
              s.sx,
              s.sy,
              r * (4.4 + bloomAmt * 1.6),
              s.renderColor,
              clamp(alpha * 0.20 * bloomAmt, 0, 0.42)
            );
            if (s.mag < 1.25 && this.settings.effectsIntensity > 0.15) {
              this._drawTaperedSpikes(
                ctx,
                s.sx,
                s.sy,
                r * (4.4 + bloomAmt * 0.8),
                Math.max(0.65, r * 0.40),
                WHITE_RGBA[alphaIdx(clamp(alpha * 0.65, 0, 0.78))],
                false
              );
            }
          }
        }

        const cIdx = s.colorIdx;
        const band = alpha < 0.32 ? 0 : alpha < 0.58 ? 1 : alpha < 0.82 ? 2 : 3;
        const bIdx = cIdx * 4 + band;
        const sOff = starCounts[bIdx];
        const sArr = starBuckets[bIdx];
        if (sOff + 3 <= sArr.length) {
          sArr[sOff] = s.sx - r;
          sArr[sOff + 1] = s.sy - r;
          sArr[sOff + 2] = r * 2;
          starCounts[bIdx] = sOff + 3;
        }

        if (this.collectHitTargets && s.z > 0.08 && s.sx > -20 && s.sx < w + 20 && s.sy > -20 && s.sy < h + 20) {
          this.hitTargets.push({
            x: s.sx,
            y: s.sy,
            hitRadius: 13,
            priority: s.name ? 1.5 : 0.85,
            kind: cObj.name,
            name: s.fallbackAmbName,
            meta: s.metaAmbient,
            note: cObj.fact,
            color: s.renderColor || this.theme.brand,
            url: s.wikiUrl,
          });
        }

        sumX += s.sx;
        sumY += s.sy;
        visibleCount += 1;
      }

      if (this.showLabels && cz > nameThreshold && visibleCount > 0) {
        const avgX = sumX / visibleCount;
        const avgY = sumY / visibleCount;
        if (avgX > 80 && avgX < w - 80 && avgY > 60 && avgY + 24 < bgClearY) {
          labelsToDraw.push({ name: cObj.name, x: avgX, y: avgY + 24, alpha: clamp(0.14 * limbFade, 0, 0.22) });
        }
      }
    }

    // Flush all ambient constellation lines in <= 3 stroke calls total
    const ms = this._musicState;
    const ambPulse = 1 + clamp((ms.isIsolated ? ms.energy * 0.34 : this.audioEnergy.instrumental * 0.26 + this.audioEnergy.kick * 0.14), 0, 0.48);
    const bandAlphas = [
      0.022 * lineMult * ambPulse,
      0.052 * lineMult * ambPulse,
      0.086 * lineMult * ambPulse,
    ];
    const ambLineLut = this.themeLuts.ambLine;
    ctx.lineWidth = 0.85;
    for (let b = 0; b < 3; b++) {
      const len = lineCounts[b];
      if (len === 0) continue;
      ctx.strokeStyle = ambLineLut[alphaIdx(clamp(bandAlphas[b], 0, 0.5))];
      const arr = lineSegs[b];
      ctx.beginPath();
      for (let j = 0; j < len; j += 4) {
        ctx.moveTo(arr[j], arr[j + 1]);
        ctx.lineTo(arr[j + 2], arr[j + 3]);
      }
      ctx.stroke();
    }

    // Flush all ambient constellation star cores in batched rects
    const palette = this.theme.palette;
    for (let cIdx = 0; cIdx < palette.length; cIdx++) {
      let styleSet = false;
      for (let band = 0; band < 4; band++) {
        const bIdx = cIdx * 4 + band;
        const len = starCounts[bIdx];
        if (len === 0) continue;
        if (!styleSet) {
          ctx.fillStyle = palette[cIdx];
          styleSet = true;
        }
        ctx.globalAlpha = BG_ALPHA_MULTS[band];
        const arr = starBuckets[bIdx];
        ctx.beginPath();
        for (let j = 0; j < len; j += 3) {
          ctx.rect(arr[j], arr[j + 1], arr[j + 2], arr[j + 2]);
        }
        ctx.fill();
      }
    }

    if (labelsToDraw.length > 0) {
      const ambHex = this.theme.ambLabelHex;
      for (let i = 0; i < labelsToDraw.length; i++) {
        const lbl = labelsToDraw[i];
        this._drawMiniLabel(ctx, lbl.name, 9, 500, ambHex, lbl.x, lbl.y, lbl.alpha, true);
      }
    }
    ctx.globalAlpha = 1;
  }

  _drawSingleAmbientConstellation(ctx, sky, proj, limbFade, nowSec) {
    const bright = this.settings.starBrightness;
    const lineMult = this.settings.lineOpacity;
    const bloomAmt = this._getBloomStrength();
    const edgesFlat = sky.edgesFlat;

    ctx.strokeStyle = this.themeLuts.ambLine[alphaIdx(clamp(0.09 * limbFade * lineMult, 0, 0.6))];
    ctx.lineWidth = 0.85;
    ctx.beginPath();
    for (let e = 0; e < edgesFlat.length; e += 2) {
      const pa = proj[edgesFlat[e]];
      const pb = proj[edgesFlat[e + 1]];
      if (pa.z <= -0.15 && pb.z <= -0.15) continue;
      ctx.moveTo(pa.sx, pa.sy);
      ctx.lineTo(pb.sx, pb.sy);
    }
    ctx.stroke();

    for (let i = 0; i < proj.length; i++) {
      const s = proj[i];
      if (s.z <= 0.01) continue;
      const starLimb = clamp((s.z - 0.01) * 2.5, 0, 1) * limbFade;
      const twinkle = 0.76 + 0.24 * Math.sin(nowSec * 1.4 + i * 1.7);
      const r = this._computeStarRadius(s.mag, false, bright);
      const alpha = clamp(0.36 * twinkle * starLimb * (0.6 + bright * 0.36), 0, 0.90);

      if (r > 1.0) {
        this._drawStarSprite(ctx, s.sx, s.sy, r * 3.1, s.renderColor, alpha * 0.45);
        if (bloomAmt > 0.04) {
          this._drawBloomSprite(ctx, s.sx, s.sy, r * (4.4 + bloomAmt * 1.5), s.renderColor, clamp(alpha * 0.20 * bloomAmt, 0, 0.40));
        }
      }
      ctx.globalAlpha = alpha;
      ctx.fillStyle = s.renderColor;
      ctx.fillRect(s.sx - r, s.sy - r, r * 2, r * 2);
    }
    ctx.globalAlpha = 1;
  }

  _drawShootingStars(ctx, dt) {
    const fx = this.settings.effectsIntensity;
    const fxMult = clamp(fx, 0.25, 1.4);
    const arr = this.shootingStars;
    for (let i = arr.length - 1; i >= 0; i--) {
      const st = arr[i];
      st.life += dt;
      if (st.life >= st.maxLife) {
        arr[i] = arr[arr.length - 1];
        arr.pop();
        continue;
      }
      st.x += st.vx * dt;
      st.y += st.vy * dt;
      const p = st.life / st.maxLife;
      const alpha = Math.sin(p * Math.PI) * 0.72 * fxMult;
      const mag = Math.sqrt(st.vx * st.vx + st.vy * st.vy) || 1;
      const tailX = st.x - (st.vx / mag) * st.length;
      const tailY = st.y - (st.vy / mag) * st.length;

      const grad = ctx.createLinearGradient(tailX, tailY, st.x, st.y);
      grad.addColorStop(0, 'rgba(255,255,255,0)');
      grad.addColorStop(1, this.themeLuts.heroGlow[alphaIdx(alpha)]);

      ctx.strokeStyle = grad;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(tailX, tailY);
      ctx.lineTo(st.x, st.y);
      ctx.stroke();
    }
  }

  _computeStarRadius(mag, isHero, bright) {
    if (!this.settings.proportionalSizes) {
      return isHero
        ? clamp(3.5 - mag * 0.48, 1.5, 4.5) * (0.72 + bright * 0.28)
        : clamp(2.4 - mag * 0.32, 1.0, 2.8);
    }
    const fluxScale = Math.pow(10, -0.145 * (mag - 1.4));
    if (isHero) {
      return clamp(2.6 * fluxScale, 0.95, 7.2) * (0.74 + bright * 0.26);
    }
    return clamp(1.75 * fluxScale, 0.65, 5.0);
  }

  _getDeepSkyBitmap(obj) {
    if (typeof document === 'undefined') return null;
    const key = obj.id;
    const cached = this.dsoBitmapCache.get(key);
    if (cached) return cached;

    const size = 192;
    const half = size * 0.5;
    const off = document.createElement('canvas');
    off.width = size;
    off.height = size;
    const octx = off.getContext('2d');
    let seed = hashString32(obj.id || obj.name || 'dso');
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    const col = obj.color || '#cfe4ff';
    if (obj.kind === 'Galaxy' || obj.kind === 'Satellite Galaxy') {
      // Soft galactic halo + warm golden core bulge
      const halo = octx.createRadialGradient(half, half, 0, half, half, half * 0.94);
      halo.addColorStop(0, 'rgba(255, 248, 232, 0.88)');
      halo.addColorStop(0.13, 'rgba(255, 218, 166, 0.58)');
      halo.addColorStop(0.36, fastHexRgba(col, 0.24));
      halo.addColorStop(0.70, fastHexRgba(col, 0.08));
      halo.addColorStop(1, 'rgba(0, 0, 0, 0)');
      octx.fillStyle = halo;
      octx.fillRect(0, 0, size, size);

      // Two-arm logarithmic spiral arms + OB associations + pink H-II star-forming knots
      octx.globalCompositeOperation = 'lighter';
      for (let arm = 0; arm < 2; arm++) {
        const armBase = arm * Math.PI;
        for (let step = 4; step < 52; step++) {
          const t = step / 52;
          const r = 5 + t * (half * 0.80);
          const theta = armBase + t * 3.15 + (rand() - 0.5) * 0.24;
          const px = half + Math.cos(theta) * r;
          const py = half + Math.sin(theta) * r;
          const knotR = 3.8 + (1 - t) * 5.6;
          const kg = octx.createRadialGradient(px, py, 0, px, py, knotR);
          const knotTint = step % 7 === 0 ? '#ffa8c4' : (step % 4 === 0 ? '#a8d0ff' : col);
          kg.addColorStop(0, fastHexRgba(knotTint, (1 - t * 0.62) * 0.24));
          kg.addColorStop(1, 'rgba(0, 0, 0, 0)');
          octx.fillStyle = kg;
          octx.beginPath();
          octx.arc(px, py, knotR, 0, Math.PI * 2);
          octx.fill();
        }
      }
      octx.globalCompositeOperation = 'source-over';

      // Dark dust-absorption lanes along inner spiral edge for realistic depth
      for (let arm = 0; arm < 2; arm++) {
        const armBase = arm * Math.PI - 0.14;
        for (let step = 5; step < 34; step++) {
          const t = step / 34;
          const r = 7 + t * (half * 0.68);
          const theta = armBase + t * 2.95 + (rand() - 0.5) * 0.14;
          const px = half + Math.cos(theta) * r;
          const py = half + Math.sin(theta) * r;
          const dr = 2.6 + (1 - t) * 3.2;
          octx.fillStyle = `rgba(3, 5, 10, ${(0.36 * (1 - t * 0.5)).toFixed(2)})`;
          octx.beginPath();
          octx.arc(px, py, dr, 0, Math.PI * 2);
          octx.fill();
        }
      }
    } else if (obj.kind === 'Planetary Nebula') {
      // Bipolar ionized outer lobes + double-shell bubble + central white dwarf
      octx.globalCompositeOperation = 'screen';
      for (let lobe = -1; lobe <= 1; lobe += 2) {
        const lg = octx.createRadialGradient(half + lobe * half * 0.22, half, 0, half + lobe * half * 0.22, half, half * 0.65);
        lg.addColorStop(0, fastHexRgba(col, 0.22));
        lg.addColorStop(0.65, 'rgba(255, 152, 174, 0.10)');
        lg.addColorStop(1, 'rgba(0, 0, 0, 0)');
        octx.fillStyle = lg;
        octx.beginPath();
        octx.arc(half + lobe * half * 0.22, half, half * 0.65, 0, Math.PI * 2);
        octx.fill();
      }
      octx.globalCompositeOperation = 'source-over';

      const coreGlow = octx.createRadialGradient(half, half, 0, half, half, half * 0.88);
      coreGlow.addColorStop(0, 'rgba(244, 248, 255, 0.80)');
      coreGlow.addColorStop(0.08, fastHexRgba(col, 0.34));
      coreGlow.addColorStop(0.36, fastHexRgba(col, 0.14));
      coreGlow.addColorStop(0.55, fastHexRgba(col, 0.48));
      coreGlow.addColorStop(0.70, 'rgba(255, 165, 138, 0.26)');
      coreGlow.addColorStop(0.86, fastHexRgba(col, 0.06));
      coreGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
      octx.fillStyle = coreGlow;
      octx.fillRect(0, 0, size, size);

      octx.strokeStyle = fastHexRgba(col, 0.48);
      octx.lineWidth = 1.6;
      octx.beginPath();
      octx.arc(half, half, half * 0.48, 0, Math.PI * 2);
      octx.stroke();
      octx.fillStyle = '#f4f7ff';
      octx.beginPath();
      octx.arc(half, half, 1.9, 0, Math.PI * 2);
      octx.fill();
    } else if (obj.kind === 'Nebula' || obj.kind === 'Supernova Remnant') {
      // Multi-layered Hubble-palette emission clouds + dark Bok dust pillars + filaments
      octx.globalCompositeOperation = 'lighter';
      for (let lobe = 0; lobe < 11; lobe++) {
        const ang = (lobe / 11) * Math.PI * 2 + rand() * 0.55;
        const dist = lobe === 0 ? 0 : (0.12 + rand() * 0.30) * half;
        const lx = half + Math.cos(ang) * dist;
        const ly = half + Math.sin(ang) * dist;
        const lr = (0.30 + rand() * 0.36) * half;
        const tint = lobe % 3 === 0 ? '#9cd4ff' : lobe % 3 === 1 ? col : '#ffb2c8';
        const g = octx.createRadialGradient(lx, ly, 0, lx, ly, lr);
        g.addColorStop(0, fastHexRgba(tint, lobe === 0 ? 0.36 : 0.22));
        g.addColorStop(0.48, fastHexRgba(tint, 0.10));
        g.addColorStop(1, 'rgba(0, 0, 0, 0)');
        octx.fillStyle = g;
        octx.beginPath();
        octx.arc(lx, ly, lr, 0, Math.PI * 2);
        octx.fill();
      }
      octx.globalCompositeOperation = 'source-over';

      // Dark cosmic dust pillars silhouetted against glowing nebula gas
      for (let d = 0; d < 6; d++) {
        const ang = rand() * Math.PI * 2;
        const dist = (0.10 + rand() * 0.34) * half;
        const dx = half + Math.cos(ang) * dist;
        const dy = half + Math.sin(ang) * dist;
        const dr = 5 + rand() * 8;
        octx.fillStyle = 'rgba(3, 4, 8, 0.42)';
        octx.beginPath();
        octx.ellipse(dx, dy, dr * 1.4, dr * 0.65, ang, 0, Math.PI * 2);
        octx.fill();
      }

      // Embedded young OB star pinpoints inside the nebula core
      for (let s = 0; s < 18; s++) {
        const a = rand() * Math.PI * 2;
        const d = Math.pow(rand(), 1.35) * half * 0.52;
        const sr = 0.65 + rand() * 1.15;
        octx.fillStyle = s % 3 === 0 ? '#f4f7ff' : col;
        octx.globalAlpha = 0.52 + rand() * 0.42;
        octx.beginPath();
        octx.arc(half + Math.cos(a) * d, half + Math.sin(a) * d, sr, 0, Math.PI * 2);
        octx.fill();
      }
      octx.globalAlpha = 1;
    } else {
      // Rich open/globular cluster: King-profile glow + 80 spectral pinpoint stars
      const haze = octx.createRadialGradient(half, half, 0, half, half, half * 0.88);
      haze.addColorStop(0, fastHexRgba(col, obj.id === 'M45' ? 0.34 : 0.28));
      haze.addColorStop(0.28, 'rgba(255, 240, 214, 0.16)');
      haze.addColorStop(0.58, fastHexRgba(col, 0.08));
      haze.addColorStop(1, 'rgba(0, 0, 0, 0)');
      octx.fillStyle = haze;
      octx.fillRect(0, 0, size, size);

      for (let s = 0; s < 80; s++) {
        const a = rand() * Math.PI * 2;
        const d = Math.pow(rand(), 1.65) * half * 0.78;
        const sx = half + Math.cos(a) * d;
        const sy = half + Math.sin(a) * d;
        const sr = 0.45 + Math.pow(rand(), 2.4) * 1.65;
        octx.fillStyle = sr > 1.35 ? '#f4f7ff' : (s % 7 === 0 ? '#ffd8a8' : col);
        octx.globalAlpha = 0.38 + rand() * 0.54;
        octx.beginPath();
        octx.arc(sx, sy, sr, 0, Math.PI * 2);
        octx.fill();
      }
      octx.globalAlpha = 1;
    }

    this.dsoBitmapCache.set(key, off);
    return off;
  }

  _drawDeepSkyObjects(ctx, m, cx, cy, domeRadius, nowSec) {
    const bright = clamp(this.settings.starBrightness, 0.4, 2.0);
    const zoomBoost = clamp(this.currentZoom, 0.65, 2.0);
    const m00 = m[0], m01 = m[1], m02 = m[2];
    const m10 = m[3], m11 = m[4], m12 = m[5];
    const m20 = m[6], m21 = m[7], m22 = m[8];
    const minDim = Math.min(this.width, this.height);
    const bloomAmt = this._getBloomStrength();

    for (let i = 0; i < this.skyDeepSky.length; i++) {
      const obj = this.skyDeepSky[i];
      const d = obj.dir;
      const vz = m20 * d[0] + m21 * d[1] + m22 * d[2];
      if (vz <= 0.04) continue;

      const k = domeRadius / (1 + (vz < 1.22 ? (1 - vz) * 0.28 : -0.0616));
      const sx = cx + (m00 * d[0] + m01 * d[1] + m02 * d[2]) * k;
      if (sx < -60 || sx > this.width + 60) continue;
      const sy = cy + (m10 * d[0] + m11 * d[1] + m12 * d[2]) * k;
      if (sy < -60 || sy > this.height + 60) continue;

      const limbFade = clamp((vz - 0.04) * 2.2, 0, 1);
      const pulse = 0.92 + 0.08 * Math.sin(nowSec * 0.9 + i * 1.4);
      let radius;
      if (this.settings.proportionalSizes) {
        const truePx = domeRadius * (((obj.angularDeg || 0.5) * Math.PI) / 180) * 0.5;
        radius = clamp(Math.pow(Math.max(0.5, truePx), 0.78) * 1.45, 7, minDim * 0.24);
      } else {
        radius = obj.size * 18 * zoomBoost * (0.85 + bright * 0.15);
      }

      const bmp = this._getDeepSkyBitmap(obj);
      if (bmp) {
        ctx.save();
        ctx.translate(sx, sy);
        if (obj.kind === 'Galaxy' || obj.kind === 'Satellite Galaxy') {
          ctx.rotate(obj.angle || 0.4);
          ctx.scale(1.52, 0.62);
        }
        ctx.globalCompositeOperation = bloomAmt > 0.05 ? 'screen' : 'source-over';
        ctx.globalAlpha = clamp(0.76 * limbFade * pulse, 0, 0.92);
        ctx.drawImage(bmp, -radius, -radius, radius * 2, radius * 2);
        if (bloomAmt > 0.04) {
          this._drawBloomSprite(
            ctx,
            0,
            0,
            radius * (1.2 + bloomAmt * 0.45),
            obj.color,
            clamp(0.20 * bloomAmt * limbFade * pulse, 0, 0.44)
          );
        }
        ctx.restore();
        ctx.globalAlpha = 1;
      }

      if (this.showLabels && (vz > 0.60 || this.currentZoom > 1.25)) {
        this._drawMiniLabel(ctx, obj.id, 8.5, 500, obj.color, sx, sy + radius * 0.72 + 12, 0.36 * limbFade, true);
      }

      if (this.collectHitTargets) {
        this.hitTargets.push({
          x: sx,
          y: sy,
          hitRadius: Math.max(15, radius * 0.65),
          priority: 2.4,
          kind: obj.kind,
          name: obj.titleName,
          meta: obj.metaStr,
          note: obj.note,
          color: obj.color,
          url: obj.wikiUrl,
        });
      }
    }
  }

  _getMoonBitmap(body, moonR) {
    if (typeof document === 'undefined') return null;
    const rPx = Math.max(6, Math.round(moonR * 2) / 2);
    const phaseStep = Math.round((body.phaseFrac ?? 0.5) * 100);
    const key = `${rPx}:${phaseStep}:${body.waxing ? 1 : 0}`;
    if (this.moonCache.canvas && this.moonCache.key === key) {
      return this.moonCache;
    }

    const auraR = Math.ceil(rPx * 4.2) + 2;
    const size = auraR * 2;
    const off = this.moonCache.canvas || document.createElement('canvas');
    off.width = size;
    off.height = size;
    const octx = off.getContext('2d');
    octx.clearRect(0, 0, size, size);
    octx.translate(auraR, auraR);

    // Warm/icy atmospheric lunar halo
    const grad = octx.createRadialGradient(0, 0, rPx * 0.55, 0, 0, rPx * 4.2);
    grad.addColorStop(0, 'rgba(235, 244, 255, 0.36)');
    grad.addColorStop(0.35, 'rgba(207, 228, 255, 0.14)');
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    octx.fillStyle = grad;
    octx.beginPath();
    octx.arc(0, 0, rPx * 4.2, 0, Math.PI * 2);
    octx.fill();

    // Subtle earthshine on night hemisphere
    octx.fillStyle = 'rgba(20, 26, 38, 0.95)';
    octx.strokeStyle = 'rgba(215, 232, 255, 0.28)';
    octx.lineWidth = 0.85;
    octx.beginPath();
    octx.arc(0, 0, rPx, 0, Math.PI * 2);
    octx.fill();
    octx.stroke();

    // Clipped sunlit hemisphere + soft lunar maria & crater ray detail
    octx.save();
    octx.beginPath();
    octx.arc(0, 0, rPx, 0, Math.PI * 2);
    octx.clip();

    const litDir = body.waxing ? 1 : -1;
    const p = clamp(body.phaseFrac ?? 0.5, 0.02, 0.99);
    octx.beginPath();
    octx.arc(0, 0, rPx, -Math.PI / 2, Math.PI / 2, litDir < 0);
    const rx = rPx * Math.abs(1 - 2 * p);
    octx.ellipse(0, 0, rx, rPx, 0, Math.PI / 2, -Math.PI / 2, p > 0.5 ? litDir < 0 : litDir > 0);
    octx.closePath();
    octx.clip();

    const litGrad = octx.createRadialGradient(litDir * rPx * 0.25, -rPx * 0.2, rPx * 0.1, 0, 0, rPx * 1.15);
    litGrad.addColorStop(0, 'rgba(246, 249, 255, 0.98)');
    litGrad.addColorStop(0.72, 'rgba(220, 230, 244, 0.94)');
    litGrad.addColorStop(1, 'rgba(168, 184, 208, 0.88)');
    octx.fillStyle = litGrad;
    octx.fillRect(-rPx, -rPx, rPx * 2, rPx * 2);

    // Multi-tone basaltic lunar maria (Imbrium, Serenitatis, Tranquillitatis, Oceanus Procellarum)
    const maria = [
      [-0.28, -0.26, 0.36, 0.26, -0.32, 0.30],
      [0.14, -0.22, 0.25, 0.19, 0.22, 0.26],
      [0.36, -0.04, 0.18, 0.22, 0.12, 0.24],
      [-0.14, 0.26, 0.22, 0.16, 0.38, 0.24],
      [-0.44, 0.08, 0.22, 0.32, -0.15, 0.20],
    ];
    for (let mIdx = 0; mIdx < maria.length; mIdx++) {
      const ma = maria[mIdx];
      octx.fillStyle = `rgba(118, 134, 158, ${ma[5]})`;
      octx.beginPath();
      octx.ellipse(ma[0] * rPx, ma[1] * rPx, ma[2] * rPx, ma[3] * rPx, ma[4], 0, Math.PI * 2);
      octx.fill();
    }

    // Subtle Tycho / Copernicus bright highland crater ejecta
    octx.fillStyle = 'rgba(248, 250, 255, 0.36)';
    octx.beginPath();
    octx.arc(-0.08 * rPx, 0.52 * rPx, rPx * 0.11, 0, Math.PI * 2);
    octx.arc(-0.22 * rPx, 0.05 * rPx, rPx * 0.08, 0, Math.PI * 2);
    octx.fill();

    // Soft feathered terminator penumbra shadow
    const termX = litDir * (1 - 2 * p) * rPx * 0.65;
    const penumbra = octx.createLinearGradient(termX - litDir * rPx * 0.42, 0, termX + litDir * rPx * 0.42, 0);
    penumbra.addColorStop(0, 'rgba(12, 16, 24, 0.58)');
    penumbra.addColorStop(0.55, 'rgba(12, 16, 24, 0.16)');
    penumbra.addColorStop(1, 'rgba(12, 16, 24, 0)');
    octx.fillStyle = penumbra;
    octx.fillRect(-rPx, -rPx, rPx * 2, rPx * 2);
    octx.restore();

    this.moonCache = { canvas: off, key, half: auraR };
    return this.moonCache;
  }

  _getPlanetBitmap(body, radius) {
    if (typeof document === 'undefined') return null;
    const rPx = Math.max(2.5, Math.round(radius * 2) / 2);
    const key = `${body.id}:${rPx}:${body.color}`;
    const existing = this.planetCache.get(key);
    if (existing) return existing;
    this._pruneSpriteMap(this.planetCache, 48);

    const half = Math.ceil(rPx * 4.6) + 2;
    const size = half * 2;
    const off = document.createElement('canvas');
    off.width = size;
    off.height = size;
    const octx = off.getContext('2d');
    octx.translate(half, half);

    const col = body.color || '#cfe4ff';
    // Atmospheric glow aura
    const aura = octx.createRadialGradient(0, 0, rPx * 0.4, 0, 0, half);
    aura.addColorStop(0, fastHexRgba(col, 0.52));
    aura.addColorStop(0.28, fastHexRgba(col, 0.20));
    aura.addColorStop(0.65, fastHexRgba(col, 0.05));
    aura.addColorStop(1, 'rgba(0, 0, 0, 0)');
    octx.fillStyle = aura;
    octx.beginPath();
    octx.arc(0, 0, half, 0, Math.PI * 2);
    octx.fill();

    const drawSaturnRing = (startAngle, endAngle) => {
      octx.save();
      octx.rotate(-0.34);
      // Outer A-ring
      octx.strokeStyle = fastHexRgba('#f2e0b6', 0.74);
      octx.lineWidth = Math.max(1.0, rPx * 0.24);
      octx.beginPath();
      octx.ellipse(0, 0, rPx * 2.58, rPx * 0.74, 0, startAngle, endAngle);
      octx.stroke();

      // Dark Cassini Division gap
      octx.strokeStyle = 'rgba(12, 10, 14, 0.65)';
      octx.lineWidth = Math.max(0.5, rPx * 0.08);
      octx.beginPath();
      octx.ellipse(0, 0, rPx * 2.28, rPx * 0.65, 0, startAngle, endAngle);
      octx.stroke();

      // Bright B-ring
      octx.strokeStyle = fastHexRgba('#e6cf9b', 0.80);
      octx.lineWidth = Math.max(1.1, rPx * 0.28);
      octx.beginPath();
      octx.ellipse(0, 0, rPx * 2.02, rPx * 0.58, 0, startAngle, endAngle);
      octx.stroke();

      // Translucent inner C-ring (crepe ring)
      octx.strokeStyle = fastHexRgba('#bba478', 0.34);
      octx.lineWidth = Math.max(0.7, rPx * 0.16);
      octx.beginPath();
      octx.ellipse(0, 0, rPx * 1.62, rPx * 0.46, 0, startAngle, endAngle);
      octx.stroke();
      octx.restore();
    };

    // Back half of Saturn's rings goes behind the globe
    if (body.hasRing) {
      drawSaturnRing(Math.PI, Math.PI * 2);
    }

    // 3D shaded planetary disc
    octx.save();
    octx.beginPath();
    octx.arc(0, 0, rPx, 0, Math.PI * 2);
    octx.clip();

    const sphereGrad = octx.createRadialGradient(-rPx * 0.35, -rPx * 0.35, rPx * 0.1, 0, 0, rPx * 1.12);
    sphereGrad.addColorStop(0, '#f8faff');
    sphereGrad.addColorStop(0.28, col);
    sphereGrad.addColorStop(0.80, fastHexRgba(col, 0.72));
    sphereGrad.addColorStop(1, 'rgba(8, 10, 18, 0.94)');
    octx.fillStyle = sphereGrad;
    octx.fillRect(-rPx, -rPx, rPx * 2, rPx * 2);

    if (body.id === 'jupiter') {
      const belts = [
        [-0.58, 0.12, 'rgba(176, 122, 84, 0.34)'],
        [-0.36, 0.16, 'rgba(162, 106, 72, 0.44)'],
        [-0.08, 0.10, 'rgba(232, 214, 186, 0.28)'],
        [0.14, 0.18, 'rgba(168, 112, 76, 0.46)'],
        [0.44, 0.12, 'rgba(154, 108, 82, 0.32)'],
      ];
      for (const [yOff, hFrac, fill] of belts) {
        octx.fillStyle = fill;
        octx.fillRect(-rPx, rPx * yOff, rPx * 2, rPx * hFrac);
      }
      // Great Red Spot with pale collar
      octx.fillStyle = 'rgba(244, 224, 200, 0.45)';
      octx.beginPath();
      octx.ellipse(rPx * 0.24, rPx * 0.24, rPx * 0.28, rPx * 0.17, 0, 0, Math.PI * 2);
      octx.fill();
      octx.fillStyle = 'rgba(208, 94, 68, 0.68)';
      octx.beginPath();
      octx.ellipse(rPx * 0.24, rPx * 0.24, rPx * 0.21, rPx * 0.12, 0, 0, Math.PI * 2);
      octx.fill();
    } else if (body.id === 'saturn') {
      octx.fillStyle = 'rgba(202, 178, 128, 0.28)';
      octx.fillRect(-rPx, -rPx * 0.46, rPx * 2, rPx * 0.20);
      octx.fillRect(-rPx, rPx * 0.10, rPx * 2, rPx * 0.22);
      // Subtle ring shadow cast on planet's upper hemisphere
      octx.fillStyle = 'rgba(16, 12, 8, 0.32)';
      octx.fillRect(-rPx, -rPx * 0.16, rPx * 2, rPx * 0.10);
    } else if (body.id === 'mars') {
      octx.fillStyle = 'rgba(118, 52, 38, 0.40)';
      octx.beginPath();
      octx.ellipse(rPx * 0.14, rPx * 0.12, rPx * 0.46, rPx * 0.26, 0.3, 0, Math.PI * 2);
      octx.fill();
      octx.fillStyle = 'rgba(248, 246, 244, 0.72)';
      octx.beginPath();
      octx.ellipse(-rPx * 0.10, -rPx * 0.82, rPx * 0.32, rPx * 0.15, 0, 0, Math.PI * 2);
      octx.fill();
    } else if (body.id === 'venus') {
      octx.fillStyle = 'rgba(255, 244, 214, 0.28)';
      octx.beginPath();
      octx.ellipse(0, -rPx * 0.22, rPx * 0.85, rPx * 0.24, -0.2, 0, Math.PI * 2);
      octx.ellipse(0, rPx * 0.24, rPx * 0.80, rPx * 0.20, 0.15, 0, Math.PI * 2);
      octx.fill();
    } else if (body.id === 'neptune' || body.id === 'uranus') {
      octx.fillStyle = 'rgba(210, 245, 255, 0.22)';
      octx.fillRect(-rPx, -rPx * 0.24, rPx * 2, rPx * 0.14);
      octx.fillRect(-rPx, rPx * 0.16, rPx * 2, rPx * 0.12);
    }
    octx.restore();

    // Front half of Saturn's rings passes cleanly over the globe
    if (body.hasRing) {
      drawSaturnRing(0, Math.PI);
    }

    const entry = { canvas: off, half };
    this.planetCache.set(key, entry);
    return entry;
  }

  _drawSolarSystem(ctx, m, cx, cy, domeRadius) {
    if (!this.solarSystem?.bodies) return;
    const bright = clamp(this.settings.starBrightness, 0.4, 2.0);
    const m00 = m[0], m01 = m[1], m02 = m[2];
    const m10 = m[3], m11 = m[4], m12 = m[5];
    const m20 = m[6], m21 = m[7], m22 = m[8];
    const bloomAmt = this._getBloomStrength();
    const useBloom = bloomAmt > 0.04;

    for (const body of this.solarSystem.bodies) {
      const d = body.dir;
      const vz = m20 * d[0] + m21 * d[1] + m22 * d[2];
      if (vz <= 0.02) continue;

      const k = domeRadius / (1 + (vz < 1.22 ? (1 - vz) * 0.28 : -0.0616));
      const sx = cx + (m00 * d[0] + m01 * d[1] + m02 * d[2]) * k;
      if (sx < -36 || sx > this.width + 36) continue;
      const sy = cy + (m10 * d[0] + m11 * d[1] + m12 * d[2]) * k;
      if (sy < -36 || sy > this.height + 36) continue;

      const limbFade = clamp((vz - 0.02) * 2.4, 0, 1);

      if (body.id === 'moon') {
        const moonR = this.settings.proportionalSizes
          ? clamp(domeRadius * ((0.518 * Math.PI) / 180) * 0.65, 7.5, 22)
          : 7.8 * clamp(this.currentZoom, 0.8, 1.35);
        if (useBloom) {
          ctx.globalCompositeOperation = 'screen';
          this._drawBloomSprite(
            ctx,
            sx,
            sy,
            moonR * (3.8 + bloomAmt * 1.4),
            '#dbeaff',
            clamp(0.22 * bloomAmt * limbFade, 0, 0.48)
          );
          ctx.globalCompositeOperation = 'source-over';
        }
        const bmp = this._getMoonBitmap(body, moonR);
        if (bmp) {
          ctx.globalAlpha = limbFade;
          ctx.drawImage(bmp.canvas, sx - bmp.half, sy - bmp.half);
          ctx.globalAlpha = 1;
        }
      } else {
        const r = this.settings.proportionalSizes
          ? clamp(1.35 + Math.sqrt(Math.max(1, body.angularArcsec || 5)) * 0.72, 2.2, 6.8) * (0.8 + bright * 0.2)
          : clamp(3.6 - body.mag * 0.24, 2.5, 5.4) * (0.78 + bright * 0.22);

        if (useBloom) {
          ctx.globalCompositeOperation = 'screen';
          this._drawBloomSprite(
            ctx,
            sx,
            sy,
            r * (4.2 + bloomAmt * 1.6),
            body.color,
            clamp((body.mag < -1 ? 0.30 : 0.20) * bloomAmt * limbFade, 0, 0.52)
          );
          if (body.mag < -1.5) {
            this._drawTaperedSpikes(ctx, sx, sy, r * (3.5 + bloomAmt * 0.6), Math.max(0.8, r * 0.35), fastHexRgba(body.color, 0.52 * limbFade), false);
          }
          ctx.globalCompositeOperation = 'source-over';
        }

        const pbmp = this._getPlanetBitmap(body, r);
        if (pbmp) {
          ctx.globalAlpha = 0.96 * limbFade;
          ctx.drawImage(pbmp.canvas, sx - pbmp.half, sy - pbmp.half);
          ctx.globalAlpha = 1;
        } else {
          ctx.globalAlpha = 0.95 * limbFade;
          ctx.fillStyle = body.color;
          ctx.beginPath();
          ctx.arc(sx, sy, r, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 1;
        }
      }

      if (this.showLabels && vz > 0.16) {
        this._drawMiniLabel(
          ctx,
          body.upperName || (body.upperName = body.name.toUpperCase()),
          9,
          500,
          body.color,
          sx,
          sy + (body.id === 'moon' ? 18 : 14),
          0.62 * limbFade,
          true
        );
      }

      if (this.collectHitTargets) {
        const meta =
          body.id === 'moon'
            ? `${body.phaseName} · ${Math.round((body.phaseFrac || 0) * 100)}% lit · 384,400 km`
            : `Mag ${body.mag.toFixed(1)} · ${body.distanceAu.toFixed(2)} AU`;
        this.hitTargets.push({
          x: sx,
          y: sy,
          hitRadius: 16,
          priority: 3.3,
          kind: body.kind,
          name: body.name,
          meta,
          note: body.note,
          color: body.color,
          url: body.wikiUrl || (body.wikiUrl = resolveObjectWikiUrl(body.id)),
        });
      }
    }
  }

  _drawSpacecraftAndSatellites(ctx, m, cx, cy, domeRadius, nowSec) {
    const m00 = m[0], m01 = m[1], m02 = m[2];
    const m10 = m[3], m11 = m[4], m12 = m[5];
    const m20 = m[6], m21 = m[7], m22 = m[8];

    const bloomAmt = this._getBloomStrength();
    if (this.spacecraft) {
      for (let i = 0; i < this.spacecraft.length; i++) {
        const probe = this.spacecraft[i];
        const pd = probe.dir;
        const vz = m20 * pd[0] + m21 * pd[1] + m22 * pd[2];
        if (vz <= 0.02) continue;

        const k = domeRadius / (1 + (vz < 1.22 ? (1 - vz) * 0.28 : -0.0616));
        const sx = cx + (m00 * pd[0] + m01 * pd[1] + m02 * pd[2]) * k;
        if (sx < -30 || sx > this.width + 30) continue;
        const sy = cy + (m10 * pd[0] + m11 * pd[1] + m12 * pd[2]) * k;
        if (sy < -30 || sy > this.height + 30) continue;

        const limbFade = clamp((vz - 0.02) * 2.4, 0, 1);
        const pingPhase = (nowSec * (probe.featured ? 0.55 : 0.35) + i * 0.4) % 1;
        const pingR = (probe.featured ? 5 : 4) + pingPhase * (probe.featured ? 15 : 10);
        const pingAlpha = (1 - pingPhase) * (probe.featured ? 0.55 : 0.32) * limbFade;

        if (bloomAmt > 0.04) {
          this._drawBloomSprite(ctx, sx, sy, 12 + bloomAmt * 6, probe.color, clamp(0.24 * bloomAmt * limbFade, 0, 0.45));
        }

        ctx.strokeStyle = fastHexRgba(probe.color, pingAlpha);
        ctx.lineWidth = 1.0;
        ctx.beginPath();
        ctx.arc(sx, sy, pingR, 0, Math.PI * 2);
        ctx.stroke();

        const d = this.settings.proportionalSizes
          ? (probe.featured ? 3.2 : 2.5)
          : (probe.featured ? 4.4 : 3.4);
        ctx.strokeStyle = fastHexRgba(probe.color, 0.92 * limbFade);
        ctx.fillStyle = fastHexRgba(probe.color, 0.22 * limbFade);
        ctx.lineWidth = probe.featured ? 1.35 : 1.05;
        ctx.beginPath();
        ctx.moveTo(sx, sy - d);
        ctx.lineTo(sx + d, sy);
        ctx.lineTo(sx, sy + d);
        ctx.lineTo(sx - d, sy);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        const br = this.settings.proportionalSizes ? 1.0 : 1.35;
        ctx.fillStyle = '#f4f7ff';
        ctx.globalAlpha = 0.95 * limbFade;
        ctx.fillRect(sx - br, sy - br, br * 2, br * 2);
        ctx.globalAlpha = 1;

        if (this.showLabels && (probe.featured || vz > 0.25)) {
          const tag = probe.featured
            ? `${probe.name.toUpperCase()} · ${probe.distanceAu.toFixed(0)} AU`
            : probe.id;
          this._drawMiniLabel(ctx, tag, 9, 600, probe.color, sx + d + 7, sy + 3, (probe.featured ? 0.85 : 0.58) * limbFade, false);
        }

        if (this.collectHitTargets) {
          const meta =
            probe.id === 'JWST'
              ? `~1.5M km (L2) · Launched ${probe.launched}`
              : `${probe.distanceAu.toFixed(1)} AU · ${probe.lightHours.toFixed(1)} light-hrs · ${probe.constellation}`;
          this.hitTargets.push({
            x: sx,
            y: sy,
            hitRadius: 18,
            priority: probe.featured ? 4.4 : 3.8,
            kind: probe.kind,
            name: probe.name,
            meta,
            note: probe.note,
            color: probe.color,
            url: probe.wikiUrl || (probe.wikiUrl = resolveObjectWikiUrl(probe.id)),
          });
        }
      }
    }

    const sats = computeOrbitingSatellites(nowSec);
    for (let i = 0; i < sats.length; i++) {
      const sat = sats[i];
      const sd = sat.dir;
      const vz = m20 * sd[0] + m21 * sd[1] + m22 * sd[2];
      if (vz <= 0.04) continue;

      const k = domeRadius / (1 + (vz < 1.22 ? (1 - vz) * 0.28 : -0.0616));
      const sx = cx + (m00 * sd[0] + m01 * sd[1] + m02 * sd[2]) * k;
      if (sx < -30 || sx > this.width + 30) continue;
      const sy = cy + (m10 * sd[0] + m11 * sd[1] + m12 * sd[2]) * k;
      if (sy < -30 || sy > this.height + 30) continue;

      const limbFade = clamp((vz - 0.04) * 2.5, 0, 1);

      ctx.fillStyle = sat.color;
      for (let t = 0; t < sat.trailDirs.length; t++) {
        const td = sat.trailDirs[t];
        const tz = m20 * td[0] + m21 * td[1] + m22 * td[2];
        if (tz <= 0.02) continue;
        const tk = domeRadius / (1 + (tz < 1.22 ? (1 - tz) * 0.28 : -0.0616));
        const tsx = cx + (m00 * td[0] + m01 * td[1] + m02 * td[2]) * tk;
        const tsy = cy + (m10 * td[0] + m11 * td[1] + m12 * td[2]) * tk;
        ctx.globalAlpha = (1 - t / sat.trailDirs.length) * 0.42 * limbFade;
        ctx.fillRect(tsx - 1, tsy - 1, 2, 2);
      }
      ctx.globalAlpha = 1;

      this._drawStarSprite(ctx, sx, sy, 10, sat.color, 0.72 * limbFade);
      if (bloomAmt > 0.04) {
        this._drawBloomSprite(ctx, sx, sy, 12 + bloomAmt * 6, sat.color, clamp(0.22 * bloomAmt * limbFade, 0, 0.42));
      }
      ctx.strokeStyle = fastHexRgba(sat.color, 0.85 * limbFade);
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(sx - 5, sy);
      ctx.lineTo(sx + 5, sy);
      ctx.stroke();

      ctx.fillStyle = '#f4f7ff';
      ctx.globalAlpha = limbFade;
      ctx.beginPath();
      ctx.arc(sx, sy, 1.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;

      if (this.showLabels) {
        this._drawMiniLabel(ctx, sat.id, 8.5, 600, sat.color, sx + 8, sy + 3, 0.74 * limbFade, false);
      }

      if (this.collectHitTargets) {
        this.hitTargets.push({
          x: sx,
          y: sy,
          hitRadius: 18,
          priority: 4.1,
          kind: sat.kind,
          name: sat.name,
          meta: `Alt ${sat.altitude} · ${sat.speed}`,
          note: sat.note,
          color: sat.color,
          url: sat.wikiUrl || (sat.wikiUrl = resolveObjectWikiUrl(sat.id)),
        });
      }
    }
  }

  hitTest(x, y) {
    if (!this.settings.hoverInspector || x < 0 || y < 0) {
      this.hoveredTarget = null;
      return null;
    }

    let best = null;
    let bestScore = Infinity;
    for (let i = 0; i < this.hitTargets.length; i++) {
      const t = this.hitTargets[i];
      const dx = t.x - x;
      const dy = t.y - y;
      const d2 = dx * dx + dy * dy;
      if (d2 <= t.hitRadius * t.hitRadius) {
        const score = Math.sqrt(d2) - (t.priority || 1) * 3.5;
        if (score < bestScore) {
          bestScore = score;
          best = t;
        }
      }
    }
    this.hoveredTarget = best;
    return best;
  }

  /**
   * Picks the closest visible star, deep-sky object, planet/Moon, probe, or satellite at `(x, y)`
   * on Ctrl+Click — works even when `hoverInspector` is disabled.
   */
  _drawCelestialEquator(ctx, m, cx, cy, domeRadius) {
    const dirs = this.equatorDirs;
    const ticks = this.equatorTicks;
    if (!dirs || !ticks) return;

    const lineMult = this.settings.lineOpacity;
    const luts = this.themeLuts;
    const m00 = m[0], m01 = m[1], m02 = m[2];
    const m10 = m[3], m11 = m[4], m12 = m[5];
    const m20 = m[6], m21 = m[7], m22 = m[8];
    const maxJumpX = this.width * 0.7;
    const maxJumpY = this.height * 0.7;

    let drawing = false;
    let prevSx = 0;
    let prevSy = 0;
    let firstVisible = false;
    let firstSx = 0;
    let firstSy = 0;

    ctx.strokeStyle = luts.heroLine[alphaIdx(clamp(0.16 * lineMult, 0.05, 0.34))];
    ctx.lineWidth = 1.05;
    ctx.setLineDash(EQUATOR_DASH);
    ctx.beginPath();
    for (let i = 0; i < EQUATOR_SEGMENTS; i++) {
      const o = i * 3;
      const dx = dirs[o], dy = dirs[o + 1], dz = dirs[o + 2];
      const vz = m20 * dx + m21 * dy + m22 * dz;
      if (vz <= 0.04) {
        drawing = false;
        continue;
      }
      const k = domeRadius / (1 + (vz < 1.22 ? (1 - vz) * 0.28 : -0.0616));
      const sx = cx + (m00 * dx + m01 * dy + m02 * dz) * k;
      const sy = cy + (m10 * dx + m11 * dy + m12 * dz) * k;
      if (i === 0) {
        firstVisible = true;
        firstSx = sx;
        firstSy = sy;
      }
      if (!drawing || Math.abs(sx - prevSx) > maxJumpX || Math.abs(sy - prevSy) > maxJumpY) {
        ctx.moveTo(sx, sy);
        drawing = true;
      } else {
        ctx.lineTo(sx, sy);
      }
      prevSx = sx;
      prevSy = sy;
    }
    if (drawing && firstVisible && Math.abs(firstSx - prevSx) <= maxJumpX && Math.abs(firstSy - prevSy) <= maxJumpY) {
      ctx.lineTo(firstSx, firstSy);
    }
    ctx.stroke();
    ctx.setLineDash(NO_DASH);

    // 24 RA hour tick marks in a single batched path
    ctx.strokeStyle = luts.heroLine[alphaIdx(clamp(0.24 * lineMult, 0.08, 0.45))];
    ctx.lineWidth = 1.0;
    ctx.beginPath();
    for (let h = 0; h < 24; h++) {
      const o = h * 6;
      const ax = ticks[o], ay = ticks[o + 1], az = ticks[o + 2];
      const bx = ticks[o + 3], by = ticks[o + 4], bz = ticks[o + 5];
      const vza = m20 * ax + m21 * ay + m22 * az;
      const vzb = m20 * bx + m21 * by + m22 * bz;
      if (vza <= 0.06 || vzb <= 0.06) continue;
      const ka = domeRadius / (1 + (vza < 1.22 ? (1 - vza) * 0.28 : -0.0616));
      const kb = domeRadius / (1 + (vzb < 1.22 ? (1 - vzb) * 0.28 : -0.0616));
      ctx.moveTo(cx + (m00 * ax + m01 * ay + m02 * az) * ka, cy + (m10 * ax + m11 * ay + m12 * az) * ka);
      ctx.lineTo(cx + (m00 * bx + m01 * by + m02 * bz) * kb, cy + (m10 * bx + m11 * by + m12 * bz) * kb);
    }
    ctx.stroke();

    if (this.showLabels) {
      const labelColor = this.theme.ambLabelHex || this.theme.brand;
      const margin = 40;
      const maxX = this.width - margin;
      const maxY = this.bottomClearY > 80 ? this.bottomClearY - 24 : this.height - margin;
      let bestZ = 0.35;
      let bestLx = 0;
      let bestLy = 0;
      for (let i = 0; i < this.equatorLabels.length; i++) {
        const lbl = this.equatorLabels[i];
        const d = lbl.dir;
        const vz = m20 * d[0] + m21 * d[1] + m22 * d[2];
        if (vz <= 0.22) continue;
        const k = domeRadius / (1 + (vz < 1.22 ? (1 - vz) * 0.28 : -0.0616));
        const lx = cx + (m00 * d[0] + m01 * d[1] + m02 * d[2]) * k;
        const ly = cy + (m10 * d[0] + m11 * d[1] + m12 * d[2]) * k;
        if (lx > margin && lx < maxX && ly > margin && ly < maxY) {
          this._drawMiniLabel(ctx, lbl.text, 8.5, 500, labelColor, lx, ly, clamp(0.32 * vz * lineMult, 0.1, 0.42), true);
          if (vz > bestZ) {
            bestZ = vz;
            bestLx = lx;
            bestLy = ly;
          }
        }
      }
      if (bestLx > 0) {
        this._drawMiniLabel(
          ctx,
          'CELESTIAL EQUATOR',
          8.5,
          600,
          labelColor,
          bestLx,
          bestLy - 13,
          clamp(0.34 * bestZ * lineMult, 0.12, 0.45),
          true
        );
      }
    }
  }

  pickCelestialAt(x, y) {
    if (x < 0 || y < 0) return null;

    if (this.hitTargets.length > 0) {
      let best = null;
      let bestScore = Infinity;
      for (let i = 0; i < this.hitTargets.length; i++) {
        const t = this.hitTargets[i];
        if (!t.url) continue;
        const r = (t.hitRadius || 15) + 4;
        const dx = t.x - x;
        const dy = t.y - y;
        const d2 = dx * dx + dy * dy;
        if (d2 <= r * r) {
          const score = Math.sqrt(d2) - (t.priority || 1) * 3.5;
          if (score < bestScore) {
            bestScore = score;
            best = t;
          }
        }
      }
      if (best) return best;
    }

    // On-demand 3D projection fallback when hitTargets was skipped (e.g. hoverInspector off)
    const m = this.rotMat;
    const m00 = m[0], m01 = m[1], m02 = m[2];
    const m10 = m[3], m11 = m[4], m12 = m[5];
    const m20 = m[6], m21 = m[7], m22 = m[8];
    const cx = this.lastCx || this.width * 0.5;
    const cy = this.lastCy || this.height * 0.48;
    const domeRadius = this.lastDomeRadius || 400;
    const activeIdx = this.transition ? this.transition.toIndex : this.heroIndex;

    let best = null;
    let bestScore = Infinity;
    const consider = (sx, sy, radius, priority, name, kind, url, color) => {
      const dx = sx - x;
      const dy = sy - y;
      const d2 = dx * dx + dy * dy;
      if (d2 <= radius * radius) {
        const score = Math.sqrt(d2) - priority * 3.5;
        if (score < bestScore) {
          bestScore = score;
          best = { x: sx, y: sy, name, kind, url, color };
        }
      }
    };

    const projectDir = (d, minZ) => {
      const vz = m20 * d[0] + m21 * d[1] + m22 * d[2];
      if (vz <= minZ) return null;
      const k = domeRadius / (1 + (vz < 1.22 ? (1 - vz) * 0.28 : -0.0616));
      return [cx + (m00 * d[0] + m01 * d[1] + m02 * d[2]) * k, cy + (m10 * d[0] + m11 * d[1] + m12 * d[2]) * k];
    };

    for (let ci = 0; ci < this.skyConstellations.length; ci++) {
      const sky = this.skyConstellations[ci];
      const cd = sky.centerDir;
      const cz = m20 * cd[0] + m21 * cd[1] + m22 * cd[2];
      if (cz <= -0.14) continue;
      const isHero = ci === activeIdx;
      const flat = sky.starDirsFlat;
      const pool = sky.projPool;
      for (let si = 0, j = 0; si < pool.length; si++, j += 3) {
        const dx = flat[j], dy = flat[j + 1], dz = flat[j + 2];
        const vz = m20 * dx + m21 * dy + m22 * dz;
        if (vz <= (isHero ? 0.01 : 0.08)) continue;
        const k = domeRadius / (1 + (vz < 1.22 ? (1 - vz) * 0.28 : -0.0616));
        const sx = cx + (m00 * dx + m01 * dy + m02 * dz) * k;
        const sy = cy + (m10 * dx + m11 * dy + m12 * dz) * k;
        const s = pool[si];
        consider(
          sx,
          sy,
          isHero ? 19 : 16,
          isHero ? (s.name ? 3.2 : 2.2) : (s.name ? 1.5 : 0.85),
          s.name || (isHero ? s.fallbackHeroName : s.fallbackAmbName),
          sky.constellation.name,
          s.wikiUrl,
          s.renderColor || this.theme.brand
        );
      }
    }

    if (this.settings.showDeepSky) {
      for (let i = 0; i < this.skyDeepSky.length; i++) {
        const obj = this.skyDeepSky[i];
        const pt = projectDir(obj.dir, 0.04);
        if (pt) consider(pt[0], pt[1], 20, 2.4, obj.titleName, obj.kind, obj.wikiUrl, obj.color);
      }
      if (this.solarSystem?.bodies) {
        for (let i = 0; i < this.solarSystem.bodies.length; i++) {
          const b = this.solarSystem.bodies[i];
          const pt = projectDir(b.dir, 0.02);
          if (pt) {
            consider(pt[0], pt[1], 20, 3.3, b.name, b.kind, b.wikiUrl || resolveObjectWikiUrl(b.id), b.color);
          }
        }
      }
    }

    if (this.settings.showSatellites) {
      if (this.spacecraft) {
        for (let i = 0; i < this.spacecraft.length; i++) {
          const p = this.spacecraft[i];
          const pt = projectDir(p.dir, 0.02);
          if (pt) {
            consider(pt[0], pt[1], 22, p.featured ? 4.4 : 3.8, p.name, p.kind, p.wikiUrl || resolveObjectWikiUrl(p.id), p.color);
          }
        }
      }
      const sats = computeOrbitingSatellites(this.lastFrameTime * 0.001);
      for (let i = 0; i < sats.length; i++) {
        const sat = sats[i];
        const pt = projectDir(sat.dir, 0.04);
        if (pt) {
          consider(pt[0], pt[1], 22, 4.1, sat.name, sat.kind, sat.wikiUrl || resolveObjectWikiUrl(sat.id), sat.color);
        }
      }
    }

    return best;
  }

  triggerStarClickFeedback(x, y, color) {
    const col = color || this.theme.brand;
    this.ripples.push({
      x,
      y,
      radius: 4,
      maxRadius: 56,
      alpha: 0.92,
      speed: 96,
      color: col,
    });
    this.ripples.push({
      x,
      y,
      radius: 2,
      maxRadius: 32,
      alpha: 0.65,
      speed: 62,
      color: '#ffffff',
    });
    this._spawnEmberBurst(x, y, col);
  }

  _drawHoverReticle(ctx, target, nowSec) {
    const r = 12 + Math.sin(nowSec * 3.5) * 1.2;
    const arm = 4.5;
    const color = target.color || this.theme.brand;
    const x = target.x;
    const y = target.y;

    ctx.strokeStyle = fastHexRgba(color, 0.85);
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(x - r, y - r + arm);
    ctx.lineTo(x - r, y - r);
    ctx.lineTo(x - r + arm, y - r);
    ctx.moveTo(x + r - arm, y - r);
    ctx.lineTo(x + r, y - r);
    ctx.lineTo(x + r, y - r + arm);
    ctx.moveTo(x + r, y + r - arm);
    ctx.lineTo(x + r, y + r);
    ctx.lineTo(x + r - arm, y + r);
    ctx.moveTo(x - r + arm, y + r);
    ctx.lineTo(x - r, y + r);
    ctx.lineTo(x - r, y + r - arm);
    ctx.stroke();
  }

  _projectBridgeStars(transition, m, cx, cy, domeRadius) {
    const bsList = transition.bridgeStars;
    const m00 = m[0], m01 = m[1], m02 = m[2];
    const m10 = m[3], m11 = m[4], m12 = m[5];
    const m20 = m[6], m21 = m[7], m22 = m[8];

    for (let i = 0; i < bsList.length; i++) {
      const bs = bsList[i];
      const d = bs.dir;
      const vz = m20 * d[0] + m21 * d[1] + m22 * d[2];
      const k = domeRadius / (1 + (vz < 1.22 ? (1 - vz) * 0.28 : -0.0616));
      bs.sx = cx + (m00 * d[0] + m01 * d[1] + m02 * d[2]) * k;
      bs.sy = cy + (m10 * d[0] + m11 * d[1] + m12 * d[2]) * k;
      bs.z = vz;
    }
    return bsList;
  }

  _updateTransitionIgnition(dt, nowSec, outProj, bridgeProj, inConst, inProj, cx, cy, frameState) {
    const tr = this.transition;
    const bridgeDecay = expSmoothing(dt, 1.5);
    const starDecay = expSmoothing(dt, 1.8);
    for (let i = 0; i < tr.bridgeGlow.length; i++) {
      tr.bridgeGlow[i] *= 1 - bridgeDecay;
    }
    for (let i = 0; i < inConst.stars.length; i++) {
      this.starGlow[i] *= 1 - starDecay;
    }

    const { lineKey, activeWordIndex, words, isPlaying, hasSyncedLyrics } = frameState;
    if (lineKey !== this.lastLineKey) {
      this.lastLineKey = lineKey;
      for (const bubble of this.wordBubbles.values()) {
        bubble.fastFade = true;
      }
    }

    if (hasSyncedLyrics && words && words.length > 0 && activeWordIndex >= 0) {
      this.lastLyricActivitySec = nowSec;
      this.isInstrumentalActive = false;
      const wordKey = `${lineKey}:${activeWordIndex}`;
      const activeWord = words[activeWordIndex];
      const useBridge = tr.bridgeStars.length > 0 && tr.progress < 0.82;

      if (useBridge) {
        const bridgeCount = tr.bridgeStars.length;
        const progressSlot = Math.min(
          bridgeCount - 1,
          Math.max(0, Math.floor(((tr.progress - 0.04) / 0.78) * bridgeCount))
        );
        const targetBridgeIdx = Math.max(progressSlot, tr.bridgeWordCount % bridgeCount);
        tr.bridgeGlow[targetBridgeIdx] = Math.max(tr.bridgeGlow[targetBridgeIdx], 0.92);

        if (activeWord && wordKey !== this.lastActiveWordKey) {
          this.lastActiveWordKey = wordKey;
          const bIdx = tr.bridgeWordCount % bridgeCount;
          tr.bridgeWordCount += 1;
          tr.bridgeGlow[bIdx] = 1.0;

          const star = bridgeProj[bIdx];
          this._emitIgnitionEffects(star, tr.lastIgnitedScreenPt || outProj[tr.fromExitStarIdx]);
          tr.lastIgnitedScreenPt = { sx: star.sx, sy: star.sy };

          const offset = this._computeWordPlacement(bIdx, star, bridgeProj, cx, cy);
          for (const b of this.wordBubbles.values()) {
            b.isCurrent = false;
          }
          this.wordBubbles.set(wordKey, {
            key: wordKey,
            target: 'bridge',
            starIdx: bIdx,
            text: activeWord.text,
            dx: offset.dx,
            dy: offset.dy,
            align: offset.align,
            x: star.sx + offset.dx,
            y: star.sy + offset.dy,
            starColor: star.color,
            age: 0,
            alpha: 0,
            isCurrent: true,
            fastFade: false,
          });
        }
      } else {
        const seq = inConst.sequence;
        const activeStarIdx = seq[activeWordIndex % seq.length];
        this.starGlow[activeStarIdx] = Math.max(this.starGlow[activeStarIdx], 1.0);

        if (activeWord && wordKey !== this.lastActiveWordKey) {
          this.lastActiveWordKey = wordKey;
          const star = inProj[activeStarIdx];
          const fromPt =
            tr.lastIgnitedScreenPt ||
            (bridgeProj.length > 0 ? bridgeProj[bridgeProj.length - 1] : outProj[tr.fromExitStarIdx]);
          this._emitIgnitionEffects(star, fromPt);
          tr.lastIgnitedScreenPt = { sx: star.sx, sy: star.sy };
          this.prevIgnitedStarIdx = activeStarIdx;

          const offset = this._computeWordPlacement(activeStarIdx, star, inProj, cx, cy);
          for (const b of this.wordBubbles.values()) {
            b.isCurrent = false;
          }
          this.wordBubbles.set(wordKey, {
            key: wordKey,
            target: 'hero',
            starIdx: activeStarIdx,
            text: activeWord.text,
            dx: offset.dx,
            dy: offset.dy,
            align: offset.align,
            x: star.sx + offset.dx,
            y: star.sy + offset.dy,
            starColor: star.color,
            age: 0,
            alpha: 0,
            isCurrent: true,
            fastFade: false,
          });
        }
      }
    } else if (isPlaying && tr.bridgeStars.length > 0) {
      const pulseBridge = Math.min(
        tr.bridgeStars.length - 1,
        Math.floor(tr.progress * tr.bridgeStars.length)
      );
      tr.bridgeGlow[pulseBridge] = Math.max(tr.bridgeGlow[pulseBridge], 0.65);
    }

    for (const bubble of this.wordBubbles.values()) {
      let star = null;
      if (bubble.target === 'bridge') star = bridgeProj[bubble.starIdx];
      else if (bubble.target === 'out') star = outProj[bubble.starIdx];
      else star = inProj[bubble.starIdx];
      if (star) {
        bubble.x = clamp(star.sx + bubble.dx, 76, this.width - 76);
        bubble.y = clamp(star.sy + bubble.dy, 64, this.height - 56);
      }
    }
  }

  _drawBridgeConstellation(ctx, tr, outProj, bridgeProj, inProj, outAlpha, inAlpha, nowSec) {
    const lineMult = this.settings.lineOpacity;
    const bright = this.settings.starBrightness;
    const fx = this.settings.effectsIntensity;

    const bLen = bridgeProj.length;
    const totalPts = bLen + 2;

    ctx.setLineDash([4, 6]);
    for (let i = 0; i < totalPts - 1; i++) {
      const aPt = i === 0 ? outProj[tr.fromExitStarIdx] : bridgeProj[i - 1];
      const bPt = i + 1 === totalPts - 1 ? inProj[tr.toEntryStarIdx] : bridgeProj[i];
      if (!aPt || !bPt) continue;

      const aGlow = i === 0 ? outAlpha * 0.45 : (tr.bridgeGlow[i - 1] || 0);
      const bGlow = i + 1 === totalPts - 1 ? (this.starGlow[tr.toEntryStarIdx] || 0) + inAlpha * 0.35 : (tr.bridgeGlow[i] || 0);
      const aAlpha = i === 0 ? outAlpha : clamp((aPt.z - 0.02) * 2.4, 0, 1);
      const bAlpha = i + 1 === totalPts - 1 ? inAlpha : clamp((bPt.z - 0.02) * 2.4, 0, 1);

      const segAlpha = clamp(Math.min(Math.max(aAlpha, 0.2), Math.max(bAlpha, 0.2)) * lineMult, 0, 1);
      const segGlow = aGlow > bGlow ? aGlow : bGlow;

      if (segGlow > 0.08) {
        ctx.strokeStyle = this.themeLuts.bridgeLine[alphaIdx(0.22 * segGlow)];
        ctx.lineWidth = 3.2 + segGlow * 2.8;
        ctx.beginPath();
        ctx.moveTo(aPt.sx, aPt.sy);
        ctx.lineTo(bPt.sx, bPt.sy);
        ctx.stroke();
      }
      ctx.strokeStyle = this.themeLuts.bridgeLine[alphaIdx(0.24 * segAlpha + segGlow * 0.48)];
      ctx.lineWidth = 1.0 + segGlow * 1.4;
      ctx.beginPath();
      ctx.moveTo(aPt.sx, aPt.sy);
      ctx.lineTo(bPt.sx, bPt.sy);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    const bloomAmt = this._getBloomStrength();
    for (let i = 0; i < bLen; i++) {
      const s = bridgeProj[i];
      if (s.z <= 0.02) continue;
      const limbFade = clamp((s.z - 0.02) * 2.5, 0, 1);
      const glow = tr.bridgeGlow[i] || 0;
      const twinkle = 0.86 + 0.14 * Math.sin(nowSec * 2.8 + i * 2.3);
      const baseR = clamp(3.4 - s.mag * 0.45, 1.8, 4.2) * (0.75 + bright * 0.28);
      const starR = baseR * (1 + glow * (0.95 + fx * 0.25)) * limbFade;
      const haloR = starR * (4.2 + glow * (5.6 + fx * 2.2));
      const bloomAlpha = clamp((0.28 + glow * 0.68) * limbFade * twinkle * (0.65 + bright * 0.35), 0, 0.92);

      if (bloomAmt > 0.04) {
        ctx.globalCompositeOperation = 'screen';
        this._drawBloomSprite(ctx, s.sx, s.sy, haloR * (1.35 + bloomAmt * 0.45), s.color, clamp(bloomAlpha * 0.28 * bloomAmt, 0, 0.50));
        this._drawStarSprite(ctx, s.sx, s.sy, haloR, s.color, bloomAlpha);
        ctx.globalCompositeOperation = 'source-over';
      } else {
        this._drawStarSprite(ctx, s.sx, s.sy, haloR, s.color, bloomAlpha);
      }

      const spikeStrength = Math.max(glow, 0.32) * limbFade * clamp(0.45 + fx * 0.65, 0.25, 1.5);
      const spikeLen = starR * (3.6 + glow * (5.0 + fx * 1.5));
      this._drawTaperedSpikes(
        ctx,
        s.sx,
        s.sy,
        spikeLen,
        Math.max(0.75, starR * 0.42),
        WHITE_RGBA[alphaIdx(clamp(0.80 * spikeStrength, 0, 0.90))],
        false
      );

      ctx.globalAlpha = clamp((0.68 + glow * 0.32) * limbFade * twinkle * (0.72 + bright * 0.28), 0, 1);
      ctx.fillStyle = glow > 0.3 ? '#f4f7ff' : s.color;
      ctx.beginPath();
      ctx.arc(s.sx, s.sy, starR, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
  }

  _emitIgnitionEffects(star, prevPt) {
    const fx = this.settings.effectsIntensity;
    const ms = this._musicState;
    const starCol = ms.isIsolated && ms.accentHex
      ? ms.accentHex
      : (ms.isMultiband ? '#ffbf47' : (star.renderColor || star.color));
    if (fx > 0.05 && this.ripples.length < 28) {
      this.ripples.push({
        x: star.sx,
        y: star.sy,
        radius: 4,
        maxRadius: 48 * (0.7 + fx * 0.35),
        alpha: 0.78 * Math.min(1.2, fx),
        speed: 82,
        color: starCol,
      });
      this.ripples.push({
        x: star.sx,
        y: star.sy,
        radius: 2,
        maxRadius: 28 * (0.7 + fx * 0.35),
        alpha: 0.50 * Math.min(1.2, fx),
        speed: 52,
        color: ms.secondaryHex || '#f4f7ff',
      });
    }
    this._spawnEmberBurst(star.sx, star.sy, starCol);
    if (fx > 0.05 && prevPt && this.comets.length < 10) {
      this.comets.push({
        x1: prevPt.sx,
        y1: prevPt.sy,
        x2: star.sx,
        y2: star.sy,
        t: 0,
        duration: 0.28,
        color: starCol,
      });
    }
  }

  _releaseCurrentLyricBubbles() {
    for (const bubble of this.wordBubbles.values()) {
      if (bubble.isCurrent) {
        bubble.isCurrent = false;
        bubble.fastFade = true;
      }
    }
  }

  _updateLyricIgnition(dt, nowSec, hero, projected, cx, cy, frameState) {
    const starDecay = expSmoothing(dt, 1.8);
    for (let i = 0; i < hero.stars.length; i++) {
      this.starGlow[i] *= 1 - starDecay;
    }

    const { lineKey, activeWordIndex, words, isPlaying, hasSyncedLyrics } = frameState;

    if (lineKey !== this.lastLineKey) {
      this.lastLineKey = lineKey;
      for (const bubble of this.wordBubbles.values()) {
        bubble.fastFade = true;
      }
      if (lineKey && isPlaying && Math.random() < 0.38) {
        this._spawnShootingStar(nowSec);
      }
    }

    const decaySec = clamp(this.settings.lyricDecaySec ?? 2.5, 0.5, 10.0);
    const pauseExpired = !isPlaying && this.pausedIdleSec >= decaySec;
    const hasActiveWord = Boolean(hasSyncedLyrics && words && words.length > 0 && activeWordIndex >= 0);

    if (hasActiveWord && !pauseExpired) {
      this.lastLyricActivitySec = nowSec;
      this.isInstrumentalActive = false;

      const seq = hero.sequence;
      const count = Math.min(activeWordIndex + 1, words.length);
      for (let wi = 0; wi < count; wi++) {
        const starIdx = seq[wi % seq.length];
        const distFromCurrent = activeWordIndex - wi;
        const targetGlow = distFromCurrent === 0 ? 1.0 : Math.max(0.24, 0.74 - distFromCurrent * 0.15);
        this.starGlow[starIdx] = Math.max(this.starGlow[starIdx], targetGlow);
      }

      const activeStarIdx = seq[activeWordIndex % seq.length];
      const wordKey = `${lineKey}:${activeWordIndex}`;
      const activeWord = words[activeWordIndex];

      if (activeWord && (wordKey !== this.lastActiveWordKey || (isPlaying && !this.wordBubbles.has(wordKey)))) {
        this.lastActiveWordKey = wordKey;
        const star = projected[activeStarIdx];
        const prevStar =
          this.prevIgnitedStarIdx >= 0 && this.prevIgnitedStarIdx !== activeStarIdx
            ? projected[this.prevIgnitedStarIdx]
            : null;
        this._emitIgnitionEffects(star, prevStar);
        this.prevIgnitedStarIdx = activeStarIdx;

        const offset = this._computeWordPlacement(activeStarIdx, star, projected, cx, cy);
        for (const b of this.wordBubbles.values()) {
          b.isCurrent = false;
        }

        this.wordBubbles.set(wordKey, {
          key: wordKey,
          target: 'hero',
          starIdx: activeStarIdx,
          text: activeWord.text,
          dx: offset.dx,
          dy: offset.dy,
          align: offset.align,
          x: star.sx + offset.dx,
          y: star.sy + offset.dy,
          starColor: star.color,
          age: 0,
          alpha: 0,
          isCurrent: true,
          fastFade: false,
        });
      }

      for (const bubble of this.wordBubbles.values()) {
        if (bubble.target && bubble.target !== 'hero') continue;
        const star = projected[bubble.starIdx];
        if (star) {
          bubble.x = clamp(star.sx + bubble.dx, 76, this.width - 76);
          bubble.y = clamp(star.sy + bubble.dy, 64, this.height - 56);
        }
      }
    } else if (
      isPlaying &&
      this.settings.instrumentalMode &&
      (!hasSyncedLyrics || nowSec - this.lastLyricActivitySec > 4.5)
    ) {
      this.isInstrumentalActive = true;
      // A detected solo has no current word. Retire the previous lyric immediately
      // so it uses the normal fast-fade path instead of remaining on screen.
      this._releaseCurrentLyricBubbles();
      const seq = hero.sequence && hero.sequence.length ? hero.sequence : null;
      const seqLen = seq ? seq.length : hero.stars.length;
      const ms = this._musicState;
      const energy = ms.isIsolated || ms.isMultiband
        ? ms.energy
        : Math.max(
            this.audioEnergy.kick,
            this.audioEnergy.instrumental * 0.92,
            this.audioEnergy.beat * 0.72
          );
      const elapsedSincePulse = nowSec - this.lastInstrumentalPulseSec;

      if ((energy > 0.34 && elapsedSincePulse > 0.38) || elapsedSincePulse > 1.35) {
        this.lastInstrumentalPulseSec = nowSec;
        this.instrumentalStep = (this.instrumentalStep + 1) % seqLen;
        const starIdx = seq ? seq[this.instrumentalStep] : this.instrumentalStep;
        const prevStar =
          this.prevIgnitedStarIdx >= 0 && this.prevIgnitedStarIdx !== starIdx
            ? projected[this.prevIgnitedStarIdx]
            : null;
        this.starGlow[starIdx] = clamp(0.78 + energy * 0.45, 0.78, 1.15);
        this._emitIgnitionEffects(projected[starIdx], prevStar);
        this.prevIgnitedStarIdx = starIdx;
      }
    } else if (!hasSyncedLyrics && isPlaying) {
      this.isInstrumentalActive = false;
      const pulseStar = Math.floor(nowSec * 1.4) % hero.stars.length;
      this.starGlow[pulseStar] = Math.max(this.starGlow[pulseStar], 0.58);
    } else {
      this.isInstrumentalActive = false;
    }
  }

  _computeWordPlacement(starIdx, star, projected, cx, cy) {
    let vx = star.sx - cx;
    let vy = star.sy - cy;
    const len = Math.sqrt(vx * vx + vy * vy);
    if (len < 12) {
      vx = 0;
      vy = -1;
    } else {
      vx /= len;
      vy /= len;
    }

    let dx = vx * 26;
    let dy = vy * 24;

    for (const existing of this.wordBubbles.values()) {
      if (existing.alpha < 0.15) continue;
      const ox = star.sx + dx - existing.x;
      const oy = star.sy + dy - existing.y;
      if (ox * ox + oy * oy < 2116) {
        dy += vy >= 0 ? 28 : -28;
      }
    }

    const align = dx > 10 ? 'left' : dx < -10 ? 'right' : 'center';
    return { dx, dy, align, starIdx };
  }

  _drawHeroConstellation(ctx, heroSky, proj, fadeIn, nowSec, frameState) {
    const hero = heroSky.constellation;
    const edgesFlat = heroSky.edgesFlat;
    const bright = this.settings.starBrightness;
    const fx = this.settings.effectsIntensity;
    const lineMult = this.settings.lineOpacity;
    const bloomAmt = this._getBloomStrength();
    const ms = this._musicState;

    const bass = ms.isIsolated ? ms.energy * 0.9 : clamp(this.audioEnergy.bass, 0, 1.4);
    const kick = ms.isIsolated ? ms.punch : clamp(this.audioEnergy.kick, 0, 1.3);
    const inst = ms.isIsolated ? ms.energy : (ms.isMultiband ? clamp(this.audioEnergy.snare * 0.95 + this.audioEnergy.guitar * 0.5, 0, 1.3) : clamp(this.audioEnergy.instrumental, 0, 1.3));
    const beat = ms.isIsolated ? ms.punch * 0.85 : clamp(this.audioEnergy.beat, 0, 1.2);

    const luts = this.themeLuts;

    // 1. Batch all base hero constellation lines into a single stroke
    ctx.strokeStyle = ms.isMultiband && this.audioEnergy.snare > 0.25
      ? fastHexRgba('#c084fc', clamp((0.18 + this.audioEnergy.snare * 0.34) * fadeIn * lineMult, 0.1, 0.65))
      : (ms.isIsolated && ms.accentHex && ms.energy > 0.18
          ? fastHexRgba(ms.accentHex, clamp((0.16 + ms.energy * 0.28) * fadeIn * lineMult, 0.1, 0.62))
          : luts.heroLine[alphaIdx(clamp(0.18 + inst * 0.18 + kick * 0.08, 0.1, 0.55) * fadeIn * lineMult)]);
    ctx.lineWidth = 1.1 + inst * 0.55;
    ctx.beginPath();
    for (let e = 0; e < edgesFlat.length; e += 2) {
      const sa = proj[edgesFlat[e]];
      const sb = proj[edgesFlat[e + 1]];
      if (sa.z <= -0.15 && sb.z <= -0.15) continue;
      ctx.moveTo(sa.sx, sa.sy);
      ctx.lineTo(sb.sx, sb.sy);
    }
    ctx.stroke();

    // 2. Active glowing edges (skip createLinearGradient when endpoint alphas are uniform)
    for (let e = 0; e < edgesFlat.length; e += 2) {
      const a = edgesFlat[e];
      const b = edgesFlat[e + 1];
      const sa = proj[a];
      const sb = proj[b];
      if (sa.z <= -0.15 && sb.z <= -0.15) continue;
      const ga = this.starGlow[a];
      const gb = this.starGlow[b];
      const maxG = ga > gb ? ga : gb;
      const minG = ga < gb ? ga : gb;
      const edgeGlow = maxG * 0.72 + minG * 0.28 + inst * 0.28 + kick * 0.10;

      if (edgeGlow > 0.03) {
        const coreWidth = 1.45 + edgeGlow * (1.7 + fx * 0.6);
        if (edgeGlow > 0.14 && fx > 0.1) {
          ctx.strokeStyle = ms.isIsolated && ms.accentHex && ms.energy > 0.2
            ? fastHexRgba(ms.accentHex, Math.min(0.36, edgeGlow * 0.26) * fadeIn * lineMult)
            : luts.bridgeLine[alphaIdx(Math.min(0.32, edgeGlow * 0.24) * fadeIn * lineMult)];
          ctx.lineWidth = coreWidth * 2.5;
          ctx.beginPath();
          ctx.moveTo(sa.sx, sa.sy);
          ctx.lineTo(sb.sx, sb.sy);
          ctx.stroke();
        }

        const aAlpha = clamp((0.18 + ga * 0.75 + inst * 0.20) * fadeIn * lineMult, 0, 0.96);
        const bAlpha = clamp((0.18 + gb * 0.75 + inst * 0.20) * fadeIn * lineMult, 0, 0.96);
        if (ms.isMultiband && this.audioEnergy.snare > 0.35) {
          ctx.strokeStyle = fastHexRgba('#c084fc', (aAlpha + bAlpha) * 0.5);
        } else if (Math.abs(aAlpha - bAlpha) < 0.08) {
          ctx.strokeStyle = luts.heroGlow[alphaIdx((aAlpha + bAlpha) * 0.5)];
        } else {
          const grad = ctx.createLinearGradient(sa.sx, sa.sy, sb.sx, sb.sy);
          grad.addColorStop(0, luts.heroGlow[alphaIdx(aAlpha)]);
          grad.addColorStop(1, luts.heroGlow[alphaIdx(bAlpha)]);
          ctx.strokeStyle = grad;
        }

        ctx.lineWidth = coreWidth;
        ctx.beginPath();
        ctx.moveTo(sa.sx, sa.sy);
        ctx.lineTo(sb.sx, sb.sy);
        ctx.stroke();
      }
    }

    const activeStarIdx =
      frameState.hasSyncedLyrics && frameState.activeWordIndex >= 0
        ? hero.sequence[frameState.activeWordIndex % hero.sequence.length]
        : -1;

    if (
      kick > 0.68 &&
      nowSec - this.lastKickRippleAt >= 0.24 &&
      fx > 0.2 &&
      this.ripples.length < 28 &&
      proj.length > 0
    ) {
      const rippleStar = activeStarIdx >= 0 ? proj[activeStarIdx] : proj[0];
      if (rippleStar && rippleStar.z > 0.05) {
        this.lastKickRippleAt = nowSec;
        const rippleCol = ms.isIsolated && ms.accentHex
          ? ms.accentHex
          : (ms.isMultiband ? (this.audioEnergy.snare > this.audioEnergy.kick ? '#c084fc' : '#ff6b7a') : (rippleStar.renderColor || this.theme.brand));
        this.ripples.push({
          x: rippleStar.sx,
          y: rippleStar.sy,
          radius: 4,
          maxRadius: 34 * (0.7 + fx * 0.35),
          alpha: 0.42 * Math.min(1.1, fx) * fadeIn,
          speed: 74,
          color: rippleCol,
        });
      }
    }

    for (let i = 0; i < proj.length; i++) {
      const s = proj[i];
      if (s.z <= 0.01) continue;
      let sCol = s.renderColor;
      if (ms.isIsolated && ms.accentHex && ms.energy > 0.22) {
        sCol = i % 2 === 0 ? ms.accentHex : (ms.secondaryHex || s.renderColor);
      } else if (ms.isMultiband) {
        if (this.audioEnergy.guitar > 0.35 && (i === activeStarIdx || (this.starGlow[i] || 0) > 0.4)) {
          sCol = '#ffbf47';
        } else if (this.audioEnergy.vocal > 0.35 && i === activeStarIdx) {
          sCol = '#fda4af';
        } else if (this.audioEnergy.bass > 0.4 && s.mag < 1.3) {
          sCol = '#ff6b7a';
        }
      }
      const starLimb = clamp((s.z - 0.01) * 2.5, 0, 1);
      const glow = clamp((this.starGlow[i] || 0) + kick * 0.34 + inst * 0.20 + beat * 0.08, 0, 1.45);
      const isActiveStar = i === activeStarIdx;
      const twinkle = 0.85 + 0.15 * Math.sin(nowSec * 2.6 + i * 1.9);
      const baseR = this._computeStarRadius(s.mag, true, bright) * (1 + kick * 0.28 + bass * 0.08);
      const starR = baseR * (1 + glow * (0.95 + fx * 0.25)) * fadeIn * starLimb;

      const haloR = starR * (4.2 + glow * (5.6 + fx * 2.2) + kick * 2.0 + beat * 0.7);
      const bloomAlpha = clamp((0.26 + glow * 0.68) * fadeIn * twinkle * (0.65 + bright * 0.35), 0, 0.94);
      const useOpticalBloom = bloomAmt > 0.04;

      if (useOpticalBloom) {
        ctx.globalCompositeOperation = 'screen';
        const wideBloomR = haloR * (1.45 + glow * 0.65 + kick * 0.35) * clamp(0.55 + bloomAmt * 0.55, 0.4, 1.8);
        this._drawBloomSprite(
          ctx,
          s.sx,
          s.sy,
          wideBloomR,
          sCol,
          clamp(bloomAlpha * (0.24 + glow * 0.20) * bloomAmt, 0, 0.52)
        );
        this._drawStarSprite(ctx, s.sx, s.sy, haloR, sCol, bloomAlpha);
        if ((isActiveStar || (s.mag < 1.1 && glow > 0.25)) && fx > 0.2) {
          const flareW = starR * (6.4 + glow * 7.5 + kick * 2.4) * clamp(0.6 + bloomAmt * 0.45, 0.45, 1.6);
          this._drawFlareSprite(
            ctx,
            s.sx,
            s.sy,
            flareW,
            Math.max(5.0, starR * 2.2),
            sCol,
            clamp((0.24 + glow * 0.42) * fadeIn * clamp(fx, 0.35, 1.35) * clamp(bloomAmt, 0.35, 1.4), 0, 0.68)
          );
        }
        ctx.globalCompositeOperation = 'source-over';
      } else {
        this._drawStarSprite(ctx, s.sx, s.sy, haloR, sCol, bloomAlpha);
      }

      if (glow > 0.1 || s.mag < 1.4) {
        const spikeStrength = Math.max(glow, s.mag < 1.4 ? 0.36 : 0) * fadeIn * clamp(0.45 + fx * 0.65, 0.25, 1.5);
        const spikeLen = starR * (3.8 + glow * (5.2 + fx * 1.7) + kick * 1.4);
        const spikeThick = Math.max(0.85, starR * (isActiveStar ? 0.52 : 0.40));
        this._drawTaperedSpikes(
          ctx,
          s.sx,
          s.sy,
          spikeLen,
          spikeThick,
          WHITE_RGBA[alphaIdx(clamp(0.82 * spikeStrength, 0, 0.90))],
          false
        );

        if (glow > 0.42 && fx > 0.25) {
          this._drawTaperedSpikes(
            ctx,
            s.sx,
            s.sy,
            spikeLen * 0.60,
            spikeThick * 0.85,
            fastHexRgba(sCol, clamp(0.54 * glow * fx * fadeIn, 0, 0.74)),
            true
          );
        }
      }

      // Faint optical Airy diffraction ring around ignited / active giant stars
      if (useOpticalBloom && (isActiveStar || glow > 0.55) && fx > 0.3) {
        ctx.strokeStyle = fastHexRgba(sCol, clamp((0.10 + glow * 0.12) * fadeIn * clamp(bloomAmt, 0.4, 1.4), 0, 0.28));
        ctx.lineWidth = 0.85;
        ctx.beginPath();
        ctx.arc(s.sx, s.sy, starR * (2.35 + kick * 0.30), 0, Math.PI * 2);
        ctx.stroke();
      }

      // Dual-zone photosphere core: spectral limb + soft incandescent core
      ctx.globalAlpha = clamp((0.68 + glow * 0.30) * fadeIn * twinkle * (0.7 + bright * 0.3), 0, 0.96);
      ctx.fillStyle = sCol;
      ctx.beginPath();
      ctx.arc(s.sx, s.sy, starR, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#f4f7ff';
      ctx.beginPath();
      ctx.arc(s.sx, s.sy, starR * clamp(0.48 + glow * 0.18, 0.44, 0.78), 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;

      if (this.showLabels && s.name && isActiveStar && glow > 0.55) {
        this._drawMiniLabel(
          ctx,
          s.upperName || (s.upperName = s.name.toUpperCase()),
          10,
          500,
          this.theme.brand,
          s.sx,
          s.sy + starR + 15,
          0.48 * glow * fadeIn,
          true
        );
      }

      if (this.collectHitTargets && s.z > 0.05 && s.sx > -20 && s.sx < this.width + 20 && s.sy > -20 && s.sy < this.height + 20) {
        this.hitTargets.push({
          x: s.sx,
          y: s.sy,
          hitRadius: 15,
          priority: s.name ? 3.2 : 2.2,
          kind: hero.name,
          name: s.name || s.fallbackHeroName,
          meta: s.metaAmbient,
          note: hero.fact,
          color: sCol || this.theme.brand,
          url: s.wikiUrl,
        });
      }
    }
  }

  _drawComets(ctx, dt) {
    const arr = this.comets;
    for (let i = arr.length - 1; i >= 0; i--) {
      const c = arr[i];
      c.t += dt / c.duration;
      if (c.t >= 1) {
        arr[i] = arr[arr.length - 1];
        arr.pop();
        continue;
      }
      const p = easeOutCubic(c.t);
      const tailP = Math.max(0, p - 0.28);
      const hx = c.x1 + (c.x2 - c.x1) * p;
      const hy = c.y1 + (c.y2 - c.y1) * p;
      const tx = c.x1 + (c.x2 - c.x1) * tailP;
      const ty = c.y1 + (c.y2 - c.y1) * tailP;
      const alpha = (1 - c.t) * 0.9;

      const grad = ctx.createLinearGradient(tx, ty, hx, hy);
      grad.addColorStop(0, 'rgba(255,255,255,0)');
      grad.addColorStop(1, fastHexRgba(c.color, alpha));

      ctx.strokeStyle = grad;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(hx, hy);
      ctx.stroke();

      this._drawStarSprite(ctx, hx, hy, 8.5, c.color, alpha * 0.85);
      const bloomAmt = this._getBloomStrength();
      if (bloomAmt > 0.04) {
        this._drawBloomSprite(ctx, hx, hy, 12 + bloomAmt * 6, c.color, clamp(alpha * 0.32 * bloomAmt, 0, 0.52));
      }
      ctx.fillStyle = WHITE_RGBA[alphaIdx(alpha)];
      ctx.beginPath();
      ctx.arc(hx, hy, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  _drawEmbers(ctx, dt) {
    const damp = Math.exp(-dt * 2.5);
    const arr = this.embers;
    for (let i = arr.length - 1; i >= 0; i--) {
      const e = arr[i];
      e.life += dt;
      if (e.life >= e.maxLife) {
        arr[i] = arr[arr.length - 1];
        arr.pop();
        continue;
      }
      e.x += e.vx * dt;
      e.y += e.vy * dt;
      e.vx *= damp;
      e.vy *= damp;
      ctx.globalAlpha = (1 - e.life / e.maxLife) * 0.85;
      ctx.fillStyle = e.color;
      const d = e.size * 2;
      ctx.fillRect(e.x - e.size, e.y - e.size, d, d);
    }
    ctx.globalAlpha = 1;
  }

  _drawRipples(ctx, dt) {
    const arr = this.ripples;
    ctx.lineWidth = 1.2;
    for (let i = arr.length - 1; i >= 0; i--) {
      const r = arr[i];
      r.radius += dt * (r.speed || 78);
      r.alpha -= dt * 1.15;
      if (r.alpha <= 0 || r.radius >= r.maxRadius) {
        arr[i] = arr[arr.length - 1];
        arr.pop();
        continue;
      }
      ctx.strokeStyle = fastHexRgba(r.color, r.alpha);
      ctx.beginPath();
      ctx.arc(r.x, r.y, r.radius, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  _transformWordText(text) {
    const mode = this.settings.fontCase || 'none';
    if (mode === 'uppercase') return text.toUpperCase();
    if (mode === 'lowercase') return text.toLowerCase();
    if (mode === 'capitalize') {
      return text.replace(/(^|\s)([^\s])/g, (m, p1, p2) => p1 + p2.toUpperCase());
    }
    return text;
  }

  /**
   * Pre-renders each lyric word (active & past variants) onto a tight offscreen canvas ONCE.
   * Eliminates ~30 expensive CPU vector `strokeText`/`fillText` outline rasterizations every frame!
   */
  _getWordBitmap(text, isCurrent, baseSize) {
    if (typeof document === 'undefined') return null;
    const s = this.settings;
    const weight = clamp(Math.round((Number(s.fontWeight) || 600) / 100) * 100, 300, 800);
    const fontCase = s.fontCase || 'none';
    const letterSpacing = clamp(Number(s.fontLetterSpacing ?? 0), -1, 6);
    const strokeWidth = clamp(Number(s.fontStrokeWidth ?? 4.8), 0, 10);
    const strokeColor = s.fontStrokeColor || '#000000';
    const glowStrength = clamp(Number(s.fontGlowStrength ?? 1.0), 0, 2);
    const customColors = Boolean(s.fontCustomColors);
    const activeColor = s.fontColor || '#f4f7ff';
    const pastColor = s.fontPastColor || '#cfe4ff';
    const glowColor = s.fontGlowColor || '#9cc8ff';

    const colorSig = customColors ? `${activeColor}|${pastColor}|${glowColor}` : this.theme.id;
    const sig = `${colorSig}|${baseSize}|${s.fontStyle}|${s.fontFamily}|${weight}|${fontCase}|${letterSpacing}|${strokeWidth}|${strokeColor}|${glowStrength}|${this.effectiveScale}`;
    if (sig !== this.wordCacheSignature) {
      this.wordBitmapCache.clear();
      this.wordCacheSignature = sig;
    }

    const key = `${isCurrent ? 1 : 0}:${text}`;
    const hit = this.wordBitmapCache.get(key);
    if (hit) return hit;

    if (this.wordBitmapCache.size >= 140) {
      const oldestKey = this.wordBitmapCache.keys().next().value;
      this.wordBitmapCache.delete(oldestKey);
    }

    const displayText = this._transformWordText(text);
    const fontSize = isCurrent ? baseSize : Math.round(baseSize * 0.82);
    const drawWeight = isCurrent ? weight : Math.max(300, weight - 200);
    const stylePrefix = s.fontStyle === 'italic' ? 'italic ' : '';
    const fontSpec = `${stylePrefix}${drawWeight} ${fontSize}px ${s.fontFamily}`;

    const off = document.createElement('canvas');
    const octx = off.getContext('2d');
    octx.font = fontSpec;

    const useManualSpacing = Math.abs(letterSpacing) > 0.05;
    let chars = null;
    let charWidths = null;
    let textW;
    if (useManualSpacing) {
      chars = Array.from(displayText);
      charWidths = new Array(chars.length);
      let totalW = 0;
      for (let i = 0; i < chars.length; i++) {
        const cw = octx.measureText(chars[i]).width;
        charWidths[i] = cw;
        totalW += cw + (i < chars.length - 1 ? letterSpacing : 0);
      }
      textW = Math.max(4, Math.ceil(totalW));
    } else {
      textW = Math.max(4, Math.ceil(octx.measureText(displayText).width));
    }

    const padX = Math.max(14, Math.ceil(10 + strokeWidth + glowStrength * 4));
    const padY = Math.max(12, Math.ceil(8 + strokeWidth + glowStrength * 3));
    const logicalW = textW + padX * 2;
    const logicalH = Math.ceil(fontSize * 1.45) + padY * 2;
    const scale = this.effectiveScale || 1;

    off.width = Math.max(1, Math.ceil(logicalW * scale));
    off.height = Math.max(1, Math.ceil(logicalH * scale));
    octx.setTransform(scale, 0, 0, scale, 0, 0);
    octx.font = fontSpec;
    octx.textAlign = 'left';
    octx.textBaseline = 'middle';
    octx.lineJoin = 'round';
    octx.miterLimit = 2;

    const renderTextOp = (isStroke) => {
      if (!useManualSpacing) {
        if (isStroke) octx.strokeText(displayText, padX, cy);
        else octx.fillText(displayText, padX, cy);
        return;
      }
      let cursor = padX;
      for (let i = 0; i < chars.length; i++) {
        if (isStroke) octx.strokeText(chars[i], cursor, cy);
        else octx.fillText(chars[i], cursor, cy);
        cursor += charWidths[i] + letterSpacing;
      }
    };

    const cy = logicalH * 0.5;
    if (isCurrent && glowStrength > 0.02) {
      octx.lineWidth = strokeWidth + 2.6 * glowStrength + 2.0;
      octx.strokeStyle = customColors
        ? fastHexRgba(glowColor, clamp(0.32 * glowStrength, 0.05, 0.72))
        : (glowStrength === 1.0 ? this.theme.wordStroke : fastHexRgba(this.theme.brand, clamp(0.28 * glowStrength, 0.04, 0.65)));
      renderTextOp(true);
    }

    if (strokeWidth > 0.05) {
      octx.lineWidth = isCurrent ? strokeWidth : Math.max(0.8, strokeWidth * 0.75);
      octx.strokeStyle = fastHexRgba(strokeColor, isCurrent ? 0.94 : 0.80);
      renderTextOp(true);
    }

    octx.fillStyle = customColors
      ? (isCurrent ? activeColor : fastHexRgba(pastColor, 0.82))
      : (isCurrent ? '#f4f7ff' : this.theme.wordPastFill);
    renderTextOp(false);

    const entry = {
      canvas: off,
      w: logicalW,
      h: logicalH,
      padX,
      textW,
      cy,
    };
    this.wordBitmapCache.set(key, entry);
    return entry;
  }

  _drawWordBubbles(ctx, dt, fadeIn, frameState = {}) {
    const baseSize = clamp(this.settings.wordFontSize || 20, 14, 28);
    const decaySec = clamp(this.settings.lyricDecaySec ?? 2.5, 0.5, 10.0);
    const effect = this.settings.wordEffect || 'rise';
    const pauseExpired = !frameState.isPlaying && this.pausedIdleSec >= decaySec;
    const inLerp = expSmoothing(dt, 14);
    const speedMult = 2.5 / decaySec;

    for (const [key, b] of this.wordBubbles.entries()) {
      b.age += dt;
      if (pauseExpired) {
        b.isCurrent = false;
        b.fastFade = true;
      }
      if (b.isCurrent) {
        b.alpha += (1 - b.alpha) * inLerp;
      } else {
        const decayRate = (b.fastFade ? 2.4 : 1.05) * speedMult;
        b.alpha *= Math.exp(-dt * decayRate);
      }

      if (b.alpha <= 0.015 && !b.isCurrent) {
        this.wordBubbles.delete(key);
        continue;
      }

      let offsetX = 0;
      let offsetY = 0;
      let scale = 1;

      if (effect === 'rise') {
        offsetY = (1 - easeOutCubic(Math.min(1, b.age * 4.5))) * 8;
      } else if (effect === 'drift') {
        const dx = b.dx || 0;
        const dy = b.dy || 0;
        const dist = Math.sqrt(dx * dx + dy * dy) || 1;
        const outAmt = (1 - b.alpha) * 14 + (1 - easeOutCubic(Math.min(1, b.age * 4.2))) * -4;
        offsetX = (dx / dist) * outAmt;
        offsetY = (dy / dist) * outAmt;
      } else if (effect === 'pulse') {
        if (b.isCurrent && b.age < 0.2) {
          scale = 1 + Math.sin(b.age * 5.2 * Math.PI) * 0.16;
        }
      } else if (effect === 'glow') {
        offsetY = Math.sin(b.age * 2.4) * 1.6;
      }

      const finalAlpha = clamp(b.alpha * fadeIn, 0, 1);
      if (finalAlpha <= 0.005) continue;

      const bmp = this._getWordBitmap(b.text, b.isCurrent, baseSize);
      if (!bmp) continue;

      let anchorOffsetX = -bmp.padX;
      if (b.align === 'center') anchorOffsetX = -(bmp.padX + bmp.textW * 0.5);
      else if (b.align === 'right') anchorOffsetX = -(bmp.padX + bmp.textW);

      const drawX = b.x + offsetX;
      const drawY = b.y + offsetY;

      if (scale === 1) {
        ctx.globalAlpha = finalAlpha;
        ctx.drawImage(bmp.canvas, drawX + anchorOffsetX, drawY - bmp.cy, bmp.w, bmp.h);
        if (effect === 'glow' && b.isCurrent) {
          const shimmer = 0.12 + 0.14 * Math.sin(b.age * 5.0);
          if (shimmer > 0.02) {
            ctx.globalAlpha = finalAlpha * shimmer;
            ctx.drawImage(bmp.canvas, drawX + anchorOffsetX, drawY - bmp.cy, bmp.w, bmp.h);
          }
        }
      } else {
        ctx.save();
        ctx.translate(drawX, drawY);
        ctx.scale(scale, scale);
        ctx.globalAlpha = finalAlpha;
        ctx.drawImage(bmp.canvas, anchorOffsetX, -bmp.cy, bmp.w, bmp.h);
        ctx.restore();
      }
    }
    ctx.globalAlpha = 1;
  }

  _drawMiniLabel(ctx, text, fontSize, weight, color, x, y, alpha, centered) {
    if (alpha <= 0.015 || typeof document === 'undefined') return;
    const sig = `${this.settings.fontFamily}|${this.effectiveScale}`;
    if (sig !== this.miniLabelSig) {
      this.miniLabelCache.clear();
      this.miniLabelSig = sig;
    }

    const key = `${fontSize}|${weight}|${color}|${text}`;
    let entry = this.miniLabelCache.get(key);
    if (!entry) {
      if (this.miniLabelCache.size >= 220) {
        const oldest = this.miniLabelCache.keys().next().value;
        this.miniLabelCache.delete(oldest);
      }
      const fontSpec = `${weight} ${fontSize}px ${this.settings.fontFamily}`;
      const off = document.createElement('canvas');
      const octx = off.getContext('2d');
      octx.font = fontSpec;
      const w = Math.max(4, Math.ceil(octx.measureText(text).width) + 6);
      const h = Math.ceil(fontSize * 1.5) + 4;
      const scale = this.effectiveScale || 1;
      off.width = Math.max(1, Math.ceil(w * scale));
      off.height = Math.max(1, Math.ceil(h * scale));
      octx.setTransform(scale, 0, 0, scale, 0, 0);
      octx.font = fontSpec;
      octx.textAlign = 'left';
      octx.textBaseline = 'alphabetic';
      octx.fillStyle = color;
      const baselineY = Math.ceil(fontSize * 1.15);
      octx.fillText(text, 3, baselineY);
      entry = { canvas: off, w, h, baselineY };
      this.miniLabelCache.set(key, entry);
    }

    ctx.globalAlpha = alpha > 1 ? 1 : alpha;
    const drawX = centered ? x - entry.w * 0.5 : x - 3;
    ctx.drawImage(entry.canvas, drawX, y - entry.baselineY, entry.w, entry.h);
    ctx.globalAlpha = 1;
  }

  _getTitleBitmap(hero) {
    if (typeof document === 'undefined') return null;
    const sig = `${this.theme.id}|${this.settings.fontFamily}|${this.effectiveScale}`;
    if (sig !== this.titleCacheFont) {
      this.titleBitmapCache.clear();
      this.titleCacheFont = sig;
    }
    const existing = this.titleBitmapCache.get(hero.name);
    if (existing) return existing;

    const label = `${hero.name.toUpperCase()}  ·  ${hero.title.toUpperCase()}`;
    const fontSpec = `500 11px ${this.settings.fontFamily}`;
    const off = document.createElement('canvas');
    const octx = off.getContext('2d');
    octx.font = fontSpec;
    const logicalW = Math.ceil(octx.measureText(label).width) + 16;
    const logicalH = 24;
    const scale = this.effectiveScale || 1;
    off.width = Math.max(1, Math.ceil(logicalW * scale));
    off.height = Math.max(1, Math.ceil(logicalH * scale));
    octx.setTransform(scale, 0, 0, scale, 0, 0);
    octx.font = fontSpec;
    octx.textAlign = 'center';
    octx.textBaseline = 'alphabetic';
    octx.fillStyle = this.theme.titleFill;
    octx.fillText(label, logicalW * 0.5, 16);

    const entry = { canvas: off, w: logicalW, h: logicalH };
    this.titleBitmapCache.set(hero.name, entry);
    return entry;
  }

  _drawConstellationTitle(ctx, hero, x, y, fadeIn, cy, minDim, bottomClearY) {
    const safeBottom = Number.isFinite(bottomClearY) ? bottomClearY : this.height - 62;
    let drawY = y;
    if (drawY > safeBottom) {
      const minBelowConst = cy + minDim * 0.21;
      if (safeBottom >= minBelowConst) {
        drawY = safeBottom;
      } else {
        drawY = Math.max(76, cy - minDim * 0.30 * clamp(this.currentZoom, 0.65, 1.15) - 24);
      }
    }

    const bmp = this._getTitleBitmap(hero);
    if (bmp) {
      ctx.globalAlpha = clamp(fadeIn, 0, 1);
      ctx.drawImage(bmp.canvas, x - bmp.w * 0.5, drawY - 16, bmp.w, bmp.h);
      ctx.globalAlpha = 1;
    }
  }

  _hexToRgba(hex, alpha) {
    return fastHexRgba(hex, alpha);
  }
}

export const __MATH_DEBUG__ = { rotateVecByQuat, quatSlerp, quatToMat3 };
