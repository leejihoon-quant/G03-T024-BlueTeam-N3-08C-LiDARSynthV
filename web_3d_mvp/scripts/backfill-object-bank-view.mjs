// Backfills original_view_angle (migration 0005) for the dataset objects imported from the static web
// bank (public/object_bank/bank.json, via python_pipeline/static_bank_to_manifest.py). Those rows were
// stored before the column existed; the bank's `view_rel` is exactly that angle.
//
//   node scripts/backfill-object-bank-view.mjs                 local D1 (default)
//   node scripts/backfill-object-bank-view.mjs --make-public   also share the dataset objects with every
//        signed-in user (visibility 'public'). Only do this if the dataset licence allows it
//        (nuScenes: CC BY-NC-SA 4.0, non-commercial).
//   --remote                                                   production D1. Needs explicit approval.
//
// Idempotent: only rows whose original_view_angle is NULL are updated.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = new Set(process.argv.slice(2));
const remote = args.has('--remote');
const makePublic = args.has('--make-public');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const bank = JSON.parse(readFileSync(join(root, 'public', 'object_bank', 'bank.json'), 'utf8'));

const esc = (s) => `'${String(s).replace(/'/g, "''")}'`;
const lines = [];
for (const o of bank.objects) {
  const v = Number(o.view_rel);
  if (!Number.isFinite(v)) continue;
  lines.push(
    `UPDATE object_bank SET original_view_angle = ${v}, updated_at = CURRENT_TIMESTAMP ` +
      `WHERE source_type = 'dataset' AND source_annotation_id = ${esc(o.id)} AND original_view_angle IS NULL;`,
  );
}
if (makePublic)
  lines.push(`UPDATE object_bank SET visibility = 'public', updated_at = CURRENT_TIMESTAMP WHERE source_type = 'dataset' AND status = 'ready' AND visibility = 'private';`);

const dir = mkdtempSync(join(tmpdir(), 'ob-backfill-'));
const file = join(dir, 'backfill.sql');
writeFileSync(file, lines.join('\n') + '\n');
const WRANGLER = createRequire(import.meta.url).resolve('wrangler/bin/wrangler.js');
try {
  execFileSync(process.execPath, [WRANGLER, 'd1', 'execute', 'lidarsynthv-db', remote ? '--remote' : '--local', '--file', file], {
    cwd: root,
    stdio: 'inherit',
  });
  console.log(`[object-bank] backfill: ${bank.objects.length} view angles${makePublic ? ', dataset objects made public' : ''} (${remote ? 'remote' : 'local'})`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
