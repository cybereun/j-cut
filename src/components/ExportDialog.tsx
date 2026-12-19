import { useEffect, useState } from 'react';
import { api } from '../api';
import { st, useStore } from '../store/store';
import { runExport } from '../actions';
import { projectDuration } from '../core/timeline';
import { ExportFormat, Quality } from '../core/exportGraph';
import { formatTime } from '../util';
import { Icon } from './Icon';

const ENC_NAMES: Record<string, string> = {
  libx264: 'H.264 (CPU, 호환성 최고)',
  h264_nvenc: 'H.264 NVIDIA GPU (빠름)',
  h264_qsv: 'H.264 Intel GPU (빠름)',
  h264_amf: 'H.264 AMD GPU (빠름)',
  hevc_nvenc: 'H.265 NVIDIA GPU (고효율)',
  libx265: 'H.265 (CPU, 고효율)',
};

let encCache: string[] | null = null;

export function ExportDialog() {
  const project = useStore((s) => s.project);
  const [format, setFormat] = useState<ExportFormat>('mp4');
  const [res, setRes] = useState<number>(Math.min(project.width, project.height));
  const [fps, setFps] = useState(project.fps);
  const [quality, setQuality] = useState<Quality>('high');
  const [encoders, setEncoders] = useState<string[]>(encCache || ['libx264']);
  const [encoder, setEncoder] = useState(() => localStorage.getItem('jcut.encoder') || 'libx264');
  const [done, setDone] = useState<string | null>(null);
  const [started, setStarted] = useState<number | null>(null);
  const duration = projectDuration(project);

  useEffect(() => {
    if (encCache) return;
    api().encoders().then((e) => {
      encCache = e;
      setEncoders(e);
      // GPU 가 있으면 기본값으로 추천
      if (!localStorage.getItem('jcut.encoder')) {
        const gpu = e.find((x) => /h264_(nvenc|qsv|amf)/.test(x));
        if (gpu) setEncoder(gpu);
      }
    });
  }, []);

  const short = Math.min(project.width, project.height);
  const options = [...new Set([short, 2160, 1440, 1080, 720, 480])].sort((a, b) => b - a);
  const scale = res / short;
  const W = Math.round((project.width * scale) / 2) * 2;
  const H = Math.round((project.height * scale) / 2) * 2;
  const mbps = format === 'mp4' ? ((W * H * fps) / (1920 * 1080 * 30)) * (quality === 'high' ? 12 : quality === 'medium' ? 7 : 4) : format === 'mp3' ? 0.32 : 1.5;
  const estMB = (mbps * duration) / 8;

  const start = async () => {
    const ext = format;
    const path = await api().saveDialog({
      title: '내보내기',
      defaultPath: (project.name || 'J-Cut') + '.' + ext,
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    });
    if (!path) return;
    localStorage.setItem('jcut.encoder', encoder);
    setStarted(Date.now());
    const ok = await runExport({ width: W, height: H, fps, quality, encoder: encoders.includes(encoder) ? encoder : 'libx264', format, output: path });
    setStarted(null);
    if (ok) setDone(path);
  };

  const close = () => st().set({ exportOpen: false });

  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && !started && close()}>
      <div className="modal">
        <div className="modal-head">
          <h2>내보내기</h2>
          <button className="icon" onClick={close} disabled={!!started}>
            <Icon name="close" />
          </button>
        </div>
        {done ? (
          <div className="done">
            <div className="done-icon"><Icon name="check" size={40} /></div>
            <div>내보내기가 완료되었습니다</div>
            <div className="path">{done}</div>
            <div className="row-btns">
              <button className="accent" onClick={() => api().showItem(done)}>폴더 열기</button>
              <button onClick={close}>닫기</button>
            </div>
          </div>
        ) : (
          <>
            <div className="form two">
              <div className="ctl">
                <label>형식</label>
                <div className="seg-ctl">
                  {(['mp4', 'mp3', 'wav'] as ExportFormat[]).map((f) => (
                    <button key={f} className={format === f ? 'on' : ''} onClick={() => setFormat(f)}>
                      {f === 'mp4' ? '동영상 MP4' : f === 'mp3' ? '오디오 MP3' : '오디오 WAV'}
                    </button>
                  ))}
                </div>
              </div>
              {format === 'mp4' && (
                <>
                  <div className="ctl">
                    <label>해상도</label>
                    <select value={res} onChange={(e) => setRes(Number(e.target.value))}>
                      {options.map((r) => (
                        <option key={r} value={r}>
                          {r === short ? '원본 · ' : ''}{r === 2160 ? '4K' : r === 1440 ? '2K' : r + 'p'} ({Math.round((project.width * (r / short)) / 2) * 2}×{Math.round((project.height * (r / short)) / 2) * 2})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="ctl">
                    <label>프레임</label>
                    <select value={fps} onChange={(e) => setFps(Number(e.target.value))}>
                      {[24, 25, 30, 50, 60].map((f) => (
                        <option key={f} value={f}>{f} fps</option>
                      ))}
                    </select>
                  </div>
                  <div className="ctl">
                    <label>화질</label>
                    <div className="seg-ctl">
                      {([['high', '높음'], ['medium', '보통'], ['low', '작은 용량']] as const).map(([q, n]) => (
                        <button key={q} className={quality === q ? 'on' : ''} onClick={() => setQuality(q)}>{n}</button>
                      ))}
                    </div>
                  </div>
                  <div className="ctl">
                    <label>인코더</label>
                    <select value={encoder} onChange={(e) => setEncoder(e.target.value)}>
                      {encoders.map((e) => (
                        <option key={e} value={e}>{ENC_NAMES[e] || e}</option>
                      ))}
                    </select>
                  </div>
                </>
              )}
            </div>
            <div className="summary">
              <span>길이 {formatTime(duration)}</span>
              {format === 'mp4' && <span>{W}×{H} · {fps}fps</span>}
              <span>예상 크기 약 {estMB < 1 ? estMB.toFixed(1) : Math.round(estMB)} MB</span>
            </div>
            <div className="modal-foot">
              <button onClick={close}>취소</button>
              <button className="accent" onClick={start} disabled={duration <= 0 || !!started}>
                <Icon name="export" size={16} /> 내보내기
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
