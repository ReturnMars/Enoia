---
verified: 2026-12-17
---

# Enoia `0089+` 物理数据模型 DDL 与状态机设计（`S2-01` 一号实战样板）

本文按 [S2-01](../engineering/standards/S2-01-ia-data-model-spec.md) 描述 [v3 目标设计](enoia-target-architecture-v3.md)，与[工程实施规范](../engineering/enoia-engineering-implementation-v2.md)及[接口与事件契约](enoia-v2-api-and-event-contracts.md)配套。仓库[已实现迁移](../../apps/api/drizzle/)止于 `0088`，冻结范围见 [ADR 0018](../decisions/0018-冻结0000至0088迁移并以0089起增量表与绞杀者模块承载v3底座.md) 和 [ADR 0021](../decisions/0021-英文名与全仓工程代号统一更名为Enoia并取代0020及0019英文名条款.md)。下列 SQL 属于 `R-17` 的设计示例，尚未做迁移验证。实施分期见 [Enoia M1 实战任务池包](../proposals/2026-12-11-Orbyt-M1实战任务池与简报样例.md)和 [backlog](../backlog.md)。

[ADR 0022](../decisions/0022-以需求成果接入并经产品与技术联合评审后调度研发任务.md) 明确了标准流程中 Gate 1 的业务含义。下文沿用原设计中的 `gate1_arch` 等标识，仅表示[人工联合评审](../product/requirements-to-dispatch.md#二并行设计与人工联合评审)的放行关口。单独技术评审或需求方确认均不能令 `gate1_status` 变为 `approved`。交接、回退、签批权限和调度工具的落实见 [D-08、D-09、R-17](../backlog.md)。

---

## 1. 增量迁移全景规划与 `0000`–`0088` 复用边界

### 1.1 迁移批次与编号策略（冻结 `0000`–`0088`，与 `R-15`/`R-16` 零冲突）

| 语义 ID | 迁移批次文件规划 | 所属里程碑 | 核心变更范围 | 向前兼容与回滚评估 |
| --- | --- | --- | --- | --- |
| **`MIG-01`** | `0089_enoia_v3_catalog_workspaces_chunks_specs.sql` | **M1** | 新建 `project_workspaces`、`catalog_nodes`、`doc_chunks`；向既有 `library_documents` 增量加列承载 16 份 `SpecSkill` 元数据 | **兼容目标**：仅建新表 + 加可空/带默认值新列，旧版 API 零报错可随时一键回滚 |
| **`MIG-02`** | `0090_enoia_v3_tiered_tasks_alerts_dispatch_review.sql` | **M1–M2** | 新建 `delivery_batches`、`task_delivery_profiles`（不侵入 Kaneo 原生 `task` 表）、`task_subitems`、`task_alerts`、`task_dispatches`、`task_dispatch_events`（按月分区）、`command_outbox_dlq`；向既有 `dependency_contracts`、`runtime_nodes`、`command_outbox`、`review_evidence`、`acceptance_decisions` 增量加列 | **兼容目标**：零改名/零删列；旧 `0083` 遗留表保持冻结不动，与新架构绞杀者隔离 |
| **`MIG-03`** | `0091_enoia_v3_quality_leftshift_and_releases.sql` | **M3** | 新建 `test_cases`、`test_runs`（Append-Only）、`release_records`（Append-Only） | **兼容目标**：纯新建表，零影响 M1–M2 在途逻辑 |
| *(预留衔接)* | `0092+`（原 `R-15` 委托票据 / `R-16` 远仓合并取证独立扩展） | **M2–M3 协同** | `runtime_nodes` 遥测与 `review_evidence` 自动合并提交纳入 `0090` 设计；剩余 `delegations`/`delegation_nonces`/`steward_session_leases` 与 `project_repo_connections` 顺延至 `0092+` | 避免与既有 [backlog.md](../backlog.md) `R-15`/`R-16` 编号打架 |

### 1.2 表写入归属权与复用方式速查（对齐 `S2-03` 单表唯一写主）

| 语义 ID | 物理表名 | 策略（新建 / 复用加列） | 唯一写主（`enoia-modules/`） | 不可变 / 删除策略 |
| --- | --- | --- | --- | --- |
| `TBL-01` | `project_workspaces` | 新建（`0089`） | `catalog/repo.ts` | 逻辑删 `deleted_at` + 乐观锁 `version` |
| `TBL-02` | `catalog_nodes` | 新建（`0089`） | `catalog/repo.ts` | 逻辑删 `deleted_at` + 乐观锁 `version` |
| `TBL-03` | `doc_chunks` | 新建（`0089`） | `knowledge/repo.ts` | 正文只增不改，升版仅标 `is_stale=true` |
| `TBL-04` | `library_documents` | 复用 `0086` 加列（`0089`） | `knowledge/repo.ts` | 既有不可变版本链（挂 `artifact_revisions`） |
| `TBL-05` | `delivery_batches` | 新建（`0090`） | `task-flow/repo.ts` | 状态终态关闭 + 乐观锁 `version` |
| `TBL-06` | `task_delivery_profiles` | 新建（`0090`，1:1 扩展 `task`） | `task-flow/repo.ts` | 终态 `done/cancelled` + 乐观锁 `version` |
| `TBL-07` | `dependency_contracts` | 复用 `0088` 加列（`0090`） | `task-flow/repo.ts` | 沿用 `active → satisfied / superseded / cancelled` |
| `TBL-08` | `task_subitems` | 新建（`0090`） | `task-flow/repo.ts` | 软删或归档，CR 合并前强校验全完成 |
| `TBL-09` | `task_alerts` | 新建（`0090`） | `task-flow/repo.ts` *(L1 解环)* | 仅允许 `open → acknowledged → resolved`，禁删 |
| `TBL-10` | `runtime_nodes` | 复用 `0079` 加列（`0090`） | `dispatch/repo.ts` | 停用/排空（`draining_at`） |
| `TBL-11` | `task_dispatches` | 新建（`0090`） | `dispatch/repo.ts` | 1:N 历史派发记录，终态不可删 |
| `TBL-12` | `task_dispatch_events` | 新建分区表（`0090`） | `dispatch/repo.ts` | **Append-Only** + 按月分区冷归档 |
| `TBL-13` | `command_outbox` / `command_outbox_dlq` | 复用 `0088` 加列 + 新建 DLQ（`0090`） | `platform/repo.ts` | 消费终态归档，DLQ 人工重放留痕 |
| `TBL-14` | `review_evidence` / `acceptance_decisions` | 复用 `0087` 加列（`0090`） | `review/repo.ts` | **Append-Only**（沿用 `0087` 防篡改触发器） |
| `TBL-15` | `test_cases` | 新建（`0091`） | `quality-release/repo.ts` | 状态弃用 `deprecated` + 乐观锁 `version` |
| `TBL-16` | `test_runs` | 新建（`0091`） | `quality-release/repo.ts` | **Append-Only**（每次执行留痕） |
| `TBL-17` | `release_records` | 新建（`0091`） | `quality-release/repo.ts` | **Append-Only**（发布/回滚只追加） |

---

## 2. `MIG-01`（`0089`）物理 DDL：目录矩阵、工程分包、MinIO 分块与 16 份规范

```sql
-- ============================================================================
-- 0089_enoia_v3_catalog_workspaces_chunks_specs.sql
-- 目标：建立 L1-L5 能力矩阵、ProjectWorkspace 分包配置、MinIO H2 章节分块与 16 份规范元数据
-- ============================================================================

-- TBL-01: 项目工程与分包工作区配置（Owner: catalog/repo.ts）
CREATE TABLE "project_workspaces" (
  "id" text PRIMARY KEY NOT NULL,
  "workspace_id" text NOT NULL,
  "project_id" text NOT NULL,
  "repo_key" text NOT NULL,                             -- 如 ENOIA-API / REPO-BE / REPO-FE
  "repo_role" text NOT NULL,                            -- backend | frontend | monorepo | shared | docs_only
  "stack_profile" text NOT NULL,                        -- ts-node | ts-react | java-spring-boot | go-service | vue3-ts | none
  "local_root_path" text,                               -- 本地授权目录（仅登记相对标识或白名单映射，禁存敏感凭据）
  "remote_repo_url" text,
  "default_branch" text DEFAULT 'main' NOT NULL,
  "module_root" text,                                   -- 如 src/enoia-modules 或 src/features
  "frozen_legacy_paths" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "verify_commands" jsonb DEFAULT '[]'::jsonb NOT NULL, -- [{name, cmd, timeoutSec}]，直灌 TaskBrief
  "local_git_required" boolean DEFAULT true NOT NULL,   -- 代码类任务强制本地 git init + worktree
  "version" integer DEFAULT 1 NOT NULL,
  "created_by" text NOT NULL,
  "created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
  "updated_by" text NOT NULL,
  "updated_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
  "deleted_at" timestamp,
  CONSTRAINT "uq_project_workspaces_ws_id" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "chk_project_workspaces_role" CHECK ("repo_role" IN ('backend', 'frontend', 'monorepo', 'shared', 'docs_only')),
  CONSTRAINT "chk_project_workspaces_profile" CHECK ("stack_profile" IN ('ts-node', 'ts-react', 'java-spring-boot', 'go-service', 'vue3-ts', 'none')),
  CONSTRAINT "chk_project_workspaces_version" CHECK ("version" >= 1)
);
CREATE UNIQUE INDEX "uq_project_workspaces_active_key"
  ON "project_workspaces" ("workspace_id", "project_id", "repo_key")
  WHERE "deleted_at" IS NULL;
CREATE INDEX "idx_project_workspaces_proj"
  ON "project_workspaces" ("workspace_id", "project_id");

-- TBL-02: L1-L5 能力矩阵与工程格子落点（Owner: catalog/repo.ts）
CREATE TABLE "catalog_nodes" (
  "id" text PRIMARY KEY NOT NULL,
  "workspace_id" text NOT NULL,
  "project_id" text NOT NULL,
  "parent_id" text,
  "node_level" smallint NOT NULL,                       -- 1=L1 .. 5=L5（避开保留字 level）
  "node_code" text NOT NULL,                            -- 稳定业务编码，如 SCM-PM-PPM-01
  "title" text NOT NULL,
  "summary" text,
  "requires_human_check" boolean DEFAULT false NOT NULL,-- 仅高风险 L5 勾选 true，强走 WaitingHuman
  "slot_mapping" jsonb DEFAULT '{}'::jsonb NOT NULL,    -- {backendPaths:[], frontendPaths:[], ownerModule, prereqP0Codes:[]}
  "sort_order" integer DEFAULT 0 NOT NULL,
  "version" integer DEFAULT 1 NOT NULL,
  "created_by" text NOT NULL,
  "created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
  "updated_by" text NOT NULL,
  "updated_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
  "deleted_at" timestamp,
  CONSTRAINT "uq_catalog_nodes_ws_id" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "fk_catalog_nodes_parent" FOREIGN KEY ("workspace_id", "parent_id")
    REFERENCES "catalog_nodes" ("workspace_id", "id"),
  CONSTRAINT "chk_catalog_nodes_level" CHECK ("node_level" BETWEEN 1 AND 5),
  CONSTRAINT "chk_catalog_nodes_code" CHECK (length(btrim("node_code")) > 0),
  CONSTRAINT "chk_catalog_nodes_version" CHECK ("version" >= 1)
);
CREATE UNIQUE INDEX "uq_catalog_nodes_active_code"
  ON "catalog_nodes" ("workspace_id", "project_id", "node_code")
  WHERE "deleted_at" IS NULL;
CREATE INDEX "idx_catalog_nodes_tree"
  ON "catalog_nodes" ("workspace_id", "project_id", "parent_id", "sort_order");

-- TBL-03: 自建 MinIO 按 H2 独立分块索引（Owner: knowledge/repo.ts）
-- 锚定 0086 既有不可变 artifact_revisions，正文存 MinIO chunks/{revId}/{chunkKey}.md
CREATE TABLE "doc_chunks" (
  "id" text PRIMARY KEY NOT NULL,
  "workspace_id" text NOT NULL,
  "project_id" text,
  "library_document_id" text NOT NULL,
  "artifact_revision_id" text NOT NULL,
  "chunk_key" text NOT NULL,                            -- 稳定语义块 ID（如 H2 锚点 / TBL-01 / L5 编码）
  "seq" integer NOT NULL,
  "heading_level" smallint DEFAULT 2 NOT NULL,
  "heading_title" text NOT NULL,
  "catalog_node_id" text,                               -- 可选绑定目标 L4/L5 节点便于精准装配 TaskBrief
  "object_key" text NOT NULL,                           -- MinIO 对象路径 chunks/{artifact_revision_id}/{chunk_key}.md
  "content_sha256" text NOT NULL,
  "bytes" integer NOT NULL,
  "token_estimate" integer DEFAULT 0 NOT NULL,
  "is_stale" boolean DEFAULT false NOT NULL,            -- 文档升版后仅改动块标 true，驱动精准标脏 Outdated
  "stale_at" timestamp,
  "created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
  CONSTRAINT "uq_doc_chunks_ws_id" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "uq_doc_chunks_rev_key" UNIQUE ("workspace_id", "artifact_revision_id", "chunk_key"),
  CONSTRAINT "fk_doc_chunks_doc" FOREIGN KEY ("workspace_id", "library_document_id")
    REFERENCES "library_documents" ("workspace_id", "id"),
  CONSTRAINT "fk_doc_chunks_rev" FOREIGN KEY ("workspace_id", "artifact_revision_id")
    REFERENCES "artifact_revisions" ("workspace_id", "id"),
  CONSTRAINT "fk_doc_chunks_catalog" FOREIGN KEY ("workspace_id", "catalog_node_id")
    REFERENCES "catalog_nodes" ("workspace_id", "id"),
  CONSTRAINT "chk_doc_chunks_sha256" CHECK ("content_sha256" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "chk_doc_chunks_bytes" CHECK ("bytes" >= 0),
  CONSTRAINT "chk_doc_chunks_heading" CHECK ("heading_level" BETWEEN 1 AND 3)
);
CREATE INDEX "idx_doc_chunks_lookup"
  ON "doc_chunks" ("workspace_id", "library_document_id", "is_stale", "seq");
CREATE INDEX "idx_doc_chunks_catalog"
  ON "doc_chunks" ("workspace_id", "project_id", "catalog_node_id")
  WHERE "catalog_node_id" IS NOT NULL;

-- TBL-04: 增量扩展 0086 既有 library_documents，承载 16 份 SpecSkill 规范结构化治理
ALTER TABLE "library_documents"
  ADD COLUMN IF NOT EXISTS "spec_code" text,            -- 如 S1-01..S4-05, G1-01
  ADD COLUMN IF NOT EXISTS "skill_id" text,             -- 如 ia-data-model-spec / ta-scaffold-spec
  ADD COLUMN IF NOT EXISTS "mount_scope" text,          -- role | stage | project_resident | shared_profile
  ADD COLUMN IF NOT EXISTS "target_stage" text,
  ADD COLUMN IF NOT EXISTS "catalog_node_id" text;

ALTER TABLE "library_documents"
  ADD CONSTRAINT "chk_library_docs_mount_scope"
    CHECK ("mount_scope" IS NULL OR "mount_scope" IN ('role', 'stage', 'project_resident', 'shared_profile'));

CREATE UNIQUE INDEX IF NOT EXISTS "uq_library_docs_spec_code"
  ON "library_documents" ("workspace_id", COALESCE("project_id", '__workspace__'), "spec_code")
  WHERE "spec_code" IS NOT NULL;
```

---

## 3. `MIG-02`（`0090`）物理 DDL：分层任务池、P0 锁 P1、子任务、预警、调度与 CR 扩展

**签批复用限制**　[`0087`](../../apps/api/drizzle/0087_enoia_phase_a_workflows_and_acceptance.sql) 的 `acceptance_decisions` 记录任务候选产物的人工交付验收。`task_id`、`instance_id`、`candidate_artifact_id` 和 `candidate_revision_id` 均为非空外键。

- **既有交付验收**　存量记录和[无仓 PRD 验收](../../apps/api/src/enoia/v2-acceptance.ts)继续按交付验收解释，兼容未传 `gate_kind` 的现有写入。通过与打回均保留原结论，不能据此认定已完成 Gate 1 或高风险 L5 签批。`high_risk_l5` 仅用于 `requires_human_check=true` 的高风险 L5 签批。
- **拆单前的 Gate 1**　签批须能追溯到批次、获批范围、冻结版本和真人签批人。`gate1_decision_id` 与 `gate1.approved` 中的 `decisionId` 应指向同一份不可变证据。此时尚无本批次拆出的任务及候选修订，仅加 `gate_kind` 无法满足上述外键，不能伪造占位任务或借用交付验收。批次签批如何存储和关联待定。其他缺少任务及候选修订的签批也受同一限制。

[`0088`](../../apps/api/drizzle/0088_enoia_phase_a_commands_and_dependencies.sql) 还约束了依赖解锁证据和 Outbox 状态，当前没有 `retrying` 状态。下列增量示例没有解决这些映射，不能直接作为可执行迁移。

```sql
-- ============================================================================
-- 0090_enoia_v3_tiered_tasks_alerts_dispatch_review.sql
-- 目标：P0/P1/SHORTCUT 分层任务池、子任务门禁、TaskAlert、1:N 派发互斥锁、分区事件流、Outbox DLQ 与 S3-03 自动合并取证
-- ============================================================================

-- TBL-05: 可选交付批次 / 迭代包（Owner: task-flow/repo.ts）
CREATE TABLE "delivery_batches" (
  "id" text PRIMARY KEY NOT NULL,
  "workspace_id" text NOT NULL,
  "project_id" text NOT NULL,
  "batch_code" text NOT NULL,                            -- 如 BAT-ENOIA-M1
  "title" text NOT NULL,
  "tier_level" text DEFAULT 'T2' NOT NULL,              -- T1 | T2 | T3
  "workflow_revision_id" text,
  "gate1_status" text DEFAULT 'pending' NOT NULL,       -- not_required | pending | approved | rejected
  "gate1_decision_id" text,
  "frozen_baseline_refs" jsonb DEFAULT '{}'::jsonb NOT NULL, -- Gate 1 放行冻结的 PRD/IA/AA/TA 版本 ID 集合
  "status" text DEFAULT 'active' NOT NULL,              -- active | completed | cancelled
  "version" integer DEFAULT 1 NOT NULL,
  "created_by" text NOT NULL,
  "created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
  "updated_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
  CONSTRAINT "uq_delivery_batches_ws_id" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "uq_delivery_batches_code" UNIQUE ("workspace_id", "project_id", "batch_code"),
  CONSTRAINT "chk_delivery_batches_tier" CHECK ("tier_level" IN ('T1', 'T2', 'T3')),
  CONSTRAINT "chk_delivery_batches_gate1" CHECK ("gate1_status" IN ('not_required', 'pending', 'approved', 'rejected')),
  CONSTRAINT "chk_delivery_batches_status" CHECK ("status" IN ('active', 'completed', 'cancelled'))
);

-- TBL-06: 任务交付治理扩展主表（Owner: task-flow/repo.ts；1:1 挂接任务，严禁侵入上游 Kaneo task 表）
CREATE TABLE "task_delivery_profiles" (
  "task_id" text PRIMARY KEY NOT NULL,
  "workspace_id" text NOT NULL,
  "project_id" text NOT NULL,
  "batch_id" text,
  "catalog_node_id" text,
  "task_tier" text NOT NULL,                            -- P0_ARCH | P1_BIZ | SHORTCUT | GATE
  "tier_priority" smallint NOT NULL,                    -- P0_ARCH=100, SHORTCUT=80, P1_BIZ=50, GATE=90
  "state" text NOT NULL,                                -- 严格受控于 FSM-01（11 态）
  "dispatch_mode" text DEFAULT 'auto' NOT NULL,         -- auto | manual_assign | human_takeover
  "assigned_node_id" text,                              -- manual_assign 时指定目标端
  "assigned_user_id" text,                              -- human_takeover / 真人施工负责人
  "requires_human_check" boolean DEFAULT false NOT NULL,
  "task_brief" jsonb DEFAULT '{}'::jsonb NOT NULL,      -- G1-01 冻结装配的任务简报（含路径白名单/DocChunk 指针/校验命令）
  "brief_chunk_refs" jsonb DEFAULT '[]'::jsonb NOT NULL,-- 本任务依赖的 doc_chunk_id 列表，用于局部升版标脏
  "is_outdated" boolean DEFAULT false NOT NULL,
  "outdated_reason" text,
  "rework_count" smallint DEFAULT 0 NOT NULL,           -- 自动返工计数，上限 2（第 3 轮失败转 alert_human）
  "current_fence" integer DEFAULT 0 NOT NULL,
  "active_dispatch_id" text,
  "version" integer DEFAULT 1 NOT NULL,                 -- 乐观锁
  "created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
  "updated_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
  CONSTRAINT "uq_task_profiles_ws_task" UNIQUE ("workspace_id", "task_id"),
  CONSTRAINT "fk_task_profiles_batch" FOREIGN KEY ("workspace_id", "batch_id")
    REFERENCES "delivery_batches" ("workspace_id", "id"),
  CONSTRAINT "fk_task_profiles_catalog" FOREIGN KEY ("workspace_id", "catalog_node_id")
    REFERENCES "catalog_nodes" ("workspace_id", "id"),
  CONSTRAINT "chk_task_profiles_tier" CHECK ("task_tier" IN ('P0_ARCH', 'P1_BIZ', 'SHORTCUT', 'GATE')),
  CONSTRAINT "chk_task_profiles_state" CHECK ("state" IN (
    'waiting', 'queued', 'running', 'paused', 'need_check',
    'deterministic_check', 'code_reviewing', 'alert_human',
    'waiting_human', 'done', 'cancelled'
  )),
  CONSTRAINT "chk_task_profiles_dispatch_mode" CHECK ("dispatch_mode" IN ('auto', 'manual_assign', 'human_takeover')),
  CONSTRAINT "chk_task_profiles_rework" CHECK ("rework_count" BETWEEN 0 AND 10),
  CONSTRAINT "chk_task_profiles_fence" CHECK ("current_fence" >= 0)
);
CREATE INDEX "idx_task_profiles_pool_queue"
  ON "task_delivery_profiles" ("workspace_id", "project_id", "state", "tier_priority" DESC, "created_at" ASC);
CREATE INDEX "idx_task_profiles_outdated"
  ON "task_delivery_profiles" ("workspace_id", "project_id")
  WHERE "is_outdated" = true AND "state" NOT IN ('done', 'cancelled');

-- TBL-07: 复用 0088 既有 dependency_contracts，补齐 P0_ARCH 锁定 P1_BIZ 语义
ALTER TABLE "dependency_contracts"
  ADD COLUMN IF NOT EXISTS "dependency_kind" text DEFAULT 'biz_upstream' NOT NULL;

ALTER TABLE "dependency_contracts"
  ADD CONSTRAINT "chk_dependency_contracts_kind"
    CHECK ("dependency_kind" IN ('p0_arch_lock', 'biz_upstream', 'artifact_port'));

CREATE INDEX IF NOT EXISTS "idx_dependency_contracts_downstream_pending"
  ON "dependency_contracts" ("workspace_id", "downstream_task_id", "status")
  WHERE "status" <> 'satisfied';

-- TBL-08: 任务子项检查清单（Owner: task-flow/repo.ts；S3-03 自动合并硬门禁）
CREATE TABLE "task_subitems" (
  "id" text PRIMARY KEY NOT NULL,
  "workspace_id" text NOT NULL,
  "project_id" text NOT NULL,
  "task_id" text NOT NULL,
  "title" text NOT NULL,
  "is_completed" boolean DEFAULT false NOT NULL,
  "completed_by" text,
  "completed_at" timestamp,
  "sort_order" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
  "updated_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
  CONSTRAINT "fk_task_subitems_task" FOREIGN KEY ("workspace_id", "task_id")
    REFERENCES "task_delivery_profiles" ("workspace_id", "task_id"),
  CONSTRAINT "chk_task_subitems_title" CHECK (length(btrim("title")) > 0)
);
CREATE INDEX "idx_task_subitems_task_open"
  ON "task_subitems" ("workspace_id", "task_id", "is_completed");

-- TBL-09: AI 异常预警流（Owner: task-flow/repo.ts — 下沉至 L1，供 L2 dispatch 与 review 单向写入保 0 环）
CREATE TABLE "task_alerts" (
  "id" text PRIMARY KEY NOT NULL,
  "workspace_id" text NOT NULL,
  "project_id" text NOT NULL,
  "task_id" text NOT NULL,
  "dispatch_id" text,
  "fence" integer,
  "alert_type" text NOT NULL,                           -- ambiguity_blocked | ci_failed_limit | cr_rejected_limit | heartbeat_timeout | fatal_error
  "severity" text DEFAULT 'high' NOT NULL,              -- medium | high | critical
  "status" text DEFAULT 'open' NOT NULL,                -- open | acknowledged | resolved
  "summary" text NOT NULL,
  "context_payload" jsonb DEFAULT '{}'::jsonb NOT NULL, -- 提问原文 / 报错摘要 / CR 打回要点
  "resolved_by" text,
  "resolved_by_snapshot" text,
  "resolution_note" text,
  "resolved_at" timestamp,
  "created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
  CONSTRAINT "fk_task_alerts_task" FOREIGN KEY ("workspace_id", "task_id")
    REFERENCES "task_delivery_profiles" ("workspace_id", "task_id"),
  CONSTRAINT "chk_task_alerts_type" CHECK ("alert_type" IN (
    'ambiguity_blocked', 'ci_failed_limit', 'cr_rejected_limit', 'heartbeat_timeout', 'fatal_error'
  )),
  CONSTRAINT "chk_task_alerts_severity" CHECK ("severity" IN ('medium', 'high', 'critical')),
  CONSTRAINT "chk_task_alerts_status" CHECK ("status" IN ('open', 'acknowledged', 'resolved'))
);
CREATE INDEX "idx_task_alerts_open"
  ON "task_alerts" ("workspace_id", "project_id", "status", "created_at" DESC)
  WHERE "status" <> 'resolved';

-- TBL-10: 复用 0079 既有 runtime_nodes（即 AgentRegistry），扩展岗位能力标签、优雅排空与遥测（整合 R-15）
ALTER TABLE "runtime_nodes"
  ADD COLUMN IF NOT EXISTS "role_capabilities" text[] DEFAULT ARRAY['dev']::text[] NOT NULL,
  ADD COLUMN IF NOT EXISTS "draining_at" timestamp,
  ADD COLUMN IF NOT EXISTS "telemetry_snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL;

CREATE INDEX IF NOT EXISTS "idx_runtime_nodes_capabilities_gin"
  ON "runtime_nodes" USING GIN ("role_capabilities");

-- TBL-11: 1:N 任务派发、租约与防冲突主表（Owner: dispatch/repo.ts）
CREATE TABLE "task_dispatches" (
  "id" text PRIMARY KEY NOT NULL,
  "workspace_id" text NOT NULL,
  "project_id" text NOT NULL,
  "task_id" text NOT NULL,
  "node_id" text,                                       -- 端侧执行为 runtime_nodes.node_id；云端/人工可空
  "role_capability" text DEFAULT 'dev' NOT NULL,        -- dev | cr | qa | ops | security | perf | docs
  "dispatch_mode" text DEFAULT 'auto' NOT NULL,
  "fence" integer NOT NULL,
  "status" text NOT NULL,                               -- 受控于 FSM-02
  "worktree_branch" text,                               -- 隔离分支名（代码任务必填）
  "base_commit_sha" text,
  "head_commit_sha" text,
  "diff_sha256" text,
  "diff_object_key" text,                               -- MinIO Diff/产物包路径
  "deterministic_check_passed" boolean,
  "deterministic_summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "stop_requested_at" timestamp,
  "stop_acked_at" timestamp,
  "lease_expires_at" timestamp NOT NULL,
  "last_heartbeat_at" timestamp,
  "trace_id" text NOT NULL,
  "started_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
  "finished_at" timestamp,
  CONSTRAINT "uq_task_dispatches_ws_id" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "uq_task_dispatches_fence" UNIQUE ("workspace_id", "task_id", "fence"),
  CONSTRAINT "fk_task_dispatches_task" FOREIGN KEY ("workspace_id", "task_id")
    REFERENCES "task_delivery_profiles" ("workspace_id", "task_id"),
  CONSTRAINT "chk_task_dispatches_fence" CHECK ("fence" >= 1),
  CONSTRAINT "chk_task_dispatches_diff_sha" CHECK ("diff_sha256" IS NULL OR "diff_sha256" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "chk_task_dispatches_status" CHECK ("status" IN (
    'starting', 'running', 'paused', 'need_check',
    'deterministic_check', 'completed', 'stopped', 'failed'
  ))
);
-- 核心不变量 ①：数据库级部分唯一索引，保证同一任务同一时刻最多 1 条活跃派发（绝对不双派）
CREATE UNIQUE INDEX "uq_task_dispatches_single_active"
  ON "task_dispatches" ("workspace_id", "task_id")
  WHERE "status" IN ('starting', 'running', 'deterministic_check');
CREATE INDEX "idx_task_dispatches_heartbeat_scan"
  ON "task_dispatches" ("status", "lease_expires_at")
  WHERE "status" IN ('starting', 'running');

-- TBL-12: 派发运行事件流水表（Owner: dispatch/repo.ts；Append-Only + 按月原生分区防单表膨胀）
CREATE TABLE "task_dispatch_events" (
  "workspace_id" text NOT NULL,
  "project_id" text NOT NULL,
  "dispatch_id" text NOT NULL,
  "seq" integer NOT NULL,
  "fence" integer NOT NULL,
  "event_kind" text NOT NULL,
  "payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "trace_id" text NOT NULL,
  "created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
  PRIMARY KEY ("dispatch_id", "seq", "created_at"),
  CONSTRAINT "chk_dispatch_events_seq" CHECK ("seq" >= 1)
) PARTITION BY RANGE ("created_at");
-- 初始分区由部署脚本按月预建（示例：task_dispatch_events_2026_12，默认兜底分区防写入失败）
CREATE TABLE "task_dispatch_events_default" PARTITION OF "task_dispatch_events" DEFAULT;
CREATE INDEX "idx_dispatch_events_proj_time"
  ON "task_dispatch_events" ("workspace_id", "project_id", "created_at" DESC);

-- TBL-13: 扩展 0088 既有 command_outbox 并新增死信表 command_outbox_dlq（Owner: platform/repo.ts）
ALTER TABLE "command_outbox"
  ADD COLUMN IF NOT EXISTS "topic" text,                -- 如 gate1.approved / task.queued / dispatch.completed / task.merged / doc.version_published
  ADD COLUMN IF NOT EXISTS "trace_id" text,
  ADD COLUMN IF NOT EXISTS "payload_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
  ADD COLUMN IF NOT EXISTS "max_attempts" smallint DEFAULT 5 NOT NULL,
  ADD COLUMN IF NOT EXISTS "next_retry_at" timestamp;

CREATE INDEX IF NOT EXISTS "idx_command_outbox_poll"
  ON "command_outbox" ("state", "next_retry_at")
  WHERE "state" IN ('pending', 'retrying');

CREATE TABLE "command_outbox_dlq" (
  "id" text PRIMARY KEY NOT NULL,
  "workspace_id" text NOT NULL,
  "source_outbox_id" text NOT NULL,
  "topic" text NOT NULL,
  "effect_key" text NOT NULL,
  "trace_id" text,
  "payload_json" jsonb NOT NULL,
  "attempt_count" integer NOT NULL,
  "last_error_code" text,
  "last_error_message" text,
  "replayed_at" timestamp,
  "replayed_by" text,
  "moved_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL
);
CREATE INDEX "idx_command_outbox_dlq_pending"
  ON "command_outbox_dlq" ("workspace_id", "moved_at" DESC)
  WHERE "replayed_at" IS NULL;

-- TBL-14: 增量扩展 0087 既有不可变 review_evidence（S3-03 自动合并取证）与 acceptance_decisions（门禁类型）
ALTER TABLE "review_evidence"
  ADD COLUMN IF NOT EXISTS "dispatch_id" text,
  ADD COLUMN IF NOT EXISTS "diff_sha256" text,
  ADD COLUMN IF NOT EXISTS "deterministic_summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
  ADD COLUMN IF NOT EXISTS "subitems_closed_verified" boolean DEFAULT false NOT NULL,
  ADD COLUMN IF NOT EXISTS "auto_merged_commit" text;

-- delivery_acceptance 是兼容既有验收的示例取值。gate1_arch 仅标识门禁类型，批次签批的存储方式待定。
ALTER TABLE "acceptance_decisions"
  ADD COLUMN IF NOT EXISTS "gate_kind" text DEFAULT 'delivery_acceptance' NOT NULL;

ALTER TABLE "acceptance_decisions"
  ADD CONSTRAINT "chk_acceptance_decisions_gate_kind"
    CHECK ("gate_kind" IN ('delivery_acceptance', 'gate1_arch', 'high_risk_l5', 'qa_signoff', 'staging_release', 'prod_release', 'rollback'));
```

---

## 4. `MIG-03`（`0091`）物理 DDL：测试左移（`S4-01`）、缺陷回流与三环境发布台账

**失败记录与缺陷关联**　`API-QR-04` 针对已经写入的失败记录建单。`test_runs` 只追加，不能事后回填 `linked_bug_task_id`。建单事务须保留同一工作空间、同一项目内原失败记录与缺陷任务的关联，供修复合并后定位待复测场景和发布前核对缺陷。关联的存储方式待定，以下 DDL 未包含该部分。

```sql
-- ============================================================================
-- 0091_enoia_v3_quality_leftshift_and_releases.sql
-- 目标：Gate 1 左移测试场景库、自动化回归与人工走查留痕、缺陷回流、Test→Staging→Prod 发布与一键回滚台账
-- ============================================================================

-- TBL-15: 测试场景库（Owner: quality-release/repo.ts；支持 Gate 1 后 S4-01 并行左移写入初稿）
CREATE TABLE "test_cases" (
  "id" text PRIMARY KEY NOT NULL,
  "workspace_id" text NOT NULL,
  "project_id" text NOT NULL,
  "catalog_node_id" text NOT NULL,                      -- 锚定 L4/L5，支持按发布范围精准校验覆盖率
  "source_doc_revision_id" text,                        -- 生成依据的定稿架构/PRD 版本
  "case_code" text NOT NULL,
  "title" text NOT NULL,
  "category" text NOT NULL,                             -- functional | permission | idempotency | performance
  "exec_mode" text NOT NULL,                            -- automation | manual_walkthrough
  "generated_by" text DEFAULT 's4_01_agent' NOT NULL,   -- s4_01_agent | human
  "steps_spec" jsonb DEFAULT '{}'::jsonb NOT NULL,      -- 断言/请求模板/走查清单
  "status" text DEFAULT 'draft' NOT NULL,               -- draft | active | retest_required | deprecated
  "version" integer DEFAULT 1 NOT NULL,
  "created_by" text NOT NULL,
  "created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
  "updated_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
  CONSTRAINT "uq_test_cases_ws_id" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "uq_test_cases_code" UNIQUE ("workspace_id", "project_id", "case_code"),
  CONSTRAINT "fk_test_cases_catalog" FOREIGN KEY ("workspace_id", "catalog_node_id")
    REFERENCES "catalog_nodes" ("workspace_id", "id"),
  CONSTRAINT "chk_test_cases_category" CHECK ("category" IN ('functional', 'permission', 'idempotency', 'performance')),
  CONSTRAINT "chk_test_cases_exec_mode" CHECK ("exec_mode" IN ('automation', 'manual_walkthrough')),
  CONSTRAINT "chk_test_cases_status" CHECK ("status" IN ('draft', 'active', 'retest_required', 'deprecated'))
);
CREATE INDEX "idx_test_cases_scope"
  ON "test_cases" ("workspace_id", "project_id", "catalog_node_id", "status");

-- TBL-16: 测试执行记录（Owner: quality-release/repo.ts；Append-Only）
CREATE TABLE "test_runs" (
  "id" text PRIMARY KEY NOT NULL,
  "workspace_id" text NOT NULL,
  "project_id" text NOT NULL,
  "test_case_id" text NOT NULL,
  "batch_id" text,
  "environment" text NOT NULL,                          -- test | staging
  "exec_mode" text NOT NULL,                            -- automation | manual_walkthrough
  "verdict" text NOT NULL,                              -- passed | failed | blocked
  "evidence_ref" text,                                  -- MinIO 报告/截图对象路径
  "summary" text,
  "actor_user_id" text,                                 -- manual_walkthrough 必为真人
  "actor_snapshot" text,
  "executed_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
  CONSTRAINT "fk_test_runs_case" FOREIGN KEY ("workspace_id", "test_case_id")
    REFERENCES "test_cases" ("workspace_id", "id"),
  CONSTRAINT "chk_test_runs_env" CHECK ("environment" IN ('test', 'staging')),
  CONSTRAINT "chk_test_runs_verdict" CHECK ("verdict" IN ('passed', 'failed', 'blocked'))
);
CREATE INDEX "idx_test_runs_case_latest"
  ON "test_runs" ("workspace_id", "test_case_id", "executed_at" DESC);

-- TBL-17: 分环境发布与回滚台账（Owner: quality-release/repo.ts；Append-Only）
CREATE TABLE "release_records" (
  "id" text PRIMARY KEY NOT NULL,
  "workspace_id" text NOT NULL,
  "project_id" text NOT NULL,
  "environment" text NOT NULL,                          -- test | staging | prod
  "action_kind" text DEFAULT 'deploy' NOT NULL,         -- deploy | rollback
  "scope_catalog_node_ids" text[] NOT NULL,             -- 本次精准发布的 L4/L5 范围
  "release_version" text NOT NULL,
  "commit_sha" text NOT NULL,
  "artifact_digest" text,
  "release_notes" text NOT NULL,
  "uat_confirmation_ref" text,                          -- Prod 发布必填业务 UAT 确认登记引用
  "rollback_target_id" text,                            -- action_kind='rollback' 时指向目标历史版本
  "acceptance_decision_id" text,                        -- Staging/Prod/回滚强制关联 HUMAN_ONLY 签批
  "created_by" text NOT NULL,
  "created_by_snapshot" text NOT NULL,
  "created_at" timestamp DEFAULT (now() AT TIME ZONE 'utc') NOT NULL,
  CONSTRAINT "uq_release_records_ws_id" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "fk_release_records_rollback" FOREIGN KEY ("workspace_id", "rollback_target_id")
    REFERENCES "release_records" ("workspace_id", "id"),
  -- 示例仅适用于能满足 0087 任务与候选修订约束的签批，其他签批的引用方式待定。
  CONSTRAINT "fk_release_records_decision" FOREIGN KEY ("workspace_id", "acceptance_decision_id")
    REFERENCES "acceptance_decisions" ("workspace_id", "id"),
  CONSTRAINT "chk_release_records_env" CHECK ("environment" IN ('test', 'staging', 'prod')),
  CONSTRAINT "chk_release_records_action" CHECK ("action_kind" IN ('deploy', 'rollback')),
  CONSTRAINT "chk_release_records_scope_nonempty" CHECK (cardinality("scope_catalog_node_ids") >= 1),
  CONSTRAINT "chk_release_records_human_gate" CHECK (
    ("environment" = 'test' AND "action_kind" = 'deploy')
    OR "acceptance_decision_id" IS NOT NULL
  ),
  CONSTRAINT "chk_release_records_prod_uat" CHECK (
    "environment" <> 'prod' OR "action_kind" = 'rollback' OR "uat_confirmation_ref" IS NOT NULL
  )
);
CREATE INDEX "idx_release_records_env_time"
  ON "release_records" ("workspace_id", "project_id", "environment", "created_at" DESC);
```

*(注：`test_runs` 与 `release_records` 在正式迁移脚本中参照 `0087` 挂载 `BEFORE UPDATE OR DELETE` 防篡改触发器，统一抛 `ERRCODE = '23514'` 强制 Append-Only。)*

---

## 5. 权威状态机与合法跃迁矩阵（`FSM-01`–`FSM-03`）

### 5.1 `FSM-01`｜任务交付主状态机（`task_delivery_profiles.state`）

按[产品规范第 3 节](../product/requirements-to-dispatch.md#三任务入池与研发派发)，联合评审放行后可同批生成 P0 和 P1。`waiting` 已在池中等待自身前置，`queued` 表示可参与调度。无关联 P0 的 P1 无需等待其他模块的 P0。符合 [G1-01 §3](../engineering/standards/G1-01-task-split-brief-spec.md#3-t1--t2--t3-精确判定门槛与快捷直入通道shortcut红线) 的 `SHORTCUT` 可直接排队，仍受简报和质量门禁约束。

> 终态集合：**`done`、`cancelled`**。任何不在下表的 `(from, to)` 组合均由服务层拦截并返 `409 INVALID_STATE_TRANSITION`。

| 跃迁 ID | 源状态 | 目标状态 | 触发动作 / 事件 | 前置硬守卫（不满足必拦） | 同事务副作用 |
| --- | --- | --- | --- | --- | --- |
| `FSM01-01` | `waiting` | `queued` | P0/上游依赖解锁 | 指向本任务的所有有效依赖（含 `p0_arch_lock`）均已 `satisfied` | 写 `task.queued` Outbox 瘦事件 |
| `FSM01-02` | `queued` | `running` | 调度抢锁 / 人工指派 | 权限与依赖校验通过，端侧派发须有空闲槽位、能力匹配且满足[独立注册的执行单元串行约束](enoia-target-architecture-v3.md#42-关键机制详解v3-完整闭环) + 部分唯一索引防双派 + `version` 匹配 | `current_fence += 1`；建 `task_dispatches`；槽位 +1 |
| `FSM01-03` | `running` | `paused` | 遇歧义提问 | `fence == current_fence` | 立即释放端侧槽位；写 `task_alerts(ambiguity_blocked)` |
| `FSM01-04` | `paused` | `queued` | 人工澄清回复 | 关联 `ambiguity_blocked` 预警已置 `resolved` | 写 `task.queued` Outbox 重新入池 |
| `FSM01-05` | `running` | `need_check` | 2 分钟无心跳超时 | 控制面不在重启宽限期内 + `lease_expires_at < now()` | 标记 `stop_requested_at`；写 `task_alerts(heartbeat_timeout)` |
| `FSM01-06` | `need_check` | `running` | 旧端同 `fence` 恢复报活 | 尚未发生重派且 `fence == current_fence` | 刷新租约；自动关闭心跳预警 |
| `FSM01-07` | `need_check` | `queued` | 确认停机/隔离重派 | 已下发/排队 `STOP` 指令且隔离 `worktree` | 释放旧槽位；写 `task.queued` 等待新 `fence` |
| `FSM01-08` | `running` | `deterministic_check` | 研发 Agent 交卷 | `fence == current_fence` + 产物/Diff SHA-256 校验通过 | 触发或核验 `ProjectWorkspace.verify_commands` |
| `FSM01-09` | `deterministic_check` | `queued` | 确定性校验失败（可返工） | `deterministic_check_passed = false` 且 `rework_count < 2` | `rework_count += 1`；带失败日志写 `task.queued`（**绝不调 CR Agent**） |
| `FSM01-10` | `deterministic_check` | `alert_human` | 确定性校验超限 | `deterministic_check_passed = false` 且 `rework_count >= 2` | 停止自动重试；写 `task_alerts(ci_failed_limit)` |
| `FSM01-11` | `deterministic_check` | `code_reviewing` | 确定性校验全绿 | `deterministic_check_passed = true` | 写 `dispatch.completed` Outbox 派发全新只读隔离 `S3-03` CR Agent |
| `FSM01-12` | `code_reviewing` | `queued` | CR 打回或子项未闭环（可返工） | `rework_count < 2` | 落 `review_evidence`；`rework_count += 1`；写 `task.queued` |
| `FSM01-13` | `code_reviewing` | `alert_human` | CR 打回超限（第 3 轮仍不过） | `rework_count >= 2` | 落 `review_evidence`；写 `task_alerts(cr_rejected_limit)` 转人工接管 |
| `FSM01-14` | `code_reviewing` | `done` | **CR 全绿自动合并** | CR `verdict=approve` + **`task_subitems` 100% 完成** + `requires_human_check=false` + 自动合并成功 | 落 `review_evidence(auto_merged_commit)`；写 `task.merged` Outbox；消费者重算相关下游任务的依赖，或将缺陷对应的场景置 `retest_required` |
| `FSM01-15` | `code_reviewing` | `waiting_human` | CR 全绿需高风险把关 | CR `verdict=approve` + 子项 100% 完成 + **`requires_human_check=true`** | 推送待办至真人「待我处理」工作台 |
| `FSM01-16` | `waiting_human` | `done` | 真人签批通过（`:approve`） | 强校验 **`HUMAN_ONLY`** 真人会话 + `version` 匹配 | 落不可变 `acceptance_decisions`；执行合并；写 `task.merged` Outbox |
| `FSM01-17` | `waiting_human` | `queued` | 真人打回（`:reject`） | 强校验 `HUMAN_ONLY` + 非空驳回意见 | 落 `acceptance_decisions(rejected)`；旧评审证据失效；写 `task.queued` |
| `FSM01-18` | `alert_human` | `queued` | 人工修复/接管后重派 | 关联 `open` 预警已 `resolved` + 可选重置 `rework_count=0` | 写 `task.queued` 或由人工直接提交进入校验 |
| `FSM01-19` | 非终态任意状态 | `cancelled` | 取消任务（`:cancel`） | 项目管理员或负责人权限 | 若有活跃派发同步记 `STOP` 指令并释放槽位 |

### 5.2 `FSM-02`｜派发实例状态机（`task_dispatches.status`）

- 合法流转：`starting → running → {paused | need_check | deterministic_check | stopped | failed}`；`need_check → {running | stopped}`；`deterministic_check → {completed | failed | stopped}`。
- **单向 `fence` 铁律**：一旦新派发产生（`fence = N+1`），所有携带 `fence <= N` 的上报（心跳、事件、交卷）统一拒绝返回 `409 STALE_FENCE`，且旧端重连时必先下发 `STOP(dispatch_id, fence=N)`。

### 5.3 `FSM-03`｜三环境精准发布门禁状态机（`release_records`）

缺陷修复合并后，原场景进入 `retest_required`，仍计入本次范围的质量检查。复测须追加 `test_runs` 记录，复测通过后才能解除待复测阻塞。修复前的通过记录不能替代复测。

| 目标环境 | 准入校验规则（按本次 `scope_catalog_node_ids` 精确计算） | 权限门禁 |
| --- | --- | --- |
| **`test`** | 范围内全部 `P0_ARCH` 与 `P1_BIZ` 任务均为 `done` 且已合并 | `ALLOW` / `AUTO_GATE`（合并自动解锁） |
| **`staging`** | 范围内无 `retest_required` 场景，全部 `active` 场景（自动化和人工走查）的最新 `test_runs.verdict` 均为 `passed`，且关联的 P0/P1 缺陷清零 | 强制 **`HUMAN_ONLY`** 签批落 `acceptance_decisions(staging_release)` |
| **`prod`** | 已通过 `staging` 校验 + 登记非空外部业务 `uat_confirmation_ref` | 强制 **`HUMAN_ONLY`** 签批落 `acceptance_decisions(prod_release)` |
| **任意环境 `rollback`** | 指向同环境历史有效 `release_records(id)`（代码回滚天然兼容 `0089+` 向前兼容 DDL） | 强制 **`HUMAN_ONLY`** 签批落 `acceptance_decisions(rollback)` |

---

## 6. Enoia 快照策略（`MDM-xx`）与数据库硬约束核对

### 6.1 人员与外部引用快照策略

| 语义 ID | 引用对象 | 策略 | 落库字段 |
| --- | --- | --- | --- |
| `MDM-01` | 签批人 / 处置人 / 发布人 | 鉴权实时查 Better Auth + 证据表固化快照 | `actor_user_id` + `actor_snapshot` / `created_by_snapshot`（姓名与角色快照，防离职改名污染审计） |
| `MDM-02` | 任务上下文（PRD / 架构 / 工程路径） | 拆单建单时冻结 `TaskBrief` 快照 + 记录 `brief_chunk_refs` | `task_delivery_profiles.task_brief` + `brief_chunk_refs`（上游升版不热改，仅精准标 `is_outdated=true`） |
| `MDM-03` | 端侧执行模型与算力环境 | 每次派发固化当时快照 | 复用 `node_attempts.actual_backend_snapshot` 与 `runtime_nodes.telemetry_snapshot` |

### 6.2 数据库约束与应用层检查的分工

1. **单任务互斥**　`uq_task_dispatches_single_active` 只约束同一工作空间、同一任务的活跃派发。派发事务还要按 [ADR 0023](../decisions/0023-按独立注册的执行单元串行派发任务.md) 检查目标执行单元是否已被其他任务占用。节点槽位数和上述索引均无法单独保证执行单元串行。
2. **过期 `fence` 拒写** → `uq_task_dispatches_fence` + `task_delivery_profiles.current_fence` 条件更新校验。
3. **P0 锁 P1 不偷跑** → `dependency_contracts(dependency_kind='p0_arch_lock')` + `idx_dependency_contracts_downstream_pending` 门禁检查。
4. **子项未闭环禁自动合并** → `idx_task_subitems_task_open` + `review_evidence.subitems_closed_verified` 校验。
5. **Staging / Prod / 回滚强制真人签批**　`chk_release_records_human_gate` 要求签批引用非空，外键检查工作空间内的记录存在。`chk_release_records_prod_uat` 检查生产部署的 UAT 引用非空。真人身份、签批结论与本次发布范围的匹配仍需应用层校验。
6. **大流水表不拖垮主库** → `task_dispatch_events` 原生按月 `PARTITION BY RANGE (created_at)` + `DETACH PARTITION` 归档。
