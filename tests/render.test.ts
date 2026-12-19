// 실제 FFmpeg 로 프로젝트를 렌더링하는 통합 테스트
import { describe, expect, it, beforeAll } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { addMediaClip, applySilenceRemoval, createProject, makeTextClip, projectDuration } from '../src/core/timeline';
import { detectSilences, DEFAULT_SILENCE } from '../src/core/silence';
import { buildExportPlan } from '../src/core/exportGraph';
import { MediaItem } from '../src/core/types';

const require = createRequire(import.meta.url);
const ff = require('../electron/ffmpeg.cjs');
const TMP = path.join(__dirname, '.tmp');
const SRC = path.join(TMP, 'talk.mp4');
const IMG = path.join(TMP, 'logo.png');

async function mkMedia(file: string, id: string): Promise<MediaItem> {
  const info = await ff.probe(file);
  return { id, path: file, name: id, ...info };
}

beforeAll(async () => {
  fs.mkdirSync(TMP, { recursive: true });
  const { ffmpeg } = ff.paths();
  // 10초 영상: 2~4초, 6~8초 무음
  await ff.run(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=10', '-f', 'lavfi', '-i',
    "sine=f=440:d=10,volume='if(between(t,2,4)+between(t,6,8),0,1)':eval=frame", '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', SRC]);
  await ff.run(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=200x200', '-frames:v', '1', IMG]);
});

describe('render', () => {
  it('probes, detects silence, cuts and exports with overlays, filters and text', async () => {
    const m = await mkMedia(SRC, 'talk');
    expect(m.kind).toBe('video');
    expect(m.duration).toBeCloseTo(10, 0);
    const levels: Float32Array = await ff.audioLevels(SRC);
    expect(levels.length).toBeGreaterThan(990);
    const sil = detectSilences(levels, DEFAULT_SILENCE);
    expect(sil.length).toBe(2);

    let p = createProject(1280, 720, 30);
    const img = await mkMedia(IMG, 'logo');
    expect(img.kind).toBe('image');
    p = { ...p, media: [m, img] };
    const r = addMediaClip(p, m);
    p = applySilenceRemoval(r.project, r.clip!.id, sil);
    const dur = projectDuration(p);
    expect(dur).toBeGreaterThan(6);
    expect(dur).toBeLessThan(7);
    // 오버레이 이미지 (회전, 반투명, 필터, 페이드)
    const ov = addMediaClip(p, img, p.tracks[2].id, 1);
    p = ov.project;
    p = { ...p, clips: p.clips.map((c) => c.id === ov.clip!.id ? { ...c, duration: 2, fadeIn: 0.3, transform: { ...c.transform, scale: 0.3, rotation: 15, opacity: 0.8, x: 300, y: -150 }, filters: { ...c.filters, grayscale: 1, blur: 2 } } : c) };
    // 메인 클립 필터
    p = { ...p, clips: p.clips.map((c, i) => i === 0 ? { ...c, filters: { ...c.filters, brightness: 1.1, saturation: 1.3, vignette: 0.4 }, speed: 1 } : c) };
    const text = makeTextClip(p.tracks[0].id, 0.5, 2, '테스트', false, p);
    p = { ...p, clips: [...p.clips, text] };

    // 텍스트 PNG (렌더러 대신 ffmpeg 로 생성)
    const { ffmpeg } = ff.paths();
    const txt = path.join(TMP, 'txt.png');
    const blank = path.join(TMP, 'blank.png');
    await ff.run(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black@0.0:s=1280x720,format=rgba,drawbox=x=500:y=600:w=280:h=60:color=white@1:t=fill:replace=1', '-frames:v', '1', txt]);
    await ff.run(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black@0.0:s=1280x720,format=rgba', '-frames:v', '1', blank]);
    const asset = { trackId: p.tracks[0].id, frames: [{ file: 'blank.png', duration: 0.5 }, { file: 'txt.png', duration: 2 }, { file: 'blank.png', duration: dur - 2.5 }] };

    const out = path.join(TMP, 'out.mp4');
    const plan = buildExportPlan(p, { width: 1280, height: 720, fps: 30, quality: 'low', encoder: 'libx264', format: 'mp4', output: out }, [asset]);
    plan.files.push({ name: 'txt.png', base64: fs.readFileSync(txt).toString('base64') }, { name: 'blank.png', base64: fs.readFileSync(blank).toString('base64') });
    const progress: number[] = [];
    await ff.runExport(plan, path.join(TMP, 'job'), (v: number) => progress.push(v));
    expect(progress[progress.length - 1]).toBe(1);
    const o = await ff.probe(out);
    expect(o.width).toBe(1280);
    expect(o.hasAudio).toBe(true);
    expect(Math.abs(o.duration - dur)).toBeLessThan(0.15);
    // 출력에는 긴 무음이 없어야 한다
    const outLevels = await ff.audioLevels(out);
    expect(detectSilences(outLevels, { ...DEFAULT_SILENCE, padding: 0 }).length).toBe(0);
    // 텍스트 레이어: 0.5~2.5초에만 흰 박스
    const px = async (t: number) => (await ff.run(ffmpeg, ['-v', 'error', '-ss', String(t), '-i', out, '-frames:v', '1', '-vf', 'crop=280:60:500:600,scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'])).stdout[0];
    expect(await px(1.5)).toBeGreaterThan(240);
    expect(await px(3.2)).toBeLessThan(200);
    // 프레임 확인: 1.5초 지점 썸네일 추출
    fs.writeFileSync(path.join(TMP, 'frame.jpg'), Buffer.from((await ff.thumbnail(out, 1.5, 360)).split(',')[1], 'base64'));

    // 오디오 전용 PCM (AI 자막용)
    const pcmPlan = buildExportPlan(p, { width: 1280, height: 720, fps: 30, quality: 'low', encoder: 'libx264', format: 'pcm', output: '' });
    await ff.runExport(pcmPlan, path.join(TMP, 'pcm'), () => {});
    const size = fs.statSync(path.join(TMP, 'pcm', 'audio.f32')).size;
    expect(Math.abs(size / 4 / 16000 - dur)).toBeLessThan(0.1);
  });
});

describe('keyframe render', () => {
  it('animates position, scale, rotation and opacity in export', async () => {
    const img = await mkMedia(IMG, 'logo');
    let p = createProject(1280, 720, 30);
    p = { ...p, media: [img] };
    const r = addMediaClip(p, img);
    const tf = (x: number, scale: number, rotation: number, opacity: number) => ({ x, y: 0, scale, rotation, opacity });
    p = {
      ...r.project,
      clips: r.project.clips.map((c) => ({
        ...c,
        duration: 2,
        keyframes: [
          { id: 'a', t: 0, transform: tf(-400, 0.2, 0, 1), easing: 'linear' as const },
          { id: 'b', t: 2, transform: tf(400, 0.3, 90, 0.4), easing: 'linear' as const },
        ],
      })),
    };
    const out = path.join(TMP, 'kf.mp4');
    const plan = buildExportPlan(p, { width: 1280, height: 720, fps: 30, quality: 'high', encoder: 'libx264', format: 'mp4', output: out });
    await ff.runExport(plan, path.join(TMP, 'kfjob'), () => {});
    const { ffmpeg } = ff.paths();
    const px = async (t: number, x: number, y: number) =>
      [...(await ff.run(ffmpeg, ['-v', 'error', '-ss', String(t), '-i', out, '-frames:v', '1', '-vf', `format=rgb24,crop=1:1:${x}:${y}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'])).stdout];
    // t=0: 중심 (240,360), 크기 144px
    expect((await px(0, 240, 360))[0]).toBeGreaterThan(200);
    expect((await px(0, 640, 360))[0]).toBeLessThan(40);
    // t=1: 중심 (640,360), 불투명도 0.7
    const mid = await px(1, 640, 360);
    expect(mid[0]).toBeGreaterThan(140);
    expect(mid[0]).toBeLessThan(215);
    expect((await px(1, 240, 360))[0]).toBeLessThan(40);
    // t=1: 45도 회전 → 꼭짓점 방향(대각선) 바깥은 비어 있고, 위쪽(회전된 꼭짓점)은 채워짐
    // 크기 0.25 → 한 변 180px, 45도 회전 시 위 꼭짓점까지 약 127px
    expect((await px(1, 640, 360 - 110))[0]).toBeGreaterThan(100);
    expect((await px(1, 640 + 85, 360 - 85))[0]).toBeLessThan(40);
  });
});

describe('transition render', () => {
  it('matches the preview weight model for xfade transitions (incl. held last frame)', async () => {
    const { ffmpeg } = ff.paths();
    const RED = path.join(TMP, 'red.mp4');
    const BLUE = path.join(TMP, 'blue.mp4');
    await ff.run(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0xff0000:s=640x360:r=30:d=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', RED]);
    await ff.run(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x0000ff:s=640x360:r=30:d=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', BLUE]);
    const red = await mkMedia(RED, 'red');
    const blue = await mkMedia(BLUE, 'blue');
    const W = 640;
    const H = 360;
    for (const type of ['fade', 'fadeblack', 'wipeleft', 'slideup', 'circleopen', 'radial'] as const) {
      let p = createProject(W, H, 30);
      p = { ...p, media: [red, blue] };
      const a = addMediaClip(p, red);
      const b = addMediaClip(a.project, blue);
      p = b.project;
      p = { ...p, clips: p.clips.map((c) => (c.id === b.clip!.id ? { ...c, duration: 2, transition: { type, duration: 1 } } : c)) };
      expect(projectDuration(p)).toBeCloseTo(4, 3);
      const out = path.join(TMP, `tr_${type}.mp4`);
      const plan = buildExportPlan(p, { width: W, height: H, fps: 30, quality: 'high', encoder: 'libx264', format: 'mp4', output: out });
      expect(plan.args.join(' ')).toContain('graph.txt');
      await ff.runExport(plan, path.join(TMP, `trjob_${type}`), () => {});
      const o = await ff.probe(out);
      expect(Math.abs(o.duration - 4)).toBeLessThan(0.1);
      // 프레임 단위로 추출해 수식과 비교 (출력 프레임 n → 진행률 p = (n - 60) / 30)
      const frame = async (n: number) =>
        (await ff.run(ffmpeg, ['-v', 'error', '-i', out, '-vf', `select=eq(n\\,${n}),format=rgb24`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'])).stdout as Buffer;
      const at = (buf: Buffer, x: number, y: number) => [buf[(y * W + x) * 3], buf[(y * W + x) * 3 + 2]];
      const f0 = await frame(45);
      expect(at(f0, 320, 180)[0]).toBeGreaterThan(220); // 전환 전: 빨강
      const f2 = await frame(105);
      expect(at(f2, 320, 180)[1]).toBeGreaterThan(220); // 전환 후: 파랑
      const n = 75;
      const pr = (n - 60) / 30;
      const f1 = await frame(n);
      const pts: Array<[number, number]> = [[40, 40], [600, 40], [320, 180], [100, 300], [540, 320], [320, 20], [320, 340]];
      for (const [x, y] of pts) {
        const [rr, bb] = at(f1, x, y);
        if (type === 'slideup') {
          // A 는 위로 p*H 만큼 밀려나고 B 가 아래에서 들어온다
          const expectA = y < H * (1 - pr) ? 1 : 0;
          if (Math.abs(y - H * (1 - pr)) < 12) continue;
          expect(Math.abs(rr / 255 - expectA)).toBeLessThan(0.15);
          continue;
        }
        const { weightA, fadeColorWeights } = await import('../src/core/transitions');
        const wA = weightA(type, pr, x, y, W, H);
        const wB = type === 'fadeblack' ? fadeColorWeights(pr)[2] : 1 - wA;
        if (type === 'wipeleft' && Math.abs(x - W * (1 - pr)) < 12) continue;
        if (type === 'radial' && x === W / 2 && y === H / 2) continue; // 중심은 각도가 정의되지 않음
        expect(Math.abs(rr / 255 - wA), `${type} R @${x},${y}`).toBeLessThan(0.13);
        expect(Math.abs(bb / 255 - wB), `${type} B @${x},${y}`).toBeLessThan(0.13);
      }
    }
  });
});

describe('noise removal render', () => {
  it('reduces background noise with afftdn and RNNoise', async () => {
    const { ffmpeg } = ff.paths();
    const NOISY = path.join(TMP, 'noisy.wav');
    // 0~1초 목소리 대신 사인파 + 전 구간 백색 잡음
    await ff.run(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', "sine=f=300:d=3,volume='if(lt(t,1),0.5,0)':eval=frame", '-f', 'lavfi', '-i', 'anoisesrc=d=3:a=0.03:r=48000:c=white',
      '-filter_complex', '[0][1]amix=normalize=0', '-ar', '48000', '-ac', '2', NOISY]);
    const m = await mkMedia(NOISY, 'noisy');
    const noiseDb = async (file: string) => {
      const lv: Float32Array = await ff.audioLevels(file);
      const seg = Array.from(lv.slice(180, 280));
      return seg.reduce((a, b) => a + b, 0) / seg.length;
    };
    const base = await noiseDb(NOISY);
    for (const denoise of ['medium', 'ai'] as const) {
      let p = createProject(640, 360, 30);
      p = { ...p, media: [m] };
      const r = addMediaClip(p, m);
      p = { ...r.project, clips: r.project.clips.map((c) => ({ ...c, audioFx: { denoise, voice: denoise === 'ai' } })) };
      const out = path.join(TMP, `dn_${denoise}.wav`);
      const plan = buildExportPlan(p, { width: 640, height: 360, fps: 30, quality: 'low', encoder: 'libx264', format: 'wav', output: out });
      expect(!!plan.rnnoise).toBe(denoise === 'ai');
      await ff.runExport(plan, path.join(TMP, `dnjob_${denoise}`), () => {});
      const after = await noiseDb(out);
      expect(after, denoise).toBeLessThan(base - 10);
      // 신호 구간은 남아 있어야 한다 (RNNoise 는 말소리만 남기므로 사인파는 제외)
      if (denoise !== 'ai') {
        const lv: Float32Array = await ff.audioLevels(out);
        const sig = Array.from(lv.slice(20, 80)).reduce((a, b) => a + b, 0) / 60;
        const sig0 = Array.from((await ff.audioLevels(NOISY)).slice(20, 80) as Float32Array).reduce((a: number, b: number) => a + b, 0) / 60;
        expect(Math.abs(sig - sig0), denoise).toBeLessThan(1.5);
      }
    }
  });
});

describe('background removal render', () => {
  it('builds a matte through the matte pipeline and applies it with alphamerge', async () => {
    const m0 = await mkMedia(SRC, 'talk');
    const s = ff.matteStart(SRC, m0, path.join(TMP, 'mattes_' + Date.now()));
    expect(s.id).toBeGreaterThan(0);
    let n = 0;
    for (;;) {
      const fr: Buffer | null = await ff.matteNext(s.id);
      if (!fr) break;
      expect(fr.length).toBe(s.width * s.height * 3);
      // 가짜 AI 결과: 왼쪽 절반만 사람(흰색)
      const mask = new Uint8Array(s.width * s.height);
      for (let y = 0; y < s.height; y++) mask.fill(255, y * s.width, y * s.width + s.width / 2);
      await ff.matteWrite(s.id, mask);
      n++;
    }
    expect(Math.abs(n - s.frames)).toBeLessThan(3);
    const mattePath: string = await ff.matteFinish(s.id);
    expect(fs.existsSync(mattePath)).toBe(true);

    const m = { ...m0, mattePath };
    let p = createProject(640, 360, 30);
    p = { ...p, background: '#0000ff', media: [m] };
    const r = addMediaClip(p, m);
    p = { ...r.project, clips: r.project.clips.map((c) => ({ ...c, removeBg: true, in: 4, duration: 2 })) };
    const out = path.join(TMP, 'matte_out.mp4');
    const plan = buildExportPlan(p, { width: 640, height: 360, fps: 30, quality: 'high', encoder: 'libx264', format: 'mp4', output: out });
    await ff.runExport(plan, path.join(TMP, 'mattejob'), () => {});
    const { ffmpeg } = ff.paths();
    const px = async (t: number, x: number, y: number) =>
      [...(await ff.run(ffmpeg, ['-v', 'error', '-ss', String(t), '-i', out, '-frames:v', '1', '-vf', `format=rgb24,crop=1:1:${x}:${y}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'])).stdout];
    // 오른쪽 절반은 배경(파랑), 왼쪽은 원본 영상
    for (const t of [0.5, 1.5]) {
      const right = await px(t, 560, 180);
      expect(right[2]).toBeGreaterThan(230);
      expect(right[0]).toBeLessThan(25);
      expect(right[1]).toBeLessThan(25);
    }
  });
});
