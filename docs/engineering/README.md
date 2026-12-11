---
verified: 2026-12-11
---

# 工程规范总入口

本目录定义 Enoia 的协作分工规范、代码与接口约束、安全红线、测试验证和发布维护要求。高频硬规则同步精简在根目录 [AGENTS.md](../../AGENTS.md)；这里按主题展开并明确区分四类性质：**外部正式标准 / 成熟行业实践 / 本项目已采纳约定 / 待采纳改进建议**。

> **现状说明（已确认事实，2026-12-06 核验）**：Enoia 融合 Monorepo 已完成 Phase 1 Step 1–3 核心源码落地与自动化/实库验收（`apps/api`、`apps/web`、`apps/runtime-core`、`packages/{protocol,runtime-daemon,runtime-scheduler,chat-orchestrator}`、`skills/`）；本规范持续约束 Step 4 及 Phase 2–3 开发，建立规范本身不代表项目已通过任何外部合规认证。

---

## 专题规范索引

| 文档 | 范围 |
| --- | --- |
| [standards/README.md](standards/README.md) | **公司级通用技术架构设计规范（2026-12-11 正式生效 · `ADR 0015`）**：5 份独立可挂载 Enoia 技能库规范（`S2-01`–`S2-04`、`G1-01`）+ 共用四大技术栈附表（TS/React、Java、Go、Vue 3） |
| [enoia-engineering-implementation-v2.md](enoia-engineering-implementation-v2.md) | **Enoia 架构工程与实施规范（v2 · C4 L3 硬契约）**：绞杀者模块化单体、单表写主、0 环 DAG 与 4 条 Outbox 解环、`.dependency-cruiser.cjs` 门禁、8 条不变量红线与 5 栏派发契约卡 |
| [collaboration-and-workflow.md](collaboration-and-workflow.md) | **Antigravity Desktop 多代理协作分工规范**（主代理 Gemini 4 Neon / 终端 Codex CLI `auto/gpt-6.2-sol` `xhigh` `fast` / UI 子代理）、串行派发顺序、契约交接、写审分离与验收清单 |
| [../maintenance.md](../maintenance.md) | 五类文档分层、证据性质标注、变更同步矩阵与 `check_docs.py` 自动校验 |
| [../development.md](../development.md) | 当前本机验证环境（Kaneo / NocoBase Studio / FRP / Certbot）与 Monorepo 本地工具链要求 |

---

## 已采纳的项目内部约定（适用于建库及后续开发）

| 主题 | 具体要求 | 检查 / 验收方式 | 当前符合情况与差距 |
| --- | --- | --- | --- |
| **多代理协作分工** | 严格按 [collaboration-and-workflow.md](collaboration-and-workflow.md) 路由：主代理统筹与验收、Codex CLI 负责读库/架构/逻辑/支撑代码、UI 子代理负责样式与交互；禁止多方并发改同一文件 | 任务交接单与 PR 审查核对改动路径边界 | 已在 Step 1–3 连续闭环执行并经双端独立只读异构复审验证 |
| **需求与决策追踪** | 已确认事实、已确认目标、推断、建议与待确认事项严格分离；所有拍板决策写入 `docs/decisions/`，未关闭项统一维护在 [backlog.md](../backlog.md) | `python3 docs/_tools/check_docs.py` + 人工审阅 | 已落地并验证 |
| **上游代码隔离（防侵入）** | 引入 Kaneo（MIT）与 Codeg 无头内核（Apache-2.0）源码后，Enoia 增量业务（工作流引擎、对话编排、Runtime 调度/反连）必须沉淀在独立 `packages/`，严禁无必要改写 Kaneo 原生 CRUD 与 Codeg 内部 `acp/` 协议实现；完整保留上游 `LICENSE`/`NOTICE` | 目录归属审查 + 依赖单向检查（`packages/*` 不逆向耦合 `apps/web`） | 已在 Step 1–3 落地（[UPSTREAM.md](../../UPSTREAM.md) 持续登记最小补丁） |
| **API 与权限边界** | 所有非公开控制面 API 默认要求认证并按工作空间/项目 RBAC 校验；对话 AI 的上下文检索与工具调用必须继承当前操作人权限，严禁越权读取无权项目或他人私有 Runtime/模型凭据 | 权限越权自动化测试（断言 `401`/`403`） | 已在 Step 2–3 落地并通过 `verify:step2-runtime` / `verify:step3-chat` 实库验证 |
| **密钥与凭据安全** | 根目录及 `kaneo/`、`nocobase/` 的 `.gitignore` 忽略 `.env*`、`config.yml`、`frpc.toml`、私钥/证书、`*.sql` 及 `storage/`；控制面落库的模型 API Key 采用 AES-256-GCM 加密（接口仅返掩码、日志禁打明文、改端点强制重填 Key、前端非受控输入不入 DOM 属性），Runtime 入站鉴权 Token 仅存 `token_id` 与不可逆哈希（签发时一次性展示） | `.gitignore` 检查 + 加密/哈希/脱敏单元测试 + 代码审阅 | 已在 Step 2–3 落地并通过单测、实库回归及独立审阅验证 |
| **状态机与幂等安全** | 提案确认、任务认领（`run_lease`）、状态跃迁均采用数据库事务 + 乐观锁，禁止重复派单；0→1 依赖锁与打回熔断在后端强校验，不依赖前端隐藏按钮 | 并发竞态测试 + 依赖拦截 `409` 测试 | Step 2–3 已落地提案并发幂等锁、指纹 `409`、`run_lease` 与显式阻塞依赖锁；Phase 2 `R-07` 补齐通用可配置工作流引擎 |
| **Runtime 执行沙箱与路径白名单** | Runtime 节点只能在已授权的本地目录白名单内创建独立 `git worktree`，禁止在主分支直接修改，禁止越出白名单目录读写；单任务必配硬超时并清理子进程树 | 路径穿越拒绝单测 + 超时清理集成测试 | Step 1–2 已落地 `realpath` 白名单、独立 `worktree` 与进程组监督探针；Step 4 接入真实 Codeg ACP 编码 Agent |
| **写审分离与反向验证** | 代码审查必须在全新空白只读上下文中进行（优先异构模型），输出 P0/P1/P2 三级清单；修 Bug 须先提供复现失败输出再修复变绿 | `ticket_runs` 会话隔离断言 + 审阅记录核查 | 已在人工协作期（Step 1–3）严格执行双端异构只读复审；产品化自动触发待 Phase 2 `R-08` 落地 |
| **文档同步与防腐** | 修改接口、数据模型、权限、工作流、配置或部署步骤时，同一次改动同步更新现行文档并运行 `check_docs.py` | `python3 docs/_tools/check_docs.py` + `git diff --cached --check` | 校验脚本已落地并自测通过 |

---

## 待采纳的工程改进建议（建库后按阶段引入）

- **代码格式化与静态检查门禁**（建议 Phase 1 建库即配）：TypeScript 侧沿用 Kaneo 的 Biome/ESLint + `tsc --noEmit` + Vitest；Rust 侧沿用 Codeg 的 `cargo clippy -- -D warnings` + `cargo test`；通过 `pre-commit` 或 CI 统一拦住低级错误。
- **结构化观测与错误码规范**（建议 Phase 1 落地）：控制面与 Runtime 通信统一携带 `traceId` / `runId` / `nodeId`，错误响应遵循稳定机器错误码（如 `DEPENDENCY_BLOCKED`、`PROPOSAL_EXPIRED`、`RUNTIME_OFFLINE`），前端严禁依赖中文错误文案做分支判断。
- **发布与回滚门禁**（建议 Phase 2 进入内测生产部署前固化）：生产部署与数据库迁移采用“前置备份 → 确认放行 → 健康检查 → 一键回滚脚本”，禁止 AI 直接接触生产服务器凭据或自动执行不可逆破坏性迁移。

---

## 外部标准与参考定位

详细来源与核验日期见 [external/README.md](../external/README.md)：
- **外部正式标准（仅作轻量结构参考）**：ISO/IEC/IEEE 29148:2018（需求工程）、ISO/IEC/IEEE 42010:2022（架构描述）。
- **行业安全与协作实践（作为检查清单，未做合规认证）**：OWASP ASVS（鉴权、RBAC、密钥保护、SSRF 防护）、Conventional Commits 1.0.0。
