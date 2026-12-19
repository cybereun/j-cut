// FFmpeg 서비스: probe, 썸네일, 필름스트립, 오디오 레벨, PCM 추출, 프록시, 내보내기
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function fixAsar(p) {
  // 패키징된 앱에서는 asar.unpacked 경로의 바이너리를 사용해야 한다
  return p ? p.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep) : p;
}

let FFMPEG = process.env.JCUT_FFMPEG || fixAsar(require('ffmpeg-static'));
let FFPROBE = process.env.JCUT_FFPROBE || fixAsar(require('ffprobe-static').path);

function paths() {
  return { ffmpeg: FFMPEG, ffprobe: FFPROBE };
}

// RNNoise 모델 폴더 (arnndn=m=sh.rnnn 을 쓰는 FFmpeg 는 이 폴더를 작업 폴더로 실행한다)
function rnnoiseDir() {
  const cands = [
    process.env.JCUT_RNNOISE_DIR,
    process.resourcesPath && path.join(process.resourcesPath, 'rnnoise'),
    path.join(__dirname, '..', 'resources', 'rnnoise'),
  ].filter(Boolean);
  return cands.find((d) => fs.existsSync(path.join(d, 'sh.rnnn'))) || cands[cands.length - 1];
}

function run(bin, args, { onStderr, onStdout, signal, cwd } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { windowsHide: true, ...(cwd ? { cwd } : {}) });
    const out = [];
    let err = '';
    p.stdout.on('data', (d) => (onStdout ? onStdout(d) : out.push(d)));
    p.stderr.on('data', (d) => {
      const s = d.toString();
      err += s;
      if (err.length > 200000) err = err.slice(-100000);
      onStderr && onStderr(s);
    });
    if (signal) {
      if (signal.aborted) p.kill('SIGKILL');
      signal.addEventListener('abort', () => p.kill('SIGKILL'), { once: true });
    }
    p.on('error', reject);
    p.on('close', (code) => {
      if (signal && signal.aborted) return reject(new Error('취소됨'));
      if (code === 0) resolve({ stdout: Buffer.concat(out), stderr: err });
      else reject(new Error(`${path.basename(bin)} 종료 코드 ${code}\n${err.slice(-3000)}`));
    });
  });
}

const IMAGE_EXT = ['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif'];
const AUDIO_EXT = ['.mp3', '.wav', '.aac', '.m4a', '.flac', '.ogg', '.opus', '.wma'];
const PLAYABLE_VCODEC = ['h264', 'vp8', 'vp9', 'av1', 'mjpeg', 'png', 'bmp', 'gif', 'webp'];
const PLAYABLE_ACODEC = ['aac', 'mp3', 'opus', 'vorbis', 'flac', 'pcm_s16le', 'pcm_f32le', 'pcm_s24le'];

async function probe(file) {
  const { stdout } = await run(FFPROBE, [
    '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file,
  ]);
  const info = JSON.parse(stdout.toString());
  const v = (info.streams || []).find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
  const a = (info.streams || []).find((s) => s.codec_type === 'audio');
  const ext = path.extname(file).toLowerCase();
  const isImage = IMAGE_EXT.includes(ext) && ext !== '.gif' ? true : false;
  let kind = v ? (isImage ? 'image' : 'video') : 'audio';
  if (!v && !a) throw new Error('지원하지 않는 파일입니다');
  const parseRate = (r) => {
    if (!r) return 30;
    const [n, d] = r.split('/').map(Number);
    return d ? n / d : n || 30;
  };
  let width = v ? v.width : 0;
  let height = v ? v.height : 0;
  let rotation = 0;
  if (v) {
    const rotTag = v.tags && v.tags.rotate ? Number(v.tags.rotate) : 0;
    const sd = (v.side_data_list || []).find((s) => s.rotation !== undefined);
    rotation = sd ? Number(sd.rotation) : rotTag;
    if (Math.abs(rotation) % 180 === 90) [width, height] = [height, width];
  }
  const duration = kind === 'image' ? 5 : Number(info.format.duration || (v && v.duration) || (a && a.duration) || 0);
  const vcodec = v ? v.codec_name : null;
  const acodec = a ? a.codec_name : null;
  const tenBit = v && /10|12/.test(v.pix_fmt || '') && vcodec === 'h264';
  const containerOk = !['.mov', '.mkv', '.avi', '.wmv', '.flv', '.mts', '.m2ts', '.ts', '.3gp'].includes(ext) || (vcodec === 'h264' && (!acodec || acodec === 'aac'));
  const needsProxy =
    kind === 'video' &&
    (!PLAYABLE_VCODEC.includes(vcodec) || tenBit || !containerOk || (acodec && !PLAYABLE_ACODEC.includes(acodec)));
  const needsAudioProxy = kind === 'audio' && (!PLAYABLE_ACODEC.includes(acodec) || ['.wma'].includes(ext));
  return {
    kind,
    duration,
    width,
    height,
    fps: v ? parseRate(v.avg_frame_rate || v.r_frame_rate) : 0,
    hasVideo: !!v && kind !== 'audio',
    hasAudio: !!a,
    vcodec,
    acodec,
    needsProxy: needsProxy || needsAudioProxy,
  };
}

async function thumbnail(file, time = 0, height = 90) {
  const args = ['-v', 'error'];
  if (time > 0) args.push('-ss', String(time));
  args.push('-i', file, '-frames:v', '1', '-vf', `scale=-2:${height}`, '-f', 'image2pipe', '-c:v', 'mjpeg', '-q:v', '5', 'pipe:1');
  const { stdout } = await run(FFMPEG, args);
  return 'data:image/jpeg;base64,' + stdout.toString('base64');
}

// 필름스트립: N개 프레임을 가로로 이어 붙인 이미지 (타임라인 클립 배경)
async function filmstrip(file, duration, count = 40, height = 54) {
  const n = Math.max(1, Math.min(count, Math.ceil(duration)));
  const rate = n / Math.max(duration, 0.1);
  const { stdout } = await run(FFMPEG, [
    '-v', 'error', '-i', file, '-an',
    '-vf', `fps=${rate.toFixed(6)},scale=-2:${height},tile=${n}x1`,
    '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'mjpeg', '-q:v', '6', 'pipe:1',
  ]);
  return { url: 'data:image/jpeg;base64,' + stdout.toString('base64'), count: n };
}

// 10ms 단위 RMS 음량(dB) — 파형 표시 + 무음 검출 공용
async function audioLevels(file) {
  // 16kHz: 'ㅅ·ㅊ' 같은 높은 자음(4~8kHz)까지 음량에 포함
  const RATE = 16000;
  const WIN = 160; // 10ms
  const levels = [];
  let carry = Buffer.alloc(0);
  let acc = 0;
  let n = 0;
  const handle = (chunk) => {
    const buf = carry.length ? Buffer.concat([carry, chunk]) : chunk;
    const usable = buf.length - (buf.length % 2);
    for (let i = 0; i < usable; i += 2) {
      const s = buf.readInt16LE(i) / 32768;
      acc += s * s;
      if (++n === WIN) {
        const rms = Math.sqrt(acc / WIN);
        levels.push(rms > 0 ? Math.max(-100, 20 * Math.log10(rms)) : -100);
        acc = 0;
        n = 0;
      }
    }
    carry = buf.subarray(usable);
  };
  await run(FFMPEG, ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', String(RATE), '-f', 's16le', 'pipe:1'], {
    onStdout: handle,
  });
  if (n > 0) {
    const rms = Math.sqrt(acc / n);
    levels.push(rms > 0 ? Math.max(-100, 20 * Math.log10(rms)) : -100);
  }
  return Float32Array.from(levels);
}

async function makeProxy(file, cacheDir, onProgress, info) {
  fs.mkdirSync(cacheDir, { recursive: true });
  const st = fs.statSync(file);
  const hash = crypto.createHash('md5').update(file + st.size + st.mtimeMs).digest('hex').slice(0, 16);
  const audioOnly = info && info.kind === 'audio';
  const out = path.join(cacheDir, hash + (audioOnly ? '.m4a' : '.mp4'));
  if (fs.existsSync(out)) return out;
  const tmp = out + '.part' + (audioOnly ? '.m4a' : '.mp4');
  const args = ['-y', '-v', 'error', '-progress', 'pipe:1', '-i', file];
  if (audioOnly) args.push('-vn', '-c:a', 'aac', '-b:a', '192k', tmp);
  else
    args.push(
      '-vf', "scale='min(1280,iw)':-2,format=yuv420p",
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-g', '15',
      '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', tmp,
    );
  const duration = info ? info.duration : 0;
  await run(FFMPEG, args, {
    onStdout: (d) => {
      const m = /out_time_ms=(\d+)/.exec(d.toString());
      if (m && duration && onProgress) onProgress(Math.min(1, Number(m[1]) / 1e6 / duration));
    },
  });
  fs.renameSync(tmp, out);
  return out;
}

// 타임라인 내보내기 실행. plan = { args, files: [{name, content}], duration }
async function runExport(plan, tmpDir, onProgress, signal) {
  fs.mkdirSync(tmpDir, { recursive: true });
  const tmpFwd = tmpDir.split(path.sep).join('/');
  for (const f of plan.files || []) {
    const p = path.join(tmpDir, path.basename(f.name));
    if (f.base64) fs.writeFileSync(p, Buffer.from(f.base64, 'base64'));
    else if (f.bytes) fs.writeFileSync(p, Buffer.from(f.bytes));
    else fs.writeFileSync(p, f.content.split('{{TMP}}').join(tmpFwd), 'utf8');
  }
  const args = plan.args.map((a) => a.split('{{TMP}}').join(tmpFwd));
  const total = plan.duration || 0;
  let last = 0;
  await run(FFMPEG, ['-y', '-hide_banner', '-nostats', '-progress', 'pipe:1', ...args], {
    signal,
    cwd: plan.rnnoise ? rnnoiseDir() : undefined,
    onStdout: (d) => {
      const s = d.toString();
      const re = /out_time_(?:ms|us)=(\d+)/g;
      let m;
      while ((m = re.exec(s))) {
        const t = Number(m[1]) / 1e6;
        if (total && t >= 0) {
          const p = Math.min(1, t / total);
          if (p - last > 0.002 || p === 1) {
            last = p;
            onProgress && onProgress(p);
          }
        }
      }
    },
  });
  onProgress && onProgress(1);
}

async function detectEncoders() {
  try {
    const { stdout } = await run(FFMPEG, ['-hide_banner', '-encoders']);
    const s = stdout.toString();
    const list = ['libx264', 'h264_nvenc', 'h264_qsv', 'h264_amf', 'hevc_nvenc', 'libx265'].filter((e) => s.includes(' ' + e + ' '));
    // 실제로 하드웨어가 있는지 짧은 인코딩으로 확인
    const ok = [];
    for (const e of list) {
      if (!/nvenc|qsv|amf/.test(e)) {
        ok.push(e);
        continue;
      }
      try {
        await run(FFMPEG, ['-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=black:s=256x256:d=0.1', '-c:v', e, '-f', 'null', '-']);
        ok.push(e);
      } catch {}
    }
    return ok;
  } catch {
    return ['libx264'];
  }
}

// 프리뷰용 오디오 효과(잡음 제거 등) 적용본. 원본 전체를 같은 시간축으로 처리해 캐시한다.
async function processAudio(file, filters, cacheDir, duration, onProgress) {
  fs.mkdirSync(cacheDir, { recursive: true });
  const st = fs.statSync(file);
  const hash = crypto.createHash('md5').update(file + st.size + st.mtimeMs + '|' + filters).digest('hex').slice(0, 16);
  const out = path.join(cacheDir, hash + '.m4a');
  if (fs.existsSync(out)) return out;
  const tmp = out + '.part.m4a';
  const af = ['aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo', filters].filter(Boolean).join(',');
  await run(FFMPEG, ['-y', '-v', 'error', '-progress', 'pipe:1', '-i', file, '-vn', '-af', af, '-c:a', 'aac', '-b:a', '192k', tmp], {
    cwd: rnnoiseDir(),
    onStdout: (d) => {
      const m = /out_time_ms=(\d+)/.exec(d.toString());
      if (m && duration && onProgress) onProgress(Math.min(1, Number(m[1]) / 1e6 / duration));
    },
  });
  fs.renameSync(tmp, out);
  return out;
}

// ───────── AI 배경 제거: 프레임 디코드 → (렌더러의 AI 모델) → 매트 영상 인코드 ─────────
const mattes = new Map();
let matteSeq = 0;

function matteSize(info) {
  const long = 512;
  const w0 = info.width || 640;
  const h0 = info.height || 360;
  const k = Math.min(1, long / Math.max(w0, h0));
  return { width: Math.max(2, Math.round((w0 * k) / 2) * 2), height: Math.max(2, Math.round((h0 * k) / 2) * 2) };
}

function matteStart(file, info, cacheDir) {
  fs.mkdirSync(cacheDir, { recursive: true });
  const st = fs.statSync(file);
  const hash = crypto.createHash('md5').update(file + st.size + st.mtimeMs + '|matte1').digest('hex').slice(0, 16);
  const out = path.join(cacheDir, hash + '.mp4');
  const { width, height } = matteSize(info);
  const image = info.kind === 'image';
  const fps = image ? 1 : Math.max(1, Math.min(30, Math.round(info.fps || 30)));
  const frames = image ? 1 : Math.max(1, Math.ceil((info.duration || 0) * fps));
  if (fs.existsSync(out)) return { id: 0, cached: out, width, height, fps, frames };
  const id = ++matteSeq;
  const frameBytes = width * height * 3;
  const dec = spawn(
    FFMPEG,
    ['-v', 'error', '-i', file, '-an', '-vf', `${image ? '' : `fps=${fps},`}scale=${width}:${height}:flags=bicubic,format=rgb24`, ...(image ? ['-frames:v', '1'] : []), '-f', 'rawvideo', 'pipe:1'],
    { windowsHide: true },
  );
  const tmp = out + '.part.mp4';
  const enc = spawn(
    FFMPEG,
    ['-y', '-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${width}x${height}`, '-r', String(fps), '-i', 'pipe:0',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-g', String(fps), '-pix_fmt', 'yuv420p', '-movflags', '+faststart', tmp],
    { windowsHide: true },
  );
  const s = { id, out, tmp, width, height, fps, frames, frameBytes, dec, enc, queue: [], pending: Buffer.alloc(0), ended: false, waiters: [], encErr: '', encDone: null };
  dec.stdout.on('data', (d) => {
    s.pending = s.pending.length ? Buffer.concat([s.pending, d]) : d;
    while (s.pending.length >= frameBytes) {
      s.queue.push(s.pending.subarray(0, frameBytes));
      s.pending = s.pending.subarray(frameBytes);
    }
    if (s.queue.length > 6) dec.stdout.pause();
    flushWaiters(s);
  });
  dec.on('close', () => {
    s.ended = true;
    flushWaiters(s);
  });
  dec.on('error', () => {
    s.ended = true;
    flushWaiters(s);
  });
  enc.stderr.on('data', (d) => (s.encErr += d.toString()).length > 20000 && (s.encErr = s.encErr.slice(-10000)));
  enc.stdin.on('error', () => {});
  s.encDone = new Promise((resolve) => enc.on('close', (code) => resolve(code)));
  mattes.set(id, s);
  return { id, width, height, fps, frames };
}

function flushWaiters(s) {
  while (s.waiters.length && (s.queue.length || s.ended)) {
    const w = s.waiters.shift();
    w(s.queue.length ? s.queue.shift() : null);
  }
  if (s.queue.length <= 2 && s.dec.stdout.isPaused()) s.dec.stdout.resume();
}

function matteNext(id) {
  const s = mattes.get(id);
  if (!s) throw new Error('배경 제거 작업이 없습니다');
  return new Promise((resolve) => {
    s.waiters.push(resolve);
    flushWaiters(s);
  });
}

function matteWrite(id, data) {
  const s = mattes.get(id);
  if (!s) throw new Error('배경 제거 작업이 없습니다');
  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (buf.length !== s.width * s.height) throw new Error('마스크 크기가 맞지 않습니다');
  return new Promise((resolve) => {
    if (s.enc.stdin.write(buf)) resolve(true);
    else s.enc.stdin.once('drain', () => resolve(true));
  });
}

async function matteFinish(id) {
  const s = mattes.get(id);
  if (!s) throw new Error('배경 제거 작업이 없습니다');
  s.enc.stdin.end();
  const code = await s.encDone;
  mattes.delete(id);
  try {
    s.dec.kill('SIGKILL');
  } catch {}
  if (code !== 0) throw new Error('매트 인코딩 실패\n' + s.encErr.slice(-2000));
  fs.renameSync(s.tmp, s.out);
  return s.out;
}

function matteCancel(id) {
  const s = mattes.get(id);
  if (!s) return;
  mattes.delete(id);
  try {
    s.dec.kill('SIGKILL');
    s.enc.kill('SIGKILL');
  } catch {}
  setTimeout(() => fs.rm(s.tmp, { force: true }, () => {}), 500);
}

module.exports = {
  paths, run, probe, thumbnail, filmstrip, audioLevels, makeProxy, runExport, detectEncoders, rnnoiseDir, processAudio,
  matteStart, matteNext, matteWrite, matteFinish, matteCancel,
};
