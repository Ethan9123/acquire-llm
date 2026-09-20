// ============================================================
// 并购 Acquire 全服排行榜
// 文件持久化存储（leaderboard.json），进程重启不丢失
// 不限模式与人数，仅按最终资产取前 10 名
// ============================================================

'use strict';

var fs = require('fs');
var path = require('path');
var logger = require('./logger.js').logger;

var DATA_FILE = path.resolve(__dirname, 'leaderboard.json');
var MAX_ENTRIES = 10;
var MAX_NAME_LEN = 16;

function Leaderboard() {
  this.entries = []; // [{name, score, mode, playerCount, date}]
  this._load();
}

// 从磁盘加载（文件不存在时初始化空数组）
Leaderboard.prototype._load = function () {
  try {
    var raw = fs.readFileSync(DATA_FILE, 'utf8');
    var data = JSON.parse(raw);
    if (Array.isArray(data)) {
      this.entries = data;
    }
  } catch (e) {
    this.entries = [];
  }
};

// 写入磁盘（同步写，数据量小可接受）
Leaderboard.prototype._save = function () {
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(this.entries, null, 2), 'utf8');
  } catch (e) {
    logger.error('排行榜写入失败: ' + e.message);
  }
};

// 返回当前榜单副本（已按分数降序）
Leaderboard.prototype.top = function () {
  return this.entries.slice();
};

// 判断给定分数是否能上榜
Leaderboard.prototype.qualifies = function (score) {
  if (this.entries.length < MAX_ENTRIES) return true;
  // 榜中最低分（entries 已降序，末尾最小）
  var min = this.entries[this.entries.length - 1].score;
  return score > min;
};

// 提交一条成绩。返回 {ok, rank} 或 {ok:false}
// entry: {name, score, mode, playerCount}
Leaderboard.prototype.submit = function (entry) {
  if (!entry || typeof entry.score !== 'number' || entry.score < 0) {
    return { ok: false, err: '无效成绩' };
  }
  var name = String(entry.name || '匿名').trim().slice(0, MAX_NAME_LEN);
  if (!name) name = '匿名';

  var record = {
    name: name,
    score: Math.floor(entry.score),
    mode: entry.mode === 'online' ? '联机' : '单机',
    playerCount: Math.max(2, Math.min(6, parseInt(entry.playerCount, 10) || 0)),
    isAI: !!entry.isAI,
    date: Date.now()
  };

  this.entries.push(record);
  // 按分数降序排序
  this.entries.sort(function (a, b) { return b.score - a.score; });
  // 仅保留前 10
  if (this.entries.length > MAX_ENTRIES) {
    this.entries.length = MAX_ENTRIES;
  }
  this._save();

  // 计算排名（1-based）
  var rank = -1;
  for (var i = 0; i < this.entries.length; i++) {
    if (this.entries[i] === record || (this.entries[i].name === record.name &&
        this.entries[i].score === record.score &&
        this.entries[i].date === record.date)) {
      rank = i + 1;
      break;
    }
  }
  return { ok: true, rank: rank };
};

module.exports = { Leaderboard: Leaderboard };
