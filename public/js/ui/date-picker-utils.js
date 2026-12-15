/**
 * 全站单源头东八区日期/时间纯算法工具（Date Picker Pure Utils）。
 *
 * 定位与职责：
 * - 承接 `date-picker.js` 的无 DOM 副作用纯函数：日期时间解析、标准格式化、
 *   东八区 wall-clock `min`/`max` 边界钳制、友好展示与 42 格周一首列月历计算；
 * - 由 `date-picker.js` 原样 re-export，确保既有导入路径与单测 100% 向后兼容。
 *
 * 使用示例：
 * ```js
 * import { parseDateValue, clampDateTimeToBounds, buildCalendarCells } from "./date-picker-utils.js";
 * ```
 */
import { shanghaiDayOfWeek } from "../core/shanghai-time.js";

/**
 * 将非负整数补零为两位字符串。
 *
 * @param {number|string} n - 原始数值
 * @returns {string} 两位数字串（如 `"08"`）
 */
export const pad2 = (n) => String(Math.max(0, Math.floor(Number(n) || 0))).padStart(2, "0");

/**
 * 计算指定公历年月的当月天数（基于 UTC 零偏移避免宿主本地时区干扰）。
 *
 * @param {number} year - 四位年份
 * @param {number} month - 月份（1~12）
 * @returns {number} 当月天数（28~31）
 */
export const daysInMonth = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/**
 * 将输入解析为整数并钳制到 `[min, max]` 闭区间内。
 *
 * @param {unknown} val - 原始输入
 * @param {number} min - 下界
 * @param {number} max - 上界
 * @param {number} [fallback=min] - 非法输入时的回退值
 * @returns {number} 钳制后的整数
 */
export const clampInt = (val, min, max, fallback = min) => {
  const n = Number.parseInt(String(val ?? ""), 10);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
};

/**
 * 解析标准 `date` (`YYYY-MM-DD`) 或 `datetime-local` (`YYYY-MM-DDTHH:mm`) 值。
 *
 * @param {string} raw - 原始日期时间字符串
 * @param {boolean} [isDateTime=false] - 是否解析时分
 * @returns {{ year: number, month: number, day: number, hour: number, minute: number } | null}
 */
export const parseDateValue = (raw, isDateTime = false) => {
  const text = String(raw || "").trim();
  const m = text.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  const hour = isDateTime ? clampInt(m[4], 0, 23, 0) : 0;
  const minute = isDateTime ? clampInt(m[5], 0, 59, 0) : 0;
  return { year, month, day, hour, minute };
};

/**
 * 将拆分后的日期时间对象格式化为标准原生控件值字符串。
 *
 * @param {{ year: number, month: number, day: number, hour?: number, minute?: number } | null} parts
 * @param {boolean} [isDateTime=false]
 * @returns {string}
 */
export const formatDateValue = (parts, isDateTime = false) => {
  if (!parts) return "";
  const ymd = `${String(parts.year).padStart(4, "0")}-${pad2(parts.month)}-${pad2(parts.day)}`;
  return isDateTime ? `${ymd}T${pad2(parts.hour)}:${pad2(parts.minute)}` : ymd;
};

const resolveBoundString = (raw, isDateOnly, fallbackTime) => {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (isDateOnly) return s.slice(0, 10);
  if (s.length >= 16) return s.slice(0, 16);
  return s.length === 10 ? `${s}T${fallbackTime}` : "";
};

/**
 * 将标准 `date` / `datetime-local` 字符串约束在 `min` / `max` 边界内（纯东八区 wall-clock 字符串比较）。
 *
 * @param {string} value - 待钳制值
 * @param {string} [minRaw] - 下限属性
 * @param {string} [maxRaw] - 上限属性
 * @returns {string}
 */
export const clampDateTimeToBounds = (value, minRaw, maxRaw) => {
  const v = String(value || "").trim();
  if (!v) return "";
  const isDateOnly = v.length === 10;
  const minB = resolveBoundString(minRaw, isDateOnly, "00:00");
  if (minB && v < minB) return minB;
  const maxB = resolveBoundString(maxRaw, isDateOnly, "23:59");
  if (maxB && v > maxB) return maxB;
  return v;
};

/**
 * 生成触发按钮上展示的友好日期时间文案（将 `T` 替换为空格）。
 *
 * @param {string} raw - 标准日期时间值
 * @param {boolean} [isDateTime=false] - 是否展示时分
 * @returns {string}
 */
export const formatDateDisplay = (raw, isDateTime = false) => {
  const p = parseDateValue(raw, isDateTime);
  if (!p) return "";
  const ymd = `${String(p.year).padStart(4, "0")}-${pad2(p.month)}-${pad2(p.day)}`;
  return isDateTime ? `${ymd} ${pad2(p.hour)}:${pad2(p.minute)}` : ymd;
};

/**
 * 判断东八区当前时刻是否超出控件的 `min`/`max` 允许范围（用于禁用“今天/此刻”按钮）。
 *
 * @param {{ min?: string, max?: string } | null} inp - 含 `min`/`max` 属性的控件或对象
 * @param {{ date: string, hm: string }} now - `shanghaiNowParts()` 返回的东八区此刻
 * @param {boolean} isDt - 是否为 `datetime-local`
 * @returns {boolean}
 */
export const isMomentOutOfRange = (inp, now, isDt) => {
  const minRaw = String(inp?.min || "").trim();
  const maxRaw = String(inp?.max || "").trim();
  const cur = isDt ? `${now.date}T${now.hm}` : now.date;
  if (minRaw) {
    const cmp = isDt && minRaw.length >= 16 ? minRaw.slice(0, 16) : minRaw.slice(0, 10);
    if (cur.slice(0, cmp.length) < cmp) return true;
  }
  if (maxRaw) {
    const cmp = isDt && maxRaw.length >= 16 ? maxRaw.slice(0, 16) : maxRaw.slice(0, 10);
    if (cur.slice(0, cmp.length) > cmp) return true;
  }
  return false;
};

/**
 * 构建周一为首列的 42 格月历网格（纯东八区日期，零本地时区偏移）。
 *
 * @param {number} year - 四位年份
 * @param {number} month - 月份（1~12）
 * @returns {Array<{ year: number, month: number, day: number, out: boolean, ymd: string }>}
 */
export const buildCalendarCells = (year, month) => {
  const firstYmd = `${String(year).padStart(4, "0")}-${pad2(month)}-01`;
  const lead = (shanghaiDayOfWeek(firstYmd) + 6) % 7;
  const prevY = month === 1 ? year - 1 : year;
  const prevM = month === 1 ? 12 : month - 1;
  const nextY = month === 12 ? year + 1 : year;
  const nextM = month === 12 ? 1 : month + 1;
  const prevTotal = daysInMonth(prevY, prevM);
  const curTotal = daysInMonth(year, month);
  const cells = [];
  for (let i = lead - 1; i >= 0; i--) {
    const d = prevTotal - i;
    cells.push({ year: prevY, month: prevM, day: d, out: true, ymd: `${String(prevY).padStart(4, "0")}-${pad2(prevM)}-${pad2(d)}` });
  }
  for (let d = 1; d <= curTotal; d++) {
    cells.push({ year, month, day: d, out: false, ymd: `${String(year).padStart(4, "0")}-${pad2(month)}-${pad2(d)}` });
  }
  for (let d = 1; cells.length < 42; d++) {
    cells.push({ year: nextY, month: nextM, day: d, out: true, ymd: `${String(nextY).padStart(4, "0")}-${pad2(nextM)}-${pad2(d)}` });
  }
  return cells;
};
