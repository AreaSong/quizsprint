import { iconSvg } from "../../ui/icons.js";

const HUB_ITEMS = [
  { id: "stats", label: "学习统计", icon: "chart", attr: 'data-route="stats"' },
  { id: "wrong", label: "错题本", icon: "alert", attr: 'data-learning-tab="wrong"' },
  { id: "favorite", label: "收藏夹", icon: "star", attr: 'data-learning-tab="favorite"' },
  { id: "notes", label: "我的笔记", icon: "note", attr: 'data-learning-tab="notes"' },
  { id: "ranking", label: "排行榜", icon: "trophy", attr: 'data-route="ranking"' }
];

/**
 * 学习中心统一顶部频道条（桌面与移动端统一在「学习中心」内一键直达 5 个子页面）
 */
export const renderLearningHubBarHtml = (activeKey = "stats") => `
  <nav class="learning-hub-bar" aria-label="学习中心子导航">
    ${HUB_ITEMS.map((item) => `
      <button type="button" class="learning-hub-pill ${activeKey === item.id ? "is-active" : ""}" ${item.attr}>
        ${iconSvg(item.icon, 14)}
        <span>${item.label}</span>
      </button>
    `).join("")}
  </nav>
`;
