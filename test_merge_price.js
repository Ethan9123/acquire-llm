// 临时验证：并购后股价展示 + 换股输入按吞并方（并购后公司）股数
// S1: 中立牌群并入 -> projectedFinalSize 与实际吞并后规模一致，日志带并购后股价
// S2: 3 家连锁合并（多被吞并方）
// S3: 处置弹窗显示并购后股价，换股按吞并方股数交互
var fs = require('fs');
var path = require('path');
var { JSDOM } = require('jsdom');

var html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
var srcs = ['engine', 'ai', 'adapter', 'net', 'lobby', 'ui'].map(function (n) {
  return fs.readFileSync(path.join(__dirname, 'js/' + n + '.js'), 'utf8');
});
var dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true });
var w = dom.window;
w.alert = function (m) { console.log('[alert]', m); };
w.setTimeout = function () { return 0; };
w.clearTimeout = function () {};
w.WebSocket = function () {};
srcs.forEach(function (s) { w.eval(s); });
var App = w.AcquireUI;
var E = w.AcquireEngine;
var CHAINS = E.CHAINS;
require('./test_chains_legacy.js')(E); // 钉住旧连锁顺序：数值断言与每日排行榜顺序解耦

var fails = 0;
function check(cond, msg) {
  console.log((cond ? 'PASS' : 'FAIL') + ' - ' + msg);
  if (!cond) fails++;
}

function newGame() {
  var g = new E.Game(['P0', 'P1', 'P2'], { mode: 'classic' });
  g.board = {};
  g.chainSize = new Array(E.CHAIN_COUNT).fill(0);
  g.chainFounded = new Array(E.CHAIN_COUNT).fill(false);
  g.bankShares = new Array(E.CHAIN_COUNT).fill(E.SHARES_PER_CHAIN);
  g.players.forEach(function (p) { p.shares = new Array(E.CHAIN_COUNT).fill(0); p.cash = E.START_CASH; });
  g.currentPlayer = 0;
  g.phase = 'playTile';
  return g;
}

// 直接摆连锁（绕开手牌/阶段检查）；连锁牌之间互不相邻、不与中立牌相邻，保持真实对局可达局面
function put(g, tiles, chainIdx) {
  tiles.forEach(function (t) {
    if (chainIdx == null) g.board[t] = { chain: -1, neutral: true };
    else { g.board[t] = { chain: chainIdx, neutral: false }; g.chainSize[chainIdx]++; }
  });
  if (chainIdx != null) g.chainFounded[chainIdx] = true;
}

// ========== S1：中立牌群 + 合并 ==========
// Grok: A1,A2  GPT: A4,A5  中立: B3,C3（仅经触发牌 A3 相连）
// P0 打 A3 -> Grok 吞 GPT，A3+B3+C3 一并并入 -> 最终 2+2+1+2=7，低档 $600
(function () {
  var g = newGame();
  put(g, ['A1', 'A2'], 0);
  put(g, ['A4', 'A5'], 1);
  put(g, ['B3', 'C3'], null);
  g.players[0].shares[1] = 2; g.bankShares[1] -= 2;
  g.players[0].hand = ['A3'];
  g.playTile('A3');
  check(g.phase === 'chooseAcquirer', 'S1 并列最大 -> chooseAcquirer，实际 ' + g.phase);
  g.chooseAcquirer(0);
  check(g.pendingMerge.projectedFinalSize === 7, 'S1 projectedFinalSize=7（2+2+触发牌+2中立），实际 ' + g.pendingMerge.projectedFinalSize);
  var announce = g.log.filter(function (l) { return l.indexOf('并购后规模') >= 0; })[0];
  check(/并购后规模 7、股价 \$600/.test(announce), 'S1 公告日志含并购后股价: ' + announce);
  g.resolveHolder({ hold: 0, trade: 2, sell: 0 });
  check(g.phase === 'buyStock', 'S1 处置后进入买股');
  check(g.chainSize[0] === 7, 'S1 实际吞并后 Grok=7，实际 ' + g.chainSize[0]);
  var done = g.log.filter(function (l) { return l.indexOf('吞并完成') >= 0; })[0];
  check(/规模增至 7，股价 \$600/.test(done), 'S1 完成日志含股价: ' + done);
})();

// ========== S2：3 家连锁合并（多被吞并方，无人持股） ==========
// Grok: A1,A2  GPT: A4,A5  Kimi: B3,C3；P0 打 A3（邻 A2/A4/B3）
// 选 Grok 吞 GPT、Kimi -> 最终 2+2+2+1=7
(function () {
  var g = newGame();
  put(g, ['A1', 'A2'], 0);
  put(g, ['A4', 'A5'], 1);
  put(g, ['B3', 'C3'], 2);
  g.players[0].hand = ['A3'];
  g.playTile('A3');
  check(g.phase === 'chooseAcquirer', 'S2 三家并列 -> chooseAcquirer，实际 ' + g.phase);
  g.chooseAcquirer(0);
  check(g.phase === 'buyStock', 'S2 无人持股自动收尾 -> buyStock，实际 ' + g.phase);
  var announce2 = g.log.filter(function (l) { return l.indexOf('并购后规模') >= 0; })[0];
  check(announce2 && /并购后规模 7、股价 \$600/.test(announce2), 'S2 公告日志含并购后规模与股价: ' + announce2);
  check(g.chainSize[0] === 7 && g.chainSize[1] === 0 && g.chainSize[2] === 0,
    'S2 Grok=7 GPT=0 Kimi=0，实际 ' + g.chainSize[0] + '/' + g.chainSize[1] + '/' + g.chainSize[2]);
})();

// ========== S3：处置弹窗（并购后股价 + 吞并方股数交互） ==========
// Grok: A1,A2(低档)  GPT: A4,A5；P0 打 A3 选 Grok 吞 GPT；P0 持 3 股 GPT
// 并购后规模 5 -> 低档 $500
(function () {
  var g = newGame();
  put(g, ['A1', 'A2'], 0);
  put(g, ['A4', 'A5'], 1);
  g.players[0].shares[1] = 3; g.bankShares[1] -= 3;
  var actions = [];
  App.adapter = {
    game: g,
    currentActorIsLocal: function () { return true; },
    action: function (type, args) {
      args = args || {};
      if (type === 'chooseAcquirer') g.chooseAcquirer(args.chain);
      else if (type === 'resolveHolder') { actions.push(args); g.resolveHolder(args); }
    }
  };
  App.game = g;
  g.players[0].hand = ['A3'];
  g.playTile('A3');
  App.adapter.action('chooseAcquirer', { chain: 0 });
  check(g.phase === 'resolveHolder', 'S3 进入处置阶段，实际 ' + g.phase);

  App.showHolderModal();
  var doc = w.document;
  var modalText = doc.getElementById('modal').textContent;
  check(modalText.indexOf('并购后股价 $500') >= 0, 'S3 弹窗显示并购后股价 $500（规模5低档）');
  check(modalText.indexOf('填写想换得的') >= 0, 'S3 换股行提示按吞并方股数填写');

  var plusAcq = doc.querySelector('[data-key="acq"][data-act="plus"]');
  plusAcq.onclick(); // 换得 1 股（耗 2 股 GPT）
  plusAcq.onclick(); // 再 +1 需 2 股，只剩 1 股 -> 应被拒
  var vals = doc.querySelectorAll('.disp-row .val');
  check(vals[1].textContent === '1', 'S3 换股两次 + 后仍为 1 股（总数 3 股限制），实际 ' + vals[1].textContent);
  var plusSell = doc.querySelector('[data-key="sell"][data-act="plus"]');
  plusSell.onclick(); // 剩余 1 股售出
  var cashBefore = g.players[0].cash;
  doc.getElementById('h-confirm').onclick();
  check(actions.length === 1 && actions[0].trade === 2 && actions[0].hold === 0 && actions[0].sell === 1,
    'S3 确认提交 trade=2/hold=0/sell=1（按吞并方 1 股换算），实际 ' + JSON.stringify(actions[0] || null));
  check(g.players[0].shares[0] === 1, 'S3 换得 Grok 1 股，实际 ' + g.players[0].shares[0]);
  check(g.players[0].cash === cashBefore + 200, 'S3 售出 1 股 GPT 得 $200');
  check(g.chainSize[0] === 5, 'S3 吞并后 Grok=5，实际 ' + g.chainSize[0]);
})();

console.log(fails === 0 ? '=== 全部通过 ===' : '=== 失败 ' + fails + ' 项 ===');
process.exit(fails === 0 ? 0 : 1);
