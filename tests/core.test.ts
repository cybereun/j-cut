import { describe, expect, it } from 'vitest';
import {
  addMediaClip, applySilenceRemoval, createProject, deleteClip, findFreeStart, moveClip, projectDuration,
  setClipSpeed, splitClip, trimClip, clipEnd, detachAudio,
} from '../src/core/timeline';
import { detectSilences, suggestThreshold, DEFAULT_SILENCE } from '../src/core/silence';
import { parseSrt, toSrt, splitLongCues, formatSrtTime } from '../src/core/srt';
import { colorMatrix, ffmpegFilters, svgFilterPrimitives } from '../src/core/effects';
import { DEFAULT_FILTERS, MediaItem } from '../src/core/types';
import { buildExportPlan } from '../src/core/exportGraph';
import { textFrameTimes } from '../src/core/textRender';
import { makeTextClip } from '../src/core/timeline';

const media = (id: string, duration = 10, kind: MediaItem['kind'] = 'video'): MediaItem => ({
  id, path: `/m/${id}.mp4`, name: id, kind, duration, width: 1920, height: 1080, fps: 30,
  hasVideo: kind !== 'audio', hasAudio: kind !== 'image',
});

function base() {
  let p = createProject();
  const m = media('a', 10);
  p = { ...p, media: [m] };
  const r = addMediaClip(p, m);
  return { p: r.project, clip: r.clip!, m };
}

describe('timeline', () => {
  it('appends clips back to back on main track', () => {
    let { p, m } = base();
    p = addMediaClip(p, m).project;
    expect(p.clips.length).toBe(2);
    expect(p.clips[1].start).toBeCloseTo(10);
    expect(projectDuration(p)).toBeCloseTo(20);
  });
  it('splits a clip keeping source continuity', () => {
    const { p, clip } = base();
    const q = splitClip(p, clip.id, 4);
    expect(q.clips.length).toBe(2);
    const [a, b] = q.clips;
    expect(a.duration).toBeCloseTo(4);
    expect(b.start).toBeCloseTo(4);
    expect(b.in).toBeCloseTo(4);
    expect(b.duration).toBeCloseTo(6);
  });
  it('ripple deletes', () => {
    let { p, clip } = base();
    p = splitClip(p, clip.id, 4);
    const q = deleteClip(p, p.clips[0].id, true);
    expect(q.clips.length).toBe(1);
    expect(q.clips[0].start).toBeCloseTo(0);
    expect(q.clips[0].in).toBeCloseTo(4);
  });
  it('trims within media bounds and neighbours', () => {
    let { p, clip, m } = base();
    p = addMediaClip(p, m).project;
    let q = trimClip(p, clip.id, 'right', 30);
    expect(clipEnd(q.clips[0])).toBeCloseTo(10); // 다음 클립/원본 길이에 막힘
    q = trimClip(p, clip.id, 'left', 2);
    expect(q.clips[0].start).toBeCloseTo(2);
    expect(q.clips[0].in).toBeCloseTo(2);
    q = trimClip(q, clip.id, 'left', -5);
    expect(q.clips[0].start).toBeCloseTo(0);
    expect(q.clips[0].in).toBeCloseTo(0);
  });
  it('prevents overlap when moving', () => {
    let { p, clip, m } = base();
    p = addMediaClip(p, m).project;
    const second = p.clips[1];
    const q = moveClip(p, second.id, 3);
    const moved = q.clips.find((c) => c.id === second.id)!;
    expect(moved.start).toBeCloseTo(10);
    expect(findFreeStart(p, clip.trackId, 25, 2)).toBeCloseTo(25);
  });
  it('speed changes duration', () => {
    const { p, clip } = base();
    const q = setClipSpeed(p, clip.id, 2);
    expect(q.clips[0].duration).toBeCloseTo(5);
  });
  it('detaches audio to an audio track', () => {
    const { p, clip } = base();
    const q = detachAudio(p, clip.id);
    expect(q.clips.length).toBe(2);
    expect(q.clips[0].volume).toBe(0);
    expect(q.tracks.find((t) => t.id === q.clips[1].trackId)!.kind).toBe('audio');
  });
  it('removes silences and ripples following clips and overlapping text', () => {
    let { p, clip, m } = base();
    p = addMediaClip(p, m).project; // 10..20
    const sub = makeTextClip(p.tracks[1].id, 5, 1, 'hello', true, p);
    p = { ...p, clips: [...p.clips, sub] };
    const q = applySilenceRemoval(p, clip.id, [[2, 4], [8, 10]]);
    const main = q.clips.filter((c) => c.trackId === clip.trackId).sort((a, b) => a.start - b.start);
    expect(main.length).toBe(3);
    expect(main[0]).toMatchObject({ start: 0, in: 0 });
    expect(main[0].duration).toBeCloseTo(2);
    expect(main[1].start).toBeCloseTo(2);
    expect(main[1].in).toBeCloseTo(4);
    expect(main[1].duration).toBeCloseTo(4);
    expect(main[2].start).toBeCloseTo(6); // 4초 제거
    const t = q.clips.find((c) => c.id === sub.id)!;
    expect(t.start).toBeCloseTo(3);
  });
});

describe('silence', () => {
  const lv = (pattern: Array<[number, number]>) => {
    const out: number[] = [];
    for (const [sec, db] of pattern) for (let i = 0; i < Math.round(sec * 100); i++) out.push(db);
    return out;
  };
  it('detects silences with padding', () => {
    const levels = lv([[1, -20], [1, -60], [1, -20], [0.2, -60], [1, -20]]);
    const s = detectSilences(levels, { thresholdDb: -40, minSilence: 0.5, padding: 0.1, minSound: 0.05 });
    expect(s.length).toBe(1);
    // 50ms 평활화로 소리 경계가 20ms 넓어진다
    expect(s[0][0]).toBeCloseTo(1.12);
    expect(s[0][1]).toBeCloseTo(1.88);
  });
  it('treats short blips as silence and keeps edges', () => {
    const levels = lv([[1, -60], [0.03, -10], [1, -60], [1, -20]]);
    const s = detectSilences(levels, { thresholdDb: -40, minSilence: 0.5, padding: 0.1, minSound: 0.1 });
    expect(s.length).toBe(1);
    expect(s[0][0]).toBe(0);
    expect(s[0][1]).toBeCloseTo(1.91);
  });
  it('suggests a threshold between noise and speech', () => {
    const t = suggestThreshold(lv([[5, -55], [5, -18]]));
    expect(t).toBeGreaterThan(-55);
    expect(t).toBeLessThan(-18);
  });
  it('auto threshold keeps quiet syllables when there is little silence', () => {
    // 말소리 대부분(-15 ~ -40dB, 작은 음절 포함), 무음은 6% (방 소음 -62dB)
    const parts: Array<[number, number]> = [];
    for (let i = 0; i < 20; i++) parts.push([0.6, -16], [0.15, -41], [0.4, -24], [0.1, -38]);
    parts.push([1.5, -62]);
    for (let i = 0; i < 4; i++) parts.push([0.6, -18], [0.15, -42]);
    const levels = lv(parts);
    const t = suggestThreshold(levels);
    expect(t).toBeLessThan(-43); // 작은 음절(-42)보다 낮아야 한다
    const s = detectSilences(levels, { ...DEFAULT_SILENCE, thresholdDb: t });
    expect(s.length).toBe(1); // 진짜 무음 1.5초만
    expect(s[0][1] - s[0][0]).toBeGreaterThan(1);
    // 소리가 계속되는 영상 (무음 없음) → 자르지 않는다
    const cont = lv([[10, -20], [3, -30], [5, -22]]);
    expect(detectSilences(cont, { ...DEFAULT_SILENCE, thresholdDb: suggestThreshold(cont) }).length).toBe(0);
    // 완전 무음(디지털 0)이 섞인 경우
    expect(suggestThreshold(lv([[3, -100], [5, -12]]))).toBeLessThanOrEqual(-60);
  });
});

describe('srt', () => {
  it('round trips', () => {
    const src = '1\n00:00:01,000 --> 00:00:02,500\n안녕하세요\n\n2\n00:00:03,000 --> 00:00:04,000\n<i>두 번째</i>\n';
    const cues = parseSrt(src);
    expect(cues).toEqual([{ start: 1, end: 2.5, text: '안녕하세요' }, { start: 3, end: 4, text: '두 번째' }]);
    expect(parseSrt(toSrt(cues))).toEqual(cues);
    expect(formatSrtTime(3725.5)).toBe('01:02:05,500');
  });
  it('splits long cues', () => {
    const out = splitLongCues([{ start: 0, end: 4, text: '가나다라마바사아자차카타파하 가나다라마바사아자차카타파하' }], 15);
    expect(out.length).toBe(2);
    expect(out[1].end).toBe(4);
  });
});

describe('effects', () => {
  it('identity filters produce nothing', () => {
    expect(ffmpegFilters(DEFAULT_FILTERS)).toBe('');
    expect(svgFilterPrimitives(DEFAULT_FILTERS)).toBe('');
  });
  it('grayscale matrix rows equal luma weights', () => {
    const m = colorMatrix({ ...DEFAULT_FILTERS, grayscale: 1 });
    expect(m[0]).toBeCloseTo(0.2126);
    expect(m[3]).toBeCloseTo(0.2126);
    expect(ffmpegFilters({ ...DEFAULT_FILTERS, grayscale: 1, brightness: 1.2 })).toContain('lutrgb');
  });
});

describe('text frames', () => {
  it('bakes animation frames and a single hold frame', () => {
    const c = makeTextClip('t', 0, 3, '타이틀');
    const f = textFrameTimes(c, 20);
    const sum = f.reduce((s, x) => s + x.dur, 0);
    expect(sum).toBeCloseTo(3);
    expect(f.length).toBe(6 + 1 + 6);
  });
});

describe('export graph', () => {
  it('reuses one decoder for many silence cuts', () => {
    let { p, clip } = base();
    p = applySilenceRemoval(p, clip.id, [[1, 2], [3, 4], [5, 6], [7, 8]]);
    const plan = buildExportPlan(p, { width: 1280, height: 720, fps: 30, quality: 'medium', encoder: 'libx264', format: 'mp4', output: 'o.mp4' });
    expect(plan.args.filter((a) => a === '-i').length).toBe(1);
    const g = plan.files[0].content!;
    expect(g).toContain('split=5');
    expect(g).toContain('asplit=5');
    expect(plan.duration).toBeCloseTo(6);
  });
});

import { cleanCues, insertCues, planChunks } from '../src/core/subtitles';
describe('subtitles', () => {
  it('chunks audio at quiet points and skips silence', () => {
    const SR = 16000;
    const pcm = new Float32Array(SR * 70);
    // 0~30초 말소리, 30~40초 무음, 40~70초 말소리 (25초 지점은 조용)
    for (let i = 0; i < pcm.length; i++) {
      const t = i / SR;
      const loud = (t < 30 && Math.abs(t - 25) > 0.4) || t >= 40;
      pcm[i] = loud ? 0.3 * Math.sin(i * 0.05) : 0;
    }
    const ch = planChunks(pcm, SR);
    expect(ch.length).toBeGreaterThanOrEqual(3);
    for (const [a, b] of ch) expect(b - a).toBeLessThanOrEqual(28.01);
    expect(ch.some(([a, b]) => a >= 30 && b <= 40)).toBe(false); // 무음 덩어리 생략
    expect(Math.abs(ch[0][1] - 25)).toBeLessThan(0.5);
  });
  it('cleans and inserts cues as subtitle clips', () => {
    const cues = cleanCues([{ start: 0, end: 1, text: ' 안녕 ' }, { start: 1, end: 2, text: '안녕' }, { start: 2, end: 3, text: '...' }, { start: 3, end: 4, text: '반가워요' }]);
    expect(cues.map((c) => c.text)).toEqual(['안녕', '반가워요']);
    const p = insertCues(createProject(), cues, true);
    const subs = p.clips.filter((c) => c.subtitle);
    expect(subs.length).toBe(2);
    expect(subs[0].duration).toBeCloseTo(2);
  });
});

import { addKeyframe, ffmpegKfExpr, patchTransformAt, transformAt, ease } from '../src/core/keyframes';
import { Keyframe, Project } from '../src/core/types';
describe('keyframes', () => {
  const kf = (t: number, x: number, easing: Keyframe['easing'] = 'linear'): Keyframe => ({ id: 'k' + t, t, easing, transform: { x, y: 0, scale: 1, rotation: 0, opacity: 1 } });
  const withKf = () => {
    const { p, clip } = base();
    return { p: { ...p, clips: [{ ...clip, keyframes: [kf(0, 0), kf(4, 400, 'ease'), kf(8, 0)] }] }, id: clip.id };
  };
  it('interpolates with easing and clamps outside', () => {
    const { p } = withKf();
    const c = p.clips[0];
    expect(transformAt(c, 2).x).toBeCloseTo(200);
    expect(transformAt(c, 6).x).toBeCloseTo(400 - 400 * ease('ease', 0.5));
    expect(transformAt(c, -1).x).toBe(0);
    expect(transformAt(c, 9).x).toBe(0);
  });
  it('editing a value creates or updates a keyframe at the playhead', () => {
    const { p } = withKf();
    let c = patchTransformAt(p.clips[0], 2, { x: 50 });
    expect(c.keyframes!.length).toBe(4);
    expect(transformAt(c, 2).x).toBe(50);
    c = patchTransformAt(c, 2.001, { x: 70 }, 0.02);
    expect(c.keyframes!.length).toBe(4);
    expect(transformAt(c, 2).x).toBe(70);
    const plain = patchTransformAt({ ...c, keyframes: undefined }, 2, { x: 9 });
    expect(plain.transform.x).toBe(9);
    expect(addKeyframe(c, 2, 0.02)).toBe(c);
  });
  it('keeps animation in place after split, trim, speed change and silence cut', () => {
    const { p, id } = withKf();
    const at = (pp: Project, abs: number) => {
      const c = pp.clips.find((x) => abs >= x.start && abs < x.start + x.duration)!;
      return transformAt(c, abs - c.start).x;
    };
    const s = splitClip(p, id, 3);
    for (const t of [1, 3.5, 5, 7]) expect(at(s, t)).toBeCloseTo(at(p, t));
    const tr = trimClip(p, id, 'left', 1.5);
    expect(at(tr, 2)).toBeCloseTo(at(p, 2));
    const sp = setClipSpeed(p, id, 2);
    expect(at(sp, 1)).toBeCloseTo(at(p, 2));
    const sil = applySilenceRemoval(p, id, [[1, 2]]);
    expect(at(sil, 1.5)).toBeCloseTo(at(p, 2.5));
  });
  it('ffmpeg expression matches the preview math', () => {
    const kfs = [kf(0.5, -100, 'easeIn'), kf(2, 300, 'easeOut'), kf(3, 0, 'ease'), kf(4, 50, 'hold'), kf(5, -20)];
    const e = ffmpegKfExpr(kfs, 'x', 'T');
    const js = e.replace(/if\(/g, 'IF(').replace(/lt\(/g, 'LT(');
    const fn = new Function('T', 'IF', 'LT', `return ${js};`);
    const IF = (a: any, b: number, c: number) => (a ? b : c);
    const LT = (a: number, b: number) => a < b;
    const c = { ...base().clip, keyframes: kfs };
    for (let t = 0; t <= 6; t += 0.13) expect(fn(t, IF, LT)).toBeCloseTo(transformAt(c, t).x, 6);
  });
});

describe('transitions', () => {
  it('stores on the incoming clip, survives silence cut on first piece, dropped by split', async () => {
    const { prevAdjacent, nearestCut, setTransition, transitionDuration } = await import('../src/core/transitions');
    let { p, m } = base();
    const r2 = addMediaClip(p, m);
    p = r2.project;
    const b = r2.clip!;
    const a = p.clips.find((c) => c.id !== b.id)!;
    expect(prevAdjacent(p, b)?.id).toBe(a.id);
    expect(prevAdjacent(p, a)).toBeNull();
    expect(nearestCut(p, [b.trackId], 9.5)?.id).toBe(b.id);
    p = { ...p, clips: p.clips.map((c) => (c.id === b.id ? setTransition(c, { type: 'wipeleft', duration: 99 }) : c)) };
    const bb = p.clips.find((c) => c.id === b.id)!;
    expect(bb.transition).toEqual({ type: 'wipeleft', duration: 10 }); // 클립 길이로 제한
    expect(transitionDuration(bb)).toBe(10);
    expect(projectDuration(p)).toBe(20); // 길이 불변
    const sp = splitClip(p, b.id, 15);
    const right = sp.clips.find((c) => c.start === 15)!;
    expect(right.transition).toBeUndefined();
    expect(sp.clips.find((c) => c.id === b.id)!.transition?.type).toBe('wipeleft');
    const cut = applySilenceRemoval(p, b.id, [[2, 3], [6, 7]]);
    const pieces = cut.clips.filter((c) => c.trackId === b.trackId && c.start >= 10 - 1e-9).sort((x, y) => x.start - y.start);
    expect(pieces.length).toBe(3);
    expect(pieces[0].transition?.type).toBe('wipeleft');
    expect(pieces[1].transition).toBeUndefined();
    expect(setTransition(pieces[0], null).transition).toBeUndefined();
  });

  it('weight model: fade, wipes, circle and fadeblack endpoints', async () => {
    const { weightA, fadeColorWeights } = await import('../src/core/transitions');
    expect(weightA('fade', 0.25, 0, 0, 100, 100)).toBeCloseTo(0.75);
    expect(weightA('wipeleft', 0.3, 10, 50, 100, 100)).toBe(1);
    expect(weightA('wipeleft', 0.3, 90, 50, 100, 100)).toBe(0);
    expect(weightA('wiperight', 0.3, 10, 50, 100, 100)).toBe(0);
    expect(weightA('circleopen', 0, 50, 50, 100, 100)).toBe(1);
    expect(weightA('circleopen', 1, 0, 0, 100, 100)).toBe(0);
    expect(weightA('circleclose', 0.02, 0, 0, 100, 100)).toBeGreaterThan(0.9);
    for (const p of [0, 0.3, 0.5, 0.9, 1]) {
      const w = fadeColorWeights(p);
      expect(w[0] + w[1] + w[2]).toBeCloseTo(1, 5);
    }
    expect(fadeColorWeights(0.5)[1]).toBeGreaterThan(0.6); // 가운데는 대부분 검정 (xfade 와 동일)
  });

  it('export graph uses xfade with a tail from the previous clip', () => {
    let { p, m } = base();
    const r2 = addMediaClip(p, m);
    p = { ...r2.project, clips: r2.project.clips.map((c) => (c.id === r2.clip!.id ? { ...c, transition: { type: 'circleopen' as const, duration: 0.5 } } : c)) };
    const plan = buildExportPlan(p, { width: 1280, height: 720, fps: 30, quality: 'low', encoder: 'libx264', format: 'mp4', output: 'o.mp4' });
    const g = plan.files[0].content!;
    expect(g).toContain('xfade=transition=circleopen:duration=0.5:offset=0');
    expect(g).toContain('tpad=stop_mode=clone');
    // 꼬리 입력: 앞 클립 끝(10초) 근처로 탐색
    expect(plan.args.join(' ')).toMatch(/-ss 8 -i \/m\/a\.mp4/);
  });
});

describe('audio fx & background removal plan', () => {
  it('adds denoise filters and marks RNNoise plans', async () => {
    const { audioFxFilters, audioFxKey } = await import('../src/core/audioFx');
    expect(audioFxFilters(undefined)).toEqual([]);
    expect(audioFxFilters({ denoise: 'off', voice: false })).toEqual([]);
    expect(audioFxFilters({ denoise: 'medium', voice: false })[0]).toMatch(/^afftdn/);
    expect(audioFxFilters({ denoise: 'ai', voice: true })).toContain('arnndn=m=sh.rnnn');
    expect(audioFxKey({ denoise: 'ai', voice: true })).toBe('ai+v');
    let { p, clip } = base();
    p = { ...p, clips: p.clips.map((c) => (c.id === clip.id ? { ...c, audioFx: { denoise: 'ai' as const, voice: false } } : c)) };
    const plan = buildExportPlan(p, { width: 1280, height: 720, fps: 30, quality: 'low', encoder: 'libx264', format: 'mp4', output: 'o.mp4' });
    expect(plan.rnnoise).toBe(true);
    expect(plan.files[0].content).toContain('arnndn=m=sh.rnnn');
    const plain = buildExportPlan(base().p, { width: 1280, height: 720, fps: 30, quality: 'low', encoder: 'libx264', format: 'mp4', output: 'o.mp4' });
    expect(plain.rnnoise).toBeUndefined();
  });

  it('merges the matte as alpha only when removeBg is on', () => {
    let { p, clip, m } = base();
    p = { ...p, media: [{ ...m, mattePath: '/mattes/a.mp4' }] };
    const off = buildExportPlan(p, { width: 1280, height: 720, fps: 30, quality: 'low', encoder: 'libx264', format: 'mp4', output: 'o.mp4' });
    expect(off.files[0].content).not.toContain('alphamerge');
    p = { ...p, clips: p.clips.map((c) => (c.id === clip.id ? { ...c, removeBg: true } : c)) };
    const on = buildExportPlan(p, { width: 1280, height: 720, fps: 30, quality: 'low', encoder: 'libx264', format: 'mp4', output: 'o.mp4' });
    expect(on.files[0].content).toContain('alphamerge');
    expect(on.args).toContain('/mattes/a.mp4');
  });
});

describe('cut tools', () => {
  it('removeRange cuts across tracks and ripples', async () => {
    const { removeRange, deleteSideAt } = await import('../src/core/timeline');
    let { p, m, clip } = base();
    const text = makeTextClip(p.tracks[0].id, 1, 6, 'T', false, p);
    p = { ...p, clips: [...p.clips, text] };
    const r = removeRange(p, 3, 5);
    expect(projectDuration(r)).toBeCloseTo(8);
    const vids = r.clips.filter((c) => c.trackId === clip.trackId).sort((a, b) => a.start - b.start);
    expect(vids.length).toBe(2);
    expect(vids[0].duration).toBeCloseTo(3);
    expect(vids[1].start).toBeCloseTo(3);
    expect(vids[1].in).toBeCloseTo(5);
    expect(vids[1].duration).toBeCloseTo(5);
    const texts = r.clips.filter((c) => c.type === 'text').sort((a, b) => a.start - b.start);
    expect(texts.map((t) => [t.start, t.duration])).toEqual([[1, 2], [3, 2]]);
    // 잠긴 트랙은 그대로
    const locked = { ...p, tracks: p.tracks.map((t) => (t.id === p.tracks[0].id ? { ...t, locked: true } : t)) };
    expect(removeRange(locked, 3, 5).clips.filter((c) => c.type === 'text').length).toBe(1);
    // 왼쪽/오른쪽 삭제
    const left = deleteSideAt(p, clip.id, 4, 'left');
    const lc = left.clips.find((c) => c.trackId === clip.trackId)!;
    expect([lc.start, lc.in, lc.duration]).toEqual([0, 4, 6]);
    expect(left.clips.find((c) => c.type === 'text')!.start).toBe(1); // 다른 트랙은 그대로
    const right = deleteSideAt(p, clip.id, 4, 'right');
    expect(right.clips.find((c) => c.trackId === clip.trackId)!.duration).toBeCloseTo(4);
    void m;
  });
});
