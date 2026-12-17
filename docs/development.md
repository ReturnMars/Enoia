---
verified: 2026-12-17
---

# 开发与运行环境说明

本文档记录**团队通用最低工具链要求**、**主开发机实测规格**以及**当前已落地的验证环境现状（已确认事实）**。真实中转主机 IP、隧道隐蔽路径、凭据与私钥均保存在被 `.gitignore` 忽略的本地配置中，严禁写入本文档。

---

## 一、开发工具链要求与主开发机实测

### 团队通用最低环境要求（Phase 1 Monorepo 建库后适用）
| 组件 | 最低要求 | 适用角色 |
| --- | --- | --- |
| **Node.js / pnpm** | Node.js `^24.15.0 \|\| >= 26.0.0`、`pnpm 12.18.0`（`packageManager` 管理） | 全部开发者（控制面 `apps/api`、`apps/web` 与 `packages/*`） |
| **Docker** | Docker + Docker Compose v2 | 运行本地 PostgreSQL 与验证容器 |
| **Python** | Python `>= 3.10`（标准库） | 运行 `docs/_tools/check_docs.py` |
| **Rust / Cargo** | Rust `>= 1.85`（2021 edition） | 仅需本地编译 `apps/runtime-core`（Codeg 无头内核）的开发者；纯控制面 TS 开发与 CI 不强制要求 |

### 主开发机当前实测环境（2026-12-05 核验）
- **主机**：MacBook Pro（Apple Silicon 15 核 · 48 GB RAM · 511 GB 可用 SSD）
- **工具链实测**：Docker Desktop `29.9.3`（Compose `v5.7.1`，VM 内存已调至 `16 GiB`）、`Node v26.14.0`、`pnpm 12.18.0`、`cargo 1.96.0`、`Python 3.14.6`、`codex-cli 0.173.0`（`~/.local/bin/codex`）、`claude`（`~/.local/bin/claude`）、`frpc 0.72.0`（由本机 LaunchAgent 托管）。
- **Git 状态（2026-12-11 核验）**：主分支为 `main`，远端 `origin` 为 `https://github.com/ReturnMars/Enoia.git`，本地项目目录约定为 `Enoia`。`check_docs.py` 运行在 `git` 追踪模式。[ADR 0021](decisions/0021-英文名与全仓工程代号统一更名为Enoia并取代0020及0019英文名条款.md)

---

## 二、当前验证环境（已部署并实测）

两套独立评估环境通过本机 `frpc` 与中转主机提供 HTTPS 访问。下表保留历次测试结果。2026-12-17 核对本机 Docker 时，Kaneo 容器在运行，NocoBase Studio 容器已停止，后者的宿主端口绑定为 `15000`。公网连通性未在本次复测。

| 实例 | 角色定位 | 公网 HTTPS 入口 | 本机回环端口 | 目录与编排 | 历次核验结果 |
| --- | --- | --- | --- | --- | --- |
| **Kaneo（MIT）** | **已确认控制面底座（验证实例）** | `https://kaneo.sneezio.com` <br>（MCP：`https://kaneo.sneezio.com/api/mcp`） | `127.0.0.1:14000`（容器内 `5173`，已释放 `5173` 给 Vite 开发） | [kaneo/docker-compose.yml](../kaneo/docker-compose.yml) · [kaneo/README.md](../kaneo/README.md) · [kaneo/.env.example](../kaneo/.env.example) | 2026-12-04 实测 `GET /api/health` 返回 `HTTP/2 200`（`{"status":"ok"}`），已开 `KANEO_ALLOW_PRIVATE_WEBHOOK_DESTINATIONS=true` |
| **NocoBase 3 Studio CE** | AI Runtime 与验收交互参考样板（**非底座**） | `https://nocobase.sneezio.com/main/` | `127.0.0.1:15000`（容器内 `13000`，避让 Enoia `13000`） | [nocobase/docker-compose.yml](../nocobase/docker-compose.yml) · [nocobase/README.md](../nocobase/README.md) · [nocobase/config.example.yml](../nocobase/config.example.yml) | 2026-12-07 实测通过：`GET https://nocobase.sneezio.com/main/api/healthz` 返回 `HTTP/2 200`（`{"ok":true}`）、`/` 302 至 `/main/`（`HTTP/2 200`），与当时的 Enoia 公网试跑入口（`13000`）及 `kaneo.sneezio.com`（`14000`）三者并行在线；已开 `STUDIO_MY_AGENT_ENABLED=true` |

### 公网中转入口现状
- **角色与规格**：低配 Linux 云机（2C 2G 标称 / 实测 1.8 GiB 物理内存），仅作轻量 Nginx HTTPS 与 `frps` 转发，不部署业务数据库或编码沙箱。
- **隧道安全边界**：`frps v0.72.0` 以 systemd 常驻，仅绑定回环控制端口及 `127.0.0.1:13000`、`127.0.0.1:14000`、`127.0.0.1:15000`，**零额外公网端口暴露**。
- **HTTPS 证书**：`sneezio.com`（含 `www.sneezio.com`）、Enoia 验证入口的证书、`kaneo.sneezio.com`（有效期至 `2027-03-04`）与 `nocobase.sneezio.com`（有效期至 `2027-03-07`，2026-12-07 已通过 `certbot renew --cert-name nocobase.sneezio.com --dry-run` 演练）四张 Let's Encrypt 证书均已托管至 `certbot-renew.timer` 自动续签并配好 Nginx 重载钩子。

---

## 三、常用运维与校验命令（从仓库根目录执行）

### Phase B 无仓 PRD 交付双后端隔离回归

`pnpm run verify:phase-b` 复用 `scripts/isolated-verification-db.mjs` 在 `enoia-dev-postgres`（`127.0.0.1:15432`）创建隔离临时库与角色、迁移 `0000`–`0088`（Phase B 为 **0 新迁移**），结束后清理临时库与角色至 `0|0`。脚本使用本地回环模拟 LLM 端点与真实已编译无头 `codeg-server` + `scripts/fixtures/phase-b-non-repo-acp.mjs`，不读根 `.env`、不访问外网：

- 覆盖 B1（无仓 `v2` 项目原子创建与 6 列投影、内置角色与默认 `non_repo_prd_v1` 种子、岗位收窄、后端配置隔离、三库与上下文编译器/`context_reads`）、B2（大管家 v2 起草与混合工具批次、独立数据库连接验证角色共享锁及释放、三种会话的撤权脱敏、历史过滤与回放、验收后补建依赖与历史阻塞修复、Direct LLM API 完整无仓 PRD 验收/打回换版旧审阅失效、`artifact_accepted` 依赖解锁、已发请求取消进 `reconcile_required`、截断拒交稿、个人模型隔离）及 B3（`/api/runtime/v2/ws` 先协商后首帧、发送 START 后事务回滚与重连重放隔离、`non_repo_task` 独占私有 `.task` 与纯文稿 `permissions: "reads"` `enoia-artifact-json` 原文保真/凭据拦截 `ARTIFACT_SECRET_DETECTED`、受控按端口 SHA-256 上传、真实 ACP 跨会话隔离、WS 瞬断重连上传、`OFFER` 超时迟到 `ACCEPT` 保活、离线暂停不转云、手动换后端仅携带 `fixedStandards ∪ carriedRevisionIds`）。
- Direct LLM API 使用 `dataBoundary: "local_only"` 时，除 `ENOIA_MODEL_SSRF_ALLOWLIST` 放行的私网/回环字面 IP 外，还须在独立环境变量 **`ENOIA_LOCAL_ONLY_MODEL_ENDPOINTS`**（逗号分隔的 `<origin>|<model>` 条目，默认空 = fail-closed `DATA_BOUNDARY_DENIED`）中显式核准本地推理端点与模型（且仅限工作区管理员配置 `billingKind: "workspace"`）。

#### T-M1-00 前置核验

2026-12-17 对照 `95f0743` 的 R-14 清单和当前实现核验了六项后端 P0。无工具调用的回复也记录并复核资料来源，交付提案在发起和确认时复核权限，执行前锁定自定义角色定义。ACP 未收到 START 时拒绝提前交卷，PRD 输出端口必填且须有正文，服务端独立检查上传产物中的凭据。验收范围见[执行接口](architecture/run-execution-api.md#phase-b-无仓交付接口r-14-后端)。

- `verify:phase-b` 在隔离库覆盖 [ADR 0025](decisions/0025-隐藏来源不可追溯的旧全局回复并保留原始记录.md) 的无元数据、缺少来源快照和明确记录空范围三种情况，核对列表、SSE 回放、后续模型历史、原始记录及旧项目和任务的权限复核。
- [ADR 0028](decisions/0028-允许工作区付费的执行后端选择个人云.md) 的回归覆盖两类后端的工作区付费配置、普通成员越权、私有模型引用、上下文编译、仅限本地资料和跨项目读取限制。
- TypeScript 类型检查、构建和测试通过。`verify:step3-chat`、`verify:phase-b`、`verify:phase-a` 通过。另在本机 Chrome 里用隔离库和合成数据核对了旧全局回复显示、个人云选择和切换付费主体时的默认值。

上述自动回归使用模拟模型，Runner 路径使用真实 Codeg 和测试用 ACP 程序。真实模型的双路径交付验收及对话诊断见 [R-14、V-06](backlog.md)。

### Phase A 单写主与切换演练

`pnpm run verify:phase-a-db` 在隔离库校验历史迁移、最终快照、作用域约束及真实父级删除。`pnpm run verify:phase-a` 演练原生 REST、MCP、Webhook、人工确认、图校验和项目写入模式的切换。

- `delivery.project.inspect` 返回阻塞计数及 `unmappedLegacyTaskCount`。进入 `draining` 后，已有运行可补交尾部事件。成功的在途运行保留已上传的 Bundle 并登记 `pending` 交付，重试在发起 Git 推送前即进入 `pending`，远端结果不明时继续阻止切换。尾部事件未确认时，删除运行所属项目或任务当前项目、单删或批删任务、跨项目移动均返回 `409`。终态登记交付前会核对已锁任务的当前项目。切换要求运行均已释放、报告序号均已确认、交付已对账且有效提案和待确认操作均已结清。
- Git 在推送前校验 Bundle、提交和分支，通过后才提交 `run_deliveries.push_attempted_at`。若推送响应丢失且本地 Bundle 已删除，重试会核对远端分支的提交。匹配时继续创建或复用 PR，无法核实时返回 `BUNDLE_NOT_STAGED` 并保留切换阻塞。`0088` 升级时，旧 `failed` 或 `pending` 交付若缺少推送时间和 PR 地址，则用原 `updated_at` 回填尝试时间。待对账交付也会阻止删除项目、单删或批删任务，以及跨项目移动任务（`409 ACTIVE_DELIVERY_EXISTS`）。对已移动的历史任务，重试返回 `409 TASK_MOVED`，GitHub 回调跳过外链更新。
- GitHub、Gitea 和 GitLab 建单在短事务内核对作用域并发起请求，提交后等待响应，再用独立事务锁定集成并核对发起请求时的配置。配置已变更时跳过外链登记。外部同步恢复在调用提供方前提交 `external_link.metadata.syncPendingWrite`，本地应用成功时清除。`lastSync.<字段>.outbound[]` 保留所有待确认和结果未明记录，以及最近 32 条已结算记录。非空 `outbound.pending` 对象同样阻止切换。删除外链、集成、任务或项目，以及跨项目移动任务，遇到待对账外链均返回 `409 ACTIVE_SYNC_WRITE_EXISTS`。排空期间仅允许结算已有登记。`inspect` 的 `blockers.pendingSyncWrites` 非零时，`switch_v2` 返回 `409 RECONCILE_REQUIRED`。Phase A–C 要求在 `legacy` 下完成对账并删除旧集成，再排空和切换。`blockers.activeIntegrations` 统计项目全部集成记录，停用的记录也计入。保留集成的在线切换归 Phase D（`R-16`）。Tangled 在 `draining` 和 `v2` 下跳过分支扫描、游标推进和 Webhook 结果写入。
- 有历史任务时，操作人须在 `switch_v2` 的 `payload` 中显式传入 `acknowledgePhaseALegacyTasks: true`。此参数仅确认当前数量，历史任务映射在 Phase D 完成。首次 v2 业务写入前允许 `abort_drain` 回到 `legacy`，项目级 ASK 与依赖契约在同一事务写入不可变的 `first_v2_write_at`。此标记或任一项目级 v2 业务记录都会阻止回退。
- `workflow.graph.validate` 默认从图节点解析本工作空间角色版本。显式指定 `mode: "structural_preview"` 时，结果带有 `validationMode: "structural_only"` 和 `publishable: false`。
- 人工确认要求交互会话，管理员代登、MCP、设备会话及 API Key 均不能代签。确认事务使用记录的凭据 ID 复核发起人和代登管理员的停用状态以及凭据当前授权。确认和访问撤销均先锁成员再锁项目。节点重连先锁项目与节点，再按任务 ID 排序锁任务，最后更新运行。项目访问撤销立即生效，仅 `legacy` 项目清理原生任务指派。

### 文档校验（纯文档变更必跑）
```bash
python3 docs/_tools/check_docs.py --self-test
python3 docs/_tools/check_docs.py
```

### M1 控制面基础

首次运行或更新依赖时执行 `pnpm install --frozen-lockfile`。单独加载 API 源码前可用 `pnpm run build:api-deps` 构建工作区依赖。需要 Runtime 的隔离验证使用 `pnpm run build:verification-deps`。相应根脚本已接入预构建。

API 在启动迁移及监听端口前校验监听地址、端口、显式配置的 API 和 Web 地址以及 PostgreSQL 连接地址。非空 `DATABASE_URL` 优先，否则校验 `POSTGRES_HOST`、`POSTGRES_PORT`，其余连接参数和本地默认值沿用 Kaneo。校验失败只报告字段名并以非零状态退出。

探针应直连 API 监听端口（默认 1337）。`dev:public` 网关可能将非 `/api` 路径回退到 Web 页面，单看 HTTP 200 无法证明 API 就绪。

| 探针 | 检查范围 | 响应 |
| --- | --- | --- |
| `GET /healthz` | 仅检查 API 存活，不访问数据库 | `200 {"status":"ok"}` |
| `GET /readyz` | 使用现有 PostgreSQL 连接池执行 `SELECT 1`。查询超时 2 秒，获取连接另受连接池超时限制 | 成功同上，失败返回 `503 {"status":"unavailable"}` |

两个探针免登录且禁用缓存，透传合法的 UUIDv7 `X-Trace-Id`，缺失或不合法时生成新值。结构化日志只输出追踪 ID、探针和状态等固定字段。原 `/api/health` 不变。跨 Outbox 和 Runtime 的全链路追踪仍属目标。

`P0-SCAF-01` 在本地通过[架构门禁](engineering/enoia-engineering-implementation-v2.md#71-dependency-cruisercjs-必配门禁pnpm-run-checkarch)、规则回归、TypeScript 类型检查、构建与测试，以及 Phase A/B 隔离实库回归。两个探针的成功响应和追踪 ID 已用本机 API 和隔离 PostgreSQL 验证，依赖异常的 503 由自动化测试覆盖。

### Enoia Monorepo 本地开发与验证（Phase 1 Step 1 已实测）

[运行协议的纯常量入口](../packages/protocol/src/capabilities.ts)统一提供 v2 能力和数据边界。数据库的角色能力类型也引用此处。Web 从 [`@enoia/workflow-engine/shared`](../packages/workflow-engine/src/shared.ts) 引用工作流预设、阶段、能力列表和类型。浏览器运行时只加载常量与预设。API 使用包根入口的校验、归约和指纹逻辑。首次独立启动 Web 或改动引擎源码后，先运行 `pnpm -r --filter @enoia/workflow-engine... run build` 更新 `dist`。全仓 TypeScript 校验会先构建该包。

应用过改名前 `0079`–`0088` 迁移的本地与测试库需重建。按根目录 `.env.example` 更新本机环境，使用 `ENOIA_*` 与 `CODEG_ENOIA_MANAGED`，默认开发数据库和角色均为 `enoia`。控制面 REST/SSE 使用 `/api/enoia/v1` 与 `/api/enoia/v2`。[ADR 0021](decisions/0021-英文名与全仓工程代号统一更名为Enoia并取代0020及0019英文名条款.md)
```bash
# 1. 安装依赖与纯 TS 构建/类型检查/单测（无需 Rust 工具链）
pnpm install --frozen-lockfile
pnpm run check:arch
pnpm run test:arch
pnpm run typecheck:ts
pnpm run build:ts
pnpm run test:ts
pnpm run test:enoia

# 2. 启动独立本地开发数据库（先按根 .env.example 生成忽略的 .env；监听 127.0.0.1:15432，不冲突 13000/14000）
pnpm run dev:deps
pnpm run db:migrate

# 3. 启动本地开发栈（Kaneo API :1337 + Web :5173 + 临时无头 Codeg）或跑端到端回归
pnpm run dev:local
pnpm run verify:kaneo

# 4. 无头 Rust 内核编译、单测与本机进程树/崩溃对账探针
pnpm run runtime:check
pnpm run runtime:build
pnpm run runtime:test
pnpm run probe:runtime-core

# 5. Linux 容器探针（需 ≥12–16 GiB Docker VM 或 Linux 宿主机内存；已于 16 GiB Docker VM 实测通过）
./scripts/run-linux-runtime-probe.sh
```

`build:ts` 会继续构建不依赖失败任务的包，并在任何任务失败时返回非零退出码。`@enoia/chat-orchestrator` 每次直接从 `src/` 完整发射 `dist/`（不使用增量编译状态）；`apps/api` 从该包的 `dist/` 解析运行时代码与类型。

### Step 4 宿主机 Agent 探针

要求 macOS / Linux、Git、Node 及已构建的 `apps/runtime-core/target/debug/codeg-server`。真实模式另需已安装对应 CLI 和 ACP（`codex-acp` 或 `claude-agent-acp`）；探针默认使用隔离 Home，如需模型登录，`--agent-home` 指向提前准备的专用 Home，不使用宿主默认 Home，不从控制面传递凭据。用 `--acp-executable` 可指定绝对路径。

实际运行 `enoia-runtime-daemon` 时用 JSON 的 `agentPath` 指定工具所在的绝对目录（冒号分隔），用可选 `agentHome` 指定专用登录目录，可由 `ENOIA_RUNTIME_AGENT_HOME` 覆盖。Codeg 在有效 PATH 上优先找已经安装的 ACP（启动时可前置专用 HOME 下的 `~/.codeg/npm-global/bin`），然后找该 HOME 下的 `.local/bin`，最后检查 `npm prefix -g` 对应的 `bin`；`codex` / `claude_code` 不从 Codeg 的二进制下载缓存启动，也不在运行时自动安装。建议将 ACP 与 Node 都放入明确配置的 PATH，避免依赖 HOME 内的工具安装。

Daemon 在启动和每次 Run 前核查 `agentHome`：解析成真实存在的绝对目录，拒绝宿主 HOME、其祖先或其 `.ssh`、`.aws`、`.gnupg`、`.config` 敏感子目录（含链接目标），也拒绝与状态/账本目录重叠。专用目录本身不得包含 `.ssh`、`.git-credentials`、`.gitconfig`、`.netrc`、`.aws`、`.gnupg`、`.config/gh`、`.config/git` 或链接形式的 `.config`。只有 Codeg 及其 Agent 子进程使用该 HOME；SQLite、实例锁、`CODEG_DATA_DIR`、XDG 数据/状态/缓存和 `TMPDIR` 按 Run 隔离。ACP 可在运行专属 `TMPDIR` 下再建工作区；路径过长时 Codeg 用短路径创建专属临时目录。Agent 登录状态、Codeg 内部按 HOME 保存的目录缓存及 macOS 上的 `codex-acp` 日志留在专用目录，不随单次 Run 自动清理；不能把该配置当作文件系统沙箱。Git 采集和工作树测试不会继承专用 HOME，仍禁用全局 Git 配置及凭据助手。

```bash
pnpm -r --filter '@enoia/runtime-daemon...' run build
pnpm run probe:real-agent --agent codex --timeout-sec 30
pnpm run probe:real-agent --skip-llm-check
```

输出只含检查状态、计数和安全错误码。检查并发工作树、事件和 Diff、取消与硬超时的进程组 `ESRCH`、超时分支保留及合成凭据不继承。诊断模式用确定性 ACP 夹具，仍启动真实 Codeg 和 Git，但不验证模型。默认完成后删除临时仓库，传 `--output-dir` 可保留在指定的新目录，供检查现场分支。

### Step 4 执行与交付实库回归

需启动 `enoia-dev-postgres`（`pnpm dev:deps`，回环端口 `15432`），准备 Git 2.37+、Docker CLI，以及用 `pnpm run runtime:build` 编译的 `apps/runtime-core/target/debug/codeg-server`。脚本使用容器内管理连接建立独立数据库和角色，迁移 `0000`–`0088`，结束后删除，不读取根 `.env`、不连接主开发库、不访问真实 GitHub 或模型。

```bash
pnpm run verify:step4-execution
pnpm run verify:step4-execution --timeout-sec 8
pnpm run verify:step4-execution --verify-previous
```

默认以真实 30 秒 Agent 超时验证进程组退出和现场保留；`--timeout-sec` 接受 3–120 秒，短值用于本地迭代。`--verify-previous` 先用同一隔离库运行 Step 2 数据库/运行时及 Step 3 对话回归。确定性 ACP 夹具通过真实 Codeg 执行，不替代真实模型和 GitHub 联调。

2026-12-06 实测：
- 纯 TS 门禁（`pnpm run typecheck:ts && pnpm run build:ts && pnpm run test:ts`）退出码 `0`（全工作区 17 项目，含 `@enoia/git-adapter`、`@enoia/protocol`、`@enoia/runtime-daemon`、`apps/api` 与 `apps/web` 2,226 项单测及 21 份 i18n 227 项新键）；Rust 门禁（`runtime:check` / `runtime:test` 25 项）、`probe:runtime-core`（17 项场景）与 30 秒 `probe:real-agent --skip-llm-check --timeout-sec 30` 均退出 `0`；
- `pnpm run verify:step4-execution --verify-previous` 退出码 `0`：在 82 个迁移（`0000`–`0081`）隔离 PostgreSQL 上连续通过 `verify:step2-db`、`verify:step2-runtime`、`verify:step3-chat`（518 项断言）与 Step 4 全量断言（双真实 `codeg-server` 并发 Worktree、受控 GitHub 推送/PR 创建与幂等查重、`pushedAt` 删 bundle 重试、Webhook 防二次移列、Run SSE `Last-Event-ID` 续传、真实 30 秒硬超时清理进程组 `ESRCH` 与现场保留、归档工作空间/项目拦截及安全越界负测）；
- 2026-12-07 公网真仓 + 真 `codex-acp` 全闭环手测通过：经当时由 `dev:public` 提供服务的公网试跑入口接入本机配置受控 `agentHome` 的 `enoia-runtime-daemon`（`maxConcurrency: 2`、`agent: "codex"`）与真实 GitHub 测试仓（单仓 Fine-grained PAT）：
  - **单任务完整交付闭环**：任务派发后自动进 `In Progress`，实时 SSE 回传阶段与 Codex 按 `skills/developer/SKILL.md` 生成的《完工交接单》日志、Diff 摘要与自测 `exit 0`，自动推送独立 `enoia/task-9-...` 分支并在真实 GitHub 仓库创建 PR `#1` 挂入任务外链，任务自动推进至 `In Review`；
  - **双任务并发 Worktree**：同仓库 2 个任务并发派发生成 2 条独立 `enoia/task-10-...` / `enoia/task-11-...` worktree 与分支互不干扰；
  - **30 秒硬超时熔断**：`30s` 超时长任务自动终止子进程树、保留本地 `enoia/task-12-...` 现场分支、不推远端且任务自动转 `Blocked`；
- 本机 `@agentclientprotocol/codex-acp 1.1.2` 已通过公网端到端实测（`claude-agent-acp` 本机未安装）；剩余 1 个真实内部小项目交付复盘登记于 [backlog `V-04`](backlog.md#待验证已落地但缺完整验证证据)。

### Phase 2（Step 5–7）工作流、审阅路由与人工验收实库回归

以下三条 Phase 2 回归命令均通过 `scripts/isolated-verification-db.mjs` 在运行中的 `enoia-dev-postgres`（`127.0.0.1:15432`）内创建隔离临时数据库（`enoia_v6_<随机后缀>`）与同名最小权限角色，应用全部 **89 个迁移（`0000`–`0088`）**，并在退出时自动清理临时库、临时角色与工作目录。回归使用回环服务和独立端口，不读根 `.env`、不连接主开发库或真实外部模型、GitHub。

```bash
pnpm run verify:step5-workflow
pnpm run verify:step6-review-routing
pnpm run verify:step7-acceptance
```

- **`verify:step5-workflow`**（纯 TS + PostgreSQL，无需 Rust）：覆盖 5/7 列映射与归档拦截、0→1 依赖锁 `409 DEPENDENCY_BLOCKED` 与 `Done` 解锁、全写入口（含原生任务创建/复制/导入/跨项目移动/MCP/GitHub/GitLab/Gitea/Tangled 集成）`403 APPROVAL_REQUIRED`、MCP OAuth / RFC 8628 设备流 `enoia-device:` 非交互会话严格拦截（含 `\u00a0` Bearer 解析差异防绕过）、三层版本化角色模板解析/回滚/不可变触发器与 `RESTRICT` 约束，以及对话 `get_project_workflow` RBAC 与 `propose_update_workflow` 并发幂等确认。
- **`verify:step6-review-routing`**（另需 Git 与已编译 `codeg-server`）：在两个回环节点运行真实无头 Codeg 与确定性 ACP fixture，覆盖异构优先自动路由、跨节点 SHA-256 校验只读 Candidate Bundle 下载（GitHub PAT 绝不离开控制面）与检出后 `HEAD` 核验、单模型显式降级与严格模式 `409`、Fail-Closed 审阅/QA 解析与任务级 ACP 会话隔离校验、2 轮自动 P0 返工与第 3 次熔断转 `Blocked`、`Standard`（审阅+QA）与 `Fast` 双轨流转、`In Review` 手动派发不回退、推分支失败后 `retry-delivery` 保留候选，以及崩溃/断联仍保持 `reconcile_required` 人工锁绝不混淆自动返工。
- **`verify:step7-acceptance`**（另需 Git 与已编译 `codeg-server`）：在隔离库、真实无头 Codeg 与回环 GitHub PR 模拟服务下跑通 `R-09` 完整生命周期——Dev Run 1 → PR → 自动审阅通过 → 成员越权 `403`/非人类会话 `403`/原生移列（含一跳/两跳/归档/跨项目）防绕过 `409`/`403`/过期 `statusRevision` 与 `candidateId` 乐观锁 `409` → Leader 填写原因打回（`humanRejectCount = 1` 且 `autoReviewRejectCount` 不变、不可变审计触发器与列删除 `ON DELETE SET NULL` 核验、个人节点 RBAC 隔离）→ 自动重派 Dev Run 2 注入打回原因 → 自动审阅通过 → Leader 二次通过移至 `Done`（清理候选 Bundle、返回手动合并提示且**确认 GitHub 合并 API 调用为 `0`**）→ `GET .../acceptance` 全链路时间线脱敏核验。

2026-12-07 实测：纯 TS 门禁（`pnpm run typecheck:ts && pnpm run build:ts && pnpm run test:ts`，含 `@kaneo/web` 2,272 项、`apps/api` 2,105 项与全部增量包单测）、无头 Rust 门禁（`pnpm run runtime:check && pnpm run runtime:test`）以及 `verify:step2-db`、`verify:step3-chat`、`verify:step4-execution`、`verify:step5-workflow`、`verify:step6-review-routing`、`verify:step7-acceptance` 均退出 `0`，临时库与角色残留均为 `0|0`；Phase 2 公网真实浏览器/真实模型/真实 GitHub 手测登记于 [backlog `V-05`](backlog.md#待验证已落地但缺完整验证证据)。

### Step 2 数据库与多机 WSS 故障注入验证

以下两项回归使用已启动的 `enoia-dev-postgres`（`127.0.0.1:15432`）。单独执行时，入口负责创建临时库与同名角色、应用全量迁移并在退出时删除两者。通过 Step 4 的 `--verify-previous` 调用时，两项回归复用 Step 4 已迁移的临时库。

```bash
pnpm run verify:step2-db
pnpm run verify:step2-runtime
```

2026-12-05 实测：
- 连续两次 `pnpm db:migrate` 成功，`0079_enoia_step2_tables` 只登记一次；`verify:step2-db` 通过全部 6 表目录、部分唯一索引、复合主键、外键、节点 `HELLO` 前后平台字段与并发排他锁检查；
- `verify:step2-runtime` 在真实 PostgreSQL、HTTPS/WSS API 实例与真实 `RuntimeDaemonClient` 下通过全部场景：双节点（托管+本机）上线反映到 REST/SSE `< 200 ms`、吊销断连 `< 40 ms` 且拒连 `401`、默认 45 秒阈值实测 `48.14 s` 判离线、`3.39 s` 重连完成 `RESUME`/`RESUME_ACK` 对账、双认领竞态 `201/409` 且适配器仅启动一次、丢 `EVENT_ACK` 重启零丢失重放、管线化冲突帧 fail-closed、断连期间执行成功重连后从 `Blocked` 晋升 `In Review`、人工移列不被覆写、`viewer` 越权 `403`、跨机明文 HTTP 签发 `403 HTTPS_REQUIRED`、在途任务删除/跨项目移动 `409`、符号链接逃逸拒绝；
- 公网真实浏览器手测（当时由 `dev:public` 提供服务，经云端 `nginx/1.24.0` + `frpc`）：完成注册登录、SSE 实时连接（`● 实时连接`）、双 `runtime-daemon` 经公网 `/api/runtime/v1/ws` 3 秒内上屏、暂停/恢复接单、45 秒挂起离线与 10 秒内重连递增 `sessionEpoch`、5 秒内吊销断开并拒连 `401` 全部 5 步验收（`R-02` 已正式关闭）。

### Step 3 双层加密模型、三侧上下文与对话提案安全回归

在根 `.env` 中按 `.env.example` 配置 `ENOIA_CHAT_MASTER_KEY`（32 字节 Base64 或 64 位 Hex，未配置时不阻塞启动与非聊天测试，仅对聊天/模型路由惰性返回 `503 CHAT_KEY_UNAVAILABLE`）；如需允许访问内网自建模型端点（如 Ollama/vLLM），可按需设置 `ENOIA_MODEL_SSRF_ALLOWLIST`（默认空 = 严格拦截私网/回环/链路本地/云元数据 IP 与 `3xx` 重定向）。

```bash
pnpm db:migrate
pnpm run verify:step3-chat
```

2026-12-06 实测：
- 纯 TS 门禁（`pnpm run typecheck:ts && pnpm run build:ts && pnpm run test:ts`）退出码 `0`（5,200 项单测 + 8 项 MCP 边界检查，含 `@enoia/chat-orchestrator` 41 项、`apps/api` 2,089 项、`apps/web` 2,195 项）；Rust 无头内核（`runtime:check` / `runtime:test` 25 项）、`verify:kaneo`、`verify:step2-db`、`verify:step2-runtime`（隔离临时库复验）与 `scripts/dev-public.test.mjs` 均退出 `0`；
- `pnpm run verify:step3-chat` 在真实 `enoia-dev-postgres`（已应用 `0080_enoia_step3_chat_sessions.sql`）与本地模拟 OpenAI-Compatible / Anthropic SSE 服务下通过 **14 阶段 516 项断言**并自动清理全部测试数据：团队加密存储与日志零明文、个人双通道覆盖且失败时团队调用 `0` 次、他人个人模型跨成员访问 `403`、更改 `baseUrl`/`provider` 未重填 `apiKey` 拒签 `400`、公网 SSRF 与重定向拦截 `422`、受限项目与私有 Runtime 隔离、三级作用域与 Token 裁剪事件、拆 3 子任务确认前 `0` 写入及并发双点确认恰好 3 任务 + 2 依赖且同回执、改单后旧提案 `409 PROPOSAL_STALE`、超 15 分钟过期 `410 PROPOSAL_EXPIRED`、流转与建单 `409 DEPENDENCY_BLOCKED` 及活动运行锁拦截、派发入队并发幂等与未启动释放、删会话级联删消息但保留提案审计回执，以及缺主密钥惰性 `503 CHAT_KEY_UNAVAILABLE`；
- 公网真实浏览器手测（通过当时的公网试跑入口，接入真实 OpenAI-Compatible 个人模型；如本机代理开启 TUN Fake-IP 需在 `.env` 配置 `ENOIA_MODEL_SSRF_ALLOWLIST=198.18.0.0/15` 或显式模型域名）：完成个人加密模型配置保存、三侧上下文自动装配（准确读出控制面任务与执行面节点状态）、`query_tasks` 只读工具调用、`propose_create_tasks` 结构化提案卡片确认（一次性生成 3 条子任务与 2 条串行 `blocks` 依赖）、看板实时从 5 条刷新至 8 条及回执任务页直达链接验收（`V-03` 已关闭）。

### Enoia 公网试跑（手动切换）

在进程环境显式设置 `ENOIA_PUBLIC_ORIGIN` 为实际 HTTPS 入口。正式生产域名见 [D-04](backlog.md#待决定阻塞或影响后续范围设计)。从 [公网穿透试跑指南](../deploy/README.md) 获取云端 Nginx、FRP 和双 Runtime 节点模板。`pnpm run dev:public` 用独立本地 PostgreSQL 迁移后，启动仅绑定回环的 API 和同源网关，静态服务 Web 并透传 WebSocket、SSE；`pnpm run dev:public --self-test` 只使用临时回环端口，不需要 Docker、PostgreSQL 或 Rust。默认 `13000` 若已被参考实例占用，启动器会直接退出，既有公网环境不随模板交付而切换。

公网启动器仅向 API 透传白名单内的可选设置，进程环境覆盖 `.env`，空值不传。Step 4 支持 `ENOIA_GIT_MASTER_KEY`（未设时由 API 回退至 `ENOIA_CHAT_MASTER_KEY`）、`ENOIA_GIT_SSRF_ALLOWLIST`（Git 出站仍兼容 `ENOIA_MODEL_SSRF_ALLOWLIST`）及 `ENOIA_BUNDLE_DIRECTORY`（未设时使用系统临时目录下的 Enoia 专用目录）。这些值不会传给 Web 构建或迁移进程。

### 验证环境启停
```bash
# Kaneo 验证环境（端口 14000；首次运行前先按 kaneo/.env.example 准备 .env）
(cd kaneo && docker compose up -d)

# NocoBase Studio 参考环境（端口 15000；首次运行前先按 nocobase/config.example.yml 准备 config.yml 与 .env）
(cd nocobase && docker compose up -d)

# 查看本机 FRP 隧道日志
tail -f nocobase/frp/frpc.log
```

---

## 四、已知环境约束

1. **非 7×24 生产环境**：评估环境依赖个人 MacBook Pro；本机合盖休眠、关机或断网时公网域名会暂时返回 `502`，恢复联网后 `frpc` 自动重连。
2. **公网访问安全项**：NocoBase Studio CE 参考实例对外暴露前须完成强密码与访问控制加固（[backlog Q-03](backlog.md#已知问题与现实约束)）；Kaneo 完成管理员注册后视需要开启 `DISABLE_REGISTRATION=true`（[backlog D-06](backlog.md#待决定阻塞或影响后续范围设计)）。
3. **正式部署节点待定**：现有公网中转云机内存仅 2G，另一台现有 2C 8G 云机混跑其他生产业务服务；Enoia 自研版本正式上线需独立干净节点（见 [backlog D-05](backlog.md#待决定阻塞或影响后续范围设计)）。
