// ============================================================
// 并购 Acquire 后台统计
// 收集会话/房间/对局/玩家时长等指标，供 /admin 后台展示
// 数据持久化到 MySQL，进程重启后从数据库恢复
// ============================================================

'use strict';

var db = require('./db.js');
var logger = require('./logger.js').logger;

function Stats() {
  this.startedAt = Date.now();
  this.totalConnections = 0;          // 累计 WebSocket 连接数
  this.totalGamesStarted = 0;         // 累计开始的联机对局数
  this.totalGamesEnded = 0;           // 累计结束的联机对局数
  this.totalPlaySeconds = 0;          // 累计联机对局时长（秒，按对局计）
  this.peakConcurrentPlayers = 0;     // 同时在线真人峰值
  this.uniquePlayerNames = Object.create(null); // name -> { firstSeen, lastSeen, games }
  this.activeGames = [];              // 进行中联机对局: { code, startedAt, players, humanCount }
  this.recentGames = [];              // 最近 50 条已结束联机对局
  // 单机 vs AI 模式统计
  this.totalSingleGames = 0;          // 累计单机对局数
  this.totalSinglePlaySeconds = 0;    // 累计单机对局时长（秒）
  this.recentSingleGames = [];        // 最近 100 条单机对局记录
  this.singlePlayerIps = Object.create(null); // ip -> { count, firstSeen, lastSeen }
}

// 从数据库加载历史数据（进程重启后恢复）
Stats.prototype.init = async function () {
  var self = this;
  await db.init();

  // 加载累计计数器
  var metaRows = (await db.pool.execute('SELECT k, v FROM stats_meta'))[0];
  metaRows.forEach(function (row) {
    switch (row.k) {
      case 'totalConnections': self.totalConnections = row.v; break;
      case 'totalGamesStarted': self.totalGamesStarted = row.v; break;
      case 'totalGamesEnded': self.totalGamesEnded = row.v; break;
      case 'totalPlaySeconds': self.totalPlaySeconds = row.v; break;
      case 'peakConcurrentPlayers': self.peakConcurrentPlayers = row.v; break;
      case 'totalSingleGames': self.totalSingleGames = row.v; break;
      case 'totalSinglePlaySeconds': self.totalSinglePlaySeconds = row.v; break;
    }
  });

  // 加载玩家记录
  var playerRows = (await db.pool.execute('SELECT name, first_seen, last_seen, games FROM players'))[0];
  playerRows.forEach(function (row) {
    self.uniquePlayerNames[row.name] = {
      firstSeen: row.first_seen,
      lastSeen: row.last_seen,
      games: row.games
    };
  });

  // 加载最近 50 条联机对局（ended_at DESC，与 unshift 顺序一致）
  var gameRows = (await db.pool.execute(
    'SELECT room_code, started_at, ended_at, duration_sec, human_count, ranking ' +
    'FROM game_records WHERE type = ? ORDER BY ended_at DESC LIMIT 50',
    ['online']
  ))[0];
  gameRows.forEach(function (row) {
    self.recentGames.push({
      code: row.room_code,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      durationSec: row.duration_sec,
      humanCount: row.human_count,
      ranking: row.ranking ? JSON.parse(row.ranking) : null
    });
  });

  // 加载最近 100 条单机对局
  var singleRows = (await db.pool.execute(
    'SELECT started_at, ended_at, duration_sec, player_count, ip, ranking ' +
    'FROM game_records WHERE type = ? ORDER BY ended_at DESC LIMIT 100',
    ['single']
  ))[0];
  singleRows.forEach(function (row) {
    self.recentSingleGames.push({
      startedAt: row.started_at,
      endedAt: row.ended_at,
      durationSec: row.duration_sec,
      playerCount: row.player_count,
      ip: row.ip,
      ranking: row.ranking ? JSON.parse(row.ranking) : null
    });
  });

  // 加载单机 IP 聚合
  var ipRows = (await db.pool.execute('SELECT ip, count, first_seen, last_seen FROM single_ips'))[0];
  ipRows.forEach(function (row) {
    self.singlePlayerIps[row.ip] = {
      count: row.count,
      firstSeen: row.first_seen,
      lastSeen: row.last_seen
    };
  });

  logger.info('统计数据已从数据库恢复: 玩家=' + Object.keys(self.uniquePlayerNames).length +
    ' 联机对局=' + self.totalGamesEnded + ' 单机对局=' + self.totalSingleGames);
};

// 新 WebSocket 连接建立
Stats.prototype.onConnect = function () {
  this.totalConnections++;
  db.exec(
    'INSERT INTO stats_meta (k, v) VALUES (?, 1) ON DUPLICATE KEY UPDATE v = v + 1',
    ['totalConnections']
  );
};

// 看到某个玩家昵称（创建/加入房间时）
Stats.prototype.onPlayerSeen = function (name) {
  if (!name) return;
  var now = Date.now();
  if (!this.uniquePlayerNames[name]) {
    this.uniquePlayerNames[name] = { firstSeen: now, lastSeen: now, games: 0 };
    db.exec(
      'INSERT INTO players (name, first_seen, last_seen, games) VALUES (?, ?, ?, 0) ON DUPLICATE KEY UPDATE last_seen = ?',
      [name, now, now, now]
    );
  } else {
    this.uniquePlayerNames[name].lastSeen = now;
    db.exec('UPDATE players SET last_seen = ? WHERE name = ?', [now, name]);
  }
};

// 对局开始
Stats.prototype.onGameStart = function (room) {
  this.totalGamesStarted++;
  db.exec(
    'INSERT INTO stats_meta (k, v) VALUES (?, 1) ON DUPLICATE KEY UPDATE v = v + 1',
    ['totalGamesStarted']
  );
  var self = this;
  var players = room.seats.map(function (s) {
    return { name: s.name, isAI: s.isAI };
  });
  players.forEach(function (p) {
    if (!p.isAI && self.uniquePlayerNames[p.name]) {
      self.uniquePlayerNames[p.name].games++;
      db.exec(
        'UPDATE players SET games = games + 1, last_seen = ? WHERE name = ?',
        [Date.now(), p.name]
      );
    }
  });
  this.activeGames.push({
    code: room.code,
    startedAt: Date.now(),
    players: players,
    humanCount: room.humanCount()
  });
};

// 对局结束（gameOver 触发时调用）
Stats.prototype.onGameEnd = function (room) {
  var now = Date.now();
  for (var i = 0; i < this.activeGames.length; i++) {
    if (this.activeGames[i].code === room.code) {
      var rec = this.activeGames[i];
      rec.endedAt = now;
      rec.durationSec = Math.floor((now - rec.startedAt) / 1000);
      this.totalPlaySeconds += rec.durationSec;
      // 抓取最终排名
      if (room.game && room.game.game && room.game.game.ranking) {
        rec.ranking = room.game.game.ranking.map(function (p) {
          return { name: p.name, cash: p.cash, isAI: p.isAI };
        });
      }
      this.activeGames.splice(i, 1);
      rec.playerCount = room.seats ? room.seats.length : 0;
      this.recentGames.unshift(rec);
      if (this.recentGames.length > 50) this.recentGames.length = 50;

      // 持久化对局记录
      db.exec(
        'INSERT INTO stats_meta (k, v) VALUES (?, ?) ON DUPLICATE KEY UPDATE v = v + VALUES(v)',
        ['totalPlaySeconds', rec.durationSec]
      );
      db.exec(
        'INSERT INTO game_records (type, room_code, started_at, ended_at, duration_sec, player_count, human_count, mode, ranking) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        ['online', rec.code, rec.startedAt, rec.endedAt, rec.durationSec, rec.playerCount, rec.humanCount,
         room.mode || 'classic', rec.ranking ? JSON.stringify(rec.ranking) : null]
      );
      break;
    }
  }
  this.totalGamesEnded++;
  db.exec(
    'INSERT INTO stats_meta (k, v) VALUES (?, 1) ON DUPLICATE KEY UPDATE v = v + 1',
    ['totalGamesEnded']
  );
};

// 单机 vs AI 对局上报（前端游戏结束时 POST 调用）
// payload: { startedAt, endedAt, durationSec, playerCount, ranking:[{name,cash,isAI}] }
// ip: 客户端 IP（服务端读取，不信任前端）
Stats.prototype.onSingleGameReport = function (payload, ip) {
  if (!payload) return;
  var now = Date.now();
  var startedAt = payload.startedAt || now;
  var endedAt = payload.endedAt || now;
  var durationSec = (payload.durationSec != null)
    ? payload.durationSec
    : Math.max(0, Math.floor((endedAt - startedAt) / 1000));
  var playerCount = payload.playerCount || 0;
  var ranking = Array.isArray(payload.ranking) ? payload.ranking.map(function (p) {
    return { name: p.name, cash: p.cash, isAI: !!p.isAI };
  }) : [];

  this.totalSingleGames++;
  this.totalSinglePlaySeconds += durationSec;

  var rec = {
    startedAt: startedAt,
    endedAt: endedAt,
    durationSec: durationSec,
    playerCount: playerCount,
    ranking: ranking,
    ip: ip || null,
    reportedAt: now
  };
  this.recentSingleGames.unshift(rec);
  if (this.recentSingleGames.length > 100) this.recentSingleGames.length = 100;

  // 持久化
  db.exec(
    'INSERT INTO stats_meta (k, v) VALUES (?, 1) ON DUPLICATE KEY UPDATE v = v + 1',
    ['totalSingleGames']
  );
  db.exec(
    'INSERT INTO stats_meta (k, v) VALUES (?, ?) ON DUPLICATE KEY UPDATE v = v + VALUES(v)',
    ['totalSinglePlaySeconds', durationSec]
  );
  db.exec(
    'INSERT INTO game_records (type, started_at, ended_at, duration_sec, player_count, ip, ranking) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?)',
    ['single', startedAt, endedAt, durationSec, playerCount, ip || null,
     ranking.length ? JSON.stringify(ranking) : null]
  );

  // IP 聚合统计
  if (ip) {
    if (!this.singlePlayerIps[ip]) {
      this.singlePlayerIps[ip] = { count: 0, firstSeen: now, lastSeen: now };
      db.exec(
        'INSERT INTO single_ips (ip, count, first_seen, last_seen) VALUES (?, 1, ?, ?) ON DUPLICATE KEY UPDATE count = count + 1, last_seen = ?',
        [ip, now, now, now]
      );
    } else {
      this.singlePlayerIps[ip].count++;
      this.singlePlayerIps[ip].lastSeen = now;
      db.exec(
        'UPDATE single_ips SET count = count + 1, last_seen = ? WHERE ip = ?',
        [now, ip]
      );
    }
  }
};

// 生成当前快照（同时刷新峰值）
Stats.prototype.snapshot = function (sessions, roomMgr) {
  var now = Date.now();
  var self = this;
  var liveHumans = 0;        // 当前在线真人总数（在房间里且 online）
  var playingHumans = 0;     // 当前正在对局中的在线真人
  var idleHumans = 0;        // 当前在大厅/未开始的在线真人
  var activeRooms = [];

  // 统计当前在线真人：以 sessions map 中已设置 name 的会话为准
  // （会话建立 HELLO 后才赋 name，未命名的不算"玩家"）
  var liveSessionCount = 0;
  sessions.forEach(function (s) {
    if (s && s.name) liveSessionCount++;
  });

  roomMgr.roomsByCode.forEach(function (room) {
    var humanCount = 0;
    var onlineCount = 0;
    var isPlaying = room.started && room.game && !room.game.game.gameOver;
    room.seats.forEach(function (s) {
      if (!s.isAI) {
        humanCount++;
        if (s.online) onlineCount++;
      }
    });
    liveHumans += onlineCount;
    if (isPlaying) playingHumans += onlineCount;
    else idleHumans += onlineCount;

    var gameDurationSec = null;
    if (room.started && room.gameStartedAt) {
      gameDurationSec = Math.floor((now - room.gameStartedAt) / 1000);
    }

    activeRooms.push({
      code: room.code,
      started: room.started,
      isPlaying: isPlaying,
      humanCount: humanCount,
      onlineCount: onlineCount,
      gameDurationSec: gameDurationSec,
      seats: room.seats.map(function (s) {
        return { name: s.name, isAI: s.isAI, online: s.online };
      })
    });
  });

  // 刷新峰值（取 liveHumans 与历史峰值的较大者）
  if (liveHumans > this.peakConcurrentPlayers) {
    this.peakConcurrentPlayers = liveHumans;
    db.exec(
      'INSERT INTO stats_meta (k, v) VALUES (?, ?) ON DUPLICATE KEY UPDATE v = GREATEST(v, VALUES(v))',
      ['peakConcurrentPlayers', liveHumans]
    );
  }

  return {
    serverTime: now,
    serverStartedAt: this.startedAt,
    serverUptimeSec: Math.floor((now - this.startedAt) / 1000),
    totalConnections: this.totalConnections,
    liveSessions: liveSessionCount,
    liveHumans: liveHumans,
    playingHumans: playingHumans,
    idleHumans: idleHumans,
    peakConcurrentPlayers: this.peakConcurrentPlayers,
    totalGamesStarted: this.totalGamesStarted,
    totalGamesEnded: this.totalGamesEnded,
    activeGamesCount: this.activeGames.length,
    totalUniquePlayers: Object.keys(this.uniquePlayerNames).length,
    totalPlaySeconds: this.totalPlaySeconds,
    activeRooms: activeRooms,
    recentGames: this.recentGames,
    topPlayers: this._topPlayers(20),
    // 单机 vs AI 模式
    totalSingleGames: this.totalSingleGames,
    totalSinglePlaySeconds: this.totalSinglePlaySeconds,
    recentSingleGames: this.recentSingleGames,
    topSingleIps: this._topIps(20)
  };
};

// 单机玩家 IP 排行（按对局数）
Stats.prototype._topIps = function (n) {
  var arr = [];
  for (var ip in this.singlePlayerIps) {
    var v = this.singlePlayerIps[ip];
    arr.push({ ip: ip, games: v.count, firstSeen: v.firstSeen, lastSeen: v.lastSeen });
  }
  arr.sort(function (a, b) { return b.games - a.games; });
  return arr.slice(0, n);
};

Stats.prototype._topPlayers = function (n) {
  var arr = [];
  for (var name in this.uniquePlayerNames) {
    var p = this.uniquePlayerNames[name];
    arr.push({
      name: name,
      games: p.games,
      firstSeen: p.firstSeen,
      lastSeen: p.lastSeen
    });
  }
  arr.sort(function (a, b) { return b.games - a.games; });
  return arr.slice(0, n);
};

module.exports = { Stats: Stats };
