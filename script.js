import * as CFG from "./config.js";

// Firebase
import { initializeApp } from "https://www.gstatic.com/firebasejs/12.6.0/firebase-app.js";
import {
  getDatabase,
  ref,
  push,
  set,
  update,
  remove,
  onChildAdded,
  onChildChanged,
  onChildRemoved,
} from "https://www.gstatic.com/firebasejs/12.6.0/firebase-database.js";

/* -----------------------------
 * Utils
 * ----------------------------- */
function normalizeToken(raw) {
  if (!raw) return "";
  return String(raw)
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[\r\n\t]/g, "")
    .replace(/^[\u3000]+|[\u3000]+$/g, "")
    .trim();
}

function text(el, value) {
  el.textContent = value == null ? "" : String(value);
}

function safeNumber(n, fallback = 0) {
  const x = Number(n);
  return Number.isFinite(x) ? x : fallback;
}

/** Timestamp(ms) -> "YYYY-MM-DD" (date input用) */
function toDateInputValue(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** "YYYY-MM-DD" -> Timestamp(ms) */
function fromDateInputValue(dateStr) {
  if (!dateStr) return null;
  const [y, m, d] = dateStr.split("-").map((v) => Number(v));
  if (!y || !m || !d) return null;
  const dt = new Date(y, m - 1, d, 0, 0, 0, 0);
  return dt.getTime();
}

function debounce(fn, wait = 400) {
  let t = null;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), wait);
  };
}

/* -----------------------------
 * Status UI helpers (color + label)
 * ----------------------------- */
const STATUS_LABEL = { want: "観たい", watching: "途中", watched: "観た" };

function applyStatusClasses({ card, statusSelect, statusBadge }, status) {
  const classes = ["status-want", "status-watching", "status-watched"];

  const safe = (status === "watching" || status === "watched") ? status : "want";

  // card
  card.classList.remove(...classes);
  card.classList.add(`status-${safe}`);

  // select
  statusSelect.classList.add("status-select");
  statusSelect.classList.remove(...classes);
  statusSelect.classList.add(`status-${safe}`);

  // badge
  statusBadge.classList.remove(...classes);
  statusBadge.classList.add("status-badge", `status-${safe}`);
  statusBadge.textContent = STATUS_LABEL[safe] || "観たい";
}

/* -----------------------------
 * Firebase init
 * ----------------------------- */
if (!CFG.firebaseConfig) {
  alert("config.js に firebaseConfig がありません。");
  throw new Error("Missing firebaseConfig in config.js");
}

const app = initializeApp(CFG.firebaseConfig);
const db = getDatabase(app);
const watchlistRef = ref(db, "cinepick_watchlist");

/* -----------------------------
 * DOM
 * ----------------------------- */
const tabSearchBtn = document.getElementById("tab-search");
const tabListBtn = document.getElementById("tab-list");
const searchScreen = document.getElementById("search-screen");
const listScreen = document.getElementById("list-screen");

const qInput = document.getElementById("q");
const btnSearch = document.getElementById("btn-search");
const searchResultDiv = document.getElementById("search-result");

const listAreaDiv = document.getElementById("list-area");

// Stats DOM
const statCount = document.getElementById("stat-count");
const statWant = document.getElementById("stat-want");
const statWatching = document.getElementById("stat-watching");
const statWatched = document.getElementById("stat-watched");
const statRate = document.getElementById("stat-rate");
const statAdd7 = document.getElementById("stat-add7");
const statAdd30 = document.getElementById("stat-add30");
const statMyAvg = document.getElementById("stat-myavg");
const statGenres = document.getElementById("stat-genres");
const statPriority = document.getElementById("stat-priority");

/* -----------------------------
 * State
 * ----------------------------- */
let tmdbConfig = null;
let genreMap = {};
let watchlist = [];
const seenKeys = new Set();

const TMDB_BASE = "https://api.themoviedb.org/3";

/* -----------------------------
 * Tabs
 * ----------------------------- */
function showSearch() {
  searchScreen.style.display = "block";
  listScreen.style.display = "none";
  tabSearchBtn.classList.add("nav-tab-active");
  tabListBtn.classList.remove("nav-tab-active");
}
function showList() {
  searchScreen.style.display = "none";
  listScreen.style.display = "block";
  tabSearchBtn.classList.remove("nav-tab-active");
  tabListBtn.classList.add("nav-tab-active");
  renderWatchlist();
  updateStats();
}

tabSearchBtn.addEventListener("click", showSearch);
tabListBtn.addEventListener("click", showList);

/* -----------------------------
 * TMDB auth + GET
 * ----------------------------- */
function getAuth() {
  const readTokenRaw = normalizeToken(CFG.TMDB_READ_TOKEN);
  const apiKeyRaw = normalizeToken(CFG.TMDB_API_KEY);

  if (readTokenRaw) {
    const token = readTokenRaw.startsWith("Bearer ") ? readTokenRaw.slice(7).trim() : readTokenRaw;
    return { mode: "bearer", value: token };
  }
  if (apiKeyRaw) return { mode: "apikey", value: apiKeyRaw };
  return { mode: "none", value: "" };
}

async function tmdbGet(path, params = {}) {
  const url = new URL(`${TMDB_BASE}${path}`);
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));

  const auth = getAuth();
  const headers = { Accept: "application/json" };

  if (auth.mode === "bearer") {
    headers.Authorization = `Bearer ${auth.value}`;
  } else if (auth.mode === "apikey") {
    url.searchParams.set("api_key", auth.value);
  } else {
    throw new Error("TMDB_READ_TOKEN または TMDB_API_KEY が config.js に設定されていません。");
  }

  const res = await fetch(url.toString(), { method: "GET", headers });
  const textBody = await res.text().catch(() => "");

  if (!res.ok) {
    console.error("[TMDB] HTTP error:", res.status, res.statusText, textBody);
    throw new Error(`TMDB Error ${res.status}`);
  }
  return textBody ? JSON.parse(textBody) : {};
}

function posterUrl(posterPath) {
  if (!posterPath) return "";
  const base = tmdbConfig?.images?.secure_base_url || "https://image.tmdb.org/t/p/";
  const sizes = tmdbConfig?.images?.poster_sizes || [];
  const size = sizes.includes("w342") ? "w342" : (sizes.includes("w300") ? "w300" : "original");
  return `${base}${size}${posterPath}`;
}

/* -----------------------------
 * Bootstrap TMDB
 * ----------------------------- */
async function bootstrapTmdb() {
  try {
    const [conf, genres] = await Promise.all([
      tmdbGet("/configuration"),
      tmdbGet("/genre/movie/list", { language: "ja-JP" }),
    ]);

    tmdbConfig = conf || null;
    genreMap = Object.fromEntries(((genres && genres.genres) || []).map((g) => [g.id, g.name]));

    console.log("[TMDB] bootstrap OK", {
      authMode: getAuth().mode,
      genreCount: Object.keys(genreMap).length,
    });
  } catch (e) {
    console.error(e);
    alert("TMDB初期化に失敗しました。config.js の TMDB_READ_TOKEN（本物の長いトークン）を設定してください。");
  }
}
bootstrapTmdb();

/* -----------------------------
 * Search
 * ----------------------------- */
btnSearch.addEventListener("click", searchMovies);
qInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") searchMovies();
});

async function searchMovies() {
  const q = qInput.value.trim();
  if (!q) {
    alert("検索キーワードを入力してください。");
    return;
  }

  searchResultDiv.innerHTML = "";
  const loading = document.createElement("p");
  loading.className = "small";
  loading.textContent = "検索中...";
  searchResultDiv.appendChild(loading);

  try {
    const data = await tmdbGet("/search/movie", {
      query: q,
      language: "ja-JP",
      include_adult: "false",
      page: "1",
    });
    renderSearchResults(Array.isArray(data.results) ? data.results : []);
  } catch (e) {
    console.error(e);
    searchResultDiv.innerHTML = "";
    alert("検索に失敗しました。Console を確認してください。");
  }
}

function renderSearchResults(movies) {
  searchResultDiv.innerHTML = "";

  if (!movies.length) {
    const p = document.createElement("p");
    p.className = "small";
    p.textContent = "該当する映画がありません。";
    searchResultDiv.appendChild(p);
    return;
  }

  movies.forEach((m) => {
    const card = document.createElement("article");
    card.className = "movie";

    const img = document.createElement("img");
    img.alt = m.title || "poster";
    img.src = posterUrl(m.poster_path) || "";
    card.appendChild(img);

    const body = document.createElement("div");
    body.className = "body";

    const titleEl = document.createElement("div");
    titleEl.className = "title";
    text(titleEl, m.title || "(no title)");

    const meta = document.createElement("div");
    meta.className = "meta";

    const releaseEl = document.createElement("span");
    text(releaseEl, m.release_date || "-");

    const voteEl = document.createElement("span");
    text(voteEl, `★ ${safeNumber(m.vote_average).toFixed(1)}`);

    meta.appendChild(releaseEl);
    meta.appendChild(voteEl);

    const btns = document.createElement("div");
    btns.className = "btns";

    const addBtn = document.createElement("button");
    addBtn.className = "btn-add";
    addBtn.type = "button";
    addBtn.textContent = "マイリストに追加";
    addBtn.addEventListener("click", () => addToWatchlist(m));

    btns.appendChild(addBtn);

    body.appendChild(titleEl);
    body.appendChild(meta);
    body.appendChild(btns);

    card.appendChild(body);
    searchResultDiv.appendChild(card);
  });
}

/* -----------------------------
 * Add to watchlist
 * ----------------------------- */
async function addToWatchlist(movie) {
  if (!movie || !movie.id) {
    alert("追加対象の映画データが不正です。");
    return;
  }

  const memo = (prompt("メモ（任意）を入力してください。空でもOK") ?? "").trim();

  const priorityRaw = prompt("優先度 1〜5（数字）", "3") ?? "3";
  const priority = Math.min(5, Math.max(1, safeNumber(priorityRaw, 3)));

  const item = {
    tmdbId: movie.id,
    title: movie.title || "",
    posterPath: movie.poster_path || "",
    releaseDate: movie.release_date || "",
    voteAvg: safeNumber(movie.vote_average, 0),
    genreIds: Array.isArray(movie.genre_ids) ? movie.genre_ids : [],
    memo,
    createdAt: Date.now(),

    status: "want",
    priority,
    myRating: null,
    watchedAt: null,
    watchedComment: ""
  };

  try {
    const newRef = push(watchlistRef);
    await set(newRef, item);
    alert("マイリストに追加しました。");
  } catch (e) {
    console.error(e);
    alert("追加に失敗しました。Console を確認してください。");
  }
}

/* -----------------------------
 * Firebase realtime
 * ----------------------------- */
onChildAdded(watchlistRef, (snapshot) => {
  const key = snapshot.key;
  const data = snapshot.val();
  if (!key || seenKeys.has(key)) return;

  seenKeys.add(key);
  watchlist.push({ key, ...data });

  if (listScreen.style.display !== "none") {
    renderWatchlist();
    updateStats();
  }
});

onChildChanged(watchlistRef, (snapshot) => {
  const key = snapshot.key;
  const data = snapshot.val();
  if (!key) return;

  watchlist = watchlist.map((x) => (x.key === key ? { key, ...data } : x));

  if (listScreen.style.display !== "none") {
    renderWatchlist();
    updateStats();
  }
});

onChildRemoved(watchlistRef, (snapshot) => {
  const key = snapshot.key;
  if (!key) return;

  seenKeys.delete(key);
  watchlist = watchlist.filter((x) => x.key !== key);

  if (listScreen.style.display !== "none") {
    renderWatchlist();
    updateStats();
  }
});

/* -----------------------------
 * Render watchlist (status color + watched inputs)
 * ----------------------------- */
function renderWatchlist() {
  listAreaDiv.innerHTML = "";

  if (!watchlist.length) {
    const p = document.createElement("p");
    p.className = "small";
    p.textContent = "まだ何も登録されていません。";
    listAreaDiv.appendChild(p);
    return;
  }

  const sorted = watchlist
    .slice()
    .sort((a, b) => (safeNumber(b.createdAt) - safeNumber(a.createdAt)));

  sorted.forEach((item) => {
    const card = document.createElement("article");
    card.className = "movie";

    const img = document.createElement("img");
    img.alt = item.title || "poster";
    img.src = posterUrl(item.posterPath) || "";
    card.appendChild(img);

    const body = document.createElement("div");
    body.className = "body";

    // Title row + status badge
    const titleRow = document.createElement("div");
    titleRow.style.display = "flex";
    titleRow.style.alignItems = "center";
    titleRow.style.justifyContent = "space-between";
    titleRow.style.gap = "8px";

    const titleEl = document.createElement("div");
    titleEl.className = "title";
    text(titleEl, item.title || "(no title)");

    const statusBadge = document.createElement("span");

    titleRow.appendChild(titleEl);
    titleRow.appendChild(statusBadge);

    const meta = document.createElement("div");
    meta.className = "meta";

    const releaseEl = document.createElement("span");
    text(releaseEl, item.releaseDate || "-");

    const voteEl = document.createElement("span");
    text(voteEl, `TMDB ★ ${safeNumber(item.voteAvg).toFixed(1)}`);

    meta.appendChild(releaseEl);
    meta.appendChild(voteEl);

    const genreLine = document.createElement("div");
    genreLine.className = "small";
    const genreText = (item.genreIds || [])
      .map((id) => genreMap[id])
      .filter(Boolean)
      .slice(0, 3)
      .join(" / ");
    text(genreLine, genreText || "ジャンル不明");

    const memoLine = document.createElement("div");
    memoLine.className = "small muted";
    text(memoLine, item.memo || "");

    // Controls: status / priority
    const controls = document.createElement("div");
    controls.className = "control-row";

    const statusSelect = document.createElement("select");
    const statusOptions = [
      { v: "want", label: "観たい" },
      { v: "watching", label: "途中" },
      { v: "watched", label: "観た" },
    ];
    statusOptions.forEach((o) => {
      const opt = document.createElement("option");
      opt.value = o.v;
      opt.textContent = `ステータス：${o.label}`;
      statusSelect.appendChild(opt);
    });
    statusSelect.value = item.status || "want";

    const prioritySelect = document.createElement("select");
    for (let p = 5; p >= 1; p--) {
      const opt = document.createElement("option");
      opt.value = String(p);
      opt.textContent = `優先度：${p}`;
      prioritySelect.appendChild(opt);
    }
    prioritySelect.value = String(safeNumber(item.priority, 3));

    controls.appendChild(statusSelect);
    controls.appendChild(prioritySelect);

    // Controls: myRating / watched date
    const extra = document.createElement("div");
    extra.className = "control-row";

    const ratingSelect = document.createElement("select");
    const r0 = document.createElement("option");
    r0.value = "";
    r0.textContent = "自分評価：未設定";
    ratingSelect.appendChild(r0);
    for (let r = 5; r >= 1; r--) {
      const opt = document.createElement("option");
      opt.value = String(r);
      opt.textContent = `自分評価：${r}`;
      ratingSelect.appendChild(opt);
    }
    ratingSelect.value = item.myRating == null ? "" : String(item.myRating);

    const watchedDate = document.createElement("input");
    watchedDate.type = "date";
    watchedDate.value = toDateInputValue(item.watchedAt);
    watchedDate.title = "観た日";

    extra.appendChild(ratingSelect);
    extra.appendChild(watchedDate);

    // Watched comment
    const watchedComment = document.createElement("textarea");
    watchedComment.rows = 3;
    watchedComment.placeholder = "観た感想・コメント（任意）";
    watchedComment.value = String(item.watchedComment || "");

    // Enable/disable based on status
    const isWatched = (statusSelect.value === "watched");
    ratingSelect.disabled = !isWatched;
    watchedDate.disabled = !isWatched;
    watchedComment.disabled = !isWatched;

    // Apply status color (card + badge + select)
    applyStatusClasses({ card, statusSelect, statusBadge }, statusSelect.value);

    // Buttons
    const btns = document.createElement("div");
    btns.className = "btns";

    const delBtn = document.createElement("button");
    delBtn.className = "btn-del";
    delBtn.type = "button";
    delBtn.textContent = "削除";

    delBtn.addEventListener("click", async () => {
      if (!confirm("削除しますか？")) return;
      try {
        await remove(ref(db, `cinepick_watchlist/${item.key}`));
      } catch (e) {
        console.error(e);
        alert("削除に失敗しました。Console を確認してください。");
      }
    });

    btns.appendChild(delBtn);

    // Update handlers
    statusSelect.addEventListener("change", async () => {
      const newStatus = statusSelect.value;

      // UI first
      applyStatusClasses({ card, statusSelect, statusBadge }, newStatus);

      const patch = { status: newStatus };

      const nowWatched = (newStatus === "watched");
      ratingSelect.disabled = !nowWatched;
      watchedDate.disabled = !nowWatched;
      watchedComment.disabled = !nowWatched;

      // watched にした瞬間、未設定なら今日を入れる（ユーザーは後で date input で変更可能）
      if (nowWatched && !item.watchedAt) {
        patch.watchedAt = Date.now();
      }

      try {
        await update(ref(db, `cinepick_watchlist/${item.key}`), patch);
      } catch (e) {
        console.error(e);
        alert("更新に失敗しました。Console を確認してください。");
      }
    });

    prioritySelect.addEventListener("change", async () => {
      const p = safeNumber(prioritySelect.value, 3);
      try {
        await update(ref(db, `cinepick_watchlist/${item.key}`), { priority: p });
      } catch (e) {
        console.error(e);
        alert("更新に失敗しました。Console を確認してください。");
      }
    });

    ratingSelect.addEventListener("change", async () => {
      const v = ratingSelect.value;
      const myRating = v === "" ? null : safeNumber(v, null);

      try {
        await update(ref(db, `cinepick_watchlist/${item.key}`), { myRating });
      } catch (e) {
        console.error(e);
        alert("自分評価の更新に失敗しました。Console を確認してください。");
      }
    });

    watchedDate.addEventListener("change", async () => {
      const ts = fromDateInputValue(watchedDate.value);
      try {
        await update(ref(db, `cinepick_watchlist/${item.key}`), { watchedAt: ts });
      } catch (e) {
        console.error(e);
        alert("観た日の更新に失敗しました。Console を確認してください。");
      }
    });

    const saveWatchedComment = debounce(async () => {
      try {
        await update(ref(db, `cinepick_watchlist/${item.key}`), {
          watchedComment: watchedComment.value.trim()
        });
      } catch (e) {
        console.error(e);
        alert("観たコメントの更新に失敗しました。Console を確認してください。");
      }
    }, 500);

    watchedComment.addEventListener("input", () => {
      saveWatchedComment();
    });

    // Build card
    body.appendChild(titleRow);
    body.appendChild(meta);
    body.appendChild(genreLine);
    if (item.memo) body.appendChild(memoLine);

    body.appendChild(controls);
    body.appendChild(extra);
    body.appendChild(watchedComment);
    body.appendChild(btns);

    card.appendChild(body);
    listAreaDiv.appendChild(card);
  });
}

/* -----------------------------
 * Meaningful stats
 * ----------------------------- */
function updateStats() {
  const count = watchlist.length;
  text(statCount, count);

  const statusCount = { want: 0, watching: 0, watched: 0 };
  const pr = { 1:0, 2:0, 3:0, 4:0, 5:0 };

  const now = Date.now();
  const last7 = now - 7 * 24 * 60 * 60 * 1000;
  const last30 = now - 30 * 24 * 60 * 60 * 1000;
  let add7 = 0;
  let add30 = 0;

  let mySum = 0;
  let myCnt = 0;

  const genreCount = {};

  watchlist.forEach((x) => {
    const s = x.status || "want";
    if (statusCount[s] == null) statusCount.want++;
    else statusCount[s]++;

    const createdAt = safeNumber(x.createdAt, 0);
    if (createdAt >= last7) add7++;
    if (createdAt >= last30) add30++;

    const p = safeNumber(x.priority, 3);
    if (p >= 1 && p <= 5) pr[p] = (pr[p] || 0) + 1;

    if ((x.status || "") === "watched" && x.myRating != null) {
      mySum += safeNumber(x.myRating, 0);
      myCnt++;
    }

    (x.genreIds || []).forEach((id) => {
      const name = genreMap[id];
      if (!name) return;
      genreCount[name] = (genreCount[name] || 0) + 1;
    });
  });

  text(statWant, statusCount.want);
  text(statWatching, statusCount.watching);
  text(statWatched, statusCount.watched);

  const rate = count === 0 ? 0 : (statusCount.watched / count) * 100;
  text(statRate, `${rate.toFixed(1)}%`);

  text(statAdd7, add7);
  text(statAdd30, add30);

  text(statMyAvg, myCnt === 0 ? "-" : (mySum / myCnt).toFixed(2));

  const topGenres = Object.entries(genreCount)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([name, n]) => `${name}(${n})`)
    .join(", ");
  text(statGenres, topGenres || "-");

  text(statPriority, `${pr[5]||0}-${pr[4]||0}-${pr[3]||0}-${pr[2]||0}-${pr[1]||0}`);
}
