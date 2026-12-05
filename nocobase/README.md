# Orbyt NocoBase 3 Studio CE 参考环境说明

> **重要定位说明**：按[决定 0003](../docs/decisions/0003-放弃NocoBase底座改以Kaneo控制面与Codeg执行面融合.md)，已放弃 NocoBase 作为技术与二开底座。本目录实例**仅保留作 AI Runtime、多机调度与验收交互的参考样板**，不承担 Orbyt 业务开发。

## 架构概览
- **本机 Docker（`nocobase/`）**：运行 NocoBase 3 Studio 社区版（`registry.cn-shanghai.aliyuncs.com/nocobase/studio-ce:latest`）+ PostgreSQL 16（已关闭 JIT），监听本机 `127.0.0.1:13000`。
- **已启用 `My Agent`（`STUDIO_MY_AGENT_ENABLED=true`）**：用于观察成员连接个人电脑运行 Claude Code / Codex / OpenCode 的交互体验。
- **公网穿透（复用中转主机）**：本机 `frpc`（macOS LaunchAgent `com.orbyt.frpc`）经加密 WSS 隧道连至团队中转主机，中转主机 `frps` 仅监听回环控制端口及 `13000`（Studio 参考）、`14000`（Kaneo 验证），再由中转主机 Nginx 443 暴露至 `https://orbyt.sneezio.com/main/`（真实隧道路径与密钥保存在本地忽略的 `frp/frpc.toml` 中）。

## 首次本地准备
1. 复制 [config.example.yml](config.example.yml) 为 `config.yml`，按需填入本机数据库密码、32 字节随机加密主密钥与初始管理员强密码；
2. 准备 `.env` 写入 `DB_PASSWORD`（与 `config.yml` 一致）。

## 常用运维命令

### 1. 本机 Studio CE 启停与日志
```bash
cd nocobase
docker compose up -d                    # 启动
docker compose up -d --force-recreate   # 修改 config.yml 后必须重建容器生效
docker compose down                     # 停止（不删数据）
docker compose logs -f studio           # 查看 Studio 日志
```

### 2. 本机 `frpc` 隧道管理
```bash
tail -f nocobase/frp/frpc.log
launchctl unload ~/Library/LaunchAgents/com.orbyt.frpc.plist
launchctl load -w ~/Library/LaunchAgents/com.orbyt.frpc.plist
```

### 3. 本机数据库备份
```bash
cd nocobase
docker compose exec -T postgres pg_dump -U nocobase nocobase_studio > backup-$(date +%Y%m%d).sql
```

## 安全提醒
- `.env`、`config.yml`、`storage/`、`frp/frpc.toml`、`frp/*.log`、`frp/*.plist`、`*.sql` 已写入 [.gitignore](.gitignore)，严禁提交到 Git。
- 首次登录管理员账号后请立即修改为高强度密码，避免公网默认凭据风险（见 [backlog Q-03](../docs/backlog.md#已知问题与现实约束)）。
