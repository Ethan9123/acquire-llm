// ============================================================
// 并购 Acquire MySQL 数据库连接池
// 提供建表初始化与 fire-and-forget 写入接口
// 所有连接参数必须通过环境变量显式提供（详见 README 环境变量表）
// 没有可用数据库时可用 SKIP_STATS=1 跳过初始化，游戏本体与排行榜不受影响
// ============================================================

'use strict';

var mysql = require('mysql2/promise');
var logger = require('./logger.js').logger;

// 数据库连接配置（全部走环境变量；密码不给默认值，避免误泄漏）
var DB_CONFIG = {
  host: process.env.DB_HOST || '127.0.0.1',
  port: parseInt(process.env.DB_PORT, 10) || 3306,
  user: process.env.DB_USER || 'acquire',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'acquire',
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  charset: 'utf8mb4'
};

var pool = mysql.createPool(DB_CONFIG);

// 建表初始化（幂等，安全重复调用）
async function init() {
  var conn = await pool.getConnection();
  try {
    // 对局记录表（联机 + 单机统一存储）
    await conn.execute(
      'CREATE TABLE IF NOT EXISTS game_records (' +
      '  id BIGINT AUTO_INCREMENT PRIMARY KEY,' +
      '  type VARCHAR(10) NOT NULL DEFAULT \'online\',' +
      '  room_code VARCHAR(10) DEFAULT NULL,' +
      '  started_at BIGINT NOT NULL,' +
      '  ended_at BIGINT DEFAULT NULL,' +
      '  duration_sec INT DEFAULT 0,' +
      '  player_count INT DEFAULT 0,' +
      '  human_count INT DEFAULT 0,' +
      '  mode VARCHAR(20) DEFAULT NULL,' +
      '  ip VARCHAR(45) DEFAULT NULL,' +
      '  ranking TEXT DEFAULT NULL,' +
      '  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,' +
      '  INDEX idx_type_ended (type, ended_at DESC),' +
      '  INDEX idx_created (created_at DESC)' +
      ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4'
    );
    // 玩家昵称表
    await conn.execute(
      'CREATE TABLE IF NOT EXISTS players (' +
      '  id INT AUTO_INCREMENT PRIMARY KEY,' +
      '  name VARCHAR(16) NOT NULL,' +
      '  first_seen BIGINT NOT NULL,' +
      '  last_seen BIGINT NOT NULL,' +
      '  games INT NOT NULL DEFAULT 0,' +
      '  UNIQUE KEY uk_name (name)' +
      ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4'
    );
    // 单机玩家 IP 聚合表
    await conn.execute(
      'CREATE TABLE IF NOT EXISTS single_ips (' +
      '  id INT AUTO_INCREMENT PRIMARY KEY,' +
      '  ip VARCHAR(45) NOT NULL,' +
      '  count INT NOT NULL DEFAULT 0,' +
      '  first_seen BIGINT NOT NULL,' +
      '  last_seen BIGINT NOT NULL,' +
      '  UNIQUE KEY uk_ip (ip)' +
      ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4'
    );
    // 累计计数器表（k-v 结构）
    await conn.execute(
      'CREATE TABLE IF NOT EXISTS stats_meta (' +
      '  k VARCHAR(64) PRIMARY KEY,' +
      '  v BIGINT NOT NULL DEFAULT 0' +
      ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4'
    );
    logger.info('数据库表初始化完成');
  } finally {
    conn.release();
  }
}

// fire-and-forget 写入：错误仅记日志，不阻塞调用方
function exec(sql, params) {
  if (process.env.SKIP_STATS === '1') return Promise.resolve();
  return pool.execute(sql, params || []).catch(function (e) {
    logger.error('数据库写入失败: ' + e.message + ' SQL=' + sql);
  });
}

module.exports = { pool: pool, init: init, exec: exec };
