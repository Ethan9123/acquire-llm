// 综合测试：验证股票守恒、边界情况、规则正确性
global.window = global;
require('./js/engine.js');
require('./js/ai.js');
var E = global.AcquireEngine;
var AI = global.AcquireAI.AI;
require('./test_chains_legacy.js')(E); // 钉住旧连锁顺序：数值断言与每日排行榜顺序解耦

var errors = [];
function assert(cond, msg) {
  if (!cond) {
    errors.push(msg);
    console.log('FAIL:', msg);
  }
}

// 测试1: 股票守恒测试 - 初始状态
console.log('=== 测试1: 初始股票守恒 ===');
var g = new E.Game(['P0', 'P1', 'P2']);
for (var c = 0; c < E.CHAIN_COUNT; c++) {
  var totalShares = g.bankShares[c];
  for (var p = 0; p < g.playerCount; p++) {
    totalShares += g.players[p].shares[c];
  }
  assert(totalShares === E.SHARES_PER_CHAIN,
    '连锁 ' + E.CHAINS[c].name + ' 初始股票总数应为 ' + E.SHARES_PER_CHAIN + '，实为 ' + totalShares);
}

// 测试2: 建连锁后股票守恒（创始人股）
console.log('=== 测试2: 建连锁后股票守恒 ===');
// 找一个能建连锁的牌
var g2 = new E.Game(['P0', 'P1', 'P2']);
// 先手动设置一个简单场景：P0放相邻两张中立牌
g2.board = {};
g2.board['A1'] = { chain: -1, neutral: true };
g2.board['A2'] = { chain: -1, neutral: true };
g2.tiles = [];
g2.players[0].hand = ['A3']; // 放A3连接A1和A2，形成found
g2.currentPlayer = 0;
g2.phase = 'playTile';
// 重置连锁状态
g2.chainFounded = new Array(E.CHAIN_COUNT).fill(false);
g2.chainSize = new Array(E.CHAIN_COUNT).fill(0);
g2.bankShares = new Array(E.CHAIN_COUNT).fill(E.SHARES_PER_CHAIN);
for (var p = 0; p < 3; p++) {
  g2.players[p].shares = new Array(E.CHAIN_COUNT).fill(0);
  g2.players[p].cash = E.START_CASH;
}
g2.playTile('A3');
assert(g2.phase === 'chooseFound', '放A3应进入chooseFound阶段，实为 ' + g2.phase);
g2.foundChain(0); // 成立Grok
assert(g2.players[0].shares[0] === 1, '创始人应持有1股，实为 ' + g2.players[0].shares[0]);
assert(g2.bankShares[0] === E.SHARES_PER_CHAIN - 1, '银行库存应为24，实为 ' + g2.bankShares[0]);
var total0 = g2.bankShares[0];
for (var p = 0; p < 3; p++) total0 += g2.players[p].shares[0];
assert(total0 === E.SHARES_PER_CHAIN, '建连锁后股票总数应为25，实为 ' + total0);

// 测试3: 买股后股票守恒
console.log('=== 测试3: 买股后股票守恒 ===');
var g3 = new E.Game(['P0', 'P1', 'P2']);
// 先建一个连锁
g3.board = {};
g3.board['B1'] = { chain: -1, neutral: true };
g3.tiles = [];
g3.players[0].hand = ['B2'];
g3.currentPlayer = 0;
g3.phase = 'playTile';
g3.chainFounded = new Array(E.CHAIN_COUNT).fill(false);
g3.chainSize = new Array(E.CHAIN_COUNT).fill(0);
g3.bankShares = new Array(E.CHAIN_COUNT).fill(E.SHARES_PER_CHAIN);
for (var p = 0; p < 3; p++) {
  g3.players[p].shares = new Array(E.CHAIN_COUNT).fill(0);
  g3.players[p].cash = E.START_CASH;
}
g3.playTile('B2');
g3.foundChain(2); // 智谱（中档）
// 买股阶段
assert(g3.phase === 'buyStock', '建连锁后应进入buyStock，实为 ' + g3.phase);
var priceBefore = g3.players[0].cash;
var buys = new Array(E.CHAIN_COUNT).fill(0);
buys[2] = 2; // 买2股智谱
g3.buyStock(buys);
assert(g3.players[0].shares[2] === 1 + 2, '应持有3股，实为 ' + g3.players[0].shares[2]);
assert(g3.bankShares[2] === 25 - 1 - 2, '银行库存应为22，实为 ' + g3.bankShares[2]);
var totalT = g3.bankShares[2];
for (var p = 0; p < 3; p++) totalT += g3.players[p].shares[2];
assert(totalT === 25, '买股后智谱股票总数应为25，实为 ' + totalT);

// 测试4: 简单合并测试 - 验证吞并后规模和股票
console.log('=== 测试4: 简单合并 ===');
var g4 = new E.Game(['P0', 'P1', 'P2']);
// 设置场景：
// - Grok(0，低档)规模2在A1-A2
// - GPT(1，低档)规模3在A4-A5-A6
// - 放A3连接两者，GPT吞并Grok
g4.board = {};
g4.board['A1'] = { chain: 0, neutral: false };
g4.board['A2'] = { chain: 0, neutral: false };
g4.board['A4'] = { chain: 1, neutral: false };
g4.board['A5'] = { chain: 1, neutral: false };
g4.board['A6'] = { chain: 1, neutral: false };
g4.chainFounded[0] = true;
g4.chainFounded[1] = true;
g4.chainSize[0] = 2;
g4.chainSize[1] = 3;
g4.bankShares[0] = 24; // 创始人拿了1股
g4.bankShares[1] = 24;
g4.players[0].shares[0] = 1; // P0是Grok创始人
g4.players[1].shares[1] = 1; // P1是GPT创始人
g4.players[0].cash = 6000;
g4.players[1].cash = 6000;
g4.players[2].cash = 6000;
g4.players[0].hand = ['A3'];
g4.players[1].hand = [];
g4.players[2].hand = [];
g4.tiles = [];
g4.currentPlayer = 0;
g4.phase = 'playTile';
g4.pendingMerge = null;
g4.pendingFound = null;

var res = g4.playTile('A3');
assert(res.type === 'merge', 'A3应触发合并，实为 ' + res.type);
// GPT是最大的，应直接吞并Grok
assert(g4.phase === 'resolveHolder', '应进入resolveHolder阶段，实为 ' + g4.phase);
assert(g4.pendingMerge.acquirer === 1, '吞并方应为GPT，实为 ' + g4.pendingMerge.acquirer);
// P0持有1股Grok，是唯一持有者，从P0开始处置
assert(g4.pendingMerge.currentHolder === 0, '当前处置者应为P0，实为 ' + g4.pendingMerge.currentHolder);
// P0选择：售出1股
var cashBefore = g4.players[0].cash;
g4.resolveHolder({ hold: 0, trade: 0, sell: 1 });
// P0应获：第二大股东奖金？不，P0是唯一股东，应获第一+第二奖金
// Grok被吞并时规模2，低档，股价200，第一奖金2000，第二奖金1000，总共3000
var expectedCash = 6000 + 3000 + 200; // 起始+奖金+卖1股得200
assert(g4.players[0].cash === expectedCash,
  'P0现金应为' + expectedCash + '，实为 ' + g4.players[0].cash);
// 吞并后GPT规模应为3+2+1=6
assert(g4.chainSize[1] === 6, '吞并后GPT规模应为6，实为 ' + g4.chainSize[1]);
assert(g4.chainSize[0] === 0, 'Grok规模应为0，实为 ' + g4.chainSize[0]);
assert(g4.chainFounded[0] === false, 'Grok应不再成立');
// 股票守恒
var totalJ = g4.bankShares[1];
for (var p = 0; p < 3; p++) totalJ += g4.players[p].shares[1];
assert(totalJ === 25, '合并后GPT股票总数应为25，实为 ' + totalJ);
var totalM = g4.bankShares[0];
for (var p = 0; p < 3; p++) totalM += g4.players[p].shares[0];
assert(totalM === 25, '合并后Grok股票总数应为25，实为 ' + totalM);

// 测试5: 股价表验证
console.log('=== 测试5: 股价表验证 ===');
var priceTests = [
  // [tier, size, expectedPrice]
  [0, 2, 200], [0, 3, 300], [0, 4, 400], [0, 5, 500],
  [0, 6, 600], [0, 10, 600], [0, 11, 700], [0, 20, 700],
  [0, 21, 800], [0, 30, 800], [0, 31, 900], [0, 40, 900],
  [0, 41, 1000], [0, 100, 1000],
  [1, 2, 300], [1, 5, 600], [1, 10, 700], [1, 20, 800],
  [1, 30, 900], [1, 40, 1000], [1, 41, 1100],
  [2, 2, 400], [2, 5, 700], [2, 10, 800], [2, 20, 900],
  [2, 30, 1000], [2, 40, 1100], [2, 41, 1200]
];
priceTests.forEach(function (t) {
  var price = E.stockPrice(t[0], t[1]);
  assert(price === t[2], 'tier ' + t[0] + ' size ' + t[1] + ' 股价应为' + t[2] + '，实为' + price);
});

// 测试6: 奖金计算验证
console.log('=== 测试6: 奖金计算验证 ===');
// 低档规模2：股价200，第一2000，第二1000
var b = E.bonusFor(0, 2);
assert(b[0] === 2000 && b[1] === 1000, '低档size2奖金应为[2000,1000]，实为[' + b[0] + ',' + b[1] + ']');
// 高档规模41：股价1200，第一12000，第二6000
var b2 = E.bonusFor(2, 41);
assert(b2[0] === 12000 && b2[1] === 6000, '高档size41奖金应为[12000,6000]，实为[' + b2[0] + ',' + b2[1] + ']');

// 测试7: 多次运行AI游戏，检查是否有异常和股票守恒
console.log('=== 测试7: 10次AI游戏稳定性测试 ===');
var ai = new AI();
function runAIStep(g) {
  // 合并处置阶段可能连续涉及多个持有者，循环处理
  var guard = 0;
  while (g.phase === 'resolveHolder' && guard < 100) {
    var d = ai.decide(g);
    if (g.players[g.pendingMerge.currentHolder].isAI) {
      g.resolveHolder({ hold: d.hold, trade: d.trade, sell: d.sell });
    }
    guard++;
  }
  if (g.phase === 'chooseFound') {
    var d2 = ai.decide(g);
    g.foundChain(d2.chain);
    return true;
  }
  if (g.phase === 'chooseAcquirer') {
    var d3 = ai.decide(g);
    g.chooseAcquirer(d3.chain);
    return true;
  }
  if (g.phase === 'playTile') {
    if (g.players[g.currentPlayer].hand.length === 0) {
      if (g.tiles.length === 0) { g._endTurn(); return true; }
      g._endTurn(); return true;
    }
    if (g.canSkipPlay()) { g.skipPlay(); return true; }
    var d4 = ai.decide(g);
    if (d4.action === 'playTile') { g.playTile(d4.tile); return true; }
    return false;
  }
  if (g.phase === 'buyStock') {
    var d5 = ai.decide(g);
    if (d5.action === 'declareEnd') { g.declareEnd(); return true; }
    var total = d5.shares.reduce(function (a, b) { return a + b; }, 0);
    if (total > 0) g.buyStock(d5.shares);
    else g.skipBuy();
    return true;
  }
  return false;
}

for (var game = 0; game < 20; game++) {
  var g7 = new E.Game(['AI0', 'AI1', 'AI2']);
  // 标记都是AI
  for (var p = 0; p < 3; p++) g7.players[p].isAI = true;
  var turns = 0;
  var ok = true;
  while (!g7.gameOver && turns < 2000) {
    // 验证股票守恒
    for (var c = 0; c < E.CHAIN_COUNT; c++) {
      var total = g7.bankShares[c];
      for (var p = 0; p < g7.playerCount; p++) {
        total += g7.players[p].shares[c];
      }
      if (total !== E.SHARES_PER_CHAIN) {
        errors.push('游戏' + game + '回合' + turns + '连锁' + E.CHAINS[c].name + '股票不守恒: ' + total + '/25');
        ok = false;
        break;
      }
    }
    if (!ok) break;
    
    var stepOk = runAIStep(g7);
    if (!stepOk) {
      if (g7.phase === 'resolveHolder') continue;
      errors.push('游戏' + game + '卡在phase: ' + g7.phase + ' 玩家:' + g7.currentPlayer);
      ok = false;
      break;
    }
    turns++;
    while (g7.phase === 'resolveHolder') {
      var dd = ai.decide(g7);
      g7.resolveHolder({ hold: dd.hold, trade: dd.trade, sell: dd.sell });
    }
  }
  if (ok) {
    assert(g7.gameOver, '游戏' + game + '应正常结束，phase=' + g7.phase + ' turns=' + turns);
    // 验证棋盘规模
    var boardChainCount = {};
    for (var t in g7.board) {
      var chain = g7.board[t].chain;
      if (chain >= 0) {
        boardChainCount[chain] = (boardChainCount[chain] || 0) + 1;
      }
    }
    for (var c = 0; c < E.CHAIN_COUNT; c++) {
      if (g7.chainFounded[c]) {
        assert(boardChainCount[c] === g7.chainSize[c],
          '游戏' + game + '连锁' + E.CHAINS[c].name + '规模不一致: board=' + (boardChainCount[c]||0) + ' chainSize=' + g7.chainSize[c]);
      }
    }
    console.log('  游戏' + game + '完成，' + turns + '回合，胜者: ' + (g7.ranking ? g7.ranking[0].name + ' $' + g7.ranking[0].cash : '?'));
  }
}

// 结果
console.log('\n=== 测试结果 ===');
if (errors.length === 0) {
  console.log('所有测试通过！');
} else {
  console.log('发现 ' + errors.length + ' 个问题:');
  errors.forEach(function(e, i) { console.log('  ' + (i+1) + '. ' + e); });
}
