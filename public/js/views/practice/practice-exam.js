import { escapeHtml, printQuestionsDocument, saveBankPracticeState, saveGlobalSettings, showToast, TYPE_LABELS } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { storageGetJson, storageRemove, storageSetJson } from "../../core/storage.js";
import { renderRadioGroupHtml } from "../../ui/controls.js";
import { closeStaticModal, openConfirmDialog, openFormDialog } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";
import { notifyMockExamResult } from "../../features/easter/easter-eggs.js";
import { applySrsReviewBatch } from "./practice-notes.js";
import { shuffleArray } from "./practice-templates.js";

const round1 = (n) => Math.round(Number(n || 0) * 10) / 10;
const mockDraftKey = (bankId) => `qs_mock_draft_${bankId}`;

export const saveMockDraft = (bankId, session, fullList) => {
  if (!bankId || !session) return;
  storageSetJson(mockDraftKey(bankId), {
    qIds: fullList.map((q) => q.id), answers: session.answers, scoreMap: session.scoreMap,
    totalScore: session.totalScore, passScore: session.passScore, remainSec: session.remainSec,
    submitted: Boolean(session.submitted), onlyWrong: Boolean(session.onlyWrong), savedAt: Date.now()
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
      passScore: Number(raw.passScore || 60), remainSec: Math.max(0, Number(raw.remainSec || 600)),
      submitted: Boolean(raw.submitted), onlyWrong: Boolean(raw.onlyWrong)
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

const buildExamSetupHtml = (bankName, allQuestions) => {
  const counts = {};
  for (const q of allQuestions) counts[q.type] = (counts[q.type] || 0) + 1;
  const typeRows = Object.entries(TYPE_LABELS)
    .filter(([k]) => counts[k] > 0)
    .map(([k, label]) => `
      <div class="row-gap" style="justify-content:space-between;" data-type-row="${k}">
        <span style="min-width:110px;">${label}（共 ${counts[k]} 题）</span>
        <label class="row-gap" style="font-weight:400;">抽 <input class="ex-tc-cnt" data-type="${k}" type="number" min="0" max="${counts[k]}" value="${Math.min(5, counts[k])}" aria-label="${label}抽题数量" style="width:68px;"> 题</label>
        <label class="row-gap" style="font-weight:400;">每题 <input class="ex-tc-score" data-type="${k}" type="number" min="0.5" step="0.5" value="2" aria-label="${label}每题分值" style="width:68px;"> 分</label>
      </div>
    `).join("");

  return `
    <div class="exam-setup-flat">
      <div class="exam-setup-head">
        <div>
          <h2 class="exam-setup-title">${iconSvg("clock", 17)}<span>模拟考试配置</span></h2>
          <p class="muted-text" style="margin:4px 0 0;font-size:0.8125rem;">${escapeHtml(bankName)} · 共 ${allQuestions.length} 题可选</p>
        </div>
        <button type="button" id="ex-cancel" class="qs-btn qs-btn--ghost qs-btn--sm">返回练习</button>
      </div>
      <form id="exam-setup-form" class="stack-form" style="gap:16px;">
        ${renderRadioGroupHtml({
          name: "ex-mode",
          value: "quick",
          variant: "chip",
          className: "exam-setup-modes",
          itemClass: "exam-mode-opt",
          ariaLabel: "模拟考试抽题模式",
          items: [
            { value: "quick", label: "快速随机抽题" },
            { value: "byType", label: "按题型抽题设分" }
          ]
        })}
        <div id="ex-type-box" class="stack-form" style="padding:14px 16px;background:var(--surface-soft);border:1px solid var(--line);border-radius:10px;" hidden>
          ${typeRows}
          <div class="muted-text">当前卷面总分：<strong id="ex-total-preview">0</strong> 分</div>
        </div>
        <div class="exam-fields-row">
          <div id="ex-quick-box">
            <label><span>抽取题数（最多 ${allQuestions.length} 题，满分 100）</span>
              <input id="ex-count" type="number" min="1" max="${allQuestions.length}" value="${Math.min(20, allQuestions.length)}">
            </label>
          </div>
          <label><span>考试时长（分钟）</span><input id="ex-mins" type="number" min="1" max="240" value="30" required></label>
          <label><span>及格分数线</span><input id="ex-pass" type="number" min="1" value="60" required></label>
        </div>
        <div class="row-gap" style="justify-content:flex-end;padding-top:4px;">
          <button type="submit" class="qs-btn qs-btn--primary">${iconSvg("play", 14)}<span>开始模拟考试</span></button>
        </div>
      </form>
    </div>
  `;
};

const buildMockHistoryHtml = (history = []) => {
  if (!Array.isArray(history) || !history.length) return "";
  return `
    <section class="exam-history-flat">
      <div class="row-gap" style="justify-content:space-between;margin-bottom:10px;">
        <strong style="font-size:0.9rem;">近期模拟考记录（最近 ${Math.min(8, history.length)} 次）</strong>
        <span class="muted-text" style="font-size:0.75rem;">自动随账号云端同步</span>
      </div>
      <div class="table-wrap">
        <table class="data-table mobile-card-table" style="margin-top:0;">
          <thead><tr><th>交卷时间</th><th>得分 / 满分</th><th>正确题数</th><th>错题</th><th>操作</th></tr></thead>
          <tbody>
            ${history.slice(0, 8).map((h, idx) => {
              const score = Number.isFinite(Number(h?.score)) ? Number(h.score) : 0;
              const totalScore = Number.isFinite(Number(h?.totalScore)) ? Number(h.totalScore) : 0;
              const passScore = Number.isFinite(Number(h?.passScore)) ? Number(h.passScore) : 0;
              const correctCount = Number.isFinite(Number(h?.correctCount)) ? Math.max(0, Math.trunc(Number(h.correctCount))) : 0;
              const totalCount = Number.isFinite(Number(h?.totalCount)) ? Math.max(0, Math.trunc(Number(h.totalCount))) : 0;
              const passed = score >= passScore;
              const wCnt = Array.isArray(h?.wrongIds) ? h.wrongIds.length : 0;
              return `
                <tr>
                  <td class="muted-text" style="font-size:0.76rem;">${escapeHtml(String(h?.at || "").slice(5, 16) || "-")}</td>
                  <td><strong>${escapeHtml(String(score))}</strong> / ${escapeHtml(String(totalScore))} <span class="qs-tag ${passed ? "qs-tag--ok" : "qs-tag--bad"}" style="font-size:0.7rem;">${passed ? "及格" : "未及格"}</span></td>
                  <td style="font-size:0.78rem;">${escapeHtml(String(correctCount))}/${escapeHtml(String(totalCount))}</td>
                  <td style="font-size:0.78rem;">${wCnt} 题</td>
                  <td>${wCnt ? `<button type="button" class="qs-btn qs-btn--soft qs-btn--sm js-mock-redo-wrong" data-hidx="${idx}">重做本次错题</button>` : '<span class="muted-text" style="font-size:0.74rem;">全对</span>'}</td>
                </tr>`;
            }).join("")}
          </tbody>
        </table>
      </div>
    </section>
  `;
};

export const mountExamSetup = ({ container, bankName, allQuestions, bankState, onCancel, onStart }) => {
  const history = Array.isArray(bankState?.mockHistory) ? bankState.mockHistory : [];
  container.innerHTML = `<div class="view-scroll">${buildExamSetupHtml(bankName, allQuestions)}${buildMockHistoryHtml(history)}</div>`;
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

  const syncModeInputs = (byType) => {
    quickBox.hidden = byType;
    typeBox.hidden = !byType;
    quickBox.querySelectorAll("input, select").forEach((el) => { el.disabled = byType; });
    typeBox.querySelectorAll("input, select").forEach((el) => { el.disabled = !byType; });
  };
  syncModeInputs(false);

  container.querySelectorAll('input[name="ex-mode"]').forEach((r) => r.addEventListener("change", () => {
    const byType = r.value === "byType" && r.checked;
    syncModeInputs(byType);
    passEl.value = String(Math.max(1, Math.round((byType ? calcTypePreview() : 100) * 0.6)));
  }));
  typeBox?.addEventListener("input", () => { passEl.value = String(Math.max(1, Math.round(calcTypePreview() * 0.6))); });
  container.querySelector("#ex-cancel")?.addEventListener("click", onCancel);
  container.querySelectorAll(".js-mock-redo-wrong").forEach((btn) => btn.addEventListener("click", () => {
    const rec = history[Number(btn.dataset.hidx)];
    const wSet = new Set(rec?.wrongIds || []);
    const picked = allQuestions.filter((q) => wSet.has(q.id));
    if (!picked.length) return showToast("该次模考的错题已不在当前题库中", "bad");
    const scoreMap = {};
    for (const q of picked) scoreMap[q.id] = round1(100 / picked.length);
    const totalScore = round1(picked.reduce((s, q) => s + scoreMap[q.id], 0));
    onStart({ list: picked, scoreMap, totalScore, passScore: Math.max(1, Math.round(totalScore * 0.6)), mins: Math.max(5, Math.ceil(picked.length * 1.5)) });
  }));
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
  stopTimer();
  session.submitted = true;
  saveMockDraft(bank.id, session, fullList);
  const wrongSet = new Set(bankState.wrongIds || []);
  const thisWrongIds = [];
  let answeredCnt = 0; let correctCnt = 0;
  for (const q of fullList) {
    const ans = session.answers[q.id];
    if (ans) { answeredCnt += 1; if (ans.correct) correctCnt += 1; }
    if (!ans?.correct) { wrongSet.add(q.id); thisWrongIds.push(q.id); bankState.wrongStreaks[q.id] = 0; }
  }
  applySrsReviewBatch(bankState, thisWrongIds, "again");
  bankState.wrongIds = [...wrongSet];
  const { score, correctCount } = calcMockExamScore(session, fullList);
  const hist = Array.isArray(bankState.mockHistory) ? bankState.mockHistory : [];
  hist.unshift({
    id: `m_${Date.now().toString(36)}`,
    at: formatShanghaiDateTime(Date.now()),
    score,
    totalScore: session.totalScore,
    passScore: session.passScore,
    correctCount,
    totalCount: fullList.length,
    wrongIds: thisWrongIds
  });
  bankState.mockHistory = hist.slice(0, 30);
  saveBankPracticeState(bank.id, bankState, answeredCnt ? { answered: answeredCnt, correct: correctCnt, mode: "exam" } : null);
  showToast(`交卷完成：得分 ${score}/${session.totalScore} 分（${correctCount}/${fullList.length}）`, score >= session.passScore ? "ok" : "bad");
  notifyMockExamResult({ score, totalScore: session.totalScore, passScore: session.passScore, correctCount, totalCount: fullList.length });
  onDone?.();
};

export const bindPracticeSheetScope = ({ scope, container, bank, bankState, settings, getMode, getList, onJump, onModeChange, onResetProgress, onListCleared, onSettingsChanged, onStrategyChanged }) => {
  if (!scope) return;
  const sheetModal = container.querySelector("#sheet-modal");
  scope.querySelector(".sheet-mode-grid")?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-sheet-mode]");
    if (!btn) return;
    btn.blur();
    if (sheetModal) closeStaticModal(sheetModal);
    onModeChange?.(btn.dataset.sheetMode);
  });
  scope.querySelector(".sheet-grid")?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-jump]");
    if (!btn) return;
    onJump(Number(btn.dataset.jump));
    if (sheetModal) closeStaticModal(sheetModal);
  });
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
      if (rerender) onSettingsChanged(key);
    });
  };
  bindSetting(".js-sw-pfont", "practiceFontScale", (t) => Number(t.value || 1));
  bindSetting(".js-sw-recite", "reciteMode", (t) => t.checked);
  bindSetting(".js-sw-recite-mask", "reciteMask", (t) => t.checked);
  bindSetting(".js-sw-analysis", "showAnalysis", (t) => t.checked);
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
