const toLinear = value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
export const srgbToLinear = Array.from({ length: 256 }, (_, byte) => toLinear(byte / 255));

export function colorHex(color) {
  if (typeof color !== 'string' || !/^#?(?:[\da-f]{3}|[\da-f]{6})$/i.test(color.trim())) {
    throw new Error('请输入十六进制颜色，例如 #A84F32。');
  }
  const hex = color.trim().replace(/^#/, '').toUpperCase();
  return '#' + (hex.length === 3 ? hex.replace(/./g, digit => digit.repeat(2)) : hex);
}

export function hexToLinear(hex) {
  return [1, 3, 5].map(start => srgbToLinear[parseInt(hex.slice(start, start + 2), 16)]);
}

export function linearToHex(rgb) {
  return '#' + rgb.map(value => {
    const srgb = value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055;
    return Math.round(255 * Math.min(1, Math.max(0, srgb))).toString(16).padStart(2, '0');
  }).join('').toUpperCase();
}

export function linearToLab([r, g, b]) {
  // XYZ normalized to the sRGB D65 reference white.
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
  const y = 0.2126729 * r + 0.7151522 * g + 0.0721750 * b;
  const z = (0.0193339 * r + 0.1191920 * g + 0.9503041 * b) / 1.08883;
  const f = value => value > (6 / 29) ** 3 ? Math.cbrt(value) : value / (3 * (6 / 29) ** 2) + 4 / 29;
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}

const radians = Math.PI / 180;
const cos = degrees => Math.cos(degrees * radians);
const sin = degrees => Math.sin(degrees * radians);
const chromaFactor = chroma => Math.sqrt(chroma ** 7 / (chroma ** 7 + 25 ** 7));
const hue = (a, b) => (Math.atan2(b, a) / radians + 360) % 360;

export function deltaE2000([l1, a1, b1], [l2, a2, b2]) {
  const chroma = (Math.hypot(a1, b1) + Math.hypot(a2, b2)) / 2;
  const aScale = 1 + (1 - chromaFactor(chroma)) / 2;
  const c1 = Math.hypot(a1 * aScale, b1);
  const c2 = Math.hypot(a2 * aScale, b2);
  const h1 = hue(a1 * aScale, b1);
  const h2 = hue(a2 * aScale, b2);
  let hueDelta = h2 - h1;
  let meanHue = (h1 + h2) / 2;
  if (c1 * c2 === 0) {
    hueDelta = 0;
    meanHue = h1 + h2;
  } else if (Math.abs(hueDelta) > 180) {
    hueDelta += hueDelta > 0 ? -360 : 360;
    meanHue += meanHue < 180 ? 180 : -180;
  }
  const meanL = (l1 + l2) / 2;
  const meanC = (c1 + c2) / 2;
  const t = 1 - 0.17 * cos(meanHue - 30) + 0.24 * cos(2 * meanHue) +
    0.32 * cos(3 * meanHue + 6) - 0.20 * cos(4 * meanHue - 63);
  const lightness = (l2 - l1) / (1 + 0.015 * (meanL - 50) ** 2 / Math.sqrt(20 + (meanL - 50) ** 2));
  const chromatic = (c2 - c1) / (1 + 0.045 * meanC);
  const hueTerm = 2 * Math.sqrt(c1 * c2) * sin(hueDelta / 2) / (1 + 0.015 * meanC * t);
  const rotation = -2 * chromaFactor(meanC) * sin(60 * Math.exp(-(((meanHue - 275) / 25) ** 2)));
  return Math.sqrt(lightness ** 2 + chromatic ** 2 + hueTerm ** 2 + rotation * chromatic * hueTerm);
}
