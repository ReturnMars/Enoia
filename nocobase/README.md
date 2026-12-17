# Enoia 的 NocoBase 3 Studio CE 参考环境说明

> **重要定位说明**：按[决定 0003](../docs/decisions/0003-放弃NocoBase底座改以Kaneo控制面与Codeg执行面融合.md)，已放弃 NocoBase 作为技术与二开底座。本目录实例**仅保留作 AI Runtime、多机调度与验收交互的参考样板**，不承担一念业务开发。

## 架构概览
- [本机 Docker 编排](docker-compose.yml)使用 NocoBase 3 Studio 社区版和 PostgreSQL 16。宿主机 `127.0.0.1:15000` 转发至容器的 `13000`，一念网关使用宿主机 `13000`。保留既有容器名称。
- `STUDIO_MY_AGENT_ENABLED=true` 用于观察个人电脑接入体验。部署时核对[运行环境与验证记录](../docs/development.md#二当前验证环境已部署并实测)及[安全待办](../docs/backlog.md#已知问题与现实约束)。历史参考入口为 `https://nocobase.sneezio.com/main/`。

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

### 2. 共享隧道

本机现有 LaunchAgent 的文件名仍是 `com.orbyt.frpc.plist`。它服务多个验证入口。需要维护时先核对其他实例的使用情况。以下命令从仓库根目录运行。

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
