// ============================================================
// 并购 Acquire 全服排行榜（分榜版）
// 文件持久化存储（leaderboard.json），进程重启不丢失
//
// 分榜维度：模式 × 对战人数
//   单机：3 / 4 / 5 / 6 人
//   联机：2 / 3 / 4 / 5 / 6 人
// 每榜独立保留前 20 名；仅收录真人成绩，AI 成绩不入榜。
//
// 存储格式 v2：{ version: 2, boards: { 'single:3': [entry...], ... } }
// 旧版 v1（纯数组单榜）在加载时自动迁移，迁移时剔除 AI 条目。
// ============================================================

'use strict';

var fs = require('fs');
var path = require('path');
var logger = require('./logger.js').logger;

// 数据文件路径：测试/运维可用 LEADERBOARD_FILE 覆盖
var DATA_FILE = process.env.LEADERBOARD_FILE
  ? path.resolve(process.env.LEADERBOARD_FILE)
  : path.resolve(__dirname, 'leaderboard.json');

var FORMAT_VERSION = 2;
var MAX_ENTRIES = 20;   // 每个分榜保留条数
var MAX_NAME_LEN = 16;
var MAX_SCORE = 500000; // 单机成绩合理性上限（服务端提交入口使用）

// 合法分榜：模式 -> 允许的对战人数
var BOARDS = {
  single: [3, 4, 5, 6],
  online: [2, 3, 4, 5, 6]
};

var RULE_MODES = { classic: true, tycoon: true };

function boardKey(mode, playerCount) {
  return mode + ':' + playerCount;
}

// 兼容旧数据里的中文模式名
function normalizeMode(mode) {
  if (mode === 'online' || mode === '联机') return 'online';
  if (mode === 'single' || mode === '单机') return 'single';
  return null;
}

function isValidBoard(mode, playerCount) {
  var counts = BOARDS[mode];
  return !!counts && counts.indexOf(playerCount) >= 0;
}

function normalizeName(name) {
  var n = String(name == null ? '' : name).trim().slice(0, MAX_NAME_LEN);
  return n || '匿名';
}

function byScoreDesc(a, b) {
  return b.score - a.score;
}

// 校验并规范化一条成绩；不合法返回 null
function normalizeEntry(raw) {
  if (!raw || typeof raw.score !== 'number' || !isFinite(raw.score) || raw.score < 0) {
    return null;
  }
  return {
    name: normalizeName(raw.name),
    score: Math.floor(raw.score),
    ruleMode: RULE_MODES[raw.ruleMode] ? raw.ruleMode : 'classic',
    date: typeof raw.date === 'number' && isFinite(raw.date) ? raw.date : Date.now()
  };
}

function Leaderboard(filePath) {
  this.file = filePath || DATA_FILE;
  this.boards = Object.create(null); // 'single:3' -> [entry]
  this._load();
}

// 从磁盘加载；v1 数组格式自动迁移到 v2 分榜
Leaderboard.prototype._load = function () {
  var raw;
  try {
    raw = fs.readFileSync(this.file, 'utf8');
  } catch (e) {
    this.boards = Object.create(null); // 文件不存在：空榜
    return;
  }
  var data;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    logger.error('排行榜数据解析失败，按空榜启动: ' + e.message);
    this.boards = Object.create(null);
    return;
  }
  if (Array.isArray(data)) {
    this.boards = this._migrateV1(data);
    this._save();
    logger.info('排行榜已从 v1 单榜迁移到 v2 分榜格式');
    return;
  }
  this.boards = Object.create(null);
  if (!data || !data.boards || typeof data.boards !== 'object') return;
  Object.keys(data.boards).forEach(function (key) {
    if (!Array.isArray(data.boards[key])) return;
    var parts = key.split(':');
    var mode = normalizeMode(parts[0]);
    var count = parseInt(parts[1], 10);
    if (!mode || !isValidBoard(mode, count)) return;
    var list = [];
    data.boards[key].forEach(function (e) {
      if (e && e.isAI) return; // 防御：AI 条目即使混入也不加载
      var rec = normalizeEntry(e);
      if (rec) list.push(rec);
    });
    list.sort(byScoreDesc);
    if (list.length > MAX_ENTRIES) list.length = MAX_ENTRIES;
    this.boards[boardKey(mode, count)] = list;
  }, this);
};

// v1 单榜数组 -> v2 分榜；AI 与非法条目丢弃
Leaderboard.prototype._migrateV1 = function (list) {
  var boards = Object.create(null);
  var dropped = 0;
  for (var i = 0; i < list.length; i++) {
    var e = list[i];
    if (!e || typeof e.score !== 'number' || !isFinite(e.score) || e.score < 0) { dropped++; continue; }
    if (e.isAI) { dropped++; continue; } // AI 成绩不再入榜
    var mode = normalizeMode(e.mode);
    var count = parseInt(e.playerCount, 10);
    if (!mode || !isValidBoard(mode, count)) { dropped++; continue; }
    var rec = normalizeEntry(e);
    if (!rec) { dropped++; continue; }
    var key = boardKey(mode, count);
    if (!boards[key]) boards[key] = [];
    boards[key].push(rec);
  }
  Object.keys(boards).forEach(function (key) {
    boards[key].sort(byScoreDesc);
    if (boards[key].length > MAX_ENTRIES) boards[key].length = MAX_ENTRIES;
  });
  if (dropped) logger.info('排行榜迁移丢弃 ' + dropped + ' 条 AI/无效成绩');
  return boards;
};

// 写入磁盘（同步写，数据量小可接受）
Leaderboard.prototype._save = function () {
  try {
    var payload = { version: FORMAT_VERSION, boards: this.boards };
    fs.writeFileSync(this.file, JSON.stringify(payload, null, 2), 'utf8');
  } catch (e) {
    logger.error('排行榜写入失败: ' + e.message);
  }
};

// 返回指定分榜的副本（已按分数降序）
Leaderboard.prototype.top = function (mode, playerCount) {
  var m = normalizeMode(mode);
  var c = parseInt(playerCount, 10);
  if (!m || !isValidBoard(m, c)) return [];
  var list = this.boards[boardKey(m, c)];
  return list ? list.slice() : [];
};

// 判断给定分数能否进入指定分榜；返回 {qualifies, rank}
// rank 为若能上榜时的名次（1-based），不上榜为 0
Leaderboard.prototype.qualifies = function (score, mode, playerCount) {
  var m = normalizeMode(mode);
  var c = parseInt(playerCount, 10);
  if (!m || !isValidBoard(m, c)) return { qualifies: false, rank: 0 };
  if (typeof score !== 'number' || !isFinite(score) || score < 0) {
    return { qualifies: false, rank: 0 };
  }
  var list = this.boards[boardKey(m, c)] || [];
  if (list.length >= MAX_ENTRIES && !(score > list[list.length - 1].score)) {
    return { qualifies: false, rank: 0 };
  }
  var rank = 1;
  for (var i = 0; i < list.length; i++) {
    if (list[i].score > score) rank++;
  }
  return { qualifies: true, rank: rank };
};

// 前端提交入口（单机成绩）：拒绝 AI 成绩与非法分榜
// entry: {name, score, mode, playerCount, ruleMode}
Leaderboard.prototype.submit = function (entry) {
  return this._add(entry, false);
};

// 服务端权威提交入口（联机成绩）：由服务端在 gameOver 时直接调用
Leaderboard.prototype.submitServerEntry = function (entry) {
  return this._add(entry, true);
};

Leaderboard.prototype._add = function (entry, trusted) {
  if (!entry || typeof entry.score !== 'number' || !isFinite(entry.score) || entry.score < 0) {
    return { ok: false, err: '无效成绩' };
  }
  if (!trusted && entry.isAI) {
    return { ok: false, err: 'AI 成绩不入榜' };
  }
  var mode = normalizeMode(entry.mode);
  if (!mode) return { ok: false, err: '无效模式' };
  var playerCount = parseInt(entry.playerCount, 10);
  if (!isValidBoard(mode, playerCount)) {
    return { ok: false, err: '无效对战人数' };
  }

  var record = normalizeEntry(entry);
  var key = boardKey(mode, playerCount);
  var list = this.boards[key];
  if (!list) list = this.boards[key] = [];

  // 榜已满且分数未超过末位：不入榜，也避免无意义的写盘
  if (list.length >= MAX_ENTRIES && record.score <= list[list.length - 1].score) {
    return { ok: false, err: '成绩未达入榜线', rank: 0 };
  }

  list.push(record);
  list.sort(byScoreDesc);
  if (list.length > MAX_ENTRIES) list.length = MAX_ENTRIES;
  this._save();

  var rank = -1;
  for (var i = 0; i < list.length; i++) {
    if (list[i] === record) { rank = i + 1; break; }
  }
  return { ok: true, rank: rank, mode: mode, playerCount: playerCount };
};

// 各分榜摘要（条数 + 榜首分），供前端了解哪些榜有数据
Leaderboard.prototype.summary = function () {
  var out = [];
  Object.keys(BOARDS).forEach(function (mode) {
    BOARDS[mode].forEach(function (count) {
      var list = this.boards[boardKey(mode, count)] || [];
      out.push({
        mode: mode,
        playerCount: count,
        entries: list.length,
        top: list.length ? list[0].score : null
      });
    }, this);
  }, this);
  return out;
};

module.exports = {
  Leaderboard: Leaderboard,
  BOARDS: BOARDS,
  MAX_ENTRIES: MAX_ENTRIES,
  MAX_SCORE: MAX_SCORE
};
