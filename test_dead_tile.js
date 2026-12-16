// 官方死牌规则测试：回合结束自动弃掉永久死牌（移出游戏）并补抽等量
// - 死牌 = 会使 2+ 家安全连锁合并的板块（永久不可放置）
// - 七家都开张时，挨着独立地块仍然可以放，只是不成公司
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
assert(g.players[0].hand.length === handBefore, '没放下地块：弃 1 张并补 1 张，手牌张数不变，不多抽');
assert(g.currentPlayer === 1, '回合正常切换');

// --- 场景2：七家都开张，挨着独立地块仍然可以放，不成公司 ---
log('场景2：七家都开张仍可连独立地块');
var g2 = makeGame();
g2.chainFounded = new Array(E.CHAIN_COUNT).fill(true);
g2.board['C1'] = { chain: -1, neutral: true };
g2.players[0].hand = ['C2', 'B1'];
assert(g2.isPlayable('C2') === true, 'C2 挨着独立地块，可以放');
assert(g2.isPermanentlyUnplayable('C2') === false, 'C2 不是永久死牌');
var sizesBefore = g2.chainSize.slice();
g2.playTile('C2');
assert(g2.phase === 'buyStock', '放下后直接买股，不进入成立公司');
assert(g2.pendingFound == null, '没有成立中的公司');
assert(g2.board['C2'] && g2.board['C2'].neutral === true, 'C2 仍是独立地块');
assert(g2.board['C1'].neutral === true, 'C1 仍是独立地块，两块连在一起');
assert(g2.chainSize.join() === sizesBefore.join(), '没有任何公司因此变大');
g2.skipBuy();
assert(g2.removedTiles === 0, '这种牌不会被弃掉');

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

// --- 场景6：手里只剩永久死牌、牌堆也空，才跳过放牌 ---
log('场景6：跳过放牌');
var g6 = makeGame();
g6.players[0].hand = ['A3'];
g6.tiles = [];
assert(g6.canSkipPlay() === true, '只剩永久死牌且无法重抽时可跳过放牌');
g6.skipPlay();
assert(g6.phase === 'buyStock', '跳过后进入买股阶段');
g6.skipBuy();
assert(g6.players[0].hand.length === 0, '没放牌不会多抽；死牌在回合结束移出');
assert(g6.removedTiles === 1, 'A3 移出游戏');

// --- 场景8：本回合放下的那张，补牌若是死牌，同一回合移出 ---
log('场景8：补到的死牌同一回合移出');
var g8 = makeGame();
g8.players[0].hand = ['B9', 'C9'];
g8.tiles = ['D9', 'A3']; // 先抽到的是牌堆顶 A3
g8.playTile('B9');
assert(g8.phase === 'buyStock', '孤立放置后进入买股');
g8.skipBuy();
assert(g8.players[0].hand.indexOf('A3') < 0, '先补到的死牌 A3 同一回合移出游戏');
assert(g8.removedTiles === 1, '移出 1 张');
assert(g8.players[0].hand.indexOf('D9') >= 0, '顶替死牌的 D9 留到下一回合再检查');

// --- 场景9：整手都是永久死牌，放回牌堆重抽，不移出游戏 ---
log('场景9：整手重抽');
var g9 = makeGame();
g9.board['I1'] = { chain: 2, neutral: false };
g9.board['I2'] = { chain: 2, neutral: false };
g9.board['I4'] = { chain: 3, neutral: false };
g9.board['I5'] = { chain: 3, neutral: false };
g9.chainFounded[2] = true; g9.chainFounded[3] = true;
g9.chainSize[2] = 11; g9.chainSize[3] = 11;
g9.players[0].hand = ['A3', 'I3'];
g9.tiles = ['B9', 'C9', 'D9', 'E9', 'F9', 'G9'];
g9.currentPlayer = 0;
g9._exchangeStuckHand();
assert(g9.removedTiles === 0, '整手重抽是放回牌堆，不是移出游戏');
assert(g9.hasPlayableTile(0) === true, '重抽后手里有能放的地块');
assert(g9.players[0].hand.length === 6, '重抽满 6 张');

// --- 场景10：独立区先连着放，以后腾出连锁再成立 ---
log('场景10：以后可以就这片独立区成立公司');
var g10 = makeGame();
g10.chainFounded = new Array(E.CHAIN_COUNT).fill(true);
g10.chainFounded[4] = false;
g10.board['C1'] = { chain: -1, neutral: true };
g10.players[0].hand = ['C2'];
g10.playTile('C2');
assert(g10.phase === 'chooseFound', '还有空闲连锁时，连着独立地块要成立公司');
g10.foundChain(4);
assert(g10.chainSize[4] === 2, 'C1 和 C2 一起成为新公司');

// --- 场景11：重新成立时库存已空，创始人领现金 ---
log('场景11：无股可发时创始人领现金');
var g11 = makeGame();
g11.board['C1'] = { chain: -1, neutral: true };
g11.players[0].hand = ['C2'];
g11.bankShares[4] = 0;
g11.players[0].shares[4] = 25;
var cashBefore = g11.players[0].cash;
g11.playTile('C2');
g11.foundChain(4);
var foundedPrice = E.stockPrice(E.CHAINS[4].tier, 2);
assert(g11.players[0].shares[4] === 25, '没有多发一股');
assert(g11.players[0].cash - cashBefore === foundedPrice, '改发现金等于成立时的股价');

// --- 场景12：宣布结束仍可买股，买完才结算 ---
log('场景12：宣布后买完再结算');
var g12 = makeGame();
g12.chainFounded[0] = true;
g12.chainSize[0] = 11;
g12.board['B9'] = { chain: 0, neutral: false };
g12.phase = 'buyStock';
g12.currentPlayer = 0;
g12.placedThisTurn = true;
g12.players[0].hand = ['C9'];
g12.tiles = ['D9'];
g12.declareEnd({ keepBuying: true });
assert(g12.gameOver === false, '宣布后先不结算');
assert(g12.phase === 'buyStock', '仍可买股');
g12.skipBuy();
assert(g12.gameOver === true, '跳过买股并补牌后结算');
assert(g12.players[0].hand.indexOf('D9') >= 0, '结算前补上本回合的牌');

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
