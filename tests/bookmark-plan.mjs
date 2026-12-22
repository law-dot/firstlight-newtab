/* 回归：浏览器收藏夹导入要按子目录自动分组。
   旧逻辑把顶层文件夹下的所有层递归拍平进一个组，子目录全丢；
   现在每个含书签的文件夹（含各级子目录）各自成组。
   跑法：node tests/bookmark-plan.mjs */
import assert from 'node:assert/strict';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`); }
  else { fail += 1; console.log(`  ✗ ${name} ${extra}`); }
};

const bm = (id, title, url) => ({ id, title, url });
const folder = (id, title, children = []) => ({ id, title, children });

const { planFromTree } = await import('../js/features/bookmarkplan.js');

console.log('[1] 多层书签树解析');
const tree = [{
  id: 'root', title: '', children: [
    folder('bar', '收藏夹栏', [
      bm('l1', '散一', 'https://loose1.com'),
      folder('work', '工作', [
        bm('w0', '工作首页', 'https://work.example'),
        folder('dev', '开发', [
          bm('d1', 'GitHub', 'https://github.com'),
          folder('api', '接口文档', [
            bm('a1', 'API', 'https://api.example.com')
          ])
        ]),
        folder('design', '设计', [
          bm('g1', 'Figma', 'https://figma.com')
        ])
      ]),
      folder('onlysub', '只有子目录', [
        folder('sub', '子项', [bm('s1', '子站', 'https://sub.example')])
      ]),
      folder('empty', '空文件夹', [])
    ]),
    folder('other', '其他收藏夹', [
      bm('l2', '散二', 'https://loose2.com'),
      folder('read', '阅读', [bm('r1', '知乎', 'https://zhihu.com')])
    ])
  ]
}];

const plan = planFromTree(tree);
ok('生成 8 个分组', plan.length === 8, String(plan.length));
ok('分组顺序：父在前、子随后、容器散书签独立',
  plan.map((p) => p.key).join(',') === 'bar,work,dev,api,design,sub,other,read',
  plan.map((p) => p.key).join(','));
ok('组名直接沿用浏览器目录原名，不带父路径',
  plan.map((p) => p.name).join('|') ===
    '收藏夹栏|工作|开发|接口文档|设计|子项|其他收藏夹|阅读',
  plan.map((p) => p.name).join('|'));

console.log('\n[2] 子目录书签确实拆开了，没有拍平进父组');
const byKey = Object.fromEntries(plan.map((p) => [p.key, p]));
ok('工作组只含直属书签', byKey.work.items.map((i) => i.title).join(',') === '工作首页');
ok('开发组只含直属书签', byKey.dev.items.map((i) => i.title).join(',') === 'GitHub');
ok('接口文档组单独成组', byKey.api.items.map((i) => i.title).join(',') === 'API');
ok('设计组单独成组', byKey.design.items.map((i) => i.title).join(',') === 'Figma');
ok('深层子目录名沿用原名', byKey.api.name === '接口文档');
ok('子组名不带父目录前缀', byKey.dev.name === '开发' && byKey.design.name === '设计');
ok('父组不含任何子目录书签',
  !JSON.stringify(byKey.work.items).includes('github.com') &&
  !JSON.stringify(byKey.work.items).includes('figma.com'));

console.log('\n[3] 空目录 / 只有子目录的父目录不建空组');
ok('没有空文件夹组', !plan.some((p) => p.name === '空文件夹'));
ok('没有「只有子目录」空组', !plan.some((p) => p.name === '只有子目录'));
ok('其子目录仍成组', byKey.sub && byKey.sub.items[0].url === 'https://sub.example');

console.log('\n[4] 容器直属散书签各自成组');
ok('收藏夹栏散书签独立', byKey.bar.loose === true && byKey.bar.items.length === 1);
ok('其他收藏夹散书签独立', byKey.other.loose === true && byKey.other.items.length === 1);
ok('两个容器的散书签没有混在一起',
  byKey.bar.items[0].title === '散一' && byKey.other.items[0].title === '散二');
ok('普通文件夹不标 loose', byKey.work.loose === false && byKey.dev.loose === false);

console.log('\n[5] 展示路径与来源字段');
ok('display 带容器名，便于区分同名目录',
  byKey.dev.display === '收藏夹栏 / 工作 / 开发', byKey.dev.display);
ok('from 指向直接父目录', byKey.dev.from === '工作' && byKey.api.from === '工作·开发');
ok('顶层文件夹的 from 是容器名', byKey.work.from === '收藏夹栏');
ok('所有 key 唯一', new Set(plan.map((p) => String(p.key))).size === plan.length);
ok('没有空组', plan.every((p) => p.items.length > 0));

console.log('\n[6] 不同容器下的同名目录');
const dupTree = [{ id: 'r', children: [
  folder('c1', '甲', [folder('f1', '同名', [bm('x', 'A', 'https://a.com')])]),
  folder('c2', '乙', [folder('f2', '同名', [bm('y', 'B', 'https://b.com')])])
] }];
const dup = planFromTree(dupTree);
ok('两个同名目录都保留', dup.length === 2 && dup.every((p) => p.name === '同名'));
ok('display 能区分', dup[0].display === '甲 / 同名' && dup[1].display === '乙 / 同名');
ok('key 不撞车', dup[0].key !== dup[1].key);

assert.equal(fail, 0, `${fail} 项未通过`);
console.log(`\n结果：${pass}/${pass + fail} 通过`);
