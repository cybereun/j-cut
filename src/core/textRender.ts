// 텍스트/자막 렌더러 — 프리뷰와 내보내기(PNG)가 같은 코드를 사용한다 (WYSIWYG)
import { Clip, DEFAULT_TEXT_STYLE, TextStyle } from './types';
import { hasKeyframes, transformAt } from './keyframes';

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface AnimState {
  alpha: number;
  scale: number;
  dy: number;
  chars: number; // 표시할 글자 수 (타자기 효과), Infinity = 전부
}

const easeOutBack = (x: number) => {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
};
const easeOut = (x: number) => 1 - Math.pow(1 - x, 3);

export function animationIn(clip: Clip): number {
  const st = clip.style || DEFAULT_TEXT_STYLE;
  if (st.animation === 'typewriter') return Math.min(clip.duration * 0.6, Math.max(0.3, (clip.text || '').length * 0.05));
  if (st.animation === 'pop' || st.animation === 'slide') return Math.min(clip.duration / 2, Math.max(clip.fadeIn, 0.35));
  return Math.min(clip.fadeIn, clip.duration / 2);
}

export function animState(clip: Clip, local: number): AnimState {
  const st = clip.style || DEFAULT_TEXT_STYLE;
  const s: AnimState = { alpha: 1, scale: 1, dy: 0, chars: Infinity };
  const d = clip.duration;
  const fi = Math.min(clip.fadeIn, d / 2);
  const fo = Math.min(clip.fadeOut, d / 2);
  if (st.animation !== 'none') {
    if (fi > 0 && local < fi) s.alpha *= Math.max(0, local / fi);
    if (fo > 0 && local > d - fo) s.alpha *= Math.max(0, (d - local) / fo);
  }
  const ain = animationIn(clip);
  if (ain > 0 && local < ain) {
    const x = Math.max(0, local / ain);
    if (st.animation === 'pop') s.scale = 0.4 + 0.6 * easeOutBack(x);
    if (st.animation === 'slide') {
      s.dy = (1 - easeOut(x)) * 80;
      s.alpha *= easeOut(x);
    }
    if (st.animation === 'typewriter') s.chars = Math.floor((clip.text || '').length * x);
  }
  return s;
}

export function fontString(st: TextStyle, k: number): string {
  return `${st.italic ? 'italic ' : ''}${st.bold ? 'bold ' : ''}${Math.max(1, st.fontSize * k)}px "${st.fontFamily}", "Malgun Gothic", "맑은 고딕", "Apple SD Gothic Neo", "Noto Sans KR", sans-serif`;
}

export function wrapLines(ctx: Ctx, text: string, maxW: number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    if (!para) {
      out.push('');
      continue;
    }
    const words = para.split(/(\s+)/);
    let line = '';
    for (const w of words) {
      const test = line + w;
      if (ctx.measureText(test).width <= maxW || !line.trim()) {
        line = test;
        // 단어 하나가 너무 길면 글자 단위로 자른다 (띄어쓰기 없는 한글 문장 대응)
        while (ctx.measureText(line).width > maxW && line.length > 1) {
          let i = line.length - 1;
          while (i > 1 && ctx.measureText(line.slice(0, i)).width > maxW) i--;
          out.push(line.slice(0, i));
          line = line.slice(i);
        }
      } else {
        out.push(line.trimEnd());
        line = w.trimStart();
      }
    }
    out.push(line.trimEnd());
  }
  return out;
}

function hexToRgba(hex: string, a: number) {
  const h = hex.replace('#', '');
  const v = h.length === 3 ? h.split('').map((c) => c + c).join('') : h.padEnd(6, '0');
  const r = parseInt(v.slice(0, 2), 16);
  const g = parseInt(v.slice(2, 4), 16);
  const b = parseInt(v.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${a})`;
}

/**
 * 텍스트 클립을 그린다.
 * W,H: 캔버스 크기, k: 캔버스/프로젝트 배율, local: 클립 내 시간(초)
 */
export function drawText(ctx: Ctx, clip: Clip, W: number, H: number, k: number, local: number) {
  const st = { ...DEFAULT_TEXT_STYLE, ...clip.style };
  const tr = transformAt(clip, local);
  const a = animState(clip, local);
  const alpha = tr.opacity * a.alpha;
  if (alpha <= 0.001) return;
  let text = clip.text || '';
  if (a.chars !== Infinity) text = text.slice(0, a.chars);
  ctx.save();
  ctx.font = fontString(st, k);
  ctx.textBaseline = 'middle';
  const maxW = st.maxWidth * W;
  const lines = wrapLines(ctx, clip.text || '', maxW);
  // 타자기 효과: 전체 줄 배치는 유지하고 보이는 글자만 제한
  let remain = text.length;
  const shown = lines.map((l) => {
    const s = l.slice(0, Math.max(0, remain));
    remain -= l.length;
    return s;
  });
  const lh = st.fontSize * k * 1.25;
  const widths = lines.map((l) => ctx.measureText(l).width);
  const blockW = Math.max(1, ...widths);
  const blockH = lh * lines.length;
  const cx = W / 2 + tr.x * k;
  const cy = H / 2 + (tr.y * k) + a.dy * k;
  ctx.translate(cx, cy);
  ctx.rotate((tr.rotation * Math.PI) / 180);
  ctx.scale(tr.scale * a.scale, tr.scale * a.scale);
  ctx.globalAlpha = alpha;

  const pad = st.fontSize * k * 0.3;
  if (st.bgOpacity > 0) {
    ctx.fillStyle = hexToRgba(st.bgColor, st.bgOpacity);
    const r = pad * 0.8;
    const x0 = -blockW / 2 - pad;
    const y0 = -blockH / 2 - pad * 0.6;
    const w = blockW + pad * 2;
    const h = blockH + pad * 1.2;
    ctx.beginPath();
    if ((ctx as any).roundRect) (ctx as any).roundRect(x0, y0, w, h, r);
    else ctx.rect(x0, y0, w, h);
    ctx.fill();
  }
  ctx.textAlign = st.align;
  const ax = st.align === 'left' ? -blockW / 2 : st.align === 'right' ? blockW / 2 : 0;
  shown.forEach((line, i) => {
    const y = -blockH / 2 + lh * (i + 0.5);
    if (st.shadow) {
      ctx.shadowColor = 'rgba(0,0,0,0.55)';
      ctx.shadowBlur = st.fontSize * k * 0.12;
      ctx.shadowOffsetY = st.fontSize * k * 0.04;
    }
    if (st.strokeWidth > 0) {
      ctx.lineJoin = 'round';
      ctx.miterLimit = 2;
      ctx.strokeStyle = st.strokeColor;
      ctx.lineWidth = st.strokeWidth * 2 * k;
      ctx.strokeText(line, ax, y);
      ctx.shadowColor = 'transparent';
    }
    ctx.fillStyle = st.color;
    ctx.fillText(line, ax, y);
    ctx.shadowColor = 'transparent';
  });
  ctx.restore();
}

/** 내보내기용 프레임 분할: 애니메이션 구간은 촘촘히, 정지 구간은 1장 */
export function textFrameTimes(clip: Clip, rate = 24): Array<{ t: number; dur: number }> {
  const d = clip.duration;
  const st = clip.style || DEFAULT_TEXT_STYLE;
  if (hasKeyframes(clip)) {
    // 키프레임 애니메이션: 클립 전체를 촘촘히 샘플링
    const out: Array<{ t: number; dur: number }> = [];
    for (let t = 0; t < d - 1e-6; t += 1 / rate) out.push({ t, dur: Math.min(1 / rate, d - t) });
    return out;
  }
  const ain = st.animation === 'none' ? 0 : animationIn(clip);
  const fo = st.animation === 'none' ? 0 : Math.min(clip.fadeOut, d / 2);
  const step = 1 / rate;
  const out: Array<{ t: number; dur: number }> = [];
  let t = 0;
  while (t < ain - 1e-6) {
    const dur = Math.min(step, ain - t);
    out.push({ t, dur });
    t += dur;
  }
  const holdEnd = d - fo;
  if (holdEnd > t + 1e-6) {
    out.push({ t, dur: holdEnd - t });
    t = holdEnd;
  }
  while (t < d - 1e-6) {
    const dur = Math.min(step, d - t);
    out.push({ t, dur });
    t += dur;
  }
  return out;
}
