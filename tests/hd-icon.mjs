/* 回归：1.6.9 高清图标——高清优先、取不到就文字 + 图片本体本地缓存 + 同域去重。
   静态断言覆盖回退链、首字终态、IndexedDB 本体、缓存隔离；
   行为断言覆盖命中存本体、同域不重探测、无高清落文字、纯文字零请求。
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
const fn = utils.slice(utils.indexOf('export async function installIcon'));
const zhihuHd = utils.match(/'zhihu\.com': '([^']+)'/)[1];
const biliHd = utils.match(/'bilibili\.com': '([^']+)'/)[1];

console.log('[1] 高清来源与回退链');
ok('登记了已知站点的 CDN 高清地址表', /const KNOWN_HD_ICONS = \{/.test(utils));
ok('含 B站/知乎/淘宝', /'bilibili\.com'/.test(utils) && /'zhihu\.com'/.test(utils) && /'taobao\.com'/.test(utils));
ok('回退链含 apple-touch-icon.png', /\/apple-touch-icon\.png/.test(utils));
ok('回退链含 precomposed 变体', /\/apple-touch-icon-precomposed\.png/.test(utils));
ok('用 img 探测，不新增主机权限', /document\.createElement\('img'\)/.test(utils) && /probeHdUrl\(candidates\)/.test(utils));

console.log('\n[2] 高清优先，取不到就文字');
ok('不再用 _favicon / favicon 快图', !/chromeFavicon\(site\.url\)/.test(fn) && !/faviconOf\(site\.url\)/.test(fn));
ok('没有 150ms 首字定时器', !/letterTimer/.test(fn));
ok('首字立即落位，早于高清解析', fn.indexOf('paintLetter(ico, site)') < fn.indexOf('resolveAppleIcon(site.url)'));
ok('高清命中后才替换首字', /img\.onload = \(\) => mount\(img\)/.test(fn));
ok('解析失败保持首字不倒退', /\.catch\(\(\) => \{ \/\* 解析失败：保持首字/.test(fn));
ok('自定义图标最高优先', /if \(customIcon\) \{[\s\S]{0,200}?return;/.test(fn));

console.log('\n[3] 本体本地缓存（图标储存文件夹）');
ok('IndexedDB 键前缀 icon:', /const ICON_BLOB_PREFIX = 'icon:'/.test(utils));
ok('命中后写 IndexedDB', /await putBlob\(ICON_BLOB_PREFIX \+ key, blob\)/.test(utils));
ok('重载先读 IndexedDB', /await getBlob\(ICON_BLOB_PREFIX \+ key\)/.test(utils));
ok('本体直读用 objectURL', /if \(hit\.objectUrl\) show\(hit\.objectUrl, hit\.url\)/.test(fn));
ok('本体损坏退回 URL 再试', /show\(hit\.objectUrl, hit\.url\)/.test(fn));
ok('抓本体校验类型与体积', /res\.headers\.get\('content-type'\)/.test(utils) && /blob\.size >= 128/.test(utils));
ok('无 CORS 时静默降级为只记 URL', /catch \{ return null; \}/.test(utils.slice(utils.indexOf('async function fetchIconBlob'), utils.indexOf('/* 补齐本体'))));

console.log('\n[4] 并发去重与缓存隔离');
ok('pendingIcons 防同域多卡同时探测', /pendingIcons\.has\(key\)/.test(utils) && /pendingIcons\.set\(key, task\)/.test(utils));
ok('缓存 Promise 而非布尔标记', /hdCachePromise = new Promise/.test(utils));
ok('解析结果写本机键', /const ICON_HD_KEY = 'monk\.iconhd\.v1'/.test(utils));
ok('找不到也记 null（不再重试）', /appleIconCache\.set\(key, null\)/.test(utils));
ok('缓存键登记在 schema 本机键', /key: 'monk\.iconhd\.v1'/.test(schema));
const { isSnapshotKey } = await import('../js/core/schema.js');
ok('缓存键不进快照', isSnapshotKey('monk.iconhd.v1') === false);
ok('DATA.md 已登记缓存键', /monk\.iconhd\.v1/.test(src('DATA.md')));

console.log('\n[5] 纯文字开关零请求');
ok('纯文字开关最早返回', /if \(opts\.textOnly\) \{[\s\S]{0,120}?paintLetter\(ico, site\);[\s\S]{0,40}?return;/.test(utils));
ok('开关分支早于高清探测', fn.indexOf('if (opts.textOnly)') < fn.indexOf('resolveAppleIcon(site.url)'));
ok('不触碰本体缓存', !/if \(opts\.textOnly\)[\s\S]{0,300}?getBlob/.test(fn));

/* ---------- 行为验证：mock 出 DOM / fetch / IndexedDB / storage ---------- */
console.log('\n[6] 行为验证：存本体、不重探测、无高清落文字');
const hdUrls = new Set([zhihuHd, biliHd]);
const probes = [];       // 探测请求（只有解析阶段才算）
const allSrc = [];       // 所有 src 赋值
const blobs = new Map(); // IndexedDB 模拟
const storeData = {};
const tick = () => new Promise((r) => setTimeout(r, 30));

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
    Object.defineProperty(e, 'src', {
      get() { return this._src || ''; },
      set(v) {
        this._src = v;
        allSrc.push(v);
        queueMicrotask(() => {
          // 探测 img 没有 class；显示 img 带 fav，一律视为加载成功
          if (this.className === 'fav') { if (this.onload) this.onload(); return; }
          if (hdUrls.has(v)) { probes.push(v); if (this.onload) this.onload(); }
          else if (this.onerror) this.onerror();
        });
      }
    });
  }
  return e;
}

globalThis.document = { createElement: makeEl, body: makeEl('body'), querySelector: () => null };
globalThis.getComputedStyle = () => ({ getPropertyValue: () => '#7c6cf6' });
globalThis.URL.createObjectURL = (b) => `blob:mock/${b.size}`;
globalThis.fetch = async (url) => {
  if (!hdUrls.has(url)) throw new Error('CORS blocked');
  return {
    ok: true,
    headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'image/png' : null) },
    blob: async () => ({ size: 5000 })
  };
};
globalThis.indexedDB = {
  open() {
    const req = {};
    queueMicrotask(() => {
      req.result = {
        createObjectStore() {},
        transaction() {
          const tx = {
            objectStore: () => ({
              put(value, key) {
                const r = {};
                queueMicrotask(() => { blobs.set(key, value); if (r.onsuccess) r.onsuccess(); });
                return r;
              },
              get(key) {
                const r = {};
                queueMicrotask(() => { r.result = blobs.get(key) || null; if (r.onsuccess) r.onsuccess(); });
                return r;
              }
            })
          };
          queueMicrotask(() => { if (tx.oncomplete) tx.oncomplete(); });
          return tx;
        }
      };
      if (req.onupgradeneeded) req.onupgradeneeded();
      if (req.onsuccess) req.onsuccess();
    });
    return req;
  }
};
globalThis.chrome = {
  runtime: { id: 'test', getURL: (p) => `chrome-extension://test${p}` },
  storage: { local: {
    get(k) { return Promise.resolve({ [k]: storeData[k] }); },
    set(o) { Object.assign(storeData, o); return Promise.resolve(); }
  } }
};

const { installIcon } = await import('../js/core/utils.js');

// 首次命中：首字先落，高清本体存进本地，最终显示 blob
const ico1 = makeEl('div');
await installIcon(ico1, { title: '知乎', url: 'https://www.zhihu.com/', icon: '' }, { textOnly: false });
ok('首字立即落位', ico1.textContent === '知', ico1.textContent);
await tick();
ok('探测到知乎 CDN 高清图', probes.includes(zhihuHd), probes.join(','));
ok('最终显示本地本体', ico1.children.length === 1 && ico1.children[0].src === 'blob:mock/5000', ico1.children.map((c) => c.src).join(','));
ok('图片本体存入 icon:<origin>', blobs.has('icon:https://www.zhihu.com'), [...blobs.keys()].join(','));
ok('本机键记下已确认 URL', storeData['monk.iconhd.v1']?.['https://www.zhihu.com'] === zhihuHd);

// 同 origin 第二张卡：不重复探测，直接读本地本体
const probesBefore = probes.length;
const ico2 = makeEl('div');
await installIcon(ico2, { title: '知乎2', url: 'https://www.zhihu.com/other', icon: '' }, { textOnly: false });
await tick();
ok('同 origin 不再发探测请求', probes.length === probesBefore, `${probes.length - probesBefore} 次`);
ok('第二张卡也直读本地本体', ico2.children[0]?.src === 'blob:mock/5000', ico2.children.map((c) => c.src).join(','));

// 取不到高清：一直停在首字，不倒退到模糊 favicon
const ico3 = makeEl('div');
await installIcon(ico3, { title: '老毛桃', url: 'https://www.laomaotao.net/', icon: '' }, { textOnly: false });
await tick();
ok('无高清：保持首字文字', ico3.textContent === '老' && ico3.children.length === 0, `${ico3.textContent}/${ico3.children.length}`);
ok('无高清：记 null 避免反复重试', storeData['monk.iconhd.v1']?.['https://www.laomaotao.net'] === null);

// 纯文字开关：连探测都不发
const allBefore = allSrc.length;
const ico4 = makeEl('div');
await installIcon(ico4, { title: 'B站', url: 'https://www.bilibili.com/', icon: '' }, { textOnly: true });
await tick();
ok('纯文字：零取图请求', allSrc.length === allBefore, allSrc.slice(allBefore).join(','));
ok('纯文字：落首字', ico4.textContent === 'B', ico4.textContent);

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail ? 1 : 0;
