(function (global) {
  'use strict';
  const node = typeof module !== 'undefined' && module.exports;
  const model = node ? require('./ai-model.js') : global.AcquireAIModel;
  const E = node ? require('./engine.js') : global.AcquireEngine;
  const moveTypes = ['merge', 'grow', 'found', 'lonely'];

  function moveType(game, result) {
    return result.type === 'found' && !game.hasOpenChain() ? 'lonely' : result.type;
  }

  function stateVector(game, playerIndex, assets) {
    const player = game.players[playerIndex];
    const rivals = game.players.filter(other => other.index !== playerIndex)
      .sort((a, b) => assets[b.index] - assets[a.index]);
    return [
      player.cash, ...rivals.map(rival => rival.cash), assets[playerIndex], ...rivals.map(rival => assets[rival.index]),
      game.tiles.length, Object.keys(game.board).length, Number(game.canDeclareEnd()),
      ...game.chainFounded.map(Number), ...game.chainSize, ...game.bankShares, ...player.shares,
      ...rivals.flatMap(rival => rival.shares),
      ...E.CHAINS.map((_, chain) => player.hand.filter(tile => {
        const move = game.analyzeTile(tile);
        return move.growChain === chain || move.mergeChains?.includes(chain);
      }).length)
    ];
  }

  function describe(game, candidate, beforeAssets, beforeFeatures, policy) {
    const { tile, result, type } = candidate;
    const me = game.currentPlayer;
    const preview = policy._cloneGame(game);
    preview.playTile(tile);
    while (preview.phase !== 'buyStock') {
      const decision = policy.decide(preview);
      if (decision.action === 'foundChain') preview.foundChain(decision.chain);
      else if (decision.action === 'chooseAcquirer') preview.chooseAcquirer(decision.chain);
      else if (decision.action === 'resolveHolder') preview.resolveHolder(decision);
      else throw new Error('Unexpected phase while evaluating a tile: ' + preview.phase);
    }
    const afterAssets = policy._finalCashAtEnd(preview, null);
    const cashDiffs = preview.players.map((player, i) => player.cash - game.players[i].cash);
    const otherMaxCashGain = Math.max(...cashDiffs.filter((_, i) => i !== me));
    const victims = result.mergeChains?.filter(chain => !preview.chainFounded[chain]) || [];
    const chain = preview.board[tile]?.chain ?? -1;
    const beforeSize = game.chainSize[chain] || 0;
    const size = preview.chainSize[chain] || 0;
    const ownShares = game.players[me].shares[chain] || 0;
    const rivalShares = Math.max(...game.players.filter(player => player.index !== me)
      .map(player => player.shares[chain] || 0));
    const followUp = chain < 0 ? 0 : preview.players[me].hand.filter(t => preview.analyzeTile(t).growChain === chain).length;
    const priceJump = chain < 0 ? 0 : E.stockPrice(E.CHAINS[chain].tier, size) - E.stockPrice(E.CHAINS[chain].tier, beforeSize);
    const afterMargin = policy._settlementMargin(afterAssets, me);
    const marginGain = afterMargin - policy._settlementMargin(beforeAssets, me);
    const victimShares = victims.reduce((sum, victim) => sum + game.players[me].shares[victim], 0);
    const canEnd = preview.canDeclareEnd();
    return {
      preview,
      features: [
        ...moveTypes.map(move => Number(move === type)), ...beforeFeatures, ...stateVector(preview, me, afterAssets),
        cashDiffs[me], otherMaxCashGain, marginGain, beforeSize, size, ownShares, rivalShares, followUp,
        priceJump, victimShares, Number(canEnd && afterMargin > 0)
      ]
    };
  }

  function evaluate(features) {
    let vector = features.map((value, i) => Math.max(-8, Math.min(8, (value - model.mean[i]) / model.spread[i])));
    for (const [index, layer] of model.layers.entries()) {
      vector = layer.weight.map((weights, unit) => {
        let sum = layer.bias[unit];
        for (let j = 0; j < weights.length; j++) sum += weights[j] * vector[j];
        return index === model.layers.length - 1 ? sum : sum / (1 + Math.exp(-sum));
      });
    }
    return vector[0];
  }

  function chooseTile(game, policy) {
    if (!model || game.playerCount !== 3 || game.mode !== 'classic') return null;
    const me = game.currentPlayer;
    const candidates = game.players[me].hand.filter(tile => game.isPlayable(tile)).map(tile => {
      const result = game.analyzeTile(tile);
      return { tile, result, type: moveType(game, result) };
    });
    if (new Set(candidates.map(candidate => candidate.type)).size < 2) return null;
    const beforeAssets = policy._finalCashAtEnd(game, null);
    const beforeFeatures = stateVector(game, me, beforeAssets);
    let bestTile = null;
    let bestValue = -Infinity;
    for (const candidate of candidates) {
      const { preview, features } = describe(game, candidate, beforeAssets, beforeFeatures, policy);
      // Merger dispositions depend on rival choices. Only override the model for a deterministic win.
      if (candidate.type !== 'merge' && preview.canDeclareEnd()) {
        const buys = policy._bestBuysForEndgame(preview, preview.players[me]);
        if (policy._settlementMargin(policy._finalCashAtEnd(preview, buys), me) > 0) return candidate.tile;
      }
      const value = evaluate(features);
      if (value > bestValue) {
        bestTile = candidate.tile;
        bestValue = value;
      }
    }
    return bestTile;
  }

  const api = { chooseTile };
  if (node) module.exports = api;
  else global.AcquireNeuralAI = api;
})(typeof window !== 'undefined' ? window : globalThis);
