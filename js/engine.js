// ============================================================
// 并购（Acquire）核心引擎
// 纯逻辑实现，不依赖 DOM。所有规则按 Avalon Hill 标准版还原。
// ============================================================

(function (global) {
  'use strict';

  // ---------- 常量 ----------
  // 列 A-I（1-9），行 1-12
  var COLS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I']; // 9 列
  var ROWS = 12; // 12 行
  var TOTAL_TILES = COLS.length * ROWS; // 108

  // 7 家连锁：大模型厂商品牌池。顺序与档位由 aihot.news 排行榜决定（js/model-order.js，
  // 由 scripts/update-model-order.js 每日生成）：
  //   榜单顺序即数组顺序（第 1 名在前）；名次 1-2 高档、3-5 中档、6-7 低档。
  // logo 取排行榜页面同款 SVG（本地 logos/ 目录），圆形品牌色底 + object-fit:contain 展示，
  // 加载失败兜底显示品牌名首字。
  var VENDOR_CHAINS = {
    'openai':    { name: 'GPT',    color: '#000000', logo: 'logos/openai.svg' },    // 黑线交织
    'anthropic': { name: 'Claude', color: '#D97757', logo: 'logos/anthropic.svg' }, // 橙火花
    'meta':      { name: 'Meta',   color: '#EEF1F5', logo: 'logos/meta.svg' },      // 浅底 + Meta 蓝渐变（logo 保留原多彩渐变）
    'z-ai':      { name: '智谱',   color: '#000000', logo: 'logos/z-ai.svg' },      // 黑底白 Z
    'xai':       { name: 'Grok',   color: '#000000', logo: 'logos/xai.svg' },       // 黑底白标
    'moonshot':  { name: 'Kimi',   color: '#007AFF', logo: 'logos/moonshot.svg' },  // 蓝色气泡
    'qianwen':   { name: '千问',   color: '#615CED', logo: 'logos/qianwen.svg' }    // 通义紫
  };
  // 默认顺序（离线兜底 / 首次运行）：与当前排行榜名次一致
  var DEFAULT_VENDORS = ['openai', 'anthropic', 'meta', 'z-ai', 'xai', 'moonshot', 'qianwen'];
  // 名次 → 档位：榜前二=高档（对应经典版 Sackson/Continental 的强势品牌位）
  var TIER_BY_RANK = [2, 2, 1, 1, 1, 0, 0];

  function buildChains(vendors) {
    if (!Array.isArray(vendors)) return null;
    var list = [];
    for (var i = 0; i < vendors.length && list.length < 7; i++) {
      var v = VENDOR_CHAINS[vendors[i]];
      if (!v) continue; // 未知厂商 id 直接跳过
      list.push({ vendor: vendors[i], name: v.name, color: v.color, tier: TIER_BY_RANK[i] == null ? 1 : TIER_BY_RANK[i], logo: v.logo });
    }
    return list.length === 7 ? list : null;
  }

  // 按厂商 id 顺序表应用连锁定义（原地替换，保持数组引用不变，ui/ai 已捕获引用）
  function applyChains(list, meta) {
    if (!Array.isArray(list) || list.length !== 7) return false;
    var clean = list.map(function (c) {
      return { vendor: c.vendor || '', name: String(c.name), color: String(c.color), tier: c.tier | 0, logo: String(c.logo) };
    });
    CHAINS.splice(0, CHAINS.length);
    Array.prototype.push.apply(CHAINS, clean);
    if (meta && meta.updatedAt) MODEL_ORDER.updatedAt = meta.updatedAt;
    if (meta && meta.source) MODEL_ORDER.source = meta.source;
    return true;
  }

  function applyModelOrder(order) {
    if (!order || !Array.isArray(order.vendors)) return false;
    var list = buildChains(order.vendors);
    if (!list) return false;
    return applyChains(list, order);
  }

  var CHAINS = buildChains(DEFAULT_VENDORS);
  var MODEL_ORDER = { source: 'builtin', updatedAt: '' };

  // Node 侧：尝试加载每日生成的顺序配置（浏览器由 index.html 在 engine.js 之前引入）
  if (typeof module !== 'undefined' && module.exports && typeof require === 'function') {
    try {
      require('./model-order.js');
      applyModelOrder(globalThis.AcquireModelOrder);
    } catch (e) { /* 首次安装或文件缺失：使用内置默认顺序 */ }
  } else if (global.AcquireModelOrder) {
    applyModelOrder(global.AcquireModelOrder);
  }

  var CHAIN_COUNT = CHAINS.length; // 7
  var SHARES_PER_CHAIN = 25;

  // 股价表：按规模区间返回股价（9 档，对应官方参考表）
  // [低档(Tower/Worldwide), 中档(Festival/American/Imperial), 高档(Continental/Sackson)]
  function stockPrice(tier, size) {
    if (size < 2) return 0; // 未成立的连锁无股价
    var band;
    if (size === 2) band = [200, 300, 400];
    else if (size === 3) band = [300, 400, 500];
    else if (size === 4) band = [400, 500, 600];
    else if (size === 5) band = [500, 600, 700];
    else if (size <= 10) band = [600, 700, 800];
    else if (size <= 20) band = [700, 800, 900];
    else if (size <= 30) band = [800, 900, 1000];
    else if (size <= 40) band = [900, 1000, 1100];
    else band = [1000, 1100, 1200];
    return band[tier];
  }

  // 大亨模式股东红利表（官方规则书"大亨模式 股东信息"卡）：
  // 按被收购连锁的股价查表，返回 [第一, 第二, 第三]
  // （官方示例验证：股价$700 = 7000/5000/3500；$1200 = 12000/8200/6000）
  function tycoonBonus(price) {
    switch (price) {
      case 200:  return [2000, 1500, 1000];
      case 300:  return [3000, 2200, 1500];
      case 400:  return [4000, 3000, 2000];
      case 500:  return [5000, 3700, 2500];
      case 600:  return [6000, 4200, 3000];
      case 700:  return [7000, 5000, 3500];
      case 800:  return [8000, 5700, 4000];
      case 900:  return [9000, 6200, 4500];
      case 1000: return [10000, 7000, 5000];
      case 1100: return [11000, 7700, 5500];
      case 1200: return [12000, 8200, 6000];
      default:   return [0, 0, 0];
    }
  }

  // 合并奖金表，返回 [第一, 第二, 第三]；经典模式仅用前两项，大亨模式用全部三项
  // 经典模式：第一大 = 股价×10，第二大 = 股价×5，第三大 = 股价×2
  // 大亨模式：按连锁股价查官方股东红利表（tycoonBonus）
  function bonusFor(tier, size, mode) {
    if (size < 2) return [0, 0, 0];
    var price = stockPrice(tier, size);
    if (price === 0) return [0, 0, 0];
    if (mode === 'tycoon') return tycoonBonus(price);
    return [price * 10, price * 5, price * 2];
  }

  var SAFE_SIZE = 11;     // 安全链阈值
  var END_SIZE = 41;      // 终局规模阈值
  var HAND_SIZE = 6;      // 手牌数
  var START_CASH = 6000;  // 起始现金
  var MAX_BUY = 3;        // 每回合最多买 3 股

  // ---------- 工具 ----------
  function tileId(col, row) { return COLS[col] + (row + 1); }
  function parseTile(id) {
    var col = COLS.indexOf(id[0]);
    var row = parseInt(id.slice(1), 10) - 1;
    return { col: col, row: row };
  }
  function shuffle(arr) {
    for (var i = arr.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
    return arr;
  }
  function deepClone(o) { return JSON.parse(JSON.stringify(o)); }

  // ---------- Game 类 ----------
  // playerSpecs: 兼容两种形式
  //   - 字符串数组（向后兼容）：第一个为人类，其余 AI
  //   - 对象数组 [{name, isAI}, ...]：联机模式下可指定任意座位为人类/AI
  // options: { mode: 'classic' | 'tycoon' }，默认 'classic'
  //   classic：并购分红前 2 名股东；tycoon：分红前 3 名股东
  function Game(playerSpecs, options) {
    options = options || {};
    this.mode = options.mode === 'tycoon' ? 'tycoon' : 'classic';
    this.players = playerSpecs.map(function (s, i) {
      var name = typeof s === 'string' ? s : s.name;
      var isAI = typeof s === 'string' ? (i !== 0) : !!s.isAI;
      return {
        index: i,
        name: name,
        isAI: isAI,
        cash: START_CASH,
        shares: new Array(CHAIN_COUNT).fill(0), // 持股数
        hand: [] // 手牌 tile id
      };
    });
    this.playerCount = this.players.length;
    this.currentPlayer = 0;
    this.tiles = []; // 牌堆剩余
    this.removedTiles = 0; // 官方规则：死牌移出游戏的数量
    this.board = {}; // tileId -> {chain: index or -1, neutral: bool}
    this.chainSize = new Array(CHAIN_COUNT).fill(0); // 各连锁当前规模
    this.chainFounded = new Array(CHAIN_COUNT).fill(false); // 是否已成立
    this.bankShares = new Array(CHAIN_COUNT).fill(SHARES_PER_CHAIN); // 库存股
    this.log = [];
    this.phase = 'playTile'; // playTile -> buyStock -> (merge handling) -> next
    this.gameOver = false;
    this.pendingMerge = null; // 合并交互状态
    this.mergeStepIndex = 0;
    this.lastPlacedTile = null;
    this.placedThisTurn = false;
    this.endAfterTurn = false; // 已宣布结束：本回合买股、补牌后再结算
    this._init();
  }

  Game.prototype._init = function () {
    var allTiles = [];
    for (var c = 0; c < COLS.length; c++) {
      for (var r = 0; r < ROWS; r++) {
        allTiles.push(tileId(c, r));
      }
    }
    shuffle(allTiles);
    this.tiles = allTiles;
    // 开局：每玩家随机抽 1 张放到棋盘（中立，相邻也不成连锁）
    // 按最靠近 A1 的玩家为先手
    var openingTiles = [];
    for (var p = 0; p < this.playerCount; p++) {
      var t = this.tiles.pop();
      openingTiles.push({ player: p, tile: t });
      this.board[t] = { chain: -1, neutral: true };
    }
    openingTiles.sort(function (a, b) {
      var pa = parseTile(a.tile);
      var pb = parseTile(b.tile);
      if (pa.col !== pb.col) return pa.col - pb.col; // 列字母小者优先（A 最先）
      return pa.row - pb.row; // 同列行号小者优先
    });
    this.currentPlayer = openingTiles[0].player;
    this.log.push('开局放牌：' + openingTiles.map(function (o) {
      return 'P' + o.player + '=' + o.tile;
    }).join('，') + '；先手 P' + this.currentPlayer);
    // 发 6 张手牌
    for (var p2 = 0; p2 < this.playerCount; p2++) {
      for (var h = 0; h < HAND_SIZE; h++) {
        this.players[p2].hand.push(this.tiles.pop());
      }
    }
    // 先手开局若整手都放不下，同样整手重抽
    this._exchangeStuckHand();
  };

  // 获取格子的邻居 tileId
  Game.prototype._neighbors = function (id) {
    var p = parseTile(id);
    var res = [];
    if (p.col > 0) res.push(tileId(p.col - 1, p.row));
    if (p.col < COLS.length - 1) res.push(tileId(p.col + 1, p.row));
    if (p.row > 0) res.push(tileId(p.col, p.row - 1));
    if (p.row < ROWS - 1) res.push(tileId(p.col, p.row + 1));
    return res;
  };

  // 分析放牌结果
  // 返回 {type:'lonely'|'grow'|'found'|'merge', growChain?, mergeChains?, foundable?}
  Game.prototype.analyzeTile = function (tileId) {
    var self = this;
    if (this.board[tileId]) return { type: 'invalid' }; // 已占
    var neighbors = this._neighbors(tileId);
    var adjacentChains = {};
    var adjacentNeutral = false;
    neighbors.forEach(function (n) {
      var cell = self.board[n];
      if (cell) {
        if (cell.chain >= 0) adjacentChains[cell.chain] = true;
        else adjacentNeutral = true;
      }
    });
    var chainList = Object.keys(adjacentChains).map(Number);
    var uniqChains = chainList.filter(function (v, i, a) { return a.indexOf(v) === i; });

    if (uniqChains.length === 0) {
      if (adjacentNeutral) return { type: 'found' };
      return { type: 'lonely' };
    }
    if (uniqChains.length === 1) return { type: 'grow', growChain: uniqChains[0] };
    // 多个连锁 -> 合并
    return { type: 'merge', mergeChains: uniqChains };
  };

  // 还有没有没开张的连锁。七家都在场上时，连着独立地块也可以放，只是不成立公司。
  Game.prototype.hasOpenChain = function () {
    for (var c = 0; c < CHAIN_COUNT; c++) {
      if (!this.chainFounded[c]) return true;
    }
    return false;
  };

  // 判断牌是否可打（死牌检测）
  Game.prototype.isPlayable = function (tileId) {
    var res = this.analyzeTile(tileId);
    if (res.type === 'merge') {
      // 安全链判定：吞并方必须是最大连锁之一，且所有被吞并方均不可为安全链
      var sizes = res.mergeChains.map(function (c) { return this.chainSize[c]; }, this);
      var maxSize = Math.max.apply(null, sizes);
      var safeCount = res.mergeChains.filter(function (c) { return this.chainSize[c] >= SAFE_SIZE; }, this).length;
      // 2+ 安全链参与合并 -> 至少一个安全链会被吞并 -> 不可打（永久死牌）
      if (safeCount >= 2) return false;
      // 1 个安全链：必须为最大连锁（才能作为吞并方避免被吞并）；非最大则不可打
      if (safeCount === 1) {
        var safeChain = res.mergeChains.find(function (c) { return this.chainSize[c] >= SAFE_SIZE; }, this);
        if (this.chainSize[safeChain] < maxSize) return false;
      }
      return true;
    }
    return res.type !== 'invalid';
  };

  // 永久死牌：会合并 2+ 安全链（永远不会变可打）
  Game.prototype.isPermanentlyUnplayable = function (tileId) {
    if (this.board[tileId]) return false;
    var res = this.analyzeTile(tileId);
    if (res.type !== 'merge') return false;
    var safeCount = res.mergeChains.filter(function (c) { return this.chainSize[c] >= SAFE_SIZE; }, this).length;
    return safeCount >= 2;
  };

  // 七家都开张时，挨着独立地块的牌仍然可以放，只是不成公司。不再把它当成临时死牌。
  Game.prototype.isTemporarilyUnplayable = function () {
    return false;
  };

  // 当前玩家是否有任何可打的牌
  Game.prototype.hasPlayableTile = function (playerIndex) {
    var p = this.players[playerIndex];
    for (var i = 0; i < p.hand.length; i++) {
      if (this.isPlayable(p.hand[i])) return true;
    }
    return false;
  };

  // 放牌（核心）。仅处理放置与棋盘变更；合并会进入 pendingMerge 交互。
  // 调用方需确保 tileId 属于当前玩家手牌且可打。
  Game.prototype.playTile = function (tileId) {
    var player = this.players[this.currentPlayer];
    var idx = player.hand.indexOf(tileId);
    if (idx < 0) throw new Error('手牌中无此牌: ' + tileId);
    var res = this.analyzeTile(tileId);
    if (res.type === 'invalid') throw new Error('无效放置: ' + tileId);

    // 从手牌移除
    player.hand.splice(idx, 1);
    this.placedThisTurn = true;
    this.lastPlacedTile = tileId;

    if (res.type === 'lonely') {
      this.board[tileId] = { chain: -1, neutral: true };
      this.log.push(player.name + ' 放置 ' + tileId + '（孤立）');
      this._enterBuyStock();
    } else if (res.type === 'grow') {
      // 放置牌加入连锁
      this.board[tileId] = { chain: res.growChain, neutral: false };
      var absorbed = [tileId];
      var self = this;
      // 吸收与放置牌相邻的中立牌 cluster（含递归相连的中立牌）
      this._neighbors(tileId).forEach(function (n) {
        var nc = self.board[n];
        if (nc && nc.chain < 0) {
          var cluster = self._collectCluster(n);
          cluster.forEach(function (t) {
            self.board[t] = { chain: res.growChain, neutral: false };
            absorbed.push(t);
          });
        }
      });
      this.chainSize[res.growChain] += absorbed.length;
      this.log.push(player.name + ' 放置 ' + tileId + '，扩张 ' + CHAINS[res.growChain].name +
                    (absorbed.length > 1 ? '（并入 ' + (absorbed.length - 1) + ' 张中立牌）' : ''));
      this._enterBuyStock();
    } else if (res.type === 'found') {
      this.board[tileId] = { chain: -1, neutral: true };
      if (!this.hasOpenChain()) {
        // 七家都在场上：地块照样相连，留成一片独立区，不进成立公司的选择
        this.log.push(player.name + ' 放置 ' + tileId + '（与相邻独立地块连成一片，没有空闲连锁，不成公司）');
        this._enterBuyStock();
      } else {
        this.pendingFound = { tileId: tileId };
        this.phase = 'chooseFound';
      }
    } else if (res.type === 'merge') {
      // 暂存牌为中立，合并流程中统一处理改色
      this.board[tileId] = { chain: -1, neutral: true };
      this._startMerge(tileId, res.mergeChains);
    }
    return res;
  };

  // 建连锁
  Game.prototype.foundChain = function (chainIndex) {
    if (this.phase !== 'chooseFound') throw new Error('非建连锁阶段');
    if (this.chainFounded[chainIndex]) throw new Error('该连锁已成立');
    var f = this.pendingFound;
    // 将该牌及其相连的所有中立牌并入新连锁
    var cluster = this._collectCluster(f.tileId);
    var self = this;
    cluster.forEach(function (t) {
      self.board[t] = { chain: chainIndex, neutral: false };
    });
    this.chainSize[chainIndex] = cluster.length;
    this.chainFounded[chainIndex] = true;
    // 创始人奖励：库存有股就发 1 股。25 股都在别人手里时，改发现金，金额等于此刻 1 股的股价。
    var founder = this.players[this.currentPlayer];
    var founderNote = '，库存无股且股价为 0，无创始人奖励';
    if (this.bankShares[chainIndex] > 0) {
      founder.shares[chainIndex] += 1;
      this.bankShares[chainIndex] -= 1;
      founderNote = '，获 1 股创始人股';
    } else {
      var founderCash = stockPrice(CHAINS[chainIndex].tier, cluster.length);
      if (founderCash > 0) {
        founder.cash += founderCash;
        founderNote = '，库存无股，改发现金 $' + founderCash;
      }
    }
    this.log.push(this.players[this.currentPlayer].name + ' 在 ' + f.tileId + ' 成立 ' + CHAINS[chainIndex].name +
                  '（规模 ' + cluster.length + founderNote + '）');
    this.pendingFound = null;
    this._enterBuyStock();
  };

  // 收集与 startId 相连的所有中立牌 cluster（含 startId）
  Game.prototype._collectCluster = function (startId) {
    var visited = {};
    var stack = [startId];
    var res = [];
    var self = this;
    while (stack.length) {
      var t = stack.pop();
      if (visited[t]) continue;
      visited[t] = true;
      var cell = this.board[t];
      if (!cell) continue;
      if (cell.chain >= 0) continue; // 已属于连锁，非中立
      res.push(t);
      this._neighbors(t).forEach(function (n) {
        var nc = self.board[n];
        if (nc && nc.chain < 0 && !visited[n]) stack.push(n);
      });
    }
    return res;
  };

  // 启动合并流程
  Game.prototype._startMerge = function (tileId, mergeChains) {
    var self = this;
    var sizes = mergeChains.map(function (c) { return self.chainSize[c]; });
    var maxSize = Math.max.apply(null, sizes);
    var maxChains = mergeChains.filter(function (c) { return self.chainSize[c] === maxSize; });
    var victims = mergeChains.filter(function (c) { return self.chainSize[c] < maxSize; });

    // 安全校验：被吞并方（非最大）不可为安全链（isPlayable 应已过滤，二次防御）
    var nonMaxSafe = victims.filter(function (c) { return self.chainSize[c] >= SAFE_SIZE; });
    if (nonMaxSafe.length > 0) throw new Error('安全链不可被吞并');

    // 最大连锁中安全链数量
    var maxSafe = maxChains.filter(function (c) { return self.chainSize[c] >= SAFE_SIZE; });
    if (maxSafe.length >= 2) throw new Error('多个安全链不可合并');

    if (maxSafe.length === 1) {
      // 一个安全链最大 -> 必为吞并方（不可被吞并，玩家不可选其它）
      var safeAcquirer = maxSafe[0];
      var allVictims = maxChains.filter(function (c) { return c !== safeAcquirer; }).concat(victims);
      this._setupVictims(tileId, safeAcquirer, allVictims);
      return;
    }

    // 最大连锁均非安全
    if (maxChains.length > 1) {
      // 玩家选择吞并方
      this.pendingMerge = {
        tileId: tileId,
        allChains: mergeChains.slice(),
        acquirerChoices: maxChains.slice(),
        acquirer: null,
        victims: [],
        victimQueue: [],
        currentVictim: null,
        holderQueue: [],
        currentHolder: null
      };
      this.phase = 'chooseAcquirer';
      this.log.push(this.players[this.currentPlayer].name + ' 放置 ' + tileId + '，触发合并，需选择吞并方');
      return;
    }

    // 单一最大 -> 直接吞并
    this._setupVictims(tileId, maxChains[0], victims);
  };

  // 设定被吞并队列（victims 按规模降序处理，标准规则）
  Game.prototype._setupVictims = function (tileId, acquirer, victims) {
    var self = this;
    victims.sort(function (a, b) { return self.chainSize[b] - self.chainSize[a]; });
    this.pendingMerge = {
      tileId: tileId,
      allChains: [acquirer].concat(victims),
      acquirerChoices: null,
      acquirer: acquirer,
      victims: victims,
      victimQueue: victims.slice(),
      currentVictim: null,
      holderQueue: [],
      currentHolder: null,
      projectedFinalSize: this._projectedMergeSize(tileId, acquirer, victims)
    };
    this.phase = 'merging';
    var finalSize = this.pendingMerge.projectedFinalSize;
    this.log.push(this.players[this.currentPlayer].name + ' 放置 ' + tileId + '，' + CHAINS[acquirer].name + ' 吞并 ' +
      victims.map(function (v) { return CHAINS[v].name; }).join('、') +
      '，并购后规模 ' + finalSize + '、股价 $' + stockPrice(CHAINS[acquirer].tier, finalSize));
    this._processNextVictim();
  };

  // 预估合并全部完成后吞并方的规模：吞并方现有规模 + 各被吞并连锁规模 + 触发牌及其相连中立牌群。
  // 中立牌群只能经触发牌连入（平时中立牌不与任何连锁相邻），计数口径与 _absorbVictim 实际吸收一致
  Game.prototype._projectedMergeSize = function (tileId, acquirer, victims) {
    var size = this.chainSize[acquirer];
    for (var i = 0; i < victims.length; i++) size += this.chainSize[victims[i]];
    var placed = this.board[tileId];
    if (!placed || placed.chain >= 0) return size;
    var self = this;
    var seen = {};
    seen[tileId] = true;
    size++; // 触发牌本身
    this._neighbors(tileId).forEach(function (n) {
      if (!self.board[n] || self.board[n].chain >= 0 || seen[n]) return;
      self._collectCluster(n).forEach(function (t) {
        if (!seen[t]) { seen[t] = true; size++; }
      });
    });
    return size;
  };

  // 玩家选择吞并方（并列最大时）
  Game.prototype.chooseAcquirer = function (chainIndex) {
    if (this.phase !== 'chooseAcquirer') throw new Error('非选择吞并方阶段');
    var pm = this.pendingMerge;
    if (pm.acquirerChoices.indexOf(chainIndex) < 0) throw new Error('无效吞并方选择');
    var victims = pm.allChains.filter(function (c) { return c !== chainIndex; });
    this._setupVictims(pm.tileId, chainIndex, victims);
  };

  // 处理下一个被吞并连锁
  Game.prototype._processNextVictim = function () {
    var pm = this.pendingMerge;
    if (pm.victimQueue.length === 0) {
      // 所有被吞并处理完毕 -> 收尾
      this._finishMerge();
      return;
    }
    var victim = pm.victimQueue.shift();
    pm.currentVictim = victim;
    // 被吞并连锁的规模 = 当前 chainSize（吞并前）
    var victimSize = this.chainSize[victim];
    var victimPrice = stockPrice(CHAINS[victim].tier, victimSize);

    // 发奖金
    this._payBonus(victim, victimSize);

    // 收集持有该连锁股票的玩家，从触发合并的玩家开始顺时针
    var holders = [];
    for (var i = 0; i < this.playerCount; i++) {
      if (this.players[i].shares[victim] > 0) holders.push(i);
    }
    var self = this;
    holders.sort(function (a, b) {
      var da = (a - self.currentPlayer + self.playerCount) % self.playerCount;
      var db = (b - self.currentPlayer + self.playerCount) % self.playerCount;
      return da - db;
    });
    pm.holderQueue = holders;
    pm.currentVictimSize = victimSize;
    pm.currentVictimPrice = victimPrice;

    if (holders.length === 0) {
      // 无人持有，直接改色吞并
      this._absorbVictim(victim);
      this._processNextVictim();
      return;
    }
    pm.currentHolder = holders[0];
    this.phase = 'resolveHolder';
  };

  // 发放被吞并连锁奖金
  // 经典模式：分红前 2 名；大亨模式：分红前 3 名
  // 大亨模式特例1：若结算时仅 2 位股东，忽略第三大股东红利（仅发两档）
  // 大亨模式特例2：唯一股东获得第一+第三档（跳过第二档）
  // 经典模式特例：唯一股东获得第一+第二档
  function bonusPayments(shares, bonus, mode) {
    var tiers = mode === 'tycoon' ? 3 : 2;
    function roundUp100(x) { return Math.ceil(x / 100) * 100; }
    // 收集持有人并按持股数降序
    var holders = [];
    for (var i = 0; i < shares.length; i++) {
      if (shares[i] > 0) holders.push({ idx: i, n: shares[i] });
    }
    if (holders.length === 0) return [];
    // 大亨模式特例：仅 2 位股东时，忽略第三大股东红利
    if (mode === 'tycoon' && holders.length === 2) tiers = 2;
    holders.sort(function (a, b) { return b.n - a.n; });

    // 按持股数分组（并列股东同组）
    var groups = [];
    var i = 0;
    while (i < holders.length) {
      var n = holders[i].n;
      var g = [];
      while (i < holders.length && holders[i].n === n) { g.push(holders[i]); i++; }
      groups.push(g);
    }

    // 大亨模式特例：唯一股东获得第一+第三档（跳过第二档）
    if (mode === 'tycoon' && holders.length === 1) {
      return [{ holders: groups[0], each: bonus[0] + bonus[2], label: '唯一股东' }];
    }

    var tierNames = ['第一大股东', '第二大股东', '第三大股东'];
    var payments = [];

    // 逐组分配：每组占据 min(组人数, 剩余层数) 个奖金层；
    // 若为最后一个有人的组且仍有未分配层，剩余奖金也归该组（向上合并）
    var tierIdx = 0;
    for (var gi = 0; gi < groups.length && tierIdx < tiers; gi++) {
      var group = groups[gi];
      var slots = Math.min(group.length, tiers - tierIdx);
      var amount = 0;
      for (var s = 0; s < slots; s++) amount += bonus[tierIdx + s];
      tierIdx += slots;
      // 最后一组吞并剩余未分配的奖金层
      if (gi === groups.length - 1) {
        while (tierIdx < tiers) { amount += bonus[tierIdx]; tierIdx++; }
      }
      var each = group.length > 1 ? roundUp100(amount / group.length) : amount;
      var label;
      if (groups.length === 1 && group.length === 1) label = '唯一股东';
      else if (gi === 0 && group.length > 1) label = '并列第一';
      else label = tierNames[gi];
      payments.push({ holders: group, each: each, label: label });
    }
    return payments;
  }

  Game.prototype._payBonus = function (chain, size) {
    var shares = this.players.map(function (player) { return player.shares[chain]; });
    var bonus = bonusFor(CHAINS[chain].tier, size, this.mode);
    var players = this.players;
    var log = this.log;
    bonusPayments(shares, bonus, this.mode).forEach(function (payment) {
      var names = payment.holders.map(function (holder) {
        players[holder.idx].cash += payment.each;
        return players[holder.idx].name;
      });
      var word = names.length > 1 ? '各得' : '得';
      log.push('奖金：' + names.join('、') + '（' + payment.label + '）' + word + ' $' + payment.each);
    });
  };

  // 处理某持有者的股票处置：action = {hold: n, trade: n, sell: n}
  // hold：保留被吞并股（原股不动，等连锁重新成立时恢复价值）
  // trade：每 2 股被吞并股换 1 股吞并方股（受吞并方库存限制，必须偶数）
  // sell：按被吞并时股价售出
  Game.prototype.resolveHolder = function (action) {
    if (this.phase !== 'resolveHolder') throw new Error('非处置阶段');
    var pm = this.pendingMerge;
    var victim = pm.currentVictim;
    var acquirer = pm.acquirer;
    var holder = this.players[pm.currentHolder];
    var total = holder.shares[victim];
    if (action.hold + action.trade + action.sell !== total) {
      throw new Error('处置股数不匹配');
    }
    if (action.trade % 2 !== 0) throw new Error('换股数必须为偶数（2:1）');
    var price = pm.currentVictimPrice;

    // trade：2 victim -> 1 acquirer，受吞并方库存限制
    var desiredPairs = action.trade / 2;
    var availableAcq = this.bankShares[acquirer];
    if (desiredPairs > availableAcq) {
      throw new Error('吞并方库存不足换股（可用 ' + availableAcq + ' 股，需 ' + desiredPairs + ' 股）');
    }

    // 执行
    // hold：保留 victim 股（无变化）
    // trade：失去 action.trade 股 victim，得到 desiredPairs 股 acquirer
    // sell：失去 action.sell 股 victim，得到 action.sell*price 现金
    holder.shares[victim] -= (action.trade + action.sell);
    holder.shares[acquirer] += desiredPairs;
    this.bankShares[acquirer] -= desiredPairs;
    holder.cash += action.sell * price;
    // 卖回和换股消耗的 victim 股回到库存
    this.bankShares[victim] += (action.trade + action.sell);

    var desc = [];
    if (action.hold) desc.push('保留' + action.hold + '股');
    if (desiredPairs) desc.push('换股 ' + action.trade + '→' + desiredPairs + '股');
    if (action.sell) desc.push('售出' + action.sell + '股($' + price + ')');
    this.log.push(holder.name + ' 处置 ' + CHAINS[victim].name + '：' + (desc.join('，') || '无操作'));

    // 下一个持有者
    pm.holderQueue.shift();
    if (pm.holderQueue.length === 0) {
      // 所有持有者处理完 -> 吞并该连锁
      this._absorbVictim(victim);
      this._processNextVictim();
    } else {
      pm.currentHolder = pm.holderQueue[0];
    }
  };

  // 吞并：将被吞并连锁所有牌改色为吞并方，规模并入
  Game.prototype._absorbVictim = function (victim) {
    var acquirer = this.pendingMerge.acquirer;
    var count = 0;
    for (var t in this.board) {
      if (this.board[t].chain === victim) {
        this.board[t].chain = acquirer;
        count++;
      }
    }
    // 加上合并时打出的那张牌及其相连的中立牌群
    var placedTile = this.pendingMerge.tileId;
    if (this.board[placedTile] && this.board[placedTile].chain < 0) {
      this.board[placedTile].chain = acquirer;
      this.board[placedTile].neutral = false;
      count++;
      // 吸收与打出牌相连的中立牌群（与 grow 分支逻辑一致）
      var self = this;
      this._neighbors(placedTile).forEach(function (n) {
        var nc = self.board[n];
        if (nc && nc.chain < 0) {
          var cluster = self._collectCluster(n);
          cluster.forEach(function (t2) {
            self.board[t2] = { chain: acquirer, neutral: false };
            count++;
          });
        }
      });
    }
    this.chainSize[acquirer] += count;
    this.chainSize[victim] = 0;
    this.chainFounded[victim] = false; // 连锁已消失，可被重新成立
    // bankShares[victim] 不重置：resolveHolder 中已累计正确（25 - 持有者保留的 defunct 股）
    // 持有者保留的 defunct 股仍存在，等连锁重新成立时恢复价值
    this.log.push(CHAINS[acquirer].name + ' 吞并完成，规模增至 ' + this.chainSize[acquirer] +
                  '，股价 $' + stockPrice(CHAINS[acquirer].tier, this.chainSize[acquirer]));
  };

  // 合并收尾
  Game.prototype._finishMerge = function () {
    this.pendingMerge = null;
    this._enterBuyStock();
  };

  // 买股：shares = [n0, n1, ...] 每家连锁买几股，总数≤3
  Game.prototype.buyStock = function (shares) {
    if (this.phase !== 'buyStock') throw new Error('非买股阶段');
    var total = shares.reduce(function (a, b) { return a + b; }, 0);
    if (total > MAX_BUY) throw new Error('每回合最多买 ' + MAX_BUY + ' 股');
    var player = this.players[this.currentPlayer];
    var cost = 0;
    for (var c = 0; c < CHAIN_COUNT; c++) {
      if (shares[c] > 0) {
        if (!this.chainFounded[c]) throw new Error(CHAINS[c].name + ' 未成立');
        if (this.bankShares[c] < shares[c]) throw new Error(CHAINS[c].name + ' 库存不足');
        cost += shares[c] * stockPrice(CHAINS[c].tier, this.chainSize[c]);
      }
    }
    if (cost > player.cash) throw new Error('现金不足');
    for (var c2 = 0; c2 < CHAIN_COUNT; c2++) {
      if (shares[c2] > 0) {
        player.shares[c2] += shares[c2];
        this.bankShares[c2] -= shares[c2];
      }
    }
    player.cash -= cost;
    if (cost > 0) {
      this.log.push(player.name + ' 购入股票花费 $' + cost);
    }
    this._endTurn();
  };

  // 跳过买股
  Game.prototype.skipBuy = function () {
    if (this.phase !== 'buyStock') throw new Error('非买股阶段');
    this._endTurn();
  };

  // 判断玩家是否还能买得起任意一家已成立连锁的股票（至少 1 股）
  Game.prototype.canBuyAnyStock = function (playerIndex) {
    var player = this.players[playerIndex];
    for (var c = 0; c < CHAIN_COUNT; c++) {
      if (!this.chainFounded[c]) continue;
      if (this.bankShares[c] <= 0) continue;
      var price = stockPrice(CHAINS[c].tier, this.chainSize[c]);
      if (price > 0 && player.cash >= price) return true;
    }
    return false;
  };

  // 进入买股阶段（集中入口）
  Game.prototype._enterBuyStock = function () {
    this.phase = 'buyStock';
  };

  // 回合结束。60 周年 / RGS：先为本回合实际放下的那一块补 1 张，
  // 再检查整手，把会合并两家以上安全连锁的地块移出游戏并补等量。
  // 补进来的新死牌留到下一回合的这一步再弃。没放下地块就不补那 1 张。
  Game.prototype._endTurn = function () {
    var player = this.players[this.currentPlayer];
    if (this.placedThisTurn && this.tiles.length > 0) {
      player.hand.push(this.tiles.pop());
    }
    this.placedThisTurn = false;
    this._discardDeadTiles();
    // 已经宣布结束：补完本回合的牌再结算，不交给下一位
    if (this.endAfterTurn) {
      this.endAfterTurn = false;
      this._endGame();
      return;
    }
    // 检查终局
    if (this._checkEnd()) {
      this._endGame();
      return;
    }
    // 切换玩家
    this.currentPlayer = (this.currentPlayer + 1) % this.playerCount;
    // 跳过无牌玩家（牌堆空且无手牌）
    var guard = 0;
    while (this.players[this.currentPlayer].hand.length === 0 && guard < this.playerCount) {
      this.currentPlayer = (this.currentPlayer + 1) % this.playerCount;
      guard++;
    }
    this.phase = 'playTile';
    if (!this.gameOver) this._exchangeStuckHand();
  };

  // 终局判定（仅防僵局强制结束；41格/全安全由玩家主动宣布）
  Game.prototype._checkEnd = function () {
    // 41格或全安全由玩家主动宣布，不在此强制结束
    // 防僵局：牌堆耗尽且所有玩家手牌空 / 无人有可打牌
    if (this.tiles.length === 0) {
      var allEmpty = this.players.every(function (p) { return p.hand.length === 0; });
      if (allEmpty) return true;
      var anyPlayable = false;
      for (var i = 0; i < this.playerCount; i++) {
        if (this.hasPlayableTile(i)) { anyPlayable = true; break; }
      }
      if (!anyPlayable) return true;
    }
    return false;
  };

  // 玩家主动宣布结束（当所有连锁安全时）
  Game.prototype.canDeclareEnd = function () {
    var founded = [];
    for (var c = 0; c < CHAIN_COUNT; c++) {
      if (this.chainFounded[c]) founded.push(c);
    }
    if (founded.length === 0) return false;
    return founded.every(function (c) { return this.chainSize[c] >= SAFE_SIZE; }, this) ||
           founded.some(function (c) { return this.chainSize[c] >= END_SIZE; }, this);
  };

  // 宣布结束后，先把这一回合买完（或明确不买）、补完牌，再结算。
  // keepBuying：人还要在买股面板里操作。电脑宣布时不传，等于本回合不再买。
  Game.prototype.declareEnd = function (opts) {
    if (this.gameOver) throw new Error('游戏已结束');
    if (this.phase !== 'buyStock' && this.phase !== 'playTile') throw new Error('只能在自己的回合宣布结束');
    if (!this.canDeclareEnd()) throw new Error('当前不满足结束条件');
    if (!this.endAfterTurn) {
      this.endAfterTurn = true;
      this.log.push(this.players[this.currentPlayer].name + ' 宣布结束：买完股票并补牌后结算');
    }
    if (this.phase === 'buyStock' && !(opts && opts.keepBuying)) this.skipBuy();
  };

  // 联机专用：房主强制结束本局（对局被掉线方卡死时的自救出口），
  // 不受 declareEnd 的阶段/条件限制，按当前局面直接结算
  Game.prototype.forceEnd = function (reason) {
    if (this.gameOver) throw new Error('游戏已结束');
    this.log.push(reason || '房主强制结束本局');
    this._endGame();
  };

  // 结束游戏并结算
  Game.prototype._endGame = function () {
    this.gameOver = true;
    this.phase = 'gameOver';
    // 对每家现存连锁发奖金 + 变现所有股票
    for (var c = 0; c < CHAIN_COUNT; c++) {
      if (!this.chainFounded[c]) continue;
      var size = this.chainSize[c];
      this._payBonus(c, size);
      var price = stockPrice(CHAINS[c].tier, size);
      for (var p = 0; p < this.playerCount; p++) {
        var n = this.players[p].shares[c];
        if (n > 0) {
          this.players[p].cash += n * price;
          this.players[p].shares[c] = 0;
        }
      }
    }
    // 排名
    var ranking = this.players.slice().sort(function (a, b) { return b.cash - a.cash; });
    var topCash = ranking[0].cash;
    var winners = ranking.filter(function (p) { return p.cash === topCash; });
    this.log.push(winners.length > 1
      ? '游戏结束！并列第一：' + winners.map(function (p) { return p.name; }).join('、') + '（$' + topCash + '）'
      : '游戏结束！胜者：' + ranking[0].name + '（$' + topCash + '）');
    this.ranking = ranking;
  };

  // 回合结束只查一次：会合并两家以上安全连锁的地块移出游戏（放回盒子，不进牌堆），
  // 并从牌堆补等量。这一步新抽到的死牌留到下一回合。
  // 只有会合并两家以上安全连锁的地块才移出游戏。连着独立地块、但没有空闲连锁的牌可以放，不在这里弃。
  Game.prototype._discardDeadTiles = function () {
    var self = this;
    var player = this.players[this.currentPlayer];
    var dead = player.hand.filter(function (t) { return self.isPermanentlyUnplayable(t); });
    if (dead.length === 0) return;
    player.hand = player.hand.filter(function (t) { return !self.isPermanentlyUnplayable(t); });
    this.removedTiles += dead.length;
    var draw = Math.min(dead.length, this.tiles.length);
    for (var i = 0; i < draw; i++) {
      player.hand.push(this.tiles.pop());
    }
    this.log.push(player.name + ' 弃掉死牌 ' + dead.join('、') + '（移出游戏），补抽 ' + draw + ' 张');
  };

  // 60 周年规则书：回合开始时，若手里每一块都放不下，
  // 把整手亮出、放回牌堆洗匀，再抽 6 张，然后照常放一块。
  // 牌堆里还有能放的地块时重复，避免换回同一手死牌。最多 12 次。
  // 永久死牌只有在「手里还有能放的牌」时，才留到回合结束移出游戏。
  Game.prototype._exchangeStuckHand = function () {
    var player = this.players[this.currentPlayer];
    if (!player || player.hand.length === 0 || this.tiles.length === 0) return;
    if (this.hasPlayableTile(this.currentPlayer)) return;
    var tries = 0;
    var returned = player.hand.length;
    while (!this.hasPlayableTile(this.currentPlayer) && this.tiles.length > 0 && tries < 12) {
      this.tiles = this.tiles.concat(player.hand);
      player.hand = [];
      shuffle(this.tiles);
      var draw = Math.min(HAND_SIZE, this.tiles.length);
      for (var i = 0; i < draw; i++) player.hand.push(this.tiles.pop());
      tries++;
    }
    var tail = this.hasPlayableTile(this.currentPlayer)
      ? '，现在可以放置'
      : '，牌堆里仍换不出能放的地块';
    this.log.push(player.name + ' 的 ' + returned + ' 张地块都放不下，整手放回牌堆洗匀，重抽 ' + tries + ' 次' + tail);
  };

  // 换过仍没有任何可放的地块时，才跳过放牌（仍可买股）。没放牌，回合结束不额外补牌。
  Game.prototype.canSkipPlay = function () {
    if (this.phase !== 'playTile') return false;
    return !this.hasPlayableTile(this.currentPlayer);
  };

  Game.prototype.skipPlay = function () {
    if (!this.canSkipPlay()) throw new Error('无法跳过放牌');
    this.log.push(this.players[this.currentPlayer].name + ' 换过牌堆后仍无地块可放，跳过放牌');
    this._enterBuyStock();
  };

  // 导出可序列化状态
  Game.prototype.snapshot = function () {
    return {
      players: deepClone(this.players),
      currentPlayer: this.currentPlayer,
      tilesLeft: this.tiles.length,
      removedTiles: this.removedTiles,
      board: deepClone(this.board),
      chainSize: this.chainSize.slice(),
      chainFounded: this.chainFounded.slice(),
      bankShares: this.bankShares.slice(),
      phase: this.phase,
      gameOver: this.gameOver,
      log: this.log.slice(-50),
      pendingMerge: this.pendingMerge ? deepClone(this.pendingMerge) : null,
      pendingFound: this.pendingFound ? deepClone(this.pendingFound) : null,
      lastPlacedTile: this.lastPlacedTile
    };
  };

  // ---------- 导出 ----------
  var AcquireEngine = {
    Game: Game,
    CHAINS: CHAINS,
    CHAIN_COUNT: CHAIN_COUNT,
    VENDOR_CHAINS: VENDOR_CHAINS,
    MODEL_ORDER: MODEL_ORDER,
    applyChains: applyChains,
    applyModelOrder: applyModelOrder,
    COLS: COLS,
    ROWS: ROWS,
    SHARES_PER_CHAIN: SHARES_PER_CHAIN,
    SAFE_SIZE: SAFE_SIZE,
    END_SIZE: END_SIZE,
    HAND_SIZE: HAND_SIZE,
    MAX_BUY: MAX_BUY,
    START_CASH: START_CASH,
    stockPrice: stockPrice,
    bonusFor: bonusFor,
    bonusPayments: bonusPayments,
    tycoonBonus: tycoonBonus,
    parseTile: parseTile,
    tileId: tileId
  };
  global.AcquireEngine = AcquireEngine;
  // Node CommonJS 导出（无需 global.window hack 即可 require）
  if (typeof module !== 'undefined' && module.exports) module.exports = AcquireEngine;

})(typeof window !== 'undefined' ? window : globalThis);
