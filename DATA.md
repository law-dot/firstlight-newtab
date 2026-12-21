# 初见 · 数据字典

> 这份清单回答三个问题：**要存的数据有哪些、存在哪里、哪些进网盘快照**。
> 它已落地为 `js/core/schema.js`：数据定义只写一处，本文是它的人类可读版。
> 依据：`js/core/store.js`、`js/core/sync.js`、`newtab.html`、`js/features/settings.js` 的实际代码，逐字段核对。

---

## 一、存储位置总览

> **1.6.0 起**：放弃浏览器账号同步（`storage.sync`），存储后端是 `chrome.storage.local` +
> `unlimitedStorage` 权限，**没有 8KB 单条上限**。数据从「分片 + 索引 + 墓碑」改为
> **9 段整段存储**——一段一条记录，全部进快照。

| 位置 | 技术 | 装什么 | 进网盘快照？ |
|---|---|---|---|
| 主数据 | `chrome.storage.local`，9 个 `monk.<段>.v1` 整段键 | 设置、开关、收藏、待办…… | **是**（9 段各一条） |
| 自定义壁纸原图 | `settings.wallpaper.data`，压缩后的 JPEG dataURL | 用户上传的图 | **是**（随 settings 段整包走，1.6.0 起） |
| 壁纸运行缓存 | IndexedDB，库 `monk` / 表 `files`，键 `wallpaper` / `online:*` | 二进制 blob（本机缓存） | **否**（可从 dataURL 或网址重建） |
| 本机键 | `chrome.storage.local`，`monk.<名>.v1` | 网盘凭据、队列、缓存等 | **否** |
| 网盘 | WebDAV 单文件 `fl-snapshot.json`（ver 3） | 上面「主数据」的整包拷贝 | —（它本身就是备份） |

预览环境（普通网页无扩展 API）下 `storage.local` 退回 `localStorage`，字段结构不变。

**快照边界的确切规则**（`schema.js` 的 `isSnapshotKey()`）：9 个整段键之外的全部不进。
老版本（≤1.5.7）的 `monk.groupidx.v1` / `monk.group.<id>.v1` / `monk.sitetombs.v1` 是
历史格式，升级时一次性迁移成整段后删除，不再进快照；ver 2 的老快照仍可恢复（恢复后自动迁移）。

---

## 二、`settings` 段：设置填写项 + 开关状态

存储键：`monk.settings.v1`，值是**一个大对象**（下面所有字段挤在同一条记录里）。
这就是为什么"城市"看不见——它只是这个大对象里的一个属性，跟着整段一起进快照，没有独立的名字。

### 2.1 设置里填写的东西（用户输入的值）

| 字段 | 含义 | 默认值 | 存放形态 | 校验 / 取值 |
|---|---|---|---|---|
| `engine` | 默认搜索引擎 | `baidu` | 枚举 | 下拉选择 |
| `customEngine` | 自定义搜索地址 | `''` | 文本 | 留空则用预设 |
| `customWallpaperUrl` | 自选壁纸网站/图片地址 | `''` | URL | 仅在 `onlineSource=custom` 时用 |
| `weatherCity` | **天气城市** | `''` | 文本 | 留空 = 不取天气 |
| `weatherSource` | 天气接口源 | `open-meteo` | 枚举 | `open-meteo` / `wttr` / `custom` |
| `customWeatherUrl` | 自定义天气接口 | `''` | URL | 支持 `{city}` 占位 |
| `idleMinutes` | 待机触发时长 | `10` | 数值 | `0` 关 / `-1` 常开 / `0.5`~`30` 分 |
| `hotkeys` | 快捷键映射 | `{}` | 对象 | 用户录制，冲突提示 |
| `pomodoro.work` | 番茄钟专注时长 | `25` | 数值 | 1–180 分 |
| `pomodoro.shortBreak` | 短休息 | `5` | 数值 | 1–60 分 |
| `pomodoro.longBreak` | 长休息 | `15` | 数值 | 1–60 分 |
| `pomodoro.longBreakEvery` | 几轮后长休 | `4` | 数值 | 1–12 轮 |

### 2.2 开关状态（枚举 / 布尔）

| 字段 | 含义 | 默认值 | 取值 |
|---|---|---|---|
| `theme` | 主题 | `auto` | `auto` / `light` / `dark` |
| `accent` | 强调色 | `''` | 空 = 默认紫；预设色板或自定义 |
| `fxMode` | 天气动效 | `always` | `off` / `idle` / `always` |
| `todoMode` | 待办栏形态 | `fab` | `fab` / `docked` / `hidden` |
| `dockMode` | Dock 模式 | `auto` | `auto` / `manual` / `off` |
| `siteMode` | 网站卡片 | `detail` | `standard`（只看名字）/ `detail`（名字+简介）/ `circle`（1.6.5 圆形极简：88px 圆 + 下方网站名）。横版两档统一 2.4:1 |
| `siteTextOnly` | 纯文字开关（1.6.4） | `false` | `true` = 不取图标、只用首字；与 `siteMode` 三档都独立，圆形极简的圆里也遵守 |
| `viewMode` | 标准/极简视图 | `standard` | `standard` / `minimal` |
| `layout` | 卡片布局 | `standard` | `compact` / `standard` / `comfortable` |
| `onlineMode` | 在线壁纸切换 | `daily` | `daily` / `rotate` / `interval` |
| `onlineInterval` | 定时切换间隔 | `30` | `10` / `30` / `60` 分 |
| `onlineSource` | 在线壁纸来源 | `auto` | `auto` / `bing` / `custom` |
| `wallpaperScene` | 壁纸题材 | `nature` | `nature` / `any` |
| `edgeSettings` | 靠右边缘打开设置 | `true` | 布尔 |
| `idleTicker` | 待机跑马灯 | `true` | 布尔 |
| `sideCollapsed` | 侧栏收起 | `true` | 布尔 |
| `dockBlocked` | Dock 屏蔽的站点 id | `[]` | id 数组 |
| `pomodoro.autoNext` | 自动进入下一段 | `true` | 布尔 |
| `pomodoro.soundOn` | 番茄钟提示音 | `true` | 布尔 |

### 2.3 复合对象 / 运行时缓存（同在 settings 段）

| 字段 | 含义 | 默认值 | 备注 |
|---|---|---|---|
| `wallpaper.type` | 壁纸类型 | `online` | `color` / `preset` / `image` / `online` |
| `wallpaper.value` | 壁纸值 | `''` | 颜色值 / 预设 id / 图片地址 |
| `wallpaper.data` | 自定义壁纸图片 | `''` | 压缩 JPEG 的 dataURL，随快照备份（1.6.0 起） |
| `wallpaper.blur` | 模糊半径 | `12` | 0–40 px |
| `wallpaper.online` | 当前在线图信息 | 无 | `{source, sourceName, url, fetchedAt}`（缓存） |
| `weather` | **天气缓存** | `null` | 抓回的天气数据 + `fetchedAt` |
| `noCityHint` | 「没填城市」提示已弹过 | `false` | 布尔 |
| `showOnboarding` | 显示新手引导 | `true` | 布尔 |
| `onboardedV` | 已看过的引导版本 | `''` | 版本号字符串 |
| `descPromptOff` | 关掉「自动填简介」入口 | `false` | 布尔 |
| `showImportCta` | 显示「导入收藏夹」入口 | `true` | 布尔 |
| `importNoteDone` | 示例站点提示已处理 | `false` | 布尔 |

> 注意：`weather`（天气缓存）和 `wallpaper.online`（在线图信息）是**运行时抓回来的数据**，不是用户设置。它们跟着 settings 整段进快照。抽离时要单独标记成「缓存」，与用户填写项区分开。

---

## 三、收藏的标签页：分组整段

1.6.0 起**一段一条**：所有分组挤在 `monk.groups.v1` 一条记录里，没有索引、没有墓碑。
分组数量、每组站点数量都**没有上限**（本地 `unlimitedStorage`，整包快照装得下）。
删除传播靠整包快照替换——云端没有的整段在本机直接删掉，不需要墓碑。

| 键 | 内容 | 进快照？ |
|---|---|---|
| `monk.groups.v1` | 分组数组 `[{id, name, sites[]}]`（顺序即显示顺序） | 是 |

> 老格式 `monk.groupidx.v1` + `monk.group.<id>.v1` + `monk.sitetombs.v1` 只在升级时
> 一次性迁移成上面这一条：应用墓碑 → 整包备份到 `monk.migrate.backup.v1` → 写整段并自检 →
> 删老键。导入收藏夹也不再按 40 个硬拆文件夹，一个大文件夹就是一个分组。

**站点（site）字段**——即"收藏了哪些标签页"：

| 字段 | 含义 | 备注 |
|---|---|---|
| `id` | 站点 id | |
| `title` | 名称 | 最多 20 字 |
| `url` | 网址 | |
| `icon` | 图标地址 | 留空用首字母 |
| `desc` | 手动填写的简介 | 最多 120 字，优先展示 |
| `autoDesc` | 自动抓取的简介缓存 | 最多 120 字 |

---

## 四、其它数据段（各一条记录，全进快照）

| 键 | 内容 | 字段 |
|---|---|---|
| `monk.todos.v1` | 待办 | `{id, text, done, date}` |
| `monk.dock.v1` | 手动 Dock | `{groupId, siteId}` |
| `monk.events.v1` | 日历日程 | `{id, date, text, time}` |
| `monk.feeds.v1` | 订阅源配置 | `{id, kind, url, title, color}` |
| `monk.calfeeds.v1` | 订阅内容缓存 | `{[id]: {items[{date,time,text,rrule}], lastSync, error}}` |
| `monk.reading.v1` | 稍后读 | `{id, url, title, host, addedAt, readAt}`，上限 500 |
| `monk.stats.v1` | 站点点击统计 | `{[siteId]: {n, last}}`，智能 Dock 的数据源 |

---

## 五、本机专属键（**不进网盘**，鸡生蛋 + 瞬态 + 缓存）

| 键 | 内容 | 为什么不进快照 |
|---|---|---|
| `monk.syncconf.v1` | 网盘地址 / 账号 / 应用密码 / 模式 | 新机器得先知道去哪读备份；密码明文留本机 |
| `monk.popupconf.v1` | 弹窗上次选的分组 | 各机器分组布局本来就不同 |
| `monk.lastgroup.v1` | 新标签页上次选中的分组（1.6.2） | 本机使用习惯，各设备独立；刷新/关页后回到上次看的组 |
| `monk.pendingadds.v1` | 弹窗收藏的瞬态队列 | popup 与 newtab 两个运行环境间的接力，读完即删 |
| `monk.pendingreads.v1` | 弹窗「加入稍后读」队列 | 同上 |
| `monk.feedcache.v1` | RSS 条目抓取缓存 | 各机自己重抓即可 |
| `monk.iconhd.v1` | 高清图标解析结果：`{ origin: url \| null }`（1.6.8 起，1.6.9 兼容原格式） | 各机自己探测即可；`null` 表示确认没有高清，下次开页直接落首字、不再重试 |
| IndexedDB `monk/files` 的 `icon:<origin>` | 高清图标**图片本体** blob（1.6.9） | 本机缓存，不进快照；命中后 `objectURL` 直出、零网络请求。跨域读不到本体时留空，凭上一条的 URL 直接显示高清图 |
| `monk.cloudpre.v1` | 覆盖前快照（撤销票据） | 1.5.5 起撤销功能已删，键成为遗留 |
| `monk.migrate.backup.v1` | 旧版数据迁移备份 | 一次性回捞用 |
| `monk.data.v1` | 1.4.1 前的单 blob 旧格式 | 迁完即删，残留无害（`monk.groups.v1` 是 1.6.0 起的整段分组主键，**进快照**，见第三节） |

---

## 六、网盘快照格式（`fl-snapshot.json`）

```json
{
  "app": "firstlight",
  "kind": "snapshot",
  "ver": 3,
  "savedAt": 1734000000000,
  "appVer": "1.6.0",
  "records": {
    "monk.settings.v1":  { "v": { ...所有设置字段，含 wallpaper.data... }, "updatedAt": ... },
    "monk.groups.v1":    { "v": [{ "id", "name", "sites": [...] }, ...], "updatedAt": ... },
    "...": "其余 7 个数据段各一条整段记录"
  }
}
```

`backupToCloud()` 整包 PUT 覆盖；`restoreFromCloud()` 整包下载、`applySnapshot()` 先删掉本机多出的键再逐条写回——**全量覆盖语义**，所以云端没有的收藏在本机会被删掉，这是 U 盘模型预期行为。
ver 2 老快照（含分片）仍可恢复：写回后 `loadData()` 自动把分片迁移成整段，老键随即删除。

---

## 七、schema 已落地（B 阶段，1.5.7）

可执行版本在 `js/core/schema.js`，本文是它的人类可读版。每个字段只声明一次：

```
路径 / 中文名 / 归属(input|toggle|state|cache) / 类型 / 默认值 /
合法取值或范围 / UI 控件 id / 存储键 / 进不进快照
```

| 消费方 | 从 schema 派生什么 | 强制程度 |
| --- | --- | --- |
| `store.js#makeDefault()` | `settingsDefaults()` → 全部默认值 | 强：删掉手写清单 |
| `store.js#normalize()` | `normalizeSettings()` → 校验、范围、旧版迁移 | 强：非法值回落默认值 |
| `settings.js#syncSettingsUI()` | `SETTINGS_FIELDS[].ui` → 21 个简单控件回填 | 强：新增 UI 字段只改字典 |
| `sync.js` | `SNAPSHOT` + `isSnapshotKey()` → 文件名、版本、快照边界 | 强：本机键进不了快照 |
| `tests/schema.mjs` | 字典自检 + 与 `newtab.html` 的控件 id 对齐 | 强：写错 id 测试就红 |

其它段（分组、待办、Dock、日程、订阅、稍后读、统计）的条目字段在 `ITEM_FIELDS` 里集中登记；它们的逐条清洗仍在 `store.js` 各段函数里，暂未改成字典驱动——新增这类字段时**两处都要改**。

已确认的边界：

- `weather` 与 `wallpaper.online` 标为 `cache`，不是用户设置，但仍随 settings 整段进快照（U 盘整包语义）。
- `wallpaper.data` 是用户上传图的 dataURL，随 settings 进快照；IndexedDB 里的 blob 只是本机缓存，换机靠 dataURL 重建。
- `monk.cloudpre.v1` / `monk.migrate.backup.v1` 等遗留键不进快照；`cloudpre` 的读写函数已删（撤销功能在 1.5.5 就取消了）。
- 本机多窗口监听仍会重渲染页面，但 `app.js` 不再把本页旧数据顶回去；整包接收统一走 `state.adoptRemoteData()`。
- 1.6.0 数据整段化：9 段各一条，无分片/索引/墓碑；老分片升级时一次性迁移并留备份。

---

*清单版本：对照代码 1.6.0 · 更新日期 2026-12-19*
