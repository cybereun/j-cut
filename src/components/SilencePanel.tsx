import { useEffect, useMemo, useRef, useState } from 'react';
import { st, useStore } from '../store/store';
import { applySilenceRemoval, getMedia } from '../core/timeline';
import { DEFAULT_SILENCE, detectSilences, LEVEL_STEP, SilenceOptions, suggestThreshold, totalLength } from '../core/silence';
import { Section, Slider } from './Controls';
import { Icon } from './Icon';
import { Clip } from '../core/types';

export function SilencePanel() {
  const project = useStore((s) => s.project);
  const runtime = useStore((s) => s.runtime);
  const selectedId = useStore((s) => s.selectedId);
  const [opt, setOpt] = useState<SilenceOptions>(DEFAULT_SILENCE);
  const [scope, setScope] = useState<'selected' | 'track'>('track');

  // 대상 클립
  const targets: Clip[] = useMemo(() => {
    const sel = project.clips.find((c) => c.id === selectedId && c.type === 'media');
    const withAudio = (c: Clip) => {
      const m = getMedia(project, c.mediaId);
      return c.type === 'media' && !!m && m.hasAudio;
    };
    if (scope === 'selected') return sel && withAudio(sel) ? [sel] : [];
    const trackId = sel?.trackId || [...project.tracks].reverse().find((t) => t.kind === 'video' && project.clips.some((c) => c.trackId === t.id))?.id || project.tracks.find((t) => t.kind === 'audio')?.id;
    return project.clips.filter((c) => c.trackId === trackId && withAudio(c)).sort((a, b) => a.start - b.start);
  }, [project, selectedId, scope]);

  const loading = targets.some((c) => !runtime[c.mediaId!]?.levels);

  // 대상 클립 구간의 음량으로 임계값 자동 설정 (사용자가 직접 바꾸기 전까지)
  const touched = useRef(false);
  const targetLevels = useMemo(() => {
    const parts: number[] = [];
    for (const c of targets) {
      const lv = runtime[c.mediaId!]?.levels;
      if (!lv) return null;
      const i0 = Math.max(0, Math.floor(c.in / LEVEL_STEP));
      const i1 = Math.min(lv.length, Math.ceil((c.in + c.duration * c.speed) / LEVEL_STEP));
      for (let i = i0; i < i1; i++) parts.push(lv[i]);
    }
    return parts.length ? parts : null;
  }, [targets, runtime]);
  useEffect(() => {
    if (!touched.current && targetLevels) setOpt((o) => ({ ...o, thresholdDb: suggestThreshold(targetLevels) }));
  }, [targetLevels]);

  const ranges = useMemo(() => {
    const out: Record<string, Array<[number, number]>> = {};
    const cache = new Map<string, Array<[number, number]>>();
    for (const c of targets) {
      const lv = runtime[c.mediaId!]?.levels;
      if (!lv) continue;
      if (!cache.has(c.mediaId!)) cache.set(c.mediaId!, detectSilences(lv, opt));
      const a0 = c.in;
      const a1 = c.in + c.duration * c.speed;
      out[c.id] = cache.get(c.mediaId!)!.map(([a, b]) => [Math.max(a, a0), Math.min(b, a1)] as [number, number]).filter(([a, b]) => b - a > 0.01);
    }
    return out;
  }, [targets, runtime, opt]);

  useEffect(() => {
    st().set({ silencePreview: { clipIds: targets.map((c) => c.id), ranges } });
  }, [ranges, targets]);
  useEffect(() => () => st().set({ silencePreview: null }), []);

  const removed = targets.reduce((s, c) => s + totalLength(ranges[c.id] || []) / c.speed, 0);
  const total = targets.reduce((s, c) => s + c.duration, 0);
  const count = Object.values(ranges).reduce((s, r) => s + r.length, 0);

  const auto = () => {
    touched.current = false;
    if (targetLevels) setOpt({ ...opt, thresholdDb: suggestThreshold(targetLevels) });
  };

  const apply = () => {
    if (!count) return;
    st().commit((p) => {
      let np = p;
      for (const c of targets) if (ranges[c.id]?.length) np = applySilenceRemoval(np, c.id, ranges[c.id]);
      return np;
    });
    st().notify(`무음 ${count}개 구간 (${removed.toFixed(1)}초)을 잘라냈습니다`);
  };

  const first = targets[0];
  return (
    <div className="panel">
      <div className="panel-head">
        <h3>스마트 컷 · 무음 제거</h3>
      </div>
      <div className="seg-ctl">
        <button className={scope === 'track' ? 'on' : ''} onClick={() => setScope('track')}>트랙 전체</button>
        <button className={scope === 'selected' ? 'on' : ''} onClick={() => setScope('selected')}>선택한 클립</button>
      </div>
      {targets.length === 0 ? (
        <div className="empty-note">{scope === 'selected' ? '소리가 있는 클립을 타임라인에서 선택하세요.' : '먼저 소리가 있는 영상을 타임라인에 추가하세요.'}</div>
      ) : (
        <>
          {first && runtime[first.mediaId!]?.levels && <LevelGraph clip={first} levels={runtime[first.mediaId!]!.levels!} ranges={ranges[first.id] || []} threshold={opt.thresholdDb} />}
          <Section title="감지 설정" right={<button className="text-btn" onClick={auto} title="음량 분포로 임계값 자동 설정"><Icon name="wand" size={13} /> 자동</button>}>
            <Slider label="무음 기준" value={opt.thresholdDb} min={-70} max={-10} step={1} onChange={(v) => { touched.current = true; setOpt({ ...opt, thresholdDb: v }); }} format={(v) => v + ' dB'} />
            <Slider label="최소 무음 길이" value={opt.minSilence} min={0.1} max={3} step={0.05} onChange={(v) => setOpt({ ...opt, minSilence: v })} format={(v) => v.toFixed(2) + 's'} />
            <Slider label="앞뒤 여유" value={opt.padding} min={0} max={0.6} step={0.01} onChange={(v) => setOpt({ ...opt, padding: v })} format={(v) => v.toFixed(2) + 's'} />
            <Slider label="잡음 무시" value={opt.minSound} min={0} max={0.5} step={0.01} onChange={(v) => setOpt({ ...opt, minSound: v })} format={(v) => v.toFixed(2) + 's'} />
          </Section>
          <div className="stats">
            {loading ? (
              <span>오디오 분석 중…</span>
            ) : (
              <>
                <div><b>{count}</b>개 무음 구간</div>
                <div><b>{removed.toFixed(1)}</b>초 제거 ({total ? Math.round((removed / total) * 100) : 0}%)</div>
                <div>결과 길이 <b>{(total - removed).toFixed(1)}</b>초</div>
              </>
            )}
          </div>
          <button className="accent big-btn" disabled={!count || loading} onClick={apply}>
            <Icon name="scissors" size={16} /> 무음 구간 잘라내기
          </button>
          <div className="hint">타임라인의 빨간 줄무늬가 잘릴 구간입니다. 말소리가 잘리면 ‘무음 기준’을 낮추거나(왼쪽으로) ‘앞뒤 여유’를 늘리세요. 적용 후에도 Ctrl+Z 로 되돌릴 수 있어요.</div>
        </>
      )}
    </div>
  );
}

function LevelGraph({ clip, levels, ranges, threshold }: { clip: Clip; levels: Float32Array; ranges: Array<[number, number]>; threshold: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!;
    const W = (c.width = c.clientWidth * 2);
    const H = (c.height = 140);
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#16181d';
    ctx.fillRect(0, 0, W, H);
    const a = clip.in;
    const b = clip.in + clip.duration * clip.speed;
    const i0 = Math.floor(a / LEVEL_STEP);
    const i1 = Math.min(levels.length, Math.ceil(b / LEVEL_STEP));
    const per = Math.max(1, (i1 - i0) / W);
    const y = (db: number) => H - ((Math.max(-70, db) + 70) / 70) * H;
    ctx.fillStyle = 'rgba(255,70,90,0.28)';
    for (const [s, e] of ranges) ctx.fillRect(((s - a) / (b - a)) * W, 0, ((e - s) / (b - a)) * W, H);
    ctx.fillStyle = '#5fd3a5';
    for (let x = 0; x < W; x++) {
      const s = Math.floor(i0 + x * per);
      let mx = -100;
      for (let i = s; i < s + per && i < i1; i++) mx = Math.max(mx, levels[i]);
      ctx.fillRect(x, y(mx), 1, H - y(mx));
    }
    ctx.strokeStyle = '#ffcc33';
    ctx.setLineDash([6, 4]);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, y(threshold));
    ctx.lineTo(W, y(threshold));
    ctx.stroke();
  }, [clip, levels, ranges, threshold]);
  return <canvas ref={ref} className="level-graph" />;
}
