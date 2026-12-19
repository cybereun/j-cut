// 앱 동작 (미디어 가져오기, 저장/열기, 내보내기, 편집 명령)
import { api } from './api';
import { st } from './store/store';
import { MediaItem, Project } from './core/types';
import {
  addMediaClip, clipEnd, deleteClip, detachAudio, getMedia, makeTextClip, migrateProject, projectDuration,
  splitAllAt, splitClip, uid, ensureSubtitleTrack, findFreeStart, createProject, removeRange, deleteSideAt,
} from './core/timeline';
import { buildExportPlan, ExportOptions, ExportPlan, TextTrackAsset } from './core/exportGraph';
import { drawText, textFrameTimes } from './core/textRender';
import { ExportFile } from './core/exportGraph';

// ───────── 미디어 ─────────
const importing = new Set<string>();

export async function importFiles(paths: string[], addToTimeline = false) {
  const s = st();
  for (const path of paths) {
    const existing = st().project.media.find((m) => m.path === path);
    if (existing) {
      if (addToTimeline) addToTimelineAtEnd(existing);
      continue;
    }
    if (importing.has(path)) continue;
    importing.add(path);
    try {
      const info = await api().probe(path);
      const name = path.split(/[\\/]/).pop() || path;
      const m: MediaItem = {
        id: uid('med'),
        path,
        name,
        kind: info.kind,
        duration: info.duration,
        width: info.width,
        height: info.height,
        fps: info.fps,
        hasVideo: info.hasVideo,
        hasAudio: info.hasAudio,
      };
      // 첫 영상이면 프로젝트 화면비를 영상에 맞춘다
      st().commit((p) => {
        let np: Project = { ...p, media: [...p.media, m] };
        if (p.clips.length === 0 && p.media.length === 0 && m.kind === 'video' && m.width && m.height) {
          const long = Math.max(m.width, m.height);
          const k = long > 1920 ? 1920 / long : 1;
          np = {
            ...np,
            width: Math.round((m.width * k) / 2) * 2,
            height: Math.round((m.height * k) / 2) * 2,
            fps: m.fps > 0 && m.fps <= 60 ? Math.round(m.fps) : 30,
          };
        }
        return np;
      });
      if (addToTimeline) addToTimelineAtEnd(m);
      loadMediaRuntime(m, info.needsProxy);
    } catch (e: any) {
      s.notify(`가져오기 실패: ${path.split(/[\\/]/).pop()} — ${e.message}`, 'error');
    } finally {
      importing.delete(path);
    }
  }
}

export async function loadMediaRuntime(m: MediaItem, needsProxy?: boolean) {
  const s = st();
  s.setRuntime(m.id, { loading: true });
  try {
    if (!(await api().exists(m.path))) {
      s.setRuntime(m.id, { error: '파일을 찾을 수 없음', loading: false });
      return;
    }
    if (m.kind !== 'audio') {
      api().thumbnail(m.path, m.kind === 'video' ? Math.min(1, m.duration / 3) : 0).then((thumb) => st().setRuntime(m.id, { thumb }), () => {});
    }
    if (m.kind === 'video') {
      api().filmstrip(m.path, m.duration).then((strip) => st().setRuntime(m.id, { strip }), () => {});
    }
    if (m.hasAudio) {
      api().levels(m.path).then((levels) => st().setRuntime(m.id, { levels }), () => {});
    }
    if (needsProxy === undefined && !m.proxyPath) {
      const info = await api().probe(m.path);
      needsProxy = info.needsProxy;
    }
    if (needsProxy && (!m.proxyPath || !(await api().exists(m.proxyPath)))) {
      s.setRuntime(m.id, { proxyProgress: 0 });
      const info = await api().probe(m.path);
      const proxyPath = await api().proxy(m.id, m.path, info);
      st().commit((p) => ({ ...p, media: p.media.map((x) => (x.id === m.id ? { ...x, proxyPath } : x)) }));
      st().setRuntime(m.id, { proxyProgress: undefined });
    }
  } catch (e: any) {
    s.setRuntime(m.id, { error: e.message });
  } finally {
    st().setRuntime(m.id, { loading: false });
  }
}

export function addToTimelineAtEnd(m: MediaItem) {
  const s = st();
  let clipId: string | null = null;
  s.commit((p) => {
    const r = addMediaClip(p, m);
    clipId = r.clip?.id ?? null;
    return r.project;
  });
  if (clipId) s.set({ selectedId: clipId });
}

export function removeMedia(id: string) {
  st().commit((p) => ({ ...p, media: p.media.filter((m) => m.id !== id), clips: p.clips.filter((c) => c.mediaId !== id) }));
}

// ───────── 편집 명령 ─────────
export function splitAtPlayhead() {
  const s = st();
  const t = s.time;
  const sel = s.project.clips.find((c) => c.id === s.selectedId);
  if (sel && t > sel.start && t < clipEnd(sel)) s.commit((p) => splitClip(p, sel.id, t));
  else s.commit((p) => splitAllAt(p, t));
}

/** 플레이헤드 기준 왼쪽/오른쪽 삭제: 선택 클립(없으면 플레이헤드 아래 가장 위 영상 클립) */
export function deleteSide(side: 'left' | 'right') {
  const s = st();
  const t = s.time;
  const p = s.project;
  let c = p.clips.find((x) => x.id === s.selectedId);
  if (!c || t <= c.start || t >= clipEnd(c)) {
    const order = p.tracks.map((x) => x.id);
    c = p.clips
      .filter((x) => x.type === 'media' && t > x.start && t < clipEnd(x) && !p.tracks.find((tr) => tr.id === x.trackId)?.locked)
      .sort((a, b) => order.indexOf(b.trackId) - order.indexOf(a.trackId))[0];
  }
  if (!c) return s.notify('플레이헤드가 클립 위에 있어야 합니다', 'error');
  const id = c.id;
  const start = c.start;
  s.commit((pp) => deleteSideAt(pp, id, t, side));
  s.set({ time: side === 'left' ? start : t, selectedId: id });
  s.notify(side === 'left' ? '플레이헤드 왼쪽을 잘라냈습니다' : '플레이헤드 오른쪽을 잘라냈습니다');
}

/** 시작/끝 표시 */
export function setMark(which: 'in' | 'out') {
  const s = st();
  const t = s.time;
  if (which === 'in') s.set({ markIn: t, markOut: s.markOut !== null && s.markOut <= t ? null : s.markOut });
  else s.set({ markOut: t, markIn: s.markIn !== null && s.markIn >= t ? null : s.markIn });
}

/** 표시한 구간을 모든 (잠기지 않은) 트랙에서 잘라내고 당기기 */
export function cutMarkedRange() {
  const s = st();
  const { markIn: a, markOut: b } = s;
  if (a === null || b === null || b - a < 0.01) return s.notify('먼저 구간 시작(I)과 끝(O)을 표시하세요', 'error');
  s.commit((p) => removeRange(p, a, b));
  s.set({ markIn: null, markOut: null, time: a, selectedId: null });
  s.notify(`${(b - a).toFixed(2)}초 구간을 잘라냈습니다`);
}

/** 블레이드 도구로 클릭한 위치에서 클립 분할 */
export function bladeAt(clipId: string, t: number) {
  const s = st();
  const c = s.project.clips.find((x) => x.id === clipId);
  if (!c || t <= c.start + 0.02 || t >= clipEnd(c) - 0.02) return;
  if (s.project.tracks.find((x) => x.id === c.trackId)?.locked) return;
  s.commit((p) => splitClip(p, clipId, t));
  s.set({ time: t });
}

export function deleteSelected(ripple = false) {
  const s = st();
  if (!s.selectedId) return;
  const id = s.selectedId;
  s.commit((p) => deleteClip(p, id, ripple));
  s.set({ selectedId: null });
}

export function detachSelectedAudio() {
  const s = st();
  if (!s.selectedId) return;
  const id = s.selectedId;
  s.commit((p) => detachAudio(p, id));
  s.notify('오디오를 분리했습니다');
}

export function duplicateSelected() {
  const s = st();
  const c = s.project.clips.find((x) => x.id === s.selectedId);
  if (!c) return;
  const free = findFreeStart(s.project, c.trackId, clipEnd(c), c.duration);
  if (free === null) return;
  const nc = { ...c, id: uid('clip'), start: free };
  s.commit((p) => ({ ...p, clips: [...p.clips, nc] }));
  s.set({ selectedId: nc.id });
}

export function addText(text = '텍스트를 입력하세요', stylePatch: any = {}, duration = 3) {
  const s = st();
  const p = s.project;
  const tracks = p.tracks.filter((t) => t.kind === 'text' && t.name !== '자막');
  let trackId = tracks[0]?.id;
  let start = s.time;
  let proj = p;
  if (!trackId || findFreeStart(p, trackId, start, duration) !== start) {
    // 비어 있는 텍스트 트랙 찾기
    const free = p.tracks.find((t) => t.kind === 'text' && t.name !== '자막' && findFreeStart(p, t.id, start, duration) === start);
    if (free) trackId = free.id;
    else {
      const nt = { id: uid('trk'), kind: 'text' as const, name: `텍스트 ${tracks.length + 1}`, muted: false, hidden: false, locked: false };
      proj = { ...p, tracks: [nt, ...p.tracks] };
      trackId = nt.id;
    }
  }
  const c = makeTextClip(trackId!, start, duration, text, false, proj);
  c.style = { ...c.style!, ...stylePatch };
  if (stylePatch.fontSize) c.style!.fontSize = Math.round(stylePatch.fontSize * (Math.min(proj.width, proj.height) / 1080));
  s.commit(() => ({ ...proj, clips: [...proj.clips, c] }));
  s.set({ selectedId: c.id });
}

// ───────── 프로젝트 저장/열기 ─────────
export function serialize(p: Project) {
  return JSON.stringify(p, null, 1);
}

export async function saveProject(saveAs = false) {
  const s = st();
  let path = s.projectPath;
  if (!path || saveAs) {
    path = await api().saveDialog({
      title: '프로젝트 저장',
      defaultPath: (s.project.name || '프로젝트') + '.jcut',
      filters: [{ name: 'J-Cut 프로젝트', extensions: ['jcut'] }],
    });
    if (!path) return false;
  }
  const name = path.split(/[\\/]/).pop()!.replace(/\.jcut$/i, '');
  const proj = { ...s.project, name };
  await api().writeText(path, serialize(proj));
  s.set({ projectPath: path, dirty: false, project: proj });
  s.notify('저장했습니다');
  return true;
}

export async function openProject() {
  const r = await api().openProjectDialog();
  if (!r) return;
  loadProjectText(r.content, r.path);
}

export function loadProjectText(content: string, path: string | null) {
  try {
    const p = migrateProject(JSON.parse(content));
    st().loadProject(p, path);
    st().set({ runtime: {} });
    for (const m of p.media) loadMediaRuntime(m);
  } catch (e: any) {
    st().notify('프로젝트를 열 수 없습니다: ' + e.message, 'error');
  }
}

export async function newProject() {
  const s = st();
  if (s.dirty && !confirm('저장하지 않은 변경 사항이 사라집니다. 새 프로젝트를 만들까요?')) return;
  s.loadProject(createProject(), null);
  s.set({ runtime: {} });
}

// ───────── 텍스트 PNG 렌더 (내보내기용) ─────────
async function canvasPng(c: OffscreenCanvas): Promise<Uint8Array> {
  const blob = await c.convertToBlob({ type: 'image/png' });
  return new Uint8Array(await blob.arrayBuffer());
}

export async function buildTextAssets(p: Project, W: number, H: number, onProgress?: (v: number) => void) {
  const k = Math.min(W / p.width, H / p.height);
  const files: Array<ExportFile & { bytes: Uint8Array }> = [];
  const assets: TextTrackAsset[] = [];
  const canvas = new OffscreenCanvas(W, H);
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, W, H);
  files.push({ name: 'blank.png', bytes: await canvasPng(canvas) });
  const textTracks = p.tracks.filter((t) => t.kind === 'text' && !t.hidden);
  const all = p.clips.filter((c) => c.type === 'text' && textTracks.some((t) => t.id === c.trackId)).length;
  let done = 0;
  let n = 0;
  for (const t of textTracks) {
    const clips = p.clips.filter((c) => c.trackId === t.id && c.type === 'text').sort((a, b) => a.start - b.start);
    if (!clips.length) continue;
    const frames: TextTrackAsset['frames'] = [];
    let cursor = 0;
    for (const c of clips) {
      if (c.start > cursor + 1e-4) frames.push({ file: 'blank.png', duration: c.start - cursor });
      for (const f of textFrameTimes(c, 24)) {
        ctx.clearRect(0, 0, W, H);
        drawText(ctx, c, W, H, k, f.t);
        const name = `t${n++}.png`;
        files.push({ name, bytes: await canvasPng(canvas) });
        frames.push({ file: name, duration: f.dur });
      }
      cursor = clipEnd(c);
      onProgress && onProgress(++done / Math.max(1, all));
    }
    const total = projectDuration(p);
    if (total > cursor + 1e-4) frames.push({ file: 'blank.png', duration: total - cursor });
    assets.push({ trackId: t.id, frames });
  }
  return { files, assets };
}

export async function runExport(opt: ExportOptions): Promise<boolean> {
  const s = st();
  const p = s.project;
  let cancelled = false;
  s.set({ busy: { label: '텍스트 렌더링 중…', progress: 0, cancel: () => { cancelled = true; api().cancelExport(); } } });
  try {
    let plan: ExportPlan;
    let retry: ExportPlan | undefined;
    if (opt.format === 'mp4') {
      const { files, assets } = await buildTextAssets(p, opt.width, opt.height, (v) =>
        st().set({ busy: { ...st().busy!, progress: v } }),
      );
      if (cancelled) return false;
      plan = buildExportPlan(p, opt, assets);
      plan.files.push(...files);
      if (opt.encoder !== 'libx264') {
        retry = buildExportPlan(p, { ...opt, encoder: 'libx264' }, assets);
        retry.files.push(...files);
      }
    } else plan = buildExportPlan(p, opt, []);
    st().set({ busy: { ...st().busy!, label: '동영상 인코딩 중…', progress: 0 } });
    const off = api().onExportProgress((v) => st().set({ busy: st().busy ? { ...st().busy!, progress: v } : null }));
    const off2 = api().onExportNotice((t) => st().notify(t));
    try {
      await api().runExport(plan, retry);
    } finally {
      off();
      off2();
    }
    return true;
  } catch (e: any) {
    if (!cancelled) st().notify('내보내기 실패: ' + e.message.split('\n')[0], 'error');
    console.error(e);
    return false;
  } finally {
    st().set({ busy: null });
  }
}

/** 타임라인 오디오를 16kHz mono PCM 으로 */
export async function renderTimelinePcm(p: Project): Promise<Float32Array> {
  const plan = buildExportPlan(p, { width: p.width, height: p.height, fps: p.fps, quality: 'low', encoder: 'libx264', format: 'pcm', output: '' });
  return api().renderPcm(plan);
}

export function mediaOf(p: Project, mediaId?: string) {
  return getMedia(p, mediaId);
}

export { ensureSubtitleTrack };
