---
verified: 2026-12-17
spec_code: S2-03
skill_id: ta-scaffold-spec
mount_scope: stage
target_stage: STAGE 2 · TA（技术架构）& P0 脚手架初始化
tier_policy: T3 必全量编写 / T2 默认只读复用基线（按需增量登记工程落点与前置建设）/ T1 跳过
---

# S2-03｜工程包目录与脚手架设计规范（TA）

> **现行规范声明（2026-12-11 生效 · [ADR 0015](../../decisions/0015-确立五份独立公司级技术架构规范与四大技术栈附表体系.md)）**：本文件为公司级通用技术架构 5 份规范（`S2-01`–`S2-04`、`G1-01`）之一，对应产品 16 份规范框架中的 **`S2-03`（`ta-scaffold-spec`）**，可直接作为节点规范挂载至 **架构设计 Agent** 与 **P0 脚手架初始化任务**。
>
> - **配套技术栈附表**：[公司四大技术栈工程附表（TS/React、Java、Go、Vue）](tech-stack-profiles.md)
> - **配套基础设施规范**：[S2-04 技术栈、中间件与部署架构规范](S2-04-ta-deploy-nfr-spec.md)
> - **参考实战样板**：[Enoia 架构工程与实施规范（v2）](../enoia-engineering-implementation-v2.md)

---

## 1. 规范定位、分级裁剪与 Enoia 消费契约

### 1.1 本规范解决什么核心断层？
1. **消除 AI 施工“文件乱放”**：如果没有提前画清仓库结构、模块目录与前端切片，多个研发 Agent（或工程师）并行做不同 L5 功能时，必然各自发明目录名、重复造工具类并写脏公共文件。
2. **明确“拆多细”的工程边界**：建立量化门槛决定“模块化单体分包”还是“拆独立服务/子包”，拒绝为追求形式主义按表拆微服务或建空壳目录。
3. **把每一条 L5 业务需求锁死到工程格子**：在架构设计阶段就把产品 L5 能力编码逐条映射到精确的后端包路径、前端路由/切片路径、数据归属域与依赖的 P0 脚手架，做到“盖好房子框架、标清每个房间编号，施工队按格子进场填空”。
4. **用机器门禁替代口头自律**：强制在 P0 脚手架阶段落好自动化依赖检查与确定性校验命令集，让违例引用在编译/单测阶段直接失败，不等到人工或 AI 代码审查才返工。

### 1.2 分级裁剪规则（T1 / T2 / T3）

| 变更级别 | 适用场景 | 本规范执行要求 |
| --- | --- | --- |
| **T1 轻量变更 / 缺陷** | 1–2 个 L5 微调、在既有模块与页面内改动、常规缺陷修复 | **直接跳过**，走任务池快捷通道（直接继承项目已有 `ProjectWorkspace`） |
| **T2 标准特性迭代（~80%）** | 日常业务模块迭代，复用既有工程底座 | 默认只读复用已归档的《工程目录规范.md》与依赖规则，增量补写 §5 工程映射。若需新增或改造域目录、公共包、前端切片等，补充 §3，按 §6.1 登记所需的脚手架工作。新增独立仓库按 `G1-01` 升 T3。 |
| **T3 系统级架构包（0→1 / 重构）** | 0→1 新项目、新增微服务/独立工程、存量系统绞杀重构 | **完整编写本规范 §2–§7 全部章节**，独立归档为项目根《工程目录规范.md》，按 §6.1 识别所需的 P0 脚手架任务 |

### 1.3 Enoia 平台与下游 Agent 消费契约
- **知识库拆章（`DocChunk`）**：按 `H2` 独立切块；本规范使用 4 类稳定语义 ID：
  - **`MOD-xx`**：后端业务域 / 共享包模块标识；
  - **`SLOT-xx`**：L5 工程格子落点与扩展预留槽位标识；
  - **`SCAF-xx`**：P0 脚手架初始化任务标识；
  - **`GATE-xx`**：自动化架构依赖门禁规则标识。
- **下游消费方**：
  - **`ProjectWorkspace` 配置表**：直接读取 §3 工程包树、§5 L5 路径映射与 [tech-stack-profiles.md](tech-stack-profiles.md) 的 `verify_commands`；
  - **`G1-01` 任务拆解器**：Gate 1 放行后，按 §6.1 筛选 `SCAF-xx` 派生 **P0 前置脚手架任务**，并按 §5 的依赖列自动锁定下游 P1 L5 业务任务，同时将每个 L5 的精确落点路径写入 `TaskBrief.allowed_paths`；
  - **研发实现 Agent（`S3-01`/`S3-02`）**：严禁在 `TaskBrief.allowed_paths` 之外擅自新建顶层模块或跨模块改表；交卷前必跑 `ProjectWorkspace.verify_commands`；
  - **代码审查 Agent（`S3-03`）**：核查变更文件是否越出白名单目录、是否破坏单向依赖红线、是否绕过 `arch_gate`。

---

## 2. 服务与工程拆包决策门槛（模块化单体优先）

> 借鉴 **Google YAGNI / 单版本演进原则** 与 **阿里、字节模块化单体实践**：拆服务的本质是「组织边界 + 故障/扩缩容隔离」，不是「代码好看」。**默认采用模块化单体（Modular Monolith）+ 强依赖门禁**，只有满足量化条件才允许拆分独立服务或独立公共包。

### 2.1 何时拆独立部署服务 vs 保持模块化单体？

| 决策维度 | 保持模块化单体（按业务域目录隔离） | 允许拆分为独立微服务 / 独立进程（须在 Gate 1 显式论证） |
| --- | --- | --- |
| **业务流量与资源画像** | 与主站处于同量级（参考 `S2-04` §2 量化画像） | 存在显著异构负载（如重 CPU 文档解析/报表渲染、长连接网关、独立高并发读写峰值 `>10×` 主站） |
| **事务一致性要求** | 多域动作需要共享单库 ACID 本地事务（如“冻结基线 + 写 Outbox + 更新状态”） | 域间天然接受最终一致性，可完全靠异步事件/API 通信 |
| **团队规模与发版节奏** | 同项目研发团队 `≤15` 人，协同迭代 | 跨独立团队并行维护、拥有完全不同的发布频率或合规隔离要求 |
| **严禁拆分反模式** | ✗ 按单张表拆服务；✗ 按单个 L5 菜单拆服务；✗ 拆完后 80% 接口仍靠同步链式 RPC 互相强耦合（分布式单体） | — |

### 2.2 何时拆公共包（`packages/` 或独立 SDK Artifact）？
仅当满足以下 **三者之一** 时才拆独立公共包，否则先作为所属域内 `internal/` 纯子目录（保留零 DB 依赖，未来 5 分钟可平滑抽包）：
1. **跨进程共享契约**：如前后端共享的 `contracts`（Schema / DTO / 枚举 / 错误码 / 事件定义）或跨服务 RPC/API 契约包；
2. **多运行体复用**：同一套协议或适配器需同时被服务端与端侧/独立 Worker 进程引用；
3. **跨项目复用底座**：沉淀为公司公共能力组件（对接 `S2-04` §4 `PT` 底座）。

---

## 3. 通用前后端目录骨架与《工程目录规范.md》标准模板

> 本节规定**语言无关的通用分层与物理隔离纪律**；各主力栈（TS/React、Java、Go、Vue 3）的精确目录名与文件命名详见 [tech-stack-profiles.md](tech-stack-profiles.md)。

### 3.1 后端业务域通用 6 单元骨架（防大泥球核心纪律）

无论使用 Node/TS、Java 还是 Go，每个后端业务域（`MOD-xx`）必须遵守以下 **5 条物理铁律**：
1. **对外唯一出口（Facade / `index`）**：其他业务域如需进程内调用本域能力，**只能**引入本域唯一公开出口（TS `index.ts` / Java `facade` / Go `facade.go`），严禁直接穿透内部 Service、Domain 或 Repo。
2. **接口层薄壳（Routes / Controller / Handler）**：只做路由映射、契约入参校验、权限与 `trace_id` 注入、响应包装；**严禁在接口层写复杂业务判断与直接查库 SQL**。
3. **编排层控事务（Service / Application）**：负责业务状态机跃迁校验、协调本域与下层出口的 ACID 事务、并在同一事务内写入 Outbox 瘦事件。
4. **一表唯一写主（Repo / Infra）**：每张物理数据库表只能归属 **唯一一个业务域** 的仓储层写入（支持透传事务句柄 `tx`）；其他域需要变更该表数据时，必须调用归属域的唯一出口或发送 Outbox 事件。
5. **读写分治（专用 `read-models/` 只读聚合）**：列表页、看板、汇总统计需要跨 3 张以上表做分页 `JOIN` 时，统一归入独立 **`read-models/`** 目录（仅允许 `SELECT`，严禁夹带任何 `INSERT/UPDATE/DELETE` 写操作），兼顾“不跨模块乱写”与“不牺牲分页性能”。

> **存量老系统演进铁律（绞杀者模式 / Strangler Fig）**：改造存量老仓时，**严禁直接把新架构代码混写进历史大泥球目录**，也禁止第一天暴力重写全部老代码。须将老目录冻结为兼容区，在旁侧新建干净的新模块根（如 `modules/` 或 `v2/`），仅通过 `platform/` 有边界地复用鉴权与连接底座，同时对新模块立刻启用自动化架构门禁。

### 3.2 前端 Feature-First 通用骨架与人机零冲突分层

前端（React / Vue 3）统一采用 **Feature-First（功能切片）** 结构，强制落实以下 **3 条物理铁律**：
1. **切片隔离**：每个业务切片（对齐 L4/L5 功能域）拥有独立目录与唯一对外出口 `index.ts`，严禁切片 A 直接跨入切片 B 的内部组件或私有工具。
2. **逻辑契约层与纯 UI 层物理分家**：
   - `api.ts` + `hooks.ts`（或 `composables/`）：严格消费共享契约类型，负责调用统一 `shared/api-client`、处理服务端状态缓存与 SSE/事件刷新；
   - `components/` + `<Page>`：纯展示与交互组装，只接收 `props` 或调用本切片 `hooks/composables`，**严禁在组件中裸调 `fetch/axios` 或引入 `shared/api-client`**，天然保障“后端/逻辑工程师（或 Codex CLI）与 UI 工程师（或 UI 子代理）并行协作 0 文件冲突”。
3. **服务端状态与 UI 状态分家**：所有来自后端 API 的列表与详情数据由查询缓存层托管（如 TanStack Query），严禁全量抄录进全局 Store（Zustand / Pinia / Redux）；全局 Store 仅保存侧栏折叠、主题、当前租户/视图态等纯界面状态。

### 3.3 项目交付物：《工程目录规范.md》标准头部与结构模板

T3 架构师必须产出可被 Enoia 解析写入 `ProjectWorkspace` 的工程结构声明（以下为机读块模板）：

```yaml
workspace_layout:
  project_code: "<如 SCM-PM-PPM 或 ENOIA>"
  repo_mode: "monorepo"                 # monorepo | polyrepo
  repos:
    - repo_id: "REPO-BE"
      role: "backend"
      stack_profile: "java-spring-boot" # ts-node | java-spring-boot | go-service
      root_path: "services/procurement-core"
      arch_gate_tool: "archunit"
      module_root: "src/main/java/com/company/ppm"
    - repo_id: "REPO-FE"
      role: "frontend"
      stack_profile: "vue3-ts"          # ts-react | vue3-ts
      root_path: "apps/procurement-web"
      arch_gate_tool: "dependency-cruiser"
      feature_root: "src/features"
  module_layers:
    L0: ["platform"]
    L1: ["masterdata", "catalog"]
    L2: ["plan", "budget"]
    L3: ["approval-bridge", "readmodel"]
```

---

## 4. 模块与包级单向依赖红线、解环手段与自动化门禁

> 借鉴 **无环依赖原则（ADP）** 与 **Google Visibility Rules**：所有包依赖与域模块依赖必须构成严格 **有向无环图（DAG）**。

### 4.1 通用 4 条依赖红线

| 语义 ID | 通用规则名 | 强制约束 |
| --- | --- | --- |
| **`GATE-01`** | **全仓零循环依赖** | 包与包、业务域与业务域、前端切片与前端切片之间绝对禁止任何直接或间接环形依赖 |
| **`GATE-02`** | **严格单向分层** | 只允许上层依赖下层（`L3 → L2 → L1 → L0`）；同层平级域严禁互相直接 `import`；前端与后端运行体严禁互引源码 |
| **`GATE-03`** | **唯一出口与表归属** | 跨模块调用必须走目标域唯一出口；写表仓储/Mapper 仅允许归属域内部调用；纯契约/纯领域包严禁引入 ORM/Web 框架 |
| **`GATE-04`** | **读写与前后端逻辑分离** | 写域严禁反向依赖 `read-models/`；前端展示组件严禁绕过 `hooks/composables` 直接发起网络请求 |

### 4.2 遇到跨模块协同时的 3 种标准解环手段（严禁私自打破 DAG）

1. **下层/平级往上传导 → 同事务 Outbox 瘦事件**：例如 `knowledge`（L0.5）文档升版需要通知 `task-flow`（L1）标脏任务，或平级域 `dispatch`（L2）完成需要驱动 `review`（L2）审查——**严禁直接 `import`**，而是在写库同一事务内写 Outbox 瘦事件（只含主键 + 版本 + SHA-256），由目标域异步幂等订阅消费。
2. **多域共用的纯类型/纯规则 → 下沉至纯契约或纯领域包**：将 DTO、状态枚举、错误码、无 DB 依赖的状态机或公式计算抽入底层纯包（L0/L1），供各方单向只读依赖。
3. **跨表复合列表/统计视图 → 归入专用 `read-models/`**：避免为了拼页面表格让域 A 直接引入域 B/C 的 Service 或 Repo。

### 4.3 自动化架构门禁落地要求
- 各技术栈对应的具体工具与必填规则集见 [tech-stack-profiles.md](tech-stack-profiles.md)（TS/React & Vue 用 `dependency-cruiser`、Java 用 `ArchUnit`、Go 用原生 `internal/` + `golangci-lint` `depguard`）。
- **T3 项目**：必须作为 P0 脚手架硬验收项落地并纳入 `ProjectWorkspace.verify_commands`。
- **存量老项目**：可在项目门禁配置中声明历史冻结目录豁免清单（并记录清理期限），**所有新建域与新切片严禁豁免**。

---

## 5. 逐条 L5 工程格子落点映射与扩展预留位（核心交付表）

> **为什么这张表是“打通 PRD 到 AI 写代码”的关键枢纽？**
> 产品 `S1-01` 给出了全量 L5 能力列表，但没说写进哪个工程文件；本表把每一条 L5 精确绑定到**后端包路径 + 前端切片/路由路径 + 数据归属域 + 前置 P0 脚手架**。Gate 1 放行后，Enoia 将直接按本表填充每条 P1 任务的 `TaskBrief`，AI 进场即知确切施工位置与修改白名单。

### 5.1 必填映射表规范（T3 全量填写，T2 增量填写）

「依赖 P0 任务 ID」仅列出该 L5 所需的本批次新增或改造项，直接复用的能力不列入此栏，无关联 P0 时可为空。下表编号仅用于示例，Enoia M1 的 `SLOT-xx` 及路径白名单见[项目工程映射表](../enoia-engineering-implementation-v2.md#51-核心模块工程格子落点表m1m3-分期)。

| 语义 ID | 对应 L5 编码与名称（来自 `S1-01`） | 后端落点（仓库 / 域模块 / 路径白名单） | 前端落点（仓库 / 路由 / 切片路径） | 唯一写表归属域 | 依赖 P0 任务 ID | 扩展预留与备注 |
| --- | --- | --- | --- | --- | --- | --- |
| `SLOT-01` | *【企业业务域示范】* `SCM-PM-PPM-01` 采购策划方案编制 | `REPO-BE` · `MOD-PLAN` (`.../plan/{api,application,domain,infra}`) | `REPO-FE` · `/ppm/plans` (`src/features/procurement-plan/`) | `plan` | `SCAF-01`, `SCAF-02`, `INFRA-01` | 预留审批流策略槽位对接 `PT-LCPT` |
| `SLOT-02` | *【企业业务域示范】* `SCM-PM-PPM-04` 采购策略与预算校验 | `REPO-BE` · `MOD-PLAN` (`.../plan/domain/strategy*`) + 调 `MOD-BUDGET.facade` | `REPO-FE` · 复用 `src/features/procurement-plan/components/StrategyTab.vue` | `plan`（只读 `budget`） | `SCAF-01`, `INFRA-02` | 规则校验抽为独立 `StrategyRule` 接口便于后续扩展 |
| `SLOT-03` | *【Enoia 实战示范】* `ORB-CAT-01` L1–L5 能力矩阵与 CSV 导入 | `apps/api` · `enoia-modules/catalog/**` + `packages/contracts/**` | `apps/web` · `/projects/:id/catalog` (`src/features/catalog-matrix/`) | `catalog` | `SCAF-01`, `SCAF-02`, `INFRA-01` | 预留 `requires_human_check` 与多维标签扩展列 |

### 5.2 扩展预留位（Extension Slots）设计纪律
对于明确存在二期/三期演进方向的区域（如多渠道通知、多 Git 托管商、多审批流引擎、新岗位 Agent），架构师必须在 `S2-03` 显式声明 **接口槽位路径**（如 `packages/workspace-adapter/` 或 `infra/adapters/`）：
- 明确定义抽象接口文件落点与首期唯一实现；
- **严禁提前写空壳二期实现**（YAGNI），只留干净的接口边界与注册表扩展点。

---

## 6. P0 脚手架初始化任务清单与确定性校验验收门禁

> 脚手架（`SCAF-xx`）与 [S2-04 §5.2](S2-04-ta-deploy-nfr-spec.md#52-p0-前置中间件与底座准备清单直连-g1-01-派生-p0-任务) 的 `INFRA-xx` 共同作为 Gate 1 放行后筛选 P0 的依据。

### 6.1 P0 脚手架任务登记表（直连 `G1-01`）

按 [G1-01 §4.1](G1-01-task-split-brief-spec.md#41-路径-atask-flow-自动拆解分层任务池与依赖锁) 标明「本批次处理」。仅**新增**或**改造**的脚手架需要建 P0 并列明阻塞的 P1。既有骨架可直接**复用**时，不重建、不加锁。本次无脚手架工作时可不建任何 `SCAF-xx` 任务。

| 语义 ID | 本批次处理 | P0 脚手架任务名称 | 作用仓库 / 目录 | 必须交付的 5 项硬产出 | 确定性解锁验收命令（全绿方可解锁 P1） | 阻塞哪些 P1 格子 |
| --- | --- | --- | --- | --- | --- | --- |
| `SCAF-01` | 新增 | 后端主仓工程骨架与架构门禁初始化 | `REPO-BE` | ① 目录树与 `platform/` 底座；② 共享契约包骨架；③ 启动配置 Fail-Fast + `/healthz`；④ 架构依赖门禁（`dependency-cruiser` / `ArchUnit` / `golangci-lint`）；⑤ `.env.example` 与迁移基线 | 对应技术栈 `arch_gate && compile/typecheck && lint && unit_test` 均退出 `0` | 全部后端 P1（`SLOT-*`） |
| `SCAF-02` | 新增 | 前端工程骨架、路由壳与 API 客户端初始化 | `REPO-FE` | ① Feature-First 目录骨架与壳布局；② `shared/api-client`（含 `trace_id`/幂等头/错误信封）；③ 原子组件库初始化；④ 前端依赖门禁；⑤ 示例空切片冒烟测试 | `check:arch && typecheck && lint && unit_test && build` 均退出 `0` | 全部前端 P1（`SLOT-*`） |

### 6.2 P0 脚手架“已就绪”硬验收标准（缺一不可）
任何 `SCAF-xx` 任务在代码审查 Agent（`S3-03`）放行置 `Done` 前，必须同时满足：
1. **目录与配置落齐**：与 §3.3 `workspace_layout` 100% 一致，无多建无用僵尸空壳目录；
2. **最小垂直切片可跑通**：至少跑通 1 条端到端健康探针（如 `/healthz` + 脱敏日志携带 `trace_id`）与 1 条空契约单测；
3. **架构依赖门禁可抓错**：故意引入违例依赖能触发非零退出，正常骨架执行门禁返回 `0`；
4. **校验命令入库可用**：`ProjectWorkspace.verify_commands` 已验证可在本地 `git worktree` 内幂等执行；
5. **无凭据泄漏**：仅含 `.env.example` 模板，严禁包含任何真实密码、密钥或生产环境地址。

---

## 7. 架构师输出模板与 Gate 1 自检清单

> 提交 Gate 1 人工评审前，架构师或架构设计 Agent 必须逐项核对以下条目（全绿方可过审）：

- [ ] **拆分克制有据**：§2 已明确模块化单体 vs 独立服务边界及公共包清单，无无依据的“按表拆微服务”或僵尸空包。
- [ ] **目录规范可机读**：§3.3 已填写完整的 `workspace_layout` YAML，且与 [tech-stack-profiles.md](tech-stack-profiles.md) 选定技术栈一致；存量项目已写清老目录冻结边界（绞杀者隔离）。
- [ ] **依赖红线与解环闭合**：§4 已画出模块分层 DAG，所有反向与平级协同均走 Outbox 瘦事件 / 下沉纯包 / `read-models/`，无隐性环。
- [ ] **全量 L5 已落格子**：§5 已覆盖本次迭代 `S1-01` 中的 **100% L5 业务条目**，每一条均给出精确的后端路径、前端路径、唯一写表域与实际依赖的 P0 ID（可为空）。
- [ ] **P0 脚手架可验证**：§6 已为所有需要新增或改造的脚手架分配 `SCAF-xx` ID，并写清确定性验收命令与阻塞映射（对应 P1 未解锁前保持 `Waiting`）。
- [ ] **自动化门禁已选定**：已明确对应技术栈的架构依赖门禁（T3 必配；存量老项目已明确豁免范围与新模块开启策略）。
- [ ] **分块边界合规**：全文按 `H2` 独立分段，便于 Enoia 拆章入 `DocChunk` 并在新增模块时精准局部升版。
