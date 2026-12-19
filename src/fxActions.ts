// 장면 전환 · 목소리 잡음 제거 · AI 배경 제거 동작
import { api } from './api';
import { st } from './store/store';
import { AudioFx, Clip, MediaItem, Project, TransitionType } from './core/types';
import { getMedia, getTrack } from './core/timeline';
import { audioFxFilters, audioFxKey, hasAudioFx } from './core/audioFx';
import { DEFAULT_TRANSITION_DURATION, nearestCut, setTransition, transitionName } from './core/transitions';

// ───────── 장면 전환 ─────────

/** 전환을 넣을 클립: 선택된 비디오 클립, 없으면 플레이헤드에서 가장 가까운 컷 */
export function transitionTarget(p: Project, selectedId: string | null, t: number): Clip | null {
  const sel = p.clips.find((c) => c.id === selectedId);
  if (sel && sel.type === 'media' && getTrack(p, sel.trackId)?.kind === 'video') return sel;
  const videoTracks = p.tracks.filter((x) => x.kind === 'video').map((x) => x.id);
  return nearestCut(p, videoTracks, t);
}

export function applyTransition(type: TransitionType, duration?: number) {
  const s = st();
  const c = transitionTarget(s.project, s.selectedId, s.time);
  if (!c) {
    s.notify('전환을 넣을 비디오 클립이 없습니다. 클립을 선택하거나 두 클립을 붙여 두세요', 'error');
    return;
  }
  const d = duration ?? c.transition?.duration ?? DEFAULT_TRANSITION_DURATION;
  s.commit((p) => ({ ...p, clips: p.clips.map((x) => (x.id === c.id ? setTransition(x, { type, duration: d }) : x)) }));
  s.set({ selectedId: c.id });
  s.notify(`'${transitionName(type)}' 전환을 넣었습니다`);
}

export function applyTransitionToAll(type: TransitionType, duration = DEFAULT_TRANSITION_DURATION) {
  const s = st();
  const p = s.project;
  const videoTracks = new Set(p.tracks.filter((x) => x.kind === 'video').map((x) => x.id));
  let n = 0;
  s.commit((pp) => ({
    ...pp,
    clips: pp.clips.map((c) => {
      if (c.type !== 'media' || !videoTracks.has(c.trackId)) return c;
      const adj = pp.clips.some((x) => x.trackId === c.trackId && x.id !== c.id && Math.abs(x.start + x.duration - c.start) < 1e-3);
      if (!adj) return c;
      n++;
      return setTransition(c, { type, duration });
    }),
  }));
  s.notify(n ? `컷 ${n}곳에 '${transitionName(type)}' 전환을 넣었습니다` : '붙어 있는 컷이 없습니다', n ? 'info' : 'error');
}

export function removeTransition(clipId: string) {
  st().commit((p) => ({ ...p, clips: p.clips.map((x) => (x.id === clipId ? setTransition(x, null) : x)) }));
}

// ───────── 목소리 잡음 제거 (프리뷰용 처리본) ─────────
const audioJobs = new Set<string>();

export function ensureAudioFx(m: MediaItem, fx: AudioFx | undefined) {
  if (!hasAudioFx(fx) || !m.hasAudio) return;
  const key = audioFxKey(fx);
  const job = `${m.id}|${key}`;
  if (audioJobs.has(job) || st().runtime[m.id]?.audioFx?.[key]) return;
  audioJobs.add(job);
  st().setRuntime(m.id, { audioFxProgress: 0 });
  api()
    .processAudio(job, m.path, audioFxFilters(fx).join(','), m.duration)
    .then(
      (path) => {
        const rt = st().runtime[m.id];
        st().setRuntime(m.id, { audioFx: { ...(rt?.audioFx || {}), [key]: path }, audioFxProgress: undefined });
      },
      (e) => {
        st().setRuntime(m.id, { audioFxProgress: undefined });
        st().notify(`잡음 제거 처리 실패: ${e.message}`, 'error');
      },
    )
    .finally(() => audioJobs.delete(job));
}

/** 프로젝트의 오디오 효과 클립에 대해 프리뷰 처리본을 준비 */
export function ensureAllAudioFx(p: Project) {
  for (const c of p.clips) {
    if (!hasAudioFx(c.audioFx)) continue;
    const m = getMedia(p, c.mediaId);
    if (m) ensureAudioFx(m, c.audioFx);
  }
}

export function initFxListeners() {
  return api().onAudioFxProgress((job, v) => {
    const id = job.split('|')[0];
    if (st().runtime[id]?.audioFxProgress !== undefined) st().setRuntime(id, { audioFxProgress: v });
  });
}

// ───────── AI 배경 제거 ─────────
let matteWorker: Worker | null = null;
let matteCancel: (() => void) | null = null;

export function matteRunning() {
  return !!matteCancel;
}

export function cancelBackgroundRemoval() {
  matteCancel?.();
}

function worker(): Worker {
  if (!matteWorker) matteWorker = new Worker(new URL('./workers/matte.worker.ts', import.meta.url), { type: 'module' });
  return matteWorker;
}

/** 미디어 전체에 대해 매트 영상을 만들고, 대상 클립의 배경 제거를 켠다 */
export async function removeBackground(clipId: string) {
  const s = st();
  const c = s.project.clips.find((x) => x.id === clipId);
  const m = c && getMedia(s.project, c.mediaId);
  if (!c || !m || m.kind === 'audio') return;
  const enable = () =>
    st().commit((p) => ({ ...p, clips: p.clips.map((x) => (x.id === clipId ? { ...x, removeBg: true } : x)) }));
  if (m.mattePath && (await api().exists(m.mattePath))) {
    enable();
    return;
  }
  if (matteCancel) {
    s.notify('이미 배경 제거가 진행 중입니다', 'error');
    return;
  }
  const job = await api().matteStart(m.path, m);
  const finish = (mattePath: string) => {
    st().commit((p) => ({
      ...p,
      media: p.media.map((x) => (x.id === m.id ? { ...x, mattePath } : x)),
      clips: p.clips.map((x) => (x.id === clipId ? { ...x, removeBg: true } : x)),
    }));
    st().notify('배경을 제거했습니다');
  };
  if (job.cached) return finish(job.cached);

  let cancelled = false;
  const w = worker();
  const done = () => {
    matteCancel = null;
    st().setRuntime(m.id, { matteProgress: undefined });
    st().set({ busy: null });
  };
  matteCancel = () => {
    cancelled = true;
    api().matteCancel(job.id);
    done();
    matteWorker?.terminate();
    matteWorker = null;
  };
  const setBusy = (label: string, progress: number | null) => {
    st().setRuntime(m.id, { matteProgress: progress ?? 0 });
    st().set({ busy: { label, progress, cancel: () => matteCancel?.() } });
  };
  const ask = <T,>(msg: any, match: (d: any) => boolean, transfer: Transferable[] = []) =>
    new Promise<T>((resolve, reject) => {
      const h = (e: MessageEvent) => {
        const d = e.data;
        if (d.type === 'download') setBusy(`AI 모델 내려받는 중… (최초 1회)`, d.progress);
        else if (d.type === 'notice') st().notify(d.text);
        else if (d.type === 'error') {
          w.removeEventListener('message', h);
          reject(new Error(d.message));
        } else if (match(d)) {
          w.removeEventListener('message', h);
          resolve(d as T);
        }
      };
      w.addEventListener('message', h);
      w.postMessage(msg, transfer);
    });

  try {
    setBusy('AI 배경 제거 모델 준비 중…', null);
    const gpu = !!(navigator as any).gpu;
    await ask({ type: 'load', device: gpu ? 'webgpu' : 'wasm' }, (d) => d.type === 'ready');
    let n = 0;
    for (;;) {
      if (cancelled) return;
      const frame = await api().matteNext(job.id);
      if (!frame || cancelled) break;
      const res = await ask<{ mask: Uint8Array }>(
        { type: 'frame', id: n, rgb: frame, width: job.width, height: job.height },
        (d) => d.type === 'mask' && d.id === n,
      );
      if (cancelled) return;
      await api().matteWrite(job.id, res.mask);
      n++;
      setBusy(`AI 배경 제거 중… ${n}/${job.frames} 프레임`, Math.min(1, n / job.frames));
    }
    if (cancelled) return;
    const path = await api().matteFinish(job.id);
    done();
    finish(path);
  } catch (e: any) {
    if (!cancelled) {
      api().matteCancel(job.id);
      done();
      console.error('[배경 제거]', e);
      const net = /fetch|network|ENOTFOUND|ERR_NAME|ERR_INTERNET|ERR_CONNECTION/i.test(e.message);
      st().notify(net ? `AI 모델을 내려받지 못했습니다. 인터넷 연결을 확인해 주세요 (최초 1회 필요) — ${e.message}` : `배경 제거 실패: ${e.message}`, 'error');
    }
  }
}
