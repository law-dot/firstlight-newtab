/* 旧格式备份迁移（1.6.9 适配自 1.5.8）
   跑法：node tests/legacy-migrate.mjs
   覆盖：1.5.1 四文件备份 → 恢复并转写成 ver3 整段快照 / 1.5.0 单文件备份 → 恢复 /
         新快照优先于旧文件 / 迁移不误删本机稍后读 / 云端全空报 empty /
         迁移后再次恢复直接读新快照 / 连接测试能报告「云端是旧备份」。
   与 1.5.8 的关键差异：旧备份里的分组是 groupidx + group.<id> 分片，
   1.6.9 的 isSnapshotKey 已不认它们，迁移时用 isLegacyScoped 收下，
   落盘后由 loadData 合并成 monk.groups.v1 整段，转写的新快照必须是 ver3 整段。 */
import assert from 'node:assert/strict';

const results = [];
const ok = (name, cond, extra = '') => {
  results.push(!!cond);
  console.log(`${cond ? '  ✓' : '  ✗'} ${name}${extra ? `  ${extra}` : ''}`);
};

const el = () => ({
  textContent: '', id: '', className: '',
  classList: { add() {}, remove() {}, toggle() {} },
  append() {}, appendChild() {}, addEventListener() {},
  querySelector: () => null, querySelectorAll: () => []
});
globalThis.document = {
  addEventListener() {},
  activeElement: null,
  getElementById: () => el()
};
globalThis.chrome = {
  runtime: { id: 'test', getManifest: () => ({ version: '1.6.9' }), getURL: (p) => p },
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
globalThis.__FIRSTLIGHT_VERSION__ = '1.6.9';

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
const DCONF = { url: 'https://dav.test/fl/', username: 'u@x.com', password: 'pw' };
const SNAP = 'fl-snapshot.json';
const T = 1_760_000_000_000;

let conf = await store.loadSyncConf();
conf = { ...conf, mode: 'snapshot', webdav: DCONF };
await store.saveSyncConf(conf);
await sync.reloadSyncConf();

const seedLegacySplit = (city) => {
  dav['fl-settings.json'] = JSON.stringify({
    app: 'firstlight', ver: 2, section: 'settings', gen: 3, savedAt: T,
    records: { 'monk.settings.v1': { v: { weatherCity: city }, updatedAt: T } }
  });
  dav['fl-sites.json'] = JSON.stringify({
    app: 'firstlight', ver: 2, section: 'sites', gen: 2, savedAt: T,
    records: {
      'monk.groupidx.v1': { v: ['g9'], updatedAt: T },
      'monk.group.g9.v1': {
        v: { id: 'g9', name: '家里', sites: [{ id: 's1', title: '家里站', url: 'https://h.com' }] },
        updatedAt: T
      }
    }
  });
  dav['fl-todos.json'] = JSON.stringify({
    app: 'firstlight', ver: 2, section: 'todos', gen: 1, savedAt: T,
    records: { 'monk.todos.v1': { v: [{ id: 't1', text: '买牛奶', done: false, date: '' }], updatedAt: T } }
  });
  dav['fl-feeds.json'] = JSON.stringify({
    app: 'firstlight', ver: 2, section: 'feeds', gen: 1, savedAt: T,
    records: { 'monk.feeds.v1': { v: [{ id: 'f1', kind: 'rss', url: 'https://x.com/feed', title: 'X 源' }], updatedAt: T } }
  });
};

const resetLocal = async () => {
  const d = store.normalize(null);
  d.settings.weatherCity = '';
  d.groups[0].sites = [];
  await store.saveData(d);
};

console.log('[1] 云端是 1.5.1 四文件备份：能恢复，并转写成新快照');
await resetLocal();
// 本机先有一条稍后读（旧格式从没备份过它，迁移不能把它当「云端已删」）
await store.saveUnit('monk.reading.v1', { v: [{ id: 'r1', title: '本机稍后读' }], updatedAt: T });
seedLegacySplit('杭州');
let r = await sync.restoreFromCloud();
ok('恢复成功', r.ok, JSON.stringify(r));
ok('标记为旧分文件迁移', r.migrated === 'split');
ok('已转换成新快照', r.converted === true);
ok('云端出现 fl-snapshot.json', SNAP in dav);
const migratedSnap = JSON.parse(dav[SNAP]);
ok('新快照里没有旧文件残留的空段', Object.keys(migratedSnap.records).every((k) => migratedSnap.records[k]?.v != null));
ok('转写成 ver3', migratedSnap.ver === 3, String(migratedSnap.ver));
ok('分组转成整段 monk.groups.v1', Array.isArray(migratedSnap.records['monk.groups.v1']?.v));
ok('新快照不残留老分片键',
  !('monk.groupidx.v1' in migratedSnap.records) &&
  !Object.keys(migratedSnap.records).some((k) => k.startsWith('monk.group.') && k !== 'monk.groups.v1'));
ok('新快照含稍后读（本机数据一并转写）', 'monk.reading.v1' in migratedSnap.records);
let d = await store.loadData();
ok('城市恢复', d.settings.weatherCity === '杭州', d.settings.weatherCity);
ok('分组恢复', d.groups.some((g) => g.sites?.some((s) => s.id === 's1')));
ok('待办恢复', (d.todos || []).some((t) => t.text === '买牛奶'));
ok('订阅恢复', (d.feeds || []).some((f) => f.id === 'f1'));
ok('本机稍后读没被误删', (await store.loadUnits())['monk.reading.v1'] != null);

console.log('[2] 迁移后再次恢复：直接读新快照，不再走迁移');
r = await sync.restoreFromCloud();
ok('恢复成功', r.ok);
ok('不再标记迁移', r.migrated === undefined, JSON.stringify(r));
d = await store.loadData();
ok('城市仍是旧备份里的值', d.settings.weatherCity === '杭州');

console.log('[3] 新快照存在时优先，旧文件不参与');
for (const k of Object.keys(dav)) delete dav[k];
seedLegacySplit('广州');
dav[SNAP] = JSON.stringify({
  app: 'firstlight', kind: 'snapshot', ver: 2, savedAt: Date.now(),
  records: { 'monk.settings.v1': { v: { weatherCity: '上海' }, updatedAt: Date.now() } }
});
r = await sync.restoreFromCloud();
ok('恢复成功', r.ok);
ok('没有触发迁移', r.migrated === undefined);
ok('用的是新快照里的城市', (await store.loadData()).settings.weatherCity === '上海');

console.log('[4] 云端只有 1.5.0 的单文件备份');
for (const k of Object.keys(dav)) delete dav[k];
dav['firstlight-sync.json'] = JSON.stringify({
  app: 'firstlight', ver: 1, savedAt: T,
  records: {
    'monk.settings.v1': { v: { weatherCity: '成都' }, updatedAt: T },
    'monk.todos.v1': { v: [{ id: 't2', text: '旧单文件待办', done: false, date: '' }], updatedAt: T }
  }
});
r = await sync.restoreFromCloud();
ok('恢复成功', r.ok, JSON.stringify(r));
ok('标记为单文件迁移', r.migrated === 'single');
d = await store.loadData();
ok('城市恢复', d.settings.weatherCity === '成都');
ok('待办恢复', (d.todos || []).some((t) => t.text === '旧单文件待办'));
ok('转换出新快照', SNAP in dav);

console.log('[5] 云端新旧都没有：报 empty，不改本机');
for (const k of Object.keys(dav)) delete dav[k];
const before = await store.loadData();
r = await sync.restoreFromCloud();
ok('报 empty', !r.ok && r.reason === 'empty', JSON.stringify(r));
ok('本机数据未变', (await store.loadData()).settings.weatherCity === before.settings.weatherCity);

console.log('[6] 连接测试：云端只有旧备份时能报告出来');
seedLegacySplit('南京');
let t = await sync.testWebdav(DCONF);
ok('连接可用', t.ok, JSON.stringify(t));
ok('没有新快照', t.hasSnapshot === false);
ok('检测到旧分文件备份', t.hasLegacy === true && t.legacyKind === 'split');
dav[SNAP] = JSON.stringify({ app: 'firstlight', kind: 'snapshot', ver: 2, savedAt: T, records: {} });
t = await sync.testWebdav(DCONF);
ok('有新快照时优先报新快照', t.hasSnapshot === true && t.hasLegacy === undefined, JSON.stringify(t));

const pass = results.filter(Boolean).length;
console.log(`\n结果：${pass}/${results.length} 通过`);
assert.equal(pass, results.length, '有用例未通过');
