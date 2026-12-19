import { useEffect, useMemo, useRef, useState } from 'react';
import { st, useStore } from '../store/store';
import { PreviewEngine } from '../preview/engine';
import { clipEnd, projectDuration, ASPECT_PRESETS } from '../core/timeline';
import { isIdentity, svgFilterPrimitives } from '../core/effects';
import { formatTime } from '../util';
import { patchTransformAt, transformAt } from '../core/keyframes';
import { Icon } from './Icon';

export const engine = { current: null as PreviewEngine | null };

export function togglePlay() {
  const s = st();
  const dur = projectDuration(s.project);
  if (!s.playing && s.time >= dur - 0.02) s.set({ time: 0 });
  engine.current?.resume();
  s.set({ playing: !s.playing });
}

function FilterDefs({ k }: { k: number }) {
  const clips = useStore((s) => s.project.clips);
  const list = clips.filter((c) => c.type === 'media' && !isIdentity(c.filters));
  return (
    <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden>
      <defs>
        {/* 배경 제거 매트: 밝기 → 알파 */}
        <filter id="jcut-l2a" colorInterpolationFilters="sRGB" x="0" y="0" width="100%" height="100%">
          <feColorMatrix type="luminanceToAlpha" />
        </filter>
        {list.map((c) => (
          <filter
            key={c.id + JSON.stringify(c.filters) + k.toFixed(3)}
            id={`jf-${c.id}`}
            colorInterpolationFilters="sRGB"
            x="0"
            y="0"
            width="100%"
            height="100%"
            dangerouslySetInnerHTML={{ __html: svgFilterPrimitives(c.filters, k) || '<feOffset/>' }}
          />
        ))}
      </defs>
    </svg>
  );
}

export function Preview() {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [box, setBox] = useState({ w: 640, h: 360 });
  const project = useStore((s) => s.project);
  const playing = useStore((s) => s.playing);
  const time = useStore((s) => s.time);
  const duration = useMemo(() => projectDuration(project), [project]);
  const aspect = project.width / project.height;

  // 컨테이너 크기에 맞춘 캔버스
  useEffect(() => {
    const el = wrapRef.current!;
    const ro = new ResizeObserver(() => {
      const W = el.clientWidth - 16;
      const H = el.clientHeight - 16;
      let w = W;
      let h = W / aspect;
      if (h > H) {
        h = H;
        w = H * aspect;
      }
      setBox({ w: Math.max(50, Math.floor(w)), h: Math.max(50, Math.floor(h)) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [aspect]);

  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const cw = Math.round(box.w * dpr);
  const ch = Math.round(box.h * dpr);
  const k = cw / project.width;

  // 렌더 루프
  useEffect(() => {
    const eng = new PreviewEngine();
    engine.current = eng;
    let raf = 0;
    let anchorWall = 0;
    let anchorT = 0;
    let lastT = -1;
    let wasPlaying = false;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const s = st();
      const p = s.project;
      let t = s.time;
      if (s.playing) {
        if (!wasPlaying || Math.abs(t - lastT) > 1e-6) {
          anchorWall = performance.now();
          anchorT = t;
        }
        t = anchorT + (performance.now() - anchorWall) / 1000;
        const dur = projectDuration(p);
        if (t >= dur) {
          t = dur;
          s.set({ playing: false, time: t });
        } else s.set({ time: t });
      }
      wasPlaying = s.playing;
      lastT = t;
      eng.sync(p, t, s.playing, s.runtime);
      const c = canvasRef.current;
      if (!c) return;
      const ctx = c.getContext('2d');
      if (!ctx) return;
      eng.draw(ctx, p, t, c.width / p.width);
      // 선택된 클립 테두리
      const sel = p.clips.find((x) => x.id === s.selectedId);
      if (sel && t >= sel.start && t < clipEnd(sel) && !s.playing) drawSelection(ctx, sel, p, c.width / p.width);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      eng.destroy();
      engine.current = null;
    };
  }, []);

  // 캔버스에서 선택 클립 드래그 이동
  const drag = useRef<{ x: number; y: number; ox: number; oy: number; id: string; local: number } | null>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    const s = st();
    const t = s.time;
    const p = s.project;
    // 클릭 위치에 있는 가장 위 클립 선택
    const rect = (e.target as HTMLElement).getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * p.width;
    const py = ((e.clientY - rect.top) / rect.height) * p.height;
    let target = p.clips.find((c) => c.id === s.selectedId && t >= c.start && t < clipEnd(c));
    if (!target) {
      for (const tr of p.tracks) {
        if (tr.kind === 'audio' || tr.hidden || tr.locked) continue;
        const c = p.clips.find((x) => x.trackId === tr.id && t >= x.start && t < clipEnd(x));
        if (c) {
          const r = hitBox(c, p);
          if (px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h) {
            target = c;
            break;
          }
        }
      }
    }
    if (!target) return;
    s.set({ selectedId: target.id });
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    const tr0 = transformAt(target, t - target.start);
    drag.current = { x: e.clientX, y: e.clientY, ox: tr0.x, oy: tr0.y, id: target.id, local: t - target.start };
    s.beginLive();
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const p = st().project;
    const scale = p.width / box.w;
    let nx = d.ox + (e.clientX - d.x) * scale;
    let ny = d.oy + (e.clientY - d.y) * scale;
    // 중앙 스냅
    if (Math.abs(nx) < p.width * 0.012) nx = 0;
    if (Math.abs(ny) < p.height * 0.012) ny = 0;
    st().live((base) => ({
      ...base,
      clips: base.clips.map((c) => (c.id === d.id ? patchTransformAt(c, d.local, { x: Math.round(nx), y: Math.round(ny) }, 0.5 / p.fps) : c)),
    }));
  };
  const onPointerUp = () => {
    if (drag.current) st().endLive();
    drag.current = null;
  };

  return (
    <div className="preview">
      <FilterDefs k={k} />
      <div className="preview-stage" ref={wrapRef}>
        <canvas
          ref={canvasRef}
          width={cw}
          height={ch}
          style={{ width: box.w, height: box.h }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onDoubleClick={togglePlay}
        />
        {project.clips.length === 0 && (
          <div className="preview-empty">
            <div className="big">J-Cut</div>
            <div>왼쪽 미디어 패널에 영상을 끌어다 놓거나 “가져오기”를 눌러 시작하세요</div>
          </div>
        )}
      </div>
      <div className="preview-controls">
        <div className="tc">
          <span className="now">{formatTime(time, true)}</span>
          <span className="sep">/</span>
          <span>{formatTime(duration, true)}</span>
        </div>
        <div className="transport">
          <button className="icon" title="처음으로 (Home)" onClick={() => st().set({ time: 0 })}>
            <Icon name="skipBack" />
          </button>
          <button className="icon" title="이전 프레임 (←)" onClick={() => st().set({ time: Math.max(0, st().time - 1 / project.fps), playing: false })}>
            <Icon name="stepBack" />
          </button>
          <button className="icon play" title="재생/일시정지 (Space)" onClick={togglePlay}>
            <Icon name={playing ? 'pause' : 'play'} />
          </button>
          <button className="icon" title="다음 프레임 (→)" onClick={() => st().set({ time: Math.min(duration, st().time + 1 / project.fps), playing: false })}>
            <Icon name="stepFwd" />
          </button>
          <button className="icon" title="끝으로 (End)" onClick={() => st().set({ time: duration })}>
            <Icon name="skipFwd" />
          </button>
        </div>
        <div className="ratio">
          <select
            value={ASPECT_PRESETS.find((a) => a.width === project.width && a.height === project.height)?.id || 'custom'}
            onChange={(e) => {
              const a = ASPECT_PRESETS.find((x) => x.id === e.target.value);
              if (a) st().commit((p) => ({ ...p, width: a.width, height: a.height }));
            }}
            title="화면 비율"
          >
            {ASPECT_PRESETS.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
            {!ASPECT_PRESETS.some((a) => a.width === project.width && a.height === project.height) && (
              <option value="custom">
                원본 {project.width}×{project.height}
              </option>
            )}
          </select>
        </div>
      </div>
    </div>
  );
}

function hitBox(c0: import('../core/types').Clip, p: import('../core/types').Project) {
  const c = { ...c0, transform: transformAt(c0, st().time - c0.start) };
  if (c.type === 'text') {
    const fs = (c.style?.fontSize || 60) * c.transform.scale;
    const w = p.width * (c.style?.maxWidth || 0.9) * 0.6;
    return { x: p.width / 2 + c.transform.x - w / 2, y: p.height / 2 + c.transform.y - fs, w, h: fs * 2 };
  }
  const m = p.media.find((x) => x.id === c.mediaId);
  if (!m) return { x: 0, y: 0, w: 0, h: 0 };
  const fit = Math.min(p.width / m.width, p.height / m.height) * c.transform.scale;
  const w = m.width * fit;
  const h = m.height * fit;
  return { x: p.width / 2 + c.transform.x - w / 2, y: p.height / 2 + c.transform.y - h / 2, w, h };
}

function drawSelection(ctx: CanvasRenderingContext2D, c: import('../core/types').Clip, p: import('../core/types').Project, k: number) {
  const r = hitBox(c, p);
  if (!r.w) return;
  const tr = transformAt(c, st().time - c.start);
  ctx.save();
  ctx.translate((r.x + r.w / 2) * k, (r.y + r.h / 2) * k);
  ctx.rotate((tr.rotation * Math.PI) / 180);
  ctx.strokeStyle = 'rgba(31, 209, 193, 0.9)';
  ctx.lineWidth = 2;
  ctx.setLineDash([6, 4]);
  ctx.strokeRect((-r.w / 2) * k, (-r.h / 2) * k, r.w * k, r.h * k);
  ctx.restore();
}
