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
