// 数据持久化：扩展内用 chrome.storage.local，普通网页预览时退回 localStorage
// v1.4.2 起按分段存储：settings/groups/todos/dock/events 各一条记录、各带 updatedAt，
// 为将来接入同步（chrome.storage.sync / WebDAV）预留数据通路。
const LEGACY_KEY = 'monk.data.v1'; // v1.4.1 及之前的单 blob，首次启动自动迁移
const DB_NAME = 'monk';
const DB_STORE = 'files';

// 逻辑段：数据模型层的划分，内存里仍是 data.settings / data.groups / ...
export const SECTIONS = ['settings', 'groups', 'todos', 'dock', 'events', 'feeds', 'calfeeds', 'reading', 'stats'];
// 「一段一条记录」的简单段。groups 例外：它按分组拆成多条记录，见下
// feeds = 订阅的「配置」（地址/名称/颜色），calfeeds = 订阅的「内容」。
//   两者分开保留：1.5.4 起整包快照会把两段都带上云，不再有 8KB 上限；
//   但分段的形状不动，避免动到数据模型。
export const SIMPLE_SECTIONS = ['settings', 'todos', 'dock', 'events', 'feeds', 'calfeeds', 'reading', 'stats'];

const sectionKey = (s) => `monk.${s}.v1`;
const SYNC_CONF_KEY = 'monk.syncconf.v1'; // 同步配置只存本机，永不参与同步

/* ---------- 分组分片 ----------
   1.1.0.1 及之前：全部分组挤在 monk.groups.v1 一条记录里。
   一个站点约 138 字节，约 49 个站点就撞上 storage.sync 的 8KB 单项上限，
   一超限就是六个分组一起不同步，用户还看不出原因。现在按分组拆记录：
     monk.groupidx.v1    分组 id 的有序列表（成员与顺序的权威来源）
     monk.group.<id>.v1  单条分组 { id, name, sites }
   删除分组 = 从索引里去掉 id + 删掉那条记录。 */
export const GROUP_INDEX_KEY = 'monk.groupidx.v1';
export const GROUP_PREFIX = 'monk.group.';
const groupKey = (id) => `${GROUP_PREFIX}${id}.v1`;
// 卡片墓碑：{ siteId: 删除时间 }。独立一条记录，不塞进分组 ——
// 塞进去会被整组 LWW 覆盖冲掉，删掉的卡就复活了（1.3.8）。
export const SITE_TOMBS_KEY = 'monk.sitetombs.v1';
const idFromGroupKey = (k) => k.slice(GROUP_PREFIX.length).replace(/\.v1$/, '');
const LEGACY_GROUPS_KEY = 'monk.groups.v1'; // 迁移前的旧记录，迁完即删
const MIGRATE_BACKUP_KEY = 'monk.migrate.backup.v1'; // 迁移前的原始备份，方便人工回捞

const hasExt = typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local;

export function uid() {
  return Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);
}

export function makeDefault() {
  return {
    version: 1,
    groups: [
      {
        id: uid(),
        name: '常用',
        sites: [
          { id: uid(), title: '飞书', url: 'https://www.feishu.cn', icon: '' },
          { id: uid(), title: '知乎', url: 'https://www.zhihu.com', icon: '' },
          { id: uid(), title: '哔哩哔哩', url: 'https://www.bilibili.com', icon: '' },
          { id: uid(), title: '微信读书', url: 'https://weread.qq.com', icon: '' }
        ]
      },
      {
        id: uid(),
        name: '工作',
        sites: [
          { id: uid(), title: '语雀', url: 'https://www.yuque.com', icon: '' },
          { id: uid(), title: 'GitHub', url: 'https://github.com', icon: '' }
        ]
      },
      {
        id: uid(),
        name: '娱乐',
        sites: [
          { id: uid(), title: '豆瓣', url: 'https://www.douban.com', icon: '' }
        ]
      }
    ],
    settings: {
      engine: 'baidu',
      customEngine: '',
      theme: 'auto',
      accent: '',   // 界面强调色，'' = 用默认紫 #7c6cf6；设置里可换预设或自定义
      // blur：壁纸模糊半径（px）。1.2.3 起取代旧的 dim（整层压暗/压亮的遮罩），
      // 遮罩退成一层固定的极轻底色，见 css 里 .bg-dim
      wallpaper: { type: 'online', value: '', blur: 12 },
      onlineMode: 'daily',
      onlineInterval: 30,
      onlineSource: 'auto',
      // 在线壁纸的题材：nature = 只要自然风光（默认），any = 不限。
      // Bing 每日图没有题材参数，只能在返回的文案上分类，规则见 wallpaper.js
      wallpaperScene: 'nature',
      customWallpaperUrl: '',
      weatherCity: '',              // 留空 = 不取天气（1.2.0 起不再按 IP 自动定位）
      weatherSource: 'open-meteo',  // wttr | open-meteo | custom
      customWeatherUrl: '',         // 用户填的自定义 URL（支持 {city} 占位）
      weather: null,
      noCityHint: false,            // 「城市留空所以没天气」的提示是否已弹过
      idleMinutes: 10,
      idleTicker: true,
      // 默认常驻播放：新用户装上就能看到动效，不用等 10 分钟待机也不用进设置（1.1.0.6）
      fxMode: 'always',
      todoMode: 'fab',
      edgeSettings: true,
      sideCollapsed: true,
      dockMode: 'auto',
      dockBlocked: [],
      showOnboarding: true,
      // 走完（或跳过）动画引导时记一笔当时的版本号；空 = 还没看过。
      // 留版本号而不是 true：将来大改版可以按版本重新引导一次。
      onboardedV: '',
      hotkeys: {},
      siteMode: 'detail',
      viewMode: 'standard', // 标准 / 极简：极简只隐藏收藏卡片区 #grid
      descPromptOff: false, // 用户在卡片区关掉「自动填写简介」的入口后不再打扰
      showImportCta: true,   // 卡片区显示「导入收藏夹」入口，导入过一次就收起
      importNoteDone: false, // 首启动那条「这些是示例网站」的提示条，点过「先用示例」就不再弹
      layout: 'standard',
      pomodoro: {
        work: 25,
        shortBreak: 5,
        longBreak: 15,
        longBreakEvery: 4,
        autoNext: true,
        soundOn: true
      }
    },
    todos: [],
    dock: [],
    events: [],
    feeds: [],
    calfeeds: {},
    reading: [],
    stats: {}
  };
}

/* ---------- 订阅内容（1.5.4 起随整包快照同步） ----------
   calfeeds[id] = { items: [{ date, time, text, rrule }], lastSync, error }
   单个源最多留 MAX_CAL_ITEMS 条：日历订阅常是「每天一条」的长期日程，
   不设上限本机存储会无限长。500 条够覆盖一年多的每日事件。 */
const MAX_CAL_ITEMS = 500;

function normalizeCalFeed(raw) {
  const items = Array.isArray(raw?.items)
    ? raw.items
        .filter((it) => it && it.date)
        .slice(0, MAX_CAL_ITEMS)
        .map((it) => ({
          date: String(it.date).slice(0, 10),
          time: it.time ? String(it.time).slice(0, 5) : '',
          text: String(it.text || '').slice(0, 120),
          rrule: it.rrule ? String(it.rrule).slice(0, 255) : ''
        }))
    : [];
  return {
    items,
    lastSync: Number(raw?.lastSync) || 0,
    error: String(raw?.error || '').slice(0, 80)
  };
}

function normalizeCalFeeds(raw) {
  const out = {};
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [id, v] of Object.entries(raw)) {
      if (!id || !v || typeof v !== 'object') continue;
      out[id] = normalizeCalFeed(v);
    }
  }
  return out;
}

/* ---------- 稍后读（1.5.0） ----------
   一条只留五样：能跳回去、能认出来、能排序、知道读没读。
   正文不进库 —— 这是「稍后读」，不是「存档」。
   1.5.4 起随整包快照同步；此前因 storage.sync 的 8KB 限制只存本机。 */
export const READING_MAX = 500;

export function hostOfUrl(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

// 查重键：只去锚点和末尾斜杠，与 pending.js 的 normUrl 保持同一口径
const readingKey = (u) => String(u || '').trim().replace(/#.*$/, '').replace(/\/+$/, '');

function normalizeReading(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const r of raw) {
    if (!r || typeof r.url !== 'string' || !/^https?:\/\//i.test(r.url)) continue;
    const key = readingKey(r.url);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const host = String(r.host || '').slice(0, 80) || hostOfUrl(r.url);
    out.push({
      id: r.id || uid(),
      url: String(r.url).slice(0, 2000),
      title: String(r.title || '').slice(0, 140) || host,
      host,
      addedAt: Number(r.addedAt) || Date.now(),
      readAt: Number(r.readAt) || 0
    });
  }
  // 新加的在前；超上限优先丢「最旧的已读」——读完的本来就该给没读的让位
  out.sort((a, b) => b.addedAt - a.addedAt);
  return pruneReading(out);
}

// 抽出来公用（pending.js 的排空队列也走同一条规则）：
// 第一遍从最旧端丢已读，还没够数再从最旧端丢未读。
export function pruneReading(out) {
  const over = out.length - READING_MAX;
  if (over <= 0) return out;
  const doomed = new Set();
  let need = over;
  for (let i = out.length - 1; i >= 0 && need > 0; i--) {
    if (out[i].readAt) { doomed.add(i); need--; }
  }
  for (let i = out.length - 1; i >= 0 && need > 0; i--) {
    if (!doomed.has(i)) { doomed.add(i); need--; }
  }
  return out.filter((_, i) => !doomed.has(i));
}

export function normalize(raw) {
  const base = makeDefault();
  if (!raw || typeof raw !== 'object') return base;

  const groups = Array.isArray(raw.groups)
    ? raw.groups
        .filter((g) => g && typeof g === 'object')
        .map((g) => ({
          id: g.id || uid(),
          name: String(g.name || '未命名'),
          sites: Array.isArray(g.sites)
            ? g.sites
                .filter((s) => s && s.url)
                .map((s) => ({
                  id: s.id || uid(),
                  title: String(s.title || ''),
                  url: String(s.url),
                  icon: String(s.icon || ''),
                  // desc：手动填写的说明（优先展示）；autoDesc：自动抓取的站点简介缓存
                  desc: String(s.desc || '').slice(0, 120),
                  autoDesc: String(s.autoDesc || '').slice(0, 120)
                }))
            : []
        }))
    : [];

  const todos = Array.isArray(raw.todos)
    ? raw.todos
        .filter((t) => t && t.text)
        // date：ISO 'YYYY-MM-DD'，'' 表示未安排日期。未完成的待办跨天累积显示，勾选完成才消失
        .map((t) => ({ id: t.id || uid(), text: String(t.text), done: !!t.done, date: String(t.date || '') }))
    : [];

  const settings = { ...base.settings, ...(raw.settings || {}) };
  // 兼容旧版：showTodo 开关 → todoMode 三态
  if (!['fab', 'docked', 'hidden'].includes(settings.todoMode)) {
    settings.todoMode = settings.showTodo === false ? 'hidden' : 'fab';
  }
  delete settings.showTodo;
  const wallpaper = { ...base.settings.wallpaper, ...(settings.wallpaper || {}) };
  // 兼容旧版：Bing 壁纸改名为「在线壁纸」
  if (wallpaper.type === 'bing') {
    wallpaper.type = 'online';
    wallpaper.online = wallpaper.bing;
    delete wallpaper.bing;
  }
  settings.wallpaper = wallpaper;
  // 1.2.3：dim（整层压暗/压亮）退役 → blur（壁纸模糊）。
  // 旧用户的 dim 直接丢弃：遮罩现在固定 12%，模糊给默认值，读起来不会突然变成一张全锐利的壁纸。
  if (raw.settings?.wallpaper?.blur == null) wallpaper.blur = 12;
  const blurNum = Number(wallpaper.blur);
  wallpaper.blur = Number.isFinite(blurNum) ? Math.min(40, Math.max(0, Math.round(blurNum))) : 12;
  delete wallpaper.dim;
  if (!['auto', 'bing', 'custom'].includes(settings.onlineSource)) settings.onlineSource = 'auto';
  if (!['nature', 'any'].includes(settings.wallpaperScene)) settings.wallpaperScene = 'nature';
  if (!['daily', 'rotate', 'interval'].includes(settings.onlineMode)) settings.onlineMode = 'daily';
  settings.onlineInterval = [10, 30, 60].includes(Number(settings.onlineInterval)) ? Number(settings.onlineInterval) : 30;
  // Dock 三态：智能(自动收录 Top5) / 手动 / 关闭；旧版 'on' 迁移为手动
  if (settings.dockMode === 'on') settings.dockMode = 'manual';
  if (!['auto', 'manual', 'off'].includes(settings.dockMode)) settings.dockMode = 'auto';
  settings.dockBlocked = Array.isArray(settings.dockBlocked)
    ? settings.dockBlocked.map(String).slice(0, 200)
    : [];
  // 详情模式是默认：图标 + 标题 + 一句简介，忘掉名字也认得出是哪个网站。
  // 旧的 'minimal' 一并归到 detail——简洁模式已在 v1.1 砍掉。
  if (!['standard', 'detail'].includes(settings.siteMode)) settings.siteMode = 'detail';
  if (!['standard', 'minimal'].includes(settings.viewMode)) settings.viewMode = 'standard';
  if (!['compact', 'standard', 'comfortable'].includes(settings.layout)) settings.layout = 'standard';

  // pomodoro：补默认值 + 范围约束
  const defPom = base.settings.pomodoro;
  const pom = { ...defPom, ...(settings.pomodoro || {}) };
  pom.work = clamp(pom.work, 1, 180);
  pom.shortBreak = clamp(pom.shortBreak, 1, 60);
  pom.longBreak = clamp(pom.longBreak, 1, 60);
  pom.longBreakEvery = clamp(pom.longBreakEvery, 1, 12);
  pom.autoNext = !!pom.autoNext;
  pom.soundOn = !!pom.soundOn;
  settings.pomodoro = pom;

  // dock：只保留指向真实存在的 groupId + siteId 条目
  const dock = Array.isArray(raw.dock)
    ? raw.dock
        .filter((d) => d && d.groupId && d.siteId)
        .map((d) => ({ groupId: String(d.groupId), siteId: String(d.siteId) }))
    : [];
  const validDock = dock.filter((d) => {
    const g = groups.find((g) => g.id === d.groupId);
    return g && g.sites.some((s) => s.id === d.siteId);
  });

  // events：日历日程，按 ISO 日期字符串分组 { date: 'YYYY-MM-DD', id, text, time? }
  const events = Array.isArray(raw.events)
    ? raw.events
        .filter((e) => e && e.date && e.text)
        .map((e) => ({
          id: e.id || uid(),
          date: String(e.date),
          text: String(e.text).slice(0, 120),
          time: e.time ? String(e.time).slice(0, 5) : ''
        }))
    : [];

  // feeds：订阅的**配置**，只放跨设备需要一致的东西（地址/名称/颜色）。
  // 抓到的内容一律不进这里——见下方 calfeeds。
  // 标题可留空（RSS 首次抓取后自动回填）
  const calfeeds = normalizeCalFeeds(raw.calfeeds);
  const feeds = Array.isArray(raw.feeds)
    ? raw.feeds
        .filter((f) => f && f.url)
        .map((f) => {
          const id = f.id || uid();
          // 1.2.0 早期版本把 items 直接写在 feed 里（会跟着同步走）。
          // 老数据读到就地迁进本机缓存，之后 feeds 记录不再带内容。
          if (Array.isArray(f.items) && !calfeeds[id]) {
            calfeeds[id] = normalizeCalFeed(f);
          }
          return {
            id,
            kind: f.kind === 'ics' ? 'ics' : 'rss',
            url: String(f.url),
            // title 是唯一名字字段；name 是 1.2.0 早期日历订阅用的旧字段，读进来兼容
            title: String(f.title || f.name || '').slice(0, 40),
            color: String(f.color || '').slice(0, 20)
          };
        })
    : [];

  // stats：站点点击统计 { siteId: { n, last } }，智能 Dock 的数据源
  const stats = {};
  if (raw.stats && typeof raw.stats === 'object') {
    for (const [k, v] of Object.entries(raw.stats)) {
      const n = Math.floor(Number(v?.n));
      if (n > 0) stats[k] = { n, last: Number(v.last) || 0 };
    }
  }

  return {
    version: 1,
    groups: groups.length ? groups : base.groups,
    settings,
    todos,
    dock: validDock,
    events,
    feeds,
    calfeeds,
    reading: normalizeReading(raw.reading),
    stats
  };
}

function clamp(v, min, max) {
  const n = Number(v);
  if (!isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

/* ---------- 快照同步的「覆盖前本机快照」专用读写 ----------
   这条记录不在 loadUnits 的白名单里（它不是同步数据，只是撤销用的本机票据），
   所以必须单独走底层 kv，不能混进 loadUnits/saveUnit —— 否则撤销时读不到。 */
export const CLOUD_PRE_KEY = 'monk.cloudpre.v1';
export async function loadCloudPre() {
  return (await kvGet([CLOUD_PRE_KEY]))[CLOUD_PRE_KEY] || null;
}
export async function saveCloudPre(rec) {
  await kvSet({ [CLOUD_PRE_KEY]: rec });
}
export async function clearCloudPre() {
  await kvRemove([CLOUD_PRE_KEY]);
}

/* ---------- 底层键值读写（扩展 / 预览双通道） ---------- */
async function kvGet(keys) {
  if (hasExt) return chrome.storage.local.get(keys);
  const out = {};
  for (const k of keys) {
    try {
      out[k] = JSON.parse(localStorage.getItem(k) || 'null');
    } catch {
      out[k] = null;
    }
  }
  return out;
}

async function kvSet(obj) {
  if (hasExt) {
    await chrome.storage.local.set(obj);
    return;
  }
  for (const [k, v] of Object.entries(obj)) localStorage.setItem(k, JSON.stringify(v));
}

async function kvRemove(keys) {
  if (hasExt) {
    await chrome.storage.local.remove(keys);
    return;
  }
  for (const k of keys) localStorage.removeItem(k);
}

/* ---------- 存储记录层：同步引擎的数据通路 ----------
   一条「记录」= 一个带 updatedAt 的键，是同步合并的最小单位。
   简单段一段一条；groups 一个分组一条 + 一条索引。 */
// 每条记录最近一次落盘的 JSON，用于变更检测：没变的不写、updatedAt 不动
const lastJSON = {};       // sectionName → JSON
const lastGroupJSON = {};  // groupId → JSON
let lastGroupIdxJSON = null;

/* 本页「刚写过」的记录（key → 时间）。同步合并要用它挡住一类很烦的回滚：
   用户刚换完壁纸/改完设置，几秒后一轮同步把云端那份**时间戳更新**的旧记录
   拉回来，界面闪一下又变回原样。根因是另一端会把整段设置重写一遍
   （1.4.0 的在线壁纸每次渲染都写 fetchedAt），时间戳永远比本机新。
   这里的窗口只保护「本页刚刚的手动改动」，10 秒后照常按时间戳合并，
   不影响正常的跨设备同步。 */
const recentWrites = new Map();
const RECENT_WRITE_MS = 10 * 1000;

export function markLocalWrite(keys) {
  const t = Date.now();
  for (const k of keys || []) recentWrites.set(k, t);
}

export function isRecentLocalWrite(key, ms = RECENT_WRITE_MS) {
  const t = recentWrites.get(key) || 0;
  return Date.now() - t < ms;
}

// 分组墓碑 { id: 删除时间 }。没有它，「A 机删掉的分组」在 B 机上会永远复活；
// 有了它，合并索引时可以确定「这个 id 是真被删了」而不是「对面还没收到」。
let groupTombs = {};
// 卡片墓碑 { siteId: 删除时间 }。语义与分组墓碑相同，粒度到单张卡片。
let siteTombs = {};
let lastSiteTombsJSON = null;

const TOMB_MAX = 60;              // 墓碑上限，超出丢最旧的（删 60 个分组的人都少见）
const SITE_TOMB_MAX = 100;        // 卡片墓碑上限。100 条 ≈ 5KB，给浏览器同步 8KB 单条限额留余量
const TOMB_TTL = 90 * 86400000;   // 90 天前的墓碑没有意义了

function prunedTombs(tombs, max = TOMB_MAX) {
  const now = Date.now();
  const list = Object.entries(tombs || {})
    .map(([id, ts]) => [id, Number(ts) || 0])
    .filter(([, ts]) => now - ts < TOMB_TTL)
    .sort((a, b) => b[1] - a[1])
    .slice(0, max);
  return Object.fromEntries(list);
}

function remember(data) {
  for (const s of SIMPLE_SECTIONS) lastJSON[s] = JSON.stringify(data[s]);
  for (const id of Object.keys(lastGroupJSON)) delete lastGroupJSON[id];
  const ids = [];
  for (const g of data.groups || []) {
    ids.push(g.id);
    lastGroupJSON[g.id] = JSON.stringify(g);
    delete groupTombs[g.id]; // 这个 id 还活着，墓碑作废
  }
  lastGroupIdxJSON = indexSignature(ids);
}

const indexSignature = (ids, tombs = groupTombs) =>
  JSON.stringify({ v: ids, d: prunedTombs(tombs) });

// 单条记录的缓存同步（同步拉回远端数据时用，避免下次保存又整段重写）
function cacheUnit(key, value) {
  if (key === GROUP_INDEX_KEY) {
    groupTombs = prunedTombs(value?.d || {});
    lastGroupIdxJSON = indexSignature((value?.v || []).map(String));
    return;
  }
  if (key === SITE_TOMBS_KEY) {
    siteTombs = prunedTombs(value?.v || {}, SITE_TOMB_MAX);
    lastSiteTombsJSON = JSON.stringify(siteTombs);
    return;
  }
  if (key.startsWith(GROUP_PREFIX)) {
    lastGroupJSON[idFromGroupKey(key)] = JSON.stringify(value);
    return;
  }
  const s = SIMPLE_SECTIONS.find((name) => sectionKey(name) === key);
  if (s) lastJSON[s] = JSON.stringify(value);
}

async function kvAll() {
  if (hasExt) return chrome.storage.local.get(null);
  const out = {};
  for (let i = 0; i < localStorage.length; i += 1) {
    const k = localStorage.key(i);
    try {
      out[k] = JSON.parse(localStorage.getItem(k));
    } catch {
      out[k] = null;
    }
  }
  return out;
}

// 索引键丢失时的兜底：扫描前缀还原分组 id 列表，避免索引损坏直接丢全部分组
async function scanGroupIds() {
  const all = await kvAll();
  return Object.keys(all)
    .filter((k) => k.startsWith(GROUP_PREFIX) && k.endsWith('.v1'))
    .map(idFromGroupKey);
}

/* 判定 local 区的存储变更里，哪些不是本页自己写的。
   chrome.storage.onChanged 对「写入者自己」也会触发（广播给所有扩展页面），
   不过滤回声的话，本页每次保存都会引发一次无意义的重载。
   判定依据就是写入缓存：值内容与最近一次落盘的 JSON 一致 → 自己写的回声。
   删除事件（newValue 缺席）无法与缓存比对（缓存已随删除清掉），一律视为外部 ——
   误判的代价只是一次幂等的重载，不会形成回环（重载本身不写存储）。
   只认本引擎管理的键；feedcache 等旁路写入不在此列，不打扰页面。 */
export function externalLocalKeys(changes) {
  const ext = [];
  for (const [key, ch] of Object.entries(changes || {})) {
    const nv = ch?.newValue;
    if (!nv) {
      if (isEngineKey(key)) ext.push(key); // 删除：只有引擎的键才值得我们重载
      continue;
    }
    const vj = JSON.stringify(nv.v);
    if (key === GROUP_INDEX_KEY) {
      if (JSON.stringify({ v: nv.v, d: nv.d }) !== lastGroupIdxJSON) ext.push(key);
      continue;
    }
    if (key === SITE_TOMBS_KEY) {
      if (vj !== lastSiteTombsJSON) ext.push(key);
      continue;
    }
    if (key.startsWith(GROUP_PREFIX)) {
      if (vj !== lastGroupJSON[idFromGroupKey(key)]) ext.push(key);
      continue;
    }
    const s = SIMPLE_SECTIONS.find((name) => sectionKey(name) === key);
    if (s && vj !== lastJSON[s]) ext.push(key);
  }
  return ext;
}

const isEngineKey = (key) =>
  key === GROUP_INDEX_KEY ||
  key === SITE_TOMBS_KEY ||
  key.startsWith(GROUP_PREFIX) ||
  SIMPLE_SECTIONS.some((name) => sectionKey(name) === key);

// 读全部本地记录 { 'monk.settings.v1': {v,updatedAt}, 'monk.group.<id>.v1': {...}, ... }
export async function loadUnits() {
  const got = await kvGet([...SIMPLE_SECTIONS.map(sectionKey), GROUP_INDEX_KEY, SITE_TOMBS_KEY]);
  const units = {};
  for (const s of SIMPLE_SECTIONS) {
    const rec = got[sectionKey(s)];
    if (rec) units[sectionKey(s)] = rec;
  }

  let ids = Array.isArray(got[GROUP_INDEX_KEY]?.v) ? got[GROUP_INDEX_KEY].v.map(String) : null;
  if (!ids) {
    // 索引丢了但分组记录还在：扫前缀还原，顺手把索引补回去，避免下次又扫一遍
    ids = await scanGroupIds();
    if (ids.length) await kvSet({ [GROUP_INDEX_KEY]: { v: ids, d: {}, updatedAt: 0 } });
  }
  if (ids.length) {
    const recs = await kvGet(ids.map(groupKey));
    for (const id of ids) {
      const rec = recs[groupKey(id)];
      if (rec) units[groupKey(id)] = rec;
    }
  }
  if (got[GROUP_INDEX_KEY]) units[GROUP_INDEX_KEY] = got[GROUP_INDEX_KEY];
  else if (ids.length) units[GROUP_INDEX_KEY] = { v: ids, updatedAt: 0 }; // 自愈：重建索引
  if (got[SITE_TOMBS_KEY]) units[SITE_TOMBS_KEY] = got[SITE_TOMBS_KEY];
  return units;
}

export function unitKeyOf(section) {
  return sectionKey(section);
}

export function isGroupUnit(key) {
  return key.startsWith(GROUP_PREFIX) || key === GROUP_INDEX_KEY;
}

// 写单条记录（同步拉回远端数据时直接落盘）
export async function saveUnit(key, rec) {
  if (!key || !rec) return;
  await kvSet({ [key]: rec });
  cacheUnit(key, rec.v);
  noteStamp(key, rec.updatedAt);
}

// 删除单条记录（索引裁掉分组后清理残留）
export async function removeUnit(key) {
  await kvRemove([key]);
  delete lastStamp[key];
  if (key.startsWith(GROUP_PREFIX)) delete lastGroupJSON[idFromGroupKey(key)];
  if (key === GROUP_INDEX_KEY) lastGroupIdxJSON = null;
}

// 批量删除（墓碑清理用，一次 kvRemove 而不是 N 次）
export async function removeUnits(keys) {
  const list = (keys || []).filter(Boolean);
  if (!list.length) return 0;
  await kvRemove(list);
  for (const key of list) {
    delete lastStamp[key];
    if (key.startsWith(GROUP_PREFIX)) delete lastGroupJSON[idFromGroupKey(key)];
  }
  return list.length;
}

// 判定本机是否「从未真正使用过」：所有参与同步的段要么缺失、要么还是
// 首装落盘的那份默认值（updatedAt 为 0）。任何一次真实保存都会把 stamp
// 换成当前时间，所以 updatedAt>0 就等于「用户动过」。
// 同步用它决定首次合并的方向：初始 → 云端覆盖本地；使用中 → 必须问用户。
const SYNCED_SECTIONS = ['settings', 'todos', 'dock', 'events', 'feeds', 'stats'];
export async function isFreshLocal() {
  const units = await loadUnits();
  for (const s of SYNCED_SECTIONS) {
    const rec = units[sectionKey(s)];
    if (rec && (rec.updatedAt || 0) > 0) return false;
  }
  const idx = units[GROUP_INDEX_KEY];
  if (idx && (idx.updatedAt || 0) > 0) return false;
  for (const k of Object.keys(units)) {
    if (k.startsWith(GROUP_PREFIX) && (units[k].updatedAt || 0) > 0) return false;
  }
  return true;
}

function groupsFromUnits(units) {
  const idx = units[GROUP_INDEX_KEY];
  const ids = Array.isArray(idx?.v) ? idx.v.map(String) : [];
  // 卡片墓碑在读取时过滤：被删的卡即使从云端拉回旧分组也不显示。
  // 存储里的原始记录不动（同步合并需要原样），只在渲染视图这一层挡住。
  const tombs = siteTombs && Object.keys(siteTombs).length ? siteTombs : null;
  const strip = (g) => {
    if (!tombs || !Array.isArray(g?.sites)) return g;
    const sites = g.sites.filter((s) => s && s.id && !tombs[String(s.id)]);
    return sites.length === g.sites.length ? g : { ...g, sites };
  };
  const out = [];
  const seen = new Set();
  for (const id of ids) {
    const rec = units[groupKey(id)];
    if (rec?.v) {
      out.push(strip(rec.v));
      seen.add(id);
    }
  }
  // 索引外还有记录（索引半途损坏）：补进来，宁可多显示也不能丢
  for (const [k, rec] of Object.entries(units)) {
    if (!k.startsWith(GROUP_PREFIX) || rec?.v == null) continue;
    const id = idFromGroupKey(k);
    if (!seen.has(id)) out.push(strip(rec.v));
  }
  return out;
}

// 读全部分段（逻辑视图）{ settings: {v,updatedAt}|null, groups: {v:[...],updatedAt}|null, ... }
export async function loadSections() {
  const units = await loadUnits();
  groupTombs = prunedTombs(units[GROUP_INDEX_KEY]?.d || {});
  siteTombs = prunedTombs(units[SITE_TOMBS_KEY]?.v || {}, SITE_TOMB_MAX);
  lastSiteTombsJSON = JSON.stringify(siteTombs);
  const out = {};
  for (const s of SIMPLE_SECTIONS) out[s] = units[sectionKey(s)] || null;

  const groups = groupsFromUnits(units);
  if (!groups.length) {
    out.groups = null;
    return out;
  }
  let stamp = units[GROUP_INDEX_KEY]?.updatedAt || 0;
  for (const [k, rec] of Object.entries(units)) {
    if (k.startsWith(GROUP_PREFIX)) stamp = Math.max(stamp, rec?.updatedAt || 0);
  }
  out.groups = { v: groups, updatedAt: stamp };
  return out;
}

function countGroups(groups) {
  return {
    g: (groups || []).length,
    s: (groups || []).reduce((n, g) => n + (Array.isArray(g?.sites) ? g.sites.length : 0), 0)
  };
}

/* ---------- 迁移：旧单记录 → 分组分片 ---------- */
// 只写分组分片，不动其他段——迁移不该顺手改掉 settings/todos 的 updatedAt
async function writeGroupShards(groups, stamp) {
  const writes = {};
  const ids = [];
  for (const g of groups || []) {
    ids.push(g.id);
    writes[groupKey(g.id)] = { v: g, updatedAt: stamp };
    lastGroupJSON[g.id] = JSON.stringify(g);
  }
  writes[GROUP_INDEX_KEY] = { v: ids, d: prunedTombs(groupTombs), updatedAt: stamp };
  lastGroupIdxJSON = indexSignature(ids);
  await kvSet(writes);
}

async function migrateGroups(legacyRec, data) {
  // 1) 先备份：万一边写边崩，用户还能从备份里手工回捞
  await kvSet({
    [MIGRATE_BACKUP_KEY]: { at: Date.now(), source: LEGACY_GROUPS_KEY, data: legacyRec }
  });

  // 2) 自检基线
  const expect = countGroups(data.groups);

  // 3) 写入分片（时间戳沿用旧记录的，保持跨设备合并顺序不变）
  await writeGroupShards(data.groups, legacyRec?.updatedAt || Date.now());

  // 4) 读回来核对条目数
  const got = countGroups(groupsFromUnits(await loadUnits()));
  if (got.g !== expect.g || got.s !== expect.s) {
    console.error('分组分片迁移自检失败，已回滚', { expect, got });
    // 回滚：旧记录放回去，删掉这次写的分片
    await kvSet({ [LEGACY_GROUPS_KEY]: legacyRec });
    await kvRemove([GROUP_INDEX_KEY, ...(data.groups || []).map((g) => groupKey(g.id))]);
    // 磁盘回滚了，写缓存必须一起回滚：writeGroupShards 已经把 lastGroupJSON 填好，
    // 不清掉的话 saveData 会认为「这些分组没变化」而跳过写入，分组只活在内存里
    for (const g of data.groups || []) delete lastGroupJSON[g.id];
    lastGroupIdxJSON = null;
    return false;
  }

  // 5) 成功才删旧记录
  await kvRemove([LEGACY_GROUPS_KEY]);
  return true;
}

export async function loadData() {
  const units = await loadUnits();
  stampsOf(units); // 记录乐观锁基准：这些是「本页已知」的最新状态
  groupTombs = prunedTombs(units[GROUP_INDEX_KEY]?.d || {});
  siteTombs = prunedTombs(units[SITE_TOMBS_KEY]?.v || {}, SITE_TOMB_MAX);
  lastSiteTombsJSON = JSON.stringify(siteTombs);
  const legacy = await kvGet([LEGACY_GROUPS_KEY, LEGACY_KEY]);
  const legacyGroups = legacy[LEGACY_GROUPS_KEY];
  const legacyBlob = legacy[LEGACY_KEY];
  const hasShards = Object.keys(units).length > 0;

  if (!hasShards && !legacyGroups && !legacyBlob) {
    // 全新安装也要立刻落盘：固定默认分组的随机 id，stats/dock 等引用依赖 id 跨会话稳定。
    // 时间戳必须为 0：否则这份「空默认值」会比另一台设备上的真实数据更新，
    // 同步合并时会反过来把真实数据覆盖掉。
    const data = normalize(null);
    await saveData(data, 0);
    remember(data);
    return data;
  }

  // 汇总现状：分片优先，旧记录兜底，单 blob 只补缺失的段
  const raw = {};
  for (const s of SIMPLE_SECTIONS) {
    if (units[sectionKey(s)]) raw[s] = units[sectionKey(s)].v;
  }
  const shardGroups = groupsFromUnits(units);
  if (shardGroups.length) raw.groups = shardGroups;
  else if (Array.isArray(legacyGroups?.v)) raw.groups = legacyGroups.v;

  if (legacyBlob && typeof legacyBlob === 'object' && !Array.isArray(legacyBlob)) {
    for (const [k, v] of Object.entries(legacyBlob)) {
      if (raw[k] === undefined) raw[k] = v;
    }
  }

  const data = normalize(raw);

  if (legacyGroups && !shardGroups.length) {
    // 旧结构 → 分片
    await migrateGroups(legacyGroups, data);
  } else if (!shardGroups.length) {
    // 只有单 blob 或只有简单段：补齐分组分片
    await writeGroupShards(data.groups, legacyBlob ? Date.now() : 0);
    if (legacyBlob) await kvRemove([LEGACY_KEY]);
  }

  remember(data);
  return data;
}

// stamp：本次落盘使用的时间戳。默认取当前时间；首次安装传 0，
// 让远端已有数据在合并时永远胜出（见 loadData 的注释）。
// 返回变更的**存储键**（可能是 monk.settings.v1，也可能是某条分组分片）。
/* ---------- 落盘乐观锁（1.5.0 真机回滚事故的根治） ----------
   persist 是「整段写入」：内存里只改一个字段（天气缓存到期、RSS 时间戳），
   落盘时整段设置/收藏一起写。如果这一页的内存是陈旧的（另一台设备刚同步来
   数据、或刚被「从云端覆盖」，本页还没重载完），这次写入会把新数据整体盖回
   旧版，还带着**新时间戳** —— LWW 合并挡不住它，时间戳就是它伪造的。
   1.5.0 Win 真机「覆盖后几分钟数据回到初始状态、云端跟着被污染」就是这条路径。
   修法：写盘前重读这些键的当前 updatedAt；只要有一个比本页已知的基准新，
   就判定「存储已被别人更新」—— 本次写入整体放弃（内存已陈旧，改了也白改），
   广播 fl:store-conflict 让页面重载。要么全写、要么全不写：索引、分片、
   墓碑必须一致，部分提交会造成「索引说有、本地没有」的中间态。
   基准在 loadData / saveUnit / removeUnit / saveData 里维护（lastStamp）。 */
const lastStamp = Object.create(null);

function noteStamp(key, ts) {
  lastStamp[key] = ts || 0;
}

export function stampsOf(units) {
  for (const [k, rec] of Object.entries(units || {})) lastStamp[k] = rec?.updatedAt || 0;
}

async function findStaleKeys(keys) {
  const stale = [];
  if (!keys.length) return stale;
  const cur = await kvGet(keys);
  for (const k of keys) {
    const c = cur[k];
    if (c && (c.updatedAt || 0) > (lastStamp[k] ?? -1)) stale.push(k);
  }
  return stale;
}

// 把「diff 出变更计划」与「提交」拆开：冲突检查必须发生在任何缓存被污染之前，
// 否则放弃写入时没法恢复基准，后续 diff 会一直误判「没变」。
function buildSavePlan(data, stamp) {
  const changed = [];
  const writes = {};
  const removes = [];
  const simpleUpdates = [];
  const groupUpdates = [];
  const groupDeletes = [];
  const groupTombsAdd = {};
  let siteTombsAdd = null;
  let writeTombs = false;
  let tombNext = null;

  const ids = [];
  const prevGroupJSON = { ...lastGroupJSON }; // 旧内容快照，卡片墓碑靠它找出「被删的卡」
  for (const g of data.groups || []) {
    ids.push(g.id);
    const json = JSON.stringify(g);
    if (lastGroupJSON[g.id] === json) continue;
    groupUpdates.push({ id: g.id, json, key: groupKey(g.id), v: g });
  }
  for (const id of Object.keys(lastGroupJSON)) {
    if (ids.includes(id)) continue;
    groupDeletes.push(id);
    groupTombsAdd[id] = stamp; // 立个墓碑：别的设备拉到新索引时才知道这是「删了」
  }

  /* 卡片墓碑：id 消失了才算删，且要过两道排除 ——
     ① 拖到别的分组：id 在新数据的任何分组里还在 → 是移动，不是删除；
     ② 跟着分组一起没了：那条路走分组墓碑，不再重复立卡片墓碑。
     墓碑只能由真实的删除动作产生，绝不能由「记录缺失」推导，
     否则一台空设备就能给云端开出满屏墓碑，把所有数据「合法地」删掉。 */
  const alive = new Set();
  for (const g of data.groups || []) {
    for (const s of g.sites || []) if (s && s.id) alive.add(String(s.id));
  }
  const gone = [];
  for (const [gid, json] of Object.entries(prevGroupJSON)) {
    if (!ids.includes(gid)) continue;
    let old;
    try {
      old = JSON.parse(json);
    } catch {
      continue;
    }
    for (const s of old?.sites || []) {
      const sid = s && s.id ? String(s.id) : '';
      if (sid && !alive.has(sid) && !gone.includes(sid)) gone.push(sid);
    }
  }
  if (gone.length) {
    siteTombsAdd = {};
    for (const sid of gone) siteTombsAdd[sid] = Math.max(siteTombs[sid] || 0, stamp);
    tombNext = prunedTombs({ ...siteTombs, ...siteTombsAdd }, SITE_TOMB_MAX);
    const tj = JSON.stringify(tombNext);
    if (tj !== lastSiteTombsJSON) {
      writeTombs = true;
      changed.push(SITE_TOMBS_KEY);
      writes[SITE_TOMBS_KEY] = { v: tombNext, updatedAt: stamp };
    }
  }
  const gTombsNext = prunedTombs({ ...groupTombs, ...groupTombsAdd });
  const idxJSON = indexSignature(ids);
  if (lastGroupIdxJSON !== idxJSON) {
    changed.push(GROUP_INDEX_KEY);
    writes[GROUP_INDEX_KEY] = { v: ids, d: gTombsNext, updatedAt: stamp };
  }
  for (const u of groupUpdates) {
    changed.push(u.key);
    writes[u.key] = { v: u.v, updatedAt: stamp };
  }
  for (const id of groupDeletes) removes.push(groupKey(id));
  for (const s of SIMPLE_SECTIONS) {
    const json = JSON.stringify(data[s]);
    if (json === lastJSON[s]) continue; // 没变就不写，保持原 updatedAt
    const key = sectionKey(s);
    changed.push(key);
    writes[key] = { v: data[s], updatedAt: stamp };
    simpleUpdates.push({ s, json });
  }
  return { changed, writes, removes, simpleUpdates, groupUpdates, groupDeletes, groupTombsAdd, idxV: ids, writeTombs, tombNext };
}

function applySavePlan(p) {
  for (const { s, json } of p.simpleUpdates) lastJSON[s] = json;
  for (const u of p.groupUpdates) lastGroupJSON[u.id] = u.json;
  for (const id of p.groupDeletes) delete lastGroupJSON[id];
  Object.assign(groupTombs, p.groupTombsAdd);
  if (p.writeTombs) {
    siteTombs = p.tombNext;
    lastSiteTombsJSON = JSON.stringify(p.tombNext);
  }
  if (p.changed.includes(GROUP_INDEX_KEY)) lastGroupIdxJSON = indexSignature(p.idxV);
}

export async function saveData(data, stamp = Date.now()) {
  const plan = buildSavePlan(data, stamp);
  if (!plan.changed.length && !plan.removes.length) return [];

  // 乐观锁：见函数上方注释。冲突时放弃整个写入并请求重载。
  const stale = await findStaleKeys(plan.changed);
  if (stale.length) {
    console.warn('saveData: 存储已被其他窗口/设备更新，放弃本次写入并请求重载', stale);
    if (typeof document !== 'undefined') {
      document.dispatchEvent(new CustomEvent('fl:store-conflict', { detail: { stale } }));
    }
    return [];
  }

  applySavePlan(plan);

  // 本页手动改动记一笔，见 recentWrites 的注释（防同步把刚改的东西拉回旧值）。
  // 必须在写盘之前记：写盘是异步的，写完再记的话，中间这几毫秒里恰好到达的
  // 一轮「远端覆盖」会认为本页没改过，把旧值写回来。
  markLocalWrite(plan.changed);

  for (const k of plan.changed) noteStamp(k, stamp);
  if (Object.keys(plan.writes).length) await kvSet(plan.writes);
  if (plan.removes.length) await kvRemove(plan.removes);
  return plan.changed; // 变更的存储键，同步引擎据此决定推送范围
}

/* ---------- 弹窗收藏：待办队列（1.4.0） ----------
   点插件图标弹出的 popup 和 newtab 是两个运行环境，不能让 popup 直接改分组数据
   （会和 newtab 的内存态并发打架）。popup 只把「想收藏什么」追加进队列，
   newtab 侧（pending.js）排空队列、走正规的 persist + 同步链路。
   newtab 没开着也不丢：下次打开新标签页时排空。
   队列是机器本地的瞬态数据，不在 loadUnits 的记录白名单里，因此不进快照。 */
export const PENDING_ADDS_KEY = 'monk.pendingadds.v1';
const PENDING_MAX = 20; // 攒太多也没意义，上限一过丢最旧的

export async function appendPendingAdd(item) {
  const raw = (await kvGet([PENDING_ADDS_KEY]))[PENDING_ADDS_KEY];
  const items = Array.isArray(raw?.v) ? raw.v.slice(-(PENDING_MAX - 1)) : [];
  items.push({ ...item, ts: Date.now() });
  await kvSet({ [PENDING_ADDS_KEY]: { v: items, updatedAt: Date.now() } });
  return items.length;
}

// 取走并立刻清掉队列（读和删是一个动作，排空失败最多丢这一次的收藏）
export async function takePendingAdds() {
  const raw = (await kvGet([PENDING_ADDS_KEY]))[PENDING_ADDS_KEY];
  await kvRemove([PENDING_ADDS_KEY]);
  return Array.isArray(raw?.v) ? raw.v : [];
}

/* 弹窗「加入稍后读」的队列（1.5.0）。理由与 pendingadds 完全一样：
   popup 和 newtab 是两个运行环境，popup 直接改 monk.reading.v1 会和
   newtab 的内存态并发打架（谁后写谁赢，另一边的改动凭空消失）。
   队列条目只有 url / title / host / ts，比收藏更轻。 */
export const PENDING_READS_KEY = 'monk.pendingreads.v1';

export async function appendPendingRead(item) {
  const raw = (await kvGet([PENDING_READS_KEY]))[PENDING_READS_KEY];
  const items = Array.isArray(raw?.v) ? raw.v.slice(-(PENDING_MAX - 1)) : [];
  items.push({ ...item, ts: Date.now() });
  await kvSet({ [PENDING_READS_KEY]: { v: items, updatedAt: Date.now() } });
  return items.length;
}

export async function takePendingReads() {
  const raw = (await kvGet([PENDING_READS_KEY]))[PENDING_READS_KEY];
  await kvRemove([PENDING_READS_KEY]);
  return Array.isArray(raw?.v) ? raw.v : [];
}

/* 弹窗记住「上次选的分组」，下次打开默认选中它。
   只存本机，不参与同步——各机器的分组布局本来就允许不一样。 */
const POPUP_CONF_KEY = 'monk.popupconf.v1';

export async function loadPopupConf() {
  const raw = (await kvGet([POPUP_CONF_KEY]))[POPUP_CONF_KEY];
  return { lastGroupId: String(raw?.lastGroupId || ''), ...(raw || {}) };
}

export async function savePopupConf(conf) {
  await kvSet({ [POPUP_CONF_KEY]: conf });
}

/* 弹窗用的轻量分组列表：只要 id/名字/已有网址（查重用）。
   不走 loadSections——那会动引擎的墓碑缓存，popup 不该碰它们。 */
export async function loadGroupList() {
  const units = await loadUnits();
  return groupsFromUnits(units).map((g) => ({
    id: g.id,
    name: g.name,
    sites: (g.sites || []).map((s) => ({ id: s.id, url: s.url }))
  }));
}

/* ---------- 同步配置：只存本机，永不参与同步 ---------- */
export async function loadSyncConf() {
  const raw = (await kvGet([SYNC_CONF_KEY]))[SYNC_CONF_KEY];
  const conf = { mode: 'off', webdav: null, lastSyncAt: 0, ...(raw || {}) };
  // 1.5.5 起是 U 盘式手动备份（保存 / 恢复两个动作），没有自动同步。
  // 旧配置里的 browser / webdav 一律归 off；网盘地址账号密码保留，
  // 用户在设置里重新选「网盘备份」即可，不用重新填。
  // 旧的 deviceId/snapGen 字段留着无害（不再读写），不主动清理以免动到用户配置。
  if (!['off', 'snapshot'].includes(conf.mode)) conf.mode = 'off';
  return conf;
}

export async function saveSyncConf(conf) {
  await kvSet({ [SYNC_CONF_KEY]: conf });
}

/* 清除本机保存的网盘密码。
   密码是明文存在 chrome.storage.local 的——扩展里没有可信的本地密钥可用，
   「加密」只能把钥匙和锁放进同一个抽屉，是假安全。所以不假装加密，
   但必须给一个立刻擦掉的出口：共用电脑、换网盘、怀疑泄露时用。
   只清密码、模式归 off，URL/账号保留，重新输入密码即可恢复。 */
export async function clearWebdavCreds() {
  const conf = await loadSyncConf();
  const d = conf.webdav || {};
  const next = {
    ...conf,
    mode: 'off',
    webdav: { url: d.url || '', username: d.username || '', password: '' }
  };
  await saveSyncConf(next);
  return next;
}

/* ---------- RSS 条目缓存：只存本机，不参与浏览器同步 ---------- */
const FEED_CACHE_KEY = 'monk.feedcache.v1';

export async function loadFeedCache() {
  const raw = (await kvGet([FEED_CACHE_KEY]))[FEED_CACHE_KEY];
  return raw && typeof raw === 'object' ? raw : {};
}

export async function saveFeedCache(cache) {
  await kvSet({ [FEED_CACHE_KEY]: cache });
}

/* ---------- 壁纸二进制存 IndexedDB ---------- */
// 连接缓存成单例：壁纸切换频繁时，每次开关一次 IndexedDB 连接是纯浪费
let dbPromise = null;
function openDB() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(DB_STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }).catch((err) => {
      dbPromise = null; // 打开失败不要缓存失败的 promise，下次重试
      throw err;
    });
  }
  return dbPromise;
}

export async function putBlob(key, blob) {
  const db = await openDB();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, 'readwrite');
    tx.objectStore(DB_STORE).put(blob, key);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}

export async function getBlob(key) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, 'readonly');
    const req = tx.objectStore(DB_STORE).get(key);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

export async function deleteBlob(key) {
  const db = await openDB();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, 'readwrite');
    tx.objectStore(DB_STORE).delete(key);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}

export const putWallpaper = (blob) => putBlob('wallpaper', blob);
export const getWallpaper = () => getBlob('wallpaper');
export const clearWallpaper = () => deleteBlob('wallpaper');

export async function listBlobKeys() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, 'readonly');
    const req = tx.objectStore(DB_STORE).getAllKeys();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}
