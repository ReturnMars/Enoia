---
verified: 2026-12-11
status: discussing
date: 2026-12-11
spec_code: S2-01
skill_id: ia-data-model-spec
mount_scope: role
target_stage: STAGE 2 · IA（信息与数据架构）
tier_policy: T3 必全量编写 / T2 必编写本迭代新增及变更表、索引、迁移脚本与状态机 / T1 不改库表时跳过
---

# S2-01｜数据模型设计规范（IA）

> **草案声明（`status: discussing`）**：本文件为公司级通用技术架构 5 份规范（`S2-01`–`S2-04`、`G1-01`）中的第 3 份落地草案，对应产品 16 份规范框架中的 **`S2-01`（`ia-data-model-spec`）**。定稿审批后将迁入 `docs/engineering/standards/`，作为岗位技能挂载至 **架构设计 Agent（IA）**、**研发实现 Agent（`S3-01`/`S3-02`）**、**代码审查 Agent（`S3-03`）** 与 **测试质检 Agent（`S4-01`）**。
>
> - **配套基础设施规范**：[S2-04 技术栈、中间件与部署架构规范](S2-04-ta-deploy-nfr-spec.md)（含 `xinchuang_enabled` 开关与大表阈值）
> - **配套技术栈附表**：[公司四大技术栈工程附表](tech-stack-profiles.md)（各栈 DDL 迁移工具）
> - **参考实战样板**：[Orbyt 0089+ 物理数据模型 DDL 与状态机设计](../2026-12-11-Orbyt-0089增量物理数据模型与状态机设计.md)

---

## 1. 规范定位、分级裁剪与 Orbyt 消费契约

### 1.1 本规范解决什么核心断层？
在真实企业级 PRD 中，业务侧常在多个页面章节散落中文字段说明表，直接交给研发或 AI 编码会引发 5 类高危事故：
1. **字段同名不同义 / 散落无主**：同一个单据字段在新增页、审批页、导出页口径不一，无人拍板唯一权威物理表结构；
2. **字段类型严重漂移**：如将业务枚举、地区编码误标为 `Boolean`，金额在不同接口间在 `String` / `Double` / `Number` 之间混用导致精度丢失；
3. **缺状态机与防并发约束**：状态跃迁全靠代码里散落的 `if/else`，缺少合法跃迁矩阵、乐观锁与部分唯一索引，高并发下极易重复提交或非法跳态；
4. **主数据快照策略不明**：未区分“实时查主数据”与“历史单据冗余快照”，导致供应商/物料/组织改名后污染全部历史账单；
5. **破坏性 DDL 阻断回滚**：直接删列、改列名或无默认值加非空列，导致应用发布故障时无法一键回滚。

### 1.2 分级裁剪规则（T1 / T2 / T3）

| 变更级别 | 适用场景 | 本规范执行要求 |
| --- | --- | --- |
| **T1 轻量变更 / 缺陷** | 不建表、不加减列、不改索引与核心状态机 | **直接跳过**，走任务池快捷通道 |
| **T2 标准特性迭代（~80%）** | 新增业务子表、加列/索引、调整或扩展状态机 | **必写本次迭代受影响的 §2（变更 DDL）、§4（状态机增量）、§5（新接入主数据策略）与 §6（向前兼容迁移与回滚方案）** |
| **T3 系统级架构包（0→1 / 重构）** | 0→1 新项目、核心领域重构、国产信创库迁移 | **完整编写本规范 §2–§7 全部章节**，输出可直接执行的基线 DDL 与完整状态机 |

### 1.3 Orbyt 平台与下游 Agent 消费契约
- **知识库拆章（`DocChunk`）**：按 `H2` 独立切块；使用 4 类稳定语义 ID：
  - **`TBL-xx`**：物理表（含唯一写表归属域 `Owner`）；
  - **`FSM-xx`**：权威状态机定义；
  - **`MDM-xx`**：主数据引用与冗余快照策略；
  - **`MIG-xx`**：增量迁移批次与向前兼容回滚策略。
- **下游消费方**：
  - **研发实现 Agent（`S3-01`/`S3-02`）**：直接对照 `TBL-xx` 编写 Drizzle/Flyway/SQL 迁移脚本与 Entity/DAO，严格对照 `FSM-xx` 编写状态跃迁校验；
  - **代码审查 Agent（`S3-03`）**：核查物理表写入归属是否越界、金额/时间类型是否违规、是否存在破坏性 DDL 或遗漏租户索引；
  - **测试左移 Agent（`S4-01`）**：Gate 1 放行后直接读取 `FSM-xx` 的合法/非法跃迁表与 `CHECK`/唯一约束，自动生成边界值、并发冲突与非法跳态测试用例。

---

## 2. 从 PRD 中文字段表收敛为权威物理表 DDL

### 2.1 五类标准物理表分层与命名纪律

| 表类别 | 职责与边界 | 命名与扩展要求 |
| --- | --- | --- |
| **主单据表** | 承载业务核心聚合根（如采购策划方案、任务主表） | 业务域前缀或模块语义复数/单数全项目统一，全小写 `snake_case`（如 `ppm_plans`） |
| **子表 / 孙表** | 一对多明细项（如策划标段明细、任务子项） | 必带父表外键与 `(tenant_id, parent_id)` 联合索引；禁把需高频检索/统计的明细塞进单列 `JSONB` |
| **版本 / 证据表** | 文档版本、评审记录、签批决定 | **强制只增不改（Append-Only）**，必含不可变递增版本号 `version_no` 与内容校验和 `sha256` |
| **流水 / 事件表** | 运行日志、状态变更流水、Outbox 发件箱 | **强制只增不改**；预估 5 年超 1,000 万行必声明按月原生分区（`RANGE (created_at)`） |
| **配置 / 字典表** | 规则配置、工作流模板、16 份规范元数据 | 低写高读，变更须留版本或操作审计 |

**统一命名硬规则**：
- 全部表名、列名、索引名统一使用 **小写英文 + 下划线（`snake_case`）**，禁止拼音缩写（如 `cgbh`）、禁止驼峰混写、禁止超 60 字符；
- 约束与索引统一前缀：唯一约束 `uq_<表>_<列>`、普通索引 `idx_<表>_<列>`、外键 `fk_<表>_<目标>`、检查约束 `chk_<表>_<规则>`。

### 2.2 PRD 字段类型纠偏与精确物理类型映射表（严禁原样照抄 PRD 错误类型）

| 业务字段语义 | PRD 常见坑（架构师必须纠偏） | 权威物理类型（PG / MySQL / 通用 ANSI） | 强制约束与代码约定 |
| --- | --- | --- | --- |
| **业务编码 / 单据号** | 仅写“字符”，未定长度与唯一性 | `VARCHAR(64)` + `UNIQUE(tenant_id, code)` | 明确编码生成规则与非空去空白 `CHECK` |
| **金额 / 预算 / 含税价** | 在 `String` / `Number` / `Double` 间混用 | **`DECIMAL(18, 2)`**（单价/汇率用 `DECIMAL(20, 4)`） | **严禁使用 `FLOAT` / `DOUBLE`**；默认币种或显式带 `currency_code CHAR(3)` |
| **数量 / 税率 / 百分比** | 浮点存储或单位不明 | 数量 `DECIMAL(18, 4)` 或 `BIGINT`；比例 `DECIMAL(8, 4)` | 列注释必写清计量单位与小数精度 |
| **业务枚举 / 字典 / 地区** | **高频踩坑：把枚举/省份/类型误标为 `Boolean`** | **`VARCHAR(32)`**（可读英文编码）或统一字典码 | 仅纯真/假开关允许 `BOOLEAN`；所有枚举须附 `CHECK (... IN (...))` 或字典域编码 |
| **时间戳 / 业务日期** | 混用字符串、秒级整数、无时区本地时间 | 时间点统一 **UTC `TIMESTAMP` / `TIMESTAMPTZ`**；纯业务日历日用 **`DATE`** | API 传输统一 ISO-8601 UTC 字符串，严禁存 `"2026/3/16"` 脏文本 |
| **长文本 / 富文本 / 扩展属性** | 随手把 MB 级正文塞进高频列表主表 | 热点表不放 `>4 KB` 文本；大文档落对象存储（`S2-04`），主表仅存 `content_ref` + `sha256` | `JSONB` 仅用于非高频过滤的结构化扩展快照，须声明 Schema 版本 |

### 2.3 脱敏示范：PRD 散落字段表 → 权威物理 DDL

> 例：企业采购策划 PRD 中在多个章节散落“是否跨省（误标 Boolean，实为区域范围枚举）”、“估算金额（时而 String 时而 Number）”、“编制单位”等字段，在 `S2-01` 中必须收敛为唯一权威 DDL：

```sql
-- TBL-01: 采购策划主表（唯一写主：MOD-PLAN）
CREATE TABLE ppm_plans (
  id                BIGINT PRIMARY KEY,                    -- 有序雪花 ID（项目头锁定）
  tenant_id         VARCHAR(36) NOT NULL,                  -- 多租户隔离列
  org_id            VARCHAR(36) NOT NULL,                  -- 行级组织权限隔离列
  plan_code         VARCHAR(64) NOT NULL,                  -- 采购策划编号
  title             VARCHAR(200) NOT NULL,
  region_scope_code VARCHAR(32) NOT NULL,                  -- 纠偏：非 Boolean，枚举 LOCAL/CROSS_PROVINCE/NATIONAL
  estimated_amount  DECIMAL(18, 2) NOT NULL DEFAULT 0.00,  -- 纠偏：严禁浮点与 String
  currency_code     CHAR(3) NOT NULL DEFAULT 'CNY',
  org_name_snapshot VARCHAR(128) NOT NULL,                 -- MDM 快照：编制时组织名，防主数据改名污染历史单据
  status            VARCHAR(32) NOT NULL DEFAULT 'DRAFT',  -- 受控于 FSM-01
  version           INTEGER NOT NULL DEFAULT 1,            -- 乐观锁版本号
  created_by        VARCHAR(64) NOT NULL,
  created_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by        VARCHAR(64) NOT NULL,
  updated_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  deleted_at        TIMESTAMP NULL,
  CONSTRAINT uq_ppm_plans_code UNIQUE (tenant_id, plan_code),
  CONSTRAINT chk_ppm_plans_amount CHECK (estimated_amount >= 0),
  CONSTRAINT chk_ppm_plans_region CHECK (region_scope_code IN ('LOCAL', 'CROSS_PROVINCE', 'NATIONAL'))
);
```

---

## 3. 主键、多组织隔离、乐观锁与不可变/删除标准列

### 3.1 主键生成基线（已拍板）
- **唯一推荐方案**：采用**时间有序分布式 ID**，具体二选一并在项目架构文档头部 YAML 锁定：
  1. **有序 `BIGINT`（雪花算法 / TSID）**：适合 Java/Go 高写入企业库、索引占用小、天然按时间顺序插入；
  2. **有序 `TEXT` / `VARCHAR(36)`（`UUIDv7` 或时间前缀 CUID2）**：适合 TypeScript/Node 与跨端生成（如 Orbyt 现有 `0085`–`0088` 统一采用 `text` 主键）。
- **严禁事项**：严禁使用完全随机的 **`UUIDv4`** 作为关系库聚集主键（引发严重 B+Tree 随机页分裂与缓存抖动）；严禁将数据库物理自增 `SERIAL/AUTO_INCREMENT` 直接暴露为面向外部的可枚举业务单号。

### 3.2 标准系统列清单（所有业务表默认强制携带）

| 列分类 | 推荐列名与类型 | 强制作用 |
| --- | --- | --- |
| **租户/范围隔离** | `tenant_id`（或 `workspace_id` + `project_id`） | 全链路行级数据隔离；高安全系统推荐建立 `UNIQUE(tenant_id, id)` 并以复合外键从数据库层杜绝跨租户串单 |
| **行级组织权限** | `org_id` / `owner_user_id`（按业务需要） | 支撑“本部门/本公司/本人可见”行级权限拦截 |
| **并发乐观锁** | `version INTEGER NOT NULL DEFAULT 1`（或 `status_revision`） | 所有编辑、审批、状态跃迁更新必带 `WHERE id = ? AND version = ?`，返回影响行数 `0` 统一抛出 `409 Conflict` |
| **审计四件套** | `created_by / created_at / updated_by / updated_at` | 完整追踪最后变更人与 UTC 时间（涉及人员改名需留痕的审批表补 `actor_snapshot`） |
| **删除 / 不可变策略** | 见 §3.3 分类红线 | 严禁各模块随意发明 `del_flag=0/1/2` 混乱编码 |

### 3.3 删除策略与 Append-Only 不可变红线（已拍板）
1. **常规业务主单据**：默认采用**状态作废（如 `CANCELLED` / `VOID`）或时间戳软删除（`deleted_at TIMESTAMP NULL`）**；唯一约束须配合部分唯一索引（如 `WHERE deleted_at IS NULL`）确保作废/软删后允许重建编码。
2. **版本表、评审与签批证据表、审计日志表、事件流水表**：**强制只增不改（Append-Only）**——绝不提供 `deleted_at`，严禁 `UPDATE` 覆写历史内容或 `DELETE` 物理删除（PG 等库推荐加防篡改触发器拦截，返回 `23514` 异常）；纠错必须通过写入新版本（`vN+1`）或追加冲正/撤销记录实现。

---

## 4. 权威状态机与合法跃迁矩阵（`FSM-xx`）

> 借鉴 **阿里/字节核心单据状态机治理经验**：任何含 3 个以上状态的业务实体，**必须在 `S2-01` 给出唯一权威状态机跃迁表**。代码只能查表驱动或严格对照表校验，严禁在各接口散写硬编码状态判断。

### 4.1 必填状态机跃迁表模板（以 `FSM-01` 示范）

| 语义 ID | 源状态（`from_state`） | 目标状态（`to_state`） | 触发动作 / 事件 | 前置硬守卫（不满足必返 `409` / `403`） | 同事务副作用（Outbox / 锁 / 证据） |
| --- | --- | --- | --- | --- | --- |
| `FSM-01-T1` | `DRAFT` | `IN_APPROVAL` | 提交审批（`:submit`） | 必填字段完整 + 至少 1 条有效明细 + `version` 匹配 | 冻结主子表快照；写 `plan.submitted` Outbox 对接 `PT-LCPT` |
| `FSM-01-T2` | `IN_APPROVAL` | `APPROVED` | 审批通过回调 | 来源校验通过 + 幂等 `receipt_id` 未消费 | 写 `plan.approved` Outbox 通知下游业务域 |
| `FSM-01-T3` | `IN_APPROVAL` | `DRAFT` | 审批驳回回调 | 附带非空驳回意见 | 失效旧审批凭证，记录驳回流水，允许修改重提 |
| `FSM-01-T4` | `DRAFT` | `VOID` | 作废（`:void`） | 仅创建人或管理员 + 无在途下游单据 | 记审计日志；进入终态，禁止再次跃迁 |

- **终态铁律**：表中明确标注终态集合（如 `APPROVED` / `VOID`）；任何不在本表中的 `(from_state, to_state)` 组合均为**非法跃迁**，服务层必须统一拒绝并返回 `409 INVALID_STATE_TRANSITION`。
- **测试左移直连**：`S4-01` 测试质检 Agent 将自动遍历本表，为每一条合法跃迁生成正向用例、为关键跨态（如 `DRAFT → APPROVED`、`VOID → DRAFT`）生成必拦截 `409` 负面用例。

---

## 5. 主数据（`PT-ZSJ`）实时查 vs 本地快照冗余策略（`MDM-xx`）

> 解决企业多域协作中“主数据到底存不存本地”的经典扯皮问题：架构师必须对每个引用的外部主数据对象逐一填表定死。

| 语义 ID | 主数据对象（`PT-ZSJ`） | 同步/访问模式（三选一） | 业务表落地字段规范 | 选型依据（防历史污染原则） |
| --- | --- | --- | --- | --- |
| `MDM-01` | 组织机构 / 部门树 | **短缓存实时查 + 历史单据存名称快照** | 存 `org_id` + `org_name_snapshot` | 组织权限判断须实时生效，但历史已审批单据展示当时的编制部门名不得被后续部门改名篡改 |
| `MDM-02` | 客商 / 供应商 / 物料 | **单据落库固化关键快照列** | 存 `supplier_id` + `supplier_name_snapshot` + `tax_no_snapshot` | 财务、采购、合同单据具备审计法律效力，必须还原交易发生时的主体信息与规格 |
| `MDM-03` | 员工 / 操作人 | **鉴权实时查 + 审批/签批存 `actor_snapshot`** | 存 `actor_user_id` + `actor_snapshot`（姓名/工号 JSON） | 员工离职或改名后，历史签批证据与审计记录仍可清晰还原责任人 |
| `MDM-04` | 高频过滤型基础目录 | **异步订阅同步本地只读副本表** | 独立本地只读表 `mdm_*_mirror`，带 `synced_at` | 仅当业务列表必须按主数据属性分页 `JOIN` 过滤且远程 RPC 无法满足延迟时启用；严禁业务代码直接写副本表 |

---

## 6. 索引设计、大表分区与向前兼容 DDL 迁移/回滚（`MIG-xx`）

### 6.1 索引设计 5 条红线
1. **租户/项目列优先入联合索引**：多租户或项目隔离表的高频查询联合索引首列优先放 `tenant_id` / `(workspace_id, project_id)` + 状态/排序列（如 `(workspace_id, project_id, status, created_at DESC)`）。
2. **用部分唯一索引实现并发互斥锁与软删唯一性**：
   - 示例（单任务同一时刻仅允许 1 条活跃派发）：`CREATE UNIQUE INDEX uq_active_dispatch ON task_dispatches (task_id) WHERE status IN ('starting', 'running', 'draining');`
   - 示例（软删后可复用编码）：`CREATE UNIQUE INDEX uq_code_active ON ppm_plans (tenant_id, plan_code) WHERE deleted_at IS NULL;`
3. **禁止对大文本或低区分度单列建无意义 B-Tree 索引**（如单独对 `BOOLEAN` 建全表普通索引）。
4. **外键列原则上须建索引**（防止父表更新或关联查询触发全表扫描）。
5. **单表二级索引建议 ≤6 个**，写密集流水表 ≤3 个，平衡写放大。

### 6.2 千万级流水表按月原生分区规范
凡 `S2-04` §2 估算 5 年行数 **超过 1,000 万行** 的流水/事件/审计表：
- 建表即采用 **声明式按月范围分区（`PARTITION BY RANGE (created_at)`）**，主键包含分区键（如 `PRIMARY KEY (id, created_at)` 或 `(dispatch_id, seq, created_at)`）；
- 配套 P0 或定时运维作业提前预创建未来 3 个月分区，历史冷分区超过保留期后通过 `DETACH PARTITION` 归档至对象存储，严禁对千万大表执行巨型 `DELETE FROM ... WHERE created_at < ...` 锁表。

### 6.3 零停机向前兼容 DDL（Expand-Contract）与回滚纪律（对接 `S3-02` & `S4-05`）
为保障应用发布失败时可**分钟级一键回滚至上一稳定版本**，所有生产 DDL 迁移（`MIG-xx`）强制遵守 **向前兼容铁律**：
- **允许直接发布的兼容变更**：新增表、新增可空列（或带安全常量默认值的列）、`CONCURRENTLY`（PG）/ 在线加索引、放宽列长度。
- **严禁在单次发布中直接执行的破坏性 DDL**：✗ 直接 `DROP COLUMN` / `DROP TABLE`；✗ 直接 `RENAME COLUMN`；✗ 缩小列长度或变更不兼容数据类型；✗ 锁整表的长时间重写。
- **破坏性变更必须拆两期（Expand-Contract）**：第 1 期新增列并双写/回填 → 验证稳定无回滚风险后 → 第 2 期停止旧列读写 → 第 3 期再低峰清理旧列。
- **迁移脚本只增不改**：已进入测试/生产环境的迁移脚本文件（如 `0088_*.sql`、`V0012__*.sql`）**永久冻结严禁原地修改**；任何修复或补充必须新增下一编号迁移脚本，并随脚本附带「回滚评估声明（应用回滚时新库结构是否完全兼容旧版本代码）」。

### 6.4 信创与国产库兼容红线（可开关条款：仅 `xinchuang_enabled: true` 生效）
当项目头部 `xinchuang_enabled: true` 时（`false` 自动跳过为 `N/A`），本规范增加以下硬检查项（由 `S3-03` 自动审查）：
1. **严格避开国产库/Oracle 模式保留字**：禁止将表名或列名命名为 `order`、`level`、`comment`、`value`、`user`、`mode`、`size`、`key`、`date`、`number`、`type`、`status`（建议加语义前缀如 `plan_status`、`sort_order`、`node_level`）；
2. **标准 ANSI SQL 优先**：DDL 与业务 SQL 严禁依赖单一数据库的私有函数或非标扩展语法；涉及分页、正则、JSON 检索、Upsert 时必须在 `MIG-xx` 显式标注目标国产库（如达梦 DM8 / 人大金仓 KingbaseES）实测兼容写法；
3. **字符集与长度按字符语义声明**：中文字段统一按 UTF-8 字符数预留充足长度（避免按字节截断报错），标识统一小写不依赖大小写敏感双引号区分同名列。

---

## 7. 架构师输出模板与 Gate 1 / `S3-03` 自检清单

- [ ] **PRD 散落字段 100% 收敛**：本迭代 PRD 所有页面与接口涉及字段均已归入唯一 `TBL-xx` 物理表，且写主归属域与 `S2-03` 1:1 匹配。
- [ ] **类型纠偏无隐患**：无枚举/地区误用 `Boolean`、无金额使用浮点 `FLOAT/DOUBLE`、无大文本塞入热点列表表、时间统一 UTC。
- [ ] **标准系统列齐全**：主键符合有序分布式 ID 基线；租户/组织隔离列、乐观锁 `version`、审计四件套及软删/Append-Only 策略已写明。
- [ ] **状态机闭合无死角**：所有 ≥3 态实体已填全 `FSM-xx` 合法跃迁表，终态与前置硬守卫清晰，可直接驱动 `S4-01` 生成合法/非法跃迁用例。
- [ ] **主数据快照明确**：所有引用的外部主数据均已填全 `MDM-xx` 实时查 vs 快照冗余策略。
- [ ] **索引、分区与兼容迁移闭环**：关键查询均有联合索引、并发互斥锁已配部分唯一索引、千万表已声明按月分区、所有 `MIG-xx` 脚本满足向前兼容可回滚（开启 `xinchuang_enabled` 时已通过保留字与 ANSI SQL 核查）。
- [ ] **分块边界合规**：每个核心领域表组与状态机按 `H2` 清晰划分，便于 Orbyt `DocChunk` 精准拆块并注入对应 L5 的 `TaskBrief`。
