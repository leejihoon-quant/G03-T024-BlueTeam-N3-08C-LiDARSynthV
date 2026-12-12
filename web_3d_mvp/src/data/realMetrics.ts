/**
 * 100% Real Verified Experimental Results from Google Colab Pro (NB1 & NB3)
 * Source: public/real_demo_assets/reports/TRUE_RAIN_BENCHMARK_FINAL.json
 *         public/real_demo_assets/reports/wave2_calibration_report.json
 */

export interface RealBenchmarkRow {
  id: string;
  name: string;
  /** Vietnamese display name (technical terms kept in English) */
  nameVi: string;
  shortDesc: string;
  clearMap: number;
  allRainMap: number;
  sgRainMap: number;
  sgMotoAp: number;
  sgPedAp: number;
  near0_15Map: number;
  near0_15Car: number;
  near0_15Moto: number;
  far30_48Moto: number;
  far30_48Map: number;
  highlight?: boolean;
}

export const REAL_BENCHMARK_ROWS: RealBenchmarkRow[] = [
  {
    id: 'E0',
    name: 'E0 · Clear-Only Baseline',
    nameVi: 'E0 · Baseline chỉ trời quang',
    shortDesc: 'Trained on clear daytime scans only (no augmentation)',
    clearMap: 15.84,
    allRainMap: 13.53,
    sgRainMap: 15.88,
    sgMotoAp: 1.01,
    sgPedAp: 7.49,
    near0_15Map: 31.55,
    near0_15Car: 73.28,
    near0_15Moto: 0.92,
    far30_48Moto: 0.0,
    far30_48Map: 3.0,
  },
  {
    id: 'E1',
    name: 'E1 · Standard 3D Aug (2-seed Mean)',
    nameVi: 'E1 · Data Augmentation 3D chuẩn (trung bình 2 seed)',
    shortDesc: 'Global rotation, Y-flip, scale (mean of seed 42 & 102)',
    clearMap: 29.11,
    allRainMap: 24.04,
    sgRainMap: 26.93,
    sgMotoAp: 3.93,
    sgPedAp: 19.42,
    near0_15Map: 46.97,
    near0_15Car: 90.44,
    near0_15Moto: 6.76,
    far30_48Moto: 0.04,
    far30_48Map: 5.37,
  },
  {
    id: 'E2',
    name: 'E2 · Naive Random Noise',
    nameVi: 'E2 · Random Noise ngây thơ',
    shortDesc: 'Standard Aug + random point drop & uniform noise (no physics)',
    clearMap: 28.48,
    allRainMap: 25.26,
    sgRainMap: 27.51,
    sgMotoAp: 6.02,
    sgPedAp: 17.34,
    near0_15Map: 48.39,
    near0_15Car: 90.4,
    near0_15Moto: 9.19,
    far30_48Moto: 0.0,
    far30_48Map: 6.34,
  },
  {
    id: 'E3',
    name: 'E3 · Tropical Rain Physics Only',
    nameVi: 'E3 · Chỉ vật lý mưa nhiệt đới',
    shortDesc: 'Calibrated Beer-Lambert rain + wet road (without VN object bank)',
    clearMap: 25.81,
    allRainMap: 21.7,
    sgRainMap: 25.09,
    sgMotoAp: 5.87,
    sgPedAp: 16.86,
    near0_15Map: 44.16,
    near0_15Car: 91.01,
    near0_15Moto: 6.56,
    far30_48Moto: 0.0,
    far30_48Map: 3.36,
  },
  {
    id: 'E5_v2',
    name: 'E5_v2 · VSynthetic (Full Engine)',
    nameVi: 'E5_v2 · VSynthetic (Engine đầy đủ)',
    shortDesc: 'Ground-aligned VN Object Bank + Range Image Z-buffer + Calibrated Rain',
    clearMap: 28.84,
    allRainMap: 25.3,
    sgRainMap: 28.36,
    sgMotoAp: 9.29,
    sgPedAp: 20.34,
    near0_15Map: 48.81,
    near0_15Car: 90.96,
    near0_15Moto: 11.84,
    far30_48Moto: 2.64,
    far30_48Map: 7.63,
    highlight: true,
  },
];

export const REAL_CALIBRATION_STATS = {
  e2CombinedJs: 0.0442,
  physicsCombinedJs: 0.01,
  jsIntensity: 0.0164,
  jsRange: 0.0004,
  improvementVsE2Pct: 77.38,
  alphaScale: 0.2,
  backscatterScale: 0.1,
  wetRoadLevel: 0.9,
  realAvgPoints: 34717,
  vnBankTotal: 1500,
  trainClearScenes: 187,
  trueRainScenes: 38,
  sgTrueRainScenes: 16,
};

export interface RealDemoSceneOption {
  id: string;
  folder: 'scenes' | 'calib_scenes';
  title: string;
  subtitle: string;
  /** Vietnamese title / subtitle (technical terms kept in English) */
  titleVi: string;
  subtitleVi: string;
  rainMmH: number;
  gtCount?: number;
  e0Count?: number;
  e5Count?: number;
  vnGain?: number;
}

export const REAL_DEMO_SCENES: RealDemoSceneOption[] = [
  {
    id: 'sg_true_rain_1',
    folder: 'scenes',
    title: 'SG Rain #1 · Urban Crossing',
    subtitle: 'Real Singapore Rain · E5_v2 detects +34 boxes (+32 Moto/Ped) vs E0',
    titleVi: 'Mưa SG #1 · Giao lộ đô thị',
    subtitleVi: 'Mưa thật Singapore · E5_v2 phát hiện +34 box (+32 xe máy/người đi bộ) so với E0',
    rainMmH: 35,
    gtCount: 61,
    e0Count: 18,
    e5Count: 50,
    vnGain: 32,
  },
  {
    id: 'sg_true_rain_2',
    folder: 'scenes',
    title: 'SG Rain #2 · Dense Traffic',
    subtitle: 'Real Singapore Rain · E5_v2 detects +25 boxes (+22 Moto/Ped) vs E0',
    titleVi: 'Mưa SG #2 · Giao thông đông đúc',
    subtitleVi: 'Mưa thật Singapore · E5_v2 phát hiện +25 box (+22 xe máy/người đi bộ) so với E0',
    rainMmH: 35,
    gtCount: 64,
    e0Count: 24,
    e5Count: 50,
    vnGain: 22,
  },
  {
    id: 'sg_true_rain_3',
    folder: 'scenes',
    title: 'SG Rain #3 · Wet Arterial',
    subtitle: 'Real Singapore Rain · E5_v2 detects +22 boxes (+19 Moto/Ped) vs E0',
    titleVi: 'Mưa SG #3 · Trục đường chính ướt',
    subtitleVi: 'Mưa thật Singapore · E5_v2 phát hiện +22 box (+19 xe máy/người đi bộ) so với E0',
    rainMmH: 35,
    gtCount: 60,
    e0Count: 27,
    e5Count: 50,
    vnGain: 19,
  },
  {
    id: 'sg_true_rain_4',
    folder: 'scenes',
    title: 'SG Rain #4 · Heavy Spray',
    subtitle: 'Real Singapore Rain · E5_v2 detects +18 boxes (+16 Moto/Ped) vs E0',
    titleVi: 'Mưa SG #4 · Bụi nước dày đặc',
    subtitleVi: 'Mưa thật Singapore · E5_v2 phát hiện +18 box (+16 xe máy/người đi bộ) so với E0',
    rainMmH: 40,
    gtCount: 64,
    e0Count: 23,
    e5Count: 41,
    vnGain: 16,
  },
  {
    id: 'sg_true_rain_5',
    folder: 'scenes',
    title: 'SG Rain #5 · Night Wet Road',
    subtitle: 'Real Singapore Rain · E5_v2 detects +13 boxes (+14 Moto/Ped) vs E0',
    titleVi: 'Mưa SG #5 · Đường ướt ban đêm',
    subtitleVi: 'Mưa thật Singapore · E5_v2 phát hiện +13 box (+14 xe máy/người đi bộ) so với E0',
    rainMmH: 45,
    gtCount: 57,
    e0Count: 16,
    e5Count: 33,
    vnGain: 14,
  },
  {
    id: 'calib_sg_0',
    folder: 'calib_scenes',
    title: 'Physics Sweep · 0 mm/h (Clear)',
    subtitle: 'Calibrated Singapore baseline scan (34,720 pts)',
    titleVi: 'Physics Sweep · 0 mm/h (Trời quang)',
    subtitleVi: 'Bản quét baseline Singapore đã calibration (34,720 điểm)',
    rainMmH: 0,
  },
  {
    id: 'calib_sg_35',
    folder: 'calib_scenes',
    title: 'Physics Sweep · 35 mm/h (Monsoon)',
    subtitle: 'Calibrated Beer-Lambert attenuation + wet road (27,785 pts)',
    titleVi: 'Physics Sweep · 35 mm/h (Gió mùa)',
    subtitleVi: 'Attenuation Beer-Lambert đã calibration + đường ướt (27,785 điểm)',
    rainMmH: 35,
  },
  {
    id: 'calib_sg_55',
    folder: 'calib_scenes',
    title: 'Physics Sweep · 55 mm/h (Storm)',
    subtitle: 'Extreme Vietnam tropical downpour simulation (26,522 pts)',
    titleVi: 'Physics Sweep · 55 mm/h (Bão)',
    subtitleVi: 'Rain Simulation mưa nhiệt đới cực lớn ở Việt Nam (26,522 điểm)',
    rainMmH: 55,
  },
];

export const WORLDQUANT_JSON_STREAM = `{
  "engine": "LiDARSynthV_v2.0",
  "target_domain": "Vietnam_Autonomous_Mobility_VinFast",
  "sensor_model": "Velodyne_HDL32E_905nm",
  "physics_calibration": {
    "metric": "Jensen_Shannon_Divergence",
    "e2_random_noise_js": 0.04420,
    "lidarsynthv_physics_js": 0.01000,
    "js_range_error": 0.00040,
    "fidelity_gain_vs_e2": "+77.38%",
    "alpha_scale": 0.20,
    "backscatter_scale": 0.10,
    "wet_road_specular": 0.90
  },
  "vn_object_bank": {
    "source": "nuScenes_SE_Asia_Real_LiDAR",
    "motorbikes_cropped": 500,
    "pedestrians_cropped": 500,
    "cars_cropped": 500,
    "placement": "local_ground_z_aligned",
    "occlusion": "spherical_range_image_z_buffer"
  },
  "benchmark_true_rain_singapore_16_scenes": {
    "E0_clear_only": { "mAP": 15.88, "AP_motorbike": 1.01, "AP_pedestrian": 7.49 },
    "E1_std_aug_mean": { "mAP": 26.93, "AP_motorbike": 3.93, "AP_pedestrian": 19.42 },
    "E2_random_noise": { "mAP": 27.51, "AP_motorbike": 6.02, "AP_pedestrian": 17.34 },
    "E5_v2_LiDARSynthV": {
      "mAP": 28.36,
      "AP_car": 55.45,
      "AP_motorbike": 9.29,
      "AP_pedestrian": 20.34,
      "clear_retention_delta": -0.27
    }
  },
  "critical_braking_zone_0_15m_true_rain": {
    "AP_car": 90.96,
    "AP_motorbike": 11.84,
    "AP_pedestrian": 43.61,
    "mAP": 48.81
  },
  "long_range_attenuation_30_48m_true_rain": {
    "E0_motorbike_AP": 0.00,
    "E2_motorbike_AP": 0.00,
    "LiDARSynthV_motorbike_AP": 2.64,
    "LiDARSynthV_mAP": 7.63
  },
  "showcase_frame": {
    "scene_id": "sg_true_rain_1",
    "ground_truth_boxes": 61,
    "E0_detected": 18,
    "LiDARSynthV_detected": 50,
    "vn_vulnerable_road_users_recovered": "+32"
  },
  "reproducibility_manifest": {
    "auto_annotation_accuracy": "100.0%",
    "manual_labeling_cost_ref_sec": 114.0,
    "pipeline_qa_sec": 8.0,
    "seed": 42,
    "status": "VERIFIED_ON_REAL_RAIN"
  }
}`;

/**
 * Latest measured result, the one shown in film v3.1: CenterPoint-Pillars on nuScenes, E1 (baseline) vs E7
 * (+ Synthetic rain / night data), 3 seeds each, mAP over car / motorbike / pedestrian, scene-level bootstrap.
 * Source: RECIPE_E9_BENCHMARK.json (Colab, 2026-12-11), group_means.old and bootstrap["E7-E1"].old.
 */
export const REAL_E7_RESULT = {
  rainFrames: 446,
  rain: { base: 24.0, ours: 26.5, diff: 2.6, ci: [1.51, 4.06] as [number, number] },
  night: { base: 26.74, ours: 29.49, diff: 2.77, ci: [0.35, 5.15] as [number, number] },
  rainMotoDiff: 2.51,
  seeds: 3,
};

/**
 * Final detector, the one in film v3.3's Train beat: PillarNet-18 trained on Synthetic data, test with TTA on
 * 3,000 held-out frames of simulated 30 mm/h rain. A simulated-rain score: never shown on one axis with E7.
 */
export const REAL_FINAL_DETECTOR = {
  map: 49.4,
  testFrames: 3000,
  trainSamples: 13100,
  classes: [
    { id: 'car', ap: 80.6 },
    { id: 'truck', ap: 66.0 },
    { id: 'pedestrian', ap: 64.8 },
    { id: 'motorcycle', ap: 21.9 },
    { id: 'bicycle', ap: 13.6 },
  ] as { id: 'car' | 'truck' | 'pedestrian' | 'motorcycle' | 'bicycle'; ap: number }[],
};
