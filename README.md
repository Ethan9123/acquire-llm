# 并购 Acquire 网页游戏

百分百还原 Avalon Hill 经典桌游《并购》（Acquire）的网页版，支持单机 vs AI 与局域网多人在线联机。

## 🎮 在线试玩

**<https://acquire.try-board-game.uk/>** — 浏览器打开即玩，支持单机和在线联机。

## 玩法

- **开局**：单机选择模式、3–6 人及 AI 难度，点击「开始对局」。联机点击「在线联机」创建或加入 2–6 人房间。
- **手机操作**：点击「股票」「玩家」「记录」查看对局信息，再点一次返回棋盘。
- **AI 难度**：单机开局与联机房间均可选择 简单 / 普通 / 困难，仅影响 AI 决策，不改变规则
- **每回合**：
  1. 点击手牌或棋盘高亮格预览落子结果，确认后放置。再次点击所选手牌或按 Esc 可取消。
  2. 最多购买 3 股股票，面板实时显示总价和购买后的余额。
  3. 自动从牌堆补 1 张牌
- **放牌结果**：孤立 / 扩张连锁 / 建新连锁 / 触发合并
- **合并**：较大连锁吞并较小连锁，被吞并连锁股东获奖金，并选择保留原股/换股(2:1)/售出
- **安全链**：连锁达 11 格后不可被吞并
- **终局**：某连锁达 41 格，或所有连锁均安全时玩家可宣布结束；按总资产排名

## 规则还原要点

- 棋盘 9 列(A–I) × 12 行 = 108 格
- 7 家大模型厂商连锁（GPT/Claude/Meta/智谱/Grok/Kimi/千问），每家 25 股，连锁格子上显示排行榜同款 logo
- 连锁顺序与档位每日按 [aihot.news 大模型排行榜](https://aihot.news/leaderboard) 更新：榜一在前，名次 1-2 为高档、3-5 为中档、6-7 为低档
- 9 档股价表（按连锁规模 + 高/中/低三档连锁），奖金 = 第一大股东 股价×10、第二大股东 股价×5
- 建连锁者获 1 股创始人免费股（库存为空时不发）
- 唯一股东拿第一+第二全额奖金；并列第一/第二按 $100 取整平分
- 安全链(≥11)不可被吞并；两安全连锁相邻的牌不可打
- 换股 2:1 受吞并方库存限制；处置基于被吞并瞬间的股价
- 起始现金 $6000，起手 6 张牌

## 排行榜

- **分榜排名**：按「单机/联机 × 对战人数」分成 9 个榜（单机 3/4/5/6 人，联机 2/3/4/5/6 人），每榜保留前 20 名
- **只收真人成绩**：AI 玩家的成绩不再进入排行榜
- **联机成绩服务端权威记录**：对局结束时由服务端按真实结算结果自动写入，客户端无法自报或篡改分数
- **单机成绩**：达到入榜线后可自愿填写昵称提交；服务端按 IP 限频（每小时 20 次）并做分数合理性校验
- **数据存储**：`server/leaderboard.json` 文件持久化，进程重启不丢失；旧版单榜数据首次启动时自动迁移并剔除 AI 条目

## 如何运行

### 本地联机（无需 MySQL）

在 PowerShell 中运行：

```powershell
npm ci
$env:SKIP_STATS = '1'
$env:SKIP_MODEL_REFRESH = '1'
npm start
```

打开 [http://localhost:8080/](http://localhost:8080/)，选择「在线联机」创建房间。

### Cloudflare 部署

[![main 分支部署状态](https://github.com/Ethan9123/acquire-llm/actions/workflows/deploy.yml/badge.svg?branch=main&event=push)](https://github.com/Ethan9123/acquire-llm/actions/workflows/deploy.yml?query=branch%3Amain+event%3Apush)

推送到 `Ethan9123/acquire-llm` 的 `main` 分支后，[GitHub Actions](https://github.com/Ethan9123/acquire-llm/actions/workflows/deploy.yml) 自动测试和打包。通过后发布最新提交，核对正式站首页版本并测试联机房间。也可在 Actions 中选择 `main` 手动运行。若发布后的检查失败，请查看日志，流程不会自动回滚。

部署凭据存放在 GitHub 的 `production` 环境中，仅允许 `main` 分支使用。`CLOUDFLARE_ACCOUNT_ID` 为账户 ID。轮换 `CLOUDFLARE_API_TOKEN` 时，在 Cloudflare 的 `acquire-llm` → Settings → Builds → API token for external CI/CD 中创建仅限该 Worker 的 Individual Workers Editor 令牌。更新环境密钥后可在最新一次运行中重试失败的部署任务。

自动部署只发布 Worker 版本和静态资源，保留现有域名和路由。修改域名、路由或新增 Durable Object 迁移时，需另行部署这些变更。

正式站点为 [acquire.try-board-game.uk](https://acquire.try-board-game.uk/)。Worker 提供网页和 WebSocket，每个房间的状态由单独的 Durable Object 保存。玩家使用原浏览器中的重连凭证恢复座位。

```powershell
npm ci
npx wrangler dev --port 18780
# 另开终端验证本地或正式联机流程
node cloudflare/smoke.mjs
node cloudflare/smoke.mjs https://acquire.try-board-game.uk/
# 发布到 wrangler.toml 中配置的域名
npx wrangler deploy
```

Cloudflare 版使用发布时打包的厂商顺序。全服排行榜和 MySQL 管理后台属于 Node.js 版。

### 单机模式（vs AI）

直接双击 `index.html` 在浏览器打开即可（纯前端，零依赖，无需服务器）。

### 联机模式（多人在线）

需要 Node.js 环境，启动联机服务后局域网内多人通过浏览器加入同一房间：

```bash
npm install          # 安装 ws 依赖
npm start            # 启动联机服务（默认端口 8080）
```

启动后控制台会输出本机和局域网访问地址：
```
并购 Acquire 联机服务已启动:
  本机:   http://localhost:8080/
  后台:   已关闭（设置 ADMIN_PASSWORD 后启用）
  局域网: http://192.168.x.x:8080/
```

- 房主打开页面 → 选择「在线联机」→ 输入昵称 → 「创建房间」→ 获得房间号
- 其他玩家输入同一房间号加入 → 房主可加 AI 占座并调整 AI 难度 → 房主点「开始游戏」
- 断线后可用原昵称 + 房间号重连，自动恢复座位与手牌
- 有人掉线时，其余玩家会看到「某某已掉线，正在等待重连」；对局被卡住时房主可「强制结束本局」按当前局面结算

> 端口可通过环境变量 `PORT` 覆盖：`PORT=9090 npm start`  
> 后台默认关闭；仅在显式设置 `ADMIN_PASSWORD` 后启用：`ADMIN_PASSWORD=change-me npm start`

## 环境变量

联机服务本身只需 Node.js 即可运行；下表里的 `DB_*` 只影响 `/admin` 后台的**对局统计**与**全服玩家榜**功能（排行榜本体使用 JSON 文件存储，不依赖数据库）。没有可用数据库时，设置 `SKIP_STATS=1` 即可跳过初始化，游戏与排行榜照常运行。

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8080` | 联机服务监听端口 |
| `ADMIN_PASSWORD` | 未设置 | 后台管理密码；未设置时 `/admin` 不可用 |
| `SKIP_STATS` | 未设置 | 设为 `1` 时跳过 MySQL 初始化，统计功能降级为内存，游戏与排行榜不受影响 |
| `SKIP_MODEL_REFRESH` | 未设置 | 设为 `1` 时关闭厂商顺序每日自动刷新（离线运行/自动化测试用） |
| `LEADERBOARD_FILE` | `server/leaderboard.json` | 排行榜数据文件路径覆盖（测试用） |
| `WS_PING_INTERVAL_MS` | `15000` | 心跳巡检间隔；无 pong 响应的半开连接会在下一轮被判掉线 |
| `ROOM_EMPTY_LINGER_MS` | `1800000` | 全员掉线的房间保留时长，超时后回收 |
| `ROOM_OVER_LINGER_MS` | `600000` | 已结束对局的房间保留时长，超时后回收 |
| `DB_HOST` | `127.0.0.1` | MySQL 主机（可选，仅统计/排行榜功能需要） |
| `DB_PORT` | `3306` | MySQL 端口 |
| `DB_USER` | `acquire` | MySQL 用户名 |
| `DB_PASSWORD` | 未设置 | MySQL 密码；**必须显式配置**，出于安全考虑代码里不再内置默认值 |
| `DB_NAME` | `acquire` | MySQL 库名 |

## 项目结构

```
index.html              入口页面
css/style.css           首页、棋盘与弹窗的响应式布局
css/skyline.svg         首页城市插画
js/engine.js            核心引擎（数据模型 + 规则逻辑，纯逻辑无 DOM）
js/ai.js                AI 对手决策（评分策略）
js/adapter.js           双模式适配器（LocalAdapter 单机 / OnlineAdapter 联机）
js/net.js               客户端 WebSocket 封装（自动重连）
js/lobby.js             大厅/房间 UI（创建/加入房间、座位管理）
js/ui.js                UI 渲染与交互
js/model-order.js       排行榜厂商顺序（scripts/update-model-order.js 每日生成，勿手改）
scripts/update-model-order.js  抓取排行榜、下载 logo、生成 js/model-order.js
server/server.js        联机服务入口（http 静态托管 + ws WebSocket）
server/rooms.js         房间管理（创建/加入/离开/重连）
server/netengine.js     联机引擎封装（权威 Game + 操作校验 + 状态广播 + AI 驱动）
server/protocol.js      消息协议常量
server/leaderboard.js   分榜排行榜（单机/联机 × 人数，文件持久化）
logos/                  排行榜页面同款厂商 logo（svg，离线可用）
docs/superpowers/specs/ 设计文档
test_*.js               Node + jsdom 自动化测试
```

## 测试

```bash
npm install              # 安装 ws + jsdom 依赖
npm test                 # 单机回归（engine + merge + comprehensive + 排行榜单测）
node test_model_order.js # 排行榜顺序/档位/抓取解析测试
npm run update-model-order  # 手动刷新厂商顺序与 logo（服务端启动后也会每日自动检查）
node test_ui.js          # UI 端到端测试（jsdom 模拟整局）
node test_modal.js       # 弹窗交互测试
node test_confirm.js     # 放置确认交互测试
node test_ai_difficulty.js  # AI 难度基准（简单/普通/困难同局对战，验证强弱梯度）
npm run test:online      # 联机协议测试（房间/广播/校验/重连/信息隔离）
npm run test:leaderboard # 分榜排行榜：单元测试 + API 集成测试（真实服务端，免数据库）
npm run test:reconnect   # 断线重连端到端测试（真实服务端 + ws 客户端）
npm run test:reconnect-fixes  # 掉线重连回归：广播/心跳回收/房主强制结束/客户端记录保留
```

## 技术特点

- **零依赖前端**：原生 HTML/CSS/JS，普通 `<script>` 加载，file:// 直接可玩
- **引擎与 UI 分离**：`engine.js` 纯逻辑可独立测试，`ui.js` 仅负责渲染与转发操作
- **AI 全阶段决策**：选牌/建连锁/选吞并方/处置股票/买股，基于评分策略；三档难度分别控制模拟推演、前瞻深度与随机失误
- **双模式适配器**：`LocalAdapter`（单机）与 `OnlineAdapter`（联机）实现同一接口，UI 无需区分模式
- **服务端权威**：联机模式 `Game` 实例只存在于服务端，客户端只持有推送的视图状态，防作弊
- **信息隔离**：服务端为每个玩家生成 `publicView`（棋盘/连锁/现金/持股）+ `privateView`（仅自己手牌）
- **断线重连**：按昵称 + 房间号重入座，自动恢复手牌与游戏状态；心跳巡检识别半开连接，暂时冲突不会丢失房间入口

## 开源说明

- 仓库发布时建议只提交源码与必要素材，不提交 `node_modules/`、`.trae/`、本地 `.env` 等环境文件
- 项目已附带 `.gitignore` 与 `LICENSE`（ISC），可以直接初始化 Git 仓库并发布到 GitHub

## 免责声明

本游戏为**非商业、粉丝向**的学习与娱乐项目：

- 游戏中出现的大模型品牌名称（GPT、Claude、Meta、智谱、Grok、Kimi、千问等）均为各自权利人的商标，本项目与 OpenAI、Anthropic、Meta、智谱 AI、xAI、月之暗面、阿里巴巴等公司**不存在任何隶属、授权、赞助或背书关系**。
- `logos/` 目录中的连锁标识图片抓取自 [aihot.news 排行榜](https://aihot.news/leaderboard) 页面，图形版权另行人所有，仅供本地学习与娱乐展示使用，请勿用于商业用途或二次分发。
- AI 玩家使用的投资机构名称（伯克希尔、黑石、高盛、摩根大通、桥水）仅为虚构游戏元素，与相关真实机构无关。
- 本项目为经典合并主题桌游的非官方粉丝作品，与相关商标权人无关联。
