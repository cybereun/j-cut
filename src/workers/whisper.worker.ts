// AI 자동 자막 워커 — transformers.js + Whisper (ONNX)
// 최초 실행 시 모델을 Hugging Face 에서 내려받아 브라우저 캐시에 저장하고, 이후에는 오프라인으로 동작한다.
import { pipeline, env } from '@huggingface/transformers';

env.allowLocalModels = false;
env.useBrowserCache = true;

let asr: any = null;
let loadedKey = '';

type Msg =
  | { type: 'transcribe'; model: string; language: string; audio: Float32Array; chunks: Array<[number, number]>; device: 'webgpu' | 'wasm' };

const post = (m: any) => (self as any).postMessage(m);

async function gpuAvailable(): Promise<boolean> {
  try {
    const gpu = (navigator as any).gpu;
    return !!gpu && !!(await gpu.requestAdapter());
  } catch {
    return false;
  }
}

async function load(model: string, device: 'webgpu' | 'wasm') {
  const key = model + '|' + device;
  if (asr && loadedKey === key) return;
  asr = null;
  const files = new Map<string, { loaded: number; total: number }>();
  asr = await pipeline('automatic-speech-recognition', model, {
    device,
    dtype: device === 'webgpu' ? { encoder_model: 'fp32', decoder_model_merged: 'q4' } : 'q8',
    progress_callback: (p: any) => {
      if (p.status === 'progress' && p.file) {
        files.set(p.file, { loaded: p.loaded || 0, total: p.total || 0 });
        let l = 0;
        let t = 0;
        for (const f of files.values()) {
          l += f.loaded;
          t += f.total;
        }
        post({ type: 'download', progress: t ? l / t : 0, loaded: l, total: t });
      }
    },
  } as any);
  loadedKey = key;
}

self.onmessage = async (e: MessageEvent<Msg>) => {
  const m = e.data;
  if (m.type !== 'transcribe') return;
  try {
    let device = m.device;
    // navigator.gpu 가 있어도 어댑터가 없으면(GPU 없는 PC·가상 머신) WebGPU 를 쓸 수 없다
    if (device === 'webgpu' && !(await gpuAvailable())) device = 'wasm';
    try {
      await load(m.model, device);
    } catch (err) {
      if (device === 'webgpu') {
        device = 'wasm';
        post({ type: 'notice', text: 'GPU 가속을 사용할 수 없어 CPU 로 실행합니다' });
        await load(m.model, device);
      } else throw err;
    }
    post({ type: 'ready', device });
    const SR = 16000;
    const out: Array<{ start: number; end: number; text: string }> = [];
    for (let i = 0; i < m.chunks.length; i++) {
      const [a, b] = m.chunks[i];
      const slice = m.audio.subarray(Math.floor(a * SR), Math.floor(b * SR));
      const res = await asr(slice, {
        language: m.language === 'auto' ? undefined : m.language,
        task: 'transcribe',
        return_timestamps: true,
        chunk_length_s: 30,
        stride_length_s: 5,
      });
      for (const c of res.chunks || []) {
        const s = (c.timestamp?.[0] ?? 0) + a;
        let en = c.timestamp?.[1];
        en = en == null ? b : en + a;
        const text = String(c.text || '').trim();
        if (text) out.push({ start: s, end: Math.min(en, b), text });
      }
      post({ type: 'progress', progress: (i + 1) / m.chunks.length, partial: out.slice(-3) });
    }
    post({ type: 'result', cues: out });
  } catch (err: any) {
    post({ type: 'error', message: String(err?.message || err) });
  }
};
