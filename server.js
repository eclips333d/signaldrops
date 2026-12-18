"use strict";

/**
 * SignalDrops — сервер приложения.
 * Следит за Twitch-дропсами Rust, хранит историю, отдаёт API и интерфейс.
 * В публичном режиме работает как бесплатный Telegram Mini App / сайт.
 */

const http = require("node:http");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { execFile } = require("node:child_process");

const APP_ROOT = __dirname;
const PUBLIC_DIR = path.join(APP_ROOT, "public");

const IS_WINDOWS = process.platform === "win32";
const PUBLIC_MODE =
  process.env.SIGNALDROPS_PUBLIC === "1" ||
  process.env.PUBLIC_MODE === "1" ||
  !IS_WINDOWS;

const DATA_DIR = process.env.SIGNALDROPS_DATA_DIR
  ? path.resolve(process.env.SIGNALDROPS_DATA_DIR)
  : path.join(APP_ROOT, "data");
const STATE_PATH = path.join(DATA_DIR, "state.json");
const LOG_PATH = path.join(DATA_DIR, "server.log");
const LAUNCHER_VBS = path.join(APP_ROOT, "SignalDrops.vbs");
const HIDDEN_VBS = path.join(APP_ROOT, "start-hidden.vbs");

const PORT = Number(process.env.PORT || process.env.RDR_PORT || 8787);
const HOST = process.env.HOST || (PUBLIC_MODE ? "0.0.0.0" : "127.0.0.1");
const APP_ID = "SignalDrops";
const APP_VERSION = "2.4.1";
const BOT_USERNAME = String(process.env.TELEGRAM_BOT_USERNAME || "")
  .replace(/^@/, "")
  .trim();
const TELEGRAM_BOT_TOKEN = String(process.env.TELEGRAM_BOT_TOKEN || "").trim();
const TELEGRAM_WEBHOOK_SECRET = String(process.env.TELEGRAM_WEBHOOK_SECRET || "").trim();

const GAME_KEY = "rust";
const ROUNDS_URL = "https://dropsdb.com/internal/rust/rounds.json?platform=twitch";
const CAMPAIGNS_URL =
  "https://dropsdb.com/internal/twitch/games/rust/campaigns.json?current=true";
const roundDetailUrl = (n) =>
  `https://dropsdb.com/internal/rust/rounds/twitch/${encodeURIComponent(n)}.json`;
const FALLBACK_CAMPAIGNS_URL =
  "https://raw.githubusercontent.com/SunkwiBOT/twitch-drops-api/main/drops.json";

const RUN_KEY_PATH = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const RUN_KEY_NAME = "SignalDrops";

/* ------------------------------------------------------------------ */
/*  Состояние                                                          */
/* ------------------------------------------------------------------ */

function defaultState() {
  return {
    version: 1,
    settings: {
      pollMinutes: 5,
    },
    claimed: {},
    seen: { rounds: {}, campaigns: {}, rewards: {} },
    cache: { rounds: [], campaigns: [], details: {} },
    meta: {
      firstRunDone: false,
      lastCheck: 0,
      lastSuccess: 0,
      lastError: null,
      sourceGeneratedAt: 0,
      nextCheck: 0,
    },
  };
}

let state = defaultState();
let saveTimer = null;
let saveChain = Promise.resolve();

function mergeState(raw) {
  const base = defaultState();
  if (!raw || typeof raw !== "object") return base;
  const rawSettings = raw.settings && typeof raw.settings === "object" ? raw.settings : {};
  const pollMinutes = Number(rawSettings.pollMinutes);
  const merged = {
    ...base,
    ...raw,
    settings: {
      pollMinutes: Number.isFinite(pollMinutes)
        ? Math.min(60, Math.max(1, Math.round(pollMinutes)))
        : base.settings.pollMinutes,
    },
    seen: {
      rounds: { ...((raw.seen && raw.seen.rounds) || {}) },
      campaigns: { ...((raw.seen && raw.seen.campaigns) || {}) },
      rewards: { ...((raw.seen && raw.seen.rewards) || {}) },
    },
    cache: {
      rounds: Array.isArray(raw.cache && raw.cache.rounds) ? raw.cache.rounds : [],
      campaigns: Array.isArray(raw.cache && raw.cache.campaigns)
        ? raw.cache.campaigns
        : [],
      details: { ...((raw.cache && raw.cache.details) || {}) },
    },
    claimed: { ...(raw.claimed || {}) },
    meta: { ...base.meta, ...(raw.meta || {}) },
  };
  delete merged.notices;
  return merged;
}

async function loadState() {
  try {
    const raw = JSON.parse(await fsp.readFile(STATE_PATH, "utf8"));
    state = mergeState(raw);
  } catch (err) {
    if (err.code !== "ENOENT") log("Не удалось прочитать state.json: " + err.message);
    state = defaultState();
  }
}

function saveState() {
  if (saveTimer) return saveChain;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const snapshot = JSON.stringify(state, null, 2);
    saveChain = saveChain
      .then(async () => {
        await fsp.mkdir(DATA_DIR, { recursive: true });
        const tmp = STATE_PATH + ".tmp";
        await fsp.writeFile(tmp, snapshot, "utf8");
        await fsp.rename(tmp, STATE_PATH);
      })
      .catch((err) => log("Не удалось сохранить state.json: " + err.message));
  }, 120);
  return saveChain;
}

/* ------------------------------------------------------------------ */
/*  Логи                                                               */
/* ------------------------------------------------------------------ */

function log(message) {
  const line = `[${new Date().toISOString()}] ${message}`;
  console.log(line);
  try {
    if (fs.existsSync(LOG_PATH) && fs.statSync(LOG_PATH).size > 512 * 1024) {
      fs.writeFileSync(LOG_PATH, "");
    }
    fs.appendFileSync(LOG_PATH, line + "\r\n", "utf8");
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------------------ */
/*  Утилиты                                                            */
/* ------------------------------------------------------------------ */

function execFileP(file, args, options = {}) {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout: 20000, ...options }, (error, stdout, stderr) => {
      resolve({ ok: !error, error, stdout: String(stdout || ""), stderr: String(stderr || "") });
    });
  });
}

async function fetchJson(url, timeout = 20000) {
  const response = await fetch(url, {
    headers: {
      Accept: "application/json",
      "User-Agent": "SignalDrops/2.3 (+telegram mini app)",
    },
    signal: AbortSignal.timeout(timeout),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} для ${url}`);
  return await response.json();
}

async function fetchJsonRetry(url, attempts = 2) {
  let lastError;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fetchJson(url);
    } catch (err) {
      lastError = err;
      if (i < attempts - 1) await sleep(1200);
    }
  }
  throw lastError;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function toMs(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value > 1e12 ? value : value * 1000;
  }
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function normalizeStatus(status) {
  const s = String(status || "").toLowerCase();
  if (["live", "active", "ongoing", "started"].includes(s)) return "live";
  if (["upcoming", "scheduled", "soon", "announced"].includes(s)) return "upcoming";
  if (["ended", "finished", "expired", "completed"].includes(s)) return "ended";
  return s || "unknown";
}

function formatMinutes(minutes) {
  const value = Math.max(0, Math.round(Number(minutes) || 0));
  if (value < 60) return `${value} мин`;
  const hours = Math.floor(value / 60);
  const rest = value % 60;
  return rest ? `${hours} ч ${rest} мин` : `${hours} ч`;
}

function pluralRu(n, one, few, many) {
  const abs = Math.abs(n) % 100;
  const last = abs % 10;
  if (abs > 10 && abs < 20) return many;
  if (last > 1 && last < 5) return few;
  if (last === 1) return one;
  return many;
}

function cleanText(value) {
  if (value === null || value === undefined) return "";
  return String(value).replace(/\s+/g, " ").trim();
}

/* ------------------------------------------------------------------ */
/*  FunPay: цены на Twitch-дропы Rust                                  */
/* ------------------------------------------------------------------ */

const FUNPAY_SECTION_ID = "1747"; // Twitch Drops Rust
const FUNPAY_SECTION_URL = `https://funpay.com/lots/${FUNPAY_SECTION_ID}/`;
const FUNPAY_CACHE_PATH = path.join(DATA_DIR, "funpay-cache.json");
const FUNPAY_TTL = 10 * 60 * 1000;
const FUNPAY_COOLDOWN = 60 * 1000;
const FUNPAY_MAX_ITEMS = 60;
const FUNPAY_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.8",
};

let funpayIndex = { at: 0, offers: [] };
let funpayLoading = null;
let funpayCooldownUntil = 0;

function decodeHtmlEntities(text) {
  return String(text || "")
    .replace(/&#x([0-9a-f]+);/gi, (raw, hex) => {
      try {
        return String.fromCodePoint(parseInt(hex, 16));
      } catch {
        return raw;
      }
    })
    .replace(/&#(\d+);/g, (raw, dec) => {
      try {
        return String.fromCodePoint(Number(dec));
      } catch {
        return raw;
      }
    })
    .replace(/&nbsp;/gi, " ")
    .replace(/&quot;/gi, '"')
    .replace(/&#039;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

function normalizeFunpayText(value) {
  return (
    " " +
    String(value || "")
      .toLowerCase()
      .replace(/ё/g, "е")
      .replace(/[^a-z0-9а-я]+/g, " ")
      .replace(/\s+/g, " ")
      .trim() +
    " "
  );
}

function parseFunpayOffers(html) {
  const offers = [];
  const seen = new Set();
  const cardRe =
    /<a href="https:\/\/funpay\.com\/lots\/offer\?id=(\d+)"[^>]*class="tc-item[^"]*"[^>]*>([\s\S]*?)<\/a>/g;
  let match;
  while ((match = cardRe.exec(html))) {
    const id = match[1];
    if (seen.has(id)) continue;
    const body = match[2];
    const titleMatch = body.match(/class="tc-desc-text">([\s\S]*?)<\/div>/);
    if (!titleMatch) continue;
    const title = cleanText(
      decodeHtmlEntities(titleMatch[1].replace(/<[^>]*>/g, " "))
    );
    if (!title) continue;

    let price = 0;
    const visible = body.match(
      /class="tc-price"[^>]*data-s="([\d.]+)"[^>]*>\s*<div>([^<]*)</
    );
    if (visible) {
      const shown = Number(
        String(visible[2]).replace(/[\s\u00a0]/g, "").replace(",", ".")
      );
      price = Number.isFinite(shown)
        ? Math.round(shown * 100) / 100
        : Math.round(Number(visible[1]) * 100) / 100;
    } else {
      const raw = body.match(/class="tc-price"[^>]*data-s="([\d.]+)"/);
      if (raw) price = Math.round(Number(raw[1]) * 100) / 100;
    }
    if (!Number.isFinite(price) || price <= 0) continue;

    seen.add(id);
    offers.push({ id, title, price, norm: normalizeFunpayText(title) });
  }
  return offers;
}

async function loadFunpayCache() {
  try {
    const raw = JSON.parse(await fsp.readFile(FUNPAY_CACHE_PATH, "utf8"));
    const at = Number(raw && raw.at) || 0;
    const offers = Array.isArray(raw && raw.offers)
      ? raw.offers
          .map((row) => {
            if (!Array.isArray(row)) return null;
            const [id, title, price] = row;
            if (!id || !title || !Number.isFinite(Number(price))) return null;
            return {
              id: String(id),
              title: String(title),
              price: Number(price),
              norm: normalizeFunpayText(title),
            };
          })
          .filter(Boolean)
      : [];
    if (at && offers.length) funpayIndex = { at, offers };
  } catch (err) {
    if (err.code !== "ENOENT") log("FunPay: не удалось прочитать кэш: " + shortError(err));
  }
}

async function saveFunpayCache() {
  try {
    await fsp.mkdir(DATA_DIR, { recursive: true });
    const payload = {
      at: funpayIndex.at,
      offers: funpayIndex.offers.map((offer) => [offer.id, offer.title, offer.price]),
    };
    await fsp.writeFile(FUNPAY_CACHE_PATH, JSON.stringify(payload), "utf8");
  } catch (err) {
    log("FunPay: не удалось сохранить кэш: " + shortError(err));
  }
}

async function refreshFunpayIndex({ force = false } = {}) {
  if (funpayLoading) return funpayLoading;
  const now = Date.now();
  if (!force && funpayIndex.offers.length && now - funpayIndex.at < FUNPAY_TTL) {
    return funpayIndex;
  }
  if (now < funpayCooldownUntil) return funpayIndex;

  funpayLoading = (async () => {
    try {
      const response = await fetch(FUNPAY_SECTION_URL, {
        headers: FUNPAY_HEADERS,
        signal: AbortSignal.timeout(25000),
      });
      if (!response.ok) {
        const error = new Error(`HTTP ${response.status}`);
        error.status = response.status;
        throw error;
      }
      const html = await response.text();
      const offers = parseFunpayOffers(html);
      if (offers.length < 50) throw new Error("неожиданный формат страницы");
      funpayIndex = { at: Date.now(), offers };
      funpayCooldownUntil = 0;
      log(`FunPay: обновлено предложений — ${offers.length}`);
      void saveFunpayCache();
    } catch (err) {
      log("FunPay: не удалось обновить цены: " + shortError(err));
      funpayCooldownUntil =
        Date.now() + (err && err.status === 429 ? 2 * 60 * 1000 : FUNPAY_COOLDOWN);
    } finally {
      funpayLoading = null;
    }
    return funpayIndex;
  })();
  return funpayLoading;
}

function funpayMatchItem(item) {
  if (!funpayIndex.offers.length) return null;
  const steam = cleanText(item && item.steamName);
  const name = cleanText(item && item.name);
  const terms = [];
  if (steam) terms.push(steam);
  if (name && name.toLowerCase() !== steam.toLowerCase()) terms.push(name);

  let best = null;
  for (const term of terms) {
    const tokens = normalizeFunpayText(term)
      .trim()
      .split(" ")
      .filter((token) => token.length >= 2);
    if (!tokens.length) continue;
    for (const offer of funpayIndex.offers) {
      if (!tokens.every((token) => offer.norm.includes(` ${token} `))) continue;
      if (
        !best ||
        offer.price < best.price ||
        (offer.price === best.price && String(offer.id) < String(best.id))
      ) {
        best = offer;
      }
    }
  }
  if (!best) return null;
  return {
    found: true,
    price: best.price,
    url: `https://funpay.com/lots/offer?id=${best.id}`,
    title: best.title,
  };
}

function funpayMatchRound(number) {
  const target = Number(number);
  if (!Number.isFinite(target) || target <= 0 || !funpayIndex.offers.length) return null;
  const needle = String(Math.round(target));
  const isRoundWord = (word) => /^(round|раунд)/.test(word);
  let best = null;
  for (const offer of funpayIndex.offers) {
    const tokens = offer.norm.trim().split(" ");
    let fits = false;
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i] !== needle) continue;
      const prev = tokens[i - 1] || "";
      const next = tokens[i + 1] || "";
      const next2 = tokens[i + 2] || "";
      const prev2 = tokens[i - 2] || "";
      if (
        isRoundWord(prev) ||
        isRoundWord(next) ||
        (next === "й" && isRoundWord(next2)) ||
        (prev === "й" && isRoundWord(prev2))
      ) {
        fits = true;
        break;
      }
    }
    if (!fits) continue;
    if (
      !best ||
      offer.price < best.price ||
      (offer.price === best.price && String(offer.id) < String(best.id))
    ) {
      best = offer;
    }
  }
  if (!best) return null;
  return {
    found: true,
    price: best.price,
    url: `https://funpay.com/lots/offer?id=${best.id}`,
    title: best.title,
  };
}

/* ------------------------------------------------------------------ */
/*  Нормализация данных источников                                     */
/* ------------------------------------------------------------------ */

function normalizeRound(raw) {
  const number = Number(raw.round_number ?? raw.roundNumber ?? 0);
  return {
    platform: String(raw.platform || "twitch"),
    number,
    name: cleanText(raw.name) || `Раунд ${number}`,
    subtitle: cleanText(raw.subtitle) || "",
    status: normalizeStatus(raw.status),
    startsAt: toMs(raw.starts_at),
    endsAt: toMs(raw.ends_at),
    image: raw.image_url || raw.main_image_url || "",
    skinsCount: Number(raw.skins_count ?? raw.skinsCount ?? 0) || 0,
    sourceUrl: raw.source_url || "https://twitch.facepunch.com/",
    generatedAt: toMs(raw.generated_at),
  };
}

function normalizeCampaign(raw) {
  const rewards = Array.isArray(raw.rewards)
    ? raw.rewards.map((reward) => ({
        id: String(reward.drop_id ?? reward.id ?? reward.name ?? ""),
        name: cleanText(reward.name) || "Награда",
        watchMinutes: Number(reward.required_minutes ?? 0) || 0,
        image: reward.image_url || "",
        startsAt: toMs(reward.starts_at),
        endsAt: toMs(reward.ends_at),
        steamItemId: reward.facepunch_item_id || null,
      }))
    : [];
  return {
    id: String(raw.id || ""),
    name: cleanText(raw.name) || "Twitch Drops",
    description: cleanText(raw.description),
    owner: cleanText(raw.owner),
    status: normalizeStatus(raw.status || raw.twitch_status),
    twitchStatus: cleanText(raw.twitch_status),
    startsAt: toMs(raw.starts_at),
    endsAt: toMs(raw.ends_at),
    image: raw.image_url || "",
    detailsUrl: raw.details_url || "https://www.twitch.tv/drops/campaigns",
    firstSeenAt: toMs(raw.first_seen_at),
    rewards,
    generatedAt: toMs(raw.generated_at),
  };
}

function normalizeRoundDetail(raw) {
  const rewards = Array.isArray(raw.rewards)
    ? raw.rewards.map((reward) => ({
        id: String(reward.id ?? reward.external_id ?? ""),
        externalId: reward.external_id ?? null,
        name: cleanText(reward.name) || "Награда",
        steamName: cleanText(reward.steam_name) || "",
        kind: cleanText(reward.kind) || "general",
        watchMinutes: Number(reward.watch_minutes ?? 0) || 0,
        image: reward.image_url || "",
        video: reward.video_url || "",
        claimedCount: Number(reward.claimed_count ?? 0) || 0,
        streamers: Array.isArray(reward.streamers)
          ? reward.streamers.map((s) => ({
              name: cleanText(s.name),
              url: s.channel_url || "",
              avatar: s.avatar_url || "",
            }))
          : [],
      }))
    : [];
  return {
    number: Number(raw.round_number ?? 0),
    name: cleanText(raw.name) || "",
    subtitle: cleanText(raw.subtitle) || "",
    status: normalizeStatus(raw.status),
    image: raw.main_image_url || "",
    startsAt: toMs(raw.starts_at),
    endsAt: toMs(raw.ends_at),
    sourceUrl: raw.source_url || "https://twitch.facepunch.com/",
    participants: Number(raw.participants ?? 0) || 0,
    rewards,
  };
}

/* ------------------------------------------------------------------ */
/*  Обновление данных                                                  */
/* ------------------------------------------------------------------ */

let refreshing = null;
let refreshTimer = null;

function roundKey(round) {
  return `round:${round.platform}:${round.number}`;
}

function campaignKey(campaign) {
  return `campaign:${campaign.id}`;
}

// Настоящая Twitch-кампания Rust: у награды есть Facepunch item id или время просмотра.
// Отсекает чужие/неигровые кампании вроде награды «Rustmas 2026» без предмета.
function campaignIsRealDrop(campaign) {
  return (campaign.rewards || []).some(
    (reward) => Number(reward.steamItemId) > 0 || Number(reward.watchMinutes) > 0
  );
}

// Кампания-дубль раунда: те же награды (по Facepunch item id) или почти те же даты и число наград.
function campaignDuplicatesRound(campaign, rounds) {
  const rewardIds = new Set(
    (campaign.rewards || [])
      .map((reward) => Number(reward.steamItemId))
      .filter((id) => Number.isFinite(id) && id > 0)
      .map(String)
  );
  if (rewardIds.size) {
    for (const round of rounds || []) {
      const cached = state.cache.details[roundKey(round)];
      const items = (cached && cached.data && cached.data.rewards) || [];
      const ids = items.map((reward) => String(reward.externalId ?? "")).filter(Boolean);
      if (!ids.length) continue;
      const overlap = ids.filter((id) => rewardIds.has(id)).length;
      if (overlap >= 1 && overlap >= Math.min(ids.length, rewardIds.size)) return true;
    }
  }
  return (rounds || []).some((round) => {
    if (!round.startsAt || !round.endsAt || !campaign.startsAt || !campaign.endsAt) return false;
    const nearStart = Math.abs(round.startsAt - campaign.startsAt) < 2 * 60 * 60 * 1000;
    const nearEnd = Math.abs(round.endsAt - campaign.endsAt) < 2 * 60 * 60 * 1000;
    const skins = Number(round.skinsCount) || 0;
    return nearStart && nearEnd && skins > 0 && skins === (campaign.rewards || []).length;
  });
}

function activeCampaigns(rounds) {
  return (state.cache.campaigns || [])
    .filter(campaignIsRealDrop)
    .filter((campaign) => !campaignDuplicatesRound(campaign, rounds));
}

async function doRefresh({ silent = false } = {}) {
  const startedAt = Date.now();
  state.meta.lastCheck = startedAt;
  const errors = [];

  const [roundsResult, campaignsResult] = await Promise.allSettled([
    fetchJsonRetry(ROUNDS_URL),
    fetchJsonRetry(CAMPAIGNS_URL),
  ]);

  let roundsPayload = null;
  if (roundsResult.status === "fulfilled") {
    roundsPayload = roundsResult.value;
  } else {
    errors.push("лента раундов: " + shortError(roundsResult.reason));
  }

  let campaignsPayload = null;
  if (campaignsResult.status === "fulfilled") {
    campaignsPayload = campaignsResult.value;
  } else {
    errors.push("кампании Twitch: " + shortError(campaignsResult.reason));
    try {
      campaignsPayload = await fallbackCampaigns();
    } catch (err) {
      errors.push("резервный источник: " + shortError(err));
    }
  }

  const now = Date.now();

  /* --- раунды --- */
  let rounds = state.cache.rounds;
  if (roundsPayload && Array.isArray(roundsPayload.rounds)) {
    rounds = roundsPayload.rounds.map(normalizeRound).filter((r) => r.number > 0);
    state.cache.rounds = rounds;
    state.meta.sourceGeneratedAt = toMs(roundsPayload.generated_at) || state.meta.sourceGeneratedAt;

    for (const round of rounds) {
      const key = roundKey(round);
      const known = state.seen.rounds[key];
      if (!known) {
        state.seen.rounds[key] = { firstSeen: now, status: round.status };
      } else {
        known.status = round.status;
      }
    }
  }

  /* --- кампании --- */
  if (campaignsPayload && Array.isArray(campaignsPayload.campaigns)) {
    const campaigns = campaignsPayload.campaigns
      .map(normalizeCampaign)
      .filter((c) => c.id && (c.status === "live" || c.status === "upcoming"))
      .filter(campaignIsRealDrop)
      .filter((c) => !campaignDuplicatesRound(c, rounds));
    state.cache.campaigns = campaigns;
    state.meta.sourceGeneratedAt =
      toMs(campaignsPayload.generated_at) || state.meta.sourceGeneratedAt;

    for (const campaign of campaigns) {
      const key = campaignKey(campaign);
      const known = state.seen.campaigns[key];
      if (!known) {
        state.seen.campaigns[key] = { firstSeen: now, status: campaign.status };
      } else {
        known.status = campaign.status;
      }
    }
  }

  /* --- детали активных раундов --- */
  const liveRounds = rounds.filter((r) => r.status === "live");
  for (const round of liveRounds.slice(0, 3)) {
    try {
      await getRoundDetails(round, { force: true });
    } catch (err) {
      log("Детали активного раунда недоступны: " + shortError(err));
    }
  }

  const gotAnyData = Boolean(roundsPayload || campaignsPayload);
  if (gotAnyData) state.meta.firstRunDone = true;
  if (gotAnyData) state.meta.lastSuccess = now;
  state.meta.lastError = errors.length ? errors.join("; ") : null;
  await saveState();

  log(
    `Обновлено за ${Date.now() - startedAt} мс: раундов ${state.cache.rounds.length}, ` +
      `кампаний ${state.cache.campaigns.length}` +
      (errors.length ? ` (ошибки: ${errors.join("; ")})` : "")
  );

  return { errors };
}

function shortError(err) {
  const message = err && err.message ? err.message : String(err);
  return message.split("\n")[0].slice(0, 160);
}

async function fallbackCampaigns() {
  const json = await fetchJson(FALLBACK_CAMPAIGNS_URL, 25000);
  const games = Array.isArray(json.games) ? json.games : [];
  const rust = games.find(
    (game) => String(game.gameId) === "263490" || /^rust$/i.test(game.gameDisplayName || "")
  );
  if (!rust) return { campaigns: [], generated_at: json.refreshedAt };
  return {
    generated_at: json.refreshedAt,
    campaigns: (rust.rewards || []).map((campaign) => ({
      id: campaign.id,
      name: campaign.name,
      description: campaign.description,
      owner: campaign.owner && campaign.owner.name,
      status: String(campaign.status || "").toLowerCase(),
      twitch_status: campaign.status,
      image_url: campaign.imageURL,
      details_url: campaign.detailsURL || "https://www.twitch.tv/drops/campaigns",
      starts_at: campaign.startAt,
      ends_at: campaign.endAt,
      first_seen_at: campaign.firstSeenAt,
      rewards: (campaign.timeBasedDrops || []).map((drop) => {
        const benefit = (drop.benefitEdges && drop.benefitEdges[0] && drop.benefitEdges[0].benefit) || {};
        return {
          drop_id: drop.id,
          name: benefit.name || drop.name,
          required_minutes: drop.requiredMinutesWatched || 0,
          image_url: benefit.imageAssetURL,
          starts_at: drop.startAt,
          ends_at: drop.endAt,
        };
      }),
    })),
  };
}

async function refresh(options = {}) {
  if (refreshing) return refreshing;
  refreshing = doRefresh(options)
    .catch((err) => {
      state.meta.lastError = shortError(err);
      log("Ошибка обновления: " + shortError(err));
      return { errors: [shortError(err)] };
    })
    .finally(() => {
      refreshing = null;
      scheduleRefresh();
    });
  return refreshing;
}

function pollIntervalMs() {
  const minutes = Math.min(60, Math.max(1, Number(state.settings.pollMinutes) || 5));
  return minutes * 60 * 1000;
}

function scheduleRefresh(delay) {
  clearTimeout(refreshTimer);
  const wait = delay ?? pollIntervalMs();
  state.meta.nextCheck = Date.now() + wait;
  refreshTimer = setTimeout(() => {
    refresh({ silent: false });
  }, wait);
  if (refreshTimer.unref) refreshTimer.unref();
}

/* ------------------------------------------------------------------ */
/*  Детали раунда                                                      */
/* ------------------------------------------------------------------ */

async function getRoundDetails(round, { force = false } = {}) {
  const key = roundKey(round);
  const cached = state.cache.details[key];
  const ttl = round.status === "live" ? 8 * 60 * 1000 : 30 * 24 * 3600 * 1000;
  if (!force && cached && cached.data && Date.now() - cached.fetchedAt < ttl) {
    return cached.data;
  }
  const raw = await fetchJson(roundDetailUrl(round.number));
  const data = normalizeRoundDetail(raw);
  if (!data.name) data.name = round.name;
  if (!data.image) data.image = round.image;
  state.cache.details[key] = { fetchedAt: Date.now(), data };
  await saveState();
  return data;
}

function claimedMap(key) {
  return state.claimed[key] && typeof state.claimed[key] === "object" ? state.claimed[key] : {};
}

function setClaimed(key, itemId, value) {
  if (!key || !itemId) return;
  if (value) {
    if (!state.claimed[key]) state.claimed[key] = {};
    state.claimed[key][itemId] = Date.now();
  } else if (state.claimed[key]) {
    delete state.claimed[key][itemId];
    if (Object.keys(state.claimed[key]).length === 0) delete state.claimed[key];
  }
  saveState();
}

/* ------------------------------------------------------------------ */
/*  Автозапуск и протокол                                              */
/* ------------------------------------------------------------------ */

let autostartCache = { at: 0, value: false };

async function isAutostartEnabled() {
  if (PUBLIC_MODE || !IS_WINDOWS) return false;
  if (Date.now() - autostartCache.at < 15000) return autostartCache.value;
  const result = await execFileP("reg.exe", [
    "query",
    RUN_KEY_PATH,
    "/v",
    RUN_KEY_NAME,
  ]);
  const value = result.ok && result.stdout.includes(RUN_KEY_NAME);
  autostartCache = { at: Date.now(), value };
  return value;
}

async function setAutostart(enabled) {
  if (PUBLIC_MODE || !IS_WINDOWS) {
    throw new Error("Автозапуск доступен только в Windows-приложении");
  }
  if (enabled) {
    const command = `wscript.exe "${HIDDEN_VBS}"`;
    const result = await execFileP("reg.exe", [
      "add",
      RUN_KEY_PATH,
      "/v",
      RUN_KEY_NAME,
      "/t",
      "REG_SZ",
      "/d",
      command,
      "/f",
    ]);
    if (!result.ok) throw new Error(result.stderr || "Не удалось включить автозапуск");
  } else {
    await execFileP("reg.exe", ["delete", RUN_KEY_PATH, "/v", RUN_KEY_NAME, "/f"]);
  }
  autostartCache = { at: 0, value: false };
  return await isAutostartEnabled();
}

async function registerProtocol() {
  if (PUBLIC_MODE || !IS_WINDOWS) return;
  const command = `wscript.exe "${LAUNCHER_VBS}" "%1"`;
  await execFileP("reg.exe", [
    "add",
    "HKCU\\Software\\Classes\\signaldrops",
    "/ve",
    "/d",
    "URL:SignalDrops",
    "/f",
  ]);
  await execFileP("reg.exe", [
    "add",
    "HKCU\\Software\\Classes\\signaldrops",
    "/v",
    "URL Protocol",
    "/d",
    "",
    "/f",
  ]);
  const result = await execFileP("reg.exe", [
    "add",
    "HKCU\\Software\\Classes\\signaldrops\\shell\\open\\command",
    "/ve",
    "/d",
    command,
    "/f",
  ]);
  if (result.ok) log("Протокол signaldrops:// зарегистрирован");

  // чистим следы старого названия
  await execFileP("reg.exe", ["delete", "HKCU\\Software\\Classes\\rustdrops", "/f"]);
  await execFileP("reg.exe", ["delete", RUN_KEY_PATH, "/v", "RustDropsRadar", "/f"]);
}

/* ------------------------------------------------------------------ */
/*  Telegram-бот: ответ на /start и другие команды                     */
/* ------------------------------------------------------------------ */

function telegramWebappUrl() {
  const raw =
    process.env.TELEGRAM_WEBAPP_URL ||
    process.env.PUBLIC_URL ||
    process.env.RENDER_EXTERNAL_URL ||
    "";
  return String(raw).trim().replace(/\/+$/, "");
}

async function registerTelegramWebhook() {
  if (!TELEGRAM_BOT_TOKEN) return;
  const base = telegramWebappUrl();
  if (!base) {
    log("Telegram: не задан публичный URL (RENDER_EXTERNAL_URL / TELEGRAM_WEBAPP_URL)");
    return;
  }
  const webhookUrl = base + "/api/telegram/webhook";
  const payload = {
    url: webhookUrl,
    allowed_updates: ["message", "edited_message"],
  };
  if (TELEGRAM_WEBHOOK_SECRET) payload.secret_token = TELEGRAM_WEBHOOK_SECRET;
  try {
    const response = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/setWebhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10000),
    });
    const data = await response.json().catch(() => null);
    if (response.ok && data && data.ok) {
      log("Telegram: вебхук установлен — " + webhookUrl);
    } else {
      const description = (data && data.description) || `HTTP ${response.status}`;
      log("Telegram: setWebhook не удался: " + description);
    }
  } catch (err) {
    log("Telegram: ошибка setWebhook: " + shortError(err));
  }
}

async function telegramSendMessage(chatId, text, extra = {}) {
  const response = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text, ...extra }),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    log("Telegram sendMessage: HTTP " + response.status + " " + detail.slice(0, 160));
  }
}

async function handleTelegramUpdate(update) {
  if (!TELEGRAM_BOT_TOKEN) return;
  const message = update && (update.message || update.edited_message);
  if (!message || !message.chat || typeof message.text !== "string") return;
  const command = message.text
    .trim()
    .split(/\s+/)[0]
    .split("@")[0]
    .toLowerCase();
  if (!["/start", "/drops", "/help", "/menu"].includes(command)) return;

  const url = telegramWebappUrl();
  const lines = [
    "SignalDrops — бесплатные Twitch-дропсы Rust: лента раундов, отметки «Забрано» и цены FunPay.",
  ];
  if (command === "/help") {
    lines.push("Поддержка: @eclipsee666");
  }
  const extra = {};
  if (url) {
    lines.push("", "Открыть приложение: " + url, "Или нажми кнопку ниже 👇");
    const isPrivate = message.chat.type === "private";
    extra.reply_markup = {
      inline_keyboard: [
        [
          isPrivate
            ? { text: "Открыть SignalDrops", web_app: { url } }
            : { text: "Открыть SignalDrops", url },
        ],
      ],
    };
  }
  try {
    await telegramSendMessage(message.chat.id, lines.join("\n"), extra);
  } catch (err) {
    log("Ошибка ответа боту: " + shortError(err));
  }
}

/* ------------------------------------------------------------------ */
/*  HTTP-сервер                                                        */
/* ------------------------------------------------------------------ */

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
};

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

function readBody(req, limit = 200 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error("Слишком большой запрос"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("Некорректный JSON"));
      }
    });
    req.on("error", reject);
  });
}

function countClaimed(key) {
  return Object.keys(claimedMap(key)).length;
}

async function publicState() {
  const autostart = await isAutostartEnabled();
  const details = state.cache.details;
  const rounds = state.cache.rounds.map((round) => {
    const key = roundKey(round);
    const detail = details[key] && details[key].data;
    const claimedCount = PUBLIC_MODE ? 0 : countClaimed(key);
    const seen = state.seen.rounds[key];
    return {
      ...round,
      key,
      firstSeenAt: (seen && seen.firstSeen) || 0,
      claimedCount,
      totalRewards: (detail && detail.rewards.length) || round.skinsCount || 0,
      detailFetched: Boolean(detail),
    };
  });
  const campaigns = activeCampaigns(state.cache.rounds).map((campaign) => {
    const key = campaignKey(campaign);
    const claimed = PUBLIC_MODE ? {} : claimedMap(key);
    return {
      ...campaign,
      key,
      claimedCount: Object.keys(claimed).length,
      rewards: campaign.rewards.map((reward) => ({
        ...reward,
        claimed: Boolean(claimed[reward.id]),
      })),
    };
  });

  const claimedTotal = PUBLIC_MODE
    ? 0
    : Object.values(state.claimed).reduce(
        (sum, map) => sum + Object.keys(map || {}).length,
        0
      );

  return {
    app: {
      version: APP_VERSION,
      port: PORT,
      public: PUBLIC_MODE,
      telegram: { botUsername: BOT_USERNAME },
    },
    settings: { ...state.settings, autostart, public: PUBLIC_MODE },
    meta: { ...state.meta },
    rounds,
    campaigns,
    claimed: PUBLIC_MODE ? {} : state.claimed,
    stats: {
      liveRounds: rounds.filter((round) => round.status === "live").length,
      liveCampaigns: campaigns.filter((campaign) => campaign.status === "live").length,
      upcoming:
        rounds.filter((round) => round.status === "upcoming").length +
        campaigns.filter((campaign) => campaign.status === "upcoming").length,
      totalRounds: rounds.length,
      claimedTotal,
    },
  };
}

const routes = {
  "GET /api/health": async (req, res) => {
    sendJson(res, 200, {
      ok: true,
      app: "SignalDrops",
      version: APP_VERSION,
      public: PUBLIC_MODE,
      platform: process.platform,
      pid: process.pid,
      uptime: Math.round(process.uptime()),
    });
  },

  "GET /api/state": async (req, res) => {
    sendJson(res, 200, await publicState());
  },

  "POST /api/check": async (req, res) => {
    await refresh({ silent: false });
    sendJson(res, 200, await publicState());
  },

  "POST /api/claim": async (req, res) => {
    if (PUBLIC_MODE) {
      return sendJson(res, 403, {
        error: "В публичной версии отметки хранятся в Telegram CloudStorage",
      });
    }
    const body = await readBody(req);
    const key = String(body.key || "");
    const itemId = String(body.itemId || "");
    if (!/^(round|campaign):[A-Za-z0-9:_-]{1,120}$/.test(key) || !itemId) {
      return sendJson(res, 400, { error: "Некорректные параметры" });
    }
    setClaimed(key, itemId, Boolean(body.claimed));
    sendJson(res, 200, { key, claimed: claimedMap(key) });
  },

  "POST /api/claim-many": async (req, res) => {
    if (PUBLIC_MODE) {
      return sendJson(res, 403, {
        error: "В публичной версии отметки хранятся в Telegram CloudStorage",
      });
    }
    const body = await readBody(req);
    const key = String(body.key || "");
    const ids = Array.isArray(body.itemIds) ? body.itemIds.map(String).slice(0, 500) : [];
    if (!/^(round|campaign):[A-Za-z0-9:_-]{1,120}$/.test(key)) {
      return sendJson(res, 400, { error: "Некорректные параметры" });
    }
    for (const id of ids) setClaimed(key, id, Boolean(body.claimed));
    sendJson(res, 200, { key, claimed: claimedMap(key) });
  },

  "POST /api/settings": async (req, res) => {
    if (PUBLIC_MODE) {
      return sendJson(res, 403, {
        error: "В публичной версии настройки хранятся в браузере",
      });
    }
    const body = await readBody(req);
    if (body.pollMinutes !== undefined) {
      const minutes = Number(body.pollMinutes);
      if (Number.isFinite(minutes)) {
        state.settings.pollMinutes = Math.min(60, Math.max(1, Math.round(minutes)));
        scheduleRefresh();
      }
    }
    await saveState();
    sendJson(res, 200, await publicState());
  },

  "POST /api/autostart": async (req, res) => {
    if (PUBLIC_MODE) {
      return sendJson(res, 403, {
        error: "Автозапуск доступен только в Windows-приложении",
      });
    }
    const body = await readBody(req);
    try {
      const enabled = await setAutostart(Boolean(body.enabled));
      sendJson(res, 200, { enabled });
    } catch (err) {
      sendJson(res, 500, { error: shortError(err) });
    }
  },

  "POST /api/telegram/webhook": async (req, res) => {
    if (TELEGRAM_WEBHOOK_SECRET) {
      const got = req.headers["x-telegram-bot-api-secret-token"];
      if (got !== TELEGRAM_WEBHOOK_SECRET) {
        return sendJson(res, 401, { ok: false });
      }
    }
    const update = await readBody(req, 256 * 1024);
    sendJson(res, 200, { ok: true });
    void handleTelegramUpdate(update);
  },

  "POST /api/funpay/prices": async (req, res) => {
    const body = await readBody(req);
    const rawItems = Array.isArray(body.items) ? body.items.slice(0, FUNPAY_MAX_ITEMS) : [];
    const roundNumber = Number(body.roundNumber) || 0;
    const index = await refreshFunpayIndex();
    if (!index.offers.length) {
      return sendJson(res, 200, {
        ok: false,
        updatedAt: index.at || 0,
        sectionUrl: FUNPAY_SECTION_URL,
        items: [],
        round: null,
      });
    }
    const items = rawItems.map((item) => {
      const result = funpayMatchItem({
        name: String((item && item.name) || "").slice(0, 160),
        steamName: String((item && item.steamName) || "").slice(0, 160),
      });
      return result || { found: false, url: FUNPAY_SECTION_URL };
    });
    const round = roundNumber > 0 ? funpayMatchRound(roundNumber) : null;
    sendJson(res, 200, {
      ok: true,
      updatedAt: index.at,
      stale: Date.now() - index.at > FUNPAY_TTL,
      sectionUrl: FUNPAY_SECTION_URL,
      items,
      round: round || { found: false, url: FUNPAY_SECTION_URL },
    });
  },

};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || HOST}`);
  const pathname = decodeURIComponent(url.pathname);

  try {
    if (pathname.startsWith("/api/round/") && req.method === "GET") {
      const parts = pathname.split("/").filter(Boolean); // api round twitch 55
      const platform = parts[2];
      const number = Number(parts[3]);
      const round = state.cache.rounds.find(
        (item) => item.platform === platform && item.number === number
      );
      if (!round) return sendJson(res, 404, { error: "Раунд не найден" });
      const key = roundKey(round);
      try {
        const detail = await getRoundDetails(round, {
          force: !PUBLIC_MODE && url.searchParams.has("force"),
        });
        const claimed = PUBLIC_MODE ? {} : claimedMap(key);
        return sendJson(res, 200, {
          round: { ...round, key, status: detail.status || round.status },
          detail,
          claimed,
        });
      } catch (err) {
        if (state.cache.details[key]) {
          return sendJson(res, 200, {
            round: { ...round, key },
            detail: state.cache.details[key].data,
            claimed: PUBLIC_MODE ? {} : claimedMap(key),
            stale: true,
          });
        }
        return sendJson(res, 502, { error: shortError(err) });
      }
    }

    const handler = routes[`${req.method} ${pathname}`];
    if (handler) return await handler(req, res);

    if (pathname.startsWith("/api/")) {
      return sendJson(res, 404, { error: "Не найдено" });
    }

    // статика
    let relative = pathname === "/" ? "/index.html" : pathname;
    const filePath = path.join(PUBLIC_DIR, path.normalize(relative).replace(/^([/\\])+/, ""));
    if (!filePath.startsWith(PUBLIC_DIR)) {
      return sendJson(res, 403, { error: "Запрещено" });
    }
    try {
      const stat = await fsp.stat(filePath);
      if (!stat.isFile()) throw new Error("not file");
      const ext = path.extname(filePath).toLowerCase();
      const data = await fsp.readFile(filePath);
      res.writeHead(200, {
        "Content-Type": MIME[ext] || "application/octet-stream",
        "Cache-Control": [".html", ".js", ".css", ".webmanifest"].includes(ext)
          ? "no-cache"
          : "public, max-age=3600",
        "Content-Length": data.length,
      });
      res.end(data);
    } catch {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Не найдено");
    }
  } catch (err) {
    log("HTTP-ошибка: " + shortError(err));
    if (!res.headersSent) sendJson(res, 500, { error: shortError(err) });
    else res.end();
  }
});

server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    log(`Порт ${PORT} уже занят — похоже, приложение уже запущено`);
    process.exit(0);
  }
  log("Ошибка сервера: " + shortError(err));
});

/* ------------------------------------------------------------------ */
/*  Старт                                                              */
/* ------------------------------------------------------------------ */

async function main() {
  await fsp.mkdir(DATA_DIR, { recursive: true });
  await loadState();
  await loadFunpayCache();

  server.listen(PORT, HOST, async () => {
    log(
      `SignalDrops ${APP_VERSION} — http://${HOST}:${PORT}` +
        (PUBLIC_MODE ? " (публичный режим)" : " (Windows)")
    );
    void registerProtocol();
    void refreshFunpayIndex();
    void registerTelegramWebhook();
    if (!state.meta.lastSuccess) {
      await refresh({ silent: false });
    } else {
      void refresh({ silent: false });
      scheduleRefresh();
    }
  });
}

process.on("SIGINT", () => {
  log("Остановка");
  process.exit(0);
});
process.on("SIGTERM", () => process.exit(0));
process.on("unhandledRejection", (err) => log("unhandledRejection: " + shortError(err)));

main();
