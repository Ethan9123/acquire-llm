// 分红规则边界测试
global.window = global;
require('./js/engine.js');
var E = global.AcquireEngine;
require('./test_chains_legacy.js')(E); // 钉住旧连锁顺序：数值断言与每日排行榜顺序解耦

var passed = 0, failed = 0;
function test(name, fn) {
  try {
    fn();
    console.log('✓ ' + name);
    passed++;
  } catch(e) {
    console.log('✗ ' + name + ': ' + e.message);
    failed++;
  }
}

function assertEqual(actual, expected, msg) {
  if (actual !== expected) {
    throw new Error((msg || '') + ' expected ' + expected + ' got ' + actual);
  }
}

// 测试1: 股价表正确性
test('股价表 - size 2 (低/中/高)', function() {
  assertEqual(E.stockPrice(0, 2), 200, '低价');
  assertEqual(E.stockPrice(1, 2), 300, '中价');
  assertEqual(E.stockPrice(2, 2), 400, '高价');
});

test('股价表 - size 5', function() {
  assertEqual(E.stockPrice(0, 5), 500, '低价');
  assertEqual(E.stockPrice(1, 5), 600, '中价');
  assertEqual(E.stockPrice(2, 5), 700, '高价');
});

test('股价表 - size 10 (6-10区间)', function() {
  assertEqual(E.stockPrice(0, 10), 600, '低价');
  assertEqual(E.stockPrice(1, 10), 700, '中价');
  assertEqual(E.stockPrice(2, 10), 800, '高价');
});

test('股价表 - size 11 (安全链阈值，进入11-20区间)', function() {
  assertEqual(E.stockPrice(0, 11), 700, '低价');
  assertEqual(E.stockPrice(1, 11), 800, '中价');
  assertEqual(E.stockPrice(2, 11), 900, '高价');
});

test('股价表 - size 20 (11-20区间上界)', function() {
  assertEqual(E.stockPrice(0, 20), 700, '低价');
  assertEqual(E.stockPrice(1, 20), 800, '中价');
  assertEqual(E.stockPrice(2, 20), 900, '高价');
});

test('股价表 - size 21 (进入21-30区间)', function() {
  assertEqual(E.stockPrice(0, 21), 800, '低价');
  assertEqual(E.stockPrice(1, 21), 900, '中价');
  assertEqual(E.stockPrice(2, 21), 1000, '高价');
});

test('股价表 - size 41 (终局，41+区间)', function() {
  assertEqual(E.stockPrice(0, 41), 1000, '低价');
  assertEqual(E.stockPrice(1, 41), 1100, '中价');
  assertEqual(E.stockPrice(2, 41), 1200, '高价');
});

// 测试2: 奖金倍数（经典模式）
test('奖金倍数(经典) - 多数=10x, 少数=5x, 第三=2x(仅大亨模式使用)', function() {
  var bonus = E.bonusFor(0, 2); // 低价,size=2
  assertEqual(bonus[0], 2000, '第一(10x200)');
  assertEqual(bonus[1], 1000, '第二(5x200)');
  assertEqual(bonus[2], 400, '第三(2x200)');
});

// 测试2b: 大亨模式官方红利表（按股价查表，规则书锚点验证）
test('大亨红利表 - 股价$700 = 7000/5000/3500(规则书示例锚点)', function() {
  var row = E.tycoonBonus(700);
  assertEqual(row[0], 7000, '第一');
  assertEqual(row[1], 5000, '第二');
  assertEqual(row[2], 3500, '第三');
});

test('大亨红利表 - 股价$1200 = 12000/8200/6000(规则书示例锚点)', function() {
  var row = E.tycoonBonus(1200);
  assertEqual(row[0], 12000, '第一');
  assertEqual(row[1], 8200, '第二');
  assertEqual(row[2], 6000, '第三');
});

test('大亨红利表 - 全部股价查表', function() {
  var expected = {
    200: [2000, 1500, 1000],
    300: [3000, 2200, 1500],
    400: [4000, 3000, 2000],
    500: [5000, 3700, 2500],
    600: [6000, 4200, 3000],
    700: [7000, 5000, 3500],
    800: [8000, 5700, 4000],
    900: [9000, 6200, 4500],
    1000: [10000, 7000, 5000],
    1100: [11000, 7700, 5500],
    1200: [12000, 8200, 6000]
  };
  Object.keys(expected).forEach(function (price) {
    var row = E.tycoonBonus(parseInt(price, 10));
    var exp = expected[price];
    for (var k = 0; k < 3; k++) {
      assertEqual(row[k], exp[k], 'price=$' + price + ' 第' + (k + 1));
    }
  });
});

test('bonusFor(tycoon) - 与档位有关，按股价查表', function() {
  // 同样规模5，不同档位股价不同 -> 红利不同
  var lowTier = E.bonusFor(0, 5, 'tycoon');   // 低档, 股价500
  var midTier = E.bonusFor(1, 5, 'tycoon');   // 中档, 股价600
  var highTier = E.bonusFor(2, 5, 'tycoon');  // 高档, 股价700
  assertEqual(lowTier[0], 5000, '低档第一');
  assertEqual(lowTier[2], 2500, '低档第三');
  assertEqual(midTier[0], 6000, '中档第一');
  assertEqual(midTier[2], 3000, '中档第三');
  assertEqual(highTier[0], 7000, '高档第一');
  assertEqual(highTier[2], 3500, '高档第三');
});

// 测试2c: 大亨模式分红发放
test('大亨分红 - 唯一股东得第一+第三档(低档size5: 5000+2500=7500, 跳过第二档)', function() {
  var g = createTycoonGame();
  setupChain(g, 0, 5);
  g.players[0].shares[0] = 5;
  var before = g.players[0].cash;
  g._payBonus(0, 5);
  assertEqual(g.players[0].cash - before, 7500, '第一+第三(跳过第二)');
});

test('大亨分红 - 唯一股东得第一+第三档(高档size41: 12000+6000=18000)', function() {
  var g = createTycoonGame();
  setupChain(g, 6, 41);
  g.players[0].shares[6] = 10;
  var before = g.players[0].cash;
  g._payBonus(6, 41);
  assertEqual(g.players[0].cash - before, 18000, '第一+第三(跳过第二)');
});

test('大亨分红 - 并列第二平分(第二+第三)，向上取整(低档size5: (3700+2500)/2=3100)', function() {
  var g = createTycoonGame();
  setupChain(g, 0, 5);
  g.players[0].shares[0] = 4;
  g.players[1].shares[0] = 2;
  g.players[2].shares[0] = 2;
  var before = [g.players[0].cash, g.players[1].cash, g.players[2].cash];
  g._payBonus(0, 5);
  assertEqual(g.players[0].cash - before[0], 5000, '第一独得5000');
  // (3700+2500)/2 = 3100 -> 向上取整到100 = 3100
  assertEqual(g.players[1].cash - before[1], 3100, 'P1并列第二');
  assertEqual(g.players[2].cash - before[2], 3100, 'P2并列第二');
});

test('大亨分红 - 并列第三平分第三档，向上取整(低档size5: 2500/2=1250->1300)', function() {
  var g = createTycoonGame();
  setupChain(g, 0, 5);
  g.players[0].shares[0] = 4;
  g.players[1].shares[0] = 3;
  g.players[2].shares[0] = 1;
  g.players.push({ index: 3, name: 'P3', isAI: false, cash: E.START_CASH, shares: new Array(E.CHAIN_COUNT).fill(0), hand: [] });
  g.playerCount = 4;
  g.players[3].shares[0] = 1;
  var before = [g.players[2].cash, g.players[3].cash];
  g._payBonus(0, 5);
  // 2500/2 = 1250 -> 向上取整 = 1300
  assertEqual(g.players[2].cash - before[0], 1300, 'P2并列第三');
  assertEqual(g.players[3].cash - before[1], 1300, 'P3并列第三');
});

test('大亨分红 - 41+高档连锁(12000/8200/6000)', function() {
  var g = createTycoonGame();
  setupChain(g, 6, 41);
  g.players[0].shares[6] = 5;
  g.players[1].shares[6] = 3;
  g.players[2].shares[6] = 1;
  var before = [g.players[0].cash, g.players[1].cash, g.players[2].cash];
  g._payBonus(6, 41);
  assertEqual(g.players[0].cash - before[0], 12000, '第一');
  assertEqual(g.players[1].cash - before[1], 8200, '第二');
  assertEqual(g.players[2].cash - before[2], 6000, '第三');
});

// 测试: 大亨模式仅2位股东时，忽略第三大股东红利
test('大亨分红 - 仅2位股东忽略第三档红利(低档size5: 5000/3700, 第三档2500不发)', function() {
  var g = createTycoonGame();
  setupChain(g, 0, 5);
  g.players[0].shares[0] = 4;
  g.players[1].shares[0] = 2;
  var before = [g.players[0].cash, g.players[1].cash];
  g._payBonus(0, 5);
  assertEqual(g.players[0].cash - before[0], 5000, '第一应仅得5000(不吞并第三档)');
  assertEqual(g.players[1].cash - before[1], 3700, '第二应仅得3700(不吞并第三档)');
});

test('大亨分红 - 仅2位股东(高档41+: 12000/8200, 第三档6000不发)', function() {
  var g = createTycoonGame();
  setupChain(g, 6, 41);
  g.players[0].shares[6] = 5;
  g.players[1].shares[6] = 3;
  var before = [g.players[0].cash, g.players[1].cash];
  g._payBonus(6, 41);
  assertEqual(g.players[0].cash - before[0], 12000, '第一');
  assertEqual(g.players[1].cash - before[1], 8200, '第二');
});

test('经典模式不受影响 - 仅发两档', function() {
  var g = createGame();
  setupChain(g, 0, 5);
  g.players[0].shares[0] = 5;
  g.players[1].shares[0] = 3;
  g.players[2].shares[0] = 1;
  var before = [g.players[0].cash, g.players[1].cash, g.players[2].cash];
  g._payBonus(0, 5);
  assertEqual(g.players[0].cash - before[0], 5000, '第一(10x500)');
  assertEqual(g.players[1].cash - before[1], 2500, '第二(5x500)');
  assertEqual(g.players[2].cash - before[2], 0, '经典无第三档奖金');
});

// 测试3: 单玩家场景 - 唯一股东拿两份奖金
test('唯一股东 - 独得多数+少数奖金(共15x)', function() {
  var g = createGame();
  setupChain(g, 0, 2);
  g.players[0].shares[0] = 5;

  var cashBefore = g.players[0].cash;
  g._payBonus(0, 2);
  var diff = g.players[0].cash - cashBefore;

  assertEqual(diff, 3000, '应得2000+1000=3000');
});

// 测试4: 两人并列第一
test('两人并列第一 - 平分(多数+少数)=3000, 各1500, 第三方无', function() {
  var g = createGame();
  setupChain(g, 0, 2);
  g.players[0].shares[0] = 3;
  g.players[1].shares[0] = 3;
  g.players[2].shares[0] = 1;

  var before = [g.players[0].cash, g.players[1].cash, g.players[2].cash];
  g._payBonus(0, 2);
  var d0 = g.players[0].cash - before[0];
  var d1 = g.players[1].cash - before[1];
  var d2 = g.players[2].cash - before[2];

  assertEqual(d0, 1500, 'P0');
  assertEqual(d1, 1500, 'P1');
  assertEqual(d2, 0, 'P2无奖金');
});

// 测试5: 一人第一，两人并列第二
test('一人第一两人并列第二 - 第一得10x, 并列第二平分5x', function() {
  var g = createGame();
  setupChain(g, 0, 2);
  g.players[0].shares[0] = 5;
  g.players[1].shares[0] = 2;
  g.players[2].shares[0] = 2;

  var before = [g.players[0].cash, g.players[1].cash, g.players[2].cash];
  g._payBonus(0, 2);
  var d0 = g.players[0].cash - before[0];
  var d1 = g.players[1].cash - before[1];
  var d2 = g.players[2].cash - before[2];

  assertEqual(d0, 2000, 'P0第一奖金');
  assertEqual(d1, 500, 'P1平分少数奖金');
  assertEqual(d2, 500, 'P2平分少数奖金');
});

// 测试6: 三人并列第一
test('三人并列第一 - 三人平分(多数+少数)=3000, 各1000', function() {
  var g = createGame();
  setupChain(g, 0, 2);
  g.players[0].shares[0] = 2;
  g.players[1].shares[0] = 2;
  g.players[2].shares[0] = 2;

  var before = [g.players[0].cash, g.players[1].cash, g.players[2].cash];
  g._payBonus(0, 2);

  assertEqual(g.players[0].cash - before[0], 1000, 'P0');
  assertEqual(g.players[1].cash - before[1], 1000, 'P1');
  assertEqual(g.players[2].cash - before[2], 1000, 'P2');
});

// 测试7: 高档连锁(size=41)奖金
test('高档连锁size=41 - 多数12000, 少数6000', function() {
  var g = createGame();
  setupChain(g, 6, 41); // GPT(高价tier=2)
  g.players[0].shares[6] = 5;
  g.players[1].shares[6] = 3;

  var before0 = g.players[0].cash;
  var before1 = g.players[1].cash;
  g._payBonus(6, 41);

  assertEqual(g.players[0].cash - before0, 12000, '多数奖金(10x1200)');
  assertEqual(g.players[1].cash - before1, 6000, '少数奖金(5x1200)');
});

// 测试8: 游戏结束时分红+变现
test('游戏结束 - 先分红再按市价变现', function() {
  var g = createGame();
  setupChain(g, 0, 6); // Groksize=6(低档,股价600)
  g.players[0].shares[0] = 3;
  g.players[1].shares[0] = 2;

  var before0 = g.players[0].cash;
  var before1 = g.players[1].cash;

  g._endGame();

  var d0 = g.players[0].cash - before0;
  var d1 = g.players[1].cash - before1;

  // P0: 多数6000 + 3*600=1800 = 7800
  // P1: 少数3000 + 2*600=1200 = 4200
  assertEqual(d0, 6000 + 3*600, 'P0: 奖金+变现');
  assertEqual(d1, 3000 + 2*600, 'P1: 奖金+变现');
});

// 测试9: 三人数并列第二时向上取整
test('三人并列第二分$1000 - 向上取整到$400每人', function() {
  var g = createGame();
  setupChain(g, 0, 2);
  g.players[0].shares[0] = 5;
  g.players[1].shares[0] = 2;
  g.players[2].shares[0] = 2;
  // 添加第四人
  g.players.push({ index: 3, name: 'P3', isAI: false, cash: 6000, shares: new Array(7).fill(0), hand: [] });
  g.playerCount = 4;
  g.players[3].shares[0] = 2;

  var before1 = g.players[1].cash;
  g._payBonus(0, 2);
  var d1 = g.players[1].cash - before1;

  // 1000/3 = 333.33, ceil到100倍数 = 400
  assertEqual(d1, 400, '向上取整到400');
});

// 辅助函数
function createGame(mode) {
  var g = new E.Game(['P0', 'P1', 'P2'], { mode: mode || 'classic' });
  g.board = {};
  g.chainSize = new Array(E.CHAIN_COUNT).fill(0);
  g.chainFounded = new Array(E.CHAIN_COUNT).fill(false);
  g.bankShares = new Array(E.CHAIN_COUNT).fill(E.SHARES_PER_CHAIN);
  g.players.forEach(function(p) {
    p.shares = new Array(E.CHAIN_COUNT).fill(0);
    p.cash = E.START_CASH;
  });
  g.gameOver = false;
  return g;
}

function createTycoonGame() {
  return createGame('tycoon');
}

function setupChain(g, chainIdx, size) {
  g.chainFounded[chainIdx] = true;
  g.chainSize[chainIdx] = size;
  for (var i = 0; i < size; i++) {
    var col = i % E.COLS.length;
    var row = Math.floor(i / E.COLS.length);
    var tileId = E.COLS[col] + (row + 1);
    g.board[tileId] = { chain: chainIdx, neutral: false };
  }
}

console.log('=== 分红规则边界测试 ===\n');
console.log('\n结果: ' + passed + ' 通过, ' + failed + ' 失败');
if (failed > 0) process.exit(1);
