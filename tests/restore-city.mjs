/* 回归：从网盘恢复后，天气城市必须整包接收，不能被本页旧数据顶回。
   跑法：node tests/restore-city.mjs
   1.5.6 的 app.js 在 onSyncRemote 里按 wallpaperAt / isRecentLocalWrite
   把本页壁纸塞回 next，再 persist()（写的是旧 state.data），于是刚恢复的
   城市被旧城市盖回 storage。1.5.7 改为 state.adoptRemoteData(next)：
   整份接收、不写回旧数据、顺手修正失效的 activeGroupId。 */
import assert from 'node:assert/strict';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`); }
  else { fail += 1; console.log(`  ✗ ${name} ${extra}`); }
};

const el = () => ({
  textContent: '', id: '', className: '', value: '', style: {},
  classList: { add() {}, remove() {}, toggle() {} },
  append() {}, appendChild() {}, addEventListener() {},
  querySelector: () => null, querySelectorAll: () => []
});
globalThis.document = {
  addEventListener() {}, activeElement: null, body: el(),
  getElementById: () => el(), createElement: () => el(), dispatchEvent() {}
};
globalThis.chrome = {
  runtime: { id: 'test', getManifest: () => ({ version: '1.5.7' }), getURL: (p) => p },
  storage: {
    local: {
      get(k, cb) {
        const out = {};
        const list = k == null ? Object.keys(mem) : (Array.isArray(k) ? k : [k]);
        for (const x of list) if (x in mem) out[x] = mem[x];
        if (cb) cb(out);
        return Promise.resolve(out);
      },
      set(o, cb) { Object.assign(mem, o); if (cb) cb(); return Promise.resolve(); },
      remove(k, cb) {
        for (const x of (Array.isArray(k) ? k : [k])) delete mem[x];
        if (cb) cb(); return Promise.resolve();
      },
      getBytesInUse() { return Promise.resolve(0); }
    },
    onChanged: { addListener() {}, removeListener() {} }
  }
};
globalThis.__FIRSTLIGHT_VERSION__ = '1.5.7';

const mem = {};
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
const { state, adoptRemoteData } = await import('../js/core/state.js');
const DCONF = { url: 'https://dav.test/fl/', username: 'u@x.com', password: 'pw' };

console.log('[1] 设备 A：把城市「上海」存到网盘');
await store.saveSyncConf({ mode: 'snapshot', webdav: DCONF, lastSyncAt: 0 });
await sync.reloadSyncConf();
const cloudData = store.normalize(null);
cloudData.settings.weatherCity = '上海';
await store.saveData(cloudData);
let r = await sync.backupToCloud();
ok('保存成功', r.ok, JSON.stringify(r));
ok('云端城市是上海', JSON.parse(dav['fl-snapshot.json']).records['monk.settings.v1'].v.weatherCity === '上海');

console.log('[2] 设备 B：全新本机，且刚写过壁纸缓存');
for (const k of Object.keys(mem)) delete mem[k]; // 模拟另一台电脑
await store.saveSyncConf({ mode: 'snapshot', webdav: DCONF, lastSyncAt: 0 });
await sync.reloadSyncConf();
state.data = await store.loadData();
ok('本机初始城市为空', state.data.settings.weatherCity === '');
state.data.settings.wallpaper.online = { fetchedAt: Date.now(), url: 'x' };
await store.saveData(state.data); // 旧版会把 settings 记成「刚写过」，触发顶回
state.activeGroupId = '不存在的分组';
ok('本机 activeGroupId 故意设成失效值', state.activeGroupId === '不存在的分组');

console.log('[3] 注册与 app.js 相同的接收逻辑（整份接收，不顶回）');
let sig = JSON.stringify(state.data);
let adopts = 0;
sync.onSyncRemote(async () => {
  const next = await store.loadData();
  const nextSig = JSON.stringify(next);
  if (nextSig === sig) return;
  adoptRemoteData(next); // app.js 1.5.7 的 onSyncRemote 就是这一句
  sig = nextSig;
  adopts += 1;
});

console.log('[4] 点「从网盘恢复」');
r = await sync.restoreFromCloud();
ok('恢复成功', r.ok, JSON.stringify(r));
await new Promise((res) => setTimeout(res, 200)); // 等异步接收跑完
const stored = await store.loadData();
ok('接收回调确实跑过', adopts === 1, String(adopts));
ok('storage 里城市是上海', stored.settings.weatherCity === '上海');
ok('内存 state 里城市也是上海', state.data.settings.weatherCity === '上海');
ok('失效的 activeGroupId 已修正', state.activeGroupId === state.data.groups[0]?.id);

assert.equal(fail, 0, `${fail} 项未通过`);
console.log(`\n结果：${pass}/${pass + fail} 通过`);
