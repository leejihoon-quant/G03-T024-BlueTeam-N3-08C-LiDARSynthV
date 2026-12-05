import React, { useRef } from 'react';
import { Upload, FolderUp, Sparkles, PackageOpen, X, FileJson } from 'lucide-react';
import type { UploadedFrame } from '../lib/pointCloudIO';
import { useI18n } from '../i18n';

interface DatasetPanelProps {
  frames: UploadedFrame[];
  activeId: string | null;
  labelCounts: Record<string, number>;
  onFiles: (files: File[]) => void;
  onImportLabels: (files: File[]) => void;
  onSelect: (id: string) => void;
  onRemove: (id: string) => void;
  onAutoLabelAll: () => void;
  onExport: () => void;
  /** Opens the CVAT export dialog (Kitti Raw / Datumaro 3D / Sly Point Cloud). */
  onExportCvat?: () => void;
  /** Downloads the labels used by all frames, in CVAT's "Raw" label-constructor format. */
  onExportLabels?: () => void;
  busy: string;
  message: string;
}

export const ACCEPT = '.bin,.pcd,.ply,.xyz,.txt,.csv,.json';

export const DatasetPanel: React.FC<DatasetPanelProps> = ({
  frames,
  activeId,
  labelCounts,
  onFiles,
  onImportLabels,
  onSelect,
  onRemove,
  onAutoLabelAll,
  onExport,
  onExportCvat,
  onExportLabels,
  busy,
  message,
}) => {
  const { t } = useI18n();
  const fileRef = useRef<HTMLInputElement>(null);
  const dirRef = useRef<HTMLInputElement>(null);
  const labelRef = useRef<HTMLInputElement>(null);

  const pick = (e: React.ChangeEvent<HTMLInputElement>, cb: (f: File[]) => void) => {
    const list = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (list.length) cb(list);
  };

  const btn =
    'py-1.5 px-2 rounded-sm text-[11px] font-mono-tech border border-[#343a3f] bg-[#121619] text-slate-200 hover:bg-[#1a2228] flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed';
  // Full-width, left-aligned action buttons (one per row, text may wrap inside the button).
  const actionBtn =
    'w-full min-h-9 py-2 px-3 rounded-sm text-xs border border-[#343a3f] bg-[#121619] text-slate-100 hover:bg-[#1a2228] hover:border-[#00E0FF]/50 flex items-center gap-2 text-left cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed';
  const totalLabels = frames.reduce((a, f) => a + (labelCounts[f.id] ?? 0), 0);

  return (
    <div className="p-3 rounded-sm bg-[#21272a] border border-[#00E0FF]/40 space-y-2.5">
      <div className="flex items-center justify-between">
        <span className="text-[10px] font-mono-tech uppercase tracking-wider text-[#00E0FF]">
          {t('Your Dataset', 'Dataset của bạn')} ({frames.length})
        </span>
        <span className="text-[10px] font-mono-tech text-[#a2a9b0]">
          {totalLabels} {t('cuboids', 'cuboid')}
        </span>
      </div>

      <input ref={fileRef} type="file" multiple accept={ACCEPT} className="hidden" onChange={(e) => pick(e, onFiles)} />
      <input
        ref={dirRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => pick(e, onFiles)}
        {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
      />
      <input ref={labelRef} type="file" multiple accept=".json" className="hidden" onChange={(e) => pick(e, onImportLabels)} />

      <div className="grid grid-cols-2 gap-1.5">
        <button className={btn} onClick={() => fileRef.current?.click()} disabled={!!busy}>
          <Upload className="w-3.5 h-3.5 text-[#00E0FF]" /> {t('Files', 'Chọn file')}
        </button>
        <button className={btn} onClick={() => dirRef.current?.click()} disabled={!!busy}>
          <FolderUp className="w-3.5 h-3.5 text-[#00E0FF]" /> {t('Folder', 'Thư mục')}
        </button>
      </div>
      {frames.length > 0 && (
        <div className="max-h-44 overflow-y-auto space-y-1 pr-0.5">
          {frames.map((f, i) => {
            const sel = f.id === activeId;
            const n = labelCounts[f.id] ?? 0;
            return (
              <div
                key={f.id}
                onClick={() => onSelect(f.id)}
                className={`px-2 py-1.5 rounded-sm border cursor-pointer flex items-center gap-2 ${
                  sel ? 'bg-[#121619] border-[#00E0FF]/70 text-white' : 'bg-[#171c20] border-[#343a3f]/60 text-[#a2a9b0] hover:text-white'
                }`}
              >
                <span className="text-[10px] font-mono-tech text-[#697077] w-5">{i + 1}</span>
                <div className="flex-1 min-w-0">
                  <div className="text-[11px] font-medium truncate">{f.name}</div>
                  <div className="text-[9px] font-mono-tech text-[#697077] truncate">
                    {f.numPoints.toLocaleString()} pts · {f.format}
                  </div>
                </div>
                <span className={`text-[10px] font-mono-tech ${n ? 'text-amber-300' : 'text-[#697077]'}`}>{n} ▣</span>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemove(f.id);
                  }}
                  className="text-[#697077] hover:text-red-400 cursor-pointer"
                  title={t('Remove frame', 'Xoá frame')}
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {!frames.length && (
        <div className="text-[10px] font-mono-tech text-[#a2a9b0] text-center py-1">
          {t('Upload point clouds to unlock the actions below', 'Tải point cloud lên để dùng các nút bên dưới')}
        </div>
      )}

      <div className="space-y-1.5">
        <div className="text-[10px] font-mono-tech uppercase tracking-wider text-[#a2a9b0]">{t('Labels', 'Nhãn')}</div>
        <button className={actionBtn} onClick={() => labelRef.current?.click()} disabled={!activeId || !!busy}>
          <FileJson className="w-4 h-4 shrink-0" /> <span>{t('Import labels for this frame', 'Nhập label cho frame này')}</span>
        </button>
        <button className={actionBtn} onClick={onAutoLabelAll} disabled={!frames.length || !!busy}>
          <Sparkles className="w-4 h-4 shrink-0 text-[#00FF66]" />{' '}
          <span>{t('Auto-label all frames', 'Auto-label toàn bộ frame')}</span>
        </button>
      </div>

      <div className="space-y-1.5">
        <div className="text-[10px] font-mono-tech uppercase tracking-wider text-[#a2a9b0]">{t('Export', 'Xuất dữ liệu')}</div>
        <button
          onClick={onExport}
          disabled={!frames.length || !!busy}
          className="w-full min-h-9 py-2 px-3 rounded-sm text-xs font-semibold bg-[#00E0FF] hover:bg-[#38e8ff] text-black flex items-center gap-2 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <PackageOpen className="w-4 h-4 shrink-0" /> <span>{t('Export rainy dataset (.zip)', 'Xuất dataset mưa (.zip)')}</span>
        </button>
        {onExportCvat && (
          <button
            onClick={onExportCvat}
            disabled={!frames.length || !!busy}
            className="w-full min-h-9 py-2 px-3 rounded-sm text-xs font-semibold bg-[#121619] hover:bg-[#1a2228] border border-[#00E0FF] text-[#00E0FF] flex items-center gap-2 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <PackageOpen className="w-4 h-4 shrink-0" /> <span>{t('Export for CVAT…', 'Xuất cho CVAT…')}</span>
          </button>
        )}
        {onExportLabels && (
          <button
            onClick={onExportLabels}
            disabled={!frames.length || !!busy}
            className="w-full min-h-9 py-2 px-3 rounded-sm text-xs border border-[#343a3f] bg-[#121619] text-slate-100 hover:bg-[#1a2228] hover:border-[#00E0FF]/50 flex items-center gap-2 text-left cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <FileJson className="w-4 h-4 shrink-0" /> <span>{t('Export labels for CVAT Raw (.json)', 'Xuất nhãn cho CVAT Raw (.json)')}</span>
          </button>
        )}
      </div>
      {(busy || message) && (
        <div className={`text-[10px] font-mono-tech leading-relaxed ${busy ? 'text-[#00E0FF]' : 'text-[#00FF66]'}`}>{busy || message}</div>
      )}
    </div>
  );
};
