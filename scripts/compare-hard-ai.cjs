// node scripts/compare-hard-ai.cjs <previous-ai.js> [seeds] [first seed]
const assert = require('node:assert/strict');
const path = require('node:path');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const E = require('../js/engine.js');
const { AI } = require('../js/ai.js');

function seededRandom(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function play(seed, bots) {
  Math.random = seededRandom(seed);
  const game = new E.Game(['AI0', 'AI1', 'AI2']);
  let steps = 0;
  while (!game.gameOver && steps++ < 1500) {
    const seat = game.phase === 'resolveHolder' ? game.pendingMerge.currentHolder : game.currentPlayer;
    const bot = bots[seat];
    if (game.phase === 'playTile' && game.canSkipPlay()) {
      game.skipPlay();
      continue;
    }
    if (game.phase === 'buyStock' && bot.playBuyPhase) {
      bot.playBuyPhase(game);
      continue;
    }
    const decision = bot.decide(game);
    switch (decision.action) {
      case 'playTile': game.playTile(decision.tile); break;
      case 'foundChain': game.foundChain(decision.chain); break;
      case 'chooseAcquirer': game.chooseAcquirer(decision.chain); break;
      case 'resolveHolder': game.resolveHolder(decision); break;
      case 'declareEnd': game.declareEnd(); break;
      case 'buyStock': game.buyStock(decision.shares); break;
      default: throw new Error('Unexpected AI decision in ' + game.phase);
    }
  }
  assert.ok(game.gameOver, 'Game failed to settle for seed ' + seed);
  const bestCash = game.ranking[0].cash;
  const winners = game.players.filter(player => player.cash === bestCash);
  return game.players.map(player => player.cash === bestCash ? 1 / winners.length : 0);
}

if (!isMainThread) {
  const { oldPath, seeds, firstSeed, workers, offset } = workerData;
  const { AI: PreviousAI } = require(oldPath);
  const results = [];
  for (const hiddenHands of [false, true]) {
    const options = { difficulty: 'hard', hiddenHands };
    const previous = new PreviousAI(options);
    const current = new AI(options);
    const winCounts = [];
    for (let i = offset; i < seeds; i += workers) {
      const seed = firstSeed + 3571 * i;
      const baseline = play(seed, [previous, previous, previous]);
      const wins = [0, 1, 2].map(seat => {
        const bots = [previous, previous, previous];
        bots[seat] = current;
        return play(seed, bots)[seat];
      });
      winCounts.push(wins.reduce((total, win, seat) => total + win - baseline[seat], 0));
    }
    results.push(winCounts);
  }
  parentPort.postMessage(results);
} else {
  const [oldFile, count = '240', start = '2026111801'] = process.argv.slice(2);
  if (!oldFile) throw new Error('Provide the previous AI source as a baseline');
  const oldPath = path.resolve(oldFile);
  const seeds = Number(count);
  const workers = 4;
  const tasks = Array.from({ length: workers }, (_, offset) => new Promise((resolve, reject) => {
    const worker = new Worker(__filename, {
      workerData: { oldPath, seeds, firstSeed: Number(start), workers, offset }
    });
    worker.once('message', resolve);
    worker.once('error', reject);
  }));
  Promise.all(tasks).then(results => {
    for (const [index, mode] of ['单机', '联机'].entries()) {
      const differences = results.flatMap(result => result[index]);
      const games = differences.length * 3;
      const average = values => values.reduce((sum, value) => sum + value, 0) / values.length;
      const uplift = average(differences) / 3;
      const random = seededRandom(62178);
      const bootstrap = Array.from({ length: 4000 }, () =>
        average(differences.map(() => differences[Math.floor(random() * differences.length)])) / 3
      ).sort((a, b) => a - b);
      console.log(JSON.stringify({
        mode, games, seeds: differences.length, baseline: 100 / 3, winPct: 100 * (1 / 3 + uplift),
        uplift95CI: [100 * bootstrap[100], 100 * bootstrap[3900]]
      }));
      if (bootstrap[100] <= 0) process.exitCode = 1;
    }
  }).catch(error => { console.error(error); process.exitCode = 1; });
}
