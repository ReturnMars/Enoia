---
status: accepted
date: 2026-12-09
---

# Orbyt AI-Native 演进架构与分阶段实施方案（B / T / D）

> **文档性质声明（重要）**：本文档基于 2026-12-09 已确认的 [ADR 0008](../decisions/0008-升维为通用可验证交付平台并以待我决定为首页.md)–[ADR 0014](../decisions/0014-以0085起增量迁移收敛单账本单写主并退役旧写分支.md) 与 `main@bb3f62b` 源码核查编制，属于**已确认目标架构与分阶段实施方案（尚未编码实现）**；本文档本身不代表当前仓库已运行能力，也不构成自动修改源码授权。实际编码须经明确启动指令并严格执行 [协作分工规范](../engineering/collaboration-and-workflow.md)。
>
> 证据标注：`[已确认事实]` = `main@bb3f62b` 仓库源码/现行文档核验；`[已确认目标]` = 已由 `ADR 0008`–`0014` 锁定的目标规格；`[已知风险]` = 关键失败模式与待验证门禁。

---

## 一、核心命题与决策映射

`[已确认目标]` Orbyt 从「代码看板 + 外挂聊天」升维为 **「可验收的 AI-Native 交付平台」**：
- **最小交付与取证原子**：版本化产物 **`ArtifactRevision`**；`Task`、聊天消息、文件名或 PR 链接均不能替代确切修订。
- **Git 重新定位**：Git 是代码类节点的执行与取证方式，不是项目存在或交付闭环的前提。
- **职责五分**：**角色定义谁负责，后端定义它能做什么，工作流定义什么算完成，三库提供带版本与权限边界的上下文，大管家负责操作平台而不替人拍板。**

| 决策编号 | 对应 ADR | 核心锁定约束 |
| --- | --- | --- |
| `A1`、`A2` | [0008](../decisions/0008-升维为通用可验证交付平台并以待我决定为首页.md) | 永不建 Git 仓的项目算正式交付；默认首页为「待我决定 / 我的交付」，大管家全局可达，看板保留为项目内视图 |
| `A4`、`A6` | [0009](../decisions/0009-实行岗位契约双执行后端与数据付费边界三层解耦.md) | 岗位 × 双执行后端（API / Runtime）× 三库三层解耦；项目仅可收窄能力；Runner 离线暂停待人手选修订切换 |
| `A3` | [0010](../decisions/0010-统一平台命令策略网关委托链与不可委托人工决定.md) | 四入口统一命令与策略网关；大管家默认 `DRAFT`/`ASK`；`HUMAN_ONLY` 永不委托；全链路 `actorChain` 与短期票据 |
| `A5`、`A7`、`A8` | [0011](../decisions/0011-采用固定版本工作流单任务串行与双语义依赖解锁.md) | 可执行图与 SOP 分离、常规零 LLM 调度；同任务串行 + 返工旧结论失效；在途固定旧版 + 显式审计迁移；`artifact_accepted` / `pr_merged` 双语义解锁 |
| `A9` | [0012](../decisions/0012-建立三库单项单一权威源与上下文出域信任边界.md) | 三库共用底层分管发布权；逐项单一权威源（Git 只读镜像 vs 平台）；记忆仅出草案须人发布；统一上下文编译器与信任分层 |
| `A1`、`A4` | [0013](../decisions/0013-通过Runtime-v2协议协商支持无仓工作区与交互会话.md) | 冻结 v1 协议，新增 Runtime v2 版本协商、细粒度模型/额度/磁盘上报、无仓 `.task` 与 `steward_session` |
| `A10` | [0014](../decisions/0014-以0085起增量迁移收敛单账本单写主并退役旧写分支.md) | `0000`–`0084` 绝不改动；`0085+` 收敛单账本单写主；Slice 1 先通无仓 PRD 交付，严禁伪造历史归因 |

---

## 二、业务架构与前端信息架构（Business Architecture）

### 2.1 领域关系与责任边界（`[已确认目标]`）

```mermaid
flowchart LR
    WS["Workspace"] --> P["Project (delivery_projects)"]
    P --> T["Task (Kaneo 原生)"]
    T --> WI["WorkflowInstance"]
    WR["WorkflowRevision (流程库已发布)"] -. "固定版本" .-> WI
    WI --> NA["NodeAttempt (单任务唯一活锁)"]
    RR["RoleRevision (岗位契约)"] -.-> NA
    BP["BackendProfile (API / Runtime)"] -.-> NA
    NA --> CM["ContextManifest (三库清单)"]
    NA --> AP["Input / Output Ports"]
    AP --> AR["ArtifactRevision (交付原子)"]
    A["Artifact"] --> AR
    LD["LibraryDocument (知识/规范/流程)"] --> A
    LD --> LP["LibraryPublication (发布账本)"]
    AR --> RE["ReviewEvidence (独立审阅/QA)"]
    AR --> AD["AcceptanceDecision (不可变人工决定)"]
    H["Human"] --> DG["Delegation (短期委托)"] --> ST["Steward (大管家)"] --> PA["PendingAction (ASK)"] --> CR["CommandReceipt"]
```

| 主体 | 有权做什么 | 严禁越界行为 |
| --- | --- | --- |
| **人类** | 定义目标与预算，确认提案，发布规范/流程，接受或打回交付，决定外部 PR 合并 | 普通「确认执行」不可冒充「已验收该修订」 |
| **大管家（Steward）** | 检索、解释阻塞、起草草案、通过统一命令面发起平台操作提案；始终代表明确用户与作用域 | 默认不直接变更生效业务、不启动付费运行、不代审/代验/代批 |
| **专业角色** | 消费固定输入与三库上下文，产出版本化文档、代码候选或评审证据 | 不修改流程、不为自身产物出具独立通过结论、不批准自己 |
| **工作流引擎** | 发布校验、派发匹配、事件重放、计数熔断、推进已授权的常规确定性后继 | 不生成领域结论，不调用 LLM 替代常规流转、权限或证据校验 |
| **执行后端** | 在获准能力、数据目的地与预算内执行单次尝试（Direct API 或 ACP Runtime） | 自报的模型标签、「擅长什么」或本地 shell 权限均不构成平台授权 |

### 2.2 无仓 0→1 与有仓 1→100 统一交付路径

| 环节 / 责任方 | 无仓 0→1（如客户管理 PRD，**Slice 1**） | 有仓 1→100（代码变更，**Phase D 统一切换后**） |
| --- | --- | --- |
| **起草（大管家）** | 产出目标、验收条款、拟用角色、三库资料与预估范围草案；不直接建正式任务 | 另列绑定仓库、目标分支、允许修改路径提示、测试与合并依赖 |
| **启动（人 → 引擎）** | 交互确认 `PendingAction`，原子创建任务与固定版本实例（无仓为合法状态） | 同一命令；派发前另验仓库授权、基线提交与执行能力 |
| **生产（专业角色）** | Direct API 或 ACP 在隔离 `.task` 目录生成 `prd@revision` 与交付摘要 | ACP 在独立 `git worktree` 生成代码候选（`base/head`、diff、测试记录、受控 PR 引用） |
| **审阅（独立角色）** | 全新上下文只读 PRD/规范/验收条款；结论绑定确切修订 | 全新只读 ACP 会话审候选（跨节点 SHA-256 检出）；QA 提交实测证据 |
| **返工（引擎）** | 新修订替换当前候选指针；旧通过结论保留历史，自动失去门禁资格 | 同规则；PR 追加提交产生新修订，不沿用旧 head 批准 |
| **验收（人）** | 在交付台查正文、修订对比、审阅单与未验证项，批准或填理由打回 | 同一验收命令；批准**不触发** GitHub 自动合并 |
| **解锁（引擎）** | `artifact_accepted` 解锁仅依赖已验收文档的下游任务 | 声明 `pr_merged` 的下游等待目标分支真实合并祖先证据 |

> **结构化「交付报告」契约**：首屏固定展示「目标与验收条款、当前修订号、相对上版变化、实际核对方式、通过 / 失败 / 未验证项、人工决定、下一步」。摘要叙述可由模型起草；**版本号、审阅结论、测试退出码、验收人与合并状态必须由服务端强填入**，无实测记录一律显示「未验证」。

### 2.3 六主阶段 × 正交异常态与 Kaneo 投影

- `[已确认事实]` Kaneo `taskTable` 同时存 `status`、`columnId`、`statusRevision`（`apps/api/src/database/schema.ts`）；旧 `bindingInput` 要求必填 `repoId` 与 5 列，而库内 `blockedColumnId` 实为可空（`apps/api/src/database/orbyt-schema.ts`）；无 binding 时 `assertWorkflowTransition` 直接放行（`apps/api/src/orbyt/guards.ts`）。
- `[已确认目标]` 持久化正交双字段 **`stage`** + **`disposition`**：
  - `stage`：`backlog`（待规划，大管家草案不占任务阶段）→ `ready`（待执行）→ `in_progress`（进行中）→ `in_review`（审阅中，含独立审阅与 QA）→ `waiting_acceptance`（待我验收）→ `done`（已验收，**不等同于 PR 已合入**）。
  - `disposition`：`normal` | `blocked`（保留原阶段与原因，解除后恢复）| `cancelled`（终态保留最后阶段；进程未确认停止前显示「取消中/对账中」，**不提前释放锁**）。
  - **看板投影**：新项目启用交付时按已知列 ID 复用或按模板自动创建 6 列投影（不按中文列名猜测，免手工绑 7 列）；看板拖拽降级为发起命令请求（拖入 Done 打开验收台）；新依赖校验不读 `column.isFinal`。

### 2.4 前端信息架构（`A2`）

```text
顶部全局栏：[侧栏折叠] [面包屑] ─────────── [问大管家 (全局抽屉, 附页面上下文芯片)] [通知/待办计数] [账号/个人设置]

左侧一级导航（4 组）：
├── 工作台
│   ├── 待我决定（默认首页：PendingActions + 待验收交付 + 阻塞告警；区分 待决定/已提交/外部未知/已完成）
│   ├── 我的交付（分栏视图：左列表 + 右「交付报告 / 修订对比 / 审阅与运行 / 时间线」）
│   └── 我的会话（大管家完整会话：API/Runner 切换、关联任务进度条、上下文预算环）
├── 协作
│   └── 项目（概览 · 任务[分栏/表格/看板/Agent队列] · 工作流[头尾人工卡点图示] · 三库 · 代码与交付 · 成员 · 设置）
├── 三库（上下文资产）
│   ├── 知识库（项目空间 + 全局继承 · 提取文本预览 · 核对状态 · 项目记忆草案）
│   ├── 规范库（版本发布 · Git 只读镜像 · 冲突标记）
│   └── 流程库（已发布可执行图 · 对比/回滚 · 参考 SOP）
└── AI 治理
    ├── 角色（工作空间岗位目录 · 硬权限上限 · 契约修订）
    ├── 后端与模型（API 配置 · Runner 上报模型目录 · 擅长标签 · 数据/付费边界）
    ├── 运行环境（在线/并发/额度阈值/磁盘余量/接入向导）
    └── 用量（Phase C / R-10：多维 Token 与估算费用）
```

> 新建任务（`C`）支持对话式拉起大管家抽屉（带 `新建任务` 上下文芯片），同时保留一键切换「传统结构化表单」入口。

---

## 三、技术架构与安全契约（Technical Architecture）

```mermaid
flowchart TB
    subgraph Entry["四类入口（零旁路）"]
        E1["Web UI / REST"]
        E2["orbyt CLI (短期委托票据)"]
        E3["MCP Server (含收编旧工具)"]
        E4["Steward 对话工具"]
    end

    subgraph Gateway["Unified Command & Policy Gateway (apps/api/src/orbyt)"]
        G1["参数严格解码 + 资源租户解析"]
        G2["策略分层: ALLOW / DRAFT / ASK / HUMAN_ONLY"]
        G3["actorChain 归因 + 并发版本/指纹校验 + CommandReceipt/Outbox"]
    end

    subgraph Core["核心编排与上下文域"]
        W["Workflow Engine v2 (packages/workflow-engine)"]
        C["Three Libraries Context Compiler (SHA-256 清单 + 信任分级)"]
        G["Git Adapter & Merge Verifier (packages/git-adapter)"]
    end

    subgraph Exec["RoleExecutionBackend 统一执行契约"]
        B1["Direct LLM API (packages/chat-orchestrator 复用层)"]
        B2["ACP Runtime v2 (protocol v2 + runtime-scheduler + runtime-daemon + Codeg)"]
    end

    E1 --> G1
    E2 --> G1
    E3 --> G1
    E4 --> G1
    G1 --> G2 --> G3
    G3 --> W
    G3 --> C
    W --> B1
    W --> B2
    C --> B1
    C --> B2
    W --> G
```

### 3.1 `RoleExecutionBackend` 双执行后端契约

```ts
type BackendKind = "direct_llm_api" | "acp_runtime";
type Capability =
  | "doc_read" | "doc_write_draft" | "repo_read" | "repo_write_worktree"
  | "exec_test" | "review_structured" | "platform_cli";
type DataBoundary = "local_only" | "org_approved_cloud" | "personal_cloud";
type BillingOwner =
  | { kind: "workspace"; workspaceId: string }
  | { kind: "personal"; userId: string };
type AttemptRef = { attemptId: string; fence: number };
type RevisionRef = { artifactRevisionId: string; sha256: string };
type BackendRequest = AttemptRef & {
  workspaceId: string; projectId: string; taskId: string; nodeKey: string;
  roleRevisionId: string; profileRevisionId: string; manifestId: string;
  inputs: Record<string, RevisionRef[]>; granted: Capability[];
  dataBoundary: DataBoundary; billingOwner: BillingOwner;
  deadlineAt: string; maxOutputTokens: number; idempotencyKey: string;
};
type BackendResult = AttemptRef & {
  status: "succeeded" | "failed" | "cancelled" | "timed_out" | "reconcile_required";
  outputs: Record<string, RevisionRef[]>; evidenceIds: string[];
  usage: { inputTokens?: number; outputTokens?: number; costMicros?: string };
  errorCode?: string;
};
interface RoleExecutionBackend {
  readonly kind: BackendKind;
  start(request: BackendRequest): Promise<{ executionRef: string }>;
  inspect(ref: AttemptRef): Promise<"running" | BackendResult>;
  cancel(ref: AttemptRef): Promise<"stopping" | BackendResult>;
}
```

- **Fail-Closed 派发前校验**：验证 `requiredCapabilities ⊆ (工作区角色硬上限 ∩ 项目收窄值 ∩ 节点授权 ∩ 后端实证能力)`，再逐项校验成员权限、节点在线/配额状态、每份输入允许的数据目的地、付费方与截止时间；任一不满足直接拒绝（`DATA_BOUNDARY_DENIED` / `QUOTA_PAUSED` / `CAPABILITY_MISSING`）。
- **真实数据目的地**：本地 Runner 连接云端模型仍按云传输判定；`local_only` 须覆盖推理端点、工具链、日志与附件全链路；未知目的地一律拒派。`usage` 未知不记作零。
- **独立审阅证明**：ACP 校验真实、全新且未复用的会话 ID；API 校验全新无作者私有历史的请求链、只读能力与显式审阅清单，绝不为 API 伪造 ACP ID；要求异构时另校验真实模型/Agent 身份。
- **人工换供给（`A4`）**：Runner 离线/超额时暂停并说明原因；人手动选择目标后端、付费方与**默认空选**的「携带具体修订列表」，界面预览目的地并二次验出域规则后建新清单与尝试；**不携带历史聊天、shell 输出、附件目录、记忆或原会话缓存**；旧运行未对账不得并发接手。

### 3.2 统一命令与策略网关

- `[已确认事实]` 原生 Kaneo MCP 已暴露 `create_task` / `move_task` / `delete_task`（`packages/mcp/src/tools/register.ts`）；`createProposedTasks` / `transitionProposedTask` 在确认后路径构造 `kind: "human"`（`apps/api/src/orbyt/commands.ts`）。
- `[已确认目标]`
  - **四入口同处理器**：Web UI / REST、`orbyt` 平台命令 CLI、MCP（含收编旧写工具）、Steward 对话工具全部路由至统一命令目录；受管项目同步拦截原生任务写路径与集成写入口。
  - **四级策略**：`ALLOW`（获准只读/节点交稿）｜ `DRAFT`（写草案不改生效对象）｜ `ASK`（登记 `pending_actions`；一次确认可覆盖有界计划与预算，计划内确定性后继不重复弹窗）｜ `HUMAN_ONLY`（确认提案、验收/打回、发布规范/流程、扩权、配凭据、显式迁移、紧急管控，永不委派）。
  - **全链路 `actorChain`**：鉴权层构造 `{ initiatorUserId, delegateType, delegateId, delegationId, approverUserId, sessionAuthKind }`，不信调用方自报；引擎推进引用原启动授权，不将发起人伪写成每次动作批准人。
  - **短期委托票据与 `orbyt` CLI `pending_approval`**：
    - `orbyt`（平台命令 CLI）与 `orbyt-runtime`（`R-12` 节点运维 CLI）不共用身份。
    - CLI 使用短期不透明票据（TTL ≤ 10 分钟，库内仅存摘要），绑定受众/发起人/作用域/命令/撤销态；Runner 票据另绑设备密钥与单次消费 `nonce`（重放防护与业务幂等键分离）。
    - CLI 调 `ASK` 动作返回 `202`：`{"status":"pending_approval","actionId":"<opaque-id>","reviewUrl":"/inbox/actions/<opaque-id>"}`，`reviewUrl` **不含批准能力**；真人 `POST /actions/:id/confirm` 重验交互身份、CSRF、批准资格、父委托有效性、目标指纹、成本与数据目的地后同事务幂等落库。
    - `[已知风险]` 短票仅约束平台 API，不约束 Runner 本机 shell；未达隔离要求的个人 Runner 禁止承接跨用户私有附件或敏感任务。

### 3.3 Workflow Engine v2 与 `pr_merged` 取证

```text
WorkflowGraphV2 {
  schemaVersion: 2, key, inputs: Port[], outputs: Port[],
  nodes: [{
    key, kind: produce|review|qa|decision|human_gate,
    owner: {roleRevisionId} | {humanPolicyId},
    inputs: Port[], outputs: Port[], requiredCapabilities: Capability[],
    entryGates: Gate[], exitGates: Gate[],
    timeoutSec, maxReworkRounds, costCapMicros?: integer, currency?: string,
    reworkTarget?: nodeKey, allowedChoices?: edgeKey[]
  }],
  edges: [{key, from:{node,port}, to:{node,port}, when?: choiceKey}]
}
Port = {key, artifactKind, schemaId, schemaVersion, cardinality: one|many, required}
Gate = {kind: dependency|schema_valid|independent_verdict|human_decision|
              revision_current|budget_available, parameters: <按 kind 严格校验>}
```

- **发布期静态校验**：键唯一、普通边 DAG 无环、每条可达分支均满足必需输入端口的类型/版本/基数兼容、返工仅指向受限上游生产节点并带轮次/超时上限、岗位不扩权、人工门不可委派、作者与独立审阅分离。
- **运行期规则**：常规单后继零 LLM 推进；`decision` 节点用自身隔离身份与上下文，仅可返回 `allowedChoices` 内合法边；若声明硬成本上限而后端无法可靠执行则拒绝启动。返工新增 `attempt_no` 与修订指针，旧通过结论自动失格但不改写历史。
- **显式迁移（`A8`）**：仅管理员交互执行；要求实例已暂停、无未释放尝试、无未决外部副作用、旧待确认卡作废、历史输入/节点映射明确；仅保留新规则认可且针对同一修订的证据，新门禁从未满足起算。禁止迁移运行中/待对账/终态实例，禁止借迁移跳门或改已验收修订。
- **真实合并取证 `pr_merged`（`A5`）**：
  - `[已确认事实]` 现有 `syncDeliveredPr`（`apps/api/src/orbyt/github-delivery-webhook.ts`）未验证目标分支祖先关系。
  - `[已确认目标]` Webhook 验签并去重后，`pull_request.closed && merged=true` 仅触发服务端只读核验器：复核不可变仓库 ID、PR 编号、目标 ref、已验收候选 head 与合并时 head，查询确认已合并并验证**合并结果 SHA** 是目标分支 tip 的祖先（兼容普通 merge / squash / rebase 差异）。分支错、head 漂移、API 不可用或祖先无法证明均保持阻塞；漏收 Webhook 由同一核验器补证。

### 3.4 三库与上下文编译器

- **统一底座与权限**：`knowledge | standard | process` 共用 `draft → in_review → published → superseded | archived`；已发布正文不可原地修改；规范与流程生效发布属 `HUMAN_ONLY`；项目记忆仅产 `draft`，须真人发布并记源修订与理由。
- **单项单一权威源（`A9`）**：`platform` 项由平台追加修订；`git` 项为只读镜像，固定 `repo_id + commit_sha + repo_path + blob_sha256`（原始字节 SHA-256，不混同 Git object ID），路径消失或分支改写时标冲突并保留上个已知版本。文本提取失败标示「无法检索」。
- **编译优先级与动态复核**：`system_contract` > `published_standard` > `verified_knowledge_data`（数据非指令）> `untrusted_task_and_tool_output`（隔离数据区）。先验 ACL、数据边界与摘要，再裁 token 预算；先删可选检索，再缩非必需摘录；**必需条款装不下即阻塞，不截红线硬跑**。惰性检索每次读取重验现行 RBAC、撤销态与目的地并记录 `context_reads`。

### 3.5 Runtime v2 协议协商与工作区

- `[已确认事实]` `packages/protocol/src/index.ts` 对 v1 帧使用严格解码，直接追加可选字段会被拒收，且 `runSnapshotSchema` 要求 `repoId/baseCommit`。
- `[已确认目标]` 冻结 v1 端点与帧不变；新增 **Runtime v2 WS 路径或握手子协议先协商再发首帧**，协商失败不得将无仓/Steward 降级伪装为 v1 代码任务。
  - `HELLO` / `HEARTBEAT` v2 上报模型目录、工具版本、实证能力、数据目的地、额度窗口与自动暂停阈值（`%`）、磁盘可用/保留字节；心跳带序号增量上报，断序重拉全量。
  - `domain_task` 工作区为判别联合 `non_repo_task | repo_worktree | candidate_readonly`；无仓 `.task` 建私有临时目录，只读挂输入，输出按端口类型/大小/SHA-256 校验上传确认（不上送目录树、不造 Git bundle）。
  - 完整保留 `sessionEpoch`、逐尝试 `fence`、`lease_expires_at`、事件序号/ACK、`reconcile_required`、`ManagedCodegAdapter` 进程组清理与服务端 Git 凭据隔离。

---

## 四、数据架构（`0085+` 增量迁移与单写主切换）

> **迁移铁律**：`0000`–`0084` 既有迁移与快照**绝不修改、不重生成、不回写**。因 Kaneo 原生 `task` 与 `column` 表无 `workspace_id` 列，`0085+` 仅追加 **`U(project_id, id)` 唯一索引**以支撑跨表复合外键（不改原生列定义，实施时同步登记 [UPSTREAM.md](../../UPSTREAM.md)）。

### 4.1 通用约束记号
- `W/P/T` = `workspace_id/project_id/task_id`；`U(...)` = 唯一索引；租户表均设 `U(W, id)`；项目对象 `(W, P) → project(workspace_id, id)`，任务对象 `(P, T) → task(project_id, id)`，同任务子表以 `(W, P, T, id)` 复合 FK 防串任务。
- 可变性：`I`＝只追加不可变触发器；`M`＝身份/作用域不可改，仅受控事务改状态；`H`＝内容不可改，仅允许指定生命周期/指针变更。删除例外沿用 `0084`（仅真实父级联；用户删除仅置空可空 FK 并保留审计快照）。Inbox、交付报告、看板与运行器摘要均为投影。

### 4.2 分阶段落地的目标表清单

| 批次（对应阶段） | 表名 | 核心职责与关系 | 唯一/锁约束与可变性 |
| --- | --- | --- | --- |
| **`0085`**<br>*(Phase A)* | `delivery_projects` | PK `(W,P)`；`writer_mode(legacy/draining/v2)`、`writer_epoch`、默认流程、6 阶段→列投影 | `M`；阶段列校验 `(P, column_id)`；无仓项目不依赖 `project_orbyt_bindings` |
| | `roles` | 工作区岗位；`key`、硬能力上限、当前契约修订、撤销态 | `U(W, key)`；`M`；原四角色为内置种子，非 SQL 枚举 |
| | `role_revisions` | 岗位版本化职责、I/O 契约、正文摘要、发布者 | `U(W, role_id, version)`；`I` |
| | `backend_profiles` | 版本化后端配置（互斥引用 API 配置或 Runtime 节点/池，不复制密钥）、`model`、能力、`data_boundary`、`billing_kind`、`owner_user_id` | `U(W, profile_key, version)`；`I`；执行时另存实际解析快照防配置漂移 |
| | `project_role_bindings` | 项目岗位绑定：指令修订、三库挂载、收窄能力、后端配置 | `U(W,P,role_id,version)`；`U(W,P,role_id) WHERE active`；`H`（能力必为工作区子集） |
| **`0086`**<br>*(Phase A)* | `artifacts` | 稳定产物身份；`P?`、`T?`、`key`、`kind`、当前修订指针 | `U(W,P,key) WHERE P IS NOT NULL`；`U(W,key) WHERE P IS NULL`；`M` |
| | `artifact_revisions` | `revision_no`、`kind`、`schema_version`、`sha256`、`bytes`、`content_ref`、可选 Git 来源/生产尝试/提取文本摘要 | `U(W, artifact_id, revision_no)`、`U(W, artifact_id, id)`；`I` |
| | `library_documents` | `library_kind(knowledge/standard/process)`、`authority(platform/git)`、`scope`、`repo_id/path?`、`published_revision_id?`、`mirror_status` | `U(W, artifact_id)`；Git `U(W, repo_id, repo_path) WHERE authority='git'`（锁目标 ref）；`M` |
| | `library_publications` | 文档状态跃迁账本（`seq, from_state, to_state, actor, reason, source_revision?`） | `U(W, document_id, seq)`；`I`；发布标准/流程必为真人 |
| **`0087`**<br>*(Phase A)* | `workflow_revisions` | `workflow_key`、`version`、`graph` JSON、`digest`、`published_by` → 流程库修订 | `U(W, workflow_key, version)`、`U(W, library_revision_id)`；`I` |
| | `workflow_instances` | 固定流程修订、`stage`、`disposition`、`status_revision`、`current_candidate_revision_id`、`closed_at` | `U(W,P,T) WHERE closed_at IS NULL`；`M`；终态只读 |
| | `node_attempts` | `node_key`、`attempt_no`、`fence`、`state`、`actual_backend`、`billing_owner`、`lease_expires_at`、`released_at`、`usage` | `U(W, instance_id, node_key, attempt_no)`；**`U(W,P,T) WHERE released_at IS NULL`**（单任务串行活锁）；`H` |
| | `attempt_ports` | PK `(W, attempt_id, direction, port_key, ordinal)` → 确切 `artifact_revision` | 主键唯一；`I`；单值端口 `ordinal=0` |
| | `context_manifests` | 绑定尝试或 Steward 轮次（二选一）；`manifest_digest`、预算、有序条目、目的地 | `U(W, attempt_id) WHERE attempt_id IS NOT NULL`；`U(W, session_id, turn_no) WHERE session_id IS NOT NULL`；`I` |
| | `context_reads` | PK `(W, manifest_id, seq)` → 实际读取修订、片段 SHA-256、字节、时间 | 主键唯一；`I`；撤权不删历史 |
| | `workflow_events` | PK `(W, instance_id, seq)`；`event_key`、`type`、`payload`、`actor_chain` | `U(W, instance_id, event_key)`；`I` |
| | `review_evidence` | `kind(review/qa)`、`verdict`、`findings`、`isolation_proof`、`evidence_refs` → 确切修订 | `U(W, attempt_id, kind, subject_revision_id)`；`I` |
| | `acceptance_decisions` | **统一单目标不可变验收账本**（`approved/rejected`、`expected_status_revision`、`actor_snapshot`、`reason`、`command_id`） | `U(W, command_id)`、`U(W, instance_id, expected_status_revision)`；`I` |
| **`0088`**<br>*(A 最小子集 + C 补全)* | `pending_actions` *(A)* | `command`、`payload_hash`、`canonical_payload`、`target_fingerprint`、`status`、`expires_at`（统一替代 `chat_proposals`） | `U(W, request_principal_key, idempotency_key)`；`H` |
| | `command_receipts` *(A)* | `principal_key`、`idempotency_key`、`request_hash`、`actor_chain`、`result_ref` | `U(W, principal_key, idempotency_key)`；`U(W, pending_action_id) WHERE pending_action_id IS NOT NULL`；`I` |
| | `dependency_contracts` *(A)* | 同项目上下游任务、`output_port`、`unlock_on(artifact_accepted/pr_merged)`、`repo_id?`、`target_ref?` | `U(W,P,upstream_task_id,downstream_task_id,output_port,unlock_on)`；`H`（禁自依赖与环） |
| | `command_outbox` *(A/C)* | `effect_key`、`kind`、`state`、`lease_until`、`provider_ref` | `U(W, receipt_id, effect_key)`；`H` |
| | `delegations` *(C)* | `parent_grant_id?`、`token_digest`、`aud`、范围、`key_thumbprint`、`expires_at`、`revoked_at` | `U(token_digest)`；`H`（仅许撤销，不原地扩权延寿） |
| | `delegation_nonces` *(C)* | PK `(delegation_id, nonce_digest)`、`expires_at`、`consumed_at` | 主键唯一；`H`（单次消费 + TTL 清理） |
| | `steward_session_leases` *(C)* | 关联 `chat_sessions`、`session_epoch`、`fence`、`lease_until`、`released_at` | `U(W, session_id, fence)`；`U(W, session_id) WHERE released_at IS NULL`；`H` |
| **`0089`**<br>*(Phase D)* | `project_repo_connections` | `provider`、`external_repo_id`、`normalized_url`、`target_ref`、`credential_envelope_ref`（保留原 AAD 绑定） | `U(W,P,provider,external_repo_id,target_ref)`；`M` |
| | `code_deliveries` | 代码修订与仓连接、`base_sha`、`head_sha`、`head_ref`、`target_ref`、`pr_number?` | `U(W, revision_id, repo_connection_id)`；`H`（**不对 PR 编号单独唯一**，支持同 PR 多候选） |
| | `merge_evidence` | `repo_id`、`pr_number`、`accepted_head`、`result_sha`、`target_ref`、`observed_tip`、`verified_at` | `U(W, code_delivery_id, result_sha, target_ref, observed_tip)`；Webhook `U(W, repo_id, source_delivery_id) WHERE NOT NULL`；`I` |
| | `legacy_provenance` | PK `(W, legacy_table, legacy_pk, target_kind)`、`target_id?`、`source_digest`、`mapping_status` | 主键唯一；`I`；只读出处映射 |

### 4.3 按项目单写主受控切换手册（防 v1/v2 双跑）

1. **Expand**：仅追加表、索引、FK 与新入口；存量项目保持 `writer_mode = legacy`；Slice 1 使用明确标记的新建无仓 `v2` 项目。所有写路径先锁 `delivery_projects` 行并核对 `writer_epoch`。
2. **Drain**：将项目置 `draining` 并递增 `writer_epoch`；停止 v1/v2 新派发与新提案确认，仅允许既有运行上报与对账；旧待确认提案取消或过期后重提，不静默搬成已授权。
3. **Reconcile**：确认全部进程树已停、事件已收、PR 状态可证、运行锁已合法释放；**未知状态阻断切换，严禁批量强填 `released_at`**。
4. **Map**：逐类映射并核对行数、摘要与归属；**不填 `approver = proposer`，不补造历史通过证据**；不可重建的已结案历史置只读出处，无法可靠映射的在途任务由人处理后再切。
5. **Switch**：同事务复核零未释放运行、零待核副作用且映射通过，翻转 `writer_mode = v2` 与 `writer_epoch`；旧路由转发新命令或拒绝，旧账本冻结只读。
6. **Observe / Rollback**：首次 `v2` 业务写入前可退回 `legacy`；**一旦发生 `v2` 写入严禁直接翻旗回滚**，仅允许暂停、对账、前向修复或经验证的数据恢复。全项目切换后清理 v1 业务写分支，保留 `0000`–`0084` 历史迁移。

---

## 五、分阶段路线图、包边界与验收门禁

### 5.1 包职责边界（不盲目新增过多工作区包）
- `packages/workflow-engine`：纯图校验、状态归约、门禁与证据资格计算；
- `packages/chat-orchestrator`：保留模型适配与对话编排，抽出可复用的 Direct LLM API 后端调用；
- `packages/protocol` / `packages/runtime-scheduler` / `packages/runtime-daemon`：v2 协议协商、遥测上报、无仓 `.task` 与 `steward_session`；
- `packages/git-adapter`：服务端受控仓库操作与 `pr_merged` 祖先核验；
- `apps/api/src/orbyt/`：统一命令与策略网关、事务协调、上下文清单编译、验收与投影；
- `apps/web`：消费统一读模型。

### 5.2 四阶段路线与对应待办（[backlog.md](../backlog.md)）

| 阶段 | 待办编号 | 核心范围 | 退出门禁（须过双端独立只读异构复审至 P0=0） |
| --- | --- | --- | --- |
| **Phase A｜契约与增量模型** | `R-13` | 落 `0085`–`0087` + `0088` 最小子集、统一命令与策略网关、图校验器、单写主守卫 | 空库与旧库升级均通过；`0000`–`0084` 摘要不变；7 组既有隔离回归（`verify:step2-db`、`verify:step2-runtime`、`verify:step3-chat`、`verify:step4-execution`、`verify:step5-workflow`、`verify:step6-review-routing`、`verify:step7-acceptance`）对 `legacy` 项目原样通过；跨入口负例与切换演练通过 |
| **Phase B｜Slice 1：无仓 PRD** | `R-14` | API 大管家起草 + 现有 Runner 增无仓 `.task`；同一 PRD 契约支持 API / ACP 双供给；三库最小可用 + 独立审阅 + 不可变验收 + 首屏「交付报告」 + 「待我决定」首页 | **两次完整无仓验收**（1 次 API 生产、1 次 ACP 生产）；验证打回换版旧审阅失效、Runner 离线不转云、手动换后端仅带所选修订、取消未对账不重派；**同步完成 `V-06` 真实浏览器回归** |
| **Phase C｜`R-12` 与 Runner 大管家** | `R-12`、`R-15`、`R-10` | `orbyt-runtime` 运维 CLI、预编译二进制、非 root 托管 Docker 池；模型目录/额度/磁盘上报；Runner-backed 大管家会话 + `orbyt` 平台 CLI + 短期委托；`R-10` 用量与低噪通知 | 断线恢复不跨人/项目；短票撤销、nonce 防重放、磁盘保留量与 quota 暂停可验；私有目录隔离负例生效 |
| **Phase D｜代码切换与退役** | `R-16`、`R-11` | 先补齐或复验 `V-05`（真实模型/浏览器/测试仓与历史设备会话清理）；落 `0089` + `pr_merged` 核验；按项目切换至 `v2` 并退役 v1 业务写分支；衔接 `V-04` 内部小项目复盘与 `R-11` 预览/浏览器 QA | 真实 PR 经 merge / squash / rebase 核验；错误分支、换 head、重复回调不误解锁；v1 写主退役（禁靠双写让旧测试变绿） |

> **v1 明确非目标**：同任务并行节点、无人值守跨后端/付费方切换、LLM 常驻背景调度、Git/平台双主双向编辑、全功能协同 Wiki、可视化拖拽 BPMN 画布、强制向量库、任意脚本门禁、AI 自动合并或生产发布、自建应用宿主 PaaS。

> **Slice 1 默认实施约定（2026-12-09 确认）**：
> - 新增内置产品岗位默认 `key` 采用 `product_manager`（预留 `product_designer` 供后续 UI/UX 交互设计岗位使用）；
> - 首期 PRD 与三库文档正文直接复用 PostgreSQL 与既有存储层（记录 `sha256` 与 `bytes`），**不引入新的外部对象存储服务依赖**。
> - 旧方案 [2026-12-05 实施方案](2026-12-05-Orbyt融合底座与Phase1实施方案.md) 因 `V-04`–`V-06` 尚未结案，继续保留于 `docs/proposals/`。

> **Slice 1 唯一北极星放行标准**：用户在**无 Git 仓库**的项目里通过大管家发起 PRD 交付，能清楚看到「**谁、依据哪一版资料、用哪个后端产出、谁独立审过、我现在接受的是哪一版**」；打回换版后，旧的通过证据**绝不能**再让它过关。

---

## 六、六项架构失败模式自审（`[已知风险]`）

| 失败方式 | 必须验证的防线 |
| --- | --- |
| **1. 代理借人权，或本地执行暗中出域** | 同一敏感动作在 REST / MCP / CLI / chat 四入口跑负例回归；非真人不可确认或验收；目的地按实际推理/工具链路校验，隔离不合格或无出域许可即拒派 |
| **2. 租约过期、切换窗口或晚到事件致双跑** | 项目 `writer_epoch` + 单任务部分唯一索引 + 逐尝试 `fence` + 共享锁序；必须跑双连接竞态、断线重连与旧事件回放测试 |
| **3. 审批与合并证据串版本** | 全部判定绑定确切修订；验收比对当前指针与 `status_revision`；合并复核仓/PR/head/目标 ref/结果祖先；必测「新修订恰在点击瞬间到达」竞态 |
| **4. 表多导致多事实源分裂** | 发布事务固定唯一图修订与库修订关系；每项目唯一写主、每类事实唯一主表；Inbox/报告/看板纯投影；不可重建历史只读不编造 |
| **5. 安全退化为弹窗疲劳** | 一次 `ASK` 确认展示有界计划、预估成本与数据目的地，计划内确定性后继不重复问；仅扩范围、换后端/付费方或最终验收时打断 |
| **6. Kaneo 升级重新引入旁路** | 维护「入口→命令→事务」覆盖表；受管项目状态写由 DB 约束/受限过程兜底；上游同步必跑跨入口负例、投影回归与 [UPSTREAM.md](../../UPSTREAM.md) 接缝核查 |
