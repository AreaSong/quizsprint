import { printQuestionsDocument, saveBankPracticeState, saveGlobalSettings, showToast } from "../../api.js";
import { storageGetJson, storageRemove, storageSetJson } from "../../core/storage.js";
import { openConfirmDialog, openFormDialog } from "../../ui/dialog.js";
import { notifyMockExamResult } from "../../features/easter/easter-eggs.js";
import { applySrsReview } from "./practice-notes.js";
import { buildExamSetupHtml, shuffleArray } from "./practice-templates.js";

const round1 = (n) => Math.round(Number(n || 0) * 10) / 10;
const mockDraftKey = (bankId) => `qs_mock_draft_${bankId}`;

export const saveMockDraft = (bankId, session, fullList) => {
  if (!bankId || !session || session.submitted) return;
  storageSetJson(mockDraftKey(bankId), {
    qIds: fullList.map((q) => q.id), answers: session.answers, scoreMap: session.scoreMap,
    totalScore: session.totalScore, passScore: session.passScore, remainSec: session.remainSec, savedAt: Date.now()
  });
};

export const loadMockDraft = (bankId, allQuestions) => {
  const raw = storageGetJson(mockDraftKey(bankId), null);
  if (!raw || !Array.isArray(raw.qIds) || Date.now() - Number(raw.savedAt || 0) > 6 * 3600 * 1000) return null;
  const qMap = new Map(allQuestions.map((q) => [q.id, q]));
  const list = raw.qIds.map((id) => qMap.get(id)).filter(Boolean);
  if (!list.length) return null;
  return {
    list,
    session: {
      answers: raw.answers || {}, scoreMap: raw.scoreMap || {}, totalScore: Number(raw.totalScore || 100),
      passScore: Number(raw.passScore || 60), remainSec: Math.max(10, Number(raw.remainSec || 600)),
      submitted: false, onlyWrong: false
    }
  };
};

export const clearMockDraft = (bankId) => {
  storageRemove(mockDraftKey(bankId));
};

const pickExamQuestions = (container, allQuestions) => {
  const isByType = container.querySelector('input[name="ex-mode"]:checked')?.value === "byType";
  const scoreMap = {};
  if (!isByType) {
    const count = Math.min(allQuestions.length, Math.max(1, Number(container.querySelector("#ex-count").value)));
    const list = shuffleArray(allQuestions).slice(0, count);
    for (const q of list) scoreMap[q.id] = 100 / list.length;
    return { list, scoreMap };
  }
  const list = [];
  container.querySelectorAll("[data-type-row]").forEach((row) => {
    const cnt = Math.max(0, Number(row.querySelector(".ex-tc-cnt").value || 0));
    const sc = Math.max(0.5, Number(row.querySelector(".ex-tc-score").value || 2));
    const picked = shuffleArray(allQuestions.filter((q) => String(q.type) === row.dataset.typeRow)).slice(0, cnt);
    for (const q of picked) { list.push(q); scoreMap[q.id] = sc; }
  });
  return { list, scoreMap };
};

export const mountExamSetup = ({ container, bankName, allQuestions, onCancel, onStart }) => {
  container.innerHTML = `<div class="view-scroll">${buildExamSetupHtml(bankName, allQuestions)}</div>`;
  const quickBox = container.querySelector("#ex-quick-box");
  const typeBox = container.querySelector("#ex-type-box");
  const totalEl = container.querySelector("#ex-total-preview");
  const passEl = container.querySelector("#ex-pass");

  const calcTypePreview = () => {
    let sum = 0;
    container.querySelectorAll("[data-type-row]").forEach((row) => {
      sum += Number(row.querySelector(".ex-tc-cnt").value || 0) * Number(row.querySelector(".ex-tc-score").value || 0);
    });
    const rounded = round1(sum);
    if (totalEl) totalEl.textContent = String(rounded);
    return rounded;
  };

  container.querySelectorAll('input[name="ex-mode"]').forEach((r) => r.addEventListener("change", () => {
    const byType = r.value === "byType" && r.checked;
    quickBox.hidden = byType; typeBox.hidden = !byType;
    passEl.value = String(Math.max(1, Math.round((byType ? calcTypePreview() : 100) * 0.6)));
  }));
  typeBox?.addEventListener("input", () => { passEl.value = String(Math.max(1, Math.round(calcTypePreview() * 0.6))); });
  container.querySelector("#ex-cancel")?.addEventListener("click", onCancel);
  container.querySelector("#exam-setup-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const { list, scoreMap } = pickExamQuestions(container, allQuestions);
    if (!list.length) return showToast("请至少抽取 1 道题", "bad");
    const totalScore = round1(list.reduce((s, q) => s + Number(scoreMap[q.id] || 0), 0));
    const mins = Math.max(1, Number(container.querySelector("#ex-mins").value));
    onStart({ list, scoreMap, totalScore, passScore: Math.max(1, Number(passEl.value)), mins });
  });
};

export const calcMockExamScore = (session, fullList) => {
  let earned = 0; let correctCount = 0;
  for (const q of fullList) if (session.answers[q.id]?.correct) { correctCount += 1; earned += Number(session.scoreMap[q.id] || 0); }
  return { score: round1(earned), correctCount };
};

export const submitMockExam = async ({ bank, bankState, session, fullList, autoTriggered, stopTimer, onDone }) => {
  if (!session || session.submitted) return;
  const unanswered = fullList.filter((q) => !session.answers[q.id]).length;
  if (!autoTriggered) {
    const ok = await openConfirmDialog({
      title: "确认交卷评分",
      message: unanswered > 0 ? `还有 ${unanswered} 道题未作答，确定现在交卷吗？` : "全部题目均已作答，确认交卷并评分吗？",
      confirmText: "确认交卷"
    });
    if (!ok) return;
  }
  stopTimer(); clearMockDraft(bank.id);
  session.submitted = true;
  const wrongSet = new Set(bankState.wrongIds || []);
  let answeredCnt = 0; let correctCnt = 0;
  for (const q of fullList) {
    const ans = session.answers[q.id];
    if (ans) { answeredCnt += 1; if (ans.correct) correctCnt += 1; }
    if (!ans?.correct) { wrongSet.add(q.id); bankState.wrongStreaks[q.id] = 0; applySrsReview(bankState, q.id, "again"); }
  }
  bankState.wrongIds = [...wrongSet];
  saveBankPracticeState(bank.id, bankState, answeredCnt ? { answered: answeredCnt, correct: correctCnt, mode: "exam" } : null);
  const { score, correctCount } = calcMockExamScore(session, fullList);
  showToast(`交卷完成：得分 ${score}/${session.totalScore} 分（${correctCount}/${fullList.length}）`, score >= session.passScore ? "ok" : "bad");
  notifyMockExamResult({ score, totalScore: session.totalScore, passScore: session.passScore, correctCount, totalCount: fullList.length });
  onDone?.();
};

export const bindPracticeSheetScope = ({ scope, container, bank, bankState, settings, getMode, getList, onJump, onResetProgress, onListCleared, onSettingsChanged, onStrategyChanged }) => {
  if (!scope) return;
  const sheetModal = container.querySelector("#sheet-modal");
  scope.querySelectorAll("button[data-jump]").forEach((b) => b.addEventListener("click", () => {
    onJump(Number(b.dataset.jump));
    if (sheetModal) sheetModal.hidden = true;
  }));
  scope.querySelector(".js-reset-progress")?.addEventListener("click", async () => {
    if (!(await openConfirmDialog({ title: "清空刷题记录", message: "确定清空本题库的刷题记录吗？清空后错题与已做统计需重新积累。", confirmText: "确认清空", danger: true }))) return;
    onResetProgress();
  });
  const clearBankList = async (field, title, message, toastMsg) => {
    if (!(await openConfirmDialog({ title, message, confirmText: "确认清空", danger: true }))) return;
    bankState[field] = [];
    if (field === "wrongIds") bankState.wrongStreaks = {};
    saveBankPracticeState(bank.id, bankState);
    onListCleared(field, getMode());
    showToast(toastMsg, "ok");
  };
  scope.querySelector(".js-clear-wrong")?.addEventListener("click", () => clearBankList("wrongIds", "清空错题本", "确定清空本题库错题本标记吗？（不影响已完成记录）", "已清空错题本"));
  scope.querySelector(".js-clear-fav")?.addEventListener("click", () => clearBankList("favoriteIds", "清空收藏夹", "确定清空本题库全部收藏标记吗？", "已清空收藏夹"));
  scope.querySelector(".js-clear-mastered")?.addEventListener("click", () => clearBankList("masteredIds", "清空已斩题", "确定恢复全部已斩题以便重新练习吗？", "已重置斩题标记"));
  const bindSetting = (sel, key, parse, rerender = true) => {
    scope.querySelector(sel)?.addEventListener("change", (e) => {
      settings[key] = parse(e.target);
      saveGlobalSettings(settings);
      if (rerender) onSettingsChanged();
    });
  };
  bindSetting(".js-sw-recite", "reciteMode", (t) => t.checked);
  bindSetting(".js-sw-recite-mask", "reciteMask", (t) => t.checked);
  bindSetting(".js-sw-auto", "autoNext", (t) => t.checked, false);
  bindSetting(".js-sw-shuffle", "shuffleOptions", (t) => t.checked);
  bindSetting(".js-sw-streak", "wrongClearStreak", (t) => Number(t.value || 1));
  scope.querySelector(".js-sw-strategy")?.addEventListener("change", (e) => {
    settings.strategy = e.target.value;
    saveGlobalSettings(settings);
    onStrategyChanged();
  });
  scope.querySelector(".js-export-wrong")?.addEventListener("click", async () => {
    const curList = getList();
    const wrongSet = new Set(bankState.wrongIds || []);
    const favSet = new Set(bankState.favoriteIds || []);
    const form = await openFormDialog({
      title: "打印 / 导出练习卷",
      fields: [
        {
          name: "scope",
          label: "导出题目范围",
          type: "select",
          value: getMode() === "favorite" ? "fav" : (getMode() === "wrong" ? "wrong" : "current"),
          options: [
            { value: "current", label: `当前列表全部题目（${curList.length} 题）` },
            { value: "wrong", label: `仅当前列表中的错题（${curList.filter((q) => wrongSet.has(q.id)).length} 题）` },
            { value: "fav", label: `仅当前列表中的收藏（${curList.filter((q) => favSet.has(q.id)).length} 题）` }
          ]
        },
        {
          name: "layout",
          label: "答案排版方式",
          type: "select",
          value: "blank_appendix",
          options: [
            { value: "blank_appendix", label: "空白练习卷 + 卷末独立答案附录页（推荐）" },
            { value: "blank", label: "纯空白练习卷（隐藏全部答案）" },
            { value: "inline", label: "讲义模式（随题附参考答案与解析）" }
          ]
        }
      ],
      submitText: "生成打印页"
    });
    if (!form) return;
    const picked = form.scope === "wrong"
      ? curList.filter((q) => wrongSet.has(q.id))
      : (form.scope === "fav" ? curList.filter((q) => favSet.has(q.id)) : curList);
    if (!picked.length) return showToast("所选范围内暂无可导出的题目", "bad");
    const suffix = form.scope === "wrong" ? "错题卷" : (form.scope === "fav" ? "收藏卷" : "练习卷");
    printQuestionsDocument(
      `${bank.name} - ${suffix}`,
      picked,
      form.layout === "inline",
      { answerAppendix: form.layout === "blank_appendix" }
    );
  });
};
