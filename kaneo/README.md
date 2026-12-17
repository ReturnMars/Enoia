# Enoia 的 Kaneo 验证环境说明

本目录为 **Kaneo（MIT）控制面底座的本地容器验证环境**（见[决定 0003](../docs/decisions/0003-放弃NocoBase底座改以Kaneo控制面与Codeg执行面融合.md)），用于评估原生看板、自定义字段、任务依赖、Webhook 与 MCP 能力。一念控制面源码见 [apps/api](../apps/api/) 和 [apps/web](../apps/web/)。独立评估实例保留原有容器名。

## 定位与端口
- **相对路径**：`kaneo/`
- **公网 HTTPS 验证入口**：`https://kaneo.sneezio.com`（经团队中转主机 Nginx + FRP WSS 隧道反向代理）
- **本机回环端口**：`127.0.0.1:14000`（容器内部为 `5173`，宿主机改用 `14000` 避让本地 Vite 开发，且与 `nocobase/` 的 `15000` 互不冲突）
- **MCP 端点**：`https://kaneo.sneezio.com/api/mcp`（本地直连为 `http://localhost:14000/api/mcp`）
- **Webhook 调试**：本机环境可在 `.env` 中按需设置 `KANEO_ALLOW_PRIVATE_WEBHOOK_DESTINATIONS=true`，编排已映射 `host.docker.internal` 便于调试本机回调。

## 首次本地准备
复制 [.env.example](.env.example) 为 `.env`（已被 Git 忽略），使用 `openssl rand -hex 32` 填充随机密钥与数据库密码。

## 常用运维命令
```bash
cd kaneo
docker compose up -d              # 启动
docker compose down               # 停止（不删数据）
docker compose logs -f kaneo      # 查看应用日志
```

## 安全提醒
- `.env` 与 `storage/` 已写入 [.gitignore](.gitignore)，切勿提交到 Git。
- 完成管理员注册后，建议在 `.env` 开启 `DISABLE_REGISTRATION=true` 防止公网陌生人注册（见 [backlog D-06](../docs/backlog.md#待决定阻塞或影响后续范围设计)）。
