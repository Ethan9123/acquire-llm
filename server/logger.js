// ============================================================
// 并购 Acquire 运行日志
// 按日期轮转的文件日志，同时输出到 console
// 用于排查服务运行中出现的问题
// ============================================================

'use strict';

var fs = require('fs');
var path = require('path');

var LOG_DIR = path.resolve(__dirname, 'logs');
var MAX_LOG_DAYS = 7; // 保留最近 7 天的日志

// 日志级别
var LEVELS = { INFO: 'INFO', WARN: 'WARN', ERROR: 'ERROR' };
var LEVEL_ORDER = { INFO: 1, WARN: 2, ERROR: 3 };

// 确保日志目录存在
try {
  if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });
} catch (e) {
  console.error('创建日志目录失败:', e.message);
}

function Logger() {
  this.startDate = Date.now();
}

// 生成日期字符串（用于文件名）：YYYY-MM-DD
Logger.prototype._dateStr = function (d) {
  function p(n) { return n < 10 ? '0' + n : n; }
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
};

// 生成完整时间戳：YYYY-MM-DD HH:mm:ss.SSS
Logger.prototype._timeStr = function (d) {
  function p(n) { return n < 10 ? '0' + n : n; }
  function p3(n) { return n < 10 ? '00' + n : (n < 100 ? '0' + n : n); }
  return this._dateStr(d) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()) + '.' + p3(d.getMilliseconds());
};

// 当前日志文件路径
Logger.prototype._logFile = function () {
  return path.join(LOG_DIR, this._dateStr(new Date()) + '.log');
};

// 写入一条日志
Logger.prototype._write = function (level, msg) {
  var line = '[' + this._timeStr(new Date()) + '] [' + level + '] ' + msg;
  // 输出到 console
  if (level === LEVELS.ERROR) console.error(line);
  else if (level === LEVELS.WARN) console.warn(line);
  else console.log(line);
  // 写入文件（忽略错误避免日志本身导致服务崩溃）
  try {
    fs.appendFileSync(this._logFile(), line + '\n', 'utf8');
  } catch (e) {
    console.error('写入日志文件失败:', e.message);
  }
};

Logger.prototype.info = function (msg) { this._write(LEVELS.INFO, msg); };
Logger.prototype.warn = function (msg) { this._write(LEVELS.WARN, msg); };
Logger.prototype.error = function (msg) { this._write(LEVELS.ERROR, msg); };

// 读取指定日期的日志（按级别和关键词筛选）
// opts: { date, minLevel, keyword, tail }
Logger.prototype.read = function (opts) {
  opts = opts || {};
  var date = opts.date || this._dateStr(new Date());
  var minLevel = opts.minLevel || 'INFO';
  var keyword = opts.keyword ? String(opts.keyword).toLowerCase() : null;
  var tail = opts.tail || 500;
  var file = path.join(LOG_DIR, date + '.log');
  if (!fs.existsSync(file)) return { lines: [], total: 0, date: date };
  var content;
  try {
    content = fs.readFileSync(file, 'utf8');
  } catch (e) {
    return { lines: [], total: 0, date: date, error: e.message };
  }
  var allLines = content.split('\n').filter(function (l) { return l.length > 0; });
  var minOrder = LEVEL_ORDER[minLevel] || 1;
  var filtered = allLines.filter(function (l) {
    // 级别过滤
    var m = l.match(/\[(INFO|WARN|ERROR)\]/);
    if (m && (LEVEL_ORDER[m[1]] || 0) < minOrder) return false;
    // 关键词过滤
    if (keyword && l.toLowerCase().indexOf(keyword) < 0) return false;
    return true;
  });
  var start = Math.max(0, filtered.length - tail);
  return { lines: filtered.slice(start), total: filtered.length, date: date };
};

// 列出可用的日志日期（降序）
Logger.prototype.listDates = function () {
  var dates = [];
  try {
    var files = fs.readdirSync(LOG_DIR);
    files.forEach(function (f) {
      if (/^\d{4}-\d{2}-\d{2}\.log$/.test(f)) {
        dates.push(f.replace(/\.log$/, ''));
      }
    });
    dates.sort().reverse();
  } catch (e) {}
  return dates;
};

// 清理超过 MAX_LOG_DAYS 天的旧日志
Logger.prototype.cleanup = function () {
  var now = Date.now();
  var maxAge = MAX_LOG_DAYS * 24 * 60 * 60 * 1000;
  try {
    var files = fs.readdirSync(LOG_DIR);
    files.forEach(function (f) {
      if (!/^\d{4}-\d{2}-\d{2}\.log$/.test(f)) return;
      var fp = path.join(LOG_DIR, f);
      try {
        var stat = fs.statSync(fp);
        if (now - stat.mtime.getTime() > maxAge) {
          fs.unlinkSync(fp);
        }
      } catch (e) {}
    });
  } catch (e) {}
};

// 全局单例，供各模块直接使用
var logger = new Logger();

module.exports = { Logger: Logger, logger: logger, LOG_DIR: LOG_DIR, LEVELS: LEVELS };
