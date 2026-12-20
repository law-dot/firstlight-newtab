/* 回归：新标签页要记住用户上次选中的分组（1.6.2）。
   验证：setActiveGroup 写本机键、loadLastGroupId 读回、失效 id 回落第一组、
   以及本机键 monk.lastgroup.v1 不进网盘快照。
   跑法：node tests/active-group.mjs */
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
  runtime: { id: 'test', getManifest: () => ({ version: '1.6.2' }), getURL: (p) => p },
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

const store = await import('../js/core/store.js');
const { state, setActiveGroup, adoptRemoteData } = await import('../js/core/state.js');
const { isSnapshotKey, LOCAL_KEYS, sectionKey } = await import('../js/core/schema.js');

console.log('[1] 本机键登记与快照边界');
ok('monk.lastgroup.v1 已登记为本机键', LOCAL_KEYS.some((k) => k.key === 'monk.lastgroup.v1'));
ok('monk.lastgroup.v1 不进快照', !isSnapshotKey('monk.lastgroup.v1'));
ok('monk.settings.v1 仍进快照', isSnapshotKey(sectionKey('settings')));

console.log('\n[2] 切换分组会记住选择');
state.data = store.makeDefault();
const g1 = state.data.groups[0].id;
const g2 = '娱乐组id';
state.data.groups.push({ id: g2, name: '娱乐', sites: [] });

setActiveGroup(g2);
await new Promise((r) => setImmediate(r)); // 等异步写键完成
ok('state 切到目标组', state.activeGroupId === g2);
ok('本机键已落盘 id', mem['monk.lastgroup.v1']?.id === g2, JSON.stringify(mem['monk.lastgroup.v1']));
const readBack = await store.loadLastGroupId();
ok('loadLastGroupId 读回一致', readBack === g2, readBack);

console.log('\n[3] 刷新后能恢复上次分组');
// 模拟「新开页面」：清空 state，按启动逻辑从本机键恢复
state.activeGroupId = null;
const remembered = await store.loadLastGroupId();
state.activeGroupId = state.data.groups.some((g) => g.id === remembered) ? remembered : state.data.groups[0]?.id;
ok('恢复后仍是上次选的娱乐组', state.activeGroupId === g2, state.activeGroupId);

console.log('\n[4] 组被删/被恢复顶掉时回落第一组并纠正记忆');
state.data.groups = state.data.groups.filter((g) => g.id !== g2); // 目标组已不存在
adoptRemoteData(state.data); // 走统一入口，应回落第一组
await new Promise((r) => setImmediate(r));
ok('失效 id 回落到第一组', state.activeGroupId === g1, `${state.activeGroupId} vs ${g1}`);
ok('记忆同步纠正为第一组', (await store.loadLastGroupId()) === g1);

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail ? 1 : 0;
