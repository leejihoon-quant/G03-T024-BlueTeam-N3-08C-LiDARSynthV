import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BrainCircuit, Loader2, Play, RefreshCw, X } from 'lucide-react';
import { checkPrelabelServer, type PrelabelHealth } from '../lib/prelabel';
import { useI18n } from '../i18n';

export interface PrelabelSettings {
  url: string;
  threshold: number;
  onRain: boolean;
}

interface PrelabelPopoverProps {
  settings: PrelabelSettings;
  onSettings: (patch: Partial<PrelabelSettings>) => void;
  onRunFrame: () => void;
  busy: boolean;
  disabled?: boolean;
}

type Health = { state: 'checking' } | { state: 'online'; info: PrelabelHealth } | { state: 'offline'; error: string };

/** Toolbar button + popover to configure and run TransFusion-L pre-labelling on the current frame. */
export const PrelabelPopover: React.FC<PrelabelPopoverProps> = ({ settings, onSettings, onRunFrame, busy, disabled }) => {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [health, setHealth] = useState<Health>({ state: 'checking' });
  const [urlText, setUrlText] = useState(settings.url);
  const wrapRef = useRef<HTMLDivElement>(null);

  const check = useCallback(async (url: string) => {
    setHealth({ state: 'checking' });
    try {
      const info = await checkPrelabelServer(url);
      setHealth(info.ready ? { state: 'online', info } : { state: 'offline', error: 'not ready' });
    } catch (err) {
      setHealth({ state: 'offline', error: err instanceof Error ? err.message : String(err) });
    }
  }, []);

  // Check on mount / URL change; poll every 10 s only while the popover is open
  useEffect(() => {
    check(settings.url);
  }, [check, settings.url]);
  useEffect(() => {
    if (!open) return;
    check(settings.url);
    const id = window.setInterval(() => check(settings.url), 10000);
    return () => window.clearInterval(id);
  }, [check, open, settings.url]);

  useEffect(() => setUrlText(settings.url), [settings.url]);

  // Close when clicking outside
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [open]);

  const dot =
    health.state === 'online' ? 'bg-[#00FF66]' : health.state === 'checking' ? 'bg-amber-400 animate-pulse' : 'bg-red-500';
  const online = health.state === 'online';

  return (
    <div ref={wrapRef} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        className={`px-2 py-1 rounded-sm text-[11px] font-mono-tech flex items-center gap-1.5 border cursor-pointer ${
          open ? 'bg-[#00E0FF]/15 border-[#00E0FF] text-[#00E0FF]' : 'bg-[#121619] border-[#343a3f] text-slate-200 hover:bg-[#1a2228]'
        }`}
        title={t('Pre-label with TransFusion-L (LiDAR-only detector)', 'Pre-label bằng TransFusion-L (detector chỉ dùng LiDAR)')}
      >
        {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin text-[#00E0FF]" /> : <BrainCircuit className="w-3.5 h-3.5 text-[#A78BFA]" />}
        TransFusion-L
        <span className={`w-1.5 h-1.5 rounded-full ${dot}`} />
      </button>

      {open && (
        <div className="absolute z-40 top-full mt-1 left-0 w-80 bg-[#121619] border border-[#343a3f] rounded-sm shadow-2xl p-3 space-y-2.5 text-[11px] font-mono-tech">
          <div className="flex items-center justify-between">
            <span className="text-[10px] uppercase tracking-wider text-[#a2a9b0]">TransFusion-L · pre-label</span>
            <button onClick={() => setOpen(false)} className="text-[#697077] hover:text-white cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="space-y-1">
            <div className="text-[10px] text-[#a2a9b0]">{t('Inference server URL', 'URL của inference server')}</div>
            <div className="flex gap-1">
              <input
                value={urlText}
                onChange={(e) => setUrlText(e.target.value)}
                onBlur={() => urlText !== settings.url && onSettings({ url: urlText.trim() })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                }}
                spellCheck={false}
                className="flex-1 min-w-0 bg-black border border-[#343a3f] rounded-sm px-2 py-1 text-white"
              />
              <button
                onClick={() => check(settings.url)}
                className="px-2 rounded-sm border border-[#343a3f] bg-[#21272a] text-[#a2a9b0] hover:text-white cursor-pointer"
                title={t('Check connection', 'Kiểm tra kết nối')}
              >
                <RefreshCw className={`w-3 h-3 ${health.state === 'checking' ? 'animate-spin' : ''}`} />
              </button>
            </div>
            <div className="flex items-start gap-1.5 pt-0.5">
              <span className={`mt-1 w-1.5 h-1.5 rounded-full shrink-0 ${dot}`} />
              <span className={online ? 'text-[#00FF66]' : health.state === 'checking' ? 'text-amber-300' : 'text-red-300'}>
                {health.state === 'online'
                  ? `${health.info.model} · ${health.info.device}`
                  : health.state === 'checking'
                    ? t('Checking…', 'Đang kiểm tra…')
                    : t(
                        `Offline (${health.error}). Start python_pipeline/prelabel_server — see its README.`,
                        `Offline (${health.error}). Hãy chạy python_pipeline/prelabel_server — xem README trong đó.`,
                      )}
              </span>
            </div>
          </div>

          <div className="space-y-0.5">
            <div className="flex justify-between text-[#a2a9b0]">
              <span>{t('Score threshold', 'Ngưỡng score')}</span>
              <span className="text-white">{settings.threshold.toFixed(2)}</span>
            </div>
            <input
              type="range"
              min={0.05}
              max={0.9}
              step={0.05}
              value={settings.threshold}
              onChange={(e) => onSettings({ threshold: Number(e.target.value) })}
              className="w-full accent-[#A78BFA]"
            />
          </div>

          <label className="flex items-center gap-2 text-[#a2a9b0] cursor-pointer">
            <input type="checkbox" checked={settings.onRain} onChange={(e) => onSettings({ onRain: e.target.checked })} className="accent-[#00E0FF]" />
            {t('Run on the rain-simulated cloud (current weather)', 'Chạy trên cloud đã mô phỏng mưa (thời tiết hiện tại)')}
          </label>

          <button
            onClick={() => {
              onRunFrame();
            }}
            disabled={!online || busy || disabled}
            className="w-full py-1.5 rounded-sm bg-[#A78BFA] hover:bg-[#b9a2fb] text-black font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
            {t('Pre-label this frame', 'Pre-label frame này')}
          </button>
          <p className="text-[10px] text-[#697077] leading-relaxed">
            {t(
              'Re-running replaces previous TransFusion boxes; boxes you already have are kept. nuScenes classes: bus/trailer/construction → truck, barrier/cone ignored. Single sweep → lower recall than the 10-sweep benchmark.',
              'Chạy lại sẽ thay các box TransFusion cũ, box bạn đã có được giữ nguyên. Class nuScenes: bus/trailer/construction → truck, bỏ barrier/cone. Chỉ có 1 sweep nên recall thấp hơn benchmark 10 sweep.',
            )}
          </p>
        </div>
      )}
    </div>
  );
};
