import React, { useRef, useState } from 'react';
import { Upload, FolderUp, Sparkles, PackageOpen, X, FileJson, Tags, Save, Trash2, Loader2, ChevronDown } from 'lucide-react';
import type { UploadedFrame } from '../lib/pointCloudIO';
import { EXPORT_FORMATS, type ExportFormat } from '../lib/exportFormats';
import { useI18n } from '../i18n';
import {
  DEFAULT_LABEL_SPECS,
  EXAMPLE_LABEL_SPECS_TEXT,
  MAX_LABEL_CLASSES,
  MAX_LABEL_LENGTH,
  formatLabelSpecs,
  parseLabelSpecs,
  type LabelSpec,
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
  /** Opens the CVAT export dialog (Kitti Raw / Datumaro 3D / Sly Point Cloud). */
  onExportCvat?: () => void;
  /** Downloads the labels used by all frames, in CVAT's "Raw" label-constructor format. */
  onExportLabels?: () => void;
  busy: string;
  /** Loading of the saved dataset: frames done / total (total 0 while the list is fetched). */
  progress?: { done: number; total: number } | null;
  message: string;
  /** Label classes the annotator can pick for this dataset. */
  labelClasses: string[];
  /** The labels with their attributes (CVAT-style); the editor reads and writes these. */
  labelSpecs: LabelSpec[];
  onLabelSpecs: (specs: LabelSpec[]) => void;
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
  onExportCvat,
  onExportLabels,
  busy,
  progress,
  message,
  labelClasses,
  labelSpecs,
  onLabelSpecs,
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
  const [toolsOpen, setToolsOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const classFileRef = useRef<HTMLInputElement>(null);
  // Label-class editor: raw text, one class per line (or comma-separated, or a JSON array).
  const [classEditor, setClassEditor] = useState(false);
  const [classDraft, setClassDraft] = useState('');
  const [classError, setClassError] = useState('');

  const openClassEditor = () => {
    setClassDraft(formatLabelSpecs(labelSpecs));
    setClassError('');
    setClassEditor((v) => !v);
  };
  const applyClasses = () => {
    const r = parseLabelSpecs(classDraft);
    if (!r.ok) {
      setClassError(
        {
          empty: t('Enter at least one label.', 'Nhập ít nhất một label.'),
          too_many: t(`At most ${MAX_LABEL_CLASSES} labels.`, `Tối đa ${MAX_LABEL_CLASSES} label.`),
          too_long: t(`A label is longer than ${MAX_LABEL_LENGTH} characters.`, `Có label dài quá ${MAX_LABEL_LENGTH} ký tự.`),
          bad_json: t('Invalid JSON: expected ["car", ...] or CVAT Raw labels [{"name": "car", "attributes": [...]}].', 'JSON không hợp lệ: cần dạng ["car", ...] hoặc label Raw của CVAT [{"name": "car", "attributes": [...]}].'),
          bad_attr: t(`Invalid attribute: ${r.detail ?? ''}`, `Attribute không hợp lệ: ${r.detail ?? ''}`),
        }[r.error],
      );
      return;
    }
    onLabelSpecs(r.specs);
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
    'h-9 px-3 rounded-md text-[13px] border border-st-border bg-st-control text-st-text hover:bg-st-hover flex items-center justify-center gap-2 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed';
  // Full-width, left-aligned action buttons (one per row, text may wrap inside the button).
  const actionBtn =
    'w-full min-h-9 py-2 px-3 rounded-sm text-xs border border-st-border bg-st-panel text-st-text hover:bg-st-hover hover:border-acc/50 flex items-center gap-2 text-left cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed';
  const disclosure = (open: boolean, toggle: () => void, icon: React.ReactNode, label: string) => (
    <button
      onClick={toggle}
      aria-expanded={open}
      className="w-full h-10 px-1 flex items-center gap-2 text-[13px] text-st-text hover:text-acc cursor-pointer border-t border-st-border"
    >
      {icon}
      <span className="flex-1 text-left">{label}</span>
      <ChevronDown className={`w-4 h-4 text-st-muted transition-transform ${open ? 'rotate-180' : ''}`} />
    </button>
  );
  const totalLabels = frames.reduce((a, f) => a + (labelCounts[f.id] ?? 0), 0);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-[13px] font-semibold text-st-text">
          {t('Frames', 'Frame')} ({frames.length})
        </span>
        <span className="flex items-center gap-2 text-xs text-st-muted">
          {totalLabels} {t('cuboids', 'cuboid')}
          <button
            onClick={onRemoveAll}
            disabled={!frames.length || !!busy || saving}
            className="p-1.5 rounded-md text-st-muted hover:text-red-400 hover:bg-st-control cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            title={t('Remove all frames', 'Xoá tất cả frame')}
            aria-label={t('Remove all frames', 'Xoá tất cả frame')}
          >
            <Trash2 className="w-4 h-4" />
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
          <Upload className="w-4 h-4 text-acc" /> {t('Files', 'Chọn file')}
        </button>
        <button className={btn} onClick={() => dirRef.current?.click()} disabled={!!busy}>
          <FolderUp className="w-4 h-4 text-acc" /> {t('Folder', 'Thư mục')}
        </button>
      </div>
      {frames.length > 0 && (
        <div className="max-h-72 overflow-y-auto space-y-1 pr-0.5">
          {frames.map((f, i) => {
            const sel = f.id === activeId;
            const n = labelCounts[f.id] ?? 0;
            return (
              <div
                key={f.id}
                onClick={() => onSelect(f.id)}
                className={`px-2.5 py-2 rounded-md border cursor-pointer flex items-center gap-2.5 ${
                  sel ? 'bg-acc/10 border-acc/70 text-st-text' : 'bg-st-sunken border-transparent text-st-muted hover:text-st-text hover:bg-st-control'
                }`}
              >
                <span className="text-xs text-st-faint w-5">{i + 1}</span>
                <div className="flex-1 min-w-0">
                  <div className="text-[13px] font-medium truncate">{f.name}</div>
                  <div className="text-[11px] text-st-faint truncate">
                    {f.numPoints.toLocaleString()} {t('points', 'điểm')}
                  </div>
                </div>
                <span className={`text-xs ${n ? 'text-[#00e0ff] font-semibold tabular-nums' : 'text-st-faint'}`} title={t('cuboids', 'cuboid')}>{n}</span>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemove(f.id);
                  }}
                  className="text-st-faint hover:text-red-400 cursor-pointer"
                  title={t('Remove frame', 'Xoá frame')}
                >
                  <X className="w-4 h-4" />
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
          className={`h-10 px-3 rounded-md text-[13px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:cursor-not-allowed border ${
            unsaved
              ? 'bg-acc-fill hover:bg-acc-fill-hi text-white border-transparent'
              : 'bg-st-panel text-st-faint border-st-border'
          }`}
        >
          <Save className="w-4 h-4" />
          {saving ? t('Saving…', 'Đang lưu…') : unsaved ? t('Save (Ctrl+S)', 'Lưu (Ctrl+S)') : t('All changes saved', 'Đã lưu hết')}
        </button>
      </div>
      {disclosure(toolsOpen, () => setToolsOpen((v) => !v), <Tags className="w-4 h-4 text-acc" />, t('Labels & auto-label', 'Label & auto-label'))}
      {toolsOpen && (
      <div className="grid grid-cols-1 gap-1.5">
        <button className={btn} onClick={openClassEditor} disabled={!!busy} aria-expanded={classEditor}>
          <Tags className="w-4 h-4 text-acc" /> {t('Label classes', 'Loại label')} ({labelClasses.length})
        </button>
        {classEditor && (
          <div className="p-2 rounded-sm bg-st-panel border border-st-border space-y-1.5">
            <p className="text-[11px] text-st-muted leading-snug">
              {t(
                'One label per line, with optional attributes: car: motion=moving|stopped|parked, light=bool, riders=number(0,4,1), note=text. A "!" before an attribute keeps one value for a whole track. CVAT Raw label JSON is accepted too.',
                'Mỗi dòng một label, có thể kèm attribute: car: motion=moving|stopped|parked, light=bool, riders=number(0,4,1), note=text. Dấu "!" trước attribute = một giá trị cho cả track. Dán JSON label Raw của CVAT cũng được.',
              )}
            </p>
            <textarea
              value={classDraft}
              onChange={(e) => setClassDraft(e.target.value)}
              rows={8}
              spellCheck={false}
              placeholder={'car\ntruck\nmotorbike\npedestrian'}
              className="w-full py-1 px-1.5 rounded-sm bg-st-sunken border border-st-border text-st-text text-[11px] font-mono-tech resize-y focus-visible:outline focus-visible:outline-1 focus-visible:outline-acc"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) applyClasses();
              }}
            />
            {classError && <div className="text-[11px] text-red-400">{classError}</div>}
            <div className="grid grid-cols-2 gap-1">
              <button className={btn} onClick={() => classFileRef.current?.click()} title=".txt / .names / .json">
                {t('From file', 'Từ file')}
              </button>
              <button className={btn} onClick={() => setClassDraft(formatLabelSpecs(DEFAULT_LABEL_SPECS))}>
                {t('Default', 'Mặc định')}
              </button>
              <button className={btn} onClick={() => setClassDraft(EXAMPLE_LABEL_SPECS_TEXT)} title={t('Classes with motion state and other attributes', 'Class kèm trạng thái chuyển động và attribute khác')}>
                {t('Example with attributes', 'Ví dụ có attribute')}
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
          <FileJson className="w-4 h-4" /> {t('Import label', 'Import label')}
        </button>
        {importMenu && (
          <div className="grid grid-cols-2 gap-1.5 p-1.5 rounded-sm border border-st-border bg-st-sunken">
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
          <Sparkles className="w-4 h-4" /> {t('Auto-label all frames', 'Auto-label toàn bộ frame')}
        </button>
      </div>
      )}
      {disclosure(exportOpen, () => setExportOpen((v) => !v), <PackageOpen className="w-4 h-4 text-acc" />, t('Export', 'Xuất dữ liệu'))}
      {exportOpen && (
      <div className="grid grid-cols-1 gap-1.5">
        <label className="flex items-center gap-2 text-[13px] text-st-muted">
          <span className="shrink-0">{t('Format', 'Định dạng')}</span>
          <select
            value={exportFormat}
            onChange={(e) => onExportFormat(e.target.value as ExportFormat)}
            className="flex-1 min-w-0 h-9 px-2 rounded-md bg-st-sunken border border-st-border text-st-text text-[13px] cursor-pointer focus-visible:outline focus-visible:outline-1 focus-visible:outline-acc"
            title={EXPORT_FORMATS.find((x) => x.id === exportFormat)?.[lang === 'vi' ? 'hintVi' : 'hint']}
          >
            {EXPORT_FORMATS.map((x) => (
              <option key={x.id} value={x.id}>
                {x.label}
              </option>
            ))}
          </select>
        </label>
        <button
          onClick={onExport}
          disabled={!frames.length || !!busy}
          className="h-10 px-3 rounded-md text-[13px] font-semibold bg-acc-fill hover:bg-acc-fill-hi text-white flex items-center justify-center gap-2 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <PackageOpen className="w-4 h-4 shrink-0" /> <span>{t('Export rainy dataset (.zip)', 'Xuất dataset mưa (.zip)')}</span>
        </button>
        {onExportCvat && (
          <button
            onClick={onExportCvat}
            disabled={!frames.length || !!busy}
            className="w-full min-h-10 py-2 px-3 rounded-md text-[13px] font-semibold bg-st-control hover:bg-st-hover border border-acc text-acc flex items-center gap-2 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <PackageOpen className="w-4 h-4 shrink-0" /> <span>{t('Export for CVAT…', 'Xuất cho CVAT…')}</span>
          </button>
        )}
        {onExportLabels && (
          <button
            onClick={onExportLabels}
            disabled={!frames.length || !!busy}
            className="w-full min-h-10 py-2 px-3 rounded-md text-[13px] border border-st-border bg-st-control text-st-text hover:bg-st-hover hover:border-acc/50 flex items-center gap-2 text-left cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <FileJson className="w-4 h-4 shrink-0" /> <span>{t('Export labels for CVAT Raw (.json)', 'Xuất nhãn cho CVAT Raw (.json)')}</span>
          </button>
        )}
      </div>
      )}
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
