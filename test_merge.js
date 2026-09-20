// 合并流程集成测试（适配新规则：创始人免费股/9档股价/hold保留原股/trade 2:1/sell）
global.window = global;
require('./js/engine.js');
var E = global.AcquireEngine;
require('./test_chains_legacy.js')(E); // 钉住旧连锁顺序：示例场景按 Grok=idx0/GPT=idx1 构造
var g = new E.Game(['P0', 'P1', 'P2']);
var log = console.log.bind(console);

// 清空开局放牌，构造纯净测试场景（保留 _init 发的手牌，避免 _endTurn 跳过空手玩家）
g.board = {};
g.chainSize = new Array(E.CHAIN_COUNT).fill(0);
g.chainFounded = new Array(E.CHAIN_COUNT).fill(false);
g.bankShares = new Array(E.CHAIN_COUNT).fill(E.SHARES_PER_CHAIN);
g.players.forEach(function (p) { p.shares = new Array(E.CHAIN_COUNT).fill(0); p.cash = E.START_CASH; });
g.currentPlayer = 0;

function setHand(p, tiles) { g.players[p].hand = tiles.slice(); }
function place(t) { return g.playTile(t); }

// --- 构造 Grok(2格, idx0) 与 GPT(2格, idx1)，放 A3 触发合并 ---
setHand(0, ['A1']); place('A1'); g.skipBuy();            // P0 孤立 A1
setHand(1, ['A4']); place('A4'); g.skipBuy();            // P1 孤立 A4
setHand(2, ['A2']); place('A2'); g.foundChain(0); g.skipBuy(); // P2 建 Grok(A1,A2) -> P2 获 1 股创始人股
setHand(0, ['A5']); place('A5'); g.foundChain(1); g.skipBuy(); // P0 建 GPT(A4,A5) -> P0 获 1 股创始人股
log('建连锁后 Grok=' + g.chainSize[0] + ' GPT=' + g.chainSize[1]);
log('P2(Grok创始人) 持 Grok=' + g.players[2].shares[0] + ' (应=1)');
log('P0(GPT创始人) 持 GPT=' + g.players[0].shares[1] + ' (应=1)');
log('Grok size2 股价=' + E.stockPrice(E.CHAINS[0].tier, 2) + ' (应=200, 低档)');

// P1 买 Grok 2股，P2 买 GPT 2股
setHand(1, ['I12']); place('I12');
g.buyStock([2, 0, 0, 0, 0, 0, 0]); // P1 买 Grok 2股，股价200，cost 400
log('P1 买Grok后 持仓:' + g.players[1].shares[0] + ' 现金:' + g.players[1].cash + ' (cost 400)');

setHand(2, ['B12']); place('B12');
g.buyStock([0, 2, 0, 0, 0, 0, 0]); // P2 买 GPT 2股，股价200，cost 400
log('P2 买GPT后 持仓 GPT:' + g.players[2].shares[1] + ' 现金:' + g.players[2].cash + ' (cost 400)');

// P0 放 A3 -> 连接 Grok(A2) 与 GPT(A4)，并列最大(都2格) -> 选吞并方
setHand(0, ['A3']);
place('A3');
log('放A3后 phase=' + g.phase + ' (应为 chooseAcquirer)');
g.chooseAcquirer(0); // 选 Grok 吞并 GPT
log('选Grok吞并后 phase=' + g.phase + ' (应为 resolveHolder)');

// GPT(size2,低档) 被吞并：奖金 = 股价200*10/200*5 = [2000, 1000]
// GPT 持有：P0=1(创始人), P2=2(买入) -> P2第一(2股), P0第二(1股)
// 处置顺序：从合并玩家P0顺时针 -> P0, P1(无GPT), P2 -> 实际 P0先, P2后
log('当前victim=' + g.pendingMerge.currentVictim + ' holder=P' + g.pendingMerge.currentHolder + ' (应=P0)');
log('P2 应获第一奖金 $2000, P0 应获第二奖金 $1000');

// P0 处置 1 股 GPT：全部售出
g.resolveHolder({ hold: 0, trade: 0, sell: 1 });
log('P0 售出1股GPT后 phase=' + g.phase + ' holder=P' + g.pendingMerge.currentHolder + ' (应=P2)');
log('P0 现金=' + g.players[0].cash + ' (6000+1000奖金+200售出=7200)');

// P2 处置 2 股 GPT：trade 2 (换1股Grok)
g.resolveHolder({ hold: 0, trade: 2, sell: 0 });
log('处置后 phase=' + g.phase + ' (应=buyStock)');
log('合并后 Grok规模=' + g.chainSize[0] + ' GPT规模=' + g.chainSize[1] + ' (Grok应=5, GPT应=0)');
log('P2 持仓 Grok=' + g.players[2].shares[0] + ' GPT(defunct)=' + g.players[2].shares[1] + ' (Grok应=2: 1创始人+1换股; GPT应=0)');
log('Grok库存=' + g.bankShares[0] + ' (25-1创始人-2P1买-1换股=21)');
log('GPT库存=' + g.bankShares[1] + ' (25-1创始人-2P2买+1P0售+2P2换股=25)');
log('P2 现金=' + g.players[2].cash + ' (6000-400买GPT+2000第一奖金=7600)');
log('--- 合并测试完成 ---');
