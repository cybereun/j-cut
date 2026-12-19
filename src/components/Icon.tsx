// 간단한 SVG 아이콘 세트 (외부 의존성 없음)
const P: Record<string, string> = {
  play: 'M7 4.5v15l12-7.5z',
  pause: 'M6 4h4v16H6zM14 4h4v16h-4z',
  skipBack: 'M6 5h2v14H6zM20 5v14L9 12z',
  skipFwd: 'M16 5h2v14h-2zM4 5v14l11-7z',
  stepBack: 'M18 5v14L8 12zM6 5h2v14H6z',
  stepFwd: 'M6 5v14l10-7zM16 5h2v14h-2z',
  split: 'M12 2v20M5 7l4 5-4 5M19 7l-4 5 4 5',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6',
  ripple: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M3 21h6M15 21h6',
  undo: 'M9 14L4 9l5-5M4 9h10a6 6 0 010 12h-3',
  redo: 'M15 14l5-5-5-5M20 9H10a6 6 0 000 12h3',
  zoomIn: 'M11 4a7 7 0 100 14 7 7 0 000-14zM21 21l-5-5M11 8v6M8 11h6',
  zoomOut: 'M11 4a7 7 0 100 14 7 7 0 000-14zM21 21l-5-5M8 11h6',
  magnet: 'M6 3v8a6 6 0 0012 0V3h-4v8a2 2 0 01-4 0V3z',
  media: 'M3 5h18v14H3zM10 9v6l5-3z',
  text: 'M5 5h14M12 5v14M9 19h6',
  cc: 'M3 5h18v14H3zM10 10a2 2 0 100 4M17 10a2 2 0 100 4',
  scissors: 'M6 6a2.5 2.5 0 100 5 2.5 2.5 0 000-5zM6 13a2.5 2.5 0 100 5 2.5 2.5 0 000-5zM8 10l12 8M8 14L20 6',
  filter: 'M12 3a6 6 0 100 12 6 6 0 000-12zM8 9a6 6 0 100 12 6 6 0 000-12zM16 9a6 6 0 100 12 6 6 0 000-12z',
  export: 'M12 3v12M7 8l5-5 5 5M4 15v5h16v-5',
  save: 'M5 3h11l4 4v14H5zM8 3v6h8V3M8 21v-7h8v7',
  folder: 'M3 6h7l2 2h9v11H3z',
  plus: 'M12 5v14M5 12h14',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 100 6 3 3 0 000-6z',
  eyeOff: 'M3 3l18 18M10.6 6.1A10 10 0 0112 6c6 0 10 6 10 6a17 17 0 01-3.2 3.8M6.6 6.6C3.8 8.3 2 12 2 12s4 7 10 7a9 9 0 004.4-1.1',
  volume: 'M4 9h4l5-4v14l-5-4H4zM16 9a4 4 0 010 6M18.5 6.5a8 8 0 010 11',
  mute: 'M4 9h4l5-4v14l-5-4H4zM17 9l5 6M22 9l-5 6',
  lock: 'M6 11h12v10H6zM8 11V7a4 4 0 018 0v4',
  unlock: 'M6 11h12v10H6zM8 11V7a4 4 0 017.5-2',
  audio: 'M9 18V5l12-2v13M9 18a3 3 0 11-6 0 3 3 0 016 0zM21 16a3 3 0 11-6 0 3 3 0 016 0z',
  copy: 'M8 8h12v12H8zM4 16V4h12',
  wand: 'M15 4V2M15 16v-2M8 9h2M20 9h2M17.8 11.8L19 13M17.8 6.2L19 5M3 21l9-9M12.2 6.2L11 5',
  sparkle: 'M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z',
  close: 'M6 6l12 12M18 6L6 18',
  check: 'M5 12l5 5 9-10',
  new: 'M6 3h9l4 4v14H6zM14 3v5h5M12 11v6M9 14h6',
  diamond: 'M12 3l8 9-8 9-8-9z',
  chevL: 'M15 6l-6 6 6 6',
  chevR: 'M9 6l6 6-6 6',
  detach: 'M4 8h10M4 16h16M16 4l4 4-4 4',
  pointer: 'M5 3l14 8-6 1.5L10 19z',
  blade: 'M4 20L15 9M13 4l7 7-4 1-4-4zM4 20h6',
  cutLeft: 'M12 3v18M4 8l4 4-4 4M15 6h5v12h-5',
  cutRight: 'M12 3v18M20 8l-4 4 4 4M4 6h5v12H4',
  markIn: 'M6 4v16M6 4h6M6 20h6M10 12h10',
  markOut: 'M18 4v16M18 4h-6M18 20h-6M4 12h10',
  rangeCut: 'M4 4v16M20 4v16M8 9l8 6M16 9l-8 6',
  transition: 'M3 5h9v14H3zM12 5l9 0v14h-9M12 5l-3 14',
};

export function Icon({ name, size = 18 }: { name: string; size?: number }) {
  const fill = ['play', 'pause', 'skipBack', 'skipFwd', 'stepBack', 'stepFwd', 'sparkle', 'diamond'].includes(name);
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={fill ? 'currentColor' : 'none'} stroke={fill ? 'none' : 'currentColor'} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
      <path d={P[name] || ''} />
    </svg>
  );
}
