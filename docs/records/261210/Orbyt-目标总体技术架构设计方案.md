---
status: draft-v2
date: 2026-12-10
revision: v2 (吸收 2026-12-10 下午小组架构评审反馈与手记)
suggested_repo_path: docs/proposals/2026-12-10-Orbyt目标总体技术架构设计方案.md
---

# Orbyt 目标总体技术架构设计方案（v2 修订评审稿）

> [!NOTE]
> **文档性质与口径声明**
> - 本文为 **v2 修订评审稿（`draft-v2`）**，在上午 6 步架构对齐基线之上，完整吸收了 **2026-12-10 下午小组技术架构评审（10 分 29 秒讨论录音）**、**随手记录** 以及 **对象存储 / 公网穿透 / PRD 格式** 拍板结论。本文仍属待定稿方案，**不是当前代码现状，也不构成直接编码授权**。
> - 全文严格区分 **【已确认事实】**（来自现有仓库文档与 12-10 评审输入）、**【已确认目标】**（组内已对齐共识）、**【演进建议】**（量化阈值与工程取舍）与 **【待确认事项】**。

---

## v1 → v2 下午评审核心修订速览

> [!IMPORTANT]
> 下午技术评审中，小组对 **“暂不上 Kafka / 不分库分表 / 模块化单体 / 复用现有后端底座 / 自建 MinIO / Agent 不互聊”** 均已直接对齐；本次 v2 聚焦修正评审点出的 **6 项关键设计改动**：

| 编号 | 评审暴露问题 / 随手记录 | v2 修订方案 | 所在章节 |
| --- | --- | --- | --- |
| `REV-01` | 1 个需求太大不可能是 L5，**任务颗粒度就是 L5**；原 `DeliveryRequest` 与 `Task` 呈 1:1 冗余且命名难懂 | **去 1:1 冗余、重写可读命名**：L1–L5 能力矩阵落下来的原子项直接对应 **`Task`（待执行任务，粒度 = L5）**；下游 1:N 表更名为 **`TaskDispatch`（任务派发与执行记录表）**；宏观阶段聚合改为可选轻量 `DeliveryBatch`（仅作批次归组与门禁锚点） | 第 3 章 |
| `REV-02` | 模型与流程中**漏掉了 Agent / 执行端注册表**，未体现“派发前必须先看有没有空闲注册执行端” | 显式纳入 **`AgentRegistry`（执行端注册表，复用现有 `runtime_nodes`）**；派发前必查在线且有空闲槽位的执行端，明确 **1 个注册端严格串行、多注册端支持并行** | 第 3.2、4.3 节 |
| `REV-03` | **任务执行完毕由 AI 独立评审审核即可，取消每条 L5 任务强制真人验证**；需要人把关的在能力矩阵加列标识 | 常态 L5 任务走 **执行完 → 隔离新会话 AI 独立交叉评审 → 通过即自动置 `Done` 推进下一站**；能力矩阵（`CatalogNode`）与 `Task` 新增 **`requires_human_check`** 开关列（默认 `false`），仅勾选项及宏观 Gate 1 / Gate 2 / 发布保留真人签批 | 第 3.3、4.1、6.2 节 |
| `REV-04` | 多模块可能共用**同一个大工程按包拆分**，L5 任务如何拿到上级工程路径和前端路径？（明确 **Agent 之间不通话**） | 建立 **`ProjectWorkspace`（工程与分包配置）** + 建单时装配 **`TaskBrief`（任务简介快照）**，一次性将上级工程路径、包目录、前端路径与逻辑说明装配进任务，执行端读简介即开工 | 第 2.3、3.4 节 |
| `REV-05` | 异常流程不完整；明确 **30 秒心跳 / 2 分钟无心跳超时**；追问“旧 Agent 复活导致代码冲突怎么办” | 补齐异常闭环（失败回写 `failure_log` → `Failed` 待处理 → 重派）与 **三层防冲突防线**：① 控制面显式下发 **`STOP / CANCEL`** 强杀旧进程组；② **`fence`** 拒收迟到回写；③ 端侧 **`git worktree` / 独立分支 / 目录锁**物理防撞 | 第 4.1–4.3 节 |
| `REV-06` | 超大 PRD 强调**必须分块/拆章存储**（不能存一整块每次全量读）；同步落定 **自建 MinIO**、**2C2G `frps` + 个人主机 `frpc`** 与 **`.md/.docx/.pdf`** | 同步 3 项已拍板基础设施约束，明确 MinIO 不可变原文 + **解析后按章节独立分块存储（`DocChunk`）**，执行时仅按需加载本 L5 任务关联章节块 | 第 1.4、5.1、5.3 节 |

---

## 0. 一页速览（Executive Summary）

### 0.1 为什么先立好总体技术架构？
- **【已确认事实】** 现有 Orbyt 仓库已完成 Phase 1–2、AI-Native Phase A 与 Phase B（`R-14` 无仓 PRD 闭环）本地检查点，沉淀了可靠的底层执行、反连通信、调度租约、不可变版本与安全鉴权能力（详见 [AGENTS.md](../../../AGENTS.md) 与 [architecture/README.md](../../architecture/README.md)）。
- **【已确认事实】** 实际试用反馈现有产品**流程与交互过重、概念偏复杂，难以直接上手**；同时小组产出了更直观的新版 4A 研发协同流程与原型（[Orbyt研发流程与系统交互说明.html](Orbyt研发流程与系统交互说明.html)、[研发全流程角色协同泳道图.html](研发全流程角色协同泳道图.html)、[Orbyt系统交互原型.html](Orbyt系统交互原型.html)），并于 2026-12-10 上午白板讨论（[新录音 6.m4a](新录音%206.m4a)）与下午评审（10 分 29 秒录音及会后随手记录）达成一致：暂停继续堆代码，先建立清晰可落地的总体技术架构。
- **【已确认目标】核心策略**：**上层体验完全向新 PRD 的简单明了对齐，底层最大限度复用现有仓库已验证的硬核底座**——换简明“驾驶舱”，保留靠谱“发动机与底盘”。

### 0.2 核心架构决策总表（v2 组内对齐版）

| 维度 | 首期拍板方案（已确认目标） | 一句话理由 |
| --- | --- | --- |
| **边界与部署** | 核心协同/流程/门禁自建；代码交付与发版走适配器，前期支持**本地目录 / 本地 Git 仓**与**手工发布登记**；首期部署沿用 **2C 2G 公网中转云机（`frps`）+ 个人主机 `frpc` 穿透** | 隔离易变外部依赖，贴合“无现成 CI/CD、无独立大云机、代码在本地”的真实起步条件 |
| **总体拓扑** | **控制面与执行面分离**；控制面采用**模块化单体**；执行面双模式（直连大模型 API + 端侧主动反连 WSS Worker）；**不做 Agent 间点对点互聊**，改在建单时装配 **`TaskBrief`（任务简介）** | 公网连不进员工内网电脑必须反向长连；50 人规模避免微服务税；任务简介快照消除执行端四处翻找与互聊失控 |
| **领域模型** | **去 1:1 冗余的主干模型**：`Project → CatalogNode (L1–L5 能力矩阵) → Task (L5 待执行任务) → TaskDispatch (1:N 派发与执行记录)` + 显式 **`AgentRegistry`（执行端注册表）** + 可选 `DeliveryBatch`（批次聚合）；模板与实例分离；版本不可变 | 直接对齐 L1–L5 能力矩阵与 L5 执行颗粒度，消除概念重复；调度器有明确的资源注册视图 |
| **调度、评审与容错** | **公共任务池 + 先查 `AgentRegistry` 空闲槽位 + PG 事务独占锁 + 递增 `fence` + 按项目公平调度**；**30 秒心跳 / 2 分钟无心跳判失联**；失联重派配套 **显式 `STOP` + `fence` 拒收 + 工作区隔离**三层防冲突；**L5 任务执行完默认由隔离 AI 会话独立评审自动过关（`Done`）**，能力矩阵按需勾选 `requires_human_check` | 避免单机假失联引发代码冲突，避免每条 L5 任务人工审批阻塞，同时保住写审分离与关键门禁防线 |
| **存储与中间件** | **PostgreSQL 单库**（项目联合索引 + 流水表按月原生分区）+ **自建 MinIO 对象存储**（原文 + **按章节独立分块存储 `DocChunk`**，支持 `.md`/`.docx`/`.pdf`）+ **事务发件箱（Outbox）** | 20 项目心跳仅约 `10 QPS`，MVP 暂不上 Kafka 与分库分表；分块存储避免大 PRD 整块读取拖慢 IO 与撑爆上下文 |
| **安全与治理** | **确定性硬权限**与提示词软规范分离；**宏观门禁（Gate 1 / Gate 2 / 发布）及显式勾选 `requires_human_check` 的任务**限真人交互会话；全链路项目 RBAC + 本机目录白名单 | 提示词可被注入绕过，绝不能替代后端权限门禁；常规 L5 自动过关与关键门禁真人拍板分层治理 |

### 0.3 本期明确非目标（Non-Goals）
- ✗ 不在调度主链路引入 Kafka（如“每项目建 Topic / 分 Partition”）。
- ✗ 不提前做分库分表或引入跨库分布式事务中间件。
- ✗ 不为每个项目拉起独立调度进程，不拆分为多微服务。
- ✗ 不做多 Agent 点对点自由互聊（沿用 `ADR 0002`，下午评审再次确认）。
- ✗ 不自建 Docker 镜像构建集群或 K8s 发布编排引擎（只做门禁控制面与外部适配器；托管 Docker Worker 池作为二期/M3 能力）。
- ✗ 不支持外部业务方/供应商账号登录（首期由内部人员代录入诉求与 UAT 结果）。
- ✗ 不取消 Agent 确定性硬权限，不允许原地覆写正式文档版本或热改在途工作流实例。
- ✗ 不允许个人本机执行器离线时静默转云，不允许在未隔离工作区且未下发停止指令的情况下盲目双跑同一本地代码目录。

---

## 1. 业务背景、系统边界与规模约束

> **架构依据**：Context & Constraints 决定技术选型上限与下限。脱离业务边界、量级基线与真实主机条件谈架构，极易导致过度设计或漏掉真实瓶颈。

### 1.1 设计原则
1. **简单可用优先**：界面心智严格对齐新 PRD（「我的任务 / 等你处理」、左侧常驻应用目录树、右侧停靠「问 Agent」会话），底层租约、`fence`、分块指针等机制对终端用户透明。
2. **命名对齐业务直觉**：核心数据模型与 L1–L5 能力矩阵清单直接对应——最小可执行项就叫「待执行任务（`Task`）」，派发执行留痕就叫「任务派发记录（`TaskDispatch`）」，不堆砌多余包装层。
3. **隔离变化（适配器模式）**：代码托管与 CI/CD 属于易变外部环境，核心状态机只依赖抽象交付/发布契约。
4. **演进式架构**：每个关键基础设施均定义「首期最简方案 + 未来升级量化信号」，不为三年后的假想并发提前支付十倍复杂度税。
5. **自动化流转与关键门禁平衡**：日常 L5 原子任务靠「隔离 AI 独立交叉评审」高效自动过关，把人工注意力集中在能力矩阵标记的关键节点、Gate 1 / Gate 2 宏观门禁与正式发布上。

### 1.2 系统边界划分

| 归属 | 覆盖范围 | 前期形态 → 未来演进 |
| --- | --- | --- |
| **系统内自建** | 项目与工程/分包配置（支持大工程分包与前后端分仓）；L1–L5 业务目录与能力矩阵（含 CSV 导入、`requires_human_check` 配置）；待执行任务与任务简介装配；可配工作流模板（含 Gate 1 / Gate 2）；知识库与三层技能；Agent 注册中心与任务池调度；AI 独立交叉评审；轻量测试场景与缺陷回流；发布门禁与发布登记账本 | 首期围绕简单闭环落地，按 M1–M3 渐进开放 |
| **适配器外接** | ① **工作区 / 代码交付**（读取上下文、工作区隔离、收集变更 Diff、合并确认）；② **构建与部署回滚**（CI/CD 流水线触发、镜像 digest 与状态回写） | ① 本地目录 / 本地 Git（含 `worktree`）→ 复用/扩展 GitHub、GitLab、Gitee PR；② 手工发布与回滚登记 → 对接 GitHub Actions / GitLab CI / Jenkins / ArgoCD |
| **首期不做** | 外部业务方需求门户账号、外部 UAT 独立登录签字、自建镜像仓库/K8s 调度平台、多 Agent 点对点自由互聊 | 若后续确需外部协作者，再以受限访客角色扩展鉴权域 |

### 1.3 设计规模假设与量化估算

- **【已确认目标】首期基线规模**：
  - 并行项目数：**10–20 个**（架构上预留向 **100+ 项目**平滑扩展路径）
  - 活跃成员数：**50 人以内**
  - 每项目活跃 Agent 角色 / 并发槽位：**5–15 个**（总活跃执行端约 50–300 个）
  - 单份超大 PRD 体积：**最高 40–50 万字**（UTF-8 纯文本约 **1.5 MB**），首批支持 **`.md` / `.docx` / `.pdf`** 解析与分块；另含单文件 **数 MB 级**原型与表格附件（`.fig` / `.xlsx` / 图片）
  - 长周期增长表：任务派发流水日志、审计流水、知识库版本快照、发布历史持续累积
- **核心流量估算（反证非高并发，组内已对齐）**：
  - 首期心跳峰值：`20 项目 × 15 Agent ÷ 30 秒 = 10 QPS`
  - 5 倍扩量（百项目）心跳峰值：`100 项目 × 20 Agent ÷ 30 秒 ≈ 67 QPS`
  - Web 页面读写与状态跃迁（50 人团队内部协作）：常态 `< 20 QPS`，突发 `< 100 QPS`
  - **系统画像结论**：Orbyt 是典型的 **「低并发、长耗时（单任务分钟至小时级）、高状态一致性要求、单文档大体积」** 协同编排系统，**不是**高吞吐短请求秒杀/日志系统。

### 1.4 真实网络拓扑与首期运行约束（v2 已落定）
- **【已确认目标】首期公网部署形态**：
  - 现阶段公网仅有 **2C 2G 云主机**，因此 MVP 阶段采用 **「2C 2G 公网云机跑 `frps` 公网入口中转 + 个人主机运行控制面 / PostgreSQL / 自建 MinIO 并通过 `frpc` 内网穿透暴露公网」** 的低成本起步拓扑；
  - 架构设计上将 Web/API、PG、MinIO 全部保持标准端口与无状态/可迁移配置，待团队内测稳定后平滑迁移至独立 **4C 8G+ 干净公网节点**（对应 [backlog.md](../../backlog.md) `D-05`），应用代码零改动。
- **【已确认目标】端侧执行环境**：
  - 前期代码与项目文件位于员工个人电脑本地目录/本地 Git 仓（处于家庭/办公 NAT 内网后，无公网 IP）；
  - **拓扑推论**：公网控制面**无法**主动直连端侧，因此端侧执行器（Worker）必须采用 **「主动出站 WSS（WebSocket over TLS）长连接」** 向控制面注册上线、维持 30 秒心跳、领取租约任务、接收 `STOP` 控制指令并回传结果。
- **【已确认目标】无现成 CI/CD**：首期不依赖外部自动构建流水线，发布模块侧重门禁校验与人工版本/回滚台账。

---

## 2. 总体分层架构与核心拓扑

### 2.1 控制面与执行面分离（v2 拓扑）

将 **「发号施令、注册管理与记账的大脑（控制面）」** 与 **「消耗算力、读写本地文件的手脚（执行面）」** 彻底解耦，自然穿透 NAT 并统一承接云端大模型 API 与本地/托管 Worker 两类执行供给。

```mermaid
flowchart TB
    subgraph Client["第 1 层：使用端 (浏览器)"]
        WEB["Orbyt 统一 Web 界面 (我的任务 / L1-L5 能力矩阵 / 知识库 / 工作流 / 质量 / 发布 / 右侧对话窗)"]
    end

    subgraph Edge["公网入口中转 (MVP：现有 2C 2G 云机 frps；后续直切独立 4C 8G+ 节点)"]
        FRP["HTTPS / WSS 公网入口 (frps 穿透至个人主机 frpc)"]
    end

    subgraph ControlPlane["第 2 层：控制面 — 平台大脑 (模块化单体)"]
        GW["入口与安全网关 (鉴权 / 项目 RBAC / 四级策略网关 / 幂等校验)"]
        subgraph BizModules["4 个内聚业务域模块 (逻辑隔离、共享 ACID 事务)"]
            M_KB["目录与知识库域 (L1-L5 矩阵 / 工程分包配置 / 版本库 / 分块切章编排)"]
            M_WF["任务与工作流域 (Task / TaskBrief 装配器 / 固定版本流引擎 / Gate 门禁)"]
            M_QR["质量与发布域 (测试场景 / 缺陷回流 / 发布门禁台账)"]
            M_CH["对话编排域 (上下文装配 / 提案卡片 / 双层模型解析)"]
        end
        subgraph SchedLayer["调度、注册与连接层"]
            REG["Agent 注册中心 (AgentRegistry：在线状态 / 能力标签 / 空闲槽位 / 30s 心跳)"]
            SCHED["公平调度器 (先查空闲槽位 / 公共任务池 / 事务独占锁 / fence / 2min 超时巡检 / STOP 撤销)"]
            OUTBOX["事务发件箱 Worker (.md/.docx/.pdf 拆章分块 / 通知 / 外部回调)"]
            WSGW["WSS 长连接网关 (端侧注册 / 心跳续期 / 派发与 STOP 指令下发)"]
        end
        API_ADAPT["LLM API 出站客户端 (密钥解密 / SSRF 防护 / 独立 AI 交叉评审)"]
        DELIV_ADAPT["外部适配槽 (本地工作区与 worktree / Git 托管 / 未来 CI-CD)"]
    end

    subgraph Storage["第 3 层：数据存储层"]
        PG["PostgreSQL 单库 (业务状态 / 注册表 / 租约锁 / 联合索引 / 流水表按月分区 / Outbox)"]
        MINIO["自建 MinIO 对象存储 (不可变原文对象 + 按章节独立分块对象 DocChunk + Diff 包)"]
    end

    subgraph ExecPlane["第 4 层：执行面 — 可插拔手脚"]
        LLM["方式 A：云端大模型 API (对话 / 文档起草 / 独立 AI 交叉评审)"]
        subgraph WorkerNode["方式 B：本地执行器 Worker (员工电脑 / 二期托管 Docker 容器池)"]
            DAEMON["轻量常驻守护进程 (主动注册 / 30s 心跳 / 接收 STOP 强杀进程组 / 失败日志回写)"]
            CORE["无头 AI 执行内核 (剥离环境变量 / 工作区隔离执行 / 产出 Diff 或 JSON)"]
            LOCALFS["授权本地工程目录 / Monorepo 分包 / 独立 worktree 或私有 .task 目录"]
        end
    end

    WEB -->|"HTTPS + SSE"| FRP
    FRP --> GW
    GW --> BizModules
    BizModules --> PG
    M_KB --> MINIO
    M_WF --> SCHED
    SCHED <--> REG
    SCHED --> PG
    SCHED --> API_ADAPT
    SCHED --> WSGW
    REG --> PG
    OUTBOX --> PG
    OUTBOX --> MINIO
    M_CH --> API_ADAPT
    M_WF --> DELIV_ADAPT
    M_QR --> DELIV_ADAPT
    API_ADAPT -->|"HTTPS 出站"| LLM
    DAEMON -->|"主动出站 WSS 反连 (经公网入口)"| FRP
    FRP -->|"WSS 转发"| WSGW
    DAEMON -->|"仅回环 IPC"| CORE
    CORE --> LOCALFS
    DAEMON -->|"受控上传 (SHA-256 校验)"| FRP
```

### 2.2 为什么控制面采用「模块化单体」而非微服务？
- **【已确认目标】逻辑拆分、物理合一**：在源码层按 `目录与知识库 / 任务与工作流 / 质量与发布 / 对话编排 / 调度与注册` 划分清晰模块与领域包边界（禁止跨模块私自绕过服务层改状态），部署时打包为单个后端服务进程。
- **收益**：
  1. **原生 ACID 事务**：例如「检查 `AgentRegistry` 空闲槽位 → 抢占 `Task` 独占锁 → 写入 `TaskDispatch(fence+1)` → 扣减空闲槽位」或「Gate 1 通过 → 归档知识库基线 → 生成 L5 任务与任务简介 → 写 Outbox」均在单次 PostgreSQL 事务内原子提交，无需分布式事务。
  2. **低运维与低资源开销**：契合当前个人主机 + 2C 2G 穿透（及后续 4C 8G 独立节点）的资源预算，无跨服务 RPC 序列化、链路追踪与版本兼容负担。
- **未来拆分信号**：仅当某一子能力呈现显著异构资源特征（例如**重 CPU/OCR 的 `.pdf`/`.docx` 大文档解析 Worker**、或**大规模 WSS 长连接网关**）时，按既有模块接口将其独立拆为无状态进程。

### 2.3 跨层级工程上下文装配：为何「任务简介快照」优于 Agent 互聊？
- **【已确认事实】评审共识（下午录音 00:00–01:55）**：
  - 真实研发中，业务模块（如“采购管理”）并不一定单独建一个代码仓/应用；多个业务模块往往共用**同一个大工程（Monorepo / 多包工程）**，仅由架构师规划不同的包目录结构；如果某个 L5 任务同时涉及前端页面，还需要知道前端工程的路径与地址。
  - **严格不做 Agent 间自由互聊**：执行 L5 任务的 Agent 无需去“问”架构师 Agent 项目在哪、包怎么拆。
- **【已确认目标】建单/派发时装配「任务简介（`TaskBrief`）」**：
  - 架构师角色在项目或 L1–L4 模块层维护好 **`ProjectWorkspace`（工程路径、包目录、前端工程路径、技术约束）** 与模块架构设计文档；
  - 当一条 L5 `Task` 创建或就绪准备派发时，控制面的 **`TaskBrief` 装配器**自动向上回溯父级目录节点与项目工程配置，把 **目标工程路径、目标包目录、前端工程路径（若涉及 UI）、关联的 PRD 章节块 ID（`DocChunk`）、接口/逻辑约束及三层技能** 一次性组装成结构化 **「任务简介快照」** 存入 `Task`（并在派发时固化进 `TaskDispatch`）；
  - **架构收益**：① 执行端拿到任务简介即可直接按精确路径开工，无需盲扫整个项目节省大量 Token 与时间；② 即使后续目录或架构调整，历史派发记录仍可精确追溯“当时是按哪版工程路径与需求章节干的活”；③ 若上游工程配置或 PRD 升版，系统通过关联版本指针精准识别受影响的未完成任务，自动打上 **`Outdated`（上游已变更）** 警示，由人或调度策略决定是否重新装配简介。

---

## 3. 核心领域与数据模型（v2 重构版）

### 3.1 v1 → v2 模型修订与命名对照表

针对下午技术评审中**“去 1:1 冗余、对齐 L1–L5 能力矩阵、可读性命名、补齐执行端注册表”**的核心意见，本节重构核心实体如下：

| v1 旧模型 / 命名 | 评审指出的问题 | v2 新模型 / 命名 | 职责与关系说明 |
| --- | --- | --- | --- |
| `DeliveryRequest`（需求单）+ 1:1 `Task` | 大需求不可能直接等于 L5；落到 L5 粒度时再套一层“需求单”形成 1:1 冗余，命名难懂 | **`Task`（待执行任务，颗粒度 = L5）** + 可选 **`DeliveryBatch`（变更批次）** | **取消强制 1:1 需求单壳表**；L1–L5 能力矩阵落下来的原子执行项直接是一条 `Task`；若一次大版本需要串起“PRD → 架构 → Gate 1 → N 个 L5 任务 → Gate 2”，用轻量 `DeliveryBatch` 做分组与门禁锚点 |
| `Task` 下的 `Run` | 容易与外层 `Task` 混淆，看不出是派发与执行状态留痕 | **`TaskDispatch`（任务派发与执行记录表，1 : N）** | 1 条 `Task` 可被派发 1 到多次（首次执行、失败重派、AI 评审打回重做），每次派发写 1 条 `TaskDispatch`，记录执行端、递增 `fence`、运行态、心跳与失败日志 |
| *(v1 缺失)* | 漏掉执行端注册视图，无法表达“有没有空闲 Agent 能干活” | **`AgentRegistry`（执行端注册表，复用 `runtime_nodes`）** | 记录所有通过出站 WSS 注册上来的执行端/Worker 实例、角色能力、空闲/占用槽位、最后心跳时间 |
| `RepoBinding`（仅仓级映射） | 未清晰表达“同一大工程分包 + 前端工程路径”及向上读取机制 | **`ProjectWorkspace`（工程与分包配置）** + `Task.task_brief` | 支持大工程 Monorepo 包路径与前后端分离路径，建单时由装配器汇总为 `TaskBrief` 快照 |
| `CatalogNode`（无人工核验列） | 每条任务默认走真人验收过重，缺少按任务开关人工确认的配置位 | `CatalogNode` & `Task` 新增 **`requires_human_check`** | 默认 `false`（走 AI 独立评审自动完结 `Done`）；能力矩阵中按需勾选 `true` 的任务才在评审后进入人工确认 |
| `DerivedSection` | 仅强调派生摘要，未突出 MinIO 物理分块存储 | **`DocChunk`（文档拆章数据块）** | 解析 `.md`/`.docx`/`.pdf` 后按章节拆为独立 MinIO 对象块 + 摘要，绑定 `doc_version_id + sha256`，执行时按块按需读取 |

### 3.2 核心实体关系图（v2 逻辑模型）

```mermaid
erDiagram
    WORKSPACE ||--o{ PROJECT : "owns"
    PROJECT ||--o{ PROJECT_WORKSPACE : "configures repos & packages"
    PROJECT ||--o{ CATALOG_NODE : "L1-L5 capability matrix"
    CATALOG_NODE ||--o{ CATALOG_NODE : "parent_id"
    CATALOG_NODE ||--o{ DOC : "anchors"
    CATALOG_NODE ||--o{ TEST_CASE : "anchors"
    CATALOG_NODE ||--o{ TASK : "spawns L5 executable tasks"

    WORKFLOW_TEMPLATE ||--o{ WORKFLOW_REVISION : "versions"
    WORKFLOW_REVISION ||--o{ DELIVERY_BATCH : "pins (optional batch)"
    WORKFLOW_REVISION ||--o{ TASK : "pins task flow"
    DELIVERY_BATCH ||--o{ TASK : "groups 0..N (Gate1-L5-Gate2)"

    AGENT_REGISTRY ||--o{ TASK_DISPATCH : "executes on registered slot"
    ROLE ||--o{ ROLE_REVISION : "versions"
    ROLE_REVISION ||--o{ TASK : "assigns role"
    BACKEND_PROFILE ||--o{ TASK_DISPATCH : "backend config"

    TASK ||--o{ TASK_DISPATCH : "1:N dispatches & retries"
    TASK_DISPATCH ||--o{ TASK_DISPATCH_EVENT : "appends (run_id, seq)"
    TASK_DISPATCH ||--o{ AI_REVIEW_RECORD : "isolated AI cross-review"
    TASK ||--o{ ACCEPTANCE_DECISION : "human sign-off (gated or flagged)"

    DOC ||--o{ DOC_VERSION : "appends immutable blob"
    DOC_VERSION ||--o{ DOC_CHUNK : "splits into readable chunks"
    TEST_CASE ||--o{ TEST_RUN : "verifies"
    TEST_CASE ||--o{ TASK : "spawns bugfix task"
    PROJECT ||--o{ RELEASE_RECORD : "logs release & rollback"
```

### 3.3 核心对象职责清单（v2 清晰命名版）

| 对象 | 定位与关键字段/约束 |
| --- | --- |
| `Workspace` / `Project` | 顶级多租户与项目隔离边界；成员 RBAC、项目常驻技能、默认工作流均挂于此 |
| `ProjectWorkspace` | 工程与代码包路径配置（支持单项目挂 `0..N` 个本地目录/Git 仓，支持**单大工程 Monorepo 分包映射**与**独立前端工程路径**，由架构师维护，供 `CatalogNode` 与 `TaskBrief` 引用） |
| `CatalogNode`（L1–L5 能力矩阵） | 自由层级业务目录树（通过 `parent_id` 支持 L1–L5 及任意深度，支持单条维护与 CSV 批量导入）；L1–L4 承载业务模块分组、默认角色/Agent 继承及关联工程包配置；**L5 为最小原子功能粒度**，包含 **`requires_human_check`（默认 `false`）** 列 |
| `WorkflowTemplate` / `WorkflowRevision` | 不可变工作流模板版本（修改仅对新任务/新批次生效，不热改在途实例）；内置标准研发流（含 Gate 1 / Gate 2）与 2 步极简流（技术任务/缺陷修复） |
| `DeliveryBatch`（可选变更批次） | **轻量可选归组对象**（不再对单条 L5 任务强制 1:1 套壳）；仅用于将同一期迭代的「PRD 编审 → 架构设计 → Gate 1 → 拆出的 N 条 L5 开发任务 → Gate 2 联调」串成一条可追踪的批次链路与门禁汇聚锚点 |
| **`Task`（待执行任务，粒度 = L5）** | **核心工作单元，直接对齐 L5 能力矩阵项**（通过 `task_type` 区分 `l5_exec` 常规 L5 执行 / `gate` 宏观门禁 / `bugfix` 缺陷修复）。核心字段：`catalog_node_id`、`batch_id`（可空）、`role_revision_id`、**`task_brief`（建单装配的任务简介快照）**、**`requires_human_check`**、`depends_on`、当前汇总状态与最新有效交付版本指针 |
| **`TaskDispatch`（任务派发与执行记录表）** | **`Task` 的 `1 : N` 派发与执行状态记录表**（首次派发、失败重派、AI 评审打回重做各生成 1 条新记录）。核心字段：`task_id`、`dispatch_no`、单调递增 **`fence`**、**`agent_instance_id`**（关联 `AgentRegistry`）、`lease_expires_at`、`status`、`failure_log`（Agent/守护进程回写的失败原因与日志摘要）、输入快照（`DocChunk` 与技能版本）、产出 Diff/文档 SHA-256 |
| `TaskDispatchEvent` | 按月原生分区的执行过程流水表，复合主键 `(dispatch_id, seq)` 实现严格幂等防重放 |
| **`AgentRegistry`（执行端注册表）** | **本次补齐的核心资源表**（底层复用现有 `runtime_nodes`）。核心字段：`agent_instance_id`、归属（个人电脑 / 团队托管池）、支持角色/能力标签、授权本地路径集合、`max_concurrency`（最大并发槽位）、`active_slots`（当前占用槽位）、`status`（`online / offline / draining`）、**`last_heartbeat_at`（每 30 秒续期）** |
| `AIReviewRecord` | **独立干净 AI 会话**产出的交叉评审记录（强制只读权限、严禁与编写代码使用同一会话）；包含评审结论（`pass / reject`）、缺陷与漏洞清单、绑定的 `dispatch_id` 与产物 SHA-256；当 `Task.requires_human_check = false` 时，评审通过直接将 `Task` 置为 `Done` |
| `AcceptanceDecision` | 不可变真人签批/验收账本（仅用于 `requires_human_check = true` 的关键任务、Gate 1 / Gate 2 宏观门禁及发布准入），强绑定具体产物版本或 Diff SHA-256，换版自动失效 |
| `Doc` / `DocVersion` / `DocChunk` | 知识库文档、不可变原文版本（MinIO 对象 + `sha256`）与 **按章节独立存储的分块对象（`DocChunk`）**；每次文档修改必增新版本，严禁原地覆写，升版后旧 `DocChunk` 自动标 `stale` |
| `TestCase` / `TestRun` / `ReleaseRecord` | 挂在目录节点下的轻量测试场景（失败一键转缺陷 `Task`，缺陷完成后自动转「待复测」）与分环境（Test / Staging / Prod）发布门禁及手工回滚台账 |

### 3.4 四条关键领域规则（含 `TaskBrief` 装配规范）
1. **L5 即原子任务，取消 1:1 套壳**：业务目录树（`CatalogNode`）是静态功能地图，**L5 节点落到执行池就是 1 条 `Task`**；同一 L5 节点在一期、二期迭代中可各自生成新的 `Task`（互不串线），零散缺陷/技术小任务同样直接创建 1 条 `Task` 套用 2 步极简流，底层只有一张待执行任务表 + 一张 1:N 派发记录表。
2. **`TaskBrief`（任务简介）装配与适度冗余原则**：
   - 在创建/就绪一条 L5 `Task` 时，控制面自动聚合：① 上级节点/项目级 `ProjectWorkspace`（大工程根目录、目标包路径、前端工程路径及构建/目录约定）；② 架构师在该模块沉淀的设计约束；③ 本 L5 节点对应的 **`DocChunk`（具体 PRD 章节块 ID 与摘要，而非整份 50 万字文档）**；④ 三层编译技能（岗位 + 节点 + 项目常驻）与验收标准。
   - 存入 `Task.task_brief` 并在每次派发冻结到 `TaskDispatch.input_snapshot`——**以极小的字段冗余换取“执行端零跨表漫游、零 Agent 互聊、历史可复现”**；若上游架构路径或 PRD 升版，系统通过依赖指针自动给未完成任务打 `Outdated` 警示。
3. **只增新版，旧证据随换版自动失效**：文档哪怕“文案微调”也必生成新 `DocVersion`（可免多人会签但绝不原地覆写）；产出被打回生成新 `TaskDispatch` 与新版 Diff/文档后，旧版的 `AIReviewRecord` 与 `AcceptanceDecision` **自动失效**，绝不能拿旧版通过记录放行新版。
4. **并行落在任务粒度，单任务严格串行**：多条无依赖的 L5 `Task` 只要在 `AgentRegistry` 中存在多个空闲槽位即可并行派发；但**单条 `Task` 同一时刻最多只允许持有 1 条活跃 `TaskDispatch` 独占锁**，严禁多个 Agent 同时改写同一个 L5 任务。

---

## 4. 核心调度、执行与防冲突闭环（v2 完整版）

> 本章完整补齐下午技术评审点出的四大关键环节：**① 派发前查 `AgentRegistry` 注册表（串行 vs 并行边界）；② 执行完毕走 AI 独立评审自动完结（取消常态真人验收）；③ 30 秒心跳与 2 分钟超时、失败日志回写；④ 旧执行端复活时的显式 `STOP` 指令与三层防代码冲突防线。**

### 4.1 任务状态机（含 AI 自动评审与完整异常流）

```mermaid
stateDiagram-v2
    [*] --> Waiting : 从 L5 能力矩阵/批次创建待执行任务 (装配 TaskBrief)
    Waiting --> Queued : 前置依赖或上游 Gate 全部就绪 (进入公共任务池)

    Queued --> Running : 查 AgentRegistry 有空闲槽位 + 事务独占锁 + 创建 TaskDispatch (fence+1)

    Running --> Paused : Agent 提问 @人 (waiting_for_human，立即释放执行端槽位)
    Paused --> Queued : 人工回复后重新入池排队

    Running --> Failed : 执行报错 / Agent 无法完成 (回写 failure_log，释放槽位)
    Running --> NeedCheck : 2 分钟无心跳超时 (停发心跳，标记失联并登记 STOP 旧指令)

    NeedCheck --> Running : 旧端重连确认同 fence 存活且尚未重派
    NeedCheck --> Queued : 确认旧端已停/工作区已隔离 + 人工或策略重派 (新 fence)
    Failed --> Queued : 排查后重新派发 (创建新 TaskDispatch，fence+1)

    Running --> Reviewing : 执行正常交卷 (强制派生干净只读 AI 新会话独立交叉评审)
    Reviewing --> Queued : AI 评审发现缺陷/漏洞打回 (带评审意见自动返工，限最大次数)
    Reviewing --> Failed : AI 评审打回超最大次数 (转失败待人工介入)
    Reviewing --> Done : AI 评审通过 且 requires_human_check=false (常态 L5 自动完结，推进下一站)
    Reviewing --> WaitingHuman : AI 评审通过 且 requires_human_check=true (矩阵勾选或宏观门禁)

    WaitingHuman --> Done : 真人确认/签批通过 (推进下一站)
    WaitingHuman --> Queued : 真人打回 (旧评审/验收证据失效，重新入池)

    Done --> [*]
```

### 4.2 派发、注册表校验、2 分钟超时、显式 `STOP` 防冲突与 AI 自动过关时序

```mermaid
sequenceDiagram
    participant Sched as 公平调度器
    participant DB as PostgreSQL (Task / Dispatch / AgentRegistry)
    participant WSGW as WSS 长连接网关
    participant W1 as 本地 Worker A (旧连接)
    participant W2 as 本地 Worker B (重派后)
    participant AIRev as 独立 AI 评审会话 (只读)

    Note over Sched,DB: 阶段 1：派发前查注册表 + 事务独占锁
    Sched->>DB: 1. 查询 AgentRegistry：筛选 online 且 active_slots < max_concurrency 且匹配能力的执行端
    alt 无空闲注册执行端
        Note over Sched,DB: 任务继续留在 Queued 池等待（单执行端自然严格串行）
    else 存在空闲槽位 (匹配到 W1)
        Sched->>DB: 2. 单 ACID 事务：抢占 Task 独占锁 (SKIP LOCKED) + 写入 TaskDispatch#1 (fence=1) + W1 占用槽位+1
        Sched->>WSGW: 3. 下发 START(dispatch_id=1, fence=1, task_brief, isolated_workspace)
        W1-->>WSGW: 4. ACK + 在隔离 worktree/分支 启动无头内核执行
    end

    Note over W1,WSGW: 阶段 2：30 秒心跳保活与 2 分钟无心跳超时判定
    loop 每 30 秒保活（只要持续发心跳，任务跑 20 分钟也属正常）
        W1-->>WSGW: HEARTBEAT(dispatch_id=1, fence=1)
        WSGW->>DB: 刷新 AgentRegistry.last_heartbeat_at 与 TaskDispatch.lease_expires_at
    end
    Note over W1,WSGW: W1 断网/宕机，连续 2 分钟未收到任何心跳
    Sched->>DB: 5. 超时巡检：置 Task=NeedCheck、Dispatch#1=timed_out，写超时日志并登记 pending_stop(fence=1)

    Note over Sched,W2: 阶段 3：重派 + 显式 STOP + 防代码冲突三层防线
    Sched->>DB: 6. 确认重派：关闭 Dispatch#1 活锁，创建 TaskDispatch#2 (fence=2)，分配至 W2 独立 worktree/分支
    Sched->>WSGW: 7. 派发至 W2 (fence=2)
    Note over W1,WSGW: 若 W1 此时突然网络恢复复活
    W1-->>WSGW: 8. 重连握手或迟到上报 (fence=1)
    WSGW-->>W1: 9. 【防线1】第一时间下发显式 STOP(dispatch_id=1, fence=1) 强杀 W1 本地进程组
    WSGW->>DB: 10. 【防线2】校验 fence 过期，直接拒绝写入 (409 STALE_FENCE)
    Note over W1,W2: 【防线3】W1 与 W2 各自运行在隔离分支/worktree，旧改动绝不污染新工作区

    Note over W2,AIRev: 阶段 4：执行完毕 → AI 独立交叉评审自动完结
    W2-->>WSGW: 11. 回传完成产出与 Diff SHA-256 (fence=2)
    WSGW->>DB: 12. 校验 fence 与 (dispatch_id, seq) 通过，推进 Task → Reviewing，释放 W2 槽位
    Sched->>AIRev: 13. 启动全新只读 AI 评审会话（传入 TaskBrief + Diff + 规范）
    AIRev-->>DB: 14. 写入 AIReviewRecord (pass + 绑定 Diff SHA-256)
    alt requires_human_check = false (L5 常态默认)
        DB->>DB: 15a. 自动置 Task = Done，自动解锁并推进下一站任务！
    else requires_human_check = true (能力矩阵显式勾选 / 宏观 Gate)
        DB->>DB: 15b. 置 Task = WaitingHuman，推入「等你处理」等待真人拍板
    end
```

### 4.3 关键调度、心跳与防冲突机制详解

1. **派发前必查 `AgentRegistry`：串行与并行的明确边界**
   - 所有就绪任务统一停留在控制面数据库公共任务池（`Queued`），**绝不**预先塞进某个 Worker 的私有本地队列（防止单机宕机丢单）。
   - 调度器扫描任务池时，**必须先关联查询 `AgentRegistry`**：仅当存在状态为 `online`、能力/角色与授权工作区匹配且 `active_slots < max_concurrency` 的执行端时，才在同一个 PG 事务中完成“锁任务 + 建 `TaskDispatch` + 槽位 `+1`”。
   - **串行与并行规则**：
     - 如果当前只有 **1 台注册执行端（1 个空闲槽位）**，同时只能派出 1 条任务，其余任务自然留在 `Queued` 队列中等待——**严格串行，绝不硬塞**；
     - 当有多台员工电脑注册上线，或二期启用 **托管 Docker 容器池自动创建多实例并注册到 `AgentRegistry`** 后，多个无依赖的 L5 任务自动**并行派发**；但单条 L5 任务本身始终受数据库部分唯一索引保护，同一时刻最多 1 个活跃派发。

2. **明确区分「30 秒心跳 / 2 分钟无心跳超时」与「任务总耗时」**
   - **【已确认目标】评审明确口径**：
     - **心跳周期**：端侧守护进程（Daemon）每 **30 秒** 向控制面发送一次 `HEARTBEAT(dispatch_id, fence)`，证明本地执行进程仍在正常工作；
     - **失联判定阈值**：连续 **2 分钟**（约漏掉 4 次心跳）未收到心跳，即判定该执行端失联/挂死，触发超时巡检；
     - **控制面重启恢复宽限期（Google PRR 补强）**：个人主机或控制面重启后，超时巡检自动预留 **2–3 分钟恢复宽限期（Startup Grace Period）**，端侧 Daemon 断连采用**指数退避带抖动**自动重连，避免单次主机重启引发全员在跑任务误杀风暴；
     - **不是“2 分钟必须写完代码”**：只要 Daemon 每 30 秒正常上报心跳，哪怕一个复杂 L5 开发任务耗时 15–30 分钟也属于正常运行，不会被误杀（同时仍保留端侧单次子进程硬超时兜底，防止 AI 无限卡死）。

3. **异常失败日志回写与 `Failed`（失败待处理）闭环**
   - 触发场景：Agent 执行出错、无法继续（如上下文缺失或编译异常）、端侧进程崩溃、或 AI 评审连续打回超限。
   - 处理链路：端侧 Daemon 捕获异常后**强制回写结构化 `failure_log`** 到 `TaskDispatch` 与 `TaskDispatchEvent`（含错误码、最后输出片段、退出码）并释放槽位；控制面将任务置为 `Failed`（失败待处理）并通知负责人；排查修正后点击重派，系统新建 `TaskDispatch`（`fence+1`）重新入池，完整保留历史失败记录供复盘。

4. **旧 Agent 断网复活怎么彻底防代码冲突？（三层纵深防线）**
   - 针对评审中“*如果超时的旧电脑突然联网复活继续改代码，岂不是代码冲突了？*”的尖锐追问，架构强制落地三道防线：
     1. **防线 1 — 控制面显式下发 `STOP / CANCEL` 强杀指令**：一旦某条 `TaskDispatch(fence=1)` 因 2 分钟无心跳超时或被重派/取消，控制面立即登记待执行撤销指令；当旧 Worker 网络恢复重连或发来下一条心跳/消息时，WSS 网关**第一时间返回 `STOP(dispatch_id, fence=1)`**，由端侧 Daemon 强杀对应无头内核整个进程组（PGID）。
     2. **防线 2 — 数据库递增 `fence` 校验拒写**：即使旧 Worker 在收到 `STOP` 之前抢先上传了结果，控制面校验 `fence` 落后于当前最新派发，直接返回 `409 STALE_FENCE` 丢弃，绝不污染控制面状态与产物记录。
     3. **防线 3 — 端侧工作区物理隔离（根治本地文件撞车）**：
        - **代码类任务统一要求本地 `git init` + `git worktree` 隔离（Google 审计收口）**：无需连 GitHub，仅要求本地工程目录已初始化本地 Git（0.1 秒、零成本），每次 `TaskDispatch` 在独立分支或 `git worktree` 中执行（如 `.orbyt-worktrees/task-{id}-f{fence}`），直接复用标准 `git diff`，旧 `fence=1` 与新 `fence=2` 物理隔离绝不撞车（不再自研脆弱的无 Git 普通代码目录 Diff 与目录锁）；
        - **无仓文档任务**：继续在端侧隔离私有 `.task` 目录下执行，产出的结构化文档经 SHA-256 校验落库。

5. **L5 执行完毕 → 确定性校验前置 + AI 独立交叉评审直接过关（常态免真人验证）**
   - **【已确认目标】评审核心效率优化 + Google 质量防线**：
     - **确定性门禁先于 AI 评审**：代码类任务交卷前/后先跑项目配置的确定性检验命令（如 `typecheck` / `lint` / 单元测试）；未通过则直接带报错日志退回返工，**绝不浪费 Token 交给 AI 评审**，根治大模型漏看编译/单测错误的隐患；
     - 确定性检查全绿后，调度器自动派生一个**全新、干净、仅只读权限的 AI 评审会话**（严禁复用写代码的同一会话“自写自夸”，可选配异构模型），对照 `TaskBrief`、需求章节、门禁通过报告与项目规范检查逻辑与安全漏洞；
     - 评审通过且该任务 `requires_human_check = false`（默认），控制面记录 `AIReviewRecord`（强绑定本次 Diff/产物 SHA-256），**直接将 `Task` 状态更新为 `Done` 并自动推进下游任务**，不再卡在真人验收；
     - 仅当能力矩阵中该 L5 节点显式勾选了 `requires_human_check = true`，或节点本身为宏观门禁（Gate 1 / Gate 2 / 发布）时，才在 AI 评审通过后进入 `WaitingHuman` 等待真人确认；
     - 若 AI 评审不通过，自动将评审问题清单附入新派发上下文退回 `Queued` 自动返工；为防死循环烧 Token，**【已确认目标】默认最多自动返工 2 次（共执行 3 轮）**，第 3 轮仍未通过则自动转入 `Failed` 由人工介入。

6. **分场景失联策略与提问挂起（`waiting_for_human`）**
   - **本地个人电脑 Worker 失联**：先入 `NeedCheck` 并登记 `STOP`（不静默切云端付费 API，不破坏未隔离的同一本地普通目录）；确认停机或隔离工作区后支持重派。
   - **直连云端大模型 API 失败**：无本地文件副作用，允许按退避策略自动安全重试 1–2 次；个人模型失败**绝不静默回退团队额度**。
   - **提问暂停（`Paused / waiting_for_human`）**：执行中 Agent `@人` 提问时，立刻切入 `Paused` 并**释放 `AgentRegistry` 并发槽位**（避免等待人工回复期间占坑阻塞他人任务或误触超时），人工回复后重新入 `Queued` 排队恢复。

7. **项目级公平调度与无状态扩容**
   - 调度器逻辑层维护 **按 `project_id` 轮转公平 pick + 单项目最大并发配额 + 单项目连续故障熔断**，避免单项目积压饿死其它项目，无需每项目起独立进程。
   - 调度进程本身无状态（状态全在 PG），后续高可用可直接多副本运行（借助 `FOR UPDATE SKIP LOCKED`）；二期托管 Docker Worker 池通过暴露按角色聚合的 `queue_depth` 与 `oldest_wait_sec` 指标交由外部编排层弹性扩缩。

---

## 5. 存储架构、数据分区与中间件选型（v2 已落定介质与分块方案）

> **选型共识（下午评审明确对齐）**：MVP 阶段**不上 Kafka、不分库分表、不上向量库/ES**；对象存储落定**自建 MinIO**，超大 PRD 强制**按章节拆块存储与按需读取**。

### 5.1 选型总览与量化演进阈值

| 能力域 | 首期拍板选型（已确认目标） | 暂不采用的重方案 | 量化升级触发阈值（演进建议） |
| --- | --- | --- | --- |
| **关系型主库** | 单套 **PostgreSQL**（全表 `(workspace_id, project_id)` 联合索引 + 流水表按月原生分区） | 分库分表 / ShardingSphere / 跨库分布式事务 | 活跃数据 `> 100 GB`、单流水表 `> 5,000 万行`、或持续 CPU `> 70%` → 引入读写分离、冷数据归档或按项目逻辑拆库 |
| **大文档与附件存储** | **自建 MinIO**（S3 兼容协议，内容寻址 + SHA-256）：存不可变原文 + **独立章节分块对象（`DocChunk`）** + 原型/Diff 包 | 将 50 万字正文与 `.fig`/`.xlsx` 塞进 PG 主表，或仅存单个大整块每次全量读 | 未来可零改造平滑切换至云 OSS（统一 S3 接口），并按需开启生命周期冷归档 |
| **大文档格式解析** | 首批纳入 **`.md` + `.docx` + `.pdf`** 解析与按标题拆章分块 | 首期自建重型多模态 OCR 集群 | 遇到大量扫描版纯图片 PDF 时，再按 Outbox 接口外挂独立 OCR 解析 Worker |
| **异步消息解耦** | **PostgreSQL 事务发件箱（Outbox）** + 进程内轻量轮询 Worker | Kafka（每项目一 Topic）/ RabbitMQ 独立集群 | 旁路异步事件持续 `> 300 条/秒`、或控制面多副本需跨实例广播 WSS/SSE → 旁路桥接 **Redis Streams / NATS / Kafka**（仍不取代 PG 调度锁） |
| **文档检索与蒸馏** | 按目录映射读取 `DocChunk` 章节块 + PG 元数据/全文索引 | 首期自建独立 Elasticsearch + 向量库集群 | 单项目文档超千万字且出现高频跨文档模糊检索诉求 → 经 `Outbox` 旁路同步至 `pgvector` 或专用检索服务 |

### 5.2 PostgreSQL 索引与分区策略
1. **强制项目归属联合索引**：核心业务表统一建 `(workspace_id, project_id)` 复合索引，确保 99% 项目内查询走局部索引并防跨项目越权。
2. **表瘦身（冷热分离）**：高频列表查询表（`tasks`、`task_dispatches`、`catalog_nodes`）绝不塞入兆字节级大文档或大 Diff 原文，仅保存摘要与 MinIO 对象指针。
3. **流水表按月原生声明式分区**：对只增不改、长周期增长的 `task_dispatch_events`、`workflow_events`、审计日志表按月建 PostgreSQL 原生分区（应用 SQL 零入侵），历史冷分区可直接 `DETACH` 归档至 MinIO。

### 5.3 超大 PRD（40–50 万字）自建 MinIO 分块存储与拆章数据流（v2 强化）

> **回应下午评审重点（录音 08:22–08:48）**：单份 40–50 万字 PRD **绝不能**只存一个完整大文件并在每次任务执行时整包读取。必须做到 **「原文归档归原文，运行时按章节数据块（`DocChunk`）分块存储与局部读取」**。

```mermaid
flowchart LR
    UP["产品上传 (.md / .docx / .pdf 或 按模块分文档 / 原型附件)"] --> HASH["流式 Multipart 上传与 SHA-256 校验"]
    HASH --> RAW["写入自建 MinIO：不可变原文对象 (raw/{sha256})"]
    RAW --> META["同事务写 PG：DocVersion (vN) + 写入 Outbox 事件"]
    META --> WORKER["异步解析 Worker 消费 Outbox"]
    WORKER --> PARSE["格式解析 (.md / .docx / .pdf) 并按标题层级切分章节数据块"]
    PARSE --> CHUNK_OBJ["写入自建 MinIO：每个章节存为独立小块对象 (chunks/{vN}/{chunk_id}.md)"]
    CHUNK_OBJ --> CHUNK_DB["写入 PG：DocChunk 索引表 (绑定 vN + source_sha256 + 映射 L4/L5 CatalogNode + 章节摘要)"]
    CHUNK_DB --> BRIEF["TaskBrief 装配器：仅为当前 L5 任务按需拉取关联的 1–2 个章节块（严禁读整份原文）"]
    META -->|"若为升版 vN -> vN+1"| STALE["旧 DocChunk 标 stale + 引用旧块的未完成 Task 标 Outdated 警示"]
```

### 5.4 为何调度主链路暂不上 Kafka？（组内已对齐归档）
1. **语义错配**：AI 任务耗时长达数分钟至小时级，依赖 `AgentRegistry` 动态槽位匹配、单任务独占锁、暂停让座与显式 `STOP`，放入 Kafka Partition 易引发队头阻塞与 Rebalance 风暴。
2. **网络不可达**：成员个人电脑在 NAT 后，绝不应把 Kafka Broker 暴露公网直连，控制面仍必须走 WSS 网关。
3. **资源与解耦兼顾**：首期 `~10 QPS` 量级下，用 **Transactional Outbox（事务发件箱）** 既消除“DB 改成功但发 MQ 失败”的双写不一致，又保证未来达阈值切 Kafka / NATS / Redis Streams 时核心业务零改动。

---

## 6. 权限与安全架构（v2 分层验收口径）

> **核心原则（最小权限 + 纵深防御 + 验收分层）**：给 Agent 写的 `System Prompt` 与技能 Markdown 仅是“软规范”，绝不能替代后台“确定性硬权限”；同时把真人审批精力聚焦在真正的高风险控制点上。

### 6.1 五条安全硬底线
1. **确定性硬权限与提示词分离**：Web UI 简化为直观的“Agent 卡片（说明 + 技能 + 执行后端）”，但控制面与执行端仍按 `RoleRevision` 强制校验能力边界（例如产品与 **AI 独立交叉评审会话默认严格只读**，严禁改写工作区或执行写命令；研发角色限定在授权工作区/隔离 worktree 内修改），防范 Prompt 注入越权。
2. **关键控制点仅限真人交互会话（`HUMAN_ONLY`）**：宏观门禁（Gate 1 / Gate 2）、发布与回滚登记、高风险知识库基线升版、以及能力矩阵中显式勾选 **`requires_human_check = true`** 的关键 L5 任务，一律拒绝 Agent 自动调用、API Key 或伪冒身份，仅放行真人交互浏览器会话并记录全链路委托归因。
3. **全链路多项目 RBAC 隔离**：所有 REST / SSE / 对话工具与调度查询严格校验操作人的 `(workspace_id, project_id)` 成员权限，绝不信任前端单独提交的资源 ID。
4. **本机目录白名单与进程环境隔离**：本地 Worker 仅允许在成员明确授权的项目目录、隔离 worktree 或无仓私有 `.task` 目录读写；启动无头 AI 内核前剥离控制面鉴权与宿主敏感环境变量；收到 `STOP` 或硬超时时清理整个进程组。
5. **凭据与出站网络安全**：模型 API Key 仅存服务端强加密密文（AES-256-GCM，个人配置优先且失败不静默回退团队配置），Worker 接入令牌仅存不可逆哈希；控制面直连外部模型 API 执行出站 SSRF 防护。

### 6.2 敏感动作四级策略分级（v2 适配 AI 评审自动过关）

| 策略等级 | 含义 | 典型动作示例 |
| --- | --- | --- |
| `ALLOW` | 校验 RBAC 后直接执行 | 读取项目目录、`DocChunk` 章节块、查询任务与注册表、读取日志 |
| `DRAFT` / `AUTO_GATE` | 允许 Agent 产出草案，或由**隔离只读 AI 独立交叉评审**自动放行常规 L5 任务 | 起草 PRD/架构草案、生成代码 Diff、**常态 L5 任务（`requires_human_check=false`）经独立 AI 评审通过后自动置 `Done`** |
| `ASK` | 生成待确认提案卡片，经用户确认后执行 | 对话批量拆解 L5 任务、发布工作流模板新版本、触发大范围重派、规则/接口类知识库升版 |
| `HUMAN_ONLY` | 严禁委托，仅真人交互会话可触发 | **Gate 1 放行、Gate 2 提测准入、能力矩阵显式勾选 `requires_human_check=true` 的任务签批、发布登记与回滚登记** |

### 6.3 门禁会签与发布诚实边界
- **Gate 1 / Gate 2 审批口径**：支持配置为 **「按指定角色各确认 1 票」**（如 Gate 1 = 产品 1 票 + 架构 1 票），也可简化为 **「单人拍板」**；任一有权限评审人可一票退回并填写退回目标节点（若退回 PRD，依赖旧 PRD 的架构设计自动标 `stale`）。
- **发布门禁诚实边界**：前期无 CI/CD 且改本地文件时，发布页勾选 L4 模块严格定义为 **「本次发布范围登记 + 对应模块 Gate 2 / 质量 / UAT 门禁检查 + 手工记录版本号与回滚备注」**；界面明确提示系统不会在单一本地目录中假装物理剥离未勾选模块的半成品代码，物理模块独立发布留待后续接入独立仓/CI 或 Feature Flag。

---

## 7. 现有仓库资产复用映射（v2 对齐新表命名）

> [!IMPORTANT]
> **【已确认事实】** 以下映射基于 [AGENTS.md](../../../AGENTS.md)、[architecture/README.md](../../architecture/README.md) 及迁移 `0000`–`0088`（15 张 v1 表 + 22 张 v2 表，共 37 张）核对，延续 **Kaneo / Codeg 上游防侵入原则**（增量逻辑沉淀于 `packages/`，纯 TS 控制面构建测试不依赖 Rust 工具链）。下午评审再次明确：**现有后端代码与表结构能复用就复用，避免重复造轮子**。

| 处置类别 | 现有仓库模块 / 表 / 资产 | 在 v2 目标架构中的映射与动作 |
| --- | --- | --- |
| **直接复用（通信与执行内核）** | `apps/api` Better Auth 与项目 RBAC；`apps/runtime-core`（无头 Rust Codeg）；`@orbyt/runtime-daemon`（出站 WSS 反连、工作区隔离与进程组监督）；`@orbyt/protocol`（版本化协商帧） | 承接第 2 层鉴权与第 4 层方式 B 执行通道，无需重写；在 Daemon/协议层补充 `STOP` 撤销回执与 30s 心跳约定对齐 |
| **直接复用（注册表、调度与账本）** | **`runtime_nodes`** → 直接映射 **`AgentRegistry`**；`ticket_runs` / `node_attempts` / `attempt_ports` → 演进承接 **`TaskDispatch`**；`run_events(run_id, seq)` → 承接 **`TaskDispatchEvent`**；`@orbyt/runtime-scheduler`、`command_receipts`、`command_outbox`；`/api/orbyt/v2` 四级策略网关与 `actorChain`；`@orbyt/chat-orchestrator` | 承接注册槽位检查、独占锁、`fence`、幂等回放、Outbox 发件箱与安全网关 |
| **直接复用（版本与证据表）** | `roles` / `role_revisions` / `backend_profiles` / `project_role_bindings`、`artifacts` / `artifact_revisions`、`library_documents` / `library_publications`、`context_manifests` / `context_reads`、**`review_evidence` → 承接 `AIReviewRecord`**、`acceptance_decisions`、`workflow_revisions` / `workflow_instances`、`dependency_contracts`、`pending_actions`、`delivery_projects` | 承接不可变版本、AI 评审证据、真人签批账本与上下文落账；继续保护 `0000`–`0088` 迁移不动，增量扩展走 `0089+` |
| **改造 / 做减法** | ① **`apps/web` 前端外壳**；② **代码交付层（与 `@orbyt/git-adapter` 并列）**；③ **`@orbyt/workflow-engine` 编排封装**；④ **三层技能编译与反查** | ① 按新 PRD 重做极简 UI，隐藏底层工程术语；② 新增 `LocalWorkspaceAdapter`（支持 Monorepo 分包与本地 `worktree` 隔离防撞）；③ 支持 L5 原子 `Task` 派发、AI 评审自动流转 `Done` 与 `requires_human_check` 分支；④ 补齐三层技能展示与反查 |
| **按新 PRD 新建（5 块薄增量）** | ① `CatalogNode`（L1–L5 能力矩阵含 `requires_human_check`）；② `ProjectWorkspace`（大工程分包/前端路径）与 `TaskBrief` 装配器；③ 自建 MinIO 对接 + `.md/.docx/.pdf` 拆章 `DocChunk` 分块存储；④ `waiting_for_human` 挂起释放槽位；⑤ 轻量质量模块与发布门禁台账 | 均为现有仓库明确缺口，通过 `0089+` 增量迁移与薄域模块接入，保持内核干净 |

*(衔接提示：[backlog.md](../../backlog.md) 中 `R-14` 检查点尚余的 6 项后端边界 P0 修复与安全基线直接相关，建议在 M1 启动编码时合并优先收口。)*

---

## 8. 分期演进路线（M0–M3）

```mermaid
flowchart LR
    M0["M0：架构与表模型定稿 (当前 · 0 代码)"] --> M1["M1：简化壳 + 能力矩阵 + 分块存储 + 最小闭环"]
    M1 --> M2["M2：本地执行 + 注册表调度 + AI 自动评审 + 防冲突闭环"]
    M2 --> M3["M3：质量发布闭环 + 托管 Docker 池与增强能力"]
```

- **M0｜架构与表模型定稿（当前阶段，0 代码）**
  - 完成本 v2 架构方案审阅确认，按需同步重绘新版可视化架构图（修复状态流转图视觉交叉）；正式落仓新增/修订 ADR 与 `backlog.md` 调整；冻结 M1 最小页面范围与 `0089+` 增量表结构设计。
- **M1｜最小可用壳 + L1–L5 能力矩阵 + MinIO 拆章分块（优先解决“简单、愿意用”）**
  - 优先合并收口既有 `R-14` 底座 6 项后端边界 P0 修复；维持现有 **2C 2G `frps` + 个人主机 `frpc`** 拓扑跑通公网内测。
  - 上线极简新界面壳：「我的任务 / 等你处理」、项目列表、左侧常驻 **`CatalogNode`（L1–L5 能力矩阵，含 CSV 导入、默认 Agent 继承与 `requires_human_check` 列）**、右侧停靠「问 Agent」会话。
  - 落地 **自建 MinIO** 接入、`.md` / `.docx` / `.pdf` 解析与 **`DocChunk` 章节分块存储**、`ProjectWorkspace` 工程/分包配置及基线升版 `Outdated` 警示。
  - 跑通 L5 `Task` 与可选 `DeliveryBatch`（2 步极简流 + 标准流前半段 PRD → 架构 → Gate 1 放行 → 自动归档并拆出带 `TaskBrief` 的 L5 待执行任务）。
- **M2｜本地代码执行 + 注册表调度 + AI 独立评审自动完结 + 防冲突闭环**
  - 落地 `LocalWorkspaceAdapter`（支持本地大工程 Monorepo 分包、独立前端工程路径与 `git worktree` / 分支隔离）。
  - 跑通 **`AgentRegistry` 查空闲槽位派发**（单端串行 / 多端并行）、**30 秒心跳与 2 分钟超时巡检**、异常 `failure_log` 回写、**复活旧端显式 `STOP` + `fence` 拒收 + 工作区隔离**、以及 `waiting_for_human` 提问释放槽位。
  - 跑通 **隔离只读 AI 独立交叉评审**：默认 L5 任务评审通过自动置 `Done` 推进下一站；勾选 `requires_human_check=true` 的任务与 Gate 2 进入真人确认。
- **M3｜质量、发布闭环与弹性增强**
  - 落地轻量「质量」模块（目录挂测试场景、失败一键转缺陷 `Task`、缺陷完成后自动置「待复测」）与轻量「发布门禁」模块（Test / Staging / Prod 范围勾选、门禁检查、手工版本号与回滚登记，预留 CI/CD 适配器）。
  - 增强大 PRD AI 自动摘要蒸馏；按需并入原有 `R-12`（一键接入 CLI 与 **托管 Docker Worker 池自动创建与注册**）、`R-10`（成本/Token 统计与低噪 IM 通知）与 `R-11`（测试预览与浏览器自动验收）；按需迁出个人主机 `frpc` 至独立 4C 8G+ 公网节点。

---

## 9. 架构评审 FAQ（覆盖上午 6 问 + 下午评审新增 3 问）

| 评审追问 | 核心答复 |
| --- | --- |
| **Q1：为什么不每个项目起独立调度中心？单调度器不会变单点吗？** | 20 项目 × 15 Agent ÷ 30 秒仅 `10 QPS`（100 项目也仅约 `67 QPS`）。高可用靠**无状态调度器多副本 + PG `SKIP LOCKED`**；防项目互扰靠**按 `project_id` 公平排队 + 并发配额 + 单项目熔断**，无需一项目一进程。 |
| **Q2：为什么调度与 Agent 之间不用 Kafka？** | AI 任务耗时数分钟至小时级且需查注册槽位、独占锁、暂停与 `STOP` 撤销，不适配 Kafka 分区顺序流语义；员工电脑在 NAT 后不能直连 Kafka；异步解耦由 **PostgreSQL 事务发件箱（Outbox）** 承担，未来达阈值再桥接 MQ，核心代码免改。 |
| **Q3：单份 PRD 有 40–50 万字，为什么要拆章分块存 MinIO 而不是直接分库分表？** | 50 万字纯文本仅约 `1.5 MB`，单库完全装得下；真正瓶颈是整块读写慢且大模型上下文装不下。用 **自建 MinIO 存不可变原文 + 解析拆成独立 `DocChunk` 章节块 + PG 仅存元数据索引与流水表按月分区**，既快又省 Token，无需过早分库分表。 |
| **Q4：为什么要去掉 `DeliveryRequest` 与 `Task` 的 1:1 拆分？** | 宏观大需求不可能直接是 L5；落到可派发阶段时，颗粒度本身就是 **L5 待执行任务（`Task`）**。去掉 1:1 壳表后，`CatalogNode (L5) → Task → TaskDispatch (1:N 派发与执行记录)` 结构一目了然；需要跨任务串联“PRD → Gate 1 → N 个 L5 → Gate 2”时用轻量可选 `DeliveryBatch` 分组即可。 |
| **Q5：派发前怎么知道能不能并行，只有一个 Agent 会不会塞爆？** | 通过显式 **`AgentRegistry`（执行端注册表）** 管控。派发前必须先查是否存在在线且 `active_slots < max_concurrency` 的匹配执行端：只有 1 个空闲端时其余任务留在 `Queued` 池等待（**严格串行**）；多个个人电脑或二期托管 Docker 容器注册上来后，无依赖 L5 任务自然**并行**。 |
| **Q6：为什么 L5 任务执行完毕改为 AI 独立评审直接过关，不再每条都真人验收？** | L5 任务数量多、颗粒度细，若每条都等真人点验收会制造严重瓶颈。改由 **全新只读隔离 AI 会话独立交叉评审**，通过即自动置 `Done` 并推进下一站；同时在能力矩阵保留 **`requires_human_check`** 开关列，关键 L5 任务以及 Gate 1 / Gate 2 / 发布门禁依然强制真人把关，兼顾效率与底线。 |
| **Q7：2 分钟无心跳判超时后，如果旧 Agent 突然复活继续写代码，不会冲突吗？** | 靠**三层防线**根治：① 超时/重派时控制面登记撤销指令，旧端重连第一时间下发显式 **`STOP(dispatch_id, fence)`** 强杀其本地进程组；② 数据库递增 **`fence`** 拦截一切迟到回写（`409 STALE_FENCE`）；③ 端侧 Git 仓强制隔离 **`worktree` / 独立分支**（无 Git 普通目录在确认停机或人工解锁前保持目录独占锁），物理杜绝文件撞车。 |
| **Q8：多模块共用一个大工程按包拆分时，Agent 不互聊怎么知道去哪写代码？** | 架构师在项目/模块层维护 `ProjectWorkspace`（大工程路径、包目录、前端工程路径）。创建 L5 `Task` 时，控制面 **`TaskBrief` 装配器**自动向上汇总上级工程路径、包规则与本 L5 对应的 `DocChunk` 章节块，组装成完整「任务简介」快照交给执行端，无需 Agent 间互聊。 |
| **Q9：队列积压时，Agent 池怎么横向扩容？** | 员工个人电脑无法自动扩容。二期/M3 引入托管 Docker Worker 池后，调度器暴露按角色聚合的 `queue_depth` 与 `oldest_wait_sec` 指标，由外部容器编排自动拉起新 Worker 并向 `AgentRegistry` 注册即可投入并行。 |

---

## 10. 配套架构工程规范与待确认事项

> *(配套 L3 实施规范见 [Orbyt-架构工程与实施规范.md](Orbyt-架构工程与实施规范.md) 及 [Orbyt架构工程包与模块依赖图.html](Orbyt架构工程包与模块依赖图.html)，已补充 Google AIP、SRE 全链路 `trace_id`、Outbox 死信队列 DLQ、优雅停机、80/15/5 测试金字塔、个人主机 PG/MinIO 异地定时冷备与 `dependency-cruiser` 自动化依赖门禁。)*

> *(以下核心项均已拍板并合入正文：**自建 MinIO**、**现有 2C 2G `frps` + 个人主机 `frpc` 穿透**、**`.md/.docx/.pdf` 拆章解析**、**AI 独立评审自动返工上限 = 2 次（第 3 轮不过转 `Failed`）**、**宏观 Gate 1 / Gate 2 / 发布与能力矩阵显式勾选任务保留 `HUMAN_ONLY` 真人签批**、**确定性校验门禁先于 AI 评审**、**本地代码仓默认本地 `git init` 走 `git worktree` 隔离**、**控制面重启 2–3 分钟宽限期**。)*

1. **`TaskBrief` 快照在架构路径变更时的联动策略**：
   - **建议**：默认「建单快照 + 上游架构/工程路径或 PRD 升版时对未完成任务标 `Outdated` 警示」，由负责人一键“按新版重装简介”或选择保持当前版本执行，不静默热改已在运行中的任务。
2. **暂缓拍板项（沿用此前“暂时放一下”，进 M1 编码前再定）**：
   - 小文本是否设置内联阈值（如 `< 256 KB` 兼容存 PG）还是全量统一走 MinIO；
   - 既有 `R-14` 剩余 2 项策略小口子（未知 `acpSessionId` 隔离兜底范围、`workspace + personal_cloud` 边界）及 `V-04`–`V-06` 旧验证项的关闭/合并口径。
