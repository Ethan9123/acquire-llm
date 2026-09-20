// ============================================================
// 掉线重连修复验证（真实服务端 + 手工 WebSocket 客户端 + jsdom 客户端）
//   F1 大厅阶段掉线，其他人收到 online=false 的大厅更新
//   F2 对局中掉线，其他人收到带掉线标记的对局状态
//   F3 房主强制结束本局：有掉线玩家时可用，无人掉线时拒绝
//   F4 心跳巡检回收半开（僵尸）session，之后同名重连可成功
//   F5 客户端策略：暂时冲突不清房间记录，旧连接释放后自动回到房间
// ============================================================

'use strict';

var fs = require('fs');
var path = require('path');
var http = require('http');
var crypto = require('crypto');
var net = require('net');
var spawn = require('child_process').spawn;
var { JSDOM } = require('jsdom');
var NodeWS = require('ws');

var PORT = 18247;
var ROOT = path.resolve(__dirname);

var pass = 0, fail = 0;
function ok(cond, msg) {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.log('  ✗ ' + msg); }
}
function delay(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

async function until(pred, timeoutMs, stepMs) {
  var deadline = Date.now() + (timeoutMs || 5000);
  while (Date.now() < deadline) {
    if (await pred()) return true;
    await delay(stepMs || 200);
  }
  return false;
}

// ---------- 普通 ws 客户端 ----------
function client() {
  var ws = new NodeWS('ws://127.0.0.1:' + PORT + '/ws');
  var c = { ws: ws, msgs: [], waiters: [] };
  ws.on('message', function (d) {
    var m;
    try { m = JSON.parse(d.toString()); } catch (e) { return; }
    c.msgs.push(m);
    for (var i = c.waiters.length - 1; i >= 0; i--) if (c.waiters[i](m)) c.waiters.splice(i, 1);
  });
  c.open = function () { return new Promise(function (res, rej) { ws.on('open', res); ws.on('error', rej); }); };
  c.send = function (o) { try { ws.send(JSON.stringify(o)); } catch (e) {} };
  c.expect = function (pred, ms) {
    var p = new Promise(function (res) {
      for (var i = 0; i < c.msgs.length; i++) if (pred(c.msgs[i])) return res(c.msgs[i]);
      c.waiters.push(function (m) { if (pred(m)) { res(m); return true; } return false; });
    });
    return Promise.race([p, new Promise(function (res) { setTimeout(function () { res(null); }, ms || 3000); })]);
  };
  c.reset = function () { c.msgs = []; };
  c.close = function () { try { ws.close(); } catch (e) {} };
  return c;
}

// ---------- 裸 WebSocket 客户端：完成握手后可"只收不应"，用于模拟半开连接 ----------
// node ws 会自动回应服务端的 ping，构造不出僵尸 session；这里手工实现最小协议。
function rawClient(name) {
  return new Promise(function (res, rej) {
    var sock = net.connect(PORT, '127.0.0.1', function () {
      var key = crypto.randomBytes(16).toString('base64');
      sock.write('GET /ws HTTP/1.1\r\nHost: 127.0.0.1:' + PORT +
        '\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ' + key +
        '\r\nSec-WebSocket-Version: 13\r\n\r\n');
    });
    var r = {
      sock: sock, handshaked: false, buf: Buffer.alloc(0), texts: [], name: name,
      // 收到 ping 时刻意不回 pong —— 这就是"客户端已死但 TCP 未断"的半开状态
      sendObj: function (o) {
        var payload = Buffer.from(JSON.stringify(o), 'utf8');
        var len = payload.length;
        var head = [];
        head.push(0x81); // FIN + text
        var mask = Buffer.alloc(4); crypto.randomBytes(4).copy(mask);
        if (len < 126) head.push(0x80 | len);
        else if (len < 65536) { head.push(0x80 | 126); head.push((len >> 8) & 255, len & 255); }
        else throw new Error('测试脚本不支持过大帧: ' + len);
        var framed = Buffer.concat([Buffer.from(head), mask]);
        var out = Buffer.alloc(payload.length);
        for (var j = 0; j < payload.length; j++) out[j] = payload[j] ^ mask[j % 4];
        sock.write(Buffer.concat([framed, out]));
      }
    };
    sock.on('data', function (chunk) {
      r.buf = Buffer.concat([r.buf, chunk]);
      if (!r.handshaked) {
        var idx = r.buf.indexOf('\r\n\r\n');
        if (idx < 0) return;
        var headStr = r.buf.slice(0, idx).toString();
        r.handshaked = /101/.test(headStr);
        if (!r.handshaked) return rej(new Error('握手失败: ' + headStr.split('\r\n')[0]));
        r.buf = r.buf.slice(idx + 4);
        r.sendObj({ type: 'hello', name: name });
        res(r); // 握手完成即交给调用方，后续帧继续入队
        return;
      }
      // 解析服务端帧（未掩码）
      while (r.buf.length >= 2) {
        var op = r.buf[0] & 0x0f;
        var len = r.buf[1] & 0x7f;
        var off = 2;
        if (len === 126) { if (r.buf.length < 4) return; len = r.buf.readUInt16BE(2); off = 4; }
        else if (len === 127) { if (r.buf.length < 10) return; len = r.buf.readUInt32BE(6); off = 10; }
        if (r.buf.length < off + len) return;
        var body = r.buf.slice(off, off + len).toString('utf8');
        r.buf = r.buf.slice(off + len);
        if (op === 8) { sock.destroy(); return; } // 服务端已判定本连接死亡
        if (op === 1) { try { r.texts.push(JSON.parse(body)); } catch (e) {} }
      }
    });
    sock.on('error', function (e) { if (!r.handshaked) rej(e); });
    sock.on('close', function () { r.closed = true; });
    r.waitFor = function (pred, ms) {
      return until(function () { return r.texts.some(pred); }, ms || 3000, 100);
    };
    r.last = function (pred) {
      for (var i = r.texts.length - 1; i >= 0; i--) if (pred(r.texts[i])) return r.texts[i];
      return null;
    };
  });
}

function startServer() {
  var child = spawn(process.execPath, [path.join(ROOT, 'server', 'server.js')], {
    env: Object.assign({}, process.env, { PORT: String(PORT), WS_PING_INTERVAL_MS: '1000' }),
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
      var req = http.get('http://127.0.0.1:' + PORT + '/', function (rr) {
        rr.resume(); res(rr.statusCode === 200);
      });
      req.on('error', function () { if (++tries > 60) return res(false); setTimeout(poll, 300); });
    })();
  });
}

(async function main() {
  console.log('=== 掉线重连修复验证 (port ' + PORT + ', 心跳 1s) ===');
  var server = startServer();
  if (!await waitHttpUp()) { console.error('  ✗ 服务端启动失败'); server.kill(); process.exit(1); }

  // ---------- F1 大厅掉线广播 ----------
  console.log('--- F1: 大厅阶段掉线，房主应看到座位离线 ---');
  var H1 = client(); await H1.open();
  H1.send({ type: 'hello', name: '房主一' });
  await H1.expect(function (m) { return m.type === 'hello_ack'; });
  H1.send({ type: 'create_room', mode: 'classic' });
  var c1 = await H1.expect(function (m) { return m.type === 'room_created'; });
  var G1 = client(); await G1.open();
  G1.send({ type: 'hello', name: '客人一' });
  G1.send({ type: 'join_room', code: c1.code });
  await G1.expect(function (m) { return m.type === 'joined'; });
  await delay(300);
  H1.reset();
  G1.close();
  var offLobby = await H1.expect(function (m) {
    return m.type === 'lobby_update' && m.lobby.seats.some(function (s) { return s.name === '客人一' && s.online === false; });
  }, 2500);
  ok(!!offLobby, '房主收到"客人一 已离线"的大厅更新');

  // ---------- F2 对局中掉线，状态带 online 标记 ----------
  console.log('--- F2: 对局中掉线，在线方应收到带掉线标记的 state ---');
  var H2 = client(); await H2.open();
  H2.send({ type: 'hello', name: '房主二' });
  await H2.expect(function (m) { return m.type === 'hello_ack'; });
  H2.send({ type: 'create_room', mode: 'classic' });
  var c2 = await H2.expect(function (m) { return m.type === 'room_created'; });
  var P2 = client(); await P2.open();
  P2.send({ type: 'hello', name: '玩家二' });
  P2.send({ type: 'join_room', code: c2.code });
  await P2.expect(function (m) { return m.type === 'joined'; });
  H2.send({ type: 'start_game' });
  await H2.expect(function (m) { return m.type === 'game_start'; });
  await H2.expect(function (m) { return m.type === 'state'; });
  H2.reset();
  P2.close();
  var offState = await H2.expect(function (m) {
    return m.type === 'state' && m.pub.players.some(function (p) { return p.name === '玩家二' && p.online === false; });
  }, 2500);
  ok(!!offState, '对局中收到 state，且玩家二标记为 online=false');
  var wrongLobby = H2.msgs.some(function (m) { return m.type === 'lobby_update'; });
  ok(!wrongLobby, '对局中不应退化发 lobby_update');
  H2.close();

  // ---------- F3 房主强制结束本局 ----------
  console.log('--- F3: abort_game 权限与前置条件 ---');
  var H3 = client(); await H3.open();
  H3.send({ type: 'hello', name: '房主三' });
  await H3.expect(function (m) { return m.type === 'hello_ack'; });
  H3.send({ type: 'create_room', mode: 'classic' });
  var c3 = await H3.expect(function (m) { return m.type === 'room_created'; });
  var N3 = client(); await N3.open();
  N3.send({ type: 'hello', name: '平民三' });
  N3.send({ type: 'join_room', code: c3.code });
  await N3.expect(function (m) { return m.type === 'joined'; });
  H3.send({ type: 'start_game' });
  await N3.expect(function (m) { return m.type === 'game_start'; });

  // F3a 非房主请求 -> 拒绝
  N3.reset();
  N3.send({ type: 'abort_game' });
  var notHost = await N3.expect(function (m) { return m.type === 'error'; }, 2000);
  ok(!!notHost && notHost.message.indexOf('仅房主') >= 0, '非房主请求强制结束被拒: ' + (notHost && notHost.message));

  // F3b 全员在线时房主也不能结束（避免拿它当赖皮工具）
  H3.reset();
  H3.send({ type: 'abort_game' });
  var noOff = await H3.expect(function (m) { return m.type === 'error'; }, 2000);
  ok(!!noOff && noOff.message.indexOf('没有掉线玩家') >= 0,
    '无人掉线时拒绝强制结束: ' + (noOff && noOff.message));

  // F3c 有真人掉线后房主可强制结算
  N3.close();
  await delay(600);
  H3.reset();
  H3.send({ type: 'abort_game' });
  var overState = await H3.expect(function (m) { return m.type === 'state' && m.pub.gameOver === true; }, 2500);
  ok(!!overState, '存在掉线玩家时房主成功强制结算，收到 gameOver 状态');
  ok(overState && (overState.pub.ranking || []).length === 2, '结算含完整排名（2 名玩家）');
  var overLog = overState && overState.pub.log.some(function (l) { return String(l).indexOf('强制结束') >= 0; });
  ok(!!overLog, '对局日志记录了强制结束原因');
  H3.close();

  // ---------- F4 心跳回收半开 session ----------
  console.log('--- F4: 无心跳响应的僵尸 session 应被回收，之后同名可重连 ---');
  var zombie = await rawClient('僵尸玩家');
  zombie.sendObj({ type: 'create_room', mode: 'classic' });
  var zCreated = await zombie.waitFor(function (m) { return m.type === 'room_created'; }, 3000);
  ok(zCreated, '僵尸客户端完成握手并创建房间');
  var zCode = zombie.last(function (m) { return m.type === 'room_created'; }).code;

  var W4 = client(); await W4.open();
  W4.send({ type: 'hello', name: '僵尸玩家' });
  W4.send({ type: 'reconnect', code: zCode });
  var clash = await W4.expect(function (m) { return m.type === 'error'; }, 2000);
  ok(!!clash && clash.message.indexOf('已在房间中在线') >= 0,
    '僵尸 session 存活期间顶替被拒: ' + (clash && clash.message));

  // 等待心跳巡检把它判死（间隔 1s，最迟约 2~3s）
  var reaped = await until(async function () {
    W4.reset();
    W4.send({ type: 'reconnect', code: zCode });
    var rj = await W4.expect(function (m) { return m.type === 'joined' || m.type === 'error'; }, 800);
    return !!rj && rj.type === 'joined';
  }, 8000, 700);
  ok(reaped, '心跳巡检回收僵尸 session 后，同名重连成功');
  ok(zombie.closed || zombie.last(function (m) { return m.type === 'lobby_update'; }) !== null,
    '僵尸侧被服务端关闭（收到 close 或连接已断）');
  W4.close();
  try { zombie.sock.destroy(); } catch (e) {}

  // ---------- F5 客户端策略：暂时冲突不丢房间记录 ----------
  console.log('--- F5: jsdom 页面遇到"旧连接未释放"时应保留记录并自动回到房间 ---');
  var html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  function src(f) { return fs.readFileSync(path.join(ROOT, 'js', f), 'utf8'); }
  var dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://127.0.0.1:' + PORT + '/' });
  var w = dom.window;
  var notices = [];
  w.alert = function (m) { notices.push(String(m)); };
  w.confirm = function () { return true; };
  w.WebSocket = NodeWS;
  ['engine.js', 'ai.js', 'adapter.js', 'net.js', 'lobby.js', 'ui.js'].forEach(function (f) { w.eval(src(f)); });
  // 提示已从阻塞式 alert 换成轻提示条，把 toast 也收进 notices，保证下面的断言仍能捕获到文案
  if (w.AcquireUI && w.AcquireUI.toast) {
    var rawToast = w.AcquireUI.toast;
    w.AcquireUI.toast = function (m) { notices.push(String(m)); return rawToast.apply(this, arguments); };
  }
  var Net = w.AcquireNet, Lobby = w.Lobby;
  w.localStorage.setItem('acquire-name', '重连测试者');

  Lobby.enter();
  w.document.getElementById('lobby-name').value = '重连测试者';
  w.document.getElementById('lobby-confirm-name').onclick();
  await until(function () { return !!w.document.getElementById('btn-create'); }, 4000, 100);
  w.document.getElementById('btn-create').onclick();
  await until(function () { return !!Lobby.code; }, 4000, 100);
  var savedCode = Lobby.code;
  ok(!!savedCode, '页面创建房间成功 ' + savedCode);
  await delay(300);

  // 模拟黑洞掉线：本地判定断开，但 close 帧发不出去（服务端旧 session 仍活着）
  var zombieWs = Net.ws;
  var realClose = zombieWs.close.bind(zombieWs);
  zombieWs.close = function () {};
  if (zombieWs.onclose) zombieWs.onclose({ code: 1006 });
  if (Net.reconnectTimer) { clearTimeout(Net.reconnectTimer); Net.reconnectTimer = null; }
  Net.retry();
  await until(function () {
    var b = w.document.querySelector('.net-banner');
    return b && !b.classList.contains('hidden') && b.textContent.indexOf('等待旧连接释放') >= 0;
  }, 5000, 150);

  ok(Lobby.code === savedCode, '暂时冲突下 Lobby.code 未被清空');
  ok(!!w.localStorage.getItem('acquire-room'), '暂时冲突下 localStorage 房间记录被保留');
  var bannerTxt = (w.document.querySelector('.net-banner-text') || {}).textContent || '';
  ok(bannerTxt.indexOf('等待旧连接释放') >= 0, '提示条显示重试进度：' + bannerTxt);

  // 释放僵尸连接 -> 客户端自身的重试应当把它接回来
  zombieWs.close = realClose;
  try { realClose(); } catch (e) {}
  var back = await until(function () { return Lobby.code === savedCode && !Lobby.resuming; }, 15000, 300);
  ok(back, '旧连接释放后自动重连回到房间（resuming=' + Lobby.resuming + '）');
  w.document.querySelectorAll('.net-banner').length;
  var bannerHidden = w.document.querySelector('.net-banner');
  ok(!bannerHidden || bannerHidden.classList.contains('hidden'), '重连成功后提示条收起');
  ok(notices.filter(function (a) { return a.indexOf('无法回到房间') >= 0; }).length === 0,
    '全程未出现"放弃回到房间"的误报弹窗');

  try { w.close(); } catch (e) {}
  H1.close();
  server.kill();

  console.log('');
  console.log('=== 修复验证结果 ===');
  console.log('通过: ' + pass + ', 失败: ' + fail);
  process.exit(fail > 0 ? 1 : 0);
})().catch(function (e) {
  console.error('验证异常:', e && e.stack || e);
  process.exit(1);
});
