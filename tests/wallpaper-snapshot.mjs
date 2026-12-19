/* 回归：用户上传的自定义壁纸 dataURL 随整包快照走（1.6.0）。
   壁纸二进制存在 settings.wallpaper.data（字典登记的字段），
   保存到网盘 → dataURL 进快照；从网盘恢复到新机 → dataURL 回到 settings，
   换机不再退化成内置渐变。在线壁纸缓存不占这个字段。
   跑法：node tests/wallpaper-snapshot.mjs */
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
const schema = await import('../js/core/schema.js');
const SNAP = schema.SNAPSHOT.file;
const DCONF = { url: 'https://dav.test/fl/', username: 'u@x.com', password: 'pw' };

const JPEG_DATA = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////';

console.log('[1] 设备 A：用户上传壁纸，dataURL 写进 settings');
const d = store.normalize(null);
d.settings.wallpaper.type = 'image';
d.settings.wallpaper.data = JPEG_DATA;
await store.saveData(d);
const local = await store.loadData();
ok('本机 dataURL 落盘', local.settings.wallpaper.data === JPEG_DATA);
ok('字典把它当用户输入项', schema.FIELD_BY_PATH.get('wallpaper.data')?.category === 'input');

console.log('[2] 保存到网盘：dataURL 随 settings 段进快照');
await store.saveSyncConf({ mode: 'snapshot', webdav: DCONF, lastSyncAt: 0 });
await sync.reloadSyncConf();
const r = await sync.backupToCloud();
ok('保存成功', r.ok, JSON.stringify(r));
const snap = JSON.parse(dav[SNAP]);
ok('快照里 settings 含 dataURL',
  snap.records['monk.settings.v1'].v.wallpaper.data === JPEG_DATA);
ok('dataURL 是整段字段，不是单独的二进制键',
  !Object.keys(snap.records).some((k) => k.includes('wallpaper')));

console.log('[3] 设备 B：全新本机（无壁纸），从网盘恢复');
for (const k of Object.keys(mem)) delete mem[k];
await store.saveSyncConf({ mode: 'snapshot', webdav: DCONF, lastSyncAt: 0 });
await sync.reloadSyncConf();
const fresh = await store.loadData();
ok('新机初始壁纸是默认在线', fresh.settings.wallpaper.type === 'online' && !fresh.settings.wallpaper.data);
const r2 = await sync.restoreFromCloud();
ok('恢复成功', r2.ok, JSON.stringify(r2));
const restored = await store.loadData();
ok('壁纸类型恢复为 image', restored.settings.wallpaper.type === 'image');
ok('dataURL 完整回到新机', restored.settings.wallpaper.data === JPEG_DATA);

console.log('[4] 在线壁纸缓存不占 dataURL 字段');
const online = store.normalize(null);
online.settings.wallpaper.type = 'online';
online.settings.wallpaper.online = { fetchedAt: Date.now(), url: 'https://img/x.jpg' };
ok('在线图不写 data 字段', !online.settings.wallpaper.data);
ok('在线图信息仍在运行缓存字段', !!online.settings.wallpaper.online.url);

assert.equal(fail, 0, `${fail} 项未通过`);
console.log(`\n结果：${pass}/${pass + fail} 通过`);
