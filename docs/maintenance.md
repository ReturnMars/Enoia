---
verified: 2026-12-17
---

# 文档维护规则

目录区分五类材料。阅读现行文档时，按正文的实施状态区分现有行为与已确认目标（详见[决定 0001](decisions/0001-文档分为现行决定方案记录外部五类.md)）。

## 五类文档

| 类型 | 位置 | 写什么 | 怎么维护 | 能不能当现状 |
| --- | --- | --- | --- | --- |
| **现行** | `docs/` 下除下面四类以外的文档：`product/`、`architecture/`、`engineering/`、`development.md`、`maintenance.md`、`README.md` | 项目现在的定位、规则、架构现状、已确认目标与操作方法 | 源码、配置或规则变了就直接同步修改；只写现状与明确标注的目标，不写流水账过程 | **能**；与源码或运行配置冲突时以源码/实际配置为准，并立即修文档 |
| **决定** | `docs/decisions/` | 一个决定一篇（ADR）：背景、决定、影响、依据 | 决定变更时写新篇并保留原正文。全文取代时更新旧篇状态与后继编号，部分取代时注明适用范围 | 解释“为什么”；现状以现行文档为准 |
| **方案** | `docs/proposals/` | 仍在讨论或推进中的设计方案与实施计划 | 写明 `status` 与 `date`；结案后结论合入现行文档、决定单写 ADR、待办进 `backlog.md`，原文件移入 `records/` | **不能**，只是提议或未结案计划 |
| **记录** | `docs/records/` | 某个时间点留底的材料：会议纪要、行业调研、方案横评、阶段验证报告、已结案历史方案 | **写完冻结**，不再更新正文（仅修复失效链接） | **不能**，停留在写作当时 |
| **外部材料** | `docs/external/` | 第三方一手资料出处、许可协议核验记录或原样保存的外部资料 | 原样保存或只维护来源索引，不篡改原意 | **不能**，仅作外部依据引用 |

另有两处专项约定：

- [backlog.md](backlog.md)：本仓库**唯一的未关闭事项总表**（待决定、待验证、待办、已知问题）。
- **密钥与运行数据隔离**：根目录 `.gitignore` 及 `kaneo/.gitignore`、`nocobase/.gitignore` 已忽略 `.env*`、`config.yml`、`frpc.toml`、私钥/证书（`*.pem`/`*.key`）、数据库转储（`*.sql`，保留 `apps/api/drizzle/` 下的版本化迁移）与 `storage/`；**严禁将明文凭据、默认密码、隐蔽穿透路径或无关生产主机 IP 写入文档、日志或提交记录**。

---

## 证据性质标注规则

所有现行文档、方案和待办在容易混淆“已实现”与“计划做”的位置，必须显式区分以下五类性质（不允许把规划写成现状，也不允许编造未验证的数据）：

| 标签 | 含义 | 最低依据要求 |
| --- | --- | --- |
| **已确认事实** | 当前已存在的代码、配置、部署状态或实测结果 | 仓库路径、配置文件、实测命令或运行输出 |
| **已确认目标** | 用户或团队已拍板的方向、范围或架构决策（尚未实现） | 对应的 `docs/decisions/NNNN-*.md` 或明确会议记录 |
| **合理推断** | 基于现有证据的工程推演 | 注明推理依据与不确定性 |
| **改进建议** | 提出的优化或备选方案，尚未成为决定 | 明确标出“建议”，不写成既定约束 |
| **待确认事项** | 证据不足或待拍板的决策项 | 必须同步登记在 [backlog.md](backlog.md) 的「待决定」区 |

---

## 各类文档写法要求

### 1. 现行文档
- 根目录 `README.md`、`AGENTS.md`、`docs/` 下现行文档和四个分类目录的 `README.md` 均带 `verified` 文件头。填写最近一次对照源码、配置或决定的核验日期。仅修正错字、链接时保留原日期。独立验证目录的说明不要求文件头。
  ```markdown
  ---
  verified: 2026-12-05
  ---
  ```
- **单一事实源**：一条核心规则或概念只在一处维护主要定义，其他位置通过相对链接引用。
- **区分静态审阅与运行验证**：验证结论必须说明环境（静态阅读 / 自动化测试 / 本机 Docker / 公网穿透实测），不得把静态审阅写成运行通过。

### 2. 决定（`docs/decisions/`）
- 文件名：`NNNN-用一句话说出决定.md`（四位顺序编号，永不复用）。
- 文件头必填 `status`（`accepted` / `superseded` / `rejected`）和 `date`（`YYYY-MM-DD`）；`superseded` 时必填 `superseded_by`。
- 索引每篇一行，编号、状态、日期与文件对应。全文取代时，在索引的状态栏同步标明后继编号。部分取代保留旧篇有效状态，在新决定和索引中说明受影响的条款。
- 正文固定分「背景」「决定」「影响」，必要时加「依据」。模板与索引见 [decisions/README.md](decisions/README.md)。

### 3. 方案（`docs/proposals/`）
- 文件名：`YYYY-MM-DD-标题.md`（日期为发起讨论日）。
- 文件头必填 `status`（`discussing` / `accepted` / `rejected`）和 `date`。日期与文件名一致，索引每篇一行并同步状态和日期。
- 方案中严禁把“待实现设计”伪装成“当前已实现能力”。索引见 [proposals/README.md](proposals/README.md)。

### 4. 记录（`docs/records/`）
- 文件名：`YYYY-MM-DD-标题.md`（成组材料可放子目录）。
- 正文首行固定声明：
  `> 时间点记录：内容停留在写作当时，不代表现状。现状见 [docs/README](../README.md)。`
- 写完冻结，过时内容不改写正文，仅修复损坏的相对链接。索引见 [records/README.md](records/README.md)。

### 5. `backlog.md`
- 固定分四个区：**待决定（`D-xx`）**、**待验证（`V-xx`）**、**待办（`R-xx`）**、**已知问题（`Q-xx` / `B-xx`）**。
- 编号关闭后**永不复用**；事项关闭时直接从 `backlog.md` 删除，并把结果写入现行文档或新增一篇决定。

---

## 什么时候同步哪份文档

| 发生哪类变更 | 必须同步检查和更新的文档 |
| --- | --- |
| 产品范围、目标用户、角色清单、验收口径变更 | 新增或更新 `docs/decisions/`；更新 [product/vision.md](product/vision.md) 与 [product/prd.md](product/prd.md)；同步 [backlog.md](backlog.md) |
| 控制面/执行面模块边界、协议 Schema、数据模型变更 | 更新 [architecture/README.md](architecture/README.md) 及对应子文档（[runtime-and-protocol.md](architecture/runtime-and-protocol.md)、[workflow-and-orchestration.md](architecture/workflow-and-orchestration.md)）；若影响实施方案同步 [proposals/](proposals/README.md) |
| 协作分工、代码约定、安全/测试/回滚门禁变更 | 更新 [engineering/README.md](engineering/README.md)、[engineering/collaboration-and-workflow.md](engineering/collaboration-and-workflow.md)；常用高频约束同步进 [AGENTS.md](../AGENTS.md) |
| 本机 Docker、FRP 穿透、域名证书、Monorepo 工具链变更 | 更新 [development.md](development.md) 及对应目录 `README.md`（如 `kaneo/README.md`、`nocobase/README.md`） |
| 外部依赖版本、上游协议/能力核验更新 | 更新 [external/README.md](external/README.md) |
| 文档增删迁移 | 更新 [docs/README.md](README.md) 及对应子目录 `README.md`，并运行 `check_docs.py` |

---

## 轻量自动校验

```bash
python3 docs/_tools/check_docs.py --self-test
python3 docs/_tools/check_docs.py
```

若仓库已初始化 Git，提交前补充运行 `git diff --cached --check` 检查空白符与冲突标记。

校验脚本只用 Python 标准库，离线检查根目录入口、`UPSTREAM.md`、`docs/` 下的 Markdown 和两份独立验证说明。外部材料只检查索引。

- 检查本地相对链接、Markdown 锚点及机器绝对路径。冻结记录保留历史正文中的路径。
- 核对 `verified` 的日历日期，超过 90 天发出提醒。
- 核对单篇 ADR 链接中的编号和实际目标，覆盖行内链接、引用式链接和决定索引中的简写。完整取代必须指向编号较大且未被拒绝的决定。决定与方案的索引状态、日期应与文件头一致。
- 核对顶层记录的日期前缀和冻结提示。

> 脚本检查结构与引用。业务含义、实施状态和运行行为仍需对照决定、源码及验证结果。
