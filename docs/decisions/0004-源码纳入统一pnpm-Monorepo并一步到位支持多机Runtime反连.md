---
status: accepted
date: 2026-12-05
---

# 0004 源码纳入统一 pnpm Monorepo 并一步到位支持多机 Runtime 反连

## 背景

在决定融合 Kaneo 与 Codeg 无头内核后，需要明确两项基础架构取舍：
1. 仓库策略：将上游源码纳入统一 Monorepo，还是以外部预编译二进制黑盒集成；
2. Runtime 接入方式：首期先做单机直连再改造多机反连，还是从首期协议与架构起即一步到位支持“服务端托管 Runtime + 成员个人电脑出站 WebSocket 反连”。

## 决定

- **统一源码把控**：将 Kaneo 控制面源码（MIT）与 Codeg 无头执行内核源码（Apache-2.0，剥离 Tauri 与 Next.js 前端）纳入同一个 `pnpm` Monorepo 管理，确保端到端可控与可审计。
- **代码分层防耦合约束**：Orbyt 增量业务（自定义工作流、对话编排、Runtime 调度与节点守护）优先沉淀在独立 `packages/` 中，尽量减少对 Kaneo 原生 CRUD 与 Codeg 内部 `acp/` 协议实现的侵入修改，降低后续跟随上游演进的维护成本。
- **多机 Runtime 一步到位**：首期即按统一的「控制面调度中心 ↔ `runtime-daemon` 出站 WebSocket 长连接 ↔ 无头 `runtime-core`」架构设计与落地，同时覆盖服务端托管执行与团队成员本机（穿透 NAT、随时上下线）接入个人 Codex / Claude Code / OpenCode。

## 影响

- 开发者若需本地编译执行面内核需具备 Rust 工具链（当前主开发机已核实具备 `cargo 1.96.0`、`node v26.14.0`、`pnpm 11.20.0`）；后续可为纯前端/控制面开发者补充预编译二进制缓存选项。
- 协议设计（[runtime-and-protocol.md](../architecture/runtime-and-protocol.md)）与 Phase 1 实施方案（[2026-12-05 实施方案](../proposals/2026-12-05-Orbyt融合底座与Phase1实施方案.md)）直接按多机反连模型定义，不写一次性单机过渡架构。

## 依据

- 用户 2026-12-05 明确确认第 1 项（按一步到位）与第 3 项（纳入源码，方便把控）。
- [2026-12-04 Orbyt 融合架构初稿](../records/2026-12-04-Orbyt融合架构初稿.md)
