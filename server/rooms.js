// ============================================================
// 并购 Acquire 房间管理
// 内存存储房间/座位/会话映射，管理游戏生命周期
// ============================================================

'use strict';

var P = require('./protocol.js');
var MAX_SEATS = P.MAX_SEATS;
var MIN_SEATS = P.MIN_SEATS;

// 去歧义字符的房间号字符集（去掉 0/O/1/I/L）
var AI_NAMES = ['伯克希尔', '黑石', '高盛', '摩根大通', '桥水'];
var CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
var CODE_LEN = 4;

// AI 难度档位（与 js/ai.js 的难度预设保持一致）
var AI_DIFFICULTIES = ['easy', 'normal', 'hard'];
function normalizeAIDifficulty(d) {
  return AI_DIFFICULTIES.indexOf(d) >= 0 ? d : 'normal';
}

function genCode() {
  var s = '';
  for (var i = 0; i < CODE_LEN; i++) {
    s += CODE_CHARS.charAt(Math.floor(Math.random() * CODE_CHARS.length));
  }
  return s;
}

// 单个座位/玩家
function Seat(seatIndex, name, isAI, sessionId) {
  this.seat = seatIndex;
  this.name = name;
  this.isAI = !!isAI;
  this.sessionId = sessionId || null; // AI 座位为 null
  this.online = !isAI; // AI 永远在线；人类默认在线，断线时改 false
}

function Room(code, hostSessionId, hostName, mode, aiDifficulty) {
  this.code = code;
  this.hostSessionId = hostSessionId;
  this.seats = []; // Seat[]，按座位号顺序
  // 房主入座 seat 0
  this.seats.push(new Seat(0, hostName, false, hostSessionId));
  this.game = null; // NetEngine 实例
  this.started = false;
  this.mode = (mode === 'tycoon') ? 'tycoon' : 'classic'; // 游戏模式
  this.aiDifficulty = normalizeAIDifficulty(aiDifficulty); // AI 难度（联机房主可调）
}

Room.prototype.findSeatBySession = function (sessionId) {
  for (var i = 0; i < this.seats.length; i++) {
    if (this.seats[i].sessionId === sessionId) return this.seats[i];
  }
  return null;
};

Room.prototype.findSeatByName = function (name) {
  for (var i = 0; i < this.seats.length; i++) {
    if (this.seats[i].name === name) return this.seats[i];
  }
  return null;
};

Room.prototype.humanCount = function () {
  var n = 0;
  for (var i = 0; i < this.seats.length; i++) if (!this.seats[i].isAI) n++;
  return n;
};

Room.prototype.aiCount = function () {
  var n = 0;
  for (var i = 0; i < this.seats.length; i++) if (this.seats[i].isAI) n++;
  return n;
};

// 当前在线真人数量（房间回收判据：长期为 0 即可销毁）
Room.prototype.onlineHumanCount = function () {
  var n = 0;
  for (var i = 0; i < this.seats.length; i++) {
    if (!this.seats[i].isAI && this.seats[i].online) n++;
  }
  return n;
};

Room.prototype.isHost = function (sessionId) {
  return sessionId === this.hostSessionId;
};

// 房间是否可再加一个真人
Room.prototype.canJoin = function () {
  if (this.started) return false;
  return this.seats.length < MAX_SEATS;
};

// 加 AI 占座（房主操作）
Room.prototype.addAI = function () {
  if (this.started) return { ok: false, err: '游戏已开始' };
  if (this.seats.length >= MAX_SEATS) return { ok: false, err: '座位已满' };
  var idx = this.seats.length;
  // 从投资公司名字列表中选取未被占用的名字
  var name = null;
  for (var i = 0; i < AI_NAMES.length; i++) {
    if (!this.findSeatByName(AI_NAMES[i])) { name = AI_NAMES[i]; break; }
  }
  if (!name) name = 'AI ' + (idx + 1); // 列表用尽时兜底
  this.seats.push(new Seat(idx, name, true, null));
  return { ok: true, seat: idx };
};

// 移除某个 AI 座位（仅未开始时；房主操作）
Room.prototype.removeAI = function (seatIdx) {
  if (this.started) return { ok: false, err: '游戏已开始' };
  if (!Number.isInteger(seatIdx) || seatIdx < 0 || seatIdx >= this.seats.length) return { ok: false, err: '无效座位' };
  if (!this.seats[seatIdx].isAI) return { ok: false, err: '只能移除 AI 座位' };
  this.seats.splice(seatIdx, 1);
  // 重新编号
  for (var i = 0; i < this.seats.length; i++) this.seats[i].seat = i;
  return { ok: true };
};

// 真人加入
Room.prototype.join = function (sessionId, name) {
  if (!this.canJoin()) return { ok: false, err: '无法加入房间' };
  if (!name || name.length > 16) return { ok: false, err: '昵称无效' };
  if (this.findSeatByName(name)) return { ok: false, err: '昵称已存在' };
  var idx = this.seats.length;
  this.seats.push(new Seat(idx, name, false, sessionId));
  return { ok: true, seat: idx };
};

// 真人离开（未开始时移除座位；游戏中标记 offline）
Room.prototype.leave = function (sessionId) {
  var seat = this.findSeatBySession(sessionId);
  if (!seat) return { ok: false, err: '你不在房间里' };
  if (this.started) {
    seat.online = false;
    return { ok: true, suspended: true };
  }
  var idx = this.seats.indexOf(seat);
  this.seats.splice(idx, 1);
  for (var i = 0; i < this.seats.length; i++) this.seats[i].seat = i;
  // 若房主离开，移交给下一位真人
  if (sessionId === this.hostSessionId) {
    var nextHuman = null;
    for (var j = 0; j < this.seats.length; j++) {
      if (!this.seats[j].isAI) { nextHuman = this.seats[j]; break; }
    }
    this.hostSessionId = nextHuman ? nextHuman.sessionId : null;
  }
  return { ok: true };
};

// 重连：按 name 匹配座位
Room.prototype.reconnect = function (sessionId, name) {
  var seat = this.findSeatByName(name);
  if (!seat || seat.isAI) return { ok: false, err: '无此玩家' };
  // 房主重连时同步 hostSessionId，避免房主掉线重连后丢失房主权限
  if (seat.sessionId === this.hostSessionId) this.hostSessionId = sessionId;
  seat.sessionId = sessionId;
  seat.online = true;
  return { ok: true, seat: seat.seat };
};

// 是否满足开始条件
Room.prototype.canStart = function () {
  if (this.started) return false;
  if (this.seats.length < MIN_SEATS) return false;
  // 至少 1 个真人（房主）
  return this.humanCount() >= 1;
};

// 大厅视图（给 lobby_update 用）
Room.prototype.lobbyView = function (forSessionId) {
  var isHost = forSessionId === this.hostSessionId;
  return {
    code: this.code,
    seats: this.seats.map(function (s) {
      return {
        seat: s.seat,
        name: s.name,
        isAI: s.isAI,
        online: s.online,
        isYou: s.sessionId === forSessionId
      };
    }),
    hostSeat: (function (self) {
      var h = self.findSeatBySession(self.hostSessionId);
      return h ? h.seat : 0;
    })(this),
    isHost: isHost,
    canStart: this.canStart(),
    maxSeats: MAX_SEATS,
    started: this.started,
    mode: this.mode,
    aiDifficulty: this.aiDifficulty
  };
};

// 房间管理器
function RoomManager() {
  this.roomsByCode = new Map();  // code -> Room
  this.roomBySession = new Map(); // sessionId -> Room
}

RoomManager.prototype.createRoom = function (hostSessionId, hostName, mode, aiDifficulty) {
  // 若该 session 已在房间，先移除
  if (this.roomBySession.has(hostSessionId)) {
    this.leaveRoom(hostSessionId);
  }
  var code;
  do { code = genCode(); } while (this.roomsByCode.has(code));
  var room = new Room(code, hostSessionId, hostName, mode, aiDifficulty);
  this.roomsByCode.set(code, room);
  this.roomBySession.set(hostSessionId, room);
  return room;
};

RoomManager.prototype.joinRoom = function (code, sessionId, name) {
  var room = this.roomsByCode.get(code.toUpperCase());
  if (!room) return { ok: false, err: '房间不存在' };
  // 若该 session 已在别的房间，先离开
  if (this.roomBySession.has(sessionId) && this.roomBySession.get(sessionId) !== room) {
    this.leaveRoom(sessionId);
  }
  var r = room.join(sessionId, name);
  if (!r.ok) return r;
  this.roomBySession.set(sessionId, room);
  return { ok: true, seat: r.seat, room: room };
};

RoomManager.prototype.reconnect = function (code, sessionId, name) {
  var room = this.roomsByCode.get((code || '').toUpperCase());
  if (!room) return { ok: false, err: '房间不存在' };
  // 清掉旧 session 的残留映射（掉线后 roomBySession 仍指向旧 id，不清会随重连累积）
  var oldSeat = room.findSeatByName(name);
  if (oldSeat && oldSeat.sessionId && oldSeat.sessionId !== sessionId) {
    this.roomBySession.delete(oldSeat.sessionId);
  }
  var r = room.reconnect(sessionId, name);
  if (!r.ok) return r;
  this.roomBySession.set(sessionId, room);
  return { ok: true, seat: r.seat, room: room };
};

RoomManager.prototype.leaveRoom = function (sessionId) {
  var room = this.roomBySession.get(sessionId);
  if (!room) return { ok: false, err: '不在任何房间' };
  var r = room.leave(sessionId);
  this.roomBySession.delete(sessionId);
  // 回传房间引用，供调用方在座位变离线后通知其他人
  if (r && r.ok) r.room = room;
  // 若房间空了（无真人且未开始），清理
  if (!room.started && room.humanCount() === 0) {
    this.roomsByCode.delete(room.code);
  }
  return r;
};

// 销毁房间并清理该房所有 session 的反向映射（回收已结束/全员掉线的房间）
RoomManager.prototype.destroyRoom = function (room) {
  if (!room) return;
  for (var i = 0; i < room.seats.length; i++) {
    var sid = room.seats[i].sessionId;
    if (sid && this.roomBySession.get(sid) === room) this.roomBySession.delete(sid);
  }
  this.roomsByCode.delete(room.code);
};

RoomManager.prototype.getRoomBySession = function (sessionId) {
  return this.roomBySession.get(sessionId) || null;
};

RoomManager.prototype.getRoomByCode = function (code) {
  return this.roomsByCode.get((code || '').toUpperCase()) || null;
};

module.exports = {
  Room: Room,
  Seat: Seat,
  RoomManager: RoomManager,
  genCode: genCode,
  AI_DIFFICULTIES: AI_DIFFICULTIES,
  normalizeAIDifficulty: normalizeAIDifficulty
};
