/* 回归：1.6.3 纯文字首字模式。
   验证：siteMode=text 时卡片 / Dock / 搜索建议 / 弹窗都不取 favicon，
   图标位直接落站点名首字；开关本身随设置段进快照。
   跑法：node tests/text-only-mode.mjs */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`); }
  else { fail += 1; console.log(`  ✗ ${name} ${extra}`); }
};

const created = [];
let historyCalls = 0;

function el(tag = 'div') {
  created.push(tag);
  return {
    tagName: tag.toUpperCase(),
    textContent: '', className: '', value: '', alt: '', src: '',
    style: {}, dataset: {}, children: [],
    classList: { add() {}, remove() {}, toggle() {} },
    closest: () => null,
    append(...nodes) { this.children.push(...nodes); },
    remove() {},
    addEventListener() {}
  };
}

globalThis.document = {
  activeElement: null,
  body: el('body'),
  createElement: el,
  querySelector: () => null,
  getElementById: () => el(),
  addEventListener() {}
};
globalThis.getComputedStyle = () => ({ getPropertyValue: () => '#7c6cf6' });
globalThis.chrome = {
  runtime: { id: 'test', getURL: (p) => `chrome-extension://test${p}` },
  history: {
    getVisits() { historyCalls += 1; return Promise.resolve([]); },
    search() { historyCalls += 1; return Promise.resolve([]); }
  }
};

const src = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const { FIELD_BY_PATH, isSnapshotKey, sectionKey, normalizeSettings } = await import('../js/core/schema.js');
const { state, textOnlyIcons } = await import('../js/core/state.js');
const { makeDefault } = await import('../js/core/store.js');
const { installIcon } = await import('../js/core/utils.js');

console.log('[1] 设置项与 UI 控件');
const field = FIELD_BY_PATH.get('siteMode');
ok('siteMode 登记了 text 档', field?.values?.includes('text'), JSON.stringify(field?.values));
ok('默认值仍是 detail（老用户不受影响）', field?.default === 'detail');
const newtab = src('newtab.html');
ok('设置面板有「纯文字首字」按钮', /data-val="text"[^>]*>纯文字首字</.test(newtab));
ok('text 档回填由 schema.ui 驱动', field?.ui?.id === '#siteSeg' && field?.ui?.control === 'segment');
ok('设置段仍进快照', isSnapshotKey(sectionKey('settings')));
ok('老数据里没有 siteMode 时回落 detail', normalizeSettings({ siteMode: 'texttt' }).siteMode === 'detail');

console.log('\n[2] 模式判定');
state.data = makeDefault();
ok('默认不是纯文字模式', textOnlyIcons() === false);
state.data.settings.siteMode = 'text';
ok('切成 text 后判定为真', textOnlyIcons() === true);
state.data.settings.siteMode = 'standard';
ok('standard 不误判', textOnlyIcons() === false);

console.log('\n[3] installIcon 行为');
const site = { title: '百度网盘', url: 'https://pan.baidu.com/s/abc', icon: 'https://example.com/icon.png' };
created.length = 0;
historyCalls = 0;
const icoText = el();
await installIcon(icoText, site, { textOnly: true });
ok('纯文字模式直接落首字', icoText.textContent === '百', icoText.textContent);
ok('纯文字模式不建 img 元素', !created.includes('img'), created.join(','));
ok('纯文字模式不查浏览器图标库', historyCalls === 0, String(historyCalls));
ok('自定义 icon 字段也被忽略', !icoText.children.length);

created.length = 0;
historyCalls = 0;
const icoNormal = el();
// 普通模式用「没填自定义图标」的站点，才会走图标库 / favicon 那条路
await installIcon(icoNormal, { ...site, icon: '' }, { textOnly: false });
ok('普通模式仍会建 img', created.includes('img'), created.join(','));
ok('普通模式仍查图标库', historyCalls > 0, String(historyCalls));

console.log('\n[4] 各渲染入口都接上了开关');
const sidebar = src('js/features/sidebar.js');
const dock = src('js/features/dock.js');
const search = src('js/features/search.js');
const popup = src('js/popup.js');
const store = src('js/core/store.js');
const settings = src('js/features/settings.js');
ok('卡片图标走 textOnly 开关', /installIcon\(ico, site, \{ textOnly: textOnlyIcons\(\) \}\)/.test(sidebar));
ok('applySiteMode 标记 body.site-text', /classList\.toggle\('site-text', mode === 'text'\)/.test(sidebar));
ok('Dock 图标走同一开关', /installIcon\(ico, site, \{ textOnly: textOnlyIcons\(\) \}\)/.test(dock));
ok('搜索建议跳过 favicon', /item\.favicon && !textOnlyIcons\(\)/.test(search));
ok('弹窗读取本机设置开关', /loadTextOnlyIcons\(\)/.test(popup) && /export async function loadTextOnlyIcons/.test(store));
ok('切换模式后重画 Dock', /renderDock\(\);[\s\S]{0,120}if \(mode === 'text'\)/.test(settings));

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail ? 1 : 0;
