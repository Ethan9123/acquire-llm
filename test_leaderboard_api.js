// ============================================================
// 分榜排行榜 API 集成测试
// 真实启动 server（SKIP_STATS=1 免数据库），用 HTTP + WebSocket 验证：
//   - 分榜 GET / qualify / submit
//   - 联机成绩仅接受服务端权威记录
//   - 单机提交 IP 限频
//   - 联机对局结束自动写入 online 分榜
// 运行：node test_leaderboard_api.js
// ============================================================

'use strict';

var fs = require('fs');
var os = require('os');
var path = require('path');
var http = require('http');
var spawn = require('child_process').spawn;
var WebSocket = require('ws');

var ROOT = __dirname;
var PORT = 18000 + Math.floor(Math.random() * 1000);
var tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acq-lb-api-'));
var lbFile = path.join(tmpDir, 'leaderboard.json');

var pass = 0, fail = 0;
function ok(cond, msg) {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.log('  ✗ ' + msg); }
}

var server = null;
var sockets = [];

// ---------- HTTP 工具 ----------
function request(method, urlPath, bodyObj) {
  return new Promise(function (resolve, reject) {
    var data = bodyObj == null ? null : JSON.stringify(bodyObj);
    var headers = {};
    if (data != null) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(data);
    }
    var req = http.request({
      host: '127.0.0.1', port: PORT, path: urlPath, method: method, headers: headers
    }, function (res) {
      var chunks = [];
      res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () {
        var text = Buffer.concat(chunks).toString('utf8');
        var json = null;
        try { json = JSON.parse(text); } catch (e) { /* 非 JSON */ }
        resolve({ status: res.statusCode, json: json, text: text });
      });
    });
    req.on('error', reject);
    if (data != null) req.write(data);
    req.end();
  });
}

function getJson(urlPath) { return request('GET', urlPath); }
function postJson(urlPath, body) { return request('POST', urlPath, body); }

function delay(ms) {
  return new Promise(function (r) { setTimeout(r, ms); });
}

async function waitHttpUp(timeoutMs) {
  var deadline = Date.now() + (timeoutMs || 10000);
  while (Date.now() < deadline) {
    try {
      var r = await getJson('/');
      if (r.status === 200) return true;
    } catch (e) { /* 尚未监听 */ }
    await delay(150);
  }
  return false;
}

// ---------- WebSocket 工具 ----------
function wsConnect() {
  return new Promise(function (resolve, reject) {
    var ws = new WebSocket('ws://127.0.0.1:' + PORT + '/ws');
    sockets.push(ws);
    ws.on('open', function () { resolve(ws); });
    ws.on('error', reject);
  });
}

function waitMsg(ws, type, timeoutMs) {
  return new Promise(function (resolve, reject) {
    var timer = setTimeout(function () {
      ws.off('message', onMsg);
      reject(new Error('等待消息超时: ' + type));
    }, timeoutMs || 5000);
    function onMsg(raw) {
      var msg = null;
      try { msg = JSON.parse(raw.toString()); } catch (e) { return; }
      if (msg && msg.type === type) {
        clearTimeout(timer);
        ws.off('message', onMsg);
        resolve(msg);
      }
    }
    ws.on('message', onMsg);
  });
}

// 先挂监听再发送，避免消息早于监听到达
async function sendAndWait(ws, payload, expectType) {
  var p = waitMsg(ws, expectType);
  ws.send(JSON.stringify(payload));
  return p;
}

// ---------- 启动 / 清理 ----------
function startServer() {
  server = spawn(process.execPath, [path.join(ROOT, 'server', 'server.js')], {
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      PORT: String(PORT),
      SKIP_STATS: '1',          // 不依赖 MySQL
      SKIP_MODEL_REFRESH: '1',  // 不联网抓取排行榜素材
      LEADERBOARD_FILE: lbFile  // 使用临时榜单文件
    }),
    stdio: ['ignore', 'ignore', 'ignore']
  });
}

function stopServer() {
  sockets.forEach(function (ws) { try { ws.close(); } catch (e) {} });
  if (server) { try { server.kill(); } catch (e) {} }
}

async function main() {
  console.log('排行榜 API 集成测试 (PORT=' + PORT + ')');
  startServer();
  if (!await waitHttpUp()) throw new Error('服务端启动失败');

  // ---------- 1. 摘要与空榜 ----------
  var r = await getJson('/api/leaderboard');
  ok(r.status === 200 && r.json && r.json.ok === true, 'GET 无参数返回成功');
  ok(Array.isArray(r.json.summary) && r.json.summary.length === 9, '摘要覆盖 9 个分榜');
  ok(r.json.maxEntries === 20, '摘要返回每榜条数上限 20');

  r = await getJson('/api/leaderboard?mode=single&count=3');
  ok(r.status === 200 && r.json.entries.length === 0, '单机 3 人榜初始为空');

  // ---------- 2. qualify / submit ----------
  r = await postJson('/api/leaderboard/qualify', { score: 50000, mode: 'single', playerCount: 3 });
  ok(r.status === 200 && r.json.qualifies === true && r.json.rank === 1, '空榜 qualify 可上榜且名次第 1');

  r = await postJson('/api/leaderboard/submit',
    { name: '测试甲', score: 50000, mode: 'single', playerCount: 3, ruleMode: 'tycoon' });
  ok(r.status === 200 && r.json.ok === true && r.json.rank === 1, '单机成绩提交成功');

  r = await getJson('/api/leaderboard?mode=single&count=3');
  var e = r.json.entries[0];
  ok(r.json.entries.length === 1 && e.name === '测试甲' && e.score === 50000, '单机 3 人榜出现该成绩');
  ok(e.ruleMode === 'tycoon' && typeof e.date === 'number', '规则变体与时间戳被保留');

  r = await getJson('/api/leaderboard?mode=single&count=4');
  ok(r.json.entries.length === 0, '其他人数分榜未受影响');

  // ---------- 3. 非法请求 ----------
  r = await postJson('/api/leaderboard/submit',
    { name: '作弊者', score: 99999, mode: 'online', playerCount: 3 });
  ok(r.status === 403 && r.json.ok === false, '联机成绩客户端提交被拒绝 (403)');

  r = await postJson('/api/leaderboard/submit',
    { name: 'x', score: 1000, mode: 'single', playerCount: 2 });
  ok(r.status === 400, '单机 2 人提交被拒绝 (400)');

  r = await postJson('/api/leaderboard/submit',
    { name: 'x', score: 600000, mode: 'single', playerCount: 3 });
  ok(r.status === 400, '超出合理性上限的分数被拒绝 (400)');

  r = await postJson('/api/leaderboard/qualify', { score: 1000, mode: 'single', playerCount: 9 });
  ok(r.status === 400, 'qualify 非法人数被拒绝 (400)');

  r = await getJson('/api/leaderboard?mode=double&count=3');
  ok(r.status === 400, 'GET 非法模式被拒绝 (400)');

  // ---------- 4. 单机提交限频（每 IP 每小时 20 次） ----------
  var accepted = 0, limited = null;
  for (var i = 0; i < 25; i++) {
    r = await postJson('/api/leaderboard/submit',
      { name: '限频' + i, score: 1000 + i, mode: 'single', playerCount: 3 });
    if (r.status === 200) accepted++;
    else if (r.status === 429) { limited = r; break; }
  }
  // 前面已有 1 次成功提交，合计 20 次后触发限流
  ok(accepted === 19 && limited && limited.json.ok === false, '第 20 次之后的提交触发 429 限频');

  r = await getJson('/api/leaderboard?mode=single&count=3');
  ok(r.json.entries.length === 20, '单机 3 人榜保持 20 条上限');

  // ---------- 5. 联机对局：服务端权威写入 ----------
  var a = await wsConnect();
  var b = await wsConnect();
  await sendAndWait(a, { type: 'hello', name: '联机甲' }, 'hello_ack');
  await sendAndWait(b, { type: 'hello', name: '联机乙' }, 'hello_ack');

  var created = await sendAndWait(a, { type: 'create_room', mode: 'classic' }, 'room_created');
  var code = created.code;
  ok(!!code, '创建房间成功 code=' + code);

  var joined = await sendAndWait(b, { type: 'join_room', code: code }, 'joined');
  ok(joined.seat === 1, '第二名玩家入座 seat=1');

  // 房主开始对局（2 人局）
  var gameStart = waitMsg(a, 'game_start');
  a.send(JSON.stringify({ type: 'start_game' }));
  await gameStart;
  ok(true, '两名真人开始 2 人联机对局');

  // 乙离开（对局中标记离线），房主强制结束 → 触发服务端权威入榜
  b.send(JSON.stringify({ type: 'leave_room' }));
  await delay(300);
  a.send(JSON.stringify({ type: 'abort_game' }));

  var onlineEntries = [];
  for (var t = 0; t < 20; t++) {
    var res = await getJson('/api/leaderboard?mode=online&count=2');
    onlineEntries = res.json.entries || [];
    if (onlineEntries.length >= 2) break;
    await delay(150);
  }
  var names = onlineEntries.map(function (x) { return x.name; }).sort();
  var expectNames = ['联机甲', '联机乙'].sort();
  ok(onlineEntries.length === 2, '联机 2 人榜写入 2 条真人成绩');
  ok(names.join(',') === expectNames.join(','), '上榜玩家与座位昵称一致');
  ok(onlineEntries.every(function (x) { return x.ruleMode === 'classic'; }), '联机成绩携带房间规则变体');
  ok(onlineEntries.every(function (x) { return x.score > 0; }), '联机成绩为服务端结算后的资产');

  // ---------- 6. 摘要反映各桶条数 ----------
  r = await getJson('/api/leaderboard');
  var s3 = r.json.summary.filter(function (x) { return x.mode === 'single' && x.playerCount === 3; })[0];
  var o2 = r.json.summary.filter(function (x) { return x.mode === 'online' && x.playerCount === 2; })[0];
  ok(s3.entries === 20, '摘要：单机 3 人榜 20 条');
  ok(o2.entries === 2, '摘要：联机 2 人榜 2 条');

  console.log('\n结果：' + pass + ' 通过，' + fail + ' 失败');
}

main().then(function () {
  stopServer();
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
  process.exit(fail > 0 ? 1 : 0);
}).catch(function (err) {
  console.error('  ✗ 测试异常: ' + err.message);
  stopServer();
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
  process.exit(1);
});
