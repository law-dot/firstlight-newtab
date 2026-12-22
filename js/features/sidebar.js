// 左侧分组抽屉 + 网站卡片网格 + 分组/网站对话框 + 站点拖拽排序（卡片换位 / 跨组移动 / 分组调序）
import { state, persist, setActiveGroup, textOnlyIcons } from '../core/state.js';
import {
  $, toast, normalizeUrl, hostOf, installIcon, clearDropMarks
} from '../core/utils.js';
import { uid } from '../core/store.js';
import { renderDock, trackSiteUse } from './dock.js';
import { fallbackDesc, watchCard, resetDescObserver } from './sitedesc.js';
import { bookmarksAvailable, openImportDialog, syncImportNote } from './bookmarkimport.js';
import { renderAll } from '../app.js';

export function renderTabs() {
  const tabs = $('#tabs');
  tabs.textContent = '';

  state.data.groups.forEach((group) => {
    const el = document.createElement('div');
    el.className = 'tab' + (group.id === state.activeGroupId ? ' active' : '');
    el.dataset.id = group.id;

    const name = document.createElement('span');
    name.className = 'tab-name';
    name.textContent = group.name;

    const count = document.createElement('span');
    count.className = 'tab-count';
    count.textContent = String(group.sites.length);

    el.append(name, count);

    if (state.editMode) {
      const rename = document.createElement('button');
      rename.className = 'tab-act';
      rename.type = 'button';
      rename.textContent = '✎';
      rename.title = '重命名分组';
      rename.onclick = (e) => {
        e.stopPropagation();
        openGroupDialog(group);
      };

      const del = document.createElement('button');
      del.className = 'tab-act';
      del.type = 'button';
      del.textContent = '✕';
      del.title = '删除分组';
      del.onclick = (e) => {
        e.stopPropagation();
        removeGroup(group.id);
      };

      el.append(rename, del);
    }

    el.onclick = (e) => {
      if (e.target.closest('.tab-act')) return;
      setActiveGroup(group.id);
      renderTabs();
      renderGrid();
    };

    // 1.2.7：编辑态拖分组调整左右顺序（卡片拖到分组上是另一条路，见下面 dragover 分流）
    el.draggable = state.editMode;
    if (state.editMode) el.title = '拖拽调整分组顺序';
    el.addEventListener('dragstart', (e) => {
      if (!state.editMode) return;
      state.dragGroupId = group.id;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', group.id);
      el.classList.add('dragging');
    });
    el.addEventListener('dragend', () => {
      el.classList.remove('dragging');
      state.dragGroupId = null;
      clearDropMarks();
    });

    el.addEventListener('dragover', (e) => {
      if (state.dragGroupId) {
        // 正在拖分组：其他分组上方显示插入线
        if (state.dragGroupId === group.id) return;
        e.preventDefault();
        const rect = el.getBoundingClientRect();
        const after = e.clientY > rect.top + rect.height / 2;
        el.classList.toggle('drop-before', !after);
        el.classList.toggle('drop-after', after);
        return;
      }
      if (!state.dragSiteId) return;
      e.preventDefault();
      el.classList.add('drop-over');
    });
    // 指针从卡片移到自己的子元素（图标、名字）时也会触发 dragleave，
    // 不判 relatedTarget 的话插入线会一路闪
    el.addEventListener('dragleave', (e) => {
      if (e.relatedTarget && el.contains(e.relatedTarget)) return;
      el.classList.remove('drop-over', 'drop-before', 'drop-after');
    });
    el.addEventListener('drop', (e) => {
      if (state.dragGroupId) {
        e.preventDefault();
        const rect = el.getBoundingClientRect();
        const after = e.clientY > rect.top + rect.height / 2;
        clearDropMarks();
        moveGroup(state.dragGroupId, group.id, after);
        return;
      }
      if (!state.dragSiteId) return;
      e.preventDefault();
      el.classList.remove('drop-over');
      moveSite(state.dragFromGroupId, state.dragSiteId, group.id, group.sites.length);
    });

    tabs.append(el);
  });

  const add = document.createElement('button');
  add.className = 'tab-add';
  add.type = 'button';
  add.textContent = '+';
  add.title = '新建分组';
  add.onclick = () => openGroupDialog(null);
  tabs.append(add);
}

export function currentGroup() {
  return state.data.groups.find((g) => g.id === state.activeGroupId) || state.data.groups[0];
}

/* 网站卡片显示形态：standard 只看名字 / detail 名字+简介 / circle 圆形极简。
   横版两档统一 2.4:1；circle 是 88px 圆 + 下方网站名，没有简介和卡片外框。
   纯文字是旁边的独立开关（siteTextOnly），只决定图标位要不要取图标——
   三档都能叠「不取图标 + 首字」，circle 的圆里也一样。 */
export function applySiteMode() {
  const raw = state.data.settings.siteMode;
  const mode = raw === 'standard' || raw === 'circle' ? raw : 'detail';
  document.body.classList.toggle('site-detail', mode === 'detail');
  document.body.classList.toggle('site-circle', mode === 'circle');
}

/* 布局密度：compact 紧凑 / standard 标准 / comfortable 宽松，影响卡片间距与高度 */
export function applyLayout() {
  const layout = state.data.settings.layout || 'standard';
  document.body.classList.toggle('layout-compact', layout === 'compact');
  document.body.classList.toggle('layout-comfortable', layout === 'comfortable');
}

/* 视图档位：standard 标准 / minimal 极简。极简只隐藏收藏卡片区 #grid，
   其余（搜索、壁纸、时钟、天气、Dock、待办、侧栏）全部保留——
   这些在设置里都能独立开关，唯独卡片区不能，所以用「模式」包装一个总开关。 */
export function applyViewMode() {
  const mode = state.data.settings.viewMode === 'minimal' ? 'minimal' : 'standard';
  document.body.classList.toggle('view-minimal', mode === 'minimal');
}

export function renderGrid() {
  const grid = $('#grid');
  grid.textContent = '';
  const group = currentGroup();
  const mode = state.data.settings.siteMode;
  resetDescObserver();
  if (!group) return;

  group.sites.forEach((site) => grid.append(makeCard(site, group, mode)));
  // 首启动引导：先把「这些是示例网站」讲清楚（上方提示条），
  // 关掉之后缩成卡片区里的一个小格子，导入过一次就彻底收起。
  const noteShown = syncImportNote();
  if (!noteShown && state.data.settings.showImportCta !== false && bookmarksAvailable()) {
    grid.append(makeImportTile());
  }
  grid.append(makeAddTile(group));
}

function makeCard(site, group, mode) {
  const detail = mode === 'detail';
  const card = document.createElement('a');
  card.className = 'card';
  card.href = site.url;
  card.draggable = state.editMode;
  card.dataset.id = site.id;
  card.title = `${site.title}\n${site.url}`;

  const ico = document.createElement('div');
  ico.className = 'ico';

  const name = document.createElement('div');
  name.className = 'name';
  name.textContent = site.title || hostOf(site.url);

  // 详情模式：简介永远有内容——手动 > 已抓到的 > 标题里的中文段 > 「分组名 · 域名」
  let desc = null;
  if (detail) {
    const text = fallbackDesc(site, group);
    if (text) {
      desc = document.createElement('div');
      desc.className = 'desc';
      desc.textContent = text;
    }
  }

  const acts = document.createElement('div');
  acts.className = 'acts';

  const edit = document.createElement('button');
  edit.className = 'mini';
  edit.type = 'button';
  edit.textContent = '✎';
  edit.title = '编辑';
  edit.onclick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    openSiteDialog(group.id, site);
  };

  const del = document.createElement('button');
  del.className = 'mini';
  del.type = 'button';
  del.textContent = '✕';
  del.title = '删除';
  del.onclick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    removeSite(group.id, site.id, site.title);
  };

  acts.append(edit, del);

  // 1.3.0 详情模式：左「品牌色块 .tile」+ 右「信息板 .info」；标准模式图标+名字横排。
  // 1.6.5 圆形极简：一个 .tile 圆包住图标，下面只有名字——简介根本不生成。
  // 三档都走同一个 installIcon + textOnlyIcons()，圆里是首字还是 favicon 由纯文字开关决定。
  if (mode === 'circle') {
    const tile = document.createElement('div');
    tile.className = 'tile';
    tile.append(ico);
    installIcon(ico, site, { textOnly: textOnlyIcons() });
    card.append(tile, name, acts);
  } else if (detail) {
    const tile = document.createElement('div');
    tile.className = 'tile';
    const info = document.createElement('div');
    info.className = 'info';
    tile.append(ico);
    info.append(name, ...(desc ? [desc] : []));
    installIcon(ico, site, { textOnly: textOnlyIcons() });
    card.append(tile, info, acts);
  } else {
    installIcon(ico, site, { textOnly: textOnlyIcons() });
    card.append(ico, name, ...(desc ? [desc] : []), acts);
  }

  card.addEventListener('click', (e) => {
    if (state.editMode || e.target.closest('.acts')) {
      e.preventDefault();
      return;
    }
    // 1.3.2：同步记账 + 同步新标签打开。页面不再跳走，不必等落盘；
    // window.open 留在用户手势栈里，连续点卡片也不会被弹窗拦截。
    // Dock 重绘由 trackSiteUse 在微任务里做（统计一变，Top5 与排序立刻跟着变）。
    e.preventDefault();
    trackSiteUse(site.id);
    window.open(site.url, '_blank', 'noopener');
  });

  card.addEventListener('dragstart', (e) => {
    if (!state.editMode) return;
    state.dragSiteId = site.id;
    state.dragFromGroupId = group.id;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', site.id);
    card.classList.add('dragging');
    if (document.body.classList.contains('side-collapsed')) {
      state.sideAutoOpened = true;
      document.body.classList.remove('side-collapsed');
    }
  });

  card.addEventListener('dragend', () => {
    card.classList.remove('dragging');
    state.dragSiteId = null;
    state.dragFromGroupId = null;
    clearDropMarks();
    if (state.sideAutoOpened) {
      state.sideAutoOpened = false;
      document.body.classList.add('side-collapsed');
    }
  });

  card.addEventListener('dragover', (e) => {
    if (!state.dragSiteId) return;
    e.preventDefault();
    const rect = card.getBoundingClientRect();
    const after = e.clientY > rect.top + rect.height / 2;
    card.classList.toggle('drop-before', !after);
    card.classList.toggle('drop-after', after);
  });

  card.addEventListener('dragleave', (e) => {
    if (e.relatedTarget && card.contains(e.relatedTarget)) return;
    card.classList.remove('drop-before', 'drop-after');
  });

  card.addEventListener('drop', (e) => {
    if (!state.dragSiteId) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = card.getBoundingClientRect();
    const after = e.clientY > rect.top + rect.height / 2;
    const index = group.sites.findIndex((s) => s.id === site.id);
    clearDropMarks();
    moveSite(state.dragFromGroupId, state.dragSiteId, group.id, index + (after ? 1 : 0));
  });

  // 详情模式：等这张卡真的滚进视口，再决定要不要抓简介
  if (detail) watchCard(card, site, group);

  return card;
}

function makeImportTile() {
  const btn = document.createElement('button');
  btn.className = 'card import';
  btn.type = 'button';
  btn.title = '把浏览器收藏夹里的网站搬进来';

  const ico = document.createElement('span');
  ico.className = 'imp-ico';
  ico.textContent = '⬇';

  const label = document.createElement('span');
  label.className = 'imp-label';
  label.textContent = '导入收藏夹';

  btn.append(ico, label);
  btn.onclick = () => openImportDialog();
  return btn;
}

function makeAddTile(group) {
  const btn = document.createElement('button');
  btn.className = 'card add';
  btn.type = 'button';
  btn.textContent = '+';
  btn.title = '添加网站';
  btn.onclick = () => openSiteDialog(group.id, null);
  return btn;
}

/* ================= 分组抽屉状态 ================= */
export function applySideState() {
  document.body.classList.toggle('side-collapsed', !!state.data.settings.sideCollapsed);
}

export function setSideCollapsed(collapsed) {
  state.data.settings.sideCollapsed = collapsed;
  persist();
  applySideState();
}

/* ================= 网站 / 分组对话框 ================= */
function openSiteDialog(groupId, site) {
  state.siteCtx.groupId = groupId;
  state.siteCtx.siteId = site ? site.id : null;
  $('#siteDlgTitle').textContent = site ? '编辑网站' : '添加网站';
  $('#siteTitle').value = site ? site.title : '';
  $('#siteUrl').value = site ? site.url : '';
  $('#siteIcon').value = site ? site.icon : '';
  $('#siteDesc').value = site ? site.desc || '' : '';
  $('#siteDialog').showModal();
  setTimeout(() => $('#siteUrl').focus(), 40);
}

function saveSite(e) {
  e.preventDefault();
  const title = $('#siteTitle').value.trim();
  const url = normalizeUrl($('#siteUrl').value.trim());
  const icon = $('#siteIcon').value.trim();
  const desc = $('#siteDesc').value.trim().slice(0, 120);

  if (!url) {
    toast('网址格式不正确');
    return;
  }

  const group =
    state.data.groups.find((g) => g.id === state.siteCtx.groupId) || currentGroup();

  if (state.siteCtx.siteId) {
    const site = group?.sites.find((s) => s.id === state.siteCtx.siteId);
    if (site) {
      // 网址变了：之前抓的简介失效，清空后重新抓取
      if (site.url !== url) site.autoDesc = '';
      site.title = title || hostOf(url);
      site.url = url;
      site.icon = icon;
      site.desc = desc;
    }
  } else if (group) {
    group.sites.push({
      id: uid(),
      title: title || hostOf(url),
      url,
      icon,
      desc,
      autoDesc: ''
    });
  }

  $('#siteDialog').close();
  persist();
  renderTabs();
  renderGrid(); // 新卡片重建后，详情模式会重新排队抓简介
  renderDock();
  toast('已保存');
}

function removeSite(groupId, siteId, title) {
  if (!confirm(`删除「${title || '该网站'}」？`)) return;
  const group = state.data.groups.find((g) => g.id === groupId);
  if (!group) return;
  group.sites = group.sites.filter((s) => s.id !== siteId);
  persist();
  renderTabs();
  renderGrid();
  renderDock();
}

function openGroupDialog(group) {
  state.groupCtx.groupId = group ? group.id : null;
  $('#groupDlgTitle').textContent = group ? '重命名分组' : '新建分组';
  $('#groupName').value = group ? group.name : '';
  $('#groupDialog').showModal();
  setTimeout(() => $('#groupName').focus(), 40);
}

function saveGroup(e) {
  e.preventDefault();
  const name = $('#groupName').value.trim();
  if (!name) return;

  if (state.groupCtx.groupId) {
    const group = state.data.groups.find((g) => g.id === state.groupCtx.groupId);
    if (group) group.name = name;
  } else {
    const group = { id: uid(), name, sites: [] };
    state.data.groups.push(group);
    setActiveGroup(group.id);
  }

  $('#groupDialog').close();
  persist();
  renderTabs();
  renderGrid();
  renderDock();
}

function removeGroup(groupId) {
  if (state.data.groups.length <= 1) {
    toast('至少保留一个分组');
    return;
  }
  const group = state.data.groups.find((g) => g.id === groupId);
  if (!group) return;
  if (!confirm(`删除分组「${group.name}」及其中 ${group.sites.length} 个网站？`)) return;
  state.data.groups = state.data.groups.filter((g) => g.id !== groupId);
  if (state.activeGroupId === groupId) setActiveGroup(state.data.groups[0].id);
  persist();
  renderAll();
}

/* ================= 拖拽排序 ================= */
/* 分组调序：把 dragId 挪到 targetId 的 before/after。
   先摘出再按 targetId 重新定位，避免「先前移再算下标」那类错位。 */
function moveGroup(dragId, targetId, after) {
  if (dragId === targetId) return;
  const groups = state.data.groups;
  const from = groups.findIndex((g) => g.id === dragId);
  if (from < 0) return;
  const [group] = groups.splice(from, 1);

  let at = groups.findIndex((g) => g.id === targetId);
  if (at < 0) {
    groups.splice(from, 0, group); // target 不存在：原样放回，别丢分组
    return;
  }
  if (after) at += 1;
  groups.splice(Math.max(0, Math.min(at, groups.length)), 0, group);

  state.dragGroupId = null;
  persist();
  renderTabs();
}

function moveSite(fromGroupId, siteId, toGroupId, index) {
  const from = state.data.groups.find((g) => g.id === fromGroupId);
  const to = state.data.groups.find((g) => g.id === toGroupId);
  if (!from || !to) return;

  const i = from.sites.findIndex((s) => s.id === siteId);
  if (i < 0) return;

  const [site] = from.sites.splice(i, 1);
  let at = index;
  if (from === to && i < at) at -= 1;
  at = Math.max(0, Math.min(at, to.sites.length));
  to.sites.splice(at, 0, site);

  // 如果 site 从 group A 移到 group B，dock 引用里的 groupId 同步更新
  if (fromGroupId !== toGroupId) {
    state.data.dock.forEach((d) => {
      if (d.groupId === fromGroupId && d.siteId === siteId) d.groupId = toGroupId;
    });
  }

  setActiveGroup(to.id);
  state.dragSiteId = null;
  state.dragFromGroupId = null;
  persist();
  renderTabs();
  renderGrid();
  renderDock();
}

/* ================= 事件绑定 ================= */
export function bindSidebar() {
  $('#btnCollapseSide').addEventListener('click', () => setSideCollapsed(true));
  $('#btnOpenSide').addEventListener('click', () => setSideCollapsed(false));

  $('#siteForm').addEventListener('submit', saveSite);
  $('#groupForm').addEventListener('submit', saveGroup);

  $('#grid').addEventListener('dragover', (e) => {
    if (!state.dragSiteId) return;
    e.preventDefault();
  });
  $('#grid').addEventListener('drop', (e) => {
    if (!state.dragSiteId) return;
    if (e.target.closest('.card')) return;
    e.preventDefault();
    const group = currentGroup();
    moveSite(state.dragFromGroupId, state.dragSiteId, group.id, group.sites.length);
  });

  // 拖分组到列表末尾（+ 号上方、最后一个分组之后的空隙）
  $('#tabs').addEventListener('dragover', (e) => {
    if (!state.dragGroupId) return;
    if (e.target.closest('.tab')) return;
    e.preventDefault();
  });
  $('#tabs').addEventListener('drop', (e) => {
    if (!state.dragGroupId) return;
    if (e.target.closest('.tab')) return;
    e.preventDefault();
    const from = state.data.groups.findIndex((g) => g.id === state.dragGroupId);
    if (from < 0) return;
    const [group] = state.data.groups.splice(from, 1);
    state.data.groups.push(group);
    state.dragGroupId = null;
    clearDropMarks();
    persist();
    renderTabs();
  });
}

/* ================= 鼠标靠左自动展开分组抽屉 ================= */
export function bindSidePeek() {
  const ZONE = 18;
  const LEAVE_DELAY = 320;
  let closeTimer = 0;

  const close = () => {
    closeTimer = 0;
    document.body.classList.remove('side-peek');
  };

  document.addEventListener('mousemove', (e) => {
    if (state.idleActive) {
      document.body.classList.remove('side-peek');
      return;
    }
    // 只在「已收起」状态下提供自动展开，手动展开视为用户要固定显示
    if (!state.data.settings.sideCollapsed) {
      clearTimeout(closeTimer);
      closeTimer = 0;
      document.body.classList.remove('side-peek');
      return;
    }

    if (e.clientX <= ZONE) {
      clearTimeout(closeTimer);
      closeTimer = 0;
      document.body.classList.add('side-peek');
      return;
    }

    if (!document.body.classList.contains('side-peek')) return;
    const width = document.querySelector('.side')?.getBoundingClientRect().width || 224;
    if (e.clientX <= width + 10) {
      clearTimeout(closeTimer);
      closeTimer = 0;
      return;
    }
    if (!closeTimer) closeTimer = setTimeout(close, LEAVE_DELAY);
  });

  document.addEventListener('mouseleave', () => {
    clearTimeout(closeTimer);
    closeTimer = setTimeout(close, LEAVE_DELAY);
  });

  // 收起后左上角那个小圆钮本身就是「展开」入口，悬停它也算靠边
  document.querySelector('.side-rail')?.addEventListener('mouseenter', () => {
    if (state.idleActive || !state.data.settings.sideCollapsed) return;
    clearTimeout(closeTimer);
    closeTimer = 0;
    document.body.classList.add('side-peek');
  });
}
