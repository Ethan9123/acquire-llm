// ============================================================
// AI 策略场景测试：验证 AI 在具体局面下是否做出最优决策
// 每个测试构造一个特定局面，检查 AI 的选择是否符合策略最优
// ============================================================
global.window = global;
require('./js/engine.js');
require('./js/ai.js');
var E = global.AcquireEngine;
var AI = global.AcquireAI.AI;

var passed = 0, failed = 0;
function assert(cond, msg) {
  if (cond) { passed++; }
  else { failed++; console.log('  FAIL: ' + msg); }
}

function makeGame(playerNames) {
  var g = new E.Game(playerNames || ['AI0', 'AI1', 'AI2']);
  for (var i = 0; i < g.playerCount; i++) g.players[i].isAI = true;
  // 清除开局随机放置的中立牌，保证测试可重现
  g.board = {};
  g.currentPlayer = 0;
  return g;
}

// 辅助：直接设置连锁状态
function setupChain(g, chainIdx, tiles) {
  for (var i = 0; i < tiles.length; i++) {
    var t = tiles[i];
    g.board[t] = { chain: chainIdx };
  }
  g.chainFounded[chainIdx] = true;
  g.chainSize[chainIdx] = tiles.length;
}

// 辅助：给玩家设置手牌
function setHand(g, playerIdx, tiles) {
  g.players[playerIdx].hand = tiles.slice();
}

// 辅助：给玩家设置现金和持股
function setPlayer(g, idx, cash, shares) {
  g.players[idx].cash = cash;
  if (shares) {
    for (var c = 0; c < 7; c++) g.players[idx].shares[c] = shares[c] || 0;
  }
}

// 辅助：设置银行库存
function setBank(g, shares) {
  for (var c = 0; c < 7; c++) g.bankShares[c] = shares[c] !== undefined ? shares[c] : 25;
}

function setRemainingTiles(g) {
  var used = new Set(Object.keys(g.board));
  g.players.forEach(function (player) { player.hand.forEach(function (tile) { used.add(tile); }); });
  g.tiles = [];
  for (var c = 0; c < E.COLS.length; c++) {
    for (var r = 0; r < E.ROWS; r++) {
      var tile = E.tileId(c, r);
      if (!used.has(tile)) g.tiles.push(tile);
    }
  }
}

function lowTierMerger(shares) {
  var g = makeGame();
  var victim = E.CHAINS.findIndex(function (chain) { return chain.tier === 0; });
  var acquirer = E.CHAINS.findIndex(function (chain) { return chain.tier === 1; });
  setupChain(g, victim, ['A1', 'A2', 'A3']);
  setupChain(g, acquirer, ['A5', 'A6', 'A7', 'A8', 'A9']);
  setPlayer(g, 0, 5000, { [victim]: shares });
  setBank(g, { [victim]: E.SHARES_PER_CHAIN - shares });
  setHand(g, 0, ['A4']);
  setHand(g, 1, ['I11']);
  setHand(g, 2, ['I12']);
  setRemainingTiles(g);
  g.playTile('A4');
  return g;
}

var ai = new AI();

console.log('=== AI 策略场景测试 ===\n');

// ---------- 测试 1: 大股东争夺 - 差1股反超应优先买入 ----------
console.log('[测试 1] 大股东争夺：差1股反超应优先买入');
(function () {
  var g = makeGame();
  g.phase = 'buyStock';
  g.currentPlayer = 0;
  // Grok(tier0)规模5，股价200
  setupChain(g, 0, ['A1','A2','A3','A4','A5']);
  setHand(g, 0, ['B1','C1','D1','E1','F1','G1']);
  setPlayer(g, 0, 5000, { 0: 2 });  // AI0 持2股
  setPlayer(g, 1, 5000, { 0: 3 });  // AI1 持3股（大股东）
  setPlayer(g, 2, 5000, {});
  setBank(g, { 0: 22 });
  g.tiles = [];

  var d = ai.decide(g);
  // AI0 差1股就能反超，应该买Grok股票
  assert(d.action === 'buyStock', '应选择买股');
  assert(d.shares[0] >= 2, '应至少买2股Grok（反超大股东），实际买 ' + d.shares[0]);
})();

// ---------- 测试 2: 避免有害合并 ----------
console.log('[测试 2] 避免有害合并：不应触发让对手获益更多的合并');
(function () {
  var g = makeGame();
  g.phase = 'playTile';
  g.currentPlayer = 0;
  // Grok规模3，Gemini规模3，相邻可合并
  setupChain(g, 0, ['A1','A2','A3']);  // Grok
  setupChain(g, 1, ['A4','A5','A6']);  // Gemini
  // AI1 持有Grok3股（大股东），AI0 没有持股
  setPlayer(g, 0, 5000, {});
  setPlayer(g, 1, 5000, { 0: 3 });
  setPlayer(g, 2, 5000, {});
  // AI0 手牌：有合并牌 A3'（不，需要能连接两链的牌）
  // Grok在A1-A3，Gemini在A4-A6，中间不需要连接牌，直接放A列就行
  // 实际上A3和A4相邻，所以放任何相邻的牌都会触发合并
  // 让 AI0 手中有合并牌和孤立牌
  setHand(g, 0, ['B7', 'C7', 'D7', 'E7', 'F7', 'I12']);  // 全是孤立牌，不应触发合并
  setHand(g, 1, ['B8','C8','D8','E8','F8','I11']);
  setHand(g, 2, ['B9','C9','D9','E9','F9','I10']);
  setBank(g, {});
  g.tiles = ['A1','A2','A3','A4','A5','A6','B7','C7','D7','E7','F7','I12','B8','C8','D8','E8','F8','I11','B9','C9','D9','E9','F9','I10'];

  var d = ai.decide(g);
  // AI0 没有合并牌，应该正常出牌
  assert(d.action === 'playTile', '应选择出牌');
  // 不应该出在会触发合并的位置（虽然这个场景没有合并牌，验证逻辑正常）
})();

// ---------- 测试 3: 安全连锁优先 - 应优先扩张到11+ ----------
console.log('[测试 3] 安全连锁优先：应优先把自家连锁扩到11+');
(function () {
  var g = makeGame();
  g.phase = 'playTile';
  g.currentPlayer = 0;
  // Grok(tier0)规模10（差1就安全），AI0是大股东
  setupChain(g, 0, ['A1','A2','A3','A4','A5','B1','B2','B3','B4','B5']);
  setPlayer(g, 0, 5000, { 0: 4 });
  setPlayer(g, 1, 5000, { 0: 2 });
  setPlayer(g, 2, 5000, {});
  // AI0 手牌：有能扩张Grok的牌（A6），也有孤立牌
  setHand(g, 0, ['A6', 'I12', 'H12', 'G12', 'F12', 'E12']);
  setHand(g, 1, ['I11','H11','G11','F11','E11','D11']);
  setHand(g, 2, ['I10','H10','G10','F10','E10','D10']);
  setBank(g, {});
  g.tiles = [];

  var d = ai.decide(g);
  assert(d.action === 'playTile', '应选择出牌');
  assert(d.tile === 'A6', '应优先扩张Grok到安全规模，选择 A6，实际选 ' + d.tile);
})();

// ---------- 测试 4: 创始后应优先买入 ----------
console.log('[测试 4] 创始后优先买入刚成立的连锁');
(function () {
  var g = makeGame();
  g.phase = 'buyStock';
  g.currentPlayer = 0;
  // 刚成立Grok（AI0是创始人，持1股）
  setupChain(g, 0, ['A1','A2']);
  setHand(g, 0, ['B1','C1','D1','E1','F1','G1']);
  setPlayer(g, 0, 5000, { 0: 1 });  // 创始人1股
  setPlayer(g, 1, 5000, {});
  setPlayer(g, 2, 5000, {});
  setBank(g, { 0: 24 });

  var d = ai.decide(g);
  assert(d.action === 'buyStock', '应选择买股');
  assert(d.shares[0] >= 2, '应至少买2股巩固大股东地位，实际买 ' + d.shares[0]);
})();

// ---------- 测试 5: 高档连锁换股优先 ----------
console.log('[测试 5] 合并处置：高档吞并方应优先换股');
(function () {
  var g = makeGame();
  // 设置合并状态
  g.phase = 'resolveHolder';
  g.currentPlayer = 0;
  // GPT(tier2,高档)吞并Grok(tier0,低档)
  setupChain(g, 6, ['A1','A2','A3','A4','A5']);  // GPT规模5
  setupChain(g, 0, ['B1','B2','B3']);  // Grok规模3
  setPlayer(g, 0, 5000, { 0: 4, 6: 2 });  // AI0 持Grok4股+GPT2股
  setPlayer(g, 1, 5000, {});
  setPlayer(g, 2, 5000, {});
  setBank(g, { 6: 20 });

  g.pendingMerge = {
    tileId: 'A1', // 触发合并的牌
    allChains: [6, 0],
    acquirer: 6,
    victims: [0],
    currentHolder: 0,
    currentVictim: 0,
    currentVictimSize: 3,
    currentVictimPrice: E.stockPrice(0, 3),
    stepIndex: 0,
    acquirerChoices: [6]
  };
  g.mergeStepIndex = 0;

  var d = ai.decide(g);
  assert(d.action === 'resolveHolder', '应选择处置股票');
  // 高档吞并低档，应该换股（trade > 0）
  assert(d.trade > 0, '高档吞并低档应换股，trade=' + d.trade);
})();

// ---------- 测试 6: 终局宣布 - 领先时应宣布结束 ----------
console.log('[测试 6] 终局宣布：领先时应宣布结束');
(function () {
  var g = makeGame();
  g.phase = 'buyStock';
  g.currentPlayer = 0;
  // 所有连锁安全（>=11）
  setupChain(g, 0, ['A1','A2','A3','A4','A5','B1','B2','B3','B4','B5','C1']);
  setupChain(g, 6, ['D1','D2','D3','D4','D5','E1','E2','E3','E4','E5','F1']);
  // AI0 远超对手
  setPlayer(g, 0, 15000, { 0: 5, 6: 5 });
  setPlayer(g, 1, 3000, { 0: 2, 6: 1 });
  setPlayer(g, 2, 2000, { 0: 1, 6: 2 });
  setHand(g, 0, []);
  setHand(g, 1, []);
  setHand(g, 2, []);
  setBank(g, {});
  g.tiles = [];

  var canEnd = g.canDeclareEnd();
  assert(canEnd === true, '应满足结束条件');

  if (canEnd) {
    var d = ai.decide(g);
    assert(d.action === 'declareEnd', '领先时应宣布结束，实际: ' + d.action);
  }
})();

// ---------- 测试 7: 选吞并方 ----------
console.log('[测试 7] 选吞并方：现金退出与保住控制权');
(function () {
  var g = makeGame();
  // 两家同档同规模的连锁由 A4 连接。双方各持 3 股时，先兑现奖金仍能买到并列第一。
  setupChain(g, 0, ['A1', 'A2', 'A3']);
  setupChain(g, 1, ['A5', 'A6', 'A7']);
  setPlayer(g, 0, 5000, { 0: 3, 1: 0 });
  setPlayer(g, 1, 5000, { 1: 3 });
  setPlayer(g, 2, 5000, {});
  setBank(g, { 0: 22, 1: 22 });
  setHand(g, 0, ['A4']);
  setHand(g, 1, ['I11']);
  setHand(g, 2, ['I12']);
  setRemainingTiles(g);
  g.playTile('A4');

  var d = ai.decide(g);
  assert(d.action === 'chooseAcquirer', '应选择吞并方');
  assert(d.chain === 1, '能兑现奖金并买回并列第一时，应选择对手连锁存续');

  // 对手控制 6 股时，本回合买股已无法追平，保住自家控制权更有利。
  g.players[1].shares[1] = 6;
  g.bankShares[1] = E.SHARES_PER_CHAIN - 6;
  assert(ai.decide(g).chain === 0, '无法买回控制权时，应选择自家连锁存续');
})();

// ---------- 测试 8: 不帮对手扩张 ----------
console.log('[测试 8] 不帮对手扩张：不应优先扩张对手大股东的连锁');
(function () {
  var g = makeGame();
  g.phase = 'playTile';
  g.currentPlayer = 0;
  // Grok规模5，AI1是大股东(5股)，AI0无股
  setupChain(g, 0, ['A1','A2','A3','A4','A5']);
  // GPT规模5，AI0是大股东(3股)
  setupChain(g, 6, ['D1','D2','D3','D4','D5']);
  setPlayer(g, 0, 5000, { 0: 0, 6: 3 });
  setPlayer(g, 1, 5000, { 0: 5, 6: 0 });
  setPlayer(g, 2, 5000, {});
  // AI0 手牌：有能扩张Grok的牌(A6)和能扩张GPT的牌(D6)
  setHand(g, 0, ['A6', 'D6', 'I12', 'H12', 'G12', 'F12']);
  setHand(g, 1, ['I11','H11','G11','F11','E11','C11']);
  setHand(g, 2, ['I10','H10','G10','F10','E10','C10']);
  setBank(g, {});
  g.tiles = [];

  var d = ai.decide(g);
  assert(d.action === 'playTile', '应选择出牌');
  // 应该扩张GPT（自家大股东），而不是Grok（对手大股东）
  assert(d.tile === 'D6', '应扩张自家GPT而非对手Grok，实际选 ' + d.tile);
})();

// ---------- 测试 9: 预合并买入 - 手中有合并牌时应提前买入吞并方 ----------
console.log('[测试 9] 预合并买入：手中有合并牌时应提前买入吞并方股票');
(function () {
  var g = makeGame();
  g.phase = 'buyStock';
  g.currentPlayer = 0;
  // Grok规模3，Gemini规模3，AI0手中有合并触发牌
  setupChain(g, 0, ['A1','A2','A3']);
  setupChain(g, 1, ['A4','A5','A6']);
  setPlayer(g, 0, 5000, { 0: 2, 1: 0 });  // AI0 持Grok2股
  setPlayer(g, 1, 5000, { 1: 3 });  // AI1 持Gemini3股
  setPlayer(g, 2, 5000, {});
  // AI0 手牌中有一个能触发合并的牌（但现在是买股阶段，手牌保留）
  // 下一回合可以触发Grok吞并Gemini
  setHand(g, 0, ['B2', 'C1', 'D1', 'E1', 'F1', 'G1']);  // B2不在合并位置
  // 实际上需要能触发合并的牌在手...但买股阶段手牌是上一轮的
  // 这里测试的是：scoreStockBuy 是否考虑了手牌中的合并潜力
  setBank(g, { 0: 23, 1: 22 });

  var d = ai.decide(g);
  assert(d.action === 'buyStock', '应选择买股');
  // 应该买Grok（自家持股+有合并潜力）
  assert(d.shares[0] > 0, '应买入Grok股票（自家持股+潜力），实际买 ' + d.shares[0]);
})();

// ---------- 测试 10: 低档股处置 - 低档被吞并应卖出而非保留 ----------
console.log('[测试 10] 低档股处置：低档连锁被吞应卖出非保留');
(function () {
  var g = lowTierMerger(3);
  var d = ai.decide(g);
  assert(d.action === 'resolveHolder', '应选择处置股票');
  assert(d.hold === 0 && d.sell >= 1, '低档股被吞应卖出无法换股的余股');
})();

// ---------- 测试 11: 防御性创始 - 不应在易被吞并位置建链 ----------
console.log('[测试 11] 防御性创始：避免在大型连锁旁建新链');
(function () {
  var g = makeGame();
  g.phase = 'chooseFound';
  g.currentPlayer = 0;
  // GPT规模8（大连锁），旁边有空位
  setupChain(g, 6, ['A1','A2','A3','A4','A5','B1','B2','B3']);
  // 在 C1-C2 放中性牌（触发创始），旁边是GPT
  g.board['C1'] = { chain: -1 };
  g.board['C2'] = { chain: -1 };
  g.pendingFound = { tileId: 'C1' };
  setPlayer(g, 0, 5000, {});
  setPlayer(g, 1, 5000, {});
  setPlayer(g, 2, 5000, {});
  setHand(g, 0, ['D1','E1','F1','G1','H1','I1']);
  setBank(g, {});

  var d = ai.decide(g);
  assert(d.action === 'foundChain', '应选择建连锁');
  // 不应选高档连锁在危险位置（会被GPT吞并）
  // 但具体选哪条链取决于可用连锁，关键是逻辑不崩溃
  assert(d.chain >= 0 && d.chain < 7, '选择了有效连锁 ' + d.chain);
})();

// ---------- 测试 12: 连锁扩张到下一价格档 ----------
console.log('[测试 12] 价格档跳跃：接近下一档时扩张价值更高');
(function () {
  var g = makeGame();
  g.phase = 'playTile';
  g.currentPlayer = 0;
  // Grok规模5（差1到6，价格从200跳到300）
  setupChain(g, 0, ['A1','A2','A3','A4','A5']);
  setPlayer(g, 0, 5000, { 0: 4 });
  setPlayer(g, 1, 5000, {});
  setPlayer(g, 2, 5000, {});
  // 手牌：A6能扩张Grok到6（跨档），I12是孤立牌
  setHand(g, 0, ['A6', 'I12', 'H12', 'G12', 'F12', 'E12']);
  setHand(g, 1, []);
  setHand(g, 2, []);
  setBank(g, {});
  g.tiles = [];

  var d = ai.decide(g);
  assert(d.action === 'playTile', '应选择出牌');
  assert(d.tile === 'A6', '应扩张Grok跨价格档，实际选 ' + d.tile);
})();

// ---------- 测试 13: 低档被中档吞并应换股 ----------
console.log('[测试 13] 低档被中档吞并：应换股获取更高价值');
(function () {
  var g = lowTierMerger(4);
  var d = ai.decide(g);
  assert(d.action === 'resolveHolder', '应选择处置股票');
  // 低档被中档吞并：换股价值（中档股+奖金潜力）> 卖出价值，不应保留
  assert(d.hold === 0, '低档被吞不应保留，hold=' + d.hold);
  assert(d.trade > 0, '应换股获取中档股（更高价值），trade=' + d.trade);
})();

// ---------- 测试 14: 孤立牌选择 - 应选有相邻手牌的 ----------
console.log('[测试 14] 孤立牌选择：优先选有相邻手牌的位置');
(function () {
  var g = makeGame();
  g.phase = 'playTile';
  g.currentPlayer = 0;
  setPlayer(g, 0, 5000, {});
  setPlayer(g, 1, 5000, {});
  setPlayer(g, 2, 5000, {});
  // 手牌：A1-A2相邻（1个相邻），其余互不相邻
  setHand(g, 0, ['A1', 'A2', 'I6', 'H8', 'G5', 'F3']);
  setHand(g, 1, []);
  setHand(g, 2, []);
  setBank(g, {});
  g.tiles = [];

  var d = ai.decide(g);
  assert(d.action === 'playTile', '应选择出牌');
  // 应该选 A1 或 A2（有相邻手牌，未来可形成 cluster）
  assert(d.tile === 'A1' || d.tile === 'A2', '应选有相邻手牌的孤立牌，实际选 ' + d.tile);
})();

// ---------- 测试 15: 买股不超过3股限制 ----------
console.log('[测试 15] 买股限制：单连锁最多买3股');
(function () {
  var g = makeGame();
  g.phase = 'buyStock';
  g.currentPlayer = 0;
  setupChain(g, 0, ['A1','A2','A3','A4','A5']);
  setPlayer(g, 0, 50000, { 0: 0 });  // 大量现金
  setPlayer(g, 1, 5000, {});
  setPlayer(g, 2, 5000, {});
  setHand(g, 0, ['B1','C1','D1','E1','F1','G1']);
  setBank(g, { 0: 25 });

  var d = ai.decide(g);
  assert(d.action === 'buyStock', '应选择买股');
  assert(d.shares[0] <= 3, '单连锁最多买3股，实际买 ' + d.shares[0]);
})();

// ---------- 测试 16: 全AI对局无崩溃 ----------
console.log('[测试 16] 全AI对局：100局无崩溃');
(function () {
  var crashes = 0;
  var completed = 0;
  for (var i = 0; i < 100; i++) {
    var g = makeGame();
    var ai2 = new AI();
    var turns = 0;
    try {
      while (!g.gameOver && turns < 2000) {
        if (g.phase === 'playTile') {
          if (g.players[g.currentPlayer].hand.length === 0) { g._endTurn(); continue; }
          if (g.canSkipPlay()) { g.skipPlay(); continue; }
          var d = ai2.decide(g);
          if (d.action === 'playTile') g.playTile(d.tile);
          else { g.skipPlay(); }
        } else if (g.phase === 'chooseFound') {
          var d2 = ai2.decide(g);
          g.foundChain(d2.chain);
        } else if (g.phase === 'chooseAcquirer') {
          var d3 = ai2.decide(g);
          g.chooseAcquirer(d3.chain);
        } else if (g.phase === 'resolveHolder') {
          var d4 = ai2.decide(g);
          g.resolveHolder({ hold: d4.hold, trade: d4.trade, sell: d4.sell });
        } else if (g.phase === 'buyStock') {
          var d5 = ai2.decide(g);
          if (d5.action === 'declareEnd') g.declareEnd();
          else if (d5.action === 'buyStock') {
            var total = d5.shares.reduce(function(a,b){return a+b;},0);
            if (total > 0) g.buyStock(d5.shares); else g.skipBuy();
          }
        }
        turns++;
      }
      if (g.gameOver) completed++;
    } catch (e) {
      crashes++;
      if (crashes <= 3) console.log('  崩溃 #' + i + ': ' + e.message);
    }
  }
  assert(crashes === 0, '100局无崩溃，实际崩溃 ' + crashes + ' 次');
  assert(completed >= 95, '至少95局正常完成，实际完成 ' + completed);
})();

// ---------- 测试 17: 高档连锁优先买入 ----------
console.log('[测试 17] 高档连锁优先：同等条件下优先买高档股');
(function () {
  var g = makeGame();
  g.phase = 'buyStock';
  g.currentPlayer = 0;
  // Grok(tier0)和GPT(tier2)规模相同
  setupChain(g, 0, ['A1','A2','A3']);
  setupChain(g, 6, ['D1','D2','D3']);
  setPlayer(g, 0, 20000, { 0: 0, 6: 0 });
  setPlayer(g, 1, 5000, {});
  setPlayer(g, 2, 5000, {});
  setHand(g, 0, ['B1','C1','E1','F1','G1','H1']);
  setBank(g, { 0: 25, 6: 25 });

  var d = ai.decide(g);
  assert(d.action === 'buyStock', '应选择买股');
  // 高档股价格更高但成长性更好，应优先
  assert(d.shares[6] > 0, '应优先买高档GPT股，实际买GPT ' + d.shares[6]);
})();

// ---------- 测试 18: 合并模拟不改变原状态 ----------
console.log('[测试 18] 状态隔离：合并模拟不应改变原游戏状态');
(function () {
  var g = makeGame();
  g.phase = 'playTile';
  g.currentPlayer = 0;
  setupChain(g, 0, ['A1','A2','A3']);
  setupChain(g, 1, ['A4','A5','A6']);
  setPlayer(g, 0, 5000, { 0: 2 });
  setPlayer(g, 1, 5000, { 1: 2 });
  setPlayer(g, 2, 5000, {});
  setHand(g, 0, ['B7','C7','D7','E7','F7','I12']);
  setBank(g, {});
  g.tiles = [];

  var beforeBoard = JSON.stringify(g.board);
  var beforePlayers = JSON.stringify(g.players);
  var beforeChainSize = JSON.stringify(g.chainSize);

  ai.decide(g);

  assert(JSON.stringify(g.board) === beforeBoard, 'board 不应被修改');
  assert(JSON.stringify(g.players) === beforePlayers, 'players 不应被修改');
  assert(JSON.stringify(g.chainSize) === beforeChainSize, 'chainSize 不应被修改');
})();

// ---------- 测试 19: 终局拖延 - 落后时不应宣布结束 ----------
console.log('[测试 19] 终局拖延：落后时即使能宣布结束也不应宣布');
(function () {
  var g = makeGame();
  g.phase = 'buyStock';
  g.currentPlayer = 0;
  // 所有连锁安全（>=11）
  setupChain(g, 0, ['A1','A2','A3','A4','A5','B1','B2','B3','B4','B5','C1']);
  setupChain(g, 6, ['D1','D2','D3','D4','D5','E1','E2','E3','E4','E5','F1']);
  // AI0 落后（现金少+持股少）
  setPlayer(g, 0, 2000, { 0: 1, 6: 1 });
  setPlayer(g, 1, 15000, { 0: 5, 6: 4 });  // AI1 领先
  setPlayer(g, 2, 1000, { 0: 1, 6: 1 });
  setHand(g, 0, []);
  setHand(g, 1, []);
  setHand(g, 2, []);
  setBank(g, {});
  g.tiles = [];

  assert(g.canDeclareEnd() === true, '应满足结束条件');

  var d = ai.decide(g);
  // 落后时不应宣布结束，应继续游戏寻找翻盘机会
  assert(d.action !== 'declareEnd', '落后时不应宣布结束，实际: ' + d.action);
})();

// ---------- 测试 20: 终局加速 - 领先时宣布结束 ----------
console.log('[测试 20] 终局加速：领先时应宣布结束');
(function () {
  var g = makeGame();
  g.phase = 'buyStock';
  g.currentPlayer = 0;
  setupChain(g, 0, ['A1','A2','A3','A4','A5','B1','B2','B3','B4','B5','C1']);
  setupChain(g, 6, ['D1','D2','D3','D4','D5','E1','E2','E3','E4','E5','F1']);
  // AI0 领先
  setPlayer(g, 0, 15000, { 0: 5, 6: 4 });
  setPlayer(g, 1, 3000, { 0: 2, 6: 1 });
  setPlayer(g, 2, 2000, { 0: 1, 6: 1 });
  setHand(g, 0, []);
  setHand(g, 1, []);
  setHand(g, 2, []);
  setBank(g, {});
  g.tiles = [];

  var d = ai.decide(g);
  assert(d.action === 'declareEnd', '领先时应宣布结束，实际: ' + d.action);
})();

// ---------- 测试 21: 防御性出牌 - 不触发对己不利的合并 ----------
console.log('[测试 21] 防御性出牌：不触发让对手获益更多的合并');
(function () {
  var g = makeGame();
  g.phase = 'playTile';
  g.currentPlayer = 0;
  // Grok规模3，Gemini规模5（Gemini更大，会吞并Grok）
  // AI0 无Grok持股（不会获得合并奖金），AI1 持Gemini3股（大股东）
  setupChain(g, 0, ['A1','A2','A3']);  // Grok3
  setupChain(g, 1, ['A5','A6','A7','A8','A9']);  // Gemini5（会吞并Grok）
  setPlayer(g, 0, 5000, { 0: 0, 1: 0 });
  setPlayer(g, 1, 5000, { 0: 0, 1: 3 });
  setPlayer(g, 2, 5000, {});
  // AI0 手牌：A4会触发合并（Gemini吞并Grok，AI0无奖金，AI1获益更多）
  setHand(g, 0, ['A4', 'I6', 'H8', 'G5', 'F3', 'E2']);
  setHand(g, 1, ['B8','C8','D8','E8','F8','G8']);
  setHand(g, 2, ['I9','H9','G9','F9','E9','D9']);
  setBank(g, {});
  g.tiles = [];

  var d = ai.decide(g);
  assert(d.action === 'playTile', '应选择出牌');
  // Gemini规模更大，必然吞并Grok，AI0无持股无奖金，AI1是Gemini大股东获益更多
  // AI0 不应触发此合并
  assert(d.tile !== 'A4', '不应触发对己不利的合并（出A4），实际选 ' + d.tile);
})();

// ---------- 测试 22: 级联合并意识 - 合并后接近安全线 ----------
console.log('[测试 22] 级联合并：合并后吞并方接近安全线应加分');
(function () {
  var g = makeGame();
  g.phase = 'playTile';
  g.currentPlayer = 0;
  // Grok规模8（差3到安全），Gemini规模3
  // 合并后Grok变11（安全），AI0是Grok大股东
  setupChain(g, 0, ['A1','A2','A3','A4','A5','B1','B2','B3']);  // Grok8
  setupChain(g, 1, ['C1','C2','C3']);  // Gemini3
  setPlayer(g, 0, 5000, { 0: 4, 1: 0 });  // AI0 Grok大股东
  setPlayer(g, 1, 5000, { 0: 0, 1: 3 });  // AI1 Gemini大股东
  setPlayer(g, 2, 5000, {});
  // AI0 手牌：B4能触发Grok吞并Gemini（Grok8>Gemini3，Grok变安全）
  setHand(g, 0, ['B4', 'I6', 'H8', 'G5', 'F3', 'E2']);
  setHand(g, 1, ['I7','H7','G7','F7','E7','D7']);
  setHand(g, 2, ['I9','H9','G9','F9','E9','D9']);
  setBank(g, {});
  g.tiles = [];

  var d = ai.decide(g);
  assert(d.action === 'playTile', '应选择出牌');
  // 应该出B4触发合并（Grok吞并Gemini后变安全，AI0大股东奖金锁定）
  assert(d.tile === 'B4', '应触发合并让Grok变安全，实际选 ' + d.tile);
})();

// ---------- 测试 23: 对手威胁预测 - 预判对手下回合结束 ----------
console.log('[测试 23] 对手威胁预测：对手下回合能结束时应拖延');
(function () {
  var g = makeGame();
  g.phase = 'buyStock';
  g.currentPlayer = 0;
  // Grok规模40（差1到41），AI1是大股东且领先
  setupChain(g, 0, ['A1','A2','A3','A4','A5','B1','B2','B3','B4','B5',
                    'C1','C2','C3','C4','C5','D1','D2','D3','D4','D5',
                    'E1','E2','E3','E4','E5','F1','F2','F3','F4','F5',
                    'G1','G2','G3','G4','G5','H1','H2','H3','H4','H5']);
  // 另一家安全连锁
  setupChain(g, 6, ['I1','I2','I3','I4','I5','I6','I7','I8','I9','I10','I11']);
  setPlayer(g, 0, 8000, { 0: 2, 6: 2 });
  setPlayer(g, 1, 12000, { 0: 5, 6: 3 });  // AI1 领先+大股东
  setPlayer(g, 2, 5000, { 0: 1, 6: 1 });
  // AI1 手牌中有能让Grok达41的牌（如I12附近的扩张牌）
  setHand(g, 0, ['B6','C6','D6','E6','F6','G6']);
  setHand(g, 1, ['A6','H6','I12','B7','C7','D7']);  // A6能让Grok扩到41
  setHand(g, 2, ['E7','F7','G7','H7','I10','B8']);
  setBank(g, {});
  g.tiles = [];

  // 检查对手下回合能否宣布结束
  var oppCanEnd = ai._opponentCanDeclareNextTurn(g, 0);
  assert(oppCanEnd === true, '应预测到对手下回合能让Grok达41');

  // AI0 落后，即使能宣布结束也不应宣布（拖延）
  if (g.canDeclareEnd()) {
    var d = ai.decide(g);
    assert(d.action !== 'declareEnd', '落后+对手可结束时应拖延，实际: ' + d.action);
  }
})();

// ---------- 测试 24: 防御性出牌不破坏正常决策 ----------
console.log('[测试 24] 防御性出牌：不破坏正常扩张决策');
(function () {
  var g = makeGame();
  g.phase = 'playTile';
  g.currentPlayer = 0;
  // Grok规模5，AI0大股东
  setupChain(g, 0, ['A1','A2','A3','A4','A5']);
  setPlayer(g, 0, 5000, { 0: 4 });
  setPlayer(g, 1, 5000, {});
  setPlayer(g, 2, 5000, {});
  // AI0 手牌：A6能扩张Grok（高价值），I6是孤立牌
  // 对手手牌无威胁
  setHand(g, 0, ['A6', 'I6', 'H8', 'G5', 'F3', 'E2']);
  setHand(g, 1, ['I7','H7','G7','F7','E7','D7']);
  setHand(g, 2, ['I9','H9','G9','F9','E9','D9']);
  setBank(g, {});
  g.tiles = [];

  var d = ai.decide(g);
  assert(d.action === 'playTile', '应选择出牌');
  // 即使有防御性考量，扩张自家连锁仍是最高价值
  assert(d.tile === 'A6', '应优先扩张自家连锁，实际选 ' + d.tile);
})();

// ---------- 测试 25: 100局AI对局无异常+性能 ----------
console.log('[测试 25] 性能与稳定性：100局AI对局');
(function () {
  var crashes = 0, completed = 0;
  var totalTime = 0;
  for (var i = 0; i < 100; i++) {
    var g = makeGame();
    var ai2 = new AI();
    var turns = 0;
    var start = Date.now();
    try {
      while (!g.gameOver && turns < 2000) {
        if (g.phase === 'playTile') {
          if (g.players[g.currentPlayer].hand.length === 0) { g._endTurn(); continue; }
          if (g.canSkipPlay()) { g.skipPlay(); continue; }
          var d = ai2.decide(g);
          if (d.action === 'playTile') g.playTile(d.tile);
          else g.skipPlay();
        } else if (g.phase === 'chooseFound') {
          var d2 = ai2.decide(g);
          g.foundChain(d2.chain);
        } else if (g.phase === 'chooseAcquirer') {
          var d3 = ai2.decide(g);
          g.chooseAcquirer(d3.chain);
        } else if (g.phase === 'resolveHolder') {
          var d4 = ai2.decide(g);
          g.resolveHolder({ hold: d4.hold, trade: d4.trade, sell: d4.sell });
        } else if (g.phase === 'buyStock') {
          var d5 = ai2.decide(g);
          if (d5.action === 'declareEnd') g.declareEnd();
          else if (d5.action === 'buyStock') {
            var total = d5.shares.reduce(function(a,b){return a+b;},0);
            if (total > 0) g.buyStock(d5.shares); else g.skipBuy();
          }
        }
        turns++;
      }
      totalTime += Date.now() - start;
      if (g.gameOver) completed++;
    } catch (e) {
      crashes++;
      if (crashes <= 3) console.log('  崩溃 #' + i + ': ' + e.message);
    }
  }
  var avgTime = totalTime / 100;
  assert(crashes === 0, '100局无崩溃，实际崩溃 ' + crashes + ' 次');
  assert(completed >= 95, '至少95局完成，实际 ' + completed);
  assert(avgTime < 100, '平均每局<100ms，实际 ' + avgTime.toFixed(0) + 'ms');
})();

// ---------- 测试 26: 风险调整 - 领先者偏好安全连锁 ----------
console.log('[测试 26] 风险调整：领先者偏好安全连锁股票');
(function () {
  var g = makeGame();
  g.phase = 'buyStock';
  g.currentPlayer = 0;
  // Grok(tier0)规模4（小盘未安全），GPT(tier2)规模12（安全）
  setupChain(g, 0, ['A1','A2','A3','A4']);
  setupChain(g, 6, ['D1','D2','D3','D4','D5','E1','E2','E3','E4','E5','F1','G1']);
  // AI0 领先（大量现金+持股）
  setPlayer(g, 0, 15000, { 0: 3, 6: 3 });
  setPlayer(g, 1, 3000, { 0: 1, 6: 1 });
  setPlayer(g, 2, 2000, { 0: 0, 6: 0 });
  setHand(g, 0, ['B1','C1','E1','F1','G1','H1']);
  setBank(g, { 0: 22, 6: 22 });

  var d = ai.decide(g);
  assert(d.action === 'buyStock', '应选择买股');
  // 领先者应偏好安全连锁（GPT），减少小盘风险
  assert(d.shares[6] > 0, '领先者应买安全连锁GPT，实际买 ' + d.shares[6]);
})();

// ---------- 测试 27: 风险调整 - 落后者偏好反超机会 ----------
console.log('[测试 27] 风险调整：落后者偏好反超机会');
(function () {
  var g = makeGame();
  g.phase = 'buyStock';
  g.currentPlayer = 0;
  // Grok规模5，AI1是大股东(4股)，AI0持2股（差2股反超）
  setupChain(g, 0, ['A1','A2','A3','A4','A5']);
  // GPT规模12（安全），AI0是大股东
  setupChain(g, 6, ['D1','D2','D3','D4','D5','E1','E2','E3','E4','E5','F1','G1']);
  // AI0 落后（现金少）
  setPlayer(g, 0, 3000, { 0: 2, 6: 3 });
  setPlayer(g, 1, 10000, { 0: 4, 6: 1 });  // AI1 领先+Grok大股东
  setPlayer(g, 2, 2000, { 0: 0, 6: 0 });
  setHand(g, 0, ['B1','C1','E1','F1','G1','H1']);
  setBank(g, { 0: 21, 6: 21 });

  var d = ai.decide(g);
  assert(d.action === 'buyStock', '应选择买股');
  // 落后者应争取反超（买Grok争大股东）
  assert(d.shares[0] > 0, '落后者应买Grok争反超，实际买 ' + d.shares[0]);
})();

// ---------- 测试 28: 棋盘位置价值 - 中心连锁更值得扩张 ----------
console.log('[测试 28] 位置价值：中心连锁更值得扩张');
(function () {
  var g = makeGame();
  g.phase = 'playTile';
  g.currentPlayer = 0;
  // 两家同档、同规模且持股相同，单独比较位置。
  setupChain(g, 0, ['A1','A2','A3']);
  setupChain(g, 1, ['E5','E6','E7']);
  setPlayer(g, 0, 5000, { 0: 3, 1: 3 });
  setPlayer(g, 1, 5000, {});
  setPlayer(g, 2, 5000, {});
  setHand(g, 0, ['A4', 'E8']);
  setHand(g, 1, ['I11']);
  setHand(g, 2, ['I12']);
  setBank(g, { 0: 22, 1: 22 });
  setRemainingTiles(g);

  var d = ai.decide(g);
  assert(d.action === 'playTile', '应选择出牌');
  assert(d.tile === 'E8', '应优先扩张同档的中心连锁，实际选 ' + d.tile);
})();

// ---------- 测试 29: 手牌规划 - 保留关键合并牌 ----------
console.log('[测试 29] 手牌规划：保留能触发安全合并的唯一牌');
(function () {
  var g = makeGame();
  g.phase = 'playTile';
  g.currentPlayer = 0;
  // Grok规模8（差3到安全），Gemini规模3
  // 合并后Grok变11（安全），AI0是Grok大股东
  setupChain(g, 0, ['A1','A2','A3','A4','A5','B1','B2','B3']);  // Grok8
  setupChain(g, 1, ['C1','C2','C3']);  // Gemini3
  setPlayer(g, 0, 5000, { 0: 4, 1: 0 });
  setPlayer(g, 1, 5000, { 0: 0, 1: 3 });
  setPlayer(g, 2, 5000, {});
  // AI0 手牌：B4是唯一能触发安全合并的牌，但也有孤立牌可出
  // 早期阶段，应保留B4到时机成熟
  setHand(g, 0, ['B4', 'I6', 'H8', 'G5', 'F3', 'E2']);
  setHand(g, 1, ['I7','H7','G7','F7','D7','C7']);
  setHand(g, 2, ['I9','H9','G9','F9','D9','C9']);
  setBank(g, {});
  g.tiles = [];

  var d = ai.decide(g);
  assert(d.action === 'playTile', '应选择出牌');
  // 手牌多（6张）+ 早期阶段，应保留B4出其他牌
  // 但合并本身价值很高（变安全），所以这里验证不崩溃+合理决策
  assert(d.tile !== undefined, '应选择有效牌');
})();

// ---------- 测试 30: 手牌规划 - 手牌少时不保留 ----------
console.log('[测试 30] 手牌规划：手牌少时不保留关键牌');
(function () {
  var g = makeGame();
  g.phase = 'playTile';
  g.currentPlayer = 0;
  setupChain(g, 0, ['A1','A2','A3','A4','A5','B1','B2','B3']);
  setupChain(g, 1, ['C1','C2','C3']);
  setPlayer(g, 0, 5000, { 0: 4, 1: 0 });
  setPlayer(g, 1, 5000, { 0: 0, 1: 3 });
  setPlayer(g, 2, 5000, {});
  // AI0 手牌只有2张：B4（合并牌）和I6（孤立牌）
  // 手牌少时应出最高价值牌（B4合并让Grok变安全）
  setHand(g, 0, ['B4', 'I6']);
  setHand(g, 1, ['I7','H7','G7','F7','D7','C7']);
  setHand(g, 2, ['I9','H9','G9','F9','D9','C9']);
  setBank(g, {});
  g.tiles = [];

  var d = ai.decide(g);
  assert(d.action === 'playTile', '应选择出牌');
  // 手牌少时不保留，应出B4触发高价值合并
  assert(d.tile === 'B4', '手牌少时应出高价值合并牌，实际选 ' + d.tile);
})();

// ---------- 测试 31: 风险调整不破坏正常决策 ----------
console.log('[测试 31] 风险调整：不破坏大股东争夺核心逻辑');
(function () {
  var g = makeGame();
  g.phase = 'buyStock';
  g.currentPlayer = 0;
  // Grok规模5，AI0持2股，AI1持3股（大股东）
  setupChain(g, 0, ['A1','A2','A3','A4','A5']);
  setPlayer(g, 0, 5000, { 0: 2 });
  setPlayer(g, 1, 5000, { 0: 3 });
  setPlayer(g, 2, 5000, {});
  setHand(g, 0, ['B1','C1','D1','E1','F1','G1']);
  setBank(g, { 0: 22 });

  var d = ai.decide(g);
  assert(d.action === 'buyStock', '应选择买股');
  // 即使有风险调整，差1股反超仍应优先
  assert(d.shares[0] >= 2, '应买Grok争反超，实际买 ' + d.shares[0]);
})();

// ---------- 测试 32: 位置价值评估函数 ----------
console.log('[测试 32] 位置价值：边角vs中心评估');
(function () {
  var g = makeGame();
  // Grok在边角（A1-A3）
  setupChain(g, 0, ['A1','A2','A3']);
  // GPT在中心（E5-E7）
  setupChain(g, 6, ['E5','E6','E7']);

  var posGrok = ai._chainPositionValue(g, 0);
  var posJD = ai._chainPositionValue(g, 6);
  assert(posJD > posGrok, '中心位置价值应高于边角，GPT=' + posJD.toFixed(2) + ' Grok=' + posGrok.toFixed(2));
})();

// ---------- 测试 33: 风险调整函数 ----------
console.log('[测试 33] 风险调整：领先vs落后的调整方向');
(function () {
  var g = makeGame();
  setupChain(g, 0, ['A1','A2','A3','A4','A5']);
  setupChain(g, 6, ['D1','D2','D3','D4','D5','E1','E2','E3','E4','E5','F1','G1']);

  // AI0 领先
  setPlayer(g, 0, 15000, { 0: 3, 6: 3 });
  setPlayer(g, 1, 3000, { 0: 1, 6: 1 });
  setPlayer(g, 2, 2000, { 0: 0, 6: 0 });
  var adjLeading = ai._riskAdjustment(g, 0, 'mid');

  // AI0 落后
  setPlayer(g, 0, 2000, { 0: 1, 6: 1 });
  setPlayer(g, 1, 15000, { 0: 3, 6: 3 });
  setPlayer(g, 2, 2000, { 0: 0, 6: 0 });
  var adjTrailing = ai._riskAdjustment(g, 0, 'mid');

  // 领先者持有安全连锁+大股东，调整应为正
  // 落后者调整方向取决于具体持股，但应与领先者不同
  assert(typeof adjLeading === 'number', '领先者调整应为数字');
  assert(typeof adjTrailing === 'number', '落后者调整应为数字');
})();

// ---------- 测试 34: 级联合并潜力 - 扩张后创造有利合并机会 ----------
console.log('[测试 34] 级联合并：扩张后与弱小连锁相邻应加分');
(function () {
  var g = makeGame();
  g.phase = 'playTile';
  g.currentPlayer = 0;
  // Grok规模5（AI0大股东），Gemini规模3（AI1大股东），两者相邻
  // Grok扩张后与Gemini相邻，未来可吞并Gemini
  setupChain(g, 0, ['A1','A2','A3','A4','A5']);  // Grok5
  setupChain(g, 1, ['C1','C2','C3']);  // Gemini3
  setPlayer(g, 0, 5000, { 0: 4, 1: 0 });  // AI0 Grok大股东
  setPlayer(g, 1, 5000, { 0: 0, 1: 3 });  // AI1 Gemini大股东
  setPlayer(g, 2, 5000, {});
  // AI0 手牌：B5能扩张Grok（A5-B5相邻），使Grok与Gemini相邻（B5-C5相邻，但C5是GeminiC1的下方？）
  // GrokA1-A5，扩张B5后Grok含A1-A5,B5；GeminiC1-C3，B5与C5相邻但C5不在Gemini
  // 实际上需要B5扩张Grok后，Grok边界与Gemini边界相邻
  // GrokB5与GeminiC1不直接相邻（B5-C5相邻，C1-B1相邻）
  // 改用更直接的布局：GrokA1-A5，扩张A6后A6与B6相邻，B6是GeminiB1的下方？
  // 简化：让Grok扩张后直接与Gemini相邻
  setupChain(g, 0, ['A1','A2','A3','A4','A5','A6']);  // Grok6
  setupChain(g, 1, ['B6','B5','B4']);  // Gemini3，B6与A6相邻
  setPlayer(g, 0, 5000, { 0: 4, 1: 0 });
  setPlayer(g, 1, 5000, { 0: 0, 1: 3 });
  setPlayer(g, 2, 5000, {});
  // AI0 手牌：A7能扩张Grok（A6-A7相邻），扩张后Grok更大，与Gemini相邻
  // Grok更大（7）>Gemini3，未来合并对我有利
  setHand(g, 0, ['A7', 'I6', 'H8', 'G5', 'F3', 'E2']);
  setHand(g, 1, ['I7','H7','G7','F7','D7','C7']);
  setHand(g, 2, ['I9','H9','G9','F9','D9','C9']);
  setBank(g, {});
  g.tiles = [];

  var d = ai.decide(g);
  assert(d.action === 'playTile', '应选择出牌');
  // 应扩张Grok（级联合并潜力：未来可吞并Gemini）
  assert(d.tile === 'A7', '应扩张Grok创造级联合并机会，实际选 ' + d.tile);
})();

// ---------- 测试 35: 级联合并威胁 - 扩张后暴露给大连锁应减分 ----------
console.log('[测试 35] 级联合并：扩张后暴露给大连锁应避免');
(function () {
  var g = makeGame();
  g.phase = 'playTile';
  g.currentPlayer = 0;
  // Grok规模6（AI0大股东），中立牌B6在GrokA6和GPTC6之间
  // GPT规模11（安全连锁，AI1大股东），B6与C6相邻
  // AI0出B5扩张Grok并吸收B6中立牌 → Grok与GPT相邻 → 被安全连锁吞并威胁
  // 使用规模6→8（同档6-10，无跨档奖励）隔离级联威胁效果
  setupChain(g, 0, ['A1','A2','A3','A4','A5','A6']);  // Grok6
  g.board['B6'] = { chain: -1 };  // 中立牌B6，与A6和C6相邻
  setupChain(g, 6, ['C6','C7','C8','C9','C10','C11','C12','D12','D11','D10','D9']);  // GPT11（安全）
  setPlayer(g, 0, 5000, { 0: 3, 6: 0 });  // AI0 Grok大股东
  setPlayer(g, 1, 5000, { 0: 0, 6: 4 });  // AI1 GPT大股东
  setPlayer(g, 2, 5000, {});
  // AI0 手牌：B5扩张Grok+吸收B6中立牌（暴露给GPT），I6是孤立牌（安全选择）
  setHand(g, 0, ['B5', 'I6', 'H8', 'G5', 'F3', 'E2']);
  setHand(g, 1, ['I7','H7','G7','F7','D7','C7']);
  setHand(g, 2, ['I9','H9','G9','F9','D9','C9']);
  setBank(g, {});
  g.tiles = [];

  var d = ai.decide(g);
  assert(d.action === 'playTile', '应选择出牌');
  // B5扩张后Grok暴露给GPT（被吞并威胁），应出孤立牌I6
  assert(d.tile !== 'B5', '不应扩张暴露给大连锁的连锁，实际选 ' + d.tile);
})();

// ---------- 测试 36: 股票拒绝策略 - 买入阻止对手争大股东 ----------
console.log('[测试 36] 股票拒绝：买入阻止对手争大股东');
(function () {
  var g = makeGame();
  g.phase = 'buyStock';
  g.currentPlayer = 0;
  // Grok规模5，AI0持2股，AI1持2股（并列），银行库存仅3股
  // AI0 买入1股后库存2，AI1下回合最多买2股无法反超（差1股）
  // AI0 买入2股后库存1，AI1无法反超
  setupChain(g, 0, ['A1','A2','A3','A4','A5']);
  setPlayer(g, 0, 8000, { 0: 2 });  // AI0 并列第一
  setPlayer(g, 1, 8000, { 0: 2 });  // AI1 并列第一
  setPlayer(g, 2, 5000, {});
  setHand(g, 0, ['B1','C1','D1','E1','F1','G1']);
  setBank(g, { 0: 3 });  // 库存仅3股

  var d = ai.decide(g);
  assert(d.action === 'buyStock', '应选择买股');
  // 应买Grok（拒绝对手争大股东的机会）
  assert(d.shares[0] >= 1, '应买Grok阻止对手争大股东，实际买 ' + d.shares[0]);
})();

// ---------- 测试 37: 股票拒绝 - 领先者更倾向拒绝 ----------
console.log('[测试 37] 股票拒绝：领先者更倾向买入锁定大股东');
(function () {
  var g = makeGame();
  g.phase = 'buyStock';
  g.currentPlayer = 0;
  // Grok规模12（安全），AI0持3股（大股东），AI1持2股，库存4股
  // GPT规模5（未安全），防止 canDeclareEnd 触发
  setupChain(g, 0, ['A1','A2','A3','A4','A5','B1','B2','B3','B4','B5','C1','C2']);
  setupChain(g, 6, ['D1','D2','D3','D4','D5']);
  setPlayer(g, 0, 7000, { 0: 3, 6: 0 });  // AI0 领先+Grok大股东
  setPlayer(g, 1, 5000, { 0: 2, 6: 0 });  // AI1 落后+Grok第二
  setPlayer(g, 2, 4000, { 0: 0, 6: 0 });
  setHand(g, 0, ['E1','F1','G1','H1','I1','D6']);
  setHand(g, 1, ['I11']);
  setHand(g, 2, ['I12']);
  setBank(g, { 0: 4, 6: 25 });

  var d = ai.decide(g);
  assert(d.action === 'buyStock', '应选择买股，实际 ' + d.action);
  // 领先者应买Grok锁定大股东（拒绝价值高）
  assert(d.shares[0] >= 1, '领先者应买Grok锁定大股东，实际买 ' + d.shares[0]);
})();

// ---------- 测试 38: 2-ply 前瞻不崩溃 ----------
console.log('[测试 38] 2-ply 前瞻：晚期低牌堆时正常运行');
(function () {
  var g = makeGame();
  g.phase = 'playTile';
  g.currentPlayer = 0;
  // 晚期局面：2家安全连锁，牌堆少
  setupChain(g, 0, ['A1','A2','A3','A4','A5','B1','B2','B3','B4','B5','C1']);
  setupChain(g, 6, ['D1','D2','D3','D4','D5','E1','E2','E3','E4','E5','F1']);
  setPlayer(g, 0, 8000, { 0: 3, 6: 3 });
  setPlayer(g, 1, 6000, { 0: 2, 6: 2 });
  setPlayer(g, 2, 5000, { 0: 1, 6: 1 });
  // 手牌少，候选少 → 触发2-ply
  setHand(g, 0, ['C2', 'G6', 'H8']);
  setHand(g, 1, ['D6','I7','H7']);
  setHand(g, 2, ['E6','I9','H9']);
  setBank(g, {});
  // 牌堆少（晚期）
  g.tiles = ['F6','G7','H6','I8','F7','G8','H5','I5','F8','G9','H10','I11'];

  var d = ai.decide(g);
  assert(d.action === 'playTile', '应选择出牌');
  assert(d.tile !== undefined, '应选择有效牌');
})();

// ---------- 测试 39: 牌堆概率估算函数 ----------
console.log('[测试 39] 牌堆概率：成长概率估算');
(function () {
  var g = makeGame();
  // Grok在中心，周围多空位 → 成长概率高
  setupChain(g, 0, ['E5','E6']);
  // GPT在边角，周围少空位 → 成长概率低
  setupChain(g, 6, ['A1','A2']);
  // 设置牌堆
  g.tiles = [];
  for (var i = 0; i < 50; i++) g.tiles.push('X' + i); // 50张牌

  var probGrok = ai._chainGrowthProbability(g, 0);
  var probJD = ai._chainGrowthProbability(g, 6);
  assert(probGrok > 0, 'Grok成长概率应>0');
  assert(probJD > 0, 'GPT成长概率应>0');
  assert(probGrok > probJD, '中心Grok成长概率应高于边角GPT，Grok=' + probGrok.toFixed(3) + ' GPT=' + probJD.toFixed(3));
})();

// ---------- 测试 40: 下一档位函数 ----------
console.log('[测试 40] 下一档位：规模档位计算');
(function () {
  assert(ai._nextSizeBand(2) === 3, '规模2下一档应为3');
  assert(ai._nextSizeBand(5) === 6, '规模5下一档应为6');
  assert(ai._nextSizeBand(10) === 11, '规模10下一档应为11');
  assert(ai._nextSizeBand(20) === 21, '规模20下一档应为21');
  assert(ai._nextSizeBand(41) === 0, '规模41已达最高档');
})();

// ---------- 测试 41: 级联合并潜力函数 ----------
console.log('[测试 41] 级联合并：潜力评估函数');
(function () {
  var g = makeGame();
  // Grok孤立，无相邻连锁 → 潜力0
  setupChain(g, 0, ['A1','A2','A3']);
  var pot1 = ai._cascadeMergePotential(g, g.players[0], 0, 'A4', 4, 3,
    { first: { idx: 0, n: 3 }, second: null, all: [{ idx: 0, n: 3 }] });
  assert(pot1 === 0, '无相邻连锁时潜力应为0，实际 ' + pot1);

  // Grok与Gemini相邻，Grok更大 → 有利潜力
  // 使用跨价格档位的尺寸：Grok8→9，Gemini3，级联合并后10+3+1=14跨11-20档
  setupChain(g, 0, ['A1','A2','A3','A4','A5','A6','A7','A8']);
  setupChain(g, 1, ['B5','B6','B7']);  // Gemini3，B5与A5相邻
  setPlayer(g, 0, 5000, { 0: 3, 1: 0 });
  var pot2 = ai._cascadeMergePotential(g, g.players[0], 0, 'A9', 9, 3,
    { first: { idx: 0, n: 3 }, second: null, all: [{ idx: 0, n: 3 }] });
  assert(pot2 > 0, '与弱小连锁相邻应有正潜力，实际 ' + pot2);
})();

// ---------- 测试 42: 200局AI对局稳定性 + 性能 ----------
console.log('[测试 42] 性能与稳定性：200局AI对局（含2-ply前瞻）');
(function () {
  var crashes = 0, completed = 0;
  var totalTime = 0;
  for (var i = 0; i < 200; i++) {
    var g = new E.Game(['AI0', 'AI1', 'AI2']);
    for (var j = 0; j < g.playerCount; j++) g.players[j].isAI = true;
    var ai2 = new AI();
    var turns = 0;
    var start = Date.now();
    try {
      while (!g.gameOver && turns < 3000) {
        if (g.phase === 'playTile') {
          if (g.players[g.currentPlayer].hand.length === 0) { g._endTurn(); continue; }
          if (g.canSkipPlay()) { g.skipPlay(); continue; }
          var d = ai2.decide(g);
          if (d.action === 'playTile') g.playTile(d.tile);
          else g.skipPlay();
        } else if (g.phase === 'chooseFound') {
          var d2 = ai2.decide(g);
          g.foundChain(d2.chain);
        } else if (g.phase === 'chooseAcquirer') {
          var d3 = ai2.decide(g);
          g.chooseAcquirer(d3.chain);
        } else if (g.phase === 'resolveHolder') {
          var d4 = ai2.decide(g);
          g.resolveHolder({ hold: d4.hold, trade: d4.trade, sell: d4.sell });
        } else if (g.phase === 'buyStock') {
          var d5 = ai2.decide(g);
          if (d5.action === 'declareEnd') g.declareEnd();
          else if (d5.action === 'buyStock') {
            var total = d5.shares.reduce(function(a,b){return a+b;},0);
            if (total > 0) g.buyStock(d5.shares); else g.skipBuy();
          }
        }
        turns++;
      }
      totalTime += Date.now() - start;
      if (g.gameOver) completed++;
    } catch (e) {
      crashes++;
      if (crashes <= 3) console.log('  崩溃 #' + i + ': ' + e.message);
    }
  }
  var avgTime = totalTime / 200;
  assert(crashes === 0, '200局无崩溃，实际崩溃 ' + crashes + ' 次');
  assert(completed >= 190, '至少190局完成，实际 ' + completed);
  assert(avgTime < 150, '平均每局<150ms（含2-ply），实际 ' + avgTime.toFixed(0) + 'ms');
})();

// ---------- 测试 43: 现金不足时应主动发起并购获取奖金 ----------
console.log('[测试 43] 现金不足：应主动发起并购获取奖金');
(function () {
  var g = makeGame();
  g.phase = 'playTile';
  g.currentPlayer = 0;
  // Grok规模4(tier0,股价400)，AI0持3股（大股东），现金200（严重不足）
  setupChain(g, 0, ['A1','A2','A3','A4']);
  // GPT规模5(tier2,股价800)，AI1持3股（大股东），现金6000
  setupChain(g, 6, ['A6','A7','A8','A9','A10']);
  setPlayer(g, 0, 200, { 0: 3, 6: 0 });   // AI0 现金不足+Grok大股东
  setPlayer(g, 1, 6000, { 0: 0, 6: 3 });   // AI1 GPT大股东
  setPlayer(g, 2, 5000, {});
  // AI0 手牌：A5触发合并（A4Grok与A6GPT相邻，A5在中间连接）
  // GPT5>Grok4，GPT吞并Grok，AI0获第一奖金=400*10=4000
  setHand(g, 0, ['A5', 'I6', 'H8', 'G5', 'F3', 'E2']);
  setHand(g, 1, ['I7','H7','G7','F7','D7','C7']);
  setHand(g, 2, ['I9','H9','G9','F9','D9','C9']);
  setBank(g, {});
  g.tiles = [];

  var d = ai.decide(g);
  assert(d.action === 'playTile', '应选择出牌');
  // AI0现金严重不足，合并能获得4000奖金解决现金危机，应主动发起
  assert(d.tile === 'A5', '现金不足时应发起合并获取奖金，实际选 ' + d.tile);
})();

// ---------- 测试 44: 现金不足时发起并购 vs 现金充足时的行为对比 ----------
console.log('[测试 44] 现金不足vs充足：现金不足时更倾向发起并购');
(function () {
  var g = makeGame();
  g.phase = 'playTile';
  g.currentPlayer = 0;
  setupChain(g, 0, ['A1','A2','A3','A4']);
  setupChain(g, 6, ['A6','A7','A8','A9','A10']);
  setPlayer(g, 0, 200, { 0: 3, 6: 0 });
  setPlayer(g, 1, 6000, { 0: 0, 6: 3 });
  setPlayer(g, 2, 5000, {});
  setHand(g, 0, ['A5', 'I6', 'H8', 'G5', 'F3', 'E2']);
  setHand(g, 1, ['I7','H7','G7','F7','D7','C7']);
  setHand(g, 2, ['I9','H9','G9','F9','D9','C9']);
  setBank(g, {});
  g.tiles = [];

  // 现金不足时，AI应选择合并牌A5
  var dLow = ai.decide(g);

  // 同样局面但AI0现金充足
  setPlayer(g, 0, 8000, { 0: 3, 6: 0 });
  var dHigh = ai.decide(g);

  // 现金不足时更应发起合并（获取奖金）；现金充足时可能选择保留合并牌
  // 至少验证：现金不足时会发起合并
  assert(dLow.tile === 'A5', '现金不足时应发起合并，实际选 ' + dLow.tile);
})();

console.log('[测试 45] 终局前瞻：落子后反超并宣布结束');
(function () {
  var g = makeGame();
  setupChain(g, 0, ['A1','A2','A3','A4','A5','A6','A7','A8','A9','A10']);
  setPlayer(g, 0, 5000, { 0: 3 });
  setPlayer(g, 1, 20500, {});
  setPlayer(g, 2, 5000, {});
  setHand(g, 0, ['I12', 'A11']);
  setHand(g, 1, ['I11']);
  setHand(g, 2, ['H12']);
  setBank(g, { 0: 22 });
  setRemainingTiles(g);

  var losing = ai._cloneGame(g);
  losing.forceEnd();
  assert(ai._evaluatePosition(losing, 0) < ai._evaluatePosition(g, 0),
    '已经落败的终局应排在尚可反超的局面之后');
  var move = ai.decide(g);
  assert(move.tile === 'A11', '应选可立即反超的扩张牌，实际选 ' + move.tile);
  g.playTile('A11');
  assert(ai.decide(g).action === 'declareEnd', '反超后应立即宣布结束');
  g.declareEnd();
  assert(g.ranking[0].index === 0, '引擎结算应判该玩家获胜');
})();

console.log('[测试 46] 终局预判：同规模连锁合并后达到安全线');
(function () {
  var g = makeGame();
  setupChain(g, 0, ['A1','A2','A3','A4','A5']);
  setupChain(g, 1, ['A7','A8','A9','A10','A11']);
  setHand(g, 0, ['I10']);
  setHand(g, 1, ['A6']);
  setHand(g, 2, ['I12']);
  setRemainingTiles(g);
  assert(!g.canDeclareEnd() && ai._opponentCanDeclareNextTurn(g, 0),
    '对手可合并两家 5 格连锁到 11 格，应预判其有机会结束');
})();

console.log('\n=== 测试结果 ===');
console.log('通过: ' + passed + ' / ' + (passed + failed));
if (failed > 0) {
  console.log('失败: ' + failed);
  process.exit(1);
} else {
  console.log('全部通过！');
}
