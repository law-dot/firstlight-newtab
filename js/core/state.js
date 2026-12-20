// 全局共享状态：所有 feature 模块读写同一个 state，避免层层传参
import { saveData, saveLastGroupId } from './store.js';
import { toast } from './utils.js';

export const state = {
  data: null,               // loadData() 后的完整数据（groups/settings/todos/dock/events）
  activeGroupId: null,
  editMode: false,
  dragSiteId: null,
  dragFromGroupId: null,
  dragGroupId: null,        // 非 null 表示正在拖分组调序（1.2.7）
  dragDockIndex: null,      // 非 null 表示从 dock 拖出来的
  bgUrl: null,              // 当前壁纸的 objectURL
  currentCredit: '',
  onlineFailNotified: false,
  manualIndex: 0,
  idleTimer: null,
  idleActive: false,
  lastActivityAt: Date.now(),
  lastWakeAt: 0,
  edgeTimer: null,
  drawerLeaveTimer: null,
  drawerHovered: false,
  sideAutoOpened: false,
  /* 搜索建议 */
  suggestTimer: null,
  suggestItems: [],         // 扁平列表，每项带 { type, title, url, badge?, favicon? }
  suggestSections: [],      // [{ label, items }] 分组视图
  suggestIndex: -1,         // 键盘选中项在 suggestItems 里的 index
  /* 货币汇率缓存 */
  rateCache: null,
  /* 对话框上下文 */
  siteCtx: { groupId: null, siteId: null },
  groupCtx: { groupId: null }
};

export function persist() {
  // U 盘式备份：本地保存就是保存到 chrome.storage.local，不再自动推网盘。
  // 备份是用户在设置里点「保存到网盘」的显式动作。
  return saveData(state.data)
    .catch(() => toast('保存失败'));
}

/* 切换当前分组的唯一入口（1.6.2）。
   只在本机记一笔「上次看的组」，不碰 state.data、不触发整份落盘：
   - activeGroupId 是 UI 游标，不是要同步的数据，单独存本机键 monk.lastgroup.v1；
   - 各设备分组布局允许不同，所以它不进网盘快照；
   - 记不住也不影响功能（下次回落第一组），失败静默。 */
export function setActiveGroup(id) {
  state.activeGroupId = id ?? null;
  const remember = id ?? '';
  if (remember !== lastRememberedGroup) {
    lastRememberedGroup = remember;
    saveLastGroupId(remember).catch(() => {});
  }
}
let lastRememberedGroup = null;

/* 1.6.3 纯文字首字模式：所有「装站点图标」的入口都问这一处。
   只认 siteMode=text；老备份里没有这个值时 normalizeSettings 会回落到 detail。 */
export function textOnlyIcons() {
  return state.data?.settings?.siteMode === 'text';
}

/* 从网盘恢复 / 本机其它窗口改了数据：整份接收，不顶回旧值。
   1.5.6 及以前这里按 wallpaperAt / isRecentLocalWrite 把本页的壁纸塞回
   next，再 persist() 一次；persist 写的是 state.data（旧数据），于是刚
   恢复的天气城市被旧城市整段盖回存储 —— 用户看到的就是「城市没同步过来」。
   U 盘模型里恢复是明确的整包替换，没有任何字段需要保留。 */
export function adoptRemoteData(next) {
  state.data = next;
  // 恢复后当前分组可能已经不存在，指回第一组，避免卡片区空白。
  // 走 setActiveGroup 顺手把失效的记忆纠正过来，下次刷新不会因为旧 id 再回落。
  if (!next?.groups?.some((g) => g.id === state.activeGroupId)) {
    setActiveGroup(next?.groups?.[0]?.id ?? null);
  }
  return next;
}
