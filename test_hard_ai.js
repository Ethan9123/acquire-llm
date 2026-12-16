const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const E = require('./js/engine.js');
const { AI } = require('./js/ai.js');
const { NetEngine } = require('./server/netengine.js');

const browser = vm.createContext({ console });
for (const script of fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8').matchAll(/<script src="(js\/[^"]+)"><\/script>/g)) {
  if (script[1] === 'js/net.js') break;
  vm.runInContext(fs.readFileSync(path.join(__dirname, script[1]), 'utf8'), browser, { filename: script[1] });
}
assert.ok(browser.AcquireNeuralAI, 'The HTML must load the model before creating the AI');

function gameWithFinalBuys(engine, mode) {
  const game = new engine.Game([
    { name: 'Challenger', isAI: true }, { name: 'Leader' }, { name: 'Third' }
  ], { mode });
  game.currentPlayer = 0;
  game.phase = 'buyStock';
  game.players[1].cash = 6000;
  let priceSum = 0;
  let bonusSum = 0;
  for (let chain = 0; chain < 3; chain++) {
    game.chainFounded[chain] = true;
    game.chainSize[chain] = 11;
    game.bankShares[chain] -= 5;
    game.players[1].shares[chain] = 5;
    const { tier } = engine.CHAINS[chain];
    const price = engine.stockPrice(tier, 11);
    const bonus = engine.bonusFor(tier, 11, mode);
    priceSum += price;
    bonusSum += bonus[0] + (mode === 'tycoon' ? bonus[2] : bonus[1]);
  }
  game.players[0].cash = 6000 + 5 * priceSum + bonusSum - 22000;
  return game;
}

function assertFinished(game) {
  assert.ok(game.gameOver);
  assert.equal(game.currentPlayer, 0);
  assert.equal(game.ranking[0].index, 0);
  assert.deepEqual(Array.from(game.bankShares.slice(0, 3)), [19, 19, 19]);
  const announcement = game.log.findIndex(line => line.includes('宣布结束'));
  const purchase = game.log.findIndex(line => line.includes('购入股票'));
  assert.ok(announcement >= 0 && purchase > announcement);
}

const local = new browser.AcquireAdapter.LocalAdapter({ aiDifficulty: 'hard' });
local.ai = new browser.AcquireAI.AI({ difficulty: 'hard' });
local.game = gameWithFinalBuys(browser.AcquireEngine, 'classic');
local._doAIStep();
assertFinished(local.game);

for (const mode of ['classic', 'tycoon']) {
  const game = gameWithFinalBuys(E, mode);
  const room = { mode, aiDifficulty: 'hard', seats: game.players.map(p => ({ name: p.name, isAI: p.isAI })) };
  const net = new NetEngine(room, () => {}, null, { game, autoAI: false });
  assert.ok(net.ai._settlementMargin(net.ai._finalCashAtEnd(game, null), 0) < 0);
  net.doAIStep();
  assertFinished(game);
}

function modelMove(engine, ModelAI, rearrange) {
  const game = new engine.Game(['AI0', 'AI1', 'AI2']);
  game.currentPlayer = 0;
  game.board = { A1: { chain: -1, neutral: true } };
  ['A2', 'I12', 'E6'].forEach((tile, i) => { game.players[0].hand[i] = tile; });
  game.players[0].hand.length = 3;
  if (rearrange) {
    game.players[1].hand.reverse();
    [game.players[1].hand[0], game.tiles[0]] = [game.tiles[0], game.players[1].hand[0]];
  }
  const ai = new ModelAI({ difficulty: 'hard', hiddenHands: true });
  ai.scoreTile = () => { throw new Error('Expected neural tile selection'); };
  const before = JSON.stringify(game);
  const move = ai.decideTile(game);
  assert.equal(JSON.stringify(game), before, 'Search must leave the live game untouched');
  assert.equal(move.action, 'playTile');
  assert.ok(game.players[0].hand.includes(move.tile) && game.isPlayable(move.tile));
  return move.tile;
}
const original = modelMove(E, AI, false);
assert.equal(modelMove(E, AI, true), original);
assert.equal(modelMove(browser.AcquireEngine, browser.AcquireAI.AI, false), original);

function gameWithPortfolio(engine, chains, { mode = 'classic', playerCount = 3 } = {}) {
  const seats = Array.from({ length: playerCount }, (_, index) => ({ name: `Seat ${index}`, isAI: index === 0 }));
  const game = new engine.Game(seats, { mode });
  game.currentPlayer = 0;
  game.board = { E6: { chain: -1, neutral: true } };
  chains.forEach((tiles, index) => {
    for (const tile of tiles) game.board[tile] = { chain: index, neutral: false };
    game.chainFounded[index] = true;
    game.chainSize[index] = tiles.length;
  });
  return game;
}

function giveShares(game, seat, chain, shares) {
  game.players[seat].shares[chain] += shares;
  game.bankShares[chain] -= shares;
}

function cashForMerger(engine, options) {
  const game = gameWithPortfolio(engine, [['A1', 'A2'], ['A4', 'A5', 'A6']], options);
  game.phase = 'buyStock';
  game.players[0].hand = ['A3'];
  game.players[0].cash = 900;
  giveShares(game, 0, 0, 2);
  return game;
}

function cashForFounding(cash, rivalShares) {
  const safeChain = Array.from({ length: 11 }, (_, index) => 'A' + (index + 1));
  const game = gameWithPortfolio(E, [safeChain, ['I11', 'I12']]);
  game.phase = 'buyStock';
  game.players[0].hand = ['E7'];
  game.players[0].cash = cash;
  giveShares(game, 0, 0, 8);
  giveShares(game, 1, 0, rivalShares);
  giveShares(game, 1, 1, 25);
  return game;
}

const hard = new AI({ hiddenHands: true, difficulty: 'hard' });
const casual = new AI({ hiddenHands: true, difficulty: 'normal' });
assert.equal(hard.decide(cashForFounding(1300, 0)).shares[0], 0);
assert.equal(casual.decide(cashForFounding(1300, 0)).shares[0], 1);
assert.equal(hard.decide(cashForFounding(2200, 10)).shares[0], 2, 'Protect an achievable majority tie this turn');

for (const options of [{ mode: 'tycoon' }, { playerCount: 4 }]) {
  assert.equal(hard.decide(cashForMerger(E, options)).shares.reduce((sum, n) => sum + n, 0), 1);
}

const netMerge = cashForMerger(E);
const netRoom = { mode: 'classic', aiDifficulty: 'hard', seats: netMerge.players.map(p => ({ name: p.name, isAI: p.isAI })) };
const netLiquidity = new NetEngine(netRoom, () => {}, null, { game: netMerge, autoAI: false });
const liquidityDecision = netLiquidity.ai.decide(netMerge);
netMerge.players[1].hand = ['A12', 'I12'];
netMerge.tiles.reverse();
assert.deepEqual(netLiquidity.ai.decide(netMerge), liquidityDecision, 'Cash prediction cannot depend on hidden tiles');
netLiquidity.doAIStep();
assert.deepEqual(netMerge.players[0].shares.slice(0, 2), [3, 1]);

local.game = cashForMerger(browser.AcquireEngine);
local._doAIStep();
assert.deepEqual(Array.from(local.game.players[0].shares.slice(0, 2)), [3, 1]);

function prepareRefounding(engine) {
  const game = gameWithPortfolio(engine, [['A1', 'A2'], ['A4', 'A5', 'A6']]);
  game.currentPlayer = 2;
  game.players[2].hand = ['A3'];
  game.players[0].hand = ['E7', 'E8'];
  giveShares(game, 0, 0, 4);
  giveShares(game, 1, 1, 25);
  game.playTile('A3');
  return game;
}

const reopening = prepareRefounding(E);
const netRefounding = new NetEngine(netRoom, () => {}, null, { game: reopening, autoAI: false });
const disposition = { action: 'resolveHolder', trade: 0, hold: 2, sell: 2 };
const beforeDecision = JSON.stringify(reopening);
assert.deepEqual(netRefounding.ai.decide(reopening), disposition);
assert.equal(JSON.stringify(reopening), beforeDecision, 'Forecasting must leave the active merger untouched');
reopening.players[1].hand = ['A12', 'I12'];
reopening.tiles.reverse();
assert.deepEqual(netRefounding.ai.decide(reopening), disposition, 'Refounding cannot depend on hidden tiles');
const cashAfterBonus = reopening.players[0].cash;
const salePrice = reopening.pendingMerge.currentVictimPrice;
netRefounding.doAIStep();
assert.equal(reopening.players[0].cash, cashAfterBonus + 2 * salePrice);
assert.equal(reopening.bankShares[0], 23);
assert.equal(reopening.chainFounded[0], false);
reopening.skipBuy();
reopening.playTile('E7');
const refound = hard.decide(reopening);
assert.equal(refound.chain, 0);
reopening.foundChain(refound.chain);
assert.equal(reopening.players[0].shares[0], 3, 'Refounding keeps both old shares and grants the founder share');
assert.equal(reopening.bankShares[0], 22);

for (const removeOpportunity of [
  game => { game.players[0].hand = ['I1']; },
  game => { game.players[0].cash = 0; },
  game => { game.tiles.length = 12; }
]) {
  const game = prepareRefounding(E);
  removeOpportunity(game);
  assert.deepEqual(hard.decide(game), { action: 'resolveHolder', trade: 0, hold: 0, sell: 4 });
}

local.game = prepareRefounding(browser.AcquireEngine);
local._doAIStep();
assert.equal(local.game.players[0].shares[0], 2);

console.log('Hard AI passed browser and server tests for model loading, private hands, final purchases, liquidity and refounding');
