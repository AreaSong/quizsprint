const hashId = (raw) => {
  let hash = 5381;
  const text = String(raw);
  for (let i = 0; i < text.length; i += 1) hash = Math.imul(hash, 33) ^ text.charCodeAt(i);
  return `pj_${(hash >>> 0).toString(36)}`;
};

const plainText = (value) => String(value || "").replace(/\*\*/g, "").replace(/`/g, "").trim();

const readProjectLine = (line, version, group) => {
  if (!line.startsWith("- ")) return null;
  const body = line.slice(2).trim();
  const timeMatch = body.match(/^(?:\*\*)?\[(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?)\]\s*/);
  if (!timeMatch) return null;
  const stamp = timeMatch[1].replace("T", " ");
  const createdAt = stamp.length === 16 ? `${stamp}:00` : stamp;
  const clean = plainText(body.slice(timeMatch[0].length));
  const split = clean.match(/^(.+?)\s*[：:]\s*([\s\S]*)$/);
  const title = (split ? split[1] : clean).slice(0, 80);
  if (!title) return null;
  return {
    id: hashId(`${version}|${createdAt}|${title}`),
    kind: "project",
    category: String(group || "项目").slice(0, 12) || "项目",
    title,
    detail: (split ? split[2] : "").slice(0, 240),
    createdAt,
    date: createdAt.slice(0, 10)
  };
};

/** 抽出带精确时间的项目更新。没有时间戳的历史条目仍只在完整日志里。 */
export const listProjectUpdates = (rawText) => {
  let version = "";
  let group = "项目";
  const items = [];
  for (const line of String(rawText || "").split(/\r?\n/)) {
    if (line.startsWith("## ")) {
      version = line.slice(3).trim();
      group = "项目";
    } else if (line.startsWith("### ")) {
      group = line.slice(4).trim() || "项目";
    } else {
      const item = readProjectLine(line, version, group);
      if (item) items.push(item);
    }
  }
  return items;
};

const sortKey = (item) => {
  const raw = String(item?.createdAt || item?.date || "");
  const match = raw.match(/(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)/);
  if (!match) return raw;
  return `${match[1]} ${match[2].length === 5 ? `${match[2]}:00` : match[2]}`;
};

/** 合并项目更新与题库动态，去掉当前用户已读的条目，按时间倒序。 */
export const mergeUnreadUpdates = (contentUpdates, changelog, seenIds) => {
  const seen = new Set((seenIds || []).map((id) => String(id)));
  const content = (Array.isArray(contentUpdates) ? contentUpdates : [])
    .filter((item) => item?.id)
    .map((item) => ({ ...item, kind: item.kind || "content" }));
  return [...listProjectUpdates(changelog), ...content]
    .filter((item) => item.id && !seen.has(String(item.id)))
    .sort((a, b) => sortKey(b).localeCompare(sortKey(a)));
};
