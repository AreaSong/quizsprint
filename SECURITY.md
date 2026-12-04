# 安全策略（Security Policy）

## 1. 支持版本（Supported Versions）

仅对当前最新次版本（Minor）提供安全补丁与漏洞修复：

| 版本 | 是否支持安全更新 |
|---|---|
| `1.4.x` | ✅ 支持 |
| `< 1.4.0` | ❌ 不再维护，请升级至最新版本 |

---

## 2. 安全漏洞披露流程（Reporting a Vulnerability）

如果你发现了安全隐患（包括但不限于越权、CSRF、XSS、SSRF、认证/会话绕过、考场防作弊绕过、敏感信息泄露等），**请勿在公开 Issue 或 Pull Request 中直接披露细节**。

请通过以下方式私密上报：
1. **GitHub Security Advisories（推荐）**：在仓库首页点击 `Security` → `Advisories` → `Report a vulnerability` 创建私密漏洞报告。
2. **报告建议包含**：
   - 影响的版本号与部署方式（直连 / Nginx / Cloudflare / Docker）；
   - 最小复现步骤或 PoC（请勿针对第三方线上实例测试）；
   - 预期安全边界与实际影响范围；
   - 如有修复建议或补丁思路，欢迎一并附上。

我们承诺在收到私密报告后尽快确认响应，并在修复发布后于 [CHANGELOG.md](./CHANGELOG.md) 中向报告者致谢（若报告者同意公开署名）。

---

## 3. 自托管生产部署安全基线

公网自托管部署 QuizSprint 时，请务必核对以下安全配置（详见 [.env.example](./.env.example) 与 [deploy/nginx.conf](./deploy/nginx.conf)）：

- **启用 HTTPS**：前置 Nginx / Caddy / Cloudflare 启用 TLS，服务会自动为会话 Cookie 添加 `Secure` 属性。
- **正确配置反代头信任边界**：
  - Docker 或跨机反代时配置 `TRUST_PROXY=1`；
  - 仅在站点严格位于 Cloudflare 代理之后且源站拒绝直连时，才开启 `TRUST_CF_HEADER=1`；
  - 非 Cloudflare 环境下建议在 Nginx 中清空 `proxy_set_header CF-Connecting-IP "";`。
- **开启高强度凭据与 2FA**：
  - 设置高强度 `ADMIN_PASSWORD` 与 32+ 位随机 `AUTH_SECRET`；
  - 在管理后台为超级管理员启用 TOTP 二次验证（2FA），启用后系统将自动禁用免码管理口令兜底登录。
- **最小权限运行**：
  - Docker 镜像已默认通过 `su-exec node` 以非 root 用户运行；
  - `systemd` 托管建议配置专用非 root `User=` 并启用 `NoNewPrivileges=true`（见 [deploy/quizsprint.service](./deploy/quizsprint.service)）。
- **数据与密钥隔离**：
  - 严禁将 `.env`、`data/`、`*.db*` 等运行期数据提交到任何公开代码仓库；
  - 定期配置管理后台自动滚动全量备份（`.qsbak`）并异地留存。
