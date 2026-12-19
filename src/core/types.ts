// J-Cut 프로젝트 데이터 모델

export type MediaKind = 'video' | 'audio' | 'image';

export interface MediaItem {
  id: string;
  path: string;
  name: string;
  kind: MediaKind;
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasVideo: boolean;
  hasAudio: boolean;
  /** 프리뷰용 프록시 파일 경로 (Chromium이 재생 못 하는 코덱일 때) */
  proxyPath?: string;
  /** AI 배경 제거로 만든 매트(흑백 마스크) 영상 경로 */
  mattePath?: string;
}

export type TrackKind = 'video' | 'audio' | 'text';

export interface Track {
  id: string;
  kind: TrackKind;
  name: string;
  muted: boolean;
  hidden: boolean;
  locked: boolean;
}

export interface Transform {
  /** 캔버스 중심 기준 이동 (프로젝트 픽셀) */
  x: number;
  y: number;
  scale: number;
  rotation: number; // degree
  opacity: number; // 0..1
}

export type Easing = 'linear' | 'ease' | 'easeIn' | 'easeOut' | 'hold';

export interface Keyframe {
  id: string;
  /** 클립 시작 기준 시간(초) */
  t: number;
  transform: Transform;
  /** 이 키프레임에서 다음 키프레임까지의 보간 방식 */
  easing: Easing;
}

export interface Filters {
  brightness: number; // 1 = 원본
  contrast: number; // 1 = 원본
  saturation: number; // 1 = 원본
  hue: number; // degree
  temperature: number; // -1(차갑게) .. 1(따뜻하게)
  grayscale: number; // 0..1
  sepia: number; // 0..1
  blur: number; // 프로젝트 픽셀
  vignette: number; // 0..1
}

export type TextAnimation = 'none' | 'fade' | 'pop' | 'slide' | 'typewriter';

export interface TextStyle {
  fontFamily: string;
  fontSize: number; // 프로젝트 픽셀 (1080p 기준 높이 비례)
  color: string;
  bold: boolean;
  italic: boolean;
  strokeColor: string;
  strokeWidth: number;
  bgColor: string;
  bgOpacity: number;
  align: 'left' | 'center' | 'right';
  shadow: boolean;
  animation: TextAnimation;
  maxWidth: number; // 0..1 (캔버스 너비 비율)
}

export type TransitionType =
  | 'fade'
  | 'fadeblack'
  | 'fadewhite'
  | 'wipeleft'
  | 'wiperight'
  | 'wipeup'
  | 'wipedown'
  | 'slideleft'
  | 'slideright'
  | 'slideup'
  | 'slidedown'
  | 'circleopen'
  | 'circleclose'
  | 'radial';

/** 앞 클립 → 이 클립으로 넘어가는 장면 전환 (들어오는 클립에 저장) */
export interface Transition {
  type: TransitionType;
  duration: number; // 초
}

/** 목소리 잡음 제거 */
export type DenoiseMode = 'off' | 'light' | 'medium' | 'strong' | 'ai';

export interface AudioFx {
  denoise: DenoiseMode;
  /** 목소리 선명하게 (저역 컷 + 컴프레서) */
  voice: boolean;
}

export interface Clip {
  id: string;
  trackId: string;
  type: 'media' | 'text';
  mediaId?: string;
  /** 타임라인 시작 시간(초) */
  start: number;
  /** 타임라인 상 길이(초) */
  duration: number;
  /** 원본 시작 지점(초) */
  in: number;
  speed: number;
  volume: number; // 0..2
  fadeIn: number;
  fadeOut: number;
  transform: Transform;
  /** 변형 키프레임 (있으면 transform 대신 사용) */
  keyframes?: Keyframe[];
  filters: Filters;
  text?: string;
  style?: TextStyle;
  /** 자막으로 생성된 텍스트 */
  subtitle?: boolean;
  /** 이 클립 시작 지점의 장면 전환 */
  transition?: Transition;
  /** 오디오 효과 (잡음 제거 등) */
  audioFx?: AudioFx;
  /** AI 배경 제거 (미디어의 매트 사용) */
  removeBg?: boolean;
}

export interface Project {
  version: 1;
  name: string;
  width: number;
  height: number;
  fps: number;
  background: string;
  media: MediaItem[];
  tracks: Track[];
  clips: Clip[];
}

export const DEFAULT_TRANSFORM: Transform = { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 };
export const DEFAULT_FILTERS: Filters = {
  brightness: 1,
  contrast: 1,
  saturation: 1,
  hue: 0,
  temperature: 0,
  grayscale: 0,
  sepia: 0,
  blur: 0,
  vignette: 0,
};

export const DEFAULT_TEXT_STYLE: TextStyle = {
  fontFamily: 'Malgun Gothic',
  fontSize: 72,
  color: '#ffffff',
  bold: true,
  italic: false,
  strokeColor: '#000000',
  strokeWidth: 6,
  bgColor: '#000000',
  bgOpacity: 0,
  align: 'center',
  shadow: true,
  animation: 'fade',
  maxWidth: 0.9,
};

export const SUBTITLE_STYLE: TextStyle = {
  ...DEFAULT_TEXT_STYLE,
  fontSize: 56,
  strokeWidth: 5,
  animation: 'none',
  maxWidth: 0.86,
};
