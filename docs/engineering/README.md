---
verified: 2026-12-17
---

# 工程规范总入口

本目录定义 Enoia 的协作分工规范、代码与接口约束、安全红线、测试验证和发布维护要求。高频硬规则同步精简在根目录 [AGENTS.md](../../AGENTS.md)；这里按主题展开并明确区分四类性质：**外部正式标准 / 成熟行业实践 / 本项目已采纳约定 / 待采纳改进建议**。

[架构概览](../architecture/README.md)区分已有能力和 v3 目标。下列内部约定用于开发和评审，不能据此推断某项实现已验收或已获得外部认证。

---

## 专题规范索引

| 文档 | 范围 |
| --- | --- |
| [standards/README.md](standards/README.md) | **公司级通用技术架构设计规范（2026-12-11 正式生效 · `ADR 0015`）**：5 份独立可挂载 Enoia 技能库规范（`S2-01`–`S2-04`、`G1-01`）+ 共用四大技术栈附表（TS/React、Java、Go、Vue 3） |
| [enoia-engineering-implementation-v2.md](enoia-engineering-implementation-v2.md) | **Enoia 架构工程与实施规范（v2 · C4 L3 硬契约）**：绞杀者模块化单体、单表写主、0 环 DAG 与 4 条 Outbox 解环、`.dependency-cruiser.cjs` 门禁、8 条不变量红线与 5 栏派发契约卡 |
| [collaboration-and-workflow.md](collaboration-and-workflow.md) | **Antigravity Desktop 多代理协作分工规范**（主代理 Gemini 4 Neon / 终端 Codex CLI `auto/gpt-6.2-sol` `xhigh` `fast` / UI 子代理）、串行派发顺序、契约交接、写审分离与验收清单 |
| [../maintenance.md](../maintenance.md) | 五类文档分层、证据性质标注、变更同步矩阵与 `check_docs.py` 自动校验 |
| [../development.md](../development.md) | 当前本机验证环境（Kaneo / NocoBase Studio / FRP / Certbot）与 Monorepo 本地工具链要求 |

---

## 已采纳的项目内部约定

| 主题 | 具体要求 | 核对依据 |
| --- | --- | --- |
| 协作边界 | 仓库开发分工按[协作约定](collaboration-and-workflow.md)执行。产品中的评审责任与调度权限见[需求接入与研发任务派发规范](../product/requirements-to-dispatch.md)。 | 按任务核对授权与文件边界，避免多人同时写同一文件 |
| 文档与决策 | 现状以源码和配置为准，已确认目标注明决定依据。接口、数据模型、权限、流程及配置变更同批更新现行文档，未关闭事项进入 [backlog](../backlog.md)。 | [文档维护规则](../maintenance.md)、文档自检和链接校验 |
| 上游隔离 | 保留 Kaneo 与 Codeg 的许可声明，最小补丁登记在 [UPSTREAM.md](../../UPSTREAM.md)。共享能力隔离到 `packages/`，避免侵入原生 CRUD 和 ACP 协议。 | 核对补丁路径与模块依赖，v3 增量边界见 [ADR 0018](../decisions/0018-冻结0000至0088迁移并以0089起增量表与绞杀者模块承载v3底座.md) |
| 权限与凭据 | 非公开接口按工作空间和项目鉴权，对话与工具沿用调用者权限。模型凭据加密、节点令牌只存哈希，日志与响应脱敏。 | [安全与权限边界](../architecture/README.md#四安全与权限边界约束)、越权与脱敏测试 |
| 状态与幂等 | 确认提案、认领任务、切换状态的权限与依赖检查在后端事务中完成，禁止重复派单。 | [工作流与编排](../architecture/workflow-and-orchestration.md)、并发与依赖冲突测试 |
| 执行隔离 | 代码任务限授权目录和独立工作树。无仓任务用私有 `.task`。超时清理进程树，停止状态不明时保留锁。 | [Runtime 协议](../architecture/runtime-and-protocol.md)、路径与超时测试 |
| 写审分离 | 审阅使用独立只读上下文，审阅问题按 P0/P1/P2 分类。修复缺陷先复现，再验证修复。 | 审阅证据、会话隔离断言与回归测试 |

## 工程改进建议

- 评估将现有类型检查、格式检查和单测接入提交前检查或 CI。
- 对照[v3 目标契约](../architecture/enoia-v2-api-and-event-contracts.md)逐步统一调用链标识和机器错误码，前端按错误码处理。
- 生产部署前演练备份、健康检查和回滚。发布授权及准入条件见 [ADR 0017](../decisions/0017-取消独立人工Gate2收口为确定性门禁加代码审查自动合并与测试左移.md)。

---

## 外部标准与参考定位

详细来源与核验日期见 [external/README.md](../external/README.md)：
- **外部正式标准（仅作轻量结构参考）**：ISO/IEC/IEEE 29148:2018（需求工程）、ISO/IEC/IEEE 42010:2022（架构描述）。
- **行业安全与协作实践（作为检查清单，未做合规认证）**：OWASP ASVS（鉴权、RBAC、密钥保护、SSRF 防护）、Conventional Commits 1.0.0。
