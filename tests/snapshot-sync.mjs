/* 网盘快照同步端到端：用内存 WebDAV 服务器跑完整流程
   跑法：node tests/snapshot-sync.mjs
   覆盖：首次推送整包 / 远端新代际判定 / 覆盖本机 / 撤销 / 删除传播 /
         同代幂等 / 版本不对称拒写。 */
import assert from 'node:assert/strict';

/* ---------- 最小 DOM / chrome mock ---------- */
const toastLog = [];
const el = () => ({
  textContent: '', id: '', className: '',
  classList: { add() {}, remove() {}, toggle() {} },
  append() {}, appendChild() {}, addEventListener() {},
  querySelector: () => null, querySelectorAll: () => []
});
globalThis.document = {
  body: el(),
  documentElement: { dataset: {} },
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  createElement: () => el(),
  addEventListener() {},
  hidden: false
};
globalThis.window = { confirm: () => confirmAnswer };
let confirmAnswer = true;

// 内存 storage：local 与 sync 分开
const mem = { local: {}, sync: {} };
function area(name) {
  return {
    get(keys, cb) {
      const out = {};
      const list = keys == null ? Object.keys(mem[name]) : (Array.isArray(keys) ? keys : [keys]);
      for (const k of list) if (k in mem[name]) out[k] = mem[name][k];
      if (cb) cb(out);
      return Promise.resolve(out);
    },
    set(obj, cb) {
      Object.assign(mem[name], obj);
      if (cb) cb();
      return Promise.resolve();
    },
    remove(keys, cb) {
      for (const k of (Array.isArray(keys) ? keys : [keys])) delete mem[name][k];
      if (cb) cb();
      return Promise.resolve();
    },
    clear(cb) { mem[name] = {}; if (cb) cb(); return Promise.resolve(); },
    getBytesInUse() { return Promise.resolve(0); }
  };
}
globalThis.chrome = {
  runtime: { id: 'test', getManifest: () => ({ version: '1.5.2' }), getURL: (p) => p },
  storage: {
    local: area('local'), sync: area('sync'),
    onChanged: { addListener() {}, removeListener() {} }
  }
};
globalThis.__FIRSTLIGHT_VERSION__ = '1.5.2';

/* ---------- 内存 WebDAV ---------- */
const dav = {}; // name -> string
let davLog = [];
function resp(status, text = '', ct = 'application/json') {
  return {
    status, ok: status >= 200 && status < 300,
    headers: { get: (h) => (h.toLowerCase() === 'content-type' ? ct : null) },
    text: async () => text
  };
}
globalThis.fetch = async (url, init = {}) => {
  const name = decodeURIComponent(String(url).split('/').pop());
  const method = (init.method || 'GET').toUpperCase();
  davLog.push(`${method} ${name}`);
  if (method === 'GET') {
    if (!(name in dav)) return resp(404);
    return resp(200, dav[name]);
  }
  if (method === 'PUT') {
    dav[name] = init.body;
    return resp(201);
  }
  if (method === 'MKCOL' || method === 'MOVE') return resp(method === 'MKCOL' ? 405 : 201);
  return resp(405);
};

/* ---------- 加载真实模块 ---------- */
const store = await import('../js/core/store.js');
const sync = await import('../js/core/sync.js');

const DCONF = { url: 'https://dav.test/fl/', username: 'u@x.com', password: 'pw' };
const snapName = 'fl-snapshot.json';
const readSnap = () => JSON.parse(dav[snapName]);

let pass = 0, fail = 0;
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name} ${extra}`); }
}

/* 造一份「使用中」的本机数据：默认分组 + 两个站点 */
async function seedLocal() {
  const data = store.normalize(null);
  data.groups[0].sites = [
    { id: 's1', title: 'A站', url: 'https://a.com' },
    { id: 's2', title: 'B站', url: 'https://b.com' }
  ];
  await store.saveData(data);
  return data;
}

console.log('[1] 首次同步：本机整包推上云');
await seedLocal();
let conf = await store.loadSyncConf();
conf = { ...conf, mode: 'snapshot', deviceId: 'devA', autoSync: true, webdav: DCONF };
await store.saveSyncConf(conf);
await sync.reloadSyncConf();
let r = await sync.initSync();
ok('云端出现快照文件', snapName in dav);
const s1 = readSnap();
ok('快照带 gen/deviceId/records', s1.gen === 1 && s1.deviceId === 'devA' && s1.records && Object.keys(s1.records).length > 0);
ok('快照含两个站点', JSON.stringify(s1).includes('A站') && JSON.stringify(s1).includes('B站'));

console.log('[2] 本机改收藏后自动推：gen 递增');
const d2 = await store.loadData();
d2.groups[0].sites.push({ id: 's3', title: 'C站', url: 'https://c.com' });
await store.saveData(d2);
await sync.notifyChanged(['monk.groupidx.v1']);
r = await sync.syncNow();
ok('syncNow 成功', r.ok, JSON.stringify(r));
const s2 = readSnap();
ok('gen 从 1 增到 2', s2.gen === 2, `gen=${s2.gen}`);
ok('新站点进了云端', JSON.stringify(s2).includes('C站'));

console.log('[3] 另一台设备写了新代际 → 提示并覆盖本机');
// 模拟 devB 推了一份更高 gen、且删掉了 B站 的快照
const ghost = JSON.parse(JSON.stringify(s2));
ghost.gen = 3;
ghost.deviceId = 'devB';
ghost.savedAt = Date.now() + 5000;
const gidxKey = Object.keys(ghost.records).find((k) => k === 'monk.groupidx.v1');
const gGroupKey = Object.keys(ghost.records).find((k) => k.startsWith('monk.group.'));
ghost.records[gGroupKey].v.sites = ghost.records[gGroupKey].v.sites.filter((x) => x.id !== 's2');
dav[snapName] = JSON.stringify(ghost);
confirmAnswer = true;
r = await sync.syncNow();
ok('覆盖成功', r.ok && r.pulled, JSON.stringify(r));
let local = await store.loadData();
ok('本机已没有 B站（删除传播）', !JSON.stringify(local.groups).includes('B站'));
ok('本机仍有 C站', JSON.stringify(local.groups).includes('C站'));
ok('本机 gen 已对齐云端', (await store.loadSyncConf()).snapGen === 3);

console.log('[4] 撤销覆盖：恢复成覆盖前的本机');
ok('覆盖前快照存在', await sync.hasCloudPreCover());
r = await sync.undoCloudCover();
ok('撤销成功', r.ok, JSON.stringify(r));
local = await store.loadData();
ok('B站回来了', JSON.stringify(local.groups).includes('B站'));
ok('撤销快照已清空', !(await sync.hasCloudPreCover()));

console.log('[5] 同代际重复同步不覆盖、不弹窗');
const before = JSON.stringify(await store.loadData());
let confirmCount = 0;
globalThis.window.confirm = () => { confirmCount++; return true; };
r = await sync.syncNow();
ok('同步成功', r.ok);
ok('没有弹覆盖确认', confirmCount === 0, `confirm=${confirmCount}`);
ok('本机数据未被改动', JSON.stringify(await store.loadData()) === before);

console.log('[6] 用户拒绝覆盖：保留本机、记住代际');
const newer = JSON.parse(JSON.stringify(readSnap()));
newer.gen = 4;
newer.deviceId = 'devB';
newer.savedAt = Date.now() + 9000;
newer.records[Object.keys(newer.records).find((k) => k.startsWith('monk.group.'))].v.sites = [];
dav[snapName] = JSON.stringify(newer);
globalThis.window.confirm = () => false;
const localBefore = JSON.stringify(await store.loadData());
r = await sync.syncNow();
ok('同步返回成功（拒绝不算失败）', r.ok);
ok('本机数据未变', JSON.stringify(await store.loadData()) === localBefore);
ok('代际已记住=4', (await store.loadSyncConf()).snapGen === 4);

console.log('[7] 版本不对称：云端由更新版本写过则拒绝上传');
const newerVer = JSON.parse(JSON.stringify(readSnap()));
newerVer.appVer = '2.0.0';
newerVer.gen = 5;
dav[snapName] = JSON.stringify(newerVer);
const d3 = await store.loadData();
d3.groups[0].name = '改名试试';
await store.saveData(d3);
await sync.notifyChanged(['monk.settings.v1']);
await store.saveSyncConf({ ...(await store.loadSyncConf()), snapGen: 4 });
r = await sync.overwriteRemoteFromLocal();
ok('本机覆盖云端被拒', !r.ok && r.reason === 'newercloud', JSON.stringify(r));
ok('云端 gen 未被改写', readSnap().gen === 5);

console.log(`\n结果：${pass}/${pass + fail} 通过`);
process.exit(fail ? 1 : 0);
