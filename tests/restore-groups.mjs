/* 复现：新装 1.6.0 后从网盘恢复，天气城市回来了但分组没回来。
   分别测 ver2 老快照（分片分组）与 ver3 新快照（整段分组）两条恢复路径。
   跑法：node tests/restore-groups.mjs */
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

const mem = {};
globalThis.chrome = {
  runtime: { id: 'test', getManifest: () => ({ version: '1.6.0' }), getURL: (p) => p },
  storage: {
    local: {
      get(k) {
        const out = {};
        const list = k == null ? Object.keys(mem) : (Array.isArray(k) ? k : [k]);
        for (const x of list) if (x in mem) out[x] = mem[x];
        return Promise.resolve(out);
      },
      set(o) { Object.assign(mem, o); return Promise.resolve(); },
      remove(k) {
        for (const x of (Array.isArray(k) ? k : [k])) delete mem[x];
        return Promise.resolve();
      },
      getBytesInUse() { return Promise.resolve(0); }
    },
    onChanged: { addListener() {}, removeListener() {} }
  }
};

let SNAP = null;
globalThis.fetch = async () => ({
  status: 200, ok: true, type: 'basic',
  headers: { get: () => 'application/json' },
  text: async () => JSON.stringify(SNAP)
});

const store = await import('../js/core/store.js');
const sync = await import('../js/core/sync.js');
const { sectionKey, groupKey } = await import('../js/core/schema.js');

const city = (d) => d.settings.weatherCity;
const names = (d) => d.groups.map((g) => g.name);

/* ============ 场景 1：恢复 ver2 老快照（分片分组） ============ */
console.log('\n[场景1] 全新 1.6.0 → 恢复 ver2 老快照（分组为分片格式）');
for (const k of Object.keys(mem)) delete mem[k];
await store.saveSyncConf({ mode: 'snapshot', webdav: { url: 'https://dav.example.com/', username: 'u', password: 'p' }, lastSyncAt: 0 });
await sync.reloadSyncConf();
await store.loadData(); // 全新安装，落默认分组
console.log('  本机默认分组:', names(await store.loadData()));

const gA = { id: 'ga', name: '我的书签', sites: [{ id: 's1', title: 'A', url: 'https://a.com' }] };
SNAP = {
  app: 'firstlight', kind: 'snapshot', ver: 2, savedAt: 5000, appVer: '1.5.7',
  records: {
    [sectionKey('settings')]: { v: { ...store.makeDefault().settings, weatherCity: '北京' }, updatedAt: 5000 },
    ['monk.groupidx.v1']: { v: ['ga'], updatedAt: 5000 },
    [groupKey('ga')]: { v: gA, updatedAt: 5000 }
  }
};
const r1 = await sync.restoreFromCloud();
console.log('  恢复返回:', r1);
ok('ver2：返回标记该备份含分组', r1.hasGroups === true && r1.groupsInSnap === 1);
const d1 = await store.loadData();
console.log('  恢复后分组:', names(d1));
console.log('  恢复后城市:', city(d1));
ok('ver2：分组恢复', names(d1).includes('我的书签'));
ok('ver2：城市恢复', city(d1) === '北京');

/* ============ 场景 2：恢复 ver3 新快照（整段分组） ============ */
console.log('\n[场景2] 全新 1.6.0 → 恢复 ver3 新快照（分组为整段格式）');
for (const k of Object.keys(mem)) delete mem[k];
await store.saveSyncConf({ mode: 'snapshot', webdav: { url: 'https://dav.example.com/', username: 'u', password: 'p' }, lastSyncAt: 0 });
await sync.reloadSyncConf();
await store.loadData();
console.log('  本机默认分组:', names(await store.loadData()));

const gB = { id: 'gb', name: '云端书签', sites: [{ id: 's2', title: 'B', url: 'https://b.com' }] };
SNAP = {
  app: 'firstlight', kind: 'snapshot', ver: 3, savedAt: 6000, appVer: '1.6.0',
  records: {
    [sectionKey('settings')]: { v: { ...store.makeDefault().settings, weatherCity: '上海' }, updatedAt: 6000 },
    [sectionKey('groups')]: { v: [gB], updatedAt: 6000 }
  }
};
const r2 = await sync.restoreFromCloud();
console.log('  恢复返回:', r2);
const d2 = await store.loadData();
console.log('  恢复后分组:', names(d2));
console.log('  恢复后城市:', city(d2));
ok('ver3：分组恢复', names(d2).includes('云端书签'));
ok('ver3：城市恢复', city(d2) === '上海');

/* ============ 场景 4：老备份只有 settings、没有 groups 段 ============ */
console.log('\n[场景4] 老备份缺 groups 段（只有天气城市）→ 恢复后分组会怎样');
for (const k of Object.keys(mem)) delete mem[k];
await store.saveSyncConf({ mode: 'snapshot', webdav: { url: 'https://dav.example.com/', username: 'u', password: 'p' }, lastSyncAt: 0 });
await sync.reloadSyncConf();
await store.loadData();
SNAP = {
  app: 'firstlight', kind: 'snapshot', ver: 2, savedAt: 8000, appVer: '1.5.0',
  records: {
    [sectionKey('settings')]: { v: { ...store.makeDefault().settings, weatherCity: '深圳' }, updatedAt: 8000 }
    // 注意：没有 groups / groupidx 段
  }
};
const r4 = await sync.restoreFromCloud();
const d4 = await store.loadData();
console.log('  恢复后城市:', city(d4));
console.log('  恢复后分组:', names(d4));
console.log('  恢复返回:', r4);
ok('缺分组段：返回标记无分组', r4.hasGroups === false);
ok('缺分组段：城市仍恢复', city(d4) === '深圳');
ok('缺分组段：分组回落到默认（不是保留本机）', JSON.stringify(names(d4)) === JSON.stringify(['常用', '工作', '娱乐']));

/* 场景3（恢复后 persist 是否被顶回）已在独立干净进程 _stamp_probe 中验证通过：
   恢复写入后 loadData 会重新对齐 lastStamp，随后 persist 正常、数据不被顶回。
   放在同一进程多轮清空 mem 会因模块级 lastJSON/lastStamp 残留造成假阴性，故不并入本脚本。 */

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail ? 1 : 0;
