// 장면 전환: 목록, 타임라인 규칙, 프리뷰 합성(FFmpeg xfade 와 같은 수식)
//
// 전환은 들어오는 클립(B)에 저장한다. 타임라인 길이는 바뀌지 않는다.
// 전환 구간(B 시작 ~ +d) 동안 앞 클립(A)은 끝점 너머로 이어서 재생되고(꼬리),
// A 꼬리와 B 를 섞는다. 내보내기는 FFmpeg xfade 로 같은 결과를 만든다.
import { Clip, Project, Transition, TransitionType } from './types';
import { clipEnd } from './timeline';

export const TRANSITIONS: Array<{ id: TransitionType; name: string; group: string }> = [
  { id: 'fade', name: '디졸브', group: '페이드' },
  { id: 'fadeblack', name: '검정 페이드', group: '페이드' },
  { id: 'fadewhite', name: '화이트 플래시', group: '페이드' },
  { id: 'wipeleft', name: '왼쪽 와이프', group: '와이프' },
  { id: 'wiperight', name: '오른쪽 와이프', group: '와이프' },
  { id: 'wipeup', name: '위로 와이프', group: '와이프' },
  { id: 'wipedown', name: '아래로 와이프', group: '와이프' },
  { id: 'slideleft', name: '왼쪽 밀기', group: '슬라이드' },
  { id: 'slideright', name: '오른쪽 밀기', group: '슬라이드' },
  { id: 'slideup', name: '위로 밀기', group: '슬라이드' },
  { id: 'slidedown', name: '아래로 밀기', group: '슬라이드' },
  { id: 'circleopen', name: '원형 열기', group: '도형' },
  { id: 'circleclose', name: '원형 닫기', group: '도형' },
  { id: 'radial', name: '시계 방향', group: '도형' },
];

export const DEFAULT_TRANSITION_DURATION = 0.6;
export const MIN_TRANSITION = 0.1;

export function transitionName(t: TransitionType): string {
  return TRANSITIONS.find((x) => x.id === t)?.name || t;
}

/** 전환 길이: 클립 길이를 넘지 않는다 */
export function transitionDuration(c: Clip): number {
  if (!c.transition) return 0;
  return Math.max(0, Math.min(c.transition.duration, c.duration));
}

/** 같은 트랙에서 c 바로 앞에 붙어 있는 클립 (없으면 null → 투명에서 전환) */
export function prevAdjacent(p: Project, c: Clip): Clip | null {
  let best: Clip | null = null;
  for (const x of p.clips) {
    if (x.trackId !== c.trackId || x.id === c.id || x.type !== 'media') continue;
    if (Math.abs(clipEnd(x) - c.start) < 1e-3) best = x;
  }
  return best;
}

/** 플레이헤드에서 가장 가까운 컷(같은 트랙에서 앞 클립과 붙어 있는 클립 시작) */
export function nearestCut(p: Project, trackIds: string[], t: number): Clip | null {
  let best: Clip | null = null;
  let bd = Infinity;
  for (const c of p.clips) {
    if (c.type !== 'media' || !trackIds.includes(c.trackId)) continue;
    if (!prevAdjacent(p, c)) continue;
    const d = Math.abs(c.start - t);
    if (d < bd) {
      bd = d;
      best = c;
    }
  }
  return best;
}

export function setTransition(c: Clip, tr: Transition | null): Clip {
  if (!tr) {
    const { transition: _drop, ...rest } = c;
    return rest as Clip;
  }
  return { ...c, transition: { type: tr.type, duration: Math.max(MIN_TRANSITION, Math.min(tr.duration, c.duration)) } };
}

// ── 프리뷰 합성 수식 (FFmpeg vf_xfade.c 와 동일. P = 1 - p)

export const smoothstep = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** fadeblack/fadewhite 가중치 [A, 배경색, B] */
export function fadeColorWeights(p: number): [number, number, number] {
  const P = 1 - p;
  const s1 = smoothstep(0.8, 1, P);
  const s2 = smoothstep(0.2, 1, P);
  return [s1 * P, (1 - s1) * P + s2 * (1 - P), (1 - s2) * (1 - P)];
}

/** circleopen/close 에서 중심 거리 비율 u(0..1) 지점의 A 가중치 */
export function circleWeightA(type: 'circleopen' | 'circleclose', p: number, u: number): number {
  const P = 1 - p;
  if (type === 'circleopen') return smoothstep(0, 1, u + (P - 0.5) * 3);
  return 1 - smoothstep(0, 1, u + (1 - P - 0.5) * 3);
}

/** radial: 각도 θ = atan2(x-W/2, y-H/2) 에서의 A 가중치 */
export function radialWeightA(p: number, theta: number): number {
  const P = 1 - p;
  return 1 - smoothstep(0, 1, theta - (P - 0.5) * Math.PI * 2.5);
}

/** 테스트·검증용: 한 픽셀에서 A 가중치 (fadeblack/white 는 A 가중치만) */
export function weightA(type: TransitionType, p: number, x: number, y: number, W: number, H: number): number {
  const P = 1 - p;
  switch (type) {
    case 'fade':
      return 1 - p;
    case 'fadeblack':
    case 'fadewhite':
      return fadeColorWeights(p)[0];
    case 'wipeleft':
      return x > W * P ? 0 : 1;
    case 'wiperight':
      return x > W * (1 - P) ? 1 : 0;
    case 'wipeup':
      return y > H * P ? 0 : 1;
    case 'wipedown':
      return y > H * (1 - P) ? 1 : 0;
    case 'circleopen':
    case 'circleclose':
      return circleWeightA(type, p, Math.hypot(x - W / 2, y - H / 2) / Math.hypot(W / 2, H / 2));
    case 'radial':
      return radialWeightA(p, Math.atan2(x - W / 2, y - H / 2));
    default:
      return p < 0.5 ? 1 : 0;
  }
}

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type Layer = HTMLCanvasElement | OffscreenCanvas;

/**
 * 두 레이어(A=나가는 장면, B=들어오는 장면, 둘 다 W×H 투명 배경)를 전환 진행률 p(0..1)로 합성해 ctx 에 그린다.
 * tmp 는 같은 크기의 작업용 캔버스.
 */
export function composeTransition(
  ctx: Ctx,
  type: TransitionType,
  p: number,
  a: Layer,
  b: Layer,
  tmp: { canvas: Layer; ctx: Ctx },
  maskA: { canvas: Layer; ctx: Ctx },
) {
  const W = a.width;
  const H = a.height;
  const P = 1 - p;
  const tc = tmp.ctx;
  const flush = () => {
    ctx.drawImage(tmp.canvas, 0, 0);
  };
  const clearTmp = () => {
    tc.save();
    tc.setTransform(1, 0, 0, 1, 0, 0);
    tc.globalCompositeOperation = 'source-over';
    tc.globalAlpha = 1;
    tc.clearRect(0, 0, W, H);
    tc.restore();
  };
  // 가산 합성: 미리곱셈 알파 기준으로 a*wa + b*wb 가 정확히 계산된다
  const additive = (parts: Array<[Layer | string, number]>) => {
    clearTmp();
    tc.save();
    tc.globalCompositeOperation = 'lighter';
    for (const [src, w] of parts) {
      if (w <= 0.0005) continue;
      tc.globalAlpha = Math.min(1, w);
      if (typeof src === 'string') {
        tc.fillStyle = src;
        tc.fillRect(0, 0, W, H);
      } else tc.drawImage(src, 0, 0);
    }
    tc.restore();
    flush();
  };
  const clipped = (src: Layer, x: number, y: number, w: number, h: number) => {
    if (w <= 0 || h <= 0) return;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.drawImage(src, 0, 0);
    ctx.restore();
  };
  // 마스크(가중치 그라디언트)로 A·B 를 나눠 더한다
  const masked = (grad: (c: Ctx, inv: boolean) => CanvasGradient) => {
    const mc = maskA.ctx;
    clearTmp();
    for (const inv of [false, true]) {
      mc.save();
      mc.setTransform(1, 0, 0, 1, 0, 0);
      mc.globalCompositeOperation = 'source-over';
      mc.globalAlpha = 1;
      mc.clearRect(0, 0, W, H);
      mc.drawImage(inv ? b : a, 0, 0);
      mc.globalCompositeOperation = 'destination-in';
      mc.fillStyle = grad(mc, inv);
      mc.fillRect(0, 0, W, H);
      mc.restore();
      tc.save();
      tc.globalCompositeOperation = 'lighter';
      tc.drawImage(maskA.canvas, 0, 0);
      tc.restore();
    }
    flush();
  };
  const STOPS = 96;
  switch (type) {
    case 'fade':
      return additive([
        [a, 1 - p],
        [b, p],
      ]);
    case 'fadeblack':
    case 'fadewhite': {
      const [wa, wbg, wb] = fadeColorWeights(p);
      return additive([
        [a, wa],
        [type === 'fadeblack' ? '#000' : '#fff', wbg],
        [b, wb],
      ]);
    }
    case 'wipeleft':
      clipped(a, 0, 0, W * P, H);
      return clipped(b, W * P, 0, W - W * P, H);
    case 'wiperight':
      clipped(b, 0, 0, W * (1 - P), H);
      return clipped(a, W * (1 - P), 0, W - W * (1 - P), H);
    case 'wipeup':
      clipped(a, 0, 0, W, H * P);
      return clipped(b, 0, H * P, W, H - H * P);
    case 'wipedown':
      clipped(b, 0, 0, W, H * (1 - P));
      return clipped(a, 0, H * (1 - P), W, H - H * (1 - P));
    case 'slideleft':
      ctx.drawImage(a, -p * W, 0);
      return ctx.drawImage(b, (1 - p) * W, 0);
    case 'slideright':
      ctx.drawImage(a, p * W, 0);
      return ctx.drawImage(b, -(1 - p) * W, 0);
    case 'slideup':
      ctx.drawImage(a, 0, -p * H);
      return ctx.drawImage(b, 0, (1 - p) * H);
    case 'slidedown':
      ctx.drawImage(a, 0, p * H);
      return ctx.drawImage(b, 0, -(1 - p) * H);
    case 'circleopen':
    case 'circleclose': {
      const z = Math.hypot(W / 2, H / 2);
      return masked((c, inv) => {
        const g = c.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, z);
        for (let i = 0; i <= STOPS; i++) {
          const u = i / STOPS;
          const wA = circleWeightA(type, p, u);
          g.addColorStop(u, `rgba(0,0,0,${(inv ? 1 - wA : wA).toFixed(4)})`);
        }
        return g;
      });
    }
    case 'radial':
      return masked((c, inv) => {
        // 원뿔 그라디언트: 위쪽(-π/2)에서 시계 방향. θ = π - 2πu
        const g = c.createConicGradient(-Math.PI / 2, W / 2, H / 2);
        for (let i = 0; i <= STOPS * 2; i++) {
          const u = i / (STOPS * 2);
          const wA = radialWeightA(p, Math.PI - 2 * Math.PI * u);
          g.addColorStop(u, `rgba(0,0,0,${(inv ? 1 - wA : wA).toFixed(4)})`);
        }
        return g;
      });
  }
}
