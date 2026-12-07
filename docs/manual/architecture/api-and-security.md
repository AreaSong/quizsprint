# REST API、油猴集成与盲水印原理

> [!IMPORTANT]
> 本章为 **超级管理员专属内部技术文档**，介绍外部系统集成规范、分级密钥体系与 48px 隐形数字盲水印实现原理。

## 外部 REST API 与全量 204 条路由单源头

全站全部 **204 条** 后端 HTTP 接口（按 11 个业务模块分布：`legacy 9 / org 15 / extra 40 / stats 10 / aiExam 21 / exam 11 / security 33 / site 31 / docs 3 / adminCrud 11 / core 20`）经由 `lib/routes/index.mjs` 与 `lib/routes/route-catalog.mjs` 实时同步至 [系统与维护 → API 集成](#system?tab=api)，并由 `scripts/repo-route-checks.mjs` 在 CI 与提交前强制执行 **`[ROUTE_DOCS_SYNC]` 1:1 双射门禁**。

::shot[system-api|API 集成实时路由浏览器：支持精选范例与 204 条全量路由双模式、方法筛选与 JSON 清单导出]

### 鉴权方式速查

| 鉴权模式 | 请求头 / 凭证 | 适用范围 |
| --- | --- | --- |
| **超管 API Key** | `X-API-Key: <超管密钥>` | 全站题库/试题/组织/考务/运维接口（受后台 IP 白名单保护） |
| **分级组织 API Key** | `X-API-Key: <ak_org_*>` | 严格限定在绑定的组织子树范围内读写学员、邀请码与定向考试 |
| **账号会话 Cookie / Bearer** | 登录态 Cookie 或 `Authorization: Bearer` | 学员与管理员前端会话，改密/冻结/踢人后即时吊销 |

### 典型脚本批量导入试题示例

```bash
curl -X POST "http://127.0.0.1:8787/api/banks/<bankId>/import" \
  -H "Content-Type: application/json" \
  -H "X-API-Key: <YOUR_API_KEY>" \
  -d '{"skipIfExists":true,"dryRun":false,"questions":[{"title":"示例单选题","type":"0","options":["A","B"],"answers":["A"]}]}'
```

> [!NOTE]
> 所有由服务端发起的出站请求（AI 代理转发、Webhook 安全告警推送）均在连接前执行 DNS 解析校验并直接绑定已校验 IP，拦截环回、私网、云元数据及 IPv4 映射 IPv6 地址，且禁止自动跟随 HTTP 重定向以彻底阻断 SSRF。

## 油猴脚本兼容与自托管联动

后端通过 `lib/routes/legacy-routes.mjs` 保持对经典油猴自动录题/搜题脚本的完整兼容（含 `GET /banks`、`/probe` 批量查重上限保护与 `6~9` 扩展题型支持）：

- 若开启「关闭访客浏览」，油猴脚本需携带有效会话或 `X-API-Key` 方可查询；
- 加密题库旧版兼容接口严格执行恒定时间口令校验，禁止回环免密绕过。

## 48px 纯蓝通道微格隐形数字盲水印原理

为防范正式考场与管理后台敏感页面被截图外泄，QuizSprint 自研了零依赖 **超密微格数字隐写水印引擎**：

1. **双极微格编码（`48×48` 像素周期）**：在透明覆盖层中仅以极微弱幅值调制纯蓝通道双极点阵，无论浅色纸底还是深色暗夜主题均肉眼完全不可见；
2. **抗裁剪与纠错结构**：单个 `48×48` 平铺块内置 2D 同步锚点、`Hamming` 纠错编码与 `CRC-16` 校验，承载 12 位唯一溯源编号与精确到分钟的时间戳；
3. **本地盲解码与鲁棒性**：管理员在 [安全中心 → 暗水印扫描](#security) 粘贴截图后，前端纯本地 Canvas 自动估计缩放周期（耐受 Retina 2x、非整数缩放、重文字遮挡及极小纯空白裁剪），解出溯源编号后再调用后台接口反查 `watermark_traces` 档案（`admin:*` 后台档案仅限超级管理员反查）。
