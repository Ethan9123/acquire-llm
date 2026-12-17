// ============================================================
// 并购（Acquire）UI 渲染与交互
// 渲染棋盘/连锁/玩家/手牌/日志，处理人类操作与 AI 驱动
// ============================================================

(function (global) {
  'use strict';
  var E = global.AcquireEngine;
  var AI = global.AcquireAI.AI;
  var CHAINS = E.CHAINS;
  var CHAIN_COUNT = E.CHAIN_COUNT;
  var COLS = E.COLS;
  var ROWS = E.ROWS;

  var ADP = global.AcquireAdapter;
  var ACT = ADP.ACT;
  var cloudHosted = document.documentElement.dataset.hosting === 'cloudflare';

  var App = {
    game: null,
    adapter: null,
    yourSeat: 0,        // 本机玩家座位号（单机=0，联机=服务端分配）
    buyQty: null,       // 买股阶段临时选择
    selectedTile: null, // 选中的手牌
    end41Shown: false,  // 本局是否已弹过"首次达41格"提醒
    singleStartedAt: null, // 单机对局开始时间戳（用于上报时长）
    singleReported: false, // 本局单机是否已上报（防重复）
    endGameShown: false,   // 本局是否已展示游戏结束弹窗（防重复）
    autoSkipBuyWhenBroke: getAutoSkipBuySetting() // 资金不足时自动跳过买股（开关）
  };

  // 读取/保存自动跳过买股开关（localStorage 持久化）
  function getAutoSkipBuySetting() {
    try { return localStorage.getItem('acquire-auto-skip-buy') === '1'; } catch (e) { return false; }
  }
  function saveAutoSkipBuySetting(val) {
    try { localStorage.setItem('acquire-auto-skip-buy', val ? '1' : '0'); } catch (e) {}
  }

  // AI 难度：localStorage 记住上次选择，默认普通
  var AI_LEVEL_KEY = 'acquire-ai-level';
  var AI_LEVELS = ['easy', 'normal', 'hard'];
  var AI_LEVEL_DESC = {
    easy: 'AI 偶尔失误，适合第一次上手。',
    normal: 'AI 兼顾扩张与投资，攻守均衡。',
    hard: 'AI 更重视落子推演和终局收益。'
  };
  function readAILevel() {
    try {
      var v = localStorage.getItem(AI_LEVEL_KEY);
      if (AI_LEVELS.indexOf(v) >= 0) return v;
    } catch (e) {}
    return 'normal';
  }
  function saveAILevel(level) {
    try { localStorage.setItem(AI_LEVEL_KEY, level); } catch (e) {}
  }

  // ---------- 图标库（内联 SVG） ----------
  var ICONS = {
    user: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>',
    robot: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="10" rx="2"/><circle cx="12" cy="5" r="2"/><path d="M12 7v4"/><line x1="8" y1="16" x2="8" y2="16"/><line x1="16" y1="16" x2="16" y2="16"/></svg>',
    lock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
    trophy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/></svg>',
    info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>',
    alert: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
    x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
    minus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="5" y1="12" x2="19" y2="12"/></svg>',
    refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.5 2v6h-6M2.5 22v-6h6M2 11.5a10 10 0 0 1 18.8-4.3M22 12.5a10 10 0 0 1-18.8 4.3"/></svg>',
    building: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 22V9a3 3 0 0 1 3-3h6a3 3 0 0 1 3 3v13"/><path d="M6 12h12"/><path d="M10 6V2h4v4"/></svg>',
    users: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
    cards: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="7" width="20" height="14" rx="2" ry="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/></svg>',
    sliders: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></svg>',
    scroll: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>',
    crown: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m2 4 3 12h14l3-12-6 7-4-7-4 7-6-7zm3 16h14"/></svg>',
    coins: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6"/><path d="M18.09 10.37A6 6 0 1 1 10.34 18"/><path d="M7 6h1v4"/><path d="m16.71 13.88.7.71-2.82 2.82"/></svg>',
    play: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 3 19 12 5 21 5 3"/></svg>',
    table: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="3" y1="15" x2="21" y2="15"/><line x1="12" y1="3" x2="12" y2="21"/></svg>',
    clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>'
  };

  // 与 CSS 中的桌面及横屏手机布局同步。
  var LANDSCAPE_MQ = '(min-width: 960px), (min-width: 600px) and (orientation: landscape) and (max-height: 620px)';
  var landscapeMQ = global.matchMedia
    ? global.matchMedia(LANDSCAPE_MQ)
    : { matches: false, addEventListener: function () {} };
  if (landscapeMQ.addEventListener) {
    landscapeMQ.addEventListener('change', function () { if (App.game) App.renderBoard(); });
  }

  function icon(name, cls) {
    var svg = ICONS[name] || '';
    if (!svg) return '';
    return '<span class="icon' + (cls ? ' ' + cls : '') + '">' + svg + '</span>';
  }

  App.icon = icon;

  // ---------- 工具 ----------
  function $(id) { return document.getElementById(id); }
  function el(tag, cls, html) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html;
    return e;
  }
  function money(n) { return '$' + n.toLocaleString('en-US'); }
  function escapeHtmlInline(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // ---------- 公司 logo 渲染 ----------
  // 返回一段 HTML：圆形白底 + <img> 本地 logo；加载失败时 onerror 替换为公司名首字
  // sizeCls 控制尺寸类名（cell-logo / chain-logo / btn-logo）
  function logoHtml(chainIdx, sizeCls) {
    var ch = CHAINS[chainIdx];
    var initial = ch.name.charAt(0);
    // onerror：隐藏 img，显示首字 fallback
    return '<span class="logo ' + sizeCls + '" style="background:' + ch.color + '">' +
           '<img src="' + ch.logo + '" alt="' + ch.name + '" ' +
           'onerror="this.style.display=\'none\';this.parentNode.classList.add(\'logo-fallback\');" />' +
           '<span class="logo-text">' + initial + '</span>' +
           '</span>';
  }

  // ---------- 启动 ----------
  // 单机模式：创建 LocalAdapter 驱动本地 Game + AI
  App.start = function (playerCount, mode, aiLevel) {
    aiLevel = AI_LEVELS.indexOf(aiLevel) >= 0 ? aiLevel : 'normal';
    App.yourSeat = 0;
    App.aiLevel = aiLevel;
    App.buyQty = new Array(CHAIN_COUNT).fill(0);
    App.selectedTile = null;
    App.end41Shown = false;
    App.endGameShown = false;
    App.singleStartedAt = Date.now(); // 记录单局开始时间，用于上报时长
    App.singleReported = false;
    saveAILevel(aiLevel);
    if (App.adapter) App.adapter.destroy();
    App.adapter = new ADP.LocalAdapter({ playerCount: playerCount, mode: mode, aiDifficulty: aiLevel });
    App.adapter.onState(App.setState);
    closeModal();
    $('home').hidden = true;
    $('app').hidden = false;
    App.adapter.start();
  };

  // 联机模式：由 lobby 创建 OnlineAdapter 并注入
  App.startOnline = function (net, yourSeat) {
    App.yourSeat = yourSeat;
    App.buyQty = new Array(CHAIN_COUNT).fill(0);
    App.selectedTile = null;
    App.end41Shown = false;
    App.endGameShown = false;
    App.singleStartedAt = null;  // 联机模式不上报单机记录
    App.singleReported = false;
    if (App.adapter) App.adapter.destroy();
    App.adapter = new ADP.OnlineAdapter({ net: net, yourSeat: yourSeat });
    App.adapter.onState(App.setState);
    closeModal();
    $('home').hidden = true;
    $('app').hidden = false;
    App.adapter.start();
    return App.adapter;
  };

  // 适配器回调：收到新状态后渲染 + 触发弹窗
  App.setState = function (game) {
    if (game.phase !== 'buyStock' || game.currentPlayer !== App.yourSeat) App.buyQty = null;
    App.game = game;
    App.render();
    if (game.gameOver) {
      if (!App.endGameShown) { App.endGameShown = true; App.showEndGame(); }
      return;
    }
    // 离开人类放牌阶段时清除选中
    if (game.phase !== 'playTile' || game.currentPlayer !== App.yourSeat) {
      App.selectedTile = null;
    }
    // 弹窗类阶段：仅当轮到本机人类时触发
    if (App.adapter && App.adapter.currentActorIsLocal()) {
      var phase = game.phase;
      if (phase === 'chooseFound') App.showFoundModal();
      else if (phase === 'chooseAcquirer') App.showAcquirerModal();
      else if (phase === 'resolveHolder') App.showHolderModal();
      // 首次达41格：提醒可宣布结束（每局只弹一次）
      else if (phase === 'buyStock' && !game.endAfterTurn && !App.end41Shown && hasChainReached41(game)) {
        App.end41Shown = true;
        App.showEndOffer41Modal();
      }
    }
  };

  // 检查棋盘上是否存在已达41格规模的连锁
  function hasChainReached41(g) {
    for (var c = 0; c < CHAIN_COUNT; c++) {
      if (g.chainFounded[c] && g.chainSize[c] >= 41) return true;
    }
    return false;
  }

  // ---------- 当前操作者 ----------
  App.currentActor = function () {
    var g = App.game;
    if (g.phase === 'resolveHolder') return g.pendingMerge.currentHolder;
    return g.currentPlayer;
  };

  // 当前是否轮到本机人类操作
  App.isLocalTurn = function () {
    return App.adapter && App.adapter.currentActorIsLocal();
  };

  // ---------- 渲染 ----------
  App.render = function () {
    if (App.selectedTile && App.game && App.game.players[App.yourSeat] &&
        App.game.players[App.yourSeat].hand.indexOf(App.selectedTile) < 0) {
      App.selectedTile = null;
    }
    App.renderStatus();
    App.renderBoard();
    App.renderChains();
    App.renderPlayers();
    App.renderHand();
    App.renderActions();
    App.renderLog();
    $('wallet').textContent = money(App.game.players[App.yourSeat].cash);
    $('tiles-left').textContent = '牌堆剩余 ' + App.game.tiles.length + ' 张';
  };

  // 顶栏次要入口（股价表 / 更新日志）在窄屏只留图标，文字包在 .btn-label 里由 CSS 隐藏
  function topBtn(id, iconName, label, iconOnly) {
    return '<button class="secondary' + (iconOnly ? ' icon-only' : '') + '" id="' + id + '"' +
            ' title="' + label + '" aria-label="' + label + '"' + '>' +
           icon(iconName) + '<span class="btn-label">' + label + '</span></button>';
  }

  App.renderStatus = function () {
    var g = App.game;
    var p = g.players[App.currentActor()];
    var phaseText = {
      playTile: '放牌阶段',
      chooseFound: '选择成立连锁',
      chooseAcquirer: '选择吞并方',
      resolveHolder: '处置被吞并股票',
      buyStock: '买股阶段',
      gameOver: '游戏结束'
    }[g.phase] || g.phase;
    var canEnd = g.phase === 'buyStock' && App.isLocalTurn() && g.canDeclareEnd() && !g.endAfterTurn;
    var modeTag = (g.mode === 'tycoon') ? ' <span class="mode-tag">大亨模式</span>' : '';
    var html = (g.gameOver ? '游戏结束' : '<b class="status-player">' + (App.isLocalTurn() ? '轮到你了' : escapeHtmlInline(p.name)) + '</b>') +
               modeTag +
               ' <span class="phase-tag">' + icon('play') + phaseText + '</span>';
    if (g.endAfterTurn && g.phase === 'buyStock' && App.isLocalTurn()) {
      html += ' <span class="end-hint">买股后结算</span>';
    }
    // 联机：有真人掉线时直说，否则其他人只会觉得“对方怎么不动了”
    var offlineNames = App.offlinePlayers().map(function (x) { return escapeHtmlInline(x.name); });
    if (!g.gameOver && offlineNames.length) {
      html += ' <span class="offline-hint" title="' + offlineNames.join('、') + ' 已掉线">' +
              icon('alert') + offlineNames.length + ' 人掉线</span>';
    }
    $('status').innerHTML = html;

    // 顶栏按钮
    var top = '';
    if (canEnd) {
      top = '<button class="danger pulse" id="btn-declare">' + icon('alert') + '宣布结束</button>';
    }
    // 房主自救出口：对局被掉线方卡死时可强制结算（服务端会再校验一次身份与条件）
    if (offlineNames.length && App.adapter && App.adapter.isOnline &&
        global.Lobby && global.Lobby.isHost && !g.gameOver) {
      top += '<button class="danger" id="btn-abort">' + icon('alert') + '强制结束本局</button>';
    }
    top += topBtn('btn-price-table', 'table', '股价表', true);
    top += topBtn('btn-changelog', 'clock', '更新日志', true);
    top += topBtn('btn-restart', 'refresh', '新游戏', false);
    $('top-actions').innerHTML = top;
    var bd = $('btn-declare');
    if (bd) bd.onclick = function () { App.adapter.action(ACT.DECLARE_END); };
    var ba = $('btn-abort');
    if (ba) ba.onclick = function () { App.abortGame(); };
    $('btn-price-table').onclick = function () { App.showPriceTable(); };
    $('btn-changelog').onclick = function () { App.showChangelog(); };
    $('btn-restart').onclick = function () {
      if (g.gameOver) return App.showStartModal();
      var message = App.adapter.isOnline
        ? '你将暂时离线，其他玩家可能需要等待。可在原浏览器通过在线联机回到房间。'
        : '返回首页会结束当前单机对局，进度不会保存。';
      showModal('<h3>返回首页？</h3><p>' + message + '</p><div class="modal-actions">' +
        '<button class="secondary" id="keep-playing">继续对局</button>' +
        '<button id="leave-game" class="danger">返回首页</button></div>');
      $('keep-playing').onclick = closeModal;
      $('leave-game').onclick = App.showStartModal;
    };
  };

  // 当前已掉线的真人玩家（仅联机下非空）
  App.offlinePlayers = function () {
    var g = App.game;
    if (!g || !App.adapter || !App.adapter.isOnline) return [];
    return g.players.filter(function (p) { return !p.isAI && p.online === false; });
  };

  // 房主强制结束本局（对局被掉线方卡死时的自救出口）
  App.abortGame = function () {
    var msg = '确定强制结束本局？将按当前局面直接结算，等待中的掉线玩家不会回来。';
    if (global.confirm && !global.confirm(msg)) return;
    var net = global.AcquireNet;
    if (net) net.send({ type: 'abort_game' });
  };

  App.renderBoard = function () {
    var g = App.game;
    var board = $('board');
    board.innerHTML = '';
    var landscape = landscapeMQ.matches;
    board.classList.toggle('board-landscape', landscape);
    // localPlay：仅自己放牌阶段可交互；handSet：游戏进行中始终标记手牌落点（全局提示）
    var localPlay = g.phase === 'playTile' && App.isLocalTurn();
    var handSet = {};
    if (!g.gameOver) {
      g.players[App.yourSeat].hand.forEach(function (t) { handSet[t] = true; });
    }

    // 生成单个棋盘格（c: 列索引 A-I，r: 行索引 1-12）
    function makeCell(c, r) {
      var id = E.tileId(c, r);
      var cell = g.board[id];
      var div = el('div', 'cell');
      if (cell) {
        div.className = 'cell tile';
        var face = '<span class="tile-face">';
        if (cell.chain >= 0) {
          div.className += ' chained';
          div.style.setProperty('--hotel', CHAINS[cell.chain].color);
          face += '<span class="hotel">' + logoHtml(cell.chain, 'cell-logo') + '</span>' +
            '<span class="cell-id">' + id + '</span>';
        } else {
          div.className += ' neutral';
          face += '<span class="tile-code">' + id + '</span>';
        }
        div.innerHTML = face + '</span>';
        if (id === g.lastPlacedTile) div.className += ' last';
      } else {
        div.className = 'cell empty';
        div.innerHTML = '<span class="slot-id">' + id + '</span>';
        // 手牌落点提示：playable/dead 全局可见，interactable（可点击/选中）仅限自己放牌阶段
        if (handSet[id]) {
          if (g.isPlayable(id)) {
            div.className += ' playable';
            if (localPlay) {
              div.className += ' interactable';
              if (App.selectedTile === id) div.className += ' selected';
              div.onclick = (function (t) { return function () {
                if (App.selectedTile === t) App.confirmPlace();
                else App.selectTile(t);
              }; })(id);
            }
          } else {
            div.className += ' dead';
          }
        }
      }
      return div;
    }

    if (landscape) {
      // 横版（桌面宽屏）：列头为数字 1-12，行头为字母 A-I
      board.appendChild(el('div', 'cell label', ''));
      for (var r = 0; r < ROWS; r++) board.appendChild(el('div', 'cell label', String(r + 1)));
      for (var c = 0; c < COLS.length; c++) {
        board.appendChild(el('div', 'cell label', COLS[c]));
        for (var r2 = 0; r2 < ROWS; r2++) board.appendChild(makeCell(c, r2));
      }
    } else {
      // 竖版（窄屏 / 移动端）：列头为字母 A-I，行头为数字 1-12
      board.appendChild(el('div', 'cell label', ''));
      for (var c3 = 0; c3 < COLS.length; c3++) board.appendChild(el('div', 'cell label', COLS[c3]));
      for (var r3 = 0; r3 < ROWS; r3++) {
        board.appendChild(el('div', 'cell label', String(r3 + 1)));
        for (var c4 = 0; c4 < COLS.length; c4++) board.appendChild(makeCell(c4, r3));
      }
    }
  };

  var TIER_NAMES = ['低', '中', '高'];

  App.renderChains = function () {
    var g = App.game;
    var box = $('chains');
    box.innerHTML = '';
    for (var c = 0; c < CHAIN_COUNT; c++) {
      var ch = CHAINS[c];
      var founded = g.chainFounded[c];
      var size = g.chainSize[c];
      var isSafe = founded && size >= E.SAFE_SIZE;
      var row = el('div', 'chain-row' + (founded ? '' : ' unfounded'));
      row.style.setProperty('--chain', ch.color);
      row.innerHTML = logoHtml(c, 'chain-logo');
      var main = el('div', 'chain-main');
      // 标题行：名称 + 档位徽章 + 安全锁
      main.appendChild(el('div', 'chain-title',
        ch.name +
        '<span class="tier-badge tier-' + ch.tier + '">' + TIER_NAMES[ch.tier] + '档</span>' +
        (isSafe ? icon('lock', 'chain-safe-icon') : '')));
      // 信息行：规模进度条（0-41，11 格为安全刻度）+ 规模/库存
      var meta = el('div', 'chain-meta');
      if (founded) {
        var pct = Math.max(4, Math.min(100, Math.round(size / E.END_SIZE * 100)));
        meta.innerHTML = '<span class="chain-progress"><i style="width:' + pct + '%;background:' +
          (isSafe ? 'var(--success)' : ch.color) + '"></i></span>' +
          '<span class="chain-size-text">' + size + ' 格 · 库存 ' + g.bankShares[c] + '</span>';
      } else {
        meta.innerHTML = '<span class="chain-size-text">未成立</span>';
      }
      main.appendChild(meta);
      row.appendChild(main);
      row.appendChild(el('div', 'chain-price', founded ? money(E.stockPrice(ch.tier, size)) : '-'));
      box.appendChild(row);
    }
  };

  App.renderPlayers = function () {
    var g = App.game;
    var box = $('players');
    box.innerHTML = '';
    g.players.forEach(function (p, i) {
      var row = el('div', 'player-row');
      if (i === App.currentActor()) row.className += ' current';
      if (i === App.yourSeat) row.className += ' you';
      var identityIcon = p.isAI ? icon('robot', 'identity-icon ai') : icon('user', 'identity-icon human');
      var youBadge = (i === App.yourSeat && p.name !== '你') ? '<span class="you-badge">你</span>' : '';
      if (!p.isAI && p.online === false) row.className += ' offline';
      var offlineTag = (!p.isAI && p.online === false) ? '<span class="player-offline">掉线</span>' : '';
      var name = el('div', 'player-name',
        '<span class="identity">' + identityIcon + escapeHtmlInline(p.name) + youBadge + offlineTag + '</span><span class="player-cash">' + money(p.cash) + '</span>');
      row.appendChild(name);
      // 净资产估算 = 现金 + 已成立连锁的持股现值
      var worth = p.cash;
      var hasShare = false;
      for (var c = 0; c < CHAIN_COUNT; c++) {
        if (p.shares[c] > 0) {
          hasShare = true;
          if (g.chainFounded[c]) worth += p.shares[c] * E.stockPrice(CHAINS[c].tier, g.chainSize[c]);
        }
      }
      if (hasShare) {
        row.appendChild(el('div', 'player-worth', '净资产 ≈ <b>' + money(worth) + '</b>'));
      }
      var shares = el('div', 'player-shares');
      if (hasShare) {
        for (var c2 = 0; c2 < CHAIN_COUNT; c2++) {
          if (p.shares[c2] > 0) {
            var chip = el('span', 'share-chip', logoHtml(c2, 'chip-logo') + '<span>' + p.shares[c2] + '</span>');
            chip.style.setProperty('--share', CHAINS[c2].color);
            chip.title = CHAINS[c2].name + ' ' + p.shares[c2] + ' 股';
            shares.appendChild(chip);
          }
        }
      }
      row.appendChild(shares);
      box.appendChild(row);
    });
  };

  App.renderHand = function () {
    var g = App.game;
    var box = $('hand');
    box.innerHTML = '';
    var human = g.players[App.yourSeat];
    var localPlay = g.phase === 'playTile' && App.isLocalTurn();
    var sorted = human.hand.slice().sort(function (a, b) {
      return a[0].localeCompare(b[0]) || Number(a.slice(1)) - Number(b.slice(1));
    });
    if (sorted.length === 0) { box.innerHTML = '<span class="action-hint">' + icon('info') + '无手牌</span>'; return; }
    sorted.forEach(function (t) {
      var d = el('button', 'hand-tile', '<span class="tile-face"><span class="tile-code">' + t + '</span></span>');
      d.disabled = !localPlay || !g.isPlayable(t);
      d.setAttribute('aria-pressed', String(App.selectedTile === t));
      if (!g.isPlayable(t)) {
        d.className += ' dead';                 // 死牌提示全局存在
        d.title = '这张会并掉两家安全连锁，不能放。手里还有别的可放地块时，留到回合结束移出游戏并补一张。整手都放不下，则开局整手放回牌堆重抽。';
      } else if (localPlay) {
        if (App.selectedTile === t) d.className += ' selected';
        d.onclick = function () { App.selectTile(App.selectedTile === t ? null : t); };
      } else {
        d.style.cursor = 'default';             // 非自己回合：可放置但暂不可操作
      }
      box.appendChild(d);
    });
  };

  function tilePreview(g, tile) {
    var result = g.analyzeTile(tile);
    if (result.type === 'grow') return '扩张 ' + CHAINS[result.growChain].name;
    if (result.type === 'merge') return '触发并购 · ' + result.mergeChains.map(function (c) { return CHAINS[c].name; }).join('、');
    if (result.type === 'found') return g.hasOpenChain() ? '可成立新公司' : '连接独立地块';
    return '放置独立地块';
  }

  App.renderActions = function () {
    var g = App.game;
    var box = $('actions');
    $('bottom-bar').classList.toggle('buying', !g.gameOver && g.phase === 'buyStock' && App.isLocalTurn());
    box.innerHTML = '';
    if (g.gameOver) { box.innerHTML = '<span class="action-hint">' + icon('info') + '游戏已结束</span>'; return; }
    var actor = App.currentActor();
    if (!App.isLocalTurn()) {
      box.innerHTML = '<span class="action-hint">' + icon(g.players[actor].isAI ? 'robot' : 'user') + escapeHtmlInline(g.players[actor].name) + ' 思考中…</span>';
      return;
    }
    var phase = g.phase;
    if (phase === 'playTile') {
      if (g.canSkipPlay()) {
        box.innerHTML = '<span class="action-hint">' + icon('alert') + '整手都放回牌堆换过了，仍然没有能放的地块。这一步不放牌，仍可买股。</span>';
        var sb = el('button', '', icon('play') + '跳过放牌');
        sb.onclick = function () { App.adapter.action(ACT.SKIP_PLAY); };
        box.appendChild(sb);
      } else if (App.selectedTile) {
        var hint = el('div', 'action-hint', icon('info') + '<b>' + App.selectedTile + '</b>' + tilePreview(g, App.selectedTile));
        box.appendChild(hint);
        var row = el('div', 'btn-row');
        var cancel = el('button', 'secondary', icon('x') + '取消');
        cancel.onclick = function () { App.selectTile(null); };
        var confirm = el('button', 'success', icon('check') + '确认放置');
        confirm.onclick = function () { App.confirmPlace(); };
        row.appendChild(cancel);
        row.appendChild(confirm);
        box.appendChild(row);
      } else {
        box.innerHTML = '<span class="action-hint">' + icon('info') + '选择手牌或棋盘上的高亮格，预览落子结果。</span>';
      }
    } else if (phase === 'buyStock') {
      App.renderBuyUI(box);
    } else {
      box.innerHTML = '<span class="action-hint">' + icon('info') + '请完成弹窗操作。</span>';
    }
  };

  // 买股界面
  App.renderBuyUI = function (box) {
    var g = App.game;
    var p = g.players[g.currentPlayer];
    // 宣布结束和联机状态广播仍在同一买股回合，保留已选择的数量。
    if (!App.buyQty) App.buyQty = new Array(CHAIN_COUNT).fill(0);
    var list = el('div', 'buy-list');
    box.appendChild(list);
    var totalDiv = el('div', 'buy-total');
    box.appendChild(totalDiv);
    var btnRow = el('div', 'btn-row');
    box.appendChild(btnRow);

    var orders = [];
    g.chainFounded.forEach(function (founded, c) {
      if (!founded) return;
      var price = E.stockPrice(CHAINS[c].tier, g.chainSize[c]);
      var row = el('div', 'buy-row');
      row.appendChild(el('div', 'buy-name', logoHtml(c, 'btn-logo') +
        '<span>' + CHAINS[c].name + '<small>' + money(price) + '/股 · 余 ' + g.bankShares[c] + '</small></span>'));
      function stepper(delta) {
        var btn = el('button', 'secondary qty-btn', icon(delta > 0 ? 'plus' : 'minus'));
        btn.dataset.qty = delta > 0 ? 'plus' : 'minus';
        btn.setAttribute('aria-label', (delta > 0 ? '增持' : '减少') + CHAINS[c].name + ' 1 股');
        btn.onclick = function () {
          if (btn.disabled) return;
          App.buyQty[c] += delta;
          refreshTotals();
        };
        return row.appendChild(btn);
      }
      var minus = stepper(-1);
      var qty = row.appendChild(el('span', 'qty', '0'));
      var plus = stepper(1);
      orders.push({ chain: c, price: price, minus: minus, plus: plus, qty: qty });
      list.appendChild(row);
    });
    if (!orders.length) list.appendChild(el('div', 'action-hint', icon('info') + '还没有公司成立，本回合可跳过买股。'));

    function refreshTotals() {
      var total = 0, count = 0;
      orders.forEach(function (item) {
        count += App.buyQty[item.chain];
        total += App.buyQty[item.chain] * item.price;
      });
      orders.forEach(function (item) {
        var n = App.buyQty[item.chain];
        item.qty.textContent = n;
        item.minus.disabled = n === 0;
        item.plus.disabled = count >= 3 || n >= g.bankShares[item.chain] || total + item.price > p.cash;
      });
      buyBtn.disabled = count === 0 || total > p.cash;
      totalDiv.innerHTML = '<span>' + count + '/3 股 · ' + money(total) + '</span><span>余额 ' + money(p.cash - total) + '</span>';
    }

    var buyBtn = el('button', 'success', icon('check') + '确认购买');
    buyBtn.onclick = function () {
      var total = 0;
      for (var c = 0; c < CHAIN_COUNT; c++) {
        if (!g.chainFounded[c]) continue;
        total += App.buyQty[c] * E.stockPrice(CHAINS[c].tier, g.chainSize[c]);
      }
      if (total > p.cash) { App.toast('现金不足！', 'error'); return; }
      App.adapter.action(ACT.BUY_STOCK, { shares: App.buyQty.slice() });
    };
    var skipBtn = el('button', 'secondary', icon('x') + '跳过');
    skipBtn.onclick = function () { App.adapter.action(ACT.SKIP_BUY); };
    btnRow.appendChild(skipBtn);
    btnRow.appendChild(buyBtn);

    // 自动跳过买股开关：勾选后资金不足时自动跳过（仅当无法购买任何股票且无法宣布结束）
    var toggleWrap = el('label', 'setting-toggle');
    var toggleChk = el('input', '');
    toggleChk.type = 'checkbox';
    toggleChk.checked = App.autoSkipBuyWhenBroke;
    toggleChk.onchange = function () {
      App.autoSkipBuyWhenBroke = toggleChk.checked;
      saveAutoSkipBuySetting(toggleChk.checked);
    };
    var toggleLabel = el('span', '', '资金不足时自动跳过买股');
    toggleWrap.appendChild(toggleChk);
    toggleWrap.appendChild(toggleLabel);
    box.appendChild(toggleWrap);

    // 开关已开启且确实买不起任何股票且无法宣布结束 -> 自动跳过
    if (App.autoSkipBuyWhenBroke && !g.canBuyAnyStock(g.currentPlayer) && !g.canDeclareEnd()) {
      App.adapter.action(ACT.SKIP_BUY);
      return;
    }

    refreshTotals();
  };

  // 日志分类：根据内容关键字着色（成立/吞并/奖金/买股/终局/系统）
  function classifyLog(line) {
    if (line.indexOf('游戏结束') === 0) return 'end';
    if (line.indexOf('奖金') === 0) return 'bonus';
    if (line.indexOf('吞并') >= 0 || line.indexOf('处置') >= 0 || line.indexOf('触发合并') >= 0) return 'merge';
    if (line.indexOf('成立') >= 0) return 'found';
    if (line.indexOf('购入') >= 0) return 'buy';
    if (line.indexOf('开局') === 0 || line.indexOf('弃掉死牌') >= 0) return 'system';
    return '';
  }

  App.renderLog = function () {
    var g = App.game;
    var box = $('log');
    box.innerHTML = '';
    g.log.slice(-30).forEach(function (line) {
      var d = el('div', classifyLog(line));
      d.textContent = line;
      box.appendChild(d);
    });
  };

  // ---------- 人类操作 ----------
  // 选中手牌（预放置）：高亮棋盘目标格，等待确认
  App.selectTile = function (tile) {
    App.selectedTile = tile;
    if (tile) setPanel(null);
    // 保留手牌节点及键盘焦点，避免每次预览重建整张棋盘。
    document.querySelectorAll('#board .interactable, #hand .hand-tile').forEach(function (item) {
      var selected = item.textContent === tile;
      item.classList.toggle('selected', selected);
      if (item.tagName === 'BUTTON') item.setAttribute('aria-pressed', String(selected));
    });
    App.renderActions();
  };

  // 确认放置当前选中牌
  App.confirmPlace = function () {
    if (!App.selectedTile) return;
    var tile = App.selectedTile;
    App.selectedTile = null;
    App.humanPlay(tile);
  };

  App.humanPlay = function (tile) {
    var g = App.game;
    if (g.phase !== 'playTile' || !App.isLocalTurn()) return;
    if (!g.isPlayable(tile)) {
      App.toast(tile + ' 无法放置（会触发安全链合并）', 'error');
      return;
    }
    App.adapter.action(ACT.PLAY_TILE, { tile: tile });
  };

  // ---------- 轻提示（取代 alert：原生弹窗会阻塞并顶掉手机键盘）----------
  // 挂在底栏上方：--dock-h 已把固定底栏的高度供出来，不会和手牌/操作区重叠。
  App.toast = function (text, kind, ms) {
    var host = $('toast-host');
    if (!host) {
      host = el('div', '');
      host.id = 'toast-host';
      document.body.appendChild(host);
    }
    var t = el('div', 'toast' + (kind ? ' ' + kind : ''));
    t.innerHTML = icon(kind === 'error' ? 'alert' : kind === 'success' ? 'check' : 'info') +
                  '<span class="toast-text"></span>';
    t.querySelector('.toast-text').textContent = String(text == null ? '' : text);
    t.addEventListener('click', function () { drop(t); });
    host.appendChild(t);
    // 同时最多留 3 条，超出先摘最早的，避免错误风暴时堆满屏
    while (host.children.length > 3) host.removeChild(host.firstChild);
    var timer = setTimeout(function () { drop(t); }, ms || (kind === 'error' ? 6000 : 3200));
    function drop(node) {
      clearTimeout(timer);
      if (!node.parentNode) return;
      node.classList.add('hide');
      setTimeout(function () { if (node.parentNode) node.parentNode.removeChild(node); }, 200);
    }
  };

  // ---------- 弹窗 ----------
  // dismissible（默认 true）：允许 ✕ / 点遮罩 / Esc 关闭；必须做选择的弹窗（成立连锁、
  // 选吞并方、处置股票）传 false，否则玩家一滑就把对局卡在无人可操作的阶段。
  // onClose：用户主动关闭时的等价动作（如“跳过填名”“继续游戏”），程序化 closeModal 不触发。
  var modalOnClose = null;

  function showModal(html, opts) {
    opts = opts || {};
    var dismissible = opts.dismissible !== false;
    var box = $('modal'), ov = $('modal-overlay');
    if (ov.classList.contains('hidden')) App.returnFocus = document.activeElement;
    $('app').inert = $('home').inert = true;
    box.innerHTML = html;
    var title = box.querySelector('h3');
    box.setAttribute('aria-label', title ? title.textContent : '对局选项');
    if (!box.querySelector('.disp-row')) box.scrollTop = 0;
    if (dismissible && !box.querySelector('.modal-close')) {
      // 包在零高度的 sticky 条里：#modal 自身是滚动区，普通 absolute 会跟着内容滚走，
      // 长弹窗（更新日志）就只能滚到末尾才能关
      box.insertAdjacentHTML('afterbegin',
        '<div class="modal-close-bar"><button class="modal-close" data-modal-close aria-label="关闭">' +
        icon('x') + '</button></div>');
      box.querySelector('[data-modal-close]').onclick = dismissModal;
    }
    ov.classList.toggle('dismissible', dismissible);
    ov.classList.remove('hidden');
    box.focus({ preventScroll: true });
    modalOnClose = typeof opts.onClose === 'function' ? opts.onClose : null;
  }

  function closeModal() {
    var ov = $('modal-overlay');
    ov.classList.add('hidden');
    ov.classList.remove('dismissible');
    $('app').inert = $('home').inert = false;
    if (App.returnFocus && App.returnFocus.isConnected) App.returnFocus.focus({ preventScroll: true });
    App.returnFocus = null;
    modalOnClose = null;
  }

  // 用户主动关闭：先清状态再回调，避免 onClose 里又开新弹窗被误清
  function dismissModal() {
    var cb = modalOnClose;
    closeModal();
    if (cb) cb();
  }

  App.showModal = showModal;
  App.closeModal = closeModal;
  App.dismissModal = dismissModal;

  // 建连锁选择
  App.showFoundModal = function () {
    var g = App.game;
    var opts = '';
    for (var c = 0; c < CHAIN_COUNT; c++) {
      if (!g.chainFounded[c]) {
        opts += '<button class="chain-btn" data-chain="' + c + '">' +
                logoHtml(c, 'btn-logo') +
                '<span class="btn-name">' + CHAINS[c].name + '</span>' +
                '<span class="info">档位 ' + (['低', '中', '高'][CHAINS[c].tier]) + '</span></button>';
      }
    }
    showModal('<h3>' + icon('building') + '成立新连锁</h3><p>你的牌连接了中立地块，请选择一家未成立的公司作为新连锁：</p>' + opts,
              { dismissible: false });
    var btns = $('modal').querySelectorAll('.chain-btn');
    for (var i = 0; i < btns.length; i++) {
      btns[i].onclick = function () {
        var chain = parseInt(this.getAttribute('data-chain'), 10);
        // 先关弹窗再 action：chooseAcquirer 后可能立即进入 resolveHolder（3家并购等场景），
        // action -> _emit -> setState 会弹出处置弹窗；若 closeModal 在后会把新弹窗也关掉，导致卡死
        closeModal();
        App.adapter.action(ACT.FOUND_CHAIN, { chain: chain });
      };
    }
  };

  // 选择吞并方
  App.showAcquirerModal = function () {
    var g = App.game;
    var choices = g.pendingMerge.acquirerChoices;
    var opts = '';
    choices.forEach(function (c) {
      opts += '<button class="chain-btn" data-chain="' + c + '">' +
              logoHtml(c, 'btn-logo') +
              '<span class="btn-name">' + CHAINS[c].name + '</span>' +
              '<span class="info">规模 ' + g.chainSize[c] + '</span></button>';
    });
    showModal('<h3>' + icon('crown') + '选择吞并方</h3><p>多个连锁规模并列最大，请选择哪一家作为吞并方（其余将被吞并）：</p>' + opts,
              { dismissible: false });
    var btns = $('modal').querySelectorAll('.chain-btn');
    for (var i = 0; i < btns.length; i++) {
      btns[i].onclick = function () {
        var chain = parseInt(this.getAttribute('data-chain'), 10);
        // 先关弹窗再 action：chooseAcquirer 后必进入 resolveHolder（3家并购等场景），
        // action -> _emit -> setState 会弹出处置弹窗；若 closeModal 在后会把新弹窗也关掉，导致卡死
        closeModal();
        App.adapter.action(ACT.CHOOSE_ACQUIRER, { chain: chain });
      };
    }
  };

  // 处置被吞并股票
  App.showHolderModal = function () {
    var g = App.game;
    var pm = g.pendingMerge;
    var victim = pm.currentVictim;
    var acquirer = pm.acquirer;
    var holder = g.players[pm.currentHolder];
    var total = holder.shares[victim];
    var price = pm.currentVictimPrice;
    var acqPrice = E.stockPrice(CHAINS[acquirer].tier, g.chainSize[acquirer]);
    var acqAvail = g.bankShares[acquirer];
    // 并购后股价：按吞并方合并完成后的预估规模计；联机旧服务端可能无此字段，退化为当前规模
    var projSize = (pm.projectedFinalSize != null) ? pm.projectedFinalSize : g.chainSize[acquirer];
    var postPrice = E.stockPrice(CHAINS[acquirer].tier, projSize);

    // 换股以吞并方（并购后公司）股数填写：每 1 股消耗 2 股被吞并股
    var state = { hold: 0, acq: 0, sell: 0 };
    function usedVictim() { return state.hold + state.acq * 2 + state.sell; }

    function build() {
      var remain = total - usedVictim();
      var html = '<h3>' + icon('coins') + '处置 ' + CHAINS[victim].name + ' 股票</h3>';
      html += '<p>' + escapeHtmlInline(holder.name) + ' 持有 ' + total + ' 股 ' + CHAINS[victim].name +
              '（被吞并时股价 ' + money(price) + '）。吞并方 ' + CHAINS[acquirer].name +
              '（当前股价 ' + money(acqPrice) + '，并购后股价 ' + money(postPrice) + '，库存 ' + acqAvail + ' 股）。</p>';
      html += '<div class="disp-row"><label>保留（持有原 ' + CHAINS[victim].name + ' 股，等重新成立时恢复价值）</label>' +
              btn('hold', state.hold) + '<span class="val">' + state.hold + '</span></div>';
      html += '<div class="disp-row"><label>换股（每 2 股 ' + CHAINS[victim].name + ' 换 1 股 ' + CHAINS[acquirer].name +
              '，填写想换得的 ' + CHAINS[acquirer].name + ' 股数，库存可换 ' + acqAvail + ' 股）</label>' +
              btn('acq', state.acq) + '<span class="val">' + state.acq + '</span></div>';
      html += '<div class="disp-row"><label>售出（按 ' + money(price) + '/股）</label>' +
              btn('sell', state.sell) + '<span class="val">' + state.sell + '</span></div>';
      var warnings = [];
      if (remain !== 0) warnings.push('未分配 ' + remain + ' 股');
      html += '<div class="disp-hint">' + (warnings.length ? '⚠ ' + warnings.join('；') : '已全部分配') +
              (state.acq ? '（换股：交出 ' + CHAINS[victim].name + ' ' + (state.acq * 2) + ' 股，换得 ' + CHAINS[acquirer].name + ' ' + state.acq + ' 股）' : '') + '</div>';
      html += '<div class="disp-hint">预计收入：' + money(state.sell * price) +
              (state.acq ? '，换股所得按并购后股价价值 ' + money(state.acq * postPrice) : '') + '</div>';
      var canConfirm = remain === 0;
      html += '<div class="modal-actions"><button class="secondary" id="h-all-sell">' + icon('coins') + '全部售出</button>' +
              '<button class="secondary" id="h-all-hold">' + icon('lock') + '全部保留</button>' +
              '<button id="h-confirm" ' + (canConfirm ? '' : 'disabled') + '>' + icon('check') + '确认</button></div>';
      showModal(html, { dismissible: false });
      bind();
    }

    function btn(key, val) {
      return '<button class="secondary qty-btn" data-act="minus" data-key="' + key + '">' + icon('minus') + '</button>' +
             '<button class="secondary qty-btn" data-act="plus" data-key="' + key + '">' + icon('plus') + '</button>';
    }

    function bind() {
      var btns = $('modal').querySelectorAll('[data-act]');
      for (var i = 0; i < btns.length; i++) {
        btns[i].onclick = function () {
          var key = this.getAttribute('data-key');
          var act = this.getAttribute('data-act');
          if (act === 'plus') {
            if (key === 'acq') {
              // +1 股吞并方股消耗 2 股被吞并股，且受吞并方库存限制
              if (usedVictim() + 2 <= total && state.acq < acqAvail) state.acq++;
            } else if (usedVictim() < total) {
              state[key]++;
            }
          } else if (act === 'minus' && state[key] > 0) {
            state[key]--;
          }
          build();
        };
      }
      $('h-all-sell').onclick = function () { state.hold = 0; state.acq = 0; state.sell = total; build(); };
      $('h-all-hold').onclick = function () { state.hold = total; state.acq = 0; state.sell = 0; build(); };
      $('h-confirm').onclick = function () {
        if (usedVictim() !== total) return;
        if (state.acq > acqAvail) { alert('吞并方库存不足换股'); return; }
        // 先关弹窗再 action：3家并购时处置完一个 holder 后可能还有下一个 holder（或下一个 victim 的 holder），
        // action -> _emit -> setState 会弹出新的处置弹窗；若 closeModal 在后会把新弹窗也关掉，导致卡死
        closeModal();
        App.adapter.action(ACT.RESOLVE_HOLDER, { hold: state.hold, trade: state.acq * 2, sell: state.sell });
      };
    }

    build();
  };

  // ---------- 股价参考表 ----------
  // 规模区间与引擎 stockPrice 对应；每只已成立连锁的 logo 只显示在其
  // 当前规模对应行、自身档位对应列的价格格中
  var PRICE_BANDS = [
    { label: '2', prices: [200, 300, 400], min: 2, max: 2 },
    { label: '3', prices: [300, 400, 500], min: 3, max: 3 },
    { label: '4', prices: [400, 500, 600], min: 4, max: 4 },
    { label: '5', prices: [500, 600, 700], min: 5, max: 5 },
    { label: '6-10', prices: [600, 700, 800], min: 6, max: 10 },
    { label: '11-20', prices: [700, 800, 900], min: 11, max: 20 },
    { label: '21-30', prices: [800, 900, 1000], min: 21, max: 30 },
    { label: '31-40', prices: [900, 1000, 1100], min: 31, max: 40 },
    { label: '41+', prices: [1000, 1100, 1200], min: 41, max: 9999 }
  ];

  App.showPriceTable = function () {
    var g = App.game;
    var rowsHtml = '';
    PRICE_BANDS.forEach(function (b) {
      var marks = ['', '', ''];
      var active = false;
      if (g) {
        for (var c = 0; c < CHAIN_COUNT; c++) {
          if (g.chainFounded[c] && g.chainSize[c] >= b.min && g.chainSize[c] <= b.max) {
            marks[CHAINS[c].tier] += logoHtml(c, 'pt-logo');
            active = true;
          }
        }
      }
      rowsHtml += '<tr' + (active ? ' class="row-active"' : '') + '><td class="pt-size">' + b.label + '</td>' +
                  '<td class="t0"><span class="pt-cell-content">' + money(b.prices[0]) +
                  (marks[0] ? '<span class="pt-tier-logos">' + marks[0] + '</span>' : '') + '</span></td>' +
                  '<td class="t1"><span class="pt-cell-content">' + money(b.prices[1]) +
                  (marks[1] ? '<span class="pt-tier-logos">' + marks[1] + '</span>' : '') + '</span></td>' +
                  '<td class="t2"><span class="pt-cell-content">' + money(b.prices[2]) +
                  (marks[2] ? '<span class="pt-tier-logos">' + marks[2] + '</span>' : '') + '</span></td></tr>';
    });
    var isTycoon = !!(g && g.mode === 'tycoon');
    var bonusNote = isTycoon
      ? '合并奖金：前 3 名大股东按股价查下方官方大亨红利表分红（并列时按规则书平分并向上取整到 $100）；仅 2 位股东时忽略第三大股东红利；唯一股东得第一+第三档；连锁 ≥ 11 格安全，≥ 41 格可宣布结束。'
      : '合并奖金：第一大股东 = 股价 × 10，第二 = 股价 × 5；唯一股东得两档；连锁 ≥ 11 格安全，≥ 41 格可宣布结束。';
    var tycoonTableHtml = '';
    if (isTycoon) {
      var bonusRows = '';
      var BONUS_PRICES = [200, 300, 400, 500, 600, 700, 800, 900, 1000, 1100, 1200];
      BONUS_PRICES.forEach(function (price) {
        var row = E.tycoonBonus(price);
        var active = false;
        if (g) {
          for (var c = 0; c < CHAIN_COUNT; c++) {
            if (g.chainFounded[c] && E.stockPrice(CHAINS[c].tier, g.chainSize[c]) === price) active = true;
          }
        }
        bonusRows += '<tr' + (active ? ' class="row-active"' : '') + '><td class="pt-size">$' + price + '</td>' +
                     '<td>' + money(row[0]) + '</td>' +
                     '<td>' + money(row[1]) + '</td>' +
                     '<td>' + money(row[2]) + '</td></tr>';
      });
      tycoonTableHtml = '<h3>' + icon('trophy') + '大亨模式股东红利表</h3>' +
                        '<table class="price-table"><thead><tr><th>股价</th><th>第一</th><th>第二</th><th>第三</th></tr></thead>' +
                        '<tbody>' + bonusRows + '</tbody></table>';
    }
    var html = '<h3>' + icon('table') + '股价参考表</h3>' +
               '<table class="price-table"><thead><tr><th>连锁规模</th><th>低档</th><th>中档</th><th>高档</th></tr></thead>' +
               '<tbody>' + rowsHtml + '</tbody></table>' +
               tycoonTableHtml +
               '<div class="price-note">' + icon('info') +
               '<span>' + bonusNote + '</span></div>' +
               '<div class="modal-actions"><button id="pt-close">' + icon('check') + '知道了</button></div>';
    showModal(html);
    $('pt-close').onclick = closeModal;
  };

  // ---------- 更新日志 ----------
  // 版本更新记录，按版本号倒序排列（最新在上）
  var CHANGELOG = [
    {
      version: 'v1.6.0', date: '2026-12-16',
      items: [
        { type: 'improve', text: '开局设置集中到首页，支持查看玩法和确认退出。' },
        { type: 'feature', text: '选牌时预览落子结果，买股时显示剩余现金，自动限制购买数量。' },
        { type: 'improve', text: '手机上可切换股票、玩家和记录，联机房间号支持一键复制。' }
      ]
    },
    {
      version: 'v1.5.0',
      date: '2026-11-05',
      items: [
        { type: 'feature', text: '排行榜改为分榜：按单机/联机与对战人数（单机 3-6 人、联机 2-6 人）独立排名，每榜前 20 名' },
        { type: 'improve', text: '联机成绩改为服务端权威记录：对局结束时由服务端按真实结算自动入榜，客户端不再上报，杜绝分数与模式篡改' },
        { type: 'improve', text: 'AI 玩家成绩不再进入排行榜；单机成绩提交增加 IP 限频与分数合理性校验' }
      ]
    },
    {
      version: 'v1.4.0',
      date: '2026-09-10',
      items: [
        { type: 'feature', text: '连锁品牌改为大模型排行榜 7 厂商：GPT、Claude、Meta、智谱、Grok、Kimi、千问，logo 直接取自 aihot.news 排行榜页面同款图形' },
        { type: 'feature', text: '连锁顺序与档位每日按排行榜自动更新：榜一在前，名次 1-2 为高档、3-5 为中档、6-7 为低档；服务端定期刷新，联机开局时以服务端顺序为准同步' },
        { type: 'improve', text: '单色 logo 统一规范为白色图形衬品牌色圆底，Meta 保留官方蓝渐变浅底样式，深色底上对比度更稳定' }
      ]
    },
    {
      version: 'v1.3.1',
      date: '2026-09-07',
      items: [
        { type: 'fix', text: '修复掉线重连会永久丢失对局：网络短暂冲突（旧连接未释放）时不再误删房间记录，而是提示重试并自动回到房间' },
        { type: 'fix', text: '新增 WebSocket 心跳巡检：拔网线/切网络等半开连接会被及时回收，座位不再被“僵尸会话”长期占住' },
        { type: 'fix', text: '修复玩家掉线/重连对其他人完全不可见：现在会即时同步在线状态，对局中也显示“某某已掉线，正在等待重连”' },
        { type: 'feature', text: '对局被掉线方卡死时，房主可强制结束本局（按当前局面直接结算）' }
      ]
    },
    {
      version: 'v1.3.0',
      date: '2026-08-28',
      items: [
        { type: 'feature', text: '新增联机断线重连：掉线后自动重连并恢复对局，刷新或重开浏览器也能从主菜单"回到房间"继续，断线期间显示重连提示条' },
        { type: 'feature', text: '连锁公司替换为大模型品牌（GPT、Claude、Gemini、Grok、DeepSeek、Kimi、智谱），品牌色、封面与图标同步更新' },
        { type: 'improve', text: '股东红利规则调整：经典模式新增第三大股东分红（股价×2），大亨模式按官方股东红利表计算' },
        { type: 'feature', text: '新增数据后台：对局统计持久化到 MySQL、运行日志、管理监控面板，全服排行榜重启不丢失' },
        { type: 'improve', text: '优化 AI 决策策略与棋盘/手牌交互体验' }
      ]
    },
    {
      version: 'v1.2.1',
      date: '2026-08-27',
      items: [
        { type: 'improve', text: '连锁标识替换为各公司 logo 图片' },
        { type: 'improve', text: '并购发生时展示并购后股价：合并公告与吞并完成日志附带新规模对应的股价，处置弹窗同时显示吞并方当前股价与并购后股价' },
        { type: 'improve', text: '处置弹窗换股改为按并购后公司（吞并方）股数填写，自动换算需交出的被吞并股数（2:1），不再要求手动凑偶数' }
      ]
    },
    {
      version: 'v1.2.0',
      date: '2026-08-07',
      items: [
        { type: 'fix', text: '修复相同规模连锁并购时的判定 bug，并列最大规模连锁现可正确触发吞并流程' },
        { type: 'improve', text: '优化 AI 决策策略，提升放牌与买股阶段的逻辑判断质量' },
        { type: 'improve', text: '优化 AI 展示名称，使对手命名更加多样化与自然' },
        { type: 'feature', text: '新增大亨模式，提供更高上限的股东红利规则与差异化玩法' },
        { type: 'feature', text: '新增全服排行榜功能，可查看前 10 名玩家最终资产' }
      ]
    }
  ];
  var CHANGELOG_TYPE_ICON = { fix: 'alert', improve: 'sliders', feature: 'plus' };
  var CHANGELOG_TYPE_LABEL = { fix: '修复', improve: '优化', feature: '新增' };

  App.showChangelog = function () {
    var html = '<h3>' + icon('clock') + '更新日志</h3>';
    CHANGELOG.forEach(function (ver) {
      html += '<div class="changelog-version">' +
              '<div class="changelog-ver-header">' +
              '<span class="changelog-ver-tag">' + ver.version + '</span>' +
              '<span class="changelog-ver-date">' + ver.date + '</span>' +
              '</div><ul class="changelog-list">';
      ver.items.forEach(function (item) {
        var iconName = CHANGELOG_TYPE_ICON[item.type] || 'info';
        var label = CHANGELOG_TYPE_LABEL[item.type] || item.type;
        html += '<li class="changelog-item changelog-' + item.type + '">' +
                '<span class="changelog-item-icon">' + icon(iconName) + '</span>' +
                '<span class="changelog-item-type">' + label + '</span>' +
                '<span class="changelog-item-text">' + item.text + '</span>' +
                '</li>';
      });
      html += '</ul></div>';
    });
    html += '<div class="modal-actions"><button id="cl-close">' + icon('check') + '知道了</button></div>';
    showModal(html);
    $('cl-close').onclick = closeModal;
  };

  // ---------- 游戏结束 ----------
  // 首次达41格提醒：玩家可选择宣布结束或继续游戏
  App.showEndOffer41Modal = function () {
    var g = App.game;
    // 列出达41格的连锁
    var names = [];
    for (var c = 0; c < CHAIN_COUNT; c++) {
      if (g.chainFounded[c] && g.chainSize[c] >= 41) names.push(CHAINS[c].name);
    }
    showModal('<h3>' + icon('alert') + '已达41格规模</h3>' +
              '<p>本局首次有连锁达到 <b>41 格</b> 规模（' + names.join('、') + '）。<br>' +
              '按规则书，你可以宣布结束，也可以继续玩。宣布之后仍要买完这回合的股票（也可以不买），补牌后才结算。</p>' +
              '<div class="modal-actions">' +
                '<button class="secondary" id="end41-continue">' + icon('play') + '继续游戏</button>' +
                '<button class="danger" id="end41-declare">' + icon('alert') + '宣布结束</button>' +
              '</div>');
    $('end41-continue').onclick = function () { closeModal(); };
    $('end41-declare').onclick = function () {
      closeModal();
      App.adapter.action(ACT.DECLARE_END);
    };
  };

  App.showEndGame = function () {
    var g = App.game;
    var r = g.ranking;
    // 联机对局结束：清除本地房间记录，之后不再提供“回到房间”入口
    if (App.singleStartedAt == null && global.Lobby && global.Lobby.clearRoom) {
      global.Lobby.clearRoom();
    }
    // 单机模式上报对局记录（联机模式由服务端统计，前端不上报）
    if (App.singleStartedAt != null && !App.singleReported) {
      App.singleReported = true;
      reportSingleGame(g, r);
    }
    var lis = '';
    var topCash = r.length ? r[0].cash : 0;
    var tiedWin = r.filter(function (p) { return p.cash === topCash; }).length > 1;
    r.forEach(function (p, i) {
      var win = p.cash === topCash;
      var place = win && tiedWin ? '并列第 1 名' : ('第 ' + (i + 1) + ' 名');
      lis += '<li class="' + (win ? 'first' : '') + '"><span class="rank">' + place + ' · ' + escapeHtmlInline(p.name) + '</span><span class="amount">' + money(p.cash) + '</span></li>';
    });

    var mode = (App.singleStartedAt != null) ? 'single' : 'online';
    var playerCount = g.playerCount || 0;
    var ruleMode = g.mode === 'tycoon' ? 'tycoon' : 'classic';
    // 分榜上下文：结算后的排行榜入口统一定位到本局对应的模式/人数
    var lbContext = { mode: mode, playerCount: playerCount, ruleMode: ruleMode };
    // AI 成绩不再进入排行榜：榜单只收真人成绩，联机成绩由服务端权威记录

    // 本机玩家最终资产（仅人类玩家参与交互式上榜）
    var myCash = (g.players[App.yourSeat]) ? g.players[App.yourSeat].cash : 0;

    // 单机成绩可自愿填写昵称上榜；联机成绩已由服务端自动记录，无需也不允许再提交
    if (!cloudHosted && global.fetch && mode === 'single') {
      try {
        global.fetch('/api/leaderboard/qualify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ score: myCash, mode: mode, playerCount: playerCount })
        }).then(function (resp) { return resp.json(); }).then(function (data) {
          if (data && data.ok && data.qualifies) {
            App.showLeaderboardEntry(myCash, lbContext, lis);
          } else {
            App.showEndGameRanking(lis, lbContext);
          }
        }).catch(function () {
          App.showEndGameRanking(lis, lbContext);
        });
        return; // 异步等待结果后再弹窗
      } catch (e) { /* 降级到普通结算 */ }
    }

    App.showEndGameRanking(lis, lbContext);
  };

  // 游戏结束 - 不上榜，直接展示排名
  App.showEndGameRanking = function (lis, context) {
    showModal('<h3>' + icon('trophy') + '游戏结束</h3><p>最终排名（总资产）：</p><ul class="end-ranking">' + lis + '</ul>' +
              '<div class="modal-actions">' +
                (cloudHosted ? '' : '<button class="secondary" id="end-leaderboard">' + icon('table') + '查看排行榜</button>') +
                '<button id="end-restart">' + icon('refresh') + '再来一局</button>' +
              '</div>',
              // 关掉 = 再来一局里的“回到开局选择”，不给玩家留一个没有出口的空白局面
              { onClose: function () { App.showStartModal(); } });
    $('end-restart').onclick = function () { closeModal(); App.showStartModal(); };
    var lbBtn = $('end-leaderboard');
    if (lbBtn) lbBtn.onclick = function () { App.showLeaderboard(lis, 0, context); };
  };

  // 分榜名称（用于弹窗标题与提示）
  function lbBucketLabel(mode, playerCount) {
    return (mode === 'online' ? '联机' : '单机') + ' · ' + playerCount + ' 人局';
  }

  // 游戏结束 - 邀请填写姓名上榜（仅单机；联机由服务端自动记录）
  App.showLeaderboardEntry = function (score, context, rankingLis) {
    context = context || {};
    var mode = context.mode === 'online' ? 'online' : 'single';
    var playerCount = context.playerCount || 3;
    // 预填上次昵称
    var defaultName = '';
    try { defaultName = localStorage.getItem('acquire-name') || ''; } catch (e) {}
    if (!defaultName) defaultName = '';
    showModal('<h3>' + icon('crown') + '恭喜上榜！</h3>' +
              '<p>你的最终资产 <b class="amount">' + money(score) + '</b> 可进入 <b>' +
              escapeHtmlInline(lbBucketLabel(mode, playerCount)) + '</b> 分榜前 20 名！</p>' +
              '<p>请输入你的姓名（最多 16 字）：</p>' +
              '<div class="lobby-row"><input type="text" id="lb-name" maxlength="16" placeholder="输入姓名" value="' + escapeHtmlInline(defaultName) + '"></div>' +
              '<div class="modal-actions">' +
                '<button class="secondary" id="lb-skip">' + icon('x') + '跳过</button>' +
                '<button id="lb-submit">' + icon('check') + '提交上榜</button>' +
              '</div>',
              // 关掉 = 跳过填名，回到本局排名，不会丢掉结算结果
              { onClose: function () { App.showEndGameRanking(rankingLis, context); } });
    var inp = $('lb-name');
    if (inp) {
      inp.focus();
      inp.select();
      inp.onkeydown = function (e) { if (e.key === 'Enter') $('lb-submit').onclick(); };
    }
    $('lb-skip').onclick = function () { App.showEndGameRanking(rankingLis, context); };
    $('lb-submit').onclick = function () {
      var name = ($('lb-name').value || '').trim();
      if (!name) { App.toast('请输入姓名', 'error'); return; }
      // 记住昵称，下次自动预填
      try { localStorage.setItem('acquire-name', name); } catch (e) {}
      // 提交到服务端（单机分榜；ruleMode 仅作展示元数据）
      try {
        global.fetch('/api/leaderboard/submit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: name, score: score, mode: mode, playerCount: playerCount,
            ruleMode: context.ruleMode || 'classic'
          })
        }).then(function (resp) { return resp.json(); }).then(function (data) {
          // 提交后展示对应分榜（附带本局名次高亮）
          App.showLeaderboard(rankingLis, data && data.rank ? data.rank : 0, context);
        }).catch(function () {
          App.showEndGameRanking(rankingLis, context);
        });
      } catch (e) {
        App.showEndGameRanking(rankingLis, context);
      }
    };
  };

  // 展示全服排行榜（分榜：单机/联机 × 人数）
  // rankingLis 可选：附带本局排名返回入口；myRank 可选：高亮本局名次
  // context 可选：{ mode, playerCount }，打开时定位到本局对应的分榜
  App.showLeaderboard = function (rankingLis, myRank, context) {
    context = context || {};
    function countsFor(m) { return m === 'online' ? [2, 3, 4, 5, 6] : [3, 4, 5, 6]; }
    var state = { mode: context.mode === 'online' ? 'online' : 'single', count: 0 };
    var initialCounts = countsFor(state.mode);
    state.count = initialCounts.indexOf(context.playerCount) >= 0
      ? context.playerCount
      : initialCounts[0];
    // 本局名次只在对应分榜高亮
    var myRankMode = (context.mode === 'online' || context.mode === 'single') ? context.mode : null;
    var myRankCount = context.playerCount || 0;

    function formatDate(ts) {
      if (!ts) return '';
      var d = new Date(ts);
      function p(n) { return n < 10 ? '0' + n : '' + n; }
      return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
    }

    function emptyBox(msg) {
      var box = $('lb-list');
      if (!box) return;
      box.className = 'action-hint';
      box.innerHTML = icon('info') + escapeHtmlInline(msg);
    }

    function renderList(entries) {
      var box = $('lb-list');
      if (!box) return;
      if (!entries.length) {
        emptyBox('该分榜暂无记录，快来抢占第一！');
        return;
      }
      var highlight = (myRank && myRankMode === state.mode && myRankCount === state.count) ? myRank : 0;
      var html = '<ul class="end-ranking lb-list">';
      entries.forEach(function (e, i) {
        var cls = (i === 0 ? 'first' : '');
        if (highlight && (i + 1) === highlight) cls += ' you';
        var meta = (e.ruleMode === 'tycoon' ? '大亨' : '经典') + ' · ' + formatDate(e.date);
        html += '<li class="' + cls + '">' +
                  '<span class="rank">#' + (i + 1) + ' ' + escapeHtmlInline(e.name) +
                    ' <span class="lb-meta">' + meta + '</span>' +
                    (highlight && (i + 1) === highlight ? ' <span class="you-badge">你</span>' : '') +
                  '</span>' +
                  '<span class="amount">' + money(e.score) + '</span>' +
                '</li>';
      });
      html += '</ul>';
      box.className = '';
      box.innerHTML = html;
    }

    function loadEntries() {
      var mode = state.mode, count = state.count;
      var box = $('lb-list');
      if (!box) return;
      box.className = 'action-hint';
      box.innerHTML = icon('info') + '加载中...';
      try {
        global.fetch('/api/leaderboard?mode=' + mode + '&count=' + count)
          .then(function (resp) { return resp.json(); })
          .then(function (data) {
            if (state.mode !== mode || state.count !== count) return; // 已切换分榜，丢弃旧响应
            if (!data || !data.ok) { emptyBox('暂无排行榜数据'); return; }
            renderList(data.entries || []);
          })
          .catch(function () {
            if (state.mode === mode && state.count === count) emptyBox('加载失败，请稍后重试');
          });
      } catch (e) {
        emptyBox('加载失败');
      }
    }

    function render() {
      var counts = countsFor(state.mode);
      var modeHtml = '<div class="mode-toggle lb-mode-toggle">' +
        '<button class="mode-btn' + (state.mode === 'single' ? ' active' : '') + '" data-lb-mode="single">单机</button>' +
        '<button class="mode-btn' + (state.mode === 'online' ? ' active' : '') + '" data-lb-mode="online">联机</button>' +
      '</div>';
      var countHtml = '<div class="mode-toggle lb-count-toggle">' + counts.map(function (n) {
        return '<button class="mode-btn' + (state.count === n ? ' active' : '') +
               '" data-lb-count="' + n + '">' + n + ' 人</button>';
      }).join('') + '</div>';
      var actions = '<div class="modal-actions">' +
        (rankingLis ? '<button class="secondary" id="lb-back-result">' + icon('trophy') + '本局排名</button>' : '') +
        '<button id="lb-close">' + icon('refresh') + (rankingLis ? '再来一局' : '返回') + '</button>' +
      '</div>';
      showModal('<h3>' + icon('table') + '全服排行榜</h3>' +
                '<p>按模式与人数分榜 · 每榜前 20 名</p>' +
                '<div class="lb-filters">' + modeHtml + countHtml + '</div>' +
                '<div id="lb-list" class="action-hint">' + icon('info') + '加载中...</div>' +
                actions,
                { onClose: function () { App.showStartModal(); } });

      var modalEl = $('modal');
      var modeWrap = modalEl.querySelector('.lb-mode-toggle');
      if (modeWrap) modeWrap.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-lb-mode]');
        if (!btn) return;
        var m = btn.getAttribute('data-lb-mode');
        if (m === state.mode) return;
        state.mode = (m === 'online') ? 'online' : 'single';
        state.count = countsFor(state.mode)[0];
        render(); // 人数档位随模式变化，整体重绘并加载新分榜
      });
      var countWrap = modalEl.querySelector('.lb-count-toggle');
      if (countWrap) countWrap.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-lb-count]');
        if (!btn) return;
        var c = parseInt(btn.getAttribute('data-lb-count'), 10);
        if (c === state.count) return;
        state.count = c;
        render();
      });
      var closeBtn = $('lb-close');
      if (closeBtn) closeBtn.onclick = function () { closeModal(); App.showStartModal(); };
      var backBtn = $('lb-back-result');
      if (backBtn) backBtn.onclick = function () { App.showEndGameRanking(rankingLis, context); };

      loadEntries();
    }

    render();
  };

  // 上报单机对局记录到后台统计接口（fire-and-forget，失败静默）
  function reportSingleGame(g, ranking) {
    var startedAt = App.singleStartedAt;
    var endedAt = Date.now();
    var durationSec = Math.max(0, Math.floor((endedAt - startedAt) / 1000));
    var playerCount = (g && g.players) ? g.players.length : 0;
    var rankData = (ranking || []).map(function (p) {
      return { name: p.name, cash: p.cash, isAI: !!p.isAI };
    });
    var payload = {
      startedAt: startedAt,
      endedAt: endedAt,
      durationSec: durationSec,
      playerCount: playerCount,
      ranking: rankData
    };
    try {
      if (global.fetch) {
        global.fetch('/admin/api/report', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          keepalive: true
        }).catch(function () { /* 静默失败，不影响游戏 */ });
      }
    } catch (e) { /* 忽略 */ }
  }

  // ---------- 开局选择 ----------
  var setup = { mode: 'classic', n: 3, diff: readAILevel() };
  function renderSetup() {
    ['mode', 'n', 'diff'].forEach(function (key) {
      $('home').querySelectorAll('[data-' + key + ']').forEach(function (btn) {
        var selected = btn.dataset[key] === String(setup[key]);
        btn.classList.toggle('active', selected);
        btn.setAttribute('aria-pressed', String(selected));
        btn.onclick = function () {
          setup[key] = key === 'n' ? Number(btn.dataset.n) : btn.dataset[key];
          renderSetup();
        };
      });
    });
    $('mode-desc').textContent = setup.mode === 'classic'
      ? '前两大股东分红为股价的 10 倍和 5 倍。'
      : '按大亨红利表分配奖金，最多奖励前三大股东。';
    $('diff-desc').textContent = AI_LEVEL_DESC[setup.diff];
    $('btn-local').innerHTML = icon('play') + '开始对局 <span>你 + ' + (setup.n - 1) + ' AI</span>';
    $('btn-local').onclick = function () { App.start(setup.n, setup.mode, setup.diff); };
    $('btn-online').innerHTML = icon('users') + '在线联机';
    $('btn-online').onclick = function () { global.Lobby.enter(); };
    $('btn-leaderboard').hidden = cloudHosted || global.location.protocol === 'file:';
    $('btn-leaderboard').onclick = function () { App.showLeaderboard(); };
    $('btn-changelog-start').onclick = App.showChangelog;
    $('btn-guide').innerHTML = icon('info') + '玩法速览';
    $('btn-guide').onclick = function () {
      showModal('<h3>' + icon('cards') + '玩法速览</h3>' +
        '<p>每人以 $6,000 和 6 张手牌开局，结算时总资产最高的玩家获胜。</p>' +
        '<h4>1　放置地块</h4><p>选择手牌或高亮格，查看结果后确认。连接独立地块可成立公司，紧邻已有公司则扩大它的规模。</p>' +
        '<h4>2　处理并购</h4><p>连通多家公司时，大公司吞并小公司。被吞并公司的股东可获得红利，再决定保留、卖出或按 2 换 1 换股。达到 11 格的公司不能被吞并。</p>' +
        '<h4>3　买股与补牌</h4><p>每回合最多买 3 股，也可跳过。系统会自动补牌。当一家公司达到 41 格，或所有已成立公司都达到 11 格时，可在买股阶段宣布结束。</p>' +
        '<div class="modal-actions"><button id="guide-close">返回设置</button></div>');
      $('guide-close').onclick = closeModal;
    };
  }

  App.showStartModal = function () {
    if (App.adapter) { App.adapter.destroy(); App.adapter = null; }
    if (global.Lobby && global.Lobby.disconnect) global.Lobby.disconnect();
    App.game = null;
    closeModal();
    $('app').hidden = true;
    $('home').hidden = false;
    setPanel(null);
    renderSetup();
  };

  function expandPanel(button, expanded) {
    button.setAttribute('aria-expanded', String(expanded));
    $(button.getAttribute('aria-controls')).hidden = !expanded;
  }

  function setPanel(id) {
    document.querySelectorAll('#panel-tabs button').forEach(function (tab) {
      var target = tab.getAttribute('aria-controls');
      var active = target === id;
      tab.setAttribute('aria-expanded', String(active));
      $(target).classList.toggle('expanded', active);
      // 窗口变窄前，用户可能已在桌面收起该面板。
      if (active) expandPanel($(target).querySelector('h2 button'), true);
    });
  }

  // ---------- 主题切换 ----------
  function applyTheme(t) {
    document.documentElement.dataset.theme = (t === 'light') ? 'light' : 'dark';
    try { localStorage.setItem('acquire-theme', document.documentElement.dataset.theme); } catch (e) {}
  }
  function toggleTheme() {
    applyTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light');
  }

  // ---------- 启动 ----------
  global.AcquireUI = App;
  document.addEventListener('DOMContentLoaded', function () {
    var tg = $('theme-toggle');
    if (tg) tg.onclick = toggleTheme;
    var sidebarToggle = $('sidebar-toggle');
    sidebarToggle.onclick = function () {
      var show = sidebarToggle.getAttribute('aria-expanded') === 'false';
      sidebarToggle.setAttribute('aria-expanded', String(show));
      sidebarToggle.querySelector('span').textContent = show ? '全部收起' : '展开信息栏';
    };
    document.querySelectorAll('.collapsible h2 button').forEach(function (button) {
      button.onclick = function () {
        if ($('panel-tabs').offsetWidth) {
          var tab = document.querySelector('#panel-tabs [aria-expanded="true"]');
          setPanel(null);
          if (tab) tab.focus();
        } else {
          expandPanel(button, button.getAttribute('aria-expanded') !== 'true');
        }
      };
    });
    document.querySelectorAll('#panel-tabs button').forEach(function (tab) {
      tab.onclick = function () {
        setPanel(tab.getAttribute('aria-expanded') === 'true' ? null : tab.getAttribute('aria-controls'));
      };
    });
    // 点遮罩关闭（仅 dismissible 弹窗）：只算点在遮罩本身，冒泡自 #modal 内部的不计
    $('modal-overlay').addEventListener('click', function (e) {
      if (e.target !== this || !this.classList.contains('dismissible')) return;
      dismissModal();
    });
    document.addEventListener('keydown', function (e) {
      if (e.isComposing || e.key !== 'Escape') return;
      var ov = $('modal-overlay');
      if (!ov.classList.contains('hidden')) {
        if (ov.classList.contains('dismissible')) dismissModal();
      } else if (document.querySelector('.panel.expanded')) setPanel(null);
      else if (App.selectedTile) App.selectTile(null);
    });
    renderSetup();
  });

})(typeof window !== 'undefined' ? window : globalThis);
