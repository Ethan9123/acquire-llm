// UI 端到端测试：用 jsdom 模拟浏览器，验证一局完整对局无运行时错误
var fs = require('fs');
var path = require('path');
var { JSDOM } = require('jsdom');

var html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
var engineSrc = fs.readFileSync(path.join(__dirname, 'js/engine.js'), 'utf8');
var aiSrc = fs.readFileSync(path.join(__dirname, 'js/ai.js'), 'utf8');
var adapterSrc = fs.readFileSync(path.join(__dirname, 'js/adapter.js'), 'utf8');
var netSrc = fs.readFileSync(path.join(__dirname, 'js/net.js'), 'utf8');
var lobbySrc = fs.readFileSync(path.join(__dirname, 'js/lobby.js'), 'utf8');
var uiSrc = fs.readFileSync(path.join(__dirname, 'js/ui.js'), 'utf8');

var dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true });
var w = dom.window;
w.alert = function (m) { console.log('[alert]', m); };
// 禁用 setTimeout，避免 advance 的异步调度干扰同步测试
w.setTimeout = function () { return 0; };
w.clearTimeout = function () {};
w.WebSocket = function () {};

w.eval(engineSrc);
w.eval(aiSrc);
w.eval(adapterSrc);
w.eval(netSrc);
w.eval(lobbySrc);
w.eval(uiSrc);

var App = w.AcquireUI;
var errs = [];
w.onerror = function (msg) { errs.push(msg); };

App.showStartModal();
var assert = require('node:assert/strict');
var byId = id => w.document.getElementById(id);
assert.equal(byId('home').hidden, false);
byId('btn-guide').click();
byId('guide-close').click();
assert(byId('modal-overlay').classList.contains('hidden'));

var btn3 = w.document.querySelector('[data-n="3"]');
console.log('2. 3人按钮存在:', !!btn3);
btn3.click();
assert.equal(App.game, null);
byId('btn-local').click();
assert.equal(App.game.playerCount, 3);
var currentGame = App.game;
byId('btn-restart').click();
byId('keep-playing').click();
assert.equal(App.adapter.game, currentGame);
assert.equal(byId('app').inert, false);
console.log('3. 游戏初始化, 玩家数:', App.game.playerCount);

console.log('4. 棋盘格子数:', w.document.querySelectorAll('#board .cell').length);
console.log('5. 连锁行数:', w.document.querySelectorAll('#chains .chain-row').length);
console.log('6. 玩家行数:', w.document.querySelectorAll('#players .player-row').length);
console.log('7. 手牌数:', w.document.querySelectorAll('#hand .hand-tile').length);

// 同步驱动整局：直接操作 engine（绕过 adapter 的异步 AI 调度）
var g = App.adapter.game;
var ai = App.adapter.ai;
var steps = 0, maxSteps = 5000;
while (!g.gameOver && steps < maxSteps) {
  var phase = g.phase;
  try {
    if (phase === 'playTile') {
      if (g.canSkipPlay()) g.skipPlay();
      else {
        var d = ai.decide(g);
        if (d.action === 'playTile') g.playTile(d.tile);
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
      console.log('未知阶段:', phase); break;
    }
  } catch (e) {
    console.log('步骤错误:', e.message, 'phase:', phase);
    break;
  }
  App.setState(g);
  steps++;
}

console.log('8. 对局步数:', steps, '游戏结束:', g.gameOver);
if (g.gameOver) {
  console.log('9. 排名:');
  g.ranking.forEach(function (p, i) {
    console.log('   第' + (i + 1) + '名', p.name, '$' + p.cash);
  });
}
console.log('10. 运行时错误数:', errs.length);
if (errs.length) errs.forEach(function (e) { console.log('   ERR:', e); });

// 验证买股 UI 能正确渲染（不报错）
var ng = new w.AcquireEngine.Game(['你', 'AI1', 'AI2']);
App.game = ng;
App.adapter.game = ng; // 让 currentActorIsLocal 基于 ng 判定
// 手动建一家连锁以测试买股 UI
// 清空 _init 的随机开局放牌，避免 A1/A2 已被占用导致 playTile 失败
ng.board = {};
ng.chainSize = new Array(w.AcquireEngine.CHAIN_COUNT).fill(0);
ng.chainFounded = new Array(w.AcquireEngine.CHAIN_COUNT).fill(false);
ng.bankShares = new Array(w.AcquireEngine.CHAIN_COUNT).fill(w.AcquireEngine.SHARES_PER_CHAIN);
ng.players.forEach(function (p) { p.shares = new Array(w.AcquireEngine.CHAIN_COUNT).fill(0); p.cash = w.AcquireEngine.START_CASH; });
ng.currentPlayer = 0; // 强制 P0 回合
ng.players[0].hand = ['A1'];
ng.playTile('A1'); ng.skipBuy();
ng.currentPlayer = 1;
ng.players[1].hand = ['A2'];
ng.playTile('A2'); ng.foundChain(0); ng.skipBuy();
// 现在 P2 回合，但我们要测买股UI：强制进入 P0 买股阶段
ng.currentPlayer = 0;
ng.phase = 'buyStock';
App.render();
console.log('11. 买股UI渲染: 购买按钮存在:', !!w.document.querySelector('#actions button.success'));
function plus() { return w.document.querySelector('#actions [data-qty="plus"]'); }
function minus() { return w.document.querySelector('#actions [data-qty="minus"]'); }
assert(minus().disabled && w.document.querySelector('#actions button.success').disabled);
for (var n = 0; n < 3; n++) plus().click();
assert.equal(App.buyQty[0], 3);
assert(plus().disabled);
minus().click();
assert(!plus().disabled);
ng.chainSize[0] = 11;
App.setState(ng);
byId('btn-declare').click();
assert(ng.endAfterTurn && !byId('btn-declare'));
assert.equal(App.buyQty[0], 2);
minus().click();
minus().click();
ng.players[0].cash = 0;
App.setState(ng);
assert(plus().disabled);
ng.players[0].cash = 6000;
ng.bankShares[0] = 1;
App.setState(ng);
plus().click();
assert(plus().disabled);
assert.equal(errs.length, 0);
assert(g.gameOver);
console.log('--- UI 端到端测试完成 ---');
