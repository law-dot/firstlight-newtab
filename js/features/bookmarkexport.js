// 从初见导出到浏览器收藏夹：一个分组 = 一个子目录，卡片 = 书签。
// 幂等：重复导出只补新增书签，不重建目录、不产生重复项。
// 浏览器里统一放在「书签栏 / 收藏夹栏」下的「初见」目录里。
import { state } from '../core/state.js';
import { $, toast } from '../core/utils.js';
import { cleanUrl, urlKey, titleOf, uniqueName } from './bookmarkutils.js';

const ROOT_TITLE = '初见';

export function bookmarksWritable() {
  const b = typeof chrome !== 'undefined' ? chrome.bookmarks : null;
  return !!(b && b.getTree && b.getChildren && b.create);
}

function findContainer(roots) {
  return roots.find((n) => !n.url && /书签栏|收藏夹栏|bookmarks bar/i.test(n.title || ''))
    || roots.find((n) => !n.url)
    || null;
}

/* ---------- 纯计划：groups + 现有目录 → 要建什么 ---------- */
export function planExport(groups, existingChildren = []) {
  const folders = [];
  const existing = Array.isArray(existingChildren) ? existingChildren : [];
  const existingFolders = existing.filter((n) => n && !n.url);

  // 同名分组按出现次序编号：第 1 个沿用原名，第 2 个叫「原名 2」。
  // 用出现次序而不是「撞到已有名字就往后挪」，重复导出时名字才稳定。
  const counts = new Map();

  for (const g of groups || []) {
    if (!g || !Array.isArray(g.sites) || !g.sites.length) continue;

    const base = g.name || '未命名';
    const nth = (counts.get(base) || 0) + 1;
    counts.set(base, nth);
    const name = nth === 1 ? base : uniqueName(`${base} ${nth}`, new Set());
    const found = existingFolders.find((n) => n.title === name);
    const seen = new Set();
    for (const child of found?.children || []) {
      if (child && child.url) seen.add(urlKey(child.url));
    }

    const adds = [];
    for (const s of g.sites) {
      const url = cleanUrl(s?.url);
      if (!url) continue;
      const key = urlKey(url);
      if (seen.has(key)) continue;
      seen.add(key);
      adds.push({ title: titleOf(s.title, url), url });
    }

    if (!found && !adds.length) continue; // 空组不在浏览器里造空目录
    if (found && !adds.length) continue;  // 已经是最新
    folders.push({ name, create: !found, id: found?.id || null, adds });
  }
  return { folders };
}

/* ---------- 真正写入 ---------- */
export async function exportToBookmarks() {
  if (!bookmarksWritable()) {
    toast('当前环境读不到浏览器收藏夹');
    return null;
  }
  const b = chrome.bookmarks;
  let tree;
  try {
    tree = await b.getTree();
  } catch {
    toast('读取收藏夹失败，请确认扩展有收藏夹权限');
    return null;
  }

  const roots = Array.isArray(tree?.[0]?.children) ? tree[0].children : [];
  const container = findContainer(roots);
  if (!container) {
    toast('找不到浏览器收藏夹根目录');
    return null;
  }

  try {
    let children = await b.getChildren(container.id);
    let root = children.find((n) => !n.url && n.title === ROOT_TITLE);
    if (!root) root = await b.create({ parentId: container.id, title: ROOT_TITLE });

    const groupNodes = await b.getChildren(root.id);
    for (const n of groupNodes) {
      if (n.url) continue;
      try {
        n.children = await b.getChildren(n.id);
      } catch {
        n.children = [];
      }
    }

    if (!state.data?.groups) {
      toast('还没有可导出的分组');
      return null;
    }

    const { folders } = planExport(state.data.groups, groupNodes);
    if (!folders.length) {
      toast('浏览器收藏夹里已经是最新了');
      return { folders: 0, added: 0 };
    }

    let madeFolders = 0;
    let added = 0;
    for (const f of folders) {
      let parentId = f.id;
      if (!parentId) {
        const made = await b.create({ parentId: root.id, title: f.name });
        parentId = made.id;
        madeFolders += 1;
      }
      for (const item of f.adds) {
        await b.create({ parentId, title: item.title, url: item.url });
        added += 1;
      }
    }

    toast(`已导出 ${madeFolders} 个分组、${added} 个书签`);
    return { folders: madeFolders, added };
  } catch {
    toast('导出失败，请确认扩展有收藏夹读写权限');
    return null;
  }
}

export function bindBookmarkExport() {
  $('#btnExportBm')?.addEventListener('click', () => { exportToBookmarks(); });
}
