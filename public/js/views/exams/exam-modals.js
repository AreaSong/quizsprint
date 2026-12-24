import { apiRequest, buildBankOptionsHtml, escapeHtml, fetchBankQuestionsSafe, getBankPassword, showToast, TYPE_LABELS } from "../../api.js";
import { renderCheckboxHtml, renderRadioGroupHtml, renderSwitchHtml } from "../../ui/controls.js";
import { bindModalBackdropClose, openStaticModal } from "../../ui/dialog.js";
import { fetchOrgsTree, mountOrgTreeMultiPicker } from "../../ui/org-picker.js";
import { isoToShanghaiWall, shanghaiWallToIso } from "../../core/shanghai-time.js";
import { formatExamShortCode } from "./exam-my-submissions.js";
export { exportSubmissionsCsv, openMySubmissionsModal, openSubmissionsModal } from "./exam-submissions-modal.js";

const REVIEW_POLICY_LABELS = { full: "公开试卷与答案", hide_answer: "隐藏答案解析", score_only: "仅展示总分（不公开试卷）" };
const DEVICE_MODE_LABELS = { single_kick: "单端接管", lock_first: "锁死首台设备", multi: "允许多端" };

const describeExamChanges = (oldEx, next) => {
  const diffs = [];
  if (next.title !== String(oldEx.title || "")) diffs.push("考试名称");
  if (next.durationMinutes !== Number(oldEx.durationMinutes)) diffs.push(`时长 → ${next.durationMinutes} 分钟`);
  if (next.passScore !== Number(oldEx.passScore)) diffs.push(`及格分 → ${next.passScore}`);
  if (next.maxAttempts !== Number(oldEx.maxAttempts || 0)) diffs.push(`限考次数 → ${next.maxAttempts || "不限"}`);
  if (next.startTime !== String(oldEx.startTime || "") || next.endTime !== String(oldEx.endTime || "")) diffs.push("开放时间窗");
  if (next.accessCode !== String(oldEx.accessCode || "")) diffs.push(next.accessCode ? "更新考试密码" : "取消考试密码");
  if (next.maxTabSwitches !== Number(oldEx.maxTabSwitches)) diffs.push(`切屏限制 → ${next.maxTabSwitches} 次`);
  const oldPolicy = oldEx.reviewPolicy || (oldEx.showAnswerAfterSubmit === false ? "hide_answer" : "full");
  if (next.reviewPolicy !== oldPolicy) diffs.push(`考后可见性 → ${REVIEW_POLICY_LABELS[next.reviewPolicy] || next.reviewPolicy}`);
  if (next.allowStudentExport !== (oldEx.allowStudentExport !== false)) diffs.push(next.allowStudentExport ? "允许导出成绩" : "禁止导出成绩");
  if (next.deviceMode !== (oldEx.deviceMode || "single_kick")) diffs.push(`多端策略 → ${DEVICE_MODE_LABELS[next.deviceMode] || next.deviceMode}`);
  if (next.requireFullscreen !== Boolean(oldEx.requireFullscreen)) diffs.push(next.requireFullscreen ? "开启强制全屏" : "关闭强制全屏");
  if (next.enableWatermark !== Boolean(oldEx.enableWatermark)) diffs.push(next.enableWatermark ? "开启明示水印" : "关闭明示水印");
  if (next.disableCopy !== Boolean(oldEx.disableCopy)) diffs.push(next.disableCopy ? "开启禁复制" : "关闭禁复制");
  if (next.multiPartialScore !== Boolean(oldEx.multiPartialScore) || next.fillPartialScore !== Boolean(oldEx.fillPartialScore)) diffs.push("判分规则");
  if (next.allowedIps !== (oldEx.allowedIps || []).join(", ")) diffs.push("IP 网段限制");
  if (JSON.stringify([...(next.targetOrgIds || [])].sort()) !== JSON.stringify([...(oldEx.targetOrgIds || [])].sort())) diffs.push("参考范围");
  return diffs;
};

const round1 = (n) => Math.round(Number(n || 0) * 10) / 10;
const localInputToIso = shanghaiWallToIso;
const isoToLocalInput = isoToShanghaiWall;

const renderDeviceModeSelectHtml = (id, current = "single_kick") => {
  const val = current === "lock_first" || current === "multi" ? current : "single_kick";
  return `
    <label><span>多端考场管控策略</span>
      <select id="${id}">
        <option value="single_kick" ${val === "single_kick" ? "selected" : ""}>单端生效（新端接入自动挤掉旧端 · 推荐）</option>
        <option value="lock_first" ${val === "lock_first" ? "selected" : ""}>严格锁死首台设备（中途禁止换设备）</option>
        <option value="multi" ${val === "multi" ? "selected" : ""}>允许多端同时作答（作业/练习模式）</option>
      </select>
    </label>
  `;
};

const renderReviewPolicySelectHtml = (id, current = "full") => {
  const val = current === "hide_answer" || current === "score_only" ? current : "full";
  return `
    <label><span>考后试卷与答案可见性</span>
      <select id="${id}">
        <option value="full" ${val === "full" ? "selected" : ""}>公开试卷与参考答案（可复盘 / 问 AI / 加错题本）</option>
        <option value="hide_answer" ${val === "hide_answer" ? "selected" : ""}>仅看试卷与得分（隐藏参考答案与解析）</option>
        <option value="score_only" ${val === "score_only" ? "selected" : ""}>仅展示总分（禁止查看试卷明细 · 保密考试）</option>
      </select>
    </label>
  `;
};

const renderSwitchGridHtml = (prefix, opts = {}) => {
  const items = [
    [`${prefix}nocopy`, "禁止复制题目文本", opts.disableCopy !== false],
    [`${prefix}allow-exp`, "允许学生导出本场成绩", opts.allowStudentExport !== false],
    [`${prefix}mpart`, "多选/不定项漏选按比例分", Boolean(opts.multiPartialScore ?? true)],
    [`${prefix}fpart`, "填空题按空平均得分", Boolean(opts.fillPartialScore ?? true)],
    [`${prefix}pconly`, "仅限 PC 桌面端参加", Boolean(opts.pcOnly)],
    [`${prefix}wm`, "开启明示防泄密水印（暗水印默认开启）", Boolean(opts.enableWatermark)],
    [`${prefix}fs`, "强制全屏作答（退出将锁屏并记切屏）", Boolean(opts.requireFullscreen)]
  ];
  return `
    <div class="exam-switch-grid">
      ${items.map(([id, label, checked]) => renderSwitchHtml({ id, label, checked, variant: "row", className: "exam-switch-item" })).join("")}
    </div>
  `;
};

const renderCreateExamShell = (banks, activeBankId) => `
  <div class="modal-card modal-shell" style="max-width:680px;">
    <div class="modal-head"><h3>发起在线考试</h3><button id="ex-m-close" type="button" class="btn ghost tiny" data-modal-close>关闭</button></div>
    <form id="ex-m-form">
      <div class="modal-body stack-form">
        <div class="row-gap">
          <label style="flex:1.4;"><span>考试名称</span><input id="ex-title" required placeholder="如：2026 期中摸底测试"></label>
          <label style="flex:1;"><span>选择题库</span>
            <select id="ex-bank">${buildBankOptionsHtml(banks, activeBankId, { showCount: true })}</select>
          </label>
        </div>
        <div class="exam-section-title">组卷方式与题量配分</div>
        ${renderRadioGroupHtml({
          name: "ex-pick-mode",
          value: "byType",
          variant: "seg",
          className: "exam-seg",
          itemClass: "exam-seg-opt inline-field",
          ariaLabel: "组卷方式",
          items: [
            { value: "byType", label: "按题型抽题配分" },
            { value: "manual", label: "手动挑题组固定卷" }
          ]
        })}
        <div id="ex-type-cfg" class="exam-type-list" style="padding:10px;background:var(--surface-soft);border:1px solid var(--line);border-radius:10px;">正在加载题库题型分布...</div>
        <div id="ex-manual-cfg" class="stack-form" style="padding:10px;background:var(--surface-soft);border:1px solid var(--line);border-radius:10px;" hidden>
          <div class="row-gap" style="flex-wrap:wrap;">
            <select id="ex-manual-type"><option value="">全部题型</option>${Object.entries(TYPE_LABELS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select>
            <input id="ex-manual-q" type="search" placeholder="筛选题目关键词或章节..." style="flex:1;min-width:140px;">
            <span class="muted-text" style="font-size:0.75rem;">已选 <strong id="ex-manual-cnt">0</strong> 题</span>
          </div>
          <div id="ex-manual-list" style="max-height:220px;overflow-y:auto;display:flex;flex-direction:column;gap:6px;"></div>
        </div>
        <div class="exam-section-title">考试规则与时间窗</div>
        <div class="row-gap">
          <label style="flex:1;"><span>时长(分钟)</span><input id="ex-dur" type="number" min="1" value="30"></label>
          <label style="flex:1;"><span>及格分</span><input id="ex-pass" type="number" min="1" value="60"></label>
          <label style="flex:1;"><span>每人限考次数(0不限)</span><input id="ex-attempts" type="number" min="0" value="0"></label>
        </div>
        <div class="row-gap">
          <label style="flex:1;"><span>开考时间(可选)</span><input id="ex-start" type="datetime-local"></label>
          <label style="flex:1;"><span>截止时间(可选)</span><input id="ex-end" type="datetime-local"></label>
        </div>
        <div class="row-gap">
          <label style="flex:1;"><span>考试密码(可选)</span><input id="ex-code" placeholder="留空则免密"></label>
          <label style="flex:1;"><span>最大切屏次数</span><input id="ex-tab" type="number" min="0" value="3"></label>
        </div>
        <div>
          <div style="font-size:0.8125rem;font-weight:600;margin-bottom:6px;">限定参与学院 / 专业 / 年级 / 班级（可选，选中上级自动覆盖所有下级）</div>
          <div id="ex-orgs-picker">正在加载组织架构...</div>
        </div>
        <label><span>限定允许的 IP / CIDR 网段（可选，逗号分隔，如 192.168.1.0/24）</span><input id="ex-ips" placeholder="留空不限网络环境"></label>
        ${renderDeviceModeSelectHtml("ex-devmode", "single_kick")}
        ${renderReviewPolicySelectHtml("ex-review-policy", "full")}
        <div class="exam-section-title">防作弊与判分策略</div>
        ${renderSwitchGridHtml("ex-")}
      </div>
      <div class="modal-foot">
        <div class="muted-text">已配 <strong id="ex-total-cnt">0</strong> 题 · 满分 <strong id="ex-total-lbl">0</strong> 分</div>
        <div class="row-gap">
          <button type="button" id="ex-m-cancel" class="btn ghost">取消</button>
          <button type="submit" class="btn primary">创建并发布考试</button>
        </div>
      </div>
    </form>
  </div>
`;

const buildTypeConfigRowsHtml = (pool) => {
  const counts = {};
  for (const q of pool) counts[q.type] = (counts[q.type] || 0) + 1;
  return Object.entries(TYPE_LABELS)
    .filter(([k]) => counts[k] > 0)
    .map(([k, label]) => {
      const defCnt = Math.min(5, counts[k]);
      return `
        <div class="exam-type-row" data-tc-row="${k}">
          <div class="row-gap" style="gap:6px;">
            <strong>${label}</strong>
            <span class="muted-text" style="font-size:0.75rem;">共 ${counts[k]} 题</span>
          </div>
          <div class="row-gap">
            <label class="inline-field">抽 <input class="tc-cnt" type="number" min="0" max="${counts[k]}" value="${defCnt}" aria-label="${label}抽题数量"> 题</label>
            <label class="inline-field">每题 <input class="tc-sc" type="number" min="0.5" step="0.5" value="2" aria-label="${label}每题分值"> 分</label>
            <span class="muted-text tc-sub" style="min-width:48px;text-align:right;font-variant-numeric:tabular-nums;">${round1(defCnt * 2)} 分</span>
          </div>
        </div>
      `;
    }).join("") || '<p class="muted-text" style="margin:0;">该题库暂无题目</p>';
};

const collectCreateExamPayload = (modal, { isManual, selectedIds, manualScores, bankSel, typeBox, passEl, orgPicker }) => {
  const payload = {
    title: modal.querySelector("#ex-title").value.trim(),
    bankId: bankSel.value,
    durationMinutes: Number(modal.querySelector("#ex-dur").value),
    passScore: Number(passEl.value),
    maxAttempts: Number(modal.querySelector("#ex-attempts").value || 0),
    startTime: localInputToIso(modal.querySelector("#ex-start").value),
    endTime: localInputToIso(modal.querySelector("#ex-end").value),
    accessCode: modal.querySelector("#ex-code").value.trim(),
    targetOrgIds: orgPicker ? orgPicker.getSelectedIds() : [],
    allowedIps: modal.querySelector("#ex-ips")?.value.trim() || "",
    allowedDevices: modal.querySelector("#ex-pconly")?.checked ? ["pc"] : [],
    enableWatermark: Boolean(modal.querySelector("#ex-wm")?.checked),
    requireFullscreen: Boolean(modal.querySelector("#ex-fs")?.checked),
    deviceMode: modal.querySelector("#ex-devmode")?.value || "single_kick",
    reviewPolicy: modal.querySelector("#ex-review-policy")?.value || "full",
    allowStudentExport: modal.querySelector("#ex-allow-exp")?.checked !== false,
    maxTabSwitches: Number(modal.querySelector("#ex-tab").value),
    disableCopy: modal.querySelector("#ex-nocopy").checked,
    showAnswerAfterSubmit: (modal.querySelector("#ex-review-policy")?.value || "full") === "full",
    multiPartialScore: modal.querySelector("#ex-mpart").checked,
    fillPartialScore: modal.querySelector("#ex-fpart").checked
  };
  if (isManual) {
    payload.selectedQuestionIds = [...selectedIds];
    payload.questionScores = manualScores;
  } else {
    const typeConfig = {};
    typeBox.querySelectorAll("[data-tc-row]").forEach((row) => {
      typeConfig[row.dataset.tcRow] = {
        count: Number(row.querySelector(".tc-cnt").value || 0),
        score: Number(row.querySelector(".tc-sc").value || 2)
      };
    });
    payload.typeConfig = typeConfig;
  }
  return payload;
};

export const openCreateExamModal = async (modal, { banks, activeBankId, onCreated, signal }) => {
  openStaticModal(modal);
  modal.innerHTML = renderCreateExamShell(banks, activeBankId);

  let pool = [];
  const selectedIds = new Set();
  const manualScores = {};
  const bankSel = modal.querySelector("#ex-bank");
  const typeBox = modal.querySelector("#ex-type-cfg");
  const manualBox = modal.querySelector("#ex-manual-cfg");
  const manualListEl = modal.querySelector("#ex-manual-list");
  const totalLbl = modal.querySelector("#ex-total-lbl");
  const totalCntEl = modal.querySelector("#ex-total-cnt");
  const passEl = modal.querySelector("#ex-pass");
  const isManualMode = () => modal.querySelector('input[name="ex-pick-mode"]:checked')?.value === "manual";
  let orgPicker = null;
  let isSuperOrg = true;
  fetchOrgsTree({ admin: true, fresh: true }).then((res) => {
    isSuperOrg = Boolean(res.isSuperAdmin);
    orgPicker = mountOrgTreeMultiPicker(modal.querySelector("#ex-orgs-picker"), res.units || [], {
      onlyManageable: !res.isSuperAdmin,
      signal
    });
  });

  const recalcTotal = () => {
    let sum = 0; let cnt = 0;
    if (isManualMode()) {
      cnt = selectedIds.size;
      for (const qid of selectedIds) sum += Number(manualScores[qid] || 2);
      modal.querySelector("#ex-manual-cnt").textContent = String(cnt);
    } else {
      typeBox.querySelectorAll("[data-tc-row]").forEach((row) => {
        const c = Number(row.querySelector(".tc-cnt").value || 0);
        const s = Number(row.querySelector(".tc-sc").value || 0);
        const sub = round1(c * s);
        cnt += c; sum += sub;
        const subEl = row.querySelector(".tc-sub");
        if (subEl) subEl.textContent = `${sub} 分`;
      });
    }
    const rounded = round1(sum);
    totalCntEl.textContent = String(cnt);
    totalLbl.textContent = String(rounded);
    if (rounded > 0) passEl.value = String(Math.max(1, Math.round(rounded * 0.6)));
  };

  const syncPickModeDisabled = () => {
    const manual = isManualMode();
    typeBox.hidden = manual;
    manualBox.hidden = !manual;
    typeBox.querySelectorAll("input, select").forEach((el) => { el.disabled = manual; });
    manualBox.querySelectorAll("input, select").forEach((el) => { el.disabled = !manual; });
  };

  const renderManualList = () => {
    const kw = modal.querySelector("#ex-manual-q").value.trim().toLowerCase();
    const tf = modal.querySelector("#ex-manual-type")?.value || "";
    const visible = pool.filter((q) => (!tf || String(q.type) === tf) && (!kw || `${q.title} ${q.chapter || ""}`.toLowerCase().includes(kw)));
    const disAttr = isManualMode() ? "" : " disabled";
    manualListEl.innerHTML = visible.map((q) => `
      <div class="row-gap" style="justify-content:space-between;padding:4px 6px;border-bottom:1px solid var(--line);">
        <label class="row-gap" style="flex:1;flex-direction:row;font-weight:400;cursor:pointer;">
          ${renderCheckboxHtml({
            bare: true,
            size: "sm",
            inputClass: "m-pick-chk",
            checked: selectedIds.has(q.id),
            disabled: !isManualMode(),
            ariaLabel: `选择题目：${q.title.slice(0, 24)}`,
            attrs: { "data-qid": q.id }
          })}
          <span class="type-pill" data-qtype="${escapeHtml(q.type)}">${TYPE_LABELS[q.type] || "其他"}</span>
          <span>${escapeHtml(q.title.slice(0, 46))}</span>
        </label>
        <input type="number" class="m-pick-sc" data-qid="${escapeHtml(q.id)}" min="0.5" step="0.5" value="${manualScores[q.id] || 2}" aria-label="题目分值" style="width:66px;"${disAttr}>
      </div>
    `).join("") || '<p class="muted-text">没有匹配的题目</p>';
  };

  const loadBankPool = async () => {
    selectedIds.clear();
    try { pool = (await fetchBankQuestionsSafe(bankSel.value)).questions || []; }
    catch { pool = []; }
    typeBox.innerHTML = buildTypeConfigRowsHtml(pool);
    renderManualList();
    syncPickModeDisabled();
    recalcTotal();
  };

  const closeModal = bindModalBackdropClose(modal, () => { modal.hidden = true; }, { signal });
  modal.querySelector("#ex-m-close").addEventListener("click", closeModal);
  modal.querySelector("#ex-m-cancel").addEventListener("click", closeModal);
  bankSel.addEventListener("change", loadBankPool);
  typeBox.addEventListener("input", recalcTotal);
  modal.querySelector("#ex-manual-q").addEventListener("input", renderManualList);
  modal.querySelector("#ex-manual-type")?.addEventListener("change", renderManualList);
  manualListEl.addEventListener("change", (e) => {
    const qid = e.target.dataset?.qid;
    if (!qid) return;
    if (e.target.classList.contains("m-pick-chk")) {
      if (e.target.checked) selectedIds.add(qid); else selectedIds.delete(qid);
    } else if (e.target.classList.contains("m-pick-sc")) {
      manualScores[qid] = Number(e.target.value || 2);
    }
    recalcTotal();
  });
  modal.querySelectorAll('input[name="ex-pick-mode"]').forEach((r) => {
    r.addEventListener("change", () => {
      syncPickModeDisabled();
      recalcTotal();
    });
  });

  modal.querySelector("#ex-m-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const payload = collectCreateExamPayload(modal, { isManual: isManualMode(), selectedIds, manualScores, bankSel, typeBox, passEl, orgPicker });
    if (!isSuperOrg && !payload.targetOrgIds?.length) {
      return showToast("分级管理员发布考试请至少勾选 1 个管辖组织或班级", "bad");
    }
    try {
      const bPwd = getBankPassword(payload.bankId);
      await apiRequest("/api/exams", {
        method: "POST",
        headers: bPwd ? { "x-bank-password": bPwd } : {},
        body: JSON.stringify(payload)
      });
      closeModal();
      showToast("考试已发布", "ok");
      onCreated?.();
    } catch (err) {
      showToast(err.message, "bad");
    }
  });

  await loadBankPool();
};

const renderEditExamBody = (exam) => {
  const exCode = formatExamShortCode(exam.id);
  return `
  <div class="modal-card modal-shell" style="max-width:600px;">
    <div class="modal-head"><div class="row-gap" style="gap:8px;"><h3>编辑考试设置</h3>${exCode ? `<span class="ex-code-badge" style="cursor:default;">${escapeHtml(exCode)}</span>` : ""}</div><button id="ex-e-close" type="button" class="btn ghost tiny" data-modal-close>关闭</button></div>
    <form id="ex-e-form">
      <div class="modal-body stack-form">
        <p class="muted-text" style="margin:0;">固定试卷共 ${exam.questionCount || 0} 题（满分 ${exam.totalScore || 100} 分），调整规则不影响已抽题目与历史成绩。</p>
        <label><span>考试名称</span><input id="ex-e-title" required value="${escapeHtml(exam.title)}"></label>
        <div class="row-gap">
          <label style="flex:1;"><span>时长(分钟)</span><input id="ex-e-dur" type="number" min="1" value="${exam.durationMinutes}"></label>
          <label style="flex:1;"><span>及格分</span><input id="ex-e-pass" type="number" min="1" value="${exam.passScore}"></label>
          <label style="flex:1;"><span>每人限考次数(0不限)</span><input id="ex-e-attempts" type="number" min="0" value="${exam.maxAttempts || 0}"></label>
        </div>
        <div class="row-gap">
          <label style="flex:1;"><span>开考时间(可选)</span><input id="ex-e-start" type="datetime-local" value="${isoToLocalInput(exam.startTime)}"></label>
          <label style="flex:1;"><span>截止时间(可选)</span><input id="ex-e-end" type="datetime-local" value="${isoToLocalInput(exam.endTime)}"></label>
        </div>
        <div class="row-gap">
          <label style="flex:1;"><span>考试密码(留空即取消密码)</span><input id="ex-e-code" value="${escapeHtml(exam.accessCode || "")}" placeholder="留空表示免密"></label>
          <label style="flex:1;"><span>最大切屏次数</span><input id="ex-e-tab" type="number" min="0" value="${exam.maxTabSwitches}"></label>
        </div>
        <div>
          <div style="font-size:0.8125rem;font-weight:600;margin-bottom:6px;">限定参与学院 / 专业 / 年级 / 班级（可选，选中上级自动覆盖下级）</div>
          <div id="ex-e-orgs-picker">正在加载组织架构...</div>
        </div>
        <label><span>限定允许的 IP / CIDR 网段（可选，逗号分隔）</span><input id="ex-e-ips" value="${escapeHtml((exam.allowedIps || []).join(", "))}" placeholder="留空不限网络环境"></label>
        ${renderDeviceModeSelectHtml("ex-e-devmode", exam.deviceMode)}
        ${renderReviewPolicySelectHtml("ex-e-review-policy", exam.reviewPolicy || (exam.showAnswerAfterSubmit === false ? "hide_answer" : "full"))}
        ${renderSwitchGridHtml("ex-e-", {
          disableCopy: Boolean(exam.disableCopy),
          allowStudentExport: exam.allowStudentExport !== false,
          multiPartialScore: Boolean(exam.multiPartialScore),
          fillPartialScore: Boolean(exam.fillPartialScore),
          pcOnly: Array.isArray(exam.allowedDevices) && exam.allowedDevices.length === 1 && exam.allowedDevices[0] === "pc",
          enableWatermark: Boolean(exam.enableWatermark),
          requireFullscreen: Boolean(exam.requireFullscreen)
        })}
      </div>
      <div class="modal-foot">
        <span class="muted-text">按 Esc 或点击空白处取消</span>
        <div class="row-gap">
          <button type="button" id="ex-e-cancel" class="btn ghost">取消</button>
          <button type="submit" class="btn primary">保存修改</button>
        </div>
      </div>
    </form>
  </div>
`;
};

export const openEditExamModal = (modal, { exam, onUpdated, signal }) => {
  openStaticModal(modal);
  modal.innerHTML = renderEditExamBody(exam);
  let orgPicker = null;
  fetchOrgsTree({ admin: true, fresh: true }).then((res) => {
    orgPicker = mountOrgTreeMultiPicker(modal.querySelector("#ex-e-orgs-picker"), res.units || [], {
      selectedIds: exam.targetOrgIds || [],
      onlyManageable: !res.isSuperAdmin,
      signal
    });
  });
  const closeModal = bindModalBackdropClose(modal, () => { modal.hidden = true; }, { signal });
  modal.querySelector("#ex-e-close").addEventListener("click", closeModal);
  modal.querySelector("#ex-e-cancel").addEventListener("click", closeModal);
  modal.querySelector("#ex-e-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const pcOnlyChk = Boolean(modal.querySelector("#ex-e-pconly")?.checked);
    const wasPcOnly = Array.isArray(exam.allowedDevices) && exam.allowedDevices.length === 1 && exam.allowedDevices[0] === "pc";
    const nextAllowedDevices = pcOnlyChk ? ["pc"] : (wasPcOnly ? [] : (exam.allowedDevices || []));
    const payload = {
      title: modal.querySelector("#ex-e-title").value.trim(),
      durationMinutes: Number(modal.querySelector("#ex-e-dur").value),
      passScore: Number(modal.querySelector("#ex-e-pass").value),
      maxAttempts: Number(modal.querySelector("#ex-e-attempts").value || 0),
      startTime: localInputToIso(modal.querySelector("#ex-e-start").value),
      endTime: localInputToIso(modal.querySelector("#ex-e-end").value),
      accessCode: modal.querySelector("#ex-e-code").value.trim(),
      targetOrgIds: orgPicker ? orgPicker.getSelectedIds() : (exam.targetOrgIds || []),
      allowedIps: modal.querySelector("#ex-e-ips")?.value.trim() || "",
      allowedDevices: nextAllowedDevices,
      enableWatermark: Boolean(modal.querySelector("#ex-e-wm")?.checked),
      requireFullscreen: Boolean(modal.querySelector("#ex-e-fs")?.checked),
      deviceMode: modal.querySelector("#ex-e-devmode")?.value || "single_kick",
      reviewPolicy: modal.querySelector("#ex-e-review-policy")?.value || "full",
      allowStudentExport: modal.querySelector("#ex-e-allow-exp")?.checked !== false,
      maxTabSwitches: Number(modal.querySelector("#ex-e-tab").value),
      disableCopy: modal.querySelector("#ex-e-nocopy").checked,
      showAnswerAfterSubmit: (modal.querySelector("#ex-e-review-policy")?.value || "full") === "full",
      multiPartialScore: modal.querySelector("#ex-e-mpart").checked,
      fillPartialScore: modal.querySelector("#ex-e-fpart").checked
    };
    try {
      await apiRequest(`/api/exams/${encodeURIComponent(exam.id)}`, { method: "PUT", body: JSON.stringify(payload) });
      closeModal();
      const diffs = describeExamChanges(exam, payload);
      const exCode = formatExamShortCode(exam.id);
      const tag = exCode ? `[${exCode}] ` : "";
      showToast(diffs.length ? `已更新 ${tag}${diffs.slice(0, 3).join("、")}${diffs.length > 3 ? ` 等 ${diffs.length} 项` : ""}` : `已保存 ${tag}（未检测到设置变更）`, "ok");
      onUpdated?.();
    } catch (err) {
      showToast(err.message, "bad");
    }
  });
};
