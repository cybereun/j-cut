// 타임라인 편집 연산 (순수 함수 — 모두 새 Project 를 반환)
import {
  Clip,
  DEFAULT_FILTERS,
  DEFAULT_TEXT_STYLE,
  DEFAULT_TRANSFORM,
  MediaItem,
  Project,
  SUBTITLE_STYLE,
  Track,
  TrackKind,
} from './types';
import { scaleKeyframes, shiftKeyframes } from './keyframes';

export const MIN_CLIP = 0.05;
const EPS = 1e-6;

let counter = 0;
export function uid(prefix = 'id'): string {
  counter = (counter + 1) % 1e9;
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}${counter.toString(36)}`;
}

export const ASPECT_PRESETS = [
  { id: '16:9', label: '16:9 유튜브', width: 1920, height: 1080 },
  { id: '9:16', label: '9:16 쇼츠/릴스', width: 1080, height: 1920 },
  { id: '1:1', label: '1:1 정사각형', width: 1080, height: 1080 },
  { id: '4:5', label: '4:5 인스타그램', width: 1080, height: 1350 },
  { id: '4:3', label: '4:3', width: 1440, height: 1080 },
  { id: '21:9', label: '21:9 시네마', width: 2560, height: 1080 },
];

export function createTrack(kind: TrackKind, name: string): Track {
  return { id: uid('trk'), kind, name, muted: false, hidden: false, locked: false };
}

export function createProject(width = 1920, height = 1080, fps = 30): Project {
  return {
    version: 1,
    name: '새 프로젝트',
    width,
    height,
    fps,
    background: '#000000',
    media: [],
    tracks: [
      createTrack('text', '텍스트'),
      createTrack('text', '자막'),
      createTrack('video', '비디오 2'),
      createTrack('video', '메인 비디오'),
      createTrack('audio', '오디오 1'),
      createTrack('audio', '오디오 2'),
    ],
    clips: [],
  };
}

export const clipEnd = (c: Clip) => c.start + c.duration;
export const sourceDuration = (c: Clip) => c.duration * c.speed;

export function projectDuration(p: Project): number {
  let d = 0;
  for (const c of p.clips) d = Math.max(d, clipEnd(c));
  return d;
}

export function getMedia(p: Project, id?: string): MediaItem | undefined {
  return id ? p.media.find((m) => m.id === id) : undefined;
}

export function getTrack(p: Project, id: string): Track | undefined {
  return p.tracks.find((t) => t.id === id);
}

export function trackClips(p: Project, trackId: string, excludeId?: string): Clip[] {
  return p.clips.filter((c) => c.trackId === trackId && c.id !== excludeId).sort((a, b) => a.start - b.start);
}

/** 클립이 원본에서 사용할 수 있는 최대 길이(초, 원본 기준) */
export function mediaLimit(p: Project, c: Clip): number {
  const m = getMedia(p, c.mediaId);
  if (!m || m.kind === 'image' || c.type === 'text') return Infinity;
  return m.duration;
}

export function trackKindForMedia(m: MediaItem): TrackKind {
  return m.kind === 'audio' ? 'audio' : 'video';
}

export function compatible(track: Track, clip: Clip, p: Project): boolean {
  if (clip.type === 'text') return track.kind === 'text';
  const m = getMedia(p, clip.mediaId);
  if (!m) return false;
  if (track.kind === 'audio') return m.hasAudio;
  return track.kind === 'video' && m.kind !== 'audio';
}

/** [start, start+dur) 이 비어 있는 가장 가까운 시작 위치. 없으면 null */
export function findFreeStart(p: Project, trackId: string, start: number, dur: number, excludeId?: string): number | null {
  const clips = trackClips(p, trackId, excludeId);
  const fits = (s: number) => s >= -EPS && clips.every((c) => s + dur <= c.start + EPS || s >= clipEnd(c) - EPS);
  start = Math.max(0, start);
  if (fits(start)) return start;
  const candidates: number[] = [0];
  for (const c of clips) {
    candidates.push(clipEnd(c), c.start - dur);
  }
  let best: number | null = null;
  for (const s of candidates) {
    if (s < -EPS || !fits(s)) continue;
    if (best === null || Math.abs(s - start) < Math.abs(best - start)) best = Math.max(0, s);
  }
  return best;
}

function replaceClip(p: Project, id: string, fn: (c: Clip) => Clip | Clip[] | null): Project {
  const clips: Clip[] = [];
  for (const c of p.clips) {
    if (c.id !== id) {
      clips.push(c);
      continue;
    }
    const r = fn(c);
    if (Array.isArray(r)) clips.push(...r);
    else if (r) clips.push(r);
  }
  return { ...p, clips };
}

export function makeMediaClip(m: MediaItem, trackId: string, start: number): Clip {
  return {
    id: uid('clip'),
    trackId,
    type: 'media',
    mediaId: m.id,
    start,
    duration: m.duration,
    in: 0,
    speed: 1,
    volume: 1,
    fadeIn: 0,
    fadeOut: 0,
    transform: { ...DEFAULT_TRANSFORM },
    filters: { ...DEFAULT_FILTERS },
  };
}

export function makeTextClip(trackId: string, start: number, duration: number, text: string, subtitle = false, p?: Project): Clip {
  const style = subtitle ? { ...SUBTITLE_STYLE } : { ...DEFAULT_TEXT_STYLE };
  const h = p ? p.height : 1080;
  const scaleK = Math.min(p ? p.width : 1920, h) / 1080;
  style.fontSize = Math.round(style.fontSize * scaleK);
  style.strokeWidth = Math.round(style.strokeWidth * scaleK);
  return {
    id: uid('clip'),
    trackId,
    type: 'text',
    start,
    duration,
    in: 0,
    speed: 1,
    volume: 1,
    fadeIn: subtitle ? 0 : 0.3,
    fadeOut: subtitle ? 0 : 0.3,
    transform: { ...DEFAULT_TRANSFORM, y: subtitle ? Math.round(h * 0.36) : 0 },
    filters: { ...DEFAULT_FILTERS },
    text,
    style,
    subtitle,
  };
}

/** 미디어를 트랙에 추가. trackId 미지정 시 종류에 맞는 트랙의 끝에 붙임 */
export function addMediaClip(p: Project, m: MediaItem, trackId?: string, start?: number): { project: Project; clip: Clip | null } {
  const kind = trackKindForMedia(m);
  let track = trackId ? getTrack(p, trackId) : undefined;
  if (!track || track.kind !== kind) {
    // 기본: 메인 비디오(가장 아래 비디오 트랙) / 첫 오디오 트랙
    const cands = p.tracks.filter((t) => t.kind === kind);
    track = kind === 'video' ? cands[cands.length - 1] : cands[0];
    start = undefined;
  }
  if (!track) {
    const t = createTrack(kind, kind === 'video' ? '비디오' : '오디오');
    p = { ...p, tracks: kind === 'video' ? [...p.tracks, t] : [...p.tracks, t] };
    track = t;
  }
  const tc = trackClips(p, track.id);
  const s = start ?? (tc.length ? clipEnd(tc[tc.length - 1]) : 0);
  const clip = makeMediaClip(m, track.id, s);
  const free = findFreeStart(p, track.id, s, clip.duration);
  if (free === null) return { project: p, clip: null };
  clip.start = free;
  return { project: { ...p, clips: [...p.clips, clip] }, clip };
}

export function splitClip(p: Project, id: string, t: number): Project {
  return replaceClip(p, id, (c) => {
    if (t <= c.start + MIN_CLIP || t >= clipEnd(c) - MIN_CLIP) return c;
    const leftDur = t - c.start;
    const left: Clip = { ...c, duration: leftDur, fadeOut: 0 };
    const right: Clip = {
      ...c,
      id: uid('clip'),
      start: t,
      duration: c.duration - leftDur,
      in: c.type === 'media' ? c.in + leftDur * c.speed : c.in,
      fadeIn: 0,
      keyframes: shiftKeyframes(c.keyframes, leftDur),
      transition: undefined,
    };
    return [left, right];
  });
}

/** 플레이헤드 위치의 모든(잠기지 않은) 클립 분할 */
export function splitAllAt(p: Project, t: number): Project {
  const locked = new Set(p.tracks.filter((tr) => tr.locked).map((tr) => tr.id));
  for (const c of [...p.clips]) {
    if (!locked.has(c.trackId) && c.start < t && clipEnd(c) > t) p = splitClip(p, c.id, t);
  }
  return p;
}

export function deleteClip(p: Project, id: string, ripple = false): Project {
  const c = p.clips.find((x) => x.id === id);
  if (!c) return p;
  let clips = p.clips.filter((x) => x.id !== id);
  if (ripple) {
    clips = clips.map((x) => (x.trackId === c.trackId && x.start >= clipEnd(c) - EPS ? { ...x, start: x.start - c.duration } : x));
  }
  return { ...p, clips };
}

export function updateClip(p: Project, id: string, patch: Partial<Clip>): Project {
  return replaceClip(p, id, (c) => ({ ...c, ...patch }));
}

export function moveClip(p: Project, id: string, start: number, trackId?: string): Project {
  const c = p.clips.find((x) => x.id === id);
  if (!c) return p;
  let tId = c.trackId;
  if (trackId && trackId !== c.trackId) {
    const t = getTrack(p, trackId);
    if (t && compatible(t, c, p) && !t.locked) tId = trackId;
  }
  const free = findFreeStart(p, tId, start, c.duration, id);
  if (free === null) return p;
  return replaceClip(p, id, (x) => ({ ...x, start: free, trackId: tId }));
}

/** 가장자리 트림. edge='left'면 newTime 이 새 시작, 'right'면 새 끝 */
export function trimClip(p: Project, id: string, edge: 'left' | 'right', newTime: number): Project {
  const c = p.clips.find((x) => x.id === id);
  if (!c) return p;
  const siblings = trackClips(p, c.trackId, id);
  const limit = mediaLimit(p, c);
  if (edge === 'left') {
    const prevEnd = Math.max(0, ...siblings.filter((s) => clipEnd(s) <= c.start + EPS).map(clipEnd));
    const minStart = c.type === 'media' && limit !== Infinity ? Math.max(prevEnd, c.start - c.in / c.speed) : prevEnd;
    const ns = Math.min(Math.max(newTime, minStart), clipEnd(c) - MIN_CLIP);
    const delta = ns - c.start;
    return updateClip(p, id, {
      start: ns,
      duration: c.duration - delta,
      keyframes: shiftKeyframes(c.keyframes, delta),
      in: c.type === 'media' ? Math.max(0, c.in + delta * c.speed) : c.in,
    });
  }
  const nextStart = Math.min(Infinity, ...siblings.filter((s) => s.start >= clipEnd(c) - EPS).map((s) => s.start));
  const maxEnd = Math.min(nextStart, limit === Infinity ? Infinity : c.start + (limit - c.in) / c.speed);
  const ne = Math.max(Math.min(newTime, maxEnd), c.start + MIN_CLIP);
  return updateClip(p, id, { duration: ne - c.start });
}

/** 속도 변경: 원본 구간 유지, 타임라인 길이 변경 (뒤 클립과 겹치면 뒤 클립들을 민다) */
export function setClipSpeed(p: Project, id: string, speed: number): Project {
  const c = p.clips.find((x) => x.id === id);
  if (!c) return p;
  speed = Math.min(8, Math.max(0.1, speed));
  const src = sourceDuration(c);
  const newDur = src / speed;
  const delta = newDur - c.duration;
  const oldEnd = clipEnd(c);
  const clips = p.clips.map((x) => {
    if (x.id === id) return { ...x, speed, duration: newDur, keyframes: scaleKeyframes(x.keyframes, newDur / x.duration) };
    if (delta > 0 && x.trackId === c.trackId && x.start >= oldEnd - EPS) return { ...x, start: x.start + delta };
    return x;
  });
  return { ...p, clips };
}

export function activeClipsAt(p: Project, t: number): Clip[] {
  return p.clips.filter((c) => t >= c.start - EPS && t < clipEnd(c) - EPS);
}

export function snapPoints(p: Project, excludeId?: string): number[] {
  const pts = new Set<number>([0]);
  for (const c of p.clips) {
    if (c.id === excludeId) continue;
    pts.add(c.start);
    pts.add(clipEnd(c));
  }
  return [...pts];
}

export function snapTime(t: number, points: number[], threshold: number): number {
  let best = t;
  let bestD = threshold;
  for (const s of points) {
    const d = Math.abs(s - t);
    if (d < bestD) {
      bestD = d;
      best = s;
    }
  }
  return best;
}

/** 무음 구간(원본 시간 기준)을 클립에서 잘라내고 뒤 클립들을 당긴다(점프컷) */
export function applySilenceRemoval(p: Project, clipId: string, silences: Array<[number, number]>): Project {
  const c = p.clips.find((x) => x.id === clipId);
  if (!c || c.type !== 'media') return p;
  const srcStart = c.in;
  const srcEnd = c.in + sourceDuration(c);
  // 클립 범위 안의 무음 구간만
  const sil = silences
    .map(([a, b]) => [Math.max(a, srcStart), Math.min(b, srcEnd)] as [number, number])
    .filter(([a, b]) => b - a > 1e-3)
    .sort((x, y) => x[0] - y[0]);
  if (!sil.length) return p;
  const keeps: Array<[number, number]> = [];
  let cur = srcStart;
  for (const [a, b] of sil) {
    if (a > cur + 1e-3) keeps.push([cur, a]);
    cur = Math.max(cur, b);
  }
  if (srcEnd > cur + 1e-3) keeps.push([cur, srcEnd]);
  const minSrc = MIN_CLIP * c.speed;
  const kept = keeps.filter(([a, b]) => b - a >= minSrc);

  // 타임라인 시간 매핑 함수 (원래 타임라인 t → 새 타임라인 t)
  const removedTimeline: Array<[number, number]> = []; // 원래 타임라인 기준 삭제 구간
  let prev = srcStart;
  for (const [a, b] of kept) {
    if (a > prev) removedTimeline.push([c.start + (prev - srcStart) / c.speed, c.start + (a - srcStart) / c.speed]);
    prev = b;
  }
  if (srcEnd > prev) removedTimeline.push([c.start + (prev - srcStart) / c.speed, c.start + (srcEnd - srcStart) / c.speed]);
  const mapT = (t: number) => {
    let shift = 0;
    for (const [a, b] of removedTimeline) {
      if (t >= b) shift += b - a;
      else if (t > a) shift += t - a;
    }
    return t - shift;
  };
  const removedTotal = removedTimeline.reduce((s, [a, b]) => s + (b - a), 0);

  const pieces: Clip[] = [];
  let tl = c.start;
  kept.forEach(([a, b], i) => {
    const dur = (b - a) / c.speed;
    pieces.push({
      ...c,
      id: i === 0 ? c.id : uid('clip'),
      start: tl,
      in: a,
      duration: dur,
      fadeIn: i === 0 ? c.fadeIn : 0,
      fadeOut: i === kept.length - 1 ? c.fadeOut : 0,
      keyframes: shiftKeyframes(c.keyframes, (a - srcStart) / c.speed),
      transition: i === 0 ? c.transition : undefined,
    });
    tl += dur;
  });
  const oldEnd = clipEnd(c);
  const clips: Clip[] = [];
  for (const x of p.clips) {
    if (x.id === c.id) {
      clips.push(...pieces);
      continue;
    }
    if (x.start >= oldEnd - EPS) {
      clips.push({ ...x, start: x.start - removedTotal });
    } else if (clipEnd(x) > c.start + EPS && x.trackId !== c.trackId) {
      // 겹치는 다른 트랙 클립: 시작/끝을 매핑
      const ns = mapT(x.start);
      const ne = mapT(clipEnd(x));
      if (ne - ns >= MIN_CLIP) {
        if (x.type === 'text') clips.push({ ...x, start: ns, duration: ne - ns });
        else clips.push({ ...x, start: ns, duration: Math.min(x.duration, ne - ns) });
      }
    } else {
      clips.push(x);
    }
  }
  return { ...p, clips };
}

/** 자막 트랙 (없으면 생성) */
export function ensureSubtitleTrack(p: Project): { project: Project; trackId: string } {
  const t = p.tracks.find((x) => x.kind === 'text' && x.name === '자막') || p.tracks.find((x) => x.kind === 'text');
  if (t) return { project: p, trackId: t.id };
  const nt = createTrack('text', '자막');
  return { project: { ...p, tracks: [nt, ...p.tracks] }, trackId: nt.id };
}

export function addTrack(p: Project, kind: TrackKind): Project {
  const n = p.tracks.filter((t) => t.kind === kind).length + 1;
  const name = kind === 'video' ? `비디오 ${n}` : kind === 'audio' ? `오디오 ${n}` : `텍스트 ${n}`;
  const t = createTrack(kind, name);
  // 비디오/텍스트 트랙은 위쪽(첫 비디오 트랙 앞)에, 오디오는 맨 아래에
  if (kind === 'audio') return { ...p, tracks: [...p.tracks, t] };
  const idx = p.tracks.findIndex((x) => x.kind === kind);
  const tracks = [...p.tracks];
  tracks.splice(idx < 0 ? 0 : idx, 0, t);
  return { ...p, tracks };
}

export function removeTrack(p: Project, trackId: string): Project {
  return { ...p, tracks: p.tracks.filter((t) => t.id !== trackId), clips: p.clips.filter((c) => c.trackId !== trackId) };
}

/** 미디어 클립의 오디오를 별도 오디오 트랙 클립으로 분리 (원 클립은 음소거) */
export function detachAudio(p: Project, clipId: string): Project {
  const c = p.clips.find((x) => x.id === clipId);
  const m = c && getMedia(p, c.mediaId);
  if (!c || !m || !m.hasAudio || m.kind !== 'video') return p;
  let audioTrack = p.tracks.find((t) => t.kind === 'audio' && findFreeStart(p, t.id, c.start, c.duration) === c.start);
  if (!audioTrack) {
    p = addTrack(p, 'audio');
    audioTrack = p.tracks[p.tracks.length - 1];
  }
  const ac: Clip = { ...c, id: uid('clip'), trackId: audioTrack.id, transform: { ...DEFAULT_TRANSFORM }, keyframes: undefined, transition: undefined, removeBg: undefined, filters: { ...DEFAULT_FILTERS } };
  // 오디오 트랙 클립은 영상 미디어를 참조하지만 오디오만 사용한다
  return { ...p, clips: [...p.clips.map((x) => (x.id === clipId ? { ...x, volume: 0 } : x)), ac] };
}

export function migrateProject(raw: any): Project {
  const p = raw as Project;
  if (!p || p.version !== 1 || !Array.isArray(p.clips)) throw new Error('올바른 J-Cut 프로젝트 파일이 아닙니다');
  return {
    ...p,
    clips: p.clips.map((c) => ({
      ...c,
      transform: { ...DEFAULT_TRANSFORM, ...c.transform },
      filters: { ...DEFAULT_FILTERS, ...c.filters },
      style: c.type === 'text' ? { ...DEFAULT_TEXT_STYLE, ...c.style } : c.style,
    })),
  };
}

/**
 * 구간 잘라내기: [a, b) 를 지우고 뒤쪽을 당긴다 (잠기지 않은 트랙, trackIds 가 있으면 그 트랙만).
 * 구간에 걸친 클립은 앞·뒤 조각으로 나뉜다.
 */
export function removeRange(p: Project, a: number, b: number, trackIds?: string[]): Project {
  if (b < a) [a, b] = [b, a];
  const len = b - a;
  if (len <= EPS) return p;
  const locked = new Set(p.tracks.filter((tr) => tr.locked).map((tr) => tr.id));
  const affected = (c: Clip) => !locked.has(c.trackId) && (!trackIds || trackIds.includes(c.trackId));
  const clips: Clip[] = [];
  for (const c of p.clips) {
    if (!affected(c)) {
      clips.push(c);
      continue;
    }
    const s = c.start;
    const e = clipEnd(c);
    if (e <= a + EPS) clips.push(c);
    else if (s >= b - EPS) clips.push({ ...c, start: s - len });
    else {
      // 앞 조각
      if (a - s >= MIN_CLIP) clips.push({ ...c, duration: a - s, fadeOut: 0 });
      // 뒤 조각
      if (e - b >= MIN_CLIP) {
        const cut = b - s; // 클립 앞에서 잘려 나간 길이 (s < b)
        clips.push({
          ...c,
          id: a - s >= MIN_CLIP ? uid('clip') : c.id,
          start: a,
          duration: e - b,
          in: c.type === 'media' ? c.in + cut * c.speed : c.in,
          fadeIn: 0,
          keyframes: shiftKeyframes(c.keyframes, cut),
          transition: undefined,
        });
      }
    }
  }
  return { ...p, clips };
}

/** 플레이헤드 기준 왼쪽/오른쪽 삭제 (CapCut 의 ‘왼쪽 삭제·오른쪽 삭제’). 같은 트랙의 뒤 클립을 당긴다 */
export function deleteSideAt(p: Project, clipId: string, t: number, side: 'left' | 'right'): Project {
  const c = p.clips.find((x) => x.id === clipId);
  if (!c || t <= c.start + EPS || t >= clipEnd(c) - EPS) return p;
  return side === 'left' ? removeRange(p, c.start, t, [c.trackId]) : removeRange(p, t, clipEnd(c), [c.trackId]);
}
