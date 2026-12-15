/** 全量 5 分组硬件与 HTTP 采样明细透视弹窗（支持任意历史记录查看与本机实时自检） */
import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { computePhysicalDisplayLocal, formatBatteryText, formatClientNetGrade, formatTouchText, renderNetPillHtml } from "./device-profile-helpers.js";

const copyText = async (text) => {
  if (navigator.clipboard?.writeText) {
    try { await navigator.clipboard.writeText(text); return true; } catch { /* fallback */ }
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch { ok = false; }
  ta.remove();
  return ok;
};

const fmtVal = (v, fallback = "未采集 / 浏览器未暴露") => {
  if (v === null || v === undefined || v === "") return `<span class="muted-text">${escapeHtml(fallback)}</span>`;
  return escapeHtml(String(v));
};

const fmtBool = (v, yes = "是", no = "否") => {
  if (v === null || v === undefined) return '<span class="muted-text">未采集</span>';
  return escapeHtml(v ? yes : no);
};

const detectSecondaryMonitor = (screen = "", winPos = "") => {
  const sm = String(screen || "").match(/^(\d+)x(\d+)$/i);
  const pm = String(winPos || "").match(/^(-?\d+),(-?\d+)$/);
  if (!pm) return "";
  const x = Number(pm[1]);
  const y = Number(pm[2]);
  if (x < -10 || y < -10) return "是（负坐标副屏）";
  if (sm && x >= Number(sm[1]) - 10) return "是（右侧扩展屏）";
  return "主屏区域";
};

const renderSectionCardHtml = (title, rows) => `
  <section style="padding:10px 12px;border-radius:10px;border:1px solid var(--line);background:var(--surface-soft);">
    <div style="font-size:0.78rem;font-weight:700;color:var(--ink);margin-bottom:7px;">${escapeHtml(title)}</div>
    <div class="ll-detail-grid" style="font-size:0.76rem;gap:5px 14px;">
      ${rows.map(([k, html, wide]) => `<div class="${wide ? "ll-detail-wide" : ""}"><span class="muted-text">${escapeHtml(k)}：</span>${html}</div>`).join("")}
    </div>
  </section>
`;

const buildInspectorSections = (item = {}) => {
  const m = item.clientMeta || {};
  const d = item.hardwareDecoded || {};
  const disp = computePhysicalDisplayLocal(m.screen, m.dpr);
  const phys = d.physicalScreen || disp.physical;
  const ratio = d.aspectRatio || disp.ratio;
  const proxyText = Array.isArray(m.proxyChain) && m.proxyChain.length ? m.proxyChain.join(" → ") : "直连 / 无反代链";
  const secScreenHint = detectSecondaryMonitor(m.screen, m.winPos);
  const netSpeed = [m.netType ? formatClientNetGrade(m.netType) : "", m.downlink ? `${m.downlink}Mbps` : "", m.rtt ? `RTT ${m.rtt}ms` : "", m.saveData ? "省流模式" : ""].filter(Boolean).join(" · ");

  return [
    renderSectionCardHtml("1. 网络与 HTTP 协议特征", [
      ["来源 IP / 网络", item.ip ? `<code>${escapeHtml(item.ip)}</code> ${renderNetPillHtml(item.netType, item.ipVersion, item.ip)}` : fmtVal("")],
      ["归属地 / 运营商", fmtVal(item.location, "未知")],
      ["代理转发链", `<code>${escapeHtml(proxyText)}</code>`],
      ["估算网络状态", fmtVal(netSpeed)],
      ["HTTP 协议 / Fetch", fmtVal([m.httpVersion ? `HTTP/${m.httpVersion}` : "", m.secFetch].filter(Boolean).join(" · "))],
      ["Accept-Encoding", fmtVal(m.acceptEncoding)],
      ["Accept-Language", fmtVal(m.acceptLang), true],
      ["来源域 (Referer)", fmtVal(m.refererHost)]
    ]),
    renderSectionCardHtml("2. 屏幕、窗口几何与输入能力", [
      ["逻辑 / 缩放 / 物理", m.screen ? escapeHtml(`${m.screen} @${m.dpr || 1}x (${disp.scalePct || 100}%) → ${phys || "-"}${ratio ? ` · ${ratio}` : ""}`) : fmtVal("")],
      ["刷新率 / 色深 / 色域", fmtVal([m.refreshHz ? `${m.refreshHz}Hz` : "", m.colorDepth ? `${m.colorDepth}bit` : "", m.colorGamut ? m.colorGamut.toUpperCase() : "", m.hdr ? "HDR" : ""].filter(Boolean).join(" · "))],
      ["可用显示区 / 方向", fmtVal([m.availScreen, m.orientation].filter(Boolean).join(" · "))],
      ["外接多屏 / 副屏位置", fmtVal([m.isExtended === true ? "检测到多屏" : (m.isExtended === false ? "单屏" : ""), secScreenHint].filter(Boolean).join(" · "))],
      ["视口 / 外框 / 坐标", fmtVal([m.viewport ? `视口 ${m.viewport}` : "", m.outerWindow ? `外框 ${m.outerWindow}` : "", m.winPos ? `坐标 ${m.winPos}` : ""].filter(Boolean).join(" · "))],
      ["显示模式 / 偏好", fmtVal([m.displayMode || "browser", m.colorScheme, m.prefersContrast ? `对比度:${m.prefersContrast}` : "", m.reducedMotion ? "减少动效" : ""].filter(Boolean).join(" · "))],
      ["触控与指针输入", escapeHtml(formatTouchText(m))],
      ["悬停支持", fmtVal([m.hover ? `hover=${m.hover}` : "", m.anyHover ? `any-hover=${m.anyHover}` : ""].filter(Boolean).join(" / "))]
    ]),
    renderSectionCardHtml("3. CPU、内存、存储配额与电源", [
      ["CPU 逻辑线程 / 架构", fmtVal([m.cores ? `${m.cores} 线程` : "", m.arch ? `${m.arch}${m.bitness ? `/${m.bitness}bit` : ""}` : "", m.wow64 ? "WoW64" : ""].filter(Boolean).join(" · "))],
      ["内存 / JS 堆上限", fmtVal([m.memory ? `报告 ${m.memory}GB` : "", m.jsHeapLimitMb ? `JS堆 ${m.jsHeapLimitMb}MB` : ""].filter(Boolean).join(" · "))],
      ["存储配额 / 无痕倾向", fmtVal(m.storageQuotaGb ? `${m.storageQuotaGb} GB${m.incognitoHint ? "（高度疑似无痕/隐私窗口）" : ""}` : "")],
      ["电池与电源形态", escapeHtml(formatBatteryText(m.battery))],
      ["Client Hints 系统", fmtVal([m.platform, m.platformVersion, m.browserFull].filter(Boolean).join(" · "))],
      ["设备型号码 / 形态", fmtVal([m.model, Array.isArray(m.formFactors) ? m.formFactors.join(",") : ""].filter(Boolean).join(" · "))]
    ]),
    renderSectionCardHtml("4. 图形能力（WebGL / WebGPU）", [
      ["WebGL 厂商", fmtVal(m.gpuVendor)],
      ["PCI ID / 本地解码", fmtVal([d.gpuPciId ? `0x${d.gpuPciId}` : "", d.gpuLabel].filter(Boolean).join(" · "))],
      ["WebGL 完整渲染器", m.gpu ? `<code style="word-break:break-all;">${escapeHtml(m.gpu)}</code>` : fmtVal(""), true],
      ["WebGPU 适配器", fmtVal(m.webgpu), true],
      ["WebGL2 / 纹理上限", fmtVal([m.webgl2 === true ? "WebGL2" : (m.webgl2 === false ? "仅WebGL1" : ""), m.gpuMaxTex ? `MaxTex ${m.gpuMaxTex}` : "", m.gpuMaxRb ? `MaxRB ${m.gpuMaxRb}` : ""].filter(Boolean).join(" · "))],
      ["视口 / 纹理单元 / GLSL", fmtVal([m.gpuMaxVp ? `MaxVP ${m.gpuMaxVp}` : "", m.gpuTexUnits ? `TexUnits ${m.gpuTexUnits}` : "", m.gpuGlsl].filter(Boolean).join(" · "))]
    ]),
    renderSectionCardHtml("5. 音视频、跨平台防伪与系统环境", [
      ["音频通道 / 采样率", fmtVal([m.audioChannels ? `${m.audioChannels} 声道` : "", m.audioSampleRate ? `${m.audioSampleRate} Hz` : ""].filter(Boolean).join(" · "))],
      ["媒体硬解支持", fmtVal(Array.isArray(m.codecs) && m.codecs.length ? m.codecs.join(" / ") : "")],
      ["系统内置默认字体", fmtVal(Array.isArray(m.osFonts) && m.osFonts.length ? m.osFonts.join("、") : "")],
      ["系统离线语音家族", fmtVal(m.voiceFamily)],
      ["时区 / 偏移 / 语言", fmtVal([m.timezone, typeof m.tzOffset === "number" ? `UTC${m.tzOffset <= 0 ? "+" : "-"}${Math.abs(m.tzOffset / 60)}` : "", Array.isArray(m.languages) ? m.languages.join(", ") : m.lang].filter(Boolean).join(" · "))],
      ["宿主 App / PDF / WebDriver", fmtVal([m.hostApp || "标准浏览器", m.pdfViewer === true ? "PDF内置" : "", `WebDriver=${m.webdriver ? "true" : "false"}`].filter(Boolean).join(" · "))],
      ["系统交叉风控标签", (d.anomalies?.length || item.riskFlags?.length) ? escapeHtml([...new Set([...(d.anomalies || []), ...(item.riskFlags || [])])].join("、")) : '<span class="muted-text">无异常矛盾</span>', true],
      ["完整原始 User-Agent", item.userAgent ? `<code style="word-break:break-all;">${escapeHtml(item.userAgent)}</code>` : fmtVal(""), true]
    ])
  ].join("");
};

/** 打开「完整硬件与环境采样明细」弹窗（未建档与已建档记录均可查看全量 5 分组字段） */
export const openHardwareInspectorModal = (item = {}, { title = "", isSelfProbe = false, onCopy, onImport, onAi } = {}) => {
  const modal = document.createElement("div");
  modal.className = "modal-backdrop";
  const headTitle = title || `完整硬件采样明细 · ${item.deviceId || "未知设备"}`;
  const subText = isSelfProbe
    ? "实时采集自当前浏览器的零弹窗标准硬件与服务端 HTTP 请求头（无任何权限弹窗）"
    : `记录时间：${formatShanghaiDateTime(item.createdAt) || "-"} · 精确硬件签名：${item.hardwareHash || "未生成（特征不足）"}`;

  modal.innerHTML = `
    <div class="modal-card modal-shell dp-modal-card" role="dialog" aria-modal="true" aria-label="完整硬件采样明细">
      <div class="modal-head">
        <div>
          <h3 style="margin:0;font-size:1rem;">${escapeHtml(headTitle)}</h3>
          <div class="muted-text" style="font-size:0.75rem;margin-top:2px;">${escapeHtml(subText)}</div>
        </div>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-dph-close" data-modal-close>关闭</button>
      </div>
      <div class="modal-body dp-modal-body">${buildInspectorSections(item)}</div>
      <div class="modal-foot">
        <div class="row-gap" style="justify-content:space-between;gap:8px;width:100%;flex-wrap:wrap;">
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-dph-json">复制原始 JSON</button>
            ${onCopy ? '<button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-dph-copy">复制 AI 研判模板</button>' : ""}
            ${onImport ? '<button type="button" class="qs-btn qs-btn--primary qs-btn--sm js-dph-import">粘贴导入机型</button>' : ""}
            ${onAi ? '<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-dph-ai">站内 AI 研判</button>' : ""}
          </div>
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-dph-close">关闭</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  const ac = new AbortController();
  const close = () => { ac.abort(); modal.remove(); };
  modal._closeModal = close;

  modal.addEventListener("click", async (e) => {
    if (e.target === modal || e.target.closest(".js-dph-close")) return close();
    if (e.target.closest(".js-dph-json")) {
      const ok = await copyText(JSON.stringify({
        deviceId: item.deviceId || "",
        hardwareHash: item.hardwareHash || "",
        osDetail: item.osDetail || "",
        browserDetail: item.browserDetail || "",
        userAgent: item.userAgent || "",
        clientMeta: item.clientMeta || {}
      }, null, 2));
      showToast(ok ? "已复制脱敏原始硬件 JSON" : "复制失败", ok ? "ok" : "bad");
      return;
    }
    if (e.target.closest(".js-dph-copy")) { await onCopy?.(item); return; }
    if (e.target.closest(".js-dph-import")) { close(); onImport?.(item); return; }
    if (e.target.closest(".js-dph-ai")) { close(); await onAi?.(item); }
  }, { signal: ac.signal });

  document.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); }, { signal: ac.signal });
};

/** 无需退出重登：实时透视当前管理员浏览器此刻采集到的全部零弹窗硬件与 HTTP 特征 */
export const openCurrentClientTelemetryModal = async ({ signal, onCopy } = {}) => {
  try {
    const res = await apiRequest("/api/admin/security/policy", { fresh: true, signal });
    if (signal?.aborted) return;
    const c = res?.currentClient || {};
    const t = c.telemetry || {};
    const synthetic = {
      deviceId: t.deviceId || "",
      deviceType: t.deviceType || "",
      deviceModel: t.deviceModel || "",
      osDetail: t.osDetail || "",
      browserDetail: t.browserDetail || "",
      userAgent: t.ua || "",
      ip: c.ip || "",
      netType: c.netType || "",
      location: c.netType === "loopback" ? "本机回环" : (c.netType === "private" ? "局域网内网" : "公网"),
      hardwareHash: t.hardwareHash || "",
      similarHash: t.similarHash || "",
      hardwareDecoded: {
        hardwareHash: t.hardwareHash || "",
        anomalies: t.hardwareAnomalies || []
      },
      clientMeta: {
        ...(t.clientMeta || {}),
        ...(Array.isArray(c.proxyChain) && c.proxyChain.length ? { proxyChain: c.proxyChain } : {})
      }
    };
    openHardwareInspectorModal(synthetic, {
      title: `本机实时采样指纹 · ${synthetic.deviceId || "当前浏览器"}`,
      isSelfProbe: true,
      onCopy
    });
  } catch (err) {
    if (!signal?.aborted) showToast(err.message || "读取本机实时采样失败", "bad");
  }
};
