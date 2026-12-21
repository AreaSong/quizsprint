import fs from "node:fs";
import path from "node:path";

const getMarkdownBody = (source) => {
  let fence = "";
  return source.split(/\r?\n/).map((line) => {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (!fence && marker) { fence = marker[1]; return ""; }
    if (!fence) return line;
    if (marker?.[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = "";
    return "";
  });
};

const getHeadingAnchors = (lines) => {
  const anchors = new Set();
  for (const [index, line] of lines.entries()) {
    for (const [, id] of line.matchAll(/<(?:a|[a-z][a-z0-9]*)\b[^>]*\s(?:id|name)=["']([^"']+)["']/gi)) anchors.add(id);
    const atx = line.match(/^ {0,3}#{1,6}\s+(.+?)(?:\s+#+)?\s*$/);
    const setext = index > 0 && /^ {0,3}(?:=+|-+)\s*$/.test(line) ? lines[index - 1] : "";
    const title = atx?.[1] || setext;
    if (!title) continue;
    const slug = title.replace(/!?\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/<[^>]*>/g, "")
      .replace(/(?<![\p{L}\p{N}])_{1,3}([^_]+)_{1,3}(?![\p{L}\p{N}])/gu, "$1")
      .replace(/&amp;/g, "&").trim().toLowerCase().replace(/[^\p{L}\p{N}\p{M}_ -]/gu, "").replace(/ /g, "-");
    if (!slug) continue;
    let unique = slug;
    for (let copy = 1; anchors.has(unique); copy += 1) unique = `${slug}-${copy}`;
    anchors.add(unique);
  }
  return anchors;
};

const getLinkTargets = (line) => {
  const inline = [...line.matchAll(/\[[^\]]+\]\(\s*(?:<([^>]+)>|([^\s)]+))/g)].map((m) => m[1] || m[2]);
  const reference = line.match(/^ {0,3}\[[^\]]+\]:\s*(?:<([^>]+)>|(\S+))/);
  if (reference) inline.push(reference[1] || reference[2]);
  return inline;
};

const SPA_ROUTES = new Set([
  "home", "banks", "practice", "exams", "search", "learning", "stats", "ranking",
  "account", "about", "docs", "legal", "todo", "messages", "manage", "import", "users", "security", "system"
]);

const loadManualSlugs = (root) => {
  const manifestPath = path.join(root, "docs", "manual", "manifest.json");
  if (!fs.existsSync(manifestPath)) return new Set();
  try {
    const raw = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    return new Set((raw.sections || []).flatMap((s) => (s.pages || []).map((p) => String(p.slug || ""))));
  } catch {
    return new Set();
  }
};

export const checkMarkdownLinks = (root, files) => {
  const manualDir = path.join(root, "docs", "manual") + path.sep;
  const manualSlugs = loadManualSlugs(root);
  const documents = new Map(files.map((file) => [file, getMarkdownBody(fs.readFileSync(file, "utf8"))]));
  const anchors = new Map([...documents].map(([file, lines]) => [file, getHeadingAnchors(lines)]));
  const issues = [];
  for (const [file, lines] of documents) {
    const isManualDoc = file.startsWith(manualDir);
    for (const [index, line] of lines.entries()) {
      for (const url of getLinkTargets(line)) {
        if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(url)) continue;
        try {
          const [name, fragment] = url.split("#", 2).map(decodeURIComponent);
          if (isManualDoc && !name && fragment) {
            const docM = fragment.match(/^docs\?doc=([a-z0-9][a-z0-9/_-]{0,120})$/);
            if (docM) {
              if (manualSlugs.has(docM[1])) continue;
            } else if (SPA_ROUTES.has(fragment.split("?")[0])) {
              continue;
            }
          }
          const link = name?.split("?")[0];
          const target = !link ? file : link.startsWith("/") ? path.join(root, link) : path.resolve(path.dirname(file), link);
          if (fs.existsSync(target) && (!fragment || !anchors.has(target) || anchors.get(target).has(fragment))) continue;
        } catch { /* 百分号格式错误的链接也应阻断交付 */ }
        issues.push(`[BROKEN_DOC_LINK] ${path.relative(root, file)}:${index + 1} -> ${url}`);
      }
    }
  }
  return issues;
};
