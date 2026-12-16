// ============================================================
// 并购 Acquire 大厅 UI
// 模式选择后的在线流程：输入昵称 → 创建/加入房间 → 房间大厅 → 开局
// ============================================================

(function (global) {
  'use strict';
  var Net = global.AcquireNet;
  // 延迟获取 UI：lobby.js 可能在 ui.js 之前/之后加载，统一在调用时取最新引用
  function UI() { return global.AcquireUI; }
  function ic(name) { return UI().icon(name); }

  // AI 难度档位（与服务端/引擎保持一致）
  var AI_DIFFS = ['easy', 'normal', 'hard'];
  var AI_DIFF_LABEL = { easy: '简单', normal: '普通', hard: '困难' };
  function aiDiffLabel(d) { return AI_DIFF_LABEL[d] || AI_DIFF_LABEL.normal; }

  var Lobby = {
    name: '',
    code: '',
    reconnectToken: null,
    pendingEntry: null,
    isHost: false,
    yourSeat: -1,
    bound: false,
    pendingMenu: false, // 初次进入在线流程，等 hello_ack 后展示主菜单
    resuming: null      // 'menu'=手动点了回到房间 'auto'=断线自动重连，用于错误分流
  };

  function $(id) { return document.getElementById(id); }
  // 弹窗统一走 ui.js：它要维护“可否关闭”与 onClose 状态，两边各自写 overlay class
  // 会让上一个弹窗的 dismissible 残留，玩家一点遮罩就误触发旧弹窗的关闭回调
  function showModal(html) {
    var U = UI();
    if (U && U.showModal) { U.showModal(html, { dismissible: false }); return; }
    $('modal').innerHTML = html;
    $('modal-overlay').classList.remove('hidden');
  }
  function closeModal() {
    var U = UI();
    if (U && U.closeModal) { U.closeModal(); return; }
    $('modal-overlay').classList.add('hidden');
  }
  // 提示用轻提示条：原生 alert 会阻塞 JS、顶掉手机键盘，联机流程里体感很差
  function notify(text, kind) {
    var U = UI();
    if (U && U.toast) U.toast(text, kind);
    else if (global.alert) global.alert(text);
  }

  // ---------- 房间记录持久化（掉线/刷新页面后回到房间用） ----------
  var ROOM_KEY = 'acquire-room';

  function saveRoom(code) {
    try { localStorage.setItem(ROOM_KEY, JSON.stringify({ code: code, name: Lobby.name, token: Lobby.reconnectToken })); } catch (e) {}
  }

  function readSavedRoom() {
    try {
      var raw = localStorage.getItem(ROOM_KEY);
      if (!raw) return null;
      var o = JSON.parse(raw);
      if (o && o.code && o.name) return o;
    } catch (e) {}
    return null;
  }

  // 清除房间记录：正常离开/被踢/对局结束/恢复失败时调用
  Lobby.clearRoom = function () {
    Lobby.code = '';
    Lobby.reconnectToken = null;
    Lobby.resuming = null;
    cancelResumeRetry();
    try { localStorage.removeItem(ROOM_KEY); } catch (e) {}
  };

  // ---------- 重连冲突的有界重试 ----------
  // 服务端靠心跳巡检才能判定旧连接已死，半开场景下这个窗口最长约 45s；
  // 在此之前重连会收到“已在房间中在线”，它是暂时冲突不是状态失效，
  // 绝不能当作失败丢弃房间记录（丢掉就再也回不来了）。
  var RESUME_RETRY_MS = 4000;
  var RESUME_RETRY_MAX = 25; // 约 100s，覆盖服务端回收僵尸 session 的最坏情况
  var resumeRetry = 0;
  var resumeRetryTimer = null;

  function sendResume() {
    Net.send({ type: 'reconnect', code: Lobby.code, token: Lobby.reconnectToken });
  }

  function cancelResumeRetry() {
    if (resumeRetryTimer) { clearTimeout(resumeRetryTimer); resumeRetryTimer = null; }
    resumeRetry = 0;
  }

  function resumeHint(text) {
    var b = getBanner();
    b.querySelector('.net-banner-text').textContent = text || '';
    b.querySelector('.net-banner-retry').classList.add('hidden');
    b.classList.toggle('hidden', !text);
  }

  function scheduleResumeRetry() {
    if (resumeRetryTimer) clearTimeout(resumeRetryTimer);
    resumeRetryTimer = setTimeout(function () {
      resumeRetryTimer = null;
      if (!Lobby.code || !Lobby.resuming) return;
      if (!Net.ws || Net.ws.readyState !== 1) { Net.connect(Net.roomUrl(Lobby.code)); return; }
      sendResume();
    }, RESUME_RETRY_MS);
  }

  // 返回首页时停止接收旧房间的更新，保留本地重连凭证。
  Lobby.disconnect = function () {
    if (!Lobby.bound) return;
    Lobby.code = '';
    Lobby.resuming = Lobby.pendingEntry = null;
    Lobby.pendingMenu = Lobby.isHost = false;
    Lobby.reconnectToken = null;
    cancelResumeRetry();
    if (Net.ws) Net.ws.onmessage = null;
    Net.close();
    if (bannerEl) bannerEl.classList.add('hidden');
  };

  // 进入在线流程：输入昵称
  Lobby.enter = function () {
    // 优先从本地存储恢复昵称
    try { Lobby.name = localStorage.getItem('acquire-name') || ''; } catch (e) {}
    var html = '<h3>' + ic('users') + '在线联机</h3>' +
               '<p><label for="lobby-name">你的昵称</label></p>' +
               '<div class="lobby-row"><input type="text" id="lobby-name" maxlength="16" placeholder="昵称" ' +
               'autocomplete="nickname" autocapitalize="none" spellcheck="false" enterkeyhint="done" ' +
               'value="' + escapeHtml(Lobby.name) + '"></div>' +
               '<div class="btn-row">' +
                 '<button class="secondary" id="lobby-back">' + ic('x') + '返回</button>' +
                 '<button id="lobby-confirm-name">' + ic('check') + '下一步</button>' +
               '</div>';
    showModal(html);
    $('lobby-back').onclick = function () { Lobby.pendingMenu = false; UI().showStartModal(); };
    $('lobby-confirm-name').onclick = function () {
      var n = $('lobby-name').value.trim();
      if (!n) { notify('请输入昵称', 'error'); return; }
      Lobby.name = n;
      try { localStorage.setItem('acquire-name', n); } catch (e) {}
      Lobby.bindNet();
      Lobby.pendingMenu = true;
      if (!Net.ws || Net.ws.readyState !== 1) {
        // 连接成功后由 bindNet 的状态回调发 hello，收到 hello_ack 再进主菜单；
        // 断线自动重连也走同一条路，不会重复弹菜单
        Net.connect();
      } else {
        Net.send({ type: 'hello', name: Lobby.name });
      }
    };
    var inp = $('lobby-name');
    if (inp) {
      inp.focus();
      inp.onkeydown = function (e) { if (!e.isComposing && e.key === 'Enter') $('lobby-confirm-name').onclick(); };
    }
  };

  // 绑定服务端消息（只绑一次）
  Lobby.bindNet = function () {
    if (Lobby.bound) return;
    Lobby.bound = true;
    Net.on('hello_ack', function (msg) {
      Net.sessionId = msg.sessionId;
      // 初次进入在线流程：身份确认后进主菜单；断线自动重连时不再重复弹
      if (Lobby.pendingMenu) {
        Lobby.pendingMenu = false;
        Lobby.showMenu();
      }
    });
    Net.on('room_created', function (msg) {
      Lobby.code = msg.code;
      Lobby.isHost = true;
    });
    Net.on('joined', function (msg) {
      Lobby.code = msg.code;
      Lobby.pendingEntry = null;
      Lobby.reconnectToken = msg.token || Lobby.reconnectToken;
      Net.url = Net.roomUrl(msg.code);
      Lobby.yourSeat = msg.seat;
      Lobby.isHost = !!msg.isHost;
      Lobby.resuming = null;
      cancelResumeRetry();
      resumeHint('');
      saveRoom(msg.code);
    });
    Net.on('lobby_update', function (msg) { Lobby.renderRoom(msg.lobby); });
    Net.on('game_start', function (msg) {
      // 排行榜每日换序：本地页面可能加载自上一次榜单顺序，开局前以服务端快照为准
      if (msg.chains) {
        global.AcquireEngine.applyChains(msg.chains, { updatedAt: msg.modelUpdatedAt });
      }
      Lobby.yourSeat = msg.yourSeat;
      var adapter = UI().startOnline(Net, msg.yourSeat);
      // 重置 state/error 处理器，避免重连或多局游戏时累积重复 handler
      Net.handlers['state'] = [];
      Net.handlers['error'] = Net.handlers['error'] ? Net.handlers['error'].slice(0, 1) : [];
      // 收到状态后注入适配器
      Net.on('state', function (m) { adapter.setState(m.pub, m.priv); });
      Net.on('error', function (m) { console.warn('服务端错误:', m.message); });
    });
    Net.on('kicked', function (msg) {
      notify(msg.reason === 'left' ? '已离开房间' : '已被移出房间');
      Net.close();
      Lobby.clearRoom();
      Lobby.isHost = false;
      Lobby.yourSeat = -1;
      Lobby.enter();
    });
    Net.on('error', function (msg) {
      Lobby.pendingEntry = null;
      // 回到房间失败：区分“房间真的没了”与“旧连接尚未释放的暂时冲突”，
      // 前者才清记录，后者等一等重试（一律 clearRoom 会让玩家永久失去这局）
      if (Lobby.resuming) {
        var viaMenu = Lobby.resuming === 'menu';
        var roomGone = (msg.message === '房间不存在' || msg.message === '无此玩家' || msg.message === '重连凭证无效');
        var conflict = !!msg.message && msg.message.indexOf('已在房间中在线') >= 0;
        if (conflict && resumeRetry < RESUME_RETRY_MAX) {
          resumeRetry++;
          resumeHint('正在等待旧连接释放，自动重试（' + resumeRetry + '/' + RESUME_RETRY_MAX + '）…');
          scheduleResumeRetry();
          return;
        }
        Lobby.resuming = null;
        cancelResumeRetry();
        resumeHint('');
        // 仅房间失效时清记录；重试耗尽但房间还在的情形下保留，玩家还能手动“回到房间”
        if (roomGone) Lobby.clearRoom();
        notify(roomGone ? '回到房间失败：' + msg.message
          : '无法回到房间：' + (msg.message || '未知原因') + '，可稍后从菜单重试', 'error');
        var U = UI();
        if (viaMenu || !U || !U.adapter || !U.adapter.game) {
          Lobby.showMenu();
        } else {
          // 对局中自动重连失败，本地棋盘已失效，回主界面
          U.showStartModal();
        }
        return;
      }
      // 仅在未进入游戏时弹窗
      var U2 = UI();
      if (!U2 || !U2.adapter || !U2.adapter.game) notify(msg.message, 'error');
    });
    // 连接状态：掉线时给出提示；重连成功后自动恢复会话身份与房间座位
    Net.onStatus(function (s) {
      Lobby.updateConnBanner(s);
      if (s === 'connected') {
        // 新连接上是全新会话，需先重发 hello 恢复昵称，再重绑座位
        if (Lobby.name) Net.send({ type: 'hello', name: Lobby.name });
        if (Lobby.code) {
          Lobby.resuming = Lobby.resuming || 'auto';
          sendResume();
        } else if (Lobby.pendingEntry) {
          Net.send(Lobby.pendingEntry);
        }
      }
    });
  };

  // 主菜单：回到房间 / 创建 / 加入房间
  Lobby.showMenu = function () {
    var selectedMode = 'classic';
    var modeDesc = {
      classic: '经典模式：并购时前 2 名股东获得分红（股价 × 10 / × 5）',
      tycoon: '大亨模式：并购时前 3 名股东均获得分红（按股价查官方大亨红利表）；仅 2 位股东时忽略第三大股东红利；唯一股东得第一+第三档'
    };
    function modeSection() {
      return '<div class="mode-toggle" id="lobby-mode-toggle">' +
             '<button class="mode-btn active" data-mode="classic">经典模式</button>' +
             '<button class="mode-btn" data-mode="tycoon">大亨模式</button>' +
             '</div>' +
             '<p class="mode-desc" id="lobby-mode-desc">' + modeDesc.classic + '</p>';
    }
    // 上次掉线/刷新前所在房间（昵称一致才可恢复，服务端按昵称重绑座位）
    var saved = readSavedRoom();
    var resumeBtn = (saved && saved.name === Lobby.name)
      ? '<button class="chain-btn" id="btn-resume">' + ic('refresh') + '<span class="btn-name">回到房间 ' + escapeHtml(saved.code) + '</span><span class="info">恢复掉线前的对局或大厅</span></button>'
      : '';
    var html = '<h3>' + ic('users') + '在线联机</h3>' +
               '<p>你好，<b>' + escapeHtml(Lobby.name) + '</b>。</p>' +
               (resumeBtn ? '<p class="modal-section-title">检测到未结束的房间，可回到之前的对局</p>' : '') +
               '<p class="modal-section-title">选择模式</p>' + modeSection() +
               '<div class="btn-row-vertical">' +
                 resumeBtn +
                 '<button class="chain-btn" id="btn-create">' + ic('plus') + '<span class="btn-name">创建房间</span><span class="info">你是房主</span></button>' +
                 '<button class="chain-btn" id="btn-join">' + ic('play') + '<span class="btn-name">加入房间</span><span class="info">输入房间号</span></button>' +
               '</div>' +
               '<div class="btn-row"><button class="secondary" id="lobby-back2">' + ic('x') + '返回</button></div>';
    showModal(html);
    // 模式切换
    var toggle = $('lobby-mode-toggle');
    if (toggle) {
      toggle.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-mode]');
        if (!btn) return;
        selectedMode = btn.getAttribute('data-mode');
        var btns = toggle.querySelectorAll('[data-mode]');
        for (var i = 0; i < btns.length; i++) {
          btns[i].classList.toggle('active', btns[i].getAttribute('data-mode') === selectedMode);
        }
        $('lobby-mode-desc').textContent = modeDesc[selectedMode];
      });
    }
    var resumeEl = $('btn-resume');
    if (resumeEl) resumeEl.onclick = function () {
      Lobby.code = saved.code;
      Lobby.reconnectToken = saved.token || null;
      Lobby.resuming = 'menu';
      resumeEl.disabled = true;
      var label = resumeEl.querySelector('.btn-name');
      if (label) label.textContent = '正在回到房间…';
      Net.connect(Net.roomUrl(Lobby.code));
    };
    $('btn-create').onclick = function () {
      Lobby.pendingEntry = { type: 'create_room', mode: selectedMode };
      Net.connect(Net.roomUrl());
      // 等 room_created + joined + lobby_update 后渲染房间
    };
    $('btn-join').onclick = function () { Lobby.showJoinInput(); };
    $('lobby-back2').onclick = function () { Lobby.pendingMenu = false; UI().showStartModal(); };
  };

  Lobby.showJoinInput = function () {
    var html = '<h3>' + ic('play') + '加入房间</h3>' +
               '<p><label for="join-code">请输入 4 位房间号</label></p>' +
               // 房间号是 4 位大写字母：关掉自动纠错与候选词，避免手机端把 "abcd" 改成 "Abcd" 或弹输入建议
               '<div class="lobby-row"><input type="text" id="join-code" maxlength="4" placeholder="ABCD" ' +
               'autocapitalize="characters" autocomplete="off" spellcheck="false" enterkeyhint="go" ' +
               'style="text-transform:uppercase"></div>' +
               '<div class="btn-row">' +
                 '<button class="secondary" id="join-back">' + ic('x') + '返回</button>' +
                 '<button id="join-confirm">' + ic('check') + '加入</button>' +
               '</div>';
    showModal(html);
    var inp = $('join-code');
    if (inp) {
      inp.focus();
      inp.onkeydown = function (e) { if (!e.isComposing && e.key === 'Enter') $('join-confirm').onclick(); };
    }
    $('join-back').onclick = function () { Lobby.showMenu(); };
    $('join-confirm').onclick = function () {
      var code = ($('join-code').value || '').trim().toUpperCase();
      if (!/^[A-Z2-9]{4}$/.test(code)) { notify('请输入有效的 4 位房间号', 'error'); return; }
      Lobby.pendingEntry = { type: 'join_room', code: code };
      Net.connect(Net.roomUrl(code));
    };
  };

  // 渲染房间大厅（座位列表 + 房主控制）
  Lobby.renderRoom = function (lobby) {
    if (!lobby) return;
    var seatsHtml = '';
    lobby.seats.forEach(function (s) {
      var cls = 'seat-row' + (s.isYou ? ' you' : '') + (!s.isAI && !s.online ? ' offline' : '');
      var tag = s.isAI
        ? ic('robot') + ' AI · ' + aiDiffLabel(lobby.aiDifficulty)
        : (s.online ? ic('user') + ' 在线' : ic('user') + ' 离线');
      seatsHtml += '<div class="' + cls + '"><span class="seat-name">' + escapeHtml(s.name) + '</span>' +
                   '<span class="seat-tag">' + tag + (s.isYou ? ' （你）' : '') + '</span></div>';
    });

    // 模式显示/切换
    var mode = lobby.mode || 'classic';
    var modeHtml;
    if (lobby.isHost && !lobby.started) {
      modeHtml = '<div class="mode-toggle" id="room-mode-toggle">' +
                 '<button class="mode-btn' + (mode === 'classic' ? ' active' : '') + '" data-mode="classic">经典模式</button>' +
                 '<button class="mode-btn' + (mode === 'tycoon' ? ' active' : '') + '" data-mode="tycoon">大亨模式</button>' +
                 '</div>';
    } else {
      var modeLabel = mode === 'tycoon' ? '大亨模式' : '经典模式';
      modeHtml = '<p class="mode-desc">当前模式：<b>' + modeLabel + '</b></p>';
    }

    // AI 难度：房主可调，其他玩家只读；没有 AI 且非房主时不展示
    var aiDiff = AI_DIFFS.indexOf(lobby.aiDifficulty) >= 0 ? lobby.aiDifficulty : 'normal';
    var hasAI = lobby.seats.some(function (s) { return s.isAI; });
    var diffHtml = '';
    if (lobby.isHost && !lobby.started) {
      if (hasAI) {
        diffHtml = '<p class="modal-section-title">AI 难度</p><div class="mode-toggle" id="room-diff-toggle">';
        for (var di = 0; di < AI_DIFFS.length; di++) {
          var dv = AI_DIFFS[di];
          diffHtml += '<button class="mode-btn' + (aiDiff === dv ? ' active' : '') + '" data-diff="' + dv + '">' +
                      aiDiffLabel(dv) + '</button>';
        }
        diffHtml += '</div>';
      }
    } else if (hasAI) {
      diffHtml = '<p class="mode-desc">AI 难度：<b>' + aiDiffLabel(aiDiff) + '</b></p>';
    }

    var actions = '';
    if (lobby.isHost && !lobby.started) {
      if (lobby.seats.length < lobby.maxSeats) {
        actions += '<button class="secondary" id="btn-add-ai">' + ic('plus') + '加 AI</button>';
      }
      // 可移除的 AI 座位
      lobby.seats.forEach(function (s) {
        if (s.isAI) {
          actions += '<button class="secondary btn-remove-ai" data-seat="' + s.seat + '">' + ic('x') + '移除 ' + escapeHtml(s.name) + '</button>';
        }
      });
      if (lobby.canStart) {
        actions += '<button class="success" id="btn-start">' + ic('play') + '开始游戏</button>';
      } else {
        actions += '<span class="action-hint">需至少 2 个座位</span>';
      }
    }
    actions += '<button class="secondary" id="btn-leave">' + ic('x') + '离开房间</button>';

    var html = '<h3>' + ic('crown') + '房间 ' + lobby.code + '</h3>' +
               '<p>邀请朋友输入房间号加入 <button class="secondary" id="copy-room">复制房间号</button></p>' +
               '<div class="seats-list">' + seatsHtml + '</div>' +
               modeHtml + diffHtml +
               '<div class="btn-row-vertical lobby-actions">' + actions + '</div>';
    showModal(html);

    $('copy-room').onclick = async function () {
      try {
        await global.navigator.clipboard.writeText(lobby.code);
        notify('已复制房间号 ' + lobby.code, 'success');
      } catch (e) {
        notify('请手动复制房间号 ' + lobby.code);
      }
    };

    // 房主切换模式
    var modeToggle = $('room-mode-toggle');
    if (modeToggle) {
      modeToggle.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-mode]');
        if (!btn) return;
        Net.send({ type: 'set_mode', mode: btn.getAttribute('data-mode') });
      });
    }
    // 房主切换 AI 难度
    var diffToggle = $('room-diff-toggle');
    if (diffToggle) {
      diffToggle.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-diff]');
        if (!btn) return;
        Net.send({ type: 'set_ai_difficulty', aiDifficulty: btn.getAttribute('data-diff') });
      });
    }
    var addAi = $('btn-add-ai');
    if (addAi) addAi.onclick = function () { Net.send({ type: 'add_ai' }); };
    var rms = document.querySelectorAll('.btn-remove-ai');
    for (var i = 0; i < rms.length; i++) {
      rms[i].onclick = function () {
        Net.send({ type: 'remove_ai', seat: parseInt(this.getAttribute('data-seat'), 10) });
      };
    }
    var st = $('btn-start');
    if (st) st.onclick = function () { Net.send({ type: 'start_game' }); };
    $('btn-leave').onclick = function () {
      Net.send({ type: 'leave_room' });
      Lobby.clearRoom();
      Lobby.isHost = false;
      Lobby.yourSeat = -1;
      Lobby.showMenu();
    };
  };

  // ---------- 断线提示条 ----------
  var bannerEl = null;

  function getBanner() {
    if (bannerEl) return bannerEl;
    bannerEl = document.createElement('div');
    bannerEl.className = 'net-banner hidden';
    bannerEl.innerHTML = '<span class="net-banner-text"></span><button class="net-banner-retry hidden">重试连接</button>';
    document.body.appendChild(bannerEl);
    bannerEl.querySelector('.net-banner-retry').onclick = function () { Net.retry(); };
    return bannerEl;
  }

  // 连接状态 -> 提示条。房间/对局进行中全程提示；
  // 初次进入在线流程（pendingMenu）也提示连接进度；其余场景（如单机后台断线）不打扰
  Lobby.updateConnBanner = function (s) {
    if (s === 'connected') {
      if (bannerEl) bannerEl.classList.add('hidden');
      return;
    }
    var relevant = !!(Lobby.code || Lobby.pendingMenu);
    if (!relevant) {
      if (bannerEl) bannerEl.classList.add('hidden');
      return;
    }
    var b = getBanner();
    var text = b.querySelector('.net-banner-text');
    var retryBtn = b.querySelector('.net-banner-retry');
    if (s === 'failed') {
      text.textContent = Lobby.code ? '自动重连失败，请检查网络后重试' : '无法连接到服务器';
      retryBtn.classList.remove('hidden');
      // 初次进入时给一次明确弹窗（保留 pendingMenu，重试成功后仍能进主菜单）
      if (Lobby.pendingMenu) notify('无法连接到服务器，请确认服务端已启动', 'error');
    } else if (s === 'disconnected') {
      text.textContent = '网络连接已断开';
      retryBtn.classList.add('hidden');
    } else { // connecting / reconnecting
      text.textContent = Lobby.code ? '连接已断开，正在自动重连…' : '正在连接服务器…';
      retryBtn.classList.add('hidden');
    }
    b.classList.remove('hidden');
  };

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  global.Lobby = Lobby;
})(typeof window !== 'undefined' ? window : globalThis);
