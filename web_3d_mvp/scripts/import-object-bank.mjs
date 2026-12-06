// Imports System Objects produced by python_pipeline/extract_object_bank.py into the Object Bank
// through the Worker API (POST /api/admin/object-bank), so every object passes the same server-side
// crop, validation and D1 + R2 write path as user objects. Re-running is safe: an annotation that is
// already stored is reported as a duplicate, not stored twice.
//
//   npm run object-bank:import -- --manifest ../object_bank_export/manifest.jsonl [--limit 100]
//        [--api http://127.0.0.1:8787] [--token <OBJECT_BANK_SERVICE_TOKEN>]
//
// The token comes from --token, the OBJECT_BANK_SERVICE_TOKEN env var, or .dev.vars.
// Only localhost APIs are accepted unless --allow-remote is given: nothing reaches production
// by accident. Check the dataset licence before any remote import.
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const flag = (name) => args.includes(`--${name}`);

const manifestPath = opt('manifest');
if (!manifestPath) {
  console.error('Usage: node scripts/import-object-bank.mjs --manifest <manifest.jsonl> [--api URL] [--token T] [--limit N]');
  process.exit(2);
}
const api = (opt('api', 'http://127.0.0.1:8787')).replace(/\/$/, '');
const limit = Number(opt('limit', 'Infinity'));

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

const baseDir = dirname(resolve(manifestPath));
const lines = readFileSync(manifestPath, 'utf8').split(/\r?\n/).filter(Boolean);
const stats = { created: 0, duplicate: 0, failed: 0, mismatch: 0 };

for (const [i, line] of lines.entries()) {
  if (i >= limit) break;
  const entry = JSON.parse(line);
  const bytes = readFileSync(resolve(baseDir, entry.points_file));
  const body = {
    name: entry.name,
    class_name: entry.class_name,
    source_dataset: entry.source_dataset,
    source_annotation_id: entry.source_annotation_id,
    box: entry.box,
    input_dimension: entry.input_dimension ?? 4,
    points_b64: bytes.toString('base64'),
    ...(entry.original_yaw === null ? { original_yaw: null } : {}),
  };
  try {
    const res = await fetch(`${api}/api/admin/object-bank`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`${res.status} ${data?.error?.code ?? ''} ${data?.error?.message ?? ''}`);
    if (data.duplicate) stats.duplicate++;
    else stats.created++;
    if (entry.expected_points != null && data.object.point_count !== entry.expected_points) {
      stats.mismatch++;
      console.error(`! ${entry.source_annotation_id}: stored ${data.object.point_count} points, expected ${entry.expected_points}`);
    }
    console.log(`${data.duplicate ? '=' : '+'} ${entry.source_annotation_id} ${entry.class_name} ${data.object.point_count} pts -> ${data.object.id}`);
  } catch (e) {
    stats.failed++;
    console.error(`! ${entry.source_annotation_id}: ${e.message}`);
  }
}

console.log(
  `Done: ${stats.created} created, ${stats.duplicate} already stored, ${stats.failed} failed, ${stats.mismatch} point-count mismatches.`,
);
process.exit(stats.failed || stats.mismatch ? 1 : 0);
