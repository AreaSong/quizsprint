const OFFSET_MS = 8 * 60 * 60 * 1000;

const asDate = (input) => (input instanceof Date ? input : new Date(input));

/** 与 lib/core/shanghai-time.mjs 同一套固定东八区换算。空值保持空白。 */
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

export const shanghaiNowIso = () => formatShanghaiIso(new Date());

export const shanghaiToday = () => formatShanghaiDate(new Date());

/** 返回当前东八区（北京时间）拆分字段，避免任何模块直接调用浏览器本地 getHours/getDate */
export const shanghaiNowParts = (input = new Date()) => {
  const iso = formatShanghaiIso(input);
  const date = iso.slice(0, 10);
  const time = iso.slice(11, 19);
  return {
    iso,
    date,
    time,
    hm: iso.slice(11, 16),
    dateTime: `${date} ${time}`,
    hour: Number(iso.slice(11, 13) || 0),
    minute: Number(iso.slice(14, 16) || 0)
  };
};

/** 东八区日历日 YYYY-MM-DD 对应的星期几（0=周日..6=周六），不受浏览器本地时区影响 */
export const shanghaiDayOfWeek = (ymd) => {
  const text = String(ymd || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return 0;
  return new Date(`${text}T12:00:00Z`).getUTCDay();
};

export const shanghaiWallToIso = (val) => {
  const text = String(val || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(text)) return "";
  return `${text.length === 16 ? `${text}:00` : text}+08:00`;
};

export const isoToShanghaiWall = (iso) => formatShanghaiIso(iso).slice(0, 16);
