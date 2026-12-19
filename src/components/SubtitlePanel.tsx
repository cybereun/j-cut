import { useMemo, useRef, useState } from 'react';
import { st, useStore } from '../store/store';
import { api } from '../api';
import { renderTimelinePcm } from '../actions';
import { projectDuration, clipEnd } from '../core/timeline';
import { Cue, parseSrt, splitLongCues, toSrt } from '../core/srt';
import { cleanCues, insertCues, planChunks } from '../core/subtitles';
import { formatTime } from '../util';
import { Icon } from './Icon';
import { Clip } from '../core/types';

const MODELS = [
  { id: 'onnx-community/whisper-tiny', name: 'Tiny — 가장 빠름 (약 40MB)' },
  { id: 'onnx-community/whisper-base', name: 'Base — 권장 (약 80MB)' },
  { id: 'onnx-community/whisper-small', name: 'Small — 더 정확 (약 250MB)' },
  { id: 'onnx-community/whisper-large-v3-turbo', name: 'Large v3 Turbo — 최고 정확도 (GPU 권장, 약 1GB)' },
];
const LANGS = [
  ['korean', '한국어'],
  ['english', '영어'],
  ['japanese', '일본어'],
  ['chinese', '중국어'],
  ['spanish', '스페인어'],
  ['auto', '자동 감지'],
];

export function SubtitlePanel() {
  const project = useStore((s) => s.project);
  const time = useStore((s) => s.time);
  const [model, setModel] = useState(() => localStorage.getItem('jcut.model') || MODELS[1].id);
  const [lang, setLang] = useState(() => localStorage.getItem('jcut.lang') || 'korean');
  const [maxChars, setMaxChars] = useState(20);
  const [replace, setReplace] = useState(true);
  const workerRef = useRef<Worker | null>(null);

  const subs = useMemo(() => project.clips.filter((c) => c.type === 'text' && c.subtitle).sort((a, b) => a.start - b.start), [project.clips]);
  const activeId = subs.find((c) => time >= c.start && time < clipEnd(c))?.id;

  const generate = async () => {
    if (projectDuration(project) <= 0) return st().notify('먼저 영상을 타임라인에 추가하세요', 'error');
    localStorage.setItem('jcut.model', model);
    localStorage.setItem('jcut.lang', lang);
    let cancelled = false;
    const cancel = () => {
      cancelled = true;
      workerRef.current?.terminate();
      workerRef.current = null;
      st().set({ busy: null });
    };
    st().set({ busy: { label: '타임라인 오디오 추출 중…', progress: 0, cancel } });
    const off = api().onExportProgress((v) => st().busy && st().set({ busy: { ...st().busy!, progress: v } }));
    let pcm: Float32Array;
    try {
      pcm = await renderTimelinePcm(st().project);
    } catch (e: any) {
      off();
      st().set({ busy: null });
      return st().notify('오디오 추출 실패: ' + e.message, 'error');
    }
    off();
    if (cancelled) return;
    const chunks = planChunks(pcm);
    if (!chunks.length) {
      st().set({ busy: null });
      return st().notify('음성이 감지되지 않았습니다', 'error');
    }
    if (!workerRef.current) workerRef.current = new Worker(new URL('../workers/whisper.worker.ts', import.meta.url), { type: 'module' });
    const w = workerRef.current;
    st().set({ busy: { label: 'AI 모델 준비 중… (처음 한 번은 다운로드가 필요합니다)', progress: null, cancel } });
    const device = (navigator as any).gpu ? 'webgpu' : 'wasm';
    const result = await new Promise<Cue[] | null>((resolve) => {
      w.onmessage = (e) => {
        const m = e.data;
        if (cancelled) return resolve(null);
        if (m.type === 'download') st().set({ busy: { label: `AI 모델 다운로드 중… ${(m.loaded / 1048576).toFixed(0)} / ${(m.total / 1048576).toFixed(0)} MB`, progress: m.progress, cancel } });
        else if (m.type === 'ready') st().set({ busy: { label: `음성 인식 중… (${m.device === 'webgpu' ? 'GPU' : 'CPU'})`, progress: 0, cancel } });
        else if (m.type === 'notice') st().notify(m.text);
        else if (m.type === 'progress') st().set({ busy: { label: `음성 인식 중… ${m.partial?.[m.partial.length - 1]?.text ?? ''}`, progress: m.progress, cancel } });
        else if (m.type === 'result') resolve(m.cues);
        else if (m.type === 'error') {
          const net = /fetch|network|ERR_/i.test(m.message);
          st().notify(net ? '자막 생성 실패: AI 모델을 내려받지 못했습니다. 인터넷 연결을 확인하세요 (최초 1회만 필요).' : '자막 생성 실패: ' + m.message, 'error');
          resolve(null);
        }
      };
      w.onerror = (e) => {
        st().notify('자막 워커 오류: ' + e.message, 'error');
        resolve(null);
      };
      const copy = pcm.slice();
      w.postMessage({ type: 'transcribe', model, language: lang, audio: copy, chunks, device }, [copy.buffer]);
    });
    st().set({ busy: null });
    if (!result || cancelled) return;
    const cues = splitLongCues(cleanCues(result), maxChars);
    st().commit((p) => insertCues(p, cues, replace));
    st().notify(`자막 ${cues.length}개를 만들었습니다`);
  };

  const importSrt = async () => {
    const path = await api().openFileDialog({ title: 'SRT 자막 가져오기', filters: [{ name: '자막', extensions: ['srt', 'vtt'] }] });
    if (!path) return;
    const cues = parseSrt(await api().readText(path));
    if (!cues.length) return st().notify('자막을 읽을 수 없습니다', 'error');
    st().commit((p) => insertCues(p, cues, replace));
    st().notify(`자막 ${cues.length}개를 가져왔습니다`);
  };
  const exportSrt = async () => {
    if (!subs.length) return;
    const path = await api().saveDialog({ title: 'SRT 내보내기', defaultPath: (project.name || 'subtitles') + '.srt', filters: [{ name: 'SRT', extensions: ['srt'] }] });
    if (!path) return;
    await api().writeText(path, toSrt(subs.map((c) => ({ start: c.start, end: clipEnd(c), text: c.text || '' }))));
    st().notify('SRT 파일을 저장했습니다');
  };
  const addManual = () => {
    st().commit((p) => insertCues(p, [{ start: st().time, end: st().time + 2, text: '자막' }], false));
  };

  return (
    <div className="panel sub-panel">
      <div className="panel-head">
        <h3>자동 자막 (AI)</h3>
      </div>
      <div className="form">
        <div className="ctl">
          <label>언어</label>
          <select value={lang} onChange={(e) => setLang(e.target.value)}>
            {LANGS.map(([v, n]) => (
              <option key={v} value={v}>{n}</option>
            ))}
          </select>
        </div>
        <div className="ctl">
          <label>AI 모델</label>
          <select value={model} onChange={(e) => setModel(e.target.value)}>
            {MODELS.map((m) => (
              <option key={m.id} value={m.id}>{m.name}</option>
            ))}
          </select>
        </div>
        <div className="ctl">
          <label>한 줄 최대 글자</label>
          <input className="num" type="number" min={8} max={60} value={maxChars} onChange={(e) => setMaxChars(Number(e.target.value) || 20)} />
        </div>
        <label className="check">
          <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} /> 기존 자막 교체
        </label>
        <button className="accent big-btn" onClick={generate}>
          <Icon name="sparkle" size={16} /> 자동 자막 생성
        </button>
        <div className="row-btns">
          <button onClick={importSrt}>SRT 가져오기</button>
          <button onClick={exportSrt} disabled={!subs.length}>SRT 내보내기</button>
          <button onClick={addManual}>+ 직접 추가</button>
        </div>
      </div>
      <div className="cue-head">
        <span>자막 {subs.length}개</span>
        {subs.length > 0 && (
          <button
            className="text-btn"
            onClick={() => confirm('모든 자막을 삭제할까요?') && st().commit((p) => ({ ...p, clips: p.clips.filter((c) => !c.subtitle) }))}
          >
            모두 삭제
          </button>
        )}
      </div>
      <div className="cue-list">
        {subs.map((c) => (
          <CueRow key={c.id} c={c} active={c.id === activeId} />
        ))}
      </div>
    </div>
  );
}

function CueRow({ c, active }: { c: Clip; active: boolean }) {
  const [text, setText] = useState<string | null>(null);
  return (
    <div className={'cue' + (active ? ' active' : '')}>
      <button className="cue-time" onClick={() => st().set({ time: c.start + 0.001, selectedId: c.id, playing: false })}>
        {formatTime(c.start, true)}
      </button>
      <input
        value={text ?? c.text ?? ''}
        onFocus={() => st().set({ time: c.start + 0.001, selectedId: c.id, playing: false })}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          if (text !== null && text !== c.text) st().commit((p) => ({ ...p, clips: p.clips.map((x) => (x.id === c.id ? { ...x, text } : x)) }));
          setText(null);
        }}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
      <button className="mini-i" title="삭제" onClick={() => st().commit((p) => ({ ...p, clips: p.clips.filter((x) => x.id !== c.id) }))}>
        <Icon name="close" size={12} />
      </button>
    </div>
  );
}
