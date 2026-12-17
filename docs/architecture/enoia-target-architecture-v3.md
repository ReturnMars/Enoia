---
verified: 2026-12-17
---

# Enoia 目标总体技术架构设计方案（v3 · 对齐产品 5 列/16 份规范全景图）

> **文档性质与口径声明（2026-12-11 总审定稿 · [ADR 0016](../decisions/0016-采用P0前置架构任务锁定P1业务任务及快捷直入通道分层调度.md) · [ADR 0017](../decisions/0017-取消独立人工Gate2收口为确定性门禁加代码审查自动合并与测试左移.md) · [ADR 0018](../decisions/0018-冻结0000至0088迁移并以0089起增量表与绞杀者模块承载v3底座.md)）**
> - 本文为 **Enoia 已确认目标总体技术架构（v3）**，在 [2026-12-10 v2 修订评审稿](../records/261210/Orbyt-目标总体技术架构设计方案.md) 之上，完整对齐了 2026-12-11 确认的 [研发全流程与任务池全景图](../records/261211/Orbyt研发全流程与任务池全景图.html) 与 [技术架构设计深度全景图](../records/261211/Orbyt技术架构设计深度全景图.html)。本架构同时作为公司现行通用规范 [S2-04 技术栈、中间件与部署架构规范](../engineering/standards/S2-04-ta-deploy-nfr-spec.md) 的**一号实战样板**。
> - **现状与目标区分**：本文描述已确认的 M1–M3 目标架构（尚未进入 M1 编码实施）；当前仓库已实现的代码现状见 [架构概览（README）](README.md)，M1 执行排期见 [Enoia M1 实战任务池包](../proposals/2026-12-11-Orbyt-M1实战任务池与简报样例.md)。全文严格区分 **【已确认事实】**、**【已确认目标】** 与 **【演进建议】**。

---

## v2 → v3 核心升级速览（对齐 2026-12-11 产品新框架）

> 在 **底座不动**（模块化单体、PG 单库+Outbox、自建 MinIO `DocChunk`、2C2G `frps`+个人主机 `frpc`、30s 心跳/2m 超时/显式 `STOP`+`fence`+`worktree` 三层防冲突、不做 Agent 点对点互聊）的前提下，本次 v3 完成以下 **6 项架构升级**：

| 编号 | 12-10 v2 原口径 | 12-11 产品新全景图与讨论升级 | v3 架构落地方式 |
| --- | --- | --- | --- |
| `V3-01` | `Task` 仅分 `l5_exec / gate / bugfix`，无显式 P0/P1 分层 | **分层任务池与依赖锁**：架构派生的 **P0 前置架构任务**（脚手架、中间件封装）最高优，就绪后解锁 **P1 L5 业务任务**；另支持 **T1/缺陷快捷直入任务池**（跳过 Stage 1–2） | `tasks` 新增 `task_tier`（`P0_ARCH / P1_BIZ / SHORTCUT`）与 `blocked_by_p0` 依赖锁；`TaskBrief` 装配器支持 P0 底座简报与 P1 L5 简报两类模板 |
| `V3-02` | Gate 1 通过后仅拆前后端研发任务；测试滞后至联调后 | **Gate 1 放行双驱动（测试左移）**：审核通过后不等研发完成，**同步并行派发「测试质检 Agent」生成测试用例初稿（`S4-01`）** | `gate1.approved` Outbox 事件双订阅：① `task-flow` 按 `G1-01` 拆 P0/P1 任务；② `quality-release` 并行触发 `S4-01` 用例初稿生成 |
| `V3-03` | 保留独立人工「Gate 2 联调与 CR」节点，Test 门禁校验 Gate 2 | **按新图收口**：取消独立人工 Gate 2；**代码审查 Agent（`S3-03`）** 独立校验规范/安全/契约与子任务闭环 → **全绿自动合并** → 直接解锁 `Test` 环境，转入测试质检自动化回归 + 人工页面走查（`S4-02`–`S4-04`） | `review` 模块对齐为独立代码审查 Agent 门禁与自动合并适配；环境门禁统一为 `Test(研发合并) → Staging(质量100%) → Prod(质量+UAT)`；高风险 L5 仍保留 `requires_human_check=true` 人工把关 |
| `V3-04` | 仅有自动派发与 `Failed` 状态 | 显式要求 **AI 自动路由 + 人工指派/接管** 双模式、全链路过程留痕，以及 **AI 异常预警**（歧义阻塞或单测/CR 多次失败转人工） | `dispatch` 补齐 `dispatch_mode`（`auto / manual_assign / human_takeover`）与统一 **`TaskAlert`** 异常预警流 |
| `V3-05` | 仅提“三层技能”，无标准规范编号与扩展岗位槽位 | 固化 **16 份人机共用规范编号与技能 ID**（`S1-01`–`S4-05`、`G1-01`），执行集群 4 大主力岗位外预留 **可扩展 Agent 节点**（安全/压测/文档） | `knowledge` 规范表结构化 `spec_code / skill_id / mount_scope`；`AgentRegistry` 按能力标签 `role_capabilities` 支持水平扩展任意岗位 Agent |
| `V3-06` | 仅有概念 ER，缺物理 DDL 与全量 API 契约 | 遵循今日“技术架构做到位试金石”：做到可零追问直接开工 | 配套在 Step 2–5 补齐 Enoia 工程实施规范 v2、`0089+` 物理表 DDL、v2 全量 API/事件契约与 M1 P0/P1 任务包 |

---

## 0. 一页速览（Executive Summary）

### 0.1 核心战略
- **【已确认事实】** 现有仓库已完成 Phase 1–2、AI-Native Phase A 与 Phase B（`R-14` 无仓 PRD 闭环）本地检查点，沉淀了可靠的反连通信、调度租约、不可变版本与安全鉴权底座（见 [AGENTS.md](../../AGENTS.md) 与 [architecture/README.md](../architecture/README.md)）。
- **【已确认目标】** 上层流程与体验 100% 向产品新全景图对齐（**业务三件套 → 技术架构 → Gate 1 人工评审 → 分层任务池与调度监控 → Agent 执行集群与交付闭环**），底层最大限度复用现有仓库硬核底座。

### 0.2 核心架构决策总表（v3）

| 维度 | 拍板方案（已确认目标） | 一句话理由 |
| --- | --- | --- |
| **边界与部署** | 核心协同/流程/门禁/任务池/规范库自建；代码交付与部署走适配器（首期支持本地 Git `worktree` + 手工发布台账）；MVP 沿用 **2C 2G 公网云机（`frps`）+ 个人主机 `frpc` 穿透**，后续无痛迁独立 4C 8G+ 节点 | 隔离易变外部 CI/CD 依赖，贴合真实起步主机与本地代码环境 |
| **总体拓扑** | **控制面与执行面分离**；控制面采用**模块化单体**；执行面双供给（云端 LLM API + 端侧主动出站 WSS Worker）；**不做 Agent 间点对点互聊**，改在建单/拆单时由 `G1-01` 装配 **`TaskBrief` 快照** | 穿透内网 NAT；50 人规模拒绝微服务税；`TaskBrief` 消除执行端乱扫代码和互聊失控 |
| **领域主干** | `Project → ProjectWorkspace / CatalogNode (L1–L5) → Task (P0_ARCH / P1_BIZ / SHORTCUT) → TaskDispatch (1:N)` + `AgentRegistry` + `TaskAlert` + `SpecSkill (16 份规范)` + 可选 `DeliveryBatch` | 严格对齐 L5 原子粒度、P0 锁 P1 盖房子模型与快捷通道，零 1:1 冗余表 |
| **调度、CR 与防冲突** | 公共任务池 + 查 `AgentRegistry` 空闲槽位 + PG 事务独占锁 + 递增 `fence` + **AI 自动路由 / 人工接管** + **30s 心跳 / 2m 超时（含启动宽限期）** + **显式 `STOP` / `fence` / `git worktree` 三层防冲突**；端侧确定性校验全绿后由 **独立只读代码审查 Agent（`S3-03`）自动合并**，失败返工 ≤2 次后触发 **AI 异常预警**转人工 | 兼顾单 L5 高频自动化流转与防代码撞车底线，异常不静默卡死 |
| **测试左移与发布** | **Gate 1 放行即并行触发测试质检 Agent（`S4-01`）生用例初稿**；代码合并即解锁 **`Test`** 并跑自动化接口/权限/幂等/性能回归 + 人工页面走查（失败一键转缺陷回流任务池）；分环境推进 **`Test → Staging(质量100%) → Prod(质量+UAT)`** | 缩短研发到提测等待周期，精准按模块范围做质量与发布门禁 |
| **存储与中间件** | **PostgreSQL 单库**（`(workspace_id, project_id)` 联合索引 + 流水表按月原生分区）+ **自建 MinIO**（不可变原文 + **按 H2 章节独立分块 `DocChunk`**，支持 `.md`/`.docx`/`.pdf`）+ **事务发件箱（Outbox + DLQ）** | 20 项目心跳仅约 `10 QPS`，暂不上 Kafka、分库分表与向量库；分块存储防 50 万字大 PRD 拖垮 IO 与上下文 |
| **安全与治理** | **确定性硬权限**与提示词软规范分离；**Gate 1 架构评审、高风险 `requires_human_check=true` 任务、质量准出、Staging/Prod 发布与回滚登记**强制走 `HUMAN_ONLY` 真人交互会话；全链路项目 RBAC + 本机目录白名单 | 提示词不可代替后台权限门禁，高风险决策始终由真人兜底 |

### 0.3 本期明确非目标（Non-Goals）
- ✗ 不在调度主链路引入 Kafka（如“每项目建 Topic / 分 Partition”），不提前做分库分表，不拆多微服务。
- ✗ 不做多 Agent 点对点自由互聊（延续 `ADR 0002`）。
- ✗ 不保留独立的“每条 L5 手工 Gate 2 联调 CR”冗余人工关口（已按 12-11 产品新图收口为代码审查 Agent 自动合并 + 测试质检回归与人工走查）。
- ✗ 不自建镜像构建集群或 K8s 发布编排引擎（仅作门禁控制面与适配器；托管 Docker Worker 池为 M3 弹性能力）。
- ✗ 不支持外部业务方/供应商独立登录（首期内部代录入诉求与 UAT）。
- ✗ 不允许原地覆写正式文档版本、热改在途工作流实例、静默转云消耗团队额度或在未隔离工作区双跑同一本地代码目录。

---

## 1. 业务背景、系统画像与首期约束

### 1.1 系统边界划分
| 归属 | 覆盖范围 | 首期形态 → 未来演进 |
| --- | --- | --- |
| **系统内自建** | 项目与 `ProjectWorkspace`（大工程分包/前端路径）；`CatalogNode` L1–L5 能力矩阵（CSV 导入、`requires_human_check`）；知识库不可变版本与 `DocChunk` 拆章；16 份 `SpecSkill` 规范库与三层挂载；Gate 1 评审与双驱动拆单；P0/P1/快捷分层任务池、调度监控与 AI 异常预警；`AgentRegistry` 注册与可扩展槽位；独立代码审查 Agent 门禁；测试左移场景库与缺陷回流；分环境发布门禁台账 | 按 M1–M3 渐进交付 |
| **适配器外接** | ① **工作区与代码交付**（`git worktree` 隔离、Diff 收集、自动/人工合并）；② **构建与部署回滚**（CI/CD 触发、镜像归档与回滚） | ① 本地 Git `worktree` → 复用/扩展 GitHub、GitLab、Gitee；② 手工版本/回滚台账 → 对接 GitHub Actions / GitLab CI / Jenkins / ArgoCD |
| **首期不做** | 外部业务方独立账号、自建 K8s 调度集群、多 Agent 点对点互聊、纯图片 PDF 重型 OCR 集群 | 达到量化阈值后再按 Outbox 接缝平滑扩展 |

### 1.2 量化规模假设与流量画像（【已确认目标】）
- **首期基线**：并行项目 **10–20 个**（预留向 **100+ 项目**平滑扩展）；活跃成员 **50 人以内**；每项目活跃执行槽位 **5–15 个**（总活跃执行端 50–300 个）；单份超大 PRD **最高 40–50 万字**（纯文本约 `1.5 MB`，首批支持 `.md`/`.docx`/`.pdf`）及数 MB 级原型/表格附件。
- **流量算术实证**：
  - 首期心跳峰值：`20 × 15 ÷ 30s = 10 QPS`；5 倍扩量（百项目）心跳峰值：`100 × 20 ÷ 30s ≈ 67 QPS`；
  - Web 页面读写与状态跃迁（50 人团队）：常态 `< 20 QPS`，突发 `< 100 QPS`。
- **架构结论**：Enoia 是典型的 **「低并发、长耗时（单任务分钟至小时级）、高状态一致性、单文档大体积」** 编排平台，严禁照搬高并发电商/秒杀的微服务+Kafka 重型架构。

### 1.3 真实网络拓扑与首期运行约束（【已确认目标】）
- **公网中转起步拓扑**：MVP 沿用现有 **2C 2G 公网云机（`frps`）+ 个人主机（控制面 / PG / 自建 MinIO + `frpc` 穿透）**；服务配置全标准化，内测稳定后平滑迁移至独立 **4C 8G+ 干净公网节点**（见 [backlog.md](../backlog.md) `D-05`），应用代码零改动。
- **端侧出站反连**：员工本机处于 NAT 内网后，端侧 Worker 统一采用 **主动出站 WSS 长连接** 注册上线、30 秒心跳保活、领任务、接 `STOP` 指令并经受控 HTTPS 上传大包至 MinIO。

---

## 2. 总体分层架构与核心拓扑（v3）

```mermaid
flowchart TB
    subgraph Client["第 1 层：使用端 (浏览器)"]
        WEB["Enoia 极简 Web 壳 (我的任务 / L1-L5矩阵 / 知识库与16份规范 / 分层任务池监控 / 质量与发布 / 右侧问Agent)"]
    end

    subgraph Edge["公网入口中转 (MVP：2C 2G frps；后续直切独立 4C 8G+ 节点)"]
        FRP["HTTPS / SSE / WSS 公网入口"]
    end

    subgraph ControlPlane["第 2 层：控制面 — 模块化单体大脑"]
        GW["入口与安全网关 (鉴权 / 项目RBAC / 四级策略网关 / 幂等 / trace_id)"]
        subgraph BizDomains["内聚业务域 (逻辑隔离 · 共享 PG ACID 事务)"]
            M_CAT["目录与工程域 (L1-L5矩阵 / ProjectWorkspace)"]
            M_KB["知识与规范域 (DocVersion / DocChunk / 16份SpecSkill)"]
            M_TF["任务与流程域 (Gate 1 / G1-01拆单 / P0锁P1 / 快捷通道 / TaskBrief)"]
            M_QR["质量与发布域 (S4-01左移用例 / 缺陷回流 / Test-Staging-Prod台账)"]
            M_CH["对话编排域 (右侧问Agent / ASK提案 / 双层模型)"]
        end
        subgraph RuntimeLayer["注册、调度、审查与连接层"]
            REG["Agent 注册中心 (AgentRegistry：4+2岗位标签 / 槽位 / 30s心跳)"]
            SCHED["调度与预警引擎 (P0优先 / AI路由+人工接管 / 2m超时 / STOP / TaskAlert)"]
            REV["审查与门禁域 (确定性校验核验 / S3-03代码审查 / 子任务拦截 / HUMAN_ONLY)"]
            OUTBOX["事务发件箱 Worker (拆章 / gate1.approved双驱动 / 预警 / DLQ)"]
            WSGW["WSS 长连接网关 (注册 / 心跳 / START / STOP / 事件流)"]
        end
        ADAPT["外部适配槽 (LocalGitWorktree + GitHub / LLM API + SSRF / 未来CI-CD)"]
    end

    subgraph Storage["第 3 层：数据存储层"]
        PG["PostgreSQL 单库 (联合索引 / 流水表按月分区 / Outbox + DLQ)"]
        MINIO["自建 MinIO (不可变原文 + H2章节DocChunk + Diff与产物包)"]
    end

    subgraph ExecCluster["第 4 层：执行面 — 4+2 Agent 集群与人工协同"]
        AG_DEV["研发实现 Agent ×N (P0搭架 → P1填空 · 本地 worktree · 单测/CI)"]
        AG_CR["代码审查 Agent (独立只读会话 · S3-03 · 全绿自动合并)"]
        AG_QA["测试质检 Agent (Gate 1左移生用例S4-01 · 合并后自动回归)"]
        AG_OPS["构建发布 Agent & 人工协同 (分环境发布回滚S4-05 · 页面走查 · 扩展槽位)"]
    end

    WEB -->|"HTTPS + SSE"| FRP
    FRP --> GW
    GW --> BizDomains
    BizDomains --> PG
    M_KB --> MINIO
    M_TF --> OUTBOX
    OUTBOX -->|"gate1.approved 双驱动"| M_QR
    OUTBOX -->|"任务入池/派发"| SCHED
    OUTBOX -->|"拆章分块"| MINIO
    SCHED <--> REG
    SCHED --> PG
    SCHED --> WSGW
    SCHED --> REV
    REV --> ADAPT
    M_CH --> ADAPT
    WSGW <-->|"主动出站 WSS"| AG_DEV
    ADAPT -->|"独立只读 LLM API"| AG_CR
    ADAPT -->|"用例与回归执行"| AG_QA
    M_QR --> AG_OPS
```

### 2.1 为何保持「模块化单体」与「`TaskBrief` 快照」？
- **模块化单体**：Gate 1 通过时「冻结基线 → 写入 `gate1.approved` 双消费 Outbox」、派发时「查 `AgentRegistry` 空闲槽位 → 抢 `Task` 独占锁 → 建 `TaskDispatch(fence+1)` → 槽位 +1」全部在单次 PG ACID 事务内完成，零分布式事务税；仅当 `.pdf`/`.docx` 拆章解析或长连接规模达到量化阈值时再沿模块接口拆进程。
- **`TaskBrief` 快照替代 Agent 互聊**：建单/拆单时由控制面一次性聚合 `ProjectWorkspace`（仓库地址、工程包树、前端路径）、目标 L5 关联的 `DocChunk` 章节块、交互原型引用、定稿数据与 API 契约、三层编译技能与必跑校验命令，冻结存入 `Task.task_brief`；上游文档或工程路径升版时精准标脏受影响的未完成任务（`Outdated`），绝不静默热改在跑任务。

---

## 3. 核心领域与数据模型（v3 对齐分层任务池与 16 份规范）

### 3.1 逻辑实体关系图（v3）

```mermaid
erDiagram
    WORKSPACE ||--o{ PROJECT : "owns"
    PROJECT ||--o{ PROJECT_WORKSPACE : "repos & packages"
    PROJECT ||--o{ CATALOG_NODE : "L1-L5 capability matrix"
    CATALOG_NODE ||--o{ CATALOG_NODE : "parent_id"
    CATALOG_NODE ||--o{ DOC : "anchors"
    CATALOG_NODE ||--o{ TEST_CASE : "anchors (S4-01 left-shift)"
    CATALOG_NODE ||--o{ TASK : "spawns P1 L5 tasks"

    PROJECT ||--o{ SPEC_SKILL : "16 specs & 3-tier mount"
    WORKFLOW_TEMPLATE ||--o{ WORKFLOW_REVISION : "versions"
    WORKFLOW_REVISION ||--o{ DELIVERY_BATCH : "pins batch"
    DELIVERY_BATCH ||--o{ TASK : "groups Gate1 -> P0 -> P1"

    AGENT_REGISTRY ||--o{ TASK_DISPATCH : "executes by capability & slot"
    TASK ||--o{ TASK : "P0_ARCH blocks P1_BIZ"
    TASK ||--o{ TASK_SUBITEM : "subtasks (CR merge gate)"
    TASK ||--o{ TASK_DISPATCH : "1:N dispatches & retries"
    TASK ||--o{ TASK_ALERT : "ambiguity / retry-limit alerts"
    TASK_DISPATCH ||--o{ TASK_DISPATCH_EVENT : "partitioned (dispatch_id, seq)"
    TASK_DISPATCH ||--o{ CODE_REVIEW_RECORD : "isolated S3-03 CR"
    TASK ||--o{ ACCEPTANCE_DECISION : "HUMAN_ONLY sign-off"

    DOC ||--o{ DOC_VERSION : "immutable raw blob"
    DOC_VERSION ||--o{ DOC_CHUNK : "H2 semantic chunks"
    TEST_CASE ||--o{ TEST_RUN : "auto regression & walk-through"
    TEST_CASE ||--o{ TASK : "spawns SHORTCUT bugfix"
    PROJECT ||--o{ RELEASE_RECORD : "Test / Staging / Prod & rollback"
```

### 3.2 v3 新增/升级核心对象职责（物理 DDL 详设见 Step 3 `0089+`）

| 对象 | v3 关键职责与核心字段边界 |
| --- | --- |
| **`Task`（待执行任务）** | 统一承载全部任务，新增 **`task_tier`** 枚举：`P0_ARCH`（架构派生前置任务：脚手架初始化 / 中间件封装）、`P1_BIZ`（对齐 L5 的业务实现任务）、`SHORTCUT`（技术任务 / 缺陷修复跳过 Stage 1–2 直入池）、`GATE`（Gate 1 人工评审）。核心字段：`catalog_node_id`、`batch_id`、`depends_on`（强支持 `P0_ARCH` 锁定 `P1_BIZ`）、**`task_brief`**（P0/P1 双模板快照）、**`dispatch_mode`**（`auto / manual_assign / human_takeover`）、**`requires_human_check`**（默认 `false`） |
| **`TaskSubitem`（子任务清单）** | 挂在 `Task` 下的细粒度检查项；代码审查 Agent（`S3-03`）执行自动合并前强制校验子任务 100% 闭环，存在未完成子任务则后端强拦截合并 |
| **`TaskAlert`（AI 异常预警）** | 独立预警账本：记录 `alert_type`（`ambiguity_blocked` 歧义阻塞提问 / `ci_failed_limit` 确定性校验超限 / `cr_rejected_limit` 自动 CR 打回超 2 次 / `heartbeat_timeout` 执行端失联）、上下文摘要与处置状态，驱动工作台高亮并转人工介入 |
| **`CodeReviewRecord`** | 演进自 v2 `AIReviewRecord`（底层复用 `review_evidence`）：对应产品 **代码审查 Agent（`S3-03`）** 的独立只读审查证据，绑定 `dispatch_id`、确定性校验摘要、规范/安全/契约检查项与 Diff SHA-256；全绿且无未闭环子任务且 `requires_human_check=false` 时触发自动合并 |
| **`SpecSkill`（16 份规范资产）** | 统一规范与技能主表：记录 `spec_code`（`S1-01`–`S4-05`、`G1-01`）、`skill_id`、`mount_scope`（`role / stage / project_resident`）、不可变 `version` 与反查挂载关系 |
| **`AgentRegistry`** | 复用 `runtime_nodes`，新增 **`role_capabilities[]`** 能力标签集合：支持首批 4 类岗位（`dev` / `cr` / `qa` / `ops`）及未来按需接入的安全扫描、压测、文档生成等扩展 Agent，动态校验在线状态、空闲槽位与 30s 心跳 |
| **`TestCase` / `TestRun` / `ReleaseRecord`** | 支持 Gate 1 通过后由测试质检 Agent 并行左移写入初稿（`S4-01`），明确区分 `automation`（自动化接口/权限/幂等/性能回归）与 `manual_walkthrough`（人工页面走查），失败一键转 `SHORTCUT` 缺陷 `Task` 回流任务池，合并后自动置「待复测」；`ReleaseRecord` 强制校验 `Test(研发合并) → Staging(质量100%) → Prod(质量+UAT)` |

---

## 4. 核心调度、自动 CR、测试左移与防冲突闭环（v3）

### 4.1 端到端任务状态机（v3）

```mermaid
stateDiagram-v2
    [*] --> Waiting : Gate 1 放行按 G1-01 生成 P0 / P1 任务 (装配 TaskBrief)
    [*] --> Queued : T1 技术任务 / 缺陷修复走快捷通道直入池 (SHORTCUT)

    Waiting --> Queued : P0 前置任务或上游依赖全部 Done 解锁入池

    Queued --> Running : 查 AgentRegistry 空闲槽位 (AI自动路由/人工指派) + 事务锁 + Dispatch(fence+1)

    Running --> Paused : 遇歧义提问 (触发 TaskAlert 预警 · 立即释放槽位)
    Paused --> Queued : 人工澄清回复后重新入池

    Running --> NeedCheck : 2 分钟无心跳超时 (记待发 STOP 指令 · 触发预警)
    NeedCheck --> Running : 旧端重连同 fence 存活且未重派
    NeedCheck --> Queued : 确认停机/隔离 worktree 后重派 (新 fence)

    Running --> DeterministicCheck : 研发 Agent 交卷 (先跑编译/typecheck/lint/单测/DB脚本)
    DeterministicCheck --> Queued : 确定性校验失败 (带日志返工 · 计入返工次数)
    DeterministicCheck --> CodeReviewing : 确定性校验全绿 (派生独立只读代码审查 Agent S3-03)

    CodeReviewing --> Queued : CR 未通过或子任务未闭环 (返工次数 <= 2 自动返工)
    CodeReviewing --> AlertHuman : 校验/CR 返工超限 (>2次) 或执行致命报错 (触发 TaskAlert 转人工接管)
    AlertHuman --> Queued : 人工修正/接管后重派或直接提交

    CodeReviewing --> Done : CR 全绿 + 子任务闭环 + requires_human_check=false (自动合并 · 触发测试回归)
    CodeReviewing --> WaitingHuman : CR 全绿 且 requires_human_check=true (高风险项人工把关)
    WaitingHuman --> Done : 真人签批合并
    WaitingHuman --> Queued : 真人打回 (旧评审证据失效)

    Done --> [*]
```

### 4.2 关键机制详解（v3 完整闭环）

1. **P0 前置架构任务锁定 P1 业务任务**：
   - T3 新建项目或涉及新中间件/分包重构的 T2 迭代，Gate 1 放行后 `G1-01` 同时产出 `P0_ARCH` 任务（如“初始化工程脚手架与门禁”、“部署与封装选定中间件”）和 `P1_BIZ` L5 任务；
   - `P1_BIZ` 任务创建后初始处于 `Waiting`，受数据库依赖表显式锁定指向关联的 `P0_ARCH` 任务；调度器对 `P0_ARCH` 赋予最高队列权重；所有前置 `P0_ARCH` 均置 `Done` 后，依赖解锁引擎自动将对应工程模块下的 `P1_BIZ` 任务批量推入 `Queued` 并行开工。
2. **Gate 1 放行并行触发测试左移（`S4-01`）**：
   - Gate 1 通过在同一 PG 事务中冻结 PRD + `S2-01` 数据模型 + `S2-02` API 契约版本，并写入 `gate1.approved` Outbox 事件；
   - 下游双消费者各自幂等消费：① `task-flow` 拆 P0/P1 研发任务并装配 `TaskBrief`；② `quality-release` 立即派发「测试质检 Agent」读取定稿基线提前生成核心测试场景初稿（功能/权限/幂等/性能，区分自动化与人工走查），不等研发编码结束。
3. **AI 自动路由 + 人工指派/接管双模式调度**：
   - 自动派发到个人 Runtime 前，平台须核对本人对当前项目的授权和接单状态。未授权或已暂停接单时，即使有空闲槽位也不得自动派发。该授权不授予其他成员手动派单权限，见 [ADR 0027](../decisions/0027-允许员工按项目授权个人Runtime参与自动调度.md)。
   - 调度器默认按 `task_tier(P0 > SHORTCUT > P1)` + `project_id` 轮转公平算法，结合 `AgentRegistry` 的 `role_capabilities` 与空闲槽位（`active_slots < max_concurrency`）自动派发；单注册端严格串行、多注册端并行，单任务受数据库部分唯一索引保护同一时刻仅 1 活跃派发；
   - 任意时刻负责人可在监控台执行「人工指派至指定人/端」或「人工接管（`human_takeover`）」，系统记录审计并下发 `STOP` 终止原自动执行（若有）。
4. **30 秒心跳 / 2 分钟超时（含启动宽限期）与三层防代码冲突防线**：
   - 端侧每 **30 秒**上报 `HEARTBEAT(dispatch_id, fence)`；连续 **2 分钟**无心跳判失联（控制面重启后预留 **2–3 分钟启动宽限期**，端侧指数退避带抖动重连，防单次主机重启引发误杀风暴）；
   - 三层防冲突防线不变：① 控制面登记并在复活旧端重连时第一时间下发显式 **`STOP(dispatch_id, fence)`** 强杀进程组；② 数据库递增 **`fence`** 拦截一切迟到回写（`409 STALE_FENCE`）；③ 代码类任务统一要求本地 `git init` + 独立 **`git worktree`** 物理隔离，无仓文档走私有 `.task` 目录。
5. **确定性校验前置 → 代码审查 Agent（`S3-03`）自动合并 → 返工熔断与 AI 异常预警**：
   - 研发交卷必须先通过项目配置的确定性检验命令（编译 / `typecheck` / `lint` / 单元测试 / 依赖门禁 / DB 回滚校验）；不通过直接带日志退回返工，**绝不浪费 Token 调 AI 审查**；
   - 确定性全绿后，由全新只读隔离会话的 **代码审查 Agent** 核查 `S2-01`–`S2-04` 一致性、安全红线与 **子任务 100% 闭环**；常规 L5 全绿即自动执行合并适配并将 `Task` 置 `Done`，自动触发下游测试质检回归；
   - 任意任务遇歧义阻塞提问，或校验/CR 连续返工超过上限（默认 **2 次**，第 3 轮仍不过），立即停止自动重试并写入 **`TaskAlert`** 推送人工待办介入，杜绝死循环烧 Token。
6. **质量验证、缺陷回流与分环境精准发布（按新图对齐）**：
   - 研发合并完成即满足 **`Test`** 环境准入；测试质检 Agent 自动执行接口/权限/幂等/性能回归，测试人员按清单执行人工页面走查（`S4-02`）；
   - 失败场景一键转为高优 `SHORTCUT` 缺陷任务回流任务池修复，修复合并后自动将原失败场景置为「待复测」（`S4-03`）；
   - 按本次勾选发布模块精准校验：**`Test`（研发合并）→ `Staging`（质量场景 100% 且 P0/P1 清零）→ `Prod`（质量 + 业务 UAT 登记）**，支持历史版本一键回滚台账（`S4-05`）。

---

## 5. 存储架构、数据分区与 `DocChunk` 分块数据流

### 5.1 选型总览与量化演进阈值（遵循通用规范 [S2-04](../engineering/standards/S2-04-ta-deploy-nfr-spec.md) 范式）

| 能力域 | 首期拍板选型（已确认目标） | 坚决不上（Non-Goals） | 量化升级触发阈值（演进建议） |
| --- | --- | --- | --- |
| **关系型主库** | 单套 **PostgreSQL**（全表 `(workspace_id, project_id)` 联合索引 + 流水表按月原生分区） | 分库分表 / 跨库分布式事务 | 活跃数据 `> 100 GB`、单流水表 `> 5,000 万行`、或持续 CPU `> 70%` → 读写分离 / 冷分区归档 / 按项目逻辑拆库 |
| **大文档与产物存储** | **自建 MinIO**（S3 兼容，内容寻址 + SHA-256）：存不可变原文 + **按 H2 拆分的独立 `DocChunk` 对象** + 原型/Diff 包 | 将 50 万字正文塞 PG 主表，或仅存单个大整块每次全量读 | 统一 S3 接口可零改造切云 OSS 并开生命周期冷归档 |
| **大文档解析** | 首批支持 **`.md` / `.docx` / `.pdf`** 文本解析与 H2 拆章 | 自建重型多模态 OCR 集群 | 出现大量纯扫描件 PDF 时，沿 Outbox 接缝外挂独立 OCR Worker |
| **异步消息解耦** | **PG 事务发件箱（Outbox）** + 指数退避带抖动 + **死信表 `command_outbox_dlq`** | Kafka（每项目一 Topic）/ RabbitMQ 集群 | 旁路事件持续 `> 300 条/秒` 或多副本需跨实例广播 SSE/WSS → 旁路桥接 Redis Streams / NATS / Kafka（不取代 PG 调度锁） |
| **检索与蒸馏** | 按目录与稳定语义 ID 精准读 `DocChunk` + PG 元数据/全文索引 | 自建 Elasticsearch + 独立向量库 | 单项目文档超千万字且存在高频跨文档模糊检索 → 经 Outbox 旁路同步 `pgvector` |

### 5.2 超大 PRD / 架构文档 MinIO 拆章与升版标脏流

```mermaid
flowchart LR
    UP["上传定稿文档 (.md / .docx / .pdf)"] --> HASH["流式上传 + SHA-256 校验"]
    HASH --> RAW["自建 MinIO：不可变原文 raw/{sha256}"]
    RAW --> META["同事务写 PG：DocVersion(vN) + Outbox 事件"]
    META --> WORKER["异步拆章 Worker 消费 Outbox"]
    WORKER --> PARSE["解析 YAML 元数据 + 按 H2 与稳定语义 ID 切分"]
    PARSE --> CHUNK_OBJ["MinIO 独立章节块：chunks/{vN}/{chunk_id}.md"]
    CHUNK_OBJ --> CHUNK_DB["PG DocChunk 索引 (绑定 vN + sha256 + L4/L5映射)"]
    CHUNK_DB --> BRIEF["G1-01 装配器：按需加载本 L5 关联 1–2 个块入 TaskBrief"]
    META -->|"升版 vN -> vN+1"| STALE["旧 DocChunk 标 stale + 精准标脏引用旧块的未完成 Task (Outdated)"]
```

---

## 6. 权限与安全架构（v3 `HUMAN_ONLY` 精准口径）

### 6.1 五条安全硬底线
1. **确定性硬权限与提示词软规范分离**：界面上以直观的 Agent 卡片与 16 份规范呈现，但控制面与端侧仍按 `RoleRevision` 硬校验能力边界（产品与 **代码审查 Agent `S3-03` 默认严格只读**，严禁改写工作区或执行写命令），防止 Prompt 注入越权。
2. **关键控制点仅限真人交互会话（`HUMAN_ONLY`）**：严格收口至 **Gate 1 架构评审放行、能力矩阵显式勾选 `requires_human_check=true` 的高风险 L5 签批、人工页面走查与上线准出（`S4-04`）、Staging/Prod 发布与回滚登记（`S4-05`）、以及高风险基线升版**，拒绝 Agent、API Key 与伪冒身份。
3. **全链路项目 RBAC 隔离**：所有 REST / SSE / 对话工具与调度查询强制校验 `(workspace_id, project_id)` 成员权限。
4. **本机目录白名单与进程环境隔离**：本地 Worker 仅允许读写授权项目目录、独立 `git worktree` 或无仓 `.task` 目录；启动无头内核前剥离控制面鉴权与宿主敏感环境变量；收到 `STOP` 或硬超时清理整个进程组（PGID）。
5. **凭据与出站防护**：API Key 仅存 AES-256-GCM 密文（个人配置失败绝不静默回退团队额度），Worker Token 仅存不可逆哈希；出站调用大模型 API 强制 SSRF 防护；全链路结构化日志强制脱敏。

### 6.2 四级策略分级（v3）

| 策略等级 | 含义 | v3 典型动作示例 |
| --- | --- | --- |
| `ALLOW` | 校验项目 RBAC 直接放行 | 读取目录树、`DocChunk`、任务池监控、运行日志与预警列表 |
| `DRAFT` / `AUTO_GATE` | 允许 Agent 产出草案，或由 **代码审查 Agent（`S3-03`）** 自动门禁放行 | 起草 PRD/架构草案、生成代码与测试用例初稿（`S4-01`）、**常规 L5（`requires_human_check=false`）过确定性校验与自动 CR 后自动合并置 `Done`** |
| `ASK` | 生成待确认提案卡片，经用户点确认后执行 | 对话批量拆任务、发布新工作流/规范版本、大范围重派、规则类知识库升版 |
| `HUMAN_ONLY` | 严禁委托，仅真人交互浏览器会话可触发 | **Gate 1 评审放行、高风险 `requires_human_check=true` 任务签批、测试准出与人工走查登记、Staging/Prod 发布与回滚登记** |

---

## 7. 现有仓库资产复用映射（v3 对齐 `0000`–`0088` 与 `0089+`）

| 处置类别 | 现有仓库资产（`0000`–`0088` 与 `packages/`） | 在 v3 目标架构中的映射与增量动作 |
| --- | --- | --- |
| **直接复用（通信与执行内核）** | Better Auth 与项目 RBAC、`apps/runtime-core`（无头 Rust Codeg）、`@enoia/runtime-daemon`、`@enoia/protocol` | 承接鉴权与端侧反连；微补 `STOP`/`STOP_ACK` 回执与 30s 心跳宽限期对齐 |
| **直接复用（注册、调度与账本）** | `runtime_nodes`（→ `AgentRegistry`）、`ticket_runs`/`node_attempts`（→ 演进承接 `TaskDispatch`）、`run_events`（→ 按月分区 `TaskDispatchEvent`）、`@enoia/runtime-scheduler`、`command_receipts`、`command_outbox`、`/api/enoia/v2` 四级策略网关与 `actorChain`、`@enoia/chat-orchestrator` | 承接注册槽位、独占锁、`fence`、Outbox、安全网关与对话编排；在 `0089+` 增量补齐 `role_capabilities`、`dispatch_mode`、`TaskAlert` 与 `command_outbox_dlq` |
| **直接复用（版本与审查证据）** | `roles`/`role_revisions`/`backend_profiles`、`artifacts`/`artifact_revisions`、`library_documents`/`library_publications`、`review_evidence`（→ `CodeReviewRecord`）、`acceptance_decisions`、`workflow_revisions`、`pending_actions` | 承接不可变版本、自动 CR 证据与真人签批；保护 `0000`–`0088` 不动，新表与增量列统一走 `0089+` |
| **改造 / 做减法** | ① `apps/web` 新极简壳（Feature-First 与老目录断耦，启用一念 / Enoia 品牌）；② 代码交付适配（新增 `@enoia/workspace-adapter` 统一本地 `git worktree` 与 GitHub）；③ `@enoia/workflow-engine`（支持 `P0_ARCH`→`P1_BIZ` 解锁与快捷通道） | 隐藏底层工程术语，界面与产品新全景图 5 列心智 1:1 对齐 |
| **薄增量新建（`0089+`）** | ① `CatalogNode`（L1–L5 矩阵 + `requires_human_check`）；② `ProjectWorkspace`（大工程分包/前端路径）与 `TaskBrief` 装配器；③ 自建 MinIO + `.md/.docx/.pdf` `DocChunk` 拆章；④ `SpecSkill`（16 份规范治理）；⑤ `TaskSubitem`、`TaskAlert`、`waiting_for_human` 槽位释放；⑥ 轻量测试左移（`S4-01`）与分环境发布台账（`S4-05`） | 详设在 Step 2（工程实施规范 v2）、Step 3（`0089+` 物理表 DDL）与 Step 4（v2 全量 API/事件契约）逐一落盘 |

---

## 8. 分期演进路线（M0–M3）与配套下一步

- **M0｜架构、工程规范与详设定稿（当前 · 0 业务代码）**：完成 Step 1–5 双轨定稿（本总体方案 v3 + 工程实施规范 v2 + `0089+` 物理 DDL + v2 全量契约 + M1 任务包，同步产出公司通用 5 份规范 `S2-01`–`S2-04` & `G1-01`），评审通过后落仓现行文档与 `ADR 0015`–`0018`。
- **M1｜极简壳 + 能力矩阵 + MinIO 分块 + Gate 1 双驱动拆单**：收口既有 `R-14` 剩余 6 项后端边界 P0 修复；上线极简壳、L1–L5 能力矩阵、`ProjectWorkspace`、自建 MinIO 拆章、16 份规范库骨架、Gate 1 人工评审、P0/P1/快捷分层任务池入池与 `gate1.approved` 事件契约。
- **M2｜本地 `worktree` 执行 + 调度监控与预警 + 代码审查 Agent 自动合并**：落地 `@enoia/workspace-adapter`、`AgentRegistry` 能力路由与人工接管、30s 心跳 / 2m 超时 / `STOP` 三层防冲突、确定性校验前置 + 独立只读代码审查 Agent（`S3-03`）自动合并与子任务门禁、`TaskAlert` 异常预警与 `waiting_for_human` 槽位释放。
- **M3｜测试左移自动化回归 + 分环境发布闭环 + 弹性增强**：全面启用 Gate 1 并行 `S4-01` 用例初稿、合并后自动化回归与人工页面走查（`S4-02`–`S4-04`）、`Test → Staging → Prod` 精准发布与回滚台账（`S4-05`）、按需接入托管 Docker Worker 池（`R-12`）、可扩展 Agent 槽位（安全/压测/文档）与独立 4C 8G+ 生产节点迁移（`D-05`）。

---

## 9. 核心架构评审 FAQ 速查

| 高频追问 | 核心结论 |
| --- | --- |
| **Q1：为什么取消独立人工 Gate 2，不怕 AI 合并坏代码吗？** | 不靠盲信 AI：合并前有**三道硬防线**——① 端侧确定性校验（编译/`typecheck`/`lint`/单测/架构依赖门禁）全绿前置；② 独立只读代码审查 Agent（`S3-03`）核查规范/安全/契约与子任务 100% 闭环；③ 合并后仅先解锁 `Test` 环境，必须再过自动化回归 + 人工页面走查才能进 `Staging/Prod`，且高风险 L5 可在能力矩阵勾选 `requires_human_check=true` 强制人工把关。 |
| **Q2：为什么 Gate 1 通过后要分 P0 前置任务和 P1 业务任务？** | 像盖房子先搭承重框架再装修房间：工程脚手架、目录骨架与中间件封装（P0）属于架构衍生底座而非业务需求；不先由 P0 锁住并搭好架子，多个研发 Agent 并行做 P1 L5 任务必然各自建目录、引冲突依赖导致返工。 |
| **Q3：为什么 10–67 QPS 坚持不上 Kafka 和分库分表？** | AI 长耗时任务依赖动态槽位匹配、独占锁、暂停让座与显式 `STOP`，语义与 Kafka 分区流错配；且员工本机在 NAT 后不能直连 Broker。单库 PG + 分区流水表 + Outbox（含 DLQ）足以覆盖百项目规模，达阈值再平滑外扩。 |
| **Q4：如何保证 50 万字大 PRD 升版不误伤全项目在研任务？** | 自建 MinIO 存不可变原文，按 H2 章节与稳定语义 ID 拆为独立 `DocChunk`；`TaskBrief` 仅绑定本 L5 关联的 1–2 个块指针。升版仅将改动块标 `stale`，仅精准警示引用该旧块的未完成任务（`Outdated`）。 |
