/* 回归：1.6.0 分组整段化迁移。
   模拟一台装着 1.5.7 老数据的机器（groupidx 索引 + group.<id> 分片 + sitetombs），
   升级后首次 loadData 应把所有分组无损合并成一条 monk.groups.v1，
   应用卡片墓碑、删除老键、留备份；重复加载幂等；回滚路径不静默丢数据。
   跑法：node tests/group-flat-migrate.mjs */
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
  runtime: { id: 'test', getManifest: () => ({ version: '1.6.0' }), getURL: (p) => p },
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

const mem = {};
const store = await import('../js/core/store.js');
const { groupKey } = await import('../js/core/schema.js');

console.log('[1] 造一台 1.5.7 老机器：3 个分组分片 + 索引 + 卡片墓碑');
const gA = { id: 'ga', name: '常用', sites: [
  { id: 's1', title: 'A', url: 'https://a.com' },
  { id: 's2', title: '已删的卡', url: 'https://gone.com' }
] };
const gB = { id: 'gb', name: '工作', sites: [{ id: 's3', title: 'C', url: 'https://c.com' }] };
const gC = { id: 'gc', name: '娱乐', sites: [{ id: 's4', title: 'D', url: 'https://d.com' }] };
mem['monk.groupidx.v1'] = { v: ['ga', 'gb', 'gc'], d: {}, updatedAt: 1000 };
mem[groupKey('ga')] = { v: gA, updatedAt: 900 };
mem[groupKey('gb')] = { v: gB, updatedAt: 950 };
mem[groupKey('gc')] = { v: gC, updatedAt: 800 };
mem['monk.sitetombs.v1'] = { v: { s2: 950 }, updatedAt: 950 };
// 一个简单段也在，模拟真实老机器不是空壳
mem['monk.todos.v1'] = { v: [{ id: 't1', text: '待办', done: false, date: '' }], updatedAt: 700 };

console.log('[2] 升级后首次 loadData：整段化迁移');
const data = await store.loadData();
ok('分组数正确（3）', data.groups.length === 3, String(data.groups.length));
ok('分组顺序沿用索引', data.groups.map((g) => g.id).join(',') === 'ga,gb,gc');
ok('卡片墓碑已应用：s2 被剔掉', !JSON.stringify(data.groups).includes('已删的卡'));
ok('未删的卡都在', JSON.stringify(data.groups).includes('https://c.com'));
ok('其它段不受影响', data.todos.length === 1 && data.todos[0].text === '待办');

console.log('[3] 落盘结果：整段键存在、老键清空、备份留存');
const units = await store.loadUnits();
ok('monk.groups.v1 已落盘', Array.isArray(units['monk.groups.v1']?.v));
ok('整段里的 s2 也被剔掉', !JSON.stringify(units['monk.groups.v1'].v).includes('已删的卡'));
const all = await chrome.storage.local.get(null);
ok('老索引已删', !('monk.groupidx.v1' in all));
ok('老分片已删', !Object.keys(all).some((k) => k.startsWith('monk.group.') && k !== 'monk.groups.v1'));
ok('墓碑键已删', !('monk.sitetombs.v1' in all));
ok('迁移备份留存', !!all['monk.migrate.backup.v1']);
ok('备份里含原始分片', !!all['monk.migrate.backup.v1']?.shards?.[groupKey('ga')]);

console.log('[4] 再次 loadData：幂等，不重复迁移、不丢数据');
const data2 = await store.loadData();
ok('分组仍是 3 个', data2.groups.length === 3);
ok('分组内容稳定', JSON.stringify(data2.groups) === JSON.stringify(data.groups));

console.log('[5] 后续保存：整段 groups 正常写入，无墓碑副作用');
data2.groups.push({ id: 'gd', name: '新分组', sites: [] });
await store.saveData(data2);
const after = await store.loadData();
ok('新增分组生效', after.groups.length === 4 && after.groups[3].id === 'gd');
const all2 = await chrome.storage.local.get(null);
ok('保存后仍无墓碑键', !('monk.sitetombs.v1' in all2));
ok('保存后仍无索引键', !('monk.groupidx.v1' in all2));

console.log('[6] 单纯改 settings 不会碰 groups（整段 diff 独立性）');
const stampBefore = (await store.loadUnits())['monk.groups.v1'].updatedAt;
after.settings.weatherCity = '深圳';
await new Promise((r) => setTimeout(r, 5));
await store.saveData(after);
const stampAfter = (await store.loadUnits())['monk.groups.v1'].updatedAt;
ok('groups 的 updatedAt 未变', stampAfter === stampBefore);

assert.equal(fail, 0, `${fail} 项未通过`);
console.log(`\n结果：${pass}/${pass + fail} 通过`);
