// 색 보정/필터 → (프리뷰) SVG 필터 / (내보내기) FFmpeg 필터 변환
// 두 경로가 같은 수학(밝기·대비 = 채널별 선형, 나머지 = 3x3 색 행렬)을 사용해 결과가 일치한다.
import { DEFAULT_FILTERS, Filters } from './types';

type M3 = number[]; // row-major 3x3

const mul = (a: M3, b: M3): M3 => {
  const r: M3 = new Array(9).fill(0);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) r[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j];
  return r;
};
const I3: M3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

function saturateM(s: number): M3 {
  return [
    0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s,
    0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s,
    0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s,
  ];
}
function hueM(deg: number): M3 {
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [
    0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928,
    0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.14, 0.072 - c * 0.072 - s * 0.283,
    0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072,
  ];
}
function grayM(g: number): M3 {
  const t = 1 - g;
  return [
    0.2126 + 0.7874 * t, 0.7152 - 0.7152 * t, 0.0722 - 0.0722 * t,
    0.2126 - 0.2126 * t, 0.7152 + 0.2848 * t, 0.0722 - 0.0722 * t,
    0.2126 - 0.2126 * t, 0.7152 - 0.7152 * t, 0.0722 + 0.9278 * t,
  ];
}
function sepiaM(s: number): M3 {
  const t = 1 - s;
  return [
    0.393 + 0.607 * t, 0.769 - 0.769 * t, 0.189 - 0.189 * t,
    0.349 - 0.349 * t, 0.686 + 0.314 * t, 0.168 - 0.168 * t,
    0.272 - 0.272 * t, 0.534 - 0.534 * t, 0.131 + 0.869 * t,
  ];
}
function tempM(t: number): M3 {
  return [1 + 0.15 * t, 0, 0, 0, 1 + 0.02 * t, 0, 0, 0, 1 - 0.15 * t];
}

export function colorMatrix(f: Filters): M3 {
  let m = I3;
  // 적용 순서: 채도 → 색조 → 흑백 → 세피아 → 색온도 (행렬은 왼쪽에 곱한다)
  if (f.saturation !== 1) m = mul(saturateM(f.saturation), m);
  if (f.hue !== 0) m = mul(hueM(f.hue), m);
  if (f.grayscale > 0) m = mul(grayM(f.grayscale), m);
  if (f.sepia > 0) m = mul(sepiaM(f.sepia), m);
  if (f.temperature !== 0) m = mul(tempM(f.temperature), m);
  return m;
}

export function isIdentity(f: Filters): boolean {
  return (Object.keys(DEFAULT_FILTERS) as (keyof Filters)[]).every((k) => Math.abs(f[k] - DEFAULT_FILTERS[k]) < 1e-6);
}

const isI3 = (m: M3) => m.every((v, i) => Math.abs(v - I3[i]) < 1e-6);
const n = (v: number) => Number(v.toFixed(5));

/** 밝기·대비: v' = v*slope + intercept (0..1 기준) */
export function linearParams(f: Filters) {
  return { slope: f.brightness * f.contrast, intercept: 0.5 * (1 - f.contrast) };
}

/** FFmpeg 필터 체인 문자열 (비어 있으면 '') */
export function ffmpegFilters(f: Filters, blurScale = 1): string {
  const parts: string[] = [];
  const { slope, intercept } = linearParams(f);
  if (Math.abs(slope - 1) > 1e-6 || Math.abs(intercept) > 1e-6) {
    const e = `clip(val*${n(slope)}+${n(intercept * 255)}\\,0\\,255)`;
    parts.push(`lutrgb=r=${e}:g=${e}:b=${e}`);
  }
  const m = colorMatrix(f);
  if (!isI3(m)) {
    const k = ['rr', 'rg', 'rb', 'gr', 'gg', 'gb', 'br', 'bg', 'bb'];
    parts.push('colorchannelmixer=' + k.map((key, i) => `${key}=${n(m[i])}`).join(':'));
  }
  if (f.blur > 0.05) parts.push(`gblur=sigma=${n(f.blur * blurScale)}`);
  if (f.vignette > 0.01) parts.push(`vignette=angle=${n((f.vignette * Math.PI) / 2.6)}`);
  return parts.join(',');
}

/** 프리뷰용 SVG 필터 내용 (filter 요소 안에 들어갈 마크업) */
export function svgFilterPrimitives(f: Filters, blurScale = 1): string {
  const { slope, intercept } = linearParams(f);
  const m = colorMatrix(f);
  let s = '';
  if (Math.abs(slope - 1) > 1e-6 || Math.abs(intercept) > 1e-6) {
    const fn = (c: string) => `<feFunc${c} type="linear" slope="${n(slope)}" intercept="${n(intercept)}"/>`;
    s += `<feComponentTransfer>${fn('R')}${fn('G')}${fn('B')}</feComponentTransfer>`;
  }
  if (!isI3(m)) {
    const v = [m[0], m[1], m[2], 0, 0, m[3], m[4], m[5], 0, 0, m[6], m[7], m[8], 0, 0, 0, 0, 0, 1, 0].map(n).join(' ');
    s += `<feColorMatrix type="matrix" values="${v}"/>`;
  }
  if (f.blur > 0.05) s += `<feGaussianBlur stdDeviation="${n(f.blur * blurScale)}" edgeMode="duplicate"/>`;
  return s;
}

export interface FilterPreset {
  id: string;
  name: string;
  filters: Partial<Filters>;
}

export const FILTER_PRESETS: FilterPreset[] = [
  { id: 'none', name: '원본', filters: {} },
  { id: 'vivid', name: '선명하게', filters: { contrast: 1.15, saturation: 1.35 } },
  { id: 'warm', name: '따뜻한', filters: { temperature: 0.6, saturation: 1.1, brightness: 1.03 } },
  { id: 'cool', name: '시원한', filters: { temperature: -0.6, saturation: 1.05 } },
  { id: 'bw', name: '흑백', filters: { grayscale: 1, contrast: 1.15 } },
  { id: 'noir', name: '누아르', filters: { grayscale: 1, contrast: 1.45, brightness: 0.92, vignette: 0.6 } },
  { id: 'vintage', name: '빈티지', filters: { sepia: 0.45, contrast: 0.9, saturation: 0.85, vignette: 0.4 } },
  { id: 'film', name: '필름', filters: { contrast: 0.92, saturation: 0.8, temperature: 0.25, brightness: 1.04 } },
  { id: 'dreamy', name: '몽환', filters: { brightness: 1.08, contrast: 0.85, saturation: 1.15, blur: 0.8 } },
  { id: 'drama', name: '드라마틱', filters: { contrast: 1.35, saturation: 0.85, vignette: 0.55 } },
  { id: 'fade', name: '페이드', filters: { contrast: 0.75, brightness: 1.08, saturation: 0.8 } },
  { id: 'cyber', name: '사이버', filters: { hue: 25, saturation: 1.4, contrast: 1.1, temperature: -0.4 } },
  { id: 'golden', name: '골든아워', filters: { temperature: 0.9, saturation: 1.2, contrast: 1.05 } },
  { id: 'mono-warm', name: '세피아', filters: { sepia: 1 } },
];

export function applyPreset(p: FilterPreset): Filters {
  return { ...DEFAULT_FILTERS, ...p.filters };
}

/** CSS filter 문자열 (썸네일 미리보기용 근사) */
export function cssApprox(f: Filters): string {
  const parts: string[] = [];
  if (f.brightness !== 1) parts.push(`brightness(${f.brightness})`);
  if (f.contrast !== 1) parts.push(`contrast(${f.contrast})`);
  if (f.saturation !== 1) parts.push(`saturate(${f.saturation})`);
  if (f.hue) parts.push(`hue-rotate(${f.hue}deg)`);
  if (f.grayscale) parts.push(`grayscale(${f.grayscale})`);
  if (f.sepia || f.temperature > 0) parts.push(`sepia(${Math.min(1, f.sepia + Math.max(0, f.temperature) * 0.3)})`);
  if (f.temperature < 0) parts.push(`hue-rotate(${f.temperature * 15}deg)`);
  if (f.blur) parts.push(`blur(${Math.min(2, f.blur)}px)`);
  return parts.join(' ') || 'none';
}
