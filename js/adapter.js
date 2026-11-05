// ============================================================
// 并购 Acquire 双模式适配器
// LocalAdapter：单机，本地 Game + AI 实例
// OnlineAdapter：联机，通过 WebSocket 收发，状态由服务端权威
// UI 只依赖统一接口，不直接调用 engine 方法
// ============================================================

(function (global) {
  'use strict';
  var E = global.AcquireEngine;
  var AI = global.AcquireAI ? global.AcquireAI.AI : null;
  var CHAIN_COUNT = E.CHAIN_COUNT;
  var ACT = {
    PLAY_TILE: 'playTile',
    FOUND_CHAIN: 'foundChain',
    CHOOSE_ACQUIRER: 'chooseAcquirer',
    RESOLVE_HOLDER: 'resolveHolder',
    BUY_STOCK: 'buyStock',
    SKIP_BUY: 'skipBuy',
    DECLARE_END: 'declareEnd',
    SKIP_PLAY: 'skipPlay'
  };

  // ---------- LocalAdapter（单机）----------
  function LocalAdapter(spec) {
    this.spec = spec; // {playerCount, mode, aiDifficulty}
    this.game = null;
    this.ai = null;
    this.aiTimer = null;
    this.stateCb = null;
  }

  LocalAdapter.prototype.start = function () {
    var n = this.spec.playerCount || 3;
    var mode = this.spec.mode === 'tycoon' ? 'tycoon' : 'classic';
    var AI_NAMES = ['伯克希尔', '黑石', '高盛', '摩根大通', '桥水'];
    var names = ['你'];
    for (var i = 1; i < n; i++) names.push(AI_NAMES[i - 1] || ('AI ' + i));
    this.game = new E.Game(names, { mode: mode });
    // 难度只影响 AI 决策策略，人类操作不受影响
    this.ai = new AI({ difficulty: this.spec.aiDifficulty });
    this._emit();
    this._maybeAI();
  };

  LocalAdapter.prototype.onState = function (cb) { this.stateCb = cb; };

  LocalAdapter.prototype._emit = function () {
    if (this.stateCb) this.stateCb(this.game);
  };

  // 当前操作者是否为本机人类（单机只有 seat 0 是人类）
  LocalAdapter.prototype.currentActorIsLocal = function () {
    var g = this.game;
    if (g.gameOver) return false;
    var actor = (g.phase === 'resolveHolder') ? g.pendingMerge.currentHolder : g.currentPlayer;
    return actor === 0;
  };

  LocalAdapter.prototype.action = function (type, args) {
    var g = this.game;
    if (g.gameOver) return;
    args = args || {};
    try {
      switch (type) {
        case ACT.PLAY_TILE: g.playTile(args.tile); break;
        case ACT.FOUND_CHAIN: g.foundChain(args.chain); break;
        case ACT.CHOOSE_ACQUIRER: g.chooseAcquirer(args.chain); break;
        case ACT.RESOLVE_HOLDER: g.resolveHolder({ hold: args.hold, trade: args.trade, sell: args.sell }); break;
        case ACT.BUY_STOCK: g.buyStock(args.shares); break;
        case ACT.SKIP_BUY: g.skipBuy(); break;
        case ACT.DECLARE_END: g.declareEnd(); break;
        case ACT.SKIP_PLAY: g.skipPlay(); break;
      }
    } catch (err) {
      if (global.alert) alert(err.message);
      else console.error(err);
      return;
    }
    this._emit();
    this._maybeAI();
  };

  // AI 驱动（与原 App.advance/doAIStep 同构）
  LocalAdapter.prototype._maybeAI = function () {
    var g = this.game;
    if (g.gameOver) return;
    var actor = (g.phase === 'resolveHolder') ? g.pendingMerge.currentHolder : g.currentPlayer;
    if (!g.players[actor].isAI) return;
    var self = this;
    if (this.aiTimer) clearTimeout(this.aiTimer);
    this.aiTimer = setTimeout(function () { self._doAIStep(); }, 650);
  };

  LocalAdapter.prototype._doAIStep = function () {
    var g = this.game;
    this.aiTimer = null;
    if (g.gameOver) return;
    var phase = g.phase;
    try {
      if (phase === 'playTile') {
        if (g.canSkipPlay()) g.skipPlay();
        else {
          var d = this.ai.decide(g);
          if (d.action === 'declareEnd') g.declareEnd();
          else if (d.action === 'playTile') g.playTile(d.tile);
          // noPlay 防御：AI 判定无牌可打（边界不一致），
          // 重新检查跳过条件，仍无解则强制跳过买股阶段避免卡死
          else if (g.canSkipPlay()) g.skipPlay();
          else g.skipBuy();
        }
      } else if (phase === 'chooseFound') {
        g.foundChain(this.ai.decide(g).chain);
      } else if (phase === 'chooseAcquirer') {
        g.chooseAcquirer(this.ai.decide(g).chain);
      } else if (phase === 'resolveHolder') {
        var hd = this.ai.decide(g);
        g.resolveHolder({ hold: hd.hold, trade: hd.trade, sell: hd.sell });
      } else if (phase === 'buyStock') {
        var bd = this.ai.decide(g);
        if (bd.action === 'declareEnd') g.declareEnd();
        else {
          var tot = bd.shares.reduce(function (a, b) { return a + b; }, 0);
          if (tot > 0) g.buyStock(bd.shares); else g.skipBuy();
        }
      }
    } catch (err) {
      console.error('AI 步骤出错:', err, 'phase:', phase);
    }
    this._emit();
    this._maybeAI();
  };

  LocalAdapter.prototype.destroy = function () {
    if (this.aiTimer) { clearTimeout(this.aiTimer); this.aiTimer = null; }
    this.game = null;
    this.ai = null;
  };

  // ---------- OnlineAdapter（联机）----------
  function OnlineAdapter(spec) {
    this.spec = spec; // {net, yourSeat, code}
    this.net = spec.net;
    this.yourSeat = spec.yourSeat;
    this.game = null; // 重建的视图对象
    this.stateCb = null;
  }

  // 供 UI 区分单机/联机（联机下才有房主身份与掉线信息）
  OnlineAdapter.prototype.isOnline = true;

  OnlineAdapter.prototype.start = function () {
    // 联机模式由服务端驱动，收到 game_start + state 后自动推进
  };

  OnlineAdapter.prototype.onState = function (cb) { this.stateCb = cb; };

  // 收到服务端状态 {pub, priv}，重建 Game-like 视图对象
  OnlineAdapter.prototype.setState = function (pub, priv) {
    // 用 Game.prototype 作为原型，获得 isPlayable/canDeclareEnd 等只读方法
    var view = Object.create(E.Game.prototype);
    var self = this;
    view.players = pub.players.map(function (p, i) {
      return {
        index: p.index,
        name: p.name,
        isAI: p.isAI,
        // 联机下服务端会随状态下发其他玩家的在线标记，用于展示“谁掉线了”
        online: p.online !== false,
        cash: p.cash,
        shares: p.shares.slice(),
        // 本机玩家填入真实手牌，他人手牌隐藏
        hand: (i === self.yourSeat && priv && priv.hand) ? priv.hand.slice() : []
      };
    });
    view.playerCount = view.players.length;
    view.currentPlayer = pub.currentPlayer;
    view.board = pub.board;
    view.chainSize = pub.chainSize.slice();
    view.chainFounded = pub.chainFounded.slice();
    view.bankShares = pub.bankShares.slice();
    view.phase = pub.phase;
    view.gameOver = pub.gameOver;
    view.log = pub.log.slice();
    view.pendingMerge = pub.pendingMerge ? {
      acquirer: pub.pendingMerge.acquirer,
      victims: pub.pendingMerge.victims ? pub.pendingMerge.victims.slice() : [],
      currentVictim: pub.pendingMerge.currentVictim,
      currentHolder: pub.pendingMerge.currentHolder,
      currentVictimSize: pub.pendingMerge.currentVictimSize,
      currentVictimPrice: pub.pendingMerge.currentVictimPrice,
      projectedFinalSize: pub.pendingMerge.projectedFinalSize,
      acquirerChoices: pub.pendingMerge.acquirerChoices ? pub.pendingMerge.acquirerChoices.slice() : null,
      allChains: pub.pendingMerge.allChains ? pub.pendingMerge.allChains.slice() : [],
      // engine 合并流程内部字段（isPlayable 等不依赖这些）
      tileId: null, victimQueue: [], holderQueue: []
    } : null;
    view.pendingFound = pub.pendingFound ? { tileId: pub.pendingFound.tileId } : null;
    view.lastPlacedTile = pub.lastPlacedTile;
    view.ranking = pub.ranking || null;
    view.mode = pub.mode || 'classic';
    view.removedTiles = pub.removedTiles || 0;
    // tiles 数组：仅用于 .length 判定（canSkipPlay 等）
    view.tiles = { length: pub.tilesLeft };
    this.game = view;
    if (this.stateCb) this.stateCb(view);
  };

  OnlineAdapter.prototype.currentActorIsLocal = function () {
    var g = this.game;
    if (!g || g.gameOver) return false;
    var actor = (g.phase === 'resolveHolder') ? g.pendingMerge.currentHolder : g.currentPlayer;
    return actor === this.yourSeat && !g.players[actor].isAI;
  };

  OnlineAdapter.prototype.action = function (type, args) {
    this.net.send({ type: 'action', action: { type: type, tile: args && args.tile, chain: args && args.chain, hold: args && args.hold, trade: args && args.trade, sell: args && args.sell, shares: args && args.shares } });
  };

  OnlineAdapter.prototype.destroy = function () {
    this.game = null;
  };

  global.AcquireAdapter = {
    LocalAdapter: LocalAdapter,
    OnlineAdapter: OnlineAdapter,
    ACT: ACT
  };
})(typeof window !== 'undefined' ? window : globalThis);
