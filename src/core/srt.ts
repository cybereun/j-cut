// SRT 자막 파싱/생성

export interface Cue {
  start: number;
  end: number;
  text: string;
}

function parseTime(s: string): number {
  const m = /(\d+):(\d{1,2}):(\d{1,2})[,.](\d{1,3})/.exec(s.trim());
  if (!m) return NaN;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, '0')) / 1000;
}

export function formatSrtTime(t: number): string {
  const ms = Math.max(0, Math.round(t * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const r = ms % 1000;
  const p = (n: number, l = 2) => String(n).padStart(l, '0');
  return `${p(h)}:${p(m)}:${p(s)},${p(r, 3)}`;
}

export function parseSrt(src: string): Cue[] {
  const cues: Cue[] = [];
  const blocks = src.replace(/^\uFEFF/, '').replace(/\r/g, '').split(/\n\s*\n/);
  for (const b of blocks) {
    const lines = b.split('\n').filter((l) => l.trim() !== '');
    const ti = lines.findIndex((l) => l.includes('-->'));
    if (ti < 0) continue;
    const [a, z] = lines[ti].split('-->');
    const start = parseTime(a);
    const end = parseTime(z);
    if (isNaN(start) || isNaN(end)) continue;
    const text = lines
      .slice(ti + 1)
      .join('\n')
      .replace(/<[^>]+>/g, '')
      .trim();
    if (text) cues.push({ start, end, text });
  }
  return cues.sort((x, y) => x.start - y.start);
}

export function toSrt(cues: Cue[]): string {
  return (
    cues
      .map((c, i) => `${i + 1}\n${formatSrtTime(c.start)} --> ${formatSrtTime(c.end)}\n${c.text}`)
      .join('\n\n') + '\n'
  );
}

/** 긴 자막을 글자 수 기준으로 나누고 시간도 비율대로 분배 */
export function splitLongCues(cues: Cue[], maxChars = 24): Cue[] {
  const out: Cue[] = [];
  for (const c of cues) {
    const text = c.text.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    if (text.length <= maxChars) {
      out.push({ ...c, text });
      continue;
    }
    // 단어 단위로 maxChars 이하 줄 만들기
    const words = text.split(' ');
    const parts: string[] = [];
    let cur = '';
    for (const w of words) {
      if (!cur) cur = w;
      else if ((cur + ' ' + w).length <= maxChars) cur += ' ' + w;
      else {
        parts.push(cur);
        cur = w;
      }
    }
    if (cur) parts.push(cur);
    // 너무 긴 단어(띄어쓰기 없는 문장) 강제 분할
    const final: string[] = [];
    for (const p of parts) {
      for (let i = 0; i < p.length; i += maxChars) final.push(p.slice(i, i + maxChars));
    }
    const total = final.reduce((s, p) => s + p.length, 0);
    let t = c.start;
    const dur = c.end - c.start;
    final.forEach((p, i) => {
      const d = (dur * p.length) / total;
      out.push({ start: t, end: i === final.length - 1 ? c.end : t + d, text: p });
      t += d;
    });
  }
  return out;
}
