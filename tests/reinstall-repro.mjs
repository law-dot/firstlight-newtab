/* 回归：新装机首次连接网盘备份时，云端新备份直接整包覆盖本机，
   本机待推的默认设置不能把云端城市冲掉。
   跑法：node tests/reinstall-repro.mjs
   1.5.2 上此脚本会失败（云端城市被清空）；1.5.4 起应通过。 */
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
globalThis.window = { confirm: () => false };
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
    remove(keys, cb) { for (const k of (Array.isArray(keys) ? keys : [keys])) delete mem[name][k]; if (cb) cb(); return Promise.resolve(); },
    clear(cb) { mem[name] = {}; if (cb) cb(); return Promise.resolve(); },
    getBytesInUse() { return Promise.resolve(0); }
  };
}
globalThis.chrome = {
  runtime: { id: 'test', getManifest: () => ({ version: '1.5.2' }), getURL: (p) => p },
  storage: { local: area('local'), sync: area('sync'), onChanged: { addListener() {}, removeListener() {} } }
};
globalThis.__FIRSTLIGHT_VERSION__ = '1.5.2';
const dav = {};
function resp(status, text = '', ct = 'application/json') {
  return { status, ok: status >= 200 && status < 300, headers: { get: (h) => (h.toLowerCase() === 'content-type' ? ct : null) }, text: async () => text };
}
globalThis.fetch = async (url, init = {}) => {
  const name = decodeURIComponent(String(url).split('/').pop());
  const method = (init.method || 'GET').toUpperCase();
  if (method === 'GET') return name in dav ? resp(200, dav[name]) : resp(404);
  if (method === 'PUT') { dav[name] = init.body; return resp(201); }
  return resp(405);
};

const store = await import('../js/core/store.js');
const sync = await import('../js/core/sync.js');
const DCONF = { url: 'https://dav.test/fl/', username: 'u@x.com', password: 'pw' };

// 云端：老设备写的快照，城市 = 上海
const cloudData = store.normalize(null);
cloudData.settings.weatherCity = '上海';
cloudData.groups[0].sites = [{ id: 'old1', title: '老设备收藏', url: 'https://old.com' }];
const units = {};
for (const k of ['monk.settings.v1', 'monk.groupidx.v1']) {
  units[k] = { v: k.endsWith('settings.v1') ? cloudData.settings : cloudData.groups.map((g) => g.id), updatedAt: 1 };
}
units['monk.group.' + cloudData.groups[0].id + '.v1'] = { v: cloudData.groups[0], updatedAt: 1 };
dav['fl-snapshot.json'] = JSON.stringify({
  app: 'firstlight', kind: 'snapshot', ver: 1, gen: 5, savedAt: Date.now(),
  deviceId: 'devA', appVer: '1.5.2', records: units
});

// 新装机：loadData 落默认数据（stamp=0）
await store.loadData();

let conf = await store.loadSyncConf();
conf = { ...conf, mode: 'snapshot', deviceId: 'devB', autoSync: true, webdav: DCONF, snapGen: 0 };
await store.saveSyncConf(conf);
await sync.reloadSyncConf();

// 连接前壁纸抓图落盘：同步模式已开，设置键进入待推队列
const d = await store.loadData();
d.settings.wallpaper.blur = 14;
await store.saveData(d);
await sync.notifyChanged(['monk.settings.v1']);
console.log('连接前：本机是否仍算全新 =', await store.isFreshLocal());
console.log('连接前：云端城市 =', JSON.parse(dav['fl-snapshot.json']).records['monk.settings.v1'].v.weatherCity);

const r = await sync.syncNow();
const after = JSON.parse(dav['fl-snapshot.json']);
console.log('syncNow 结果 =', JSON.stringify(r));
console.log('连接后：云端 gen =', after.gen, '城市 =', after.records['monk.settings.v1'].v.weatherCity);
assert.equal(after.records['monk.settings.v1'].v.weatherCity, '上海', '新装机首次连接不应把云端城市冲掉');
