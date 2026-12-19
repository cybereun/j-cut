import { useEffect, useState } from 'react';
import { st, useStore, LeftTab } from './store/store';
import { Preview, togglePlay } from './components/Preview';
import { Timeline } from './components/Timeline';
import { Inspector } from './components/Inspector';
import { MediaPanel, TextPanel } from './components/MediaPanel';
import { SilencePanel } from './components/SilencePanel';
import { SubtitlePanel } from './components/SubtitlePanel';
import { FilterPanel } from './components/FilterPanel';
import { TransitionPanel } from './components/FxPanels';
import { ensureAllAudioFx, initFxListeners } from './fxActions';
import { ExportDialog } from './components/ExportDialog';
import { Icon } from './components/Icon';
import { api } from './api';
import { cutMarkedRange, deleteSide, setMark, deleteSelected, duplicateSelected, loadProjectText, newProject, openProject, saveProject, serialize, splitAtPlayhead, importFiles } from './actions';
import { clamp, isTyping } from './util';
import { projectDuration } from './core/timeline';

const TABS: Array<{ id: LeftTab; label: string; icon: string }> = [
  { id: 'media', label: '미디어', icon: 'media' },
  { id: 'text', label: '텍스트', icon: 'text' },
  { id: 'subtitle', label: '자막', icon: 'cc' },
  { id: 'silence', label: '무음 컷', icon: 'scissors' },
  { id: 'transition', label: '전환', icon: 'transition' },
  { id: 'filter', label: '필터', icon: 'filter' },
];

function useShortcuts() {
  useEffect(() => {
    let jkl = 0;
    let jklTimer: any;
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e)) return;
      const s = st();
      const ctrl = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      const dur = projectDuration(s.project);
      const fr = 1 / s.project.fps;
      if (ctrl && k === 'z' && !e.shiftKey) return e.preventDefault(), s.undo();
      if (ctrl && (k === 'y' || (k === 'z' && e.shiftKey))) return e.preventDefault(), s.redo();
      if (ctrl && k === 's') return e.preventDefault(), saveProject(e.shiftKey);
      if (ctrl && k === 'o') return e.preventDefault(), openProject();
      if (ctrl && k === 'e') return e.preventDefault(), s.set({ exportOpen: true });
      if (ctrl && k === 'd') return e.preventDefault(), duplicateSelected();
      if (ctrl && k === 'b') return e.preventDefault(), splitAtPlayhead();
      if (ctrl && k === 'i') return e.preventDefault(), api().openMediaDialog().then((p) => importFiles(p));
      if (ctrl) return;
      switch (e.key) {
        case ' ':
          e.preventDefault();
          togglePlay();
          break;
        case 's':
        case 'S':
          splitAtPlayhead();
          break;
        case 'Delete':
        case 'Backspace':
          if (!s.selectedId && s.markIn !== null && s.markOut !== null) cutMarkedRange();
          else deleteSelected(e.shiftKey);
          break;
        case 'b':
        case 'B':
          s.set({ tool: s.tool === 'blade' ? 'select' : 'blade' });
          break;
        case 'v':
        case 'V':
          s.set({ tool: 'select' });
          break;
        case 'q':
        case 'Q':
          deleteSide('left');
          break;
        case 'w':
        case 'W':
          deleteSide('right');
          break;
        case 'i':
        case 'I':
          setMark('in');
          break;
        case 'o':
        case 'O':
          setMark('out');
          break;
        case 'x':
        case 'X':
          cutMarkedRange();
          break;
        case 'ArrowLeft':
          e.preventDefault();
          s.set({ time: clamp(s.time - (e.shiftKey ? 1 : fr), 0, dur), playing: false });
          break;
        case 'ArrowRight':
          e.preventDefault();
          s.set({ time: clamp(s.time + (e.shiftKey ? 1 : fr), 0, dur), playing: false });
          break;
        case 'Home':
          s.set({ time: 0 });
          break;
        case 'End':
          s.set({ time: dur });
          break;
        case '+':
        case '=':
          s.set({ pps: clamp(s.pps * 1.3, 2, 600) });
          break;
        case '-':
          s.set({ pps: clamp(s.pps / 1.3, 2, 600) });
          break;
        case 'n':
        case 'N':
          s.set({ snap: !s.snap });
          break;
        case 'Escape':
          s.set({ selectedId: null, tool: 'select', markIn: null, markOut: null });
          break;
        case 'k':
        case 'K':
          s.set({ playing: false });
          break;
        case 'l':
        case 'L':
          if (!s.playing) togglePlay();
          break;
        case 'j':
        case 'J':
          // 뒤로 빠르게 탐색 (누를 때마다 가속)
          s.set({ playing: false });
          jkl = Math.min(jkl + 1, 4);
          s.set({ time: Math.max(0, s.time - jkl) });
          clearTimeout(jklTimer);
          jklTimer = setTimeout(() => (jkl = 0), 600);
          break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

function useAutosave() {
  useEffect(() => {
    const iv = setInterval(() => {
      const s = st();
      if (s.dirty && s.project.clips.length) api().autosaveWrite(serialize(s.project)).catch(() => {});
    }, 20000);
    const off = api().onBeforeClose(async () => {
      const s = st();
      if (s.dirty && s.project.clips.length) {
        await api().autosaveWrite(serialize(s.project)).catch(() => {});
        if (!confirm('저장하지 않은 변경 사항이 있습니다.\n종료할까요? (작업은 자동 저장되어 다음 실행 시 복구할 수 있습니다)')) return;
      } else await api().autosaveWrite('').catch(() => {});
      api().closeApp();
    });
    return () => {
      clearInterval(iv);
      off();
    };
  }, []);
}

function useFonts() {
  useEffect(() => {
    const q = (window as any).queryLocalFonts;
    if (!q) return;
    q()
      .then((list: Array<{ family: string }>) => {
        const fams = [...new Set(list.map((f) => f.family))].sort((a, b) => {
          const ka = /[가-힣]/.test(a) || /Gothic|Myeongjo|Nanum|Noto Sans KR|Malgun|Gulim|Batang|Dotum/i.test(a) ? 0 : 1;
          const kb = /[가-힣]/.test(b) || /Gothic|Myeongjo|Nanum|Noto Sans KR|Malgun|Gulim|Batang|Dotum/i.test(b) ? 0 : 1;
          return ka - kb || a.localeCompare(b);
        });
        if (fams.length) st().set({ fonts: fams });
      })
      .catch(() => {});
  }, []);
}

function BusyOverlay() {
  const busy = useStore((s) => s.busy);
  if (!busy) return null;
  return (
    <div className="modal-back busy">
      <div className="busy-box">
        <div className="busy-label">{busy.label}</div>
        <div className={'bar big' + (busy.progress === null ? ' indet' : '')}>
          <div style={{ width: busy.progress === null ? '30%' : `${Math.round(busy.progress * 100)}%` }} />
        </div>
        {busy.progress !== null && <div className="pct">{Math.round(busy.progress * 100)}%</div>}
        {busy.cancel && (
          <button onClick={busy.cancel} className="cancel">
            취소
          </button>
        )}
      </div>
    </div>
  );
}

function Toast() {
  const t = useStore((s) => s.toast);
  if (!t) return null;
  return <div className={'toast ' + t.kind}>{t.text}</div>;
}

function RestoreBanner() {
  const [content, setContent] = useState<string | null>(null);
  useEffect(() => {
    api()
      .autosaveRead()
      .then((c) => c && c.length > 10 && setContent(c))
      .catch(() => {});
  }, []);
  if (!content) return null;
  return (
    <div className="restore">
      이전에 저장되지 않은 작업이 있습니다.
      <button className="accent" onClick={() => (loadProjectText(content, null), setContent(null), st().set({ dirty: true }))}>
        복구
      </button>
      <button onClick={() => (setContent(null), api().autosaveWrite(''))}>무시</button>
    </div>
  );
}

export function App() {
  const tab = useStore((s) => s.leftTab);
  const exportOpen = useStore((s) => s.exportOpen);
  const name = useStore((s) => s.project.name);
  const path = useStore((s) => s.projectPath);
  const dirty = useStore((s) => s.dirty);
  const canUndo = useStore((s) => s.past.length > 0);
  const canRedo = useStore((s) => s.future.length > 0);
  useShortcuts();
  useAutosave();
  useFonts();
  // 잡음 제거 클립의 미리듣기 처리본 준비 (프로젝트 열기·실행 취소 포함)
  const project = useStore((s) => s.project);
  useEffect(() => initFxListeners(), []);
  useEffect(() => ensureAllAudioFx(project), [project]);

  useEffect(() => {
    document.title = `${dirty ? '● ' : ''}${path ? path.split(/[\\/]/).pop() : name} — J-Cut`;
  }, [dirty, path, name]);

  return (
    <div className="app">
      <header className="topbar">
        <div className="logo">
          <span className="logo-mark">J</span>
          <span>J-Cut</span>
        </div>
        <div className="menu">
          <button onClick={newProject} title="새 프로젝트">
            <Icon name="new" size={15} /> 새로 만들기
          </button>
          <button onClick={openProject} title="열기 (Ctrl+O)">
            <Icon name="folder" size={15} /> 열기
          </button>
          <button onClick={() => saveProject()} title="저장 (Ctrl+S)">
            <Icon name="save" size={15} /> 저장
          </button>
          <button className="icon" disabled={!canUndo} onClick={() => st().undo()} title="실행 취소 (Ctrl+Z)">
            <Icon name="undo" size={16} />
          </button>
          <button className="icon" disabled={!canRedo} onClick={() => st().redo()} title="다시 실행 (Ctrl+Y)">
            <Icon name="redo" size={16} />
          </button>
        </div>
        <div className="title">
          {path ? path.split(/[\\/]/).pop() : name}
          {dirty && <span className="dot">●</span>}
        </div>
        <button className="export-btn" onClick={() => st().set({ exportOpen: true })} title="내보내기 (Ctrl+E)">
          <Icon name="export" size={16} /> 내보내기
        </button>
      </header>
      <RestoreBanner />
      <div className="main">
        <nav className="tabs">
          {TABS.map((t) => (
            <button key={t.id} className={tab === t.id ? 'on' : ''} onClick={() => st().set({ leftTab: t.id })}>
              <Icon name={t.icon} size={20} />
              <span>{t.label}</span>
            </button>
          ))}
        </nav>
        <aside className="left">
          {tab === 'media' && <MediaPanel />}
          {tab === 'text' && <TextPanel />}
          {tab === 'subtitle' && <SubtitlePanel />}
          {tab === 'silence' && <SilencePanel />}
          {tab === 'transition' && <TransitionPanel />}
          {tab === 'filter' && <FilterPanel />}
        </aside>
        <section className="center">
          <Preview />
        </section>
        <aside className="right">
          <Inspector />
        </aside>
      </div>
      <Timeline />
      {exportOpen && <ExportDialog />}
      <BusyOverlay />
      <Toast />
    </div>
  );
}
