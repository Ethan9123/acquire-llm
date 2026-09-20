// ============================================================
// 模型厂商排行榜顺序更新脚本
// 数据源：https://aihot.news/leaderboard
//   页面上各模型条目的厂商标识图 /model-providers/<id>.svg 按综合指数
//   排名顺序出现，因此「首次出现顺序去重」即厂商排行榜顺序。
// 产物：
//   1. logos/<id>.svg —— 厂商 logo（直接取页面图片，缺失或内容变化时下载）
//   2. js/model-order.js —— 顺序配置（UMD，浏览器 <script> 与服务端 require 共用，
//      js/engine.js 读取后按序生成连锁定义）
// 用法：node scripts/update-model-order.js [--force]
//   --force 强制重新下载全部 logo
// ============================================================

'use strict';

var fs = require('fs');
var path = require('path');

var ROOT = path.resolve(__dirname, '..');
var ORDER_FILE = path.join(ROOT, 'js', 'model-order.js');
var LOGO_DIR = path.join(ROOT, 'logos');

var SOURCE_URL = 'https://aihot.news/leaderboard';
var LOGO_BASE = 'https://aihot.news/model-providers/';
var SOURCE_ID = 'aihot.news/leaderboard';

// 游戏内连锁取用的 7 家厂商（排行榜厂商 id → 游戏内品牌名由 engine.js 定义）
var TARGET_VENDORS = ['openai', 'anthropic', 'meta', 'z-ai', 'xai', 'moonshot', 'qianwen'];

// 站点用 nginx UA 黑名单挡 curl，需浏览器 User-Agent
var UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

// logo 底衬规范化：游戏内 logo 是「品牌色圆形底 + 图案」，源 SVG 自带品牌色图形
// （如蓝色千问放在紫色底上会看不清）。单色 logo 统一改写为白色图形（与旧版黑底白标
// 设计一致）；meta 为多色渐变、保留原样（engine 中给浅底）。
var GLYPH_FILL = {
  'openai': '#fff',
  'anthropic': '#fff',
  'z-ai': '#fff',
  'xai': '#fff',
  'moonshot': '#fff',
  'qianwen': '#fff'
};

function normalizeLogoSvg(buf, vendorId) {
  var glyph = GLYPH_FILL[vendorId];
  if (!glyph) return buf;
  var svg = buf.toString('utf8');
  svg = svg.replace(/fill="currentColor"/g, 'fill="' + glyph + '"');
  svg = svg.replace(/fill="#[0-9a-fA-F]{3,8}"/g, 'fill="' + glyph + '"');
  if (!/fill="/.test(svg)) {
    svg = svg.replace(/<svg\b/, '<svg fill="' + glyph + '"');
  }
  return Buffer.from(svg);
}

function fetchBuffer(url, timeoutMs) {
  return fetch(url, {
    headers: { 'User-Agent': UA, 'Accept': 'text/html,image/*,*/*' },
    signal: AbortSignal.timeout(timeoutMs || 20000)
  }).then(function (res) {
    if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + url);
    return res.arrayBuffer();
  }).then(function (buf) { return Buffer.from(buf); });
}

// 解析页面：按首次出现顺序去重得到厂商排行榜名次
function parseVendorOrder(html) {
  var re = /model-providers\/([a-z0-9-]+)\.svg/g;
  var seen = {};
  var order = [];
  var m;
  while ((m = re.exec(html))) {
    var id = m[1];
    if (seen[id]) continue;
    seen[id] = true;
    if (TARGET_VENDORS.indexOf(id) >= 0) order.push(id);
  }
  // 页面上缺失的厂商（如榜单改版）按默认顺序补到末尾，保证恒为 7 家
  TARGET_VENDORS.forEach(function (id) {
    if (!seen[id]) order.push(id);
  });
  if (order.length !== TARGET_VENDORS.length) {
    throw new Error('厂商顺序解析异常: ' + JSON.stringify(order));
  }
  return order;
}

function ensureLogo(vendorId, force) {
  var dest = path.join(LOGO_DIR, vendorId + '.svg');
  return fetchBuffer(LOGO_BASE + vendorId + '.svg').then(function (raw) {
    if (!raw.length || (raw.indexOf('<svg') < 0 && raw.indexOf('<?xml') < 0)) {
      throw new Error(vendorId + '.svg 内容异常');
    }
    var buf = normalizeLogoSvg(raw, vendorId);
    if (!force && fs.existsSync(dest) && fs.readFileSync(dest).compare(buf) === 0) {
      return null; // 内容未变化
    }
    fs.writeFileSync(dest, buf);
    return vendorId;
  }).catch(function (err) {
    if (fs.existsSync(dest)) return null; // 网络失败：保留本地旧 logo
    throw err;
  });
}

function writeFile(order, updatedAt) {
  var json = JSON.stringify(order, null, 2).replace(/\n\s+/g, ' ');
  var src =
    '// ============================================================\n' +
    '// 自动生成文件：连锁品牌顺序（勿手改）\n' +
    '// 数据源：' + SOURCE_URL + '\n' +
    '// 生成方式：node scripts/update-model-order.js（服务端每 24h 内自动检查刷新）\n' +
    '// 更新时间：' + updatedAt + '\n' +
    '// ============================================================\n' +
    '(function (global) {\n' +
    '  global.AcquireModelOrder = {\n' +
    '    source: ' + JSON.stringify(SOURCE_ID) + ',\n' +
    '    updatedAt: ' + JSON.stringify(updatedAt) + ',\n' +
    '    vendors: ' + json + '\n' +
    '  };\n' +
    '})(typeof window !== \'undefined\' ? window : globalThis);\n';
  fs.writeFileSync(ORDER_FILE, src);
}

// 读取当前配置（供服务端/测试对比新旧）
function readCurrent() {
  try {
    delete require.cache[require.resolve(ORDER_FILE)];
    require(ORDER_FILE);
    return globalThis.AcquireModelOrder || null;
  } catch (e) {
    return null;
  }
}

// 主流程：抓取 → 解析 → logo 下载 → 写配置。返回顺序对象；失败抛错（调用方兜底旧配置）
function update(opts) {
  opts = opts || {};
  return fetchBuffer(SOURCE_URL, opts.timeoutMs || 25000).then(function (buf) {
    var html = buf.toString('utf8');
    var vendors = parseVendorOrder(html);
    var prev = readCurrent();
    var changed = !prev || prev.vendors.join(',') !== vendors.join(',');
    // 顺序变化或 --force 时全量确保 logo，否则只补下载缺失的
    var full = opts.force || changed;
    var jobs = vendors.map(function (id) { return ensureLogo(id, full); });
    return Promise.all(jobs).then(function (refreshed) {
      var updatedAt = new Date().toISOString();
      writeFile(vendors, updatedAt);
      return {
        source: SOURCE_ID,
        updatedAt: updatedAt,
        vendors: vendors,
        changed: changed,
        logosRefreshed: refreshed.filter(Boolean)
      };
    });
  });
}

if (require.main === module) {
  update({ force: process.argv.indexOf('--force') >= 0 }).then(function (r) {
    console.log('厂商顺序已更新: ' + r.vendors.join(' > '));
    console.log('顺序变化: ' + (r.changed ? '是' : '否') +
      (r.logosRefreshed.length ? '；logo 更新: ' + r.logosRefreshed.join(',') : ''));
    console.log('配置文件: js/model-order.js（' + r.updatedAt + '）');
  }).catch(function (err) {
    console.error('更新失败（保留旧顺序）:', err.message);
    process.exit(1);
  });
}

module.exports = {
  update: update,
  readCurrent: readCurrent,
  parseVendorOrder: parseVendorOrder,
  TARGET_VENDORS: TARGET_VENDORS,
  ORDER_FILE: ORDER_FILE,
  SOURCE_URL: SOURCE_URL
};
