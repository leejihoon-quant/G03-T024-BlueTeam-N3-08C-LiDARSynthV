// Imports the track Object Bank produced by python_pipeline/extract_object_bank_tracks.py
// (tracks.jsonl + samples.jsonl + tracks/<track_id>.bin) through the Worker API
// (POST /api/admin/object-bank-tracks), one request per track: the server validates the points,
// writes the track row + every frame to D1 in one batch and the BIN to R2.
// Re-running is safe: stored tracks come back as duplicates; failed ones are replaced.
//
//   npm run object-bank-tracks:import -- --bank D:/object_bank_tracks/v1 [--limit 100] [--class motorcycle]
//        [--concurrency 4] [--api http://127.0.0.1:8787] [--token <OBJECT_BANK_SERVICE_TOKEN>]
//        [--source-dataset "nuScenes v1.0-trainval"]
//
// The token comes from --token, the OBJECT_BANK_SERVICE_TOKEN env var, or .dev.vars.
// Only localhost APIs are accepted unless --allow-remote is given. nuScenes is CC BY-NC-SA 4.0
// (non-commercial): tracks are always created private.
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const flag = (name) => args.includes(`--${name}`);

const bankDir = opt('bank');
if (!bankDir) {
  console.error('Usage: node scripts/import-object-bank-tracks.mjs --bank <dir with tracks.jsonl> [--api URL] [--token T] [--limit N] [--class C]');
  process.exit(2);
}
const api = opt('api', 'http://127.0.0.1:8787').replace(/\/$/, '');
const limit = Number(opt('limit', 'Infinity'));
const onlyClass = opt('class');
const concurrency = Math.max(1, Number(opt('concurrency', '4')));
const sourceDataset = opt('source-dataset', 'nuScenes v1.0-trainval');

const host = new URL(api).hostname;
if (!['127.0.0.1', 'localhost', '[::1]'].includes(host) && !flag('allow-remote')) {
  console.error(`Refusing non-local API ${api}. Pass --allow-remote after checking the dataset licence.`);
  process.exit(2);
}

function tokenFromDevVars() {
  if (!existsSync('.dev.vars')) return '';
  const line = readFileSync('.dev.vars', 'utf8').split(/\r?\n/).find((l) => l.startsWith('OBJECT_BANK_SERVICE_TOKEN='));
  return line ? line.slice('OBJECT_BANK_SERVICE_TOKEN='.length).trim() : '';
}
const token = opt('token') ?? process.env.OBJECT_BANK_SERVICE_TOKEN ?? tokenFromDevVars();
if (!token || token.length < 32) {
  console.error('Missing service token (>= 32 chars): --token, OBJECT_BANK_SERVICE_TOKEN or .dev.vars.');
  process.exit(2);
}

async function* jsonl(path) {
  const rl = createInterface({ input: createReadStream(path, 'utf8'), crlfDelay: Infinity });
  for await (const line of rl) if (line.trim()) yield JSON.parse(line);
}

// --- load the bank ----------------------------------------------------------------------------
const root = resolve(bankDir);
const tracks = [];
for await (const t of jsonl(resolve(root, 'tracks.jsonl'))) {
  if (onlyClass && t.vn_class !== onlyClass) continue;
  if (tracks.length >= limit) break;
  tracks.push(t);
}
const wanted = new Set(tracks.map((t) => t.track_id));
const samplesBy = new Map();
for await (const s of jsonl(resolve(root, 'samples.jsonl'))) {
  if (!wanted.has(s.track_id)) continue;
  if (!samplesBy.has(s.track_id)) samplesBy.set(s.track_id, []);
  samplesBy.get(s.track_id).push(s);
}
console.log(`Importing ${tracks.length} tracks from ${root} to ${api} (concurrency ${concurrency})`);

// --- send ------------------------------------------------------------------------------------
const stats = { created: 0, duplicate: 0, failed: 0, mismatch: 0 };

async function importTrack(t) {
  const frames = (samplesBy.get(t.track_id) ?? []).sort((a, b) => a.frame_idx - b.frame_idx);
  const bytes = readFileSync(resolve(root, 'tracks', `${t.track_id}.bin`));
  const body = {
    track: {
      id: t.track_id,
      bank_version: t.bank_version,
      source_dataset: sourceDataset,
      instance_token: t.instance_token ?? t.track_id.slice(0, 32),
      category: t.category,
      vn_class: t.vn_class,
      scene_token: t.scene_token,
      scene_name: t.scene_name,
      hz: t.hz,
      l: t.l_mean,
      w: t.w_mean,
      h: t.h_mean,
      speed_mean_mps: t.speed_mean_mps,
      path_length_m: t.path_length_m,
      duration_s: t.duration_s,
    },
    samples: frames.map((s) => ({
      frame_idx: s.frame_idx,
      timestamp_us: s.timestamp_us,
      sample_data_token: s.sample_data_token,
      annotation_token: s.annotation_token,
      interpolated: s.interpolated,
      cx: s.cx,
      cy: s.cy,
      cz: s.cz,
      yaw: s.yaw,
      vx: s.vx,
      vy: s.vy,
      num_points: s.num_points,
      visibility: s.visibility,
      usable: s.usable,
      offset: s.offset,
      count: s.count,
    })),
    points_b64: bytes.toString('base64'),
  };
  try {
    let res;
    for (let attempt = 1; ; attempt++) {
      res = await fetch(`${api}/api/admin/object-bank-tracks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
      // 502 storage_failed / 5xx: transient, the server already marked the row failed -> retry replaces it.
      if (res.status < 500 || attempt >= 3) break;
      await new Promise((r) => setTimeout(r, 500 * attempt));
    }
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`${res.status} ${data?.error?.code ?? ''} ${data?.error?.message ?? ''}`);
    if (data.duplicate) stats.duplicate++;
    else stats.created++;
    const tr = data.track;
    if (tr.num_frames !== t.num_frames || tr.num_usable !== t.num_usable || tr.point_count * 20 !== bytes.length) {
      stats.mismatch++;
      console.error(`! ${t.track_id}: stored ${tr.num_frames} frames / ${tr.num_usable} usable / ${tr.point_count} pts, expected ${t.num_frames} / ${t.num_usable} / ${bytes.length / 20}`);
    }
    console.log(`${data.duplicate ? '=' : '+'} ${t.track_id} ${t.vn_class} ${tr.num_frames} frames ${tr.point_count} pts`);
  } catch (e) {
    stats.failed++;
    console.error(`! ${t.track_id}: ${e.message}`);
  }
}

let next = 0;
await Promise.all(
  Array.from({ length: concurrency }, async () => {
    while (next < tracks.length) await importTrack(tracks[next++]);
  }),
);

console.log(
  `Done: ${stats.created} created, ${stats.duplicate} already stored, ${stats.failed} failed, ${stats.mismatch} mismatches.`,
);
process.exit(stats.failed || stats.mismatch ? 1 : 0);
