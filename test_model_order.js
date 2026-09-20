// ============================================================
// 模型厂商排行榜顺序测试：
// 1. 引擎默认顺序与档位规则（名次 1-2 高档 / 3-5 中档 / 6-7 低档）
// 2. Node 端 engine 自动加载 js/model-order.js 并应用
// 3. applyChains / applyModelOrder 参数校验
// 4. 抓取脚本 parseVendorOrder：首次出现去重、缺失厂商补到末尾
// ============================================================

'use strict';
global.window = global;

var E = require('./js/engine.js');
var Updater = require('./scripts/update-model-order.js');
var orderCfg = Updater.readCurrent();

var passed = 0, failed = 0;
function check(cond, msg) {
  if (cond) { passed++; console.log('  ✓ ' + msg); }
  else { failed++; console.log('  ✗ ' + msg); }
}

console.log('=== 1. 档位规则 ===');
// 直接按 DEFAULT_VENDORS 重建一份，验证名次→档位映射与厂商池完整性
var defaults = ['openai', 'anthropic', 'meta', 'z-ai', 'xai', 'moonshot', 'qianwen'];
var builtOk = E.applyModelOrder({ vendors: defaults });
check(builtOk, '默认 7 厂商可构成完整连锁');
check(E.CHAINS.length === 7 && E.CHAIN_COUNT === 7, '连锁数恒为 7');
var tiers = E.CHAINS.map(function (c) { return c.tier; });
check(JSON.stringify(tiers) === JSON.stringify([2, 2, 1, 1, 1, 0, 0]),
  '档位按名次分布 2/2/1/1/1/0/0，实为 ' + tiers.join(','));
check(E.CHAINS.every(function (c, i) { return c.vendor === defaults[i]; }),
  '数组顺序=排行榜顺序（榜一在前）');
check(E.CHAINS.every(function (c) { return !!c.name && !!c.color && /\.svg$/.test(c.logo); }),
  '每条连锁都有名称/颜色/svg logo');

console.log('=== 2. 参数校验 ===');
check(!E.applyModelOrder(null), 'null 顺序被拒绝');
check(!E.applyModelOrder({ vendors: ['openai', 'anthropic'] }), '长度不足被拒绝');
check(!E.applyModelOrder({ vendors: ['openai', 'openai', 'meta', 'z-ai', 'xai', 'moonshot', 'nvidia'] }),
  '含未知厂商/去重后不足 7 家被拒绝');
check(!E.applyChains([{ name: 'X', color: '#000', tier: 0, logo: 'l.svg' }]), 'applyChains 非 7 条被拒绝');
// 应用一份乱序，确认引用不变（ui/ai 已捕获 E.CHAINS 引用）
var ref = E.CHAINS;
E.applyModelOrder({ vendors: ['qianwen', 'moonshot', 'xai', 'z-ai', 'meta', 'anthropic', 'openai'] });
check(E.CHAINS === ref && E.CHAINS[0].vendor === 'qianwen' && E.CHAINS[6].vendor === 'openai',
  '换序为原地替换，数组引用不变');

console.log('=== 3. Node 自动加载 js/model-order.js ===');
delete require.cache[require.resolve('./js/engine.js')];
var E2 = require('./js/engine.js');
if (orderCfg) {
  check(E2.CHAINS.map(function (c) { return c.vendor; }).join(',') === orderCfg.vendors.join(','),
    'engine 加载即采用 model-order 顺序: ' + orderCfg.vendors.join(' > '));
  check(E2.MODEL_ORDER.updatedAt === orderCfg.updatedAt, 'MODEL_ORDER.updatedAt 已同步');
} else {
  console.log('  (无 js/model-order.js，引擎使用内置默认顺序)');
}

console.log('=== 4. parseVendorOrder ===');
var htmlA = [
  '<img src="/model-providers/anthropic.svg"/><img src="/model-providers/openai.svg"/>',
  '<img src="/model-providers/anthropic.svg"/><img src="/model-providers/nvidia.svg"/>',
  '<img src="/model-providers/meta.svg"/><img src="/x/model-providers/evil.png.svg"/>',
  '<img src="/model-providers/google.svg"/>'
].join('');
var parsed = Updater.parseVendorOrder(htmlA);
check(parsed.slice(0, 3).join(',') === 'anthropic,openai,meta',
  '按首次出现去重、忽略未知厂商: ' + parsed.join(','));
check(parsed.length === 7 && parsed[parsed.length - 1] === 'qianwen',
  '页面缺失的厂商按默认顺序补到末尾（共 7 家）');

console.log('=== 结果 ===');
console.log(passed + ' 通过, ' + failed + ' 失败');
process.exit(failed ? 1 : 0);
