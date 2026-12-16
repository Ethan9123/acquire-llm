import assert from 'node:assert/strict';
import { once } from 'node:events';
import WebSocket from 'ws';
import Engine from '../js/engine.js';

const url = new URL(process.argv[2] || 'http://127.0.0.1:18780');
const sockets = [];

async function connect(name, code) {
  const endpoint = new URL('/ws', url);
  endpoint.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  if (code) endpoint.searchParams.set('room', code);
  const ws = new WebSocket(endpoint, { origin: url.origin, handshakeTimeout: 10000 });
  sockets.push(ws);
  const queue = [];
  ws.on('message', data => queue.push(JSON.parse(data)));
  await once(ws, 'open');
  function send(type, fields) { ws.send(JSON.stringify({ type, ...fields })); }
  async function expect(type, predicate = () => true) {
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
      const index = queue.findIndex(message => message.type === type && predicate(message));
      if (index >= 0) return queue.splice(0, index + 1).at(-1);
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error(name + ' did not receive ' + type + ' (last message: ' + queue.at(-1)?.type + ')');
  }
  send('hello', { name });
  await expect('hello_ack');
  return { send, expect, close: () => ws.close() };
}

try {
  const host = await connect('Smoke host');
  host.send('create_room', { aiDifficulty: 'hard' });
  const { code } = await host.expect('room_created');
  assert.match(code, /^[A-Z2-9]{4}$/);
  await host.expect('joined', message => message.isHost && !!message.token);
  const guest = await connect('Smoke guest', code);
  guest.send('join_room', { code });
  const { token } = await guest.expect('joined', message => message.seat === 1);
  assert.ok(token);
  host.send('add_ai');
  await host.expect('lobby_update', message => message.lobby.seats.length === 3);
  host.send('start_game');
  await Promise.all([host.expect('game_start'), guest.expect('game_start')]);
  const initial = await host.expect('state');
  assert.equal(initial.priv.hand.length, 6);
  assert.ok(initial.pub.players.every(player => !('hand' in player)));

  // Advance real player turns until the server-side AI has made a move.
  const clients = [host, guest];
  let state = initial;
  for (let steps = 0; steps < 8; steps++) {
    if (state.pub.currentPlayer === 2) break;
    const { currentPlayer, phase } = state.pub;
    const actor = clients[currentPlayer];
    const own = currentPlayer === 0 ? state : await actor.expect('state', message =>
      message.pub.log.join() === state.pub.log.join() && message.pub.phase === phase);
    const board = Object.assign(Object.create(Engine.Game.prototype), state.pub);
    const actions = {
      playTile: () => {
        const tile = own.priv.hand.find(tile => board.isPlayable(tile));
        return tile ? { type: 'playTile', tile } : { type: 'skipPlay' };
      },
      chooseFound: () => ({ type: 'foundChain', chain: state.pub.chainFounded.indexOf(false) }),
      buyStock: () => ({ type: 'skipBuy' })
    };
    if (phase === 'buyStock') {
      actor.send('action', { action: { type: 'buyStock', shares: [5, -5, 0, 0, 0, 0, 0] } });
      await actor.expect('error', message => message.message.includes('买入股数'));
    }
    actor.send('action', { action: actions[phase]() });
    state = await host.expect('state');
  }
  assert.equal(state.pub.currentPlayer, 2);
  const aiMoved = await host.expect('state', message =>
    Object.keys(message.pub.board).length > Object.keys(state.pub.board).length);
  const beforeDisconnect = await guest.expect('state', message =>
    message.pub.lastPlacedTile === aiMoved.pub.lastPlacedTile);

  guest.close();
  await host.expect('state', message => !message.pub.players[1].online);
  const stranger = await connect('Smoke guest', code);
  stranger.send('reconnect', { code, token: 'invalid' });
  await stranger.expect('error', message => message.message.includes('凭证'));
  stranger.close();
  const returning = await connect('Smoke guest', code);
  returning.send('reconnect', { code, token });
  await returning.expect('joined', message => message.seat === 1);
  await returning.expect('game_start');
  const resumed = await returning.expect('state');
  assert.ok(resumed.pub.players[1].online);
  assert.deepEqual(resumed.priv.hand, beforeDisconnect.priv.hand);
  // Consume the reconnect broadcast so the next offline state belongs to this disconnect.
  await host.expect('state', message => message.pub.players[1].online);
  returning.close();
  await host.expect('state', message => !message.pub.players[1].online);
  host.send('abort_game');
  const final = await host.expect('state', message => message.pub.gameOver);
  assert.equal(final.pub.ranking.length, 3);
  console.log('Verified room, two players, AI turn, stock validation, private hand, reconnect and settlement on ' + url.origin);
} finally {
  for (const socket of sockets) socket.terminate();
}
