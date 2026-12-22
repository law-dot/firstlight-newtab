/* U 盘式手动网盘备份端到端（1.5.5）
   跑法：node tests/snapshot-sync.mjs
   覆盖：保存到网盘 = 整包覆盖云端 / 从网盘恢复 = 整包覆盖本机 /
         删除传播 / 全量记录（含稍后读、日历缓存）/ 同内容幂等无害 /
         无自动推送（本机改动不碰网盘）/ 无凭据拒绝 / 空云端恢复报错 / 状态面板。 */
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
  runtime: { id: 'test', getManifest: () => ({ version: '1.5.5' }), getURL: (p) => p },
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
globalThis.__FIRSTLIGHT_VERSION__ = '1.5.5';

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
const readSnap = () => JSON.parse(dav[SNAP]);

let conf = await store.loadSyncConf();
conf = { ...conf, mode: 'snapshot', webdav: DCONF };
await store.saveSyncConf(conf);
await sync.reloadSyncConf();

console.log('[1] 保存到网盘：本机整包写上去，不生成版本号、不带机器标识');
const d1 = store.normalize(null);
d1.settings.weatherCity = '北京';
d1.groups[0].sites = [{ id: 's1', title: 'A站', url: 'https://a.com' }];
await store.saveData(d1);
let r = await sync.backupToCloud();
ok('保存成功', r.ok, JSON.stringify(r));
ok('云端出现快照', SNAP in dav);
const s1 = readSnap();
ok('快照有 savedAt（仅展示用）', Number.isFinite(s1.savedAt));
ok('没有 gen / deviceId 判据字段', s1.gen === undefined && s1.deviceId === undefined);
ok('ver=3（整段化）', s1.ver === 3);
ok('城市进快照', s1.records['monk.settings.v1'].v.weatherCity === '北京');
ok('groups 整段一条进快照', Array.isArray(s1.records['monk.groups.v1']?.v));
ok('快照不再有分片/索引/墓碑键',
  !('monk.groupidx.v1' in s1.records) && !('monk.sitetombs.v1' in s1.records) &&
  !Object.keys(s1.records).some((k) => k.startsWith('monk.group.') && k !== 'monk.groups.v1'));
ok('9 段记录', Object.keys(s1.records).length === 9);

console.log('[2] 本机改动不自动碰网盘（U 盘：不点就不读写）');
const beforePut = dav[SNAP];
const d2 = await store.loadData();
d2.groups[0].sites.push({ id: 's2', title: 'B站', url: 'https://b.com' });
await store.saveData(d2);
await new Promise((res) => setTimeout(res, 300));
ok('本机有改动，云端快照一字未变', dav[SNAP] === beforePut);
ok('本机 B站 确实写进了本地', JSON.stringify(await store.loadData()).includes('B站'));

console.log('[3] 再点保存：整包覆盖云端，仍是同一套结构');
r = await sync.backupToCloud();
const s2 = readSnap();
ok('保存成功', r.ok);
ok('新站点进云端', JSON.stringify(s2).includes('B站'));
ok('城市仍在', s2.records['monk.settings.v1'].v.weatherCity === '北京');
ok('依然没有 gen', s2.gen === undefined);

console.log('[4] 从网盘恢复：整包覆盖本机（另一台改过的数据全盘接收）');
const cloud = JSON.parse(JSON.stringify(s2));
cloud.records['monk.settings.v1'].v.weatherCity = '上海';
cloud.records['monk.groups.v1'].v[0].sites = [{ id: 's9', title: '办公室站点', url: 'https://o.com' }];
dav[SNAP] = JSON.stringify(cloud);
r = await sync.restoreFromCloud();
ok('恢复成功', r.ok, JSON.stringify(r));
const d3 = await store.loadData();
ok('城市被云端覆盖', d3.settings.weatherCity === '上海');
ok('本机站点被云端整包替换', d3.groups.some((g) => g.sites?.some((s) => s.id === 's9')));
ok('本机原有的 B站 已消失（删除也传播）', !JSON.stringify(d3).includes('B站'));

console.log('[5] 恢复时本机多出来的记录会被清掉（删除传播）');
await store.saveUnit('monk.reading.v1', { v: [{ id: 'r1', title: '稍后读' }], updatedAt: Date.now() });
ok('恢复前本机有稍后读', !!(await store.loadUnits())['monk.reading.v1']);
// 从云端快照里删掉这个 key，模拟「另一台把稍后读清空到没有这个键」
const withoutReading = JSON.parse(dav[SNAP]);
delete withoutReading.records['monk.reading.v1'];
dav[SNAP] = JSON.stringify(withoutReading);
await sync.restoreFromCloud();
ok('云端没有的稍后读被清掉', !(await store.loadUnits())['monk.reading.v1']);

console.log('[6] 全量记录进快照：稍后读、日历缓存也一样');
await store.saveUnit('monk.reading.v1', { v: [{ id: 'r2', title: '第二篇' }], updatedAt: Date.now() });
await store.saveUnit('monk.calfeeds.v1', { v: [{ title: '订阅日历' }], updatedAt: Date.now() });
await sync.backupToCloud();
const s6 = readSnap();
ok('稍后读进快照', !!s6.records['monk.reading.v1']);
ok('日历缓存进快照', !!s6.records['monk.calfeeds.v1']);

console.log('[7] 同内容反复保存：快照内容等价，不会越滚越大');
dav[SNAP] = JSON.stringify(s6);
await sync.backupToCloud();
const s7 = readSnap();
ok('记录数不增长', Object.keys(s7.records).length === Object.keys(s6.records).length);

console.log('[8] 无凭据 / 空云端的错误处理');
const savedWebdav = conf.webdav;
await store.saveSyncConf({ ...conf, webdav: { url: savedWebdav.url, username: '', password: '' } });
await sync.reloadSyncConf();
r = await sync.backupToCloud();
ok('无凭据保存被拒', !r.ok && r.reason === 'nocred', JSON.stringify(r));
await store.saveSyncConf({ ...conf, webdav: savedWebdav });
await sync.reloadSyncConf();
delete dav[SNAP];
r = await sync.restoreFromCloud();
ok('云端空时恢复报 empty', !r.ok && r.reason === 'empty', JSON.stringify(r));

console.log('[9] 状态面板：显示本机与云端两份现状，不判谁新');
dav[SNAP] = JSON.stringify(s6);
const st = await sync.getSyncStatus();
ok('本机记录数已给出', st.local.records > 0);
ok('云端记录数已给出', st.remote && st.remote.records > 0);
ok('云端备份时间已给出', Number.isFinite(st.remoteSavedAt));
ok('不再输出 gen / deviceId', st.remoteGen === undefined && st.myGen === undefined && st.remoteDeviceId === undefined);

const pass = results.filter(Boolean).length;
console.log(`\n结果：${pass}/${results.length} 通过`);
assert.equal(pass, results.length, '有用例未通过');
