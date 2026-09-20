// 官方死牌规则测试：回合结束自动弃掉永久死牌（移出游戏）并补抽等量
// - 死牌 = 会使 2+ 家安全连锁合并的板块（永久不可放置）
// - 建第 8 家连锁 / 单安全链非最大链等临时不可放置的牌不算死牌，不得弃
// - 新抽到的死牌须等下一回合才能弃
global.window = global;
require('./js/engine.js');
var E = global.AcquireEngine;
var log = console.log.bind(console);
var failures = 0;
function assert(cond, msg) {
  if (cond) { log('  ✓ ' + msg); }
  else { failures++; console.error('  ✗ ' + msg); }
}

// 构造纯净场景：A1,A2=链0(安全11) A4,A5=链1(安全11)；A3 夹在两条安全链间为永久死牌
function makeGame() {
  var g = new E.Game(['P0', 'P1', 'P2']);
  g.board = {};
  g.chainSize = new Array(E.CHAIN_COUNT).fill(0);
  g.chainFounded = new Array(E.CHAIN_COUNT).fill(false);
  g.bankShares = new Array(E.CHAIN_COUNT).fill(E.SHARES_PER_CHAIN);
  g.players.forEach(function (p) { p.shares = new Array(E.CHAIN_COUNT).fill(0); p.cash = E.START_CASH; });
  g.currentPlayer = 0;
  g.phase = 'playTile';
  // 直接落格（绕过 playTile 流程构造双安全链）
  g.board['A1'] = { chain: 0, neutral: false };
  g.board['A2'] = { chain: 0, neutral: false };
  g.board['A4'] = { chain: 1, neutral: false };
  g.board['A5'] = { chain: 1, neutral: false };
  g.chainFounded[0] = true; g.chainFounded[1] = true;
  g.chainSize[0] = 11; g.chainSize[1] = 11;
  g.tiles = ['C7', 'D7', 'E7', 'F7', 'G7', 'H7', 'I7'];
  return g;
}

// --- 场景1：永久死牌在回合结束自动弃掉并移出游戏 ---
log('场景1：永久死牌自动弃掉');
var g = makeGame();
g.players[0].hand = ['A3', 'B1', 'B2'];
var handBefore = g.players[0].hand.length;
assert(g.isPermanentlyUnplayable('A3') === true, 'A3（双安全链合并）为永久死牌');
assert(g.isPlayable('A3') === false, 'A3 不可放置');
g._endTurn();
assert(g.players[0].hand.indexOf('A3') < 0, 'A3 已被弃掉');
assert(g.removedTiles === 1, '移出游戏计数 removedTiles=1');
assert(g.tiles.indexOf('A3') < 0, 'A3 未回到牌堆（移出游戏）');
assert(g.players[0].hand.length === handBefore + 1, '弃 1 张 + 补抽 1 张（打出补牌）后手牌 +1');
assert(g.currentPlayer === 1, '回合正常切换');

// --- 场景2：建第 8 家连锁的牌不算死牌，不得弃 ---
log('场景2：临时死牌（建第8家连锁）不弃');
var g2 = makeGame();
g2.chainFounded = new Array(E.CHAIN_COUNT).fill(true); // 7 家全成立
g2.board['C1'] = { chain: -1, neutral: true };          // 孤立中立格
g2.players[0].hand = ['C2', 'B1'];                       // C2 邻接中立格 -> 建第8家
assert(g2.isPlayable('C2') === false, 'C2 暂时不可放置（无第8家总部可用）');
assert(g2.isPermanentlyUnplayable('C2') === false, 'C2 不是永久死牌');
g2._endTurn();
assert(g2.players[0].hand.indexOf('C2') >= 0, 'C2 保留在手牌');
assert(g2.removedTiles === 0, '未弃任何牌');

// --- 场景3：不可放置的合并牌必为死牌 ---
// 比安全链更大的链必然也安全，故不存在「单安全链非最大链」的合法局面：
// 不可放置的合并牌必为 2+ 安全链合并（与官方死牌定义完全一致）
log('场景3：不可放置的合并牌必为死牌');
var g3 = makeGame();
g3.chainSize[0] = 11; g3.chainSize[1] = 13; // 更大的链1(13)同样安全
g3.players[0].hand = ['A3', 'B1'];
assert(g3.isPlayable('A3') === false, 'A3 不可放置');
assert(g3.isPermanentlyUnplayable('A3') === true, '两链均安全 -> A3 为永久死牌');
g3._endTurn();
assert(g3.players[0].hand.indexOf('A3') < 0, 'A3 被弃掉');
assert(g3.removedTiles === 1, '移出游戏 1 张');

// --- 场景4：新抽到的死牌须等下一回合才能弃 ---
log('场景4：新抽死牌等下一回合');
var g4 = makeGame();
// 再造一对安全链：I1,I2=链2(安全) I4,I5=链3(安全)，I3 为死牌并置于牌堆
g4.board['I1'] = { chain: 2, neutral: false };
g4.board['I2'] = { chain: 2, neutral: false };
g4.board['I4'] = { chain: 3, neutral: false };
g4.board['I5'] = { chain: 3, neutral: false };
g4.chainFounded[2] = true; g4.chainFounded[3] = true;
g4.chainSize[2] = 11; g4.chainSize[3] = 11;
g4.players[0].hand = ['A3', 'B1'];
g4.tiles = ['C7', 'I3']; // 牌堆顶为 I3（死牌）
g4._endTurn();
assert(g4.removedTiles === 1, '第一回合结束仅弃 A3');
assert(g4.players[0].hand.indexOf('I3') >= 0, '补抽到的死牌 I3 留在手牌（等下一回合）');
assert(g4.isPermanentlyUnplayable('I3') === true, 'I3 确为死牌');
g4.currentPlayer = 0; // 人为转回 P0 模拟其下一回合结束
g4._endTurn();
assert(g4.players[0].hand.indexOf('I3') < 0, '下一回合结束时弃掉 I3');
assert(g4.removedTiles === 2, '移出游戏累计 2 张');

// --- 场景5：牌堆耗尽时弃牌不补抽 ---
log('场景5：牌堆耗尽');
var g5 = makeGame();
g5.players[0].hand = ['A3', 'B1'];
g5.tiles = [];
g5._endTurn();
assert(g5.players[0].hand.indexOf('A3') < 0, 'A3 已弃');
assert(g5.removedTiles === 1, '移出游戏 1 张');
assert(g5.players[0].hand.length === 1, '无牌可抽，手牌仅剩 B1');

// --- 场景6：手牌全为临时死牌（牌堆非空）可跳过放牌 ---
log('场景6：跳过放牌');
var g6 = makeGame();
g6.chainFounded = new Array(E.CHAIN_COUNT).fill(true);
g6.board['C1'] = { chain: -1, neutral: true };
g6.players[0].hand = ['C2', 'D1']; // 均邻接中立格 C1 -> 均为建第8家的临时死牌
g6.tiles = ['C7', 'D7'];
assert(g6.canSkipPlay() === true, '无可打牌（即使牌堆非空）可跳过放牌');
g6.skipPlay();
assert(g6.phase === 'buyStock', '跳过后进入买股阶段');

// --- 场景7：整局守恒（棋盘+手牌+牌堆+移出 = 108） ---
log('场景7：整局守恒');
var g7 = new E.Game(['X', 'Y']);
function countAll(game) {
  var n = game.tiles.length + game.removedTiles;
  game.players.forEach(function (p) { n += p.hand.length; });
  Object.keys(game.board).forEach(function (k) { n++; });
  return n;
}
assert(countAll(g7) === 108, '初始 108 张');
var steps = 0;
while (!g7.gameOver && steps < 3000) {
  steps++;
  if (g7.phase === 'playTile') {
    var p = g7.players[g7.currentPlayer];
    if (p.hand.length === 0) { g7._endTurn(); continue; }
    if (g7.canSkipPlay()) { g7.skipPlay(); continue; }
    var played = false;
    for (var j = 0; j < p.hand.length; j++) {
      if (g7.isPlayable(p.hand[j])) { g7.playTile(p.hand[j]); played = true; break; }
    }
    if (!played) { g7._endTurn(); continue; }
  } else if (g7.phase === 'chooseFound') {
    for (var fc = 0; fc < E.CHAIN_COUNT; fc++) {
      if (!g7.chainFounded[fc]) { g7.foundChain(fc); break; }
    }
  } else if (g7.phase === 'chooseAcquirer') {
    g7.chooseAcquirer(g7.pendingMerge.acquirerChoices ? g7.pendingMerge.acquirerChoices[0] : g7.pendingMerge.acquirer);
  } else if (g7.phase === 'resolveHolder') {
    var h = g7.pendingMerge.currentHolder;
    var v = g7.pendingMerge.currentVictim;
    g7.resolveHolder({ hold: 0, trade: 0, sell: g7.players[h].shares[v] });
  } else if (g7.phase === 'buyStock') {
    g7.skipBuy();
  } else {
    break;
  }
}
log('游戏结束 steps=' + steps + ' gameOver=' + g7.gameOver + ' 移出游戏=' + g7.removedTiles);
assert(countAll(g7) === 108, '结束后 棋盘+手牌+牌堆+移出 = 108');
assert(g7.gameOver, '游戏正常结束');

if (failures === 0) log('\n全部通过 ✓');
else { log('\n失败 ' + failures + ' 项'); process.exit(1); }
