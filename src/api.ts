// preload 에서 노출된 Electron API 타입
import type { ExportPlan } from './core/exportGraph';

export interface ProbeInfo {
  kind: 'video' | 'audio' | 'image';
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasVideo: boolean;
  hasAudio: boolean;
  vcodec: string | null;
  acodec: string | null;
  needsProxy: boolean;
}

export interface MatteJob {
  /** 0 이면 캐시가 있어 바로 사용 */
  id: number;
  cached?: string;
  width: number;
  height: number;
  fps: number;
  frames: number;
}

export interface JCutApi {
  info(): Promise<{ version: string; platform: string; tmp: string; userData: string }>;
  closeApp(): Promise<void>;
  onBeforeClose(fn: () => void): () => void;
  pathForFile(file: File): string;
  openMediaDialog(): Promise<string[]>;
  openProjectDialog(): Promise<{ path: string; content: string } | null>;
  saveDialog(opts: { title?: string; defaultPath?: string; filters?: { name: string; extensions: string[] }[] }): Promise<string | null>;
  openFileDialog(opts: { title?: string; filters?: { name: string; extensions: string[] }[] }): Promise<string | null>;
  writeText(p: string, c: string): Promise<void>;
  readText(p: string): Promise<string>;
  exists(p: string): Promise<boolean>;
  autosaveWrite(c: string): Promise<void>;
  autosaveRead(): Promise<string | null>;
  showItem(p: string): Promise<void>;
  probe(p: string): Promise<ProbeInfo>;
  thumbnail(p: string, t?: number): Promise<string>;
  filmstrip(p: string, d: number): Promise<{ url: string; count: number }>;
  levels(p: string): Promise<Float32Array>;
  proxy(id: string, p: string, info: ProbeInfo): Promise<string>;
  onProxyProgress(fn: (id: string, v: number) => void): () => void;
  encoders(): Promise<string[]>;
  processAudio(key: string, p: string, filters: string, duration: number): Promise<string>;
  onAudioFxProgress(fn: (key: string, v: number) => void): () => void;
  matteStart(p: string, info: { kind: string; width: number; height: number; fps: number; duration: number }): Promise<MatteJob>;
  matteNext(id: number): Promise<Uint8Array | null>;
  matteWrite(id: number, mask: Uint8Array): Promise<boolean>;
  matteFinish(id: number): Promise<string>;
  matteCancel(id: number): Promise<void>;
  runExport(plan: ExportPlan, retryPlan?: ExportPlan): Promise<boolean>;
  cancelExport(): Promise<void>;
  renderPcm(plan: ExportPlan): Promise<Float32Array>;
  onExportProgress(fn: (v: number) => void): () => void;
  onExportNotice(fn: (s: string) => void): () => void;
}

declare global {
  interface Window {
    jcut: JCutApi;
  }
}

export const api = (): JCutApi => window.jcut;

export function mediaUrl(path: string): string {
  return 'media://local/' + encodeURIComponent(path);
}
