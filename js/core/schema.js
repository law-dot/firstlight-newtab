// 初见 · 数据字典（DATA.md 的可执行版本）
//
// 这里是「数据长什么样」的唯一定义处：
//   - 存储键、哪些进网盘快照；
//   - settings 段每个字段的含义 / 默认值 / 合法取值 / UI 控件；
//   - 其它数据段的条目字段、本机专属键。
//
// 下游只从这里派生，不再各写一份：
//   store.js    → makeDefault() / normalize(raw) 里的 settings 部分
//   sync.js     → 快照文件名、版本、进快照的键
//   settings.js → 设置面板的简单控件回填
//   tests/schema.mjs → 校验字典自身完整、UI 控件确实存在
//
// 新增一个设置项：只在本文件加一行 SETTINGS_FIELDS；默认值、校验、回填一起生效。

/* ================= 快照协议 ================= */
export const SNAPSHOT = Object.freeze({
  app: 'firstlight',
  kind: 'snapshot',
  file: 'fl-snapshot.json',
  // 1.6.0：数据整段化，快照里 groups 由「索引+N 分片」变成一条 monk.groups.v1。
  // 恢复仍兼容 ver 2 的老快照（含分片）——apply 后 loadData 会自动迁移成整段。
  ver: 3
});

/* ================= 存储键 ================= */
/* 1.6.0 起：放弃 storage.sync 后不再有单条 8KB 限额，数据整段存储。
   9 段数据各存一条记录、全部进快照；groups 也不例外——整段一个数组，
   不再按 id 分片、不再需要索引、不再需要墓碑。整包备份/恢复模型下，
   删除传播靠「云端没有的键整包删掉」，墓碑机制没有存在意义。

   老版本（≤1.5.7）的 groupidx/group.<id>/sitetombs 仅用于一次性迁移：
   读出来合并成整段后删除，见 store.js 的 migrateShardsToGroups()。 */
export const DATA_SECTIONS = Object.freeze([
  { name: 'settings', key: 'monk.settings.v1', shape: 'record', simple: true, snapshot: true, label: '设置 / 开关 / 运行缓存' },
  { name: 'groups', key: 'monk.groups.v1', shape: 'record', simple: true, snapshot: true, label: '收藏标签页（分组 + 站点）' },
  { name: 'todos', key: 'monk.todos.v1', shape: 'record', simple: true, snapshot: true, label: '待办' },
  { name: 'dock', key: 'monk.dock.v1', shape: 'record', simple: true, snapshot: true, label: '手动 Dock' },
  { name: 'events', key: 'monk.events.v1', shape: 'record', simple: true, snapshot: true, label: '日历日程' },
  { name: 'feeds', key: 'monk.feeds.v1', shape: 'record', simple: true, snapshot: true, label: '订阅源配置' },
  { name: 'calfeeds', key: 'monk.calfeeds.v1', shape: 'record', simple: true, snapshot: true, label: '订阅内容缓存' },
  { name: 'reading', key: 'monk.reading.v1', shape: 'record', simple: true, snapshot: true, label: '稍后读' },
  { name: 'stats', key: 'monk.stats.v1', shape: 'record', simple: true, snapshot: true, label: '站点点击统计' }
]);

// 迁移专用键：老版本的分组分片 / 墓碑，读一次合并后删除，不再产生。
export const GROUP_INDEX_KEY = 'monk.groupidx.v1';
export const GROUP_PREFIX = 'monk.group.';
export const GROUP_SUFFIX = '.v1';
export const SITE_TOMBS_KEY = 'monk.sitetombs.v1';
export const LEGACY_DATA_KEY = 'monk.data.v1';
export const MIGRATE_BACKUP_KEY = 'monk.migrate.backup.v1';

export const SIMPLE_SECTIONS = Object.freeze(DATA_SECTIONS.filter((s) => s.simple).map((s) => s.name));
export const SECTIONS = SIMPLE_SECTIONS;

const SECTION_BY_NAME = new Map(DATA_SECTIONS.map((s) => [s.name, s]));
export function sectionKey(name) {
  return SECTION_BY_NAME.get(name)?.key || `monk.${name}.v1`;
}
export const groupKey = (id) => `${GROUP_PREFIX}${id}${GROUP_SUFFIX}`;
export const idFromGroupKey = (key) => String(key).slice(GROUP_PREFIX.length).replace(/\.v1$/, '');

const SNAPSHOT_KEY_SET = new Set(DATA_SECTIONS.filter((s) => s.snapshot).map((s) => s.key));
// 判断一条 storage 记录进不进快照的唯一口径：9 段整段键，其余（本机键 / 迁移残留）一律不进。
export function isSnapshotKey(key) {
  return SNAPSHOT_KEY_SET.has(key);
}
export const isEngineKey = isSnapshotKey;

// 本机专属：鸡生蛋（没凭据就不知道去哪读备份）、瞬态接力、可重抓缓存、遗留键。
export const LOCAL_KEYS = Object.freeze([
  { key: 'monk.syncconf.v1', label: '网盘地址 / 账号 / 应用密码 / 模式', reason: '新机器得先知道去哪读备份；密码明文留本机' },
  { key: 'monk.popupconf.v1', label: '弹窗上次选的分组', reason: '各机器的分组布局本来就不同' },
  { key: 'monk.lastgroup.v1', label: '新标签页上次选中的分组', reason: '本机使用习惯，各设备独立；不进网盘快照' },
  { key: 'monk.pendingadds.v1', label: '弹窗收藏的瞬态队列', reason: 'popup → newtab 接力，读完即删' },
  { key: 'monk.pendingreads.v1', label: '弹窗稍后读的瞬态队列', reason: '同上' },
  { key: 'monk.feedcache.v1', label: 'RSS 条目缓存', reason: '各机自己重抓即可' },
  { key: 'monk.iconhd.v1', label: '高清图标解析缓存（origin → 可用 URL）', reason: '各机自己探测即可；命中一次就不再请求，不进快照' },
  { key: 'monk.cloudpre.v1', label: '覆盖前快照（撤销票据）', reason: '1.5.5 撤销功能已删，残留键' },
  { key: MIGRATE_BACKUP_KEY, label: '旧版迁移备份', reason: '一次性人工回捞用' },
  { key: LEGACY_DATA_KEY, label: '1.4.1 前的单 blob', reason: '迁完即删，残留无害' },
  { key: GROUP_INDEX_KEY, label: '老版分组索引', reason: '1.6.0 整段化后迁完即删' },
  { key: SITE_TOMBS_KEY, label: '老版删除墓碑', reason: '整包备份下删除靠整包替换，墓碑迁完即删' }
]);

/* ================= settings 段字段字典 =================
   category: input（用户填的值） / toggle（开关与枚举） / state（内部状态） / cache（运行时抓回的数据）
   type: enum / number / bool / text / url / object / array / any
   ui: { id, control } control = value / checked / segment；没有 ui 表示没有直接控件
*/
export const SETTINGS_FIELDS = Object.freeze([
  // —— 用户填写项 ——
  { path: 'engine', label: '默认搜索引擎', category: 'input', type: 'enum', default: 'baidu', values: ['bing', 'baidu', 'google', 'sogou', 'custom'], ui: { id: '#engineSelect', control: 'value' } },
  { path: 'customEngine', label: '自定义搜索地址', category: 'input', type: 'text', default: '', ui: { id: '#customEngine', control: 'value' } },
  { path: 'customWallpaperUrl', label: '自选壁纸网站 / 图片地址', category: 'input', type: 'text', default: '', ui: { id: '#customWallpaper', control: 'value' } },
  { path: 'weatherCity', label: '天气城市（留空 = 不取天气）', category: 'input', type: 'text', default: '', ui: { id: '#weatherCity', control: 'value' } },
  { path: 'weatherSource', label: '天气接口源', category: 'input', type: 'enum', default: 'open-meteo', values: ['open-meteo', 'wttr', 'custom'], ui: { id: '#weatherSource', control: 'value' } },
  { path: 'customWeatherUrl', label: '自定义天气接口（{city} 占位）', category: 'input', type: 'text', default: '', ui: { id: '#customWeatherUrl', control: 'value' } },
  { path: 'idleMinutes', label: '待机触发时长', category: 'input', type: 'enum', default: 10, values: [-1, 0, 0.5, 1, 5, 10, 20, 30], ui: { id: '#idleSelect', control: 'value' } },
  { path: 'hotkeys', label: '快捷键映射', category: 'input', type: 'object', default: {} },
  { path: 'pomodoro.work', label: '番茄钟专注时长（分）', category: 'input', type: 'number', default: 25, min: 1, max: 180 },
  { path: 'pomodoro.shortBreak', label: '短休息（分）', category: 'input', type: 'number', default: 5, min: 1, max: 60 },
  { path: 'pomodoro.longBreak', label: '长休息（分）', category: 'input', type: 'number', default: 15, min: 1, max: 60 },
  { path: 'pomodoro.longBreakEvery', label: '几轮后长休', category: 'input', type: 'number', default: 4, min: 1, max: 12 },

  // —— 开关与模式 ——
  { path: 'theme', label: '主题', category: 'toggle', type: 'enum', default: 'auto', values: ['auto', 'light', 'dark'], ui: { id: '#themeSeg', control: 'segment' } },
  { path: 'accent', label: '强调色（空 = 默认紫）', category: 'toggle', type: 'text', default: '' },
  { path: 'fxMode', label: '天气动效', category: 'toggle', type: 'enum', default: 'always', values: ['off', 'idle', 'always'], ui: { id: '#fxSeg', control: 'segment' } },
  { path: 'todoMode', label: '待办栏形态', category: 'toggle', type: 'enum', default: 'fab', values: ['fab', 'docked', 'hidden'], ui: { id: '#todoSeg', control: 'segment' } },
  { path: 'dockMode', label: 'Dock 模式', category: 'toggle', type: 'enum', default: 'auto', values: ['auto', 'manual', 'off'], ui: { id: '#dockSeg', control: 'segment' } },
  // 1.6.5：circle = 圆形极简（88px 圆 + 下方网站名，无简介/域名/外框）。
  // 纯文字仍是独立开关，与三档都正交：开 → 圆里也是首字且不发 favicon 请求；
  // 关 → 圆里照常取网站图标（浏览器图标库 / 自定义图标 / /favicon.ico）。
  { path: 'siteMode', label: '网站卡片形态', category: 'toggle', type: 'enum', default: 'detail', values: ['standard', 'detail', 'circle'], ui: { id: '#siteSeg', control: 'segment' } },
  { path: 'siteTextOnly', label: '纯文字模式（不取图标，只用首字）', category: 'toggle', type: 'bool', default: false, ui: { id: '#textOnlyToggle', control: 'checked' } },
  { path: 'viewMode', label: '标准 / 极简视图', category: 'toggle', type: 'enum', default: 'standard', values: ['standard', 'minimal'] },
  { path: 'layout', label: '卡片布局', category: 'toggle', type: 'enum', default: 'standard', values: ['compact', 'standard', 'comfortable'], ui: { id: '#layoutSeg', control: 'segment' } },
  { path: 'onlineMode', label: '在线壁纸切换方式', category: 'toggle', type: 'enum', default: 'daily', values: ['daily', 'rotate', 'interval'], ui: { id: '#onlineMode', control: 'segment' } },
  { path: 'onlineInterval', label: '定时切换间隔（分）', category: 'toggle', type: 'enum', default: 30, values: [10, 30, 60], ui: { id: '#onlineInterval', control: 'segment' } },
  { path: 'onlineSource', label: '在线壁纸来源', category: 'toggle', type: 'enum', default: 'auto', values: ['auto', 'bing', 'custom'], ui: { id: '#onlineSource', control: 'segment' } },
  { path: 'wallpaperScene', label: '壁纸题材', category: 'toggle', type: 'enum', default: 'nature', values: ['nature', 'any'], ui: { id: '#onlineScene', control: 'segment' } },
  { path: 'edgeSettings', label: '靠右边缘打开设置', category: 'toggle', type: 'bool', default: true, ui: { id: '#edgeToggle', control: 'checked' } },
  { path: 'idleTicker', label: '待机跑马灯', category: 'toggle', type: 'bool', default: true, ui: { id: '#tickerToggle', control: 'checked' } },
  { path: 'sideCollapsed', label: '侧栏收起', category: 'toggle', type: 'bool', default: true },
  { path: 'dockBlocked', label: 'Dock 屏蔽的站点 id', category: 'toggle', type: 'array', default: [], max: 200 },
  { path: 'pomodoro.autoNext', label: '自动进入下一段', category: 'toggle', type: 'bool', default: true },
  { path: 'pomodoro.soundOn', label: '番茄钟提示音', category: 'toggle', type: 'bool', default: true },

  // —— 复合对象 / 运行缓存 ——
  { path: 'wallpaper.type', label: '壁纸类型', category: 'toggle', type: 'enum', default: 'online', values: ['color', 'preset', 'image', 'online'] },
  { path: 'wallpaper.value', label: '壁纸值（颜色 / 预设 id / 图片地址）', category: 'input', type: 'text', default: '' },
  // 用户上传的自定义壁纸：压缩后的 JPEG dataURL，随设置段整包进快照（1.6.0）。
  // 在线壁纸仍走 IndexedDB 缓存，不占这里；只有 type='image' 才用这份数据。
  { path: 'wallpaper.data', label: '自定义壁纸图片（dataURL，随快照备份）', category: 'input', type: 'text', default: '' },
  { path: 'wallpaper.blur', label: '壁纸模糊半径（px）', category: 'toggle', type: 'number', default: 12, min: 0, max: 40, integer: true, ui: { id: '#blurRange', control: 'value' } },
  { path: 'wallpaper.online', label: '当前在线图信息（运行缓存）', category: 'cache', type: 'any', default: undefined },
  { path: 'weather', label: '天气抓取结果（运行缓存）', category: 'cache', type: 'any', default: null },
  { path: 'noCityHint', label: '「没填城市」提示已弹过', category: 'state', type: 'bool', default: false },
  { path: 'showOnboarding', label: '显示新手引导', category: 'state', type: 'bool', default: true },
  { path: 'onboardedV', label: '已看过的引导版本', category: 'state', type: 'text', default: '' },
  { path: 'descPromptOff', label: '关掉「自动填简介」入口', category: 'state', type: 'bool', default: false },
  { path: 'showImportCta', label: '显示「导入收藏夹」入口', category: 'state', type: 'bool', default: true },
  { path: 'importNoteDone', label: '示例站点提示已处理', category: 'state', type: 'bool', default: false }
]);

export const FIELD_BY_PATH = new Map(SETTINGS_FIELDS.map((f) => [f.path, f]));

// 其它段的条目字段（描述性清单：store.js 里逐段 normalize，这里负责「有哪些字段」）
export const ITEM_FIELDS = Object.freeze({
  site: [
    { name: 'id', type: 'id', label: '站点 id' },
    { name: 'title', type: 'text', max: 20, label: '名称' },
    { name: 'url', type: 'url', label: '网址' },
    { name: 'icon', type: 'url', label: '图标地址（空 = 首字母）' },
    { name: 'desc', type: 'text', max: 120, label: '手填简介（优先展示）' },
    { name: 'autoDesc', type: 'text', max: 120, label: '自动抓取的简介缓存' }
  ],
  group: [
    { name: 'id', type: 'id', label: '分组 id' },
    { name: 'name', type: 'text', label: '分组名' },
    { name: 'sites', type: 'site[]', label: '站点列表（见 site）' }
  ],
  todo: [
    { name: 'id', type: 'id' }, { name: 'text', type: 'text' },
    { name: 'done', type: 'bool' }, { name: 'date', type: 'text', label: 'YYYY-MM-DD' }
  ],
  dock: [{ name: 'groupId', type: 'id' }, { name: 'siteId', type: 'id' }],
  event: [
    { name: 'id', type: 'id' }, { name: 'date', type: 'text', label: 'YYYY-MM-DD' },
    { name: 'text', type: 'text' }, { name: 'time', type: 'text', label: 'HH:mm' }
  ],
  feed: [
    { name: 'id', type: 'id' }, { name: 'kind', type: 'enum', values: ['rss', 'ics'] },
    { name: 'url', type: 'url' }, { name: 'title', type: 'text' }, { name: 'color', type: 'text' }
  ],
  calfeed: [
    { name: 'id', type: 'id', label: '订阅源 id（作对象键）' },
    { name: 'items[]', type: 'event + rrule', label: '日程条目，最多 500 条' },
    { name: 'lastSync', type: 'number' }, { name: 'error', type: 'text' }
  ],
  reading: [
    { name: 'id', type: 'id' }, { name: 'url', type: 'url' }, { name: 'title', type: 'text' },
    { name: 'host', type: 'text' }, { name: 'addedAt', type: 'number' }, { name: 'readAt', type: 'number' }
  ],
  stats: [{ name: 'siteId', type: 'id', label: '对象键' }, { name: 'n', type: 'number' }, { name: 'last', type: 'number' }]
});

export const READING_MAX = 500;
export const CALFEED_MAX_ITEMS = 500;

/* ================= 由字典派生的工具 ================= */
const clone = (v) => (v && typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : v);

export function getByPath(obj, path) {
  return String(path).split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

export function setByPath(obj, path, val) {
  const keys = String(path).split('.');
  let o = obj;
  for (let i = 0; i < keys.length - 1; i += 1) {
    if (!o[keys[i]] || typeof o[keys[i]] !== 'object') o[keys[i]] = {};
    o = o[keys[i]];
  }
  o[keys[keys.length - 1]] = val;
  return obj;
}

export function settingsDefaults() {
  const out = {};
  for (const f of SETTINGS_FIELDS) {
    if (f.default === undefined) continue; // 运行缓存首次没有值，不预留空键
    setByPath(out, f.path, clone(f.default));
  }
  return out;
}

function normalizeField(f, raw) {
  switch (f.type) {
    case 'bool':
      return !!raw;
    case 'enum': {
      // 下拉 / 分段控件给的是字符串；数字型枚举（时长、间隔）读回来要还原成数字
      if (f.values.some((v) => typeof v === 'number') && typeof raw === 'string' && raw.trim() !== '') {
        const n = Number(raw);
        if (f.values.includes(n)) return n;
      }
      return f.values.includes(raw) ? raw : f.default;
    }
    case 'number': {
      let n = Number(raw);
      if (!Number.isFinite(n)) return f.default;
      if (f.min != null) n = Math.max(f.min, n);
      if (f.max != null) n = Math.min(f.max, n);
      return f.integer ? Math.round(n) : n;
    }
    case 'text':
    case 'url': {
      const s = raw == null ? '' : String(raw);
      return f.max ? s.slice(0, f.max) : s;
    }
    case 'array':
      return Array.isArray(raw)
        ? raw.map((x) => String(x)).slice(0, f.max || 200)
        : clone(f.default);
    case 'object':
      return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : clone(f.default);
    case 'any':
    default:
      return raw === undefined ? clone(f.default) : raw;
  }
}

/* settings 段的唯一 normalize 入口。store.normalize() 直接调它。
   兼容旧版字段（showTodo / wallpaper.type='bing' / wallpaper.dim）也收在这里。 */
export function normalizeSettings(raw) {
  const base = settingsDefaults();
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const settings = { ...base, ...src };

  // 旧版：showTodo 开关 → todoMode 三态。
  // 注意看 src（原始数据）而不是 settings：settings 已混入默认值 'fab'，
  // 用它判断会让这条迁移永远不触发。
  if (!['fab', 'docked', 'hidden'].includes(src.todoMode) && src.showTodo !== undefined) {
    settings.todoMode = src.showTodo === false ? 'hidden' : 'fab';
  }
  delete settings.showTodo;

  // 旧版：Bing 壁纸改名在线壁纸；dim（压暗遮罩）退役，blur 给默认值
  const wp = { ...base.wallpaper, ...(src.wallpaper && typeof src.wallpaper === 'object' ? src.wallpaper : {}) };
  if (wp.type === 'bing') {
    wp.type = 'online';
    wp.online = wp.bing;
    delete wp.bing;
  }
  if (wp.blur == null) wp.blur = 12;
  delete wp.dim;
  settings.wallpaper = wp;
  // 旧 Dock 三态里的 'on' = 手动（智能 / 手动 / 关闭）
  if (settings.dockMode === 'on') settings.dockMode = 'manual';
  settings.pomodoro = { ...base.pomodoro, ...(src.pomodoro && typeof src.pomodoro === 'object' ? src.pomodoro : {}) };

  for (const f of SETTINGS_FIELDS) {
    const val = normalizeField(f, getByPath(settings, f.path));
    if (val === undefined) continue;
    setByPath(settings, f.path, val);
  }
  return settings;
}
