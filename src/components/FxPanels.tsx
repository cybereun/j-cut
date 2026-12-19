// 장면 전환 탭 + 인스펙터의 전환 / 잡음 제거 / 배경 제거 섹션
import { useEffect, useMemo, useRef, useState } from 'react';
import { st, useStore } from '../store/store';
import { AudioFx, Clip, TransitionType } from '../core/types';
import { getMedia, getTrack } from '../core/timeline';
import { DEFAULT_TRANSITION_DURATION, MIN_TRANSITION, TRANSITIONS, composeTransition, prevAdjacent, setTransition, transitionName } from '../core/transitions';
import { DEFAULT_AUDIO_FX, DENOISE_MODES, audioFxKey, hasAudioFx } from '../core/audioFx';
import { applyTransition, applyTransitionToAll, ensureAudioFx, removeBackground, removeTransition, transitionTarget } from '../fxActions';
import { Section, Slider } from './Controls';
import { formatTime } from '../util';

// ───────── 전환 미리보기 썸네일 (프리뷰와 같은 합성 코드) ─────────
const TW = 112;
const TH = 63;

function sceneLayer(label: string, bg: [string, string], fg: string) {
  const c = document.createElement('canvas');
  c.width = TW;
  c.height = TH;
  const g = c.getContext('2d')!;
  const gr = g.createLinearGradient(0, 0, TW, TH);
  gr.addColorStop(0, bg[0]);
  gr.addColorStop(1, bg[1]);
  g.fillStyle = gr;
  g.fillRect(0, 0, TW, TH);
  g.fillStyle = fg;
  g.font = 'bold 26px sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(label, TW / 2, TH / 2 + 1);
  return c;
}

let thumbLayers: { a: HTMLCanvasElement; b: HTMLCanvasElement; tmp: any; mask: any } | null = null;
function layers() {
  if (!thumbLayers) {
    const mk = () => {
      const c = document.createElement('canvas');
      c.width = TW;
      c.height = TH;
      return { canvas: c, ctx: c.getContext('2d')! };
    };
    thumbLayers = {
      a: sceneLayer('A', ['#ff9a3c', '#ff3c6e'], 'rgba(255,255,255,.9)'),
      b: sceneLayer('B', ['#2f80ff', '#22d3c5'], 'rgba(255,255,255,.9)'),
      tmp: mk(),
      mask: mk(),
    };
  }
  return thumbLayers;
}

function TransitionThumb({ type, animate }: { type: TransitionType; animate: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!;
    const ctx = c.getContext('2d')!;
    const L = layers();
    const draw = (p: number) => {
      ctx.clearRect(0, 0, TW, TH);
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, TW, TH);
      for (const l of [L.tmp, L.mask]) l.ctx.clearRect(0, 0, TW, TH);
      composeTransition(ctx, type, p, L.a, L.b, L.tmp, L.mask);
    };
    if (!animate) {
      draw(0.45);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const loop = () => {
      const ph = ((performance.now() - t0) / 1600) % 1;
      // 0.15초 A 유지 → 전환 → B 유지
      draw(Math.min(1, Math.max(0, (ph - 0.15) / 0.65)));
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [type, animate]);
  return <canvas ref={ref} width={TW} height={TH} className="tr-thumb" />;
}

// ───────── 왼쪽 탭: 장면 전환 ─────────
export function TransitionPanel() {
  const project = useStore((s) => s.project);
  const selectedId = useStore((s) => s.selectedId);
  const time = useStore((s) => s.time);
  const [hover, setHover] = useState<TransitionType | null>(null);
  const [dur, setDur] = useState(DEFAULT_TRANSITION_DURATION);
  const target = useMemo(() => transitionTarget(project, selectedId, time), [project, selectedId, time]);
  const groups = useMemo(() => [...new Set(TRANSITIONS.map((t) => t.group))], []);
  const m = target ? getMedia(project, target.mediaId) : undefined;
  return (
    <div className="panel">
      <div className="panel-head">
        <h3>장면 전환</h3>
      </div>
      <div className="hint">
        {target ? (
          <>
            적용 대상: <b>{m?.name || '클립'}</b> 시작 지점 ({formatTime(target.start, true)})
            {!prevAdjacent(project, target) && ' — 앞에 붙은 클립이 없어 화면이 비어 있는 상태에서 전환됩니다'}
          </>
        ) : (
          '타임라인에서 영상 클립을 선택하거나, 두 클립이 붙어 있는 컷 근처로 플레이헤드를 옮기세요'
        )}
      </div>
      <Slider label="길이" value={dur} min={MIN_TRANSITION} max={3} step={0.05} onChange={(v) => setDur(v)} format={(v) => v.toFixed(2) + 's'} reset={DEFAULT_TRANSITION_DURATION} />
      {groups.map((g) => (
        <div key={g}>
          <div className="tr-group">{g}</div>
          <div className="tr-grid">
            {TRANSITIONS.filter((t) => t.group === g).map((t) => (
              <button
                key={t.id}
                className={'tr-item' + (target?.transition?.type === t.id ? ' on' : '')}
                data-tr={t.id}
                title="클릭: 적용 · 우클릭: 붙어 있는 모든 컷에 적용"
                onMouseEnter={() => setHover(t.id)}
                onMouseLeave={() => setHover(null)}
                onClick={() => applyTransition(t.id, dur)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  applyTransitionToAll(t.id, dur);
                }}
              >
                <TransitionThumb type={t.id} animate={hover === t.id} />
                <span>{t.name}</span>
              </button>
            ))}
          </div>
        </div>
      ))}
      {target?.transition && (
        <button className="text-btn" style={{ marginTop: 8 }} onClick={() => removeTransition(target.id)}>
          선택한 컷의 전환 삭제
        </button>
      )}
      <div className="hint">전환은 앞 클립의 뒷부분과 겹쳐 재생되며, 전체 길이는 바뀌지 않아요. 소리는 그대로 이어집니다.</div>
    </div>
  );
}

// ───────── 인스펙터 섹션 ─────────
function commitClip(id: string, fn: (c: Clip) => Clip, live = false) {
  const f = (p: any) => ({ ...p, clips: p.clips.map((x: Clip) => (x.id === id ? fn(x) : x)) });
  if (live) st().live(f);
  else st().commit(f);
}

export function TransitionSection({ c }: { c: Clip }) {
  const tr = c.transition;
  return (
    <Section
      title="장면 전환 (시작)"
      right={
        tr ? (
          <button className="text-btn" onClick={() => removeTransition(c.id)}>
            삭제
          </button>
        ) : undefined
      }
    >
      <div className="ctl">
        <label>효과</label>
        <select
          className="tr-select"
          value={tr?.type || ''}
          onChange={(e) => {
            const v = e.target.value as TransitionType | '';
            if (!v) return removeTransition(c.id);
            commitClip(c.id, (x) => setTransition(x, { type: v, duration: x.transition?.duration ?? DEFAULT_TRANSITION_DURATION }));
          }}
        >
          <option value="">없음 (바로 컷)</option>
          {TRANSITIONS.map((t) => (
            <option key={t.id} value={t.id}>
              {t.group} · {t.name}
            </option>
          ))}
        </select>
      </div>
      {tr && (
        <Slider
          label="길이"
          value={tr.duration}
          min={MIN_TRANSITION}
          max={Math.max(MIN_TRANSITION, Math.min(3, c.duration))}
          step={0.05}
          onChange={(v, live) => commitClip(c.id, (x) => setTransition(x, { type: tr.type, duration: v }), live)}
          format={(v) => v.toFixed(2) + 's'}
          reset={DEFAULT_TRANSITION_DURATION}
        />
      )}
      {!tr && <div className="hint">왼쪽 ‘전환’ 탭에서 미리보기를 보며 고를 수도 있어요.</div>}
      {tr && <div className="hint">{transitionName(tr.type)} — 앞 클립에서 이 클립으로 넘어갑니다.</div>}
    </Section>
  );
}

export function AudioFxSection({ c }: { c: Clip }) {
  const m = useStore((s) => getMedia(s.project, c.mediaId));
  const rt = useStore((s) => (m ? s.runtime[m.id] : undefined));
  const fx: AudioFx = c.audioFx || DEFAULT_AUDIO_FX;
  const set = (patch: Partial<AudioFx>) => {
    const next = { ...fx, ...patch };
    commitClip(c.id, (x) => ({ ...x, audioFx: hasAudioFx(next) ? next : undefined }));
    if (m) ensureAudioFx(m, next);
  };
  const ready = hasAudioFx(fx) && !!rt?.audioFx?.[audioFxKey(fx)];
  return (
    <Section title="목소리 잡음 제거">
      <div className="preset-chips denoise-chips">
        {DENOISE_MODES.map((d) => (
          <button key={d.id} data-denoise={d.id} className={'chip' + (fx.denoise === d.id ? ' on' : '')} title={d.desc} onClick={() => set({ denoise: d.id })}>
            {d.name}
          </button>
        ))}
      </div>
      <label className="check">
        <input type="checkbox" checked={fx.voice} onChange={(e) => set({ voice: e.target.checked })} />
        목소리 선명하게 (저역 험 제거 + 음량 고르게)
      </label>
      <div className="hint">
        {DENOISE_MODES.find((d) => d.id === fx.denoise)?.desc}
        {hasAudioFx(fx) &&
          (rt?.audioFxProgress !== undefined
            ? ` · 미리듣기 준비 중 ${Math.round(rt.audioFxProgress * 100)}%`
            : ready
              ? ' · 미리듣기에 적용됨'
              : '')}
      </div>
    </Section>
  );
}

export function BgRemovalSection({ c }: { c: Clip }) {
  const m = useStore((s) => getMedia(s.project, c.mediaId));
  const progress = useStore((s) => (m ? s.runtime[m.id]?.matteProgress : undefined));
  if (!m || m.kind === 'audio') return null;
  return (
    <Section title="AI 배경 제거">
      {c.removeBg && m.mattePath ? (
        <>
          <label className="check">
            <input type="checkbox" checked onChange={() => commitClip(c.id, (x) => ({ ...x, removeBg: false }))} />
            배경 제거 켜짐 — 아래 트랙의 영상·사진이 배경으로 보여요
          </label>
        </>
      ) : (
        <>
          <button className="accent big-btn" style={{ width: "100%" }} data-action="remove-bg" disabled={progress !== undefined} onClick={() => removeBackground(c.id)}>
            {progress !== undefined ? `처리 중… ${Math.round(progress * 100)}%` : m.mattePath ? '배경 제거 다시 켜기' : '인물 배경 제거 (AI)'}
          </button>
          <div className="hint">
            사람을 인식해 배경을 투명하게 만들어요 (MODNet). 처음 한 번은 AI 모델(약 25MB)을 내려받습니다. 결과는 저장되어 다시 계산하지 않아요.
          </div>
        </>
      )}
    </Section>
  );
}

/** 비디오 트랙의 미디어 클립인가 */
export function isVisualClip(p: { tracks: any[]; media: any[] }, c: Clip) {
  return c.type === 'media' && getTrack(p as any, c.trackId)?.kind === 'video' && getMedia(p as any, c.mediaId)?.kind !== 'audio';
}
