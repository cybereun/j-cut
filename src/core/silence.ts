// 무음 구간 검출 — auto-editor 의 "오디오 음량" 방식을 재구현
// levels: 10ms 단위 RMS dB 배열

export const LEVEL_STEP = 0.01; // 초

export interface SilenceOptions {
  /** 이 값(dB)보다 작으면 무음 */
  thresholdDb: number;
  /** 이 길이(초) 이상 이어지는 무음만 자른다 */
  minSilence: number;
  /** 소리 앞뒤로 남겨둘 여유(초) */
  padding: number;
  /** 이 길이(초)보다 짧은 소리(잡음)는 무음으로 취급 */
  minSound: number;
}

export const DEFAULT_SILENCE: SilenceOptions = {
  thresholdDb: -38,
  minSilence: 0.5,
  padding: 0.12,
  minSound: 0.08,
};

/** 자동 임계값: 음량 분포의 하위(배경 소음)와 상위(말소리) 사이 */
export function suggestThreshold(levels: ArrayLike<number>): number {
  const arr = Array.from(levels).filter((v) => v > -99).sort((a, b) => a - b);
  if (arr.length < 10) return DEFAULT_SILENCE.thresholdDb;
  const q = (f: number) => arr[Math.min(arr.length - 1, Math.floor(arr.length * f))];
  const noise = q(0.1);
  const speech = q(0.9);
  const t = noise + (speech - noise) * 0.35;
  return Math.round(Math.max(-60, Math.min(-15, t)));
}

/** 무음 구간 [시작, 끝] (초) 목록 */
export function detectSilences(levels: ArrayLike<number>, opt: SilenceOptions, step = LEVEL_STEP): Array<[number, number]> {
  const n = levels.length;
  if (!n) return [];
  const loud = new Uint8Array(n);
  for (let i = 0; i < n; i++) loud[i] = levels[i] > opt.thresholdDb ? 1 : 0;

  // 짧은 소리 섬 제거
  const minSoundN = Math.round(opt.minSound / step);
  if (minSoundN > 1) {
    let i = 0;
    while (i < n) {
      if (!loud[i]) {
        i++;
        continue;
      }
      let j = i;
      while (j < n && loud[j]) j++;
      if (j - i < minSoundN) loud.fill(0, i, j);
      i = j;
    }
  }

  const minSilN = Math.round(opt.minSilence / step);
  const padN = Math.round(opt.padding / step);
  const out: Array<[number, number]> = [];
  let i = 0;
  while (i < n) {
    if (loud[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j < n && !loud[j]) j++;
    if (j - i >= minSilN) {
      const a = i === 0 ? 0 : i + padN;
      const b = j === n ? n : j - padN;
      if (b - a > 0) out.push([a * step, b * step]);
    }
    i = j;
  }
  return out;
}

export function totalLength(ranges: Array<[number, number]>): number {
  return ranges.reduce((s, [a, b]) => s + (b - a), 0);
}
