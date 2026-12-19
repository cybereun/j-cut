// 전역 상태 (Zustand) + Undo/Redo
import { create } from 'zustand';
import { Project } from '../core/types';
import { createProject } from '../core/timeline';

export interface MediaRuntime {
  thumb?: string;
  strip?: { url: string; count: number };
  levels?: Float32Array;
  proxyProgress?: number;
  error?: string;
  loading?: boolean;
  /** 오디오 효과 처리본: 효과 키 → 파일 경로 */
  audioFx?: Record<string, string>;
  /** 오디오 효과 처리 진행률 (0..1, 처리 중일 때만) */
  audioFxProgress?: number;
  /** AI 배경 제거 진행률 (0..1, 처리 중일 때만) */
  matteProgress?: number;
}

export type LeftTab = 'media' | 'text' | 'subtitle' | 'silence' | 'filter' | 'transition';

export interface SilencePreview {
  clipIds: string[];
  /** clipId → 원본 시간 기준 무음 구간 */
  ranges: Record<string, Array<[number, number]>>;
}

interface State {
  project: Project;
  past: Project[];
  future: Project[];
  liveBase: Project | null;
  projectPath: string | null;
  dirty: boolean;
  runtime: Record<string, MediaRuntime>;
  selectedId: string | null;
  time: number;
  playing: boolean;
  pps: number; // 초당 픽셀 (타임라인 줌)
  snap: boolean;
  leftTab: LeftTab;
  toast: { text: string; kind: 'info' | 'error' } | null;
  busy: { label: string; progress: number | null; cancel?: () => void } | null;
  silencePreview: SilencePreview | null;
  exportOpen: boolean;
  fonts: string[];
  /** 타임라인 도구: 선택 / 자르기(블레이드) */
  tool: 'select' | 'blade';
  /** 구간 잘라내기 시작·끝 표시 */
  markIn: number | null;
  markOut: number | null;

  commit: (fn: (p: Project) => Project) => void;
  beginLive: () => void;
  live: (fn: (base: Project) => Project) => void;
  endLive: () => void;
  undo: () => void;
  redo: () => void;
  loadProject: (p: Project, path: string | null) => void;
  setRuntime: (id: string, patch: Partial<MediaRuntime>) => void;
  set: (patch: Partial<State>) => void;
  notify: (text: string, kind?: 'info' | 'error') => void;
}

const HISTORY = 200;
let toastTimer: any;

export const useStore = create<State>((set, get) => ({
  project: createProject(),
  past: [],
  future: [],
  liveBase: null,
  projectPath: null,
  dirty: false,
  runtime: {},
  selectedId: null,
  time: 0,
  playing: false,
  pps: 60,
  snap: true,
  leftTab: 'media',
  toast: null,
  busy: null,
  silencePreview: null,
  exportOpen: false,
  fonts: [],
  tool: 'select',
  markIn: null,
  markOut: null,

  commit: (fn) => {
    const { project, past } = get();
    const next = fn(project);
    if (next === project) return;
    set({ project: next, past: [...past.slice(-HISTORY), project], future: [], dirty: true });
  },
  beginLive: () => set({ liveBase: get().project }),
  live: (fn) => {
    const base = get().liveBase;
    if (!base) return;
    set({ project: fn(base) });
  },
  endLive: () => {
    const { liveBase, project, past } = get();
    if (!liveBase) return;
    if (liveBase !== project) set({ past: [...past.slice(-HISTORY), liveBase], future: [], dirty: true });
    set({ liveBase: null });
  },
  undo: () => {
    const { past, project, future } = get();
    if (!past.length) return;
    set({ project: past[past.length - 1], past: past.slice(0, -1), future: [project, ...future], dirty: true });
  },
  redo: () => {
    const { past, project, future } = get();
    if (!future.length) return;
    set({ project: future[0], future: future.slice(1), past: [...past, project], dirty: true });
  },
  loadProject: (p, path) =>
    set({ project: p, past: [], future: [], projectPath: path, dirty: false, selectedId: null, time: 0, playing: false, silencePreview: null }),
  setRuntime: (id, patch) => set({ runtime: { ...get().runtime, [id]: { ...get().runtime[id], ...patch } } }),
  set: (patch) => set(patch as any),
  notify: (text, kind = 'info') => {
    clearTimeout(toastTimer);
    set({ toast: { text, kind } });
    toastTimer = setTimeout(() => set({ toast: null }), kind === 'error' ? 7000 : 3500);
  },
}));

export const st = () => useStore.getState();
