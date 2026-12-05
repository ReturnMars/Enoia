# 上游源码溯源与 Step 1A 整合

| 上游 | 仓库 | 固定提交 | 许可 |
| --- | --- | --- | --- |
| Kaneo | `https://github.com/usekaneo/kaneo.git` | `654267a92fd7559ee57e17b6fce80415f7323bb1`（2026-12-01） | MIT，原件 `apps/api/LICENSE` |
| Codeg | `https://github.com/spacering-net/codeg.git` | `8afe994b55c801db72c8d33a6bf6b510cd3952c6`（2026-12-05） | Apache-2.0，原件 `apps/runtime-core/LICENSE` |

从固定提交导入所列路径，不复制上游工作区或 Git 元数据。完整许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## Kaneo

- 导入 `apps/api`、`apps/web`，含 Drizzle 迁移、Web 公共资源和各自构建配置；导入 `i18n`、`plugins/gantt`、有效的依赖补丁、根 `vite.config.ts`，以及测试配置引用的 `tests/api`、`tests/api-integration`、`tests/storage-integration`。
- `@kaneo/api` 直接依赖 `email`、`gantt`、`importers`、`mcp`、`permissions`、`plugin-loader`、`plugin-sdk`；Web 依赖 `plugin-sdk`、`editor`、`libs`、`permissions`。`libs` 再引用 API 类型，`plugin-loader` 和 Gantt 引用 `plugin-sdk`，共享 TS 配置在 `packages/typescript-config`。导入这些工作区包，不导入 `packages/cli`、`packages/config`、`packages/planka-import`、`apps/docs`、`apps/site`、`apps/mobile`、E2E 工具、示例、营销和发布素材、Helm、Coolify、上游根 `skills/`。
- 根 `package.json` 保留 `name: kaneo` 和 `version: 2.50.0`，供 `plugin-loader` 查找安装版本及 Web 注入版本；以 Orbyt 脚本替换发布与 Git hook 脚本。工作区缩小至实际目录，沿用上游 catalog、覆盖项及构建脚本授权；按导入范围重解 `pnpm-lock.yaml`。保留 `better-auth` 和 `deepmerge` 补丁；`zod@3.25.76` 在保留闭包中无消费者，移除其补丁和配置。根 `vite.config.ts` 仅删移动端的测试项目引用。
- Web 的 `@babel/core` 从 8 改为 7.29 兼容区间，匹配 `@rolldown/plugin-babel` 等依赖在现有覆盖规则下的 peer 要求。未复制 API 测试环境示例、Web 的 `.env.development` / `.env.production`；本地浏览器使用上游默认 `http://localhost:1337`／`http://localhost:5173`。未导入独立 API/Web Dockerfile：其安装或打包步骤依赖上游布局，不是本阶段的交付入口。原生 CRUD、权限和 MCP 实现未改。根忽略规则仅对 Drizzle 迁移、API 存储模块及单测作定点放行，不开放本地实例存储。

## Codeg

- `src-tauri` 中的 Rust 库、无头二进制、适用测试、`resources` 模型快照、`genui` 模板、`experts`、`science` 导入 `apps/runtime-core`，保留 `experts/NOTICE.md`、`science/NOTICE.md`。保留 `browser-agent` 源码、内嵌 bundle 与 Playwright 许可；剔除依赖被移除桌面注入脚本的手工 Chrome 探针。仅转放 `src/browser-injected/eval-render.js` 到 `resources/browser/`，供 `src/browser/eval.rs` 内嵌；它不是 Next.js 页面。
- 不导入 Next.js 路由、公共资源及配置，不导入 `tauri*.conf.json`、capabilities、图标、平台打包文件、桌面发布脚本、`src/main.rs`、菜单、偏好、重启、窗口、桌面 updater 命令。移除桌面浏览器内嵌 webview/shim、窗口附属命令、computer overlay/热键模块与桌面 SpaceRing 账户模块。`lib.rs` 移除 `tauri_app`，`browser/mod.rs`、`commands/mod.rs`、`computer/mod.rs`、`srn/mod.rs` 移除相应声明；共享文件保留原有的桌面条件分支，但没有可启用的 Cargo feature。
- `Cargo.toml` 禁止自动识别二进制，默认启用 `codeg-server`、`codeg-mcp` 和 `codeg-cli`。不声明 Tauri、Wry 或桌面插件依赖，原有条件名只供 Cargo lint 识别。独立 `codeg-computer-helper` 为可选本机辅助程序，不纳入默认构建；`build.rs` 只保留该辅助程序的源码指纹，移除 Tauri 构建与 sidecar 占位逻辑。`Cargo.lock` 随依赖裁剪重算。Codeg 的服务端自更新与桌面 updater 是两回事：前者源码保留，Orbyt 不应把上游更新直接用于受管节点。
- 不复制 `desktop_bundle_bins`、`macos_icon_geometry`、`office_watch_quit` 测试；移除 `browser/mod.rs`、`computer/local.rs` 的打包文件断言，`update/install.rs`、`update/verify.rs` 的上游发布工作流断言，以及 `acp/registry.rs`、`commands/create_directory.rs`、`cli_run/shim.rs` 对未导入的 Next.js 设置页面、翻译字典和发行安装器的跨目录断言。这些检查对应不再交付的资产；未放宽保留的无头测试。源码示例、测试和快照中的上游用户目录统一替换为虚构路径，同步更新输入和期望值；`acp/` 内没有修改 wire 格式、握手、会话管理或进程实现。

## 本地验证入口

- Node `^24.15.0 || >=26.0.0` 与 pnpm `12.18.0`：`pnpm install --frozen-lockfile`，再执行 `pnpm typecheck:ts`、`pnpm build:ts`、`pnpm test:ts`。测试不要求 Docker、PostgreSQL 或 Cargo；带数据库和对象存储的集成测试不在这条路径内。
- 本地依赖：用 `.env.example` 创建忽略的 `.env`，填入独立随机数据库密码和 `AUTH_SECRET`（后者至少 32 字符），更新同一密码对应的 `DATABASE_URL` 后执行 `pnpm dev:deps`。仅启动 `orbyt-dev-postgres`，映射 `127.0.0.1:15432`，不占用本机评估环境端口。
- Rust 独立执行 `pnpm runtime:check`、`pnpm runtime:build`、`pnpm runtime:test`。Rust 构建不依赖 pnpm 安装，也不生成或读取 Next.js 站点。

## Step 1B：Codeg 无头调用与探针边界

**入口与鉴权。** `apps/runtime-core/src/bin/codeg_server.rs` 直接启动 Tokio/Axum，使用 `CODEG_DATA_DIR` 下的 SQLite，缺少静态页面不阻塞 API。原生默认监听所有 IPv4 接口的 `3080`；Orbyt 探针须显式设 `CODEG_HOST=127.0.0.1`、独立端口、隔离数据目录并注入随机 `CODEG_TOKEN`。先设 `CODEG_BRIDGE_PORTS=off`，避免浏览器桥额外监听。如果未设置 token，Codeg 会复用或生成持久化 token；无论 token 从何而来，上游启动都会把它写到 stderr，不应将原始 stderr 转发给控制面。`POST /api/health` 和 CLI API 使用 `Authorization: Bearer <token>`；`/ws/events` 可使用 `codeg-token.<base64url>` 子协议。可选 `CODEG_AUTH=proxy-jwt` 与自动开设的 CLI loopback 监听凭据不是 Orbyt 节点鉴权，不应暴露或混用。保持 `codeg-mcp` 与 server 同目录供 ACP 会话寻找。

**按 Run 调用首选 CLI HTTP 路由。** `cli_run/http.rs` 下的接口均为 `POST /api/cli_run_*`。`reserve` 返回 Codeg 生成的 `runId` 和到期毫秒数（当前 10 分钟）；将它与 Orbyt 的 `(runId, fence)` 一起持久化，再向 `start` 提交该 ID、已隔离的绝对 `workspace`、Agent 或 Assistant、prompt 与权限策略。`get` 按完整 ID 查询状态和结果，`events` 用游标长轮询，`find` 按 ID 前缀查找；`cancel` 接收完整 ID 和 `reason`（`user`、`timeout`、`interrupt`），终态需再查。用 Orbyt 建立的独立 Worktree 作为 `workspace`，不要再向 Codeg 传 `worktree` 参数来套建分支。

**底层会话接口。** `POST /api/acp_connect`（`agentType`、`workingDir`，可带 `sessionId` 或 `conversationId`）返回 `connectionId`，随后 `acp_prompt` 启动一轮；`acp_list_connections`、`acp_get_session_snapshot`（`connectionId`）和 `acp_get_session_snapshot_by_conversation`（`conversationId`）可查询；`acp_cancel` 取消当前轮，`acp_disconnect` 关闭连接。它们不接受 Orbyt `runId`，不能替代 Run 映射或进程退出证据。

**恢复和停止是上线门禁。** `cli_run/service.rs` 的 Run 注册表只在 Codeg 进程内；相同 Codeg ID 的 `start` 在注册表存续期间复用结果，不保证跨进程重启幂等。取消可以对未知 ID 返回成功，且服务可能先写 Run 终态，再调用 ACP cancel/disconnect；两次调用的错误都不作为 CLI 取消响应返回。无前端的回环实测中，`health` 无 token 返回 `401`、有 token 返回 `200`，`reserve` → `get` → `cancel` 均返回 `200`，取消预留后再次 `get` 返回 `404`；这未启动真实 Agent。下一步必须在 macOS 和 Linux 分别测量 Agent 及孙进程是否退出，覆盖超时、断连、daemon 在 `start` 前后崩溃和 Codeg 重启；`404`、`cancel` 成功或逻辑终态均不能直接释放任务锁。查不清先保留锁并标为 `reconcile_required`，不要自动再次启动。
