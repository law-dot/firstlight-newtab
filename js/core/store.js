// 数据持久化：扩展内用 chrome.storage.local，普通网页预览时退回 localStorage
// 数据字段 / 存储键 / 快照边界定义在 js/core/schema.js（DATA.md 的可执行版本），
// 本文件只负责读写、迁移与落盘，不再重复写一份字段清单。
import {
  SECTIONS, SIMPLE_SECTIONS, GROUP_INDEX_KEY, GROUP_PREFIX, GROUP_SUFFIX, SITE_TOMBS_KEY,
  LEGACY_DATA_KEY as LEGACY_KEY, MIGRATE_BACKUP_KEY,
  sectionKey, groupKey, idFromGroupKey, isEngineKey,
  settingsDefaults, normalizeSettings
} from './schema.js';

export {
  SECTIONS, SIMPLE_SECTIONS, GROUP_INDEX_KEY, GROUP_PREFIX, SITE_TOMBS_KEY
};

const DB_NAME = 'monk';
const DB_STORE = 'files';
const SYNC_CONF_KEY = 'monk.syncconf.v1'; // 同步配置只存本机，永不参与同步

/* 1.6.0 起分组整段存储：monk.groups.v1 一条记录存整个分组数组。
   老版本的 groupidx / group.<id> / sitetombs 只在 loadData 里做一次性迁移，
   合并成整段后删除。删除传播靠整包快照替换，不需要墓碑。 */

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
    settings: settingsDefaults(), // 字段与默认值只写在 schema.js 一处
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

  // settings 段整体交给 schema 校验：默认值、枚举、范围、旧版字段迁移都在那里
  const settings = normalizeSettings(raw.settings);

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
   1.6.0 起：9 段各一条记录、整段存储。一条记录 = { v, updatedAt }。
   lastJSON 做变更检测：没变的不写、updatedAt 不动。
   没有分片 / 索引 / 墓碑 —— 整包备份模型下删除传播靠「云端没有的键整包删掉」。 */
const lastJSON = {};       // sectionName → JSON
const lastStamp = Object.create(null); // key → 本页已知的最新 updatedAt（乐观锁基准）

function remember(data) {
  for (const s of SIMPLE_SECTIONS) lastJSON[s] = JSON.stringify(data[s]);
}

// 单条记录的缓存同步（从网盘恢复时直接落盘，避免下次保存又整段重写）
function cacheUnit(key, value) {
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

/* 判定 local 区的存储变更里，哪些不是本页自己写的。
   chrome.storage.onChanged 对「写入者自己」也会触发（广播给所有扩展页面），
   不过滤回声的话，本页每次保存都会引发一次无意义的重载。
   判定依据就是写入缓存：值内容与最近一次落盘的 JSON 一致 → 自己写的回声。
   删除事件（newValue 缺席）无法与缓存比对，一律视为外部 ——
   误判的代价只是一次幂等的重载，不会形成回环（重载本身不写存储）。 */
export function externalLocalKeys(changes) {
  const ext = [];
  for (const [key, ch] of Object.entries(changes || {})) {
    const nv = ch?.newValue;
    if (!nv) {
      if (isEngineKey(key)) ext.push(key);
      continue;
    }
    const s = SIMPLE_SECTIONS.find((name) => sectionKey(name) === key);
    if (s && JSON.stringify(nv.v) !== lastJSON[s]) ext.push(key);
  }
  return ext;
}

// 读全部本地记录 { 'monk.settings.v1': {v,updatedAt}, 'monk.groups.v1': {...}, ... }
export async function loadUnits() {
  const keys = SIMPLE_SECTIONS.map(sectionKey);
  const got = await kvGet(keys);
  const units = {};
  for (const s of SIMPLE_SECTIONS) {
    const rec = got[sectionKey(s)];
    if (rec) units[sectionKey(s)] = rec;
  }
  return units;
}

export function unitKeyOf(section) {
  return sectionKey(section);
}

// 写单条记录（从网盘恢复时直接落盘）
export async function saveUnit(key, rec) {
  if (!key || !rec) return;
  await kvSet({ [key]: rec });
  cacheUnit(key, rec.v);
  noteStamp(key, rec.updatedAt);
}

export async function removeUnit(key) {
  await kvRemove([key]);
  delete lastStamp[key];
}

// 批量删除（恢复时清掉本机多出来的记录，一次 kvRemove 而不是 N 次）
export async function removeUnits(keys) {
  const list = (keys || []).filter(Boolean);
  if (!list.length) return 0;
  await kvRemove(list);
  for (const key of list) delete lastStamp[key];
  return list.length;
}

// 读全部分段（逻辑视图）——1.6.0 起所有段形状一致，groups 不再特殊处理
export async function loadSections() {
  const units = await loadUnits();
  const out = {};
  for (const s of SIMPLE_SECTIONS) out[s] = units[sectionKey(s)] || null;
  return out;
}

/* ---------- 一次性迁移：老 groupidx + group.<id> 分片 → 一条 monk.groups.v1 ----------
   仅当检测到老键时触发；整段化后这些键不再产生。迁移前整包备份到
   monk.migrate.backup.v1，任一步失败都回滚，绝不静默丢数据。
   卡片墓碑在迁移时应用一次（把已删的卡从数组里剔掉），随后墓碑键也删除。 */
async function migrateShardsToGroups() {
  const probe = await kvGet([GROUP_INDEX_KEY, SITE_TOMBS_KEY]);
  const all = await kvAll();
  const shardKeys = Object.keys(all)
    .filter((k) => k.startsWith(GROUP_PREFIX) && k.endsWith(GROUP_SUFFIX));
  const hasShards = shardKeys.length > 0 || !!probe[GROUP_INDEX_KEY] || !!probe[SITE_TOMBS_KEY];
  if (!hasShards) return false;

  const idxIds = Array.isArray(probe[GROUP_INDEX_KEY]?.v)
    ? probe[GROUP_INDEX_KEY].v.map(String) : [];
  const ordered = [...idxIds];
  for (const k of shardKeys) {
    const id = idFromGroupKey(k);
    if (!ordered.includes(id)) ordered.push(id); // 索引外的残留也收进来，宁多勿丢
  }
  const shards = await kvGet(shardKeys);
  const tombSet = new Set(Object.keys(probe[SITE_TOMBS_KEY]?.v || {}));
  const groups = [];
  for (const id of ordered) {
    const g = shards[groupKey(id)]?.v;
    if (!g || typeof g !== 'object') continue;
    // 应用老卡片墓碑：删掉的卡不再带过来
    if (tombSet.size && Array.isArray(g.sites)) {
      groups.push({ ...g, sites: g.sites.filter((s) => s && s.id && !tombSet.has(String(s.id))) });
    } else {
      groups.push(g);
    }
  }

  // 1) 整包备份原始数据（含墓碑），供人工回捞
  await kvSet({
    [MIGRATE_BACKUP_KEY]: {
      at: Date.now(), source: 'group-shards-1.6.0',
      index: probe[GROUP_INDEX_KEY] || null,
      siteTombs: probe[SITE_TOMBS_KEY] || null,
      shards
    }
  });

  // 2) 写整段，时间戳取所有分片里最新的（保持合并顺序语义）
  let stamp = probe[GROUP_INDEX_KEY]?.updatedAt || 0;
  for (const k of shardKeys) stamp = Math.max(stamp, shards[k]?.updatedAt || 0);
  await kvSet({ [sectionKey('groups')]: { v: groups, updatedAt: stamp || Date.now() } });

  // 3) 读回自检：分组数一致才算成功
  const check = await kvGet([sectionKey('groups')]);
  if ((check[sectionKey('groups')]?.v || []).length !== groups.length) {
    console.error('分组整段迁移自检失败，已回滚');
    await kvRemove([sectionKey('groups')]);
    return false;
  }

  // 4) 成功才删老键
  await kvRemove([GROUP_INDEX_KEY, SITE_TOMBS_KEY, ...shardKeys]);
  return true;
}

export async function loadData() {
  // 升级迁移：老分片 → 整段（只在存在老键时动手，正常启动零开销）
  await migrateShardsToGroups();

  const units = await loadUnits();
  stampsOf(units); // 记录乐观锁基准：这些是「本页已知」的最新状态
  const legacyBlob = (await kvGet([LEGACY_KEY]))[LEGACY_KEY];

  if (!Object.keys(units).length && !legacyBlob) {
    // 全新安装也要立刻落盘：固定默认分组的随机 id，stats/dock 等引用依赖 id 跨会话稳定。
    // 时间戳必须为 0：这份「空默认值」不能比别的设备真实数据更新。
    const data = normalize(null);
    await saveData(data, 0);
    remember(data);
    return data;
  }

  const raw = {};
  for (const s of SIMPLE_SECTIONS) {
    if (units[sectionKey(s)]) raw[s] = units[sectionKey(s)].v;
  }
  if (legacyBlob && typeof legacyBlob === 'object' && !Array.isArray(legacyBlob)) {
    for (const [k, v] of Object.entries(legacyBlob)) {
      if (raw[k] === undefined) raw[k] = v;
    }
  }

  const data = normalize(raw);

  // 老单 blob 迁完即删；分组整段若由 blob 补出，落一次盘
  if (legacyBlob) {
    await kvSet({ [MIGRATE_BACKUP_KEY]: { at: Date.now(), source: LEGACY_KEY, data: legacyBlob } });
    await kvRemove([LEGACY_KEY]);
  }
  if (!units[sectionKey('groups')]) {
    await kvSet({ [sectionKey('groups')]: { v: data.groups, updatedAt: 0 } });
  }

  remember(data);
  return data;
}

// stamp：本次落盘使用的时间戳。默认取当前时间；首次安装传 0。
// 返回变更的**存储键**。
/* ---------- 落盘乐观锁（1.5.0 真机回滚事故的根治） ----------
   persist 是「整段写入」。如果这一页的内存陈旧（另一台设备刚同步来数据、
   或刚被「从云端覆盖」，本页还没重载完），这次写入会把新数据整体盖回旧版，
   还带着新时间戳。修法：写盘前重读这些键的当前 updatedAt；只要有一个比本页
   已知基准新，就判定「存储已被别人更新」—— 本次整体放弃，广播
   fl:store-conflict 让页面重载。基准在 loadData / saveUnit / saveData 维护。 */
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

// 把「diff 出变更计划」与「提交」拆开：冲突检查必须发生在缓存被污染之前。
// 1.6.0 整段化后九段形状一致——没有分片索引、没有墓碑，diff 就是逐段比 JSON。
function buildSavePlan(data, stamp) {
  const changed = [];
  const writes = {};
  const updates = [];
  for (const s of SIMPLE_SECTIONS) {
    const json = JSON.stringify(data[s]);
    if (json === lastJSON[s]) continue; // 没变就不写，保持原 updatedAt
    const key = sectionKey(s);
    changed.push(key);
    writes[key] = { v: data[s], updatedAt: stamp };
    updates.push({ s, json });
  }
  return { changed, writes, updates };
}

function applySavePlan(p) {
  for (const { s, json } of p.updates) lastJSON[s] = json;
}

export async function saveData(data, stamp = Date.now()) {
  const plan = buildSavePlan(data, stamp);
  if (!plan.changed.length) return [];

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

  for (const k of plan.changed) noteStamp(k, stamp);
  if (Object.keys(plan.writes).length) await kvSet(plan.writes);
  return plan.changed; // 变更的存储键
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

/* 新标签页「上次选中的分组」：本机键，不进快照。
   和 popupconf 同理 —— 各设备的分组布局允许不一样，这是使用习惯，不是要同步的数据。
   1.6.2：刷新/关页后回到用户上次看的组，而不是永远回第一组。 */
const LAST_GROUP_KEY = 'monk.lastgroup.v1';

export async function loadLastGroupId() {
  const raw = (await kvGet([LAST_GROUP_KEY]))[LAST_GROUP_KEY];
  return String(raw?.id || raw || '');
}

export async function saveLastGroupId(id) {
  await kvSet({ [LAST_GROUP_KEY]: { id: String(id || ''), savedAt: Date.now() } });
}

/* 1.6.4 纯文字开关：弹窗也要遵守同一个独立开关。
   只读 settings 一段，不触发 loadData 的整份默认值落盘/迁移。 */
export async function loadTextOnlyIcons() {
  const units = await loadUnits();
  return normalizeSettings(units[sectionKey('settings')]?.v).siteTextOnly === true;
}

/* 弹窗用的轻量分组列表：只要 id/名字/已有网址（查重用）。
   直接读整段 groups 记录，不动其它段。 */
export async function loadGroupList() {
  const units = await loadUnits();
  const groups = units[sectionKey('groups')]?.v || [];
  return groups.map((g) => ({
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
