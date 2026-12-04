/**
 * 全站统一本地存储与会话存储安全封装（防隐私模式/配额超限抛错，集中收口读写）。
 */
export const storageGet = (key, fallback = "") => {
  try {
    const val = localStorage.getItem(key);
    return val === null ? fallback : val;
  } catch {
    return fallback;
  }
};

export const storageSet = (key, value) => {
  try {
    localStorage.setItem(key, String(value ?? ""));
    return true;
  } catch {
    return false;
  }
};

export const storageRemove = (key) => {
  try {
    localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
};

export const storageGetJson = (key, fallback = null) => {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
};

export const storageSetJson = (key, value) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
};

export const sessionGet = (key, fallback = "") => {
  try {
    const val = sessionStorage.getItem(key);
    return val === null ? fallback : val;
  } catch {
    return fallback;
  }
};

export const sessionSet = (key, value) => {
  try {
    sessionStorage.setItem(key, String(value ?? ""));
    return true;
  } catch {
    return false;
  }
};

export const sessionRemove = (key) => {
  try {
    sessionStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
};

export const sessionRemovePrefix = (prefix) => {
  if (!prefix) return;
  try {
    for (let index = sessionStorage.length - 1; index >= 0; index -= 1) {
      const key = sessionStorage.key(index);
      if (key?.startsWith(prefix)) sessionStorage.removeItem(key);
    }
  } catch { /* 隐私模式可能禁用会话存储 */ }
};
