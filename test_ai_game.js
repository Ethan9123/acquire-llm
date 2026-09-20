// AI 自动对局测试：3 个 AI 跑完整局，验证不卡死、终局正常
global.window = global;
require('./js/engine.js');
require('./js/ai.js');
var E = global.AcquireEngine;
var AI = global.AcquireAI.AI;

var g = new E.Game(['AI0', 'AI1', 'AI2']);
var ai = new AI();

function execAI() {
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
      // 无手牌：若牌堆空则跳过，否则结束回合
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

var turns = 0;
while (!g.gameOver && turns < 2000) {
  var ok = execAI();
  if (!ok) {
    if (g.phase === 'resolveHolder') continue;
    console.log('卡死于 phase:', g.phase, '玩家:', g.currentPlayer);
    break;
  }
  turns++;
  while (g.phase === 'resolveHolder') {
    var dd = ai.decide(g);
    g.resolveHolder({ hold: dd.hold, trade: dd.trade, sell: dd.sell });
  }
}

console.log('总步数:', turns);
console.log('游戏结束:', g.gameOver);
if (g.ranking) {
  g.ranking.forEach(function (p, i) {
    console.log('第' + (i + 1) + '名: ' + p.name + ' $' + p.cash);
  });
}
console.log('棋盘连锁最终规模:');
for (var c = 0; c < E.CHAIN_COUNT; c++) {
  if (g.chainFounded[c]) console.log('  ' + E.CHAINS[c].name + ': ' + g.chainSize[c]);
}
console.log('日志最后10条:');
g.log.slice(-10).forEach(function (l) { console.log('  ' + l); });
