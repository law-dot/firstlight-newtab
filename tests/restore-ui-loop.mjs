/* 复现完整恢复链路：storage 写入真实触发 onChanged，
   模拟 app.js 的 remoteListener（loadData→adoptRemoteData→renderAll）。
   统计 renderAll 次数与 storage.set 次数，抓循环；并验证分组是否回到界面。
   跑法：node tests/restore-ui-loop.mjs */
import assert from 'node:assert/strict';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`); }
  else { fail += 1; console.log(`  ✗ ${name} ${extra}`); }
};

const el = () => ({
  textContent: '', id: '', className: '', value: '', style: {}, hidden: false,
  classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
  append() {}, appendChild() {}, addEventListener() {}, setAttribute() {},
  querySelector: () => null, querySelectorAll: () => []
});
globalThis.document = {
  addEventListener() {}, activeElement: null, body: el(),
  getElementById: () => el(), createElement: () => el(), dispatchEvent() {}
};

const mem = {};
const changeListeners = [];
let setCount = 0;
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
      set(o) {
        setCount++;
        const changes = {};
        for (const [k, v] of Object.entries(o)) changes[k] = { oldValue: mem[k], newValue: v };
        Object.assign(mem, o);
        // 真实 chrome 会异步广播给所有监听器
        queueMicrotask(() => {
          for (const fn of changeListeners.slice()) {
            try { fn(changes, 'local'); } catch { /* ignore */ }
          }
        });
        return Promise.resolve();
      },
      remove(k) {
        const changes = {};
        for (const x of (Array.isArray(k) ? k : [k])) {
          if (x in mem) { changes[x] = { oldValue: mem[x] }; delete mem[x]; }
        }
        queueMicrotask(() => {
          for (const fn of changeListeners.slice()) {
            try { fn(changes, 'local'); } catch { /* ignore */ }
          }
        });
        return Promise.resolve();
      },
      getBytesInUse() { return Promise.resolve(0); }
    },
    onChanged: {
      addListener(fn) { changeListeners.push(fn); },
      removeListener(fn) { const i = changeListeners.indexOf(fn); if (i >= 0) changeListeners.splice(i, 1); }
    }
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
const { state, adoptRemoteData } = await import('../js/core/state.js');
const { sectionKey, groupKey } = await import('../js/core/schema.js');

// 模拟 app.js 的 remoteListener + renderAll 幂等守卫
let dataSig = '';
let renderCount = 0;
let renderSig = '';
const normSig = (d) => { try { return JSON.stringify(d); } catch { return ''; } };
function renderAll() {
  const sig = JSON.stringify([state.data, state.activeGroupId]);
  if (sig === renderSig) return;
  renderSig = sig;
  renderCount++;
}
sync.onSyncRemote(async () => {
  const next = await store.loadData();
  const sig = normSig(next);
  if (sig === dataSig) return;
  adoptRemoteData(next);
  dataSig = normSig(next);
  renderAll();
});
await sync.initSync();

console.log('[1] 新装初始化');
for (const k of Object.keys(mem)) delete mem[k];
await store.saveSyncConf({ mode: 'snapshot', webdav: { url: 'https://dav.example.com/', username: 'u', password: 'p' }, lastSyncAt: 0 });
await sync.reloadSyncConf();
state.data = await store.loadData();
state.activeGroupId = state.data.groups[0]?.id ?? null;
dataSig = normSig(state.data);
renderAll();
setCount = 0; renderCount = 0;
console.log('  初始分组:', state.data.groups.map((g) => g.name));

console.log('\n[2] 云端放一份 ver3 快照（2 个分组 + 城市），执行恢复');
const gA = { id: 'ga', name: '云端A', sites: [{ id: 's1', title: 'A', url: 'https://a.com' }] };
const gB = { id: 'gb', name: '云端B', sites: [{ id: 's2', title: 'B', url: 'https://b.com' }] };
SNAP = {
  app: 'firstlight', kind: 'snapshot', ver: 3, savedAt: 7000, appVer: '1.6.0',
  records: {
    [sectionKey('settings')]: { v: { ...store.makeDefault().settings, weatherCity: '广州' }, updatedAt: 7000 },
    [sectionKey('groups')]: { v: [gA, gB], updatedAt: 7000 }
  }
};
const res = await sync.restoreFromCloud();
console.log('  恢复返回:', res);
// settings.js pullFromRemote 的做法：直接 loadData + renderAll
state.data = await store.loadData();
state.activeGroupId = state.data.groups[0]?.id ?? null;
renderAll();
console.log('  恢复后 state.data 分组:', state.data.groups.map((g) => g.name));
console.log('  恢复后城市:', state.data.settings.weatherCity);
console.log('  renderAll 次数:', renderCount, ' storage.set 次数:', setCount);

// 静置：等所有 microtask 跑完，看是否继续写
await new Promise((r) => setTimeout(r, 50));
console.log('  静置后 renderAll 次数:', renderCount, ' storage.set 次数:', setCount);
ok('恢复：分组回到界面', state.data.groups.map((g) => g.name).join(',') === '云端A,云端B');
ok('恢复：城市正确', state.data.settings.weatherCity === '广州');
ok('无写入循环（静置后 set <= 初始恢复写入）', setCount <= 12, `set=${setCount}`);
ok('无重绘循环（renderAll 有限次）', renderCount <= 5, `render=${renderCount}`);

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail ? 1 : 0;
