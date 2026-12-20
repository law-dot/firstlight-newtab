// 搜索框 + 建议下拉（分组/收藏/历史/引擎）+ 简单计算 + 货币换算
import { state, persist, textOnlyIcons } from '../core/state.js';
import {
  $, $$, hostOf, faviconOf, hashHue, fetchWithTimeout, toast
} from '../core/utils.js';
import { syncSettingsUI } from './settings.js';

export const ENGINES = [
  { id: 'bing', name: 'Bing', url: 'https://www.bing.com/search?q=%s' },
  { id: 'baidu', name: '百度', url: 'https://www.baidu.com/s?wd=%s' },
  { id: 'google', name: 'Google', url: 'https://www.google.com/search?q=%s' },
  { id: 'sogou', name: '搜狗', url: 'https://www.sogou.com/web?query=%s' },
  { id: 'custom', name: '自定义', url: '' }
];

const SUGGEST_MAX = 8;       // 每个 section 最多显示数
const SUGGEST_FREQ = 0.6;    // 历史项里 visitCount 权重

export function renderEngines() {
  // 隐藏的原生 select 只是数据载体（renderEngines / syncSettingsUI / 快捷键都读写它），
  // 用户实际点的是 engineBtn + enginePop 自绘面板。
  const sel = $('#engineSelect');
  if (sel) {
    sel.innerHTML = ENGINES.map(
      (e) => `<option value="${e.id}">${e.name}</option>`
    ).join('');
    sel.value = state.data.settings.engine;
  }
  paintEngineUI();
}

/* 自绘引擎面板：按钮文字 + 选项列表。
   面板开着时不重建列表（重建会让悬停行消失、面板闪一下——
   与取色器 value 重置同类问题），只更新选中态。 */
function paintEngineUI() {
  const sel = $('#engineSelect');
  const btn = $('#engineBtn');
  if (btn && sel) {
    btn.textContent = sel.selectedOptions[0]?.textContent || ENGINES[0].name;
  }
  const list = $('#engineList');
  const pop = $('#enginePop');
  if (!list || !pop) return;
  if (pop.hidden) {
    list.textContent = '';
    for (const e of ENGINES) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'engine-item' + (e.id === state.data.settings.engine ? ' on' : '');
      b.dataset.id = e.id;
      b.textContent = e.name;
      b.addEventListener('click', () => pickEngine(e.id));
      list.appendChild(b);
    }
  } else {
    for (const b of list.children) {
      b.classList.toggle('on', b.dataset.id === state.data.settings.engine);
    }
  }
}

/* ---------- 引擎面板开合与选择 ---------- */
export function enginePopOpen() {
  return $('#enginePop') && !$('#enginePop').hidden;
}

/* Esc 的关闭走 app.js 的统一快捷键链（见 HOTKEY_DEFS 的 escape 分支），
   这里只导出状态与动作；面板内输入行自己的 Esc 在元素上就地处理。 */
function openEnginePop() {
  $('#engineCustom').hidden = true; // 上次展开的地址输入行复位
  paintEngineUI();                  // 此时面板还 hidden，列表会完整重建
  $('#enginePop').hidden = false;
  $('#engineBtn').setAttribute('aria-expanded', 'true');
}

export function closeEnginePop() {
  if (!$('#enginePop')) return;
  $('#enginePop').hidden = true;
  $('#engineCustom').hidden = true;
  $('#engineBtn')?.setAttribute('aria-expanded', 'false');
}

function pickEngine(id) {
  if (id === 'custom') {
    // 不关面板：就地展开自定义地址输入行，填完保存才生效
    const inp = $('#engineCustomUrl');
    $('#engineCustom').hidden = false;
    inp.value = state.data.settings.customEngine || '';
    inp.focus();
    inp.select();
    return;
  }
  setEngine(id);
}

function setEngine(id) {
  state.data.settings.engine = id;
  persist();
  syncSettingsUI(); // 顺带显隐设置里的「自定义搜索地址」行
  closeEnginePop();
  $('#q').focus();
}

function saveCustomEngine() {
  const url = $('#engineCustomUrl').value.trim();
  if (!url) {
    toast('填一下搜索地址，%s 会被替换成关键词');
    return;
  }
  if (!/^https?:\/\/.+/i.test(url)) {
    toast('地址要以 http(s):// 开头');
    return;
  }
  if (!url.includes('%s')) {
    toast('地址里要有 %s，搜索词才有地方放');
    return;
  }
  state.data.settings.customEngine = url;
  setEngine('custom');
}

export function buildEngineUrl(keyword) {
  const engine = ENGINES.find((e) => e.id === state.data.settings.engine) || ENGINES[0];
  const template =
    engine.id === 'custom'
      ? state.data.settings.customEngine || ENGINES[0].url
      : engine.url;
  return template.replace('%s', encodeURIComponent(keyword));
}

/* ================= 事件绑定 ================= */
export function bindSearch() {
  $('#searchForm').addEventListener('submit', (e) => {
    e.preventDefault();

    // 有选中项（含下方 runSuggest 自动预选的本地命中）
    if (state.suggestIndex >= 0 && state.suggestItems[state.suggestIndex]) {
      const item = state.suggestItems[state.suggestIndex];
      if (item.url) {
        openSuggestItem(item);
        hideSuggest();
        return;
      }
    }

    const raw = $('#q').value.trim();
    if (!raw) return;

    // 明确是网址就直接走
    if (/^https?:\/\//i.test(raw)) {
      location.href = raw;
      return;
    }
    if (/^[^\s]+\.[^\s]+$/.test(raw)) {
      location.href = 'https://' + raw;
      return;
    }

    // 建议还没算出来就按了回车（打字快的人常见）：
    // 直接在分组里找一次，命中就打开，别把用户丢给搜索引擎
    const quick = quickLocalHit(raw);
    if (quick) {
      hideSuggest();
      location.href = quick;
      return;
    }

    location.href = buildEngineUrl(raw);
  });

  $('#q').addEventListener('input', () => {
    const q = $('#q').value.trim();
    if (!q) {
      hideSuggest();
      return;
    }
    clearTimeout(state.suggestTimer);
    state.suggestTimer = setTimeout(() => runSuggest(q), 260);
  });

  $('#q').addEventListener('keydown', (e) => {
    if (!$('#suggest').hidden) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        suggestMove(1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        suggestMove(-1);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation(); // 只关建议下拉，别再触发全局 Esc 去关抽屉
        hideSuggest();
      }
    } else if (e.key === 'ArrowDown') {
      // 没显示时也触发，方便第一次按 ↓ 就看到结果
      const q = $('#q').value.trim();
      if (q) {
        runSuggest(q).then(() => suggestMove(0));
      }
    }
  });

  // 点击空白关闭建议下拉
  document.addEventListener('click', (e) => {
    if (e.target.closest('#suggest') || e.target === $('#q')) return;
    hideSuggest();
  });

  /* 引擎下拉只在主界面（搜索框旁）。1.4.0 时设置抽屉里还有一个重复的下拉，
     1.5.0 简化设置面板时移除了。1.5.0 后期再把原生 select 换成自绘面板：
     ① 原生下拉弹层锚在毛玻璃（backdrop-filter）上，真机上闪跳反复；
     ② 选「自定义」时原生下拉没法就地展开地址输入，只能干瞪眼。
     隐藏的原生 select 保留作数据载体，不再接用户事件。 */
  $('#engineBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    if (enginePopOpen()) closeEnginePop();
    else openEnginePop();
  });

  // 点面板外面关闭（注意别和建议下拉的关闭逻辑打架：各自判各自的区域）
  document.addEventListener('click', (e) => {
    if (enginePopOpen() && !e.target.closest('#engineWrap')) closeEnginePop();
  });

  $('#engineCustomSave').addEventListener('click', saveCustomEngine);
  $('#engineCustomCancel').addEventListener('click', closeEnginePop);
  $('#engineCustomUrl').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault(); // 输入行在表单里，回车必须是保存而不是提交搜索
      e.stopPropagation();
      saveCustomEngine();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeEnginePop();
    }
  });
}

/* ============= 计算：安全表达式解析 =============
 * 支持 + - * / ( ) 小数 科学计数 正负号
 * 用白名单 tokenizer + 递归下降解析，绝不用 eval
 */
function tryCalculate(input) {
  // 只允许数字、运算符、括号、空格、小数点、e/E
  const expr = input.trim();
  if (!expr) return null;
  if (!/^[\d\s+\-*/().eE^%]+$/.test(expr)) return null;
  // 至少要包含一个运算符才触发
  if (!/[+\-*/^%]/.test(expr)) return null;
  // 排除纯 URL 片段里的斜杠（如果同时含点号且不含空格就不触发）
  if (/^[\d.\/]+$/.test(expr) && !/[+\-*^%()]/.test(expr)) return null;

  try {
    // 替换 ^ 为 **（幂运算），但我们不鼓励幂，降级为乘法也可以——这里简单支持
    const tokens = tokenize(expr.replace(/\^/g, '**'));
    const parser = new CalcParser(tokens);
    const result = parser.parse();
    if (parser.pos < tokens.length) return null; // 有剩 token 说明语法不合法
    if (!isFinite(result)) return null;
    return {
      type: 'calc',
      title: formatNumber(result),
      url: null,
      badge: '计算结果',
      expr: expr,
      score: 200 // 最高优先级
    };
  } catch {
    return null;
  }
}

function tokenize(expr) {
  const tokens = [];
  let i = 0;
  while (i < expr.length) {
    const c = expr[i];
    if (c === ' ' || c === '\t') { i++; continue; }
    if ('+-*/()%'.includes(c)) {
      tokens.push(c);
      i++;
      if (c === '*' && expr[i] === '*') { tokens[tokens.length - 1] = '**'; i++; }
      continue;
    }
    // 数字：含小数 + 可选科学计数
    if (/[\d.]/.test(c)) {
      let num = '';
      while (i < expr.length && /[\d.]/.test(expr[i])) { num += expr[i]; i++; }
      if (expr[i] === 'e' || expr[i] === 'E') {
        num += expr[i++];
        if (expr[i] === '+' || expr[i] === '-') num += expr[i++];
        while (i < expr.length && /\d/.test(expr[i])) { num += expr[i]; i++; }
      }
      tokens.push(parseFloat(num));
      continue;
    }
    throw new Error('bad char');
  }
  return tokens;
}

class CalcParser {
  constructor(tokens) { this.t = tokens; this.pos = 0; }
  peek() { return this.t[this.pos]; }
  eat() { return this.t[this.pos++]; }
  parse() { return this.parseAddSub(); }

  parseAddSub() {
    let left = this.parseMulDiv();
    while (this.peek() === '+' || this.peek() === '-') {
      const op = this.eat();
      const right = this.parseMulDiv();
      left = op === '+' ? left + right : left - right;
    }
    return left;
  }
  parseMulDiv() {
    let left = this.parsePercent();
    while (this.peek() === '*' || this.peek() === '/') {
      const op = this.eat();
      const right = this.parsePercent();
      left = op === '*' ? left * right : left / right;
    }
    return left;
  }
  parsePercent() {
    let left = this.parsePow();
    while (this.peek() === '%') {
      this.eat();
      left = left / 100;
    }
    return left;
  }
  parsePow() {
    let base = this.parseUnary();
    if (this.peek() === '**') {
      this.eat();
      base = Math.pow(base, this.parsePow()); // 右结合
    }
    return base;
  }
  parseUnary() {
    if (this.peek() === '-') { this.eat(); return -this.parseUnary(); }
    if (this.peek() === '+') { this.eat(); return this.parseUnary(); }
    return this.parsePrimary();
  }
  parsePrimary() {
    const t = this.peek();
    if (typeof t === 'number') { this.eat(); return t; }
    if (t === '(') {
      this.eat();
      const v = this.parseAddSub();
      if (this.peek() !== ')') throw new Error('missing )');
      this.eat();
      return v;
    }
    throw new Error('unexpected token');
  }
}

function formatNumber(n) {
  if (!isFinite(n)) return String(n);
  if (Math.abs(n) >= 1e16 || (n !== 0 && Math.abs(n) < 1e-6)) return n.toExponential(6);
  // 限制到合理的小数位，去掉尾巴 0
  const fixed = parseFloat(n.toFixed(10));
  return String(fixed);
}

/* ============= 货币换算 ============= */
const CURRENCY_ALIASES = {
  'USD': ['usd', '美元', '刀', '美刀', '$', 'us$'],
  'CNY': ['cny', '人民币', '元', '￥', '¥', 'rmb'],
  'EUR': ['eur', '欧元', '欧'],
  'JPY': ['jpy', '日元', '日圆', '円'],
  'GBP': ['gbp', '英镑', '英镑', '£'],
  'HKD': ['hkd', '港币', '港圆', 'hk$'],
  'KRW': ['krw', '韩元', '韩圆', '₩'],
  'AUD': ['aud', '澳元', '澳刀'],
  'CAD': ['cad', '加元', '加刀'],
  'SGD': ['sgd', '新加坡元'],
  'THB': ['thb', '泰铢'],
  'TWD': ['twd', '新台币'],
  'INR': ['inr', '印度卢比', '₹'],
  'CHF': ['chf', '瑞士法郎'],
  'NZD': ['nzd', '新西兰元']
};
const CURRENCY_CODES = Object.keys(CURRENCY_ALIASES);

function matchCurrencyAlias(s) {
  const low = s.toLowerCase().trim();
  for (const code of CURRENCY_CODES) {
    if (CURRENCY_ALIASES[code].includes(low)) return code;
  }
  return null;
}

// 识别货币输入，返回 { amount, from, to } 或 null
function parseCurrencyInput(raw) {
  const s = raw.trim();
  // 1) 显式 "100 USD to CNY" / "100 USD in CNY" / "100 USD = ? CNY"
  let m = s.match(/^([\d,.]+)\s*([a-zA-Z￥¥$£₩₹]+)\s*(?:to|in|->|→|=>|=|到|换|兑换)\s*([a-zA-Z￥¥$£₩₹]+)\s*$/i);
  if (m) {
    const amount = parseFloat(m[1].replace(/,/g, ''));
    const from = matchCurrencyAlias(m[2]);
    const to = matchCurrencyAlias(m[3]);
    if (amount > 0 && from && to) return { amount, from, to };
  }
  // 2) "￥500" / "$100" / "€50" — 自动换算成 CNY + USD
  m = s.match(/^([￥¥$€£₩₹])\s*([\d,.]+)\s*$/);
  if (m) {
    const codeMap = { '￥': 'CNY', '¥': 'CNY', '$': 'USD', '€': 'EUR', '£': 'GBP', '₩': 'KRW', '₹': 'INR' };
    const from = codeMap[m[1]];
    if (from) {
      const amount = parseFloat(m[2].replace(/,/g, ''));
      if (amount > 0) return { amount, from, defaultPair: true };
    }
  }
  // 3) "100 USD" — 自动换算成 CNY
  m = s.match(/^([\d,.]+)\s+([a-zA-Z]{3})\s*$/i);
  if (m) {
    const amount = parseFloat(m[1].replace(/,/g, ''));
    const from = matchCurrencyAlias(m[2]);
    if (amount > 0 && from) return { amount, from, defaultPair: true };
  }
  return null;
}

// 汇率本地缓存：{ from, rates: { USD: 7.25, ... }, fetchedAt }
const RATE_TTL = 24 * 60 * 60 * 1000;

async function fetchRates(base) {
  const cache = state.rateCache;
  if (cache && cache.from === base && Date.now() - cache.fetchedAt < RATE_TTL) {
    return cache.rates;
  }
  try {
    const res = await fetchWithTimeout(
      `https://api.frankfurter.dev/latest?from=${base}`,
      8000
    );
    if (!res.ok) return null;
    const json = await res.json();
    const rates = json.rates || null;
    if (rates) {
      state.rateCache = { from: base, rates, fetchedAt: Date.now() };
      return rates;
    }
  } catch { /* ignore */ }
  return null;
}

/* ============= runSuggest：计算/货币优先 ============= */
async function runSuggest(q) {
  const raw = q.trim();
  if (!raw) { hideSuggest(); return; }

  $('#suggest').hidden = false;
  $('#suggest').innerHTML = '<div class="suggest-loading">搜索中…</div>';

  const needle = raw.toLowerCase();
  const sections = [];

  // ====== 计算（最高优先级，同步） ======
  const calc = tryCalculate(raw);
  if (calc) {
    sections.push({
      label: '计算结果',
      items: [{
        type: 'calc',
        title: calc.title,
        url: null,
        badge: `= ${calc.expr}`,
        score: 200
      }]
    });
  }

  // ====== 货币换算（异步） ======
  const curMatch = parseCurrencyInput(raw);
  if (curMatch) {
    const convResults = await computeCurrency(curMatch);
    if (convResults.length) {
      sections.push({ label: '货币换算', items: convResults });
    }
  }

  // ====== 原有搜索建议逻辑 ======
  const fromGroups = [];
  state.data.groups.forEach((g) => {
    g.sites.forEach((s) => {
      const title = (s.title || '').toLowerCase();
      const url = (s.url || '').toLowerCase();
      // 简介也要参与匹配：用户常常「记得内容、忘了名字」
      const desc = (s.desc || s.autoDesc || '').toLowerCase();
      if (!title && !url && !desc) return;
      const hitTitle = title.includes(needle);
      const hitUrl = url.includes(needle);
      const hitDesc = desc.includes(needle);
      if (!hitTitle && !hitUrl && !hitDesc) return;
      const exactTitle = title === needle;
      fromGroups.push({
        type: 'group',
        title: s.title || hostOf(s.url),
        url: s.url,
        groupName: g.name,
        favicon: s.icon || faviconOf(s.url),
        exact: exactTitle,
        // 只命中简介时，结果显示简介片段，让用户一眼确认「就是这个」
        snippet: hitTitle || hitUrl ? '' : excerpt(desc, needle),
        score: exactTitle ? 120 : hitTitle ? 80 : hitUrl ? 55 : 45
      });
    });
  });

  const fromBookmarks = await queryBookmarks(raw, needle);
  const fromHistory = await queryHistory(raw, needle);
  const fromEngine = await queryEngineSuggest(raw);

  const merged = new Map();
  [...fromGroups, ...fromBookmarks, ...fromHistory, ...fromEngine].forEach((item) => {
    const key = item.url ? item.url.toLowerCase() : item.title.toLowerCase();
    const prev = merged.get(key);
    if (!prev || (item.score || 0) > (prev.score || 0)) merged.set(key, item);
  });

  const gItems = Array.from(merged.values()).filter((i) => i.type === 'group').sort((a, b) => (b.score || 0) - (a.score || 0));
  const bItems = Array.from(merged.values()).filter((i) => i.type === 'bookmark').sort((a, b) => (b.score || 0) - (a.score || 0));
  const hItems = Array.from(merged.values()).filter((i) => i.type === 'history').sort((a, b) => (b.score || 0) - (a.score || 0));
  const eItems = Array.from(merged.values()).filter((i) => i.type === 'engine').sort((a, b) => (b.score || 0) - (a.score || 0));

  // 分节标题用的是用户自己的说法：「扩展分组」这种词小白看不懂，
  // 看到会怀疑「这不是给我用的东西」。
  if (gItems.length) sections.push({ label: '我的网站', items: gItems.slice(0, SUGGEST_MAX) });
  if (bItems.length) sections.push({ label: '浏览器收藏夹', items: bItems.slice(0, SUGGEST_MAX) });
  if (hItems.length) sections.push({ label: '最近浏览', items: hItems.slice(0, SUGGEST_MAX) });
  if (eItems.length && !allTitlesStartWith(sections, eItems[0].title)) {
    sections.push({ label: '上网搜索', items: eItems.slice(0, 6) });
  }

  state.suggestSections = sections;
  state.suggestItems = sections.flatMap((s) => s.items);
  // 预选：把最可能的本地命中高亮出来，回车即打开。
  // v1.0 这里恒为 -1，导致「看到京东、回车却去百度搜」，对小白是灾难。
  state.suggestIndex = pickDefaultIndex(state.suggestItems);

  renderSuggest();
}

/* 只有「标题/网址命中」的本地条目才配抢回车（score ≥ 80）。
   仅命中简介（45）或网址片段（55）的不抢，避免误伤「我想搜一下」的情况。 */
const DEFAULT_RANK = { group: 0, bookmark: 1, history: 2 };
function pickDefaultIndex(items) {
  let best = -1;
  let bestRank = 99;
  items.forEach((it, i) => {
    const rank = DEFAULT_RANK[it.type];
    if (rank === undefined || !it.url) return;
    if ((it.score || 0) < 80) return;
    if (rank < bestRank) { best = i; bestRank = rank; }
  });
  return best;
}

/* 建议还没生成时按了回车的同步兜底：只认「精确匹配」和「以查询词开头」 */
function quickLocalHit(raw) {
  const needle = raw.toLowerCase();
  if (needle.length < 2) return null;
  let prefix = null;
  for (const g of state.data.groups) {
    for (const s of g.sites) {
      const t = (s.title || '').toLowerCase();
      if (!t || !s.url) continue;
      if (t === needle) return s.url;
      if (!prefix && t.startsWith(needle)) prefix = s.url;
    }
  }
  return prefix;
}

/* 围绕命中词截一段简介，供结果行展示 */
function excerpt(text, needle, width = 46) {
  const i = text.indexOf(needle);
  if (i < 0) return text.slice(0, width);
  const start = Math.max(0, i - 12);
  return (
    (start > 0 ? '…' : '') +
    text.slice(start, start + width) +
    (start + width < text.length ? '…' : '')
  );
}

function allTitlesStartWith(sections, title) {
  const t = title.toLowerCase();
  return sections.some((s) =>
    s.items.some((i) => (i.title || '').toLowerCase() === t)
  );
}

async function computeCurrency({ amount, from, to, defaultPair }) {
  const targets = defaultPair ? (from === 'CNY' ? ['USD', 'EUR', 'JPY', 'HKD'] : ['CNY', 'USD']) : [to];
  const rates = await fetchRates(from);
  if (!rates) return [];
  const out = [];
  for (const t of targets) {
    if (t === from) continue;
    if (!rates[t]) continue;
    const result = amount * rates[t];
    out.push({
      type: 'currency',
      title: `${formatNumber(amount)} ${from} = ${formatNumber(result)} ${t}`,
      url: null,
      badge: `汇率 ${formatNumber(rates[t])}`,
      score: 150
    });
  }
  return out;
}

async function queryBookmarks(raw, needle) {
  if (!chrome?.bookmarks?.search) return [];
  try {
    const results = await chrome.bookmarks.search(raw);
    return results
      .filter((b) => b.url && /^https?:/.test(b.url))
      .map((b) => ({
        type: 'bookmark',
        title: b.title || hostOf(b.url),
        url: b.url,
        favicon: faviconOf(b.url),
        exact: (b.title || '').toLowerCase() === needle,
        score: (b.title || '').toLowerCase().includes(needle) ? 50 : 30
      }));
  } catch { return []; }
}

async function queryHistory(raw, needle) {
  if (!chrome?.history?.search) return [];
  try {
    const results = await chrome.history.search({ text: raw, maxResults: 8 });
    return results
      .filter((h) => h.url && /^https?:/.test(h.url))
      .map((h) => ({
        type: 'history',
        title: h.title || hostOf(h.url),
        url: h.url,
        favicon: faviconOf(h.url),
        visitCount: h.visitCount || 0,
        score: Math.max(20, 20 + Math.round((h.visitCount || 0) * SUGGEST_FREQ))
      }));
  } catch { return []; }
}

async function queryEngineSuggest(raw) {
  const engine = ENGINES.find((e) => e.id === state.data.settings.engine) || ENGINES[0];
  // 只对 Bing 调 suggest 接口（稳定且 host_permissions 已覆盖）
  if (engine.id !== 'bing') return [];
  try {
    const res = await fetch(`https://www.bing.com/osjson.aspx?query=${encodeURIComponent(raw)}`);
    if (!res.ok) return [];
    const json = await res.json();
    const words = Array.isArray(json[1]) ? json[1].slice(0, 6) : [];
    return words.map((w) => ({
      type: 'engine',
      title: w,
      url: buildEngineUrl(w),
      score: 10
    }));
  } catch { return []; }
}

function renderSuggest() {
  const box = $('#suggest');
  if (!state.suggestSections.length) {
    box.innerHTML = '<div class="suggest-empty">没有匹配的结果</div>';
    box.hidden = false;
    return;
  }
  box.hidden = false;
  box.textContent = '';

  state.suggestSections.forEach((sec) => {
    const g = document.createElement('div');
    g.className = 'suggest-group';
    const label = document.createElement('div');
    label.className = 'suggest-group-label';
    label.textContent = sec.label;
    g.append(label);
    sec.items.forEach((item) => g.append(makeSuggestRow(item)));
    box.append(g);
  });

  // 重新给每个 item 绑定 hover click（保持 DOM 引用）
  const allRows = $$('.suggest-item', box);
  allRows.forEach((row, idx) => {
    row.addEventListener('mousemove', () => (state.suggestIndex = idx));
    row.addEventListener('click', (e) => {
      e.preventDefault();
      openSuggestItem(state.suggestItems[idx]);
      hideSuggest();
    });
  });
  highlightSuggest();
}

function makeSuggestRow(item) {
  const row = document.createElement('div');
  row.className = 'suggest-item';
  row.dataset.type = item.type;
  // 计算/货币项不跳转，视觉上弱化 pointer
  if (!item.url) row.style.cursor = 'default';

  const ico = document.createElement('div');
  ico.className = 's-ico';
  if (item.type === 'calc') {
    ico.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round"><path d="M5 9h14M5 15h14M10 4v16M14 4v16"/></svg>';
    ico.style.background = '#3b82f6';
  } else if (item.type === 'currency') {
    ico.textContent = '¥';
    ico.style.background = '#10b981';
  } else if (item.favicon && !textOnlyIcons()) {
    // 1.6.3 纯文字模式：建议行也不加载 favicon，直接走下面的首字分支。
    const img = document.createElement('img');
    img.draggable = false;
    img.src = item.favicon;
    img.alt = '';
    img.onerror = () => {
      img.remove();
      ico.textContent = (item.title || '?').charAt(0).toUpperCase();
      ico.style.background = `hsl(${hashHue(item.url)} 62% 46%)`;
    };
    ico.append(img);
  } else {
    ico.textContent = (item.title || '?').charAt(0).toUpperCase();
    ico.style.background = `hsl(${hashHue(item.url || item.title || '?')} 62% 46%)`;
  }

  const body = document.createElement('div');
  body.className = 's-body';
  const titleSpan = document.createElement('div');
  titleSpan.className = 's-title';
  titleSpan.textContent = item.title;
  const urlSpan = document.createElement('div');
  urlSpan.className = 's-url';
  // 命中简介时显示简介片段（比域名更能帮用户确认「就是这个」）
  urlSpan.textContent = item.snippet || item.url || item.badge || '';
  if (item.snippet) urlSpan.title = item.url;
  body.append(titleSpan, urlSpan);

  row.append(ico, body);

  if (item.type === 'group' && item.groupName) {
    const badge = document.createElement('span');
    badge.className = 's-badge';
    badge.textContent = item.groupName;
    row.append(badge);
  } else if (item.type === 'engine') {
    const badge = document.createElement('span');
    badge.className = 's-badge';
    badge.textContent = '搜索';
    row.append(badge);
  } else if (item.type === 'history' && item.visitCount > 1) {
    const badge = document.createElement('span');
    badge.className = 's-badge';
    badge.textContent = `访问 ${item.visitCount} 次`;
    row.append(badge);
  } else if (item.badge && !item.url) {
    // 计算/货币：badge 是表达式或汇率，不重复显示（已经在 urlSpan 里了）
  }

  return row;
}

function suggestMove(delta) {
  if (!state.suggestItems.length) return;
  state.suggestIndex = Math.max(0, Math.min(state.suggestItems.length - 1, state.suggestIndex + delta));
  highlightSuggest(true);
}

// scroll=false 用于首次渲染：预选高亮但不滚动，否则每敲一个字页面都可能跳一下
function highlightSuggest(scroll = false) {
  const rows = $$('.suggest-item', $('#suggest'));
  rows.forEach((r, i) => r.classList.toggle('selected', i === state.suggestIndex));
  if (scroll && state.suggestIndex >= 0 && rows[state.suggestIndex]) {
    rows[state.suggestIndex].scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
}

function openSuggestItem(item) {
  if (!item || !item.url) return; // 计算/货币项无 url，不跳转
  location.href = item.url;
}

export function hideSuggest() {
  $('#suggest').hidden = true;
  $('#suggest').innerHTML = '';
  state.suggestItems = [];
  state.suggestSections = [];
  state.suggestIndex = -1;
}
