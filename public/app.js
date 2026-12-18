"use strict";

/* ------------------------------------------------------------------ */
/*  Хелперы                                                            */
/* ------------------------------------------------------------------ */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const MONTHS_SHORT = [
  "янв",
  "фев",
  "мар",
  "апр",
  "мая",
  "июн",
  "июл",
  "авг",
  "сен",
  "окт",
  "ноя",
  "дек",
];

const MONTHS_GEN = [
  "января",
  "февраля",
  "марта",
  "апреля",
  "мая",
  "июня",
  "июля",
  "августа",
  "сентября",
  "октября",
  "ноября",
  "декабря",
];

const S = {
  data: null,
  tab: "all",
  query: "",
  limit: 12,
  details: new Map(),
  openKey: null,
  modalKind: null,
  loadingDetails: false,
  ready: false,
  online: true,
  booted: false,
  public: false,
  claimsReady: false,
  cloudStatus: "local",
  funpay: { key: null, status: "idle", items: {}, at: 0 },
};

const TG = window.SignalDropsTG || null;
const FUNPAY_SECTION_URL = "https://funpay.com/lots/1747/";
const FUNPAY_TTL = 10 * 60 * 1000;
const LS_PREFS = "signaldrops:prefs:v1";
const DEFAULT_PREFS = { haptics: true };
let prefs = loadPrefs();

if (TG && TG.isTelegram) {
  S.public = true;
  document.body.classList.add("is-mini", "is-public");
}

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function icon(name, cls = "") {
  return `<svg${cls ? ` class="${cls}"` : ""} aria-hidden="true"><use href="#i-${name}"/></svg>`;
}

function plural(n, forms) {
  const abs = Math.abs(n) % 100;
  const last = abs % 10;
  if (abs > 10 && abs < 20) return forms[2];
  if (last > 1 && last < 5) return forms[1];
  if (last === 1) return forms[0];
  return forms[2];
}

function pluralize(n, one, few, many) {
  return `${n} ${plural(n, [one, few, many])}`;
}

function formatMinutes(minutes) {
  const value = Number(minutes) || 0;
  if (value <= 0) return "мгновенно";
  if (value < 60) return `${value} мин`;
  const hours = Math.floor(value / 60);
  const rest = value % 60;
  return rest ? `${hours} ч ${rest} мин` : `${hours} ч`;
}

function dateParts(ts) {
  const date = new Date(ts);
  return {
    day: date.getDate(),
    month: date.getMonth(),
    year: date.getFullYear(),
    hours: String(date.getHours()).padStart(2, "0"),
    minutes: String(date.getMinutes()).padStart(2, "0"),
  };
}

function formatDay(ts, withYear = false) {
  if (!ts) return "—";
  const { day, month, year } = dateParts(ts);
  return `${day} ${MONTHS_SHORT[month]}${withYear ? ` ${year}` : ""}`;
}

function formatFullDate(ts) {
  if (!ts) return "—";
  const { day, month, year } = dateParts(ts);
  return `${day} ${MONTHS_GEN[month]} ${year}`;
}

function formatDateTime(ts) {
  if (!ts) return "—";
  const { day, month, hours, minutes } = dateParts(ts);
  return `${day} ${MONTHS_SHORT[month]}, ${hours}:${minutes}`;
}

function formatRange(start, end) {
  if (!start && !end) return "Даты не указаны";
  if (!start) return `до ${formatDay(end, true)}`;
  if (!end) return `с ${formatDay(start, true)}`;
  const a = new Date(start);
  const b = new Date(end);
  const year = b.getFullYear() !== new Date().getFullYear() ? ` ${b.getFullYear()}` : "";
  if (a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear()) {
    return `${a.getDate()}–${b.getDate()} ${MONTHS_SHORT[b.getMonth()]}${year}`;
  }
  return `${formatDay(start)} — ${formatDay(end)}${year}`;
}

function timeAgo(ts) {
  if (!ts) return "";
  const diff = Date.now() - ts;
  if (diff < 0) return "скоро";
  if (diff < 60 * 1000) return "только что";
  if (diff < 60 * 60 * 1000) return `${Math.floor(diff / 60000)} мин назад`;
  if (diff < 24 * 60 * 60 * 1000) return `${Math.floor(diff / 3600000)} ч назад`;
  if (diff < 7 * 24 * 60 * 60 * 1000) return `${Math.floor(diff / 86400000)} дн назад`;
  return formatDay(ts);
}

function timeLeft(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return "меньше минуты";
  const totalMinutes = Math.floor(ms / 60000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days >= 1) return `${days} ${plural(days, ["день", "дня", "дней"])} ${hours} ч`;
  if (hours >= 1) return `${hours} ч ${minutes} мин`;
  return `${Math.max(1, minutes)} мин`;
}

function statusLabel(status) {
  if (status === "live") return "Идёт сейчас";
  if (status === "upcoming") return "Скоро";
  if (status === "ended") return "Завершён";
  return "Неизвестно";
}

function statusBadge(status, className = "badge") {
  const cls = status === "live" ? "live" : status === "upcoming" ? "upcoming" : "ended";
  const label = status === "live" ? "LIVE" : status === "upcoming" ? "СКОРО" : "ЗАВЕРШЁН";
  return `<span class="${className} badge-${cls}">${
    status === "live" ? "<i></i>" : ""
  }${label}</span>`;
}

function roundStatus(round) {
  if (round.status === "ended") return "ended";
  const now = Date.now();
  if (round.endsAt && now > round.endsAt) return "ended";
  if (round.startsAt && now < round.startsAt) return "upcoming";
  return round.status === "upcoming" ? "upcoming" : "live";
}

function claimCount(key) {
  const map = (S.data && S.data.claimed && S.data.claimed[key]) || {};
  return Object.keys(map).length;
}

function isClaimed(key, id) {
  return Boolean(S.data && S.data.claimed && S.data.claimed[key] && S.data.claimed[key][id]);
}

function api(path, options = {}) {
  const opts = { ...options };
  if (opts.body && typeof opts.body !== "string") {
    opts.body = JSON.stringify(opts.body);
    opts.headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
  }
  return fetch(path, opts).then(async (response) => {
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      /* ignore */
    }
    if (!response.ok) {
      throw new Error((payload && payload.error) || `Ошибка ${response.status}`);
    }
    return payload;
  });
}

/* ------------------------------------------------------------------ */
/*  Настройки и режим                                                  */
/* ------------------------------------------------------------------ */

function loadPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_PREFS) || "{}");
    return { ...DEFAULT_PREFS, ...(raw && typeof raw === "object" ? raw : {}) };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

function savePrefs(patch) {
  prefs = { ...prefs, ...patch };
  try {
    localStorage.setItem(LS_PREFS, JSON.stringify(prefs));
  } catch {
    /* ignore */
  }
  renderDrawer();
}

function tgHaptic(type = "light") {
  if (!prefs.haptics) return;
  if (TG && TG.haptic) TG.haptic(type);
}

function localClaims() {
  if (TG && TG.toBoolMap) return TG.toBoolMap();
  return (S.data && S.data.claimed) || {};
}

function applyLocalClaims(data) {
  if (!data) return data;
  data.claimed = localClaims();
  return data;
}

function applyMode(data) {
  const isPublic = Boolean(data && data.app && data.app.public);
  S.public = isPublic;
  document.body.classList.toggle("is-public", isPublic);
  document.body.classList.toggle("is-mini", Boolean(TG && TG.isTelegram));
}

function cloudStatusLabel(status) {
  if (status === "synced") return "Telegram Cloud";
  if (status === "syncing") return "Синхронизация…";
  if (status === "error") return "Только это устройство";
  if (status === "local") return "Это устройство";
  return "Подключение…";
}

async function initClaims(serverClaims) {
  if (!TG) {
    if (S.data) S.data.claimed = S.data.claimed || {};
    return;
  }

  TG.onChange((claims, meta) => {
    if (!S.data) return;
    S.data.claimed = claims;
    S.cloudStatus = meta && meta.status ? meta.status : S.cloudStatus;
    if (S.ready) refreshClaimViews();
  });

  const pending = TG.init({ serverClaims });
  if (S.data) S.data.claimed = TG.toBoolMap();
  if (pending && typeof pending.catch === "function") {
    pending.catch(() => {
      /* локальные отметки продолжают работать */
    });
  }
}

function refreshClaimViews() {
  if (!S.data) return;
  renderStats();
  renderHero();
  renderCampaigns();
  renderFeed();
  if (S.openKey) refreshModalClaims();
  renderDrawer();
}

function backupClaim(key, itemId, claimed) {
  if (S.public) return;
  api("/api/claim", { method: "POST", body: { key, itemId, claimed } }).catch(() => {});
}

function backupClaimMany(key, itemIds, claimed) {
  if (S.public) return;
  api("/api/claim-many", { method: "POST", body: { key, itemIds, claimed } }).catch(() => {});
}

/* ------------------------------------------------------------------ */
/*  Загрузка                                                           */
/* ------------------------------------------------------------------ */

async function loadState({ silent = false } = {}) {
  if (!silent) setStatus("loading", "Проверяем дропсы…");
  try {
    const data = await api("/api/state");
    const previous = S.data;
    const changed =
      !previous ||
      previous.meta.lastSuccess !== data.meta.lastSuccess ||
      previous.meta.lastError !== data.meta.lastError ||
      previous.settings.autostart !== data.settings.autostart;
    S.data = data;
    applyMode(data);
    S.online = true;

    if (!S.claimsReady) {
      S.claimsReady = true;
      void initClaims(data.claimed);
    }
    applyLocalClaims(S.data);

    if (changed || !silent) {
      render();
    } else {
      updateTopbarStatus();
    }
    hideBoot();
  } catch (err) {
    S.online = false;
    setStatus("offline", "Нет связи с сервером");
    if (!S.data) {
      hideBoot();
      renderFatal(err);
    }
  }
}

function hideBoot() {
  if (S.booted) return;
  S.booted = true;
  const boot = $("#boot");
  if (boot) {
    boot.classList.add("is-hidden");
    setTimeout(() => boot.remove(), 500);
  }
  S.ready = true;
}

function renderFatal(err) {
  const hero = $("#hero");
  hero.classList.remove("is-loading");
  hero.classList.add("is-empty");
  hero.innerHTML = `
    <div class="hero-inner">
      <div class="hero-top"><span class="badge badge-ended">НЕТ СВЯЗИ</span></div>
      <h1 class="hero-title">Сервер не отвечает</h1>
      <p class="hero-desc">${esc(err.message)}. Проверь интернет и обнови страницу.</p>
      <div class="hero-actions">
        <button class="btn btn-primary" onclick="location.reload()">${icon("refresh")} Перезагрузить</button>
      </div>
    </div>
    <div class="hero-sign" aria-hidden="true"><span class="hero-sign-label">Made by</span><span class="hero-sign-name">eclips333d</span></div>`;
}

/* ------------------------------------------------------------------ */
/*  Статус                                                             */
/* ------------------------------------------------------------------ */

function setStatus(mode, text) {
  const dot = $("#statusDot");
  const label = $("#statusText");
  if (!dot || !label) return;
  dot.className =
    "status-dot" + (mode === "offline" ? " is-offline" : mode === "loading" ? " is-loading" : "");
  label.textContent = text;
}

function updateTopbarStatus() {
  if (!S.data) return;
  const meta = S.data.meta || {};
  if (meta.lastError) {
    setStatus("offline", "Источник недоступен · повторяем");
    return;
  }
  const last = meta.lastSuccess ? `Обновлено ${timeAgo(meta.lastSuccess)}` : "Ожидание данных";
  setStatus("online", last);
}

/* ------------------------------------------------------------------ */
/*  Рендер                                                             */
/* ------------------------------------------------------------------ */

function render() {
  if (!S.data) return;
  updateTopbarStatus();
  renderHero();
  renderStats();
  renderCampaigns();
  renderFeed();
  renderDrawer();
  tick();
}

function rankedRounds() {
  const rounds = (S.data.rounds || []).map((round) => ({
    ...round,
    liveStatus: roundStatus(round),
  }));
  const rank = { live: 0, upcoming: 1, ended: 2 };
  return rounds.sort((a, b) => {
    const ra = rank[a.liveStatus] ?? 3;
    const rb = rank[b.liveStatus] ?? 3;
    if (ra !== rb) return ra - rb;
    if (a.liveStatus === "ended") return (b.endsAt || 0) - (a.endsAt || 0);
    return (a.startsAt || 0) - (b.startsAt || 0);
  });
}

function featuredEvent() {
  const campaigns = (S.data.campaigns || []).filter((c) => c.status !== "ended");
  const rounds = rankedRounds();
  const liveCampaign = campaigns.find((c) => c.status === "live");
  if (liveCampaign) return { kind: "campaign", item: liveCampaign, state: "live" };
  const liveRound = rounds.find((r) => r.liveStatus === "live");
  if (liveRound) return { kind: "round", item: liveRound, state: "live" };
  const upcomingCampaign = campaigns.find((c) => c.status === "upcoming");
  if (upcomingCampaign) return { kind: "campaign", item: upcomingCampaign, state: "upcoming" };
  const upcomingRound = rounds.find((r) => r.liveStatus === "upcoming");
  if (upcomingRound) return { kind: "round", item: upcomingRound, state: "upcoming" };
  return { kind: "round", item: null, state: "empty" };
}

function renderHero() {
  const hero = $("#hero");
  if (!hero) return;
  hero.classList.remove("is-loading");
  const featured = featuredEvent();

  if (!featured.item) {
    hero.className = "hero is-empty";
    hero.innerHTML = `
      <div class="hero-inner">
        <div class="hero-top"><span class="badge badge-ended">RUST DROPS</span><span class="hero-platform">SIGNALDROPS · FREE</span></div>
        <h1 class="hero-title">Сейчас дропсов нет</h1>
        <p class="hero-desc">SignalDrops бесплатно следит за Twitch. Как только Facepunch анонсирует новый раунд дропсов, он сразу появится здесь.</p>
        <div class="hero-actions">
          <a class="btn btn-primary" href="https://twitch.facepunch.com/" target="_blank" rel="noreferrer">${icon("external")} twitch.facepunch.com</a>
          <button class="btn btn-ghost" data-check-now>${icon("refresh")} Проверить сейчас</button>
        </div>
      </div>
      <div class="hero-sign" aria-hidden="true"><span class="hero-sign-label">Made by</span><span class="hero-sign-name">eclips333d</span></div>`;
    bindHeroActions();
    return;
  }

  const { item, kind, state } = featured;
  const title = esc(item.name);
  const desc =
    kind === "campaign"
      ? esc(item.description || "Официальная Twitch-кампания для Rust.")
      : esc(item.subtitle || "Официальный раунд Twitch Drops для Rust.");

  const link =
    kind === "campaign"
      ? item.detailsUrl || "https://www.twitch.tv/drops/campaigns"
      : item.sourceUrl || "https://twitch.facepunch.com/";

  const total = kind === "campaign" ? item.rewards.length : item.totalRewards || item.skinsCount;
  const claimed = claimCount(item.key);
  const countdownTs = state === "upcoming" ? item.startsAt : item.endsAt;
  const countdownPrefix = state === "upcoming" ? "старт через" : state === "live" ? "до конца" : "";

  const metaChips = [];
  if (state !== "empty" && countdownTs) {
    metaChips.push(
      `<span class="hero-chip">${icon("clock")} ${
        countdownPrefix ? esc(countdownPrefix) + " " : ""
      }<strong data-countdown="${countdownTs}">${timeLeft(countdownTs - Date.now())}</strong></span>`
    );
  }
  metaChips.push(
    `<span class="hero-chip">${icon("calendar")} ${formatRange(item.startsAt, item.endsAt)}</span>`
  );
  if (total) {
    metaChips.push(
      `<span class="hero-chip">${icon("gift")} ${pluralize(total, "награда", "награды", "наград")}</span>`
    );
  }
  if (claimed) {
    metaChips.push(
      `<span class="hero-chip">${icon("check")} <strong>${claimed}</strong> / ${total || "?"} забрано</span>`
    );
  }

  hero.className = "hero";
  hero.innerHTML = `
    <div class="hero-inner">
      <div class="hero-top">
        ${statusBadge(state)}
        <span class="hero-platform">SIGNALDROPS · TWITCH DROPS</span>
      </div>
      <h1 class="hero-title">${title}</h1>
      <p class="hero-desc">${desc}</p>
      <div class="hero-meta">${metaChips.join("")}</div>
      <div class="hero-actions">
        <button class="btn btn-primary" data-open="${esc(item.key)}">${icon("gift")} Смотреть награды</button>
        <a class="btn btn-ghost" href="${esc(link)}" target="_blank" rel="noreferrer">${icon("external")} Открыть Twitch</a>
      </div>
    </div>
    <div class="hero-sign" aria-hidden="true"><span class="hero-sign-label">Made by</span><span class="hero-sign-name">eclips333d</span></div>`;
  bindHeroActions();
}

function bindHeroActions() {
  const check = $("[data-check-now]", $("#hero"));
  if (check) check.addEventListener("click", () => forceCheck());
}

function renderStats() {
  const wrap = $("#quickStats");
  if (!wrap || !S.data) return;
  const stats = S.data.stats || {};
  const nextCheck = S.data.meta && S.data.meta.nextCheck ? S.data.meta.nextCheck : 0;
  const claimedTotal = Object.values(S.data.claimed || {}).reduce(
    (sum, map) => sum + Object.keys(map || {}).length,
    0
  );
  const liveTotal = (stats.liveRounds || 0) + (stats.liveCampaigns || 0);
  const items = [
    {
      icon: "gift",
      value: String(liveTotal),
      label: plural(liveTotal, ["активный ивент", "активных ивента", "активных ивентов"]),
    },
    {
      icon: "spark",
      value: String(stats.upcoming || 0),
      label: "скоро начнётся",
    },
    {
      icon: "check",
      value: String(claimedTotal),
      label: plural(claimedTotal, ["награда забрана", "награды забрано", "наград забрано"]),
    },
    {
      icon: "clock",
      value: `<span id="nextCheckValue" data-countdown="${nextCheck}">—</span>`,
      label: "до следующей проверки",
    },
  ];
  wrap.innerHTML = items
    .map(
      (item) => `
      <div class="stat">
        <div class="stat-icon">${icon(item.icon)}</div>
        <div class="stat-body">
          <div class="stat-value">${item.value}</div>
          <div class="stat-label">${esc(item.label)}</div>
        </div>
      </div>`
    )
    .join("");
}

function renderCampaigns() {
  const block = $("#campaignsBlock");
  const grid = $("#campaignGrid");
  if (!block || !grid || !S.data) return;
  const campaigns = (S.data.campaigns || []).filter((c) => c.status !== "ended");
  if (!campaigns.length) {
    block.hidden = true;
    return;
  }
  block.hidden = false;
  grid.innerHTML = campaigns
    .map((campaign) => {
      const total = campaign.rewards.length;
      const claimed = claimCount(campaign.key);
      return `
        <article class="campaign-card" data-open="${esc(campaign.key)}" role="button" tabindex="0" aria-label="Открыть кампанию ${esc(campaign.name)}">
          <div class="campaign-media">${
            campaign.image
              ? `<img src="${esc(campaign.image)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()"/>`
              : ""
          }</div>
          <div class="campaign-body">
            <div class="campaign-topline">
              ${statusBadge(campaign.status)}
              <span class="campaign-owner">${esc(campaign.owner || "Twitch")}</span>
            </div>
            <h3>${esc(campaign.name)}</h3>
            <p class="campaign-desc">${esc(campaign.description || "")}</p>
            <div class="campaign-foot">
              <span>${icon("gift")} ${pluralize(total, "награда", "награды", "наград")}</span>
              <span>${icon("calendar")} ${formatRange(campaign.startsAt, campaign.endsAt)}</span>
              ${total ? `<span class="campaign-progress">${claimed}/${total}</span>` : ""}
            </div>
          </div>
        </article>`;
    })
    .join("");
}

function cardTemplate(round, kind = "round") {
  const total = round.totalRewards || round.skinsCount || 0;
  const claimed = claimCount(round.key);
  const isNew =
    kind === "round" &&
    round.liveStatus !== "ended" &&
    round.firstSeenAt &&
    Date.now() - round.firstSeenAt < 5 * 24 * 60 * 60 * 1000;
  const percent = total ? Math.min(100, Math.round((claimed / total) * 100)) : 0;
  const kicker =
    kind === "campaign" ? "Кампания · Twitch" : `Раунд #${round.number} · Twitch`;
  const rewardWord =
    kind === "campaign"
      ? pluralize(total, "награда", "награды", "наград")
      : pluralize(total, "скин", "скина", "скинов");
  return `
    <article class="round-card" data-open="${esc(round.key)}" data-card="${esc(round.key)}" role="button" tabindex="0" aria-label="Открыть ${esc(round.name)}">
      <div class="round-media">
        ${
          round.image
            ? `<img src="${esc(round.image)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()"/>`
            : ""
        }
        <div class="round-badge">${statusBadge(round.liveStatus)}</div>
        ${isNew ? `<span class="round-new">new</span>` : ""}
        ${
          total
            ? `<span class="round-skins">${icon("gift")} ${rewardWord}</span>`
            : ""
        }
      </div>
      <div class="round-body">
        <div class="round-kicker">${kicker}</div>
        <h3>${esc(round.name)}</h3>
        <div class="round-sub">${esc(round.subtitle || "")}</div>
        <div class="round-foot">
          <span class="round-date">${icon("calendar")} ${formatRange(round.startsAt, round.endsAt)}</span>
          ${
            total
              ? `<span class="round-progress">
                  <span class="progress-track"><i style="width:${percent}%"></i></span>
                  <span class="progress-text${claimed >= total ? " is-done" : ""}">${claimed}/${total}</span>
                </span>`
              : ""
          }
        </div>
      </div>
    </article>`;
}

function filteredRounds() {
  if (!S.data) return [];
  let rounds = rankedRounds();
  const query = S.query.trim().toLowerCase();

  if (S.tab === "live") rounds = rounds.filter((r) => r.liveStatus === "live");
  else if (S.tab === "upcoming") rounds = rounds.filter((r) => r.liveStatus === "upcoming");
  else if (S.tab === "ended") rounds = rounds.filter((r) => r.liveStatus === "ended");
  else if (S.tab === "claimed") rounds = rounds.filter((r) => claimCount(r.key) > 0);

  if (query) {
    rounds = rounds.filter((round) => {
      const haystack = `${round.name} ${round.subtitle || ""} #${round.number}`.toLowerCase();
      return haystack.includes(query);
    });
  }
  return rounds;
}

function campaignAsCard(campaign) {
  return {
    ...campaign,
    kind: "campaign",
    liveStatus: campaign.status,
    totalRewards: (campaign.rewards || []).length,
    skinsCount: (campaign.rewards || []).length,
    number: 0,
    firstSeenAt: 0,
    subtitle: "",
  };
}

function feedCampaigns() {
  if (!S.data) return [];
  const campaigns = S.data.campaigns || [];
  let list = [];
  if (S.tab === "live") list = campaigns.filter((c) => c.status === "live");
  else if (S.tab === "upcoming") list = campaigns.filter((c) => c.status === "upcoming");
  else if (S.tab === "claimed") list = campaigns.filter((c) => claimCount(c.key) > 0);

  const query = S.query.trim().toLowerCase();
  if (query) {
    list = list.filter((campaign) => {
      const haystack = `${campaign.name} ${campaign.owner || ""} ${(campaign.rewards || [])
        .map((reward) => reward.name)
        .join(" ")}`.toLowerCase();
      return haystack.includes(query);
    });
  }
  return list.map(campaignAsCard);
}

function renderFeed() {
  const grid = $("#roundGrid");
  const empty = $("#emptyState");
  const emptyText = $("#emptyText");
  const loadMore = $("#loadMoreBtn");
  const note = $("#feedNote");
  if (!grid || !S.data) return;

  const all = filteredRounds();
  const campaignCards = feedCampaigns();
  const visible = [...campaignCards, ...all.slice(0, S.limit)];

  if (note) {
    const roundCount = pluralize(
      (S.data.rounds || []).length,
      "ивент",
      "ивента",
      "ивентов"
    );
    if (S.tab === "claimed") note.textContent = "Ивенты, где ты уже отметил награды";
    else if (S.tab === "live") note.textContent = "Что идёт прямо сейчас: раунды и кампании Twitch Drops";
    else if (S.tab === "upcoming") note.textContent = "Анонсированные раунды и кампании Twitch Drops";
    else if (S.tab === "ended") note.textContent = `Завершённые раунды Twitch Drops · ${roundCount}`;
    else note.textContent = `Все официальные раунды Twitch Drops · ${roundCount}`;
  }

  grid.innerHTML = visible
    .map((item) => (item.kind === "campaign" ? cardTemplate(item, "campaign") : cardTemplate(item)))
    .join("");

  const isEmpty = all.length === 0 && campaignCards.length === 0;
  if (empty) empty.hidden = !isEmpty;
  if (isEmpty && emptyText) {
    if (S.query) emptyText.textContent = `По запросу «${S.query}» ничего не нашлось.`;
    else if (S.tab === "live")
      emptyText.textContent = "Сейчас ничего не идёт. SignalDrops сообщит, когда начнётся новый ивент.";
    else if (S.tab === "upcoming") emptyText.textContent = "Новые ивенты пока не анонсированы.";
    else if (S.tab === "ended") emptyText.textContent = "Завершённых ивентов пока нет.";
    else if (S.tab === "claimed") emptyText.textContent = "Отмечай награды как «Забрано», и они появятся здесь.";
    else emptyText.textContent = "Попробуй изменить фильтр или поисковый запрос.";
  }

  if (loadMore) {
    loadMore.hidden = all.length <= S.limit;
    loadMore.innerHTML = `Показать ещё ${Math.min(12, all.length - S.limit)} ${icon("chevron")}`;
  }
}

/* ------------------------------------------------------------------ */
/*  Настройки                                                          */
/* ------------------------------------------------------------------ */

function renderDrawer() {
  if (!S.data) return;
  const settings = S.data.settings || {};

  if (S.public) {
    const haptics = $("#setHaptics");
    if (haptics) haptics.checked = Boolean(prefs.haptics);
  } else {
    const autostart = $("#setAutostart");
    const poll = $("#setPoll");
    if (autostart) autostart.checked = Boolean(settings.autostart);
    if (poll) poll.value = String(settings.pollMinutes || 5);
  }

  const user = TG && TG.user;
  const userCard = $("#tgUser");
  if (userCard) {
    userCard.classList.toggle("is-hidden", !user);
    if (user) {
      const name = [user.first_name, user.last_name].filter(Boolean).join(" ") || "Telegram";
      const handle = user.username ? `@${user.username}` : `ID ${user.id}`;
      const initials = [user.first_name, user.last_name]
        .filter(Boolean)
        .map((part) => part.trim().charAt(0))
        .join("")
        .slice(0, 2)
        .toUpperCase();
      const avatar = $("#tgUserAvatar");
      const nameEl = $("#tgUserName");
      const handleEl = $("#tgUserHandle");
      if (avatar) avatar.textContent = initials || "TG";
      if (nameEl) nameEl.textContent = name;
      if (handleEl) handleEl.textContent = handle;
    }
  }

  S.cloudStatus = TG && TG.status ? TG.status : S.cloudStatus;

  const info = $("#drawerInfo");
  if (info) {
    const meta = S.data.meta || {};
    const claimedTotal = Object.values(S.data.claimed || {}).reduce(
      (sum, map) => sum + Object.keys(map || {}).length,
      0
    );
    const rows = [
      ["Последняя проверка", meta.lastSuccess ? formatDateTime(meta.lastSuccess) : "—"],
      ["Источник", "DropsDB · Twitch"],
      ["Раундов в ленте", String((S.data.rounds || []).length)],
      ["Забрано", String(claimedTotal)],
      ["Версия", String((S.data.app && S.data.app.version) || "2.4.0")],
    ];

    if (S.public) {
      rows.push([
        "Режим",
        TG && TG.isTelegram ? "Telegram Mini App" : "Веб-версия",
      ]);
      if (TG && TG.isTelegram) rows.push(["Синхронизация", cloudStatusLabel(S.cloudStatus)]);
    } else {
      rows.push([
        "Порт",
        `127.0.0.1:${(S.data.app && S.data.app.port) || 8787}`,
      ]);
    }

    info.innerHTML = rows
      .map(
        ([label, value]) =>
          `<div><span>${esc(label)}</span><span>${esc(value)}</span></div>`
      )
      .join("");
  }

  const hint = $("#drawerHint");
  if (hint) {
    if (S.public && TG && TG.isTelegram) {
      hint.textContent =
        "Отметки «Забрано» синхронизируются между телефоном и компьютером через Telegram Cloud. SignalDrops бесплатный и не просит пароль Twitch.";
    } else if (S.public) {
      hint.textContent =
        "Отметки «Забрано» хранятся в этом браузере. Открой SignalDrops в Telegram — и они синхронизируются между устройствами.";
    } else {
      hint.textContent =
        "SignalDrops работает локально и не просит пароль Twitch. Отметки «Забрано» сохраняются на этом компьютере.";
    }
  }
}

function toggleSettings(force) {
  const drawer = $("#settingsDrawer");
  if (!drawer) return;
  const show = force ?? drawer.hidden;
  drawer.hidden = !show;
  if (show) {
    renderDrawer();
    tgHaptic("light");
  }
  updateBackButton();
}

/* ------------------------------------------------------------------ */
/*  Модальное окно                                                     */
/* ------------------------------------------------------------------ */

function findEvent(key) {
  if (!S.data || !key) return null;
  const round = (S.data.rounds || []).find((r) => r.key === key);
  if (round) return { kind: "round", item: { ...round, liveStatus: roundStatus(round) } };
  const campaign = (S.data.campaigns || []).find((c) => c.key === key);
  if (campaign) return { kind: "campaign", item: campaign };
  return null;
}

function updateBackButton() {
  if (!TG || !TG.setBackButton) return;
  const modal = $("#modal");
  const drawer = $("#settingsDrawer");
  const open = (modal && !modal.hidden) || (drawer && !drawer.hidden);
  TG.setBackButton(Boolean(open));
}

function openModal(key) {
  const found = findEvent(key);
  if (!found) return;
  S.openKey = key;
  S.modalKind = found.kind;
  const modal = $("#modal");
  if (!modal) return;
  modal.hidden = false;
  document.body.classList.add("is-locked");
  tgHaptic("light");
  updateBackButton();

  if (found.kind === "campaign") {
    renderCampaignModal(found.item);
    return;
  }

  const cached = S.details.get(key);
  if (cached) {
    renderRoundModal(found.item, cached, S.data.claimed[key] || {});
    return;
  }
  renderRoundModalSkeleton(found.item);
  loadRoundDetails(found.item);
}

function closeModal() {
  const modal = $("#modal");
  if (!modal || modal.hidden) return;
  modal.hidden = true;
  document.body.classList.remove("is-locked");
  S.openKey = null;
  S.modalKind = null;
  updateBackButton();
}

async function loadRoundDetails(round) {
  try {
    const response = await api(`/api/round/${encodeURIComponent(round.platform)}/${round.number}`);
    if (!response || !response.detail) throw new Error("Нет данных");
    S.details.set(round.key, response.detail);
    if (S.openKey === round.key) {
      renderRoundModal(round, response.detail, (S.data.claimed && S.data.claimed[round.key]) || {});
    }
    updateCardProgress(round.key);
  } catch (err) {
    if (S.openKey === round.key) renderModalError(err.message);
  }
}

function modalCover(item, statusBadgeHtml, subtitle) {
  return `
    <div class="modal-cover">
      ${
        item.image
          ? `<img src="${esc(item.image)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()"/>`
          : ""
      }
      ${statusBadgeHtml}
      <h2 id="modalTitle">${esc(item.name)}</h2>
      ${subtitle ? `<div class="modal-sub">${esc(subtitle)}</div>` : ""}
    </div>`;
}

function modalInfo(items) {
  return `<div class="modal-info-row">${items
    .filter(Boolean)
    .map(
      (item) =>
        `<span class="modal-info">${icon(item.icon)} ${item.html}</span>`
    )
    .join("")}</div>`;
}

function rewardKindLabel(kind) {
  if (kind === "team") return "Награда команды";
  if (kind === "streamer") return "Награда стримера";
  if (kind === "general") return "Общая награда";
  return "Награда Twitch";
}

function formatRub(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "";
  const integer = Math.abs(n - Math.round(n)) < 0.005;
  return `${n.toLocaleString("ru-RU", {
    minimumFractionDigits: integer ? 0 : 2,
    maximumFractionDigits: 2,
  })} ₽`;
}

function safeFunpayOfferUrl(url) {
  return /^https:\/\/funpay\.com\/lots\/offer\?id=\d+$/.test(url || "")
    ? url
    : FUNPAY_SECTION_URL;
}

function funpayRoundHtml() {
  const state = S.funpay;
  if (!state || state.key !== S.openKey) return "";
  if (state.status === "idle" || state.status === "loading") {
    return `<span class="btn btn-ghost funpay-round-btn is-loading"><i class="funpay-spinner"></i>FunPay…</span>`;
  }
  if (state.status !== "ready") return "";
  const round = state.round;
  if (!round || !round.found) return "";
  return `<a class="btn btn-ghost funpay-round-btn" href="${esc(
    safeFunpayOfferUrl(round.url)
  )}" target="_blank" rel="noreferrer" title="Самый дешёвый лот на FunPay за весь раунд: ${esc(
    round.title || ""
  )}">FunPay <strong>от ${esc(formatRub(round.price))}</strong>${icon("external")}</a>`;
}

function applyFunpayChips(key) {
  if (S.openKey !== key) return;
  const content = $("#modalContent");
  if (!content) return;
  $$("[data-funpay-round]", content).forEach((slot) => {
    slot.innerHTML = funpayRoundHtml();
  });
}

function ensureFunpayPrices(key, rewards, roundNumber = 0) {
  const number = Number(roundNumber) || 0;
  if (!number) return;
  const state = S.funpay;
  if (state.key === key && state.status === "loading") {
    applyFunpayChips(key);
    return;
  }
  if (state.key === key && state.status === "ready" && Date.now() - state.at < FUNPAY_TTL) {
    applyFunpayChips(key);
    return;
  }
  S.funpay = { key, status: "loading", round: null, at: 0 };
  applyFunpayChips(key);

  api("/api/funpay/prices", {
    method: "POST",
    body: { roundNumber: number },
  })
    .then((response) => {
      if (S.funpay.key !== key) return;
      if (!response || !response.ok) {
        S.funpay = { key, status: "error", round: null, at: Date.now() };
        applyFunpayChips(key);
        return;
      }
      S.funpay = {
        key,
        status: "ready",
        round: response.round || null,
        at: Date.now(),
      };
      applyFunpayChips(key);
    })
    .catch(() => {
      if (S.funpay.key !== key) return;
      S.funpay = { key, status: "error", round: null, at: Date.now() };
      applyFunpayChips(key);
    });
}

function rewardTemplate(reward, key, { kind, claimedCount = 0 } = {}) {
  const claimed = isClaimed(key, reward.id);
  const streamers = Array.isArray(reward.streamers) ? reward.streamers : [];
  const meta = [
    reward.watchMinutes > 0
      ? `${icon("clock")} ${formatMinutes(reward.watchMinutes)}`
      : `${icon("spark")} без просмотра`,
    claimedCount ? `${icon("users")} ${compactNumber(claimedCount)}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return `
    <div class="reward ${claimed ? "is-claimed" : ""}" data-reward="${esc(reward.id)}">
      <div class="reward-thumb">${
        reward.image
          ? `<img src="${esc(reward.image)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()"/>`
          : ""
      }</div>
      <div class="reward-info">
        <div class="reward-kind">${esc(rewardKindLabel(kind))}</div>
        <h4 title="${esc(reward.name)}">${esc(reward.name)}</h4>
        <div class="reward-meta">${meta}</div>
        ${
          streamers.length
            ? `<div class="reward-streamers">
                ${streamers
                  .slice(0, 5)
                  .map(
                    (streamer) =>
                      `<img src="${esc(streamer.avatar)}" alt="${esc(streamer.name)}" title="${esc(
                        streamer.name
                      )}" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()"/>`
                  )
                  .join("")}
                ${streamers.length > 5 ? `<span>+${streamers.length - 5}</span>` : ""}
              </div>`
            : ""
        }
      </div>
      <button class="claim-toggle" type="button" data-claim data-key="${esc(key)}" data-id="${esc(
        reward.id
      )}" data-claimed="${claimed ? "1" : "0"}" title="${claimed ? "Снять отметку" : "Отметить как забранное"}">
        ${icon(claimed ? "check" : "plus")}
      </button>
    </div>`;
}

function compactNumber(value) {
  const n = Number(value) || 0;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(".0", "")} млн`;
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace(".0", "")} тыс`;
  return String(n);
}

function claimSummary(key, total) {
  const claimed = claimCount(key);
  return `<span class="claimed-summary">Забрано <strong>${claimed}</strong> из ${total}</span>`;
}

function renderRoundModalSkeleton(round) {
  const content = $("#modalContent");
  if (!content) return;
  content.innerHTML = `
    ${modalCover(round, statusBadge(round.liveStatus), round.subtitle)}
    <div class="modal-body">
      ${modalInfo([
        { icon: "calendar", html: formatRange(round.startsAt, round.endsAt) },
        round.skinsCount ? { icon: "gift", html: `${round.skinsCount} скинов` } : null,
      ])}
      <div class="modal-loading"><span class="spinner"></span> Загружаем список наград…</div>
    </div>`;
}

function renderRoundModal(round, detail, claimedMap) {
  const content = $("#modalContent");
  if (!content) return;
  const rewards = (detail && detail.rewards) || [];
  const total = rewards.length || round.skinsCount || 0;
  const status = roundStatus(round);
  const countdownTs = status === "upcoming" ? round.startsAt : round.endsAt;
  const info = [
    { icon: "calendar", html: formatRange(round.startsAt, round.endsAt) },
    countdownTs && status !== "ended"
      ? {
          icon: "clock",
          html: `${status === "upcoming" ? "старт через" : "до конца"} <strong data-countdown="${countdownTs}">${timeLeft(
            countdownTs - Date.now()
          )}</strong>`,
        }
      : null,
    total ? { icon: "gift", html: `${pluralize(total, "награда", "награды", "наград")}` } : null,
    detail && detail.participants
      ? { icon: "users", html: `${compactNumber(detail.participants)} участников` }
      : null,
  ];

  content.innerHTML = `
    ${modalCover(round, statusBadge(status), round.subtitle || detail.subtitle)}
    <div class="modal-body">
      ${modalInfo(info)}
      ${
        rewards.length
          ? `<div class="modal-toolbar">
              ${claimSummary(round.key, total)}
              <button class="btn btn-ghost" type="button" data-claim-all data-key="${esc(
                round.key
              )}" data-mode="${claimCount(round.key) >= total ? "clear" : "all"}">
                ${icon(claimCount(round.key) >= total ? "minus" : "check")}
                ${claimCount(round.key) >= total ? "Снять все отметки" : "Отметить всё"}
              </button>
              <span class="funpay-round-slot" data-funpay-round></span>
              <a class="btn btn-ghost" href="${esc(
                round.sourceUrl || "https://twitch.facepunch.com/"
              )}" target="_blank" rel="noreferrer">${icon("external")} Twitch</a>
            </div>
            <div class="rewards-grid" id="rewardsGrid">
              ${rewards
                .map((reward) =>
                  rewardTemplate(reward, round.key, {
                    kind: reward.kind,
                    claimedCount: reward.claimedCount,
                  })
                )
                .join("")}
            </div>`
          : `<div class="modal-error">Для этого раунда пока нет списка наград. Обычно он появляется к началу ивента.</div>`
      }
    </div>`;
  bindModalActions();
  ensureFunpayPrices(round.key, rewards, round.number);
}

function renderCampaignModal(campaign) {
  const content = $("#modalContent");
  if (!content) return;
  const rewards = campaign.rewards || [];
  const total = rewards.length;
  const status = campaign.status;
  const info = [
    { icon: "calendar", html: formatRange(campaign.startsAt, campaign.endsAt) },
    campaign.endsAt && status !== "ended"
      ? {
          icon: "clock",
          html: `${status === "upcoming" ? "старт через" : "до конца"} <strong data-countdown="${campaign.endsAt}">${timeLeft(
            campaign.endsAt - Date.now()
          )}</strong>`,
        }
      : null,
    total ? { icon: "gift", html: pluralize(total, "награда", "награды", "наград") } : null,
    campaign.owner ? { icon: "trophy", html: esc(campaign.owner) } : null,
  ];

  content.innerHTML = `
    ${modalCover(campaign, statusBadge(status), campaign.description)}
    <div class="modal-body">
      ${modalInfo(info)}
      ${
        rewards.length
          ? `<div class="modal-toolbar">
              ${claimSummary(campaign.key, total)}
              <button class="btn btn-ghost" type="button" data-claim-all data-key="${esc(
                campaign.key
              )}" data-mode="${claimCount(campaign.key) >= total ? "clear" : "all"}">
                ${icon(claimCount(campaign.key) >= total ? "minus" : "check")}
                ${claimCount(campaign.key) >= total ? "Снять все отметки" : "Отметить всё"}
              </button>
              <a class="btn btn-ghost" href="${esc(
                campaign.detailsUrl || "https://www.twitch.tv/drops/campaigns"
              )}" target="_blank" rel="noreferrer">${icon("external")} Twitch</a>
            </div>
            <div class="rewards-grid" id="rewardsGrid">
              ${rewards
                .map((reward) => rewardTemplate(reward, campaign.key, { kind: "general" }))
                .join("")}
            </div>`
          : `<div class="modal-error">Twitch ещё не показал список наград этой кампании.</div>`
      }
    </div>`;
  bindModalActions();
  ensureFunpayPrices(campaign.key, rewards);
}

function renderModalError(message) {
  const content = $("#modalContent");
  if (!content) return;
  const holder = $(".modal-body", content);
  if (!holder) return;
  holder.innerHTML = `<div class="modal-error">Не удалось загрузить награды: ${esc(
    message
  )}.<br/>Проверь интернет и попробуй ещё раз.</div>`;
}

function bindModalActions() {
  const content = $("#modalContent");
  if (!content) return;
  const modal = $("#modal");
  const onClaim = async (button) => {
    const key = button.dataset.key;
    const id = button.dataset.id;
    const next = button.dataset.claimed !== "1";
    try {
      const current = new Set(TG && TG.ids ? TG.ids(key) : []);
      if (next) current.add(id);
      else current.delete(id);
      if (TG && TG.set) TG.set(key, Array.from(current));
      S.data.claimed = localClaims();
      refreshModalClaims();
      updateCardProgress(key);
      backupClaim(key, id, next);
      tgHaptic(next ? "success" : "light");
    } catch (err) {
      /* отметку не удалось сохранить — оставляем как есть */
    }
  };

  const onClaimAll = async (button) => {
    const key = button.dataset.key;
    const clear = button.dataset.mode === "clear";
    const ids = getRewardIds(key);
    if (!ids.length) return;
    try {
      const current = new Set(TG && TG.ids ? TG.ids(key) : []);
      for (const id of ids) {
        if (clear) current.delete(id);
        else current.add(id);
      }
      if (TG && TG.set) TG.set(key, Array.from(current));
      S.data.claimed = localClaims();
      refreshModalClaims();
      updateCardProgress(key);
      backupClaimMany(key, ids, !clear);
      tgHaptic("success");
    } catch (err) {
      /* отметки не удалось сохранить — оставляем как есть */
    }
  };

  content.onclick = (event) => {
    const claim = event.target.closest("[data-claim]");
    if (claim) {
      event.preventDefault();
      void onClaim(claim);
      return;
    }
    const all = event.target.closest("[data-claim-all]");
    if (all) {
      event.preventDefault();
      void onClaimAll(all);
    }
  };
  modal.onclick = (event) => {
    if (event.target.matches("[data-close-modal]")) closeModal();
  };
}

function getRewardIds(key) {
  if (S.modalKind === "campaign") {
    const campaign = (S.data.campaigns || []).find((c) => c.key === key);
    return campaign ? campaign.rewards.map((reward) => reward.id) : [];
  }
  const detail = S.details.get(key);
  return detail ? detail.rewards.map((reward) => reward.id) : [];
}

function refreshModalClaims() {
  const key = S.openKey;
  if (!key) return;
  const rewards = $$(".reward", $("#modalContent") || document);
  for (const row of rewards) {
    const id = row.dataset.reward;
    const claimed = isClaimed(key, id);
    row.classList.toggle("is-claimed", claimed);
    const button = $(".claim-toggle", row);
    if (button) {
      button.dataset.claimed = claimed ? "1" : "0";
      button.innerHTML = icon(claimed ? "check" : "plus");
      button.title = claimed ? "Снять отметку" : "Отметить как забранное";
    }
  }
  const summary = $(".claimed-summary", $("#modalContent") || document);
  if (summary) {
    const total = rewards.length;
    summary.innerHTML = `Забрано <strong>${claimCount(key)}</strong> из ${total}`;
  }
  const allButton = $("[data-claim-all]", $("#modalContent") || document);
  if (allButton) {
    const total = rewards.length;
    const done = claimCount(key) >= total;
    allButton.dataset.mode = done ? "clear" : "all";
    allButton.innerHTML = `${icon(done ? "minus" : "check")} ${
      done ? "Снять все отметки" : "Отметить всё"
    }`;
  }
  renderDrawer();
  renderStats();
  renderHero();
  renderCampaigns();
}

function updateCardProgress(key) {
  const found = findEvent(key);
  if (!found) return;
  const total =
    found.kind === "round"
      ? found.item.totalRewards || found.item.skinsCount || 0
      : (found.item.rewards || []).length;
  const claimed = claimCount(key);
  const card = $(`[data-card="${CSS.escape(key)}"]`);
  if (card) {
    const text = $(".progress-text", card);
    const bar = $(".progress-track i", card);
    if (text) {
      text.textContent = `${claimed}/${total}`;
      text.classList.toggle("is-done", claimed >= total && total > 0);
    }
    if (bar) bar.style.width = `${total ? Math.min(100, (claimed / total) * 100) : 0}%`;
  }
  const sectionCard = $(`.campaign-card[data-open="${CSS.escape(key)}"]`);
  const campaignProgress = sectionCard && $(".campaign-progress", sectionCard);
  if (campaignProgress) campaignProgress.textContent = `${claimed}/${total}`;
}

/* ------------------------------------------------------------------ */
/*  Действия                                                           */
/* ------------------------------------------------------------------ */

async function forceCheck() {
  const button = $("#refreshBtn");
  if (button) button.classList.add("is-spinning");
  setStatus("loading", "Проверяем Twitch…");
  try {
    const data = await api("/api/check", { method: "POST" });
    S.data = data;
    applyMode(data);
    applyLocalClaims(S.data);
    S.online = true;
    render();
  } catch (err) {
    setStatus("offline", "Нет связи с сервером");
  } finally {
    if (button) button.classList.remove("is-spinning");
  }
}

async function saveSettings(patch) {
  try {
    const data = await api("/api/settings", { method: "POST", body: patch });
    S.data = data;
    applyLocalClaims(S.data);
    renderDrawer();
    renderStats();
  } catch (err) {
    renderDrawer();
  }
}

async function toggleAutostart(enabled) {
  try {
    const response = await api("/api/autostart", { method: "POST", body: { enabled } });
    const check = $("#setAutostart");
    if (check) check.checked = Boolean(response.enabled);
    S.data.settings.autostart = Boolean(response.enabled);
  } catch (err) {
    const check = $("#setAutostart");
    if (check) check.checked = !enabled;
  }
}

/* ------------------------------------------------------------------ */
/*  Тик времени                                                        */
/* ------------------------------------------------------------------ */

function tick() {
  const now = Date.now();
  for (const el of $$("[data-countdown]")) {
    const target = Number(el.dataset.countdown);
    if (!target) {
      el.textContent = "—";
      continue;
    }
    const diff = target - now;
    if (diff <= 0) {
      el.textContent = el.id === "nextCheckValue" ? "сейчас" : "меньше минуты";
    } else {
      el.textContent = timeLeft(diff);
    }
  }
  if (S.data && S.data.meta && S.data.meta.lastSuccess) {
    const statusText = $("#statusText");
    if (statusText && !S.data.meta.lastError) {
      statusText.textContent = `Обновлено ${timeAgo(S.data.meta.lastSuccess)}`;
    }
  }
  const nowMarker = $(".tab-dot");
  if (nowMarker && S.data) {
    const live = (S.data.rounds || []).some((round) => roundStatus(round) === "live");
    nowMarker.style.opacity = live ? "1" : "0.35";
  }
}

/* ------------------------------------------------------------------ */
/*  События                                                            */
/* ------------------------------------------------------------------ */

window.SignalDropsUI = {
  back() {
    const modal = $("#modal");
    if (modal && !modal.hidden) {
      closeModal();
      return true;
    }
    const drawer = $("#settingsDrawer");
    if (drawer && !drawer.hidden) {
      toggleSettings(false);
      return true;
    }
    return false;
  },
};

function bindEvents() {
  $("#refreshBtn")?.addEventListener("click", () => forceCheck());
  $("#settingsBtn")?.addEventListener("click", () => toggleSettings());
  $("#settingsClose")?.addEventListener("click", () => toggleSettings(false));
  $("#modalClose")?.addEventListener("click", () => closeModal());

  $("#tabs")?.addEventListener("click", (event) => {
    const tab = event.target.closest("[data-tab]");
    if (!tab) return;
    S.tab = tab.dataset.tab;
    S.limit = 12;
    $$(".tab", $("#tabs")).forEach((element) =>
      element.classList.toggle("is-active", element === tab)
    );
    tgHaptic("light");
    renderFeed();
    const feed = $(".feed-block");
    if (feed) {
      const top = feed.getBoundingClientRect().top + window.scrollY - 90;
      window.scrollTo({ top, behavior: "smooth" });
    }
  });

  $("#searchInput")?.addEventListener("input", (event) => {
    S.query = event.target.value;
    S.limit = 12;
    renderFeed();
  });

  $("#loadMoreBtn")?.addEventListener("click", () => {
    S.limit += 12;
    renderFeed();
  });

  document.addEventListener("click", (event) => {
    const opener = event.target.closest("[data-open]");
    if (opener) {
      event.preventDefault();
      openModal(opener.dataset.open);
      return;
    }
    const drawer = $("#settingsDrawer");
    if (
      drawer &&
      !drawer.hidden &&
      !event.target.closest("#settingsDrawer") &&
      !event.target.closest("#settingsBtn")
    ) {
      toggleSettings(false);
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      closeModal();
      toggleSettings(false);
    }
    if ((event.key === "Enter" || event.key === " ") && event.target.matches('[data-open][role="button"]')) {
      event.preventDefault();
      openModal(event.target.dataset.open);
    }
  });

  $("#setHaptics")?.addEventListener("change", (event) => {
    savePrefs({ haptics: event.target.checked });
    if (event.target.checked) tgHaptic("light");
  });
  $("#setAutostart")?.addEventListener("change", (event) => {
    toggleAutostart(event.target.checked);
  });
  $("#setPoll")?.addEventListener("change", (event) => {
    saveSettings({ pollMinutes: Number(event.target.value) });
  });

  window.addEventListener("focus", () => {
    if (S.data) updateTopbarStatus();
    loadState({ silent: true });
  });

  setInterval(() => loadState({ silent: true }), 30000);
  setInterval(tick, 1000);
}

/* ------------------------------------------------------------------ */
/*  Старт                                                              */
/* ------------------------------------------------------------------ */

bindEvents();
loadState();
tick();
