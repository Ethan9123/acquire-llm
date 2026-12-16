import { DurableObject } from 'cloudflare:workers';
import Rooms from '../server/rooms.js';
import Network from '../server/netengine.js';
import Engine from '../js/engine.js';

const { Room, genCode, normalizeAIDifficulty } = Rooms;
const { NetEngine } = Network;
const { Game } = Engine;
const NO_PLAYERS_MS = 30 * 60 * 1000;
const FINISHED_MS = 10 * 60 * 1000;
const AI_DELAY_MS = 650;
const chains = Engine.CHAINS.map(chain => ({ ...chain }));

export default {
  fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== '/ws') return env.ASSETS.fetch(request);
    if (request.method !== 'GET' || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('WebSocket required', { status: 426 });
    }
    const origin = request.headers.get('Origin');
    if (origin && origin !== url.origin) return new Response('Forbidden', { status: 403 });
    const requested = url.searchParams.get('room');
    if (requested !== null && !/^[A-Z2-9]{4}$/.test(requested)) {
      return new Response('Invalid room code', { status: 400 });
    }
    const code = requested ?? genCode();
    return env.ROOMS.getByName(code).fetch(request);
  }
};

export class AcquireRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.room = null;
    this.outbox = [];
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}'));
    ctx.blockConcurrencyWhile(async () => {
      const saved = await ctx.storage.get('room');
      if (!saved) return;
      const { game, ...room } = saved;
      this.room = Object.assign(Object.create(Room.prototype), room);
      if (game) this.room.game = this.gameEngine(Object.assign(Object.create(Game.prototype), game));
    });
  }

  gameEngine(game) {
    return new NetEngine(this.room, (id, message) => this.queue(id, message), room => {
      room.expiresAt = Date.now() + FINISHED_MS;
    }, { game, autoAI: false });
  }

  fetch(request) {
    const { searchParams } = new URL(request.url);
    if (this.ctx.getWebSockets().length >= 24) return new Response('Room busy', { status: 429 });
    const [client, server] = Object.values(new WebSocketPair());
    const id = crypto.randomUUID();
    this.ctx.acceptWebSocket(server, [id]);
    server.serializeAttachment({ id, create: !searchParams.has('room') });
    return new Response(null, { status: 101, webSocket: client });
  }

  queue(id, message) {
    // Serialize while the corresponding game state is current.
    this.outbox.push([id, JSON.stringify(message)]);
  }

  send(id, data) {
    const [socket] = this.ctx.getWebSockets(id);
    if (socket?.readyState === WebSocket.OPEN) {
      try { socket.send(data); } catch (error) { console.warn(error.message); }
    }
  }

  broadcast() {
    if (this.room.game) return this.room.game.broadcastState();
    for (const seat of this.room.seats) {
      if (!seat.isAI && seat.online) {
        this.queue(seat.sessionId, { type: 'lobby_update', lobby: this.room.lobbyView(seat.sessionId) });
      }
    }
  }

  gameStart(seat) {
    this.queue(seat.sessionId, {
      type: 'game_start', yourSeat: seat.seat, chains, modelUpdatedAt: Engine.MODEL_ORDER.updatedAt
    });
  }

  async saveAndSend() {
    const messages = this.outbox;
    this.outbox = [];
    const room = this.room;
    if (room) {
      const now = Date.now();
      const engine = room.game;
      if (!engine?.game.gameOver) {
        room.expiresAt = room.onlineHumanCount() ? null : (room.expiresAt ?? now + NO_PLAYERS_MS);
      }
      const aiPending = engine && !engine.game.gameOver && room.seats[engine.currentActorSeat()]?.isAI;
      room.aiAt = aiPending ? (room.aiAt ?? now + AI_DELAY_MS) : null;
      const nextAlarm = Math.min(room.expiresAt ?? Infinity, room.aiAt ?? Infinity);
      const snapshot = { ...room, game: engine?.game ?? null };
      const alarm = Number.isFinite(nextAlarm) ? this.ctx.storage.setAlarm(nextAlarm) : this.ctx.storage.deleteAlarm();
      await Promise.all([this.ctx.storage.put('room', snapshot), alarm]);
    } else {
      await Promise.all([this.ctx.storage.delete('room'), this.ctx.storage.deleteAlarm()]);
    }
    for (const [id, data] of messages) this.send(id, data);
  }

  async webSocketMessage(socket, raw) {
    const session = socket.deserializeAttachment();
    if (!session || typeof raw !== 'string' || raw.length > 4096) {
      socket.close(1008, 'Invalid message');
      return;
    }
    let message;
    try { message = JSON.parse(raw); } catch { return; }
    const { id } = session;
    const code = this.ctx.id.name;
    const send = message => this.send(id, JSON.stringify(message));
    const reject = message => send({ type: 'error', message });
    if (message?.type === 'ping') return send({ type: 'pong' });
    if (message?.type === 'hello') {
      session.name = typeof message.name === 'string' ? message.name.trim().slice(0, 16) : '';
      socket.serializeAttachment(session);
      return send({ type: 'hello_ack', sessionId: id });
    }
    if (!session.name) return reject('请输入昵称');
    let room = this.room;
    let seat = room?.findSeatBySession(id);
    if (message?.type === 'create_room') {
      if (!session.create || room) return reject('无法创建房间，请重试');
      room = this.room = new Room(code, id, session.name, message.mode, message.aiDifficulty);
      seat = room.seats[0];
      this.queue(id, { type: 'room_created', code });
    } else if (message?.type === 'join_room' || message?.type === 'reconnect') {
      if (!room || message.code !== code) return reject('房间不存在');
      if (message.type === 'reconnect') {
        if (typeof message.token !== 'string') return reject('重连凭证无效');
        const returning = room.seats.find(seat => !seat.isAI && seat.token === message.token);
        if (!returning || (seat && seat !== returning)) return reject('重连凭证无效');
        seat = returning;
        const oldId = seat.sessionId;
        room.reconnect(id, seat.name);
        if (oldId !== id) {
          const [oldSocket] = this.ctx.getWebSockets(oldId);
          if (oldSocket?.readyState === WebSocket.OPEN) oldSocket.close(4001, 'Session resumed');
        }
      } else {
        if (seat) return reject('你已在房间里');
        const result = room.join(id, session.name);
        if (!result.ok) return reject(result.err);
        seat = room.seats[result.seat];
      }
    } else {
      if (!seat?.online) return reject('请先创建或加入房间');
      const result = this.handleRoomMessage(room, seat, message);
      if (!result.ok) return reject(result.err);
      if (result.broadcast) this.broadcast();
      return this.saveAndSend();
    }
    seat.token ??= crypto.randomUUID();
    this.queue(id, { type: 'joined', code, seat: seat.seat, isHost: room.isHost(id), token: seat.token });
    if (room.game) this.gameStart(seat);
    this.broadcast();
    return this.saveAndSend();
  }

  handleRoomMessage(room, seat, message) {
    const id = seat.sessionId;
    switch (message.type) {
      case 'action':
      case 'abort_game':
        if (!room.game) return { ok: false, err: '游戏未开始' };
        if (message.type === 'action') room.game.applyAction(id, message.action || {});
        else room.game.abortGame(id, seat.name);
        return { ok: true };
      case 'leave_room':
        room.leave(id);
        this.queue(id, { type: 'kicked', reason: 'left' });
        if (!room.humanCount()) this.room = null;
        return { ok: true, broadcast: !!this.room };
    }
    if (!room.isHost(id)) return { ok: false, err: '仅房主可操作' };
    if (room.started) return { ok: false, err: '游戏已开始' };
    let result = { ok: true };
    switch (message.type) {
      case 'add_ai': result = room.addAI(); break;
      case 'remove_ai': result = room.removeAI(message.seat); break;
      case 'set_mode': room.mode = message.mode === 'tycoon' ? 'tycoon' : 'classic'; break;
      case 'set_ai_difficulty': room.aiDifficulty = normalizeAIDifficulty(message.aiDifficulty); break;
      case 'start_game':
        if (!room.canStart()) return { ok: false, err: '不满足开始条件' };
        room.started = true;
        room.game = this.gameEngine();
        for (const player of room.seats) if (!player.isAI && player.online) this.gameStart(player);
        break;
      default: return { ok: false, err: '未知消息类型' };
    }
    return { ...result, broadcast: true };
  }

  webSocketClose(socket) {
    const session = socket.deserializeAttachment();
    const seat = session && this.room?.findSeatBySession(session.id);
    if (!seat?.online) return;
    seat.online = false;
    this.broadcast();
    return this.saveAndSend();
  }

  webSocketError(socket) {
    return this.webSocketClose(socket);
  }

  async alarm() {
    const room = this.room;
    if (room?.expiresAt && room.expiresAt <= Date.now()) {
      this.room = null;
      await this.saveAndSend();
      for (const socket of this.ctx.getWebSockets()) socket.close(1000, 'Room expired');
      return;
    }
    const engine = room?.game;
    if (room?.aiAt && room.aiAt <= Date.now() && engine && !engine.game.gameOver &&
        room.seats[engine.currentActorSeat()]?.isAI) {
      room.aiAt = null;
      engine.doAIStep();
    }
    await this.saveAndSend();
  }
}
