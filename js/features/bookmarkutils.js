// 书签导入 / 导出共用的纯工具：URL 清洗、去重键、名字规整。
// 不碰 DOM、不碰扩展 API，方便单独跑回归测试。
import { normalizeUrl, hostOf } from '../core/utils.js';

const MAX_TITLE = 20;
const MAX_GROUP_NAME = 12;

export function cleanUrl(raw) {
  const s = String(raw || '').trim();
  // 带非 http(s) 协议的（ftp:/mailto:/javascript: 等）直接拒绝，
  // 否则 normalizeUrl 会把它补成 https://ftp://... 这种假网址。
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^https?:/i.test(s)) return '';
  const u = normalizeUrl(s);
  if (!u || !/^https?:/i.test(u)) return '';
  return u;
}

// 去重键：协议 + 主机 + 路径（去掉末尾 / 和 #hash），保留 query
export function urlKey(raw) {
  try {
    const u = new URL(raw);
    const path = u.pathname.replace(/\/+$/, '');
    return `${u.protocol}//${u.host}${path}${u.search}`.toLowerCase();
  } catch {
    return String(raw || '').toLowerCase();
  }
}

export function titleOf(raw, url) {
  const t = String(raw || '').replace(/\s+/g, ' ').trim();
  return (t || hostOf(url)).slice(0, MAX_TITLE);
}

export function uniqueName(base, used) {
  const name = String(base || '收藏夹').trim().slice(0, MAX_GROUP_NAME) || '收藏夹';
  if (!used.has(name)) return name;
  for (let i = 2; i < 100; i += 1) {
    const suffix = ` ${i}`;
    const candidate = name.slice(0, MAX_GROUP_NAME - suffix.length) + suffix;
    if (!used.has(candidate)) return candidate;
  }
  return name;
}
