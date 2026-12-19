// AI 배경 제거 워커 — transformers.js + MODNet (인물 매팅, Apache-2.0)
// 프레임(RGB)을 받아 같은 크기의 흑백 마스크(흰색=사람)를 돌려준다.
// 최초 실행 시 모델(약 25MB)을 Hugging Face 에서 내려받아 브라우저 캐시에 저장한다.
import { AutoModel, AutoProcessor, RawImage, env } from '@huggingface/transformers';

env.allowLocalModels = false;
env.useBrowserCache = true;

export const MATTE_MODEL = 'Xenova/modnet';

type Msg =
  | { type: 'load'; device: 'webgpu' | 'wasm' }
  | { type: 'frame'; id: number; rgb: Uint8Array; width: number; height: number };

const post = (m: any, transfer: Transferable[] = []) => (self as any).postMessage(m, transfer);

let model: any = null;
let processor: any = null;
let current: 'webgpu' | 'wasm' = 'wasm';

async function gpuAvailable(): Promise<boolean> {
  try {
    const gpu = (navigator as any).gpu;
    return !!gpu && !!(await gpu.requestAdapter());
  } catch {
    return false;
  }
}

async function infer(rgb: Uint8Array, width: number, height: number) {
  const image = new RawImage(rgb, width, height, 3);
  const { pixel_values } = await processor(image);
  const { output } = await model({ input: pixel_values });
  const mask = await RawImage.fromTensor(output[0].mul(255).to('uint8')).resize(width, height);
  return new Uint8Array(mask.data.length === width * height ? mask.data : mask.data.filter((_: number, i: number) => i % mask.channels === 0));
}

async function load(device: 'webgpu' | 'wasm') {
  const files = new Map<string, { loaded: number; total: number }>();
  const progress_callback = (p: any) => {
    if (p.status === 'progress' && p.file) {
      files.set(p.file, { loaded: p.loaded || 0, total: p.total || 0 });
      let l = 0;
      let t = 0;
      for (const f of files.values()) {
        l += f.loaded;
        t += f.total;
      }
      post({ type: 'download', progress: t ? l / t : 0 });
    }
  };
  model = await AutoModel.from_pretrained(MATTE_MODEL, { device, dtype: 'fp32', progress_callback } as any);
  processor = await AutoProcessor.from_pretrained(MATTE_MODEL, { progress_callback } as any);
  current = device;
}

self.onmessage = async (e: MessageEvent<Msg>) => {
  const m = e.data;
  try {
    if (m.type === 'load') {
      let device = m.device;
      // 어댑터가 없으면(GPU 없는 PC·가상 머신) WebGPU 를 쓸 수 없다
      if (device === 'webgpu' && !(await gpuAvailable())) device = 'wasm';
      try {
        await load(device);
      } catch (err) {
        if (device !== 'webgpu') throw err;
        device = 'wasm';
        post({ type: 'notice', text: 'GPU 가속을 사용할 수 없어 CPU 로 실행합니다' });
        await load(device);
      }
      post({ type: 'ready', device });
      return;
    }
    if (m.type === 'frame') {
      let data: Uint8Array;
      try {
        data = await infer(m.rgb, m.width, m.height);
      } catch (err) {
        // GPU 추론 실패 → CPU 로 다시 불러와 한 번 더
        if (current !== 'webgpu') throw err;
        post({ type: 'notice', text: 'GPU 가속에 실패해 CPU 로 계속합니다' });
        await load('wasm');
        data = await infer(m.rgb, m.width, m.height);
      }
      post({ type: 'mask', id: m.id, mask: data }, [data.buffer]);
    }
  } catch (err: any) {
    post({ type: 'error', id: (m as any).id, message: String(err?.message || err) });
  }
};
