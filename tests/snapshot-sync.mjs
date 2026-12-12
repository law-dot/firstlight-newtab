/* 网盘快照同步端到端（1.5.4：只剩整包覆盖一条通道）
   跑法：node tests/snapshot-sync.mjs
   覆盖：首次推送 / 云端新代际静默覆盖 / 删除传播 / 本机改动推送 /
         全量记录（含稍后读、日历缓存）/ 同代幂等 / 两个手动覆盖入口 / 状态面板。 */
import assert from 'node:assert/strict';

const el = () => ({
  textContent: '', id: '', className: '',
  classList: { add() {}, remove() {}, toggle() {} },
  append() {}, appendChild() {}, addEventListener() {},
  querySelector: () => null, querySelectorAll: () => []
});
globalThis.document = {
  body: el(), documentElement: { dataset: {} },
  getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
  createElement: () => el(), addEventListener() {}, hidden: false
};
let confirms = 0;
globalThis.window = { confirm: () => { confirms++; return true; } };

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
    set(obj, cb) { Object.assign(mem[name], obj); if (cb) cb(); return Promise.resolve(); },
    remove(keys, cb) {
      for (const k of (Array.isArray(keys) ? keys : [keys])) delete mem[name][k];
      if (cb) cb(); return Promise.resolve();
    },
    clear(cb) { mem[name] = {}; if (cb) cb(); return Promise.resolve(); },
    getBytesInUse() { return Promise.resolve(0); }
  };
}
globalThis.chrome = {
  runtime: { id: 'test', getManifest: () => ({ version: '1.5.4' }), getURL: (p) => p },
  storage: {
    local: area('local'), sync: area('sync'),
    onChanged: { addListener() {}, removeListener() {} }
  }
};
globalThis.__FIRSTLIGHT_VERSION__ = '1.5.4';

const dav = {};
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
  if (method === 'GET') return name in dav ? resp(200, dav[name]) : resp(404);
  if (method === 'PUT') { dav[name] = init.body; return resp(201); }
  if (method === 'MKCOL') return resp(405);
  if (method === 'DELETE') { delete dav[name]; return resp(204); }
  return resp(405);
};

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

let conf = await store.loadSyncConf();
conf = { ...conf, mode: 'snapshot', deviceId: 'devA', snapGen: 0, webdav: DCONF };
await store.saveSyncConf(conf);
await sync.reloadSyncConf();

console.log('[1] 首次同步：本机整包推上云');
const d1 = store.normalize(null);
d1.settings.weatherCity = '北京';
d1.groups[0].sites = [{ id: 's1', title: 'A站', url: 'https://a.com' }];
await store.saveData(d1);
let r = await sync.initSync();
ok('云端出现快照', snapName in dav);
const s1 = readSnap();
ok('gen=1 且记录非空', s1.gen === 1 && Object.keys(s1.records).length >= 9, `gen=${s1.gen}`);
ok('城市进快照', s1.records['monk.settings.v1'].v.weatherCity === '北京');

console.log('[2] 本机改动后整包推送，gen 递增');
const d2 = await store.loadData();
d2.groups[0].sites.push({ id: 's2', title: 'B站', url: 'https://b.com' });
await store.saveData(d2);
await sync.notifyChanged(['monk.groupidx.v1']);
r = await sync.syncNow();
const s2 = readSnap();
ok('gen 增到 2', s2.gen === 2, `gen=${s2.gen}`);
ok('新站点进云端', JSON.stringify(s2).includes('B站'));
ok('城市仍在', s2.records['monk.settings.v1'].v.weatherCity === '北京');

console.log('[3] 另一台设备写了新代际 → 静默整包覆盖，不弹窗');
const ghost = JSON.parse(JSON.stringify(s2));
ghost.gen = 3;
ghost.deviceId = 'devB';
ghost.savedAt = Date.now() + 5000;
ghost.records['monk.settings.v1'].v.weatherCity = '上海';
const gGroup = Object.keys(ghost.records).find((k) => k.startsWith('monk.group.'));
ghost.records[gGroup].v.sites = ghost.records[gGroup].v.sites.filter((x) => x.id !== 's2');
dav[snapName] = JSON.stringify(ghost);
confirms = 0;
r = await sync.syncNow();
ok('覆盖成功', r.ok && r.pulled, JSON.stringify(r));
ok('没有弹确认框', confirms === 0, `confirm=${confirms}`);
const local3 = await store.loadData();
ok('城市变成上海', local3.settings.weatherCity === '上海');
ok('B站被删除（删除传播）', !JSON.stringify(local3.groups).includes('B站'));
ok('A站仍在', JSON.stringify(local3.groups).includes('A站'));
ok('云端 gen 已对齐', (await store.loadSyncConf()).snapGen === 3);

console.log('[4] 全量数据：稍后读与日历缓存也进快照');
const d4 = await store.loadData();
d4.reading = [{ id: 'r1', url: 'https://read.com', title: '稍后读', host: 'read.com', addedAt: Date.now() }];
d4.calfeeds = { c1: { items: [{ date: '2026-12-12', text: '开会' }], lastSync: Date.now() } };
await store.saveData(d4);
await sync.notifyChanged(['monk.reading.v1', 'monk.calfeeds.v1']);
r = await sync.syncNow();
const s4 = readSnap();
ok('稍后读进快照', !!s4.records['monk.reading.v1']);
ok('日历缓存进快照', !!s4.records['monk.calfeeds.v1']);

console.log('[5] 云端更新 + 本机有待推改动：云端赢，不被本地冲掉');
const newer = JSON.parse(JSON.stringify(s4));
newer.gen = 5;
newer.deviceId = 'devB';
newer.records['monk.settings.v1'].v.weatherCity = '广州';
dav[snapName] = JSON.stringify(newer);
const d5 = await store.loadData();
d5.settings.engine = 'google';
await store.saveData(d5);
await sync.notifyChanged(['monk.settings.v1']);
r = await sync.syncNow();
const local5 = await store.loadData();
ok('城市按云端变成广州', local5.settings.weatherCity === '广州');
ok('云端 gen 未被本地冲掉', readSnap().gen === 5, `gen=${readSnap().gen}`);

console.log('[6] 同代重复同步不重载、不弹窗');
const before6 = JSON.stringify(await store.loadData());
confirms = 0;
r = await sync.syncNow();
ok('没有弹窗', confirms === 0);
ok('本机不变', JSON.stringify(await store.loadData()) === before6);

console.log('[7] 两个手动覆盖入口与状态面板');
const st = await sync.getSyncStatus();
ok('状态面板带城市', st.localCity === '广州' && st.remoteCity === '广州', `${st.localCity}/${st.remoteCity}`);
r = await sync.overwriteLocalFromRemote();
ok('从云端覆盖成功', r.ok);
r = await sync.overwriteRemoteFromLocal();
ok('从本机覆盖成功', r.ok);
ok('gen 递增', readSnap().gen === 6, `gen=${readSnap().gen}`);

console.log(`\n结果：${pass}/${pass + fail} 通过`);
process.exit(fail ? 1 : 0);
