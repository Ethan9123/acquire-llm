// ============================================================
// 并购 Acquire 联机服务端
// Node http 静态托管前端 + ws WebSocket 升级 + 消息路由
// ============================================================

'use strict';

var http = require('http');
var fs = require('fs');
var path = require('path');
var WebSocket = require('ws').WebSocketServer;

var P = require('./protocol.js');
var C2S = P.C2S;
var S2C = P.S2C;
var R = require('./rooms.js');
var RoomManager = R.RoomManager;
var NetEngine = require('./netengine.js').NetEngine;
var E = require('../js/engine.js');
var ModelOrder = require('../scripts/update-model-order.js');
var Stats = require('./stats.js').Stats;
var LeaderboardModule = require('./leaderboard.js');
var Leaderboard = LeaderboardModule.Leaderboard;
var LB_BOARDS = LeaderboardModule.BOARDS;
var LB_MAX_ENTRIES = LeaderboardModule.MAX_ENTRIES;
var LB_MAX_SCORE = LeaderboardModule.MAX_SCORE;
var logger = require('./logger.js').logger;

var PORT = process.env.PORT || 8080;
var ROOT = path.resolve(__dirname, '..');
var crypto = require('crypto');

// 后台统计实例（MySQL 持久化，进程重启后从数据库恢复）
var stats = new Stats();
// 全服排行榜实例（文件持久化，进程重启不丢失）
var leaderboard = new Leaderboard();
// 后台管理员密码（未配置时默认关闭后台）
var ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
// 已登录会话 token 集合（内存存储，进程重启即失效）
var adminSessions = Object.create(null); // token -> { loginAt: ms }

function isAdminEnabled() {
  return !!ADMIN_PASSWORD;
}

// ---------- 静态文件托管 ----------
var MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8'
};

// 禁止穿越目录的路径
function safeJoin(base, rel) {
  var p = path.normalize(path.join(base, rel));
  if (p.indexOf(base) !== 0) return null;
  return p;
}

function serveStatic(req, res) {
  var urlPath = req.url.split('?')[0];
  var method = req.method.toUpperCase();

  // ---------- 后台入口 ----------
  if (urlPath === '/admin' || urlPath === '/admin/') {
    if (!isAdminEnabled()) return serveAdminDisabledPage(res);
    if (method === 'GET') return serveAdminPage(req, res);
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Method Not Allowed'); return;
  }
  if (urlPath === '/admin/login' && method === 'POST') {
    if (!isAdminEnabled()) return serveAdminDisabledJson(res);
    return serveAdminLogin(req, res);
  }
  if (urlPath === '/admin/logout' && method === 'POST') {
    if (!isAdminEnabled()) return serveAdminDisabledJson(res);
    return serveAdminLogout(req, res);
  }
  if (urlPath === '/admin/api/stats' && method === 'GET') {
    if (!isAdminEnabled()) return serveAdminDisabledJson(res);
    return serveAdminStats(req, res);
  }
  if (urlPath === '/admin/api/logs' && method === 'GET') {
    if (!isAdminEnabled()) return serveAdminDisabledJson(res);
    return serveAdminLogs(req, res);
  }
  if (urlPath === '/admin/api/report' && method === 'POST') {
    return serveSingleGameReport(req, res);
  }

  // ---------- 全服排行榜 API（无需鉴权） ----------
  if (urlPath === '/api/leaderboard' && method === 'GET') {
    return serveLeaderboardGet(req, res);
  }
  if (urlPath === '/api/leaderboard/submit' && method === 'POST') {
    return serveLeaderboardSubmit(req, res);
  }
  if (urlPath === '/api/leaderboard/qualify' && method === 'POST') {
    return serveLeaderboardQualify(req, res);
  }

  if (urlPath === '/' || urlPath === '') urlPath = '/index.html';
  // 禁止访问服务端源码
  if (urlPath.indexOf('/server/') === 0 || urlPath.indexOf('/.trae/') === 0) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  var fp = safeJoin(ROOT, urlPath);
  if (!fp || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) {
    res.writeHead(404); res.end('Not Found'); return;
  }
  var ext = path.extname(fp).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  fs.createReadStream(fp).pipe(res);
}

// ---------- 后台：登录 ----------
function serveAdminLogin(req, res) {
  readBody(req, function (err, body) {
    if (err) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, message: '请求格式错误' }));
      return;
    }
    var pwd = '';
    try {
      // 支持 application/json {"password":"..."} 与 application/x-www-form-urlencoded password=...
      if (body && body.charAt(0) === '{') {
        pwd = JSON.parse(body).password || '';
      } else {
        var pairs = body.split('&');
        for (var i = 0; i < pairs.length; i++) {
          var kv = pairs[i].split('=');
          if (decodeURIComponent(kv[0]) === 'password') { pwd = decodeURIComponent(kv[1] || ''); break; }
        }
      }
    } catch (e) { pwd = ''; }

    if (pwd !== ADMIN_PASSWORD) {
      logger.warn('后台登录失败: 密码错误 IP=' + getClientIp(req));
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, message: '密码错误' }));
      return;
    }
    // 生成会话 token
    var token = crypto.randomBytes(24).toString('hex');
    adminSessions[token] = { loginAt: Date.now() };
    logger.info('后台登录成功 IP=' + getClientIp(req));
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Set-Cookie': 'admin_token=' + token + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=86400'
    });
    res.end(JSON.stringify({ ok: true }));
  });
}

function serveAdminDisabledJson(res) {
  res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ ok: false, message: '后台未启用，请设置 ADMIN_PASSWORD 环境变量' }));
}

function serveAdminDisabledPage(res) {
  res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end([
    '<!doctype html>',
    '<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>后台未启用</title>',
    '<style>',
    'body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#0f172a;color:#e2e8f0;display:grid;place-items:center;min-height:100vh;padding:24px;box-sizing:border-box;}',
    '.card{max-width:560px;background:#111827;border:1px solid #334155;border-radius:16px;padding:24px;box-shadow:0 12px 40px rgba(0,0,0,.3);}',
    'h1{margin:0 0 12px;font-size:24px;}',
    'p{margin:0 0 10px;line-height:1.7;color:#cbd5e1;}',
    'code{background:#1e293b;border-radius:6px;padding:2px 6px;}',
    '</style></head><body><main class="card">',
    '<h1>后台未启用</h1>',
    '<p>当前服务默认不开放后台管理面板。</p>',
    '<p>如需启用，请在启动前设置环境变量 <code>ADMIN_PASSWORD</code>。</p>',
    '<p>例如：<code>ADMIN_PASSWORD=change-me npm start</code></p>',
    '</main></body></html>'
  ].join(''));
}

// ---------- 后台：登出 ----------
function serveAdminLogout(req, res) {
  var token = getAdminCookie(req);
  if (token) delete adminSessions[token];
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Set-Cookie': 'admin_token=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0'
  });
  res.end(JSON.stringify({ ok: true }));
}

// ---------- 后台：统计 JSON ----------
function serveAdminStats(req, res) {
  if (!checkAdminAuth(req)) {
    res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'unauthorized' }));
    return;
  }
  var snap = stats.snapshot(sessions, roomMgr);
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(snap));
}

// ---------- 后台：日志查看 ----------
function serveAdminLogs(req, res) {
  if (!checkAdminAuth(req)) {
    res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'unauthorized' }));
    return;
  }
  // 解析查询参数（WHATWG URL API）
  var urlObj = new URL(req.url, 'http://localhost');
  var query = urlObj.searchParams;
  var result = logger.read({
    date: query.get('date') || null,
    minLevel: query.get('level') || 'INFO',
    keyword: query.get('keyword') || null,
    tail: parseInt(query.get('tail'), 10) || 500
  });
  result.dates = logger.listDates();
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(result));
}

// ---------- 单机对局上报（无需鉴权，玩家上报，服务端读 IP） ----------
function serveSingleGameReport(req, res) {
  readBody(req, function (err, body) {
    if (err) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, message: '请求格式错误' }));
      return;
    }
    var payload = null;
    try { payload = JSON.parse(body); } catch (e) { payload = null; }
    if (!payload || typeof payload !== 'object') {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, message: '无效的 JSON' }));
      return;
    }
    var ip = getClientIp(req);
    try { stats.onSingleGameReport(payload, ip); } catch (e) { /* 忽略统计异常 */ }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true }));
  });
}

// 获取客户端真实 IP：优先取反向代理转发头，否则取 socket 直连地址
function getClientIp(req) {
  var fwd = req.headers['x-forwarded-for'];
  if (fwd) {
    // x-forwarded-for 可能是 "client, proxy1, proxy2"，取第一个
    var first = String(fwd).split(',')[0].trim();
    if (first) return first;
  }
  var ra = req.socket && req.socket.remoteAddress;
  if (!ra) return null;
  // 去掉 IPv6 前缀 ::ffff:
  if (ra.indexOf('::ffff:') === 0) ra = ra.slice(7);
  return ra;
}

// ---------- 全服排行榜：工具函数 ----------

// 解析 URL query（仅用于排行榜接口的简单只读参数）
function parseQuery(url) {
  var q = {};
  var idx = String(url || '').indexOf('?');
  if (idx < 0) return q;
  String(url).slice(idx + 1).split('&').forEach(function (pair) {
    if (!pair) return;
    var eq = pair.indexOf('=');
    var k = eq < 0 ? pair : pair.slice(0, eq);
    var v = eq < 0 ? '' : pair.slice(eq + 1);
    try { k = decodeURIComponent(k); v = decodeURIComponent(v); } catch (e) { /* 保留原值 */ }
    if (!(k in q)) q[k] = v;
  });
  return q;
}

function isValidBoardParams(mode, playerCount) {
  var counts = LB_BOARDS[mode];
  return !!counts && counts.indexOf(playerCount) >= 0;
}

// 单机成绩提交限频（内存，进程重启重置）：每 IP 每小时最多 20 次
var LB_RATE_WINDOW_MS = 60 * 60 * 1000;
var LB_RATE_MAX = 20;
var lbRateBuckets = Object.create(null); // ip -> [timestamp...]

function leaderboardRateLimited(ip) {
  var now = Date.now();
  var key = ip || 'unknown';
  var arr = lbRateBuckets[key];
  if (!arr) arr = lbRateBuckets[key] = [];
  while (arr.length && now - arr[0] > LB_RATE_WINDOW_MS) arr.shift();
  if (arr.length >= LB_RATE_MAX) return true;
  arr.push(now);
  return false;
}

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

// ---------- 全服排行榜：获取榜单 ----------
// GET /api/leaderboard?mode=single&count=4   -> 指定分榜
// GET /api/leaderboard                      -> 各分榜摘要
function serveLeaderboardGet(req, res) {
  var q = parseQuery(req.url);
  if (!q.mode && q.count == null) {
    return sendJson(res, 200, {
      ok: true,
      summary: leaderboard.summary(),
      maxEntries: LB_MAX_ENTRIES
    });
  }
  var mode = q.mode;
  var count = parseInt(q.count, 10);
  if (!isValidBoardParams(mode, count)) {
    return sendJson(res, 400, { ok: false, message: '无效的榜单参数' });
  }
  sendJson(res, 200, {
    ok: true,
    mode: mode,
    playerCount: count,
    maxEntries: LB_MAX_ENTRIES,
    entries: leaderboard.top(mode, count)
  });
}

// ---------- 全服排行榜：提交成绩（仅单机；联机由服务端自动记录） ----------
function serveLeaderboardSubmit(req, res) {
  readBody(req, function (err, body) {
    if (err) {
      return sendJson(res, 400, { ok: false, message: '请求格式错误' });
    }
    var payload = null;
    try { payload = JSON.parse(body); } catch (e) { payload = null; }
    if (!payload || typeof payload !== 'object') {
      return sendJson(res, 400, { ok: false, message: '无效的 JSON' });
    }
    // 联机成绩只接受服务端权威记录，客户端自报一律拒绝
    if (payload.mode !== 'single') {
      return sendJson(res, 403, { ok: false, message: '联机成绩由服务端自动记录，请勿手动提交' });
    }
    var playerCount = parseInt(payload.playerCount, 10);
    if (!isValidBoardParams('single', playerCount)) {
      return sendJson(res, 400, { ok: false, message: '无效的对战人数（单机仅支持 3-6 人）' });
    }
    if (typeof payload.score !== 'number' || !isFinite(payload.score) ||
        payload.score < 0 || payload.score > LB_MAX_SCORE) {
      return sendJson(res, 400, { ok: false, message: '无效的分数' });
    }
    var ip = getClientIp(req) || 'unknown';
    if (leaderboardRateLimited(ip)) {
      res.setHeader('Retry-After', String(Math.ceil(LB_RATE_WINDOW_MS / 1000)));
      return sendJson(res, 429, { ok: false, message: '提交过于频繁，请稍后再试' });
    }
    var result = leaderboard.submit({
      name: payload.name,
      score: payload.score,
      mode: 'single',
      playerCount: playerCount,
      ruleMode: payload.ruleMode
    });
    sendJson(res, 200, result);
  });
}

// ---------- 全服排行榜：判断分数能否入榜 ----------
function serveLeaderboardQualify(req, res) {
  readBody(req, function (err, body) {
    if (err) {
      return sendJson(res, 400, { ok: false, message: '请求格式错误' });
    }
    var payload = null;
    try { payload = JSON.parse(body); } catch (e) { payload = null; }
    if (!payload || typeof payload !== 'object' || typeof payload.score !== 'number') {
      return sendJson(res, 400, { ok: false, message: '无效的分数' });
    }
    var playerCount = parseInt(payload.playerCount, 10);
    if (!isValidBoardParams(payload.mode, playerCount)) {
      return sendJson(res, 400, { ok: false, message: '无效的榜单参数' });
    }
    var result = leaderboard.qualifies(payload.score, payload.mode, playerCount);
    sendJson(res, 200, { ok: true, qualifies: result.qualifies, rank: result.rank });
  });
}

// ---------- 联机对局结束：服务端权威写入排行榜 ----------
// Game 实例只存在于服务端，排名与模式不可被客户端篡改。
// 只记录真人座位；对局人数取实际座位数（含 AI），规则变体取房间设置。
function recordOnlineLeaderboard(room) {
  try {
    var g = room.game && room.game.game;
    if (!g || !g.ranking) return;
    var playerCount = room.seats.length;
    for (var i = 0; i < g.ranking.length; i++) {
      var p = g.ranking[i];
      if (!p || p.isAI || !(p.cash > 0)) continue;
      leaderboard.submitServerEntry({
        name: p.name,
        score: p.cash,
        mode: 'online',
        playerCount: playerCount,
        ruleMode: room.mode
      });
    }
  } catch (e) {
    logger.error('联机成绩写入排行榜失败: ' + e.message);
  }
}

// ---------- 后台：HTML 页面（未登录显示登录表单，已登录显示监控面板） ----------
function serveAdminPage(req, res) {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  if (checkAdminAuth(req)) {
    res.end(ADMIN_HTML);
  } else {
    res.end(ADMIN_LOGIN_HTML);
  }
}

// 读取请求体（仅用于 POST 登录）
function readBody(req, cb) {
  var chunks = [];
  var size = 0;
  req.on('data', function (c) {
    size += c.length;
    if (size > 4096) { req.destroy(); cb(new Error('body too large')); return; }
    chunks.push(c);
  });
  req.on('end', function () { cb(null, Buffer.concat(chunks).toString('utf8')); });
  req.on('error', function (e) { cb(e); });
}

// 从 Cookie 头取 admin_token
function getAdminCookie(req) {
  var cookie = req.headers.cookie || '';
  var parts = cookie.split(';');
  for (var i = 0; i < parts.length; i++) {
    var p = parts[i].trim();
    var idx = p.indexOf('=');
    if (idx < 0) continue;
    if (p.slice(0, idx) === 'admin_token') return p.slice(idx + 1);
  }
  return null;
}

// 校验后台会话：Cookie 中的 token 必须在 adminSessions 中
function checkAdminAuth(req) {
  if (!isAdminEnabled()) return false;
  var token = getAdminCookie(req);
  if (!token) return false;
  return !!adminSessions[token];
}

// ---------- WebSocket 会话 ----------
var sessions = new Map(); // sessionId -> { ws, name, room, alive }
var nextSessionId = 1;

// 心跳巡检间隔：过 WebSocket 原生 ping/pong 识别“半开连接”。
// 拔网线/切网络时 TCP 不会发 FIN，close 事件可能几分钟都不触发，
// 没有巡检则座位永远挂在 online=true 上，掉线者重连不回来、房间也不会回收。
var WS_PING_INTERVAL_MS = parseInt(process.env.WS_PING_INTERVAL_MS || '15000', 10);
// 全员掉线的房间保留时长（留足重连窗口）
var ROOM_EMPTY_LINGER_MS = parseInt(process.env.ROOM_EMPTY_LINGER_MS || String(30 * 60 * 1000), 10);
// 已结束的对局房间保留时长（让客户端有机会拉取结算）
var ROOM_OVER_LINGER_MS = parseInt(process.env.ROOM_OVER_LINGER_MS || String(10 * 60 * 1000), 10);

function sendTo(sessionId, obj) {
  var s = sessions.get(sessionId);
  if (!s || !s.ws || s.ws.readyState !== 1 /* OPEN */) return;
  s.ws.send(JSON.stringify(obj));
}

function broadcastLobby(room) {
  room.seats.forEach(function (seat) {
    if (seat.isAI || !seat.sessionId) return;
    sendTo(seat.sessionId, { type: S2C.LOBBY_UPDATE, lobby: room.lobbyView(seat.sessionId) });
  });
}

// 座位在线状态变化时通知同房其他人：未开局重发大厅视图，已开局重发对局状态
// （state.pub.players[].online 携带掉线标记，否则其他人永远看不到谁走了）
function notifyPresence(room) {
  if (!room) return;
  if (room.started && room.game) room.game.broadcastState();
  else broadcastLobby(room);
}

// 连锁顺序快照：客户端页面可能加载于上一次榜单刷新之前，开局时以服务端为准对齐
function chainsPayload() {
  return E.CHAINS.map(function (c) {
    return { vendor: c.vendor, name: c.name, color: c.color, tier: c.tier, logo: c.logo };
  });
}

function broadcastGameStart(room) {
  room.seats.forEach(function (seat) {
    if (seat.isAI || !seat.sessionId) return;
    sendTo(seat.sessionId, { type: S2C.GAME_START, yourSeat: seat.seat, chains: chainsPayload(), modelUpdatedAt: E.MODEL_ORDER.updatedAt });
  });
  room.game.broadcastState();
}

var roomMgr = new RoomManager();

function handleMessage(sessionId, msg) {
  var sess = sessions.get(sessionId);
  if (!sess) return;
  var type = msg && msg.type;

  if (type === C2S.PING) {
    // 应用层心跳：必须应答，否则客户端会把“健康但空闲”的链路误判为掉线
    sendTo(sessionId, { type: S2C.PONG });
    return;
  }

  if (type === C2S.HELLO) {
    sess.name = (msg.name || ('玩家' + sessionId)).slice(0, 16);
    stats.onPlayerSeen(sess.name);
    sendTo(sessionId, { type: S2C.HELLO_ACK, sessionId: sessionId });
    return;
  }

  if (type === C2S.CREATE_ROOM) {
    var mode = (msg.mode === 'tycoon') ? 'tycoon' : 'classic';
    var aiDifficulty = R.normalizeAIDifficulty(msg.aiDifficulty);
    var room = roomMgr.createRoom(sessionId, sess.name, mode, aiDifficulty);
    sess.room = room;
    stats.onPlayerSeen(sess.name);
    logger.info('房间创建 code=' + room.code + ' host=' + sess.name + '(sid=' + sessionId + ') mode=' + mode +
      ' aiDifficulty=' + aiDifficulty);
    sendTo(sessionId, { type: S2C.ROOM_CREATED, code: room.code });
    sendTo(sessionId, { type: S2C.JOINED, code: room.code, seat: 0, isHost: true });
    broadcastLobby(room);
    return;
  }

  if (type === C2S.JOIN_ROOM) {
    var r = roomMgr.joinRoom(msg.code, sessionId, sess.name);
    if (!r.ok) { sendTo(sessionId, { type: S2C.ERROR, message: r.err }); return; }
    sess.room = r.room;
    stats.onPlayerSeen(sess.name);
    logger.info('加入房间 code=' + r.room.code + ' name=' + sess.name + '(sid=' + sessionId + ')');
    var seat = r.room.findSeatBySession(sessionId);
    sendTo(sessionId, {
      type: S2C.JOINED, code: r.room.code, seat: seat.seat,
      isHost: r.room.isHost(sessionId)
    });
    broadcastLobby(r.room);
    return;
  }

  if (type === C2S.RECONNECT) {
    // 同名玩家仍在线时拒绝顶替，防止仅凭房间号+昵称抢占他人座位
    var room0 = roomMgr.getRoomByCode(msg.code);
    if (room0) {
      var seat0 = room0.findSeatByName(sess.name);
      if (seat0 && !seat0.isAI && seat0.sessionId && seat0.sessionId !== sessionId) {
        var oldSess = sessions.get(seat0.sessionId);
        if (oldSess && oldSess.ws && oldSess.ws.readyState === 1) {
          // 立即探一次旧连接：真在线则 pong 秒回，半开（客户端已死）则无响应，
          // 下一轮心跳巡检就会回收它，使重连者的重试能很快成功
          try { oldSess.ws.ping(); } catch (e) {}
          sendTo(sessionId, { type: S2C.ERROR, message: '该昵称已在房间中在线，无法顶替' });
          return;
        }
      }
    }
    var rr = roomMgr.reconnect(msg.code, sessionId, sess.name);
    if (!rr.ok) { sendTo(sessionId, { type: S2C.ERROR, message: rr.err }); return; }
    sess.room = rr.room;
    stats.onPlayerSeen(sess.name);
    logger.info('断线重连 code=' + rr.room.code + ' name=' + sess.name + '(sid=' + sessionId + ') seat=' + rr.seat);
    sendTo(sessionId, {
      type: S2C.JOINED, code: rr.room.code, seat: rr.seat,
      isHost: rr.room.isHost(sessionId), reconnect: true
    });
    if (rr.room.started && rr.room.game) {
      sendTo(sessionId, { type: S2C.GAME_START, yourSeat: rr.seat, chains: chainsPayload(), modelUpdatedAt: E.MODEL_ORDER.updatedAt });
      // 全房广播：既给重连者补发私有状态，也让其他玩家知道他已回归
      rr.room.game.broadcastState();
    } else {
      broadcastLobby(rr.room);
    }
    return;
  }

  var room = sess.room;
  if (!room) { sendTo(sessionId, { type: S2C.ERROR, message: '请先创建或加入房间' }); return; }

  if (type === C2S.ADD_AI) {
    if (!room.isHost(sessionId)) { sendTo(sessionId, { type: S2C.ERROR, message: '仅房主可加 AI' }); return; }
    var ar = room.addAI();
    if (!ar.ok) { sendTo(sessionId, { type: S2C.ERROR, message: ar.err }); return; }
    broadcastLobby(room);
    return;
  }

  if (type === C2S.REMOVE_AI) {
    if (!room.isHost(sessionId)) { sendTo(sessionId, { type: S2C.ERROR, message: '仅房主可移除 AI' }); return; }
    var rr2 = room.removeAI(msg.seat);
    if (!rr2.ok) { sendTo(sessionId, { type: S2C.ERROR, message: rr2.err }); return; }
    broadcastLobby(room);
    return;
  }

  if (type === C2S.SET_MODE) {
    if (!room.isHost(sessionId)) { sendTo(sessionId, { type: S2C.ERROR, message: '仅房主可设置模式' }); return; }
    if (room.started) { sendTo(sessionId, { type: S2C.ERROR, message: '游戏已开始，无法修改模式' }); return; }
    room.mode = (msg.mode === 'tycoon') ? 'tycoon' : 'classic';
    broadcastLobby(room);
    return;
  }

  if (type === C2S.SET_AI_DIFFICULTY) {
    if (!room.isHost(sessionId)) { sendTo(sessionId, { type: S2C.ERROR, message: '仅房主可设置 AI 难度' }); return; }
    if (room.started) { sendTo(sessionId, { type: S2C.ERROR, message: '游戏已开始，无法修改 AI 难度' }); return; }
    room.aiDifficulty = R.normalizeAIDifficulty(msg.aiDifficulty);
    broadcastLobby(room);
    return;
  }

  if (type === C2S.LEAVE_ROOM) {
    var lr = roomMgr.leaveRoom(sessionId);
    sess.room = null;
    sendTo(sessionId, { type: S2C.KICKED, reason: 'left' });
    // 对局中离开会把座位标为离线，需让其他人看到
    if (lr && lr.ok && lr.room) notifyPresence(lr.room);
    return;
  }

  if (type === C2S.START_GAME) {
    if (!room.isHost(sessionId)) { sendTo(sessionId, { type: S2C.ERROR, message: '仅房主可开始游戏' }); return; }
    if (!room.canStart()) { sendTo(sessionId, { type: S2C.ERROR, message: '不满足开始条件' }); return; }
    room.started = true;
    room.gameStartedAt = Date.now();
    room.game = new NetEngine(room, sendTo, function (r) {
      r.gameOverAt = Date.now(); // 供房间回收判断保留窗口
      try { stats.onGameEnd(r); } catch (e) { logger.error('对局统计写入失败: ' + e.message); }
      // 服务端权威写入排行榜（联机成绩不信客户端自报）
      recordOnlineLeaderboard(r);
    }, { logger: logger });
    stats.onGameStart(room);
    logger.info('对局开始 code=' + room.code + ' players=' + room.seats.length + ' mode=' + room.mode);
    broadcastGameStart(room);
    // 触发首个 AI 步骤（若先手是 AI）
    room.game.afterChange();
    return;
  }

  if (type === C2S.ACTION) {
    if (!room.started || !room.game) { sendTo(sessionId, { type: S2C.ERROR, message: '游戏未开始' }); return; }
    room.game.applyAction(sessionId, msg.action || {});
    return;
  }

  if (type === C2S.ABORT_GAME) {
    if (!room.started || !room.game) { sendTo(sessionId, { type: S2C.ERROR, message: '游戏未开始' }); return; }
    room.game.abortGame(sessionId, sess.name);
    return;
  }

  sendTo(sessionId, { type: S2C.ERROR, message: '未知消息类型: ' + type });
}

function handleClose(sessionId) {
  var sess = sessions.get(sessionId);
  if (!sess) return;
  logger.info('WebSocket 连接关闭 sessionId=' + sessionId + ' name=' + (sess.name || '?'));
  // 标记断线（不立即移出房间，允许重连）
  if (sess.room) {
    var seat = sess.room.findSeatBySession(sessionId);
    if (seat && !seat.isAI) {
      seat.online = false;
      // 不广播的话，同房其他人只会觉得“对方怎么不动了”，完全看不到掉线
      notifyPresence(sess.room);
      logger.info('座位离线 code=' + sess.room.code + ' name=' + (sess.name || '?') + ' seat=' + seat.seat);
    }
  }
  sessions.delete(sessionId);
}

// ---------- HTTP + WS 服务 ----------
var server = http.createServer(serveStatic);
var wss = new WebSocket({ server: server, path: '/ws' });

wss.on('connection', function connection(ws) {
  var sessionId = nextSessionId++;
  sessions.set(sessionId, { ws: ws, name: '玩家' + sessionId, room: null, alive: true });
  stats.onConnect();
  logger.info('WebSocket 连接建立 sessionId=' + sessionId);
  ws.on('pong', function () {
    // 收到 pong 即证明链路存活，刷新心跳标记
    var s = sessions.get(sessionId);
    if (s) s.alive = true;
  });
  ws.on('message', function raw(data) {
    var s = sessions.get(sessionId);
    if (s) s.alive = true; // 任何上行消息都是存活证据
    var msg;
    try { msg = JSON.parse(data); } catch (e) {
      logger.warn('消息解析失败 sessionId=' + sessionId + ' err=' + e.message);
      return;
    }
    handleMessage(sessionId, msg);
  });
  ws.on('close', function () { handleClose(sessionId); });
  ws.on('error', function (err) {
    logger.warn('WebSocket 错误 sessionId=' + sessionId + ' err=' + (err && err.message ? err.message : err));
    handleClose(sessionId);
  });
});

// ---------- 模型厂商顺序：每日自动刷新（数据源 aihot.news 排行榜） ----------
// js/model-order.js 由 scripts/update-model-order.js 生成；服务端启动时若已过期
// （>20h）立即刷新，之后每小时检查一次。刷新只在无进行中对局时热应用（顺序变化会
// 重映射连锁下标，对局中途切换会导致名字/档位错乱），新开局页面从静态文件自然取新值。
var ORDER_CHECK_INTERVAL_MS = 60 * 60 * 1000;
var ORDER_STALE_MS = 20 * 60 * 60 * 1000;
// 测试/离线环境可关闭厂商顺序自动刷新（避免联网抓取与改动本地素材）
var SKIP_MODEL_REFRESH = process.env.SKIP_MODEL_REFRESH === '1';
function modelOrderAgeMs() {
  var cur = ModelOrder.readCurrent();
  if (!cur || !cur.updatedAt) return Infinity;
  var t = Date.parse(cur.updatedAt);
  return isNaN(t) ? Infinity : Date.now() - t;
}
function hasLiveGame() {
  var busy = false;
  roomMgr.roomsByCode.forEach(function (room) {
    if (room.started && room.game && room.game.game && !room.game.game.gameOver) busy = true;
  });
  return busy;
}
function refreshModelOrder(reason) {
  if (SKIP_MODEL_REFRESH) return Promise.resolve(false);
  if (hasLiveGame()) {
    logger.info('存在进行中对局，暂缓模型顺序刷新(' + reason + ')');
    return Promise.resolve(false);
  }
  return ModelOrder.update().then(function (r) {
    if (E.applyModelOrder(r)) {
      logger.info('模型顺序已刷新(' + reason + '): ' +
        r.vendors.map(function (v) { return E.VENDOR_CHAINS[v].name; }).join(' > '));
    }
    return true;
  }).catch(function (err) {
    logger.warn('模型顺序刷新失败(' + reason + ')，沿用旧顺序: ' + err.message);
    return false;
  });
}
setInterval(function () {
  if (modelOrderAgeMs() > ORDER_STALE_MS) refreshModelOrder('定时检查');
}, ORDER_CHECK_INTERVAL_MS);

// 心跳巡检 + 房间回收：一个定时器同时做两件事
setInterval(function () {
  var now = Date.now();
  sessions.forEach(function (sess, sid) {
    if (!sess.alive) {
      logger.info('心跳超时无响应，判定掉线 sessionId=' + sid + ' name=' + (sess.name || '?'));
      try { sess.ws.terminate(); } catch (e) {}
      handleClose(sid); // terminate 的 close 事件是异步的，这里先行收尾
      return;
    }
    sess.alive = false;
    try { sess.ws.ping(); } catch (e) {}
  });
  roomMgr.roomsByCode.forEach(function (room) {
    var over = !!(room.game && room.game.game && room.game.game.gameOver);
    if (over && now - (room.gameOverAt || now) > ROOM_OVER_LINGER_MS) {
      logger.info('回收已结束房间 code=' + room.code);
      roomMgr.destroyRoom(room);
      return;
    }
    if (!over && room.onlineHumanCount() === 0) {
      if (!room.emptySince) room.emptySince = now;
      else if (now - room.emptySince > ROOM_EMPTY_LINGER_MS) {
        logger.info('回收全员掉线房间 code=' + room.code + ' started=' + !!room.started);
        roomMgr.destroyRoom(room);
        return;
      }
    } else {
      room.emptySince = 0;
    }
  });
}, WS_PING_INTERVAL_MS);

// 先初始化数据库（建表 + 恢复历史统计），再启动 HTTP 服务
function startHttpServer() {
  server.listen(PORT, function () {
    logger.info('服务启动 端口=' + PORT + ' 后台=' + (isAdminEnabled() ? '启用' : '关闭'));
    if (modelOrderAgeMs() > ORDER_STALE_MS) refreshModelOrder('启动检查');
    console.log('并购 Acquire 联机服务已启动:');
    console.log('  本机:   http://localhost:' + PORT + '/');
    if (isAdminEnabled()) {
      console.log('  后台:   http://localhost:' + PORT + '/admin');
    } else {
      console.log('  后台:   已关闭（设置 ADMIN_PASSWORD 后启用）');
    }
    // 输出局域网 IP
    try {
      var os = require('os');
      var ifaces = os.networkInterfaces();
      Object.keys(ifaces).forEach(function (name) {
        ifaces[name].forEach(function (iface) {
          if (iface.family === 'IPv4' && !iface.internal) {
            console.log('  局域网: http://' + iface.address + ':' + PORT + '/');
          }
        });
      });
    } catch (e) {}
  });
}

// SKIP_STATS=1：跳过 MySQL 初始化，统计降级为纯内存（联机/单机/排行榜本体不受影响）
if (process.env.SKIP_STATS === '1') {
  logger.info('SKIP_STATS=1：跳过数据库初始化，统计功能降级为内存');
  startHttpServer();
} else {
  stats.init().then(startHttpServer).catch(function (err) {
    logger.error('数据库初始化失败，服务无法启动: ' + err.message);
    console.error('数据库初始化失败:', err.message);
    console.error('如只需运行游戏，可设置 SKIP_STATS=1 跳过统计数据库。');
    process.exit(1);
  });
}

// 进程级异常兜底：防止未捕获的异常直接崩溃
process.on('uncaughtException', function (err) {
  logger.error('未捕获异常: ' + err.message + '\n' + (err.stack || ''));
});
process.on('unhandledRejection', function (reason) {
  logger.error('未处理的 Promise 拒绝: ' + (reason && reason.message ? reason.message : reason));
});

// 启动时清理旧日志
logger.cleanup();
// 每天清理一次旧日志
setInterval(function () { logger.cleanup(); }, 24 * 60 * 60 * 1000);

// ============================================================
// 后台登录页 HTML
// ============================================================
var ADMIN_LOGIN_HTML = [
'<!DOCTYPE html>',
'<html lang="zh-CN">',
'<head>',
'<meta charset="utf-8">',
'<meta name="viewport" content="width=device-width, initial-scale=1">',
'<title>并购 Acquire 后台 · 登录</title>',
'<style>',
'  * { box-sizing: border-box; }',
'  body { margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; background: linear-gradient(135deg, #1e3a8a, #2563eb); min-height: 100vh; display: flex; align-items: center; justify-content: center; }',
'  .card { background: #fff; border-radius: 14px; padding: 32px 30px; width: 320px; box-shadow: 0 10px 40px rgba(0,0,0,.2); }',
'  .card h1 { margin: 0 0 6px; font-size: 20px; color: #111827; text-align: center; }',
'  .card .sub { color: #6b7280; font-size: 13px; text-align: center; margin-bottom: 22px; }',
'  label { display: block; font-size: 13px; color: #374151; margin-bottom: 6px; font-weight: 600; }',
'  input[type=password] { width: 100%; padding: 10px 12px; border: 1px solid #d1d5db; border-radius: 8px; font-size: 14px; outline: none; transition: border-color .15s; }',
'  input[type=password]:focus { border-color: #2563eb; box-shadow: 0 0 0 3px rgba(37,99,235,.15); }',
'  button { width: 100%; margin-top: 16px; padding: 10px 12px; background: #2563eb; color: #fff; border: none; border-radius: 8px; font-size: 14px; font-weight: 600; cursor: pointer; transition: background .15s; }',
'  button:hover { background: #1d4ed8; }',
'  button:disabled { background: #9ca3af; cursor: not-allowed; }',
'  .msg { margin-top: 12px; font-size: 13px; text-align: center; min-height: 18px; }',
'  .msg.err { color: #dc2626; }',
'  .msg.ok { color: #16a34a; }',
'</style>',
'</head>',
'<body>',
'  <form class="card" id="f" autocomplete="off">',
'    <h1>并购 Acquire 后台</h1>',
'    <div class="sub">请输入管理员密码</div>',
'    <label for="pwd">密码</label>',
'    <input id="pwd" type="password" name="password" autofocus>',
'    <button type="submit" id="btn">登录</button>',
'    <div class="msg" id="msg"></div>',
'  </form>',
'<script>',
'  var f = document.getElementById(\'f\');',
'  var pwd = document.getElementById(\'pwd\');',
'  var btn = document.getElementById(\'btn\');',
'  var msg = document.getElementById(\'msg\');',
'  f.addEventListener(\'submit\', function (e) {',
'    e.preventDefault();',
'    msg.className = \'msg\'; msg.textContent = \'\';',
'    btn.disabled = true; btn.textContent = \'登录中...\';',
'    fetch(\'/admin/login\', {',
'      method: \'POST\',',
'      headers: { \'Content-Type\': \'application/json\' },',
'      body: JSON.stringify({ password: pwd.value })',
'    }).then(function (r) { return r.json(); }).then(function (j) {',
'      if (j.ok) { msg.className = \'msg ok\'; msg.textContent = \'登录成功，正在跳转...\'; setTimeout(function(){ location.reload(); }, 300); }',
'      else { msg.className = \'msg err\'; msg.textContent = j.message || \'登录失败\'; btn.disabled = false; btn.textContent = \'登录\'; pwd.select(); }',
'    }).catch(function (err) {',
'      msg.className = \'msg err\'; msg.textContent = \'网络错误: \' + err.message; btn.disabled = false; btn.textContent = \'登录\';',
'    });',
'  });',
'</script>',
'</body>',
'</html>'
].join('\n');

// ============================================================
// 后台监控面板 HTML（轮询 /admin/api/stats 渲染）
// ============================================================
var ADMIN_HTML = [
'<!DOCTYPE html>',
'<html lang="zh-CN">',
'<head>',
'<meta charset="utf-8">',
'<meta name="viewport" content="width=device-width, initial-scale=1">',
'<title>并购 Acquire 后台</title>',
'<style>',
'  * { box-sizing: border-box; }',
'  body { margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; background: #f4f6fa; color: #1f2937; }',
'  header { background: linear-gradient(135deg, #1e3a8a, #2563eb); color: #fff; padding: 18px 28px; box-shadow: 0 2px 8px rgba(0,0,0,.15); }',
'  header h1 { margin: 0; font-size: 22px; font-weight: 600; }',
'  header .sub { opacity: .85; font-size: 13px; margin-top: 4px; }',
'  main { max-width: 1180px; margin: 0 auto; padding: 24px 20px 60px; }',
'  .kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 14px; margin-bottom: 24px; }',
'  .kpi { background: #fff; border-radius: 12px; padding: 16px 18px; box-shadow: 0 1px 3px rgba(0,0,0,.06); }',
'  .kpi .label { font-size: 12px; color: #6b7280; margin-bottom: 6px; }',
'  .kpi .value { font-size: 26px; font-weight: 700; color: #111827; }',
'  .kpi .hint { font-size: 11px; color: #9ca3af; margin-top: 4px; }',
'  .kpi.accent .value { color: #2563eb; }',
'  .kpi.warn .value { color: #d97706; }',
'  section { background: #fff; border-radius: 12px; padding: 18px 20px; margin-bottom: 20px; box-shadow: 0 1px 3px rgba(0,0,0,.06); }',
'  section h2 { margin: 0 0 14px; font-size: 16px; color: #111827; border-left: 4px solid #2563eb; padding-left: 10px; }',
'  table { width: 100%; border-collapse: collapse; font-size: 13px; }',
'  th, td { padding: 8px 10px; text-align: left; border-bottom: 1px solid #f0f0f0; }',
'  th { background: #f9fafb; color: #6b7280; font-weight: 600; }',
'  tr:hover td { background: #fafbfd; }',
'  .tag { display: inline-block; padding: 1px 8px; border-radius: 10px; font-size: 11px; font-weight: 600; }',
'  .tag.live { background: #dcfce7; color: #166534; }',
'  .tag.idle { background: #fef3c7; color: #92400e; }',
'  .tag.off { background: #fee2e2; color: #991b1b; }',
'  .tag.ai { background: #e0e7ff; color: #3730a3; }',
'  .tag.playing { background: #dbeafe; color: #1e40af; }',
'  .tag.lobby { background: #f3f4f6; color: #4b5563; }',
'  .muted { color: #9ca3af; }',
'  .empty { color: #9ca3af; text-align: center; padding: 18px; }',
'  .refresh-bar { display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; }',
'  .refresh-bar .right { font-size: 12px; color: #6b7280; }',
'  .logout-btn { background: #fee2e2; color: #991b1b; border: none; padding: 4px 12px; border-radius: 6px; font-size: 12px; font-weight: 600; cursor: pointer; margin-left: 12px; }',
'  .logout-btn:hover { background: #fecaca; }',
'  .pill { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: #22c55e; margin-right: 6px; animation: pulse 1.5s infinite; }',
'  @keyframes pulse { 0%,100%{opacity:1} 50%{opacity:.3} }',
'  .player-list { font-size: 12px; color: #4b5563; }',
'  .player-list span { margin-right: 6px; }',
'  /* 日志面板 */',
'  .log-toolbar { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-bottom: 12px; }',
'  .log-toolbar select, .log-toolbar input { padding: 5px 8px; border: 1px solid #d1d5db; border-radius: 6px; font-size: 13px; outline: none; }',
'  .log-toolbar input { width: 180px; }',
'  .log-toolbar button { padding: 5px 14px; background: #2563eb; color: #fff; border: none; border-radius: 6px; font-size: 13px; font-weight: 600; cursor: pointer; }',
'  .log-toolbar button:hover { background: #1d4ed8; }',
'  .log-box { background: #0f172a; border-radius: 8px; padding: 14px; max-height: 480px; overflow-y: auto; font-family: "Cascadia Code", "Consolas", "Courier New", monospace; font-size: 12px; line-height: 1.6; }',
'  .log-box .log-line { color: #cbd5e1; white-space: pre-wrap; word-break: break-all; }',
'  .log-box .log-line.warn { color: #fbbf24; }',
'  .log-box .log-line.error { color: #f87171; }',
'  .log-box .log-line.info { color: #93c5fd; }',
'  .log-meta { font-size: 12px; color: #6b7280; margin-bottom: 8px; }',
'</style>',
'</head>',
'<body>',
'<header>',
'  <h1>并购 Acquire 后台监控</h1>',
'  <div class="sub">实时房间 / 对局 / 玩家统计 · 数据持久化到 MySQL，进程重启不丢失</div>',
'</header>',
'<main>',
'  <div class="refresh-bar">',
'    <div><span class="pill"></span>实时刷新（每 3 秒）</div>',
'    <div class="right"><span id="lastUpdate">—</span><button class="logout-btn" id="logoutBtn">退出登录</button></div>',
'  </div>',
'  <div class="kpi-grid" id="kpis"></div>',
'  <section>',
'    <h2>当前房间（活跃 <span id="roomCount">0</span>）</h2>',
'    <div id="rooms"></div>',
'  </section>',
'  <section>',
'    <h2>最近结束的对局（联机）</h2>',
'    <div id="recent"></div>',
'  </section>',
'  <section>',
'    <h2>最近单机 vs AI 对局</h2>',
'    <div id="singleRecent"></div>',
'  </section>',
'  <section>',
'    <h2>单机玩家 IP 排行（按对局数）</h2>',
'    <div id="singleIps"></div>',
'  </section>',
'  <section>',
'    <h2>活跃玩家榜（按参与对局数）</h2>',
'    <div id="top"></div>',
'  </section>',
'  <section>',
'    <h2>运行日志</h2>',
'    <div class="log-toolbar">',
'      <label>日期:</label><select id="logDate"></select>',
'      <label>级别:</label><select id="logLevel"><option value="INFO">全部(INFO+)</option><option value="WARN">警告(WARN+)</option><option value="ERROR">错误(ERROR)</option></select>',
'      <label>关键词:</label><input id="logKeyword" type="text" placeholder="搜索关键词">',
'      <button id="logRefreshBtn">刷新日志</button>',
'    </div>',
'    <div class="log-meta" id="logMeta"></div>',
'    <div class="log-box" id="logBox"><div class="log-line" style="color:#6b7280">点击"刷新日志"加载...</div></div>',
'  </section>',
'</main>',
'<script>',
'  function fmtDur(sec){',
'    if(sec==null) return \'-\';',
'    sec = Math.max(0, Math.floor(sec));',
'    var h=Math.floor(sec/3600), m=Math.floor((sec%3600)/60), s=sec%60;',
'    if(h>0) return h+\'h \'+m+\'m\';',
'    if(m>0) return m+\'m \'+s+\'s\';',
'    return s+\'s\';',
'  }',
'  function fmtTime(ts){',
'    if(!ts) return \'-\';',
'    var d=new Date(ts);',
'    function p(n){return n<10?\'0\'+n:n;}',
'    return d.getFullYear()+\'-\'+p(d.getMonth()+1)+\'-\'+p(d.getDate())+\' \'+p(d.getHours())+\':\'+p(d.getMinutes())+\':\'+p(d.getSeconds());',
'  }',
'  function esc(s){',
'    return String(s==null?\'\':s).replace(/[&<>\"]/g, function(c){return {\'&\':\'&amp;\',\'<\':\'&lt;\',\'>\':\'&gt;\',\'"\':\'&quot;\'}[c];});',
'  }',
'  function renderKpis(s){',
'    var kpis = [',
'      {label:\'当前在线真人\', value:s.liveHumans, hint:\'峰值 \'+s.peakConcurrentPlayers, cls:\'accent\'},',
'      {label:\'对局中真人\', value:s.playingHumans, hint:\'大厅 \'+s.idleHumans, cls:\'warn\'},',
'      {label:\'进行中对局(联机)\', value:s.activeGamesCount, hint:\'累计开始 \'+s.totalGamesStarted, cls:\'\'},',
'      {label:\'累计结束对局(联机)\', value:s.totalGamesEnded, hint:\'累计时长 \'+fmtDur(s.totalPlaySeconds), cls:\'\'},',
'      {label:\'单机对局数\', value:s.totalSingleGames, hint:\'累计时长 \'+fmtDur(s.totalSinglePlaySeconds), cls:\'accent\'},',
'      {label:\'独立玩家数(联机)\', value:s.totalUniquePlayers, hint:\'累计连接 \'+s.totalConnections, cls:\'\'},',
'      {label:\'服务运行时长\', value:fmtDur(s.serverUptimeSec), hint:\'启动于 \'+fmtTime(s.serverStartedAt), cls:\'\'}',
'    ];',
'    document.getElementById(\'kpis\').innerHTML = kpis.map(function(k){',
'      return \'<div class="kpi \'+k.cls+\'"><div class="label">\'+k.label+\'</div><div class="value">\'+k.value+\'</div><div class="hint">\'+k.hint+\'</div></div>\';',
'    }).join(\'\');',
'  }',
'  function renderRooms(s){',
'    document.getElementById(\'roomCount\').textContent = s.activeRooms.length;',
'    var rs = s.activeRooms;',
'    if(!rs.length){ document.getElementById(\'rooms\').innerHTML = \'<div class="empty">暂无活跃房间</div>\'; return; }',
'    rs.sort(function(a,b){ return (b.started?1:0)-(a.started?1:0); });',
'    var html = \'<table><thead><tr><th>房间号</th><th>状态</th><th>对局时长</th><th>在线/真人</th><th>座位</th></tr></thead><tbody>\';',
'    rs.forEach(function(r){',
'      var statusTag;',
'      if(r.isPlaying) statusTag = \'<span class="tag playing">对局中</span>\';',
'      else if(r.started) statusTag = \'<span class="tag off">已结束</span>\';',
'      else statusTag = \'<span class="tag lobby">大厅</span>\';',
'      var seatsHtml = r.seats.map(function(st){',
'        var tag = st.isAI ? \'<span class="tag ai">AI</span>\' : (st.online ? \'<span class="tag live">在线</span>\' : \'<span class="tag off">断线</span>\');',
'        return \'<span>\'+tag+esc(st.name)+\'</span>\';',
'      }).join(\'\');',
'      html += \'<tr><td><b>\'+esc(r.code)+\'</b></td><td>\'+statusTag+\'</td><td>\'+fmtDur(r.gameDurationSec)+\'</td><td>\'+r.onlineCount+\'/\'+r.humanCount+\'</td><td class="player-list">\'+seatsHtml+\'</td></tr>\';',
'    });',
'    html += \'</tbody></table>\';',
'    document.getElementById(\'rooms\').innerHTML = html;',
'  }',
'  function renderRecent(s){',
'    var rs = s.recentGames;',
'    if(!rs.length){ document.getElementById(\'recent\').innerHTML = \'<div class="empty">暂无已结束的对局记录</div>\'; return; }',
'    var html = \'<table><thead><tr><th>房间号</th><th>开始</th><th>结束</th><th>时长</th><th>真人</th><th>排名（前 3）</th></tr></thead><tbody>\';',
'    rs.forEach(function(r){',
'      var top3 = (r.ranking||[]).slice(0,3).map(function(p,i){',
'        var medal = [\'🥇\',\'🥈\',\'🥉\'][i] || \'\';',
'        return medal+esc(p.name)+\'($\'+p.cash+\')\'+(p.isAI?\' <span class="muted">AI</span>\':\'\');',
'      }).join(\' · \');',
'      html += \'<tr><td><b>\'+esc(r.code)+\'</b></td><td>\'+fmtTime(r.startedAt)+\'</td><td>\'+fmtTime(r.endedAt)+\'</td><td>\'+fmtDur(r.durationSec)+\'</td><td>\'+r.humanCount+\'</td><td>\'+(top3||\'<span class=\\\'muted\\\'>无排名数据</span>\')+\'</td></tr>\';',
'    });',
'    html += \'</tbody></table>\';',
'    document.getElementById(\'recent\').innerHTML = html;',
'  }',
'  function renderTop(s){',
'    var ps = s.topPlayers;',
'    if(!ps.length){ document.getElementById(\'top\').innerHTML = \'<div class="empty">暂无玩家记录</div>\'; return; }',
'    var html = \'<table><thead><tr><th>#</th><th>昵称</th><th>参与对局</th><th>首次出现</th><th>最近出现</th></tr></thead><tbody>\';',
'    ps.forEach(function(p,i){',
'      html += \'<tr><td>\'+(i+1)+\'</td><td><b>\'+esc(p.name)+\'</b></td><td>\'+p.games+\'</td><td>\'+fmtTime(p.firstSeen)+\'</td><td>\'+fmtTime(p.lastSeen)+\'</td></tr>\';',
'    });',
'    html += \'</tbody></table>\';',
'    document.getElementById(\'top\').innerHTML = html;',
'  }',
'  function renderSingleRecent(s){',
'    var rs = s.recentSingleGames || [];',
'    if(!rs.length){ document.getElementById(\'singleRecent\').innerHTML = \'<div class="empty">暂无单机对局记录</div>\'; return; }',
'    var html = \'<table><thead><tr><th>开始</th><th>结束</th><th>时长</th><th>人数</th><th>来源 IP</th><th>排名（前 3）</th></tr></thead><tbody>\';',
'    rs.forEach(function(r){',
'      var top3 = (r.ranking||[]).slice(0,3).map(function(p,i){',
'        var medal = [\'🥇\',\'🥈\',\'🥉\'][i] || \'\';',
'        return medal+esc(p.name)+\'($\'+p.cash+\')\'+(p.isAI?\' <span class="muted">AI</span>\':\'\');',
'      }).join(\' · \');',
'      html += \'<tr><td>\'+fmtTime(r.startedAt)+\'</td><td>\'+fmtTime(r.endedAt)+\'</td><td>\'+fmtDur(r.durationSec)+\'</td><td>\'+(r.playerCount||\'-\')+\'</td><td>\'+esc(r.ip||\'<span class=\\\'muted\\\'>未知</span>\')+\'</td><td>\'+(top3||\'<span class=\\\'muted\\\'>无排名</span>\')+\'</td></tr>\';',
'    });',
'    html += \'</tbody></table>\';',
'    document.getElementById(\'singleRecent\').innerHTML = html;',
'  }',
'  function renderSingleIps(s){',
'    var ips = s.topSingleIps || [];',
'    if(!ips.length){ document.getElementById(\'singleIps\').innerHTML = \'<div class="empty">暂无 IP 记录</div>\'; return; }',
'    var html = \'<table><thead><tr><th>#</th><th>IP</th><th>对局数</th><th>首次出现</th><th>最近出现</th></tr></thead><tbody>\';',
'    ips.forEach(function(p,i){',
'      html += \'<tr><td>\'+(i+1)+\'</td><td><b>\'+esc(p.ip)+\'</b></td><td>\'+p.games+\'</td><td>\'+fmtTime(p.firstSeen)+\'</td><td>\'+fmtTime(p.lastSeen)+\'</td></tr>\';',
'    });',
'    html += \'</tbody></table>\';',
'    document.getElementById(\'singleIps\').innerHTML = html;',
'  }',
'  // ---------- 日志面板 ----------',
'  function loadLogDates(){',
'    fetch("/admin/api/logs?tail=1").then(function(r){',
'      if(r.status===401){ return null; }',
'      return r.json();',
'    }).then(function(d){',
'      if(!d) return;',
'      var sel = document.getElementById("logDate");',
'      var today = new Date();',
'      function p(n){return n<10?"0"+n:n;}',
'      var todayStr = today.getFullYear()+"-"+p(today.getMonth()+1)+"-"+p(today.getDate());',
'      var dates = d.dates || [];',
'      if(dates.indexOf(todayStr)<0) dates.unshift(todayStr);',
'      sel.innerHTML = dates.map(function(d){return "<option value=\\""+d+"\\">"+d+"</option>";}).join("");',
'    }).catch(function(){});',
'  }',
'  function refreshLogs(){',
'    var date = document.getElementById("logDate").value;',
'    var level = document.getElementById("logLevel").value;',
'    var keyword = document.getElementById("logKeyword").value.trim();',
'    var qs = "tail=500&level="+encodeURIComponent(level);',
'    if(date) qs += "&date="+encodeURIComponent(date);',
'    if(keyword) qs += "&keyword="+encodeURIComponent(keyword);',
'    fetch("/admin/api/logs?"+qs).then(function(r){',
'      if(r.status===401){ location.reload(); return null; }',
'      return r.json();',
'    }).then(function(d){',
'      if(!d) return;',
'      var box = document.getElementById("logBox");',
'      var meta = document.getElementById("logMeta");',
'      meta.textContent = "日期: "+d.date+" · 共 "+d.total+" 条 · 显示末尾 "+d.lines.length+" 条";',
'      if(!d.lines.length){',
'        box.innerHTML = \'<div class="log-line" style="color:#6b7280">暂无日志记录</div>\';',
'        return;',
'      }',
'      box.innerHTML = d.lines.map(function(l){',
'        var cls = "log-line";',
'        if(/\\[ERROR\\]/.test(l)) cls += " error";',
'        else if(/\\[WARN\\]/.test(l)) cls += " warn";',
'        else cls += " info";',
'        return \'<div class="\'+cls+\'">\'+esc(l)+\'</div>\';',
'      }).join("");',
'      box.scrollTop = box.scrollHeight;',
'    }).catch(function(e){',
'      document.getElementById("logMeta").textContent = "加载失败: "+e.message;',
'    });',
'  }',
'  document.getElementById("logRefreshBtn").addEventListener("click", refreshLogs);',
'  document.getElementById("logLevel").addEventListener("change", refreshLogs);',
'  document.getElementById("logDate").addEventListener("change", refreshLogs);',
'  document.getElementById("logKeyword").addEventListener("keydown", function(e){ if(e.key==="Enter") refreshLogs(); });',
'  loadLogDates();',
'',
'  function refresh(){',
'    fetch(\'/admin/api/stats\').then(function(r){',
'      if(r.status===401){ location.reload(); return null; }',
'      return r.json();',
'    }).then(function(s){',
'      if(!s) return;',
'      document.getElementById(\'lastUpdate\').textContent = \'更新于 \'+fmtTime(Date.now());',
'      renderKpis(s);',
'      renderRooms(s);',
'      renderRecent(s);',
'      renderSingleRecent(s);',
'      renderSingleIps(s);',
'      renderTop(s);',
'    }).catch(function(e){',
'      document.getElementById(\'lastUpdate\').textContent = \'更新失败: \'+e.message;',
'    });',
'  }',
'  document.getElementById(\'logoutBtn\').addEventListener(\'click\', function(){',
'    fetch(\'/admin/logout\', { method:\'POST\' }).then(function(){ location.reload(); }).catch(function(){ location.reload(); });',
'  });',
'  refresh();',
'  setInterval(refresh, 3000);',
'</script>',
'</body>',
'</html>'
].join('\n');
