---
verified: 2026-12-11
---

# Enoia 公网穿透试跑

适用于限时手测，不是正式生产部署。默认请求链路：

```text
浏览器 / Runtime → 公网 HTTPS 入口 → 云端 Nginx
    → 云端 frps（127.0.0.1:13000）⇄ 本机 frpc（主动拨出 WSS）
    → 本机网关（127.0.0.1:13000）→ apps/api（127.0.0.1:1337）和 apps/web 静态产物
```

**不要覆盖正在服务的参考实例。** 若本机 `13000` 已被占用，启动器会退出，不会尝试停止任何服务；`14000` 不参与默认链路。公网域名、云端 `13000` 和共享 LaunchAgent 的切换需另行安排。并行测试可用 `ENOIA_GATEWAY_PORT=23000`，把测试 FRP 代理的 `localPort` 改为 `23000`；若继续保留现有公网实例，另配测试域名、代理名和云端空闲回环端口，并对应修改 `ENOIA_PUBLIC_ORIGIN`、`remotePort` 和 Nginx `proxy_pass`。

## 本机启动

先安装依赖并构建 TS，准备根目录已忽略的 `.env`（见 [`.env.example`](../.env.example)），确保独立开发 PostgreSQL 已在 `127.0.0.1:15432/enoia` 运行。从仓库根目录执行：

```sh
pnpm install --frozen-lockfile
pnpm run build:ts
pnpm run dev:public --self-test
ENOIA_PUBLIC_ORIGIN=https://enoia.example.com pnpm run dev:public
```

- 将示例 `https://enoia.example.com` 换成实际部署的 HTTPS 入口。`ENOIA_PUBLIC_ORIGIN` 必填，值只能是 HTTPS 源，不带路径、凭据、查询或片段。换域名需要重启并重新构建。`ENOIA_GATEWAY_HOST` 只能为 `127.0.0.1`；`ENOIA_GATEWAY_PORT`、`ENOIA_API_PORT` 默认为 `13000`、`1337`。此模式没有 Vite 服务，不使用 `ENOIA_WEB_PORT` 或 `5173`。
- 启动器从 `.env` 取数据库连接和认证密钥，并仅向 API 透传白名单内的可选对话/交付配置（包括 `ENOIA_GIT_MASTER_KEY`、`ENOIA_GIT_SSRF_ALLOWLIST`、`ENOIA_BUNDLE_DIRECTORY`，进程环境优先，未设或为空不传）。校验本地数据库目标后先迁移，再运行生产模式 API。Web 将同一个 HTTPS 源编入静态产物，不向 Vite 读取环境文件，也不经由 Vite 开发服务器；网关在 FRP 前压缩文本资源，浏览器可长期缓存带哈希的资源。停止用 `Ctrl+C`，只回收本启动器的进程。
- API 的 `KANEO_API_URL`、`KANEO_CLIENT_URL`、`CORS_ORIGINS` 都指向公网 HTTPS 源；TLS 在 Nginx 终止，网关保留请求源及 Cookie，并把 `Host` 设为公网主机、`X-Forwarded-Proto` 设为 `https`。请用公网页面测试 Better Auth 登录和会话；本机明文 HTTP 仅用于健康检查，不用于测试 Secure Cookie。

## FRP 与 macOS LaunchAgent

首次部署可复制 [`frpc.example.toml`](frp/frpc.example.toml) 到 `deploy/frp/frpc.toml` 后在本机填写；已有配置则在维护窗口迁移。`YOUR_RELAY_HOST` 是 `frpc` 拨出的中转 TLS 域名，不一定是应用域名。原版 FRP v0.72 的 WSS 路径固定为 `/~!frp`，`YOUR_TUNNEL_PATH` 是中转 Nginx 的占位符，**不要写成 frpc 配置键**。中转域名的 HTTPS 虚拟主机应将此路径通过 HTTP/1.1 WebSocket 转给 `frps` 的回环控制端口（示例 `7000`）：

```nginx
location = /~!frp {
    proxy_pass http://127.0.0.1:7000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
    proxy_buffering off;
}
```

若中转域名与应用域名相同，把这段加到应用的 HTTPS `server` 内。`frps` 的 `bindAddr` 和 `proxyBindAddr` 都应为 `127.0.0.1`，并允许计划使用的 `remotePort`；不要放开防火墙上的 FRP 端口。共享配置中保留原有的其他代理；同一个 `remotePort` 只能由一条代理使用。若已有一条 `13000 → 13000` 的映射，复用即可，不要并列新增同端口代理。搬动配置前把其中依赖位置的路径改为绝对路径。

以下是**人工操作命令**。确认共享 LaunchAgent 可以重启后，在仓库根目录的 macOS 终端执行；输入旧配置的绝对路径，不输入或输出文件内容。真实配置、日志和 Runtime 状态均不得提交。

```sh
set -e
repo=$(pwd -P)
target="$repo/deploy/frp/frpc.toml"
domain="gui/$(id -u)"
frpc_bin=$(command -v frpc)
printf '现有 frpc LaunchAgent plist 的绝对路径：'
IFS= read -r plist
label=$(plutil -extract Label raw -o - "$plist")
printf '旧 frpc.toml 的绝对路径：'
IFS= read -r old_config
test -f "$old_config"
test ! -e "$target"
git check-ignore -q -- deploy/frp/frpc.toml
plutil -lint "$plist"
umask 077
mv -n "$old_config" "$target"
chmod 600 "$target"
"$frpc_bin" verify -c "$target" >/dev/null 2>&1 || { printf 'FRP 配置校验失败，请在本机修正后再重载。\n' >&2; exit 1; }
args=$(node -p 'JSON.stringify(process.argv.slice(1))' -- "$frpc_bin" -c "$target")
plutil -replace ProgramArguments -json "$args" "$plist"
if plutil -extract Program raw -o - "$plist" >/dev/null 2>&1; then
  plutil -replace Program -string "$frpc_bin" "$plist"
fi
plutil -lint "$plist"
if launchctl print "$domain/$label" >/dev/null 2>&1; then
  launchctl bootout "$domain/$label"
fi
launchctl bootstrap "$domain" "$plist"
```

只调整现有配置文件内的代理时，人工确认维护窗口后可用 `launchctl kickstart -k "gui/$(id -u)/$label"` 重新加载进程，`label` 取自实际 plist 的 `Label`。

## 云端 Nginx 与公网验收

[`enoia-public.conf`](nginx/enoia-public.conf) 要求 Nginx ≥ 1.25.1（含 HTTP/2 模块）、对应的 DNS 和已签发证书。将模板中的 `enoia.example.com` 和证书路径换成部署入口的实际值。模板为 HTTP-01 webroot 保留 `/var/www/letsencrypt`；若现有续签使用不同目录，保留其现行配置。仅 Run 上传路由 `/api/runtime/v1/runs/` 将请求体上限设为 `18m`，避免默认 `1m` 提前返回 `413`；API 仍限制 Bundle 为 16 MiB。对外开启前限制试跑访问范围，不用公开 DNS 或隧道路径替代访问控制。

在云端备份并替换当前域名的虚拟主机配置，不要同时启用两个同名 `server`。例如，使用 `sites-enabled` 且已把新文件上传到云端当前目录时：

```sh
public_host=enoia.example.com  # 换成实际域名
site="/etc/nginx/sites-available/$public_host.conf"  # 如文件名不同，使用实际路径
sudo cp -a "$site" "$site.pre-enoia"
sudo install -m 0644 ./enoia-public.conf "$site"
sudo nginx -t && sudo systemctl reload nginx
curl -fsS "https://$public_host/api/health"
curl -fsS -o /dev/null "https://$public_host/dashboard/workspace/test/runtimes"
```

首次部署没有旧文件时跳过备份，安装后确保该文件已纳入 Nginx 的 `http` 配置再校验。回滚时恢复旧虚拟主机和 FRP 映射后重新校验、重载。上线检查还须在真实浏览器登录，确认会话 Cookie 带 `Secure`、请求同源、Runtimes 页面实时更新；网关自测不替代公网或数据库验收。

## Runtime 节点

[`managed.example.json`](runtime/managed.example.json) 用于受管主机，[`local.example.json`](runtime/local.example.json) 用于个人 Mac。两者走同一个出站 WSS 协议；节点的名称、归属和可见范围由控制面登记，不在 JSON 中配置。从模板复制至被忽略的 `deploy/runtime/{managed,local}.json`，填写实际的 `controlPlaneWsUrl`、各机器实际存在的绝对路径及可用 Agent。`repositories` 的键（示例 `enoia`）必须与控制面的仓库 ID 一致，`root` 应位于 `allowedRoot` 下。每个节点使用不同的私有状态目录及控制面签发的节点令牌。

- 必填 `agentPath` 是以冒号分隔的绝对目录列表，须能找到 `node`、`git` 和所选 ACP（`codex` 用 `codex-acp`，`claude_code` 用 `claude-agent-acp`）。模板不依赖启动终端的 `PATH`；请按实际安装位置调整。
- `agentHome` 默认省略，每个 Run 使用临时 HOME。真实模型登录时才在 JSON 中加入例如 `"agentHome": "/var/lib/enoia/agent-home-managed"`（Mac 可用 `/Users/YOUR_USER/.local/share/enoia/agent-home-local`），或用 `ENOIA_RUNTIME_AGENT_HOME` 覆盖。提前创建并仅在该专用目录中完成 Agent 登录；不得指向宿主 HOME、其祖先或其 `.ssh`、`.aws`、`.gnupg`、`.config` 敏感子目录（含链接目标），不得与状态目录重叠，也不得含 SSH、Git、GitHub 等宿主凭据。SQLite、实例锁、`CODEG_DATA_DIR`、XDG 数据/状态/缓存和 `TMPDIR` 按 Run 隔离；Agent 登录状态、Codeg 内部按 HOME 保存的目录缓存及 macOS 上的 `codex-acp` 日志留在专用目录，不随单次 Run 自动清理。需要隔离 Agent 自身状态时使用不同节点和专用目录；单并发只能避免同时访问，不能隔离跨 Run 状态。GitHub 交付凭据只在控制面项目绑定中配置。

在对应节点上构建 `pnpm -r --filter '@enoia/runtime-daemon...' run build`，确认 Codeg 二进制已事先准备好。用 Bash 执行下面一组命令；受管主机选 `managed`，个人 Mac 选 `local`，两个节点不要共用令牌：

```bash
profile=managed  # 个人 Mac 改为 local
# 首次配置：复制后按上文填写本机路径和仓库 ID。
cp -n "deploy/runtime/$profile.example.json" "deploy/runtime/$profile.json"
IFS= read -rs -p 'Runtime 节点令牌：' ENOIA_RUNTIME_NODE_TOKEN
printf '\n'
ENOIA_RUNTIME_NODE_TOKEN="$ENOIA_RUNTIME_NODE_TOKEN" \
  node packages/runtime-daemon/dist/cli.js "deploy/runtime/$profile.json"
unset ENOIA_RUNTIME_NODE_TOKEN
```

本机双节点手测也可将启动命令的配置路径换成 `/tmp/enoia-r02-test/managed.json` 和 `/tmp/enoia-r02-test/local.json`。临时目录可能被系统清理，不能用作长期对账状态存储。
