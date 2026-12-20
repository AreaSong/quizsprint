import { apiRequest, BANK_CATEGORIES, showToast } from "../../api.js";
import { sessionRemove } from "../../core/storage.js";
import { openFormDialog } from "../../ui/dialog.js";

const CATEGORY_OPTIONS = Object.entries(BANK_CATEGORIES).map(([value, label]) => ({ value, label }));

const buildSubjectOptions = (subjects) => [
  { value: "", label: "暂不归类（未分类）" },
  ...(subjects || []).map((s) => ({
    value: s.id,
    label: s.term ? `[${s.term}] ${s.name}` : s.name
  }))
];

const loadOrgOptionsForSubject = async () => {
  const res = await apiRequest("/api/admin/orgs", { silent: true }).catch(() => apiRequest("/api/orgs", { silent: true }).catch(() => ({ units: [] })));
  const units = Array.isArray(res?.units) ? res.units : [];
  return [
    { value: "", label: "全站公共课（不绑组织，自动前缀 PUB）" },
    ...units.map((u) => ({
      value: u.id,
      label: `${u.code ? `[${u.code}] ` : ""}${u.pathLabel || u.name}`
    }))
  ];
};

export const openSubjectModal = async ({ subject = null, defaultTerm = "", onSaved }) => {
  const isEdit = Boolean(subject);
  const orgOptions = isEdit ? [] : await loadOrgOptionsForSubject();
  const fields = [
    { name: "name", label: "科目 / 课程名称", required: true, value: subject?.name || "", placeholder: "如：中国近现代史纲要 / 软件工程导论" },
    ...(!isEdit && orgOptions.length > 1 ? [{
      name: "orgId",
      label: "归属专业 / 学院（留空为全站公共课；选中后自动加入该专业课程包）",
      type: "select",
      value: "",
      options: orgOptions
    }] : []),
    {
      name: "code",
      label: "学科号（留空按专业组织号自动生成如 SE001，公共课自动生成 PUB001）",
      value: subject?.code || "",
      placeholder: "留空自动分配，或手动输入教务课号如 SE201 / MARX101"
    },
    { name: "term", label: "所属学期 / 年份（可选）", value: subject ? subject.term : defaultTerm, placeholder: "如：2026 春 / 2025-2026 第一学期" },
    { name: "examDate", label: "考试日期（可选，用于倒计时）", type: "date", value: subject?.examDate || "" },
    { name: "description", label: "科目备注（可选）", value: subject?.description || "" }
  ];
  const form = await openFormDialog({
    title: isEdit ? "编辑科目" : "新建科目",
    description: "按学期和科目归类理论、实践与真题题库；公共课与专业课自动按不同前缀分配唯一学科号。",
    fields,
    submitText: isEdit ? "保存修改" : "创建科目"
  });
  if (!form || !form.name.trim()) return;
  try {
    const url = isEdit ? `/api/subjects/${encodeURIComponent(subject.id)}` : "/api/subjects";
    const res = await apiRequest(url, {
      method: isEdit ? "PUT" : "POST",
      body: JSON.stringify({
        name: form.name.trim(),
        code: (form.code || "").trim(),
        term: form.term.trim(),
        examDate: form.examDate.trim(),
        description: form.description.trim(),
        ...(!isEdit && form.orgId ? { orgId: form.orgId } : {})
      })
    });
    const codeTip = res.subject?.code ? `（学科号 ${res.subject.code}）` : "";
    showToast(isEdit ? `科目已更新${codeTip}` : `科目已创建${codeTip}`, "ok");
    await onSaved?.(res.subject);
  } catch (err) {
    showToast(err.message, "bad");
  }
};

export const openBankCreateModal = async ({ subjects, defaultSubjectId = "", onCreated }) => {
  const form = await openFormDialog({
    title: "新建题库",
    fields: [
      { name: "name", label: "题库名称", required: true, placeholder: "如：操作系统 · PV 与调度实操" },
      { name: "subjectId", label: "所属科目", type: "select", value: defaultSubjectId, options: buildSubjectOptions(subjects) },
      { name: "category", label: "题库性质", type: "select", value: "theory", options: CATEGORY_OPTIONS },
      { name: "description", label: "题库简介（可选）" }
    ],
    submitText: "创建题库"
  });
  if (!form || !form.name.trim()) return;
  try {
    const data = await apiRequest("/api/banks", {
      method: "POST",
      body: JSON.stringify({
        name: form.name.trim(),
        subjectId: form.subjectId,
        category: form.category || "theory",
        description: form.description.trim()
      })
    });
    showToast("题库已创建", "ok");
    await onCreated?.(data.bank);
  } catch (err) {
    showToast(err.message, "bad");
  }
};

export const openBankConfigModal = async ({ bank, subjects, onSaved }) => {
  const fields = [
    { name: "name", label: "题库名称", value: bank?.name || "", required: true },
    { name: "subjectId", label: "所属科目", type: "select", value: bank?.subjectId || "", options: buildSubjectOptions(subjects) },
    { name: "category", label: "题库性质", type: "select", value: bank?.category || "theory", options: CATEGORY_OPTIONS },
    { name: "description", label: "题库简介（可选）", value: bank?.description || "" },
    { name: "password", label: "访问密码（留空表示不修改）", type: "password", placeholder: bank?.locked ? "输入新密码以修改，留空保持原密码" : "输入密码以加密，留空公开" }
  ];
  if (bank?.locked) {
    fields.push({ name: "clearPassword", type: "checkbox", label: "取消访问密码（恢复公开题库）", value: false });
  }
  const form = await openFormDialog({ title: "题库设置与加密", fields, submitText: "保存设置" });
  if (!form || !form.name.trim()) return;
  try {
    const payload = {
      name: form.name.trim(),
      subjectId: form.subjectId,
      category: form.category || "theory",
      description: form.description.trim()
    };
    if (form.clearPassword) {
      payload.password = "";
      sessionRemove(`as_qb_pwd_${bank.id}`);
    } else if (form.password !== "") {
      payload.password = form.password;
    }
    await apiRequest(`/api/banks/${encodeURIComponent(bank.id)}`, {
      method: "PUT",
      body: JSON.stringify(payload)
    });
    showToast("题库设置已更新", "ok");
    await onSaved?.();
  } catch (err) {
    showToast(err.message, "bad");
  }
};

export const openBankMergeModal = async ({ banks, subjects, defaultSubjectId = "", onMerged }) => {
  if (banks.length < 2) return showToast("至少需要 2 个题库才能合并", "bad");
  const form = await openFormDialog({
    title: "合并多个题库",
    description: "将所选题库去重合并为一个新题库（原题库保留不受影响）。",
    fields: [
      { name: "sourceIds", label: "选择要合并的题库（至少 2 个）", type: "checkboxes", options: banks.map((b) => ({ value: b.id, label: `${b.name} (${b.questionCount || 0} 题)` })) },
      { name: "targetName", label: "合并后的新题库名称", value: "合并综合题库", required: true },
      { name: "subjectId", label: "归属科目", type: "select", value: defaultSubjectId, options: buildSubjectOptions(subjects) },
      { name: "category", label: "题库性质", type: "select", value: "comprehensive", options: CATEGORY_OPTIONS }
    ],
    submitText: "开始合并"
  });
  if (!form || (form.sourceIds || []).length < 2) return;
  try {
    const res = await apiRequest("/api/banks/merge", {
      method: "POST",
      body: JSON.stringify({
        sourceIds: form.sourceIds,
        targetName: form.targetName.trim() || "合并题库",
        subjectId: form.subjectId,
        category: form.category || "comprehensive"
      })
    });
    showToast(`合并成功，共 ${res.created} 题`, "ok");
    await onMerged?.(res.bank);
  } catch (err) {
    showToast(err.message, "bad");
  }
};

export const openSubjectManagersModal = async ({ subject, onSaved }) => {
  if (!subject?.id) return;
  try {
    const [mgrRes, candRes] = await Promise.all([
      apiRequest(`/api/admin/subjects/${encodeURIComponent(subject.id)}/managers`, { fresh: true }),
      apiRequest("/api/admin/orgs/candidates", { fresh: true })
    ]);
    const currentIds = (mgrRes.managers || []).map((m) => m.id);
    const options = (candRes.users || []).map((u) => ({
      value: u.id,
      label: `${u.nickname || u.displayName || u.username} (@${u.username}${u.groupName ? ` · ${u.groupName}` : ""})`
    }));
    if (!options.length) return showToast("暂无可指派的账号，请先在账号管理中创建教师或助教账号", "bad");
    const form = await openFormDialog({
      title: `指派学科管理员 · ${subject.name}${subject.code ? ` (${subject.code})` : ""}`,
      description: "学科管理员可维护本学科下属题库与试题（增删改、批量导题），不能删除学科本身，也不能越权操作其他学科题库。",
      fields: [{ name: "userIds", label: "选择负责该学科的管理员（可多选，留空则清空）", type: "checkboxes", value: currentIds, options }],
      submitText: "保存指派"
    });
    if (!form) return;
    const res = await apiRequest(`/api/admin/subjects/${encodeURIComponent(subject.id)}/managers`, {
      method: "PUT",
      body: JSON.stringify({ userIds: form.userIds || [] })
    });
    showToast(`已更新「${subject.name}」学科管理员（共 ${(res.managers || []).length} 人）`, "ok");
    await onSaved?.();
  } catch (err) {
    showToast(err.message, "bad");
  }
};
