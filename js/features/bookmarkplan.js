// 浏览器书签树 → 待导入分组计划（纯函数，不碰 DOM / 扩展 API）
// 每个「含书签的文件夹」各建一个分组；子目录不再拍平进父组，
// 分组名直接沿用该目录在浏览器里的原名（如「开发」「接口文档」）。
// 完整路径只放在 display 里，供预览列表区分不同位置下的同名目录。
// 浏览器根节点（书签栏 / 其他收藏夹）本身不算一层路径，
// 它们下面直接散放的书签单独进一个「收藏夹栏 / 其他收藏夹」组。

const SEP = '·';
const FALLBACK = '未命名';

function nameOf(title, fallback = FALLBACK) {
  const t = String(title || '').replace(/\s+/g, ' ').trim();
  return t || fallback;
}

function collectDirect(node, items) {
  for (const child of node.children || []) {
    if (child && child.url) items.push({ title: child.title || '', url: child.url });
  }
}

function pushGroup(plan, node, path, items, loose, scope = '') {
  if (!items.length) return;
  const display = [...(scope ? [scope] : []), ...path].join(' / ');
  plan.push({
    // Chrome/Edge 的 node.id 天然唯一；兜底键再带序号，防无 id 的挂具撞车
    key: node.id != null ? String(node.id) : `${loose ? 'loose' : 'folder'}:${display}#${plan.length}`,
    name: path[path.length - 1] || FALLBACK,
    display,
    from: path.length > 1 ? path.slice(0, -1).join(SEP) : scope,
    items,
    loose: !!loose
  });
}

function walkFolder(node, path, plan, scope) {
  const items = [];
  collectDirect(node, items);
  pushGroup(plan, node, path, items, false, scope);

  for (const child of node.children || []) {
    if (!child || child.url || !Array.isArray(child.children) || !child.children.length) continue;
    walkFolder(child, [...path, nameOf(child.title)], plan, scope);
  }
}

export function planFromTree(tree) {
  const plan = [];
  const roots = Array.isArray(tree) ? tree : [];

  for (const root of roots) {
    for (const container of root.children || []) {
      if (!container || !Array.isArray(container.children)) continue;

      const scope = nameOf(container.title, '收藏夹');

      // 容器直属的散书签：一个容器一个组，不混进别的容器
      const loose = [];
      collectDirect(container, loose);
      if (loose.length) {
        pushGroup(plan, container, [scope], loose, true);
      }

      // 容器下面的文件夹才参与分组路径；容器名只进 display，避免组名冗长
      for (const child of container.children) {
        if (!child || child.url || !Array.isArray(child.children) || !child.children.length) continue;
        walkFolder(child, [nameOf(child.title)], plan, scope);
      }
    }
  }
  return plan;
}
