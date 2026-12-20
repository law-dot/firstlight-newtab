/* 回归：1.6.8 高清图标（apple-touch-icon 直取 + 两阶段加载 + 缓存去重）。
   静态断言覆盖：回退链、两阶段、缓存键与快照隔离、纯文字零请求；
   行为断言覆盖：命中高清后静默替换、同 origin 只探测一次（不再重复请求）。
   跑法：node tests/hd-icon.mjs */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`); }
  else { fail += 1; console.log(`  ✗ ${name} ${extra}`); }
};
const src = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const utils = src('js/core/utils.js');
const schema = src('js/core/schema.js');

console.log('[1] 高清来源与回退链');
ok('登记了已知站点的 CDN 高清地址表', /const KNOWN_HD_ICONS = \{/.test(utils));
ok('含老毛桃之外的主流站点（B站/知乎/淘宝）', /'bilibili\.com'/.test(utils) && /'zhihu\.com'/.test(utils) && /'taobao\.com'/.test(utils));
ok('回退链含 apple-touch-icon.png', /\/apple-touch-icon\.png/.test(utils));
ok('回退链含 precomposed 变体', /\/apple-touch-icon-precomposed\.png/.test(utils));
ok('两个标准路径都在候选数组里', /u\.origin \+ '\/apple-touch-icon\.png'/.test(utils) && /u\.origin \+ '\/apple-touch-icon-precomposed\.png'/.test(utils));
ok('用 img 取图，不需要新增主机权限', /document\.createElement\('img'\)/.test(utils) && !/fetch\(/.test(utils.slice(utils.indexOf('function resolveAppleIcon'), utils.indexOf('/* 浏览器自带图标库'))));

console.log('\n[2] 两阶段加载：先快图，后高清静默替换');
const fn = utils.slice(utils.indexOf('export async function installIcon'));
ok('第一阶段：_favicon / favicon 快图先上', /fastSrc = fav/.test(fn) && /fastSrc = faviconOf/.test(fn));
ok('第二阶段：resolveAppleIcon 后替换', /resolveAppleIcon\(site\.url\)\.then/.test(fn));
ok('高清阶段不阻塞（无 await resolve）', !/await resolveAppleIcon/.test(fn));
ok('高清替换是新建 img', /const hdImg = makeImg\(hd, 'fav'\)/.test(fn));
ok('替换前检查节点仍在 DOM', /ico\.isConnected === false/.test(fn));
ok('失败停在快图不倒退', /\.catch\(\(\) => \{ \/\* 高清失败就停在快图/.test(fn));
ok('自定义图标最高优先，不走高清探测', /if \(customIcon\) \{[\s\S]{0,200}?return;/.test(fn));

console.log('\n[3] 缓存去重：同 origin 只探测一次');
ok('解析结果写本机键', /const ICON_HD_KEY = 'monk\.iconhd\.v1'/.test(utils));
ok('内存 Map 先查命中', /if \(appleIconCache\.has\(key\)\) return appleIconCache\.get\(key\)/.test(utils));
ok('读缓存填充内存 Map', /for \(const \[k, url\] of Object\.entries\(v\)\)/.test(utils));
ok('找不到也缓存 null（避免再探测）', /appleIconCache\.set\(key, null\)/.test(utils) && /saveHdCache\(key, null\)/.test(utils));
ok('找到后落盘', /saveHdCache\(key, url\)/.test(utils));
ok('缓存键登记在 schema 本机键', /key: 'monk\.iconhd\.v1'/.test(schema));
const { isSnapshotKey } = await import('../js/core/schema.js');
ok('缓存键不进快照', isSnapshotKey('monk.iconhd.v1') === false);
ok('DATA.md 已登记缓存键', /monk\.iconhd\.v1/.test(src('DATA.md')));

console.log('\n[4] 纯文字开关下零请求');
ok('纯文字开关最早返回', /if \(opts\.textOnly\) \{[\s\S]{0,120}?paintLetter\(ico, site\);[\s\S]{0,40}?return;/.test(utils));
ok('开关分支早于高清探测', fn.indexOf('if (opts.textOnly)') < fn.indexOf('resolveAppleIcon(site.url)'));
ok('缓存读取只在 resolveAppleIcon 内发生', !/if \(opts\.textOnly\)[\s\S]{0,300}?loadHdCache/.test(fn));

/* 行为验证：mock 出可触发 onload/onerror 的 img，跑一遍 installIcon。
   验证（a）高清命中后替换（b）缓存命中不再发第二次探测请求。 */
console.log('\n[5] 行为验证：替换与去重');
const created = [];
let historyCalls = 0;
const probes = [];

function makeEl(tag = 'div') {
  const e = {
    tagName: tag.toUpperCase(), textContent: '', className: '', alt: '', src: '',
    style: {}, dataset: {}, children: [], isConnected: true,
    classList: { add() {}, remove() {}, toggle() {} },
    closest: () => null,
    append(...nodes) { this.children.push(...nodes); },
    remove() {}, addEventListener() {}
  };
  if (tag === 'img') {
    // src 赋值后 microtask 触发 onload：缓存表里的 URL 视为可加载
    Object.defineProperty(e, 'src', {
      get() { return this._src || ''; },
      set(v) {
        this._src = v;
        probes.push(v);
        queueMicrotask(() => { if (this.onload) this.onload(); });
      }
    });
  }
  return e;
}
globalThis.document = { createElement: makeEl, body: makeEl('body'), querySelector: () => null };
globalThis.getComputedStyle = () => ({ getPropertyValue: () => '#7c6cf6' });
globalThis.chrome = {
  runtime: { id: 'test', getURL: (p) => `chrome-extension://test${p}` },
  history: { getVisits() { historyCalls += 1; return Promise.resolve([]); }, search() { historyCalls += 1; return Promise.resolve([]); } },
  storage: { local: { get() { return Promise.resolve({}); }, set() { return Promise.resolve(); } } }
};
const { installIcon } = await import('../js/core/utils.js');

const ico = makeEl('div');
await installIcon(ico, { title: '知乎', url: 'https://www.zhihu.com/', icon: '' }, { textOnly: false });
ok('浏览器图标库照常查询', historyCalls > 0, String(historyCalls));
// 等两阶段都跑完
await new Promise((r) => setTimeout(r, 20));
const zhihuHd = utils.match(/'zhihu\.com': '([^']+)'/)[1];
ok('探测请求了知乎的已知高清 URL', probes.includes(zhihuHd), probes.join(','));
ok('最终图标是高清图', ico.children.some((c) => c.src === zhihuHd), ico.children.map((c) => c.src).join(','));

const probesBefore = probes.length;
const ico2 = makeEl('div');
await installIcon(ico2, { title: '知乎2', url: 'https://www.zhihu.com/other', icon: '' }, { textOnly: false });
await new Promise((r) => setTimeout(r, 20));
// 缓存命中后仍会设一次 img.src 显示图（走浏览器 HTTP 缓存），但不再有「探测」请求：
// 第一次探测时 probes 里是 zhihuHd；第二次的候选探测（apple-touch-icon / precomposed）应为空。
// 首次：probe.src=zhihuHd（探测 1 次）+ hdImg.src=zhihuHd（显示 1 次）= 2 次；
// 缓存命中：只留显示那 1 次，探测那次消失 —— 这就是「不再重复取」的证据。
const newHd = probes.slice(probesBefore).filter((u) => u === zhihuHd);
ok('同 origin 第二次不再发探测（高清 URL 只设 1 次）', newHd.length === 1, `${newHd.length} 次: ${newHd.join(',')}`);

const probesBefore2 = probes.length;
const ico3 = makeEl('div');
await installIcon(ico3, { title: '老毛桃', url: 'https://www.laomaotao.net/', icon: '' }, { textOnly: true });
await new Promise((r) => setTimeout(r, 20));
ok('纯文字开关：零取图请求', probes.length === probesBefore2, probes.slice(probesBefore2).join(','));
ok('纯文字开关：落首字', ico3.textContent === '老', ico3.textContent);

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail ? 1 : 0;
