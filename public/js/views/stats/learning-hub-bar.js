import { apiRequest, getCloudUser } from "../../api.js";
import { buildHashForRoute } from "../../core/router-helper.js";

const TOP_GROUPS = [
  [
    { id: "overview", label: "总览", attr: 'data-stats-tab="overview"', extraClass: "stats-tab-btn" },
    { id: "banks", label: "掌握分析", attr: 'data-stats-tab="banks"', extraClass: "stats-tab-btn" },
    { id: "exams", label: "考试走势", attr: 'data-stats-tab="exams"', extraClass: "stats-tab-btn" }
  ],
  [
    { id: "review", label: "今日待复习", attr: 'data-learning-tab="review"', countKey: "review" },
    { id: "wrong", label: "错题本", attr: 'data-learning-tab="wrong"', countKey: "wrong" },
    { id: "favorite", label: "收藏夹", attr: 'data-learning-tab="favorite"', countKey: "favorite" },
    { id: "notes", label: "我的笔记", attr: 'data-learning-tab="notes"', countKey: "notes" }
  ],
  [
    { id: "ranking", label: "排行榜", attr: 'data-route="ranking"' }
  ]
];

let cachedCounts = { userId: "", ts: 0, counts: null };

export const setLearningCountsCache = (userId, counts) => {
  if (!userId || !counts) return;
  cachedCounts = {
    userId: String(userId),
    ts: Date.now(),
    counts: {
      review: Number(counts.review || 0),
      wrong: Number(counts.wrong || 0),
      favorite: Number(counts.favorite || 0),
      notes: Number(counts.notes || 0)
    }
  };
};

export const getLearningCountsCache = (userId) => {
  if (!userId || cachedCounts.userId !== String(userId)) return null;
  return cachedCounts.counts;
};

/** 渲染「学习中心」统一单行下划线主导航条（3｜3｜1 结构：个人学情 / 我的题单 / 全班榜单） */
export const renderLearningHubBarHtml = (activeKey = "overview", counts = null) => {
  const normalizedKey = activeKey === "types" ? "banks" : activeKey;
  const user = getCloudUser();
  const effectiveCounts = counts || getLearningCountsCache(user?.id);
  const groupsHtml = TOP_GROUPS.map((group) =>
    group.map((item) => {
      const cnt = item.countKey && effectiveCounts && typeof effectiveCounts[item.countKey] === "number"
        ? effectiveCounts[item.countKey]
        : null;
      const isAct = normalizedKey === item.id;
      return `
        <button type="button" class="learn-top-tab ${item.extraClass || ""} ${isAct ? "is-active active" : ""}" ${item.attr} ${isAct ? 'aria-current="page"' : ""}>
          <span>${item.label}</span>
          ${item.countKey ? `<span class="learn-top-cnt" data-rail-cnt="${item.countKey}">${cnt !== null && cnt > 0 ? cnt : ""}</span>` : ""}
        </button>
      `;
    }).join("")
  ).join('<span class="learn-top-sep" aria-hidden="true"></span>');

  return `<nav class="learn-top-tabs" aria-label="学习中心导航">${groupsHtml}</nav>`;
};

/** 构建学习中心统一顶栏（左侧 8 项单行下划线主导航 + 右侧当前页操作区） */
export const renderLearningTopHeadHtml = ({ activeKey = "overview", counts = null, rightHtml = "", navSlotId = "learn-hub-slot" } = {}) => `
  <div id="${navSlotId}" class="learn-top-nav-slot">${renderLearningHubBarHtml(activeKey, counts)}</div>
  ${rightHtml ? `<div class="learn-top-right">${rightHtml}</div>` : ""}
`;

/** 同步当前子页签到 URL Hash（不触发 hashchange 重载，刷新或分享链接可精准留在当前子页） */
export const syncLearningUrlTab = (route, tab) => {
  try {
    const nextHash = buildHashForRoute(route, tab ? { tab } : {});
    if (location.hash !== nextHash) history.replaceState(null, "", nextHash);
  } catch { /* 忽略不支持 history.replaceState 的受限环境 */ }
};

/** 静默预热并同步「错题本 / 收藏夹 / 我的笔记」计数（仅 >0 时轻显示数字，全站 8 项保持一致不跳动） */
export const hydrateLearningRailCounts = async (container, signal) => {
  const user = getCloudUser();
  if (!user) return;
  if (cachedCounts.userId === String(user.id) && cachedCounts.counts && Date.now() - cachedCounts.ts < 30000) return;
  try {
    const res = await apiRequest("/api/user/learning-items", { silent: true });
    if (signal?.aborted || !res?.counts) return;
    setLearningCountsCache(user.id, res.counts);
    ["review", "wrong", "favorite", "notes"].forEach((k) => {
      const el = container.querySelector(`[data-rail-cnt="${k}"]`);
      const v = Number(res.counts[k] || 0);
      if (el) el.textContent = v > 0 ? String(v) : "";
    });
  } catch { /* 静默忽略计数预热失败 */ }
};
