import { useMemo, useState } from 'react';
import { api } from '../api';
import { useStore } from '../store/store';
import { importFiles, addToTimelineAtEnd, removeMedia, addText } from '../actions';
import { formatTime } from '../util';
import { Icon } from './Icon';

export function MediaPanel() {
  const media = useStore((s) => s.project.media);
  const runtime = useStore((s) => s.runtime);
  const clips = useStore((s) => s.project.clips);
  const used = useMemo(() => new Set(clips.map((c) => c.mediaId)), [clips]);
  const [over, setOver] = useState(false);

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setOver(false);
    const paths = [...e.dataTransfer.files].map((f) => api().pathForFile(f)).filter(Boolean);
    if (paths.length) importFiles(paths);
  };

  return (
    <div
      className={'panel media-panel' + (over ? ' over' : '')}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setOver(true);
        }
      }}
      onDragLeave={() => setOver(false)}
      onDrop={onDrop}
    >
      <div className="panel-head">
        <h3>미디어</h3>
        <button className="accent" onClick={async () => importFiles(await api().openMediaDialog())}>
          <Icon name="plus" size={14} /> 가져오기
        </button>
      </div>
      {media.length === 0 ? (
        <div className="dropzone" onClick={async () => importFiles(await api().openMediaDialog())}>
          <Icon name="media" size={36} />
          <div>영상·음악·이미지 파일을 여기에 끌어다 놓으세요</div>
          <small>MP4, MOV, MKV, WEBM, MP3, WAV, PNG, JPG …</small>
        </div>
      ) : (
        <div className="media-grid">
          {media.map((m) => {
            const rt = runtime[m.id] || {};
            return (
              <div
                key={m.id}
                className={'media-item' + (rt.error ? ' err' : '')}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData('application/x-jcut-media', m.id);
                  e.dataTransfer.effectAllowed = 'copy';
                }}
                onDoubleClick={() => addToTimelineAtEnd(m)}
                title={`${m.name}\n${m.width ? m.width + '×' + m.height + ' · ' : ''}${formatTime(m.duration)}\n더블클릭: 타임라인에 추가`}
              >
                <div className="thumb">
                  {rt.thumb ? <img src={rt.thumb} alt="" draggable={false} /> : <Icon name={m.kind === 'audio' ? 'audio' : 'media'} size={28} />}
                  {m.kind !== 'image' && <span className="dur">{formatTime(m.duration)}</span>}
                  {used.has(m.id) && <span className="used">사용됨</span>}
                  {rt.proxyProgress !== undefined && (
                    <div className="proxy">
                      프록시 생성 {Math.round(rt.proxyProgress * 100)}%
                      <div className="bar"><div style={{ width: `${rt.proxyProgress * 100}%` }} /></div>
                    </div>
                  )}
                  <button className="add" title="타임라인에 추가" onClick={() => addToTimelineAtEnd(m)}>
                    <Icon name="plus" size={14} />
                  </button>
                  <button
                    className="del"
                    title="미디어 삭제"
                    onClick={() => {
                      if (used.has(m.id) && !confirm('타임라인에서 사용 중인 클립도 함께 삭제됩니다. 계속할까요?')) return;
                      removeMedia(m.id);
                    }}
                  >
                    <Icon name="close" size={12} />
                  </button>
                </div>
                <div className="name">{rt.error ? '⚠ ' + rt.error : m.name}</div>
              </div>
            );
          })}
        </div>
      )}
      <div className="hint">팁: 미디어를 타임라인으로 끌어다 원하는 트랙·위치에 놓을 수 있어요.</div>
    </div>
  );
}

export function TextPanel() {
  const presets = [
    { name: '기본 텍스트', text: '텍스트를 입력하세요', style: {} },
    { name: '큰 제목', text: '제목', style: { fontSize: 140, strokeWidth: 0, shadow: true, animation: 'pop' } },
    { name: '강조 노랑', text: '여기가 포인트!', style: { color: '#ffe14d', strokeColor: '#000000', strokeWidth: 9, animation: 'pop' } },
    { name: '박스 자막', text: '박스 자막', style: { color: '#ffffff', strokeWidth: 0, bgOpacity: 0.65, shadow: false, animation: 'fade' } },
    { name: '네온', text: 'NEON', style: { color: '#7df9ff', strokeColor: '#0047ff', strokeWidth: 4, fontSize: 120, animation: 'fade' } },
    { name: '예능 빨강', text: '대박!!', style: { color: '#ff3b30', strokeColor: '#ffffff', strokeWidth: 10, fontSize: 130, animation: 'pop' } },
    { name: '타자기', text: '한 글자씩 나타나는 문장', style: { animation: 'typewriter', strokeWidth: 0, bgOpacity: 0.5 } },
    { name: '슬라이드 업', text: '아래에서 올라와요', style: { animation: 'slide' } },
  ];
  return (
    <div className="panel">
      <div className="panel-head">
        <h3>텍스트</h3>
      </div>
      <div className="text-presets">
        {presets.map((p) => {
          const s: any = p.style;
          return (
            <button
              key={p.name}
              className="text-preset"
              onClick={() => addText(p.text, p.style)}
              style={{
                color: s.color || '#fff',
                WebkitTextStroke: s.strokeWidth === 0 ? undefined : `1.5px ${s.strokeColor || '#000'}`,
                background: s.bgOpacity ? `rgba(0,0,0,${s.bgOpacity})` : undefined,
              }}
            >
              {p.name}
            </button>
          );
        })}
      </div>
      <div className="hint">플레이헤드 위치에 텍스트가 추가됩니다. 미리보기 화면에서 끌어서 위치를 옮길 수 있어요.</div>
    </div>
  );
}

