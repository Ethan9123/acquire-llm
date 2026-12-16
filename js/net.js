// ============================================================
// 并购 Acquire 客户端 WebSocket 封装
// 连接服务端、收发 JSON 消息、自动重连
// ============================================================

(function (global) {
  'use strict';

  var Net = {
    ws: null,
    url: null,
    sessionId: null,
    handlers: {},       // type -> [cb]
    statusCbs: [],      // 连接状态变化回调（支持多个）
    reconnectAttempts: 0,
    maxReconnect: 20,
    reconnectTimer: null,
    explicitlyClosed: false,
    // ---------- 应用层心跳 ----------
    // readyState===OPEN 只代表本地 socket 对象，链路黑洞时它仍是 OPEN，
    // 所以主动发 ping 并以“是否还有任何下行消息”判定链路存活。
    lastRecvAt: 0,
    pingTimer: null,
    pingIntervalMs: 15000,
    pongTimeoutMs: 35000   // 大于服务端回收僵尸 session 的最长时间
  };

  // 推导 ws/wss URL：默认基于当前页面 origin
  function defaultUrl() {
    var loc = global.location || {};
    var proto = loc.protocol === 'https:' ? 'wss:' : 'ws:';
    var host = loc.host || 'localhost:8080';
    return proto + '//' + host + '/ws';
  }

  Net.roomUrl = function (code) {
    return defaultUrl() + (code ? '?room=' + encodeURIComponent(code) : '');
  };

  Net.on = function (type, cb) {
    if (!Net.handlers[type]) Net.handlers[type] = [];
    Net.handlers[type].push(cb);
  };

  Net.onStatus = function (cb) { Net.statusCbs.push(cb); };

  function setStatus(s) {
    for (var i = 0; i < Net.statusCbs.length; i++) {
      try { Net.statusCbs[i](s); } catch (err) { console.error('状态回调出错:', err); }
    }
  }

  Net.connect = function (url) {
    Net.url = url || defaultUrl();
    Net.explicitlyClosed = false;
    if (Net.reconnectTimer) { clearTimeout(Net.reconnectTimer); Net.reconnectTimer = null; }
    if (Net.ws) {
      // 先摘掉旧连接的回调：它触发的 onclose 会再排一次定时重连，
      // 把刚建立好的新连接又关掉，形成重连风暴
      try {
        Net.ws.onopen = null; Net.ws.onmessage = null;
        Net.ws.onclose = null; Net.ws.onerror = null;
      } catch (e) {}
      try { Net.ws.close(); } catch (e) {}
      Net.ws = null;
    }
    setStatus('connecting');
    try {
      Net.ws = new WebSocket(Net.url);
    } catch (e) {
      setStatus('error');
      scheduleReconnect();
      return;
    }
    Net.ws.onopen = function () {
      Net.reconnectAttempts = 0;
      Net.lastRecvAt = Date.now();
      setStatus('connected');
      startHeartbeat();
    };
    Net.ws.onmessage = function (ev) {
      Net.lastRecvAt = Date.now();
      var msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      var hs = Net.handlers[msg.type];
      if (hs) {
        for (var i = 0; i < hs.length; i++) {
          try { hs[i](msg); } catch (err) { console.error('消息处理出错:', err); }
        }
      }
      // 通配处理器
      var all = Net.handlers['*'];
      if (all) {
        for (var j = 0; j < all.length; j++) {
          try { all[j](msg); } catch (err2) { console.error('消息处理出错:', err2); }
        }
      }
    };
    Net.ws.onclose = function (event) {
      setStatus('disconnected');
      if (event.code === 4001) {
        stopHeartbeat();
        setStatus('failed');
        return;
      }
      if (!Net.explicitlyClosed) scheduleReconnect();
    };
    Net.ws.onerror = function () {
      setStatus('error');
    };
  };

  function scheduleReconnect() {
    stopHeartbeat();
    if (Net.reconnectAttempts >= Net.maxReconnect) {
      setStatus('failed');
      return;
    }
    Net.reconnectAttempts++;
    var delay = Math.min(1000 * Math.pow(2, Net.reconnectAttempts - 1), 8000);
    setStatus('reconnecting');
    Net.reconnectTimer = setTimeout(function () { Net.connect(Net.url); }, delay);
  }

  // 手动重试：重置失败计数后立即重连（自动重连耗尽后由 UI 按钮触发）
  Net.retry = function () {
    Net.reconnectAttempts = 0;
    Net.connect(Net.url);
  };

  function startHeartbeat() {
    stopHeartbeat();
    Net.pingTimer = setInterval(function () {
      if (!Net.ws || Net.ws.readyState !== 1) return;
      // 长时间收不到任何下行消息：链路已黑洞，本地关掉重开一条
      if (Date.now() - Net.lastRecvAt > Net.pongTimeoutMs) {
        Net.lastRecvAt = Date.now(); // 给自己一个新的预算，避免重连前反复触发
        try { Net.ws.onclose = null; } catch (e) {}
        try { Net.ws.close(); } catch (e) {}
        setStatus('disconnected');
        scheduleReconnect();
        return;
      }
      try { Net.ws.send(JSON.stringify({ type: 'ping' })); } catch (e) {}
    }, Net.pingIntervalMs);
  }

  function stopHeartbeat() {
    if (Net.pingTimer) { clearInterval(Net.pingTimer); Net.pingTimer = null; }
  }

  Net.send = function (obj) {
    if (Net.ws && Net.ws.readyState === 1 /* OPEN */) {
      Net.ws.send(JSON.stringify(obj));
      return true;
    }
    return false;
  };

  Net.close = function () {
    Net.explicitlyClosed = true;
    stopHeartbeat();
    if (Net.reconnectTimer) { clearTimeout(Net.reconnectTimer); Net.reconnectTimer = null; }
    if (Net.ws) { try { Net.ws.close(); } catch (e) {} }
  };

  global.AcquireNet = Net;
})(typeof window !== 'undefined' ? window : globalThis);
