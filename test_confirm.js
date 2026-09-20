// 放置确认交互测试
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
w.eval(engineSrc); w.eval(aiSrc); w.eval(adapterSrc); w.eval(netSrc); w.eval(lobbySrc); w.eval(uiSrc);
var App = w.AcquireUI;
var E = w.AcquireEngine;

App.start(3);
var g = App.game;
// 开局放牌后先手随机；强制设为 P0（人类）以便测试交互
g.currentPlayer = 0;
g.phase = 'playTile';
App.render();
console.log('1. 初始阶段:', g.phase, '当前玩家:', g.currentPlayer);

// 找一张可打牌（若无则弃牌重抽或跳过）
var playable = g.players[0].hand.filter(function (t) { return g.isPlayable(t); });
if (playable.length === 0) {
  // 强制给 P0 一张可打牌（测试用）
  g.players[0].hand = ['I12'];
  playable = ['I12'];
}
console.log('2. 可打牌:', playable.length, '张');
var tile = playable[0];

// 选中该牌
App.selectTile(tile);
console.log('3. 选中后 selectedTile:', App.selectedTile);
var selectedHand = w.document.querySelector('#hand .hand-tile.selected');
console.log('4. 手牌高亮:', !!selectedHand);
var selectedCell = w.document.querySelector('#board .cell.selected');
console.log('5. 棋盘目标格高亮:', !!selectedCell);

// 操作区应有确认/取消按钮
var confirmBtn = w.document.querySelector('#actions button.success');
var cancelBtn = w.document.querySelector('#actions button.secondary');
console.log('6. 确认按钮存在:', !!confirmBtn, '取消按钮存在:', !!cancelBtn);

// 测试取消
cancelBtn.onclick();
console.log('7. 取消后 selectedTile:', App.selectedTile, '(应 null)');
console.log('8. 取消后棋盘无高亮:', !w.document.querySelector('#board .cell.selected'));

// 重新选中，用确认按钮放置
App.selectTile(tile);
var confirmBtn2 = w.document.querySelector('#actions button.success');
confirmBtn2.onclick();
console.log('9. 确认放置后阶段:', g.phase, '(应离开 playTile)');
console.log('10. 该牌已不在手牌:', g.players[0].hand.indexOf(tile) < 0);
console.log('11. 棋盘已放置:', !!g.board[tile]);

// 测试点击棋盘格：选中 -> 再点确认
var tile2 = g.players[0].hand.length > 0 ? g.players[0].hand.filter(function(t){return g.isPlayable(t);})[0] : null;
if (g.phase === 'playTile' && g.currentPlayer === 0 && tile2) {
  // 直接点棋盘格
  var cellEl = null;
  var cells = w.document.querySelectorAll('#board .cell.playable');
  cells.forEach(function (c) { if (c.textContent === tile2) cellEl = c; });
  if (cellEl) {
    cellEl.onclick(); // 第一次点击 -> 选中
    console.log('12. 点棋盘格选中:', App.selectedTile === tile2);
    cellEl.onclick(); // 第二次点击 -> 确认放置
    console.log('13. 再次点棋盘格确认:', !!g.board[tile2]);
  }
}
console.log('--- 放置确认测试完成 ---');
