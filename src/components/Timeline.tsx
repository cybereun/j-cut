import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { transitionName } from '../core/transitions';
import { st, useStore } from '../store/store';
import { Clip, Project, Track } from '../core/types';
import { clipEnd, getMedia, moveClip, projectDuration, snapPoints, snapTime, trimClip, addMediaClip, addTrack, removeTrack } from '../core/timeline';
import { LEVEL_STEP } from '../core/silence';
import { formatTime, clamp } from '../util';
import { Icon } from './Icon';
import { deleteSelected, detachSelectedAudio, splitAtPlayhead, duplicateSelected, deleteSide, setMark, cutMarkedRange, bladeAt } from '../actions';

const HEADER = 150;
const RULER = 28;
const trackHeight = (t: Track) => (t.kind === 'video' ? 64 : t.kind === 'audio' ? 50 : 34);
const SNAP_PX = 8;

function niceStep(pps: number) {
  const steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  return steps.find((s) => s * pps >= 70) || 600;
}

function Ruler({ width, pps, scrollLeft }: { width: number; pps: number; scrollLeft: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!;
    const w = Math.max(1, width);
    const dpr = window.devicePixelRatio || 1;
    c.width = w * dpr;
    c.height = RULER * dpr;
    const ctx = c.getContext('2d')!;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, RULER);
    ctx.fillStyle = '#8a8f98';
    ctx.strokeStyle = '#3a3e46';
    ctx.font = '10px "Segoe UI", sans-serif';
    const step = niceStep(pps);
    const t0 = Math.floor(scrollLeft / pps / step) * step;
    for (let t = t0; t * pps - scrollLeft < w; t += step) {
      const x = Math.round(t * pps - scrollLeft) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, 14);
      ctx.lineTo(x, RULER);
      ctx.stroke();
      ctx.fillText(formatTime(t, step < 1), x + 3, 12);
      for (let i = 1; i < 5; i++) {
        const xx = Math.round((t + (step * i) / 5) * pps - scrollLeft) + 0.5;
        ctx.beginPath();
        ctx.moveTo(xx, 22);
        ctx.lineTo(xx, RULER);
        ctx.stroke();
      }
    }
  }, [width, pps, scrollLeft]);
  return <canvas ref={ref} className="ruler-canvas" style={{ width }} />;
}

const Waveform = memo(function Waveform({ levels, from, to, width, height, color }: { levels: Float32Array; from: number; to: number; width: number; height: number; color: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const w = Math.max(1, Math.min(4000, Math.round(width)));
    c.width = w;
    c.height = height;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, w, height);
    ctx.fillStyle = color;
    const i0 = Math.floor(from / LEVEL_STEP);
    const i1 = Math.ceil(to / LEVEL_STEP);
    const per = (i1 - i0) / w;
    for (let x = 0; x < w; x++) {
      const a = Math.floor(i0 + x * per);
      const b = Math.max(a + 1, Math.floor(i0 + (x + 1) * per));
      let mx = -100;
      for (let i = a; i < b && i < levels.length; i++) if (levels[i] > mx) mx = levels[i];
      const v = clamp((mx + 60) / 60, 0, 1);
      const h = v * (height - 2);
      ctx.fillRect(x, (height - h) / 2, 1, Math.max(1, h));
    }
  }, [levels, from, to, width, height, color]);
  return <canvas ref={ref} className="wave" style={{ width, height }} />;
});

interface DragState {
  mode: 'move' | 'left' | 'right';
  id: string;
  x0: number;
  start0: number;
  end0: number;
  moved: boolean;
}

function ClipView({ c, p, pps, selected, onDown }: { c: Clip; p: Project; pps: number; selected: boolean; onDown: (e: React.PointerEvent, mode: DragState['mode'], c: Clip) => void }) {
  const m = getMedia(p, c.mediaId);
  const rt = useStore((s) => (c.mediaId ? s.runtime[c.mediaId] : undefined));
  const sil = useStore((s) => s.silencePreview?.ranges[c.id]);
  const track = p.tracks.find((t) => t.id === c.trackId)!;
  const h = trackHeight(track) - 6;
  const left = c.start * pps;
  const width = Math.max(2, c.duration * pps);
  const style: React.CSSProperties = { left, width, height: h };
  let cls = 'clip ' + (c.type === 'text' ? (c.subtitle ? 'sub' : 'txt') : m?.kind === 'audio' || track.kind === 'audio' ? 'aud' : m?.kind === 'image' ? 'img' : 'vid');
  if (selected) cls += ' sel';
  const showStrip = track.kind === 'video' && m?.kind === 'video' && rt?.strip;
  if (showStrip) {
    const full = (m!.duration / c.speed) * pps;
    style.backgroundImage = `url(${rt!.strip!.url})`;
    style.backgroundSize = `${full}px 100%`;
    style.backgroundPositionX = `${-(c.in / c.speed) * pps}px`;
  } else if (track.kind === 'video' && m?.kind === 'image' && rt?.thumb) {
    style.backgroundImage = `url(${rt.thumb})`;
    style.backgroundSize = 'auto 100%';
  }
  return (
    <div className={cls} style={style} onPointerDown={(e) => onDown(e, 'move', c)} title={c.type === 'text' ? c.text : m?.name}>
      {c.type === 'text' ? (
        <span className="clip-label">{c.text}</span>
      ) : (
        <>
          <span className="clip-label">
            {c.speed !== 1 && <b>{c.speed}x </b>}
            {m?.name || '미디어 없음'}
          </span>
          {rt?.levels && (track.kind === 'audio' || (m?.hasAudio && c.volume > 0)) && (
            <Waveform
              levels={rt.levels}
              from={c.in}
              to={c.in + c.duration * c.speed}
              width={width}
              height={track.kind === 'audio' ? h - 14 : 20}
              color={track.kind === 'audio' ? 'rgba(120,230,170,0.85)' : 'rgba(255,255,255,0.55)'}
            />
          )}
          {sil &&
            sil.map(([a, b], i) => {
              const x0 = ((Math.max(a, c.in) - c.in) / c.speed) * pps;
              const x1 = ((Math.min(b, c.in + c.duration * c.speed) - c.in) / c.speed) * pps;
              if (x1 <= x0) return null;
              return <div key={i} className="sil" style={{ left: x0, width: x1 - x0 }} />;
            })}
        </>
      )}
      {(c.fadeIn > 0 || c.fadeOut > 0) && (
        <svg className="fades" width={width} height={h} preserveAspectRatio="none">
          {c.fadeIn > 0 && <polygon points={`0,0 ${c.fadeIn * pps},0 0,${h}`} />}
          {c.fadeOut > 0 && <polygon points={`${width},0 ${width - c.fadeOut * pps},0 ${width},${h}`} />}
        </svg>
      )}
      {c.transition && (
        <div
          className="trn"
          style={{ width: Math.max(10, Math.min(c.transition.duration, c.duration) * pps) }}
          title={`장면 전환: ${transitionName(c.transition.type)} (${c.transition.duration.toFixed(2)}s)`}
          onPointerDown={(e) => {
            e.stopPropagation();
            st().set({ selectedId: c.id, leftTab: 'transition', playing: false, time: Math.max(0, c.start - 0.3) });
          }}
        >
          <Icon name="transition" size={12} />
        </div>
      )}
      {c.keyframes
        ?.filter((k) => k.t >= -1e-6 && k.t <= c.duration + 1e-6)
        .map((k) => (
          <div
            key={k.id}
            className="kf"
            style={{ left: k.t * pps }}
            title={`키프레임 ${k.t.toFixed(2)}s`}
            onPointerDown={(e) => {
              e.stopPropagation();
              st().set({ time: c.start + Math.min(k.t, c.duration - 1e-3), selectedId: c.id, playing: false });
            }}
          />
        ))}
      <div className="handle l" onPointerDown={(e) => onDown(e, 'left', c)} />
      <div className="handle r" onPointerDown={(e) => onDown(e, 'right', c)} />
    </div>
  );
}

function Playhead({ pps, height }: { pps: number; height: number }) {
  const time = useStore((s) => s.time);
  return (
    <div className="playhead" style={{ transform: `translateX(${HEADER + time * pps}px)`, height }}>
      <div className="knob" />
    </div>
  );
}

export function Timeline() {
  const project = useStore((s) => s.project);
  const pps = useStore((s) => s.pps);
  const selectedId = useStore((s) => s.selectedId);
  const snap = useStore((s) => s.snap);
  const tool = useStore((s) => s.tool);
  const markIn = useStore((s) => s.markIn);
  const markOut = useStore((s) => s.markOut);
  const [bladeT, setBladeT] = useState<number | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollLeft, setScrollLeft] = useStateRef(0);
  const [viewW, setViewW] = useState(800);
  useEffect(() => {
    const el = scrollRef.current!;
    const ro = new ResizeObserver(() => setViewW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const dragRef = useRef<DragState | null>(null);
  const duration = projectDuration(project);
  const contentW = Math.max(duration + 30, 60) * pps;
  const totalH = useMemo(() => project.tracks.reduce((s, t) => s + trackHeight(t), 0), [project.tracks]);

  // 재생 중 플레이헤드 따라가기
  useEffect(
    () =>
      useStore.subscribe((s, prev) => {
        if (s.time === prev.time || !s.playing) return;
        const el = scrollRef.current;
        if (!el) return;
        const x = s.time * s.pps;
        const view = el.clientWidth - HEADER;
        if (x < el.scrollLeft || x > el.scrollLeft + view - 40) el.scrollLeft = Math.max(0, x - 80);
      }),
    [],
  );

  const xToTime = (clientX: number) => {
    const el = scrollRef.current!;
    const r = el.getBoundingClientRect();
    return Math.max(0, (clientX - r.left - HEADER + el.scrollLeft) / pps);
  };

  const trackAtY = (clientY: number): Track | null => {
    const el = scrollRef.current!;
    const r = el.getBoundingClientRect();
    let y = clientY - r.top - RULER + el.scrollTop;
    for (const t of project.tracks) {
      const h = trackHeight(t);
      if (y >= 0 && y < h) return t;
      y -= h;
    }
    return null;
  };

  // 블레이드 위치: 스냅 켜져 있으면 플레이헤드·클립 경계에 붙는다
  const bladeTime = (clientX: number) => {
    const t = xToTime(clientX);
    return snap ? snapTime(t, [...snapPoints(project), st().time], SNAP_PX / pps) : t;
  };

  const onClipDown = (e: React.PointerEvent, mode: DragState['mode'], c: Clip) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    if (st().tool === 'blade') {
      bladeAt(c.id, bladeTime(e.clientX));
      return;
    }
    const tr = project.tracks.find((t) => t.id === c.trackId);
    st().set({ selectedId: c.id });
    if (tr?.locked) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragRef.current = { mode, id: c.id, x0: e.clientX, start0: c.start, end0: clipEnd(c), moved: false };
    st().beginLive();
  };

  const onMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    const dx = (e.clientX - d.x0) / pps;
    if (!d.moved && Math.abs(e.clientX - d.x0) < 3 && d.mode === 'move') return;
    d.moved = true;
    const base = st().liveBase!;
    const pts = snap ? [...snapPoints(base, d.id), st().time] : [];
    const thr = SNAP_PX / pps;
    if (d.mode === 'move') {
      let ns = d.start0 + dx;
      if (snap) {
        const s1 = snapTime(ns, pts, thr);
        const len = d.end0 - d.start0;
        const s2 = snapTime(ns + len, pts, thr) - len;
        ns = Math.abs(s1 - ns) <= Math.abs(s2 - ns) ? s1 : s2;
      }
      const tr = trackAtY(e.clientY);
      st().live((b) => moveClip(b, d.id, ns, tr?.id));
    } else {
      let t = (d.mode === 'left' ? d.start0 : d.end0) + dx;
      if (snap) t = snapTime(t, pts, thr);
      st().live((b) => trimClip(b, d.id, d.mode as 'left' | 'right', t));
    }
  };
  const onUp = () => {
    if (dragRef.current) st().endLive();
    dragRef.current = null;
  };

  // 눈금자/빈 곳 클릭 → 탐색
  const seekDrag = useRef(false);
  const onBgDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    st().set({ time: xToTime(e.clientX), selectedId: (e.target as HTMLElement).closest('.ruler') ? st().selectedId : null });
    seekDrag.current = true;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onBgMove = (e: React.PointerEvent) => {
    if (seekDrag.current) st().set({ time: Math.min(xToTime(e.clientX), Math.max(duration, 0)) });
  };
  const onBgUp = () => (seekDrag.current = false);

  // Ctrl+휠 = 확대/축소
  const onWheel = (e: React.WheelEvent) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    const el = scrollRef.current!;
    const t = xToTime(e.clientX);
    const np = clamp(pps * (e.deltaY < 0 ? 1.2 : 1 / 1.2), 2, 600);
    st().set({ pps: np });
    requestAnimationFrame(() => {
      const r = el.getBoundingClientRect();
      el.scrollLeft = t * np - (e.clientX - r.left - HEADER);
    });
  };

  // 미디어 라이브러리에서 드롭
  const onDrop = (e: React.DragEvent) => {
    const id = e.dataTransfer.getData('application/x-jcut-media');
    if (!id) return;
    e.preventDefault();
    const m = project.media.find((x) => x.id === id);
    if (!m) return;
    const tr = trackAtY(e.clientY);
    let t = xToTime(e.clientX);
    if (snap) t = snapTime(t, snapPoints(project), SNAP_PX / pps);
    let newId: string | null = null;
    st().commit((p) => {
      const r = addMediaClip(p, m, tr?.id, t);
      newId = r.clip?.id ?? null;
      return r.project;
    });
    if (newId) st().set({ selectedId: newId });
  };

  const fitZoom = () => {
    const el = scrollRef.current!;
    const w = el.clientWidth - HEADER - 40;
    st().set({ pps: clamp(w / Math.max(duration, 5), 2, 600) });
    el.scrollLeft = 0;
  };

  const setTrack = (id: string, patch: Partial<Track>) =>
    st().commit((p) => ({ ...p, tracks: p.tracks.map((t) => (t.id === id ? { ...t, ...patch } : t)) }));

  const [height, setHeight] = useState(() => Number(localStorage.getItem('jcut.tlh')) || 320);
  const onResize = (e: React.PointerEvent) => {
    const y0 = e.clientY;
    const h0 = height;
    const move = (ev: PointerEvent) => {
      const h = clamp(h0 - (ev.clientY - y0), 160, window.innerHeight - 300);
      setHeight(h);
      localStorage.setItem('jcut.tlh', String(h));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  let y = 0;
  return (
    <div className="timeline" style={{ height }}>
      <div className="tl-resizer" onPointerDown={onResize} title="드래그하여 타임라인 높이 조절" />
      <div className="tl-toolbar">
        <button className={'tool' + (tool === 'select' ? ' on' : '')} title="선택 도구 (V)" onClick={() => st().set({ tool: 'select' })}>
          <Icon name="pointer" size={15} />
        </button>
        <button className={'tool' + (tool === 'blade' ? ' on' : '')} data-tool="blade" title="자르기 도구 (B): 클립을 클릭한 위치에서 자릅니다" onClick={() => st().set({ tool: tool === 'blade' ? 'select' : 'blade' })}>
          <Icon name="blade" size={15} /> 자르기
        </button>
        <div className="sep" />
        <button className="tool" title="플레이헤드 위치에서 분할 (S / Ctrl+B)" onClick={splitAtPlayhead}>
          <Icon name="split" size={15} /> 분할
        </button>
        <button className="tool" data-act="del-left" title="플레이헤드 왼쪽 삭제 후 당기기 (Q)" onClick={() => deleteSide('left')}>
          <Icon name="cutLeft" size={15} /> 왼쪽 삭제
        </button>
        <button className="tool" data-act="del-right" title="플레이헤드 오른쪽 삭제 후 당기기 (W)" onClick={() => deleteSide('right')}>
          <Icon name="cutRight" size={15} /> 오른쪽 삭제
        </button>
        <div className="sep" />
        <button className={'tool' + (markIn !== null ? ' on' : '')} title="구간 시작 표시 (I)" onClick={() => setMark('in')}>
          <Icon name="markIn" size={15} /> 시작
        </button>
        <button className={'tool' + (markOut !== null ? ' on' : '')} title="구간 끝 표시 (O)" onClick={() => setMark('out')}>
          <Icon name="markOut" size={15} /> 끝
        </button>
        <button className="tool" data-act="cut-range" title="표시한 구간을 모든 트랙에서 잘라내고 당기기 (X)" disabled={markIn === null || markOut === null} onClick={cutMarkedRange}>
          <Icon name="rangeCut" size={15} /> 구간 삭제
        </button>
        <div className="sep" />
        <button className="icon" title="삭제 (Delete)" onClick={() => deleteSelected(false)} disabled={!selectedId}>
          <Icon name="trash" />
        </button>
        <button className="icon" title="삭제 후 당기기 (Shift+Delete)" onClick={() => deleteSelected(true)} disabled={!selectedId}>
          <Icon name="ripple" />
        </button>
        <button className="icon" title="복제 (Ctrl+D)" onClick={duplicateSelected} disabled={!selectedId}>
          <Icon name="copy" />
        </button>
        <button className="icon" title="오디오 분리" onClick={detachSelectedAudio} disabled={!selectedId}>
          <Icon name="detach" />
        </button>
        <div className="sep" />
        <button className="icon" title="실행 취소 (Ctrl+Z)" onClick={() => st().undo()}>
          <Icon name="undo" />
        </button>
        <button className="icon" title="다시 실행 (Ctrl+Y)" onClick={() => st().redo()}>
          <Icon name="redo" />
        </button>
        <div className="grow" />
        <button className={'icon' + (snap ? ' on' : '')} title="스냅 (N)" onClick={() => st().set({ snap: !snap })}>
          <Icon name="magnet" />
        </button>
        <button className="icon" title="축소 (-)" onClick={() => st().set({ pps: clamp(pps / 1.4, 2, 600) })}>
          <Icon name="zoomOut" />
        </button>
        <input className="zoom" type="range" min={Math.log(2)} max={Math.log(600)} step={0.01} value={Math.log(pps)} onChange={(e) => st().set({ pps: Math.exp(Number(e.target.value)) })} />
        <button className="icon" title="확대 (+)" onClick={() => st().set({ pps: clamp(pps * 1.4, 2, 600) })}>
          <Icon name="zoomIn" />
        </button>
        <button className="text-btn" onClick={fitZoom} title="전체 보기 (\\)">
          맞춤
        </button>
      </div>
      <div
        className={'tl-scroll' + (tool === 'blade' ? ' blade' : '')}
        ref={scrollRef}
        onPointerMove={(e) => tool === 'blade' && setBladeT(bladeTime(e.clientX))}
        onPointerLeave={() => setBladeT(null)}
        onScroll={(e) => setScrollLeft((e.target as HTMLElement).scrollLeft)}
        onWheel={onWheel}
        onDragOver={(e) => e.dataTransfer.types.includes('application/x-jcut-media') && e.preventDefault()}
        onDrop={onDrop}
      >
        <div className="tl-inner" style={{ width: contentW + HEADER, height: totalH + RULER + 40 }}>
          <div className="ruler" style={{ width: contentW + HEADER }} onPointerDown={onBgDown} onPointerMove={onBgMove} onPointerUp={onBgUp}>
            <div className="ruler-corner">
              <button className="mini" title="비디오 트랙 추가" onClick={() => st().commit((p) => addTrack(p, 'video'))}>+영상</button>
              <button className="mini" title="오디오 트랙 추가" onClick={() => st().commit((p) => addTrack(p, 'audio'))}>+음악</button>
              <button className="mini" title="텍스트 트랙 추가" onClick={() => st().commit((p) => addTrack(p, 'text'))}>+글자</button>
            </div>
            <div className="ruler-track">
              <Ruler width={viewW - HEADER} pps={pps} scrollLeft={scrollLeft} />
            </div>
          </div>
          {project.tracks.map((t) => {
            const h = trackHeight(t);
            const top = RULER + y;
            y += h;
            return (
              <div key={t.id} className={`track k-${t.kind}${t.hidden ? ' hidden' : ''}${t.locked ? ' locked' : ''}`} style={{ top, height: h }}>
                <div className="track-head" style={{ height: h }}>
                  <span className="tname" title={t.name}>{t.name}</span>
                  <div className="tbtns">
                    {t.kind !== 'audio' && (
                      <button className="mini-i" title={t.hidden ? '보이기' : '숨기기'} onClick={() => setTrack(t.id, { hidden: !t.hidden })}>
                        <Icon name={t.hidden ? 'eyeOff' : 'eye'} size={14} />
                      </button>
                    )}
                    {t.kind !== 'text' && (
                      <button className="mini-i" title={t.muted ? '소리 켜기' : '음소거'} onClick={() => setTrack(t.id, { muted: !t.muted })}>
                        <Icon name={t.muted ? 'mute' : 'volume'} size={14} />
                      </button>
                    )}
                    <button className="mini-i" title={t.locked ? '잠금 해제' : '잠금'} onClick={() => setTrack(t.id, { locked: !t.locked })}>
                      <Icon name={t.locked ? 'lock' : 'unlock'} size={14} />
                    </button>
                    <button
                      className="mini-i"
                      title="트랙 삭제"
                      onClick={() => {
                        if (project.clips.some((c) => c.trackId === t.id) && !confirm(`'${t.name}' 트랙과 안의 클립을 삭제할까요?`)) return;
                        st().commit((p) => removeTrack(p, t.id));
                      }}
                    >
                      <Icon name="close" size={12} />
                    </button>
                  </div>
                </div>
                <div className="track-lane" onPointerDown={onBgDown} onPointerMove={(e) => (dragRef.current ? onMove(e) : onBgMove(e))} onPointerUp={() => (onUp(), onBgUp())}>
                  {project.clips
                    .filter((c) => c.trackId === t.id)
                    .map((c) => (
                      <ClipView key={c.id} c={c} p={project} pps={pps} selected={c.id === selectedId} onDown={onClipDown} />
                    ))}
                </div>
              </div>
            );
          })}
          {markIn !== null && markOut !== null && (
            <div className="range-mark" style={{ left: HEADER + markIn * pps, width: Math.max(1, (markOut - markIn) * pps), height: totalH + RULER }} />
          )}
          {markIn !== null && <div className="mark-line in" style={{ left: HEADER + markIn * pps, height: totalH + RULER }} />}
          {markOut !== null && <div className="mark-line out" style={{ left: HEADER + markOut * pps, height: totalH + RULER }} />}
          {tool === 'blade' && bladeT !== null && <div className="blade-line" style={{ left: HEADER + bladeT * pps, height: totalH + RULER }} />}
          <Playhead pps={pps} height={totalH + RULER} />
        </div>
      </div>
    </div>
  );
}

// 스크롤 위치는 렌더 빈도를 줄이기 위해 rAF 로 묶어 갱신
function useStateRef(init: number): [number, (v: number) => void] {
  const [v, setV] = useState(init);
  const raf = useRef(0);
  const set = (nv: number) => {
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(() => setV(nv));
  };
  return [v, set];
}
