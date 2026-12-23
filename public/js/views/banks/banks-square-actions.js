import {
  apiRequest,
  downloadBankFileSafe,
  fetchBankQuestionsSafe,
  getGlobalSettings,
  getJoinedBankIds,
  printQuestionsDocument,
  saveGlobalSettings,
  showToast,
  toggleJoinedBankId
} from "../../api.js";
import { openConfirmDialog, openFormDialog } from "../../ui/dialog.js";
import { openBankConfigModal, openBankCreateModal, openBankMergeModal, openSubjectManagersModal, openSubjectModal } from "./banks-modals.js";

/** 将科目与题库组装为按课程聚合的列表（含兜底综合项） */
export const buildCourseItems = (subjects = [], banks = []) => {
  const bySub = new Map();
  for (const b of banks) {
    const sid = b.subjectId || "__none__";
    if (!bySub.has(sid)) bySub.set(sid, []);
    bySub.get(sid).push(b);
  }
  const courses = [];
  for (const s of subjects) {
    const subBanks = bySub.get(s.id) || [];
    if (!subBanks.length) continue;
    courses.push({
      id: s.id,
      name: s.name || "未命名课程",
      code: s.code || "",
      description: s.description || "",
      collegeId: s.collegeId || "",
      collegeName: s.collegeName || "",
      collegeCode: s.collegeCode || "",
      majorId: s.majorId || "",
      majorName: s.majorName || "",
      majorCode: s.majorCode || "",
      enrolled: Boolean(s.enrolled),
      enrollSource: s.enrollSource || "",
      isFallback: false,
      banks: subBanks
    });
  }
  const orphanBanks = bySub.get("__none__") || [];
  if (orphanBanks.length) {
    courses.push({
      id: "__none__",
      name: "综合与未归类题库",
      code: "MISC",
      description: "尚未归属特定课程的公共题库",
      collegeId: "",
      collegeName: "",
      collegeCode: "",
      majorId: "",
      majorName: "",
      majorCode: "",
      enrolled: false,
      enrollSource: "",
      isFallback: true,
      banks: orphanBanks
    });
  }
  return courses;
};

/** 绑定三栏百分比拖拽分割柄与双击复位 */
export const bindSquareSplitResizers = (container, { signal, getState, setState, onApply }) => {
  container.addEventListener("dblclick", (e) => {
    const handle = e.target.closest("[data-sq-resize]");
    if (!handle) return;
    const st = getState();
    const next = handle.dataset.sqResize === "left"
      ? { leftPct: 16, midPct: st.midPct }
      : { leftPct: st.leftPct, midPct: 20 };
    setState(next);
    onApply();
    saveGlobalSettings({ ...getGlobalSettings(), squareLeftPct: Math.round(next.leftPct), squareMidPct: Math.round(next.midPct) });
    showToast("已恢复默认分栏比例");
  }, { signal });

  container.addEventListener("pointerdown", (e) => {
    const handle = e.target.closest("[data-sq-resize]");
    if (!handle) return;
    const layout = container.querySelector(".banks-square-layout");
    const totalW = layout?.getBoundingClientRect().width || 0;
    if (totalW < 640) return;
    e.preventDefault();
    const kind = handle.dataset.sqResize;
    const startX = e.clientX;
    const init = getState();
    const startVal = kind === "left" ? init.leftPct : init.midPct;
    handle.classList.add("is-dragging");
    document.body.classList.add("is-sq-resizing");
    handle.setPointerCapture?.(e.pointerId);

    const onMove = (ev) => {
      const cur = getState();
      const deltaPct = ((ev.clientX - startX) / totalW) * 100;
      if (kind === "left") {
        const maxLeft = Math.min(32, 65 - cur.midPct);
        setState({ leftPct: Math.round(Math.min(maxLeft, Math.max(12, startVal + deltaPct)) * 10) / 10, midPct: cur.midPct });
      } else {
        const maxMid = Math.min(38, 65 - (cur.treeCollapsed ? 0 : cur.leftPct));
        setState({ leftPct: cur.leftPct, midPct: Math.round(Math.min(maxMid, Math.max(15, startVal + deltaPct)) * 10) / 10 });
      }
      onApply();
    };
    const onUp = () => {
      const fin = getState();
      handle.classList.remove("is-dragging");
      document.body.classList.remove("is-sq-resizing");
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      saveGlobalSettings({ ...getGlobalSettings(), squareLeftPct: Math.round(fin.leftPct), squareMidPct: Math.round(fin.midPct) });
    };
    window.addEventListener("pointermove", onMove, { signal });
    window.addEventListener("pointerup", onUp, { signal });
  }, { signal });
};

/** 弹窗按课程编号（如 SE001）或题库编号（如 SE001-1）加入学习 */
export const openJoinByCodeDialog = async ({ allCourses, enrolledState, isLoggedIn, onRequireUserLogin, onSelectTarget, onRefreshBanks }) => {
  if (!isLoggedIn) {
    showToast("请先登录后再通过编号加入", "info");
    return onRequireUserLogin?.();
  }
  const form = await openFormDialog({
    title: "按编号加入学习",
    description: "支持输入课程编号整门加入（如 SE001、408-DS），或输入题库编号单独加入单套题库（如 SE001-1、AI002-2）。",
    fields: [{ name: "code", label: "课程或题库编号", placeholder: "例如：SE001 或 SE001-1", required: true }],
    submitText: "立即加入"
  });
  const rawCode = String(form?.code || "").trim();
  if (!rawCode) return;
  const bankMatch = rawCode.match(/^(.+)-(\d+)$/);
  if (bankMatch) {
    const targetCourse = allCourses.find((c) => c.code && c.code.toLowerCase() === bankMatch[1].toLowerCase());
    const targetBank = targetCourse?.banks?.[Number(bankMatch[2]) - 1];
    if (targetBank) {
      const already = getJoinedBankIds().includes(targetBank.id);
      if (!already) toggleJoinedBankId(targetBank.id);
      onSelectTarget?.(targetCourse.id, targetBank.id);
      showToast(already ? `「${targetBank.name}」已在我的学习中` : `已单独加入题库「${targetBank.name}」`, "ok");
      return;
    }
  }
  try {
    const res = await apiRequest("/api/user/courses", { method: "POST", body: JSON.stringify({ code: rawCode }) });
    if (res?.subject?.id) enrolledState.set(res.subject.id, { enrolled: true, enrollSource: "direct" });
    showToast(`已整门加入课程「${res?.subject?.name || rawCode}」`, "ok");
    await onRefreshBanks();
  } catch (err) {
    showToast(err.message || "加入失败，请核对编号", "bad");
  }
};

/** 统一跨级搜索（匹配学院/专业、课程与具体题库编号，返回可直接三栏定位的结果） */
export const searchSquareCatalog = (query, { catalogTree = [], allCourses = [] }) => {
  const kw = String(query || "").trim().toLowerCase();
  if (!kw) return [];
  const results = [];

  for (const col of catalogTree) {
    if (`${col.name} ${col.code}`.toLowerCase().includes(kw)) {
      results.push({
        kind: "college",
        code: col.code || "学院",
        title: col.name,
        sub: `学院/方向 · ${col.courseCount} 门课`,
        collegeKey: col.nodeKey,
        nodeKey: col.nodeKey
      });
    }
    for (const maj of col.majors) {
      if (`${maj.name} ${maj.code} ${col.name}`.toLowerCase().includes(kw)) {
        results.push({
          kind: "major",
          code: maj.code || "专业",
          title: maj.name,
          sub: `${col.name} · ${maj.courseCount} 门课`,
          collegeKey: col.nodeKey,
          nodeKey: maj.nodeKey
        });
      }
    }
  }

  for (const c of allCourses) {
    const cKey = c.collegeName ? (c.collegeId || c.collegeName) : "__public__";
    const collegeKey = `college:${cKey}`;
    const nodeKey = c.majorName ? `major:${cKey}::${c.majorId || c.majorName}` : collegeKey;
    const orgLabel = [c.collegeName, c.majorName].filter(Boolean).join(" / ") || "公共与通识";
    if (`${c.name} ${c.code} ${c.description} ${orgLabel}`.toLowerCase().includes(kw)) {
      results.push({
        kind: "course",
        code: c.code || "课程",
        title: c.name,
        sub: `${orgLabel} · ${c.banks.length} 套题库`,
        collegeKey,
        nodeKey,
        courseId: c.id
      });
    }
    c.banks.forEach((b, idx) => {
      const bCode = c.code ? `${c.code}-${idx + 1}` : `#${idx + 1}`;
      if (`${bCode} ${b.name} ${b.description || ""}`.toLowerCase().includes(kw)) {
        results.push({
          kind: "bank",
          code: bCode,
          title: b.name,
          sub: `${c.name} · ${Number(b.questionCount || 0)} 题`,
          collegeKey,
          nodeKey,
          courseId: c.id,
          bankId: b.id
        });
      }
    });
  }

  return results.slice(0, 14);
};

const KIND_LABELS = { college: "学院", major: "专业", course: "课程", bank: "题库" };

export const renderSearchResultsHtml = (results, kw, escapeHtml) => {
  if (!results.length) {
    return `<div class="sq-search-empty muted-text">未找到与「${escapeHtml(kw)}」相关的学院、课程或题库</div>`;
  }
  return results.map((r, i) => `
    <button type="button" class="sq-search-item" data-sq-pick="${i}">
      <span class="sq-search-code">${escapeHtml(r.code)}</span>
      <div class="sq-search-text">
        <strong>${escapeHtml(r.title)}</strong>
        <span>${escapeHtml(r.sub)}</span>
      </div>
      <span class="sq-search-kind">${KIND_LABELS[r.kind] || ""}</span>
    </button>
  `).join("");
};

/** 打开打印/导出试卷弹窗并输出 */
export const openPrintBankDialog = async (bankId) => {
  try {
    const res = await fetchBankQuestionsSafe(bankId);
    const form = await openFormDialog({
      title: "打印 / 导出试卷",
      fields: [{
        name: "layout",
        label: "导出排版模式",
        type: "select",
        value: "blank_appendix",
        options: [
          { value: "blank_appendix", label: "空白练习卷 + 独立答案附录页（推荐）" },
          { value: "inline", label: "讲义模式（随题附参考答案与解析）" },
          { value: "blank", label: "纯空白练习卷（隐藏答案）" }
        ]
      }],
      submitText: "生成打印页"
    });
    if (form) {
      printQuestionsDocument(res.bank?.name || "试卷导出", res.questions || [], form.layout === "inline", { answerAppendix: form.layout === "blank_appendix" });
    }
  } catch (err) {
    showToast(err.message, "bad");
  }
};

/** 题库单条操作分发（刷题/加入/导出/打印/设置/删除） */
export const dispatchSquareBankAction = async ({ action, bankId, modeOverride = "", banks, subjects, isLoggedIn, onSelectBank, onNavigate, onRequireUserLogin, onRefreshBanks, onAfterJoin }) => {
  const currentBank = banks.find((b) => b.id === bankId);
  if (action === "toggle-join-bank") {
    if (!isLoggedIn) { showToast("登录后即可单独加入「我的学习」", "info"); return onRequireUserLogin?.(); }
    const bName = currentBank?.name || "该题库";
    const isJoined = getJoinedBankIds().includes(bankId);
    if (isJoined) {
      const ok = await openConfirmDialog({
        title: "移出我的学习",
        message: `确定将「${bName}」移出「我的学习」吗？历史刷题记录与错题本会继续保留。`,
        confirmText: "确认移出",
        danger: true
      });
      if (!ok) return;
      toggleJoinedBankId(bankId);
      showToast(`已移出「${bName}」（历史进度已保留）`, "ok");
      onAfterJoin?.();
      return;
    }
    toggleJoinedBankId(bankId);
    showToast(`已单独加入题库「${bName}」`, "ok");
    onAfterJoin?.();
    return;
  }
  onSelectBank(bankId);
  if (action === "practice") {
    const parentSub = subjects?.find((s) => s.id === currentBank?.subjectId);
    if (isLoggedIn && !parentSub?.enrolled && !getJoinedBankIds().includes(bankId)) {
      toggleJoinedBankId(bankId);
      showToast(`已自动加入「${currentBank?.name || "该题库"}」至我的学习`, "ok");
    }
    return onNavigate("practice", { bankId, mode: modeOverride || "order" });
  }
  if (action === "manage") return onNavigate("manage");
  if (action === "export-xlsx" || action === "export-json") {
    if (!isLoggedIn) { showToast("请先登录账号后再导出题库", "bad"); return onRequireUserLogin(); }
    try { await downloadBankFileSafe(currentBank, action === "export-xlsx" ? "xlsx" : "json"); } catch (err) { showToast(err.message, "bad"); }
    return;
  }
  if (action === "print") {
    if (!isLoggedIn) { showToast("请先登录账号后再打印或导出试卷", "bad"); return onRequireUserLogin(); }
    return openPrintBankDialog(bankId);
  }
  if (action === "config") return openBankConfigModal({ bank: currentBank, subjects, onSaved: onRefreshBanks });
  if (action === "delete") {
    const ok = await openConfirmDialog({ title: "删除题库", message: "确定删除该题库及其全部试题吗？此操作不可撤销！", confirmText: "确认删除", danger: true });
    if (!ok) return;
    try { await apiRequest(`/api/banks/${encodeURIComponent(bankId)}`, { method: "DELETE" }); showToast("题库已删除", "ok"); await onRefreshBanks(); } catch (err) { showToast(err.message, "bad"); }
  }
};

/** 管理员下拉菜单操作分发 */
export const dispatchSquareAdminAction = async ({ value, selectedCourseId, banks, subjects, onSelectBank, onNavigate, onRefreshBanks }) => {
  const curSub = subjects.find((s) => s.id === selectedCourseId) || null;
  if (value === "manage-catalog") return onNavigate("manage", { tab: "catalog" });
  if (value === "new-subject") return openSubjectModal({ onSaved: onRefreshBanks });
  if (value === "edit-subject") return openSubjectModal({ subject: curSub || subjects[0], onSaved: onRefreshBanks });
  if (value === "subject-managers") return openSubjectManagersModal({ subject: curSub || subjects[0], onSaved: onRefreshBanks });
  if (value === "new-bank") return openBankCreateModal({ subjects, defaultSubjectId: curSub?.id || "", onCreated: async (b) => { onSelectBank(b.id); await onRefreshBanks(); } });
  if (value === "merge-bank") return openBankMergeModal({ banks, subjects, defaultSubjectId: curSub?.id || "", onMerged: async (b) => { onSelectBank(b.id); await onRefreshBanks(); } });
  if (value === "go-import") return onNavigate("import");
};

/** 批量加入或移出「我的学习」题库 */
export const applyBatchJoinedBanks = (op, targetIds = []) => {
  const settings = getGlobalSettings();
  const set = new Set(settings.joinedBankIds || []);
  for (const id of targetIds) {
    if (op === "join") set.add(id);
    else set.delete(id);
  }
  saveGlobalSettings({ ...settings, joinedBankIds: [...set] });
  showToast(op === "join" ? `已批量加入 ${targetIds.length} 套题库到「我的学习」` : `已批量移出 ${targetIds.length} 套题库`, "ok");
};

/** 通用单选 / ⌘Ctrl 多选 / Shift 区间连选计算 */
export const computeNextMultiSelection = (prevSet, { id, anchorId = "", orderedIds = [], meta = false, shift = false }) => {
  const next = new Set(prevSet);
  let nextAnchor = anchorId;
  if (meta) {
    if (next.has(id)) next.delete(id);
    else next.add(id);
    nextAnchor = id;
  } else if (shift && anchorId && orderedIds.length) {
    const a = orderedIds.indexOf(anchorId);
    const b = orderedIds.indexOf(id);
    if (a !== -1 && b !== -1) {
      const [lo, hi] = a <= b ? [a, b] : [b, a];
      return { selected: new Set(orderedIds.slice(lo, hi + 1)), anchor: anchorId };
    }
    return { selected: new Set([id]), anchor: id };
  } else {
    if (next.size === 1 && next.has(id)) next.clear();
    else return { selected: new Set([id]), anchor: id };
    nextAnchor = id;
  }
  return { selected: next, anchor: nextAnchor };
};

/** 学院总览批量加入或退出多门课程 */
export const applyBatchCourses = async (op, targetIds = [], { allCourses = [], enrolledState, signal } = {}) => {
  const targets = targetIds
    .map((id) => allCourses.find((c) => c.id === id))
    .filter((c) => c && !c.isFallback);
  if (!targets.length) return false;
  if (op === "remove") {
    const enrolled = targets.filter((c) => (enrolledState.get(c.id)?.enrolled ?? c.enrolled) && (enrolledState.get(c.id)?.enrollSource ?? c.enrollSource) !== "inherited");
    if (!enrolled.length) { showToast("选中的课程中暂无可退出的已加课程", "info"); return false; }
    const ok = await openConfirmDialog({
      title: "批量退出课程",
      message: `确定将选中的 ${enrolled.length} 门课程移出「我的学习」吗？历史刷题记录与错题本会继续保留。`,
      confirmText: `确认退出 (${enrolled.length})`,
      danger: true
    });
    if (!ok || signal?.aborted) return false;
    await Promise.all(enrolled.map((c) => apiRequest(`/api/user/courses/${encodeURIComponent(c.id)}`, { method: "DELETE" })));
    enrolled.forEach((c) => enrolledState.set(c.id, { enrolled: false, enrollSource: "" }));
    showToast(`已批量退出 ${enrolled.length} 门课程（历史进度已保留）`, "ok");
    return true;
  }
  const todo = targets.filter((c) => !(enrolledState.get(c.id)?.enrolled ?? c.enrolled));
  if (!todo.length) { showToast("选中的课程均已加入", "ok"); return false; }
  await Promise.all(todo.map((c) => apiRequest("/api/user/courses", { method: "POST", body: JSON.stringify({ subjectId: c.id }) })));
  todo.forEach((c) => enrolledState.set(c.id, { enrolled: true, enrollSource: "direct" }));
  showToast(`已批量加入 ${todo.length} 门课程到「我的学习」`, "ok");
  return true;
};
