// 弹窗交互测试：验证建连锁/选吞并方/处置股票/买股弹窗能正确渲染与交互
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
var E = w.AcquireEngine;
require('./test_chains_legacy.js')(E); // 钉住旧连锁顺序：下标断言与每日排行榜顺序解耦

function newGame() {
  var g = new E.Game(['你', 'AI1', 'AI2']);
  // 清空开局放牌状态，构造纯净测试场景（保留牌堆与_init发的手牌供_endTurn使用）
  g.board = {};
  g.chainSize = new Array(E.CHAIN_COUNT).fill(0);
  g.chainFounded = new Array(E.CHAIN_COUNT).fill(false);
  g.bankShares = new Array(E.CHAIN_COUNT).fill(E.SHARES_PER_CHAIN);
  g.players.forEach(function (p) { p.shares = new Array(E.CHAIN_COUNT).fill(0); p.cash = E.START_CASH; });
  g.currentPlayer = 0;
  g.phase = 'playTile';
  // 构造 fake adapter，使 ui.js 的 App.adapter.currentActorIsLocal() 等调用可用
  App.adapter = {
    game: g,
    ai: new w.AcquireAI.AI(),
    currentActorIsLocal: function () { return true; },
    action: function (type, args) {
      args = args || {};
      try {
        if (type === 'playTile') g.playTile(args.tile);
        else if (type === 'foundChain') g.foundChain(args.chain);
        else if (type === 'chooseAcquirer') g.chooseAcquirer(args.chain);
        else if (type === 'resolveHolder') g.resolveHolder({ hold: args.hold, trade: args.trade, sell: args.sell });
        else if (type === 'buyStock') g.buyStock(args.shares);
        else if (type === 'skipBuy') g.skipBuy();
        else if (type === 'declareEnd') g.declareEnd();
      } catch (e) { console.error('fake adapter action error:', e.message); }
      App.setState(g);
    },
    destroy: function () {},
    start: function () {},
    onState: function () {}
  };
  App.game = g;
  App.render();
  return g;
}

// ========== 测试 1: 建连锁弹窗 ==========
console.log('=== 测试 1: 建连锁弹窗 ===');
var g = newGame();
g.players[0].hand = ['A1']; g.playTile('A1'); g.skipBuy();
g.players[1].hand = ['I12']; g.playTile('I12'); g.skipBuy();
g.players[2].hand = ['A2']; g.playTile('A2');
g.currentPlayer = 0; g.phase = 'chooseFound'; g.pendingFound = { tileId: 'A2' };
App.render(); App.showFoundModal();
var foundBtns = w.document.querySelectorAll('#modal .chain-btn');
console.log('1.1 建连锁按钮数:', foundBtns.length, '(应7)');
foundBtns[5].onclick();
console.log('1.2 建连锁后 Claude成立:', g.chainFounded[5], '规模:', g.chainSize[5]);

// ========== 测试 2+3: 合并完整流程（含处置弹窗）==========
console.log('=== 测试 2+3: 合并选吞并方 + 处置股票弹窗 ===');
g = newGame();
g.players[0].hand = ['A1']; g.playTile('A1'); g.skipBuy();
g.players[1].hand = ['A4']; g.playTile('A4'); g.skipBuy();
g.players[2].hand = ['A2']; g.playTile('A2'); g.foundChain(0); g.skipBuy(); // Grok
g.players[0].hand = ['A5']; g.playTile('A5'); g.foundChain(1); g.skipBuy(); // GPT
// 合并前让人类持 GPT 3股（模拟买入）
g.players[0].shares[1] = 3; g.bankShares[1] -= 3;
g.currentPlayer = 0; g.players[0].hand = ['A3'];
g.playTile('A3'); // 触发合并，并列最大
console.log('2.1 phase:', g.phase, '(应 chooseAcquirer)');
App.showAcquirerModal();
var acqBtns = w.document.querySelectorAll('#modal .chain-btn');
console.log('2.2 吞并方候选数:', acqBtns.length, '(应2)');
acqBtns[0].onclick(); // 选 Grok 吞并 GPT
console.log('2.3 选后 phase:', g.phase, 'holder:', g.pendingMerge ? g.pendingMerge.currentHolder : 'N/A', '(应 resolveHolder, holder=0)');
if (g.phase === 'resolveHolder') {
  App.showHolderModal();
  var confirmBtn = w.document.getElementById('h-confirm');
  console.log('3.1 处置弹窗确认按钮存在:', !!confirmBtn, 'disabled:', confirmBtn ? confirmBtn.disabled : 'N/A');
  w.document.getElementById('h-all-sell').onclick();
  var confirmBtn2 = w.document.getElementById('h-confirm');
  console.log('3.2 全部售出后确认可用:', !confirmBtn2.disabled);
  var cashBefore = g.players[0].cash;
  confirmBtn2.onclick();
  // 奖金已在 chooseAcquirer 时发放（唯一股东 3000）；此处现金变化仅为售出 3 股 x $200 = $600
  console.log('3.3 确认后 phase:', g.phase, '现金变化:', g.players[0].cash - cashBefore, '(应+600=售出3x200，奖金已先发)');
}

// ========== 测试 4: 买股交互 ==========
console.log('=== 测试 4: 买股交互 ===');
g = newGame();
g.players[0].hand = ['A1']; g.playTile('A1'); g.skipBuy();
g.players[1].hand = ['B1']; g.playTile('B1'); g.foundChain(0); g.skipBuy(); // Grok
g.currentPlayer = 0; g.phase = 'buyStock';
App.render();
var qtyBtns = w.document.querySelectorAll('#actions .qty-btn');
console.log('4.1 买股按钮数:', qtyBtns.length, '(应>=2，含+/−)');
// 找 + 按钮（data-qty="plus"）
var plusBtn = w.document.querySelector('#actions .qty-btn[data-qty="plus"]');
console.log('4.2 +按钮存在:', !!plusBtn);
if (plusBtn) {
  plusBtn.onclick();
  var buyBtn = w.document.querySelector('#actions button.success');
  console.log('4.3 购买按钮存在:', !!buyBtn);
  var cashBefore = g.players[0].cash;
  buyBtn.onclick();
  console.log('4.4 购买后 phase:', g.phase, '持Grok:', g.players[0].shares[0], '现金变化:', g.players[0].cash - cashBefore);
}
console.log('--- 弹窗交互测试完成 ---');
