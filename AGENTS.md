# Orbyt AI 协作与仓库指引（AGENTS.md）

本仓库用于构建 **Orbyt**——融合 **Kaneo 控制面（MIT）** 与 **Codeg 无头 AI Runtime（Apache-2.0）** 的 AI 团队协作与研发交付平台。当前已完成 **Phase 1 Step 1–4（`R-01`–`R-06`）、Phase 2 Step 5–7（`R-07`–`R-09`）与 AI-Native Phase A（`R-13`：`0085`–`0088` 22 张增量表、`WorkflowGraphV2` 纯图校验与归约、统一命令与四级策略网关 `/api/orbyt/v2`、`actorChain`、项目单写主切主原语与全写入口守卫）全量实现、自动化隔离实库 + 真实无头 Codeg 安全回归与双端独立只读异构复审（全部 P0 清零并关闭）**：涵盖 37 张 Drizzle 增量表（`0079`–`0084` 共 15 张 v1 表 + `0085`–`0088` 共 22 张 v2 底座表）、`@orbyt/protocol`、`@orbyt/workflow-engine`、`@orbyt/runtime-scheduler`、`@orbyt/runtime-daemon`（独立 `git worktree`、跨节点 SHA-256 只读候选检出、ACP `session_id` 隔离采集、30 秒硬超时进程组清理与受控 Bundle 上传）、`@orbyt/git-adapter`（AES-256-GCM + AAD 凭据隔离、受控 GitHub 推送/PR 查重与防强推/禁直推/禁合入护栏）、`@orbyt/chat-orchestrator`（含 `propose_update_workflow`）、全量 `apps/api/src/orbyt/` v1/v2 REST/SSE/WSS 与不可变人工验收闭环，以及 `apps/web`「Runtimes」视图、右侧可折叠对话面板、双层 AI 模型设置页、工作空间/项目「角色模板」与「Orbyt 工作流」设置页、项目「Runtime 执行」5–7 列绑定页与共用「任务执行与结构化交付验收台」（全量 21 份 i18n）；待完成 [docs/backlog.md](docs/backlog.md) 中 `V-04`（1 个真实内部小项目复盘）与 `V-05`/`V-06`（公网真实模型/真仓浏览器手测及升级前清理历史未标记设备会话），后续待办包括 Phase 3（`R-10`–`R-11`）、独立产品化专题 `R-12`，以及 2026-12-09 已拍板但**尚未编码实现**的 AI-Native Phase B–D（`ADR 0008`–`0014`，对应 `R-14`–`R-16`，见 [2026-12-09 实施方案](docs/proposals/2026-12-09-Orbyt-AI-Native演进架构与分阶段实施方案.md)）（`kaneo/` 与 `nocobase/` 仍为独立本地评估与参考容器配置）。

---

## 一、上下文加载与文档入口

每次新会话开始前，先按以下顺序建立事实基线：

1. [docs/README.md](docs/README.md) — 文档地图与五类分层判定表；
2. [docs/backlog.md](docs/backlog.md) — 唯一的未关闭事项总表（待决定、待验证、待办、已知问题）；
3. 改动对应领域的现行文档：
   - 产品愿景与需求：[docs/product/vision.md](docs/product/vision.md)、[docs/product/prd.md](docs/product/prd.md)
   - 架构与协议：[docs/architecture/README.md](docs/architecture/README.md)
   - 工程规范与环境：[docs/engineering/README.md](docs/engineering/README.md)、[docs/development.md](docs/development.md)

### 五类文档硬规则（详见 [docs/maintenance.md](docs/maintenance.md)）
- **现行文档**（`docs/product/`、`docs/architecture/`、`docs/engineering/`、`docs/development.md`、`docs/maintenance.md`、`docs/README.md`）：代表现状与已确认目标；与源码/实际配置冲突时以源码为准并同步修文档。文件头必带 `verified: YYYY-MM-DD`。
- **决定**（`docs/decisions/`）：ADR 只增不改，解释“为什么”。
- **方案**（`docs/proposals/`）：讨论中或待实施计划，**不是现状，也不构成直接编码授权**。
- **记录**（`docs/records/`）与 **外部材料**（`docs/external/`）：时间点冻结材料或外部出处，**绝不作为当前实现依据**。
- 严格区分 **已确认事实 / 已确认目标 / 合理推断 / 改进建议 / 待确认事项**，禁止编造未核验的数据、指标或代码行为。

---

## 二、Antigravity Desktop 协作分工规范（强制执行）

详见 [docs/engineering/collaboration-and-workflow.md](docs/engineering/collaboration-and-workflow.md)：

1. **主代理（Gemini 4 Neon）｜统筹与沟通**
   - 负责：需求澄清、方案把控、任务拆解与派发、契约核对、结果 Review 与最终验收。
   - **禁止**：亲自进行大规模代码库通读，或直接编写业务代码、支撑代码及 UI/样式代码（经用户明确授权的纯文档治理任务除外）。
2. **终端 Codex CLI（`sub2api/gpt-6.2-astra`，推理强度 `xhigh`，启用 `fast`）｜架构、逻辑与工程主力**
   - 负责：代码库整体阅读、底层与整体逻辑梳理、业务流程逻辑、业务代码与支撑代码（接口、数据模型、状态管理、工具、测试）。
   - 边界：不负责视觉样式与 UX 细节打磨。
   - 本地调用约定：`~/.local/bin/codex exec -m sub2api/gpt-6.2-astra -c model_reasoning_effort="xhigh" -c service_tier="fast" ...`（2026-12-09 实测通过；`fast` 对应 Fast/`priority` 档位）
3. **子代理（Gemini 4 Neon High / 默认继承）｜UI / 样式 / UX**
   - 负责：页面布局、视觉样式、交互细节、动效与 UX 优化实现（以及独立的文档/体验审阅优化）。
   - 边界：严格基于已有或 Codex CLI 确定的数据/状态契约开发，不改动底层业务逻辑。

### 执行红线
- **先对齐再执行**：需求存在歧义或跨模块改动时，先与用户确认方案再派发。
- **路由与串行顺序**：混合需求严格按「Codex CLI 落地逻辑与契约 → UI 子代理实现界面与 UX」串行推进；**严禁多方同时修改同一文件**。
- **派发带足上下文**：写清目标、改动边界、契约约束与验收标准；回收后由主代理核验逻辑与 UI 一致性再汇报。

---

## 三、技术边界与安全底线

- **上游防侵入**：Orbyt 增量业务沉淀在独立 `packages/`，避免大改 Kaneo 原生 CRUD 与 Codeg 内部 `acp/` 协议实现；完整保留上游 `LICENSE` / `NOTICE`，任何最小补丁须同步登记至 [UPSTREAM.md](UPSTREAM.md)。
- **绝不泄露凭据**：严禁读取、复制或提交 `.env`、`config.yml`、`frpc.toml`、私钥、证书或任何明文 API Key / Token。
- **变更必同步文档**：改代码、接口、表结构、权限、配置或协作规则时，在同一批次更新对应现行文档与 `docs/backlog.md`。

---

## 四、基础校验命令

```bash
# 文档链接、锚点与元信息自动检查（纯文档变更必跑）
python3 docs/_tools/check_docs.py --self-test
python3 docs/_tools/check_docs.py

# 纯 TS 控制面与 Orbyt 增量包校验（不依赖 Rust 工具链）
pnpm run typecheck:ts && pnpm run build:ts && pnpm run test:ts

# 无头 Rust 内核校验与测试
pnpm run runtime:check && pnpm run runtime:test

# 本地闭环回归、Step 2–7 隔离实库与安全故障注入回归及本机 Runtime 进程树探针（verify:kaneo 与 probe 需先准备 .env 并启动 pnpm dev:deps）
pnpm run verify:kaneo
pnpm run verify:step2-db
pnpm run verify:step2-runtime
pnpm run verify:step3-chat
pnpm run verify:step4-execution
pnpm run verify:step5-workflow
pnpm run verify:step6-review-routing
pnpm run verify:step7-acceptance
pnpm run verify:phase-a-db
pnpm run verify:phase-a
pnpm run probe:runtime-core
pnpm run probe:real-agent --skip-llm-check --timeout-sec 30
```

提交前补充运行 `git diff --cached --check`。
