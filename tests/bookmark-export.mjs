/* 回归：把初见分组导出到浏览器收藏夹。
   一个分组 = 一个子目录，卡片 = 书签；重复导出只补新增，不重建、不重复。
   跑法：node tests/bookmark-export.mjs */
import assert from 'node:assert/strict';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`); }
  else { fail += 1; console.log(`  ✗ ${name} ${extra}`); }
};

const { planExport, exportToBookmarks } = await import('../js/features/bookmarkexport.js');
const { state } = await import('../js/core/state.js');

console.log('[1] 分组 → 子目录计划');
const groups = [
  { name: '工作', sites: [
    { title: 'GitHub', url: 'https://github.com' },
    { title: '知乎', url: 'https://zhihu.com' }
  ] },
  { name: '开发', sites: [
    { title: 'GitHub again', url: 'https://github.com/' },
    { title: 'GitHub dup', url: 'https://github.com' },
    { title: 'MDN', url: 'https://developer.mozilla.org' }
  ] },
  { name: '空组', sites: [] },
  { name: '无效', sites: [{ title: 'x', url: 'ftp://x.com' }] },
  { name: '工作', sites: [{ title: '新工作', url: 'https://new.example' }] }
];
const existing = [
  { id: 'f1', title: '工作', children: [{ url: 'https://github.com' }] },
  { id: 'f2', title: '其他', children: [] }
];
const ops = planExport(groups, existing);
ok('生成 3 个待办目录', ops.folders.length === 3, JSON.stringify(ops.folders.map((f) => f.name)));
ok('同名目录自动加序号', ops.folders.map((f) => f.name).join(',') === '工作,开发,工作 2');
ok('空组与无效网址组不建目录',
  !ops.folders.some((f) => f.name === '空组' || f.name === '无效'));
ok('浏览器里已有的同名目录被复用',
  ops.folders[0].create === false && ops.folders[0].id === 'f1');
ok('新目录标记 create', ops.folders[1].create === true && ops.folders[1].id === null);

console.log('\n[2] 书签增量、去重、清洗');
ok('已有书签不再添加',
  ops.folders[0].adds.length === 1 && ops.folders[0].adds[0].title === '知乎',
  JSON.stringify(ops.folders[0].adds));
ok('组内重复网址只留一条',
  ops.folders[1].adds.length === 2 &&
  ops.folders[1].adds.map((a) => a.title).join(',') === 'GitHub again,MDN',
  JSON.stringify(ops.folders[1].adds));
ok('第三条同名目录整体是新目录', ops.folders[2].adds.length === 1);
ok('所有导出网址都是 http(s)',
  ops.folders.every((f) => f.adds.every((a) => /^https?:/i.test(a.url))));

console.log('\n[3] 再导一次不重复');
const after = [
  { id: 'f1', title: '工作', children: [
    { url: 'https://github.com' }, { url: 'https://zhihu.com' }
  ] },
  { id: 'f3', title: '开发', children: [
    { url: 'https://github.com' }, { url: 'https://developer.mozilla.org' }
  ] },
  { id: 'f4', title: '工作 2', children: [{ url: 'https://new.example' }] },
  { id: 'f2', title: '其他', children: [] }
];
ok('全部同步完就不产生任何操作', planExport(groups, after).folders.length === 0);

console.log('\n[4] 只补新增书签');
const partial = planExport(groups, [
  { id: 'f1', title: '工作', children: [{ url: 'https://github.com' }] },
  { id: 'f3', title: '开发', children: [
    { url: 'https://github.com' }, { url: 'https://developer.mozilla.org' }
  ] },
  { id: 'f4', title: '工作 2', children: [{ url: 'https://new.example' }] }
]);
ok('只补工作组的知乎', partial.folders.length === 1 && partial.folders[0].adds[0].title === '知乎');
ok('复用已有目录', partial.folders[0].create === false && partial.folders[0].id === 'f1');

console.log('\n[5] 缺协议的网址自动补全');
const bare = planExport([{ name: '补全', sites: [{ title: 'E', url: 'example.com' }] }], []);
ok('变成 https', bare.folders.length === 1 && /^https:\/\/example\.com/.test(bare.folders[0].adds[0].url));

console.log('\n[6] 模拟真实 chrome.bookmarks 写入');
globalThis.document = {
  querySelector: () => ({ textContent: '', className: '', classList: { add() {}, remove() {} } }),
  createElement: () => ({ id: '', className: '', textContent: '', style: {} }),
  body: { append() {} }
};
let seq = 0;
const node = (o) => ({ id: `n${++seq}`, ...o });
const bar = node({ title: '收藏夹栏', children: [node({ title: '老书签', url: 'https://old.example' })] });
const rootNode = node({ title: '', children: [bar] });
const findNode = (id) => {
  const walk = (n) => n.id === id ? n : (n.children || []).map(walk).find(Boolean);
  return walk(rootNode) || null;
};
globalThis.chrome = {
  bookmarks: {
    getTree: async () => [rootNode],
    getChildren: async (id) => findNode(id)?.children || [],
    create: async (o) => {
      const made = node({ ...o, children: [] });
      findNode(o.parentId)?.children.push(made);
      return made;
    }
  }
};
state.data = { groups: [{ name: '工作', sites: [
  { title: 'GitHub', url: 'https://github.com' },
  { title: '知乎', url: 'https://zhihu.com' }
] }] };

const first = await exportToBookmarks();
ok('首次导出建「初见」目录并写入书签',
  first && first.folders === 1 && first.added === 2, JSON.stringify(first));
const rootFolder = bar.children.find((n) => n.title === '初见');
ok('浏览器里出现同名子目录', !!rootFolder && !!rootFolder.children.find((n) => n.title === '工作'));
const groupFolder = rootFolder?.children.find((n) => n.title === '工作');
ok('卡片变成书签', groupFolder?.children.length === 2);
const second = await exportToBookmarks();
ok('再次导出不重复', second && second.folders === 0 && second.added === 0, JSON.stringify(second));

assert.equal(fail, 0, `${fail} 项未通过`);
console.log(`\n结果：${pass}/${pass + fail} 通过`);
