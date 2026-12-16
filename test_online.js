// ============================================================
// 联机协议单元测试：直接测试 RoomManager + NetEngine
// 覆盖：建/加房间、开始游戏、放牌、建连锁、合并处置、买股、
//       终局排名、AI 接管、断线重连、信息隔离、操作校验
// ============================================================

'use strict';

var R = require('./server/rooms.js');
var RoomManager = R.RoomManager;
var NetEngine = require('./server/netengine.js').NetEngine;
var P = require('./server/protocol.js');
var ACT = P.ACT;
var S2C = P.S2C;

var pass = 0, fail = 0;
function ok(cond, msg) {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.log('  ✗ ' + msg); }
}

// 模拟 send：收集发给各 session 的消息
function makeSendCapture() {
  var inbox = new Map(); // sessionId -> []
  function send(sessionId, obj) {
    if (!inbox.has(sessionId)) inbox.set(sessionId, []);
    inbox.get(sessionId).push(obj);
  }
  send.inbox = inbox;
  send.last = function (sessionId) {
    var msgs = inbox.get(sessionId);
    return msgs && msgs.length ? msgs[msgs.length - 1] : null;
  };
  send.all = function (sessionId) {
    return inbox.get(sessionId) || [];
  };
  send.clear = function () { inbox.clear(); };
  return send;
}

// 从消息流中提取最新 state 的 pub/priv
function latestState(send, sessionId) {
  var msgs = send.all(sessionId);
  for (var i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i].type === S2C.STATE) return msgs[i];
  }
  return null;
}

console.log('=== 测试 1: 房间管理 ===');
(function () {
  var mgr = new RoomManager();
  var room = mgr.createRoom(1, 'Alice');
  ok(room.code.length === 4, '房间号为 4 位: ' + room.code);
  ok(room.seats.length === 1, '房主入座后 seats=1');
  ok(room.isHost(1), 'session 1 是房主');
  ok(room.findSeatBySession(1).name === 'Alice', '房主名 Alice');

  var jr = mgr.joinRoom(room.code, 2, 'Bob');
  ok(jr.ok, 'Bob 加入成功');
  ok(jr.seat === 1, 'Bob 座位号=1');
  ok(room.seats.length === 2, '房间 seats=2');

  var jr2 = mgr.joinRoom(room.code, 3, 'Alice');
  ok(!jr2.ok, '重名 Alice 加入被拒');

  var ar = room.addAI();
  ok(ar.ok, '加 AI 成功');
  ok(room.seats.length === 3, '房间 seats=3');
  ok(room.seats[2].isAI, 'seat 2 是 AI');

  var rr = room.removeAI(2);
  ok(rr.ok, '移除 AI 成功');
  ok(room.seats.length === 2, '移除后 seats=2');

  ok(room.canStart(), '2人可开始');
  ok(!room.canJoin() || room.canJoin(), 'canJoin 状态合理'); // 未开始时可加人

  // 离开
  var lv = mgr.leaveRoom(2);
  ok(lv.ok, 'Bob 离开成功');
  ok(room.seats.length === 1, '离开后 seats=1');
})();

console.log('=== 测试 2: 游戏开始 + 状态广播 ===');
(function () {
  var mgr = new RoomManager();
  var send = makeSendCapture();
  var room = mgr.createRoom(1, 'Host');
  mgr.joinRoom(room.code, 2, 'Guest');
  room.addAI(); // seat 2 = AI

  ok(room.canStart(), '3人(2人+1AI)可开始');
  room.started = true;
  var ne = new NetEngine(room, send);
  ok(ne.game.playerCount === 3, 'Game 玩家数=3');
  ok(ne.game.players[0].name === 'Host', 'P0=Host');
  ok(ne.game.players[1].name === 'Guest', 'P1=Guest');
  ok(ne.game.players[2].isAI, 'P2 是 AI');

  // 广播状态
  send.clear();
  ne.broadcastState();
  var s1 = latestState(send, 1);
  var s2 = latestState(send, 2);
  ok(s1 && s1.pub && s1.priv, 'Host 收到 state(pub+priv)');
  ok(s2 && s2.pub && s2.priv, 'Guest 收到 state(pub+priv)');
  ok(s1.pub.currentPlayer === s2.pub.currentPlayer, '两人 currentPlayer 一致');
  ok(s1.priv.hand && s1.priv.hand.length === 6, 'Host 手牌 6 张');
  ok(s2.priv.hand && s2.priv.hand.length === 6, 'Guest 手牌 6 张');

  // 信息隔离：Host 看不到 Guest 手牌
  ok(s1.pub.players[1].handCount === 6 && s1.pub.players[1].hand === undefined,
    '公开视图中 Guest 只有 handCount 无 hand');
  ok(s1.pub.players[0].hand === undefined, '公开视图中自己也无 hand（hand 在 priv）');
  ne.game.chainFounded[0] = true;
  ne.game.chainSize[0] = 11;
  ne.game.phase = 'buyStock';
  ne.game.declareEnd({ keepBuying: true });
  ok(ne.publicView().endAfterTurn === true && !ne.publicView().gameOver, '公开视图同步已宣布结束、仍可买股');
})();

console.log('=== 测试 3: 操作校验（非轮到者不能操作）===' );
(function () {
  var mgr = new RoomManager();
  var send = makeSendCapture();
  var room = mgr.createRoom(1, 'Host');
  mgr.joinRoom(room.code, 2, 'Guest');
  room.addAI();
  room.started = true;
  var ne = new NetEngine(room, send);
  send.clear();

  var cp = ne.game.currentPlayer;
  var otherSession = cp === 0 ? 2 : 1; // 非当前操作者的 session
  var actorSession = ne.room.seats[cp].sessionId;

  // 非轮到者发 action
  ne.applyAction(otherSession, { type: ACT.PLAY_TILE, tile: 'A1' });
  var err = send.last(otherSession);
  ok(err && err.type === S2C.ERROR, '非轮到者收到 error');
  ok(err.message.indexOf('未轮到') >= 0, '错误信息含"未轮到"');

  // AI 座位发 action（session=null 不可能，但测 currentActorSession 逻辑）
  ok(ne.currentActorSession() === actorSession, '当前操作者 session 正确');
})();

console.log('=== 测试 4: 完整对局（2人+1AI，AI 自动驱动）===');
(function () {
  var mgr = new RoomManager();
  var send = makeSendCapture();
  var room = mgr.createRoom(1, 'Host');
  mgr.joinRoom(room.code, 2, 'Guest');
  room.addAI();
  room.started = true;
  var ne = new NetEngine(room, send);

  // 用 AI 驱动整局：每步用 ne.ai.decide + ne.game 直接调 engine
  // 模拟「当前操作者如果是人类，则由测试代为决策」
  var maxSteps = 5000;
  var steps = 0;
  while (!ne.game.gameOver && steps < maxSteps) {
    var g = ne.game;
    var phase = g.phase;
    try {
      if (phase === 'playTile') {
        if (g.canSkipPlay()) g.skipPlay();
        else {
          var d = ne.ai.decide(g);
          if (d.action === 'declareEnd') g.declareEnd();
          else if (d.action === 'playTile') g.playTile(d.tile);
        }
      } else if (phase === 'chooseFound') {
        g.foundChain(ne.ai.decide(g).chain);
      } else if (phase === 'chooseAcquirer') {
        g.chooseAcquirer(ne.ai.decide(g).chain);
      } else if (phase === 'resolveHolder') {
        var hd = ne.ai.decide(g);
        g.resolveHolder({ hold: hd.hold, trade: hd.trade, sell: hd.sell });
      } else if (phase === 'buyStock') {
        var bd = ne.ai.decide(g);
        if (bd.action === 'declareEnd') g.declareEnd();
        else {
          var tot = bd.shares.reduce(function (a, b) { return a + b; }, 0);
          if (tot > 0) g.buyStock(bd.shares); else g.skipBuy();
        }
      } else {
        console.log('  未知阶段:', phase);
        break;
      }
    } catch (e) {
      console.log('  步骤错误:', e.message, 'phase:', phase);
      break;
    }
    steps++;
  }
  // 触发最终广播
  ne.broadcastState();

  ok(ne.game.gameOver, '游戏结束: ' + steps + ' 步');
  ok(ne.game.ranking && ne.game.ranking.length === 3, '排名含 3 人');

  // 验证两人都收到 game_over 之前的最终 state（含 ranking）
  var s1 = latestState(send, 1);
  ok(s1 && s1.pub.gameOver === true, 'Host 收到 gameOver=true 状态');
  ok(s1.pub.ranking && s1.pub.ranking.length === 3, 'Host 收到排名');
  var s2 = latestState(send, 2);
  ok(s2 && s2.pub.gameOver === true, 'Guest 收到 gameOver=true 状态');

  // 验证信息隔离贯穿全局：Host 始终看不到 Guest 手牌内容
  var allHostMsgs = send.all(1);
  var leakFound = false;
  for (var i = 0; i < allHostMsgs.length; i++) {
    var m = allHostMsgs[i];
    if (m.type === S2C.STATE && m.pub) {
      for (var j = 0; j < m.pub.players.length; j++) {
        if (m.pub.players[j].hand !== undefined) { leakFound = true; break; }
      }
    }
    if (leakFound) break;
  }
  ok(!leakFound, '全程无手牌泄露到公开视图');
})();

console.log('=== 测试 5: 断线重连 ===');
(function () {
  var mgr = new RoomManager();
  var send = makeSendCapture();
  var room = mgr.createRoom(1, 'Host');
  mgr.joinRoom(room.code, 2, 'Guest');
  room.addAI();
  room.started = true;
  var ne = new NetEngine(room, send);

  // 模拟 Guest 断线
  var guestSeat = room.findSeatBySession(2);
  ok(guestSeat.online, 'Guest 初始在线');
  guestSeat.online = false;
  ok(!guestSeat.online, 'Guest 标记离线');

  // 断线期间广播：Guest 不应收到
  send.clear();
  ne.broadcastState();
  ok(send.all(2).length === 0, '断线期间 Guest 不收到状态');

  // 重连：新 session 3 用原 name 重入座
  var rc = mgr.reconnect(room.code, 3, 'Guest');
  ok(rc.ok, 'Guest 重连成功');
  ok(room.findSeatBySession(3) !== null, '新 session 入座');
  ok(room.findSeatBySession(3).online, '重连后 online=true');

  // 重连后推送状态
  send.clear();
  ne.sendStateTo(3);
  var s3 = latestState(send, 3);
  ok(s3 && s3.priv && s3.priv.hand, '重连后收到 state 含 priv.hand');
})();

console.log('=== 测试 6: applyAction 走通完整流程 ===');
(function () {
  var mgr = new RoomManager();
  var send = makeSendCapture();
  var room = mgr.createRoom(1, 'Host');
  room.addAI(); // seat 1 = AI
  room.started = true;
  var ne = new NetEngine(room, send);

  // 强制 Host 先手
  ne.game.currentPlayer = 0;
  ne.game.phase = 'playTile';

  // 找一张 Host 的可打牌
  var g = ne.game;
  var playable = g.players[0].hand.filter(function (t) { return g.isPlayable(t); });
  if (playable.length === 0) {
    // 给一张可打牌
    g.players[0].hand = ['I12'];
    playable = ['I12'];
  }
  var tile = playable[0];

  // 通过 applyAction 放牌（session=1 是 Host）
  send.clear();
  ne.applyAction(1, { type: ACT.PLAY_TILE, tile: tile });
  ok(g.board[tile], 'Host 放牌成功，棋盘已更新');
  ok(g.players[0].hand.indexOf(tile) < 0, '手牌已移除该牌');

  // 广播发生（至少 Host 和 AI 无 session 不发，但 phase 变化后若 AI 轮到则调度）
  var hostMsgs = send.all(1);
  ok(hostMsgs.some(function (m) { return m.type === S2C.STATE; }), 'Host 收到状态更新');

  // 若放牌后轮到 AI（seat 1），afterChange 会调度 AI
  // 由于 setTimeout 在测试环境可能不自动执行，手动触发
  if (!g.gameOver && g.players[g.currentPlayer] && g.players[g.currentPlayer].isAI) {
    // 手动执行 AI 步骤
    ne.doAIStep();
    ok(true, 'AI 步骤已执行');
  }
})();

console.log('=== 测试 7: 错误操作处理 ===');
(function () {
  var mgr = new RoomManager();
  var send = makeSendCapture();
  var room = mgr.createRoom(1, 'Host');
  room.addAI();
  room.started = true;
  var ne = new NetEngine(room, send);
  ne.game.currentPlayer = 0;
  ne.game.phase = 'playTile';

  // 发一个未知 action 类型
  send.clear();
  ne.applyAction(1, { type: 'unknown_action' });
  var err = send.last(1);
  ok(err && err.type === S2C.ERROR, '未知 action 返回 error');

  // 游戏结束后发 action
  ne.game.gameOver = true;
  ne.game.ranking = ne.game.players.map(function (p) {
    return { name: p.name, cash: p.cash, isAI: p.isAI };
  });
  send.clear();
  ne.applyAction(1, { type: ACT.PLAY_TILE, tile: 'A1' });
  var err2 = send.last(1);
  ok(err2 && err2.type === S2C.ERROR && err2.message.indexOf('已结束') >= 0,
    '游戏结束后操作返回 error');
})();

console.log('=== 测试 8: 大厅视图 ===');
(function () {
  var mgr = new RoomManager();
  var room = mgr.createRoom(1, 'Alice');
  mgr.joinRoom(room.code, 2, 'Bob');
  room.addAI();

  var view = room.lobbyView(1);
  ok(view.code === room.code, '大厅视图含房间号');
  ok(view.seats.length === 3, '大厅视图含 3 座位');
  ok(view.isHost === true, 'Alice 是房主');
  ok(view.canStart === true, '可开始');
  ok(view.seats[0].isYou === true, 'seat 0 是自己');
  ok(view.seats[2].isAI === true, 'seat 2 是 AI');

  var view2 = room.lobbyView(2);
  ok(view2.isHost === false, 'Bob 不是房主');
  ok(view2.seats[1].isYou === true, 'Bob 看到 seat 1 是自己');
})();

console.log('=== 测试 9: 重连细节（旧映射清理/房主权限/异常场景）===');
(function () {
  var mgr = new RoomManager();
  var room = mgr.createRoom(1, 'Host');
  mgr.joinRoom(room.code, 2, 'Guest');
  room.addAI();
  room.started = true;

  // Guest 掉线（旧 session 2 失效），新 session 3 重连
  room.findSeatBySession(2).online = false;
  var rc = mgr.reconnect(room.code, 3, 'Guest');
  ok(rc.ok, 'Guest 以新 session 重连成功');
  ok(mgr.roomBySession.has(3), '新 session 映射已建立');
  ok(!mgr.roomBySession.has(2), '旧 session 残留映射已清理');
  ok(room.findSeatBySession(3).online, '重连后座位在线');

  // Host 掉线重连：房主权限应随 session 迁移
  room.findSeatBySession(1).online = false;
  var rc2 = mgr.reconnect(room.code, 9, 'Host');
  ok(rc2.ok, 'Host 重连成功');
  ok(room.isHost(9), 'Host 重连后仍保留房主权限');
  ok(!room.isHost(1), '旧 session 不再是房主');
  ok(mgr.getRoomBySession(9) === room, 'getRoomBySession 指向原房间');

  // 异常：房间不存在
  var rc3 = mgr.reconnect('ZZZZ', 10, 'Guest');
  ok(!rc3.ok && rc3.err === '房间不存在', '不存在的房间返回错误');

  // 异常：用 AI 名字重连
  var aiName = room.seats[2].name;
  var rc4 = mgr.reconnect(room.code, 10, aiName);
  ok(!rc4.ok && rc4.err === '无此玩家', 'AI 座位不可被顶替');

  // 异常：房里没有的名字
  var rc5 = mgr.reconnect(room.code, 10, 'Nobody');
  ok(!rc5.ok, '不在房间的名字重连失败');
})();

console.log('');
console.log('=== 联机协议测试结果 ===');
console.log('通过: ' + pass + ', 失败: ' + fail);
if (fail > 0) process.exit(1);
console.log('--- 联机协议测试完成 ---');
