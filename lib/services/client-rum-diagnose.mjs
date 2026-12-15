/**
 * 个人 vs 全局基线自动卡顿归因引擎：
 * 自动对比单个用户/设备与全站 P50/P95 基线，区分「网络链路延迟」「终端算力/渲染卡顿」
 * 「客户端异常/资源失败」「单点慢接口」还是「全站共性波动」。
 */

const fmtMs = (ms) => {
  const n = Number(ms || 0);
  if (!Number.isFinite(n) || n <= 0) return "-";
  return n >= 1000 ? `${(n / 1000).toFixed(2)}s` : `${Math.round(n)}ms`;
};

const ratioDiff = (userVal, globalVal) => {
  const u = Number(userVal || 0);
  const g = Number(globalVal || 0);
  if (u <= 0) return { ratio: 0, diff: 0, status: "none" };
  if (g <= 0) return { ratio: 1, diff: u, status: "normal" };
  const ratio = Math.round((u / g) * 10) / 10;
  const diff = Math.round(u - g);
  const status = (ratio >= 1.8 && diff >= 80) ? "bad" : ((ratio >= 1.35 && diff >= 40) ? "warn" : "ok");
  return { ratio, diff, status };
};

export const diagnoseUserVsGlobal = ({ target, userOv, globalOv, userNavs = [], userApis = [] }) => {
  const uv = userOv.vitals || {};
  const gv = globalOv.vitals || {};
  const us = userOv.summary || {};
  const gs = globalOv.summary || {};

  const metrics = [
    { key: "ttfb", label: "首字节响应 (TTFB)", user: uv.ttfb?.p50 || 0, global: gv.ttfb?.p50 || 0 },
    { key: "fcp", label: "首次内容绘制 (FCP)", user: uv.fcp?.p50 || 0, global: gv.fcp?.p50 || 0 },
    { key: "lcp", label: "最大内容绘制 (LCP)", user: uv.lcp?.p50 || 0, global: gv.lcp?.p50 || 0 },
    { key: "routeSwitch", label: "页面切换渲染", user: uv.routeSwitch?.p50 || 0, global: gv.routeSwitch?.p50 || 0 },
    { key: "api", label: "接口耗时 (P50)", user: uv.api?.p50 || 0, global: gv.api?.p50 || 0 }
  ].map((m) => ({ ...m, ...ratioDiff(m.user, m.global) }));

  const byKey = Object.fromEntries(metrics.map((m) => [m.key, m]));
  const reasons = [];

  const latestNav = userNavs[userNavs.length - 1] || {};
  const netTags = [...new Set(userNavs.map((x) => x.net).filter(Boolean))];
  const weakNet = netTags.some((n) => /(?:^|:)(?:slow-2g|2g|3g)$/i.test(n));
  const netSlow = byKey.ttfb.status === "bad" || byKey.api.status === "bad"
    || (byKey.ttfb.status === "warn" && byKey.api.status === "warn");

  if (netSlow || weakNet || us.networkFailCount > 0 || us.totalOfflineEvents > 0) {
    const hints = [];
    if (byKey.ttfb.status !== "ok" && byKey.ttfb.user > 0) {
      hints.push(`TTFB ${fmtMs(byKey.ttfb.user)}（全站 ${fmtMs(byKey.ttfb.global)}，约 ${byKey.ttfb.ratio}x）`);
    }
    if (byKey.api.status !== "ok" && byKey.api.user > 0) {
      hints.push(`接口 P50 ${fmtMs(byKey.api.user)}（全站 ${fmtMs(byKey.api.global)}，约 ${byKey.api.ratio}x）`);
    }
    if (weakNet) hints.push(`终端上报网络档位偏弱（${netTags.join(" / ")}）`);
    if (latestNav.rtt >= 200) hints.push(`链路估算 RTT 达 ${latestNav.rtt}ms`);
    if (us.networkFailCount > 0) hints.push(`出现 ${us.networkFailCount} 次网络层请求失败`);
    if (us.totalOfflineEvents > 0) hints.push(`累计发生 ${us.totalOfflineEvents} 次断网事件`);
    if (hints.length) {
      reasons.push({
        category: "network",
        severity: (netSlow || us.networkFailCount > 0) ? "bad" : "warn",
        title: "网络链路延迟或弱网抖动",
        detail: `${hints.join("；")}。建议排查该用户所处 Wi-Fi/校园网信号、是否开启了海外代理/VPN 或跨运营商绕路。`
      });
    }
  }

  const renderSlow = byKey.lcp.status === "bad" || byKey.routeSwitch.status === "bad"
    || (us.longTaskCount >= 3 && (uv.longTask?.max || 0) >= 250);
  const lowSpecHw = (latestNav.cores > 0 && latestNav.cores <= 4) || (latestNav.memory > 0 && latestNav.memory <= 4);
  if (renderSlow || (byKey.lcp.status === "warn" && !netSlow)) {
    const hints = [];
    if (byKey.lcp.user > 0 && byKey.lcp.status !== "ok") {
      hints.push(`LCP ${fmtMs(byKey.lcp.user)}（全站 ${fmtMs(byKey.lcp.global)}，约 ${byKey.lcp.ratio}x）`);
    }
    if (byKey.routeSwitch.user > 0 && byKey.routeSwitch.status !== "ok") {
      hints.push(`切页渲染 ${fmtMs(byKey.routeSwitch.user)}（全站 ${fmtMs(byKey.routeSwitch.global)}）`);
    }
    if (us.longTaskCount > 0) hints.push(`捕获 ${us.longTaskCount} 次主线程长任务卡顿（峰值 ${fmtMs(uv.longTask?.max)}）`);
    if (lowSpecHw) hints.push(`终端配置偏低（${latestNav.cores || "?"}核 / ${latestNav.memory || "?"}GB）`);
    if (latestNav.browser || latestNav.os) hints.push(`运行环境：${latestNav.browser || "-"} · ${latestNav.os || "-"}`);
    reasons.push({
      category: "render",
      severity: renderSlow ? "bad" : "warn",
      title: netSlow ? "网络叠加本地渲染偏慢" : "终端本地算力或浏览器渲染瓶颈",
      detail: `${hints.join("；")}。该用户网络首字节正常但画面绘制或切页偏慢，常见于低配设备、浏览器扩展拦截器冲突或后台占用过高。`
    });
  }

  if (us.totalErrorEvents > 0 || (us.apiErrorRate >= 5 && us.apiSamples >= 3)) {
    reasons.push({
      category: "errors",
      severity: "bad",
      title: "客户端存在前端报错或接口异常",
      detail: `该用户触发 ${us.totalErrorEvents} 次前端异常（${us.errorBuckets} 类）、接口错误率 ${us.apiErrorRate}%（全站 ${gs.apiErrorRate ?? 0}%）。报错重试或资源加载失败会直接导致交互卡顿或白屏。`
    });
  }

  // 检查某单条慢接口是否远超全站均值
  const globalApiMap = new Map((globalOv.slowApis || []).map((a) => [a.path, a]));
  const outlierApi = (userOv.slowApis || []).find((a) => {
    const ga = globalApiMap.get(a.path);
    return a.p95Ms >= 500 && ga && a.p95Ms >= Math.max(ga.p95Ms * 1.8, ga.p95Ms + 250);
  });
  if (outlierApi) {
    const ga = globalApiMap.get(outlierApi.path);
    reasons.push({
      category: "api_outlier",
      severity: "warn",
      title: `单接口明显慢于全站：${outlierApi.path}`,
      detail: `该用户访问 ${outlierApi.path} 的 P95 达 ${fmtMs(outlierApi.p95Ms)}（全站 P95 仅 ${fmtMs(ga.p95Ms)}），可能与个人数据量较大（如刷题进度/错题本记录极多）或该请求遭遇瞬时抖动有关。`
    });
  }

  if (!reasons.length && (gv.ttfb?.p50 >= 500 || gv.api?.p50 >= 600)) {
    reasons.push({
      category: "server_global",
      severity: "warn",
      title: "全站整体偏慢（非该用户个人独有）",
      detail: `全站 TTFB P50 (${fmtMs(gv.ttfb?.p50)}) / 接口 P50 (${fmtMs(gv.api?.p50)}) 整体偏高，该用户体感与全站一致，建议排查服务器 CPU、带宽出口或反代节点。`
    });
  }

  const hasBad = reasons.some((r) => r.severity === "bad");
  const hasWarn = reasons.some((r) => r.severity === "warn");
  const totalUserSamples = us.navSamples + us.apiSamples + us.routeSamples + us.totalErrorEvents;

  let verdict = "当前终端与网络体验良好（与全站持平或更快）";
  let tone = "ok";
  if (totalUserSamples === 0) {
    verdict = "该用户暂无性能与异常遥测采样（尚未产生页面活动或缓冲已清空）";
    tone = "info";
  } else if (hasBad) {
    verdict = `发现明显卡顿/异常归因：${reasons.filter((r) => r.severity === "bad").map((r) => r.title).join(" + ")}`;
    tone = "bad";
  } else if (hasWarn) {
    verdict = `检测到轻度体验偏慢：${reasons.map((r) => r.title).join(" + ")}`;
    tone = "warn";
  }

  return {
    target,
    verdict,
    tone,
    hardwareHint: {
      browser: latestNav.browser || userApis[userApis.length - 1]?.browser || "",
      os: latestNav.os || userApis[userApis.length - 1]?.os || "",
      deviceId: latestNav.deviceId || userApis[userApis.length - 1]?.deviceId || "",
      cores: latestNav.cores || 0,
      memory: latestNav.memory || 0,
      net: netTags[0] || "",
      rtt: latestNav.rtt || 0,
      downlink: latestNav.downlink || 0
    },
    comparisons: metrics,
    reasons
  };
};
