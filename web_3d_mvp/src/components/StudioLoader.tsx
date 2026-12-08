import React from 'react';
import { useI18n } from '../i18n';

/**
 * Full-screen loading screen: a skeleton of the Studio layout around a point-cloud car with a
 * sweeping LiDAR ring. Shown while the saved dataset loads (no frame open yet), while uploaded
 * files are read and saved, and while frames are being deleted from storage.
 */
export const StudioLoader: React.FC<{
  progress: { done: number; total: number };
  /** 'load' (default): loading the saved dataset · 'upload': reading and saving new files ·
   *  'delete': deleting frames from storage. */
  mode?: 'load' | 'upload' | 'delete';
  /** Current step, shown under the bar instead of the default count (e.g. the file being saved). */
  detail?: string;
}> = ({ progress, mode = 'load', detail }) => {
  const { t } = useI18n();
  const del = mode === 'delete';
  const up = mode === 'upload';
  const pct = progress.total ? Math.round((100 * progress.done) / progress.total) : null;

  return (
    <div className="studio-loader fixed inset-0 z-50 flex flex-col bg-[#05080b] text-white select-none" role="status" aria-live="polite">
      {/* Header */}
      <header className="h-[72px] shrink-0 flex items-center gap-3 px-8 border-b border-[#1a2026]">
        <img src="/brand/logo-wordmark.png" alt="LiDARSynthV" className="h-8 w-auto" draggable={false} />
        <span className="text-xl font-medium text-slate-200">Studio</span>
      </header>

      <div className="flex-1 min-h-0 flex">
        {/* Left panel skeleton */}
        <aside className="hidden md:flex w-[244px] shrink-0 flex-col gap-4 p-5 border-r border-[#1a2026]" aria-hidden>
          <div className="sl-skel h-8 w-full" />
          {[134, 116, 148].map((w, i) => (
            <div key={i} className="flex items-center gap-3">
              <div className="sl-skel h-6 w-6" />
              <div className="sl-skel h-3.5" style={{ width: w }} />
            </div>
          ))}
        </aside>

        {/* Center viewport */}
        <main className="flex-1 min-w-0 p-2.5">
          <div className="h-full rounded-md border border-[#1a2026] bg-[#030507] flex flex-col items-center justify-center gap-5 overflow-hidden px-6">
            <div className="sl-stage relative w-full max-w-[560px] aspect-[1090/410]" aria-hidden>
              <img src="/loading/lidar-car.webp" alt="" className="sl-car absolute inset-0 w-full h-full object-contain" draggable={false} />
              {/* LiDAR sweep: a bright arc travelling around the ring */}
              <div className="sl-ring absolute left-[13%] right-[15%] top-[39%] h-[13%]" />
            </div>

            <div className="flex flex-col items-center gap-3 w-full max-w-[400px]">
              <div className="text-2xl md:text-3xl font-semibold tracking-tight">
                {del ? t('Deleting', 'Đang xoá') : up ? t('Uploading', 'Đang tải lên') : t('Loading', 'Đang tải')}
                <span className="sl-dots" aria-hidden>
                  <span>.</span>
                  <span>.</span>
                  <span>.</span>
                </span>
              </div>
              <div className="w-full flex items-center gap-3">
              <div className="flex-1 h-1.5 rounded-full bg-[#2a3138] overflow-hidden">
                {pct === null ? (
                  <div className="h-full w-1/6 rounded-full bg-[#19d3f0] shadow-[0_0_12px_#19d3f0] animate-loading-bar" />
                ) : (
                  <div
                    className="h-full rounded-full bg-[#19d3f0] shadow-[0_0_12px_#19d3f0] transition-[width] duration-300"
                    style={{ width: `${Math.max(pct, 2)}%` }}
                  />
                )}
              </div>
              <span className="w-11 shrink-0 text-right text-sm font-mono-tech font-semibold text-[#19d3f0] tabular-nums">
                {pct ?? 0}%
              </span>
              </div>
              <div className="text-xs font-mono-tech text-[#7f8a94] h-4 max-w-full truncate">
                {detail
                  ? detail
                  : pct === null
                  ? t('Fetching your dataset…', 'Đang lấy dataset của bạn…')
                  : del
                    ? t(
                        `Deleted ${progress.done} / ${progress.total} frames from storage`,
                        `Đã xoá ${progress.done} / ${progress.total} frame khỏi kho`,
                      )
                    : t(`${progress.done} / ${progress.total} frames`, `${progress.done} / ${progress.total} frame`)}
              </div>
            </div>
          </div>
        </main>

        {/* Right panel skeleton */}
        <aside className="hidden lg:flex w-[272px] shrink-0 flex-col gap-4 p-5 border-l border-[#1a2026]" aria-hidden>
          <div className="sl-skel h-8 w-full" />
          <div className="sl-skel h-8 w-full" />
          <div className="h-px bg-[#1a2026]" />
          <div className="flex items-center gap-3">
            <div className="sl-skel h-7 w-7" />
            <div className="sl-skel h-3.5 w-32" />
          </div>
          <div className="sl-skel h-8 w-full" />
          {[55, 33].map((v, i) => (
            <div key={i} className="relative h-3 flex items-center">
              <div className="sl-skel h-1 w-full" />
              <div className="absolute h-3.5 w-3.5 rounded-full bg-[#2a3138]" style={{ left: `${v}%` }} />
            </div>
          ))}
          <div className="h-px bg-[#1a2026]" />
          <div className="sl-skel h-8 w-full" />
          <div className="sl-skel h-8 w-full" />
        </aside>
      </div>

      {/* Timeline skeleton */}
      <footer className="hidden sm:flex h-[150px] shrink-0 border-t border-[#1a2026] px-5 py-4 gap-8" aria-hidden>
        <div className="w-[106px] shrink-0 flex flex-col gap-4 pt-8">
          <div className="sl-skel h-3.5 w-full" />
          <div className="sl-skel h-3.5 w-full" />
        </div>
        <div className="relative flex-1 flex flex-col gap-3 pt-10">
          <div className="absolute top-2 left-0 right-0 flex justify-between">
            {Array.from({ length: 12 }, (_, i) => (
              <div key={i} className="w-px h-3 bg-[#2a3138]" />
            ))}
          </div>
          <div className="absolute top-0 bottom-0 left-[5%] w-px bg-[#3a434b]">
            <div className="absolute -top-0.5 -left-1.5 h-3 w-3 rounded-sm bg-[#3a434b]" />
          </div>
          <div className="sl-skel h-7 w-full" />
          <div className="sl-skel h-7 w-full" />
        </div>
      </footer>
    </div>
  );
};
