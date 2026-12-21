/* 回归：1.6.5 卡片 2.4:1 + 圆形极简。
   验证：横版两档统一 2.4:1；circle 档是 88px 圆 + 下方网站名；
   圆里的图标同样受 siteTextOnly 控制（开=首字零请求，关=取图标）。
   跑法：node tests/circle-mode.mjs */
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
    tagName: tag.toUpperCase(), textContent: '', className: '', value: '', alt: '', src: '',
    style: {}, dataset: {}, children: [],
    classList: { add() {}, remove() {}, toggle() {} },
    closest: () => null,
    append(...nodes) { this.children.push(...nodes); },
    remove() {}, addEventListener() {}
  };
}
globalThis.document = {
  activeElement: null, body: el('body'), createElement: el,
  querySelector: () => null, getElementById: () => el(), addEventListener() {}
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
const { FIELD_BY_PATH, normalizeSettings, settingsDefaults } = await import('../js/core/schema.js');
const { state, textOnlyIcons } = await import('../js/core/state.js');
const { makeDefault } = await import('../js/core/store.js');
const { installIcon } = await import('../js/core/utils.js');

const css = src('css/style.css');
const sidebar = src('js/features/sidebar.js');
const settings = src('js/features/settings.js');
const newtab = src('newtab.html');

console.log('[1] 档位定义');
const modeField = FIELD_BY_PATH.get('siteMode');
ok('siteMode 三档含 circle', JSON.stringify(modeField?.values) === JSON.stringify(['standard', 'detail', 'circle']), JSON.stringify(modeField?.values));
ok('默认值仍是 detail，升级不改习惯', settingsDefaults().siteMode === 'detail');
ok('normalize 接受 circle', normalizeSettings({ siteMode: 'circle' }).siteMode === 'circle');
ok('老备份的 text 档回落到 detail', normalizeSettings({ siteMode: 'text' }).siteMode === 'detail');
ok('设置面板有圆形极简按钮', /id="siteSeg"[\s\S]{0,260}?data-val="circle"/.test(newtab));
ok('圆形极简仍是 settings 段字段，随快照备份', /path: 'siteMode'/.test(src('js/core/schema.js')));

console.log('\n[2] 横版统一 2.4:1');
ok('详情页基准 284×118', /body\.site-detail \{ --site-min: 284px; --site-rows: 118px; \}/.test(css));
ok('只看名字档恢复原大小 180×75（2.4:1）', /body:not\(\.site-detail\):not\(\.site-circle\) \{ --site-min: 180px; --site-rows: 75px; \}/.test(css));
ok('只看名字档不再随布局密度改尺寸', !/body\.layout-(compact|comfortable):not\(\.site-detail\):not\(\.site-circle\)/.test(css));
ok('紧凑档 240×100', /body\.layout-compact\.site-detail \{ --site-min: 240px; --site-rows: 100px; \}/.test(css));
ok('宽松档 320×133', /body\.layout-comfortable\.site-detail \{ --site-min: 320px; --site-rows: 133px; \}/.test(css));
ok('色块宽度继续跟随卡高（正方形）', /width: calc\(var\(--site-rows\) - 2px\)/.test(css));
ok('已无旧的 104/88/116 卡高', !/--site-rows: (104|88|116)px/.test(css));

console.log('\n[3] 圆形极简骨架');
ok('applySiteMode 切换 site-circle 类', /classList\.toggle\('site-circle', mode === 'circle'\)/.test(sidebar));
ok('circle 分支包一层 .tile 圆', /if \(mode === 'circle'\) \{[\s\S]{0,220}?tile\.className = 'circle'|if \(mode === 'circle'\) \{[\s\S]{0,220}?tile\.className = 'tile'/.test(sidebar));
ok('circle 卡片只有圆 + 名字 + 编辑按钮', /card\.append\(tile, name, acts\)/.test(sidebar));
ok('简介只在详情档生成（circle 不生成）', /if \(detail\) \{[\s\S]{0,120}?fallbackDesc/.test(sidebar));
ok('圆形极简去掉整卡毛玻璃背景', /body\.site-circle \.card \{[\s\S]{0,260}?background: transparent;[\s\S]{0,120}?backdrop-filter: none;/.test(css) && /body\.site-circle \.card:hover \{[\s\S]{0,180}?backdrop-filter: none;/.test(css));
ok('圆的直径 88px', /body\.site-circle \.card \.tile \{[\s\S]{0,220}?width: 88px;[\s\S]{0,80}?height: 88px;/.test(css));
ok('圆是正圆且裁掉方形渐变角', /body\.site-circle \.card \.tile \{[\s\S]{0,260}?border-radius: 50%;[\s\S]{0,80}?overflow: hidden;/.test(css));
ok('名字在圆下方居中，最多两行', /body\.site-circle \.card \.name \{[\s\S]{0,300}?-webkit-line-clamp: 2[\s\S]{0,160}?text-align: center;/.test(css));
ok('导入/添加占位格也变圆', /body\.site-circle \.card\.import,\s*body\.site-circle \.card\.add/.test(css) && /body\.site-circle \.card\.add::before \{ content: '\+'/.test(css));
ok('Dock 同步变正圆', /body\.site-circle \.dock-item \.ico \{ border-radius: 50%; \}/.test(css));
ok('切档时重画 Dock', /applySiteMode\(\);[\s\S]{0,120}?renderGrid\(\);[\s\S]{0,200}?renderDock\(\);/.test(settings));
ok('提示条不挤在 128px 一列里', /body\.site-circle \.grid-note \{ grid-column: 1 \/ -1;/.test(css));

console.log('\n[4] 圆内图标受纯文字开关控制');
ok('circle 分支走同一个 installIcon', /if \(mode === 'circle'\) \{[\s\S]{0,260}?installIcon\(ico, site, \{ textOnly: textOnlyIcons\(\) \}\)/.test(sidebar));
state.data = makeDefault();
state.data.settings.siteMode = 'circle';
state.data.settings.siteTextOnly = true;
ok('circle + 开关开 → 判定为不取图标', textOnlyIcons() === true);
created.length = 0; historyCalls = 0;
const site = { id: 's1', title: '知乎', url: 'https://www.zhihu.com/', icon: '' };
await installIcon(el(), site, { textOnly: textOnlyIcons() });
ok('圆里直接落首字，不建 img', !created.includes('img'), created.join(','));
ok('圆里不查浏览器图标库', historyCalls === 0, String(historyCalls));

state.data.settings.siteTextOnly = false;
ok('circle + 开关关 → 判定为取图标', textOnlyIcons() === false);
created.length = 0; historyCalls = 0;
await installIcon(el(), { ...site }, { textOnly: textOnlyIcons() });
await new Promise((r) => setTimeout(r, 20));
ok('圆里恢复高清探测', created.includes('img'), created.join(','));
ok('关掉后不再查浏览器图标库（改走高清）', historyCalls === 0, String(historyCalls));
ok('切换纯文字开关时卡片重画（圆会跟着换）', /#textOnlyToggle'\)\.addEventListener\('change'[\s\S]{0,220}?renderGrid\(\)/.test(settings));

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail ? 1 : 0;
