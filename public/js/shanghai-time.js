const OFFSET_MS = 8 * 60 * 60 * 1000;

const asDate = (input) => (input instanceof Date ? input : new Date(input));

/** 与 lib/shanghai-time.mjs 同一套固定东八区换算。空值保持空白。 */
export const formatShanghaiIso = (input) => {
  if (input == null || input === "") return "";
  const date = asDate(input);
  if (Number.isNaN(date.getTime())) return "";
  const shifted = new Date(date.getTime() + OFFSET_MS).toISOString();
  return `${shifted.slice(0, -1)}+08:00`;
};

export const formatShanghaiDate = (input) => formatShanghaiIso(input).slice(0, 10);

export const formatShanghaiDateTime = (input) => {
  const iso = formatShanghaiIso(input);
  return iso ? `${iso.slice(0, 10)} ${iso.slice(11, 19)}` : "";
};

export const shanghaiToday = () => formatShanghaiDate(new Date());

export const shanghaiWallToIso = (val) => {
  const text = String(val || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(text)) return "";
  return `${text.length === 16 ? `${text}:00` : text}+08:00`;
};

export const isoToShanghaiWall = (iso) => formatShanghaiIso(iso).slice(0, 16);
