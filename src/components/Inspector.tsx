import { useMemo } from 'react';
import { st, useStore } from '../store/store';
import { Clip, DEFAULT_FILTERS, DEFAULT_TRANSFORM, Easing, Filters, Project, TextStyle, Transform } from '../core/types';
import { EASINGS, addKeyframe, clearKeyframes, hasKeyframes, keyframeNear, patchTransformAt, removeKeyframe, setKeyframeEasing, sortKfs, transformAt } from '../core/keyframes';
import { Icon } from './Icon';
import { getMedia, setClipSpeed, updateClip, ASPECT_PRESETS, clipEnd, trimClip } from '../core/timeline';
import { FILTER_PRESETS, applyPreset } from '../core/effects';
import { Color, Section, Slider, TextArea } from './Controls';
import { formatTime } from '../util';
import { AudioFxSection, BgRemovalSection, TransitionSection } from './FxPanels';

const FALLBACK_FONTS = ['Malgun Gothic', 'Gulim', 'Dotum', 'Batang', 'Gungsuh', 'Segoe UI', 'Arial', 'Arial Black', 'Impact', 'Georgia', 'Times New Roman', 'Verdana', 'Tahoma', 'Courier New', 'Comic Sans MS', 'Noto Sans KR', 'Nanum Gothic', 'NanumSquare', 'Pretendard'];

function patchClip(id: string, patch: Partial<Clip> | ((c: Clip) => Partial<Clip>), live: boolean) {
  const f = (p: Project) => {
    const c = p.clips.find((x) => x.id === id);
    if (!c) return p;
    return updateClip(p, id, typeof patch === 'function' ? patch(c) : patch);
  };
  if (live) st().live(f);
  else st().commit(f);
}

function KeyframeBar({ c, local, tol }: { c: Clip; local: number; tol: number }) {
  const kfs = c.keyframes ? sortKfs(c.keyframes) : [];
  const cur = keyframeNear(c, local, tol);
  const prev = [...kfs].reverse().find((k) => k.t < local - tol);
  const next = kfs.find((k) => k.t > local + tol);
  const inRange = local >= 0 && local <= c.duration;
  const seek = (t: number) => st().set({ time: c.start + Math.min(Math.max(t, 0), c.duration - 1e-3), playing: false });
  return (
    <div className="kf-bar">
      <button className="icon" title="이전 키프레임" disabled={!prev} onClick={() => prev && seek(prev.t)}>
        <Icon name="chevL" size={14} />
      </button>
      <button
        className={'kf-toggle' + (cur ? ' on' : '')}
        title={cur ? '현재 키프레임 삭제' : '현재 위치에 키프레임 추가'}
        disabled={!inRange}
        onClick={() => patchClip(c.id, (cc) => (cur ? removeKeyframe(cc, cur.id) : addKeyframe(cc, local, tol)), false)}
      >
        <Icon name="diamond" size={13} /> {cur ? '키프레임 삭제' : '키프레임 추가'}
      </button>
      <button className="icon" title="다음 키프레임" disabled={!next} onClick={() => next && seek(next.t)}>
        <Icon name="chevR" size={14} />
      </button>
      {cur && kfs[kfs.length - 1]?.id !== cur.id && (
        <select title="다음 키프레임까지 움직이는 방식" value={cur.easing} onChange={(e) => patchClip(c.id, (cc) => setKeyframeEasing(cc, cur.id, e.target.value as Easing), false)}>
          {EASINGS.map((e) => (
            <option key={e.id} value={e.id}>{e.name}</option>
          ))}
        </select>
      )}
      {kfs.length > 0 && (
        <button className="text-btn" title="모든 키프레임 삭제 (현재 값 유지)" onClick={() => patchClip(c.id, (cc) => clearKeyframes(cc, local), false)}>
          모두 삭제
        </button>
      )}
    </div>
  );
}

function TransformPanel({ c }: { c: Clip }) {
  const time = useStore((s) => s.time);
  const p = useStore((s) => s.project);
  const local = Math.min(Math.max(time - c.start, 0), c.duration);
  const tol = 0.5 / p.fps;
  const t = transformAt(c, local);
  const hasKf = hasKeyframes(c);
  const set = (k: keyof Transform) => (v: number, live: boolean) => patchClip(c.id, (cc) => patchTransformAt(cc, local, { [k]: v }, tol), live);
  const m = getMedia(p, c.mediaId);
  const cover = () => {
    if (!m) return;
    const fit = Math.min(p.width / m.width, p.height / m.height);
    const cov = Math.max(p.width / m.width, p.height / m.height);
    patchClip(c.id, (cc) => patchTransformAt(cc, local, { scale: Number((cov / fit).toFixed(4)), x: 0, y: 0 }, tol), false);
  };
  return (
    <Section
      title={hasKf ? `변형 · 키프레임 ${c.keyframes!.length}개` : '변형'}
      right={<button className="text-btn" onClick={() => patchClip(c.id, { transform: { ...DEFAULT_TRANSFORM }, keyframes: undefined }, false)}>초기화</button>}
    >
      <KeyframeBar c={c} local={local} tol={tol} />
      {hasKf && <div className="hint">값을 바꾸면 현재 시간에 키프레임이 자동으로 추가·수정됩니다.</div>}
      <Slider label="X 위치" value={t.x} min={-p.width} max={p.width} step={1} onChange={set('x')} reset={0} format={(v) => String(Math.round(v))} />
      <Slider label="Y 위치" value={t.y} min={-p.height} max={p.height} step={1} onChange={set('y')} reset={0} format={(v) => String(Math.round(v))} />
      <Slider label="크기" value={t.scale} min={0.05} max={4} onChange={set('scale')} reset={1} format={(v) => Math.round(v * 100) + '%'} />
      <Slider label="회전" value={t.rotation} min={-360} max={360} step={1} onChange={set('rotation')} reset={0} format={(v) => Math.round(v) + '°'} />
      <Slider label="불투명도" value={t.opacity} min={0} max={1} onChange={set('opacity')} reset={1} format={(v) => Math.round(v * 100) + '%'} />
      {c.type === 'media' && m?.kind !== 'audio' && (
        <div className="row-btns">
          <button onClick={cover}>화면 채우기</button>
          <button onClick={() => patchClip(c.id, (cc) => patchTransformAt(cc, local, { scale: 1, x: 0, y: 0 }, tol), false)}>화면 맞춤</button>
        </div>
      )}
    </Section>
  );
}

function FadePanel({ c }: { c: Clip }) {
  const max = Math.max(0.1, Math.min(5, c.duration / 2));
  return (
    <Section title="페이드 (나타남/사라짐)">
      <Slider label="페이드 인" value={c.fadeIn} min={0} max={max} step={0.05} onChange={(v, l) => patchClip(c.id, { fadeIn: v }, l)} reset={0} format={(v) => v.toFixed(2) + 's'} />
      <Slider label="페이드 아웃" value={c.fadeOut} min={0} max={max} step={0.05} onChange={(v, l) => patchClip(c.id, { fadeOut: v }, l)} reset={0} format={(v) => v.toFixed(2) + 's'} />
    </Section>
  );
}

function ColorPanel({ c }: { c: Clip }) {
  const f = c.filters;
  const set = (k: keyof Filters) => (v: number, live: boolean) => patchClip(c.id, (cc) => ({ filters: { ...cc.filters, [k]: v } }), live);
  const pct = (v: number) => Math.round(v * 100) + '%';
  return (
    <>
      <Section title="필터 프리셋">
        <div className="preset-chips">
          {FILTER_PRESETS.map((pr) => (
            <button key={pr.id} className="chip" onClick={() => patchClip(c.id, { filters: applyPreset(pr) }, false)}>
              {pr.name}
            </button>
          ))}
        </div>
      </Section>
      <Section title="색 보정" right={<button className="text-btn" onClick={() => patchClip(c.id, { filters: { ...DEFAULT_FILTERS } }, false)}>초기화</button>}>
        <Slider label="밝기" value={f.brightness} min={0} max={2} onChange={set('brightness')} reset={1} format={pct} />
        <Slider label="대비" value={f.contrast} min={0} max={2} onChange={set('contrast')} reset={1} format={pct} />
        <Slider label="채도" value={f.saturation} min={0} max={3} onChange={set('saturation')} reset={1} format={pct} />
        <Slider label="색온도" value={f.temperature} min={-1} max={1} onChange={set('temperature')} reset={0} format={(v) => (v > 0 ? '+' : '') + Math.round(v * 100)} />
        <Slider label="색조" value={f.hue} min={-180} max={180} step={1} onChange={set('hue')} reset={0} format={(v) => Math.round(v) + '°'} />
        <Slider label="흑백" value={f.grayscale} min={0} max={1} onChange={set('grayscale')} reset={0} format={pct} />
        <Slider label="세피아" value={f.sepia} min={0} max={1} onChange={set('sepia')} reset={0} format={pct} />
      </Section>
      <Section title="효과">
        <Slider label="흐림" value={f.blur} min={0} max={30} step={0.1} onChange={set('blur')} reset={0} format={(v) => v.toFixed(1)} />
        <Slider label="비네팅" value={f.vignette} min={0} max={1} onChange={set('vignette')} reset={0} format={pct} />
      </Section>
    </>
  );
}

function MediaClipPanel({ c }: { c: Clip }) {
  const p = useStore((s) => s.project);
  const m = getMedia(p, c.mediaId);
  const track = p.tracks.find((t) => t.id === c.trackId);
  const visual = track?.kind === 'video' && m?.kind !== 'audio';
  const speeds = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
  return (
    <>
      <div className="insp-head">
        <div className="insp-title">{m?.name || '미디어'}</div>
        <div className="insp-sub">
          {formatTime(c.start, true)} – {formatTime(clipEnd(c), true)} · {c.duration.toFixed(2)}s
        </div>
      </div>
      {visual && <TransformPanel c={c} />}
      {visual && <TransitionSection c={c} />}
      {visual && <BgRemovalSection c={c} />}
      {m?.hasAudio && (
        <Section title="오디오">
          <Slider label="볼륨" value={c.volume} min={0} max={2} onChange={(v, l) => patchClip(c.id, { volume: v }, l)} reset={1} format={(v) => Math.round(v * 100) + '%'} />
        </Section>
      )}
      {m?.hasAudio && <AudioFxSection c={c} />}
      {m?.kind !== 'image' && (
        <Section title="속도">
          <div className="preset-chips">
            {speeds.map((s) => (
              <button key={s} className={'chip' + (Math.abs(c.speed - s) < 1e-3 ? ' on' : '')} onClick={() => st().commit((pp) => setClipSpeed(pp, c.id, s))}>
                {s}x
              </button>
            ))}
          </div>
          <Slider
            label="사용자 지정" value={c.speed} min={0.1} max={8} step={0.05}
            onChange={(v, live) => (live ? st().live((b) => setClipSpeed(b, c.id, v)) : st().commit((pp) => setClipSpeed(pp, c.id, v)))}
            reset={1} format={(v) => v.toFixed(2) + 'x'}
          />
        </Section>
      )}
      {m?.kind === 'image' && (
        <Section title="길이">
          <Slider label="표시 시간" value={c.duration} min={0.2} max={60} step={0.1} onChange={(v, l) => (l ? st().live((b) => trimClip(b, c.id, 'right', c.start + v)) : st().commit((pp) => trimClip(pp, c.id, 'right', c.start + v)))} format={(v) => v.toFixed(1) + 's'} />
        </Section>
      )}
      <FadePanel c={c} />
      {visual && <ColorPanel c={c} />}
    </>
  );
}

const TEXT_PRESETS: Array<{ name: string; style: Partial<TextStyle> }> = [
  { name: '기본', style: { color: '#ffffff', strokeColor: '#000000', strokeWidth: 6, bgOpacity: 0, shadow: true } },
  { name: '강조 노랑', style: { color: '#ffe14d', strokeColor: '#000000', strokeWidth: 8, bgOpacity: 0, shadow: true } },
  { name: '박스 자막', style: { color: '#ffffff', strokeWidth: 0, bgColor: '#000000', bgOpacity: 0.65, shadow: false } },
  { name: '흰 박스', style: { color: '#111111', strokeWidth: 0, bgColor: '#ffffff', bgOpacity: 0.95, shadow: false } },
  { name: '네온', style: { color: '#7df9ff', strokeColor: '#0047ff', strokeWidth: 4, bgOpacity: 0, shadow: true } },
  { name: '핑크 팝', style: { color: '#ffffff', strokeColor: '#ff2d87', strokeWidth: 10, bgOpacity: 0, shadow: false } },
  { name: '예능 빨강', style: { color: '#ff3b30', strokeColor: '#ffffff', strokeWidth: 9, bgOpacity: 0, shadow: true } },
];

function TextClipPanel({ c }: { c: Clip }) {
  const fontsAvail = useStore((s) => s.fonts);
  const fonts = useMemo(() => (fontsAvail.length ? fontsAvail : FALLBACK_FONTS), [fontsAvail]);
  const style = c.style!;
  const setS = (patch: Partial<TextStyle>, live = false) => patchClip(c.id, (cc) => ({ style: { ...cc.style!, ...patch } }), live);
  const sn = (k: keyof TextStyle) => (v: number, live: boolean) => setS({ [k]: v } as any, live);
  const applyAll = () => {
    st().commit((p) => ({
      ...p,
      clips: p.clips.map((x) => (x.subtitle && x.type === 'text' ? { ...x, style: { ...style }, transform: { ...x.transform, y: c.transform.y, x: c.transform.x, scale: c.transform.scale } } : x)),
    }));
    st().notify('모든 자막에 스타일을 적용했습니다');
  };
  return (
    <>
      <div className="insp-head">
        <div className="insp-title">{c.subtitle ? '자막' : '텍스트'}</div>
        <div className="insp-sub">
          {formatTime(c.start, true)} – {formatTime(clipEnd(c), true)}
        </div>
      </div>
      <Section title="내용">
        <TextArea value={c.text || ''} onCommit={(v) => patchClip(c.id, { text: v }, false)} />
        <Slider label="길이" value={c.duration} min={0.2} max={60} step={0.1} onChange={(v, l) => (l ? st().live((b) => trimClip(b, c.id, 'right', c.start + v)) : st().commit((pp) => trimClip(pp, c.id, 'right', c.start + v)))} format={(v) => v.toFixed(1) + 's'} />
        {c.subtitle && (
          <div className="row-btns">
            <button className="accent" onClick={applyAll}>이 스타일을 모든 자막에 적용</button>
          </div>
        )}
      </Section>
      <Section title="스타일 프리셋">
        <div className="preset-chips">
          {TEXT_PRESETS.map((pr) => (
            <button key={pr.name} className="chip" onClick={() => setS(pr.style)}>
              {pr.name}
            </button>
          ))}
        </div>
      </Section>
      <Section title="글꼴">
        <div className="ctl">
          <label>글꼴</label>
          <select value={style.fontFamily} onChange={(e) => setS({ fontFamily: e.target.value })} style={{ fontFamily: style.fontFamily }}>
            {!fonts.includes(style.fontFamily) && <option>{style.fontFamily}</option>}
            {fonts.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
        </div>
        <Slider label="크기" value={style.fontSize} min={8} max={400} step={1} onChange={sn('fontSize')} format={(v) => String(Math.round(v))} />
        <Color label="글자색" value={style.color} onChange={(v) => setS({ color: v })} />
        <div className="ctl toggles">
          <label>모양</label>
          <button className={'chip' + (style.bold ? ' on' : '')} onClick={() => setS({ bold: !style.bold })}><b>B</b></button>
          <button className={'chip' + (style.italic ? ' on' : '')} onClick={() => setS({ italic: !style.italic })}><i>I</i></button>
          <button className={'chip' + (style.shadow ? ' on' : '')} onClick={() => setS({ shadow: !style.shadow })}>그림자</button>
          {(['left', 'center', 'right'] as const).map((a) => (
            <button key={a} className={'chip' + (style.align === a ? ' on' : '')} onClick={() => setS({ align: a })}>
              {a === 'left' ? '왼쪽' : a === 'center' ? '가운데' : '오른쪽'}
            </button>
          ))}
        </div>
        <Slider label="줄 너비" value={style.maxWidth} min={0.2} max={1} onChange={sn('maxWidth')} format={(v) => Math.round(v * 100) + '%'} />
      </Section>
      <Section title="외곽선 · 배경">
        <Color label="외곽선 색" value={style.strokeColor} onChange={(v) => setS({ strokeColor: v })} />
        <Slider label="외곽선 두께" value={style.strokeWidth} min={0} max={30} step={0.5} onChange={sn('strokeWidth')} format={(v) => v.toFixed(1)} />
        <Color label="배경색" value={style.bgColor} onChange={(v) => setS({ bgColor: v })} />
        <Slider label="배경 불투명" value={style.bgOpacity} min={0} max={1} onChange={sn('bgOpacity')} format={(v) => Math.round(v * 100) + '%'} />
      </Section>
      <Section title="애니메이션">
        <div className="preset-chips">
          {([['none', '없음'], ['fade', '페이드'], ['pop', '팝'], ['slide', '슬라이드 업'], ['typewriter', '타자기']] as const).map(([k, n]) => (
            <button key={k} className={'chip' + (style.animation === k ? ' on' : '')} onClick={() => patchClip(c.id, (cc) => ({ style: { ...cc.style!, animation: k }, fadeIn: k !== 'none' && cc.fadeIn === 0 ? 0.3 : cc.fadeIn, fadeOut: k !== 'none' && cc.fadeOut === 0 ? 0.3 : cc.fadeOut }), false)}>
              {n}
            </button>
          ))}
        </div>
        {style.animation !== 'none' && (
          <>
            <Slider label="들어오기" value={c.fadeIn} min={0} max={Math.min(3, c.duration / 2)} step={0.05} onChange={(v, l) => patchClip(c.id, { fadeIn: v }, l)} format={(v) => v.toFixed(2) + 's'} />
            <Slider label="나가기" value={c.fadeOut} min={0} max={Math.min(3, c.duration / 2)} step={0.05} onChange={(v, l) => patchClip(c.id, { fadeOut: v }, l)} format={(v) => v.toFixed(2) + 's'} />
          </>
        )}
      </Section>
      <TransformPanel c={c} />
    </>
  );
}

function ProjectPanel() {
  const p = useStore((s) => s.project);
  const setP = (patch: Partial<Project>) => st().commit((pp) => ({ ...pp, ...patch }));
  return (
    <>
      <div className="insp-head">
        <div className="insp-title">프로젝트 설정</div>
        <div className="insp-sub">클립을 선택하면 속성을 편집할 수 있습니다</div>
      </div>
      <Section title="캔버스">
        <div className="ratio-grid">
          {ASPECT_PRESETS.map((a) => (
            <button key={a.id} className={'ratio-btn' + (a.width === p.width && a.height === p.height ? ' on' : '')} onClick={() => setP({ width: a.width, height: a.height })}>
              <span className="ratio-shape" style={{ aspectRatio: `${a.width}/${a.height}` }} />
              <span>{a.label}</span>
            </button>
          ))}
        </div>
        <div className="ctl">
          <label>해상도</label>
          <span className="value">{p.width} × {p.height}</span>
        </div>
        <div className="ctl">
          <label>프레임</label>
          <select value={p.fps} onChange={(e) => setP({ fps: Number(e.target.value) })}>
            {[24, 25, 30, 50, 60].map((f) => (
              <option key={f} value={f}>{f} fps</option>
            ))}
          </select>
        </div>
        <Color label="배경색" value={p.background} onChange={(v) => setP({ background: v })} />
      </Section>
      <Section title="단축키">
        <div className="shortcuts">
          <div><kbd>Space</kbd> 재생/일시정지</div>
          <div><kbd>S</kbd> 분할 · <kbd>B</kbd> 자르기 도구 · <kbd>V</kbd> 선택</div>
          <div><kbd>Q</kbd> 왼쪽 삭제 · <kbd>W</kbd> 오른쪽 삭제</div>
          <div><kbd>I</kbd>/<kbd>O</kbd> 구간 시작/끝 · <kbd>X</kbd> 구간 삭제</div>
          <div><kbd>Del</kbd> 삭제 · <kbd>Shift+Del</kbd> 당겨서 삭제</div>
          <div><kbd>Ctrl+Z</kbd> 실행 취소 · <kbd>Ctrl+Y</kbd> 다시 실행</div>
          <div><kbd>Ctrl+D</kbd> 복제</div>
          <div><kbd>←/→</kbd> 1프레임 · <kbd>Shift+←/→</kbd> 1초</div>
          <div><kbd>J/K/L</kbd> 뒤로/정지/앞으로</div>
          <div><kbd>Home/End</kbd> 처음/끝 · <kbd>+/-</kbd> 확대/축소</div>
          <div><kbd>Ctrl+S</kbd> 저장 · <kbd>Ctrl+E</kbd> 내보내기</div>
        </div>
      </Section>
    </>
  );
}

export function Inspector() {
  const selectedId = useStore((s) => s.selectedId);
  const clip = useStore((s) => s.project.clips.find((c) => c.id === s.selectedId));
  return (
    <div className="inspector">
      {!clip || !selectedId ? <ProjectPanel /> : clip.type === 'text' ? <TextClipPanel key={clip.id} c={clip} /> : <MediaClipPanel key={clip.id} c={clip} />}
    </div>
  );
}
