// ============================================================
// 并购（Acquire）AI 对手决策 - 战略升级版
// 核心改进：
// 1. 模拟推演：合并牌用真实状态模拟评估，而非粗糙启发式
// 2. 局面评估函数：综合现金/持股价值/大股东奖金/安全连锁/手牌质量
// 3. 对手威胁量化：预测对手下回合最大合并收益，纳入决策
// 4. 大股东争夺优化：精确计算争第一/第二所需股数，组合优化买股
// 5. 防御性创始人选链：避免在对手重兵位置成立易被吞并的连锁
// 6. 处置股票精细化：基于"换股后能否成为吞并方大股东"精确决策
// 7. 终局策略：领先加速结束，落后拖延，预测对手宣布结束
// ============================================================

(function (global) {
  'use strict';
  var E = global.AcquireEngine;
  var Neural = typeof module !== 'undefined' && module.exports
    ? require('./ai-neural.js') : global.AcquireNeuralAI;
  var CHAINS = E.CHAINS;
  var CHAIN_COUNT = E.CHAIN_COUNT;
  var SAFE_SIZE = E.SAFE_SIZE;
  var END_SIZE = E.END_SIZE;
  var HAND_SIZE = E.HAND_SIZE;
  var MAX_BUY = E.MAX_BUY;

  // 难度预设：控制启用哪些策略模块与随机性强度
  // easy   —— 新手向：合并牌不做全流程模拟、不做对手威胁防御/关键牌保留/终局规避，
  //           买股只挑最看好的一家，处置股票估值带大抖动，并有明显的随机出牌
  // normal —— 完整策略（默认，与历史行为一致）
  // hard   —— 完整策略 + 更深 2-ply 前瞻（更多候选、中期也启用）
  var DIFFICULTY_PRESETS = {
    easy: {
      noise: 60, simulate: false, defense: false, conservation: false, endgameGuard: false,
      lookahead: 0, endgameBuying: false, denial: false, naiveBuy: true,
      randomTile: 0.18, buyMistake: 0.12, holderJitter: 900
    },
    normal: {
      noise: 0, simulate: true, defense: true, conservation: true, endgameGuard: true,
      lookahead: 1, endgameBuying: true, denial: true, naiveBuy: false,
      randomTile: 0, buyMistake: 0, holderJitter: 0
    },
    hard: {
      noise: 0, simulate: true, defense: true, conservation: true, endgameGuard: true,
      lookahead: 2, endgameBuying: true, denial: true, naiveBuy: false,
      randomTile: 0, buyMistake: 0, holderJitter: 0
    }
  };
  var DIFFICULTY_LEVELS = ['easy', 'normal', 'hard'];

  function normalizeDifficulty(d) {
    return DIFFICULTY_LEVELS.indexOf(d) >= 0 ? d : 'normal';
  }

  // opts: {hiddenHands: bool} 信息屏蔽模式（联机服务器 AI 用，禁止读取对手手牌）
  //       {difficulty: 'easy'|'normal'|'hard'} AI 强弱（默认 normal）
  //       {noise: number} 受控随机性（0=完全确定；>0 时在近似等价的候选中随机挑选）
  //                       显式传入时覆盖难度预设的 noise
  function AI(opts) {
    opts = opts || {};
    this.hiddenHands = !!opts.hiddenHands;
    this.difficulty = normalizeDifficulty(opts.difficulty);
    this.features = DIFFICULTY_PRESETS[this.difficulty];
    this.noise = typeof opts.noise === 'number' ? opts.noise : this.features.noise;
    this.tilePreviewPolicy = this.difficulty === 'hard' && Neural ? new AI({ hiddenHands: true }) : null;
  }

  // 受控随机性：noise>0 时给评分加均匀扰动，使近似等价局面下决策不唯一；
  // noise=0（默认）时完全确定，保证测试可重现
  AI.prototype._noisy = function (score) {
    if (this.noise <= 0) return score;
    return score + (Math.random() * 2 - 1) * this.noise;
  };

  // 按固定幅度抖动（用于美元量纲的估值，与 _noisy 的启发式分数量纲区分）
  AI.prototype._jitter = function (value, amount) {
    if (!(amount > 0)) return value;
    return value + (Math.random() * 2 - 1) * amount;
  };

  // ---------- 工具函数 ----------

  // 深克隆游戏状态（保留原型方法；手工克隆避免 JSON 序列化开销）
  AI.prototype._cloneGame = function (game) {
    var g = Object.create(Object.getPrototypeOf(game));
    var players = new Array(game.playerCount);
    for (var pi = 0; pi < game.playerCount; pi++) {
      var src = game.players[pi];
      players[pi] = {
        index: src.index,
        name: src.name,
        isAI: src.isAI,
        cash: src.cash,
        shares: src.shares.slice(),
        hand: src.hand.slice()
      };
    }
    g.players = players;
    g.playerCount = game.playerCount;
    g.currentPlayer = game.currentPlayer;
    g.tiles = game.tiles.slice();
    var board = {};
    for (var t in game.board) {
      var c = game.board[t];
      board[t] = { chain: c.chain, neutral: c.neutral };
    }
    g.board = board;
    g.chainSize = game.chainSize.slice();
    g.chainFounded = game.chainFounded.slice();
    g.removedTiles = game.removedTiles;
    g.bankShares = game.bankShares.slice();
    g.phase = game.phase;
    g.pendingMerge = game.pendingMerge ? JSON.parse(JSON.stringify(game.pendingMerge)) : null;
    g.pendingFound = game.pendingFound ? JSON.parse(JSON.stringify(game.pendingFound)) : null;
    g.gameOver = game.gameOver;
    g.lastPlacedTile = game.lastPlacedTile;
    g.placedThisTurn = game.placedThisTurn;
    g.endAfterTurn = game.endAfterTurn;
    g.mode = game.mode || 'classic';
    g.log = [];
    g.mergeStepIndex = 0;
    g.ranking = game.ranking ? game.ranking.slice() : null;
    return g;
  };

  // 获取某连锁的第一、第二大股东及持股数
  function getMajorHolders(game, chain) {
    var holders = [];
    for (var i = 0; i < game.playerCount; i++) {
      if (game.players[i].shares[chain] > 0) {
        holders.push({ idx: i, n: game.players[i].shares[chain] });
      }
    }
    holders.sort(function (a, b) { return b.n - a.n; });
    var first = holders.length > 0 ? holders[0] : null;
    var second = null;
    var third = null;
    for (var j = 1; j < holders.length; j++) {
      if (!first || holders[j].n < first.n) { second = holders[j]; break; }
    }
    for (var k = 1; k < holders.length; k++) {
      if (second && holders[k].n < second.n) { third = holders[k]; break; }
    }
    return { first: first, second: second, third: third, all: holders };
  }

  // 估算玩家总净资产（现金+持股按当前股价+大股东奖金期望）
  // 注意：奖金是终局资产的大头（第一大股东=股价×10），必须计入才能正确判断领先/落后
  function estimateNetWorth(game, playerIdx) {
    var p = game.players[playerIdx];
    var worth = p.cash;
    for (var c = 0; c < CHAIN_COUNT; c++) {
      if (game.chainFounded[c] && p.shares[c] > 0) {
        worth += p.shares[c] * E.stockPrice(CHAINS[c].tier, game.chainSize[c]);
        worth += estimateBonusValue(game, c, playerIdx);
      }
    }
    return worth;
  }

  // 估算某连锁扩张到 newSize 对玩家 p 的净资产增量（美元量纲）
  // 用于手牌质量评估与扩张评分的统一基准
  AI.prototype._estimateGrowValue = function (game, p, chain, newSize) {
    var myShares = p.shares[chain];
    if (myShares === 0) return 0;
    var tier = CHAINS[chain].tier;
    var curSize = game.chainSize[chain];
    // 基础价值已含 curSize→newSize 全程升值，跨档只给一次性小额加分，避免双重计算
    var value = myShares * (E.stockPrice(tier, newSize) - E.stockPrice(tier, curSize));
    var mh = getMajorHolders(game, chain);
    var amFirst = mh.first && mh.first.idx === p.index;
    if (amFirst) {
      if (curSize < SAFE_SIZE && newSize >= SAFE_SIZE) {
        // 跨安全线：锁定大股东奖金期望（按 25% 兑现概率折算）
        value += E.bonusFor(tier, newSize, game.mode)[0] * 0.25;
      } else if (newSize >= SAFE_SIZE) {
        value += 200; // 已安全链的稳定性溢价
      } else if (curSize >= 8) {
        value += 150; // 接近安全线，紧急推进价值
      }
    } else if (mh.second && mh.second.idx === p.index && mh.first && mh.first.n - myShares <= 2) {
      value += 100; // 第二股东逼近反超
    }
    // 跨价格档位：一次性加分（升值本身已计入基础价值，不再按股价重复折算）
    var bands = [3, 4, 5, 6, 11, 21, 31, 41];
    for (var b = 0; b < bands.length; b++) {
      if (curSize < bands[b] && newSize >= bands[b]) {
        value += myShares * 20;
        break;
      }
    }
    return value;
  };

  // 估算某连锁的合并奖金预期收益
  function estimateBonusValue(game, chain, playerIdx, size) {
    var mh = getMajorHolders(game, chain);
    var bonus = E.bonusFor(CHAINS[chain].tier, size || game.chainSize[chain], game.mode);
    var isTycoon = game.mode === 'tycoon';
    var myShares = game.players[playerIdx].shares[chain];
    if (myShares === 0 || !mh.first) return 0;
    var firstN = mh.first.n;
    var tiedFirst = mh.all.filter(function (h) { return h.n === firstN; });
    if (myShares === firstN) {
      if (tiedFirst.length >= 2) {
        var total = bonus[0] + bonus[1];
        if (isTycoon && tiedFirst.length >= 3) total += bonus[2];
        return Math.ceil(total / tiedFirst.length / 100) * 100;
      } else {
        var hasSecond = mh.all.length > 1;
        if (!hasSecond) return bonus[0] + bonus[1] + (isTycoon ? bonus[2] : 0);
        return bonus[0];
      }
    }
    if (mh.second && myShares === mh.second.n) {
      var tiedSecond = mh.all.filter(function (h) { return h.n === mh.second.n && h.n < firstN; });
      var amount = bonus[1];
      // 大亨模式：若无第三大股东，第二拿 second+third（向上合并）
      if (isTycoon && !mh.third) amount += bonus[2];
      return Math.ceil(amount / tiedSecond.length / 100) * 100;
    }
    // 大亨模式：第三大股东
    if (isTycoon && mh.third && myShares === mh.third.n) {
      var tiedThird = mh.all.filter(function (h) { return h.n === mh.third.n && h.n < mh.second.n; });
      return Math.ceil(bonus[2] / tiedThird.length / 100) * 100;
    }
    return 0;
  }

  // 计算某连锁的扩张潜力：手牌中能让其扩张或吞并的牌数
  function countGrowthTiles(game, player, chain) {
    var count = 0;
    var mergePotential = 0;
    for (var i = 0; i < player.hand.length; i++) {
      var t = player.hand[i];
      if (!game.isPlayable(t)) continue;
      var res = game.analyzeTile(t);
      if (res.type === 'grow' && res.growChain === chain) count++;
      if (res.type === 'merge' && res.mergeChains.indexOf(chain) >= 0) mergePotential++;
    }
    return { grow: count, merge: mergePotential, total: count + mergePotential };
  }

  // 判断当前游戏阶段：early/mid/late
  function getGamePhase(game) {
    var founded = 0;
    var totalSize = 0;
    var safeChains = 0;
    for (var c = 0; c < CHAIN_COUNT; c++) {
      if (game.chainFounded[c]) {
        founded++;
        totalSize += game.chainSize[c];
        if (game.chainSize[c] >= SAFE_SIZE) safeChains++;
      }
    }
    if (founded <= 2 && totalSize < 15) return 'early';
    if (safeChains >= 2 || totalSize >= 60) return 'late';
    return 'mid';
  }

  // ---------- 局面评估函数 ----------

  // 评估游戏状态从 playerIdx 视角的分数（越高越好）
  // 综合考虑：现金、持股价值、大股东奖金期望、安全连锁稳定性、手牌质量
  AI.prototype._evaluateState = function (game, playerIdx, publicOnly) {
    if (game.gameOver && game.ranking) {
      var rank = -1;
      for (var r = 0; r < game.ranking.length; r++) {
        if (game.ranking[r].index === playerIdx) { rank = r; break; }
      }
      if (rank === 0) return 1e9;
      return -1e9 - rank * 1e6 + game.ranking[rank].cash;
    }

    var p = game.players[playerIdx];
    var score = 0;
    // 阶段提前计算：持股折扣等需要（与后文威胁计算复用同一结果）
    var phase = getGamePhase(game);

    // 1. 现金（含边际效用：现金不足时无法买股投资，是战略劣势）
    score += p.cash;
    if (p.cash < 600) {
      // 现金不足惩罚：最低股价约200，买3股需600
      // 不足部分1:1惩罚，体现"无法投资"的劣势
      score -= (600 - p.cash);
    }

    // 2. 持股价值
    for (var c = 0; c < CHAIN_COUNT; c++) {
      var myShares = p.shares[c];
      if (myShares === 0) continue;

      if (!game.chainFounded[c]) {
        // defunct 股：等重新成立的投机价值（按原档位估算）
        var oldTier = CHAINS[c].tier;
        var refoundPrice = E.stockPrice(oldTier, 2);
        score += myShares * refoundPrice * 0.4;
        continue;
      }

      var tier = CHAINS[c].tier;
      var size = game.chainSize[c];
      var price = E.stockPrice(tier, size);
      var mh = getMajorHolders(game, c);
      var amFirst = mh.first && mh.first.idx === playerIdx;
      var amSecond = mh.second && mh.second.idx === playerIdx;

      // 基础股价价值
      score += myShares * price;

      // 大股东奖金期望：estimateBonusValue 按引擎规则精确计算并列均分/无第二向上合并/大亨模式，
      // 修复此前"并列第一被当作独占第一全额估值"导致的系统性高估
      var bonusExpect = estimateBonusValue(game, c, playerIdx);
      score += bonusExpect * 0.75;

      if (amFirst) {
        // 巩固度
        if (mh.second) {
          var lead = myShares - mh.second.n;
          if (lead >= 3) score += 600;
          else if (lead >= 1) score += 250;
          else {
            // 并列第一：奖金均分已由 estimateBonusValue 折算；并列脆弱性额外惩罚
            // （银行库存充足时对手下回合买 1 股即可打破并列独享奖金）
            score -= 150;
            if (game.bankShares[c] >= 3) score -= 200;
          }
        } else {
          score += 900; // 唯一股东，独占双份奖金
        }
      } else if (amSecond) {
        if (mh.first && mh.first.n - myShares <= 2) score += 350;
      } else {
        // 小股东：持股价值打折（无奖金+被收购风险）；晚期临近变现，折扣衰减
        score -= myShares * price * (phase === 'late' ? 0.1 : 0.3);
      }

      // 成长潜力：接近下一档
      var bands = [3, 4, 5, 6, 11, 21, 31, 41];
      for (var b = 0; b < bands.length; b++) {
        if (size < bands[b]) {
          var dist = bands[b] - size;
          if (dist <= 3 && amFirst) {
            var nextPrice = E.stockPrice(tier, bands[b]);
            score += myShares * (nextPrice - price) * 0.4 / (dist + 1);
          }
          break;
        }
      }

      // 安全连锁稳定性
      if (size >= SAFE_SIZE && amFirst) score += 400;
      // 接近终局
      if (size >= END_SIZE - 5 && amFirst) score += 600;
    }

    // 3. 手牌质量（美元量级：估算每张可打牌带来的净资产增量）
    var handValue = 0;
    for (var i = 0; !publicOnly && i < p.hand.length; i++) {
      var t = p.hand[i];
      if (!game.isPlayable(t)) continue;
      var res = game.analyzeTile(t);
      if (res.type === 'grow') {
        var gChain = res.growChain;
        var gNeutral = this._countAdjacentNeutrals(game, t);
        var gNewSize = game.chainSize[gChain] + 1 + gNeutral;
        handValue += this._estimateGrowValue(game, p, gChain, gNewSize);
      } else if (res.type === 'merge') {
        var sizes = res.mergeChains.map(function (ch) { return game.chainSize[ch]; });
        var maxSize = Math.max.apply(null, sizes);
        var beneficial = false, harmful = false;
        for (var j = 0; j < res.mergeChains.length; j++) {
          var ac = res.mergeChains[j];
          if (game.chainSize[ac] === maxSize && p.shares[ac] > 0) beneficial = true;
          if (game.chainSize[ac] < maxSize && p.shares[ac] > 0) harmful = true;
        }
        if (beneficial) handValue += 1200;
        if (harmful) handValue -= 600;
      } else if (res.type === 'found') {
        handValue += 300;
      }
    }
    score += handValue;

    // 4. 对手威胁量化（中晚期考虑；模拟态跳过以控制开销；信息屏蔽模式用位置估算）
    if (!publicOnly && phase !== 'early' && !game._sim) {
      var oppThreat = this._estimateOpponentThreat(game, playerIdx);
      score -= oppThreat;
    }

    // 5. 风险厌恶调整：基于当前排名动态调整
    // 领先者：奖励确定性（安全连锁+大股东巩固），惩罚风险（小盘未安全连锁）
    // 落后者：奖励高风险高回报（小盘潜力股+反超机会），惩罚保守
    var riskAdj = this._riskAdjustment(game, playerIdx, phase);
    score += riskAdj;

    return score;
  };

  AI.prototype._evaluatePosition = function (game, playerIdx) {
    var score = this._evaluateState(game, playerIdx);
    if (game.gameOver) return score;
    var rival = 0;
    for (var i = 0; i < game.playerCount; i++) {
      if (i !== playerIdx) rival = Math.max(rival, estimateNetWorth(game, i));
    }
    return score - rival * 0.55;
  };

  // 计算玩家当前排名（0=第一）
  function getPlayerRank(game, playerIdx) {
    var myWorth = estimateNetWorth(game, playerIdx);
    var rank = 0;
    for (var i = 0; i < game.playerCount; i++) {
      if (i !== playerIdx && estimateNetWorth(game, i) > myWorth) rank++;
    }
    return rank;
  }

  // 基于排名的风险调整分数
  AI.prototype._riskAdjustment = function (game, playerIdx, phase) {
    var rank = getPlayerRank(game, playerIdx);
    var playerCount = game.playerCount;
    var p = game.players[playerIdx];
    var adj = 0;

    if (rank === 0) {
      // 领先者：保守策略
      // 奖励已锁定的大股东奖金（安全连锁+大股东）
      for (var c = 0; c < CHAIN_COUNT; c++) {
        if (!game.chainFounded[c] || p.shares[c] === 0) continue;
        var mh = getMajorHolders(game, c);
        var amFirst = mh.first && mh.first.idx === playerIdx;
        if (amFirst && game.chainSize[c] >= SAFE_SIZE) {
          adj += 200; // 安全+大股东=确定收益，领先者奖励
        }
        // 惩罚持有可能被吞并的小盘股
        if (p.shares[c] > 0 && game.chainSize[c] < SAFE_SIZE && game.chainSize[c] < 6) {
          adj -= 80;
        }
      }
      // 领先者保留更多现金（防御）
      if (p.cash > 3000) adj += 50;
    } else {
      // 落后者：激进策略
      var deficit = 0;
      for (var i = 0; i < playerCount; i++) {
        if (i !== playerIdx) {
          var w = estimateNetWorth(game, i);
          var myW = estimateNetWorth(game, playerIdx);
          if (w > myW) deficit += (w - myW);
        }
      }
      // 落后越多越激进
      var aggressiveness = Math.min(deficit / 2000, 3);
      // 奖励高潜力小盘股（未来可能大涨）
      for (var c2 = 0; c2 < CHAIN_COUNT; c2++) {
        if (!game.chainFounded[c2] || p.shares[c2] === 0) continue;
        if (game.chainSize[c2] < 6) {
          adj += 60 * aggressiveness; // 小盘潜力股
        }
      }
      // 奖励反超机会（差1-2股反超大股东）
      for (var c3 = 0; c3 < CHAIN_COUNT; c3++) {
        if (!game.chainFounded[c3] || p.shares[c3] === 0) continue;
        var mh3 = getMajorHolders(game, c3);
        if (mh3.first && mh3.first.idx !== playerIdx) {
          var diff = mh3.first.n - p.shares[c3];
          if (diff >= 1 && diff <= 3) {
            adj += 80 * aggressiveness; // 反超机会
          }
        }
      }
      // 落后者不应囤现金（应投资博翻盘）
      if (p.cash > 4000) adj -= 60 * aggressiveness;
    }

    return adj;
  };

  // 估算对手下回合能获得的最大收益（威胁量化）
  AI.prototype._estimateOpponentThreat = function (game, playerIdx) {
    if (this.hiddenHands) return this._estimateOpponentThreatHidden(game, playerIdx);
    var maxThreat = 0;
    for (var opp = 0; opp < game.playerCount; opp++) {
      if (opp === playerIdx) continue;
      var op = game.players[opp];
      for (var i = 0; i < op.hand.length; i++) {
        var t = op.hand[i];
        if (!game.isPlayable(t)) continue;
        var res = game.analyzeTile(t);
        if (res.type !== 'merge') continue;
        var oppGain = this._estimateMergeGainFor(game, opp, res);
        // 对手增益大且我没分到 = 威胁
        var myGain = this._estimateMergeGainFor(game, playerIdx, res);
        var netThreat = oppGain - myGain * 0.5;
        if (netThreat > maxThreat) maxThreat = netThreat;
      }
    }
    return maxThreat * 0.25; // 折扣：对手不一定能触发
  };

  // 信息屏蔽版威胁估算：不看对手手牌，按棋盘位置概率估算
  // 思路：对每个可触发的合并位置，对手持有连接牌的概率 ≈ 手牌数/场外牌数
  AI.prototype._estimateOpponentThreatHidden = function (game, playerIdx) {
    var totalHand = 0;
    for (var op = 0; op < game.playerCount; op++) {
      if (op !== playerIdx) totalHand += game.players[op].hand.length;
    }
    var unknown = game.tiles.length + totalHand;
    if (unknown <= 0 || totalHand === 0) return 0;
    var holderProb = Math.min(1, totalHand / unknown);
    var maxThreat = 0;
    for (var t in game.board) {
      if (!game.board[t]) continue;
      var neighbors = game._neighbors(t);
      for (var i = 0; i < neighbors.length; i++) {
        var n = neighbors[i];
        if (game.board[n] || game.players[playerIdx].hand.indexOf(n) >= 0) continue;
        var res = game.analyzeTile(n);
        if (res.type !== 'merge') continue;
        if (!game.isPlayable(n)) continue;
        var bestOpp = 0;
        for (var opp2 = 0; opp2 < game.playerCount; opp2++) {
          if (opp2 === playerIdx) continue;
          var g = this._estimateMergeGainFor(game, opp2, res);
          if (g > bestOpp) bestOpp = g;
        }
        var myGain2 = this._estimateMergeGainFor(game, playerIdx, res);
        var threat = (bestOpp - myGain2 * 0.5) * holderProb;
        if (threat > maxThreat) maxThreat = threat;
      }
    }
    return maxThreat * 0.25;
  };

  AI.prototype._opponentGrowThreat = function (game, playerIdx, chain, tileId) {
    var curSize = game.chainSize[chain];
    var neutralAbsorbed = this._countAdjacentNeutrals(game, tileId);
    var newSize = curSize + 1 + neutralAbsorbed;
    var tier = CHAINS[chain].tier;
    var apprec = E.stockPrice(tier, newSize) - E.stockPrice(tier, curSize);
    if (apprec <= 0) return 0;
    var best = 0;
    for (var opp = 0; opp < game.playerCount; opp++) {
      if (opp === playerIdx) continue;
      var v = game.players[opp].shares[chain] * apprec;
      if (v > best) best = v;
    }
    return best;
  };

  // 估算某玩家在某合并中的收益
  AI.prototype._estimateMergeGainFor = function (game, playerIdx, res) {
    var sizes = res.mergeChains.map(function (c) { return game.chainSize[c]; });
    var maxSize = Math.max.apply(null, sizes);
    var gain = 0;
    var p = game.players[playerIdx];

    for (var i = 0; i < res.mergeChains.length; i++) {
      var c = res.mergeChains[i];
      var isAcquirer = game.chainSize[c] === maxSize;
      var myShares = p.shares[c];
      if (myShares === 0) continue;

      if (isAcquirer) {
        var newSize = maxSize;
        for (var j = 0; j < res.mergeChains.length; j++) {
          if (res.mergeChains[j] !== c) newSize += game.chainSize[res.mergeChains[j]];
        }
        newSize += 1;
        var oldPrice = E.stockPrice(CHAINS[c].tier, game.chainSize[c]);
        var newPrice = E.stockPrice(CHAINS[c].tier, newSize);
        gain += myShares * (newPrice - oldPrice);
        // 大股东奖金增长
        var mh = getMajorHolders(game, c);
        if (mh.first && mh.first.idx === playerIdx) {
          gain += (E.bonusFor(CHAINS[c].tier, newSize, game.mode)[0] - E.bonusFor(CHAINS[c].tier, game.chainSize[c], game.mode)[0]) * 0.5;
        }
      } else {
        gain += estimateBonusValue(game, c, playerIdx);
        gain += myShares * E.stockPrice(CHAINS[c].tier, game.chainSize[c]) * 0.8;
      }
    }
    return gain;
  };

  // ---------- 主决策入口 ----------

  AI.prototype.decide = function (game) {
    var phase = game.phase;
    if (phase === 'playTile') return this.decideTile(game);
    if (phase === 'chooseFound') return this.decideFound(game);
    if (phase === 'chooseAcquirer') return this.decideAcquirer(game);
    if (phase === 'resolveHolder') return this.decideHolder(game);
    if (phase === 'buyStock') return this.decideBuy(game);
    return null;
  };

  // ---------- 选牌（合并牌用模拟，其他用启发式+防御性+手牌规划） ----------

  AI.prototype.decideTile = function (game) {
    if (this.tilePreviewPolicy) {
      var neuralTile = Neural.chooseTile(game, this.tilePreviewPolicy);
      if (neuralTile) return { action: 'playTile', tile: neuralTile };
    }
    var p = game.players[game.currentPlayer];
    var best = null, bestScore = -Infinity;
    var phase = getGamePhase(game);

    // 预计算对手威胁：每个空位的"对手在此出牌能获得的最大收益"
    // 信息屏蔽模式下用位置概率估算，不读取对手手牌
    // 简单难度不开启威胁预判（省算力，也给人类留下空间）
    var oppThreats = {};
    if (this.features.defense && !this.hiddenHands) {
      oppThreats = this._computeOpponentThreats(game, p.index);
    }

    // 手牌规划：识别"关键保留牌"（能触发高价值合并/扩张的唯一牌）
    var conservationPenalty = this.features.conservation
      ? this._handConservationPenalties(game, p, phase) : {};

    // 收集所有候选牌及其启发式分数
    var candidates = [];
    for (var i = 0; i < p.hand.length; i++) {
      var t = p.hand[i];
      if (!game.isPlayable(t)) continue;
      var res = game.analyzeTile(t);
      var score;
      if (res.type === 'merge') {
        // 合并牌：用模拟评估（最关键改进）；简单难度只看静态估算
        score = this.features.simulate
          ? this.scoreMergeBySimulation(game, p, t, res, phase)
          : this._naiveMergeScore(game, p, res);
      } else {
        score = this.scoreTile(game, p, t, res, phase);
      }
      // 防御性加分：占据该空位后，对手无法在此落子触发合并/扩张。
      // 威胁按"空位"索引（与我的牌面值无关），值为美元量纲，÷40 折算到启发式量纲
      var defenseValue = oppThreats[t] || 0;
      score += defenseValue / 40;

      // 手牌规划：保留关键牌的惩罚（避免过早消耗高价值牌）
      score += conservationPenalty[t] || 0;

      // 终局触发惩罚：此牌满足结束条件但我非领先 = 对手下回合宣布即输
      if (this.features.endgameGuard) score += this._endgameTriggerPenalty(game, p, t, res);

      // 受控随机性：noise>0 时扰动候选分数
      score = this._noisy(score);

      candidates.push({ tile: t, score: score, res: res });
      if (score > bestScore) { bestScore = score; best = t; }
    }
    if (!best) return { action: 'noPlay' };

    // 简单难度：偶尔随手打一张（新手常见），给人类留出可乘之机
    if (this.features.randomTile > 0 && Math.random() < this.features.randomTile) {
      var pick = candidates[Math.floor(Math.random() * candidates.length)];
      return { action: 'playTile', tile: pick.tile };
    }

    // === 2-ply 前瞻（终局关键决策） ===
    // 条件：晚期 + 牌堆少 + 候选少 + 非合并牌（合并牌已用模拟评估）
    // 模拟：我出牌+买股 → 对手出牌+买股 → 评估局面
    if (this._shouldUseTwoPly(game, phase, candidates)) {
      var twoPlyBest = this.hiddenHands
        ? this._publicLookahead(game, p, candidates)
        : this._twoPlyLookahead(game, p, candidates);
      if (twoPlyBest) return { action: 'playTile', tile: twoPlyBest };
    }

    return { action: 'playTile', tile: best };
  };

  // 判断是否应使用 2-ply 前瞻
  AI.prototype._shouldUseTwoPly = function (game, phase, candidates) {
    if (this.features.lookahead <= 0) return false;   // 简单难度不做前瞻
    // 常规：仅晚期 + 牌堆少时启用（性能控制）
    var enabled = phase === 'late' && game.tiles.length <= 20;
    // 困难难度：把前瞻窗口提前到中期，并放宽牌堆上限
    if (!enabled && this.features.lookahead >= 2) {
      if (phase === 'late') enabled = game.tiles.length <= 32;
      else if (phase === 'mid') enabled = game.tiles.length <= 16;
    }
    if (!enabled) return false;
    var maxCandidates = this.features.lookahead >= 2 ? 7 : 6;
    if (candidates.length < 2 || candidates.length > maxCandidates) return false; // 候选过多性能差，过少无意义
    if (this.hiddenHands && this.features.lookahead < 2) return false;
    return true;
  };

  // 联机困难档推演自己的完整行动，停在补牌之前。估值只用自己的手牌和公开持仓。
  AI.prototype._publicLookahead = function (game, p, candidates) {
    var best = null, bestScore = -Infinity;
    var top = candidates.slice().sort(function (a, b) { return b.score - a.score; }).slice(0, 4);
    for (var i = 0; i < top.length; i++) {
      var candidate = top[i];
      var sim = this._simulateMyFullTurn(game, candidate.tile);
      if (!sim) continue;
      if (sim.gameOver && sim.ranking[0].index === p.index) return candidate.tile;
      var score = this._evaluatePosition(sim, p.index) + candidate.score * 20;
      if (score > bestScore) { bestScore = score; best = candidate.tile; }
    }
    return best;
  };

  AI.prototype._placementMayUnlockEnd = function (game, tile, res) {
    var chains = res.type === 'grow' ? [res.growChain] : res.mergeChains;
    if (!chains || !chains.length) return false;
    var size = 1 + this._countAdjacentNeutrals(game, tile);
    for (var i = 0; i < chains.length; i++) size += game.chainSize[chains[i]];
    if (size >= END_SIZE) return true;
    if (size < SAFE_SIZE) return false;
    return game.chainFounded.every(function (founded, chain) {
      return !founded || chains.indexOf(chain) >= 0 || game.chainSize[chain] >= SAFE_SIZE;
    });
  };

  AI.prototype._endgameTriggerPenalty = function (game, p, tile, res) {
    var unlocksEnd = this._placementMayUnlockEnd(game, tile, res);
    // 单机扩张的结算可精确预测。落子带来的升值可能当场改变领先者。
    if ((!this.hiddenHands || this.difficulty === 'hard') && (unlocksEnd || game.canDeclareEnd()) &&
        (res.type === 'grow' || res.type === 'lonely')) {
      var sim = this._cloneGame(game);
      sim.playTile(tile);
      if (sim.canDeclareEnd()) {
        var buys = this.difficulty === 'hard' ? this._bestBuysForEndgame(sim, sim.players[p.index]) : null;
        var margin = this._settlementMargin(this._finalCashAtEnd(sim, buys), p.index);
        if (margin > 0) return 900;
        return unlocksEnd ? -400 : 0;
      }
    }
    if (!unlocksEnd) return 0;
    var myWorth = estimateNetWorth(game, p.index);
    var leading = game.players.every(function (opponent) {
      return opponent.index === p.index || estimateNetWorth(game, opponent.index) < myWorth;
    });
    return leading ? 30 : -400;
  };

  // 用完整回合推演评估与领先对手的差距，保留启发式对流动性和布局的判断。
  AI.prototype._twoPlyLookahead = function (game, p, candidates) {
    // 取启发式 top 候选（性能控制；困难难度多看一个）
    var sorted = candidates.slice().sort(function (a, b) { return b.score - a.score; });
    var topN = this.features.lookahead >= 2 ? 4 : 3;
    var top = sorted.slice(0, Math.min(topN, sorted.length));

    var bestTile = null, bestEval = -Infinity;

    for (var i = 0; i < top.length; i++) {
      var cand = top[i];
      // 模拟我方完整回合：出牌 → (建连锁/选吞并方/处置) → 买股
      var sim = this._simulateMyFullTurn(game, cand.tile);
      if (!sim) continue; // 模拟失败则保留 1-ply 启发式结果

      var afterOpp = sim.gameOver ? sim : this._simulateOpponentBestResponse(sim, p.index);
      var score = this._evaluatePosition(afterOpp, p.index) + cand.score * 20;
      if (score > bestEval) { bestEval = score; bestTile = cand.tile; }
    }

    return bestTile;
  };

  // 模拟对手最优响应：用启发式找出对手最佳牌，真实落子并走完其回合，
  // 返回对手行动后的游戏状态（模拟失败时返回原状态）
  AI.prototype._simulateOpponentBestResponse = function (simGame, myIdx) {
    if (simGame.phase !== 'playTile') return simGame;
    var oppIdx = simGame.currentPlayer;
    var p = simGame.players[oppIdx];
    if (oppIdx === myIdx || p.hand.length === 0) return simGame;
    if (!simGame.hasPlayableTile(oppIdx)) {
      // 无牌可打：开局重抽已由引擎做过，这里只模拟跳过放牌
      var g2 = this._cloneGame(simGame);
      g2._sim = true;
      try {
        g2.skipPlay();
        if (g2.phase === 'buyStock') this.playBuyPhase(g2);
      } catch (e) { return simGame; }
      return g2;
    }

    // 找对手最优出牌（启发式，不递归 2-ply）
    var bestTile = null, bestScore = -Infinity;
    var phase = getGamePhase(simGame);
    for (var i = 0; i < p.hand.length; i++) {
      var t = p.hand[i];
      if (!simGame.isPlayable(t)) continue;
      var res = simGame.analyzeTile(t);
      var oppScore = (res.type === 'merge')
        ? this.scoreMergeBySimulation(simGame, p, t, res, phase)
        : this.scoreTile(simGame, p, t, res, phase);
      if (oppScore > bestScore) { bestScore = oppScore; bestTile = t; }
    }
    if (!bestTile) return simGame;

    var g = this._simulateMyFullTurn(simGame, bestTile);
    return g || simGame;
  };

  // 单机、联机与推演共用买股与宣布结算的顺序。
  AI.prototype.playBuyPhase = function (game) {
    var decision = this.decideBuy(game);
    if (decision.action === 'declareEnd') game.declareEnd({ keepBuying: true });
    if (decision.shares && decision.shares.some(function (n) { return n > 0; })) {
      game.buyStock(decision.shares);
    } else {
      game.skipBuy();
    }
  };

  function settleWithoutDrawing() {
    if (this.endAfterTurn) this._endGame();
  }

  // 模拟我方完整回合（出牌+买股）；_sim 标记跳过评估中的威胁计算以控开销
  AI.prototype._simulateMyFullTurn = function (game, tile) {
    var g = this._cloneGame(game);
    g._sim = true;
    if (this.hiddenHands) g._endTurn = this.difficulty === 'hard' ? settleWithoutDrawing : function () {};
    try {
      var res = g.playTile(tile);
      // 处理建连锁
      if (g.phase === 'chooseFound') {
        var foundDec = this.decideFound(g);
        g.foundChain(foundDec.chain);
      }
      // 处理选吞并方
      if (g.phase === 'chooseAcquirer') {
        var acqDec = this.decideAcquirer(g);
        g.chooseAcquirer(acqDec.chain);
      }
      // 处置所有持有者
      var guard = 0;
      while (g.phase === 'resolveHolder' && guard < 50) {
        var holderDec = this.decideHolder(g);
        g.resolveHolder({ hold: holderDec.hold, trade: holderDec.trade, sell: holderDec.sell });
        guard++;
      }
      // 买股阶段
      if (g.phase === 'buyStock') {
        this.playBuyPhase(g);
      }
      return g;
    } catch (e) {
      return null;
    }
  };

  // 计算对手在每个空位的威胁值（按空位索引：对手在此落子能获得的最大收益）
  AI.prototype._computeOpponentThreats = function (game, playerIdx) {
    var threats = {};
    // 汇总所有对手手牌
    var allOppTiles = [];
    for (var opp = 0; opp < game.playerCount; opp++) {
      if (opp === playerIdx) continue;
      var op = game.players[opp];
      for (var i = 0; i < op.hand.length; i++) {
        allOppTiles.push({ tile: op.hand[i], oppIdx: opp });
      }
    }
    // 对每个对手手牌，枚举其能落下的所有空位，估算收益记到空位上
    for (var j = 0; j < allOppTiles.length; j++) {
      var t = allOppTiles[j].tile;
      var oppIdx = allOppTiles[j].oppIdx;
      if (game.board[t]) continue; // 牌位已占
      var res = game.analyzeTile(t);
      var gain = 0;
      if (res.type === 'merge') {
        if (!game.isPlayable(t)) continue;
        gain = this._estimateMergeGainFor(game, oppIdx, res);
      } else if (res.type === 'grow') {
        var chain = res.growChain;
        var op2 = game.players[oppIdx];
        if (op2.shares[chain] > 0) {
          var curSize = game.chainSize[chain];
          var neutralAbsorbed = this._countAdjacentNeutrals(game, t);
          var newSize = curSize + 1 + neutralAbsorbed;
          var tier = CHAINS[chain].tier;
          gain = op2.shares[chain] * (E.stockPrice(tier, newSize) - E.stockPrice(tier, curSize));
        }
      } else if (res.type === 'found') {
        gain = 200; // 创始的基础价值（美元量纲）
      }
      // 同一空位多个对手/多张牌可触发时取最大值（占据该格即同时封掉所有）
      if (gain > (threats[t] || 0)) threats[t] = gain;
    }
    return threats;
  };

  // 手牌规划：识别应保留的关键牌，返回每个tile的惩罚分数（负数=应保留）
  // 核心思路：
  // 1. 能触发高价值合并的牌（自己大股东的连锁吞并他链）应保留到时机成熟
  // 2. 能让自家连锁跨安全线的牌应保留到关键时刻
  // 3. 手牌少时（<=2张）不保留（必须出牌）
  AI.prototype._handConservationPenalties = function (game, p, phase) {
    var penalties = {};
    if (p.hand.length <= 2) return penalties; // 手牌少不保留
    if (phase === 'late') return penalties; // 终局不保留

    // 统计每张牌的"独特价值"（是否有替代牌能实现同样效果）
    for (var i = 0; i < p.hand.length; i++) {
      var t = p.hand[i];
      if (!game.isPlayable(t)) continue;
      var res = game.analyzeTile(t);
      var penalty = 0;

      if (res.type === 'merge') {
        // 合并牌：检查是否是唯一能触发此合并的牌
        var hasAlternative = false;
        for (var j = 0; j < p.hand.length; j++) {
          if (j === i) continue;
          var t2 = p.hand[j];
          if (!game.isPlayable(t2)) continue;
          var res2 = game.analyzeTile(t2);
          if (res2.type === 'merge' && this._sameMergeSet(res2.mergeChains, res.mergeChains)) {
            hasAlternative = true;
            break;
          }
        }
        if (!hasAlternative) {
          // 唯一合并触发牌：评估合并价值（惩罚为启发式量纲）
          var sizes = res.mergeChains.map(function (c) { return game.chainSize[c]; });
          var maxSize = Math.max.apply(null, sizes);
          // 如果合并对我有利（我是吞并方大股东），保留到时机成熟
          for (var k = 0; k < res.mergeChains.length; k++) {
            var ac = res.mergeChains[k];
            if (game.chainSize[ac] === maxSize && p.shares[ac] > 0) {
              var acqTier = CHAINS[ac].tier;
              var acqSize = game.chainSize[ac];
              // 合并后能让吞并方变安全：高价值，保留
              var victimTotal = 0;
              for (var v = 0; v < res.mergeChains.length; v++) {
                if (res.mergeChains[v] !== ac) victimTotal += game.chainSize[res.mergeChains[v]];
              }
              if (acqSize < SAFE_SIZE && acqSize + victimTotal + 1 >= SAFE_SIZE) {
                penalty -= 30; // 保留到能变安全时
              }
              // 高档连锁合并：保留
              if (acqTier === 2) penalty -= 15;
            }
          }
        }
      } else if (res.type === 'grow') {
        // 扩张牌：能让自家连锁跨安全线的应保留到关键时刻
        var chain = res.growChain;
        if (p.shares[chain] > 0) {
          var curSize = game.chainSize[chain];
          var neutralAbsorbed = this._countAdjacentNeutrals(game, t);
          var newSize = curSize + 1 + neutralAbsorbed;
          // 跨安全线：保留到对手威胁出现或终局
          if (curSize < SAFE_SIZE && newSize >= SAFE_SIZE) {
            // 检查是否有替代扩张牌
            var hasAlt = false;
            for (var m = 0; m < p.hand.length; m++) {
              if (m === i) continue;
              var tm = p.hand[m];
              if (!game.isPlayable(tm)) continue;
              var rm = game.analyzeTile(tm);
              if (rm.type === 'grow' && rm.growChain === chain) {
                var mSize = curSize + 1 + this._countAdjacentNeutrals(game, tm);
                if (mSize >= SAFE_SIZE) { hasAlt = true; break; }
              }
            }
            if (!hasAlt) penalty -= 20;
          }
          // 接近终局（41）的扩张牌：保留
          if (curSize >= 35 && newSize >= END_SIZE) {
            penalty -= 25;
          }
        }
      }

      if (penalty !== 0) penalties[t] = penalty;
    }
    return penalties;
  };

  // 检查两个合并链集合是否相同
  AI.prototype._sameMergeSet = function (a, b) {
    if (a.length !== b.length) return false;
    var sa = a.slice().sort();
    var sb = b.slice().sort();
    for (var i = 0; i < sa.length; i++) {
      if (sa[i] !== sb[i]) return false;
    }
    return true;
  };

  // 简单难度的合并评分：不做全流程模拟，直接按"最大连锁当吞并方"的静态估算
  // （新手往往只看眼前收益，忽略合并后的连锁排名与对手收益）
  AI.prototype._naiveMergeScore = function (game, p, res) {
    var acquirer = res.mergeChains[0];
    var maxSize = -1;
    for (var i = 0; i < res.mergeChains.length; i++) {
      var c = res.mergeChains[i];
      if (game.chainSize[c] > maxSize) { maxSize = game.chainSize[c]; acquirer = c; }
    }
    return this.estimateMergeOutcome(game, p, acquirer, res.mergeChains);
  };

  // 合并牌模拟评分：对每个候选吞并方，模拟合并并评估局面增量
  // 关键改进：同时考虑对手的相对收益。若合并让对手获益更多，强烈减分（避免触发有害合并）
  AI.prototype.scoreMergeBySimulation = function (game, p, tile, res, phase) {
    var sizes = res.mergeChains.map(function (c) { return game.chainSize[c]; });
    var maxSize = Math.max.apply(null, sizes);
    var baseline = this._evaluateState(game, p.index);
    // 对手基线（取最强的对手作为参照）
    var oppBaselines = [];
    for (var opp = 0; opp < game.playerCount; opp++) {
      if (opp !== p.index) oppBaselines.push({ idx: opp, val: this._evaluateState(game, opp, this.hiddenHands) });
    }
    var bestScore = -Infinity;

    for (var i = 0; i < res.mergeChains.length; i++) {
      var ac = res.mergeChains[i];
      // 引擎规则：只有并列最大的连锁才能成为吞并方，其余候选直接跳过
      if (game.chainSize[ac] !== maxSize) continue;

      var sim = this._simulateMerge(game, tile, ac, res.mergeChains, p.index);
      if (!sim) continue;

      var myAfter = this._evaluateState(sim, p.index);
      var myDelta = myAfter - baseline;

      // 评估对手的收益：取最大对手增益
      var maxOppDelta = -Infinity;
      for (var j = 0; j < oppBaselines.length; j++) {
        var oppAfter = this._evaluateState(sim, oppBaselines[j].idx, this.hiddenHands);
        var oppDelta = oppAfter - oppBaselines[j].val;
        if (oppDelta > maxOppDelta) maxOppDelta = oppDelta;
      }

      // 净收益 = 我的增益 - 最强对手增益 * 0.35
      // 多人局中对手升值不是零和损失（只有奖金/排名争夺才真正对立），
      // 权重过高会导致"我获得确定性大额收益但对手顺便升值"的合并被错误拒绝
      var netDelta = myDelta - maxOppDelta * 0.35;

      // 流动性紧迫：现金严重不足时，合并带来的现金流（被吞奖金+卖股）
      // 有额外的投资期权价值（当回合即可买股再投资），静态评估仅对低现金做固定惩罚，覆盖不足
      if (p.cash < 800) {
        var cashGain = sim.players[p.index].cash - p.cash;
        if (cashGain > 0) netDelta += Math.min(cashGain, 6000) * 0.3;
      }

      // 级联合并意识：合并后吞并方可能接近下一次规模档位或安全线
      // 模拟已包含股价变化，但"接近下一档"的潜力需额外评估
      if (sim.chainFounded[ac] && p.shares[ac] > 0) {
        var postSize = sim.chainSize[ac];
        var tier = CHAINS[ac].tier;
        var postPrice = E.stockPrice(tier, postSize);
        var bands = [3, 4, 5, 6, 11, 21, 31, 41];
        for (var b = 0; b < bands.length; b++) {
          if (postSize < bands[b]) {
            var distToBand = bands[b] - postSize;
            var nextPrice = E.stockPrice(tier, bands[b]);
            // 接近下一档：每股未来升值潜力
            if (distToBand <= 3) {
              netDelta += p.shares[ac] * (nextPrice - postPrice) * 0.3 / (distToBand + 1);
            }
            // 跨安全线潜力
            if (postSize < SAFE_SIZE && bands[b] >= SAFE_SIZE && distToBand <= 5) {
              netDelta += 100 / (distToBand + 1);
            }
            break;
          }
        }
        // 合并后吞并方变安全：锁定奖金（模拟已发奖金，但锁定=未来不可被吞并）
        if (game.chainSize[ac] < SAFE_SIZE && postSize >= SAFE_SIZE) {
          var mhAcq = getMajorHolders(sim, ac);
          if (mhAcq.first && mhAcq.first.idx === p.index) {
            netDelta += 80; // 大股东+安全=奖金锁定
          }
        }
      }

      if (netDelta > bestScore) bestScore = netDelta;
    }

    if (bestScore === -Infinity) return -1000;
    // 归一化到启发式量纲（与 scoreTile 同标尺；÷40 为美元→启发式折算系数）
    return bestScore / 40;
  };

  // 模拟合并：克隆游戏，执行 playTile -> 选吞并方 -> 处置所有持有者
  // 不含买股阶段：出牌后的买股对任何候选牌都同样发生，只有合并候选含买股会
  // 造成 decideTile 内的评分不对称（系统性高估合并牌）；买股价值由 decideBuy 真实决策时处理
  AI.prototype._simulateMerge = function (game, tile, acquirer, allChains, simPlayerIdx) {
    var g = this._cloneGame(game);
    g._sim = true;
    try {
      g.playTile(tile);
    } catch (e) {
      return null;
    }

    // 选吞并方
    if (g.phase === 'chooseAcquirer') {
      try { g.chooseAcquirer(acquirer); } catch (e) { return null; }
    }

    // 处置所有持有者
    var guard = 0;
    while (g.phase === 'resolveHolder' && guard < 50) {
      var pm = g.pendingMerge;
      var holderIdx = pm.currentHolder;
      var victim = pm.currentVictim;
      var acq = pm.acquirer;
      var holder = g.players[holderIdx];
      var total = holder.shares[victim];
      if (total === 0) {
        try { g.resolveHolder({ hold: 0, trade: 0, sell: 0 }); } catch (e) { break; }
        guard++; continue;
      }
      // 简化处置规则：基于实际价值评估
      var action = this._simpleHolderResolution(g, holderIdx, victim, acq, pm);
      try { g.resolveHolder(action); } catch (e) { break; }
      guard++;
    }
    // 注：不模拟买股（见函数头注释），保持与 scoreTile 候选的对称性
    return g;
  };

  // 简化处置规则（用于模拟）
  // 与 decideHolder 的核心逻辑对齐：评估换股/卖出/保留三种策略的价值，取最优
  AI.prototype._simpleHolderResolution = function (g, holderIdx, victim, acquirer, pm) {
    var holder = g.players[holderIdx];
    var total = holder.shares[victim];
    var victimTier = CHAINS[victim].tier;
    var acquirerTier = CHAINS[acquirer].tier;
    var victimPrice = pm.currentVictimPrice;
    var acquirerSize = g.chainSize[acquirer];
    var victimTotal = pm.victims.reduce(function (s, v) { return s + g.chainSize[v]; }, 0);
    var newAcquirerSize = acquirerSize + victimTotal + 1;
    var newAcquirerPrice = E.stockPrice(acquirerTier, newAcquirerSize);

    var maxPairs = Math.floor(total / 2);
    var availAcq = g.bankShares[acquirer];
    var actualPairs = Math.min(maxPairs, availAcq);

    var trade = 0, sell = 0, hold = 0;

    // 保留价值系数：defunct 股未来可能重新成立，按档次折算（晚期兑现机会减半）
    var holdCoef = victimTier === 2 ? 0.55 : (victimTier === 1 ? 0.25 : 0.05);
    if (getGamePhase(g) === 'late') holdCoef *= 0.5;

    // 1. 换股价值：换得的吞并方股按新股价估值 + 余股按 victimPrice 估值
    var tradeValue = 0;
    if (actualPairs > 0) {
      var tradedShares = actualPairs * 2;
      var remainAfterTrade = total - tradedShares;
      tradeValue = actualPairs * newAcquirerPrice;
      if (remainAfterTrade > 0) {
        // 余股保留价值（与 holdValue 同系数）
        tradeValue += remainAfterTrade * victimPrice * holdCoef;
      }
    }

    // 2. 全部卖出价值
    var sellAllValue = total * victimPrice;

    // 3. 保留价值
    var holdValue = total * victimPrice * holdCoef;

    // 取价值最高的策略
    var bestValue = Math.max(tradeValue, sellAllValue, holdValue);

    if (bestValue === tradeValue && actualPairs > 0) {
      trade = actualPairs * 2;
      var remainder = total - trade;
      if (remainder > 0) {
        // 余股按保留 vs 卖出价值决定
        var remHoldVal = remainder * victimPrice * holdCoef;
        var remSellVal = remainder * victimPrice;
        if (remHoldVal > remSellVal && holder.cash >= 800) hold = remainder;
        else sell = remainder;
      }
    } else if (bestValue === holdValue && victimTier >= 1) {
      hold = total;
      if (holder.cash < 800) {
        var needSell = Math.min(total, Math.ceil((800 - holder.cash) / victimPrice));
        sell = needSell;
        hold = total - needSell;
      }
    } else {
      sell = total;
    }

    // 现金不足强制卖出保留股
    if (holder.cash < 800 && hold > 0) {
      sell += hold;
      hold = 0;
    }
    return { hold: hold, trade: trade, sell: sell };
  };

  // 通用启发式评分
  AI.prototype.scoreTile = function (game, p, tile, res, phase) {
    var score = 0;
    if (res.type === 'grow') {
      score += this.scoreGrow(game, p, res.growChain, phase, tile);
    } else if (res.type === 'found') {
      score += this.scoreFound(game, p, tile, phase);
    } else {
      score += this.scoreLonely(game, p, tile, phase);
    }
    return score;
  };

  AI.prototype._countAdjacentNeutrals = function (game, tileId) {
    var count = 0;
    var visited = {};
    var stack = [tileId];
    while (stack.length) {
      var t = stack.pop();
      if (visited[t]) continue;
      visited[t] = true;
      if (t !== tileId) count++;
      var neighbors = game._neighbors(t);
      for (var i = 0; i < neighbors.length; i++) {
        var n = neighbors[i];
        var cell = game.board[n];
        if (cell && cell.chain < 0 && !visited[n]) stack.push(n);
      }
      if (count > 20) break;
    }
    return count;
  };

  // 扩张评分
  AI.prototype.scoreGrow = function (game, p, chain, phase, tile) {
    var score = 0;
    var tier = CHAINS[chain].tier;
    var curSize = game.chainSize[chain];
    var price = E.stockPrice(tier, curSize);
    var neutralAbsorbed = this._countAdjacentNeutrals(game, tile);
    var newSize = curSize + 1 + neutralAbsorbed;
    var newPrice = E.stockPrice(tier, newSize);
    var myShares = p.shares[chain];
    var mh = getMajorHolders(game, chain);
    var vulnerable = this._isChainVulnerable(game, chain, newSize);

    if (myShares > 0) {
      score += myShares * (newPrice - price) / 50;
      if (mh.first && mh.first.idx === p.index) {
        score += 35;
        // 接近安全连锁时大幅加分（锁定奖金）
        if (curSize >= 8 && curSize < SAFE_SIZE) {
          score += 50;
          // 如果还容易被吞并，更紧急
          if (vulnerable) score += 40;
        }
      }
      if (mh.second && mh.second.idx === p.index && mh.first && mh.first.n - myShares <= 2) {
        score += 25;
      }
    } else {
      if (mh.first && mh.first.n >= 3) {
        score -= 30 + mh.first.n * 4;
      } else {
        score += 5 + tier * 3;
      }
    }

    // 抬轿惩罚：扩张带来的升值惠及所有持股者；对手持股越多，帮对手赚得越多
    // 相对收益视角：对手的升值就是我的损失，全额计入
    var oppAppreciation = 0;
    for (var oi = 0; oi < game.playerCount; oi++) {
      if (oi === p.index) continue;
      var oppShares = game.players[oi].shares[chain];
      if (oppShares > 0) oppAppreciation += oppShares * (newPrice - price);
    }
    if (oppAppreciation > 0) {
      score -= oppAppreciation / 50;
      // 对手是（唯一）大股东且本次扩张跨安全线：对手奖金被锁定，额外惩罚
      if (mh.first && mh.first.idx !== p.index && curSize < SAFE_SIZE && newSize >= SAFE_SIZE) {
        score -= E.bonusFor(tier, newSize, game.mode)[0] / 50 * 0.5;
      }
    }

    var sizeBands = [2, 3, 4, 5, 6, 11, 21, 31, 41];
    for (var b = 0; b < sizeBands.length; b++) {
      if (curSize < sizeBands[b] && newSize >= sizeBands[b]) {
        score += 30 + (myShares > 0 ? myShares * 4 : 0);
        break;
      }
    }

    // 安全连锁：变安全后不能被吞并，价值极高（锁定奖金）
    if (curSize < SAFE_SIZE && newSize >= SAFE_SIZE) {
      if (myShares > 0) {
        score += 150;
        // 大股东变安全：奖金锁定
        if (mh.first && mh.first.idx === p.index) {
          score += 100;
        }
      } else {
        score -= 25;
      }
    }

    score += tier * 10;
    var pot = countGrowthTiles(game, p, chain);
    score += pot.grow * 7;

    if (phase === 'late' && myShares > 0 && mh.first && mh.first.idx === p.index) {
      if (curSize >= 35) score += 60;
      // 接近终局（41格）加速
      if (curSize >= 38) score += 80;
    }

    // 风险评估：扩张后仍未安全且附近有大连锁
    if (newSize < SAFE_SIZE && vulnerable) {
      if (myShares > 0) {
        score -= 50;
        // 如果我是大股东且连锁较小，风险更大
        if (mh.first && mh.first.idx === p.index && curSize < 6) score -= 30;
      }
    }

    // 棋盘位置价值：中心位置扩张潜力大，边角受限
    if (myShares > 0 && curSize < SAFE_SIZE) {
      var posValue = this._chainPositionValue(game, chain);
      // 位置好的连锁更值得扩张（未来更容易长大）
      score += (posValue - 0.5) * 40;
      // 位置差的连锁即使扩张也难长大，减分
      if (posValue < 0.3 && curSize < 6) score -= 25;
    }

    // 级联合并潜力：扩张后与其它连锁相邻，创造未来合并机会/威胁
    score += this._cascadeMergePotential(game, p, chain, tile, newSize, myShares, mh);
    return score;
  };

  // 级联合并潜力评估：扩张后连锁边界是否与其它连锁相邻
  // 相邻 = 未来在间隙出牌可触发合并
  // - 我方更大（非安全）= 有利合并机会（我能吞并）
  // - 对方更大且我未安全 = 被吞并威胁
  // - 我方变安全 = 威胁解除
  AI.prototype._cascadeMergePotential = function (game, p, chain, tile, newSize, myShares, mh) {
    // 收集扩张后连锁的所有边界格（相邻空位）
    var chainTiles = [];
    var placedAndAbsorbed = [tile];
    // 吸收的中立牌也算连锁新边界
    var neighbors0 = game._neighbors(tile);
    for (var n0 = 0; n0 < neighbors0.length; n0++) {
      var nc0 = game.board[neighbors0[n0]];
      if (nc0 && nc0.chain < 0) {
        var cluster = this._collectClusterStatic(game, neighbors0[n0]);
        for (var ci = 0; ci < cluster.length; ci++) {
          if (placedAndAbsorbed.indexOf(cluster[ci]) < 0) placedAndAbsorbed.push(cluster[ci]);
        }
      }
    }

    // 找出扩张后与连锁相邻的其它连锁（去重）
    var adjacentChains = {};
    var allChainTiles = [];
    for (var t in game.board) {
      if (game.board[t].chain === chain) allChainTiles.push(t);
    }
    for (var i = 0; i < allChainTiles.length; i++) {
      var neighbors = game._neighbors(allChainTiles[i]);
      for (var j = 0; j < neighbors.length; j++) {
        var cell = game.board[neighbors[j]];
        if (cell && cell.chain >= 0 && cell.chain !== chain) {
          adjacentChains[cell.chain] = true;
        }
      }
    }
    // 扩张新边界也检查
    for (var k = 0; k < placedAndAbsorbed.length; k++) {
      var pn = game._neighbors(placedAndAbsorbed[k]);
      for (var m = 0; m < pn.length; m++) {
        var pc = game.board[pn[m]];
        if (pc && pc.chain >= 0 && pc.chain !== chain) {
          adjacentChains[pc.chain] = true;
        }
      }
    }

    var adjList = Object.keys(adjacentChains).map(Number);
    if (adjList.length === 0) return 0;

    var score = 0;
    var amFirst = mh.first && mh.first.idx === p.index;
    var iAmSafe = newSize >= SAFE_SIZE;

    for (var a = 0; a < adjList.length; a++) {
      var other = adjList[a];
      var otherSize = game.chainSize[other];
      var otherSafe = otherSize >= SAFE_SIZE;
      var otherMh = getMajorHolders(game, other);
      var otherFirstMine = otherMh.first && otherMh.first.idx === p.index;

      // 两个安全链无法合并（永久死牌），无级联潜力
      if (iAmSafe && otherSafe) continue;

      // 我方更大且对方未安全 = 我能吞并对方（有利）
      if (newSize > otherSize && !otherSafe) {
        // 有利合并：我能成为吞并方
        if (myShares > 0) {
          var gain = this._estimateCascadeGain(game, p, chain, other, newSize, otherSize);
          score += gain * 0.15; // 折扣：需等待合适时机出牌
          // 手中有连接牌更值钱（能立即触发）
          if (this._hasConnectorTile(game, p, chain, other)) score += 20;
        }
      }
      // 对方更大且我未安全 = 被吞并威胁
      else if (otherSize > newSize && !iAmSafe) {
        if (myShares > 0) {
          // 威胁程度取决于对方规模差距
          var threat = 40;
          // 对方大很多 = 必然被吞，威胁大
          if (otherSize >= newSize + 3) threat = 70;
          if (otherSize >= newSize + 5) threat = 90;
          // 对方是高档连锁 = 换股价值可能不错，威胁略减
          if (CHAINS[other].tier === 2) threat -= 10;
          // 小连锁被吞损失更大（失去全部股份+大股东奖金期望）
          if (newSize < 6) threat += 20;
          // 对手大股东 = 真威胁；我方在对方也是大股东 = 影响小
          if (otherMh.first && otherMh.first.idx !== p.index) {
            score -= threat;
          } else if (otherFirstMine) {
            // 我在对方也是大股东，合并对我反而有利
            score += 10;
          }
        }
      }
      // 规模相当：谁先出手谁吞并，微妙平衡
      else if (newSize === otherSize && !iAmSafe && !otherSafe) {
        if (myShares > 0 && amFirst) {
          // 我方大股东，希望主动吞并
          if (this._hasConnectorTile(game, p, chain, other)) score += 15;
          else score += 5; // 潜在机会
        }
      }
    }
    return score;
  };

  // 静态收集中立 cluster（不依赖 this 引用，用于级联评估）
  AI.prototype._collectClusterStatic = function (game, startId) {
    var visited = {};
    var stack = [startId];
    var res = [];
    while (stack.length) {
      var t = stack.pop();
      if (visited[t]) continue;
      visited[t] = true;
      var cell = game.board[t];
      if (!cell || cell.chain >= 0) continue;
      res.push(t);
      var neighbors = game._neighbors(t);
      for (var i = 0; i < neighbors.length; i++) {
        var n = neighbors[i];
        var nc = game.board[n];
        if (nc && nc.chain < 0 && !visited[n]) stack.push(n);
      }
    }
    return res;
  };

  // 估算级联合并收益（我方吞并对方时的增益）
  AI.prototype._estimateCascadeGain = function (game, p, acquirer, victim, acqSize, vicSize) {
    var acqTier = CHAINS[acquirer].tier;
    var newAcqSize = acqSize + vicSize + 1; // +1 for the connector tile
    var oldPrice = E.stockPrice(acqTier, acqSize);
    var newPrice = E.stockPrice(acqTier, newAcqSize);
    var myShares = p.shares[acquirer];
    var gain = myShares * (newPrice - oldPrice);
    // 大股东奖金增长
    var mh = getMajorHolders(game, acquirer);
    if (mh.first && mh.first.idx === p.index) {
      gain += (E.bonusFor(acqTier, newAcqSize, game.mode)[0] - E.bonusFor(acqTier, acqSize, game.mode)[0]) * 0.5;
    }
    // 跨安全线锁定奖金
    if (acqSize < SAFE_SIZE && newAcqSize >= SAFE_SIZE) {
      gain += 80;
    }
    return gain;
  };

  // 检查手中是否有能连接两个连锁的牌（间隙牌）
  AI.prototype._hasConnectorTile = function (game, p, chain1, chain2) {
    for (var i = 0; i < p.hand.length; i++) {
      var t = p.hand[i];
      if (!game.isPlayable(t)) continue;
      var res = game.analyzeTile(t);
      if (res.type === 'merge') {
        if (res.mergeChains.indexOf(chain1) >= 0 && res.mergeChains.indexOf(chain2) >= 0) {
          return true;
        }
      }
    }
    return false;
  };

  // 判断连锁是否容易被吞并
  AI.prototype._isChainVulnerable = function (game, chain, expectedSize) {
    for (var t in game.board) {
      if (game.board[t].chain !== chain) continue;
      var neighbors = game._neighbors(t);
      for (var i = 0; i < neighbors.length; i++) {
        var n = neighbors[i];
        var cell = game.board[n];
        if (!cell || cell.chain < 0 || cell.chain === chain) continue;
        var otherSize = game.chainSize[cell.chain];
        if (otherSize >= expectedSize && otherSize >= 2) return true;
        if (otherSize >= expectedSize - 2 && otherSize >= 3) return true;
      }
    }
    return false;
  };

  // 建新连锁评分
  AI.prototype.scoreFound = function (game, p, tile, phase) {
    var score = 0;
    var clusterSize = this._countAdjacentNeutrals(game, tile) + 1;
    if (!game.hasOpenChain()) {
      // 不能开公司，只是把独立地块连成一片，方便以后有总部时再成立
      return clusterSize;
    }
    var vulnerable = this._isNewChainVulnerable(game, tile, clusterSize);

    var bestFoundValue = -Infinity;
    for (var c = 0; c < CHAIN_COUNT; c++) {
      if (game.chainFounded[c]) continue;
      var tier = CHAINS[c].tier;
      var price = E.stockPrice(tier, clusterSize);
      var founderValue = price;
      var growthPotential = this._estimateChainGrowthPotential(game, tile, c);
      var value = founderValue + tier * 150 + growthPotential * 80;

      // 防御性：易被吞并减分
      if (vulnerable) value -= 150;

      // 库存充足
      if (game.bankShares[c] >= 20) value += 50;

      if (clusterSize >= 3) value += 200;
      if (value > bestFoundValue) bestFoundValue = value;
    }

    score += bestFoundValue / 80;
    if (phase === 'early') score += 20;
    if (clusterSize >= 3) score += 15;
    if (clusterSize >= 4) score += 20;

    // 防御性整体减分
    if (vulnerable) score -= 20;

    // 创始成本意识：如果现金不足以在买股阶段巩固大股东（买2-3股），
    // 建链只是给对手创造争大股东的机会，应减分
    var minBuyCost = bestFoundValue >= 0 ? E.stockPrice(0, clusterSize) * 2 : 0;
    if (p.cash < minBuyCost + 200) {
      score -= 30; // 现金不足，建链后无法巩固
    }
    return score;
  };

  // 新连锁是否容易被吞并
  AI.prototype._isNewChainVulnerable = function (game, tile, clusterSize) {
    var visited = {};
    var stack = [tile];
    var clusterTiles = [];
    while (stack.length) {
      var t = stack.pop();
      if (visited[t]) continue;
      visited[t] = true;
      var cell = game.board[t];
      if (cell && cell.chain >= 0) continue;
      clusterTiles.push(t);
      var neighbors = game._neighbors(t);
      for (var i = 0; i < neighbors.length; i++) {
        var n = neighbors[i];
        var nc = game.board[n];
        if (nc && nc.chain < 0 && !visited[n]) stack.push(n);
      }
      if (clusterTiles.length > 20) break;
    }

    for (var j = 0; j < clusterTiles.length; j++) {
      var neighbors2 = game._neighbors(clusterTiles[j]);
      for (var k = 0; k < neighbors2.length; k++) {
        var cell2 = game.board[neighbors2[k]];
        if (cell2 && cell2.chain >= 0) {
          if (game.chainSize[cell2.chain] >= clusterSize + 2) return true;
        }
      }
    }
    return false;
  };

  AI.prototype._estimateChainGrowthPotential = function (game, tileId, chain) {
    var visited = {};
    var stack = [tileId];
    var openEdges = 0;
    while (stack.length) {
      var t = stack.pop();
      if (visited[t]) continue;
      visited[t] = true;
      var cell = game.board[t];
      if (cell && cell.chain >= 0) continue;
      var neighbors = game._neighbors(t);
      for (var i = 0; i < neighbors.length; i++) {
        var n = neighbors[i];
        var nc = game.board[n];
        if (!nc) {
          openEdges++;
        } else if (nc.chain < 0 && !visited[n]) {
          stack.push(n);
        }
      }
      if (openEdges > 20) break;
    }
    return Math.min(openEdges, 10);
  };

  // 评估连锁在棋盘上的位置价值（边角vs中心）
  // 中心位置扩张潜力大（更多相邻空位），边角受限
  // 返回 0-1 的系数，1=最佳位置
  AI.prototype._chainPositionValue = function (game, chain) {
    var tiles = [];
    for (var t in game.board) {
      if (game.board[t].chain === chain) tiles.push(t);
    }
    if (tiles.length === 0) return 0.5;

    // 计算连锁所有格子的"开放边数"（相邻空位）
    var openEdges = 0;
    var edgePenalty = 0;
    for (var i = 0; i < tiles.length; i++) {
      var pos = E.parseTile(tiles[i]);
      // 边角惩罚：在棋盘边缘的格子扩张方向受限
      if (pos.col === 0 || pos.col === 8) edgePenalty++;
      if (pos.row === 0 || pos.row === 11) edgePenalty++;
      var neighbors = game._neighbors(tiles[i]);
      for (var j = 0; j < neighbors.length; j++) {
        var n = neighbors[j];
        var nc = game.board[n];
        if (!nc) {
          openEdges++; // 棋盘外
        } else if (nc.chain < 0) {
          openEdges++; // 中立空位
        }
      }
    }

    // 开放边越多，扩张潜力越大
    var openRatio = Math.min(openEdges / (tiles.length * 2), 1);
    // 边角惩罚
    var edgeRatio = 1 - Math.min(edgePenalty / (tiles.length * 2), 0.5);
    return openRatio * 0.6 + edgeRatio * 0.4;
  };

  // 孤立牌评分
  AI.prototype.scoreLonely = function (game, p, tile, phase) {
    var score = 0;
    var neighbors = game._neighbors(tile);
    var adjacentInHand = 0;
    var openNeighbors = 0;
    for (var i = 0; i < neighbors.length; i++) {
      var n = neighbors[i];
      if (p.hand.indexOf(n) >= 0) adjacentInHand++;
      else if (!game.board[n]) openNeighbors++;
    }
    // 与手牌相邻：未来可连成 cluster 由我主动建链
    score += adjacentInHand * 12;
    // 相邻空位多：此牌放下后成为中立牌，未来可被吸收建链/扩张，保留灵活性
    score += Math.min(openNeighbors, 3) * 3;

    var nearChain = false, nearNeutral = false;
    for (var j = 0; j < neighbors.length; j++) {
      var cell = game.board[neighbors[j]];
      if (cell && cell.chain >= 0) nearChain = true;
      if (cell && cell.chain < 0) nearNeutral = true;
    }
    if (nearChain) score += 8;
    if (nearNeutral) score += 8;

    // 位置价值：中心格未来建链/扩张空间大，边角受限
    var pos = E.parseTile(tile);
    var centerCol = Math.min(pos.col, 8 - pos.col);
    var centerRow = Math.min(pos.row, 11 - pos.row);
    score += Math.min(centerCol, 3) * 2 + Math.min(centerRow, 3) * 2;

    score += 5;
    if (phase === 'early') score += 8;
    return score;
  };

  // ---------- 建连锁选择 ----------

  AI.prototype.decideFound = function (game) {
    var p = game.players[game.currentPlayer];
    var tile = game.pendingFound.tileId;
    var clusterSize = this._countAdjacentNeutrals(game, tile) + 1;
    var vulnerable = this._isNewChainVulnerable(game, tile, clusterSize);
    var best = -1, bestScore = -Infinity;

    // 已建连锁数：本次若为第 7 条，建链后无建链余地且全部连锁暴露于合并
    var foundedCount = 0;
    for (var fc = 0; fc < CHAIN_COUNT; fc++) if (game.chainFounded[fc]) foundedCount++;

    for (var c = 0; c < CHAIN_COUNT; c++) {
      if (game.chainFounded[c]) continue;
      var tier = CHAINS[c].tier;
      var price = E.stockPrice(tier, clusterSize);
      var score = 0;

      score += price;
      score += tier * 200;

      // 手牌中能扩张这家的牌
      var growth = 0;
      for (var i = 0; i < p.hand.length; i++) {
        var t = p.hand[i];
        if (this._tilesConnected(game, tile, t)) growth++;
      }
      score += growth * 100;

      score += this._estimateChainGrowthPotential(game, tile, c) * 50;
      if (game.bankShares[c] >= 20) score += 50;

      // 防御性
      if (vulnerable) score -= 120;

      // 如果我重仓这家（defunct 股），重新成立价值高
      if (p.shares[c] > 0) score += p.shares[c] * price * 0.5;

      // 成本意识：建链后需至少买 2 股巩固大股东；现金不足时高价链惩罚更重
      var consolidateCost = price * 2;
      if (p.cash < consolidateCost + 200) {
        score -= tier * 60 + (consolidateCost + 200 - p.cash) / 50;
      }

      // 第 7 条连锁：建完后无建链缓冲，所有连锁都可被合并，略减分
      if (foundedCount === CHAIN_COUNT - 1) score -= 80;

      // 库存不足：建链后无法巩固持股，价值大减
      if (game.bankShares[c] < 6) score -= 60;

      score = this._noisy(score);
      if (score > bestScore) { bestScore = score; best = c; }
    }
    return { action: 'foundChain', chain: best };
  };

  AI.prototype._tilesConnected = function (game, t1, t2) {
    var p1 = E.parseTile(t1), p2 = E.parseTile(t2);
    if (Math.abs(p1.col - p2.col) + Math.abs(p1.row - p2.row) === 1) return true;
    var visited = {};
    var stack = [t1];
    while (stack.length) {
      var t = stack.pop();
      if (visited[t]) continue;
      visited[t] = true;
      if (t === t2) return true;
      var cell = game.board[t];
      if (cell && cell.chain >= 0) continue;
      var neighbors = game._neighbors(t);
      for (var i = 0; i < neighbors.length; i++) {
        var n = neighbors[i];
        if (n === t2) return true;
        var nc = game.board[n];
        if (!visited[n] && (n === t2 || (nc && nc.chain < 0))) {
          stack.push(n);
        }
      }
    }
    return false;
  };

  // ---------- 选吞并方（基于模拟评估，避免双重计算） ----------

  AI.prototype.decideAcquirer = function (game) {
    var pm = game.pendingMerge;
    var p = game.players[game.currentPlayer];
    var best = pm.acquirerChoices[0], bestScore = -Infinity;

    for (var i = 0; i < pm.acquirerChoices.length; i++) {
      var c = pm.acquirerChoices[i];
      var score = 0;

      // 核心评分：模拟合并全流程后的局面增量
      // 模拟已包含：股价变化、奖金发放（_payBonus→cash）、换股/卖股收益
      var sim = this._simulateMergeFromAcquirer(game, pm.tileId, c, pm.allChains);
      if (sim) {
        var after = this._evaluatePosition(sim, p.index);
        var baseline = this._evaluatePosition(game, p.index);
        // ÷40 与启发式量纲对齐（与 scoreMergeBySimulation 同折算系数）
        score += (after - baseline) / 40;
      } else {
        // 模拟失败时退回估算
        score += this.estimateMergeOutcome(game, p, c, pm.allChains);
      }

      // 战略调整：模拟无法完美捕捉的因素
      var newSize = game.chainSize[c];
      pm.allChains.forEach(function (other) { if (other !== c) newSize += game.chainSize[other]; });
      var mh = getMajorHolders(game, c);

      // 自己是大股东且吞并后变安全（锁定奖金）
      if (mh.first && mh.first.idx === p.index && newSize >= SAFE_SIZE) {
        score += 60;
      }
      // 保留控制权溢价：我是吞并方大股东时，存续连锁的未来奖金期望归我；
      // 反之若我的链被吞并，只能拿一次性奖金、失去未来成长收益。
      // 模拟的差值很小（几百美元），不足以表达长期价值，需显式补偿
      if (mh.first && mh.first.idx === p.index) {
        score += E.bonusFor(CHAINS[c].tier, newSize + 1, game.mode)[0] / 300;
      }
      // 对手是吞并方大股东：惩罚（帮对手巩固）
      if (mh.first && mh.first.idx !== p.index) {
        score -= mh.first.n * 4;
      }

      score = this._noisy(score);
      if (score > bestScore) { bestScore = score; best = c; }
    }
    return { action: 'chooseAcquirer', chain: best };
  };

  // 从已选好吞并方开始模拟
  AI.prototype._simulateMergeFromAcquirer = function (game, tile, acquirer, allChains) {
    var g = this._cloneGame(game);
    g._sim = true;
    if (this.hiddenHands) g._endTurn = this.difficulty === 'hard' ? settleWithoutDrawing : function () {};
    // 此时 game 已在 chooseAcquirer 阶段，clone 后 playTile 已执行过
    // 我们需要从 chooseAcquirer 阶段开始模拟
    try {
      g.chooseAcquirer(acquirer);
    } catch (e) {
      return null;
    }
    var guard = 0;
    while (g.phase === 'resolveHolder' && guard < 50) {
      var pm = g.pendingMerge;
      var holderIdx = pm.currentHolder;
      var victim = pm.currentVictim;
      var acq = pm.acquirer;
      var holder = g.players[holderIdx];
      var total = holder.shares[victim];
      if (total === 0) {
        try { g.resolveHolder({ hold: 0, trade: 0, sell: 0 }); } catch (e) { break; }
        guard++; continue;
      }
      var action = this._simpleHolderResolution(g, holderIdx, victim, acq, pm);
      try { g.resolveHolder(action); } catch (e) { break; }
      guard++;
    }
    // 买股阶段：与 _simulateMerge 保持一致，含买股以准确评估合并后局面
    if (g.phase === 'buyStock') {
      this.playBuyPhase(g);
    }
    return g;
  };

  // 估算合并收益（用于决策）
  AI.prototype.estimateMergeOutcome = function (game, p, acquirer, allChains) {
    var value = 0;
    var victims = allChains.filter(function (c) { return c !== acquirer; });
    var acquirerTier = CHAINS[acquirer].tier;
    var acquirerSize = game.chainSize[acquirer];
    var victimTotalSize = 0;
    victims.forEach(function (v) { victimTotalSize += game.chainSize[v]; });
    var newAcquirerSize = acquirerSize + victimTotalSize;
    var oldAcquirerPrice = E.stockPrice(acquirerTier, acquirerSize);
    var newAcquirerPrice = E.stockPrice(acquirerTier, newAcquirerSize + 1);

    if (p.shares[acquirer] > 0) {
      value += p.shares[acquirer] * (newAcquirerPrice - oldAcquirerPrice);
    }

    for (var i = 0; i < victims.length; i++) {
      var v = victims[i];
      var vTier = CHAINS[v].tier;
      var vSize = game.chainSize[v];
      var vPrice = E.stockPrice(vTier, vSize);
      var myShares = p.shares[v];

      if (myShares > 0) {
        value += estimateBonusValue(game, v, p.index, vSize);
        var tradeValue = 0, sellValue = 0;
        if (myShares >= 2) {
          var pairs = Math.floor(myShares / 2);
          tradeValue = pairs * newAcquirerPrice - pairs * 2 * vPrice;
        }
        var remaining = myShares % 2;
        sellValue = remaining * vPrice;
        var totalSell = myShares * vPrice;
        value += Math.max(tradeValue + sellValue, totalSell);
      }
    }

    var mhAcq = getMajorHolders(game, acquirer);
    if (mhAcq.first && mhAcq.first.idx === p.index) {
      value += 80;
      var newBonus = E.bonusFor(acquirerTier, newAcquirerSize + 1, game.mode)[0];
      var oldBonus = E.bonusFor(acquirerTier, acquirerSize, game.mode)[0];
      value += (newBonus - oldBonus) * 0.5;
    }

    // 通过换股争大股东的潜力
    if (mhAcq.first && mhAcq.first.idx !== p.index) {
      var diff = mhAcq.first.n - p.shares[acquirer];
      if (diff >= 1 && diff <= 3 && victims.length > 0) {
        value += 60;
      }
    }

    value += 50;
    return value / 100;
  };

  // ---------- 处置股票（基于精确计算） ----------

  AI.prototype.decideHolder = function (game) {
    var pm = game.pendingMerge;
    var victim = pm.currentVictim;
    var acquirer = pm.acquirer;
    var holder = game.players[pm.currentHolder];
    var total = holder.shares[victim];
    if (total === 0) return { action: 'resolveHolder', hold: 0, trade: 0, sell: 0 };

    var acquirerTier = CHAINS[acquirer].tier;
    var victimTier = CHAINS[victim].tier;
    var acquirerSize = game.chainSize[acquirer];
    var victimSize = pm.currentVictimSize;
    var victimPrice = pm.currentVictimPrice;

    var victimTotal = pm.victims.reduce(function (sum, v) { return sum + game.chainSize[v]; }, 0);
    var newAcquirerSize = acquirerSize + victimTotal + 1;
    var newAcquirerPrice = E.stockPrice(acquirerTier, newAcquirerSize);

    var myAcquirerShares = holder.shares[acquirer];
    var mhAcq = getMajorHolders(game, acquirer);
    var iAmMajorAcqHolder = mhAcq.first && mhAcq.first.idx === holder.index;

    // 计算换股能力
    var maxPairs = Math.floor(total / 2);
    var availAcq = game.bankShares[acquirer];
    var actualPairs = Math.min(maxPairs, availAcq);

    // 关键：换股后能否成为吞并方大股东（含并列第一，并列时按引擎规则平分奖金）
    var myAcquirerAfter = myAcquirerShares + actualPairs;
    var currentFirstN = mhAcq.first ? mhAcq.first.n : 0;
    var currentFirstIdx = mhAcq.first ? mhAcq.first.idx : -1;
    var amFirstAfter = currentFirstIdx === holder.index || myAcquirerAfter >= currentFirstN;

    // 评估三种策略
    var trade = 0, sell = 0, hold = 0;

    // 1. 换股策略价值
    var tradeValue = 0;
    if (actualPairs > 0) {
      var tradedShares = actualPairs * 2;
      var remainAfterTrade = total - tradedShares;
      tradeValue = actualPairs * newAcquirerPrice;
      if (remainAfterTrade > 0) {
        if (victimTier === 2 && victimPrice >= 700) {
          tradeValue += remainAfterTrade * victimPrice * 0.7;
        } else {
          tradeValue += remainAfterTrade * victimPrice;
        }
      }
      // 换股让我成为吞并方大股东（或并列第一）：加奖金价值
      if (amFirstAfter && !iAmMajorAcqHolder) {
        var firstBonus = E.bonusFor(acquirerTier, newAcquirerSize, game.mode)[0];
        var secondBonus = E.bonusFor(acquirerTier, newAcquirerSize, game.mode)[1];
        var myBonusShare = firstBonus;
        if (currentFirstIdx !== holder.index && myAcquirerAfter === currentFirstN) {
          // 并列第一：按引擎规则平分 (第一奖金+第二奖金)/人数，向上取整100
          myBonusShare = Math.ceil((firstBonus + secondBonus) / 2 / 100) * 100;
        }
        tradeValue += myBonusShare * 0.6;
      }
      // 巩固大股东地位
      if (iAmMajorAcqHolder) {
        tradeValue += E.bonusFor(acquirerTier, newAcquirerSize, game.mode)[0] * 0.2;
      }
    }

    // 2. 全部卖出价值
    var sellAllValue = total * victimPrice;

    // 3. 保留价值：defunct 连锁未来可能被重新成立，股票恢复价值；
    // 保留价值取决于：股票档次（高档恢复后更值钱）、游戏阶段（晚期没时间等重成立）
    var holdCoef = victimTier === 2 ? 0.55 : (victimTier === 1 ? 0.25 : 0.05);
    // 晚期保留意义大减：剩余回合不足以等到重成立并兑现
    if (getGamePhase(game) === 'late') holdCoef *= 0.5;
    // 若我是该 defunct 连锁的唯一重仓者，重成立后创始人股归我，保留价值略升
    var victimHolderCount = 0;
    for (var vh = 0; vh < game.playerCount; vh++) {
      if (game.players[vh].shares[victim] > 0) victimHolderCount++;
    }
    if (victimHolderCount === 1) holdCoef *= 1.3;
    var holdValue = total * victimPrice * holdCoef;

    // 简单难度：三种策略估值加入抖动，偶尔做出次优处置
    var holderNoise = this.features.holderJitter;
    if (holderNoise > 0) {
      tradeValue = this._jitter(tradeValue, holderNoise);
      sellAllValue = this._jitter(sellAllValue, holderNoise);
      holdValue = this._jitter(holdValue, holderNoise);
    }

    // 决策：取价值最高的策略
    var bestValue = Math.max(tradeValue, sellAllValue, holdValue);

    if (bestValue === tradeValue && actualPairs > 0) {
      trade = actualPairs * 2;
      var remainder = total - trade;
      if (remainder > 0) {
        if (victimTier === 2 && remainder === 1 && holder.cash >= 1000) {
          hold = remainder;
        } else {
          sell = remainder;
        }
      }
    } else if (bestValue === holdValue && victimTier === 2) {
      // 高档股保留
      hold = total;
      // 但现金不足时部分卖出
      if (holder.cash < 1000) {
        var needSell = Math.min(total, Math.ceil((1000 - holder.cash) / victimPrice));
        sell = needSell;
        hold = total - needSell;
      }
    } else {
      sell = total;
    }

    // 现金不足强制卖出
    if (holder.cash < 800 && hold > 0) {
      sell += hold;
      hold = 0;
    }

    var disposition = { action: 'resolveHolder', hold: hold, trade: trade, sell: sell };
    if (this.difficulty === 'hard' && game.mode === 'classic' && game.playerCount === 3 && !game._sim) {
      return this._retainForRefounding(game, disposition);
    }
    return disposition;
  };

  AI.prototype._retainForRefounding = function (game, disposition) {
    if (disposition.sell < 2 || game.tiles.length <= 12) return disposition;
    const { currentHolder, currentVictim, currentVictimPrice } = game.pendingMerge;
    const holder = game.players[currentHolder];
    const rivalShares = Math.max(...game.players.filter(p => p !== holder).map(p => p.shares[currentVictim]));
    if (Math.max(2, rivalShares + 1) > disposition.hold + disposition.sell) return disposition;

    const forecast = this._cloneGame(game);
    forecast._sim = true;
    forecast.resolveHolder(disposition);
    while (forecast.phase === 'resolveHolder') forecast.resolveHolder(this.decideHolder(forecast));
    if (forecast.canDeclareEnd() || !forecast.hasOpenChain()) return disposition;

    const nextFounder = forecast.players[currentHolder];
    const foundingTiles = nextFounder.hand.filter(tile => forecast.analyzeTile(tile).type === 'found');
    if (!foundingTiles.length) return disposition;
    const turnDistance = (currentHolder - forecast.currentPlayer + game.playerCount) % game.playerCount || game.playerCount;
    const founderShare = forecast.bankShares[currentVictim] > 0 ? 1 : 0;
    const target = Math.max(2, rivalShares + 1 - (turnDistance === 1 ? founderShare : 0));
    const keep = target - disposition.hold;
    const newCash = holder.cash + (disposition.sell - keep) * currentVictimPrice;
    const size = Math.min(...foundingTiles.map(tile => 1 + this._countAdjacentNeutrals(forecast, tile)));
    const tier = CHAINS[currentVictim].tier;
    const price = E.stockPrice(tier, size);
    if (keep <= 0 || newCash < MAX_BUY * price) return disposition;

    const followUp = foundingTiles.some(tile => nextFounder.hand.some(other => other !== tile &&
      this._tilesConnected(forecast, tile, other)));
    const projectedRivalShares = Math.max(...forecast.players.filter(p => p !== nextFounder).map(p => p.shares[currentVictim]));
    const rankBuffer = Math.min(MAX_BUY, Math.floor(newCash / price) - 1);
    const defensible = target + founderShare > projectedRivalShares + rankBuffer;
    const cost = keep * currentVictimPrice;
    const value = keep * price + E.bonusFor(tier, size, game.mode)[0];
    if (turnDistance >= game.playerCount && !followUp && cost > 2 * price) return disposition;
    if (!defensible && !followUp && cost > value * 0.55) return disposition;
    return { ...disposition, hold: target, sell: disposition.sell - keep };
  };

  // ---------- 买股（组合优化） ----------

  AI.prototype.decideBuy = function (game) {
    var p = game.players[game.currentPlayer];
    var phase = getGamePhase(game);

    if (game.endAfterTurn) return { action: 'buyStock', shares: this._bestBuysForEndgame(game, p) };

    if (game.canDeclareEnd()) {
      if (this.difficulty === 'hard') {
        var finalBuys = this._bestBuysForEndgame(game, p);
        var margin = this._settlementMargin(this._finalCashAtEnd(game, finalBuys), p.index);
        return { action: margin > 0 ? 'declareEnd' : 'buyStock', shares: finalBuys };
      }
      if (this._shouldDeclareEnd(game, p)) return { action: 'declareEnd' };
    }

    // 简单难度：偶发"忘记买股"，给新手留出追赶空间
    if (this.features.buyMistake > 0 && Math.random() < this.features.buyMistake) {
      return { action: 'buyStock', shares: new Array(CHAIN_COUNT).fill(0) };
    }

    // 终局感知买入：对手下回合可能宣布结束时，启发式评分已失真，
    // 改为直接枚举买入组合并精确最大化"终局结算现金"（争夺奖金/抢库存）
    if (this.features.endgameBuying && this._endgameBuyingMode(game, p.index)) {
      return { action: 'buyStock', shares: this._bestBuysForEndgame(game, p) };
    }

    var budget = p.cash;
    var reserveCash = phase === 'early' ? 400 : (phase === 'mid' ? 200 : 50);
    var availableBudget = Math.max(0, budget - reserveCash);

    var candidates = [];
    for (var c = 0; c < CHAIN_COUNT; c++) {
      if (!game.chainFounded[c] || game.bankShares[c] <= 0) continue;
      var size = game.chainSize[c];
      var tier = CHAINS[c].tier;
      var price = E.stockPrice(tier, size);
      if (price <= 0) continue;

      var score = this.scoreStockBuy(game, p, c, phase);
      score = this._noisy(score);
      var maxAffordable = Math.floor(availableBudget / price);
      var maxBuy = Math.min(3, game.bankShares[c], maxAffordable);
      candidates.push({ c: c, price: price, score: score, maxBuy: maxBuy, tier: tier, size: size });
    }

    candidates.sort(function (a, b) { return b.score - a.score; });

    var buys = new Array(CHAIN_COUNT).fill(0);

    if (this.features.naiveBuy) {
      // 简单难度：只买最看好的一家，最多 2 股（不做组合优化与大股东争夺计算）
      if (candidates.length > 0) {
        var top = candidates[0];
        buys[top.c] = Math.min(2, top.maxBuy);
      }
      return { action: 'buyStock', shares: buys };
    }

    // 组合优化：枚举 top 候选的组合
    var bestCombination = this._optimizeBuys(candidates, availableBudget, p, game);
    if (this.difficulty === 'hard' && game.mode === 'classic' && game.playerCount === 3 && !game._sim) {
      bestCombination = this._adjustBuyLiquidity(game, p, candidates, availableBudget, bestCombination);
    }

    if (bestCombination) {
      for (var i = 0; i < bestCombination.length; i++) {
        buys[bestCombination[i].c] += bestCombination[i].n;
      }
    }

    return { action: 'buyStock', shares: buys };
  };

  // Estimate the next useful investment from the board and our own hand.
  AI.prototype._nextTurnInvestment = function (game, player, candidates) {
    var reserve = 0;
    for (const tile of player.hand) {
      const { type, growChain, mergeChains } = game.analyzeTile(tile);
      if (type === 'merge' && game.isPlayable(tile)) {
        const largest = Math.max(...mergeChains.map(c => game.chainSize[c]));
        const payouts = game.players.map(() => 0);
        // Only count bonuses from chains that will be absorbed regardless of who survives.
        for (const chain of mergeChains.filter(c => game.chainSize[c] < largest)) {
          const bonus = E.bonusFor(CHAINS[chain].tier, game.chainSize[chain], game.mode);
          for (const payment of E.bonusPayments(game.players.map(p => p.shares[chain]), bonus, game.mode)) {
            for (const holder of payment.holders) payouts[holder.idx] += payment.each;
          }
        }
        if (payouts[player.index] >= 1800 && payouts[player.index] === Math.max(...payouts)) {
          return { reserve: 0, mergerCash: true };
        }
      }
      if (type === 'found' && game.hasOpenChain()) {
        const tiers = CHAINS.filter((_, c) => !game.chainFounded[c]).map(chain => chain.tier);
        reserve = Math.max(reserve, 2 * E.stockPrice(Math.max(...tiers), 2));
      }
      if (type === 'grow') {
        const candidate = candidates.find(c => c.c === growChain);
        if (!candidate || candidate.size >= SAFE_SIZE) continue;
        const needed = this._nextMajorityThreshold(game, player, growChain);
        if (needed > 0 && needed <= 2 && game.bankShares[growChain] >= needed) {
          reserve = Math.max(reserve, needed * E.stockPrice(candidate.tier, candidate.size + 1));
        }
      }
    }
    return { reserve, mergerCash: false };
  };

  AI.prototype._adjustBuyLiquidity = function (game, player, candidates, budget, baseline) {
    if (!baseline || game.tiles.length <= 12 || player.cash >= 4000) return baseline;
    const remainder = player.cash - baseline.reduce((spent, buy) => spent + buy.n * buy.price, 0);
    if (remainder >= 1000) return baseline;

    const next = this._nextTurnInvestment(game, player, candidates);
    if (next.mergerCash) {
      if (budget === player.cash) return baseline;
      const affordable = candidates.map(c => ({
        ...c, maxBuy: Math.min(MAX_BUY, game.bankShares[c.c], Math.floor(player.cash / c.price))
      }));
      return this._optimizeBuys(affordable, player.cash, player, game);
    }
    if (next.reserve <= remainder) return baseline;
    const adjusted = this._optimizeBuys(candidates, player.cash - next.reserve, player, game);
    if (!adjusted) return baseline;
    for (const buy of baseline) {
      const kept = adjusted.find(order => order.c === buy.c)?.n || 0;
      const needed = this._nextMajorityThreshold(game, player, buy.c);
      if (kept < buy.n && (game.chainSize[buy.c] < 8 || (needed <= buy.n && needed > kept))) return baseline;
    }
    return adjusted;
  };

  // 组合优化买股
  AI.prototype._optimizeBuys = function (candidates, budget, player, game) {
    if (candidates.length === 0 || budget <= 0) return null;

    // 取 top 5 候选（避免组合爆炸）
    var top = candidates.slice(0, 5);
    var bestCombo = null, bestScore = -Infinity;
    var self = this;

    function dfs(idx, remaining, count, current, totalScore) {
      if (count === 3 || idx === top.length) {
        // 加入大股东争夺加分
        var adjustedScore = totalScore + self._majorityBonus(game, player, current);
        if (adjustedScore > bestScore) {
          bestScore = adjustedScore;
          bestCombo = current.slice();
        }
        return;
      }
      var cand = top[idx];
      // 不买这家
      dfs(idx + 1, remaining, count, current, totalScore);
      // 买 1..maxBuy
      for (var n = 1; n <= cand.maxBuy && n <= 3 - count; n++) {
        var cost = n * cand.price;
        if (cost > remaining) break;
        current.push({ c: cand.c, n: n, price: cand.price });
        // 边际效用按大股东阈值塑形：
        // 跨阈前的股份都是争大股东的关键筹码（每股等值），
        // 跨阈后的股份仅巩固作用，陡减；无阈值时标准递减
        var threshold = self._nextMajorityThreshold(game, player, cand.c);
        var totalMarginal = 0;
        for (var k = 1; k <= n; k++) {
          var factor;
          if (threshold === Infinity) factor = Math.pow(0.85, k - 1);
          else if (k < threshold) factor = 1;
          else if (k === threshold) factor = 1.2;
          else factor = 0.5 * Math.pow(0.8, k - threshold - 1);
          totalMarginal += cand.score * factor;
        }
        dfs(idx + 1, remaining - cost, count + n, current, totalScore + totalMarginal);
        current.pop();
      }
    }

    dfs(0, budget, 0, [], 0);
    return bestCombo;
  };

  // 距离下一个大股东阈值还需几股（并列第二/并列第一/成为第一均算阈值）
  // 返回 Infinity 表示无有意义的阈值（已是稳固第一等）
  AI.prototype._nextMajorityThreshold = function (game, player, chain) {
    var myShares = player.shares[chain];
    var mh = getMajorHolders(game, chain);
    if (!mh.first) return 1; // 买入即成唯一股东
    if (mh.first.idx === player.index) return Infinity; // 已是第一，无跨阈跳变
    var reachTieFirst = mh.first.n - myShares;
    var reachSecond = Infinity;
    if (mh.second && mh.second.idx !== player.index) {
      reachSecond = mh.second.n - myShares;
    }
    var best = Math.min(reachTieFirst, reachSecond);
    return best >= 1 ? best : Infinity;
  };

  // 大股东争夺加分（关键策略：奖金是最大收益来源，争大股优先级最高）
  // 包含股票拒绝（denial）策略：买入阻止对手达到大股东
  AI.prototype._majorityBonus = function (game, player, current) {
    if (current.length === 0) return 0;
    var bonus = 0;
    var byChain = {};
    for (var i = 0; i < current.length; i++) {
      byChain[current[i].c] = (byChain[current[i].c] || 0) + current[i].n;
    }
    var myRank = getPlayerRank(game, player.index);
    for (var c in byChain) {
      var chainIdx = parseInt(c);
      var buyN = byChain[c];
      var newShares = player.shares[chainIdx] + buyN;
      var mh = getMajorHolders(game, chainIdx);
      var tier = CHAINS[chainIdx].tier;
      var size = game.chainSize[chainIdx];
      var price = E.stockPrice(tier, size);
      if (price <= 0) continue;
      var firstBonus = E.bonusFor(tier, size, game.mode)[0];
      var secondBonus = E.bonusFor(tier, size, game.mode)[1];

      if (mh.first) {
        if (mh.first.idx === player.index) {
          // 已是第一：巩固地位（防止对手反超）
          if (mh.second) {
            var oppSecond = mh.second.n;
            var newLead = newShares - oppSecond;
            if (newLead >= 3) bonus += 50; // 稳固领先
            else if (newLead >= 1) bonus += 80; // 险胜，需要巩固
            else bonus += 120; // 并列危险，必须巩固
          } else {
            bonus += 30; // 唯一股东，地位稳
          }
        } else {
          // 争第一：这是最高价值操作
          if (newShares > mh.first.n) {
            // 反超！第一奖金归我
            bonus += firstBonus / price * 100;
            // 安全连锁反超价值更高（奖金锁定）
            if (size >= SAFE_SIZE) bonus += 80;
          } else if (newShares === mh.first.n) {
            // 并列第一：奖金被均分且对手下回合可买股打破并列，奖励减半
            bonus += firstBonus / price * 25;
          } else if (mh.first.n - newShares === 1) {
            // 差1股就能并列（对手同样在买入，机会打折）
            bonus += firstBonus / price * 35;
          } else if (mh.first.n - newShares === 2) {
            // 差2股
            bonus += secondBonus / price * 40;
          } else if (mh.first.n - newShares <= 4) {
            // 差3-4股，争第二
            bonus += secondBonus / price * 25;
          }
        }
      } else {
        // 无第一：买入即第一
        bonus += firstBonus / price * 60;
      }

      // === 股票拒绝（denial）策略 ===
      // 买入会减少银行库存，阻止对手达到大股东
      // 价值 = 被拒绝的奖金 × 对手达成的概率 × 我方排名权重
      if (this.features.denial) {
        bonus += this._stockDenialValue(game, player, chainIdx, buyN, mh, myRank);
      }
    }
    return bonus;
  };

  // 股票拒绝价值：评估买入 N 股能阻止对手获得的奖金期望
  AI.prototype._stockDenialValue = function (game, player, chain, buyN, mh, myRank) {
    var tier = CHAINS[chain].tier;
    var size = game.chainSize[chain];
    var price = E.stockPrice(tier, size);
    if (price <= 0) return 0;

    var firstBonus = E.bonusFor(tier, size, game.mode)[0];
    var secondBonus = E.bonusFor(tier, size, game.mode)[1];
    var bankBefore = game.bankShares[chain];
    var bankAfter = bankBefore - buyN;

    // 领先者更应拒绝（保护领先优势）；落后者更应投资自身而非拒绝
    var rankWeight = myRank === 0 ? 1.0 : 0.5;

    var denialValue = 0;

    // 情况1：对手是当前大股东，我买入阻止其巩固
    // （此情况已在 _majorityBonus 主逻辑中处理，这里不重复）

    // 情况2：对手差几股就能争大股东，我买入减少库存使其无法反超
    for (var opp = 0; opp < game.playerCount; opp++) {
      if (opp === player.index) continue;
      var oppShares = game.players[opp].shares[chain];
      // 对手持股>0 且非当前第一（否则主逻辑已处理）
      if (oppShares === 0) continue;
      if (mh.first && mh.first.idx === opp) continue;

      // 对手要争第一需要的股数
      var targetFirst = mh.first ? mh.first.n + 1 - oppShares : 1 - oppShares;
      // 对手要争第二需要的股数
      var targetSecond = mh.second ? mh.second.n + 1 - oppShares : (mh.first ? 1 - oppShares : 0);

      // 库存充足时对手可买；我买入后库存不足则阻止
      if (targetFirst > 0 && targetFirst <= MAX_BUY) {
        // 对手下回合最多买3股，能否达到第一
        var oppCanReachFirst = bankBefore >= targetFirst;
        var oppCanReachFirstAfter = bankAfter >= targetFirst;
        if (oppCanReachFirst && !oppCanReachFirstAfter) {
          // 我买入直接阻止对手争第一
          denialValue += firstBonus / price * 40 * rankWeight;
        } else if (oppCanReachFirst) {
          // 对手仍可达，但我买入提高了其成本（库存减少）
          denialValue += firstBonus / price * 8 * rankWeight * (buyN / 3);
        }
      }
      if (targetSecond > 0 && targetSecond <= MAX_BUY) {
        var oppCanReachSecond = bankBefore >= targetSecond;
        var oppCanReachSecondAfter = bankAfter >= targetSecond;
        if (oppCanReachSecond && !oppCanReachSecondAfter) {
          denialValue += secondBonus / price * 20 * rankWeight;
        }
      }
    }

    // 情况3：库存极度稀缺（≤3），任何买入都锁定大股东地位
    // （稀缺性已在 scoreStockBuy 中奖励，这里仅补充拒绝价值）
    if (bankAfter <= 3 && bankBefore > 3) {
      // 我买入使库存进入稀缺区，对手几乎无法争大股东
      var currentMh = getMajorHolders(game, chain);
      if (currentMh.first && currentMh.first.idx === player.index) {
        // 我是大股东，买入锁定：拒绝价值=奖金确定性
        denialValue += 30 * rankWeight;
      }
    }

    return denialValue;
  };

  // 买股评分
  AI.prototype.scoreStockBuy = function (game, p, chain, phase) {
    var size = game.chainSize[chain];
    var tier = CHAINS[chain].tier;
    var price = E.stockPrice(tier, size);
    var myShares = p.shares[chain];
    var mh = getMajorHolders(game, chain);
    var score = 0;

    var firstBonus = E.bonusFor(tier, size, game.mode)[0];
    var secondBonus = E.bonusFor(tier, size, game.mode)[1];

    // 创始人 found-and-buy 组合：刚成立连锁时，买入锁定大股东
    // 特征：我是唯一持股者、持股1股、连锁规模小
    if (myShares === 1 && mh.first && mh.first.idx === p.index && mh.all.length === 1 && size <= 5) {
      score += 80; // 强烈优先买入刚成立的连锁
    }

    if (mh.first === null) {
      score += firstBonus / price / 5;
    } else if (mh.first.idx === p.index) {
      score += 35;
      if (mh.second) {
        var seconds = mh.all.filter(function (h) { return h.n === mh.second.n && h.idx !== p.index; });
        if (seconds.length > 0) {
          var closest = seconds[0];
          if (myShares - closest.n <= 2) score += 35;
          if (myShares - closest.n <= 0) score += 40; // 被反超危险
        }
      } else {
        // 唯一股东：巩固
        score += 20;
      }
      if (size >= SAFE_SIZE) score += 50;
    } else {
      var secondHeld = mh.second ? mh.second.n : 0;
      if (myShares >= secondHeld - 1 && myShares < mh.first.n - 1) {
        score += 25;
        score += (secondBonus / price) / 6;
      }
      var diff = mh.first.n - myShares;
      if (diff <= 3 && diff >= 1) {
        score += 25 + (3 - diff) * 15;
        score += firstBonus / price / 8;
      }
      if (mh.first.n >= 6 && size >= 6) {
        score += 12;
      }
    }

    var pot = countGrowthTiles(game, p, chain);
    score += pot.grow * 20;

    var bands = [2, 3, 4, 5, 6, 11, 21, 31, 41];
    for (var b = 0; b < bands.length; b++) {
      if (size < bands[b]) {
        var dist = bands[b] - size;
        var priceJump = E.stockPrice(tier, bands[b]) - price;
        if (dist <= 5) score += (priceJump / price) * 25;
        break;
      }
    }

    if (size >= SAFE_SIZE) score += 30;
    else if (size >= 8) score += 18;
    else if (size <= 4) score += tier * 10;

    // 棋盘位置价值：位置好的连锁未来扩张潜力大，更值得持有
    if (size < SAFE_SIZE) {
      var posValue = this._chainPositionValue(game, chain);
      score += (posValue - 0.5) * 30;
    }

    score += tier * 14;

    var valueRatio = (tier + 1) * 200 / price;
    score += valueRatio * 6;

    score += Math.min(myShares, 8) * 5;

    // 银行库存稀缺性：库存越少，每股价值越高（对手无法买入争大股东）
    var bankAvail = game.bankShares[chain];
    if (bankAvail <= 3) score += 40;      // 极度稀缺：大股东地位几乎锁定
    else if (bankAvail <= 6) score += 25; // 稀缺：对手难以反超
    else if (bankAvail <= 10) score += 12; // 偏少

    if (phase === 'late') {
      if (size < SAFE_SIZE) score -= 25;
      if (mh.first && mh.first.idx === p.index) score += 25;
    }
    if (phase === 'early') {
      if (size <= 4 && pot.grow >= 1) score += 12;
    }

    // 预合并买入：手中有合并牌能让此连锁成为吞并方，提前买入享升值
    for (var hi = 0; hi < p.hand.length; hi++) {
      var ht = p.hand[hi];
      if (!game.isPlayable(ht)) continue;
      var hres = game.analyzeTile(ht);
      if (hres.type !== 'merge') continue;
      if (hres.mergeChains.indexOf(chain) < 0) continue;
      // 检查此连锁是否能成为吞并方（规模最大且非安全）
      var mergeSizes = hres.mergeChains.map(function (mc) { return game.chainSize[mc]; });
      var mergeMaxSize = Math.max.apply(null, mergeSizes);
      if (game.chainSize[chain] !== mergeMaxSize) continue;
      if (game.chainSize[chain] >= SAFE_SIZE) continue; // 安全连锁不参与合并
      // 计算合并后新规模和价格升值
      var victimTotalSize = 0;
      for (var vj = 0; vj < hres.mergeChains.length; vj++) {
        if (hres.mergeChains[vj] !== chain) victimTotalSize += game.chainSize[hres.mergeChains[vj]];
      }
      var postMergeSize = size + victimTotalSize + 1;
      var postMergePrice = E.stockPrice(tier, postMergeSize);
      var appreciation = postMergePrice - price;
      if (appreciation > 0) {
        // 买入后立即升值，每股获利 = appreciation
        score += (appreciation / price) * 60;
        // 如果合并后跨安全线，额外加分（锁定奖金）
        if (size < SAFE_SIZE && postMergeSize >= SAFE_SIZE) score += 50;
      }
      break; // 只需找到一张合并牌即可
    }

    // === 牌堆概率意识：晚期牌堆少时，估算连锁成长概率 ===
    // 概率高 = 连锁未来会涨 = 股票升值潜力大 = 更值得买入
    if (phase === 'late' && game.tiles.length > 0 && game.tiles.length <= 25) {
      var growthProb = this._chainGrowthProbability(game, chain);
      if (growthProb > 0.3) {
        // 高成长概率：股票未来升值潜力
        var nextBand = this._nextSizeBand(size);
        if (nextBand > 0) {
          var nextPrice = E.stockPrice(tier, nextBand);
          var appreciation = nextPrice - price;
          // 期望升值 = 每股升值 × 成长概率 × 持股数（未来自己也会持有更多）
          var expectedAppreciation = appreciation * growthProb * 0.4;
          score += (expectedAppreciation / price) * 40;
        }
        // 接近安全线且高成长概率：买入+成长=锁定奖金
        if (size >= 8 && size < SAFE_SIZE) {
          score += growthProb * 30;
        }
      } else if (growthProb < 0.1 && size < SAFE_SIZE) {
        // 低成长概率：连锁难长大，股票升值无望，减分
        score -= 15;
      }
    }

    return score;
  };

  // 估算连锁下回合成长概率（基于牌堆中可成长牌的比例）
  // 空位牌可能在牌堆中，也可能在玩家手中；玩家手中的空位牌同样可能被对手打出成长该连锁，
  // 因此统一计入成长来源：prob = growthTiles / (牌堆数 + 所有手牌数)
  AI.prototype._chainGrowthProbability = function (game, chain) {
    if (game.tiles.length === 0) return 0;
    // 找出能让此连锁扩张的牌（相邻空位/中立牌）
    var growthTiles = 0;
    var countedTiles = {};
    for (var t in game.board) {
      if (game.board[t].chain !== chain) continue;
      var neighbors = game._neighbors(t);
      for (var i = 0; i < neighbors.length; i++) {
        var n = neighbors[i];
        if (countedTiles[n]) continue;
        var cell = game.board[n];
        // 空位（不在棋盘上）= 可能在牌堆或玩家手中
        if (!cell) {
          growthTiles++;
          countedTiles[n] = true;
        }
        // 中立牌相邻 = 放在此处会吸收中立牌，也算成长
        else if (cell.chain < 0) {
          growthTiles++;
          countedTiles[n] = true;
        }
      }
    }
    // 可成长牌候选池 = 牌堆 + 所有玩家手牌（手牌里的空位牌同样可能被打出）
    var totalHand = 0;
    for (var p = 0; p < game.playerCount; p++) {
      totalHand += game.players[p].hand.length;
    }
    var pool = game.tiles.length + totalHand;
    if (pool <= 0) return 0;
    var prob = growthTiles / pool;
    return Math.min(prob, 1);
  };

  // 获取下一个规模档位
  AI.prototype._nextSizeBand = function (size) {
    var bands = [2, 3, 4, 5, 6, 11, 21, 31, 41];
    for (var i = 0; i < bands.length; i++) {
      if (size < bands[i]) return bands[i];
    }
    return 0; // 已达最高档
  };

  // 精确终局判断：领先即宣布锁定胜局，落后不宣布争取翻盘
  // 净资产比较已含大股东奖金期望（estimateNetWorth），避免误判领先/落后
  AI.prototype._shouldDeclareEnd = function (game, p) {
    // 全连锁达41格：游戏已无悬念
    var allEnd = true;
    for (var ce = 0; ce < CHAIN_COUNT; ce++) {
      if (game.chainFounded[ce] && game.chainSize[ce] < END_SIZE) { allEnd = false; break; }
    }
    if (allEnd) return true;

    // 以真实结算差额判断能否锁定胜局。
    return this._settlementMargin(this._finalCashAtEnd(game, null), p.index) > 0;
  };

  // 终局感知买入模式：对手下回合可能宣布结束时，买入目标从"中期启发式"切换为"终局结算最大化"
  AI.prototype._endgameBuyingMode = function (game, playerIdx) {
    // 结束条件已满足：我不宣布（通常是结算非第一）则对手下回合宣布即结算
    if (game.canDeclareEnd()) return true;
    // 对手下回合可通过出牌触发结束并宣布
    return this._opponentCanDeclareNextTurn(game, playerIdx);
  };

  // Precompute each chain's change in dividends, then compare every legal basket.
  // Purchases recover their price at settlement, so only the bonus changes net worth.
  AI.prototype._bestBuysForEndgame = function (game, p) {
    var self = this;
    var cash = this._finalCashAtEnd(game, null);
    var buys = new Array(CHAIN_COUNT).fill(0);
    var best = buys.slice();
    var bestMargin = this._settlementMargin(cash, p.index);
    var candidates = [];
    for (var c = 0; c < CHAIN_COUNT; c++) {
      if (!game.chainFounded[c] || game.bankShares[c] <= 0) continue;
      var price = E.stockPrice(CHAINS[c].tier, game.chainSize[c]);
      var limit = Math.min(MAX_BUY, game.bankShares[c], Math.floor(p.cash / price));
      if (limit === 0) continue;
      var baseline = this._settlementBonus(game, c, 0);
      var changes = [null];
      for (var n = 1; n <= limit; n++) {
        changes.push(this._settlementBonus(game, c, n).map(function (amount, idx) {
          return amount - baseline[idx];
        }));
      }
      candidates.push({ chain: c, price: price, changes: changes });
    }
    function search(start, budget, count) {
      for (var i = start; i < candidates.length; i++) {
        var cand = candidates[i];
        for (var n = 1; n < cand.changes.length && n <= count && n * cand.price <= budget; n++) {
          var delta = cand.changes[n];
          for (var idx = 0; idx < cash.length; idx++) cash[idx] += delta[idx];
          buys[cand.chain] = n;
          var margin = self._settlementMargin(cash, p.index);
          if (margin > bestMargin) {
            bestMargin = margin;
            best = buys.slice();
          }
          if (n < count) search(i + 1, budget - n * cand.price, count - n);
          buys[cand.chain] = 0;
          for (var idx = 0; idx < cash.length; idx++) cash[idx] -= delta[idx];
        }
      }
    }
    search(0, p.cash, MAX_BUY);
    return best;
  };

  AI.prototype._settlementMargin = function (cash, playerIdx) {
    var rival = -Infinity;
    for (var i = 0; i < cash.length; i++) {
      if (i !== playerIdx) rival = Math.max(rival, cash[i]);
    }
    return cash[playerIdx] - rival;
  };

  AI.prototype._settlementBonus = function (game, chain, buyCount) {
    var shares = game.players.map(function (player) {
      return player.shares[chain] + (player.index === game.currentPlayer ? buyCount : 0);
    });
    var bonuses = new Array(game.playerCount).fill(0);
    var rates = E.bonusFor(CHAINS[chain].tier, game.chainSize[chain], game.mode);
    E.bonusPayments(shares, rates, game.mode).forEach(function (payment) {
      payment.holders.forEach(function (holder) { bonuses[holder.idx] = payment.each; });
    });
    return bonuses;
  };

  // Settle shares and bonuses exactly as the game engine does.
  AI.prototype._finalCashAtEnd = function (game, buys) {
    var cash = game.players.map(function (player) { return player.cash; });
    for (var c = 0; c < CHAIN_COUNT; c++) {
      if (!game.chainFounded[c]) continue;
      var n = buys ? buys[c] || 0 : 0;
      var bonus = this._settlementBonus(game, c, n);
      var price = E.stockPrice(CHAINS[c].tier, game.chainSize[c]);
      for (var i = 0; i < game.playerCount; i++) {
        cash[i] += game.players[i].shares[c] * price + bonus[i];
      }
    }
    return cash;
  };

  // 模拟立即结束游戏后我的排名；buys 为本回合先执行的买入（可选）
  AI.prototype._simulateEndRank = function (game, playerIdx, buys) {
    var finalCash = this._finalCashAtEnd(game, buys);
    var myFinal = finalCash[playerIdx];
    var rank = 0;
    for (var k = 0; k < game.playerCount; k++) {
      if (k !== playerIdx && finalCash[k] > myFinal) rank++;
    }
    return rank;
  };

  // 预测对手下回合能否宣布结束（基于当前局面+对手可能的出牌）
  AI.prototype._opponentCanDeclareNextTurn = function (game, playerIdx) {
    // 结束条件：所有现存连锁 >= SAFE_SIZE，或任一连锁 >= END_SIZE
    // 若当前已满足，任何对手下回合都能直接宣布
    if (game.canDeclareEnd()) return true;

    // 信息屏蔽模式：不看对手手牌，按棋盘位置判断"存在能触发终局的空位"，
    // 并按对手持有该牌的概率门槛过滤（无牌可抽时必然为假）
    if (this.hiddenHands) return this._endTriggerThreatFromBoard(game, playerIdx);

    for (var opp = 0; opp < game.playerCount; opp++) {
      if (opp === playerIdx) continue;
      var op = game.players[opp];

      for (var i = 0; i < op.hand.length; i++) {
        var tile = op.hand[i];
        if (game.isPlayable(tile) && this._placementMayUnlockEnd(game, tile, game.analyzeTile(tile))) return true;
      }
    }
    return false;
  };

  // 信息屏蔽版终局触发威胁：枚举棋盘上能触发终局条件的空位
  // （对手持有连接牌的概率 ≈ 对手手牌总数/未知牌总数，无剩余牌时不成立）
  AI.prototype._endTriggerThreatFromBoard = function (game, playerIdx) {
    var totalHand = 0;
    for (var op = 0; op < game.playerCount; op++) {
      if (op !== playerIdx) totalHand += game.players[op].hand.length;
    }
    var unknown = game.tiles.length + totalHand;
    if (unknown <= 0 || totalHand === 0) return false;
    var holderProb = Math.min(1, totalHand / unknown);
    // 对手大概率持有触发牌才视为紧迫威胁（保守门槛）
    if (holderProb < 0.3) return false;

    for (var t in game.board) {
      if (!game.board[t]) continue;
      var neighbors = game._neighbors(t);
      for (var i = 0; i < neighbors.length; i++) {
        var n = neighbors[i];
        if (game.board[n]) continue; // 只考虑空位
        var res = game.analyzeTile(n);
        if (res.type === 'grow') {
          var newSize = game.chainSize[res.growChain] + 1 + this._countAdjacentNeutrals(game, n);
          if (newSize >= END_SIZE) return true;
        } else if (res.type === 'merge') {
          if (!game.isPlayable(n)) continue;
          var sizes = res.mergeChains.map(function (c) { return game.chainSize[c]; });
          var maxSize = Math.max.apply(null, sizes);
          var totalSize = 1;
          for (var m = 0; m < res.mergeChains.length; m++) totalSize += game.chainSize[res.mergeChains[m]];
          if (totalSize >= END_SIZE) return true;
          // 合并后所有存续连锁均安全
          if (totalSize >= SAFE_SIZE) {
            var allSafe = true;
            for (var c = 0; c < CHAIN_COUNT; c++) {
              if (!game.chainFounded[c]) continue;
              if (res.mergeChains.indexOf(c) >= 0) continue;
              if (game.chainSize[c] < SAFE_SIZE) { allSafe = false; break; }
            }
            if (allSafe) return true;
          }
        }
      }
    }
    return false;
  };

  var AcquireAI = { AI: AI };
  // 难度档位对外暴露，供 UI/服务端做入参校验
  AI.DIFFICULTY_LEVELS = DIFFICULTY_LEVELS;
  AI.normalizeDifficulty = normalizeDifficulty;
  global.AcquireAI = AcquireAI;
  if (typeof module !== 'undefined' && module.exports) module.exports = AcquireAI;
})(typeof window !== 'undefined' ? window : globalThis);
