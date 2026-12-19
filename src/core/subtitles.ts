// 자막 처리: 음성 인식용 오디오 분할, 결과 정리, 타임라인 삽입
import { Clip, Project } from './types';
import { ensureSubtitleTrack, findFreeStart, makeTextClip } from './timeline';
import { Cue } from './srt';

/** 오디오를 ~25초 단위로, 가장 조용한 지점에서 나눈다 (무음 덩어리는 건너뜀) */
export function planChunks(pcm: Float32Array, SR = 16000): Array<[number, number]> {
  const win = SR / 100;
  const n = Math.floor(pcm.length / win);
  const db = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = i * win; j < (i + 1) * win; j++) s += pcm[j] * pcm[j];
    const r = Math.sqrt(s / win);
    db[i] = r > 0 ? 20 * Math.log10(r) : -100;
  }
  const out: Array<[number, number]> = [];
  let start = 0;
  while (start < n) {
    let end = Math.min(n, start + 2800);
    if (end < n) {
      // 18~28초 사이에서 가장 조용한 10ms 창
      let best = end;
      let bestV = Infinity;
      for (let i = start + 1800; i < end; i++) {
        let v = 0;
        for (let k = -15; k <= 15; k++) v = Math.max(v, db[Math.min(n - 1, Math.max(0, i + k))] + 100);
        if (v < bestV) {
          bestV = v;
          best = i;
        }
      }
      end = best;
    }
    let mx = -100;
    for (let i = start; i < end; i++) mx = Math.max(mx, db[i]);
    if (mx > -50 && end - start > 20) out.push([start / 100, end / 100]);
    start = end;
  }
  return out;
}

export function cleanCues(cues: Cue[]): Cue[] {
  const out: Cue[] = [];
  for (const c of cues) {
    const t = c.text.replace(/\s+/g, ' ').trim();
    if (!t || /^[\s.,!?♪~\-[\]()]+$/.test(t)) continue;
    const prev = out[out.length - 1];
    if (prev && prev.text === t && c.start - prev.end < 1) {
      prev.end = c.end; // 반복(환각) 병합
      continue;
    }
    if (c.end - c.start < 0.2) c.end = c.start + 0.6;
    out.push({ ...c, text: t });
  }
  // 겹침 제거
  for (let i = 1; i < out.length; i++) if (out[i].start < out[i - 1].end) out[i - 1].end = Math.max(out[i - 1].start + 0.2, out[i].start);
  return out;
}

export function insertCues(p: Project, cues: Cue[], replace: boolean): Project {
  const r = ensureSubtitleTrack(p);
  let np = r.project;
  if (replace) np = { ...np, clips: np.clips.filter((c) => !(c.trackId === r.trackId && c.type === 'text')) };
  // 스타일: 기존 자막이 있으면 첫 자막 스타일을 따른다
  const tmpl = p.clips.find((c) => c.subtitle && c.type === 'text');
  const add: Clip[] = [];
  for (const cue of cues) {
    const d = Math.max(0.2, cue.end - cue.start);
    const s = findFreeStart({ ...np, clips: [...np.clips, ...add] }, r.trackId, cue.start, d);
    if (s === null || Math.abs(s - cue.start) > 0.5) continue;
    const c = makeTextClip(r.trackId, s, d, cue.text, true, np);
    if (tmpl) {
      c.style = { ...tmpl.style! };
      c.transform = { ...tmpl.transform };
    }
    add.push(c);
  }
  return { ...np, clips: [...np.clips, ...add] };
}

