// 프리뷰 엔진: 트랙별 <video> 를 타임라인 시간에 동기화하고 캔버스에 합성한다.
import { mediaUrl } from '../api';
import { Clip, MediaItem, Project } from '../core/types';
import { clipEnd, getMedia } from '../core/timeline';
import { isIdentity } from '../core/effects';
import { drawText } from '../core/textRender';
import { layoutClip } from '../core/exportGraph';
import { transformAt } from '../core/keyframes';

interface El {
  el: HTMLVideoElement;
  gain: GainNode | null;
  src: string;
  primed: boolean;
}

const LOOKAHEAD = 2.0;

export class PreviewEngine {
  private els = new Map<string, El>();
  private imgs = new Map<string, HTMLImageElement>();
  private ac: AudioContext | null = null;
  private wasPlaying = false;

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

  private getEl(c: Clip, m: MediaItem): El {
    let e = this.els.get(c.id);
    const src = this.srcFor(m);
    if (e && e.src !== src) {
      this.dispose(c.id);
      e = undefined;
    }
    if (!e) {
      const el = document.createElement('video');
      el.crossOrigin = 'anonymous';
      el.preload = 'auto';
      el.playsInline = true;
      el.muted = false;
      el.src = src;
      let gain: GainNode | null = null;
      try {
        const ac = this.audio();
        const node = ac.createMediaElementSource(el);
        gain = ac.createGain();
        node.connect(gain).connect(ac.destination);
      } catch {
        gain = null;
      }
      e = { el, gain, src, primed: false };
      this.els.set(c.id, e);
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

  private image(m: MediaItem): HTMLImageElement {
    let img = this.imgs.get(m.id);
    if (!img) {
      img = new Image();
      img.crossOrigin = 'anonymous';
      img.src = mediaUrl(m.path);
      this.imgs.set(m.id, img);
    }
    return img;
  }

  /** 재생/일시정지 상태와 시간에 맞춰 미디어 요소 동기화 */
  sync(p: Project, t: number, playing: boolean) {
    const needed = new Set<string>();
    const trackOf = new Map(p.tracks.map((tr) => [tr.id, tr]));
    for (const c of p.clips) {
      if (c.type !== 'media') continue;
      const m = getMedia(p, c.mediaId);
      if (!m || m.kind === 'image') continue;
      const tr = trackOf.get(c.trackId);
      if (!tr) continue;
      const active = t >= c.start && t < clipEnd(c);
      const upcoming = playing && c.start > t && c.start - t < LOOKAHEAD;
      if (!active && !upcoming) continue;
      const usesVideo = tr.kind === 'video' && !tr.hidden;
      const usesAudio = m.hasAudio && !tr.muted && c.volume > 0;
      if (!usesVideo && !usesAudio) continue;
      needed.add(c.id);
      const e = this.getEl(c, m);
      const el = e.el;
      if (!active) {
        // 미리 탐색해 둔다 (컷 전환 시 끊김 방지)
        if (!e.primed) {
          el.pause();
          el.currentTime = c.in;
          e.primed = true;
        }
        if (e.gain) e.gain.gain.value = 0;
        continue;
      }
      const local = t - c.start;
      const expected = c.in + local * c.speed;
      // 볼륨 (페이드 포함)
      let vol = usesAudio ? c.volume : 0;
      if (c.fadeIn > 0 && local < c.fadeIn) vol *= local / c.fadeIn;
      if (c.fadeOut > 0 && local > c.duration - c.fadeOut) vol *= Math.max(0, (c.duration - local) / c.fadeOut);
      if (e.gain) {
        el.volume = 1;
        e.gain.gain.value = vol;
      } else el.volume = Math.min(1, vol);
      if (Math.abs(el.playbackRate - c.speed) > 1e-3) el.playbackRate = c.speed;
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
    for (const id of [...this.els.keys()]) if (!needed.has(id)) this.dispose(id);
    if (!playing && this.wasPlaying) for (const e of this.els.values()) e.el.pause();
    this.wasPlaying = playing;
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
      const m = getMedia(p, c.mediaId);
      if (!m || m.kind === 'audio') continue;
      let src: CanvasImageSource | null = null;
      if (m.kind === 'image') {
        const img = this.image(m);
        if (img.complete && img.naturalWidth) src = img;
      } else {
        const e = this.els.get(c.id);
        if (e && e.el.readyState >= 2) src = e.el;
      }
      if (!src) continue;
      const xf = transformAt(c, local);
      let alpha = xf.opacity;
      if (c.fadeIn > 0 && local < c.fadeIn) alpha *= local / c.fadeIn;
      if (c.fadeOut > 0 && local > c.duration - c.fadeOut) alpha *= Math.max(0, (c.duration - local) / c.fadeOut);
      if (alpha <= 0.001) continue;
      const lay = layoutClip(m, { ...c, transform: xf }, p.width, p.height);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate((p.width / 2 + xf.x) * k, (p.height / 2 + xf.y) * k);
      ctx.rotate((xf.rotation * Math.PI) / 180);
      const w = lay.w * k;
      const h = lay.h * k;
      if (!isIdentity(c.filters)) ctx.filter = `url(#jf-${c.id})`;
      ctx.drawImage(src, -w / 2, -h / 2, w, h);
      ctx.filter = 'none';
      if (c.filters.vignette > 0.01) {
        const r = Math.hypot(w, h) / 2;
        const g = ctx.createRadialGradient(0, 0, r * (1 - c.filters.vignette * 0.55) * 0.75, 0, 0, r);
        g.addColorStop(0, 'rgba(0,0,0,0)');
        g.addColorStop(1, `rgba(0,0,0,${Math.min(1, c.filters.vignette * 0.95)})`);
        ctx.fillStyle = g;
        ctx.fillRect(-w / 2, -h / 2, w, h);
      }
      ctx.restore();
    }
    ctx.restore();
  }

  /** 정지 상태에서 필요한 프레임이 모두 준비되었는가 */
  settled(): boolean {
    for (const e of this.els.values()) if (e.el.seeking || e.el.readyState < 2) return false;
    return true;
  }
}
