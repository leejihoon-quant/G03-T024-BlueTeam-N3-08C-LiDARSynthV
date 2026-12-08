import React, { useRef, useState } from 'react';
import { Upload, FolderUp, Sparkles, PackageOpen, X, FileJson, Tags, Save, Trash2, Loader2 } from 'lucide-react';
import type { UploadedFrame } from '../lib/pointCloudIO';
import { EXPORT_FORMATS, type ExportFormat } from '../lib/exportFormats';
import { useI18n } from '../i18n';
import {
  DEFAULT_LABEL_CLASSES,
  MAX_LABEL_CLASSES,
  MAX_LABEL_LENGTH,
  parseLabelClasses,
} from '../lib/labelClasses';

interface DatasetPanelProps {
  frames: UploadedFrame[];
  activeId: string | null;
  labelCounts: Record<string, number>;
  onFiles: (files: File[]) => void;
  /** Label file(s) for the active frame only (the first file is used). */
  onImportLabels: (files: File[]) => void;
  /** Label files for every frame, paired by name: <frame>.json or <frame>_cuboids.json. */
  onImportLabelsAll: (files: File[]) => void;
  onSelect: (id: string) => void;
  onRemove: (id: string) => void;
  /** Removes every frame (asks for confirmation; saved frames are deleted from storage at once). */
  onRemoveAll: () => void;
  onAutoLabelAll: () => void;
  onExport: () => void;
  exportFormat: ExportFormat;
  onExportFormat: (f: ExportFormat) => void;
  busy: string;
  /** Loading of the saved dataset: frames done / total (total 0 while the list is fetched). */
  progress?: { done: number; total: number } | null;
  message: string;
  /** Label classes the annotator can pick for this dataset. */
  labelClasses: string[];
  onLabelClasses: (classes: string[]) => void;
  /** Saves frames and labels to the signed-in user's storage (also Ctrl+S). */
  onSave: () => void;
  saving: boolean;
  unsaved: boolean;
}

export const ACCEPT = '.bin,.pcd,.ply,.xyz,.txt,.csv,.json';

export const DatasetPanel: React.FC<DatasetPanelProps> = ({
  frames,
  activeId,
  labelCounts,
  onFiles,
  onImportLabels,
  onImportLabelsAll,
  onSelect,
  onRemove,
  onRemoveAll,
  onAutoLabelAll,
  onExport,
  exportFormat,
  onExportFormat,
  busy,
  progress,
  message,
  labelClasses,
  onLabelClasses,
  onSave,
  saving,
  unsaved,
}) => {
  const { t, lang } = useI18n();
  const fileRef = useRef<HTMLInputElement>(null);
  const dirRef = useRef<HTMLInputElement>(null);
  const labelRef = useRef<HTMLInputElement>(null);
  const labelAllRef = useRef<HTMLInputElement>(null);
  const [importMenu, setImportMenu] = useState(false);
  const classFileRef = useRef<HTMLInputElement>(null);
  // Label-class editor: raw text, one class per line (or comma-separated, or a JSON array).
  const [classEditor, setClassEditor] = useState(false);
  const [classDraft, setClassDraft] = useState('');
  const [classError, setClassError] = useState('');

  const openClassEditor = () => {
    setClassDraft(labelClasses.join('\n'));
    setClassError('');
    setClassEditor((v) => !v);
  };
  const applyClasses = () => {
    const r = parseLabelClasses(classDraft);
    if (!r.ok) {
      setClassError(
        {
          empty: t('Enter at least one label.', 'Nhập ít nhất một label.'),
          too_many: t(`At most ${MAX_LABEL_CLASSES} labels.`, `Tối đa ${MAX_LABEL_CLASSES} label.`),
          too_long: t(`A label is longer than ${MAX_LABEL_LENGTH} characters.`, `Có label dài quá ${MAX_LABEL_LENGTH} ký tự.`),
          bad_json: t('Invalid JSON: expected ["car", "truck", ...].', 'JSON không hợp lệ: cần dạng ["car", "truck", ...].'),
        }[r.error],
      );
      return;
    }
    onLabelClasses(r.classes);
    setClassEditor(false);
  };
  const loadClassFile = async (files: File[]) => {
    setClassDraft(await files[0].text());
    setClassError('');
  };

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
        <span className="flex items-center gap-2 text-[11px] font-mono-tech text-[#a2a9b0]">
          {totalLabels} {t('cuboids', 'cuboid')}
          <button
            onClick={onRemoveAll}
            disabled={!frames.length || !!busy || saving}
            className="flex items-center gap-1 px-1.5 py-0.5 rounded-sm border border-[#343a3f] text-[#a2a9b0] hover:text-red-400 hover:border-red-400/60 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            title={t('Remove all frames', 'Xoá tất cả frame')}
          >
            <Trash2 className="w-3 h-3" /> {t('Clear all', 'Xoá tất cả')}
          </button>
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
      <input ref={labelRef} type="file" accept=".json" className="hidden" onChange={(e) => pick(e, onImportLabels)} />
      <input ref={labelAllRef} type="file" multiple accept=".json" className="hidden" onChange={(e) => pick(e, onImportLabelsAll)} />
      <input ref={classFileRef} type="file" accept=".txt,.names,.json,.csv" className="hidden" onChange={(e) => pick(e, loadClassFile)} />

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
        <button
          onClick={onSave}
          disabled={saving || !!busy || !unsaved}
          title="Ctrl+S"
          className={`py-1.5 px-2 rounded-sm text-[11px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:cursor-not-allowed border ${
            unsaved
              ? 'bg-acc-fill hover:bg-acc-fill-hi text-white border-transparent'
              : 'bg-[#121619] text-[#697077] border-[#343a3f]'
          }`}
        >
          <Save className="w-3.5 h-3.5" />
          {saving ? t('Saving…', 'Đang lưu…') : unsaved ? t('Save (Ctrl+S)', 'Lưu (Ctrl+S)') : t('All changes saved', 'Đã lưu hết')}
        </button>
        <button className={btn} onClick={openClassEditor} disabled={!!busy} aria-expanded={classEditor}>
          <Tags className="w-3.5 h-3.5 text-acc" /> {t('Label classes', 'Loại label')} ({labelClasses.length})
        </button>
        {classEditor && (
          <div className="p-2 rounded-sm bg-[#121619] border border-[#343a3f] space-y-1.5">
            <p className="text-[11px] text-[#a2a9b0] leading-snug">
              {t(
                'Raw list: one label per line, or comma-separated, or a JSON array. Names are kept as typed.',
                'Nhập raw: mỗi dòng một label, hoặc ngăn bằng dấu phẩy, hoặc mảng JSON. Tên giữ nguyên như khi gõ.',
              )}
            </p>
            <textarea
              value={classDraft}
              onChange={(e) => setClassDraft(e.target.value)}
              rows={6}
              spellCheck={false}
              placeholder={'car\ntruck\nmotorbike\npedestrian'}
              className="w-full py-1 px-1.5 rounded-sm bg-[#171c20] border border-[#343a3f] text-slate-200 text-[11px] font-mono-tech resize-y focus-visible:outline focus-visible:outline-1 focus-visible:outline-acc"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) applyClasses();
              }}
            />
            {classError && <div className="text-[11px] text-red-300">{classError}</div>}
            <div className="grid grid-cols-3 gap-1">
              <button className={btn} onClick={() => classFileRef.current?.click()} title=".txt / .names / .json">
                {t('From file', 'Từ file')}
              </button>
              <button className={btn} onClick={() => setClassDraft(DEFAULT_LABEL_CLASSES.join('\n'))}>
                {t('Default', 'Mặc định')}
              </button>
              <button
                onClick={applyClasses}
                className="py-1.5 px-2 rounded-sm text-[11px] font-semibold bg-acc-fill hover:bg-acc-fill-hi text-white cursor-pointer"
                title="Ctrl+Enter"
              >
                {t('Apply', 'Áp dụng')}
              </button>
            </div>
          </div>
        )}
        <button className={btn} onClick={() => setImportMenu((v) => !v)} disabled={!frames.length || !!busy} aria-expanded={importMenu}>
          <FileJson className="w-3.5 h-3.5" /> {t('Import label', 'Import label')}
        </button>
        {importMenu && (
          <div className="grid grid-cols-2 gap-1.5 p-1.5 rounded-sm border border-[#343a3f] bg-[#171c20]">
            <button
              className={btn}
              disabled={!activeId}
              onClick={() => {
                setImportMenu(false);
                labelRef.current?.click();
              }}
              title={t('One .json file for the frame shown now', 'Một file .json cho frame đang mở')}
            >
              {t('This frame', 'Frame này')}
            </button>
            <button
              className={btn}
              onClick={() => {
                setImportMenu(false);
                labelAllRef.current?.click();
              }}
              title={t(
                'Several .json files, matched to frames by name (<frame>.json or <frame>_cuboids.json), or the nuScenes tables: sample_annotation, sample_data, ego_pose, calibrated_sensor, instance, category.json',
                'Nhiều file .json, ghép với frame theo tên (<frame>.json hoặc <frame>_cuboids.json), hoặc các bảng nuScenes: sample_annotation, sample_data, ego_pose, calibrated_sensor, instance, category.json',
              )}
            >
              {t('All frames', 'Toàn bộ frame')}
            </button>
          </div>
        )}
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
        <div className={`text-[11px] font-mono-tech leading-relaxed ${busy ? 'text-acc' : 'text-ok'}`} role="status" aria-live="polite">
          <div className="flex items-center gap-1.5">
            {busy && <Loader2 className="w-3 h-3 shrink-0 animate-spin" />}
            <span className="min-w-0">{busy || message}</span>
          </div>
          {busy && progress && (
            <div className="mt-1 h-1 rounded-full bg-[#21272a] overflow-hidden">
              {progress.total ? (
                <div className="h-full bg-acc transition-[width] duration-300" style={{ width: `${(100 * progress.done) / progress.total}%` }} />
              ) : (
                <div className="h-full w-1/3 bg-acc animate-loading-bar" />
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
