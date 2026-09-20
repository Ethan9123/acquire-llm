// ============================================================
// 断线重连端到端测试：拉起真实 server.js，用 ws 客户端走完整协议
// 覆盖：掉线标记、新连接 hello+reconnect 恢复手牌、
//       在线同名顶替拒绝、无效房间号、大厅阶段重连
// 需要 MySQL 可用（与 npm start 相同依赖）
// ============================================================

'use strict';

var path = require('path');
var http = require('http');
var spawn = require('child_process').spawn;
var WS = require('ws').WebSocket || require('ws');

var PORT = 18234;
var ROOT = path.resolve(__dirname);

var pass = 0, fail = 0;
function ok(cond, msg) {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.log('  ✗ ' + msg); }
}
function delay(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

// ---------- ws 客户端封装 ----------
function client() {
  var ws = new WS('ws://127.0.0.1:' + PORT + '/ws');
  var c = { ws: ws, msgs: [], waiters: [] };
  ws.on('message', function (d) {
    var m;
    try { m = JSON.parse(d.toString()); } catch (e) { return; }
    c.msgs.push(m);
    for (var i = c.waiters.length - 1; i >= 0; i--) {
      if (c.waiters[i](m)) c.waiters.splice(i, 1);
    }
  });
  c.open = function () {
    return new Promise(function (res, rej) {
      ws.on('open', res);
      ws.on('error', rej);
    });
  };
  c.send = function (o) { try { ws.send(JSON.stringify(o)); } catch (e) {} };
  c.expect = function (pred, ms) {
    var p = new Promise(function (res) {
      for (var i = 0; i < c.msgs.length; i++) if (pred(c.msgs[i])) return res(c.msgs[i]);
      c.waiters.push(function (m) { if (pred(m)) { res(m); return true; } return false; });
    });
    var timeout = delay(ms || 5000).then(function () { return null; });
    return Promise.race([p, timeout]);
  };
  c.close = function () { try { ws.close(); } catch (e) {} };
  return c;
}

// ---------- 启动/停止服务端 ----------
function startServer() {
  var child = spawn(process.execPath, [path.join(ROOT, 'server', 'server.js')], {
    env: Object.assign({}, process.env, { PORT: String(PORT) }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', function () {});
  child.stderr.on('data', function (d) { process.stderr.write(d); });
  return child;
}

function waitHttpUp() {
  var tries = 0;
  return new Promise(function (res) {
    (function poll() {
      var req = http.get('http://127.0.0.1:' + PORT + '/', function (r) {
        r.resume();
        res(r.statusCode === 200);
      });
      req.on('error', function () {
        if (++tries > 50) return res(false);
        setTimeout(poll, 300);
      });
    })();
  });
}

(async function main() {
  console.log('=== 断线重连 E2E: 启动服务端 (port ' + PORT + ') ===');
  var server = startServer();
  var up = await waitHttpUp();
  if (!up) {
    console.error('  ✗ 服务端启动失败（检查 MySQL / 端口占用）');
    server.kill();
    process.exit(1);
  }
  ok(true, '服务端启动成功');

  try {
    // ---------- 场景 1：对局中掉线重连 ----------
    console.log('=== 场景 1: 对局中掉线，新连接 hello+reconnect 恢复 ===');
    var A = client();
    await A.open();
    A.send({ type: 'hello', name: '主机甲' });
    await A.expect(function (m) { return m.type === 'hello_ack'; });
    A.send({ type: 'create_room', mode: 'classic' });
    var created = await A.expect(function (m) { return m.type === 'room_created'; });
    var code = created.code;
    ok(!!code, '房主创建房间 ' + code);

    var B = client();
    await B.open();
    B.send({ type: 'hello', name: '玩家乙' });
    B.send({ type: 'join_room', code: code });
    var bj = await B.expect(function (m) { return m.type === 'joined'; });
    ok(bj && bj.seat === 1, '玩家乙入座 seat=1');

    A.send({ type: 'start_game' });
    var bs = await B.expect(function (m) { return m.type === 'game_start'; });
    ok(bs && bs.yourSeat === 1, '玩家乙收到 game_start');
    var st1 = await B.expect(function (m) { return m.type === 'state'; });
    ok(st1 && st1.priv && st1.priv.hand && st1.priv.hand.length === 6, '初始手牌 6 张');

    // 模拟掉线：直接关闭 socket
    B.close();
    await delay(800); // 等服务端 close 事件把座位标记离线

    // 新连接：hello + reconnect（与前端 lobby.js 断线自动重连一致）
    var B2 = client();
    await B2.open();
    B2.send({ type: 'hello', name: '玩家乙' });
    B2.send({ type: 'reconnect', code: code, name: '玩家乙' });
    var rj = await B2.expect(function (m) { return m.type === 'joined'; });
    ok(rj && rj.reconnect === true && rj.seat === 1, '重连 joined(seat=1, reconnect=true)');
    var gs2 = await B2.expect(function (m) { return m.type === 'game_start'; });
    ok(gs2 && gs2.yourSeat === 1, '重连后补发 game_start');
    var st2 = await B2.expect(function (m) { return m.type === 'state'; });
    ok(st2 && st2.priv && st2.priv.hand && st2.priv.hand.length === 6, '重连后手牌恢复 6 张');
    ok(st2 && st2.pub && st2.pub.players.length === 2, '状态含 2 名玩家');

    // 新会话操作路由有效：发一个必然非法的操作，应收到针对本会话的 error
    // （服务端先校验轮次再校验操作类型，两种错误都证明路由到了新会话的座位）
    B2.send({ type: 'action', action: { type: 'unknown_action' } });
    var ae = await B2.expect(function (m) { return m.type === 'error'; });
    ok(ae && (ae.message.indexOf('未轮到') >= 0 || ae.message.indexOf('未知操作') >= 0),
      '重连会话可正常收发操作: ' + (ae && ae.message));

    // ---------- 场景 2：在线同名顶替被拒 ----------
    console.log('=== 场景 2: 在线同名玩家顶替被拒 ===');
    var C = client();
    await C.open();
    C.send({ type: 'hello', name: '玩家乙' });
    C.send({ type: 'reconnect', code: code, name: '玩家乙' });
    var ce = await C.expect(function (m) { return m.type === 'error'; });
    ok(ce && ce.message.indexOf('已在房间中在线') >= 0, '顶替在线玩家被拒绝: ' + (ce && ce.message));
    C.close();

    // ---------- 场景 3：无效房间号 ----------
    console.log('=== 场景 3: 无效房间号 ===');
    var D = client();
    await D.open();
    D.send({ type: 'hello', name: '路人' });
    D.send({ type: 'reconnect', code: 'ZZZZ', name: '路人' });
    var de = await D.expect(function (m) { return m.type === 'error'; });
    ok(de && de.message === '房间不存在', '无效房间号返回错误');
    D.close();

    // ---------- 场景 4：大厅阶段（未开始）掉线重连 ----------
    console.log('=== 场景 4: 大厅阶段掉线重连 ===');
    var H = client();
    await H.open();
    H.send({ type: 'hello', name: '房主丙' });
    H.send({ type: 'create_room', mode: 'classic' });
    var created2 = await H.expect(function (m) { return m.type === 'room_created'; });
    var code2 = created2.code;

    var G = client();
    await G.open();
    G.send({ type: 'hello', name: '玩家丁' });
    G.send({ type: 'join_room', code: code2 });
    await G.expect(function (m) { return m.type === 'joined'; });

    G.close();
    await delay(800);

    var G2 = client();
    await G2.open();
    G2.send({ type: 'hello', name: '玩家丁' });
    G2.send({ type: 'reconnect', code: code2, name: '玩家丁' });
    var rj2 = await G2.expect(function (m) { return m.type === 'joined'; });
    ok(rj2 && rj2.reconnect === true, '大厅阶段重连成功');
    var lu = await G2.expect(function (m) { return m.type === 'lobby_update'; });
    var self = lu && lu.lobby && lu.lobby.seats.filter(function (s) { return s.name === '玩家丁'; })[0];
    ok(self && self.online === true && self.isYou === true, '重连后大厅视图标记在线且是自己');
    // 房主侧也能看到玩家丁重新在线
    var luH = await H.expect(function (m) {
      return m.type === 'lobby_update' && m.lobby.seats.some(function (s) { return s.name === '玩家丁' && s.online; });
    });
    ok(!!luH, '房主看到玩家丁重新在线');

    A.close(); B2.close(); H.close(); G2.close();
  } catch (err) {
    fail++;
    console.error('  ✗ 测试异常:', err && err.stack || err);
  } finally {
    server.kill();
  }

  console.log('');
  console.log('=== 重连 E2E 测试结果 ===');
  console.log('通过: ' + pass + ', 失败: ' + fail);
  process.exit(fail > 0 ? 1 : 0);
})();
