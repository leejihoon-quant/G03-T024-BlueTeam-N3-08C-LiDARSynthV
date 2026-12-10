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
      <header className="h-[72px] shrink-0 flex items-center gap-3 px-8 border-b border-[#1a2026]" aria-hidden />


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
          <div className="h-full rounded-md border border-[#1a2026] bg-[#030507] flex flex-col items-center justify-center gap-6 overflow-hidden px-6">
            {/* Only the mark, cascading top to bottom; words for screen readers only */}
            <CuboidMark />
            <div className="w-40 h-1 rounded-full bg-[#1c232a] overflow-hidden" aria-hidden>
              {pct === null ? (
                <div className="h-full w-1/3 rounded-full bg-[#19d3f0] animate-loading-bar" />
              ) : (
                <div className="h-full rounded-full bg-[#19d3f0] transition-[width] duration-300" style={{ width: `${Math.max(pct, 3)}%` }} />
              )}
            </div>
            <span className="sr-only">
              {detail ??
                (del ? t('Deleting', 'Đang xoá') : up ? t('Uploading', 'Đang tải lên') : t('Loading', 'Đang tải'))}
              {pct !== null ? ` ${pct}%` : ''}
            </span>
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

/**
 * The mark while work runs: its three layers light up from top to bottom and fade again, on a loop.
 * Still (fully lit) under reduced motion.
 */
const CuboidMark: React.FC = () => (
  <svg className="sl-mark w-24 h-24" viewBox="0 0 52 52" aria-hidden>
    <defs>
      <linearGradient id="slml" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stopColor="#22F0FF" />
        <stop offset="100%" stopColor="#00B4D8" />
      </linearGradient>
      <linearGradient id="slmr" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stopColor="#0096FF" />
        <stop offset="100%" stopColor="#0062D1" />
      </linearGradient>
    </defs>
    <g transform="translate(4,3)">
      <g className="sl-layer sl-l3">
        <path d="M4.2 25.5 L21.1 35.8 L21.1 42.5 L4.2 31.5 Z" fill="url(#slml)" />
        <path d="M39.8 25.5 L22.9 35.8 L22.9 42.5 L39.8 31.5 Z" fill="url(#slmr)" />
      </g>
      <g className="sl-layer sl-l2">
        <path d="M5.5 15.5 L20.7 24.8 L20.7 32.5 L5.5 23.2 Z" fill="#F2F4F8" opacity="0.19" />
        <path d="M38.5 15.5 L23.3 24.8 L23.3 32.5 L38.5 23.2 Z" fill="#F2F4F8" opacity="0.32" />
      </g>
      <g className="sl-layer sl-l1">
        <path d="M22 3 L38.5 13 L22 23 L5.5 13 Z" fill="#F2F4F8" opacity="0.27" />
        <path d="M22 3 L38.5 13 L22 23 L5.5 13 Z" stroke="#F2F4F8" strokeOpacity="0.95" strokeWidth="1.3" strokeLinejoin="round" fill="none" />
      </g>
    </g>
  </svg>
);
