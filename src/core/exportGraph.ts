// 타임라인 → FFmpeg 명령/필터 그래프 변환
//
// 구조:
//   트랙마다 [클립 세그먼트 | 빈 구간] 을 concat 해서 트랙 스트림 1개로 만든다.
//   (무음 컷으로 클립이 수백 개여도 디코더는 소스당 하나 — split 으로 분기)
//   비디오 트랙들은 아래→위 순서로 배경 위에 overlay.
//   텍스트 트랙은 렌더러가 만든 PNG 들을 concat demuxer 로 읽어 overlay.
//   오디오는 트랙별 concat 후 amix.
import { ffmpegFilters } from './effects';
import { Clip, MediaItem, Project, Track } from './types';
import { clipEnd, getMedia, projectDuration } from './timeline';
import { animates, escapeExpr, ffmpegKfExpr, hasKeyframes } from './keyframes';
import { prevAdjacent, transitionDuration } from './transitions';
import { audioFxFilters, usesRnnoise } from './audioFx';

export type ExportFormat = 'mp4' | 'mp3' | 'wav' | 'pcm';
export type Quality = 'high' | 'medium' | 'low';

export interface ExportOptions {
  width: number;
  height: number;
  fps: number;
  quality: Quality;
  encoder: string; // libx264 | h264_nvenc | h264_qsv | h264_amf | hevc_nvenc | libx265
  format: ExportFormat;
  output: string; // 출력 경로 (pcm 은 무시)
  audioBitrate?: number; // kbps
}

/** 텍스트 트랙 이미지 시퀀스: 렌더러가 PNG 를 만들어 전달 */
export interface TextTrackAsset {
  trackId: string;
  /** 시간 순서대로, 빈 구간은 blank 이미지 */
  frames: Array<{ file: string; duration: number }>;
}

export interface ExportFile {
  name: string;
  content?: string;
  base64?: string;
  bytes?: Uint8Array;
}

export interface ExportPlan {
  args: string[];
  files: ExportFile[];
  duration: number;
  /** arnndn 사용: FFmpeg 를 RNNoise 모델 폴더에서(cwd) 실행해야 한다 */
  rnnoise?: boolean;
}

const r = (v: number, d = 6) => Number(v.toFixed(d));
const AR = 48000;

function atempoChain(speed: number): string[] {
  const out: string[] = [];
  let s = speed;
  while (s > 2.0 + 1e-9) {
    out.push('atempo=2');
    s /= 2;
  }
  while (s < 0.5 - 1e-9) {
    out.push('atempo=0.5');
    s /= 0.5;
  }
  if (Math.abs(s - 1) > 1e-6) out.push(`atempo=${r(s)}`);
  return out;
}

function encoderArgs(enc: string, q: Quality): string[] {
  const pick = (h: number, m: number, l: number) => String(q === 'high' ? h : q === 'medium' ? m : l);
  switch (enc) {
    case 'h264_nvenc':
      return ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', pick(19, 23, 28), '-b:v', '0', '-profile:v', 'high'];
    case 'hevc_nvenc':
      return ['-c:v', 'hevc_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', pick(21, 25, 30), '-b:v', '0', '-tag:v', 'hvc1'];
    case 'h264_qsv':
      return ['-c:v', 'h264_qsv', '-preset', 'medium', '-global_quality', pick(20, 24, 29)];
    case 'h264_amf':
      return ['-c:v', 'h264_amf', '-quality', 'quality', '-rc', 'cqp', '-qp_i', pick(18, 22, 27), '-qp_p', pick(20, 24, 29)];
    case 'libx265':
      return ['-c:v', 'libx265', '-preset', 'medium', '-crf', pick(22, 26, 30), '-tag:v', 'hvc1'];
    default:
      return ['-c:v', 'libx264', '-preset', q === 'low' ? 'veryfast' : 'medium', '-crf', pick(18, 22, 27), '-profile:v', 'high'];
  }
}

interface Instance {
  index: number;
  media: MediaItem;
  seek: number; // 입력 -ss
  lastEnd: number;
  vOut: string[];
  aOut: string[];
}

/** 클립의 오디오가 출력에 포함되는가 */
function clipHasAudio(p: Project, c: Clip, t: Track): boolean {
  if (c.type !== 'media' || t.muted || c.volume <= 0.0001) return false;
  const m = getMedia(p, c.mediaId);
  return !!m && m.hasAudio && m.kind !== 'image';
}
/** 사진의 매트는 1프레임 영상 → 반복 입력 */
function matteImageInput(path: string, dur: number): string[] {
  return ['-stream_loop', '-1', '-t', String(r(dur + 1, 3)), '-i', path];
}
function useMatte(c: Clip, m: MediaItem): boolean {
  return !!c.removeBg && !!m.mattePath && m.kind !== 'audio';
}
function clipHasVideo(p: Project, c: Clip, t: Track): boolean {
  if (c.type !== 'media' || t.hidden || t.kind !== 'video') return false;
  const m = getMedia(p, c.mediaId);
  return !!m && m.kind !== 'audio' && c.transform.opacity > 0.001;
}

/** 화면에 맞춘 크기와 위치 계산 (프리뷰와 동일한 수식) */
export function layoutClip(m: MediaItem, c: Clip, W: number, H: number) {
  const fit = Math.min(W / m.width, H / m.height);
  const w = Math.max(2, Math.round((m.width * fit * c.transform.scale) / 2) * 2);
  const h = Math.max(2, Math.round((m.height * fit * c.transform.scale) / 2) * 2);
  const a = (c.transform.rotation * Math.PI) / 180;
  const rw = Math.abs(w * Math.cos(a)) + Math.abs(h * Math.sin(a));
  const rh = Math.abs(w * Math.sin(a)) + Math.abs(h * Math.cos(a));
  const x = Math.round((W - rw) / 2 + c.transform.x);
  const y = Math.round((H - rh) / 2 + c.transform.y);
  return { w, h, x, y, rw, rh };
}

export function buildExportPlan(p: Project, opt: ExportOptions, textAssets: TextTrackAsset[] = []): ExportPlan {
  const W = opt.width;
  const H = opt.height;
  const FPS = opt.fps;
  const total = projectDuration(p);
  if (total <= 0) throw new Error('타임라인이 비어 있습니다');
  const audioOnly = opt.format !== 'mp4';
  // 프로젝트 좌표 → 출력 좌표 배율 (출력 해상도가 프로젝트와 다를 때)
  const k = Math.min(W / p.width, H / p.height);

  const inputs: string[] = [];
  let inputCount = 0;
  const graph: string[] = [];
  let label = 0;
  const L = (pfx: string) => `${pfx}${label++}`;
  const instances: Instance[] = [];
  const textLists: ExportFile[] = [];

  const newInput = (args: string[]) => {
    inputs.push(...args);
    return inputCount++;
  };

  // 트랙: 배열 앞쪽이 화면상 위쪽. 합성은 아래→위.
  const tracksBottomUp = [...p.tracks].reverse();

  // ── 인스턴스 할당 (트랙별·미디어별, 원본 시간이 단조 증가하는 동안 재사용)
  const instFor = new Map<string, Instance>(); // clipId → instance
  const matteFor = new Map<string, Instance>(); // clipId → 매트 영상 instance
  const seekFor = (srcT: number) => (srcT > 3 ? Math.floor(srcT - 1) : 0);
  for (const t of tracksBottomUp) {
    const clips = p.clips.filter((c) => c.trackId === t.id && c.type === 'media').sort((a, b) => a.start - b.start);
    const own: Instance[] = [];
    const ownMatte: Instance[] = [];
    for (const c of clips) {
      const m = getMedia(p, c.mediaId);
      if (!m) continue;
      const wantV = !audioOnly && clipHasVideo(p, c, t);
      const wantA = clipHasAudio(p, c, t);
      if (!wantV && !wantA) continue;
      if (wantV && useMatte(c, m)) {
        let mi = m.kind === 'image' ? undefined : ownMatte.find((i) => i.media.id === m.id && i.lastEnd <= c.in + 1e-3);
        if (!mi) {
          const seek = m.kind === 'image' ? 0 : seekFor(c.in);
          const idx = newInput(m.kind === 'image' ? matteImageInput(m.mattePath!, c.duration) : [...(seek > 0 ? ['-ss', String(seek)] : []), '-i', m.mattePath!]);
          mi = { index: idx, media: m, seek, lastEnd: 0, vOut: [], aOut: [] };
          ownMatte.push(mi);
          instances.push(mi);
        }
        mi.lastEnd = m.kind === 'image' ? Infinity : c.in + c.duration * c.speed;
        matteFor.set(c.id, mi);
      }
      if (m.kind === 'image') {
        const idx = newInput(['-loop', '1', '-framerate', String(FPS), '-t', String(r(c.duration + 1, 3)), '-i', m.path]);
        const inst: Instance = { index: idx, media: m, seek: 0, lastEnd: 0, vOut: [], aOut: [] };
        instances.push(inst);
        instFor.set(c.id, inst);
        continue;
      }
      let inst = own.find((i) => i.media.id === m.id && i.lastEnd <= c.in + 1e-3);
      if (!inst) {
        const seek = seekFor(c.in);
        const idx = newInput([...(seek > 0 ? ['-ss', String(seek)] : []), '-i', m.path]);
        inst = { index: idx, media: m, seek, lastEnd: 0, vOut: [], aOut: [] };
        own.push(inst);
        instances.push(inst);
      }
      inst.lastEnd = c.in + c.duration * c.speed;
      instFor.set(c.id, inst);
    }
  }

  const take = (inst: Instance, kind: 'v' | 'a') => {
    const l = L(kind === 'v' ? 'sv' : 'sa');
    (kind === 'v' ? inst.vOut : inst.aOut).push(l);
    return l;
  };

  /**
   * 클립 하나를 캔버스 크기(W×H, 투명 배경)의 세그먼트로 만든다.
   * tail=true 는 장면 전환용 꼬리: 끝점 너머를 재생하고, 원본이 모자라면 마지막 프레임을 유지, 페이드는 적용하지 않는다.
   */
  function clipSegment(
    c: Clip,
    m: MediaItem,
    o: { src: string; trimStart: number; dur: number; tOff: number; tail: boolean; matte: { src: string; trimStart: number } | null },
  ): string {
    const kf = hasKeyframes(c);
    const lay = layoutClip(m, { ...c, transform: { ...c.transform, x: c.transform.x * k, y: c.transform.y * k } }, W, H);
    const time = (trimStart: number) => {
      const ch: string[] = [];
      if (m.kind === 'image') ch.push(`trim=duration=${r(o.dur)}`, 'setpts=PTS-STARTPTS', `fps=${FPS}`);
      else {
        ch.push(`trim=start=${r(trimStart)}:end=${r(trimStart + o.dur * c.speed)}`, `setpts=(PTS-STARTPTS)/${r(c.speed)}`, `fps=${FPS}`);
        if (o.tail) ch.push(`tpad=stop_mode=clone:stop_duration=${r(o.dur)}`, `trim=duration=${r(o.dur)}`);
      }
      return ch;
    };
    const sw = kf ? W : lay.w;
    const sh = kf ? H : lay.h;
    let cur = L('c');
    segGraph.push(`[${o.src}]${[...time(o.trimStart), `scale=${sw}:${sh}:flags=bicubic`, 'setsar=1', 'format=rgba'].join(',')}[${cur}]`);
    if (o.matte) {
      // AI 배경 제거: 매트 영상(흰색=사람)을 같은 시간·크기로 맞춰 알파로 사용
      const mt = L('mt');
      const mo = L('mo');
      segGraph.push(`[${o.matte.src}]${[...time(o.matte.trimStart), `scale=${sw}:${sh}:flags=bicubic`, 'setsar=1', 'format=gray'].join(',')}[${mt}]`);
      segGraph.push(`[${cur}][${mt}]alphamerge[${mo}]`);
      cur = mo;
    }
    const chain: string[] = [];
    const fx = ffmpegFilters(c.filters, k);
    if (!kf) {
      if (fx) chain.push(fx);
      if (c.transform.opacity < 0.999) chain.push(`colorchannelmixer=aa=${r(c.transform.opacity, 4)}`);
      if (Math.abs(c.transform.rotation) > 0.01) {
        const ang = r((c.transform.rotation * Math.PI) / 180);
        chain.push(`rotate=${ang}:ow=${Math.round(lay.rw)}:oh=${Math.round(lay.rh)}:c=none`);
      }
    } else chain.push(...keyframedChain(c, m, W, H, FPS, k, fx, o.tOff));
    if (!o.tail) {
      if (c.fadeIn > 0) chain.push(`fade=t=in:st=0:d=${r(c.fadeIn)}:alpha=1`);
      if (c.fadeOut > 0) chain.push(`fade=t=out:st=${r(Math.max(0, c.duration - c.fadeOut))}:d=${r(c.fadeOut)}:alpha=1`);
    }
    chain.push('format=yuva420p');
    const cl = L('c');
    const bg = L('bg');
    const seg = L('seg');
    segGraph.push(`[${cur}]${chain.join(',')}[${cl}]`);
    segGraph.push(`color=c=black@0.0:s=${W}x${H}:r=${FPS}:d=${r(o.dur)},format=yuva420p[${bg}]`);
    segGraph.push(`[${bg}][${cl}]overlay=x=${kf ? 0 : lay.x}:y=${kf ? 0 : lay.y}:format=auto,setsar=1,format=yuva420p[${seg}]`);
    return seg;
  }

  const videoLayers: string[] = []; // 아래→위
  const audioTracks: string[] = [];
  const segGraph: string[] = [];

  for (const t of tracksBottomUp) {
    const clips = p.clips.filter((c) => c.trackId === t.id).sort((a, b) => a.start - b.start);
    if (!clips.length) continue;

    // ── 비디오 트랙
    if (!audioOnly && t.kind === 'video' && !t.hidden) {
      const segs: string[] = [];
      let cursor = 0;
      for (const c of clips) {
        if (!clipHasVideo(p, c, t)) continue;
        const inst = instFor.get(c.id);
        const m = getMedia(p, c.mediaId)!;
        if (!inst) continue;
        if (c.start > cursor + 1e-4) {
          const g = L('gap');
          segGraph.push(`color=c=black@0.0:s=${W}x${H}:r=${FPS}:d=${r(c.start - cursor)},format=yuva420p,setsar=1[${g}]`);
          segs.push(g);
        }
        const mi = matteFor.get(c.id);
        let seg = clipSegment(c, m, {
          src: take(inst, 'v'),
          trimStart: m.kind === 'image' ? 0 : c.in - inst.seek,
          dur: c.duration,
          tOff: 0,
          tail: false,
          matte: mi ? { src: take(mi, 'v'), trimStart: m.kind === 'image' ? 0 : c.in - mi.seek } : null,
        });
        // ── 장면 전환: 앞 클립의 꼬리(끝점 너머 d초)와 xfade
        const d = transitionDuration(c);
        if (d > 1 / FPS) {
          const prev = prevAdjacent(p, c);
          const pm = prev && clipHasVideo(p, prev, t) ? getMedia(p, prev.mediaId) : undefined;
          let tail: string;
          if (prev && pm) {
            let srcT = prev.in + prev.duration * prev.speed;
            // 원본이 끝나면 마지막 프레임을 유지한다 (최소 몇 프레임은 남겨 둔다)
            if (pm.kind !== 'image' && pm.duration > 0) srcT = Math.max(0, Math.min(srcT, pm.duration - 0.25));
            const tin =
              pm.kind === 'image'
                ? newInput(['-loop', '1', '-framerate', String(FPS), '-t', String(r(d + 1, 3)), '-i', pm.path])
                : newInput([...(seekFor(srcT) > 0 ? ['-ss', String(seekFor(srcT))] : []), '-i', pm.path]);
            let tm: { src: string; trimStart: number } | null = null;
            if (useMatte(prev, pm)) {
              const mIdx = newInput(
                pm.kind === 'image' ? matteImageInput(pm.mattePath!, d) : [...(seekFor(srcT) > 0 ? ['-ss', String(seekFor(srcT))] : []), '-i', pm.mattePath!],
              );
              tm = { src: `${mIdx}:v`, trimStart: pm.kind === 'image' ? 0 : srcT - seekFor(srcT) };
            }
            tail = clipSegment(prev, pm, {
              src: `${tin}:v`,
              trimStart: pm.kind === 'image' ? 0 : srcT - seekFor(srcT),
              dur: d,
              tOff: prev.duration,
              tail: true,
              matte: tm,
            });
          } else {
            tail = L('tail');
            segGraph.push(`color=c=black@0.0:s=${W}x${H}:r=${FPS}:d=${r(d)},format=yuva420p,setsar=1[${tail}]`);
          }
          const x = L('xf');
          segGraph.push(`[${tail}]settb=1/${FPS}[${tail}t];[${seg}]settb=1/${FPS}[${seg}t]`);
          segGraph.push(`[${tail}t][${seg}t]xfade=transition=${c.transition!.type}:duration=${r(d)}:offset=0,format=yuva420p[${x}]`);
          seg = x;
        }
        segs.push(seg);
        cursor = clipEnd(c);
      }
      if (segs.length) {
        const out = L('vt');
        segGraph.push(`${segs.map((s) => `[${s}]`).join('')}concat=n=${segs.length}:v=1:a=0[${out}]`);
        videoLayers.push(out);
      }
    }

    // ── 텍스트 트랙
    if (!audioOnly && t.kind === 'text' && !t.hidden) {
      const asset = textAssets.find((a) => a.trackId === t.id);
      if (asset && asset.frames.length) {
        const name = `text_${t.id.replace(/[^a-zA-Z0-9_]/g, '')}.txt`;
        const lines = ['ffconcat version 1.0'];
        for (const f of asset.frames) lines.push(`file '${f.file}'`, `duration ${r(f.duration)}`);
        lines.push(`file '${asset.frames[asset.frames.length - 1].file}'`);
        textLists.push({ name, content: lines.join('\n') + '\n' });
        const idx = newInput(['-f', 'concat', '-safe', '0', '-i', `{{TMP}}/${name}`]);
        const out = L('tt');
        segGraph.push(`[${idx}:v]fps=${FPS},scale=${W}:${H},setsar=1,format=yuva420p[${out}]`);
        videoLayers.push(out);
      }
    }

    // ── 오디오 (비디오 트랙의 영상 소리 + 오디오 트랙)
    if (t.kind !== 'text' && !t.muted) {
      const segs: string[] = [];
      let cursor = 0;
      for (const c of clips) {
        if (!clipHasAudio(p, c, t)) continue;
        const inst = instFor.get(c.id);
        if (!inst) continue;
        if (c.start > cursor + 1e-4) {
          const g = L('agap');
          segGraph.push(`anullsrc=r=${AR}:cl=stereo:d=${r(c.start - cursor)}[${g}]`);
          segs.push(g);
        }
        const src = take(inst, 'a');
        const a = c.in - inst.seek;
        const chain = [
          `atrim=start=${r(a)}:end=${r(a + c.duration * c.speed)}`,
          'asetpts=PTS-STARTPTS',
          ...atempoChain(c.speed),
          `aformat=sample_fmts=fltp:sample_rates=${AR}:channel_layouts=stereo`,
        ];
        chain.push(...audioFxFilters(c.audioFx));
        if (Math.abs(c.volume - 1) > 1e-4) chain.push(`volume=${r(c.volume, 4)}`);
        if (c.fadeIn > 0) chain.push(`afade=t=in:st=0:d=${r(c.fadeIn)}`);
        if (c.fadeOut > 0) chain.push(`afade=t=out:st=${r(Math.max(0, c.duration - c.fadeOut))}:d=${r(c.fadeOut)}`);
        chain.push(`apad=whole_dur=${r(c.duration)}`, `atrim=end=${r(c.duration)}`);
        const seg = L('as');
        segGraph.push(`[${src}]${chain.join(',')}[${seg}]`);
        segs.push(seg);
        cursor = clipEnd(c);
      }
      if (segs.length) {
        const out = L('at');
        segGraph.push(`${segs.map((s) => `[${s}]`).join('')}concat=n=${segs.length}:v=0:a=1[${out}]`);
        audioTracks.push(out);
      }
    }
  }

  // ── 입력 분기(split)
  for (const inst of instances) {
    if (inst.vOut.length) graph.push(`[${inst.index}:v]split=${inst.vOut.length}${inst.vOut.map((l) => `[${l}]`).join('')}`);
    if (inst.aOut.length) graph.push(`[${inst.index}:a]asplit=${inst.aOut.length}${inst.aOut.map((l) => `[${l}]`).join('')}`);
  }
  graph.push(...segGraph);

  // ── 합성
  if (!audioOnly) {
    let cur = 'base';
    graph.push(`color=c=${p.background || 'black'}:s=${W}x${H}:r=${FPS}:d=${r(total)},format=yuv420p,setsar=1[base]`);
    for (const lay of videoLayers) {
      const o = L('ov');
      graph.push(`[${cur}][${lay}]overlay=0:0:eof_action=pass:format=auto[${o}]`);
      cur = o;
    }
    graph.push(`[${cur}]format=yuv420p[vout]`);
  }
  if (audioTracks.length === 0) graph.push(`anullsrc=r=${AR}:cl=stereo:d=${r(total)}[aout]`);
  else {
    const mix =
      audioTracks.length === 1
        ? `[${audioTracks[0]}]`
        : `${audioTracks.map((a) => `[${a}]`).join('')}amix=inputs=${audioTracks.length}:normalize=0:duration=longest,`;
    graph.push(`${mix}apad=whole_dur=${r(total)},atrim=end=${r(total)}[aout]`);
  }

  const files: ExportFile[] = [{ name: 'graph.txt', content: graph.join(';\n') + '\n' }, ...textLists];
  const args = [...inputs, '-filter_complex_script', '{{TMP}}/graph.txt'];
  if (opt.format === 'mp4') {
    args.push('-map', '[vout]', '-map', '[aout]', ...encoderArgs(opt.encoder, opt.quality), '-pix_fmt', 'yuv420p', '-r', String(FPS));
    args.push('-c:a', 'aac', '-b:a', `${opt.audioBitrate || 192}k`, '-ar', String(AR), '-movflags', '+faststart', '-t', String(r(total)), opt.output);
  } else if (opt.format === 'mp3') {
    args.push('-map', '[aout]', '-c:a', 'libmp3lame', '-b:a', `${opt.audioBitrate || 320}k`, '-t', String(r(total)), opt.output);
  } else if (opt.format === 'wav') {
    args.push('-map', '[aout]', '-c:a', 'pcm_s16le', '-t', String(r(total)), opt.output);
  } else {
    args.push('-map', '[aout]', '-ac', '1', '-ar', '16000', '-f', 'f32le', '-c:a', 'pcm_f32le', '{{TMP}}/audio.f32');
  }
  const rnnoise = usesRnnoise(p.clips.filter((c) => { const t = p.tracks.find((x) => x.id === c.trackId); return !!t && clipHasAudio(p, c, t); }));
  return { args, files, duration: total, ...(rnnoise ? { rnnoise } : {}) };
}

/**
 * 키프레임 클립: 캔버스 크기로 늘린 뒤(투명 1px 테두리) perspective 필터로
 * 네 꼭짓점을 매 프레임 계산된 위치(이동·크기·회전)로 보낸다. 불투명도 애니메이션은 geq 로 알파에 곱한다.
 */
function keyframedChain(c: Clip, m: MediaItem, W: number, H: number, FPS: number, k: number, fx: string, tOff = 0): string[] {
  const kfs = c.keyframes!;
  const fit = Math.min(W / m.width, H / m.height);
  const hw = (m.width * fit) / 2;
  const hh = (m.height * fit) / 2;
  const T = tOff ? `(in/${FPS}+${r(tOff)})` : `(in/${FPS})`;
  const X = `(${W / 2 + 1}+${ffmpegKfExpr(kfs, 'x', T, (v) => v * k)})`;
  const Y = `(${H / 2 + 1}+${ffmpegKfExpr(kfs, 'y', T, (v) => v * k)})`;
  const S = `(${ffmpegKfExpr(kfs, 'scale', T)})`;
  const A = `(${ffmpegKfExpr(kfs, 'rotation', T, (v) => (v * Math.PI) / 180)})`;
  const corner = (sx: number, sy: number) => {
    const dx = `${sx * hw}*${S}`;
    const dy = `${sy * hh}*${S}`;
    return [`${X}+(${dx})*cos(${A})-(${dy})*sin(${A})`, `${Y}+(${dx})*sin(${A})+(${dy})*cos(${A})`];
  };
  const pts = [corner(-1, -1), corner(1, -1), corner(-1, 1), corner(1, 1)];
  const persp = pts.map(([x, y], i) => `x${i}=${escapeExpr(x)}:y${i}=${escapeExpr(y)}`).join(':');
  const chain: string[] = [];
  if (fx) chain.push(fx);
  const opAnim = animates(c, 'opacity');
  const op0 = kfs[0].transform.opacity;
  if (!opAnim && op0 < 0.999) chain.push(`colorchannelmixer=aa=${r(op0, 4)}`);
  chain.push(`pad=${W + 2}:${H + 2}:1:1:color=black@0`, `perspective=${persp}:sense=destination:eval=frame:interpolation=linear`, `crop=${W}:${H}:1:1`, 'format=yuva420p');
  if (opAnim) {
    const o = escapeExpr(ffmpegKfExpr(kfs, 'opacity', tOff ? `(T+${r(tOff)})` : 'T'));
    chain.push(`geq=lum=lum(X\\,Y):cb=cb(X\\,Y):cr=cr(X\\,Y):a=alpha(X\\,Y)*(${o})`);
  }
  return chain;
}
