# LiDARSynthV — 60s Launch Video Production Guide (Hybrid Pipeline)

**Tagline:** `LiDARSynthV — For a Clearer Autonomous Vision.`  
**Target Length:** 60 seconds (`1920×1080`, `60fps` or `30fps`, English voiceover/titles)  
**Aesthetic References:**
- **Narrative Arc:** Anthropic minimalist opening question → problem → technical proof → clean title card.
- **3D Point-Cloud Style:** Pure `#000000` canvas, Electric Blue `#0055FF` → Neon Emerald `#00FF66` elevation gradient, `● REC` / Lat / Lon / Beer-Lambert HUD (`youtube-video.mp4` + `youtube-video (1).mp4`).
- **Data Proof Visual:** Continuous scrolling real JSON telemetry wall (`WorldQuant` format using verified `TRUE_RAIN_BENCHMARK_FINAL.json`).
- **Ending Title Card:** High-contrast dark minimalist reveal (`2021: A Space Odyssey` cut to black).

---

## 1. Hybrid Asset Split (Fastest High-Impact Workflow)

| Act | Timecode | Visual Source | Production Method |
| :--- | :--- | :--- | :--- |
| **Act 1 · The Question** | `00:00 – 00:12` | Live-action Vietnam monsoon night traffic + Anthropic typography | **AI Video (Veo / Runway Gen-3)** 2 short B-roll clips (4s each) darkened to 35% opacity behind clean white text from `/video` |
| **Act 2 · LiDAR Flythrough** | `00:12 – 00:26` | Real Singapore 32-beam LiDAR point cloud (`sg_true_rain_1`) transitioning 0→55 mm/h rain with `● REC` HUD | **OBS Capture** directly from `http://localhost:5173/#/video` in `OBS Clean Record` mode |
| **Act 3 · Real Data Wall** | `00:26 – 00:38` | Scrolling `TRUE_RAIN_BENCHMARK_FINAL.json` (`+77.38%` physics fidelity, `js_range=0.0004`) | **OBS Capture** from `#/video` Act 3 |
| **Act 4 · True-Rain Proof** | `00:38 – 00:52` | Split-screen `E0` (`18/61`) vs `E5_v2` (`50/61`, `+32 Moto/Ped`) on real Singapore rain | **OBS Capture** from `#/studio` (Split E0 vs E5 tab) + `#/video` Act 4 |
| **Act 5 · Reveal** | `00:52 – 01:00` | Pure black cut → `LiDARSynthV` (`Vision · Vietnam · VinFast`) → *"For a Clearer Autonomous Vision."* | **OBS Capture** from `#/video` Act 5 |

---

## 2. Exact AI Video Prompts for Act 1 Live-Action B-Roll (Veo 2 / Runway Gen-3 / Kling)

Generate only **2–3 shots** (`5s` each, `16:9`, dark moody lighting) to intercut into Act 1 (`00:00–00:12`):

### Shot 1A — Windshield Monsoon Glare (`00:00 – 00:05`)
> `Cinematic 35mm anamorphic night shot from inside an autonomous electric SUV driving through heavy tropical monsoon rain in Ho Chi Minh City, Vietnam. Raindrops streak across the dark windshield, neon red taillights and headlights blur into wet asphalt reflections, silhouettes of motorbikes weaving across lanes in the mist. Deep shadows, moody blue-cyan and amber contrast, slow steady forward camera motion, ultra-realistic, no text, no watermarks.`

### Shot 1B — Pedestrian & Motorbike Near-Miss Silhouette (`00:05 – 00:10`)
> `Low-angle slow-motion cinematic night shot of wet black asphalt in heavy Southeast Asian rain. Headlights cut through mist and tire spray as two motorbikes pass a pedestrian holding an umbrella near a crosswalk. High-contrast dark aesthetic, deep blacks, subtle cyan streetlights, atmospheric fog, documentary realism, no text.`

### Shot 1C — Transition Into LiDAR Light (`00:10 – 00:13`, optional bridge)
> `Seamless dark visual transition: a rainy Vietnamese city street at night dissolves from photorealistic wet asphalt into glowing electric blue and neon emerald 3D laser LiDAR point cloud particles scanning across motorbikes and cars against a pitch black void. Smooth forward FPV tracking shot, minimalist high-tech aesthetic.`

---

## 3. Recording `/video` & `/studio` at 60fps in OBS Studio

1. Start the local web app:
   ```powershell
   cd "C:\Users\DELL INSPIRON 5420\.gemini\antigravity\scratch\vinfast-lidar-mvp\web_3d_mvp"
   npm run dev
   ```
2. Open Chrome at `http://localhost:5173/#/video` and press **`F11`** (fullscreen `1920×1080`).
3. Click **`OBS Clean Record`** (hides bottom control bar; press `ESC` afterward to restore).
4. In OBS Studio:
   - Canvas & Output: `1920×1080`, `60 FPS`, Encoder `NVENC H.264` or `x264` (`CRF 16` / `CQP 16`).
   - Source: `Display Capture` or `Window Capture` (Chrome).
   - Start Recording → press **Restart** (or let the 60s loop start at `0.0s`) → Stop Recording at `60.0s`.
5. Optional 10-second interactive insert for Act 4: open `http://localhost:5173/#/studio`, select **`Split E0 vs E5`** on `sg_true_rain_1`, slowly orbit the synchronized dual 3D cameras, and drag the **Live Rain Rate** slider `0 → 55 mm/h`.

---

## 4. English Voiceover / Caption Script (60s Exact Pacing)

- **`00:00 – 00:04`:** *"Every year, 1.19 million lives are lost on the road."*
- **`00:04 – 00:09`:** *"In Vietnam's monsoon nights, cameras go blind—and motorbikes weave inches from danger."*
- **`00:09 – 00:12`:** *"Can we engineer a world of safer autonomous vision?"*
- **`00:12 – 00:26`:** *"Meet LiDARSynthV. Physics-calibrated Beer-Lambert rainfall, wet-road specular drop, and 1,500 ground-aligned Southeast Asian road users—synthesized directly in 3D LiDAR with 100% automatic labels."*
- **`00:26 – 00:38`:** *"Calibrated against real tropical rain via Jensen-Shannon Divergence—77% closer to reality than random noise."*
- **`00:38 – 00:52`:** *"Proven on held-out real Singapore rain: 9.2 times higher motorbike detection, 91% braking-zone accuracy, and 32 additional vulnerable road users recovered in a single frame."*
- **`00:52 – 01:00`:** *(Silence + deep synth sub-drop)* **"LiDARSynthV — For a Clearer Autonomous Vision."**

---

## 5. CapCut / DaVinci Assembly Checklist

- **Audio:** Low minimalist pulse/ambient electronic score (no upbeat corporate pop; aim for Anthropic / Tesla / OpenAI launch trailer restraint). Drop music to low sub-bass at `00:52` for the pure-black reveal.
- **Voiceover (optional):** ElevenLabs calm neutral English voice (`Adam` / `Rachel` / `Antoni`, stability `0.65`, slow pacing) OR keep pure typography + sound design (works silently on booth screens and slides).
- **Export:** `1080p`, `60fps`, `H.264 MP4`, bitrate `16–20 Mbps`.
