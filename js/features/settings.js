// 设置抽屉：主题/引擎/待办/Dock/待机/动效开关 + 数据同步 + 数据导入导出 + 边缘交互
import { state, persist } from '../core/state.js';
import { $, $$, toast } from '../core/utils.js';
import {
  normalize, makeDefault, clearWallpaper,
  loadData, loadSyncConf, saveSyncConf, clearWebdavCreds
} from '../core/store.js';
import {
  initSync, isSyncAvailable, overwriteLocalFromRemote, overwriteRemoteFromLocal,
  takeDirectionChoice, applySyncMode,
  syncNow, getSyncStatus, testWebdav, davErrText,
  reloadSyncConf, diagnoseWebdav, undoCloudCover, hasCloudPreCover
} from '../core/sync.js';
import { renderWeather, refreshWeather, WEATHER_TTL, fxSync } from './weather.js';
import { applyWallpaper } from './wallpaper.js';
import { applyTodoMode } from './todo.js';
import { applyDockMode, renderDock } from './dock.js';
import { applySiteMode, applyLayout, renderGrid } from './sidebar.js';
import { enableDescriptionsNow, bindDescNote } from './sitedesc.js';
import { bindBookmarkImport } from './bookmarkimport.js';
// 日历订阅管理已迁到 RSS 页（js/features/calui.js），设置面板只留核心偏好
import { renderAll, HOTKEY_DEFS, normalizeHotkey, getHotkeys, displayHotkey, findHotkeyConflict, setHotkey, resetHotkey } from '../app.js';
import { checkForUpdate, judge, relTime, getCached, RELEASES_URL } from '../core/update.js';
import { startTour } from './onboarding.js';

// 壁纸模糊的常规说明；壁纸是纯色/渐变时会被换成「拖了也没用」的提示
const BLUR_HINT = '把壁纸整体揉虚一层，前景的文字和卡片会更突出；纯色、渐变壁纸本来就没什么细节，拖了也看不出差别。';

export function applyTheme() {
  const theme = state.data.settings.theme;
  const dark =
    theme === 'dark' ||
    (theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  applyAccent();
}

/* ================= 强调色 ================= */
// 用户可自选界面强调色：本质是用内联样式覆盖 :root 上的 4 个 CSS 变量。
// --accent-soft / --glow / --glow-strong 只是同一 RGB 的不同透明度，
// 明暗两套主题的透明度不同，所以跟在 applyTheme 后面一起重算。
const ACCENT_DEFAULT = '#7c6cf6';
const ACCENT_PRESETS = [
  ACCENT_DEFAULT, // 紫（默认）
  '#3d7ff2',      // 蓝
  '#2fb6c9',      // 青
  '#38a169',      // 绿
  '#d99a3d',      // 琥珀
  '#e06a3f',      // 橙
  '#d9538c',      // 玫红
  '#8a93a3'       // 石墨
];

function hexRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return [124, 108, 246];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function applyAccent() {
  const hex = state.data.settings.accent || ACCENT_DEFAULT;
  const [r, g, b] = hexRgb(hex);
  const theme = state.data.settings.theme;
  const dark =
    theme === 'dark' ||
    (theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  const root = document.documentElement;
  root.style.setProperty('--accent', hex);
  root.style.setProperty('--accent-soft', `rgba(${r}, ${g}, ${b}, ${dark ? 0.28 : 0.18})`);
  root.style.setProperty('--glow', `rgba(${r}, ${g}, ${b}, ${dark ? 0.5 : 0.34})`);
  root.style.setProperty('--glow-strong', `rgba(${r}, ${g}, ${b}, ${dark ? 0.72 : 0.5})`);
}

function setAccent(hex) {
  state.data.settings.accent = hex;
  persist();
  applyAccent();
  renderAccentUI();
}

/* 取色器「正在用」标志。
   1.5.0 真机反馈：点「自定义」后色板一闪就没了、颜色选不上。原因有两处，
   都跟「色板是浏览器原生弹窗、锚在输入框上」有关：
   ① 抽屉自动收起——色板开着，鼠标一移出抽屉，400ms 后抽屉滑走，
      锚点飞出屏幕，浏览器直接把色板关掉，正在选的颜色作废；
   ② 界面重画——同步/天气/壁纸任何一次 syncSettingsUI 都会把 picker.value
      重设一遍，值一变，原生色板同样会关。
   所以：色板开着期间既不收起抽屉、也不重置 value。change 为终点，
   另设 60s 兜底防止标志卡住。 */
let accentPicking = false;
let accentPickSafety = 0;

function markPicking(on) {
  accentPicking = on;
  clearTimeout(accentPickSafety);
  if (on) {
    accentPickSafety = setTimeout(() => {
      accentPicking = false;
    }, 60000);
  }
}

export function isColorPicking() {
  return accentPicking;
}

/* 取色器实时预览：拖动时原生色板只发 input，不发 change。
   只看效果不落盘（每动一下都写 storage 太浪费），停手 240ms 再存。 */
let accentSaveTimer = 0;
function liveAccent(hex) {
  state.data.settings.accent = hex;
  applyAccent();
  clearTimeout(accentSaveTimer);
  accentSaveTimer = setTimeout(() => {
    persist();
  }, 240);
}

function renderAccentUI() {
  const box = $('#accentSwatches');
  if (!box) return;
  const cur = (state.data.settings.accent || ACCENT_DEFAULT).toLowerCase();
  box.textContent = '';
  for (const hex of ACCENT_PRESETS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch' + (hex.toLowerCase() === cur ? ' on' : '');
    b.style.background = hex;
    b.title = hex;
    b.addEventListener('click', () => setAccent(hex));
    box.appendChild(b);
  }
  // 色板开着时改成别的值 = 直接关掉原生色板，正在选的颜色全丢
  const picker = $('#accentPicker');
  if (picker && !accentPicking) picker.value = cur;
}

export function syncSettingsUI() {
  const s = state.data.settings;
  // 壁纸模糊：只有图片 / 在线壁纸有细节可虚化，纯色和渐变拖了也看不出，直接置灰
  const blur = s.wallpaper.blur ?? 12;
  const canBlur = s.wallpaper.type === 'image' || s.wallpaper.type === 'online';

  $$('#themeSeg button').forEach((b) => b.classList.toggle('on', b.dataset.val === s.theme));
  renderAccentUI();
  $('#engineSelect').value = s.engine;
  // 引擎按钮是自绘面板的触发器，文字要跟隐藏 select 的选中项一起刷
  const engineBtn = $('#engineBtn');
  const engineOpt = $('#engineSelect').selectedOptions[0];
  if (engineBtn && engineOpt) engineBtn.textContent = engineOpt.textContent;
  // 引擎下拉已从设置里移除（主界面搜索框旁就能换），只剩自定义地址这一行按需显隐
  const ceField = $('#customEngineField');
  if (ceField) ceField.hidden = s.engine !== 'custom';
  const customEngine = $('#customEngine');
  if (customEngine) customEngine.value = s.customEngine || '';
  $('#blurRange').value = String(blur);
  $('#blurRange').disabled = !canBlur;
  $('#blurVal').textContent = `${blur}px`;
  $('#blurHint').textContent = canBlur
    ? BLUR_HINT
    : '当前是纯色 / 渐变壁纸，模糊看不出效果；换成图片或在线壁纸才生效。';
  $$('#todoSeg button').forEach((b) => b.classList.toggle('on', b.dataset.val === (s.todoMode || 'fab')));
  $$('#dockSeg button').forEach((b) => b.classList.toggle('on', b.dataset.val === (s.dockMode || 'auto')));
  $$('#siteSeg button').forEach((b) => b.classList.toggle('on', b.dataset.val === (s.siteMode || 'standard')));
  $$('#layoutSeg button').forEach((b) => b.classList.toggle('on', b.dataset.val === (s.layout || 'standard')));
  $('#edgeToggle').checked = !!s.edgeSettings;
  $('#tickerToggle').checked = s.idleTicker !== false;
  const blockedN = (s.dockBlocked || []).length;
  $('#dockUnblock').hidden = !blockedN;
  if (blockedN) $('#dockUnblock').textContent = `已屏蔽 ${blockedN} 个网站 · 恢复`;
  $('#idleSelect').value = String(s.idleMinutes || 0);
  $$('#fxSeg button').forEach((b) =>
    b.classList.toggle('on', b.dataset.val === (s.fxMode || 'always'))
  );
  // 壁纸取色器开着时不重置 value：改了值原生色板会直接关掉
  const colorInput = $('#colorWallpaper');
  if (colorInput && document.activeElement !== colorInput) {
    colorInput.value = s.wallpaper.type === 'color' ? s.wallpaper.value : '#1b2735';
  }
  if (document.activeElement !== $('#weatherCity')) {
    $('#weatherCity').value = s.weatherCity || '';
  }
  if (s.weather) {
    renderWeather(s.weather, Date.now() - (s.weather.fetchedAt || 0) >= WEATHER_TTL);
  }

  $$('.swatch').forEach((el) => {
    el.classList.toggle('on', s.wallpaper.type === 'preset' && s.wallpaper.value === el.dataset.id);
  });

  $('#btnOnline').classList.toggle('on', s.wallpaper.type === 'online');
  $$('#onlineMode button').forEach((b) => {
    b.classList.toggle('on', b.dataset.val === (s.onlineMode || 'daily'));
  });
  $('#onlineInterval').hidden = (s.onlineMode || 'daily') !== 'interval';
  $$('#onlineInterval button').forEach((b) => {
    b.classList.toggle('on', Number(b.dataset.val) === Number(s.onlineInterval || 30));
  });
  const src = s.onlineSource || 'auto';
  $$('#onlineSource button').forEach((b) => b.classList.toggle('on', b.dataset.val === src));
  const scene = s.wallpaperScene || 'nature';
  $$('#onlineScene button').forEach((b) => b.classList.toggle('on', b.dataset.val === scene));
  $('#customWallpaper').style.display = src === 'custom' ? '' : 'none';
  if (document.activeElement !== $('#customWallpaper')) {
    $('#customWallpaper').value = s.customWallpaperUrl || '';
  }
  const online = s.wallpaper.online || {};
  const prefOk =
    src === 'auto' ||
    online.source === src ||
    (src === 'bing' && ['bing', 'mirror'].includes(online.source));
  $('#onlineStatus').textContent =
    s.wallpaper.type === 'online'
      ? online.sourceName
        ? `当前来源：${online.sourceName}${prefOk ? '' : '（所选来源不可用，已回退）'}`
        : '尚未获取到图片'
      : '';

  paintSyncUI();
}

/* ================= 数据同步 ================= */
// 同步配置缓存在本模块（异步读取，bindSettings 时加载），syncSettingsUI 直接用它渲染
let syncConf = null;

function paintSyncUI() {
  if (!syncConf) return;
  $$('#syncSeg button').forEach((b) =>
    b.classList.toggle('on', b.dataset.val === syncConf.mode)
  );
  const hint = $('#syncHint');
  const pullBtn = $('#btnSyncPull');
  const pushBtn = $('#btnSyncPush');
  const undoBtn = $('#btnCloudUndo');
  const davForm = $('#webdavForm');
  const actions = $('#syncActions');
  const status = $('#syncStatus');
  const autoRow = $('#syncAutoRow');
  const autoToggle = $('#syncAutoToggle');
  const viaDav = syncConf.mode === 'webdav' || syncConf.mode === 'snapshot';
  if (pullBtn) pullBtn.hidden = syncConf.mode === 'off';
  if (pushBtn) pushBtn.hidden = syncConf.mode === 'off';
  if (autoRow) autoRow.hidden = syncConf.mode === 'off';
  if (autoToggle) autoToggle.checked = syncConf.autoSync !== false;
  if (davForm) davForm.hidden = !viaDav;
  if (actions) actions.hidden = syncConf.mode === 'off';
  // 撤销按钮是否有用，异步查一次（覆盖过才有快照）
  if (undoBtn) {
    undoBtn.hidden = syncConf.mode !== 'snapshot';
    if (syncConf.mode === 'snapshot') {
      hasCloudPreCover().then((yes) => { undoBtn.hidden = !yes; }).catch(() => { undoBtn.hidden = true; });
    }
  }
  if (status) {
    status.hidden = true;
    status.textContent = '';
  }
  const manual = syncConf.autoSync === false;
  if (syncConf.mode === 'browser') {
    const last = syncConf.lastSyncAt
      ? `上次同步：${new Date(syncConf.lastSyncAt).toLocaleString('zh-CN', {
          month: 'numeric',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit'
        })}。`
      : '';
    hint.textContent = `经浏览器账号（Edge/Chrome）同步，数据会经过微软/谷歌服务器。${last}` +
      (manual ? '当前为手动模式：只在点「立即同步」时与云端交换。' : '');
  } else if (syncConf.mode === 'snapshot') {
    hint.textContent = '本机一有改动就自动把整包数据备份到你的网盘；另一台打开时若发现新备份，会问你要不要用云端覆盖本机。' +
      (manual ? '当前为手动模式：只在点「立即同步」时与网盘交换。' : '');
  } else if (syncConf.mode === 'webdav') {
    hint.textContent = '经你自己的 WebDAV 网盘同步全量快照；打开新标签页时自动同步，也可点「立即同步」。' +
      (manual ? '当前为手动模式：只在点「立即同步」时与网盘交换。' : '');
  } else {
    hint.textContent = '数据只保存在本机，不上传任何服务器。';
  }
  // 回填只在「没在用键盘编辑」时做：否则用户正打着密码，一次状态刷新就把输入清空
  const editing = ['davUrl', 'davUser', 'davPass'].includes(document.activeElement?.id);
  if (viaDav && davForm && !editing && syncConf.webdav) {
    const d = syncConf.webdav;
    $('#davUrl').value = d.url || '';
    $('#davUser').value = d.username || '';
    $('#davPass').value = d.password || '';
  }
}

/* ---- 同步状态面板：把「云端到底有没有数据」摆到明面上 ---- */
function fmtBytes(n) {
  return n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`;
}

function fmtSide(tag, s) {
  if (!s) return `${tag}：（空）`;
  return `${tag}：${s.records} 条记录 · ${s.groups} 个分组 / ${s.sites} 个站点 · 待办 ${s.todos} · 日程 ${s.events} · 订阅源 ${s.feeds} · 约 ${fmtBytes(s.bytes)}`;
}

function formatSyncStatus(st) {
  const lines = [];
  const t = (ts) => (ts ? new Date(ts).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '从未');
  /* 本机专属数据（稍后读、日历缓存、弹窗队列）按设计不上云，数量不该混进
     「本机」那一行去和云端比，否则用户会以为云端少了一截。 */
  const localOnlyNote = st.localOnly
    ? [`（另有 ${st.localOnly} 条本机专属数据：稍后读、日历缓存等，按设计不同步）`]
    : [];
  if (st.mode === 'browser') {
    lines.push(`模式：浏览器账号同步`, `扩展 ID：${st.extId || '（预览环境）'}`, `上次同步：${t(st.lastSyncAt)}`);
    lines.push('');
    lines.push(fmtSide('本机', st.local), ...localOnlyNote);
    lines.push(fmtSide('云端', st.remote));
    lines.push('');
    if (st.error) lines.push('⚠ 云端读取失败（未登录账号？）');
    else if (!st.remote || !st.remote.records) {
      lines.push('⚠ 云端是空的：另一台设备要先在初见设置里开启同步并推送过，这里才有数据。');
      lines.push('  两台设备的扩展 ID 必须一致（都是商店安装或都是本地加载）。');
    } else if (st.remote.records !== st.local.records || st.remote.sites !== st.local.sites) {
      lines.push('ℹ 两边数量不一致：点「立即同步」做一次双向合并即可。');
    } else {
      lines.push('✓ 两边一致。');
    }
  } else if (st.mode === 'snapshot') {
    lines.push(`模式：网盘备份（整包快照）`, `服务器：${st.url}`, `上次同步：${t(st.lastSyncAt)}`);
    lines.push('');
    lines.push(fmtSide('本机', st.local), ...localOnlyNote);
    lines.push(fmtSide('云端', st.remote));
    lines.push('');
    if (st.error) lines.push(`⚠ 云端读取失败：${davErrText(st.error)}`);
    else if (!st.remote) lines.push('云端还没有备份，保存并连接后会自动推一份上去。');
    else {
      lines.push(`备份时间：${t(st.remoteSavedAt)} · 来自设备 ${st.remoteDeviceId || '?'}`);
      lines.push(`备份代际：云端 gen ${st.remoteGen || 0} · 本机已应用 gen ${st.myGen || 0}`);
      lines.push(`天气城市：本机「${st.localCity || '未设置'}」 · 云端「${st.remoteCity == null ? '无备份' : (st.remoteCity || '未设置')}」`);
      if (st.remoteDeviceId && st.remoteDeviceId !== st.deviceId) {
        lines.push('（这是另一台设备写的备份）');
      }
      if (st.offer) {
        lines.push('');
        lines.push(`ℹ 云端有更新的备份（gen ${st.offer.gen}，${t(st.offer.savedAt)}）。`);
        lines.push('  点「用云端覆盖本机」即可整包恢复；本机现状会先存一份，可撤销。');
      }
      if (st.preCover) lines.push('（本机存有一份覆盖前快照，可点「撤销上次覆盖」）');
      if (st.peer?.newer) {
        lines.push('');
        lines.push(`⚠ 云端由 v${st.peer.ver} 写入，比本机新；本机暂不上传，请先升级到最新版。`);
      }
    }
  } else if (st.mode === 'webdav') {
    lines.push(`模式：WebDAV`, `服务器：${st.url}`, `上次同步：${t(st.lastSyncAt)}`);
    lines.push('');
    lines.push(fmtSide('本机', st.local), ...localOnlyNote);
    lines.push(fmtSide('云端', st.remote));
    lines.push('');
    if (st.error) lines.push(`⚠ 云端读取失败：${davErrText(st.error)}`);
    else if (!st.remote) lines.push('云端还没有快照，保存并连接后会自动推上去。');
    else {
      lines.push(`快照时间：${t(st.remoteSavedAt)} · 来自设备 ${st.remoteDeviceId || '?'}`);
      // 分文件格式：按数据域拆成 4 个文件 + 一份代际号总表，写入互不牵连
      lines.push(st.peer?.split
        ? '云端格式：分文件（设置/收藏/待办/订阅各一份，写入只覆盖对应那份）'
        : '云端格式：旧版单快照，下次同步自动升级为分文件');
      if (st.remoteDeviceId && st.remoteDeviceId !== st.deviceId) lines.push('（云端比本机新过的部分会在同步时并进来）');
      // 版本不对称：这是「新老混用」唯一能被看见的地方
      if (st.peer?.newer) {
        lines.push('');
        lines.push(`⚠ 云端由 v${st.peer.ver} 写入，比本机新。`);
        lines.push('  本机不会上传（否则会把新版数据降级覆盖）。请先升级本机版本再同步。');
      } else if (st.peer?.legacy) {
        lines.push('');
        lines.push(`⚠ 云端快照来自旧版（${st.peer.ver ? `v${st.peer.ver}` : '1.4.0 之前，未带版本标记'}）。`);
        lines.push('  它能读到新数据，但它的全量推送会抹掉「卡片删除记录」，点过的删除可能被复活。');
        lines.push('  建议把那台设备也升到 1.4.0 以上；在那之前，尽量只在版本较新的那台删东西。');
      }
    }
  } else {
    lines.push('模式：未开启同步');
  }
  return lines.join('\n');
}

async function refreshSyncStatus() {
  const el = $('#syncStatus');
  el.hidden = false;
  el.textContent = '正在读取…';
  try {
    const st = await getSyncStatus();
    syncConf = await loadSyncConf();
    paintSyncUI();          // 会按新模式重排表单（并清空 status 文本）
    el.textContent = formatSyncStatus(st);
    el.hidden = false;
  } catch (err) {
    el.textContent = `读取失败：${err?.message || err}`;
  }
}

async function doSyncNow() {
  toast('正在同步…');
  const r = await syncNow();
  if (!r.ok) {
    toast(`同步失败：${davErrText(r.reason)}`, 5000);
    // 网盘模式下顺手把诊断摊开，省得用户再点一次
    if ((syncConf?.mode === 'webdav' || syncConf?.mode === 'snapshot') && $('#davUrl')?.value) await runDavDiag(true);
    return;
  }
  if (r.pulled) {
    state.data = await loadData();
    renderAll();
    applyTheme();
    await applyWallpaper();
  }
  syncConf = await loadSyncConf();
  paintSyncUI();
  toast(r.pulled ? '同步完成，本机已按云端更新' : '同步完成');
}

/* ---- WebDAV 配置 ---- */
// 必须在点击事件的第一层调用（用户手势）：先 contains 再 request 会因为中间 await
// 过一次异步，手势失效，Chrome 直接拒绝授权。对已授予的 origin，request 会立即返回 true。
async function requestDavOrigin(url) {
  if (typeof chrome === 'undefined' || !chrome.permissions?.request) return true; // 预览环境直接放行
  let origin;
  try {
    origin = `${new URL(url).origin}/*`;
  } catch {
    return false;
  }
  try {
    return await chrome.permissions.request({ origins: [origin] });
  } catch {
    try {
      return await chrome.permissions.contains({ origins: [origin] });
    } catch {
      return false;
    }
  }
}

async function saveWebdav() {
  const url = $('#davUrl').value.trim();
  const username = $('#davUser').value.trim();
  const password = $('#davPass').value;
  if (!/^https?:\/\//i.test(url)) {
    toast('地址要以 http(s):// 开头，且指向一个目录');
    return;
  }
  if (!(await requestDavOrigin(url))) {
    toast('没有该域名的网络权限，无法连接');
    return;
  }
  // 保留当前选的网盘模式（snapshot / webdav），别在这里把它硬切回旧版
  const davMode = syncConf?.mode === 'snapshot' ? 'snapshot' : 'webdav';
  syncConf = { ...syncConf, mode: davMode, webdav: { url, username, password } };
  await saveSyncConf(syncConf);
  // 关键：同步引擎自己也缓存了一份 conf。不刷新它，它仍用旧配置（甚至没有账号密码），
  // 于是「测试连接成功」之后紧接着的第一次同步就会失败。
  await reloadSyncConf();
  toast('正在连接并推送第一份快照…');
  const r = await syncNow();
  if (!r.ok) {
    toast(`已保存配置，但同步失败：${davErrText(r.reason)}`, 5000);
    // 失败别让用户猜，直接把诊断结果摊开
    await runDavDiag(true);
  } else {
    toast(r.pulled ? '已连接，云端数据并入了本机' : '已连接，快照已推送到网盘');
  }
  syncConf = await loadSyncConf();
  paintSyncUI();
}

async function testDav() {
  const url = $('#davUrl').value.trim();
  if (!/^https?:\/\//i.test(url)) {
    toast('地址要以 http(s):// 开头');
    return;
  }
  if (!(await requestDavOrigin(url))) {
    toast('没有该域名的网络权限');
    return;
  }
  const username = $('#davUser').value.trim();
  const password = $('#davPass').value;
  if (!username || !password) {
    toast('账号和密码都要填（坚果云：注册邮箱 + 应用密码）', 4000);
    return;
  }
  toast('正在测试连接（读写各测一次）…');
  const r = await testWebdav({ url, username, password }, syncConf?.mode);
  if (!r.ok) {
    toast(`连接失败：${davErrText(r.reason)}`, 5000);
    await runDavDiag(false);
    return;
  }
  const note = r.probeBlocked
    ? '（临时文件被网盘拒收，已改用快照路径验证可写）'
    : '';
  toast(
    r.hasSnapshot
      ? `连接成功：能读能写，云端已有本插件的快照${note}`
      : `连接成功：能读能写，云端还没有快照（保存后会推上去）${note}`,
    4500
  );
}

/* 清除本机保存的网盘凭据。
   密码是明文存在 chrome.storage.local 的——扩展里没有可信的本地密钥可用，
   「加密」只能把钥匙和锁放进同一个抽屉，是假安全。所以不假装加密，
   至少要给一个立刻擦掉的出口：共用电脑、换网盘、怀疑泄露时用。
   只清密码并切回「关闭」，URL/账号保留，重新输入密码即可恢复。 */
async function clearDavCreds() {
  const yes = window.confirm(
    '清除后本机不再保存网盘密码，同步会切回「关闭」。\n' +
      '网盘上的快照不会删除，重新填写密码即可继续同步。\n\n确定清除吗？'
  );
  if (!yes) return;
  await clearWebdavCreds();
  await reloadSyncConf();
  syncConf = await loadSyncConf();
  const pass = $('#davPass');
  if (pass) pass.value = '';
  paintSyncUI();
  toast('已清除本机保存的网盘密码');
}

/* 诊断：5 步逐条列在状态区，用户可以直接截图或复制发过来 */
async function runDavDiag(auto) {
  const el = $('#syncStatus');
  if (!el) return;
  const dconf = {
    url: $('#davUrl').value.trim(),
    username: $('#davUser').value.trim(),
    password: $('#davPass').value
  };
  el.hidden = false;
  el.textContent = '正在逐项诊断…';
  const rows = await diagnoseWebdav(dconf, syncConf?.mode);
  const head = auto ? '同步失败，自动诊断：' : '连接诊断：';
  el.textContent = [head, ...rows.map((r) => `${r.ok ? '✓' : '✗'} ${r.name}：${r.detail}`)].join('\n');
  el.hidden = false;
}

async function setSyncMode(mode) {
  if (!syncConf || mode === syncConf.mode) return;
  if (mode === 'browser' && !isSyncAvailable()) {
    toast('当前预览环境不支持浏览器同步');
    return;
  }
  // 还没填过网盘配置：先只切界面，填好「保存并连接」后再真正开同步
  const viaDav = mode === 'webdav' || mode === 'snapshot';
  if (viaDav && !syncConf.webdav) {
    syncConf = { ...syncConf, mode };
    await saveSyncConf(syncConf);
    paintSyncUI();
    toast('填好地址和账号后，点「保存并连接」');
    return;
  }
  syncConf = { ...syncConf, mode };
  await saveSyncConf(syncConf);
  const pulled = await initSync();
  /* 首次开启同步且两边都有数据：同步引擎拒绝静默 LWW（新装机的初始数据
     时间戳天然比云端新，盲合并且推上云端就是 1.5.0 真机事故），
     这里把方向交给用户。confirm 的「确定/取消」对应「本机/云端」。 */
  const choice = takeDirectionChoice();
  if (choice) {
    const useLocal = window.confirm(
      `本机已有数据，云端也有 ${choice.cloudCount} 条记录，不能自动决定谁覆盖谁。\n\n` +
        '「确定」= 用本机覆盖云端（云端数据会被替换）\n' +
        '「取消」= 用云端覆盖本机（本机数据会被替换）\n\n' +
        '以后随时可以在下方用两个「覆盖」按钮改方向。'
    );
    const res = useLocal ? await overwriteRemoteFromLocal() : await overwriteLocalFromRemote();
    if (res.ok) {
      toast(`已${useLocal ? '上传本机' : '恢复云端'} ${res.count} 项数据`);
    } else {
      toast('方向选择执行失败，可在设置里手动重试', 4500);
    }
  }
  if (pulled || choice) {
    // 远端数据更新或刚做了方向覆盖：重载并刷新界面
    state.data = await loadData();
    renderAll();
    applyTheme();
    await applyWallpaper();
  }
  syncConf = await loadSyncConf(); // initSync 可能更新了 lastSyncAt
  paintSyncUI();
  toast(
    mode === 'browser' ? '已开启浏览器账号同步'
      : mode === 'snapshot' ? '已开启网盘备份：改动会自动整包上云'
      : mode === 'webdav' ? '已开启 WebDAV 同步'
      : '已关闭同步'
  );
}

// 手动「以云端为准」：覆盖前先确认，避免误点丢数据
async function pullFromRemote() {
  const isSnap = syncConf?.mode === 'snapshot';
  const viaDav = isSnap || syncConf?.mode === 'webdav';
  const src = viaDav ? '网盘上的快照' : '云端';
  const yes = window.confirm(
    isSnap
      ? '这会用网盘上的备份整包覆盖本机。\n本机现状会先存一份，覆盖错了可以点「撤销上次覆盖」找回来。\n\n确定继续吗？'
      : `这会用${src}覆盖本机的分组、待办、订阅源等全部内容，且无法撤销。\n\n` +
        '本机比云端新的改动会一并丢失。确定继续吗？'
  );
  if (!yes) return;
  toast(viaDav ? '正在从网盘读取快照…' : '正在从云端读取…');
  const res = await overwriteLocalFromRemote();
  if (!res.ok) {
    if (res.reason === 'off') toast('请先开启同步');
    else if (res.reason === 'empty') toast(davErrText('empty'), 4500);
    else toast(`覆盖失败：${davErrText(res.reason)}`, 4500);
    return;
  }
  state.data = await loadData();
  renderAll();
  applyTheme();
  await applyWallpaper();
  syncConf = await loadSyncConf();
  paintSyncUI();
  toast(`已从${src}恢复 ${res.count} 项数据`);
}

/* 手动「以本地为准」：整包推上云端，不看时间戳。
   用途：开启同步时选了「云端归本机管」，或云端被污染/回滚后，
   用数据完好的这台机器把它顶回去（1.5.0 真机事故的恢复入口）。 */
async function pushFromLocal() {
  const viaDav = syncConf?.mode === 'webdav' || syncConf?.mode === 'snapshot';
  const yes = window.confirm(
    '这会把本机的分组、待办、订阅源等全部内容推上云端，\n' +
      '云端现有的数据会被覆盖，且无法撤销。确定继续吗？'
  );
  if (!yes) return;
  toast(viaDav ? '正在上传快照到网盘…' : '正在推送到云端…');
  const res = await overwriteRemoteFromLocal();
  if (!res.ok) {
    if (res.reason === 'off') toast('请先开启同步');
    else toast(`推送失败：${davErrText(res.reason)}`, 4500);
    return;
  }
  syncConf = await loadSyncConf();
  paintSyncUI();
  toast(`已把本机 ${res.count} 项数据推上云端`);
}

/* 撤销「云端覆盖本机」：把覆盖前的本机快照整包写回。
   注意撤销的是本机 —— 云端那份不动，免得把已经推上去的撤销再传回去。 */
async function undoCloudCoverLocal() {
  const yes = window.confirm(
    '把本机恢复到「上次从云端覆盖之前」的样子？\n云端的数据不会改动。确定继续吗？'
  );
  if (!yes) return;
  const res = await undoCloudCover();
  if (!res.ok) {
    toast(res.reason === 'empty' ? '没有可撤销的快照' : '撤销失败', 4000);
    return;
  }
  state.data = await loadData();
  state.activeGroupId = state.data.groups[0]?.id ?? null;
  renderAll();
  applyTheme();
  await applyWallpaper();
  paintSyncUI();
  toast(`已恢复覆盖前的 ${res.count} 项本机数据`);
}

/* ================= 抽屉开关 ================= */
export function openDrawer() {
  document.body.classList.add('drawer-open');
  $('#drawer').setAttribute('aria-hidden', 'false');
  // 通知各分区重画（快捷键、版本状态都靠这个事件）
  document.dispatchEvent(new CustomEvent('drawer:open'));
}

export function closeDrawer() {
  document.body.classList.remove('drawer-open');
  $('#drawer').setAttribute('aria-hidden', 'true');
  state.drawerHovered = false;
  clearTimeout(state.drawerLeaveTimer);
  state.drawerLeaveTimer = null;
}

/* ================= 数据：导入 / 导出 / 恢复默认 ================= */
function exportData() {
  const blob = new Blob([JSON.stringify(state.data, null, 2)], {
    type: 'application/json'
  });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `firstlight-backup-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 3000);
  toast('已导出备份文件');
}

async function importData(e) {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;

  try {
    state.data = normalize(JSON.parse(await file.text()));
    state.activeGroupId = state.data.groups[0].id;
    persist();
    renderAll();
    await applyWallpaper();
    toast('已导入备份（壁纸图片不包含在备份里）');
  } catch (err) {
    console.error(err);
    toast('文件解析失败');
  }
}

async function resetAll() {
  if (!confirm('恢复默认？当前分组、待办与壁纸都会被清空。')) return;
  state.data = makeDefault();
  state.activeGroupId = state.data.groups[0].id;
  await clearWallpaper();
  persist();
  renderAll();
  await applyWallpaper();
  toast('已恢复默认');
}

/* ================= 事件绑定 ================= */
export function bindSettings() {
  $('#btnSettings').addEventListener('click', openDrawer);
  $('#btnCloseDrawer').addEventListener('click', closeDrawer);

  $('#btnTheme').addEventListener('click', () => {
    const dark =
      document.documentElement.dataset.theme === 'dark';
    state.data.settings.theme = dark ? 'light' : 'dark';
    applyTheme();
    persist();
    syncSettingsUI();
  });

  $$('#themeSeg button').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.data.settings.theme = btn.dataset.val;
      applyTheme();
      persist();
      syncSettingsUI();
    });
  });

  $('#customEngine')?.addEventListener('change', (e) => {
    state.data.settings.customEngine = e.target.value.trim();
    persist();
    toast('自定义搜索已保存');
  });

  $$('#fxSeg button').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.data.settings.fxMode = btn.dataset.val;
      persist();
      syncSettingsUI();
      fxSync();
    });
  });

  $$('#todoSeg button').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.data.settings.todoMode = btn.dataset.val;
      persist();
      syncSettingsUI();
      applyTodoMode();
    });
  });

  $$('#dockSeg button').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.data.settings.dockMode = btn.dataset.val;
      persist();
      syncSettingsUI();
      applyDockMode();
      renderDock();
    });
  });

  $('#dockUnblock').addEventListener('click', () => {
    state.data.settings.dockBlocked = [];
    persist();
    syncSettingsUI();
    renderDock();
    toast('已恢复全部屏蔽的网站');
  });

  $$('#siteSeg button').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const mode = btn.dataset.val;
      if (mode === state.data.settings.siteMode) return;
      state.data.settings.siteMode = mode;
      persist();
      syncSettingsUI();
      applySiteMode();
      renderGrid();
      // 切到详情模式：这次点击本身就是用户手势，可以顺势申请权限
      if (mode === 'detail') {
        const ok = await enableDescriptionsNow();
        if (!ok) toast('没拿到网站访问权限，简介会先用标题和域名兜底');
      }
    });
  });

  $$('#layoutSeg button').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.val === state.data.settings.layout) return;
      state.data.settings.layout = btn.dataset.val;
      persist();
      syncSettingsUI();
      applyLayout();
    });
  });

  $('#edgeToggle').addEventListener('change', (e) => {
    state.data.settings.edgeSettings = e.target.checked;
    persist();
    toast(e.target.checked ? '鼠标靠右边缘可打开设置' : '已关闭边缘打开设置');
  });

  $('#tickerToggle').addEventListener('change', (e) => {
    state.data.settings.idleTicker = e.target.checked;
    persist();
    toast(e.target.checked ? '待机时显示 RSS 跑马灯' : '已关闭待机跑马灯');
  });

  loadSyncConf().then((c) => {
    syncConf = c;
    paintSyncUI();
  });
  $$('#syncSeg button').forEach((btn) => {
    btn.addEventListener('click', () => setSyncMode(btn.dataset.val));
  });
  $('#btnSyncPull')?.addEventListener('click', pullFromRemote);
  $('#btnSyncPush')?.addEventListener('click', pushFromLocal);
  $('#btnCloudUndo')?.addEventListener('click', undoCloudCoverLocal);
  $('#syncAutoToggle')?.addEventListener('change', async (e) => {
    syncConf = { ...syncConf, autoSync: e.target.checked };
    await saveSyncConf(syncConf);
    await applySyncMode(); // 按新模式重挂监听、清残留定时器
    paintSyncUI();
    toast(e.target.checked ? '已开启自动同步' : '已切换为手动同步：只在点「立即同步」时与云端交换', 4500);
  });
  $('#btnDavClear')?.addEventListener('click', clearDavCreds);
  $('#btnSyncNow')?.addEventListener('click', doSyncNow);
  $('#btnSyncStatus')?.addEventListener('click', refreshSyncStatus);
  $('#btnDavSave')?.addEventListener('click', saveWebdav);
  $('#btnDavTest')?.addEventListener('click', testDav);
  $('#btnDavDiag')?.addEventListener('click', () => runDavDiag(false));

  $('#btnExport').addEventListener('click', exportData);
  $('#btnImport').addEventListener('click', () => $('#fileImport').click());
  $('#fileImport').addEventListener('change', importData);
  $('#btnReset').addEventListener('click', resetAll);

  $$('[data-close]').forEach((btn) => {
    btn.addEventListener('click', () => btn.closest('dialog').close());
  });

  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (state.data.settings.theme === 'auto') applyTheme();
  });

  // 强调色：预设色块在 renderAccentUI 里逐个挂事件；这里只挂自定义取色器。
  // input = 拖动中实时预览（不落盘），change = 定稿落盘。
  // 1.5.0 起两者都挂：只靠 change 的话，原生色板被意外关掉（抽屉滑走/重绘）
  // 时 change 永不触发，用户看到的就是「颜色选不上」。
  const accentPicker = $('#accentPicker');
  accentPicker.addEventListener('pointerdown', () => markPicking(true));
  accentPicker.addEventListener('focus', () => markPicking(true));
  accentPicker.addEventListener('blur', () => {
    // 有的平台色板一打开输入框就失焦，所以延迟确认，别把标志清早了
    setTimeout(() => {
      if (document.activeElement !== accentPicker) markPicking(false);
    }, 1200);
  });
  accentPicker.addEventListener('input', (e) => liveAccent(e.target.value));
  accentPicker.addEventListener('change', (e) => {
    clearTimeout(accentSaveTimer);
    markPicking(false);
    setAccent(e.target.value);
    // 选完主动失焦：否则输入框一直是 activeElement，抽屉会被一直钉住不收起
    accentPicker.blur();
  });

  bindDescNote();
  bindBookmarkImport();
  renderHotkeys();
  bindHotkeys();
}

/* ================= 快捷键录制 ================= */

let recordingActionId = null; // 当前处于录制状态的动作 id

function renderHotkeys() {
  const list = $('#hotkeyList');
  if (!list) return;
  list.textContent = '';
  for (const def of HOTKEY_DEFS) {
    const row = document.createElement('div');
    row.className = 'hotkey-row';

    const label = document.createElement('span');
    label.className = 'hotkey-label';
    label.textContent = def.label;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'hotkey-btn';
    const keys = getHotkeys(def.id);
    btn.textContent = keys.length ? keys.map(displayHotkey).join(' 或 ') : '（未绑定）';
    btn.dataset.actionId = def.id;
    btn.dataset.defaultKeys = def.default.join(',');

    btn.addEventListener('click', () => startRecording(def.id, btn));

    row.append(label, btn);
    list.append(row);
  }
}

function startRecording(actionId, btn) {
  // 如果已经在录制另一个，先取消
  if (recordingActionId && recordingActionId !== actionId) {
    // 恢复之前那个按钮显示
    const oldBtn = $(`#hotkeyList .hotkey-btn[data-action-id="${recordingActionId}"]`);
    if (oldBtn) {
      const def = HOTKEY_DEFS.find((d) => d.id === recordingActionId);
      const keys = getHotkeys(recordingActionId);
      oldBtn.textContent = keys.length ? keys.map(displayHotkey).join(' 或 ') : '（未绑定）';
    }
  }
  recordingActionId = actionId;
  btn.textContent = '请按下新快捷键…';
  btn.classList.add('recording');
  // capture 阶段监听，避免被页面其他 keydown 拦截
  document.addEventListener('keydown', onRecordKey, { capture: true, once: true });
}

function onRecordKey(e) {
  if (!recordingActionId) return;

  // Esc 取消录制
  if (e.key === 'Escape') {
    e.preventDefault(); e.stopPropagation();
    const btn = $(`#hotkeyList .hotkey-btn[data-action-id="${recordingActionId}"]`);
    if (btn) {
      const keys = getHotkeys(recordingActionId);
      btn.textContent = keys.length ? keys.map(displayHotkey).join(' 或 ') : '（未绑定）';
      btn.classList.remove('recording');
    }
    recordingActionId = null;
    return;
  }

  // Backspace / Delete → 清除（禁用）
  if (e.key === 'Backspace' || e.key === 'Delete') {
    e.preventDefault(); e.stopPropagation();
    setHotkey(recordingActionId, null);
    persist();
    const btn = $(`#hotkeyList .hotkey-btn[data-action-id="${recordingActionId}"]`);
    if (btn) { btn.textContent = '（未绑定）'; btn.classList.remove('recording'); }
    toast('已清除快捷键');
    recordingActionId = null;
    return;
  }

  const keyStr = normalizeHotkey(e);
  if (!keyStr) {
    // 单独修饰键，重新等下一个按键
    document.addEventListener('keydown', onRecordKey, { capture: true, once: true });
    return;
  }

  e.preventDefault(); e.stopPropagation();

  // 冲突检测
  const conflict = findHotkeyConflict(recordingActionId, keyStr);
  if (conflict) {
    const confDef = HOTKEY_DEFS.find((d) => d.id === conflict);
    toast(`冲突：该快捷键已用于「${confDef?.label || conflict}」`);
    const btn = $(`#hotkeyList .hotkey-btn[data-action-id="${recordingActionId}"]`);
    if (btn) {
      const keys = getHotkeys(recordingActionId);
      btn.textContent = keys.length ? keys.map(displayHotkey).join(' 或 ') : '（未绑定）';
      btn.classList.remove('recording');
    }
    recordingActionId = null;
    return;
  }

  // 保存
  setHotkey(recordingActionId, keyStr);
  persist();
  const btn = $(`#hotkeyList .hotkey-btn[data-action-id="${recordingActionId}"]`);
  if (btn) { btn.textContent = displayHotkey(keyStr); btn.classList.remove('recording'); }
  toast(`已设置为 ${keyStr}`);
  recordingActionId = null;
}

function bindHotkeys() {
  // 抽屉打开时重新渲染（可能数据有变化）
  document.addEventListener('drawer:open', renderHotkeys);
}

/* ================= 使用说明弹窗 ================= */

export function renderHelpDialog(version) {
  const helpVer = $('#helpVer');
  if (helpVer) helpVer.textContent = `v${version}`;

  const helpBody = $('#hotkeysHelp');
  if (!helpBody) return;
  helpBody.textContent = '';
  for (const def of HOTKEY_DEFS) {
    const keys = getHotkeys(def.id);
    const row = document.createElement('div');
    row.className = 'hk-help-row';
    row.innerHTML = `<span class="hk-help-label">${def.label}</span><span class="hk-help-keys">${keys.length ? keys.map(displayHotkey).join(' / ') : '（未绑定）'}</span>`;
    helpBody.append(row);
  }
}

export function openHelpDialog(version) {
  renderHelpDialog(version);
  const dlg = $('#helpDialog');
  if (dlg) dlg.showModal();
}

export function bindHelpDialog(version) {
  $('#btnHelp')?.addEventListener('click', () => openHelpDialog(version));
  // 从说明里可以直接重看一遍动画引导（老用户想复习，或者第一次跳过了）
  $('#btnHelpTour')?.addEventListener('click', () => {
    $('#helpDialog')?.close();
    setTimeout(() => startTour(version), 120);
  });
  $('#btnHelpClose')?.addEventListener('click', () => {
    const dlg = $('#helpDialog');
    dlg?.close();
    // 用户手动关掉说明后，不再自动弹出
    if (state.data.settings.showOnboarding) {
      state.data.settings.showOnboarding = false;
      persist();
    }
  });
  // dialog 点击遮罩关闭：检测点击事件 target 是否是 dialog 本身
  document.addEventListener('click', (e) => {
    if (e.target.id === 'helpDialog') {
      e.target.close();
      if (state.data.settings.showOnboarding) {
        state.data.settings.showOnboarding = false;
        persist();
      }
    }
  });
}

/* ================= 关于 / 版本更新 ================= */

// 最近一次检测结果（相对本机版本翻译过）。null = 还没查过
let updateInfo = null;

function paintAbout(version) {
  const verEl = $('#aboutVer');
  if (verEl) verEl.textContent = `v${version}`;

  // 有新版本时齿轮上点一个小红点：不弹窗、不打断，但看得见
  const gear = $('#btnSettings');
  if (gear) gear.classList.toggle('has-update', updateInfo?.status === 'new');

  const line = $('#aboutUpdate');
  if (!line) return;
  line.textContent = '';
  line.classList.toggle('is-new', updateInfo?.status === 'new');

  if (!updateInfo) {
    line.textContent = '数据只存本机 · 开源在 GitHub';
    return;
  }
  const { status, latest, url, checkedAt } = updateInfo;
  if (status === 'new') {
    const a = document.createElement('a');
    a.href = url || RELEASES_URL;
    a.target = '_blank';
    a.rel = 'noopener';
    a.className = 'update-link';
    a.textContent = `有新版本 v${latest}，去下载 →`;
    line.append(a);
    return;
  }
  if (status === 'ahead') {
    // 开发版比线上发布的新，这是正常状态，别吓人
    line.textContent = `线上最新 v${latest}，本机是更新的开发版`;
    return;
  }
  if (status === 'current') {
    line.textContent = `已是最新${checkedAt ? ` · 检查于 ${relTime(checkedAt)}` : ''}`;
    return;
  }
  line.textContent = '暂时连不上 GitHub，稍后再试';
}

async function runUpdateCheck(version, { force = false } = {}) {
  const btn = $('#btnCheckUpdate');
  if (btn) { btn.disabled = true; btn.textContent = '检查中…'; }
  let r;
  try {
    r = await checkForUpdate({ force });
  } catch (err) {
    r = { ok: false, error: String(err?.message || 'network') };
  }
  updateInfo = judge(version, r);
  paintAbout(version);
  if (btn) { btn.disabled = false; btn.textContent = '检查更新'; }
  return { ...updateInfo, ok: !!r.ok };
}

export function checkUpdateOnStart(version) {
  // 先把缓存结果画上去（上次查过就不该显示「正在检查」），再由 TTL 决定要不要发请求
  getCached()
    .then((c) => {
      if (c?.latest) {
        updateInfo = judge(version, { ...c, ok: true });
        paintAbout(version);
      }
    })
    .catch(() => {});
  runUpdateCheck(version).catch(() => {});
}

export function bindAbout(version) {
  paintAbout(version);
  $('#btnCheckUpdate')?.addEventListener('click', async () => {
    if ($('#btnCheckUpdate')?.disabled) return;
    const r = await runUpdateCheck(version, { force: true });
    if (!r.ok) toast('检查失败：暂时连不上 GitHub', 3000);
    else if (r.status === 'new') toast(`有新版本 v${r.latest}，升级前建议先导出备份`);
    else if (r.status === 'ahead') toast('本机版本比线上发布的更新（开发版）', 3000);
    else toast('已是最新版本');
  });
  // 抽屉首次渲染可能晚于启动检查，打开时补画一次
  document.addEventListener('drawer:open', () => paintAbout(version));
}

/* ================= 抽屉自动收起 ================= */
const DRAWER_LEAVE_DELAY = 400;

export function bindDrawerAutoClose() {
  const drawer = $('#drawer');

  document.addEventListener('mousemove', (e) => {
    if (!document.body.classList.contains('drawer-open')) return;

    const rect = drawer.getBoundingClientRect();
    const inside =
      e.clientX >= rect.left &&
      e.clientX <= rect.right &&
      e.clientY >= rect.top &&
      e.clientY <= rect.bottom;

    if (inside) {
      state.drawerHovered = true;
      clearTimeout(state.drawerLeaveTimer);
      state.drawerLeaveTimer = null;
      return;
    }

    // 只有真正进入过抽屉才自动收起，避免从工具栏按钮打开后立刻关闭
    if (!state.drawerHovered) return;
    if (document.querySelector('dialog[open]')) return;
    const active = document.activeElement;
    if (active && drawer.contains(active)) {
      // 下拉、取色器都是「挂着原生弹层」的控件，抽屉一滑走弹层就没了
      if (active.tagName === 'SELECT') return;
      if (active.tagName === 'INPUT' && active.type === 'color') return;
    }
    // 取色器在用的整段时间都钉住抽屉（有的平台色板打开时输入框会失焦）
    if (isColorPicking()) return;
    if (state.drawerLeaveTimer) return;

    state.drawerLeaveTimer = setTimeout(() => {
      state.drawerLeaveTimer = null;
      if (document.body.classList.contains('drawer-open')) closeDrawer();
    }, DRAWER_LEAVE_DELAY);
  });
}

/* ================= 右边缘打开设置 ================= */
const EDGE_ZONE = 10;
const EDGE_DELAY = 200;

export function bindEdgeSettings() {
  document.addEventListener('mousemove', (e) => {
    const skipped =
      !state.data.settings.edgeSettings || state.idleActive || Date.now() - state.lastWakeAt < 600;
    if (skipped || window.innerWidth - e.clientX > EDGE_ZONE) {
      clearTimeout(state.edgeTimer);
      state.edgeTimer = null;
      return;
    }
    if (state.edgeTimer || document.body.classList.contains('drawer-open')) return;
    state.edgeTimer = setTimeout(() => {
      state.edgeTimer = null;
      openDrawer();
    }, EDGE_DELAY);
  });
}

