import { escapeHtml } from "../api.js";

const RAW_MARK = Symbol("qs.rawHtml");

/** 显式标记受信任 HTML 片段，跳过自动转义 */
export const raw = (htmlText) => ({ [RAW_MARK]: true, value: String(htmlText ?? "") });

const serializeValue = (val) => {
  if (val === null || val === undefined || val === false) return "";
  if (Array.isArray(val)) return val.map(serializeValue).join("");
  if (typeof val === "object" && val[RAW_MARK]) return val.value;
  return escapeHtml(String(val));
};

/**
 * 自动 XSS 转义模板标签：默认转义所有动态插值，显式使用 raw(...) 才允许拼接子 HTML。
 */
export const html = (strings, ...values) => {
  let out = strings[0] || "";
  for (let i = 0; i < values.length; i += 1) {
    out += serializeValue(values[i]) + (strings[i + 1] || "");
  }
  return out;
};
