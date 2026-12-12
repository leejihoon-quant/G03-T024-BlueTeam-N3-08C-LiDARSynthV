/** Landing page copy in English and Vietnamese. Figures come from realMetrics and are formatted per locale. */

export type Lang = 'en' | 'vi';

export const LOCALES: Record<Lang, string> = { en: 'en-US', vi: 'vi-VN' };

/** Format a number for the active locale with a fixed number of decimals. */
export const fmt = (lang: Lang, n: number, digits = 0) =>
  n.toLocaleString(LOCALES[lang], { minimumFractionDigits: digits, maximumFractionDigits: digits });

export interface LandingCopy {
  title: string;
  skip: string;
  langSwitch: { label: string; aria: string };
  nav: { aria: string; vision: string; simulate: string; physics: string; benchmarks: string; film: string; studio: string };
  hero: {
    title: string;
    lead: string;
    open: string;
    watch: string;
    rainCaption: (id: string) => string;
    videoCaption: string;
    cloudCaption: string;
    hold: string;
    turn: string;
    replay: string;
  };
  frame: { title: string; gt: string; e0: string; e5: string; compare: string };
  cases: {
    title: string; lead: string; alt: string; labels: string[];
    blindTitle: string; blindBody: string; blindAlt: string;
  };
  chapters: {
    title: string; lead: string; weatherAlt: string; weatherCaption: string;
    items: { kicker: string; title: string; body: string; video: string }[];
  };
  result: {
    kicker: string; title: string; lead: string; rain: string; night: string; moto: string;
    ci: (a: string, b: string) => string; base: (v: string) => string; earlier: string;
    finalTitle: string; finalLead: string; finalMap: (n: string) => string; finalNote: string;
    cls: Record<'car' | 'truck' | 'pedestrian' | 'motorcycle' | 'bicycle', string>;
  };
  gap: { title: string; figureLabel: string; rows: { title: string; body: string }[] };
  engine: {
    title: string;
    js: { title: string; naive: string; physics: string; closer: string };
    beer: { title: string; alpha: string; backscatter: string; jsRange: string };
    zbuf: { alt: string; title: string; body: string };
    bank: { title: string; body: string };
    labels: { title: string; body: string; auto: string; faster: string };
  };
  bench: {
    title: string;
    lead: (scenes: number, sgScenes: number) => string;
    motoGain: string;
    nearCar: string;
    farMoto: string;
    chartAria: string;
    ratioNote: (r: string) => string;
    gainNote: (g: string) => string;
    showTable: string;
    tableAria: string;
    headers: string[];
    rows: Record<string, string>;
    note: (cost: string) => string;
    from: string;
    to: string;
    axis: string;
    bestNote: string;
  };
  close: { title: string; lead: string; launch: string; roi: string; alt: string };
  footer: { sign: string; team: { role: string; names: string }[]; film: string; studio: string };
}

export const COPY: Record<Lang, LandingCopy> = {
  en: {
    title: 'Synthetic: Engineering every edge case.',
    skip: 'Skip to content',
    langSwitch: { label: 'Tiếng Việt', aria: 'Xem trang bằng tiếng Việt' },
    nav: {
      aria: 'Sections',
      vision: 'Hard cases',
      simulate: 'Simulate',
      physics: 'Physics',
      benchmarks: 'Results',
      film: 'Film',
      studio: 'Launch Studio',
    },
    hero: {
      title: 'Engineering every edge case.',
      lead: 'Machines only know what they have been shown. Synthetic builds the rare cases, monsoon rain, spray, occlusion, dense motorbikes, into real LiDAR scans, labels included.',
      open: 'Open the 3D Studio',
      watch: 'Introduction',
      rainCaption: (id) => `Real Singapore rain LiDAR scan, scene ${id}`,
      videoCaption: 'Real street LiDAR, 2.9 million points, Toronto-3D',
      cloudCaption: 'The same frame, lifted into a 3D point cloud',
      hold: 'Pause',
      turn: 'Play',
      replay: 'Replay',
    },
    frame: {
      title: 'One rainy frame. 32 more found.',
      gt: 'Objects really there',
      e0: 'Clear-weather model, E0',
      e5: 'Synthetic, E5_v2',
      compare: 'Compare in 3D',
    },
    cases: {
      title: 'The moments that matter are the ones it rarely sees.',
      lead: 'One storm, four hard cases. A camera detector misses or doubts most of these road users.',
      alt: 'Four rainy scenes with camera detections: an occluded crossing, a flooded road, spray and fog on a highway, glare at night',
      labels: ['occluded', 'flooded', 'spray + fog', 'glare'],
      blindTitle: 'The camera goes blind. The laser still sees shape.',
      blindBody: 'Rain pits the scan: far returns drop out and the beam scatters back near the sensor. That is what Synthetic simulates, point by point.',
      blindAlt: 'A real street LiDAR scan with simulated rain: dropout far away, backscatter clutter near the sensor',
    },
    chapters: {
      title: 'A cutting-edge toolkit for data annotation and synthesis.',
      lead: 'Real LiDAR scans in, rare cases out, every object labeled.',
      weatherAlt: 'The same real scan in four weathers: clear, drizzle, monsoon and storm',
      weatherCaption: 'The same real scan: clear, drizzle 5 mm/h, monsoon 35 mm/h, storm 55 mm/h.',
      items: [
        { kicker: '01 Simulate', title: 'Any storm, on demand.', body: 'One real scene goes from clear to 55 mm/h. Rain is simulated beam by beam: attenuation, backscatter, wet-road dropout.', video: 'sim-storm' },
        { kicker: '02 Label', title: 'Labels come with the data.', body: 'Every inserted object ships its 3D box. Auto pre-label for the rest: RANSAC ground, clustering, L-shape fit.', video: 'sim-label' },
        { kicker: '02 Label', title: 'Tracks, across every frame.', body: 'Keyframes interpolate between frames; overlaps and shared points are flagged red, frame by frame.', video: 'sim-track' },
      ],
    },
    result: {
      kicker: '03 Train',
      title: 'Synthetic data lifts accuracy in real rain.',
      lead: 'CenterPoint-Pillars on nuScenes, trained with and without Synthetic rain and night data. 3 seeds each; 95% intervals from a scene-level bootstrap.',
      rain: 'mAP on 446 real rainy frames',
      night: 'mAP at night',
      moto: 'Motorbike AP in real rain',
      ci: (a, b) => `95% CI ${a} to ${b}`,
      base: (v) => `baseline ${v}`,
      earlier: 'Earlier ablation, Singapore true rain',
      finalTitle: 'Final detector, trained on Synthetic data',
      finalLead: 'PillarNet-18 · simulated 30 mm/h rain · 13,100 training samples.',
      finalMap: (n) => `mAP on ${n} held-out simulated-rain frames`,
      finalNote: 'A simulated-rain test, separate from the real-rain result above. Rare classes are next: Object Bank v2.',
      cls: { car: 'Car', truck: 'Truck', pedestrian: 'Pedestrian', motorcycle: 'Motorcycle', bicycle: 'Bicycle' },
    },
    gap: {
      title: 'Monsoon rain blinds clear-weather perception.',
      figureLabel: 'motorbike AP left when a clear-weather detector meets real rain.',
      rows: [
        { title: 'Vision', body: 'LiDAR geometry holds where cameras glare.' },
        { title: 'Vietnam', body: 'Monsoon rain to 55 mm/h, dense motorbikes.' },
        { title: 'VinFast', body: 'A reproducible data engine for ADAS fleets.' },
      ],
    },
    engine: {
      title: 'Measured rain, not random noise.',
      js: {
        title: 'Closer to real rain',
        naive: 'Random noise',
        physics: 'Synthetic physics',
        closer: '% closer',
      },
      beer: { title: 'Beer-Lambert attenuation', alpha: 'α scale', backscatter: 'Backscatter', jsRange: 'JS range' },
      zbuf: {
        alt: 'Synthetic Studio: a real scan with an inserted object and its 3D box',
        title: 'Z-buffer occlusion',
        body: 'Hidden background points are removed.',
      },
      bank: { title: 'Real VN objects', body: 'Cropped from real scans, placed on the road.' },
      labels: {
        title: 'Labels for free',
        body: 'Every object ships its exact 3D box.',
        auto: 'Auto 3D boxes',
        faster: 'Faster than manual QA',
      },
    },
    bench: {
      title: 'Trained on synthetic monsoon. Proven on real rain.',
      lead: (scenes, sg) => `${scenes} real rainy sequences, ${sg} in Singapore. None used in training.`,
      motoGain: 'Motorbike AP, against the clear-only baseline',
      nearCar: 'Car AP in the 0 to 15 m braking zone',
      farMoto: 'Motorbike AP at 30 to 48 m, the only model above zero',
      chartAria: 'Choose a metric',
      ratioNote: (r) => `E5_v2 scores ${r}× the clear-only baseline here.`,
      gainNote: (g) => `E5_v2 against the clear-only baseline: ${g} AP.`,
      showTable: 'Show the full table',
      tableAria: 'Ablation results, scrolls sideways on small screens',
      headers: ['Training data', 'SG rain mAP', 'Motorbike AP', 'Pedestrian AP', 'Car AP, 0 to 15 m', 'Motorbike AP, 30 to 48 m'],
      rows: {
        E0: 'Clear-only baseline',
        E1: 'Standard 3D augmentation',
        E2: 'Random noise',
        E3: 'Rain physics only',
        E5_v2: 'Synthetic, full engine',
      },
      note: (cost) => `Clear-weather cost: −${cost} AP.`,
      from: 'Clear-only baseline, E0',
      to: 'Synthetic, E5_v2',
      axis: 'AP on real rain, 0 to 100',
      bestNote: 'Bold: the best score in each column.',
    },
    close: {
      title: 'Reality is rare. Data doesn\'t have to be.',
      lead: 'Set the weather, insert road users, export labeled frames.',
      launch: 'Launch Synthetic Studio',
      roi: 'ROI dashboard',
      alt: 'Synthetic Studio with rain controls, scene list and the live 3D scan',
    },
    footer: {
      sign: 'Synthetic, engineering every edge case. From BlueTeam.',
      team: [
        { role: 'Head researcher', names: 'Hoan Thien' },
        { role: 'Data training', names: 'Thanh Duc and Tien Dung' },
        { role: 'Algorithm', names: 'Quang Chung' },
        { role: 'Server and cloud host', names: 'Minh Hieu' },
      ],
      film: 'Launch film',
      studio: 'Studio',
    },
  },

  vi: {
    title: 'Synthetic: Kiến tạo hệ thống dữ liệu trọn vẹn.',
    skip: 'Đến nội dung chính',
    langSwitch: { label: 'English', aria: 'View this page in English' },
    nav: {
      aria: 'Mục lục trang',
      vision: 'Tình huống khó',
      simulate: 'Mô phỏng',
      physics: 'Vật lý',
      benchmarks: 'Kết quả',
      film: 'Phim',
      studio: 'Vào Studio',
    },
    hero: {
      title: 'Kiến tạo hệ thống dữ liệu trọn vẹn.',
      lead: 'Xe tự lái chỉ nhận ra những gì nó từng được học. Synthetic đưa những tình huống hiếm gặp như mưa lớn, nước bắn, vật bị che khuất, xe máy dày đặc vào chính bản quét LiDAR thật, nhãn có sẵn.',
      open: 'Mở Studio 3D',
      watch: 'Xem giới thiệu',
      rainCaption: (id) => `LiDAR quét trong mưa thật ở Singapore, cảnh ${id}`,
      videoCaption: 'LiDAR quét đường phố thật, 2,9 triệu điểm (Toronto-3D)',
      cloudCaption: 'Cùng khung hình đó, dựng thành đám mây điểm 3D',
      hold: 'Tạm dừng',
      turn: 'Phát',
      replay: 'Xem lại',
    },
    frame: {
      title: 'Cùng một khung hình mưa, nhận ra thêm 32 vật thể.',
      gt: 'Vật thể thực tế',
      e0: 'Chỉ học thời tiết đẹp (E0)',
      e5: 'Có dữ liệu Synthetic (E5_v2)',
      compare: 'So sánh trên 3D',
    },
    cases: {
      title: 'Lúc nguy hiểm nhất lại là lúc mô hình ít được học nhất.',
      lead: 'Một cơn mưa, bốn tình huống khó. Camera bỏ sót hoặc nhận diện chập chờn phần lớn người và xe ở đây.',
      alt: 'Bốn cảnh mưa có khung nhận diện của camera: người qua đường bị che khuất, đường ngập, nước bắn và sương mù trên cao tốc, lóa đèn ban đêm',
      labels: ['bị che khuất', 'đường ngập', 'nước bắn + sương mù', 'lóa đèn'],
      blindTitle: 'Camera mất tầm nhìn. Tia laser vẫn thấy hình khối.',
      blindBody: 'Mưa làm bản quét lỗ chỗ: điểm ở xa biến mất, còn sát cảm biến thì hạt mưa dội tia ngược lại thành nhiễu. Synthetic mô phỏng đúng hiện tượng đó, đến từng điểm.',
      blindAlt: 'Bản quét LiDAR đường phố thật với mưa mô phỏng: điểm ở xa biến mất, nhiễu tán xạ dày đặc quanh cảm biến',
    },
    chapters: {
      title: 'Bộ công cụ trọn gói để tạo và gán nhãn dữ liệu.',
      lead: 'Đưa vào bản quét LiDAR thật, nhận về tình huống hiếm, mọi vật thể đều đã có nhãn.',
      weatherAlt: 'Cùng một bản quét thật trong bốn kiểu thời tiết: khô ráo, mưa phùn, mưa gió mùa, giông bão',
      weatherCaption: 'Cùng một bản quét thật: khô ráo, mưa phùn 5 mm/h, mưa gió mùa 35 mm/h, giông bão 55 mm/h.',
      items: [
        { kicker: '01 Mô phỏng', title: 'Thích ứng với đa dạng mưa.', body: 'Một cảnh thật, từ trời khô ráo đến mưa 55 mm/h. Mưa được mô phỏng theo từng tia laser: tín hiệu yếu dần theo khoảng cách, hạt mưa dội tia ngược, mặt đường ướt làm mất điểm.', video: 'sim-storm' },
        { kicker: '02 Gán nhãn', title: 'Dữ liệu sinh ra đã có nhãn.', body: 'Mọi vật thể được chèn vào đều có sẵn hộp 3D. Phần còn lại được gán nhãn sơ bộ tự động: tách mặt đường bằng RANSAC, gom cụm điểm, khớp hộp hình chữ L.', video: 'sim-label' },
        { kicker: '02 Gán nhãn', title: 'Bám theo vật thể qua từng khung hình.', body: 'Chỉ cần đặt vài khung chính, các khung ở giữa được nội suy tự động. Chỗ nào vật thể chồng lên nhau hay dùng chung điểm đều được tô đỏ để kiểm tra.', video: 'sim-track' },
      ],
    },
    result: {
      kicker: '03 Huấn luyện',
      title: 'Dữ liệu Synthetic giúp mô hình nhìn rõ hơn trong mưa thật.',
      lead: 'CenterPoint-Pillars trên nuScenes, huấn luyện có và không có dữ liệu mưa và ban đêm do Synthetic tạo. Mỗi cấu hình chạy 3 lần; khoảng tin cậy 95% tính bằng bootstrap theo cảnh.',
      rain: 'mAP trên 446 khung hình mưa thật',
      night: 'mAP ban đêm',
      moto: 'AP xe máy trong mưa thật',
      ci: (a, b) => `KTC 95%: ${a} đến ${b}`,
      base: (v) => `mô hình gốc ${v}`,
      earlier: 'Thử nghiệm trước đó, mưa thật ở Singapore',
      finalTitle: 'Mô hình hoàn chỉnh, học từ dữ liệu Synthetic',
      finalLead: 'PillarNet-18 · mưa mô phỏng 30 mm/h · 13.100 mẫu huấn luyện.',
      finalMap: (n) => `mAP trên ${n} khung hình mưa mô phỏng chưa từng dùng khi huấn luyện`,
      finalNote: 'Đây là bài kiểm tra trên mưa mô phỏng, tách biệt với kết quả mưa thật ở trên. Bước tiếp theo là các lớp hiếm, với Object Bank v2.',
      cls: { car: 'Ô tô', truck: 'Xe tải', pedestrian: 'Người đi bộ', motorcycle: 'Xe máy', bicycle: 'Xe đạp' },
    },
    gap: {
      title: 'Mưa gió mùa khiến mô hình chỉ quen trời đẹp gần như mù.',
      figureLabel: 'AP xe máy còn lại khi mô hình chỉ học thời tiết đẹp gặp mưa thật.',
      rows: [
        { title: 'Tầm nhìn', body: 'Camera bị lóa, hình khối từ LiDAR vẫn vững.' },
        { title: 'Việt Nam', body: 'Mưa gió mùa tới 55 mm/h, xe máy đông đặc.' },
        { title: 'VinFast', body: 'Nguồn dữ liệu tạo lại được bất cứ lúc nào cho các đội xe ADAS.' },
      ],
    },
    engine: {
      title: 'Mưa được đo đạc, không phải nhiễu ngẫu nhiên.',
      js: {
        title: 'Gần mưa thật hơn',
        naive: 'Nhiễu ngẫu nhiên',
        physics: 'Mô phỏng vật lý Synthetic',
        closer: '% gần hơn',
      },
      beer: { title: 'Suy hao Beer–Lambert', alpha: 'Hệ số α', backscatter: 'Tán xạ ngược', jsRange: 'Độ lệch JS' },
      zbuf: {
        alt: 'Synthetic Studio: bản quét thật có một vật thể được chèn vào cùng hộp 3D của nó',
        title: 'Che khuất bằng Z-buffer',
        body: 'Điểm nằm sau vật thể bị loại bỏ, đúng như cảm biến thật.',
      },
      bank: { title: 'Vật thể thật', body: 'Cắt từ bản quét thật, đặt đúng lên mặt đường.' },
      labels: {
        title: 'Nhãn có sẵn, không tốn công',
        body: 'Mỗi vật thể đi kèm hộp 3D chính xác.',
        auto: 'Hộp 3D tự động',
        faster: 'Nhanh hơn kiểm tra thủ công',
      },
    },
    bench: {
      title: 'Học trên mưa mô phỏng. Chứng minh trên mưa thật.',
      lead: (scenes, sg) => `${scenes} chuỗi cảnh mưa thật, ${sg} chuỗi ở Singapore. Không chuỗi nào được dùng khi huấn luyện.`,
      motoGain: 'AP xe máy, so với mô hình chỉ học thời tiết đẹp',
      nearCar: 'AP ô tô trong vùng phanh 0 đến 15 m',
      farMoto: 'AP xe máy ở 30 đến 48 m: mô hình duy nhất vượt mức 0',
      chartAria: 'Chọn chỉ số',
      ratioNote: (r) => `Ở chỉ số này, E5_v2 đạt gấp ${r} lần mô hình chỉ học thời tiết đẹp.`,
      gainNote: (g) => `E5_v2 so với mô hình chỉ học thời tiết đẹp: ${g} AP.`,
      showTable: 'Xem bảng đầy đủ',
      tableAria: 'Bảng so sánh kết quả, vuốt ngang trên màn hình nhỏ',
      headers: ['Dữ liệu huấn luyện', 'mAP mưa Singapore', 'AP xe máy', 'AP người đi bộ', 'AP ô tô, 0 đến 15 m', 'AP xe máy, 30 đến 48 m'],
      rows: {
        E0: 'Chỉ học thời tiết đẹp',
        E1: 'Tăng cường dữ liệu 3D thông thường',
        E2: 'Thêm nhiễu ngẫu nhiên',
        E3: 'Chỉ mô phỏng vật lý mưa',
        E5_v2: 'Synthetic, đầy đủ',
      },
      note: (cost) => `Đánh đổi khi trời đẹp: −${cost} AP.`,
      from: 'Chỉ học thời tiết đẹp (E0)',
      to: 'Synthetic (E5_v2)',
      axis: 'AP trong mưa thật, thang 0 đến 100',
      bestNote: 'In đậm: điểm cao nhất mỗi cột.',
    },
    close: {
      title: 'Kiến tạo hệ thống dữ liệu trọn vẹn.',
      lead: 'Chọn thời tiết, thêm người và xe, xuất ra khung hình đã gán nhãn.',
      launch: 'Mở Synthetic Studio',
      roi: 'Bảng hiệu quả đầu tư',
      alt: 'Synthetic Studio với bảng chỉnh mưa, danh sách cảnh và bản quét 3D trực tiếp',
    },
    footer: {
      sign: 'Synthetic, kiến tạo hệ thống dữ liệu trọn vẹn. Từ BlueTeam.',
      team: [
        { role: 'Trưởng nhóm nghiên cứu', names: 'Hoan Thien' },
        { role: 'Dữ liệu và huấn luyện', names: 'Thanh Duc và Tien Dung' },
        { role: 'Thuật toán', names: 'Quang Chung' },
        { role: 'Máy chủ và hạ tầng cloud', names: 'Minh Hieu' },
      ],
      film: 'Phim giới thiệu',
      studio: 'Studio',
    },
  },
};

const STORAGE_KEY = 'lsv-lang';

/** Saved choice first, then the browser language, then English. */
export const initialLang = (): Lang => {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'en' || saved === 'vi') return saved;
  } catch {
    /* storage blocked */
  }
  return typeof navigator !== 'undefined' && navigator.language?.toLowerCase().startsWith('vi') ? 'vi' : 'en';
};

export const saveLang = (lang: Lang) => {
  try {
    localStorage.setItem(STORAGE_KEY, lang);
  } catch {
    /* storage blocked */
  }
};
