---
verified: 2026-12-11
status: discussing
date: 2026-12-11
spec_code: S2-02
skill_id: aa-api-contract-spec
mount_scope: role
target_stage: STAGE 2 · AA（应用与集成架构）
tier_policy: T3 必全量编写 / T2 必编写本迭代新增与变更 API、跨模块集成协议与权限声明 / T1 不改契约时跳过
---

# S2-02｜应用边界与 API 契约规范（AA）

> **草案声明（`status: discussing`）**：本文件为公司级通用技术架构 5 份规范（`S2-01`–`S2-04`、`G1-01`）中的第 4 份落地草案，对应产品 16 份规范框架中的 **`S2-02`（`aa-api-contract-spec`）**。定稿审批后将迁入 `docs/engineering/standards/`，作为岗位技能挂载至 **架构设计 Agent（AA）**、**前后端研发实现 Agent（`S3-01`）**、**代码审查 Agent（`S3-03`）** 与 **测试质检 Agent（`S4-01`/`S4-02`）**。
>
> - **上游数据模型规范**：[S2-01 数据模型设计规范（IA）](S2-01-ia-data-model-spec.md)（所有 API 字段与状态跃迁必须与 `TBL-xx`/`FSM-xx` 1:1 一致）
> - **配套底座与目录规范**：[S2-04 技术栈、中间件与部署架构规范](S2-04-ta-deploy-nfr-spec.md) · [S2-03 工程包目录与脚手架设计规范](S2-03-ta-scaffold-spec.md)
> - **参考实战样板**：[Orbyt v2 全量 REST / SSE / Outbox / WSS 接口与事件契约设计](../2026-12-11-Orbyt-v2全量接口与事件契约设计.md)

---

## 1. 规范定位、分级裁剪与 Orbyt 消费契约

### 1.1 本规范解决什么核心断层？
1. **补齐“只写零散外部接口、漏写内部 CRUD”的空白**：业务 PRD 往往只附 1–2 个对外部系统的草案接口，前端页面所需的列表、详情、新建、编辑、状态动作、导入导出全靠前后端联调时现吵现改；
2. **纠偏 PRD 草案接口类型与信封混乱**：统一请求/响应信封、错误码、字段类型（杜绝枚举标 `Boolean`、金额丢精度）、分页上限与写幂等头；
3. **把“一句话集成诉求”翻译为工程通信契约**：明确每个跨 L4/L5 与跨系统对接是同步 HTTP/RPC 还是异步 MQ/Outbox、是否经统一集成平台（`PT-JCPT`）、超时重试与失败补偿如何闭环；
4. **把权限与行级过滤写死在接口契约上**：杜绝“前端藏按钮、后端裸奔”的越权漏洞，同时让测试质检 Agent（`S4-01`/`S4-02`）可直接依据契约批量生成接口、幂等与越权回归用例。

### 1.2 分级裁剪规则（T1 / T2 / T3）

| 变更级别 | 适用场景 | 本规范执行要求 |
| --- | --- | --- |
| **T1 轻量变更 / 缺陷** | 纯内部实现修复，不改 URL、不增删改请求/响应字段、不改集成协议与权限 | **直接跳过**，走任务池快捷通道 |
| **T2 标准特性迭代（~80%）** | 新增/变更接口、调整集成协议、变更字段或权限范围 | **必写本次迭代受影响的 §3（`API-xx` 清单与 Schema）、§4（`INT-xx` 集成表）、§5（`EVT-xx` 事件）与 §6（`PERM-xx` 权限声明）** |
| **T3 系统级架构包（0→1 / 重构）** | 0→1 新项目、新增对外开放 API 或重大跨系统集成重构 | **完整编写本规范 §2–§7 全部章节**，先在文件头锁定路径动作风格、分页与错误码基线 |

### 1.3 Orbyt 平台与下游三方消费契约
- **知识库拆章（`DocChunk`）**：按 `H2` 独立切块；使用 4 类稳定语义 ID：
  - **`API-xx`**：HTTP / OpenAPI 端点契约；
  - **`INT-xx`**：跨 L4/L5 与跨系统集成通信协议；
  - **`EVT-xx`**：Outbox / MQ 异步瘦事件与 SSE 推送事件；
  - **`PERM-xx`**：接口权限与行级数据过滤策略。
- **三方并行消费（契约先行的最大收益）**：
  - **前后端研发 Agent（`S3-01`）**：依据 `API-xx` 先生成共享契约（如 `@orbyt/contracts` / OpenAPI / DTO），前后端可基于 Mock/Fake 并行开工不互相干等；
  - **代码审查 Agent（`S3-03`）**：逐项比对代码路由、状态码、错误码、幂等键与权限守卫是否与 `API-xx`/`PERM-xx` 一致；
  - **测试左移 Agent（`S4-01`/`S4-02`）**：Gate 1 放行后直接读取 `API-xx` + `PERM-xx` 生成正向契约、参数边界、重复幂等、未登录 `401` 与越权 `403` 自动化测试用例。

---

## 2. REST / OpenAPI 契约设计硬纪律（Google AIP + 企业网关兼容）

### 2.1 URL 命名与自定义动作风格锁定（项目文件头二选一，严禁混用）

```yaml
api_contract_lock:
  version_prefix: "/api/v1"             # 主版本前置，破坏性变更升主版本
  action_style: "colon_verb"            # 二选一锁定：colon_verb (Google AIP，推荐) | subpath_verb (兼容传统网关)
  pagination_default: "cursor"          # cursor (流水/大列表强制) | page_bounded (后台跳页，上限 100 且禁深翻页)
  idempotency_header: "Idempotency-Key"
  trace_header: "X-Trace-Id"
```

- **资源路径**：一律使用**小写复数名词 + 连字符**（如 `/api/v1/procurement-plans/{planId}`），严禁在 CRUD 路径中出现动词（禁止 `/getPlanList`、`/deletePlanById`）。
- **状态跃迁与非 CRUD 动作**：
  - 推荐 `colon_verb`（Google AIP-136）：`POST /api/v1/procurement-plans/{planId}:submit`、`:approve`、`:reject`、`:void`；
  - 若公司既有 `PT-JCKJ` 网关或旧框架不支持 URL 冒号，在文件头锁定 `subpath_verb`：`POST /api/v1/procurement-plans/{planId}/submit`；**同一项目内必须 100% 统一**。

### 2.2 统一响应信封、错误码与 HTTP 状态码映射

```json
// 成功响应信封（200 / 201 / 202）
{
  "ok": true,
  "data": { "...": "..." },
  "meta": { "traceId": "0194...", "nextPageToken": "eyJ...", "total": 120 }
}

// 失败响应信封（4xx / 5xx — 严禁返回 200 包裹业务错误码！）
{
  "ok": false,
  "error": {
    "code": "INVALID_STATE_TRANSITION",
    "message": "仅草稿状态的策划方案允许提交审批",
    "retryable": false,
    "traceId": "0194...",
    "details": [{ "field": "status", "reason": "expected DRAFT, got APPROVED" }]
  }
}
```

| HTTP 状态码 | 适用场景 | 标准错误码示例 | `retryable` |
| --- | --- | --- | --- |
| `200 / 201` | 同步读取/更新成功 / 创建成功 | — | — |
| `202 Accepted` | **长耗时操作（LRO）**：大批量导出/导入、大 PRD 拆章、批量派发；返回 `{ operationId, status }` | — | — |
| `400 / 422` | 入参语法/Schema 校验失败或业务规则不合法 | `VALIDATION_ERROR` / `BUSINESS_RULE_VIOLATION` | `false` |
| `401` | 未登录、Token 过期或签名无效 | `UNAUTHENTICATED` | `false` |
| `403` | 无菜单/按钮权限、跨租户/越组织访问、或非真人调用 `HUMAN_ONLY` 接口 | `FORBIDDEN` / `HUMAN_ONLY_REQUIRED` | `false` |
| `404` | 资源不存在（跨租户探针建议同样返 `404` 防资源枚举） | `NOT_FOUND` | `false` |
| `409` | 乐观锁冲突、非法状态跃迁、过期 `fence`、幂等键载荷冲突或唯一编码重复 | `VERSION_CONFLICT` / `INVALID_STATE_TRANSITION` / `STALE_FENCE` / `IDEMPOTENCY_CONFLICT` | 按场景 |
| `429` | 触发限流或配额耗尽 | `RATE_LIMITED` / `QUOTA_EXCEEDED` | `true` |
| `500 / 503` | 未预期服务异常或下游依赖暂不可用（严禁把内部堆栈与 SQL 暴露给前端） | `INTERNAL_ERROR` / `DEPENDENCY_UNAVAILABLE` | `true` |

### 2.3 分页、写幂等与精确类型铁律
1. **分页硬红线**：
   - 流水、日志、事件与大任务池列表**强制游标分页**（`pageSize` 默认 `20`、硬上限 `100` + 不透明 `pageToken`）；
   - 管理后台若有明确跳页诉求，允许 `page` + `pageSize`，但同样强制 `pageSize <= 100` 且限制深翻页深度（如 `page * pageSize <= 10,000`），超限返回引导筛选或走 `202` 异步导出，**严禁提供无上限全表拉取接口**。
2. **写幂等铁律**：所有创建（`POST`）、状态提交/审批动作与外部回调必须支持 `Idempotency-Key`（建议 UUIDv4/v7），服务端按 `(principal, command, idempotency_key)` 落防重收据并校验 `request_hash`：同键同载荷返回原结果，同键异载荷必返 `409 IDEMPOTENCY_CONFLICT`。
3. **JSON 类型铁律**：金额字段推荐以**定点数字符串**（如 `"125000.00"`，与 `DECIMAL(18,2)` 无损互转）或统一高精度规范传输，严禁依赖 IEEE-754 浮点精度；时间戳统一 **ISO-8601 UTC 字符串**（如 `"2026-12-11T08:00:00Z"`）；枚举一律传稳定英文编码（对应 `S2-01`），展示文案由字典或前端 i18n 渲染。

---

## 3. 全量内部与对外 API 契约清单模板（`API-xx`）

> **强制要求**：AA 架构师必须按业务 L5 逐条列出前后端交互所需的**全部内部接口 + 全部对外提供接口**，禁止遗漏 CRUD 与导入导出端点。

### 3.1 接口总清单示范（脱敏采购策划 `SCM-PM-PPM`）

| 语义 ID | 对应 L5 编码 | 方法与路径 | 用途 | 写幂等 / LRO | 权限策略 ID | 关联表 / 状态机 |
| --- | --- | --- | --- | --- | --- | --- |
| `API-01` | `SCM-PM-PPM-01` | `POST /api/v1/procurement-plans` | 新建采购策划方案草稿 | 必带 `Idempotency-Key` | `PERM-01` | `TBL-01` (`DRAFT`) |
| `API-02` | `SCM-PM-PPM-01` | `GET /api/v1/procurement-plans` | 分页查询策划列表（含组织行级过滤） | 游标/限深分页（`≤100`） | `PERM-02` | `TBL-01` 只读视图 |
| `API-03` | `SCM-PM-PPM-01` | `POST /api/v1/procurement-plans/{id}:submit` | 提交审批（校验明细 + 写 Outbox 对接 `PT-LCPT`） | 必带 `Idempotency-Key` + `version` | `PERM-03` | `FSM-01-T1` |
| `API-04` | `SCM-PM-PPM-09` | `POST /api/v1/procurement-plans:export` | 异步导出最多 5 万条策划台账（对接 `NFR-01`） | **`202 Accepted` LRO** | `PERM-02` | 对象存储预签名链接 |

### 3.2 关键端点详细 Schema 块模板（重要写接口与复杂查询必填）

```yaml
endpoint: "API-03"
summary: "提交采购策划方案审批"
method: "POST"
path: "/api/v1/procurement-plans/{planId}:submit"
headers:
  required: ["Authorization", "Idempotency-Key", "X-Trace-Id"]
request_body:
  version: { type: "integer", required: true, desc: "乐观锁当前版本号，防并发覆盖" }
  submitNote: { type: "string", maxLength: 500, required: false }
responses:
  200: { planId: "string", status: "IN_APPROVAL", version: "integer", approvalProcessId: "string" }
  409: ["VERSION_CONFLICT", "INVALID_STATE_TRANSITION", "IDEMPOTENCY_CONFLICT"]
```

---

## 4. 跨 L4/L5 与跨系统集成通信协议表（`INT-xx`）

### 4.1 同步调用 vs 异步消息选型决策表

| 判据 | 选 **同步 HTTP / RPC** | 选 **异步 MQ / Outbox 事件** |
| --- | --- | --- |
| **用户是否必须当场等结果** | 是（如实时查预算余额、查主数据实时权限） | 否（如审批通过后通知下游建台账、文档拆章、审计归档） |
| **对下游可用性容忍度** | 需实时阻断，且下游 SLA ≥ 本系统，可配短超时与降级 | 下游短暂维护/抖动不得拖垮本系统主交易 |
| **事务一致性需求** | 只读查询或单步幂等外部预占 | 跨服务写操作必须走「本地事务 + Outbox/MQ 最终一致 + 幂等消费 + 补偿」 |

### 4.2 必填跨系统集成通信关系表（脱敏示范）

| 语义 ID | 调用方向（源 → 目标） | 业务场景 | 通道与是否经 `PT-JCPT` | 超时 / 重试策略 | 幂等键与失败补偿/降级策略 |
| --- | --- | --- | --- | --- | --- |
| `INT-01` | 采购策划 → 流程平台（`PT-LCPT`） | 提交策划审批 & 接收审批终态回调 | 发起走同步 HTTP（经 `PT-JCPT`）；回调走异步 Webhook + Outbox | 连接 2s / 读 5s；发起失败允许安全重试（带 `bizKey`） | 回调验签 + 以 `(processId, eventSeq)` 幂等；回调丢失时由每 15 分钟定时补偿任务拉取对账 |
| `INT-02` | 采购策划 → 预算系统（`FIN-BUD`） | 提交前校验标段预算额度 | 同步 HTTP/RPC（经 `PT-JCPT`） | 连接 1s / 读 3s；只读查允许 1 次退避重试 | 预算系统不可用时快速失败返 `503 DEPENDENCY_UNAVAILABLE`，严禁跳过预算校验放行 |
| `INT-03` | 采购策划 → 合同/招采下游域 | 策划审批通过推送可立项数据 | **异步 MQ（经 `PT-JCPT`）** + 本地事务 Outbox | 指数退避带抖动最多 5 次 → 进 DLQ 告警 | 载荷瘦事件化（带 `planId + version + sha256`）；下游按 `event_id` 幂等落库，DLQ 支持运维一键重放 |

---

## 5. 异步事件与实时推送契约规范（`EVT-xx`）

1. **Outbox / MQ 瘦事件统一信封**：
   - 事件命名统一 **`<域>.<过去式动作>`**（如 `plan.approved`、`gate1.approved`、`task.merged`）；
   - 必填公共头：`{ eventId, topic, occurredAt, traceId, workspaceId/tenantId, aggregateId, versionOrFence, payloadDigestSha256 }`；
   - **瘦事件铁律**：载荷只带主键、关键枚举、版本/`fence` 与摘要哈希，**严禁把整篇 PRD、完整大 Diff 或整张大单据明细塞进消息体**（消费方按需反查权威库或对象存储）。
2. **浏览器实时推送（SSE）瘦事件铁律**：
   - 服务端仅推送轻量变化通知（如 `{ event: "task.state_changed", data: { taskId, state, version, traceId } }`）；
   - 前端收到后由 `sse-client` 触发对应查询缓存失效重拉（如 TanStack Query `invalidateQueries`），保证单向数据真相源且天然适配公网代理与断线自动重连（`Last-Event-ID`）。

---

## 6. 接口权限、行级数据范围与脱敏声明（`PERM-xx`）

> 所有非公开接口遵循 **默认拒绝（Deny-by-Default）** 原则，禁止出现“漏挂鉴权中间件”的裸奔路由。

| 语义 ID | 认证与策略级别 | RBAC 权限码 | 行级数据范围硬守卫（后端强制注入） | 响应脱敏与审计要求 |
| --- | --- | --- | --- | --- |
| `PERM-01` | 登录会话（`ALLOW`） | `ppm:plan:create` | 仅允许写入当前用户所属 `tenant_id` 与授权 `org_id`（忽略前端伪造的租户/组织 ID） | 记录创建审计日志 |
| `PERM-02` | 登录会话（`ALLOW`） | `ppm:plan:read` | SQL 强制附加 `tenant_id = ctx.tenantId AND org_id IN (ctx.allowedOrgIds)` | 按角色脱敏标的底价/敏感报价字段 |
| `PERM-03` | 登录会话（`ALLOW`） | `ppm:plan:submit` | 仅单据所属组织内有提交权限角色可操作 | 写不可篡改审批提交审计流水 |
| `PERM-99` | **`HUMAN_ONLY`** *(高危控制点)* | `<domain>:gate:approve` | 严禁 Agent Token、API Key 与委托票据调用；强制校验真人交互浏览器会话 | 落 Append-Only 签批证据表 + `actor_snapshot` |

---

## 7. 架构师输出模板与 Gate 1 / `S3-03` / `S4-01` 自检清单

- [ ] **路径与风格已锁定**：文件头 `api_contract_lock` 已锁定版本前缀、动作风格（`:verb` 或 `/verb`）、分页与幂等头，全文 100% 一致无混用。
- [ ] **内外接口全量覆盖**：`API-xx` 清单已覆盖所有前端页面依赖的内部 CRUD、状态动作、导入导出及全部对外接口，字段类型与 `S2-01` 物理表 1:1 对齐。
- [ ] **无“一句话集成”遗留**：所有跨 L4/L5 与跨系统对接均已填全 `INT-xx` 表（同步/异步、是否经 `PT-JCPT`、超时重试、幂等与失败补偿）。
- [ ] **大操作与分页合规**：无无上限全表拉取接口；导出/批量导入/拆章等耗时操作均已声明 `202 Accepted` LRO。
- [ ] **事件瘦载荷与 DLQ 闭环**：所有 `EVT-xx` 均采用 `域.过去式动作` 命名、带 `eventId` 与 `traceId`，消费幂等且超限进 DLQ。
- [ ] **权限声明可测**：每个 `API-xx` 均绑定 `PERM-xx`（认证级别、RBAC 权限码、行级数据守卫与 `HUMAN_ONLY` 标记），可直接喂给 `S4-02` 生成越权回归用例。
- [ ] **分块边界合规**：按业务领域/端点组以 `H2` 独立切块，确保 Orbyt `DocChunk` 仅向每条 L5 的 `TaskBrief` 注入该任务关联的精准接口契约块。
