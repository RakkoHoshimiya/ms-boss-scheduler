# GMSR BOSS 组队排班系统 · Cloudflare 版

这是原 Spring Boot（Java 25 + PostgreSQL + Redis）项目的 Cloudflare 拆分版，也是后续开发基线：

- **前端**：`frontend/`，React 18 + TypeScript + Vite，构建产物为纯静态文件
- **后端**：`functions/api/[[path]].ts`，Cloudflare Pages Functions
- **数据库**：Cloudflare D1（SQLite），迁移文件在 `migrations/`
- **会话**：D1 中的服务端会话 + refresh token（不再需要 Redis）
- **附件**：按 512 KiB 分块存入 D1，不依赖 R2
- **语音**：可选，LiveKit；未配置时前端显示「语音服务尚未开通」

> 基线数据库不包含任何群友、账号（管理员首次请求自动创建）、车次或攻略数据。
> `0004` 迁移保留原有 15 个 BOSS（原初世界 6 个、神秘河 9 个，含 7 连融合车）；
> `0003` 迁移新增两个周常 BOSS：贝罗娜（Bellona，Easy/Normal/Hard）与
> 瓦尔德里克斯（Baldrix / 人马，Normal/Hard），均最多 3 人。
> 新部署共 17 个 BOSS，不含任何玩家/车次数据。

## 目录结构

```
CF/
├── wrangler.toml                  Pages + D1 绑定（database_id 需替换）
├── wrangler.worker.example.toml   未来独立 Worker agent 的 OTLP 示例
├── package.json                   构建 / 迁移 / 部署脚本
├── migrations/
│   ├── 0001_schema.sql            表结构、索引、不变量触发器
│   ├── 0002_seed.sql              空迁移（保留编号，不导入任何种子数据）
│   ├── 0003_add_bellona_valderix.sql  预置原初世界两个周常 BOSS
│   ├── 0004_seed_boss_catalog.sql 保留原有 15 个 BOSS 目录
│   ├── 0005_remove_scheduled_status.sql  清除具体时间与「已取消」状态
│   └── 0006_rename_old_black_boss.sql 将「老黑能量车」更名为「黑魔法师」
├── functions/api/[[path]].ts      Pages Functions 入口
├── src/
│   ├── app.ts                     路由、鉴权、CORS、限流、缓存、错误映射
│   ├── auth.ts                    登录 / 刷新 / 账号管理 / PBKDF2 口令
│   ├── db.ts                      首次请求初始化管理员与群友账号
│   ├── models.ts                  查询与视图组装
│   ├── status-reset.ts            每周四 / 每月 1 号 08:00 状态重置（惰性补跑）
│   ├── crypto.ts                  PBKDF2 / SHA-256 / HS256 JWT
│   ├── util.ts                    难度、融合车、职业目录、时间工具
│   └── handlers/                  车次、BOSS、群友、便签、语音处理器
└── frontend/                      完整前端源码
```

## 界面风格

前端视觉参考 [Tommhy0/ba-frontend-style](https://github.com/Tommhy0/ba-frontend-style)（MIT）的配色、按钮、弹窗、卡片与导航规范，采用浅蓝背景、白色卡片、藏青 / 天蓝 / 亮黄配色和 BA 风格标题标志。业务结构、路由、数据和操作流程保持不变。

参考素材与许可保留在 `frontend/public/ba/` 与 `frontend/src/styles/ba/`。

BOSS 头像素材来自 [MS Upgrade Tracker](https://gms-upgrade-tracker.vercel.app/boss)。如需在本项目外再利用这些图像，请以素材源站的许可为准。

## 致谢

- 前端界面风格、配色规范、背景/装饰素材与标题标志生成器来自
  [Tommhy0/ba-frontend-style](https://github.com/Tommhy0/ba-frontend-style)（MIT）。
  感谢该项目提供的设计与素材。许可文件保留在 `frontend/public/ba/LICENSE.txt`
  与 `frontend/public/ba/brand/LICENSE.txt`。
- 业务逻辑、数据模型与排班功能仍由本项目维护。

## 部署到 Cloudflare

以下命令都在 `CF/` 目录执行。

### 1. 安装依赖并登录

```bash
npm install
npx wrangler login
# 或在 CI 中使用 CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID
```

Wrangler 版本要求 **4.172.0 或更高**。

### 2. 创建 D1 数据库

```bash
npx wrangler d1 create gmsr-scheduler
```

把输出里的 `database_id` 填进 `wrangler.toml`：

```toml
[[d1_databases]]
binding = "DB"
database_name = "gmsr-scheduler"
database_id = "这里填真实的 database_id"
```

### 3. 执行迁移

```bash
npm run db:migrate:remote
```

`0001_schema.sql` 建表；`0002_seed.sql` 是空迁移，不会写入任何演示/个人数据；
`0003_add_bellona_valderix.sql` 写入贝罗娜、瓦尔德里克斯两个周常 BOSS；
`0004_seed_boss_catalog.sql` 保留原有 15 个 BOSS 与两个分组，不含玩家/车次数据；
`0005_remove_scheduled_status.sql` 清除旧车次的具体时间，并把「已取消」统一改为「待打」；
`0006_rename_old_black_boss.sql` 把旧昵称「老黑能量车」统一为正式名称「黑魔法师」。

### 4. 创建 Pages 项目并设置密钥

```bash
npx wrangler pages project create gmsr-scheduler --production-branch main

npx wrangler pages secret put GMSR_ADMIN_PASSWORD --project-name gmsr-scheduler
npx wrangler pages secret put GMSR_PLAYER_PASSWORD --project-name gmsr-scheduler
```

可选环境变量（`wrangler.toml` 的 `[vars]` 或 Pages 控制台）：

| 变量 | 说明 |
| --- | --- |
| `GMSR_ADMIN_USER` | 初始管理员用户名，默认 `admin` |
| `GMSR_ADMIN_PASSWORD` | 初始管理员密码；**务必设置** |
| `GMSR_PLAYER_PASSWORD` | 群友账号初始密码 / 管理员重置后的密码，默认 `gmsr123456` |
| `GMSR_CORS` | 仅跨域调试时需要，逗号分隔来源 |
| `GMSR_LOGIN_MAX_ATTEMPTS` | 单账号失败锁定阈值，默认 8 |
| `GMSR_LOGIN_MAX_ATTEMPTS_PER_IP` | 单 IP 阈值，默认 30 |
| `GMSR_LOGIN_LOCK_MINUTES` | 锁定时长（分钟），默认 15 |
| `GMSR_VOICE_ENABLED` | `true` 时启用语音 |
| `GMSR_VOICE_API_KEY` / `GMSR_VOICE_API_SECRET` | LiveKit 密钥 |
| `GMSR_VOICE_WS_URL` | LiveKit WebSocket 地址，形如 `wss://域名`；不要带 `/rtc`，客户端会自动追加 |
| `GMSR_VOICE_HTTP_BASE` | LiveKit HTTP API 地址（用于在线人数），例如 `https://域名` |

> 启用 LiveKit Cloud 语音时：创建项目后复制 API Key / API Secret，并把它们设置为 Pages Secret：
> `wrangler pages secret put GMSR_VOICE_API_KEY --project-name gmsr-scheduler` 与
> `wrangler pages secret put GMSR_VOICE_API_SECRET --project-name gmsr-scheduler`。
> `GMSR_VOICE_WS_URL` 填 `wss://<项目域名>.livekit.cloud`（不要带 `/rtc`），
> `GMSR_VOICE_HTTP_BASE` 填 `https://<项目域名>.livekit.cloud`，`GMSR_VOICE_ENABLED=true`。
> 修改 Pages 环境变量或密钥后需要重新部署才会生效。

### 5. 构建并部署

```bash
npm run deploy
```

部署脚本会先构建前端，再用 `wrangler pages deploy` 发布 `frontend/dist`。

首次部署后访问 `https://<项目>.pages.dev`。管理员账号由第一次 API 请求自动创建；
数据库为空时不会自动创建任何群友或业务数据。

> 如果 `GMSR_ADMIN_PASSWORD` 没有设置，会回退到 `gmsr123456`。生产环境必须设置密钥，
> 并在首次登录后立即修改密码。

## 本地开发

```bash
npm install
npm --prefix frontend install
npm run build:web
npm run db:migrate:local
npm run dev
```

`npm run dev` 启动 `wrangler pages dev frontend/dist`，默认地址 `http://localhost:8788`。
如果本机 workerd 无法运行（例如某些受限沙箱报 `EPIPE` / 段错误），请换到普通
Linux/macOS 或 Windows 环境运行；API 逻辑本身不依赖 workerd 专有特性。

## 与原 Spring Boot 版的差异

1. **数据库**：PostgreSQL → D1/SQLite。结构与不变量触发器在 `0001_schema.sql`；
   基线不包含任何种子数据。
2. **会话**：SA-Token + Redis → D1 中的 `auth_session` / `refresh_token` 表。
   access token 2 小时、refresh token 7 天滑动；改密 / 重置 / 禁用 / 改权限会递增
   `session_version` 并吊销全部会话。
3. **口令**：BCrypt → WebCrypto PBKDF2-SHA256（100,000 次迭代）。
4. **状态重置**：原项目的常驻定时线程改为在读取车次 / 重置信息时惰性补跑；
   首次只记基准时间，不清数据。每周四 08:00（非按月 BOSS）与每月 1 号 08:00（按月 BOSS）。
5. **附件**：本地磁盘 → D1 `note_blob` 分块（512 KiB/块）。单附件 20 MB、每张便签 12 个附件。
   图片预览直接返回原图（不做服务端缩放）。
6. **语音**：LiveKit token 用 WebCrypto HS256 签发；在线人数查询需要配置
   `GMSR_VOICE_HTTP_BASE`，否则显示 0 人。
7. **`/api/stats/overview`**：原项目已移除该接口，前端也未使用；本版未实现。
8. **车次状态与时间**：车次不再记录或显示具体时间（时间沟通交给群聊）；
   完成状态只保留 `PLANNED`（待打）与 `DONE`（已完成），旧 `CANCELED` 数据由 `0005` 迁移归为 `PLANNED`。
9. **Agent Tracing**：项目中没有 Think / AIChatAgent / Pi / Flue / AI SDK / Agent 类等
   agent 入口，因此没有框架埋点，也不会记录任何 agent payload。Cloudflare Pages 的
   `wrangler.toml` **不支持 `[otlp]` 绑定**（部署校验会直接拒绝），所以 Pages 配置里
   没有该绑定；`wrangler.worker.example.toml` 保留了独立 Worker agent 的 `[otlp]`
   示例，以后真正接入 agent 时再按对应框架接 SDK 并把绑定加到该 Worker。

## 从旧 PostgreSQL 数据迁移（可选）

基线本身不带数据。如果要把旧 PostgreSQL 的现有数据搬到 D1：

1. 从 PostgreSQL 导出 `boss_group`、`boss`、`boss_run`、`player`、`character`、
   `run_member`、`guide_note`、`note_attachment` 等表为 CSV / SQL；
2. 用 `wrangler d1 execute gmsr-scheduler --remote --file=...` 导入；
3. 附件文件需要另行上传到 D1（可写脚本按 `storage_key` 生成 `note_attachment` +
   `note_blob` 行）。

旧版账号密码是 BCrypt 哈希，D1 版使用 PBKDF2，不能直接搬运 `password_hash`；
迁移后需要重置账号密码，并让群友重新设置密码。

## 防恶意访问 / 控制流量

- Cloudflare Pages 自带 CDN 与平台级 DDoS 防护。
- 静态资源：`_headers` 给 `/assets/*` 设置一年 immutable 缓存、`/boss-icons/*` 设置 7 天缓存；
  `robots.txt` 禁止搜索引擎抓取。
- 公开只读接口（`/api/runs`、`/api/bosses`、`/api/boss-groups`、`/api/status-reset` 等）
  对匿名请求做 30 秒边缘缓存；带 `gmsr-token` 的登录请求绕过缓存。
- 其它 API 默认 `Cache-Control: no-store`。
- 应用层按来源 IP 限流：登录 20 次/分钟、附件上传 30 次/分钟、写操作 120 次/分钟、
  其它 API 600 次/分钟；超出返回 `429 RATE_LIMITED` + `Retry-After`。
- 登录失败锁定持久化在 D1：单账号 8 次 / 单 IP 30 次 / 15 分钟（默认值）。

> 应用层限流是每个 isolate 的内存计数，不能替代边缘 WAF。要配置真正的
> WAF Rate Limiting、Bot Fight Mode、Cache Rules，需要把 Pages 项目绑定到
> Cloudflare 账号下的自定义域名 zone：
>
> 1. 把域名接入 Cloudflare；
> 2. Pages 项目 → Custom domains → 添加自定义域名；
> 3. Security → WAF → Rate limiting rules：`/api/auth/login` 每 IP 10 次/分钟、
>    `/api/*` 每 IP 120 次/分钟、附件上传每 IP 20 次/分钟；
> 4. Security → Bots → 开启 Bot Fight Mode；
> 5. Caching → Cache Rules：`/assets/*`、`/boss-icons/*` 长缓存，`/api/*` Bypass。

## 安全提示

- 不要把 `.dev.vars`、API Token、R2/S3 密钥或管理员密码提交到仓库。
- 生产环境设置强 `GMSR_ADMIN_PASSWORD` 和 `GMSR_PLAYER_PASSWORD`。
- 在 Cloudflare Dashboard 为 Pages 项目绑定自定义域名并开启 HTTPS。
- 仓库基线不包含任何个人数据、生产 D1 ID 或线上地址；部署时请使用自己的配置。
