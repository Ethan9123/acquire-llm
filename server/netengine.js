// ============================================================
// 并购 Acquire 联机引擎封装
// 服务端权威 Game 实例 + 操作校验 + 状态广播 + AI 驱动
// 复用 js/engine.js 与 js/ai.js（纯逻辑，零 DOM 依赖）
// ============================================================

'use strict';

var E = require('../js/engine.js');
var AI = require('../js/ai.js').AI;
var P = require('./protocol.js');
var ACT = P.ACT;

var AI_DELAY_MS = 650;

function NetEngine(room, send, onGameOver, options) {
  options = options || {};
  this.room = room;
  this.send = send; // function(sessionId, obj)
  this.onGameOver = (typeof onGameOver === 'function') ? onGameOver : null;
  this.gameOverNotified = !!(options.game && options.game.gameOver);
  this.logger = options.logger || console;
  this.autoAI = options.autoAI !== false;
  // 从 room.seats 构造 playerSpecs
  var specs = room.seats.map(function (s) {
    return { name: s.name, isAI: s.isAI };
  });
  this.game = options.game || new E.Game(specs, { mode: room.mode || 'classic' });
  // 联机 AI 同样使用信息屏蔽，难度由房主设置
  this.ai = new AI({ hiddenHands: true, difficulty: room.aiDifficulty });
  this.aiTimer = null;
}

// 当前操作者座位号
NetEngine.prototype.currentActorSeat = function () {
  var g = this.game;
  if (g.phase === 'resolveHolder') return g.pendingMerge.currentHolder;
  return g.currentPlayer;
};

// 当前操作者的 sessionId（AI 返回 null）
NetEngine.prototype.currentActorSession = function () {
  var seat = this.currentActorSeat();
  if (seat == null) return null;
  return this.room.seats[seat].sessionId;
};

// 公开视图（全员可见，无手牌）
NetEngine.prototype.publicView = function () {
  var g = this.game;
  var seats = this.room.seats;
  return {
    players: g.players.map(function (p) {
      var st = seats[p.index];
      return {
        index: p.index,
        name: p.name,
        isAI: p.isAI,
        // 断线信息随状态一起下发，对局中才能提示“某某已掉线”
        online: st ? st.online !== false : true,
        cash: p.cash,
        shares: p.shares.slice(),
        handCount: p.hand.length
      };
    }),
    currentPlayer: g.currentPlayer,
    tilesLeft: g.tiles.length,
    removedTiles: g.removedTiles,
    board: g.board,
    chainSize: g.chainSize.slice(),
    chainFounded: g.chainFounded.slice(),
    bankShares: g.bankShares.slice(),
    phase: g.phase,
    endAfterTurn: !!g.endAfterTurn,
    gameOver: g.gameOver,
    log: g.log.slice(-50),
    pendingMerge: g.pendingMerge ? {
      acquirer: g.pendingMerge.acquirer,
      victims: g.pendingMerge.victims ? g.pendingMerge.victims.slice() : [],
      currentVictim: g.pendingMerge.currentVictim,
      currentHolder: g.pendingMerge.currentHolder,
      currentVictimSize: g.pendingMerge.currentVictimSize,
      currentVictimPrice: g.pendingMerge.currentVictimPrice,
      projectedFinalSize: g.pendingMerge.projectedFinalSize,
      acquirerChoices: g.pendingMerge.acquirerChoices ? g.pendingMerge.acquirerChoices.slice() : null,
      allChains: g.pendingMerge.allChains ? g.pendingMerge.allChains.slice() : []
    } : null,
    pendingFound: g.pendingFound ? { tileId: g.pendingFound.tileId } : null,
    lastPlacedTile: g.lastPlacedTile,
    mode: g.mode,
    ranking: g.ranking ? g.ranking.map(function (p) {
      return { name: p.name, cash: p.cash, isAI: p.isAI };
    }) : null
  };
};

// 私有视图（仅该玩家可见：手牌）
NetEngine.prototype.privateView = function (seatIdx) {
  var g = this.game;
  if (seatIdx == null || seatIdx < 0 || seatIdx >= g.playerCount) return { hand: [] };
  return { hand: g.players[seatIdx].hand.slice() };
};

// 广播当前状态给房间内所有在线 session（各自私有视图）
NetEngine.prototype.broadcastState = function () {
  var self = this;
  var pub = this.publicView();
  this.room.seats.forEach(function (seat) {
    if (seat.isAI || !seat.sessionId) return; // AI 不发
    if (!seat.online) return; // 断线不发
    var priv = self.privateView(seat.seat);
    self.send(seat.sessionId, { type: P.S2C.STATE, pub: pub, priv: priv });
  });
};

// 推送状态给单个 session（重连用）
NetEngine.prototype.sendStateTo = function (sessionId) {
  var seat = this.room.findSeatBySession(sessionId);
  if (!seat) return;
  this.send(sessionId, {
    type: P.S2C.STATE,
    pub: this.publicView(),
    priv: this.privateView(seat.seat)
  });
};

// 操作校验 + 路由
NetEngine.prototype.applyAction = function (sessionId, action) {
  var g = this.game;
  if (g.gameOver) {
    this.send(sessionId, { type: P.S2C.ERROR, message: '游戏已结束' });
    return;
  }
  // 校验是否轮到该 session
  var actorSession = this.currentActorSession();
  if (actorSession !== sessionId) {
    this.send(sessionId, { type: P.S2C.ERROR, message: '未轮到你操作' });
    return;
  }
  var seat = this.currentActorSeat();
  try {
    switch (action.type) {
      case ACT.PLAY_TILE:
        if (g.phase !== 'playTile' || typeof action.tile !== 'string' || !g.isPlayable(action.tile)) {
          throw new Error('当前无法放置此牌');
        }
        g.playTile(action.tile);
        break;
      case ACT.FOUND_CHAIN:
        if (!Number.isInteger(action.chain) || action.chain < 0 || action.chain >= E.CHAIN_COUNT) {
          throw new Error('无效连锁');
        }
        g.foundChain(action.chain);
        break;
      case ACT.CHOOSE_ACQUIRER:
        g.chooseAcquirer(action.chain);
        break;
      case ACT.RESOLVE_HOLDER:
        if (![action.hold, action.trade, action.sell].every(function (n) { return Number.isInteger(n) && n >= 0; })) {
          throw new Error('处置股数无效');
        }
        g.resolveHolder({ hold: action.hold, trade: action.trade, sell: action.sell });
        break;
      case ACT.BUY_STOCK:
        if (!Array.isArray(action.shares) || action.shares.length !== E.CHAIN_COUNT ||
            !action.shares.every(function (n) { return Number.isInteger(n) && n >= 0 && n <= E.MAX_BUY; })) {
          throw new Error('买入股数无效');
        }
        g.buyStock(action.shares);
        break;
      case ACT.SKIP_BUY:
        g.skipBuy();
        break;
      case ACT.DECLARE_END:
        g.declareEnd({ keepBuying: true });
        break;
      case ACT.SKIP_PLAY:
        g.skipPlay();
        break;
      default:
        this.send(sessionId, { type: P.S2C.ERROR, message: '未知操作: ' + action.type });
        return;
    }
  } catch (err) {
    this.send(sessionId, { type: P.S2C.ERROR, message: err.message });
    return;
  }
  this.afterChange();
};

// 是否存在已掉线的真人座位（对局卡死判据，也是房主强制结束的前置条件）
NetEngine.prototype.hasOfflineHuman = function () {
  for (var i = 0; i < this.room.seats.length; i++) {
    var s = this.room.seats[i];
    if (!s.isAI && s.online === false) return true;
  }
  return false;
};

// 房主强制结束本局：仅当有真人掉线且对局未结束时可用
NetEngine.prototype.abortGame = function (sessionId, hostName) {
  var g = this.game;
  if (g.gameOver) {
    this.send(sessionId, { type: P.S2C.ERROR, message: '游戏已结束' });
    return;
  }
  if (!this.room.isHost(sessionId)) {
    this.send(sessionId, { type: P.S2C.ERROR, message: '仅房主可强制结束本局' });
    return;
  }
  if (!this.hasOfflineHuman()) {
    this.send(sessionId, { type: P.S2C.ERROR, message: '当前没有掉线玩家，无需强制结束' });
    return;
  }
  this.logger.info('房主强制结束 code=' + this.room.code + ' host=' + hostName);
  try {
    g.forceEnd(hostName + ' 强制结束本局（有玩家掉线）');
  } catch (err) {
    this.send(sessionId, { type: P.S2C.ERROR, message: err.message });
    return;
  }
  this.afterChange();
};

// 状态变更后：广播 + 若轮到 AI 则调度 AI 步骤
NetEngine.prototype.afterChange = function () {
  if (this.aiTimer) { clearTimeout(this.aiTimer); this.aiTimer = null; }
  this.broadcastState();
  if (this.game.gameOver) {
    // 首次进入 gameOver 时通知一次（供统计模块记录结束时刻/排名）
    if (!this.gameOverNotified) {
      this.gameOverNotified = true;
      if (this.onGameOver) {
        try { this.onGameOver(this.room); } catch (e) { this.logger.error('onGameOver 回调出错: ' + e.message + '\n' + (e.stack || '')); }
      }
    }
    return;
  }
  var seat = this.currentActorSeat();
  if (seat == null) return;
  if (this.autoAI && this.room.seats[seat].isAI) {
    var self = this;
    this.aiTimer = setTimeout(function () { self.doAIStep(); }, AI_DELAY_MS);
  }
};

// AI 单步（与 ui.js 的 doAIStep 同构，服务端化）
NetEngine.prototype.doAIStep = function () {
  var g = this.game;
  this.aiTimer = null;
  if (g.gameOver) return;
  var phase = g.phase;
  try {
    if (phase === 'playTile') {
      if (g.canSkipPlay()) { g.skipPlay(); }
      else {
        var d = this.ai.decide(g);
        if (d.action === 'declareEnd') { g.declareEnd(); }
        else if (d.action === 'playTile') { g.playTile(d.tile); }
        // noPlay 防御：AI 判定无牌可打（边界不一致），
        // 重新检查跳过条件，仍无解则强制跳过买股阶段避免卡死
        else if (g.canSkipPlay()) { g.skipPlay(); }
        else { g.skipBuy(); }
      }
    } else if (phase === 'chooseFound') {
      g.foundChain(this.ai.decide(g).chain);
    } else if (phase === 'chooseAcquirer') {
      g.chooseAcquirer(this.ai.decide(g).chain);
    } else if (phase === 'resolveHolder') {
      var hd = this.ai.decide(g);
      g.resolveHolder({ hold: hd.hold, trade: hd.trade, sell: hd.sell });
    } else if (phase === 'buyStock') {
      this.ai.playBuyPhase(g);
    }
  } catch (err) {
    this.logger.error('AI 步骤出错: ' + err.message + ' phase=' + phase + '\n' + (err.stack || ''));
  }
  this.afterChange();
};

module.exports = { NetEngine: NetEngine };
