import { useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { classColor } from '../lib/geometry';

/** A label menu with the same colour markers as the annotated cuboids. */
export function LabelPicker({ value, labels, label, ariaLabel, disabled = false, onChange }: {
  value: string;
  labels: string[];
  label: (value: string) => string;
  ariaLabel: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  const dot = (c: string) => <span aria-hidden="true" className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: classColor(c) }} />;
  return (
    <div ref={root} className="relative flex-1 min-w-0" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => {
      e.stopPropagation();
      if (e.key === 'Escape') { setOpen(false); trigger.current?.focus(); }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (!open) { setOpen(true); return; }
        const items = Array.from(root.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? []);
        const index = items.indexOf(document.activeElement as HTMLButtonElement);
        items[(index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
      }
    }}>
      <button ref={trigger} type="button" disabled={disabled} aria-label={ariaLabel} aria-haspopup="menu" aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex items-center gap-2 w-full h-8 px-2 rounded-sm bg-st-bg/85 border border-st-border text-[13px] text-st-text cursor-pointer disabled:opacity-50 disabled:cursor-default focus-visible:outline focus-visible:outline-1 focus-visible:outline-acc">
        {dot(value)}<span className="flex-1 truncate text-left">{label(value)}</span><ChevronDown className="w-4 h-4 shrink-0" />
      </button>
      {open && !disabled && <div role="menu" aria-label={ariaLabel} className="absolute left-0 top-full mt-1 z-50 min-w-full w-max max-w-[260px] max-h-64 overflow-y-auto rounded-sm border border-st-border bg-st-panel shadow-xl p-1">
        {(labels.includes(value) ? labels : [value, ...labels]).map((c) => <button key={c} type="button" role="menuitemradio" aria-checked={c === value}
          className={`flex items-center gap-2 w-full px-3 py-2 text-left text-[13px] text-st-text rounded-sm cursor-pointer hover:bg-st-hover focus:bg-st-hover focus:outline-none ${c === value ? 'bg-st-hover' : ''}`}
          onClick={() => { onChange(c); setOpen(false); trigger.current?.focus(); }}>
          {dot(c)}<span>{label(c)}</span>
        </button>)}
      </div>}
    </div>
  );
}
