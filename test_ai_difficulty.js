// ============================================================
// AI 难度基准测试
// 同一局中放入 简单/普通/困难 三个 AI，轮换座位消除先手偏差，
// 统计各难度的胜率与平均终局现金，验证难度梯度是否成立。
//
// 每局使用独立的随机流种子：AI 的受控随机性与牌堆洗牌共用 Math.random，
// 若所有局共用一条流，局间的调用次数差异会与发牌顺序产生耦合，污染统计。
//
// 用法：
//   node test_ai_difficulty.js           # 默认 1000 局（约 1 分钟）
//   node test_ai_difficulty.js 300       # 快速跑一轮（统计误差较大）
// ============================================================
global.window = global;
require('./js/engine.js');
require('./js/ai.js');
var E = global.AcquireEngine;
var AI = global.AcquireAI.AI;

var NUM_GAMES = parseInt(process.argv[2], 10) || 1000;
var BASE_SEED = 20261105;

// 可复现的伪随机流（mulberry32）
function mulberry32(a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    var t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

var LEVELS = ['easy', 'normal', 'hard'];
// 3 种座位轮换，消除先手/后手偏差
var ROTATIONS = [
  ['easy', 'normal', 'hard'],
  ['normal', 'hard', 'easy'],
  ['hard', 'easy', 'normal']
];

var stats = {};
LEVELS.forEach(function (lv) {
  stats[lv] = { wins: 0, cash: 0, rankSum: 0, games: 0 };
});

function playGame(seatLevels) {
  var g = new E.Game(['AI0', 'AI1', 'AI2']);
  for (var i = 0; i < 3; i++) g.players[i].isAI = true;
  var aiBySeat = seatLevels.map(function (lv) { return new AI({ difficulty: lv }); });

  function actorAI() {
    if (g.phase === 'resolveHolder') return aiBySeat[g.pendingMerge.currentHolder];
    return aiBySeat[g.currentPlayer];
  }

  var steps = 0;
  while (!g.gameOver && steps < 4000) {
    var ai = actorAI();
    var phase = g.phase;
    if (phase === 'playTile') {
      if (g.canSkipPlay()) g.skipPlay();
      else {
        var d = ai.decide(g);
        if (d.action === 'declareEnd') g.declareEnd();
        else if (d.action === 'playTile') g.playTile(d.tile);
        else g.skipBuy();
      }
    } else if (phase === 'chooseFound') {
      g.foundChain(ai.decide(g).chain);
    } else if (phase === 'chooseAcquirer') {
      g.chooseAcquirer(ai.decide(g).chain);
    } else if (phase === 'resolveHolder') {
      var hd = ai.decide(g);
      g.resolveHolder({ hold: hd.hold, trade: hd.trade, sell: hd.sell });
    } else if (phase === 'buyStock') {
      var bd = ai.decide(g);
      if (bd.action === 'declareEnd') g.declareEnd();
      else {
        var tot = bd.shares.reduce(function (a, b) { return a + b; }, 0);
        if (tot > 0) g.buyStock(bd.shares); else g.skipBuy();
      }
    } else {
      throw new Error('未知阶段 ' + phase);
    }
    steps++;
  }
  if (!g.gameOver) throw new Error('对局未在 ' + steps + ' 步内结束');
  return g.ranking;
}

var start = Date.now();
for (var game = 0; game < NUM_GAMES; game++) {
  Math.random = mulberry32(BASE_SEED + game * 7919);
  var seatLevels = ROTATIONS[game % ROTATIONS.length];
  var ranking = playGame(seatLevels);
  for (var k = 0; k < ranking.length; k++) {
    var p = ranking[k];
    var s = stats[seatLevels[p.index]];
    s.games++;
    s.rankSum += (k + 1);
    s.cash += p.cash;
    if (k === 0) s.wins++;
  }
  if ((game + 1) % Math.max(1, Math.floor(NUM_GAMES / 10)) === 0) {
    console.log('已完成 ' + (game + 1) + '/' + NUM_GAMES + ' 局...');
  }
}
var elapsed = Date.now() - start;

console.log('\n=== AI 难度基准（' + NUM_GAMES + ' 局，耗时 ' + elapsed + 'ms）===');
console.log('难度      胜率           平均名次   平均终局现金');
var okOrder = true;
var prev = null;
LEVELS.forEach(function (lv) {
  var s = stats[lv];
  var winRate = s.wins / s.games;
  var se = Math.sqrt(winRate * (1 - winRate) / s.games) * 100;
  var avgRank = (s.rankSum / s.games).toFixed(2);
  var avgCash = s.cash / s.games;
  console.log(pad(lv, 10) + pad((winRate * 100).toFixed(1) + '% ±' + se.toFixed(1), 15) +
              pad(avgRank, 11) + '$' + avgCash.toFixed(0));
  // 梯度校验：简单 < 普通 ≤ 困难（平均终局现金）
  if (prev !== null && avgCash < prev + 200) okOrder = false; // 容忍 $200 噪声
  prev = avgCash;
});

console.log('\n梯度校验 (简单 < 普通 ≤ 困难): ' + (okOrder ? 'PASS' : 'FAIL'));
if (!okOrder) process.exitCode = 1;

function pad(s, n) { s = String(s); while (s.length < n) s += ' '; return s; }
