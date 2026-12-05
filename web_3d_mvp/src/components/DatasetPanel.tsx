import React, { useRef } from 'react';
import { Upload, FolderUp, Sparkles, PackageOpen, X, FileJson } from 'lucide-react';
import type { UploadedFrame } from '../lib/pointCloudIO';
import { EXPORT_FORMATS, type ExportFormat } from '../lib/exportFormats';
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
  exportFormat: ExportFormat;
  onExportFormat: (f: ExportFormat) => void;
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
  exportFormat,
  onExportFormat,
  busy,
  message,
}) => {
  const { t, lang } = useI18n();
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
  const totalLabels = frames.reduce((a, f) => a + (labelCounts[f.id] ?? 0), 0);

  return (
    <div className="p-3 rounded-sm bg-[#21272a] border border-acc/40 space-y-2.5">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-mono-tech text-acc">
          {t('Your dataset', 'Dataset của bạn')} ({frames.length})
        </span>
        <span className="text-[11px] font-mono-tech text-[#a2a9b0]">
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
          <Upload className="w-3.5 h-3.5 text-acc" /> {t('Files', 'Chọn file')}
        </button>
        <button className={btn} onClick={() => dirRef.current?.click()} disabled={!!busy}>
          <FolderUp className="w-3.5 h-3.5 text-acc" /> {t('Folder', 'Thư mục')}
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
                  sel ? 'bg-[#121619] border-acc/70 text-white' : 'bg-[#171c20] border-[#343a3f]/60 text-[#a2a9b0] hover:text-white'
                }`}
              >
                <span className="text-[11px] font-mono-tech text-[#697077] w-5">{i + 1}</span>
                <div className="flex-1 min-w-0">
                  <div className="text-[11px] font-medium truncate">{f.name}</div>
                  <div className="text-[11px] font-mono-tech text-[#697077] truncate">
                    {f.numPoints.toLocaleString()} pts · {f.format}
                  </div>
                </div>
                <span className={`text-[11px] font-mono-tech ${n ? 'text-amber-300' : 'text-[#697077]'}`}>{n} ▣</span>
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

      <div className="grid grid-cols-1 gap-1.5">
        <button className={btn} onClick={() => labelRef.current?.click()} disabled={!activeId || !!busy}>
          <FileJson className="w-3.5 h-3.5" /> {t('Import labels for this frame', 'Nhập label cho frame này')}
        </button>
        <button className={btn} onClick={onAutoLabelAll} disabled={!frames.length || !!busy}>
          <Sparkles className="w-3.5 h-3.5 text-ok" /> {t('Auto-label all frames', 'Auto-label toàn bộ frame')}
        </button>
        <label className="flex items-center gap-2 text-[11px] text-[#a2a9b0]">
          <span className="shrink-0">{t('Format', 'Định dạng')}</span>
          <select
            value={exportFormat}
            onChange={(e) => onExportFormat(e.target.value as ExportFormat)}
            className="flex-1 min-w-0 py-1 px-1.5 rounded-sm bg-[#121619] border border-[#343a3f] text-slate-200 text-[11px] cursor-pointer focus-visible:outline focus-visible:outline-1 focus-visible:outline-acc"
            title={EXPORT_FORMATS.find((x) => x.id === exportFormat)?.[lang === 'vi' ? 'hintVi' : 'hint']}
          >
            {EXPORT_FORMATS.map((x) => (
              <option key={x.id} value={x.id}>
                {x.label}
              </option>
            ))}
          </select>
        </label>
        <p className="text-[11px] text-[#697077] leading-snug -mt-0.5">
          {EXPORT_FORMATS.find((x) => x.id === exportFormat)?.[lang === 'vi' ? 'hintVi' : 'hint']}
        </p>
        <button
          onClick={onExport}
          disabled={!frames.length || !!busy}
          className="py-1.5 px-2 rounded-sm text-[11px] font-semibold bg-acc-fill hover:bg-acc-fill-hi text-white flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <PackageOpen className="w-3.5 h-3.5" /> {t('Export rainy dataset (.zip)', 'Xuất dataset mưa (.zip)')}
        </button>
      </div>
      {(busy || message) && (
        <div className={`text-[11px] font-mono-tech leading-relaxed ${busy ? 'text-acc' : 'text-ok'}`}>{busy || message}</div>
      )}
    </div>
  );
};
