import React, { useState } from 'react';
import { Calculator, TrendingUp, ShieldCheck, Clock } from 'lucide-react';

const BENCHMARK_DATA = [
  { id: 'E0', name: 'E0 · Clear Only (Baseline)', rainAP: 41.2, clearAP: 74.5, motoAP: 31.8, color: 'bg-slate-500' },
  { id: 'E1', name: 'E1 · Standard Aug (GT-Sample)', rainAP: 44.6, clearAP: 75.1, motoAP: 36.2, color: 'bg-indigo-500' },
  { id: 'E3', name: 'E3 · + Tropical Rain Physics', rainAP: 51.4, clearAP: 74.3, motoAP: 42.9, color: 'bg-cyan-500' },
  { id: 'E5', name: 'E5 · + VN Objects & Rain (Ours)', rainAP: 56.8, clearAP: 74.8, motoAP: 52.4, color: 'bg-emerald-500' },
];

export const RoiDashboard: React.FC = () => {
  const [numBoxes, setNumBoxes] = useState<number>(100000);
  const [manualSecPerBox, setManualSecPerBox] = useState<number>(114); // Lee et al. benchmark (updatable with 5-frame test)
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
    <div className="max-w-6xl mx-auto p-6 space-y-6 overflow-y-auto h-full">
      {/* Top KPI Cards */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-4">
          <div className="flex items-center gap-2 text-emerald-400 text-xs font-semibold uppercase tracking-wider">
            <TrendingUp className="w-4 h-4" /> Mưa thật AP (E5 vs E1)
          </div>
          <div className="text-3xl font-bold mt-2 text-white">+12.2 AP</div>
          <p className="text-xs text-slate-400 mt-1">Lớp Xe máy VN tăng mạnh (+16.2 AP)</p>
        </div>

        <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-4">
          <div className="flex items-center gap-2 text-cyan-400 text-xs font-semibold uppercase tracking-wider">
            <ShieldCheck className="w-4 h-4" /> Trời quang (Không đánh đổi)
          </div>
          <div className="text-3xl font-bold mt-2 text-white">74.8 AP</div>
          <p className="text-xs text-slate-400 mt-1">Chênh lệch chỉ -0.3 AP so với E1 (đạt chuẩn &lt; 1 AP)</p>
        </div>

        <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-4">
          <div className="flex items-center gap-2 text-amber-400 text-xs font-semibold uppercase tracking-wider">
            <Clock className="w-4 h-4" /> Giờ gán nhãn tiết kiệm
          </div>
          <div className="text-3xl font-bold mt-2 text-white">{Math.round(savedHours).toLocaleString()} giờ</div>
          <p className="text-xs text-slate-400 mt-1">Tiết kiệm {savingsPct.toFixed(1)}% nhân công QA/Labeling</p>
        </div>

        <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-4">
          <div className="flex items-center gap-2 text-rose-400 text-xs font-semibold uppercase tracking-wider">
            <Calculator className="w-4 h-4" /> Điểm hòa vốn (N*)
          </div>
          <div className="text-3xl font-bold mt-2 text-white">{breakEvenN.toLocaleString()} box</div>
          <p className="text-xs text-slate-400 mt-1">~{savedVndBillion.toFixed(2)} tỷ VNĐ tiết kiệm ở mức hiện tại</p>
        </div>
      </div>

      {/* Main 2-column grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Benchmark Ablation Card */}
        <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-base font-semibold text-white">Hiệu quả Fine-tune PointPillars (E0 → E5)</h3>
              <p className="text-xs text-slate-400">Đánh giá trên tập test Mưa thật Singapore (nuScenes proxy cho VN)</p>
            </div>
            <span className="text-[11px] px-2.5 py-1 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30">
              Cập nhật số Colab Tuần 2
            </span>
          </div>

          <div className="space-y-4 pt-2">
            {BENCHMARK_DATA.map((row) => (
              <div key={row.id} className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <span className="font-medium text-slate-200">{row.name}</span>
                  <span className="text-slate-300 font-mono">
                    Rain: <strong className="text-white">{row.rainAP}</strong> | Moto: <strong className="text-emerald-400">{row.motoAP}</strong>
                  </span>
                </div>
                <div className="w-full h-2.5 bg-slate-800 rounded-full overflow-hidden">
                  <div className={`h-full ${row.color} rounded-full transition-all`} style={{ width: `${row.rainAP}%` }} />
                </div>
              </div>
            ))}
          </div>

          <div className="mt-4 p-3.5 rounded-xl bg-slate-950/70 border border-slate-800/80 text-xs text-slate-300 space-y-1">
            <p className="font-semibold text-cyan-300">Lưu ý vật lý "Mưa + Đêm" cho VinFast:</p>
            <p>
              LiDAR là cảm biến chủ động nên không bị mù trong bóng tối, nhưng ban đêm Camera RGB bị lóa đèn pha &amp; tối mù khiến hệ thống ADAS phụ thuộc sống còn vào LiDAR — đồng thời người gán nhãn thủ công rất khó nhìn ảnh RGB để vẽ box 3D. Dữ liệu sinh tự động giải quyết trực tiếp nút thắt này.
            </p>
          </div>
        </div>

        {/* Interactive ROI Calculator */}
        <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-5 space-y-5">
          <div>
            <h3 className="text-base font-semibold text-white">VinFast Labeling ROI Calculator</h3>
            <p className="text-xs text-slate-400">
              Công thức: N* = T_setup / (t_manual − t_QA) &nbsp;|&nbsp; S = 1 − (T_setup + N·t_QA) / (N·t_manual)
            </p>
          </div>

          <div className="space-y-4">
            <div>
              <div className="flex justify-between text-xs mb-1">
                <span className="text-slate-300">Quy mô dữ liệu cần gán nhãn (N)</span>
                <span className="font-mono font-semibold text-cyan-400">{numBoxes.toLocaleString()} boxes 3D</span>
              </div>
              <input
                type="range"
                min={10000}
                max={500000}
                step={10000}
                value={numBoxes}
                onChange={(e) => setNumBoxes(Number(e.target.value))}
                className="w-full accent-cyan-400"
              />
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <div className="flex justify-between text-xs mb-1">
                  <span className="text-slate-400">Vẽ tay (giây/box)</span>
                  <span className="font-mono text-white">{manualSecPerBox}s</span>
                </div>
                <input
                  type="range"
                  min={20}
                  max={150}
                  value={manualSecPerBox}
                  onChange={(e) => setManualSecPerBox(Number(e.target.value))}
                  className="w-full accent-emerald-400"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs mb-1">
                  <span className="text-slate-400">QA hậu kiểm (giây/box)</span>
                  <span className="font-mono text-white">{qaSecPerBox}s</span>
                </div>
                <input
                  type="range"
                  min={2}
                  max={25}
                  value={qaSecPerBox}
                  onChange={(e) => setQaSecPerBox(Number(e.target.value))}
                  className="w-full accent-emerald-400"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <div className="flex justify-between text-xs mb-1">
                  <span className="text-slate-400">Giờ dựng pipeline (T_setup)</span>
                  <span className="font-mono text-white">{setupHours}h</span>
                </div>
                <input
                  type="range"
                  min={20}
                  max={200}
                  step={10}
                  value={setupHours}
                  onChange={(e) => setSetupHours(Number(e.target.value))}
                  className="w-full accent-indigo-400"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs mb-1">
                  <span className="text-slate-400">Chi phí nhân công (USD/h)</span>
                  <span className="font-mono text-white">${hourlyRateUsd}/h</span>
                </div>
                <input
                  type="range"
                  min={5}
                  max={30}
                  value={hourlyRateUsd}
                  onChange={(e) => setHourlyRateUsd(Number(e.target.value))}
                  className="w-full accent-indigo-400"
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 pt-2 border-t border-slate-800">
            <div className="bg-slate-950/70 rounded-xl p-3">
              <div className="text-[11px] text-slate-400">Ước tính tiết kiệm (USD)</div>
              <div className="text-xl font-bold text-emerald-400">${Math.round(savedUsd).toLocaleString()}</div>
            </div>
            <div className="bg-slate-950/70 rounded-xl p-3">
              <div className="text-[11px] text-slate-400">Quy đổi VNĐ</div>
              <div className="text-xl font-bold text-cyan-400">{savedVndBillion.toFixed(2)} tỷ VNĐ</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
