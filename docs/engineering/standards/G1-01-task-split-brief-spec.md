---
verified: 2026-12-17
spec_code: G1-01
skill_id: task-split-brief-spec
mount_scope: stage
target_stage: 任务池与调度 · Gate 1 后置自动拆单与 TaskBrief 装配
tier_policy: 全级别适用（T3 全量设计 / T2 增量设计，二者均按需建 P0、按应用 L5 建 P1 并测试左移 / T1 走快捷直入通道）
---

# G1-01｜任务池拆解与任务简报装配规范

> **现行规范声明（2026-12-11 生效 · [ADR 0015](../../decisions/0015-确立五份独立公司级技术架构规范与四大技术栈附表体系.md) · [ADR 0016](../../decisions/0016-采用P0前置架构任务锁定P1业务任务及快捷直入通道分层调度.md)）**：本文件为公司级通用技术架构 5 份规范（`S2-01`–`S2-04`、`G1-01`）的总装规范，对应产品 16 份规范框架中的 **`G1-01`（`task-split-brief-spec`）**。它定义如何使用四份架构规范装配 `TaskBrief`。Enoia 自动化实现属于 [R-17](../../backlog.md) 的目标。
>
> - **上游四份架构规范**：[S2-01 数据模型](S2-01-ia-data-model-spec.md) · [S2-02 API 与集成](S2-02-aa-api-contract-spec.md) · [S2-03 工程目录与脚手架](S2-03-ta-scaffold-spec.md) · [S2-04 技术栈与部署](S2-04-ta-deploy-nfr-spec.md) · [四大技术栈附表](tech-stack-profiles.md)
> - **参考实战样板**：[Enoia M1 实战任务池包与简报样例](../../proposals/2026-12-11-Orbyt-M1实战任务池与简报样例.md)

---

## 1. 规范定位与全链路闭环角色

Enoia 中的 Gate 1 指[产品与技术的人工联合评审](../../product/requirements-to-dispatch.md#二并行设计与人工联合评审)。评审前的技术设计与清单自检只形成建议，不能据此调度。入池和派发的分工见[产品规范第 3 节](../../product/requirements-to-dispatch.md#三任务入池与研发派发)。

1. **从设计到任务**　Gate 1 放行后，从 `S2-01`–`S2-04` 提取 P0 前置建设和 P1 业务任务，写入关联依赖并装配冻结的 `TaskBrief` 快照。
2. **统一全体系机读骨架**：规定所有架构文档的 YAML 头部、稳定语义 ID 与 H2 分块边界，保障 50 万字超大文档拆章入 MinIO **`DocChunk`** 后，按需精准装配且局部升版仅标脏受影响任务（`Outdated`）。
3. **对 AI Agent 与真人工程师完全透明通用**：同一份 `TaskBrief` 既直接下发给端侧研发 Agent（`S3-01`/`S3-02`），也直接作为人工指派/人工接管（`human_takeover`）的唯一权威施工单，彻底消灭“口头传话与上下文丢失”。

---

## 2. 面向 Enoia `DocChunk` 的机读骨架与标脏协议（跨 `S2-01`–`S2-04` 元规范）

### 2.1 架构文档必填 YAML 头部元数据

所有按本体系编写的项目架构文档，文件头必须包含以下机读字段供 Enoia 拆章 Worker 解析：

```yaml
---
doc_id: "DOC-PPM-ARCH-01"               # 文档全局稳定 ID
project_code: "SCM-PM-PPM"              # 对应项目编码
spec_code: "S2-01"                      # S2-01 | S2-02 | S2-03 | S2-04
tier_level: "T3"                        # T1 | T2 | T3
version: "v1.0"                         # 不可变发布版本号
catalog_scope: ["SCM-PM-PPM"]           # 覆盖的 L3/L4/L5 能力域编码
xinchuang_enabled: false                # 信创兼容总开关（全局透传）
---
```

### 2.2 全体系稳定语义 ID 编码总表（严禁随意改动已发布 ID）

| 规范来源 | 语义 ID 前缀 | 标识对象 | 下游消费动作 |
| --- | --- | --- | --- |
| 产品 `S1-01` | `L5 编码`（如 `SCM-PM-PPM-01`） | 原子业务能力项 | 映射 `catalog_nodes.node_code`，驱动生成 P1 业务任务 |
| `S2-04` | `INFRA-xx` / `NFR-xx` / `ENV-xx` | 中间件准备 / 非功能约束 / 环境拓扑 | `INFRA-xx` 按 §4.1 筛选后派生 **P0 任务**；`NFR-xx` 注入编码与 CR 约束 |
| `S2-03` | `SCAF-xx` / `MOD-xx` / `SLOT-xx` / `GATE-xx` | 脚手架 / 域模块 / L5 落点格子 / 依赖门禁 | `SCAF-xx` 按 §4.1 筛选后派生 **P0 任务**；`SLOT-xx` 写入 `TaskBrief.allowed_paths` |
| `S2-01` | `TBL-xx` / `FSM-xx` / `MDM-xx` / `MIG-xx` | 物理表 / 状态机 / 主数据策略 / 迁移批次 | 精准注入对应 L5 的 `TaskBrief` 与 `S4-01` 边界用例生成 |
| `S2-02` | `API-xx` / `INT-xx` / `EVT-xx` / `PERM-xx` | REST 端点 / 跨系统集成 / 事件 / 权限 | 驱动前后端并行开发、`S3-03` 契约审查与 `S4-02` 越权回归 |

### 2.3 H2 分块安全边界与局部升版 `Outdated` 标脏算法
1. **H2 自包含原则**：每个主功能块、表组、接口组必须独立为 `##`（H2）二级标题，标题内携带稳定语义 ID；章节正文不得出现“见上一段隐式约定”，确保单独切出该 H2 块给 AI 阅读时 100% 语义完整。
2. **MinIO 独立块存储**：上传定稿文档后，异步拆章 Worker 按 H2 切分并写入 MinIO `chunks/{artifact_revision_id}/{chunk_key}.md`，并在 PG `doc_chunks` 记录 `(chunk_key, content_sha256, catalog_node_id)`。
3. **精准局部标脏（绝不误伤全项目）**：
   - 文档由 `vN` 升版至 `vN+1` 时，拆章 Worker 按 `chunk_key` 逐块比对 `content_sha256`；
   - **仅对哈希发生变化的旧块**执行 `doc_chunks.is_stale = true` 并发布 `doc.version_published(staleChunkIds[])` Outbox 瘦事件；
   - `task-flow` 订阅后仅筛选 `state NOT IN ('done', 'cancelled')` 且 `brief_chunk_refs` 与 `staleChunkIds[]` 存在交集的任务，将其标为 `is_outdated = true` 并高亮提醒负责人确认是否重装 `TaskBrief`；未受改动影响的其他在研任务 **0 干扰**。

---

## 3. T1 / T2 / T3 精确判定门槛与快捷直入通道（`SHORTCUT`）红线

### 3.1 分级精确判定表（任一“升级触发器”命中即自动升档，严禁降档逃避评审）

| 级别 | 必满足准入条件 | 命中任一条件则强制升档 | 流程通道 |
| --- | --- | --- | --- |
| **T1 轻量变更 / 缺陷** | 涉及 `≤2` 条 L5 微调或缺陷修复；**不建表/不改列/不改状态机**；**不改外部 API 契约**；不增新中间件或跨系统集成 | 改表/改状态机/改对外 API → 升 **T2**；建新仓/引新中间件 → 升 **T3** | 走 **快捷直入通道（`SHORTCUT`）**，跳过 Stage 1–2 直入 `queued` 池 |
| **T2 标准特性迭代（~80%）** | 复用既有工程脚手架与基础设施底座；涉及新增/改表、新增/变更内部与外部 API、跨模块联调 | 新增独立微服务/新代码仓、引入未登记新中间件、重构核心底座或开启信创改造 → 升 **T3** | 走标准 4A（重点做透 `S2-01` + `S2-02` + `S2-03` §5 格子映射）→ **Gate 1** → 任务池 + 左移 `S4-01` |
| **T3 系统级架构包（0→1 / 重构）** | 0→1 新项目、新增独立服务/子仓、引入新中间件、重大架构或信创改造 | — | 走完整 4A（`S2-04` + `S2-03` + `S2-01` + `S2-02` + `G1-01`）→ **Gate 1 人工联合评审** → 按需建 P0 锁定相关 P1 + 左移 `S4-01` |

### 3.2 快捷直入通道（`SHORTCUT`）的 4 条安全红线
1. **适用范围受限**：仅允许 T1 轻量技术优化、配置调整及测试/生产缺陷回流（`API-QR-04` 一键生成的缺陷任务）。
2. **禁止裸单开工**：即使跳过 Stage 1–2，仍必须由建单人/缺陷触发器自动填齐精简 `TaskBrief`（目标 `repo_key`、`allowed_paths`、问题复现与验收标准、`verify_commands`）。
3. **绝不跳过质量门禁**：`SHORTCUT` 任务与 P1 任务一样，必须完整通过 **端侧确定性校验全绿 → 独立只读代码审查 Agent（`S3-03`）自动合并**（最多自动返工 2 次超限转 `TaskAlert`）。
4. **队列权重次于 P0、高于常规 P1**：`tier_priority = 80`（`P0_ARCH=100 > SHORTCUT=80 > P1_BIZ=50`），确保线上与提测缺陷优先闭环，但不抢占正在搭底座的 P0 任务。

---

## 4. Gate 1 放行双驱动：P0→P1 拆单与依赖锁规则

Gate 1 经真人交互会话（`HUMAN_ONLY`）签批通过后，同事务冻结基线并发布 **`gate1.approved`** Outbox 瘦事件，幂等触发两路并行动作：

### 4.1 路径 A：`task-flow` 自动拆解分层任务池与依赖锁
1. **派生 P0 前置架构任务（`task_tier = P0_ARCH`, `tier_priority = 100`）**：
   - 按本批次获批范围筛选 `S2-04 §5.2` 的 `INFRA-xx` 和 `S2-03 §6.1` 的 `SCAF-xx`。两表的「本批次处理」含义相同。**新增**指本次需要新建，**改造**指必须修改既有能力才能满足需求，两者逐项建 P0。**复用**指现有能力已满足需求，不建 P0，也不为它写依赖锁。
   - 只读引用既有基线时，不沿用历史批次的新增或改造标记。两表均无本次新增或改造项时，P0 为零，仍按获批应用 L5 拆 P1 并触发测试左移。
   - 无上游前置的 P0 初始直接置 **`queued`**，满足派发条件后优先派发；存在内部先后关系的 P0（如 `INFRA-01` 数据库就绪先于 `INFRA-03` Outbox 封装）写入 `dependency_contracts(dependency_kind='p0_arch_lock')`。
2. **派生 P1 L5 业务任务（`task_tier = P1_BIZ`, `tier_priority = 50`）与粒度决策（已拍板口径）**：
   - 逐条扫描本批次 `S1-01` 能力矩阵的 L5 列表与 `S2-03 §5.1` 工程格子映射表（`SLOT-xx`）：
     - **模式 1（默认 · Monorepo 或同栈全栈团队）**：**1 条 L5 = 1 条逻辑 P1 主任务**，内部自动预置标准 `task_subitems`（① 共享契约定义 → ② 后端接口与单测 → ③ 前端切片 UI 与联调 → ④ 验收自检），天然支持单人/单 AI 闭环或「Codex CLI → UI 子代理」串行交付；
     - **模式 2（前后端严格分仓且异构栈队，如 Java 后端 + Vue 前端）**：允许按 `ProjectWorkspace` 仓库将同一条 L5 拆为 **`P1-BE`** 与 **`P1-FE`** 两条可并行执行的任务（共享同一 `catalog_node_id` 与同一套定稿 `S2-02` API 契约，前端基于契约 Mock/Types 并行开发，零互相干等）。
   - **继承高风险把关标记**：若该 L5 在 `catalog_nodes.requires_human_check = true`，所有派生的 P1 任务强制继承 `requires_human_check = true`（CR 全绿后进入 `waiting_human` 待真人签批）。
3. **自动写 P0 → P1 依赖锁**：
   - 将 `SLOT-xx` 的「依赖 P0 任务 ID」与本次筛选出的实际前置项对应。仅为依赖这些 P0 的 P1 写入 `dependency_contracts(dependency_kind='p0_arch_lock')`，相关 P1 初始置为 **`waiting`**。无关联 P0 且其他依赖均已满足的 P1 直接进入 `queued`。
   - 严禁任何调度器或人工指派偷跑未解锁的 P1（后端硬拦截返 `409 P0_DEPENDENCY_BLOCKED`）；当本任务关联的前置 P0 全部置 `done`（`task.merged`）且其他依赖已满足时，转 `queued` 等待派发。无关联 P0 时无需等待其他模块的 P0。

### 4.2 路径 B：`quality-release` 并行触发测试左移（`S4-01`）
- 与路径 A 并行消费同一个 `gate1.approved` 瘦事件，按 §6 契约立即派发「测试质检 Agent」读取定稿基线生成核心测试场景初稿（`test_cases`，区分 `automation` 与 `manual_walkthrough`），彻底消灭“等研发写完才开始写测试用例”的串行瓶颈。

---

## 5. `TaskBrief` 标准装配 Schema 与上下文预算红线

### 5.1 上下文装配 3 条硬纪律（已拍板）
1. **单份上下文预算上限 `≤ 24K tokens`**：`TaskBrief` 仅存结构化摘要与精准 **`DocChunk` 块指针**（通常 1–3 个 PRD L5 块 + 1–2 个相关 `TBL/FSM` 块 + 1–2 个相关 `API/PERM` 块），**严禁把整篇 50 万字 PRD 或全项目所有 DDL 塞入单任务简报**。
2. **路径白名单强制约束（`allowed_paths`）**：直接从 `S2-03` `SLOT-xx` 拷贝精确目录白名单；端侧执行与 `S3-03` 代码审查强制核对 Git Diff 不越界修改冻结老目录或其他业务域私有文件。
3. **子项清单强制入简报（`subitems_checklist`）**：每一条任务必须带 3–6 条明确可核验的 `task_subitems`，作为 `S3-03` 代码审查 Agent 自动合并前的硬门禁。

### 5.2 `TaskBrief` 标准化结构（JSON / YAML 等价，适用于 P0 与 P1）

```yaml
task_brief_schema:
  schema_version: "1.0"
  brief_type: "P1_BIZ"                  # P0_ARCH | P1_BIZ | SHORTCUT
  task_meta:
    task_id: "tsk_0194..."
    batch_id: "bat_0194..."
    catalog_node_code: "SCM-PM-PPM-01"  # P0_ARCH 可填 "ARCH_BASE"
    title: "采购策划方案编制（后端实现）"
    requires_human_check: false
    max_auto_rework: 2                  # 超过 2 次自动转 TaskAlert 预警
  workspace_target:
    repo_key: "REPO-BE"
    stack_profile: "java-spring-boot"
    local_git_required: true
    allowed_paths:                      # 严格路径白名单（越界即被 S3-03 拦截）
      - "services/procurement-core/src/main/java/com/company/ppm/plan/**"
      - "services/procurement-core/src/main/resources/db/migration/**"
    forbidden_paths:
      - "services/procurement-core/src/main/java/com/company/ppm/budget/infra/**"
  pinned_context_chunks:                # 精准 DocChunk 指针（总展开预算 <= 24K tokens）
    prd_chunks: ["chk_prd_ppm_01"]
    prototype_refs: ["proto://ppm/plan-editor-v1"]
    arch_chunks:
      ia_data: ["chk_s201_tbl01_ppm_plans", "chk_s201_fsm01"]
      aa_api: ["chk_s202_api01_03", "chk_s202_int01_02", "chk_s202_perm01_03"]
      ta_constraints: ["chk_s204_nfr01_03"]
  mounted_skills:                       # 三层技能挂载（按 spec_code 精确解析）
    role_skills: ["dev-coding-spec", "ia-data-model-spec", "aa-api-contract-spec"]
    stage_skills: ["ta-scaffold-spec"]
    project_resident: ["tech-stack-profiles#java-spring-boot"]
  subitems_checklist:                   # 落 task_subitems，100% 闭环方可自动合并
    - "落地 Flyway 迁移与 ppm_plans 物理表（含 DECIMAL 金额与乐观锁）"
    - "实现 FSM-01 DRAFT→IN_APPROVAL 跃迁与非法跳态 409 拦截"
    - "实现 API-01/02/03（含 Idempotency-Key 与组织行级过滤）"
    - "补齐 80% 单测 + 隔离库集成测试与 ArchUnit 架构门禁全绿"
  verify_commands:                      # 继承自 ProjectWorkspace.verify_commands
    - { name: "compile", cmd: "mvn -B test-compile" }
    - { name: "arch_gate", cmd: "mvn -B test -Dtest=ArchitectureRulesTest" }
    - { name: "lint", cmd: "mvn -B checkstyle:check spotbugs:check" }
    - { name: "unit_test", cmd: "mvn -B test" }
```

---

## 6. 测试左移（`S4-01`）并行输入契约

`quality-release` 消费 `gate1.approved` 瘦事件后，向测试质检 Agent（`S4-01`）组装以下精准上下文包（不等待任何代码提交）：

| 输入来源 | 提取内容 | 自动派生的 `test_cases` 类别 |
| --- | --- | --- |
| 产品 `S1-01` + `S1-02`（`DocChunk`） | 本批次 L5 业务规则、页面表单校验与异常提示 | `functional`（区分 `automation` 与 `manual_walkthrough` 页面走查清单） |
| `S2-01`（`FSM-xx` + `TBL-xx`） | 合法跃迁表、终态、非表内非法跳态、唯一约束与乐观锁 | `functional`（合法/非法状态机 409 边界、并发乐观锁冲突） |
| `S2-02`（`API-xx` + `PERM-xx`） | 全量端点 Schema、`Idempotency-Key`、分页上限、RBAC 权限码与 `HUMAN_ONLY` | `idempotency`（同键重放与异载荷 409）+ `permission`（未登录 401、越权 403、跨组织越界） |
| `S2-04`（`NFR-xx`） | 异步导出阈值（如 `>1,000` 行返 `202`）、接口响应预算、敏感字段脱敏 | `performance`（大数据量导出/分页压测）+ 响应与日志脱敏断言 |

---

## 7. 企业级真实业务试金石走查（脱敏采购策划 `SCM-PM-PPM` 端到端验证）

> 以下为脱敏采购策划示例（`SCM-PM-PPM`，14 条应用 L5，Java 后端仓 + Vue 3 前端仓，`xinchuang_enabled: true`）。前四步展示技术设计线的文档准备次序，产品设计同期推进。

| 流水线环节 | 依据规范 | 落盘核心产出（彻底消除原 PRD 5 大断层） |
| --- | --- | --- |
| **1. 算账与底座定调** | `S2-04` | 锁定 Java 21/Spring Boot 3 + Vue 3 + 国产兼容 DB、`xinchuang_enabled: true`；声明复用 `PT-JCKJ`/`PT-ZSJ`/`PT-JCPT`/`PT-LCPT`；将“5 万条导出 ≤10m”转译为 `NFR-01`（`>1000` 行异步 `202` + EasyExcel 流式写对象存储）；派生 `INFRA-01..03` |
| **2. 划格子与定门禁** | `S2-03` + `Profiles` | 保持模块化单体分 `plan`/`budget`/`approval-bridge` 域，配置 `ArchUnit` 与前端 `dependency-cruiser`；将 14 条 L5 全部落到 `SLOT-01..14` 精确路径；派生 `SCAF-01`（后端脚手架）与 `SCAF-02`（前端脚手架） |
| **3. 收敛表与状态机** | `S2-01` | 将 PRD 散落中文字段纠偏收敛为 `ppm_plans` + 标段子表（纠偏 `region_scope_code` 非 `Boolean`、金额 `DECIMAL(18,2)`、加 `org_name_snapshot` 避开国产库保留字），锁定 `FSM-01` 合法跃迁 |
| **4. 补齐内外接口** | `S2-02` | 补齐前端所需 `API-01..04` 内部 CRUD/提交/异步导出，明确 `INT-01`（`PT-LCPT` 审批流回调+对账补偿）与 `INT-02`（预算校验超时快速失败），写死 `PERM-01..03` 组织行级过滤 |
| **5. 放行后拆单** | **`G1-01`** | 人工联合评审放行后，按本例的 `INFRA-01..03`、`SCAF-01/02` 建 P0，14 条 L5 按双仓拆出 `P1-BE`/`P1-FE`，写入关联依赖。同时触发 `S4-01` 生成正向、越权、幂等与非法跳态用例初稿。 |

**走查方法**　抽取一份 `TaskBrief`，检查执行者能否据此定位仓库路径、允许修改的文件、数据类型、状态跃迁、接口、权限和验收命令。

---

## 8. Gate 1 放行前终审自检清单（总装门禁）

- [ ] **文档头部与分块合规**：所有参与评审的 `S2-01`–`S2-04` 均带完整 YAML 头、稳定语义 ID 与自包含 `H2` 边界，拆章入 MinIO 无报错。
- [ ] **分级与快捷口径一致**：批次 `tier_level`（T1/T2/T3）准确无降档逃避评审行为。
- [ ] **P0 清单与阻塞关系**　已按 §4.1 核对 `INFRA-xx` 与 `SCAF-xx`。仅本次新增、改造项映射到拟建 `P0_ARCH`，仅依赖这些项的 `P1_BIZ` 需要相应的 `p0_arch_lock`。复用项不建单、不加锁，零 P0 也可通过此项检查。
- [ ] **P1 全量覆盖 L5**：本批次 `S1-01` 中的每一条 L5 均有对应的 P1 拆分建议与完整 `allowed_paths`、`subitems_checklist`、`verify_commands`，且高风险项已正确继承 `requires_human_check=true`。
- [ ] **上下文预算受控**：每份 `TaskBrief` 仅引用精准 `DocChunk` 指针（展开预算 `≤ 24K tokens`），无整篇大文档粗暴塞入。
- [ ] **测试左移就绪**：已核对拟冻结版本和本批次应用范围，放行时写入 `gate1.approved`，用于并行生成 `S4-01` 用例初稿。
