// End-to-end smoke test of the Object Bank against a LOCAL Worker (wrangler dev + local D1/R2).
//
//   1) npm run db:migrate:local
//   2) npx wrangler dev --port 8787 --var OBJECT_BANK_SERVICE_TOKEN:<32+ chars>
//   3) OBJECT_BANK_SERVICE_TOKEN=<same> npm run object-bank:smoke
//
// Creates throw-away users (smoke-*@example.test) and objects in the local database only.
// Refuses to run against anything but localhost.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const API = (process.env.API ?? 'http://127.0.0.1:8787').replace(/\/$/, '');
const TOKEN = process.env.OBJECT_BANK_SERVICE_TOKEN ?? '';
if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(API)) throw new Error(`Local API only, got ${API}`);
if (TOKEN.length < 32) throw new Error('Set OBJECT_BANK_SERVICE_TOKEN (>= 32 chars, same value as wrangler dev --var).');

let passed = 0;
const failures = [];
function check(name, cond, detail = '') {
  if (cond) passed++;
  else failures.push(`${name} ${detail}`);
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : `  ${detail}`}`);
}

async function call(method, path, { cookie, body, token, raw } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(API + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  if (raw) return { status: res.status, headers: res.headers, buf: new Uint8Array(await res.arrayBuffer()) };
  const data = await res.json().catch(() => null);
  return { status: res.status, headers: res.headers, data };
}

// Run wrangler's JS entry with node directly: no shell, so the SQL stays one argument on Windows too.
const WRANGLER = createRequire(import.meta.url).resolve('wrangler/bin/wrangler.js');
const d1 = (sql) =>
  execFileSync(process.execPath, [WRANGLER, 'd1', 'execute', 'lidarsynthv-db', '--local', '--json', '--command', sql], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

async function signUp(tag) {
  const email = `smoke-${tag}-${Date.now()}@example.test`;
  const r = await call('POST', '/api/auth/register', { body: { email, password: 'smoke-password-1', full_name: `Smoke ${tag}` } });
  const token = new URL(r.data.dev_verify_url).searchParams.get('verify');
  const v = await call('POST', '/api/auth/verify', { body: { token } });
  const cookie = v.headers.get('set-cookie').split(';')[0];
  return { email, id: v.data.user.id, cookie };
}

// --- Synthetic object: a box in the LiDAR frame and points inside / outside it -----------------
const BOX = { cx: 10, cy: 5, cz: 0.5, dx: 4, dy: 2, dz: 1.5, yaw: 0.6 };
function makePoints({ dim = 4, intensity = 0.5, extra = [] } = {}) {
  const inside = [];
  const all = [];
  const c = Math.cos(BOX.yaw);
  const s = Math.sin(BOX.yaw);
  const toFrame = (lx, ly, lz) => [BOX.cx + c * lx - s * ly, BOX.cy + s * lx + c * ly, BOX.cz + lz];
  for (let i = 0; i < 9; i++)
    for (let j = 0; j < 5; j++)
      for (let k = 0; k < 4; k++) {
        const l = [-1.8 + i * 0.45, -0.9 + j * 0.45, -0.7 + k * 0.45];
        inside.push([...l, intensity]);
        all.push([...toFrame(...l), intensity]);
      }
  for (const l of [[2.5, 0, 0], [0, 1.3, 0], [0, 0, 1], [-3, -3, 0]]) all.push([...toFrame(...l), intensity]); // outside
  all.push(...extra);
  const f = new Float32Array(all.length * dim);
  all.forEach((p, i) => {
    f.set(p, i * dim);
    if (dim === 5) f[i * dim + 4] = 7; // ring
  });
  return { b64: Buffer.from(f.buffer).toString('base64'), inside };
}

const base = (extra = {}) => {
  const { b64 } = makePoints();
  return { class_name: 'car', box: BOX, points_b64: b64, ...extra };
};

// --- Run -----------------------------------------------------------------------------------------
const unauth = await call('GET', '/api/object-bank');
check('unauthenticated list -> 401', unauth.status === 401, unauth.status);

const A = await signUp('a');
const B = await signUp('b');
const pts = makePoints();

const created = await call('POST', '/api/object-bank', {
  cookie: A.cookie,
  body: { ...base(), name: 'smoke car', source_annotation_id: 'box-1', user_id: B.id },
});
const obj = created.data?.object;
check('user object created 201', created.status === 201, JSON.stringify(created.data));
check('point_count = points inside box', obj?.point_count === pts.inside.length, `${obj?.point_count} vs ${pts.inside.length}`);
check('file_size = point_count * 16', obj?.file_size === pts.inside.length * 16);
check('status ready, private, owner me', obj?.status === 'ready' && obj?.visibility === 'private' && obj?.owner === 'me');
check('user_id from session, not body', obj?.user_id === A.id);
check('no r2_key in API response', !/r2_key|object-bank\/(users|system)\//.test(JSON.stringify(created.data)));
check('dims stored', obj?.length === 4 && obj?.width === 2 && obj?.height === 1.5);
check('original_distance', Math.abs(obj?.original_distance - Math.hypot(10, 5, 0.5)) < 1e-9);

const row = JSON.parse(d1(`SELECT r2_key, user_id, source_type FROM object_bank WHERE id='${obj.id}'`))[0].results[0];
check('R2 key = object-bank/users/{user_id}/{id}.bin', row.r2_key === `object-bank/users/${A.id}/${obj.id}.bin`, row.r2_key);
check('source_type user_manual', row.source_type === 'user_manual');

const dl = await call('GET', `/api/object-bank/${obj.id}/points`, { cookie: A.cookie, raw: true });
const f = new Float32Array(dl.buf.buffer, dl.buf.byteOffset, dl.buf.byteLength / 4);
let maxErr = 0;
pts.inside.forEach((p, i) => p.forEach((v, k) => (maxErr = Math.max(maxErr, Math.abs(f[i * 4 + k] - v)))));
check('owner downloads BIN, object-local coords match', dl.status === 200 && dl.buf.byteLength === obj.file_size && maxErr < 1e-4, `err=${maxErr}`);
check('BIN headers', dl.headers.get('x-point-count') === String(obj.point_count) && dl.headers.get('cache-control') === 'private, no-store');

check('other user cannot read private meta', (await call('GET', `/api/object-bank/${obj.id}`, { cookie: B.cookie })).status === 404);
check('other user cannot download private BIN', (await call('GET', `/api/object-bank/${obj.id}/points`, { cookie: B.cookie, raw: true })).status === 404);
const listB = await call('GET', '/api/object-bank', { cookie: B.cookie });
check('private object not in other user list', !listB.data.objects.some((o) => o.id === obj.id));
const listA = await call('GET', '/api/object-bank?scope=mine', { cookie: A.cookie });
check('owner lists own object', listA.data.objects.some((o) => o.id === obj.id));

check('other user cannot PATCH', (await call('PATCH', `/api/object-bank/${obj.id}`, { cookie: B.cookie, body: { visibility: 'public' } })).status === 404);
check('geometry is immutable', (await call('PATCH', `/api/object-bank/${obj.id}`, { cookie: A.cookie, body: { length: 9 } })).data?.error?.code === 'immutable_field');
const pub = await call('PATCH', `/api/object-bank/${obj.id}`, { cookie: A.cookie, body: { visibility: 'public', name: 'shared car' } });
check('owner shares in-app', pub.status === 200 && pub.data.object.visibility === 'public');
const updatedRow = JSON.parse(d1(`SELECT created_at, updated_at FROM object_bank WHERE id='${obj.id}'`))[0].results[0];
check('updated_at refreshed on PATCH', updatedRow.updated_at >= updatedRow.created_at);
const seenB = await call('GET', `/api/object-bank/${obj.id}`, { cookie: B.cookie });
check('public object visible to other user, owner hidden', seenB.status === 200 && seenB.data.object.owner === 'other' && seenB.data.object.user_id === null);
check('other user cannot edit public object', (await call('PATCH', `/api/object-bank/${obj.id}`, { cookie: B.cookie, body: { name: 'x' } })).status === 403);

const dis = await call('PATCH', `/api/object-bank/${obj.id}`, { cookie: A.cookie, body: { status: 'disabled' } });
check('owner disables (soft delete)', dis.status === 200 && dis.data.object.status === 'disabled');
check('disabled hidden from others', (await call('GET', `/api/object-bank/${obj.id}`, { cookie: B.cookie })).status === 404);
check('owner still downloads disabled', (await call('GET', `/api/object-bank/${obj.id}/points`, { cookie: A.cookie, raw: true })).status === 200);

// Validation
const nan = makePoints({ extra: [[NaN, 0, 0, 0.5]] });
const bad = async (body) => (await call('POST', '/api/object-bank', { cookie: A.cookie, body })).data?.error?.code;
check('NaN rejected', (await bad({ ...base(), points_b64: nan.b64 })) === 'non_finite_point');
check('raw intensity rejected', (await bad({ ...base(), points_b64: makePoints({ intensity: 200 }).b64 })) === 'unsupported_intensity');
check('empty box rejected', (await bad({ ...base(), box: { ...BOX, cx: -100 } })) === 'no_points_in_box');
check('bad class rejected', (await bad({ ...base(), class_name: '!!' })) === 'invalid_class');
check('bad box rejected', (await bad({ ...base(), box: { ...BOX, dx: -1 } })) === 'invalid_box');
check('user cannot create dataset source_type', (await bad({ ...base(), source_type: 'dataset' })) === 'invalid_source_type');
check('foreign source_point_cloud_id rejected', (await bad({ ...base(), source_point_cloud_id: 'nope' })) === 'source_not_found');
const alias = await call('POST', '/api/object-bank', { cookie: A.cookie, body: { ...base(), class_name: 'motorbike', source_type: 'user_ai' } });
check('class alias motorbike -> motorcycle', alias.data?.object?.class_name === 'motorcycle' && alias.data.object.source_type === 'user_ai');

// System objects
check('user cannot use admin route', (await call('POST', '/api/admin/object-bank', { cookie: A.cookie, body: base() })).status === 403);
check('wrong service token -> 401', (await call('POST', '/api/admin/object-bank', { token: 'x'.repeat(40), body: base() })).status === 401);
const annId = `smoke-ann-${Date.now()}`;
const dsBody = { ...base(), source_dataset: 'nuScenes v1.0-mini', source_annotation_id: annId, input_dimension: 5, points_b64: makePoints({ dim: 5 }).b64 };
const sys = await call('POST', '/api/admin/object-bank', { token: TOKEN, body: dsBody });
check('service creates dataset object (5-float input, ring dropped)', sys.status === 201 && sys.data.object.owner === 'system' && sys.data.object.point_count === pts.inside.length, JSON.stringify(sys.data));
const sysRow = JSON.parse(d1(`SELECT r2_key, user_id, visibility FROM object_bank WHERE id='${sys.data.object.id}'`))[0].results[0];
check('system key object-bank/system/{class}/{id}.bin', sysRow.r2_key === `object-bank/system/car/${sys.data.object.id}.bin` && sysRow.user_id === null);
check('dataset object private by default', sysRow.visibility === 'private');
const dup = await call('POST', '/api/admin/object-bank', { token: TOKEN, body: dsBody });
check('re-import is idempotent', dup.status === 200 && dup.data.duplicate === true && dup.data.object.id === sys.data.object.id);
check('private system object hidden from users', (await call('GET', `/api/object-bank/${sys.data.object.id}`, { cookie: A.cookie })).status === 404);
check('user cannot publish dataset object', (await call('PATCH', `/api/object-bank/${sys.data.object.id}`, { cookie: A.cookie, body: { visibility: 'public' } })).status === 404);

d1(`UPDATE users SET role='admin' WHERE id='${B.id}'`);
const noAck = await call('PATCH', `/api/object-bank/${sys.data.object.id}`, { cookie: B.cookie, body: { visibility: 'public' } });
check('sharing dataset object needs licence ack', noAck.data?.error?.code === 'license_ack_required');
const ack = await call('PATCH', `/api/object-bank/${sys.data.object.id}`, { cookie: B.cookie, body: { visibility: 'public', license_acknowledged: true } });
check('admin shares dataset object with ack', ack.status === 200 && ack.data.object.visibility === 'public');
const sysList = await call('GET', '/api/object-bank?scope=system&class_name=car', { cookie: A.cookie });
check('user lists public system object', sysList.data.objects.some((o) => o.id === sys.data.object.id));
check('user downloads public system BIN', (await call('GET', `/api/object-bank/${sys.data.object.id}/points`, { cookie: A.cookie, raw: true })).status === 200);

// Delete: owners delete their custom objects; system objects are protected for everyone.
check('system object cannot be deleted, even by admin', (await call('DELETE', `/api/object-bank/${sys.data.object.id}`, { cookie: B.cookie })).data?.error?.code === 'protected');
check('system object cannot be deleted by a user', [403, 404].includes((await call('DELETE', `/api/object-bank/${sys.data.object.id}`, { cookie: A.cookie })).status));
const aliasId = alias.data.object.id;
check('non-owner cannot delete custom object', [403, 404].includes((await call('DELETE', `/api/object-bank/${aliasId}`, { cookie: B.cookie })).status));
check('owner deletes custom object', (await call('DELETE', `/api/object-bank/${aliasId}`, { cookie: A.cookie })).status === 200);
check('deleted object gone (API)', (await call('GET', `/api/object-bank/${aliasId}`, { cookie: A.cookie })).status === 404);
check('deleted object gone (D1 row)', JSON.parse(d1(`SELECT COUNT(*) n FROM object_bank WHERE id='${aliasId}'`))[0].results[0].n === 0);

const rec = await call('POST', '/api/admin/object-bank/reconcile', { token: TOKEN });
check('reconcile runs', rec.status === 200 && typeof rec.data.marked_failed === 'number');

// D1 constraints (direct SQL must fail)
const sqlFails = (sql) => {
  try {
    d1(sql);
    return false;
  } catch {
    return true;
  }
};
check('CHECK: dataset row with user_id rejected', sqlFails(`INSERT INTO object_bank (id,user_id,name,class_name,source_type,source_dataset,r2_key,file_size,point_count,length,width,height) VALUES ('c1','${A.id}','x','car','dataset','ds','k-c1',16,1,1,1,1)`));
check('CHECK: file_size mismatch rejected', sqlFails(`INSERT INTO object_bank (id,user_id,name,class_name,source_type,r2_key,file_size,point_count,length,width,height) VALUES ('c2','${A.id}','x','car','user_manual','k-c2',20,1,1,1,1)`));
check('FK: unknown user rejected', sqlFails(`INSERT INTO object_bank (id,user_id,name,class_name,source_type,r2_key,file_size,point_count,length,width,height) VALUES ('c3','no-user','x','car','user_manual','k-c3',16,1,1,1,1)`));
check('FK: other user point cloud rejected', sqlFails(`INSERT INTO object_bank (id,user_id,name,class_name,source_type,source_point_cloud_id,r2_key,file_size,point_count,length,width,height) VALUES ('c4','${A.id}','x','car','user_manual','pc-none','k-c4',16,1,1,1,1)`));

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  console.log(failures.map((f) => `  - ${f}`).join('\n'));
  process.exit(1);
}
