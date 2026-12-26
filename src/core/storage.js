import { DEFAULT_CONFIG, STORAGE_KEYS } from './constants.js';

function deepMerge(defaults, saved) {
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return structuredClone(defaults);
  const out = {};
  for (const key of Object.keys(defaults)) {
    const defVal = defaults[key];
    const savVal = saved[key];
    if (defVal && typeof defVal === 'object' && !Array.isArray(defVal)) {
      out[key] = deepMerge(defVal, savVal);
    } else if (savVal !== undefined && typeof savVal === typeof defVal) {
      out[key] = savVal;
    } else {
      out[key] = defVal;
    }
  }
  return out;
}

export function createStorage(win = globalThis.window) {
  const ls = win?.localStorage;

  const getRaw = (key) => {
    try {
      return ls ? ls.getItem(key) : null;
    } catch {
      return null;
    }
  };

  const setRaw = (key, value) => {
    try {
      if (ls) ls.setItem(key, String(value));
    } catch {
      // ignore quota / sandbox errors
    }
  };

  const getJson = (key, fallback) => {
    const raw = getRaw(key);
    if (!raw) return fallback;
    try {
      return JSON.parse(raw);
    } catch {
      return fallback;
    }
  };

  const setJson = (key, value) => {
    try {
      setRaw(key, JSON.stringify(value));
    } catch {
      // ignore serialization errors
    }
  };

  const loadConfig = () => {
    const saved = getJson(STORAGE_KEYS.CONFIG, null);
    return deepMerge(DEFAULT_CONFIG, saved);
  };

  const saveConfig = (cfg) => {
    setJson(STORAGE_KEYS.CONFIG, cfg);
    try {
      if (globalThis.chrome?.storage?.local) {
        globalThis.chrome.storage.local.set({ [STORAGE_KEYS.CONFIG]: cfg });
      }
    } catch {
      // ignore outside extension context
    }
  };

  return {
    getRaw,
    setRaw,
    getJson,
    setJson,
    loadConfig,
    saveConfig,
  };
}
