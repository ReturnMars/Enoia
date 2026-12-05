---
status: accepted
date: 2026-12-05
---

# 0007 确定 GitHub 主仓地址与首期 Git 及对话模型适配范围

## 背景

在完成 Orbyt 文档治理与 Phase 1 方案设计后，开工前尚有三项待决定事项影响建库、对话模型联调与代码托管集成（原 `backlog.md` 中的 `D-01`、`D-02`、`D-03`）：
1. Orbyt 仓库的 Git 远端地址、主分支命名与上游 Kaneo/Codeg 源码引入方式；
2. Phase 1 自动建 PR、分支推送与 Webhook 校验首期优先打通的外部 Git 托管平台（GitHub / 自建 GitLab / Gitea）；
3. 界面内嵌对话 AI 首期内置支持的模型 Provider 适配器清单，以及是否将成员级每日 Token 限额提前纳入 Phase 1。

## 决定

1. **主仓地址、主分支与上游引入方式（原 `D-01`）**：
   - Orbyt 远端主仓库确定为 `https://github.com/ReturnMars/Orbyt.git`，主分支命名为 `main`；
   - 在仓库根目录执行 `git init` 后，以**锁定明确上游 commit 的子目录导入方式**引入 Kaneo（MIT）与剥离后的 Codeg 无头 Rust 内核（Apache-2.0），完整保留原始 `LICENSE` 与 `NOTICE`，并维护上游 commit SHA 记录与极简补丁清单（不使用嵌套 submodule，避免跨人协作与 CI 同步脆弱）。
2. **首期外部 Git 托管平台（原 `D-02`）**：
   - Phase 1（`R-06`）与 Phase 2（`R-09`）优先打通 **GitHub** 的受控推送、PR 查重/创建、PR 状态关联与 Webhook 校验；
   - 架构层保留受控 Git 适配器接口，后续按团队实际需要平滑扩展 GitLab / Gitea，不把 GitHub 专属逻辑散落到调度核心。
3. **首期对话 AI 模型 Provider 与额度策略（原 `D-03`）**：
   - Phase 1（`R-03`/`R-04`/`R-05`）内置 **OpenAI-Compatible + Anthropic 原生**双通道模型适配器（覆盖 OpenAI、DeepSeek、主流兼容中转及 Claude 系列模型）；
   - 严格沿用[决定 0005](0005-对话AI模型支持团队统一配置与成员个人自配.md) 的双层解析规则与“个人配置故障显式报错、严禁静默回退扣团队额度”红线；成员/项目级每日 Token 预算配额与成本统计维持归属 Phase 3（`R-10`），不阻塞 Phase 1 闭环。

## 影响

- 从 [backlog.md](../backlog.md) 删除已闭环的 `D-01`、`D-02`、`D-03`（编号不复用）；
- 同步更新 [PRD](../product/prd.md)（`R-01`、`R-04`、`R-06` 及追踪矩阵）、[Phase 1 实施方案](../proposals/2026-12-05-Orbyt融合底座与Phase1实施方案.md)、[开发与运行环境](../development.md)、[文档地图](../README.md) 与根 [README.md](../../README.md)；
- Phase 1 的全部前置架构与选型阻塞已清零，获明确编码授权后即可按实施方案启动 Step 1（Monorepo 建库与 `apps/runtime-core` 无头进程树可控性探针验证）。

## 依据

- 用户 2026-12-05 明确确认：`D-01` 仓库地址 `https://github.com/ReturnMars/Orbyt.git`（沿用推荐 `main` 主分支与锁定 commit 导入）、`D-02` 选定 `GitHub`、`D-03` 按推荐的 OpenAI-Compatible + Anthropic 原生双适配器方案实施。
