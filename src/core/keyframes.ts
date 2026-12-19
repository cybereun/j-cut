// 키프레임 애니메이션 (위치·크기·회전·불투명도)
// 키프레임 시간은 클립 시작 기준(초, 타임라인 시간). 프리뷰와 FFmpeg 수식이 같은 보간식을 쓴다.
import { Clip, Easing, Keyframe, Transform } from './types';
import { uid } from './timeline';

export const ANIM_PROPS = ['x', 'y', 'scale', 'rotation', 'opacity'] as const;
export type AnimProp = (typeof ANIM_PROPS)[number];

export const EASINGS: Array<{ id: Easing; name: string }> = [
  { id: 'linear', name: '일정하게' },
  { id: 'ease', name: '부드럽게' },
  { id: 'easeIn', name: '천천히 시작' },
  { id: 'easeOut', name: '천천히 끝' },
  { id: 'hold', name: '멈춤(점프)' },
];

export function ease(e: Easing, p: number): number {
  switch (e) {
    case 'ease':
      return p * p * (3 - 2 * p);
    case 'easeIn':
      return p * p;
    case 'easeOut':
      return p * (2 - p);
    case 'hold':
      return 0;
    default:
      return p;
  }
}

export const hasKeyframes = (c: Clip) => !!c.keyframes && c.keyframes.length > 0;

export function sortKfs(k: Keyframe[]): Keyframe[] {
  return [...k].sort((a, b) => a.t - b.t);
}

/** 키프레임 배열을 시간 t 에서 평가 */
export function evalKeyframes(kfs: Keyframe[], t: number): Transform {
  const k = sortKfs(kfs);
  if (t <= k[0].t) return { ...k[0].transform };
  const last = k[k.length - 1];
  if (t >= last.t) return { ...last.transform };
  for (let i = 0; i < k.length - 1; i++) {
    const a = k[i];
    const b = k[i + 1];
    if (t < b.t) {
      const p = ease(a.easing, (t - a.t) / Math.max(1e-9, b.t - a.t));
      const out = {} as Transform;
      for (const prop of ANIM_PROPS) out[prop] = a.transform[prop] + (b.transform[prop] - a.transform[prop]) * p;
      return out;
    }
  }
  return { ...last.transform };
}

/** 클립 내 시간 local 에서의 변형 */
export function transformAt(c: Clip, local: number): Transform {
  return hasKeyframes(c) ? evalKeyframes(c.keyframes!, local) : c.transform;
}

export function keyframeNear(c: Clip, local: number, tol = 1 / 60): Keyframe | undefined {
  return c.keyframes?.find((k) => Math.abs(k.t - local) <= tol);
}

/** 현재 시간에 키프레임 추가(이미 있으면 그대로) */
export function addKeyframe(c: Clip, local: number, tol = 1 / 60): Clip {
  if (keyframeNear(c, local, tol)) return c;
  const kf: Keyframe = { id: uid('kf'), t: local, transform: { ...transformAt(c, local) }, easing: 'ease' };
  return { ...c, keyframes: sortKfs([...(c.keyframes || []), kf]) };
}

export function removeKeyframe(c: Clip, id: string): Clip {
  const k = (c.keyframes || []).filter((x) => x.id !== id);
  // 마지막 키프레임을 지우면 그 값을 고정 변형으로 남긴다
  if (!k.length) return { ...c, transform: { ...transformAt(c, c.keyframes?.find((x) => x.id === id)?.t ?? 0) }, keyframes: undefined };
  return { ...c, keyframes: k };
}

export function clearKeyframes(c: Clip, local: number): Clip {
  return { ...c, transform: { ...transformAt(c, local) }, keyframes: undefined };
}

export function setKeyframeEasing(c: Clip, id: string, easing: Easing): Clip {
  return { ...c, keyframes: (c.keyframes || []).map((k) => (k.id === id ? { ...k, easing } : k)) };
}

/**
 * 변형 값 변경. 키프레임이 있으면 현재 시간의 키프레임을 만들거나 고쳐 쓰고(CapCut 방식),
 * 없으면 클립 전체 변형을 바꾼다.
 */
export function patchTransformAt(c: Clip, local: number, patch: Partial<Transform>, tol = 1 / 60): Clip {
  if (!hasKeyframes(c)) return { ...c, transform: { ...c.transform, ...patch } };
  const near = keyframeNear(c, local, tol);
  if (near) return { ...c, keyframes: c.keyframes!.map((k) => (k.id === near.id ? { ...k, transform: { ...k.transform, ...patch } } : k)) };
  const kf: Keyframe = { id: uid('kf'), t: local, transform: { ...transformAt(c, local), ...patch }, easing: 'ease' };
  return { ...c, keyframes: sortKfs([...c.keyframes!, kf]) };
}

/** 클립 앞부분이 delta 초 잘렸을 때 (분할·트림·무음 컷) — 애니메이션은 원래 위치를 유지 */
export function shiftKeyframes(kfs: Keyframe[] | undefined, delta: number): Keyframe[] | undefined {
  if (!kfs || !kfs.length) return kfs;
  return kfs.map((k) => ({ ...k, id: uid('kf'), t: k.t - delta }));
}

/** 속도 변경으로 클립 길이가 factor 배가 될 때 */
export function scaleKeyframes(kfs: Keyframe[] | undefined, factor: number): Keyframe[] | undefined {
  if (!kfs || !kfs.length) return kfs;
  return kfs.map((k) => ({ ...k, t: k.t * factor }));
}

export function animates(c: Clip, prop: AnimProp): boolean {
  if (!hasKeyframes(c)) return false;
  const v = c.keyframes![0].transform[prop];
  return c.keyframes!.some((k) => Math.abs(k.transform[prop] - v) > 1e-6);
}

const num = (v: number) => {
  const s = Number(v.toFixed(6)).toString();
  return v < 0 ? `(${s})` : s;
};

function easeExpr(e: Easing, p: string): string {
  switch (e) {
    case 'ease':
      return `(${p})*(${p})*(3-2*(${p}))`;
    case 'easeIn':
      return `(${p})*(${p})`;
    case 'easeOut':
      return `(${p})*(2-(${p}))`;
    case 'hold':
      return '0';
    default:
      return `(${p})`;
  }
}

/**
 * FFmpeg 표현식 (쉼표 포함 — 필터 그래프에 넣을 땐 escapeExpr 사용)
 * map: 키프레임 값 → 출력 값 변환 (예: 좌표 배율)
 */
export function ffmpegKfExpr(kfs: Keyframe[], prop: AnimProp, T: string, map: (v: number) => number = (v) => v): string {
  const k = sortKfs(kfs);
  const v = (i: number) => map(k[i].transform[prop]);
  let expr = num(v(k.length - 1));
  for (let i = k.length - 2; i >= 0; i--) {
    const a = k[i];
    const b = k[i + 1];
    const dt = Math.max(1e-6, b.t - a.t);
    const p = `(${T}-${num(a.t)})/${num(dt)}`;
    const seg = Math.abs(v(i + 1) - v(i)) < 1e-9 ? num(v(i)) : `${num(v(i))}+${num(v(i + 1) - v(i))}*${easeExpr(a.easing, p)}`;
    expr = `if(lt(${T},${num(b.t)}),${seg},${expr})`;
  }
  return `if(lt(${T},${num(k[0].t)}),${num(v(0))},${expr})`;
}

export const escapeExpr = (e: string) => e.replace(/,/g, '\\,');
