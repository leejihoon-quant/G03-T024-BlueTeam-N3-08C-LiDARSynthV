import React, { useState } from 'react';
import { Calculator, TrendingUp, ShieldCheck, Clock } from 'lucide-react';
import { REAL_BENCHMARK_ROWS, REAL_CALIBRATION_STATS } from '../data/realMetrics';
import { useI18n } from '../i18n';

export const RoiDashboard: React.FC = () => {
  const { t } = useI18n();
  const [numBoxes, setNumBoxes] = useState<number>(100000);
  const [manualSecPerBox, setManualSecPerBox] = useState<number>(114);
  const [qaSecPerBox, setQaSecPerBox] = useState<number>(8);
  const [setupHours, setSetupHours] = useState<number>(60);
  const [hourlyRateUsd, setHourlyRateUsd] = useState<number>(12);

  const tManualH = manualSecPerBox / 3600;
  const tQaH = qaSecPerBox / 3600;

  const breakEvenN = Math.ceil(setupHours / Math.max(0.0001, tManualH - tQaH));
  const manualTotalHours = numBoxes * tManualH;
  const pipelineTotalHours = setupHours + numBoxes * tQaH;
  const savedHours = Math.max(0, manualTotalHours - pipelineTotalHours);
  const savingsPct = Math.max(0, (1 - pipelineTotalHours / Math.max(1, manualTotalHours)) * 100);
  const savedUsd = savedHours * hourlyRateUsd;
  const savedVndBillion = (savedUsd * 25500) / 1e9;

  return (
    <div className="max-w-6xl mx-auto p-6 space-y-5 overflow-y-auto h-full bg-[#121619]">
      {/* Verified KPI Strip — Foxglove #21272a cards with 1px #343a3f hairlines */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
        <div className="bg-[#21272a] border border-[#343a3f] rounded-sm p-4">
          <div className="flex items-center gap-2 text-[#00FF66] text-[11px] font-mono-tech uppercase tracking-wider">
            <TrendingUp className="w-3.5 h-3.5" /> {t('SG True Rain mAP', 'mAP mưa thật SG')}
          </div>
          <div className="text-2xl font-semibold mt-2 text-white font-mono-tech">28.36</div>
          <p className="text-[11px] text-[#a2a9b0] mt-1">
            +12.48 vs E0 · +1.43 vs E1 · +0.85 vs E2
          </p>
        </div>

        <div className="bg-[#21272a] border border-[#343a3f] rounded-sm p-4">
          <div className="flex items-center gap-2 text-[#00E0FF] text-[11px] font-mono-tech uppercase tracking-wider">
            <ShieldCheck className="w-3.5 h-3.5" /> {t('VN Motorbike AP (SG Rain)', 'AP xe máy VN (mưa SG)')}
          </div>
          <div className="text-2xl font-semibold mt-2 text-white font-mono-tech">9.29</div>
          <p className="text-[11px] text-[#a2a9b0] mt-1">
            9.2× E0 (1.01) · 2.36× E1 (3.93) · 0–15m: 11.84
          </p>
        </div>

        <div className="bg-[#21272a] border border-[#343a3f] rounded-sm p-4">
          <div className="flex items-center gap-2 text-amber-300 text-[11px] font-mono-tech uppercase tracking-wider">
            <Clock className="w-3.5 h-3.5" /> {t('Labeling Hours Saved', 'Số giờ gán Label tiết kiệm')}
          </div>
          <div className="text-2xl font-semibold mt-2 text-white font-mono-tech">
            {Math.round(savedHours).toLocaleString()} h
          </div>
          <p className="text-[11px] text-[#a2a9b0] mt-1">
            {savingsPct.toFixed(1)}% {t('manual effort reduction', 'giảm công sức thủ công')}
          </p>
        </div>

        <div className="bg-[#21272a] border border-[#343a3f] rounded-sm p-4">
          <div className="flex items-center gap-2 text-[#00E0FF] text-[11px] font-mono-tech uppercase tracking-wider">
            <Calculator className="w-3.5 h-3.5" /> {t('Break-even (N*)', 'Điểm hòa vốn (N*)')}
          </div>
          <div className="text-2xl font-semibold mt-2 text-white font-mono-tech">
            {breakEvenN.toLocaleString()} {t('boxes', 'box')}
          </div>
          <p className="text-[11px] text-[#a2a9b0] mt-1">
            {t(
              `~${savedVndBillion.toFixed(2)}B VND saved at N=${numBoxes.toLocaleString()}`,
              `Tiết kiệm ~${savedVndBillion.toFixed(2)} tỷ VND tại N=${numBoxes.toLocaleString()}`,
            )}
          </p>
        </div>
      </div>

      {/* Main 2-column grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Verified Colab Benchmark Card */}
        <div className="bg-[#21272a] border border-[#343a3f] rounded-sm p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-[#343a3f] pb-3">
            <div>
              <h3 className="text-sm font-semibold text-white">
                {t('Verified Real-Rain Ablation (CenterPoint-Pillars)', 'Ablation trên mưa thật đã xác thực (CenterPoint-Pillars)')}
              </h3>
              <p className="text-[11px] text-[#a2a9b0] font-mono-tech mt-0.5">
                TRUE_RAIN_BENCHMARK_FINAL.json ·{' '}
                {t(
                  '16 SG Rain Scenes (150 fr) & 38 All Rain (446 fr)',
                  '16 Scene mưa SG (150 frame) & 38 Scene mưa tổng (446 frame)',
                )}
              </p>
            </div>
            <span className="text-[10px] font-mono-tech px-2 py-0.5 rounded-sm bg-[#00FF66]/15 text-[#00FF66] border border-[#00FF66]/40">
              {t('VERIFIED COLAB', 'ĐÃ XÁC THỰC TRÊN COLAB')}
            </span>
          </div>

          <div className="space-y-3.5 pt-1">
            {REAL_BENCHMARK_ROWS.map((row) => (
              <div key={row.id} className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className={row.highlight ? 'font-semibold text-[#00FF66]' : 'text-slate-200'}>
                    {t(row.name, row.nameVi)}
                  </span>
                  <span className="text-[#c1c7cd] font-mono-tech text-[11px]">
                    {t('SG Rain', 'Mưa SG')}: <strong className="text-white">{row.sgRainMap.toFixed(2)}</strong> | {t('Moto', 'Xe máy')}:{' '}
                    <strong className={row.highlight ? 'text-[#00FF66]' : 'text-[#00E0FF]'}>
                      {row.sgMotoAp.toFixed(2)}
                    </strong>{' '}
                    | {t('Clear', 'Trời quang')}: {row.clearMap.toFixed(2)}
                  </span>
                </div>
                <div className="w-full h-2 bg-[#121619] rounded-xs overflow-hidden border border-[#343a3f]/60">
                  <div
                    className={`h-full transition-all ${
                      row.highlight ? 'bg-gradient-to-r from-[#00E0FF] to-[#00FF66]' : 'bg-[#697077]'
                    }`}
                    style={{ width: `${Math.min(100, (row.sgRainMap / 35) * 100)}%` }}
                  />
                </div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-3 gap-2 pt-3 border-t border-[#343a3f] font-mono-tech text-[11px]">
            <div className="bg-[#121619] border border-[#343a3f] p-2.5 rounded-sm">
              <div className="text-[#878d96] uppercase text-[10px]">{t('0–15m Braking Zone', 'Vùng phanh 0–15m')}</div>
              <div className="text-white font-semibold mt-0.5">{t('Car', 'Ô tô')} 90.96%</div>
              <div className="text-[#00FF66] text-[10px]">{t('Moto', 'Xe máy')} 11.84 (12.9× E0)</div>
            </div>
            <div className="bg-[#121619] border border-[#343a3f] p-2.5 rounded-sm">
              <div className="text-[#878d96] uppercase text-[10px]">{t('30–48m Far Rain', 'Mưa tầm xa 30–48m')}</div>
              <div className="text-white font-semibold mt-0.5">mAP 7.63</div>
              <div className="text-[#00E0FF] text-[10px]">{t('Only model Moto > 0', 'Model duy nhất có AP xe máy > 0')}</div>
            </div>
            <div className="bg-[#121619] border border-[#343a3f] p-2.5 rounded-sm">
              <div className="text-[#878d96] uppercase text-[10px]">Physics JS-Div</div>
              <div className="text-white font-semibold mt-0.5">
                +{REAL_CALIBRATION_STATS.improvementVsE2Pct}%
              </div>
              <div className="text-[#00FF66] text-[10px]">js_rng = 0.0004</div>
            </div>
          </div>
        </div>

        {/* VinFast Labeling ROI Calculator */}
        <div className="bg-[#21272a] border border-[#343a3f] rounded-sm p-5 space-y-5">
          <div className="border-b border-[#343a3f] pb-3">
            <h3 className="text-sm font-semibold text-white">
              {t('VinFast 3D Auto-Labeling ROI Calculator', 'Công cụ tính ROI Auto-Labeling 3D cho VinFast')}
            </h3>
            <p className="text-[11px] text-[#a2a9b0] font-mono-tech mt-0.5">
              N* = T_setup / (t_manual − t_QA) &nbsp;|&nbsp; S = 1 − (T_setup + N·t_QA) / (N·t_manual)
            </p>
          </div>

          <div className="space-y-4">
            <div>
              <div className="flex justify-between text-xs mb-1">
                <span className="text-[#c1c7cd]">{t('Target dataset volume (N)', 'Quy mô Dataset mục tiêu (N)')}</span>
                <span className="font-mono-tech font-semibold text-[#00E0FF]">
                  {numBoxes.toLocaleString()} {t('3D boxes', 'box 3D')}
                </span>
              </div>
              <input
                type="range"
                min={10000}
                max={500000}
                step={10000}
                value={numBoxes}
                onChange={(e) => setNumBoxes(Number(e.target.value))}
                className="w-full accent-[#00E0FF]"
              />
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <div className="flex justify-between text-xs mb-1">
                  <span className="text-[#a2a9b0]">{t('Manual box time', 'Thời gian vẽ box thủ công')}</span>
                  <span className="font-mono-tech text-white">{manualSecPerBox}s / box</span>
                </div>
                <input
                  type="range"
                  min={20}
                  max={150}
                  value={manualSecPerBox}
                  onChange={(e) => setManualSecPerBox(Number(e.target.value))}
                  className="w-full accent-[#00FF66]"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs mb-1">
                  <span className="text-[#a2a9b0]">{t('Automated QA time', 'Thời gian QA tự động')}</span>
                  <span className="font-mono-tech text-white">{qaSecPerBox}s / box</span>
                </div>
                <input
                  type="range"
                  min={2}
                  max={25}
                  value={qaSecPerBox}
                  onChange={(e) => setQaSecPerBox(Number(e.target.value))}
                  className="w-full accent-[#00FF66]"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <div className="flex justify-between text-xs mb-1">
                  <span className="text-[#a2a9b0]">{t('Pipeline setup (T_setup)', 'Thiết lập Pipeline (T_setup)')}</span>
                  <span className="font-mono-tech text-white">{setupHours}h</span>
                </div>
                <input
                  type="range"
                  min={20}
                  max={200}
                  step={10}
                  value={setupHours}
                  onChange={(e) => setSetupHours(Number(e.target.value))}
                  className="w-full accent-[#00E0FF]"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs mb-1">
                  <span className="text-[#a2a9b0]">{t('Annotator rate', 'Đơn giá người Annotation')}</span>
                  <span className="font-mono-tech text-white">${hourlyRateUsd}/h</span>
                </div>
                <input
                  type="range"
                  min={5}
                  max={30}
                  value={hourlyRateUsd}
                  onChange={(e) => setHourlyRateUsd(Number(e.target.value))}
                  className="w-full accent-[#00E0FF]"
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 pt-3 border-t border-[#343a3f]">
            <div className="bg-[#121619] border border-[#343a3f] rounded-sm p-3">
              <div className="text-[10px] font-mono-tech uppercase text-[#878d96]">{t('Estimated Savings (USD)', 'Ước tính tiết kiệm (USD)')}</div>
              <div className="text-xl font-bold text-[#00FF66] font-mono-tech mt-0.5">
                ${Math.round(savedUsd).toLocaleString()}
              </div>
            </div>
            <div className="bg-[#121619] border border-[#343a3f] rounded-sm p-3">
              <div className="text-[10px] font-mono-tech uppercase text-[#878d96]">{t('Estimated Savings (VND)', 'Ước tính tiết kiệm (VND)')}</div>
              <div className="text-xl font-bold text-[#00E0FF] font-mono-tech mt-0.5">
                {t(`${savedVndBillion.toFixed(2)}B VND`, `${savedVndBillion.toFixed(2)} tỷ VND`)}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
