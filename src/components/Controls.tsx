import { useEffect, useRef, useState } from 'react';
import { st } from '../store/store';

/** 슬라이더 행: 드래그 중엔 live 업데이트, 놓으면 히스토리 1회 기록 */
export function Slider({
  label, value, min, max, step = 0.01, onChange, format, reset, unit = '',
}: {
  label: string; value: number; min: number; max: number; step?: number;
  onChange: (v: number, live: boolean) => void; format?: (v: number) => string; reset?: number; unit?: string;
}) {
  const dragging = useRef(false);
  const [text, setText] = useState<string | null>(null);
  const shown = format ? format(value) : String(Math.round(value * 100) / 100);
  return (
    <div className="ctl">
      <label title={reset !== undefined ? '더블클릭: 초기화' : ''} onDoubleClick={() => reset !== undefined && onChange(reset, false)}>
        {label}
      </label>
      <input
        type="range" min={min} max={max} step={step} value={value}
        onPointerDown={() => { dragging.current = true; st().beginLive(); }}
        onPointerUp={() => { dragging.current = false; st().endLive(); }}
        onChange={(e) => onChange(Number(e.target.value), dragging.current)}
      />
      <input
        className="num" value={text ?? shown + unit}
        onFocus={(e) => { setText(shown); requestAnimationFrame(() => e.target.select()); }}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          const v = parseFloat(text ?? '');
          if (!isNaN(v)) onChange(Math.min(max * 10, Math.max(min, v)), false);
          setText(null);
        }}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
    </div>
  );
}

export function Color({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div className="ctl">
      <label>{label}</label>
      <input type="color" value={value} onChange={(e) => onChange(e.target.value)} />
      <span className="hex">{value}</span>
    </div>
  );
}

export function Section({ title, children, right }: { title: string; children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="section">
      <div className="section-title">
        <span>{title}</span>
        {right}
      </div>
      {children}
    </div>
  );
}

/** 입력 중엔 로컬 상태, 포커스 아웃/디바운스 시 커밋 */
export function TextArea({ value, onCommit, rows = 3 }: { value: string; onCommit: (v: string) => void; rows?: number }) {
  const [v, setV] = useState(value);
  const timer = useRef<any>(null);
  useEffect(() => setV(value), [value]);
  return (
    <textarea
      rows={rows} value={v}
      onChange={(e) => {
        setV(e.target.value);
        clearTimeout(timer.current);
        const nv = e.target.value;
        timer.current = setTimeout(() => onCommit(nv), 350);
      }}
      onBlur={() => { clearTimeout(timer.current); if (v !== value) onCommit(v); }}
    />
  );
}
