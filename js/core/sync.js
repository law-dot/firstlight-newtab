// 同步引擎（1.5.4 起只有一条通道）：网盘整包备份。
//
// 设计取舍（用户拍板）：
//   - 网盘是私人存储，不再按「隐私/缓存/本机专属」给数据分权限。
//     loadUnits() 里的每一条记录全部进快照，稍后读、日历缓存、天气缓存也一样。
//   - 云端是权威。只要云端 gen 比本机大，就静默整包覆盖，不弹确认、不留撤销。
//   - 不兼容旧数据：浏览器账号同步、WebDAV 分文件、旧格式迁移全部删除。
//     旧文件留在网盘上当存档，本插件不再读写。
//
// 云端只有一个文件 fl-snapshot.json：
//   { app, kind:'snapshot', ver:1, gen:N, savedAt, deviceId, appVer, records }
// gen 单调递增判新旧（不比两台电脑的时钟）；deviceId 只用于面板显示来源。
// 本机改动后 2 秒整包 PUT；打开新标签页 / 切回前台 / 点「立即同步」时 GET 一次。
import {
  GROUP_INDEX_KEY,
  GROUP_PREFIX,
  externalLocalKeys,
  loadUnits,
  saveUnit,
  removeUnits,
  loadSyncConf,
  saveSyncConf
} from './store.js';
import { toast } from './utils.js';

const SNAP_FILE = 'fl-snapshot.json';
const PUSH_DEBOUNCE = 2000;
const PULL_THROTTLE = 10 * 60 * 1000;
const encoder = new TextEncoder();

let conf = { mode: 'off' };
let remoteListener = null;
let pushTimer = null;
let pendingPush = false;
let roundPromise = null;
let lastSnapOffer = null;
let lastPullAt = 0;
export let lastDavCheck = null;

/* 壁纸按自己的 wallpaperAt 比新旧（老版本的 wallpaper-revert 测试还在用）。 */
export function keepNewerWallpaper(remoteV, localV) {
  const lw = localV?.wallpaper;
  const rw = remoteV?.wallpaper;
  if (!lw || !rw) return remoteV;
  return (Number(lw.wallpaperAt) || 0) > (Number(rw.wallpaperAt) || 0)
    ? { ...remoteV, wallpaper: lw }
    : remoteV;
}

function appVersion() {
  try {
    if (globalThis.__FIRSTLIGHT_VERSION__) return String(globalThis.__FIRSTLIGHT_VERSION__);
    return (chrome.runtime?.getManifest?.().version) || '';
  } catch {
    return '';
  }
}

export function isSyncAvailable() { return false; }
export function onSyncRemote(fn) { remoteListener = fn; }
export function isManual() { return false; }
export async function reloadSyncConf() { conf = await loadSyncConf(); return conf; }

/* ---------- 生命周期 ---------- */
export async function initSync() {
  conf = await loadSyncConf();
  if (!conf.deviceId) {
    conf.deviceId = 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    await saveSyncConf(conf);
  }
  unwatchLocal();
  watchLocal();
  if (conf.mode !== 'snapshot') return false;
  try {
    const r = await snapshotRound();
    return !!r.pulled;
  } catch (err) {
    console.warn('snapshot sync failed', err);
    toast('云端备份检查失败，请检查网络或稍后在设置里重试');
    return false;
  }
}

export async function applySyncMode() {
  conf = await loadSyncConf();
  clearTimeout(pushTimer);
  unwatchLocal();
  watchLocal();
}

/* 本机别的窗口改了数据：重渲染一次（同步键的写入者自己也会收到，靠内容比对过滤） */
function onLocalChange(changes, area) {
  if (area !== 'local') return;
  if (externalLocalKeys(changes).length && remoteListener) remoteListener();
}
function watchLocal() {
  if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) return;
  chrome.storage.onChanged.addListener(onLocalChange);
}
function unwatchLocal() {
  if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) return;
  chrome.storage.onChanged.removeListener(onLocalChange);
}

if (typeof document !== 'undefined') {
  document.addEventListener('fl:store-conflict', () => {
    if (remoteListener) remoteListener();
  });
}

/* ---------- 变更入队 ---------- */
export function notifyChanged(changedUnits = []) {
  if (conf.mode !== 'snapshot' || !changedUnits.length) return;
  pendingPush = true;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => { pushPending(); }, PUSH_DEBOUNCE);
}

async function pushPending() {
  if (!pendingPush) return;
  pendingPush = false;
  const r = await snapshotPush(false);
  if (!r.ok && !['auth', 'forbidden', 'nocred', 'badurl', 'redirect', 'html', 'newercloud'].includes(r.reason)) {
    pendingPush = true;
    pushTimer = setTimeout(() => { pushPending(); }, PUSH_DEBOUNCE * 4);
  }
}

/* ---------- WebDAV 请求层 ---------- */
let davCooldownUntil = 0;
let davCooldownReason = '';
const DAV_COOLDOWN = 10 * 60 * 1000;

function coolDown(reason) {
  davCooldownUntil = Date.now() + DAV_COOLDOWN;
  davCooldownReason = reason;
}
function davCooling() {
  return Date.now() < davCooldownUntil ? davCooldownReason || 'auth' : '';
}
export function resetDavCooldown() {
  davCooldownUntil = 0;
  davCooldownReason = '';
}

async function davFetch(url, ms, init = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    return await fetch(url, {
      ...init, credentials: 'omit', redirect: 'manual', cache: 'no-store', signal: ctl.signal
    });
  } finally {
    clearTimeout(timer);
  }
}
function isRedirect(res) {
  return !!res && (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400));
}
function netErr(err) { return err?.name === 'AbortError' ? 'timeout' : 'network'; }
function basicAuth(user, pass) {
  const bytes = new TextEncoder().encode(`${user || ''}:${pass || ''}`);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return `Basic ${btoa(bin)}`;
}
function davUrl(dconf) {
  const u = String(dconf?.url || '').trim();
  if (!/^https?:\/\//i.test(u)) return null;
  return u.endsWith('/') ? u : `${u}/`;
}
function hasCred(dconf) {
  return !!(dconf && String(dconf.username || '').trim() && String(dconf.password || ''));
}
function davHeaders(dconf, extra = {}) {
  return { Authorization: basicAuth(dconf.username, dconf.password), ...extra };
}
function classify(res) {
  if (isRedirect(res)) return { error: 'redirect', status: res.status };
  if (res.status === 401) { coolDown('auth'); return { error: 'auth', status: 401 }; }
  if (res.status === 403) { coolDown('forbidden'); return { error: 'forbidden', status: 403 }; }
  return null;
}

const isSnapshotFile = (j) =>
  !!j && j.app === 'firstlight' && j.kind === 'snapshot' &&
  typeof j.records === 'object' && Number.isFinite(j.gen);

async function davGetJson(dconf, name, validate, opt = {}) {
  const base = davUrl(dconf);
  if (!base) return { error: 'badurl' };
  if (!hasCred(dconf)) return { error: 'nocred' };
  if (!opt.force) {
    const cool = davCooling();
    if (cool) return { error: cool, cooled: true };
  }
  try {
    const res = await davFetch(base + name, 15000, { headers: davHeaders(dconf) });
    const bad = classify(res);
    if (bad) return bad;
    if (res.status === 404) return { data: null };
    if (!res.ok) return { error: `http ${res.status}`, status: res.status };
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    const text = await res.text();
    if (ct.includes('text/html') || /^\s*<(?:!doctype|html)/i.test(text)) return { error: 'html' };
    let json = null;
    try { json = JSON.parse(text); } catch { return { error: 'format' }; }
    if (!validate(json)) return { error: 'format' };
    return { data: json };
  } catch (err) {
    return { error: netErr(err) };
  }
}

async function davPut(dconf, body, name = SNAP_FILE) {
  const base = davUrl(dconf);
  if (!base) return { error: 'badurl' };
  if (!hasCred(dconf)) return { error: 'nocred' };
  const putInit = {
    method: 'PUT',
    headers: davHeaders(dconf, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(body)
  };
  try {
    let res = await davFetch(base + name, 20000, putInit);
    if (res.status === 409 || res.status === 404) {
      await davFetch(base.replace(/\/+$/, ''), 15000, {
        method: 'MKCOL', headers: davHeaders(dconf)
      }).catch(() => {});
      res = await davFetch(base + name, 20000, putInit);
    }
    const bad = classify(res);
    if (bad) return bad;
    if (!res.ok) return { error: `http ${res.status}`, status: res.status };
    return { ok: true };
  } catch (err) {
    return { error: netErr(err) };
  }
}

async function davProbe(dconf) {
  const base = davUrl(dconf);
  if (!base) return { ok: false, error: 'badurl' };
  if (!hasCred(dconf)) return { ok: false, error: 'nocred' };
  const url = `${base}firstlight-probe-${Date.now().toString(36)}.txt`;
  const init = {
    method: 'PUT',
    headers: davHeaders(dconf, { 'Content-Type': 'text/plain' }),
    body: 'firstlight probe'
  };
  try {
    let res = await davFetch(url, 15000, init);
    if (res.status === 409 || res.status === 404) {
      await davFetch(base.replace(/\/+$/, ''), 15000, {
        method: 'MKCOL', headers: davHeaders(dconf)
      }).catch(() => {});
      res = await davFetch(url, 15000, init);
    }
    const bad = classify(res);
    await davFetch(url, 8000, { method: 'DELETE', headers: davHeaders(dconf) }).catch(() => {});
    if (!bad && res.ok) return { ok: true };
    if (bad) return { ok: false, error: bad.error };
    return { ok: false, error: `http ${res.status}` };
  } catch (err) {
    return { ok: false, error: netErr(err) };
  }
}

/* ---------- 整包快照 ---------- */
const davGetSnapshot = (dconf, opt = {}) => davGetJson(dconf, SNAP_FILE, isSnapshotFile, opt);

async function snapshotRecords() {
  const units = await loadUnits();
  const out = {};
  // 全部记录一视同仁：不再有LOCAL_ONLY白名单，天气城市、稍后读、日历缓存都在里面。
  for (const [k, rec] of Object.entries(units)) if (rec?.v != null) out[k] = rec;
  return out;
}

async function applySnapshot(snap) {
  const records = snap.records || {};
  const before = await loadUnits();
  await removeUnits(Object.keys(before).filter((k) => !(k in records)));
  let count = 0;
  for (const [k, rec] of Object.entries(records)) {
    if (rec?.v == null) continue;
    await saveUnit(k, rec);
    count += 1;
  }
  conf.snapGen = snap.gen;
  conf.lastSyncAt = Date.now();
  lastSnapOffer = null;
  await saveSyncConf(conf);
  if (remoteListener) remoteListener();
  return { ok: true, count, pulled: true };
}

async function snapshotPush(force = false) {
  const dconf = conf.webdav || {};
  const remote = await davGetSnapshot(dconf, { force: true });
  if (remote.error) return { ok: false, reason: remote.error };
  /* 云端比本机新，说明另一台刚写过。默认让云端赢：先覆盖本机，放弃这次上传。
     只有「用本机覆盖云端」按钮（force）才逆着来。 */
  if (!force && remote.data && remote.data.gen > (conf.snapGen || 0)) {
    return applySnapshot(remote.data);
  }
  const gen = (remote.data?.gen || 0) + 1;
  const records = await snapshotRecords();
  const now = Date.now();
  const put = await davPut(dconf, {
    app: 'firstlight', kind: 'snapshot', ver: 1, gen,
    savedAt: now, deviceId: conf.deviceId || '', appVer: appVersion(), records
  });
  if (put.error) return { ok: false, reason: put.error };
  conf.snapGen = gen;
  conf.lastSyncAt = now;
  lastSnapOffer = null;
  await saveSyncConf(conf);
  return { ok: true, count: Object.keys(records).length, force };
}

async function snapshotRound() {
  const dconf = conf.webdav || {};
  if (!hasCred(dconf)) return { ok: false, reason: 'nocred' };
  const remote = await davGetSnapshot(dconf, { force: true });
  if (remote.error) return { ok: false, reason: remote.error };
  if (!remote.data || !(remote.data.gen > (conf.snapGen || 0))) {
    if (!remote.data) {
      const pushed = await snapshotPush(true);
      return { ok: pushed.ok, pulled: false, reason: pushed.reason };
    }
    return { ok: true, pulled: false };
  }
  // 云端是权威：不弹窗，整包覆盖。
  return applySnapshot(remote.data);
}

/* ---------- 对外入口 ---------- */
export async function backgroundPull() {
  if (conf.mode !== 'snapshot') return { ok: false, reason: 'off' };
  if (Date.now() - lastPullAt < PULL_THROTTLE) return { ok: true, skipped: true };
  lastPullAt = Date.now();
  return snapshotRound();
}

export async function syncNow() {
  if (conf.mode !== 'snapshot') return { ok: false, reason: 'off' };
  resetDavCooldown();
  if (roundPromise) return roundPromise;
  roundPromise = (async () => {
    // 永远先拉后推：新装机、另一台电脑、手动点按钮，走的都是这一条路。
    const hadPending = pendingPush;
    pendingPush = false;
    clearTimeout(pushTimer);
    const pulled = await snapshotRound();
    if (!pulled.ok) return pulled;
    // 刚才已经按云端覆盖过了，本机就是云端那份，不必再推一遍。
    if (pulled.pulled) return pulled;
    if (hadPending) {
      const pushed = await snapshotPush(false);
      if (!pushed.ok) return pushed;
      return { ok: true, pulled: false, count: pushed.count };
    }
    return pulled;
  })().finally(() => { roundPromise = null; });
  return roundPromise;
}

export async function overwriteLocalFromRemote() {
  if (conf.mode !== 'snapshot') return { ok: false, reason: 'off' };
  const snap = await davGetSnapshot(conf.webdav || {}, { force: true });
  if (snap.error) return { ok: false, count: 0, reason: snap.error };
  if (!snap.data) return { ok: false, count: 0, reason: 'empty' };
  return applySnapshot(snap.data);
}

export async function overwriteRemoteFromLocal() {
  if (conf.mode !== 'snapshot') return { ok: false, reason: 'off' };
  return snapshotPush(true);
}

/* ---------- 连接测试 / 诊断 ---------- */
export async function testWebdav(dconf) {
  resetDavCooldown();
  if (!davUrl(dconf)) return { ok: false, reason: 'badurl' };
  if (!hasCred(dconf)) return { ok: false, reason: 'nocred' };
  const s = await davGetSnapshot(dconf, { force: true });
  if (s.error) return { ok: false, reason: s.error };
  const w = await davProbe(dconf);
  if (!w.ok) return { ok: false, reason: w.error, canRead: true, canWrite: false };
  return {
    ok: true, canRead: true, canWrite: true,
    hasSnapshot: !!s.data, savedAt: s.data?.savedAt || 0
  };
}

const HTTP_TEXT = {
  400: '请求被服务器拒绝（地址里可能有空格、中文没转义或多余的字符）',
  401: '账号或密码被拒（坚果云要用应用密码，不是登录密码）',
  403: '账号能登录，但没有这个目录的写权限',
  404: '找不到这个目录（地址要精确到网盘里已建好的文件夹）',
  405: '服务器不允许这个操作（地址可能指向了网页，而不是 WebDAV 目录）',
  409: '目录不存在或层级不对（先在网盘里把同步目录建好）',
  412: '服务器上的文件状态不对，稍后重试',
  423: '文件被锁定（网盘里可能正在同步同一个文件）',
  429: '请求太频繁，被网盘限流了，等几分钟再试',
  500: '网盘服务器内部错误', 502: '网盘网关错误，稍后重试',
  503: '网盘服务暂时不可用，稍后重试', 507: '网盘空间不足，写不进去'
};

export function davErrText(reason) {
  const map = {
    badurl: '地址不合法（要以 http(s):// 开头，且指向一个目录）',
    nocred: '还没填账号密码（或填了没保存）',
    auth: '账号或密码被拒（坚果云要用应用密码，不是登录密码；用户名填注册邮箱）',
    authcool: '上次认证失败，已暂停自动同步 10 分钟；改好账号密码后点「测试连接」',
    redirect: '这个地址被重定向了（多半漏了 /dav，或指向了网页版首页）',
    html: '这个地址返回的是网页，不是 WebDAV 目录（检查地址结尾）',
    format: '服务器上的文件不是本插件的快照（可能是别的文件同名）',
    network: '连不上服务器（检查地址、网络或防火墙）',
    timeout: '连接超时',
    off: '同步未开启',
    empty: '云端还没有备份（先点「保存并连接」把本机数据推一份上去）',
    error: '操作没有完成，请稍后重试'
  };
  if (map[reason]) return map[reason];
  const m = /^http (\d{3})$/.exec(String(reason || ''));
  if (m) {
    const code = Number(m[1]);
    return `服务器返回 ${code}：${HTTP_TEXT[code] || (code >= 500 ? '网盘服务端出错，稍后重试' : '请求没有被接受')}`;
  }
  return `未知错误（${reason}）`;
}

export async function diagnoseWebdav(dconf) {
  resetDavCooldown();
  const rows = [];
  const add = (name, ok, detail) => rows.push({ name, ok, detail: detail || '' });
  let u = null;
  try { u = new URL(String(dconf?.url || '').trim()); } catch {
    add('① 地址解析', false, '不是合法 URL（要 http(s):// 开头）');
    return rows;
  }
  const base = davUrl(dconf);
  add('① 地址解析', true, `${u.origin}${u.pathname}${u.pathname.endsWith('/') ? '' : '（已自动补 /）'}`);
  if (!hasCred(dconf)) {
    add('② 账号密码', false, '为空，请先填好并点「保存并连接」');
    return rows;
  }
  add('② 账号密码', true, `用户名 ${dconf.username}，密码 ${String(dconf.password).length} 位`);
  try {
    const res = await davFetch(base, 15000, {
      method: 'PROPFIND',
      headers: davHeaders(dconf, { Depth: '0', 'Content-Type': 'application/xml' }),
      body: '<?xml version="1.0"?><propfind xmlns="DAV:"><prop><resourcetype/></prop></propfind>'
    });
    const ok = res.status === 207 || res.status === 200;
    add('③ 目录探测 PROPFIND', ok, ok ? `${res.status}（目录存在）` : `${res.status}（检查地址是否精确到已建好的文件夹）`);
    if (res.status === 401) coolDown('auth');
    else if (res.status === 403) coolDown('forbidden');
  } catch (err) {
    add('③ 目录探测 PROPFIND', false, netErr(err) === 'timeout' ? '超时' : '网络失败');
    return rows;
  }
  const s = await davGetSnapshot(dconf, { force: true });
  if (s.error) add('④ 读云端备份', false, davErrText(s.error));
  else add('④ 读云端备份', true, s.data
    ? `快照 OK · gen ${s.data.gen} · ${Object.keys(s.data.records || {}).length} 条记录 · ${new Date(s.data.savedAt || 0).toLocaleString()}`
    : '404 · 云端还没有备份（首次同步正常）');
  const w = await davProbe(dconf);
  add('⑤ 写探针 PUT+DELETE', w.ok, w.ok ? '可写，探针文件已删除' : davErrText(w.error));
  return rows;
}

/* ---------- 状态面板 ---------- */
function summarizeUnits(records) {
  const s = { records: 0, groups: 0, sites: 0, todos: 0, events: 0, feeds: 0, reading: 0, bytes: 0 };
  for (const [k, rec] of Object.entries(records || {})) {
    s.records += 1;
    try { s.bytes += encoder.encode(JSON.stringify(rec)).length + k.length; } catch { /* 忽略 */ }
    if (k.startsWith(GROUP_PREFIX) && k !== GROUP_INDEX_KEY) {
      s.groups += 1;
      s.sites += (rec?.v?.sites || []).length;
    } else if (k === 'monk.todos.v1') s.todos = (rec?.v || []).length;
    else if (k === 'monk.events.v1') s.events = (rec?.v || []).length;
    else if (k === 'monk.feeds.v1') s.feeds = (rec?.v || []).length;
    else if (k === 'monk.reading.v1') s.reading = (rec?.v || []).length;
  }
  return s;
}

export async function getSyncStatus() {
  const units = await loadUnits();
  const dconf = conf.webdav || {};
  const snap = conf.mode === 'snapshot'
    ? await davGetSnapshot(dconf, { force: true })
    : { error: 'off' };
  lastDavCheck = { ok: !snap.error, error: snap.error || '', at: Date.now() };
  return {
    mode: 'snapshot',
    active: conf.mode === 'snapshot',
    autoSync: true,
    url: dconf.url || '',
    deviceId: conf.deviceId || '',
    lastSyncAt: conf.lastSyncAt || 0,
    local: summarizeUnits(units),
    localCity: units['monk.settings.v1']?.v?.weatherCity || '',
    remote: snap.data ? summarizeUnits(snap.data.records) : null,
    remoteSavedAt: snap.data?.savedAt || 0,
    remoteDeviceId: snap.data?.deviceId || '',
    remoteGen: snap.data?.gen || 0,
    remoteCity: snap.data ? (snap.data.records?.['monk.settings.v1']?.v?.weatherCity || '') : null,
    myGen: conf.snapGen || 0,
    error: snap.error || ''
  };
}
