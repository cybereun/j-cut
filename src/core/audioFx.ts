// 목소리 잡음 제거 / 보이스 강조 — FFmpeg 오디오 필터
//
// - 약·중·강: afftdn (FFT 스펙트럼 차감). 감쇄량(nr)과 잡음 바닥(nf)은 테스트로 맞춘 값
// - AI: arnndn (RNNoise 순환 신경망, 모델 파일 sh.rnnn 을 FFmpeg 작업 폴더에 둔다)
// - 목소리 선명하게: 저역 험 컷 + 컴프레서
import { AudioFx, Clip, DenoiseMode } from './types';

/** FFmpeg 를 실행할 작업 폴더(cwd)에 있어야 하는 RNNoise 모델 파일 이름 */
export const RNNOISE_MODEL = 'sh.rnnn';

export const DENOISE_MODES: Array<{ id: DenoiseMode; name: string; desc: string }> = [
  { id: 'off', name: '끄기', desc: '원본 그대로' },
  { id: 'light', name: '약하게', desc: '에어컨·컴퓨터 팬 같은 잔잔한 소음' },
  { id: 'medium', name: '보통', desc: '일반적인 실내 잡음' },
  { id: 'strong', name: '강하게', desc: '큰 배경 소음 (목소리가 약간 변할 수 있음)' },
  { id: 'ai', name: 'AI (RNNoise)', desc: '신경망이 목소리만 남김 — 말소리에 가장 효과적' },
];

export const DEFAULT_AUDIO_FX: AudioFx = { denoise: 'off', voice: false };

export function hasAudioFx(fx: AudioFx | undefined): fx is AudioFx {
  return !!fx && (fx.denoise !== 'off' || fx.voice);
}

/** 필터 목록 (48kHz 스테레오 입력 기준) */
export function audioFxFilters(fx: AudioFx | undefined): string[] {
  if (!hasAudioFx(fx)) return [];
  const out: string[] = [];
  if (fx.voice) out.push('highpass=f=80');
  switch (fx.denoise) {
    case 'light':
      out.push('afftdn=nr=12:nf=-40');
      break;
    case 'medium':
      out.push('afftdn=nr=20:nf=-30');
      break;
    case 'strong':
      out.push('afftdn=nr=30:nf=-22');
      break;
    case 'ai':
      out.push(`arnndn=m=${RNNOISE_MODEL}`);
      break;
  }
  if (fx.voice) out.push('acompressor=threshold=-21dB:ratio=3:attack=8:release=180:makeup=2.5', 'alimiter=limit=0.97:level=false');
  return out;
}

/** 캐시 키 (같은 설정이면 같은 처리 결과) */
export function audioFxKey(fx: AudioFx | undefined): string {
  return hasAudioFx(fx) ? `${fx.denoise}${fx.voice ? '+v' : ''}` : '';
}

export function clipAudioFx(c: Clip): AudioFx | undefined {
  return hasAudioFx(c.audioFx) ? c.audioFx : undefined;
}

export function usesRnnoise(clips: Clip[]): boolean {
  return clips.some((c) => c.audioFx?.denoise === 'ai');
}
