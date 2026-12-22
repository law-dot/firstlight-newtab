// 同步引擎（1.5.5 起）：U 盘式手动网盘备份。
//
// 设计取舍（用户拍板）：
//   - 没有自动同步。只有用户点「保存到网盘」「从网盘恢复」时才读写网盘，
//     其余时间插件完全不碰网络——就像 U 盘：不插、不读写。
//   - 没有版本号、时间戳判新旧、机器标识、方向判断、冲突提示。
//     方向由用户自己定（刚在哪台改过，就往哪边搬），机器不用猜。
//   - 网盘上只有一个 fl-snapshot.json：存整包 records。保存 = 整包覆盖云端；
//     恢复 = 整包覆盖本机。不做任何合并、不逐条比对。
//   - 凭据（地址/账号/应用密码）只存本机、明文，一键可清；不进快照、不上云。
//
// 云端文件：{ app, kind:'snapshot', ver:3, savedAt, appVer, records }
// ver 3（1.6.0）= 数据整段化；ver 2 的老快照仍可恢复，apply 后自动迁移分片。
// savedAt 只用于面板显示「这份备份什么时候存的」，不参与任何判断。
import {
  externalLocalKeys,
  loadData,
  loadUnits,
  saveUnit,
  removeUnits,
  loadSyncConf,
  saveSyncConf
} from './store.js';
import {
  SNAPSHOT, isSnapshotKey, sectionKey,
  GROUP_INDEX_KEY, GROUP_PREFIX, GROUP_SUFFIX, SITE_TOMBS_KEY
} from './schema.js';

const SNAP_FILE = SNAPSHOT.file;
const encoder = new TextEncoder();

let conf = { mode: 'off' };
let remoteListener = null;
export let lastDavCheck = null;

function appVersion() {
  try {
    if (globalThis.__FIRSTLIGHT_VERSION__) return String(globalThis.__FIRSTLIGHT_VERSION__);
    return (chrome.runtime?.getManifest?.().version) || '';
  } catch {
    return '';
  }
}

export function onSyncRemote(fn) { remoteListener = fn; }
export async function reloadSyncConf() { conf = await loadSyncConf(); return conf; }
export function isSyncAvailable() { return false; }
export function isManual() { return true; }

/* ---------- 生命周期：只加载配置 + 挂本机多窗口监听，不碰网盘 ---------- */
export async function initSync() {
  conf = await loadSyncConf();
  unwatchLocal();
  watchLocal();
  return false; // 不再启动时拉取
}

export async function applySyncMode() {
  conf = await loadSyncConf();
  unwatchLocal();
  watchLocal();
}

/* 本机另一个窗口改了数据：重渲染一次。多窗口一致性，与网盘无关。 */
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
  !!j && j.app === SNAPSHOT.app && j.kind === SNAPSHOT.kind &&
  typeof j.records === 'object' && Number.isFinite(j.savedAt);

/* ---------- 旧格式备份（只读迁移源，1.5.5 前的用户留在网盘上的文件） ----------
   1.5.1 把云端拆成四个分文件（fl-settings/sites/todos/feeds.json），
   1.5.0 及更早在 firstlight-sync.json 里放整包。1.5.5 起只读写 fl-snapshot.json，
   于是老用户升级后点「从网盘恢复」会读不到自己以前的备份。兼容仅发生在
   「新快照不存在」时；读到旧格式后转写成新快照，旧文件原样留着当存档。 */
const LEGACY_SPLIT_FILES = [
  { id: 'settings', file: 'fl-settings.json' },
  { id: 'sites', file: 'fl-sites.json' },
  { id: 'todos', file: 'fl-todos.json' },
  { id: 'feeds', file: 'fl-feeds.json' }
];
const LEGACY_SINGLE_FILE = 'firstlight-sync.json';

// 旧格式当年覆盖的数据域：设置 / 分组分片 / 墓碑 / 待办 / 订阅 / 日程 / 统计。
// 稍后读、日历订阅内容、壁纸缓存这些旧格式从没存过，迁移时不能当成「云端已删」。
// 1.6.9 适配：分组键仍是老的分片形式（groupidx + group.<id>），
// 由 store.js 的 migrateShardsToGroups() 在 loadData 时合并成整段。
const LEGACY_SCOPES = [
  sectionKey('settings'), sectionKey('dock'), sectionKey('stats'),
  GROUP_INDEX_KEY, SITE_TOMBS_KEY,
  sectionKey('todos'),
  sectionKey('feeds'), sectionKey('events')
];
const isLegacyScoped = (key) =>
  LEGACY_SCOPES.includes(key) ||
  (String(key).startsWith(GROUP_PREFIX) && String(key).endsWith(GROUP_SUFFIX));

const isLegacySingle = (j) => !!j && j.app === SNAPSHOT.app && typeof j.records === 'object';
const isLegacySection = (sec) => (j) =>
  !!j && j.app === SNAPSHOT.app && j.section === sec.id && typeof j.records === 'object';

// 返回 { data: { kind:'split'|'single', files, records, savedAt } } / { data: null } / { error }
async function davGetLegacy(dconf) {
  const records = {};
  let files = 0;
  for (const sec of LEGACY_SPLIT_FILES) {
    const r = await davGetJson(dconf, sec.file, isLegacySection(sec), { force: true });
    if (r.error) return { error: r.error };
    if (r.data) {
      files += 1;
      Object.assign(records, r.data.records || {});
    }
  }
  if (files) return { data: { kind: 'split', files, records, savedAt: 0 } };

  const single = await davGetJson(dconf, LEGACY_SINGLE_FILE, isLegacySingle, { force: true });
  if (single.error) return { error: single.error };
  if (!single.data) return { data: null };
  return {
    data: {
      kind: 'single', files: 1,
      records: single.data.records || {},
      savedAt: Number(single.data.savedAt) || 0
    }
  };
}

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

/* ---------- 整包快照：保存 / 恢复 ---------- */
const davGetSnapshot = (dconf, opt = {}) => davGetJson(dconf, SNAP_FILE, isSnapshotFile, opt);

async function snapshotRecords() {
  const units = await loadUnits();
  const out = {};
  // 全部数据段一视同仁：稍后读、日历缓存、天气缓存都进快照。
  // 边界由 schema.isSnapshotKey 一处定义（凭据 / 队列 / 缓存键永远不进）。
  for (const [k, rec] of Object.entries(units)) {
    if (rec?.v != null && isSnapshotKey(k)) out[k] = rec;
  }
  return out;
}

async function applySnapshot(snap, opt = {}) {
  const records = snap.records || {};
  // 「云端没有就删本机」的作用域：新快照覆盖全部数据段（保持原语义）；
  // 旧格式迁移只覆盖旧格式当年真正有的段，别把本机稍后读当成云端已删。
  const scoped = opt.scoped || (() => true);
  const before = await loadUnits();
  await removeUnits(Object.keys(before).filter((k) => scoped(k) && !(k in records)));
  let count = 0;
  for (const [k, rec] of Object.entries(records)) {
    if (rec?.v == null) continue;
    await saveUnit(k, rec);
    count += 1;
  }
  conf.lastSyncAt = Date.now();
  await saveSyncConf(conf);
  if (remoteListener) remoteListener();
  // 让 UI 能说清楚「这份备份里到底有没有分组」：老备份受 8KB 限制，
  // 分组段常常没存上去，恢复后城市回来了但分组回落默认，用户会以为同步坏了。
  // 兼容两种格式：ver3 整段 monk.groups.v1、ver2 分片 monk.groupidx.v1 + group.<id>。
  const groupsRec = records[sectionKey('groups')];
  const idxRec = records[GROUP_INDEX_KEY];
  const flatCount = Array.isArray(groupsRec?.v) ? groupsRec.v.length : 0;
  const shardCount = Array.isArray(idxRec?.v) ? idxRec.v.length : 0;
  const groupsInSnap = Math.max(flatCount, shardCount);
  return { ok: true, count, hasGroups: groupsInSnap > 0, groupsInSnap };
}

/* 保存到网盘：整包上传，覆盖云端那份。不读、不比对、不判新旧。 */
export async function backupToCloud() {
  resetDavCooldown();
  if (conf.mode !== 'snapshot') return { ok: false, reason: 'off' };
  const dconf = conf.webdav || {};
  const records = await snapshotRecords();
  const savedAt = Date.now();
  const put = await davPut(dconf, {
    app: SNAPSHOT.app, kind: SNAPSHOT.kind, ver: SNAPSHOT.ver,
    savedAt, appVer: appVersion(), records
  });
  if (put.error) return { ok: false, reason: put.error };
  conf.lastSyncAt = savedAt;
  await saveSyncConf(conf);
  return { ok: true, count: Object.keys(records).length, savedAt };
}

/* 从网盘恢复：新快照整包覆盖本机。不判新旧、不弹窗（确认在 UI 层做）。
   新快照不存在时退回读旧格式（1.5.1 四文件 / 1.5.0 单快照），恢复后转写成新快照。 */
export async function restoreFromCloud() {
  resetDavCooldown();
  if (conf.mode !== 'snapshot') return { ok: false, reason: 'off' };
  const dconf = conf.webdav || {};
  const snap = await davGetSnapshot(dconf, { force: true });
  if (snap.error) return { ok: false, reason: snap.error };
  if (snap.data) return applySnapshot(snap.data);

  const legacy = await davGetLegacy(dconf);
  if (legacy.error) return { ok: false, reason: legacy.error };
  if (!legacy.data) return { ok: false, reason: 'empty' };

  // 1.6.9 适配：旧记录的分组是 groupidx + group.<id> 分片，isSnapshotKey 已不认它们。
  // 用旧格式专用口径收下这些键，落盘后 loadData 会把分片合并成 monk.groups.v1 整段。
  const records = {};
  for (const [k, rec] of Object.entries(legacy.data.records || {})) {
    if (rec?.v != null && isLegacyScoped(k)) records[k] = rec;
  }
  if (!Object.keys(records).length) return { ok: false, reason: 'empty' };

  const res = await applySnapshot(
    { records, savedAt: legacy.data.savedAt || Date.now() },
    { scoped: isLegacyScoped }
  );
  if (!res.ok) return res;

  // 转写新快照：先让 loadData 把分片合并成整段，再按 ver3 整段口径写回。
  // 旧文件原样留着当存档，下次恢复直接读 fl-snapshot.json。
  await loadData();
  const migratedRecords = await snapshotRecords();
  const savedAt = Date.now();
  const put = await davPut(dconf, {
    app: SNAPSHOT.app, kind: SNAPSHOT.kind, ver: SNAPSHOT.ver,
    savedAt, appVer: appVersion(), records: migratedRecords
  });
  if (!put.error) {
    conf.lastSyncAt = savedAt;
    await saveSyncConf(conf);
  }
  return {
    ...res,
    migrated: legacy.data.kind,
    legacyFiles: legacy.data.files,
    converted: !put.error
  };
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
  if (!s.data) {
    // 云端没有新快照时看一眼旧格式，别让老用户以为「备份没了」
    const legacy = await davGetLegacy(dconf);
    if (legacy.error) {
      return { ok: true, canRead: true, canWrite: true, hasSnapshot: false, hasLegacy: false, legacyError: legacy.error };
    }
    if (legacy.data) {
      return {
        ok: true, canRead: true, canWrite: true,
        hasSnapshot: false, hasLegacy: true,
        legacyKind: legacy.data.kind, legacyFiles: legacy.data.files
      };
    }
  }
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
    authcool: '上次认证失败，已暂停 10 分钟；改好账号密码后再点一次',
    redirect: '这个地址被重定向了（多半漏了 /dav，或指向了网页版首页）',
    html: '这个地址返回的是网页，不是 WebDAV 目录（检查地址结尾）',
    format: '服务器上的文件不是本插件的快照（可能是别的文件同名）',
    network: '连不上服务器（检查地址、网络或防火墙）',
    timeout: '连接超时',
    off: '备份未开启',
    empty: '云端还没有备份（先点「保存到网盘」把本机数据存一份上去）',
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
    ? `快照 OK · ${Object.keys(s.data.records || {}).length} 条记录 · ${new Date(s.data.savedAt || 0).toLocaleString()}`
    : '404 · 云端还没有备份（首次保存正常）');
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
    // 1.6.0：groups 整段一条，分组数 = 数组长度，站点数累加各组
    if (k === sectionKey('groups')) {
      const gs = Array.isArray(rec?.v) ? rec.v : [];
      s.groups = gs.length;
      for (const g of gs) s.sites += (g?.sites || []).length;
    } else if (k === sectionKey('todos')) s.todos = (rec?.v || []).length;
    else if (k === sectionKey('events')) s.events = (rec?.v || []).length;
    else if (k === sectionKey('feeds')) s.feeds = (rec?.v || []).length;
    else if (k === sectionKey('reading')) s.reading = (rec?.v || []).length;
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
    url: dconf.url || '',
    lastSyncAt: conf.lastSyncAt || 0,
    local: summarizeUnits(units),
    localCity: units[sectionKey('settings')]?.v?.weatherCity || '',
    remote: snap.data ? summarizeUnits(snap.data.records) : null,
    remoteSavedAt: snap.data?.savedAt || 0,
    remoteCity: snap.data ? (snap.data.records?.[sectionKey('settings')]?.v?.weatherCity || '') : null,
    error: snap.error || ''
  };
}
