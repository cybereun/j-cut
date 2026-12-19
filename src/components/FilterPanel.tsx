import { st, useStore } from '../store/store';
import { FILTER_PRESETS, applyPreset, cssApprox } from '../core/effects';
import { getMedia } from '../core/timeline';

export function FilterPanel() {
  const project = useStore((s) => s.project);
  const selectedId = useStore((s) => s.selectedId);
  const runtime = useStore((s) => s.runtime);
  const sel = project.clips.find((c) => c.id === selectedId && c.type === 'media');
  const m = sel ? getMedia(project, sel.mediaId) : project.media.find((x) => x.kind !== 'audio');
  const thumb = m ? runtime[m.id]?.thumb : undefined;
  const visual = (c: typeof sel) => !!c && c.type === 'media' && getMedia(project, c.mediaId)?.kind !== 'audio' && project.tracks.find((t) => t.id === c.trackId)?.kind === 'video';

  const apply = (id: string, all: boolean) => {
    const pr = FILTER_PRESETS.find((p) => p.id === id)!;
    if (!all && !visual(sel)) return st().notify('필터를 적용할 영상 클립을 선택하세요', 'error');
    st().commit((p) => ({
      ...p,
      clips: p.clips.map((c) => ((all ? visual(c) : c.id === sel!.id) ? { ...c, filters: applyPreset(pr) } : c)),
    }));
  };

  return (
    <div className="panel">
      <div className="panel-head">
        <h3>필터</h3>
      </div>
      <div className="hint">{visual(sel) ? '클릭: 선택한 클립에 적용 · 우클릭: 모든 영상 클립에 적용' : '타임라인에서 영상 클립을 선택하세요 (우클릭하면 전체 적용)'}</div>
      <div className="filter-grid">
        {FILTER_PRESETS.map((pr) => (
          <button
            key={pr.id}
            className="filter-item"
            onClick={() => apply(pr.id, false)}
            onContextMenu={(e) => {
              e.preventDefault();
              apply(pr.id, true);
              st().notify(`'${pr.name}' 필터를 모든 영상 클립에 적용했습니다`);
            }}
          >
            <div className="fthumb" style={{ backgroundImage: thumb ? `url(${thumb})` : undefined, filter: cssApprox(applyPreset(pr)) }} />
            <span>{pr.name}</span>
          </button>
        ))}
      </div>
      <div className="hint">세부 색 보정(밝기·대비·채도·색온도·흐림·비네팅)은 오른쪽 속성 패널에서 조절할 수 있어요.</div>
    </div>
  );
}
