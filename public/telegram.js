"use strict";

/**
 * SignalDrops — интеграция с Telegram Mini Apps.
 *
 * Отвечает за:
 *  - инициализацию WebApp (expand, тема, safe-area, BackButton, haptics);
 *  - хранение отметок «Забрано» локально и в Telegram CloudStorage;
 *  - открытие внешних ссылок внутри Telegram.
 *
 * Если приложение открыто в обычном браузере, всё продолжает работать
 * через localStorage — Telegram не обязателен.
 */
(function () {
  const tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
  const user = (tg && tg.initDataUnsafe && tg.initDataUnsafe.user) || null;
  const isTelegram = Boolean(tg && (tg.initData || user));

  const PREFIX = "sd_claim:";
  const LOCAL_KEY = "signaldrops:claims:v1";

  const listeners = new Set();

  let claims = {};
  let cloudReady = false;
  let cloudStatus = isTelegram ? "idle" : "local";
  let cloudError = "";
  let uiReady = false;

  /* ------------------------------------------------------------------ */
  /*  Хранилище отметок                                                  */
  /* ------------------------------------------------------------------ */

  function safeParse(raw, fallback) {
    try {
      return JSON.parse(raw);
    } catch {
      return fallback;
    }
  }

  function normalizeItem(value) {
    if (!value) return null;
    if (Array.isArray(value)) {
      return {
        ids: Array.from(new Set(value.map(String).filter(Boolean))),
        at: 1,
      };
    }
    if (typeof value === "object") {
      if (Array.isArray(value.ids)) {
        return {
          ids: Array.from(new Set(value.ids.map(String).filter(Boolean))),
          at: Number(value.at) || 1,
        };
      }
      // старый формат: { rewardId: timestamp }
      const ids = Object.keys(value).filter((key) => value[key]);
      const stamps = Object.values(value)
        .map((stamp) => Number(stamp) || 0)
        .filter((stamp) => stamp > 0);
      return {
        ids,
        at: stamps.length ? Math.max(...stamps) : 1,
      };
    }
    return null;
  }

  function normalizeMap(raw) {
    const out = {};
    if (!raw || typeof raw !== "object") return out;
    for (const [key, value] of Object.entries(raw)) {
      if (!/^(round|campaign):/.test(key)) continue;
      const item = normalizeItem(value);
      if (item) out[key] = item;
    }
    return out;
  }

  function readLocal() {
    try {
      return normalizeMap(safeParse(localStorage.getItem(LOCAL_KEY), {}));
    } catch {
      return {};
    }
  }

  function writeLocal() {
    try {
      localStorage.setItem(LOCAL_KEY, JSON.stringify(claims));
    } catch {
      /* приватный режим или переполнение — работаем без локального кэша */
    }
  }

  function fromServerClaims(serverClaims) {
    const out = {};
    if (!serverClaims || typeof serverClaims !== "object") return out;
    for (const [key, map] of Object.entries(serverClaims)) {
      if (!map || typeof map !== "object") continue;
      const ids = Object.keys(map);
      if (ids.length) out[key] = { ids, at: 1 };
    }
    return out;
  }

  function toBoolMap() {
    const out = {};
    for (const [key, item] of Object.entries(claims)) {
      if (!item || !item.ids.length) continue;
      out[key] = {};
      for (const id of item.ids) out[key][id] = true;
    }
    return out;
  }

  function mergeMaps(local, remote) {
    const out = {};
    for (const key of new Set([...Object.keys(local), ...Object.keys(remote)])) {
      const a = local[key];
      const b = remote[key];
      if (!a) out[key] = b;
      else if (!b) out[key] = a;
      else if (a.at > b.at) out[key] = a;
      else if (b.at > a.at) out[key] = b;
      else
        out[key] = {
          ids: Array.from(new Set([...a.ids, ...b.ids])),
          at: a.at,
        };
    }
    return out;
  }

  function emit() {
    const snapshot = toBoolMap();
    const meta = {
      status: cloudStatus,
      error: cloudError,
      user,
      telegram: isTelegram,
    };
    for (const listener of listeners) {
      try {
        listener(snapshot, meta);
      } catch {
        /* не даём одному подписчику сломать остальные */
      }
    }
  }

  function setCloudStatus(status, error = "") {
    cloudStatus = status;
    cloudError = error || "";
    emit();
  }

  /* ------------------------------------------------------------------ */
  /*  Telegram CloudStorage                                              */
  /* ------------------------------------------------------------------ */

  function callCloud(method, ...args) {
    return new Promise((resolve, reject) => {
      if (!tg || !tg.CloudStorage || typeof tg.CloudStorage[method] !== "function") {
        reject(new Error("Telegram CloudStorage недоступен"));
        return;
      }

      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error("Telegram CloudStorage не ответил"));
      }, 8000);

      try {
        tg.CloudStorage[method](...args, (error, result) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (error) reject(new Error(String(error)));
          else resolve(result);
        });
      } catch (error) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      }
    });
  }

  async function getCloudItems(keys) {
    const out = {};
    for (let index = 0; index < keys.length; index += 100) {
      const chunk = keys.slice(index, index + 100);
      const part = await callCloud("getItems", chunk);
      if (part && typeof part === "object") Object.assign(out, part);
    }
    return out;
  }

  async function uploadClaims(keys) {
    const tasks = keys.map((key) =>
      callCloud("setItem", PREFIX + key, JSON.stringify(claims[key]))
    );
    await Promise.all(tasks);
  }

  async function init(options = {}) {
    claims = readLocal();

    if (options.serverClaims) {
      const seeded = fromServerClaims(options.serverClaims);
      if (Object.keys(seeded).length) {
        claims = mergeMaps(claims, seeded);
        writeLocal();
      }
    }

    emit();

    if (!isTelegram || !tg.CloudStorage) {
      setCloudStatus("local");
      return;
    }

    cloudReady = true;
    setCloudStatus("syncing");

    try {
      const keys = (await callCloud("getKeys")) || [];
      const remoteKeys = keys.filter((key) => key.startsWith(PREFIX));

      let remote = {};
      if (remoteKeys.length) {
        const items = await getCloudItems(remoteKeys);
        for (const [cloudKey, raw] of Object.entries(items || {})) {
          const key = cloudKey.slice(PREFIX.length);
          const item = normalizeItem(safeParse(raw, null));
          if (item) remote[key] = item;
        }
      }

      const merged = mergeMaps(claims, remote);
      claims = merged;
      writeLocal();
      emit();

      const uploads = [];
      for (const [key, item] of Object.entries(claims)) {
        const remoteItem = remote[key];
        if (!remoteItem || item.at > remoteItem.at) uploads.push(key);
      }
      if (uploads.length) await uploadClaims(uploads);

      setCloudStatus("synced");
    } catch (error) {
      setCloudStatus("error", error && error.message ? error.message : String(error));
    }
  }

  function set(key, ids) {
    if (!key) return;
    const clean = Array.from(new Set((ids || []).map(String).filter(Boolean)));
    claims[key] = { ids: clean, at: Date.now() };
    writeLocal();
    emit();

    if (cloudReady) {
      callCloud("setItem", PREFIX + key, JSON.stringify(claims[key])).catch((error) => {
        setCloudStatus("error", error && error.message ? error.message : String(error));
      });
    }
  }

  function ids(key) {
    return claims[key] ? [...claims[key].ids] : [];
  }

  function onChange(listener) {
    if (typeof listener !== "function") return () => {};
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  /* ------------------------------------------------------------------ */
  /*  Интерфейс Telegram                                                 */
  /* ------------------------------------------------------------------ */

  function applyInsets() {
    if (!isTelegram) return;
    const safe = tg.safeAreaInset || {};
    const content = tg.contentSafeAreaInset || {};
    const top = Math.max(Number(safe.top) || 0, Number(content.top) || 0);
    const bottom = Math.max(Number(safe.bottom) || 0, Number(content.bottom) || 0);
    const root = document.documentElement;
    root.style.setProperty("--sd-safe-top", `${top}px`);
    root.style.setProperty("--sd-safe-bottom", `${bottom}px`);
    root.style.setProperty(
      "--sd-viewport-height",
      `${tg.viewportStableHeight || window.innerHeight || 0}px`
    );
  }

  function haptic(type = "light") {
    if (!isTelegram || !tg.HapticFeedback) return;
    try {
      if (type === "success" || type === "warning" || type === "error") {
        if (tg.HapticFeedback.notificationOccurred) {
          tg.HapticFeedback.notificationOccurred(type);
        }
      } else if (tg.HapticFeedback.impactOccurred) {
        tg.HapticFeedback.impactOccurred(type);
      }
    } catch {
      /* ignore */
    }
  }

  function openLink(url) {
    if (!url) return;
    try {
      if (!isTelegram) {
        window.open(url, "_blank", "noopener");
        return;
      }
      if (/^https:\/\/t\.me\//i.test(url) && tg.openTelegramLink) {
        tg.openTelegramLink(url);
      } else if (tg.openLink) {
        tg.openLink(url);
      } else {
        window.open(url, "_blank", "noopener");
      }
    } catch {
      window.open(url, "_blank", "noopener");
    }
  }

  function setBackButton(visible) {
    if (!isTelegram || !tg.BackButton) return;
    try {
      if (visible) tg.BackButton.show();
      else tg.BackButton.hide();
    } catch {
      /* ignore */
    }
  }

  function onDocumentClick(event) {
    if (!isTelegram) return;
    const link = event.target.closest("a[href]");
    if (!link) return;
    const href = link.getAttribute("href") || "";
    if (!/^https?:\/\//i.test(href)) return;
    event.preventDefault();
    openLink(href);
  }

  function initUI() {
    if (uiReady) return;
    uiReady = true;

    if (isTelegram) {
      document.body.classList.add("is-mini");
      try {
        tg.ready();
        tg.expand();
        if (tg.setHeaderColor) tg.setHeaderColor("#0b0618");
        if (tg.setBackgroundColor) tg.setBackgroundColor("#0b0618");
        if (tg.setBottomBarColor) tg.setBottomBarColor("#0b0618");
      } catch {
        /* ignore */
      }

      applyInsets();
      try {
        if (tg.onEvent) {
          tg.onEvent("viewportChanged", applyInsets);
          tg.onEvent("safeAreaChanged", applyInsets);
          tg.onEvent("contentSafeAreaChanged", applyInsets);
        }
        if (tg.BackButton) {
          tg.BackButton.onClick(() => {
            if (window.SignalDropsUI && typeof window.SignalDropsUI.back === "function") {
              window.SignalDropsUI.back();
            }
          });
        }
      } catch {
        /* ignore */
      }

      document.addEventListener("click", onDocumentClick, true);
    }
  }

  initUI();

  window.SignalDropsTG = {
    isTelegram,
    user,
    init,
    initUI,
    set,
    ids,
    toBoolMap,
    onChange,
    haptic,
    openLink,
    setBackButton,
    get status() {
      return cloudStatus;
    },
    get error() {
      return cloudError;
    },
  };
})();
