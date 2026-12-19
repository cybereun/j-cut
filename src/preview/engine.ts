// 프리뷰 엔진: 클립별 <video>/<audio> 를 타임라인 시간에 동기화하고 캔버스에 합성한다.
//
// 클립 하나가 쓰는 미디어 요소:
//   main  — 원본(또는 프록시) 영상/오디오
//   matte — AI 배경 제거 매트 영상 (흰색=남길 부분), 소리 없음
//   fx    — 잡음 제거 등 오디오 효과가 적용된 오디오 (있으면 main 의 소리를 끈다)
// 장면 전환 중에는 앞 클립이 끝점 너머로 이어서 재생(꼬리)되고, 두 장면을 레이어로 그려 섞는다.
import { mediaUrl } from '../api';
import { Clip, MediaItem, Project } from '../core/types';
import { clipEnd, getMedia } from '../core/timeline';
import { isIdentity } from '../core/effects';
import { drawText } from '../core/textRender';
import { layoutClip } from '../core/exportGraph';
import { transformAt } from '../core/keyframes';
import { composeTransition, prevAdjacent, transitionDuration } from '../core/transitions';
import { audioFxKey, clipAudioFx } from '../core/audioFx';

interface El {
  el: HTMLMediaElement;
  gain: GainNode | null;
  src: string;
  primed: boolean;
}

/** 미디어별 오디오 효과 처리본: mediaId → { audioFx: 효과 키 → 파일 경로 } (스토어의 runtime) */
export type AudioFxPaths = Record<string, { audioFx?: Record<string, string> } | undefined>;

const LOOKAHEAD = 2.0;

type Layer = { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D };

function makeLayer(): Layer {
  const canvas = document.createElement('canvas');
  return { canvas, ctx: canvas.getContext('2d')! };
}

export class PreviewEngine {
  private els = new Map<string, El>();
  private imgs = new Map<string, HTMLImageElement>();
  private ac: AudioContext | null = null;
  private wasPlaying = false;
  private layers: Layer[] = [];

  private audio(): AudioContext {
    if (!this.ac) this.ac = new AudioContext({ latencyHint: 'interactive' });
    return this.ac;
  }

  resume() {
    this.audio().resume().catch(() => {});
  }

  private srcFor(m: MediaItem) {
    return mediaUrl(m.proxyPath || m.path);
  }

  private getEl(key: string, src: string, kind: 'video' | 'audio', withAudio: boolean): El {
    let e = this.els.get(key);
    if (e && e.src !== src) {
      this.dispose(key);
      e = undefined;
    }
    if (!e) {
      const el = document.createElement(kind);
      el.crossOrigin = 'anonymous';
      el.preload = 'auto';
      if (el instanceof HTMLVideoElement) el.playsInline = true;
      el.muted = !withAudio;
      el.src = src;
      let gain: GainNode | null = null;
      if (withAudio) {
        try {
          const ac = this.audio();
          const node = ac.createMediaElementSource(el);
          gain = ac.createGain();
          node.connect(gain).connect(ac.destination);
        } catch {
          gain = null;
        }
      }
      e = { el, gain, src, primed: false };
      this.els.set(key, e);
    }
    return e;
  }

  private dispose(id: string) {
    const e = this.els.get(id);
    if (!e) return;
    e.el.pause();
    e.el.removeAttribute('src');
    e.el.load();
    try {
      e.gain?.disconnect();
    } catch {}
    this.els.delete(id);
  }

  destroy() {
    for (const id of [...this.els.keys()]) this.dispose(id);
    this.ac?.close();
  }

  private image(path: string): HTMLImageElement {
    let img = this.imgs.get(path);
    if (!img) {
      img = new Image();
      img.crossOrigin = 'anonymous';
      img.src = mediaUrl(path);
      this.imgs.set(path, img);
    }
    return img;
  }

  /** 다음 클립의 전환 때문에 끝점 너머로 재생해야 하는 클립: clipId → 꼬리 끝 시간 */
  private tails(p: Project): Map<string, number> {
    const out = new Map<string, number>();
    for (const c of p.clips) {
      const d = transitionDuration(c);
      if (d <= 0 || c.type !== 'media') continue;
      const prev = prevAdjacent(p, c);
      if (prev) out.set(prev.id, clipEnd(prev) + d);
    }
    return out;
  }

  private syncEl(e: El, expected: number, speed: number, vol: number, playing: boolean) {
    const el = e.el;
    if (e.gain) {
      el.volume = 1;
      e.gain.gain.value = vol;
    } else if (!el.muted) el.volume = Math.min(1, vol);
    if (Math.abs(el.playbackRate - speed) > 1e-3) el.playbackRate = speed;
    (el as any).preservesPitch = true;
    if (playing) {
      const drift = Math.abs(el.currentTime - expected);
      if (el.paused) {
        if (drift > 0.04) el.currentTime = expected;
        el.play().catch(() => {});
      } else if (drift > 0.3) el.currentTime = expected;
    } else {
      if (!el.paused) el.pause();
      if (Math.abs(el.currentTime - expected) > 0.015 && !el.seeking) el.currentTime = expected;
    }
    e.primed = false;
  }

  /** 재생/일시정지 상태와 시간에 맞춰 미디어 요소 동기화 */
  sync(p: Project, t: number, playing: boolean, fxPaths: AudioFxPaths = {}) {
    const needed = new Set<string>();
    const trackOf = new Map(p.tracks.map((tr) => [tr.id, tr]));
    const tails = this.tails(p);
    for (const c of p.clips) {
      if (c.type !== 'media') continue;
      const m = getMedia(p, c.mediaId);
      if (!m) continue;
      const tr = trackOf.get(c.trackId);
      if (!tr) continue;
      const usesVideo = tr.kind === 'video' && !tr.hidden && m.kind !== 'audio';
      const inClip = t >= c.start && t < clipEnd(c);
      const tailEnd = tails.get(c.id);
      const inTail = !inClip && usesVideo && tailEnd !== undefined && t >= clipEnd(c) && t < tailEnd;
      const active = inClip || inTail;
      const upcoming = playing && c.start > t && c.start - t < LOOKAHEAD;
      if (!active && !upcoming) continue;
      const hasSound = m.hasAudio && !tr.muted && c.volume > 0;
      const usesAudio = inClip && hasSound;
      const matte = usesVideo && c.removeBg && m.mattePath ? m.mattePath : null;
      const fx = clipAudioFx(c);
      const fxPath = fx && hasSound ? fxPaths[m.id]?.audioFx?.[audioFxKey(fx)] : undefined;

      // 필요한 요소 목록
      const streams: Array<{ key: string; src: string; kind: 'video' | 'audio'; audio: boolean; vol: number }> = [];
      if (m.kind !== 'image' && (usesVideo || (hasSound && !fxPath))) {
        streams.push({
          key: c.id,
          src: this.srcFor(m),
          kind: m.kind === 'audio' ? 'audio' : 'video',
          audio: m.hasAudio,
          vol: fxPath ? 0 : usesAudio ? c.volume : 0,
        });
      }
      if (matte) streams.push({ key: c.id + '#m', src: mediaUrl(matte), kind: 'video', audio: false, vol: 0 });
      if (fxPath) streams.push({ key: c.id + '#fx', src: mediaUrl(fxPath), kind: 'audio', audio: true, vol: usesAudio ? c.volume : 0 });
      if (!streams.length) continue;

      const local = t - c.start;
      let afade = 1;
      if (c.fadeIn > 0 && local < c.fadeIn) afade *= Math.max(0, local / c.fadeIn);
      if (c.fadeOut > 0 && local > c.duration - c.fadeOut) afade *= Math.max(0, (c.duration - local) / c.fadeOut);
      for (const s of streams) {
        needed.add(s.key);
        const e = this.getEl(s.key, s.src, s.kind, s.audio);
        if (!active) {
          // 미리 탐색해 둔다 (컷 전환 시 끊김 방지)
          if (!e.primed) {
            e.el.pause();
            e.el.currentTime = m.kind === 'image' ? 0 : c.in;
            e.primed = true;
          }
          if (e.gain) e.gain.gain.value = 0;
          continue;
        }
        let expected = m.kind === 'image' ? 0 : c.in + local * c.speed;
        // 꼬리 구간: 원본이 끝나면 마지막 프레임 유지
        if (inTail && m.duration > 0) expected = Math.min(expected, m.duration - 0.04);
        this.syncEl(e, expected, m.kind === 'image' ? 1 : c.speed, s.vol * afade, playing && m.kind !== 'image');
      }
    }
    for (const id of [...this.els.keys()]) if (!needed.has(id)) this.dispose(id);
    if (!playing && this.wasPlaying) for (const e of this.els.values()) e.el.pause();
    this.wasPlaying = playing;
  }

  private layer(i: number, W: number, H: number): Layer {
    while (this.layers.length <= i) this.layers.push(makeLayer());
    const l = this.layers[i];
    if (l.canvas.width !== W || l.canvas.height !== H) {
      l.canvas.width = W;
      l.canvas.height = H;
    } else {
      l.ctx.setTransform(1, 0, 0, 1, 0, 0);
      l.ctx.globalAlpha = 1;
      l.ctx.globalCompositeOperation = 'source-over';
      l.ctx.filter = 'none';
      l.ctx.clearRect(0, 0, W, H);
    }
    return l;
  }

  /** 미디어 클립 한 장면을 그린다. local 은 클립 시작 기준 시간, tail 이면 페이드 없음 */
  private drawMedia(ctx: CanvasRenderingContext2D, p: Project, c: Clip, local: number, k: number, tail: boolean) {
    const m = getMedia(p, c.mediaId);
    if (!m || m.kind === 'audio') return;
    let src: CanvasImageSource | null = null;
    if (m.kind === 'image') {
      const img = this.image(m.path);
      if (img.complete && img.naturalWidth) src = img;
    } else {
      const e = this.els.get(c.id);
      if (e && e.el.readyState >= 2) src = e.el as HTMLVideoElement;
    }
    if (!src) return;
    const xf = transformAt(c, local);
    let alpha = xf.opacity;
    if (!tail) {
      if (c.fadeIn > 0 && local < c.fadeIn) alpha *= local / c.fadeIn;
      if (c.fadeOut > 0 && local > c.duration - c.fadeOut) alpha *= Math.max(0, (c.duration - local) / c.fadeOut);
    }
    if (alpha <= 0.001) return;
    const lay = layoutClip(m, { ...c, transform: xf }, p.width, p.height);
    const w = lay.w * k;
    const h = lay.h * k;
    // 배경 제거: 클립을 별도 레이어에 그리고 매트(밝기→알파)로 잘라낸다
    const matteEl = c.removeBg && m.mattePath ? this.els.get(c.id + '#m') : undefined;
    const matte = matteEl && matteEl.el.readyState >= 2 ? (matteEl.el as HTMLVideoElement) : null;
    const target = matte ? this.layer(3, ctx.canvas.width, ctx.canvas.height).ctx : ctx;
    target.save();
    target.globalAlpha = matte ? 1 : alpha;
    target.translate((p.width / 2 + xf.x) * k, (p.height / 2 + xf.y) * k);
    target.rotate((xf.rotation * Math.PI) / 180);
    if (!isIdentity(c.filters)) target.filter = `url(#jf-${c.id})`;
    target.drawImage(src, -w / 2, -h / 2, w, h);
    target.filter = 'none';
    if (c.filters.vignette > 0.01) {
      const r = Math.hypot(w, h) / 2;
      const g = target.createRadialGradient(0, 0, r * (1 - c.filters.vignette * 0.55) * 0.75, 0, 0, r);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(1, `rgba(0,0,0,${Math.min(1, c.filters.vignette * 0.95)})`);
      target.fillStyle = g;
      target.fillRect(-w / 2, -h / 2, w, h);
    }
    if (matte) {
      target.globalCompositeOperation = 'destination-in';
      target.filter = 'url(#jcut-l2a)';
      target.drawImage(matte, -w / 2, -h / 2, w, h);
      target.filter = 'none';
    }
    target.restore();
    if (matte) {
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.drawImage(target.canvas, 0, 0);
      ctx.restore();
    }
  }

  /** 현재 프레임을 캔버스에 그린다. k = 캔버스 픽셀 / 프로젝트 픽셀 */
  draw(ctx: CanvasRenderingContext2D, p: Project, t: number, k: number) {
    const W = ctx.canvas.width;
    const H = ctx.canvas.height;
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.filter = 'none';
    ctx.fillStyle = p.background || '#000';
    ctx.fillRect(0, 0, W, H);
    const tracks = [...p.tracks].reverse();
    for (const tr of tracks) {
      if (tr.hidden || tr.kind === 'audio') continue;
      const c = p.clips.find((x) => x.trackId === tr.id && t >= x.start && t < clipEnd(x));
      if (!c) continue;
      const local = t - c.start;
      if (c.type === 'text') {
        drawText(ctx, c, W, H, k, local);
        continue;
      }
      const d = transitionDuration(c);
      if (tr.kind === 'video' && d > 0 && local < d && c.transition) {
        const prev = prevAdjacent(p, c);
        const la = this.layer(0, W, H);
        const lb = this.layer(1, W, H);
        if (prev) this.drawMedia(la.ctx, p, prev, prev.duration + local, k, true);
        this.drawMedia(lb.ctx, p, c, local, k, false);
        composeTransition(ctx, c.transition.type, local / d, la.canvas, lb.canvas, this.layer(2, W, H), this.layer(4, W, H));
        continue;
      }
      this.drawMedia(ctx, p, c, local, k, false);
    }
    ctx.restore();
  }

  /** 정지 상태에서 필요한 프레임이 모두 준비되었는가 */
  settled(): boolean {
    for (const e of this.els.values()) if (e.el.seeking || e.el.readyState < 2) return false;
    return true;
  }
}
