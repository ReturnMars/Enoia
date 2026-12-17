---
verified: 2026-12-17
---

# 外部材料来源索引

本目录记录项目直接引用的一手外部开源项目、官方许可协议与工程标准来源。第三方原文不在此篡改；外部能力均标注实际核验日期与适用范围，不代表已通过任何第三方认证。

## 4A 模板与示例产物

4A 团队提供的模板与示例产物统一保存在本机 `4A/模板与示例/` 目录，涵盖业务需求说明书（BRD）、L1–L5 应用架构表和产品需求说明书（PRD）。文件保留原名，不随 Git 分发。

据 4A 研究员的说明，业务专班对 BRD 负首责，业务顾问和业务架构师参与编写。业务架构先启动，数据架构随后介入，应用架构结合两者形成，实际工作可以重叠。此处记录的是 4A 的分工经验。一念项目交接与评审采用[产品规范](../product/requirements-to-dispatch.md)。

## 开源项目与上游源码核验

| 来源 | 核验版本 / 状态 | 协议 | 核验日期 | 在本项目中的用途与边界 |
| --- | --- | --- | --- | --- |
| [usekaneo/kaneo](https://github.com/usekaneo/kaneo) | 已锁定并导入 commit `654267a92fd7559ee57e17b6fce80415f7323bb1`（2026-12-01，见 [UPSTREAM.md](../../UPSTREAM.md)）；另本机 14000 端口独立容器运行 `ghcr.io/usekaneo/kaneo:latest` | **MIT**（已保留原件 `apps/api/LICENSE` 及 [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md)） | 2026-12-05 | **已确认控制面源码底座**：已导入 `apps/api`、`apps/web` 与必需工作区包。导入后对原生写入口、权限和 MCP 等处的补丁见[上游变更记录](../../UPSTREAM.md#kaneo) |
| [spacering-net/codeg](https://github.com/spacering-net/codeg) | 已锁定并导入 commit `8afe994b55c801db72c8d33a6bf6b510cd3952c6`（2026-12-05，见 [UPSTREAM.md](../../UPSTREAM.md)） | **Apache-2.0**（已保留原件 `apps/runtime-core/LICENSE` 及 [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md)） | 2026-12-05 | **已确认执行面无头内核底座**：已剥离 Next.js UI 与 Tauri 桌面打包目标导入 `apps/runtime-core`，未改 `acp/` wire 协议，仅补齐单线程启动前剥离 `CODEG_*` 控制环境变量的最小安全补丁 |
| [nocobase/nocobase](https://github.com/nocobase/nocobase)（`v3` 分支）与 `nocobase/studio-ce` | `studio-ce:latest`（`1.0.0-beta.97`，2026-12-04 在本机 13000 端口实测，后续端口及运行状态见[环境说明](../development.md#二当前验证环境已部署并实测)）；`LICENSE.txt`（2026-11-16 版） | NocoBase License Agreement（Core 基于 Apache-2.0 附商业限制条款；Studio 闭源） | 2026-12-04 | **仅作交互参考样板，不作技术底座**：因 Studio 闭源且第 5.4 / 5.5 条禁止对外提供 AI/Agent 平台与公开发布商业相似能力，已排除出底座候选；留存本地实例借鉴 AI Runtime 与验收交互 |
| [Agent Client Protocol (ACP)](https://agentclientprotocol.com) | 公开协议规范（通过 Codeg `src-tauri/src/acp/` 与 NocoBase `@agentclientprotocol/sdk` 交叉核验） | 开放协议 | 2026-12-04 | 统一接入 Claude Code、Codex、OpenCode、Gemini CLI 等多种 Coding Agent 的结构化会话协议 |
| [Model Context Protocol (MCP)](https://modelcontextprotocol.io) | 公开协议规范（已在 Kaneo `apps/api/src/mcp` 核验） | 开放协议 | 2026-12-04 | 控制面暴露任务/上下文工具的标准协议 |

## 参考工程标准与行业实践

以下外部标准仅作结构与检查清单参考，**本项目不声称已通过逐条认证或合规审计**：

| 标准 / 资料 | 性质 | 本项目参考范围 |
| --- | --- | --- |
| [ISO/IEC/IEEE 29148:2018](https://www.iso.org/standard/72089.html) | 需求工程正式标准 | 参考需求编号、来源、状态、前置条件与可验收标准写法 |
| [ISO/IEC/IEEE 42010:2022](https://www.iso.org/standard/74393.html) | 架构描述正式标准 | 参考系统边界、利益相关方关注点、数据流与架构决策（ADR）组织方式 |
| [OWASP ASVS 4.0.3 / 5.0](https://owasp.org/www-project-application-security-verification-standard/) | Web/API 应用安全行业实践 | 参考鉴权、租户/项目权限隔离、令牌不可逆哈希存储、Webhook SSRF 防护、密钥加密与审计日志检查清单 |
| [NIST SP 800-38D](https://csrc.nist.gov/pubs/sp/800/38/d/final) | 密码学官方规范 | 参考 AES-256-GCM 认证加密（独立随机 `nonce` 与附加认证数据 AAD 绑定上下文） |
| [Conventional Commits 1.0.0](https://www.conventionalcommits.org/) | 社区提交约定 | 后续 Monorepo 建库后的提交说明格式建议 |
