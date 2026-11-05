// ============================================================
// 分榜排行榜单元测试（纯逻辑，不依赖服务端与数据库）
// 运行：node test_leaderboard.js
// ============================================================

'use strict';

var fs = require('fs');
var os = require('os');
var path = require('path');
var Leaderboard = require('./server/leaderboard.js').Leaderboard;

var pass = 0, fail = 0;
function ok(cond, msg) {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.log('  ✗ ' + msg); }
}

var tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acq-lb-'));
var dataFile = path.join(tmpDir, 'leaderboard.json');

console.log('排行榜分榜单测');

// ---------- 1. 空榜 ----------
var lb = new Leaderboard(dataFile);
ok(lb.top('single', 3).length === 0, '初始空榜：单机 3 人无记录');
ok(lb.qualifies(1000, 'single', 3).qualifies === true, '空榜任意正分都可上榜');
ok(lb.qualifies(1000, 'single', 3).rank === 1, '空榜上榜名次为第 1');

// ---------- 2. 分桶隔离 ----------
var r1 = lb.submit({ name: '甲', score: 30000, mode: 'single', playerCount: 3 });
ok(r1.ok && r1.rank === 1, '单机 3 人提交成功并排第 1');
lb.submit({ name: '乙', score: 40000, mode: 'single', playerCount: 4 });
lb.submit({ name: '丙', score: 50000, mode: 'online', playerCount: 3 });
ok(lb.top('single', 3).length === 1 && lb.top('single', 3)[0].name === '甲', '单机 3 人榜只含本桶记录');
ok(lb.top('single', 4).length === 1 && lb.top('single', 4)[0].name === '乙', '单机 4 人榜独立');
ok(lb.top('online', 3).length === 1 && lb.top('online', 3)[0].name === '丙', '联机 3 人榜独立');
ok(lb.top('online', 4).length === 0, '未提交的联机 4 人榜为空');

// ---------- 3. AI 成绩拒绝 ----------
var rAI = lb.submit({ name: 'AI资本', score: 99000, mode: 'single', playerCount: 3, isAI: true });
ok(rAI.ok === false, '前端提交 AI 成绩被拒绝');
ok(lb.top('single', 3).length === 1, 'AI 成绩未污染榜单');
var rAI2 = lb.submitServerEntry({ name: 'AI资本', score: 99000, mode: 'online', playerCount: 3, isAI: true });
ok(rAI2.ok === true, '服务端可信入口不拦截 AI 标记（由调用方过滤）');

// ---------- 4. 非法分榜拒绝 ----------
ok(lb.submit({ name: 'x', score: 1000, mode: 'single', playerCount: 2 }).ok === false, '单机 2 人不是合法分榜');
ok(lb.submit({ name: 'x', score: 1000, mode: 'single', playerCount: 7 }).ok === false, '单机 7 人不是合法分榜');
ok(lb.submit({ name: 'x', score: 1000, mode: 'online', playerCount: 1 }).ok === false, '联机 1 人不是合法分榜');
ok(lb.submit({ name: 'x', score: 1000, mode: 'unknown', playerCount: 3 }).ok === false, '未知模式被拒绝');
ok(lb.submit({ name: 'x', score: -1, mode: 'single', playerCount: 3 }).ok === false, '负分被拒绝');
ok(lb.qualifies(1000, 'single', 2).qualifies === false, '非法分榜一律不可上榜');

// ---------- 5. 每榜 top 20 截断 ----------
var capFile = path.join(tmpDir, 'cap.json');
var lbCap = new Leaderboard(capFile);
for (var i = 1; i <= 25; i++) {
  lbCap.submit({ name: 'P' + i, score: i * 1000, mode: 'single', playerCount: 4 });
}
var capTop = lbCap.top('single', 4);
ok(capTop.length === 20, '每榜最多保留 20 条');
ok(capTop[0].score === 25000 && capTop[19].score === 6000, '保留分数最高的 20 条');
var low = lbCap.submit({ name: '低分', score: 5500, mode: 'single', playerCount: 4 });
ok(low.ok === false && low.rank === 0, '未达入榜线的成绩被拒绝且不写盘');

// ---------- 6. qualifies 名次与满榜判定 ----------
var q1 = lbCap.qualifies(30000, 'single', 4);
ok(q1.qualifies === true && q1.rank === 1, '超过榜首的分数名次为第 1');
var q2 = lbCap.qualifies(6500, 'single', 4);
ok(q2.qualifies === true && q2.rank === 20, '压线分数名次计算正确（第 20）');
ok(lbCap.qualifies(6000, 'single', 4).qualifies === false, '与末位同分不能上榜（严格大于）');
ok(lbCap.qualifies(5000, 'single', 4).qualifies === false, '低于末位不能上榜');

// ---------- 7. 持久化 ----------
var rScore = lb.submit({ name: '持久', score: 77777, mode: 'single', playerCount: 5 });
ok(rScore.ok && rScore.rank === 1, '单机 5 人提交成功');
var lbReload = new Leaderboard(dataFile);
ok(lbReload.top('single', 5).length === 1 && lbReload.top('single', 5)[0].name === '持久',
   '重新实例化后数据从磁盘恢复');
ok(lbReload.top('single', 3).length === 1, '恢复后其他分榜同样保持');

// ---------- 8. 名称规范化与 ruleMode ----------
var rName = lb.submit({ name: '  十二个字的超长玩家昵称甲乙丙丁戊己庚辛  ', score: 12345,
                        mode: 'online', playerCount: 5, ruleMode: 'tycoon' });
ok(rName.ok, '带 ruleMode 的联机成绩可提交');
var nameEntry = lb.top('online', 5)[0];
ok(nameEntry.name.length === 16, '昵称截断到 16 字');
ok(nameEntry.ruleMode === 'tycoon', '大亨模式标记保留');
var rAnon = lb.submit({ name: '   ', score: 100, mode: 'online', playerCount: 6 });
ok(rAnon.ok && lb.top('online', 6)[0].name === '匿名', '空昵称回退为匿名');

// ---------- 9. v1 单榜数据迁移 ----------
var v1File = path.join(tmpDir, 'v1.json');
fs.writeFileSync(v1File, JSON.stringify([
  { name: '老玩家', score: 65100, mode: '单机', playerCount: 3, date: 1786047559512 },
  { name: 'IDG资本', score: 33100, mode: '单机', playerCount: 3, isAI: true, date: 1786094650232 },
  { name: '联机甲', score: 28000, mode: '联机', playerCount: 4, date: 1786094651985 },
  { name: '单机2人', score: 20000, mode: '单机', playerCount: 2, date: 1786094651985 },
  { name: '坏数据', score: -5, mode: '单机', playerCount: 3, date: 1786094651985 }
]), 'utf8');
var lbV1 = new Leaderboard(v1File);
ok(lbV1.top('single', 3).length === 1 && lbV1.top('single', 3)[0].name === '老玩家',
   'v1 迁移：真人单机记录进入 single:3');
ok(lbV1.top('single', 3).every(function (e) { return e.name !== 'IDG资本'; }),
   'v1 迁移：AI 条目被剔除');
ok(lbV1.top('online', 4).length === 1 && lbV1.top('online', 4)[0].name === '联机甲',
   'v1 迁移：中文「联机」正确映射到 online:4');
ok(lbV1.top('single', 2).length === 0, 'v1 迁移：非法人数桶不创建');
var savedV1 = JSON.parse(fs.readFileSync(v1File, 'utf8'));
ok(savedV1.version === 2 && !!savedV1.boards['single:3'], 'v1 迁移后立即回写为 v2 格式');

// ---------- 10. summary ----------
var sum = lb.summary();
ok(sum.length === 9, 'summary 覆盖 9 个分榜（单机 4 + 联机 5）');
var s53 = sum.filter(function (b) { return b.mode === 'single' && b.playerCount === 5; })[0];
ok(s53 && s53.entries === 1 && s53.top === 77777, 'summary 返回条数与榜首分');

// 清理
try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}

console.log('\n结果：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail > 0 ? 1 : 0);
