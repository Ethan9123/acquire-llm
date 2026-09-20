// AI 基准测试：跑 50 局 AI 对局，统计胜率、平均步数、胜者现金
global.window = global;
require('./js/engine.js');
require('./js/ai.js');
var E = global.AcquireEngine;
var AI = global.AcquireAI.AI;

var stats = {
  games: 0,
  winners: { 0: 0, 1: 0, 2: 0 },
  avgTurns: 0,
  avgWinnerCash: 0,
  maxWinnerCash: 0,
  minWinnerCash: Infinity,
  totalTime: 0
};

function runAIStep(g, ai) {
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

var NUM_GAMES = 50;
var startAll = Date.now();

for (var game = 0; game < NUM_GAMES; game++) {
  var g = new E.Game(['AI0', 'AI1', 'AI2']);
  for (var p = 0; p < 3; p++) g.players[p].isAI = true;
  var ai = new AI();
  var turns = 0;
  var start = Date.now();
  
  while (!g.gameOver && turns < 2000) {
    var ok = runAIStep(g, ai);
    if (!ok) {
      if (g.phase === 'resolveHolder') continue;
      break;
    }
    turns++;
    while (g.phase === 'resolveHolder') {
      var dd = ai.decide(g);
      g.resolveHolder({ hold: dd.hold, trade: dd.trade, sell: dd.sell });
    }
  }
  var elapsed = Date.now() - start;
  
  stats.games++;
  if (g.ranking && g.ranking.length > 0) {
    var winnerIdx = g.ranking[0].index;
    stats.winners[winnerIdx]++;
    stats.avgWinnerCash += g.ranking[0].cash;
    if (g.ranking[0].cash > stats.maxWinnerCash) stats.maxWinnerCash = g.ranking[0].cash;
    if (g.ranking[0].cash < stats.minWinnerCash) stats.minWinnerCash = g.ranking[0].cash;
  }
  stats.avgTurns += turns;
  stats.totalTime += elapsed;
  
  if ((game + 1) % 10 === 0) {
    console.log('已完成 ' + (game + 1) + '/' + NUM_GAMES + ' 局...');
  }
}

stats.avgTurns /= stats.games;
stats.avgWinnerCash /= stats.games;
stats.totalTime /= stats.games;

console.log('\n=== AI 基准测试结果（' + NUM_GAMES + ' 局）===');
console.log('胜率分布:');
for (var i = 0; i < 3; i++) {
  var pct = (stats.winners[i] / stats.games * 100).toFixed(1);
  console.log('  AI' + i + ': ' + stats.winners[i] + ' 胜 (' + pct + '%)');
}
console.log('平均步数: ' + stats.avgTurns.toFixed(1));
console.log('平均胜者现金: $' + stats.avgWinnerCash.toFixed(0));
console.log('最高胜者现金: $' + stats.maxWinnerCash);
console.log('最低胜者现金: $' + stats.minWinnerCash);
console.log('平均每局耗时: ' + stats.totalTime.toFixed(0) + 'ms');
