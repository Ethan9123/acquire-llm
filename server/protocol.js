// ============================================================
// 并购 Acquire 联机协议 - 消息类型常量与辅助
// 客户端 <-> 服务端 通过 WebSocket 交换 JSON 消息
// ============================================================

'use strict';

// 客户端 -> 服务端
var C2S = {
  HELLO: 'hello',                 // {type, name} 建立会话身份
  CREATE_ROOM: 'create_room',     // {type, mode?, aiDifficulty?} 房主创建房间（mode: 'classic'|'tycoon'；aiDifficulty: 'easy'|'normal'|'hard'）
  JOIN_ROOM: 'join_room',         // {type, code} 加入指定房间
  ADD_AI: 'add_ai',               // {type} 房主加 AI 占座
  REMOVE_AI: 'remove_ai',         // {type, seat} 房主移除某 AI 座位
  SET_MODE: 'set_mode',           // {type, mode} 房主设置游戏模式
  SET_AI_DIFFICULTY: 'set_ai_difficulty', // {type, aiDifficulty} 房主设置 AI 难度
  START_GAME: 'start_game',       // {type} 房主开始游戏
  LEAVE_ROOM: 'leave_room',       // {type} 离开房间回大厅
  ACTION: 'action',               // {type, action:{type, ...}} 游戏操作
  ABORT_GAME: 'abort_game',       // {type} 房主强制结束本局（仅当有真人掉线时可用）
  PING: 'ping',                   // {type} 客户端应用层心跳（服务端需回 pong，否则空闲链路会被误判掉线）
  RECONNECT: 'reconnect'          // {type, code} 断线后重连，身份取 hello 设定的会话昵称
};

// 服务端 -> 客户端
var S2C = {
  HELLO_ACK: 'hello_ack',         // {type, sessionId}
  ROOM_CREATED: 'room_created',   // {type, code}
  JOINED: 'joined',               // {type, code, seat, isHost}
  LOBBY_UPDATE: 'lobby_update',   // {type, code, players[], hostSeat, canStart, maxSeats}
  GAME_START: 'game_start',       // {type, yourSeat, chains, modelUpdatedAt} chains=服务端连锁顺序快照（排行榜每日换序，客户端开局前对齐）
  STATE: 'state',                 // {type, pub, priv} 状态广播（pub.players[i].online 携带掉线信息）
  ERROR: 'error',                 // {type, message}
  GAME_OVER: 'game_over',         // {type, ranking}
  KICKED: 'kicked',               // {type, reason} 被踢出
  PONG: 'pong'                    // {type} 心跳应答
};

// 游戏 ACTION 子类型（与 engine 方法对应）
var ACT = {
  PLAY_TILE: 'playTile',          // {tile}
  FOUND_CHAIN: 'foundChain',      // {chain}
  CHOOSE_ACQUIRER: 'chooseAcquirer', // {chain}
  RESOLVE_HOLDER: 'resolveHolder',   // {hold, trade, sell}
  BUY_STOCK: 'buyStock',          // {shares:[7]}
  SKIP_BUY: 'skipBuy',
  DECLARE_END: 'declareEnd',
  SKIP_PLAY: 'skipPlay'
  // 官方规则：死牌在回合结束时由引擎自动弃掉移出游戏，无需手动操作
};

// 房间常量
var MAX_SEATS = 6;
var MIN_SEATS = 2;

module.exports = { C2S: C2S, S2C: S2C, ACT: ACT, MAX_SEATS: MAX_SEATS, MIN_SEATS: MIN_SEATS };
