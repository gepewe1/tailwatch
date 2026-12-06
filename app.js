"use strict";
/* TailWatch — Solana Long-Tail Survival Radar.
   Data: CoinGecko API (public, keyless by default; optional demo/pro key
   stored only in the visitor's localStorage). Fallback: snapshot.json. */

const $ = (s) => document.querySelector(s);
const CACHE_KEY = "tailwatch_cache_v1";
const KEY_STORE = "tailwatch_key_v1";
const WATCH_KEY = "tailwatch_watch_v1";
const CACHE_TTL = 5 * 60 * 1000;
const WINDOWS = ["m5", "m15", "m30", "h1", "h6", "h24"];

let state = { pools: [], sol: null, mode: "loading", fetchedAt: null };
let watchlist = new Set(JSON.parse(localStorage.getItem(WATCH_KEY) || "[]"));

/* ---------- helpers ---------- */
const num = (v) => (v === null || v === undefined || v === "" ? 0 : parseFloat(v));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
function fmtUsd(v) {
  if (!isFinite(v) || v === 0) return "$0";
  if (v >= 1e6) return "$" + (v / 1e6).toFixed(2) + "M";
  if (v >= 1e3) return "$" + (v / 1e3).toFixed(1) + "k";
  if (v >= 1) return "$" + v.toFixed(0);
  return "$" + v.toPrecision(2);
}
function fmtPrice(v) {
  if (!v) return "—";
  if (v >= 1) return "$" + v.toFixed(4);
  if (v >= 0.0001) return "$" + v.toFixed(6);
  return "$" + v.toExponential(2);
}
function fmtAge(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "just now";
  if (m < 60) return m + "m old";
  const h = Math.floor(m / 60);
  if (h < 24) return h + "h " + (m % 60) + "m old";
  return Math.floor(h / 24) + "d " + (h % 24) + "h old";
}
const pct = (v) => (v > 0 ? "+" : "") + (Math.round(v * 10) / 10) + "%";
function fmtCount(v) {
  if (v === null || v === undefined) return "—";
  if (v >= 1e6) return (v / 1e6).toFixed(1) + "M";
  if (v >= 1e4) return (v / 1e3).toFixed(1) + "k";
  return Math.round(v).toLocaleString("en-US");
}

/* ---------- scoring ---------- */
function scorePool(p) {
  const liq = p.reserve;
  const liqPts = clamp(30 * (Math.log10(Math.max(liq, 1)) - 2) / 3, 0, 30);

  const ratio = p.vol.h24 / Math.max(liq, 1);
  let turnPts;
  if (ratio < 0.05) turnPts = (ratio / 0.05) * 8;
  else if (ratio < 0.5) turnPts = 8 + ((ratio - 0.05) / 0.45) * 6;
  else if (ratio <= 10) turnPts = 14 + ((ratio - 0.5) / 9.5) * 6;
  else if (ratio <= 50) turnPts = 20 - ((ratio - 10) / 40) * 8;
  else turnPts = Math.max(4, 12 - Math.log10(ratio / 50) * 6);

  const buys = p.tx.h24.buys, sells = p.tx.h24.sells, total = buys + sells;
  let flowPts = 0;
  if (total > 0) {
    flowPts = (1 - Math.abs(buys - sells) / total) * 14;
    flowPts += sells >= 3 ? 6 : sells >= 1 ? 3 : 0;
  }
  flowPts = clamp(flowPts, 0, 20);

  const uniq = p.tx.h24.unique;
  const breadthPts = uniq > 0 ? clamp(15 * Math.log10(uniq) / Math.log10(200), 0, 15) : 0;

  const ageH = (Date.now() - p.createdAt) / 3600000;
  const matPts = 2 + 8 * clamp(ageH / 24, 0, 1);

  const v = Math.abs(p.chg.h1);
  const volPts = v < 20 ? 5 : v < 100 ? 4 : v < 300 ? 2.5 : v < 1000 ? 1 : 0;

  const total_pts = liqPts + turnPts + flowPts + breadthPts + matPts + volPts;
  return {
    total: Math.round(total_pts),
    parts: { "Liquidity depth": liqPts, "Turnover health": turnPts, "Two-sided flow": flowPts, "Trader breadth": breadthPts, "Maturity": matPts, "Volatility sanity": volPts },
    ratio,
  };
}

function verdict(score) {
  if (score >= 70) return ["alive", "🟢 Alive & kicking"];
  if (score >= 45) return ["fighting", "🟡 Fighting"];
  if (score >= 25) return ["fading", "🟠 Fading"];
  return ["ghost", "⚪ Ghost"];
}

function flagsFor(p) {
  const flags = [];
  const t24 = p.tx.h24, t1 = p.tx.h1;
  if (p.reserve < 1000) flags.push(["bad", "👻 Ghost liquidity", "Under $1k of reserves — any real sell walks the price to zero."]);
  if (t24.buys >= 10 && t24.sells === 0) flags.push(["bad", "🚪 One-way door", "Plenty of buys and zero sells. If you can't sell, it isn't a market."]);
  if (p.reserve > 0 && p.vol.h24 > 30 * p.reserve && t24.unique < 30) flags.push(["bad", "🌀 Wash-like churn", "Volume is >30× liquidity with few unique traders — flow may be manufactured."]);
  if (p.chg.h1 > 500) flags.push(["bad", "🚀 Parabolic", "Up >500% in an hour. Late entries fund early exits."]);
  if (t24.unique < 10 && t24.buys + t24.sells >= 20) flags.push(["bad", "🐋 Concentrated flow", "Fewer than 10 unique traders produced all this activity."]);
  if (t1.buys + t1.sells === 0 && (Date.now() - p.createdAt) > 3600000) flags.push(["bad", "💤 Went quiet", "No trades in the last hour."]);
  if (t24.buys > 0 && t24.sells > 0 && Math.min(t24.buys, t24.sells) / Math.max(1, t24.buys + t24.sells) >= 0.15)
    flags.push(["good", "✅ Two-sided market", "Healthy mix of buys and sells — exits exist."]);
  // Analyst token-info signals (present on enriched snapshots / pro-key live loads)
  const i = p.info;
  if (i) {
    if (i.top10_pct !== null && i.top10_pct !== undefined && i.top10_pct >= 70)
      flags.push(["bad", "🎯 Whale grip", `Top-10 wallets hold ${Math.round(i.top10_pct)}% of supply — a couple of exits can end this market.`]);
    if (i.mint_authority === "yes")
      flags.push(["bad", "🖨️ Mint authority live", "The mint authority is still active — new supply can be printed."]);
    if (i.freeze_authority === "yes")
      flags.push(["bad", "🧊 Freeze authority live", "The freeze authority can freeze token accounts — including yours."]);
    if (i.is_honeypot === "yes")
      flags.push(["bad", "🍯 Honeypot signals", "CoinGecko flags honeypot characteristics for this token."]);
    if (i.holders_count >= 500)
      flags.push(["good", "🌐 Broad holder base", `${fmtCount(i.holders_count)} holders — distribution is real, not one wallet and a dream.`]);
  }
  return flags;
}

/* ---------- data ---------- */
function normalize(raw, source) {
  const a = raw.attributes, rel = raw.relationships || {};
  const name = a.name || "? / SOL";
  const parts = name.split("/").map((s) => s.trim());
  const win = (obj) => Object.fromEntries(WINDOWS.map((w) => [w, num(obj?.[w])]));
  const tx = {};
  for (const w of WINDOWS) {
    const t = a.transactions?.[w] || {};
    tx[w] = { buys: t.buys || 0, sells: t.sells || 0, buyers: t.buyers || 0, sellers: t.sellers || 0, unique: t.unique_traders || 0 };
  }
  const p = {
    address: a.address,
    name,
    baseSymbol: parts[0] || "?",
    quoteSymbol: parts[1] || "",
    baseToken: (rel.base_token?.data?.id || "").replace("solana_", ""),
    dex: rel.dex?.data?.id || "unknown",
    createdAt: new Date(a.pool_created_at).getTime(),
    priceUsd: num(a.base_token_price_usd),
    fdv: num(a.fdv_usd),
    reserve: num(a.reserve_in_usd),
    vol: win(a.volume_usd),
    chg: win(a.price_change_percentage),
    tx,
    source,
  };
  const s = scorePool(p);
  p.score = s.total; p.parts = s.parts; p.ratio = s.ratio;
  p.verdict = verdict(p.score);
  p.info = (state.tokenInfo || {})[p.baseToken] || null;
  p.flags = flagsFor(p);
  return p;
}

function keySettings() {
  try { return JSON.parse(localStorage.getItem(KEY_STORE) || "null"); } catch { return null; }
}
function apiBase() {
  const k = keySettings();
  if (k?.type === "pro") return { base: "https://pro-api.coingecko.com/api/v3", headers: { "x-cg-pro-api-key": k.key } };
  if (k?.type === "demo") return { base: "https://api.coingecko.com/api/v3", headers: { "x-cg-demo-api-key": k.key } };
  return { base: "https://api.coingecko.com/api/v3", headers: {} };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function getJson(url, headers) {
  const r = await fetch(url, { headers });
  if (!r.ok) throw new Error("CoinGecko " + r.status);
  return r.json();
}
async function fetchLive() {
  const { base, headers } = apiBase();
  const out = {};
  out.new_pools_1 = await getJson(`${base}/onchain/networks/solana/new_pools?page=1`, headers);
  await sleep(1200);
  out.new_pools_2 = await getJson(`${base}/onchain/networks/solana/new_pools?page=2`, headers);
  await sleep(1200);
  out.trending_pools = await getJson(`${base}/onchain/networks/solana/trending_pools?page=1`, headers);
  await sleep(800);
  out.sol_price = await getJson(`${base}/simple/price?ids=solana&vs_currencies=usd&include_24hr_change=true`, headers).catch(() => null);
  return out;
}
function applyPayload(payload, mode) {
  state.tokenInfo = payload.token_info || {};
  const byAddr = new Map();
  const add = (list, source) => (list?.data || []).forEach((raw) => {
    const p = normalize(raw, source);
    const ex = byAddr.get(p.address);
    if (ex) { if (source === "trending") ex.source = "both"; }
    else byAddr.set(p.address, p);
  });
  add(payload.new_pools_1, "new"); add(payload.new_pools_2, "new"); add(payload.trending_pools, "trending");
  state.pools = [...byAddr.values()];
  state.sol = payload.sol_price?.solana || null;
  state.mode = mode;
  state.fetchedAt = payload.fetched_at ? new Date(payload.fetched_at) : new Date();
  renderAll();
  if (mode === "live") enrichLive(); // Analyst token-info, pro-key visitors only
}

/* Analyst token-info: same trimmed shape scripts/enrich-snapshot.py stores. */
function trimInfo(a) {
  const h = a.holders || {}, d = h.distribution_percentage || {}, det = a.gt_score_details || {}, lp = a.launchpad_details || {};
  const n = (v) => { const x = parseFloat(v); return isNaN(x) ? null : x; };
  return {
    holders_count: h.count ?? null,
    top10_pct: n(d.top_10),
    gt_score: a.gt_score ?? null,
    gt_holders: det.holders ?? null,
    mint_authority: a.mint_authority ?? null,
    freeze_authority: a.freeze_authority ?? null,
    is_honeypot: a.is_honeypot ?? null,
    dev_holding_pct: n(a.developer_holding_percentage),
    launchpad_graduation_pct: lp.graduation_percentage ?? null,
    launchpad_completed: lp.completed ?? null,
  };
}
async function enrichLive() {
  const k = keySettings();
  if (!k || k.type !== "pro") return;
  const targets = [...state.pools].sort((a, b) => b.reserve - a.reserve).slice(0, 15);
  let changed = false;
  for (const p of targets) {
    if (p.info || !p.baseToken) continue;
    try {
      const j = await getJson(`https://pro-api.coingecko.com/api/v3/onchain/networks/solana/tokens/${p.baseToken}/info`, { "x-cg-pro-api-key": k.key });
      const a = j?.data?.attributes;
      if (!a) continue;
      p.info = trimInfo(a);
      p.flags = flagsFor(p);
      changed = true;
    } catch { /* token-info is an enhancement; the radar works without it */ }
    await sleep(350);
  }
  if (changed) renderGrid();
}
async function loadData(force) {
  setStatus("Loading…", "");
  let cached = null;
  try { cached = JSON.parse(localStorage.getItem(CACHE_KEY) || "null"); } catch {}
  if (!force && cached && Date.now() - cached.ts < CACHE_TTL) { applyPayload(cached.payload, "cache"); return; }
  try {
    const payload = await fetchLive();
    try { localStorage.setItem(CACHE_KEY, JSON.stringify({ ts: Date.now(), payload })); } catch {}
    applyPayload(payload, "live");
  } catch (e) {
    if (cached) { applyPayload(cached.payload, "cache"); return; }
    try {
      const snap = await (await fetch("snapshot.json")).json();
      applyPayload(snap, "snapshot");
    } catch {
      setStatus("Could not load data — check connection and Refresh.", "snap");
      $("#grid").innerHTML = "";
    }
  }
}
function setStatus(text, cls) { const c = $("#statusChip"); c.textContent = text; c.className = "status-chip " + cls; }

/* ---------- rendering ---------- */
function renderAll() {
  // SOL chip
  if (state.sol) {
    $("#solPrice").textContent = "$" + state.sol.usd.toFixed(2);
    const ch = $("#solChange");
    ch.textContent = pct(state.sol.usd_24h_change);
    ch.className = state.sol.usd_24h_change >= 0 ? "up" : "down";
  }
  const t = state.fetchedAt ? state.fetchedAt.toLocaleTimeString() : "";
  if (state.mode === "live") setStatus("● Live · CoinGecko API · " + t, "live");
  else if (state.mode === "cache") setStatus("Cached · " + t + " · Refresh for live", "");
  else if (state.mode === "snapshot") setStatus("Snapshot · " + t + " (API rate-limited)", "snap");

  renderFunnel();
  renderDex();
  renderBrief();
  populateDex();
  renderGrid();
}

function newPools() { return state.pools.filter((p) => p.source === "new" || p.source === "both"); }

function renderFunnel() {
  const pools = newPools();
  const n = pools.length;
  const ghosts = pools.filter((p) => p.reserve < 500 || p.score < 25).length;
  const cross = (x) => pools.filter((p) => p.reserve >= x).length;
  const med = pools.length ? pools.map((p) => p.reserve).sort((a, b) => a - b)[Math.floor(pools.length / 2)] : 0;
  $("#fTotal").textContent = n;
  $("#fGhost").textContent = n ? Math.round((ghosts / n) * 100) + "%" : "–";
  $("#f10k").textContent = n ? cross(10000) + " (" + Math.round((cross(10000) / n) * 100) + "%)" : "–";
  $("#f50k").textContent = n ? cross(50000) + " (" + Math.round((cross(50000) / n) * 100) + "%)" : "–";
  $("#f100k").textContent = n ? cross(100000) + " (" + Math.round((cross(100000) / n) * 100) + "%)" : "–";
  $("#fMedian").textContent = fmtUsd(med);
  const tiers = [
    ["d-ghost", pools.filter((p) => p.reserve < 1000).length],
    ["d-thin", pools.filter((p) => p.reserve >= 1000 && p.reserve < 10000).length],
    ["d-mid", pools.filter((p) => p.reserve >= 10000 && p.reserve < 50000).length],
    ["d-deep", pools.filter((p) => p.reserve >= 50000).length],
  ];
  $("#funnelBar").innerHTML = tiers.map(([cls, c]) => `<i class="${cls}" style="width:${n ? (c / n) * 100 : 0}%"></i>`).join("");
  state.funnel = { n, ghosts, med, c10: cross(10000), c50: cross(50000), c100: cross(100000) };
}

/* ---------- per-DEX survival comparison ---------- */
function dexStats() {
  const groups = new Map();
  for (const p of newPools()) {
    if (!groups.has(p.dex)) groups.set(p.dex, []);
    groups.get(p.dex).push(p);
  }
  return [...groups.entries()].map(([dex, pools]) => {
    const n = pools.length;
    const ghosts = pools.filter((p) => p.reserve < 500 || p.score < 25).length;
    const med = pools.map((p) => p.reserve).sort((a, b) => a - b)[Math.floor(n / 2)];
    const alive = pools.filter((p) => p.score >= 45).length;
    return { dex, n, ghostPct: Math.round((ghosts / n) * 100), med, alivePct: Math.round((alive / n) * 100) };
  }).sort((a, b) => b.n - a.n);
}
function renderDex() {
  const el = $("#dexPanel");
  if (!el) return;
  const all = dexStats();
  const rows = all.slice(0, 6);
  const total = all.reduce((s, r) => s + r.n, 0);
  const maxN = rows.length ? rows[0].n : 1;
  el.innerHTML = rows.map((r) => `
    <div class="dexrow">
      <span class="dexname">${esc(r.dex)}</span>
      <div class="track"><div class="fill" style="width:${(r.n / maxN) * 100}%"></div></div>
      <span class="dexnums">${r.n} pools · ${r.ghostPct}% ghosts · median liq ${fmtUsd(r.med)} · ${r.alivePct}% fighting or better</span>
    </div>`).join("") || '<p class="tiny">Not enough data yet.</p>';
  const factory = rows[0];
  const deep = [...rows].filter((r) => r.n >= 3).sort((a, b) => b.med - a.med)[0];
  if (factory && deep && deep.dex !== factory.dex) {
    state.dexLine = `${factory.dex} births the most pools (${factory.n} tracked, ${factory.ghostPct}% already ghosts), but ${deep.dex}'s pools hold the median liquidity — ${fmtUsd(deep.med)} against ${fmtUsd(factory.med)}. Where a pool is born predicts how long it lives.`;
  } else if (factory && total > factory.n) {
    state.dexLine = `${factory.dex} is the long tail's factory: ${factory.n} of the ${total} tracked new pools, ${factory.ghostPct}% of them already ghosts, median liquidity just ${fmtUsd(factory.med)}.`;
  } else {
    state.dexLine = "";
  }
  const ins = $("#dexInsight");
  if (ins) ins.textContent = state.dexLine;
}

function briefAndPost() {
  const f = state.funnel; if (!f || !f.n) return ["", ""];
  const top = [...newPools()].sort((a, b) => b.score - a.score)[0];
  const solTxt = state.sol ? `SOL sits at $${state.sol.usd.toFixed(2)} (${pct(state.sol.usd_24h_change)} in 24h). ` : "";
  const ghostPct = Math.round((f.ghosts / f.n) * 100);
  const brief =
    `${solTxt}Of the ${f.n} newest Solana pools on the radar, ${ghostPct}% are already ghosts — under $500 of liquidity or a survival score below 25. ` +
    `Only ${f.c10} crossed $10k of liquidity, ${f.c50} reached $50k, and ${f.c100} made it past $100k. The median new pool holds just ${fmtUsd(f.med)} — ` +
    `that is the real shape of the long tail: thousands launch, a handful become markets. ` +
    (state.dexLine ? state.dexLine + " " : "") +
    (top ? `Strongest survivor right now: ${top.baseSymbol} (${top.name}) on ${top.dex}, survival score ${top.score}/100 with ${fmtUsd(top.reserve)} of liquidity.` : "");
  const post =
    `📡 TailWatch: of the ${f.n} newest Solana pools, ${ghostPct}% are already ghosts 👻\n` +
    `Only ${f.c10} crossed $10k liquidity · ${f.c100} past $100k · median new pool: ${fmtUsd(f.med)}\n` +
    (top ? `Top survivor: $${top.baseSymbol} — score ${top.score}/100\n` : "") +
    `Live long-tail radar, data @coingecko_api`;
  return [brief, post];
}
function renderBrief() {
  const [brief, post] = briefAndPost();
  $("#briefText").textContent = brief || "Not enough data yet.";
  $("#copyBrief").onclick = () => copyText(brief, $("#copyBrief"));
  $("#copyPost").onclick = () => copyText(post, $("#copyPost"));
}
async function copyText(text, btn) {
  try { await navigator.clipboard.writeText(text); const o = btn.textContent; btn.textContent = "Copied ✓"; setTimeout(() => (btn.textContent = o), 1400); }
  catch { window.prompt("Copy this:", text); }
}

function populateDex() {
  const sel = $("#dexFilter");
  const cur = sel.value;
  const dexes = [...new Set(state.pools.map((p) => p.dex))].sort();
  sel.innerHTML = '<option value="">All DEXes</option>' + dexes.map((d) => `<option value="${esc(d)}">${esc(d)}</option>`).join("");
  sel.value = dexes.includes(cur) ? cur : "";
}

function ringSvg(score) {
  const r = 26, c = 2 * Math.PI * r, off = c * (1 - score / 100);
  const col = score >= 70 ? "var(--green)" : score >= 45 ? "var(--yellow)" : score >= 25 ? "var(--orange)" : "var(--grey)";
  return `<svg class="score-ring" width="64" height="64" viewBox="0 0 64 64">
    <circle cx="32" cy="32" r="${r}" fill="none" stroke="#1f2b3a" stroke-width="6"/>
    <circle cx="32" cy="32" r="${r}" fill="none" stroke="${col}" stroke-width="6" stroke-linecap="round"
      stroke-dasharray="${c}" stroke-dashoffset="${off}" transform="rotate(-90 32 32)"/>
    <text x="32" y="38" text-anchor="middle" fill="var(--text)" font-size="17" font-weight="700">${score}</text></svg>`;
}

function momentumHtml(p) {
  const max = Math.max(60, ...WINDOWS.map((w) => Math.abs(p.chg[w])));
  return `<div class="momentum">` + WINDOWS.map((w) => {
    const v = p.chg[w];
    const h = clamp(Math.abs(v) / max, 0.04, 1) * 100;
    return `<div class="mb"><div class="track"><div class="fill" style="height:${h}%;background:${v >= 0 ? "var(--green)" : "var(--red)"}"></div></div><small>${w}</small></div>`;
  }).join("") + `</div>`;
}

function cardHtml(p) {
  const t = p.tx.h24, tot = t.buys + t.sells;
  const buyShare = tot ? (t.buys / tot) * 100 : 50;
  const watched = watchlist.has(p.address);
  return `<article class="pool" data-addr="${esc(p.address)}">
    <div class="pool-head">
      ${ringSvg(p.score)}
      <div class="pool-name">
        <div class="sym">${esc(p.baseSymbol)} <span class="verdict v-${p.verdict[0]}">${p.verdict[1]}</span></div>
        <div class="meta">${esc(p.dex)} · ${fmtAge(Date.now() - p.createdAt)}${p.source !== "new" ? " · 🔥 trending" : ""}</div>
        <div class="meta">${esc(p.name)}</div>
      </div>
      <button class="star ${watched ? "on" : ""}" data-star="${esc(p.address)}" title="Watch this pool">${watched ? "★" : "☆"}</button>
    </div>
    <div class="flags">${p.flags.map(([k, label]) => `<span class="flag ${k}">${label}</span>`).join("") || '<span class="flag">No flags raised</span>'}</div>
    ${p.info ? `<div class="infoline">${[
      p.info.holders_count ? `👥 ${fmtCount(p.info.holders_count)} holders` : "",
      p.info.top10_pct !== null && p.info.top10_pct !== undefined ? `top-10 hold ${Math.round(p.info.top10_pct)}%` : "",
      p.info.gt_score !== null && p.info.gt_score !== undefined ? `GT score ${Math.round(p.info.gt_score)}/100` : "",
    ].filter(Boolean).join(" · ")}</div>` : ""}
    <div class="kv">
      <div><b>${fmtUsd(p.reserve)}</b><span>liquidity</span></div>
      <div><b>${fmtUsd(p.vol.h24)}</b><span>volume 24h</span></div>
      <div><b>${p.ratio ? p.ratio.toFixed(1) + "×" : "—"}</b><span>turnover</span></div>
      <div><b>${fmtUsd(p.fdv)}</b><span>FDV</span></div>
    </div>
    <div class="pressure">
      <div class="bar"><div class="buy" style="width:${buyShare}%"></div></div>
      <div class="lbl"><span>🟢 ${t.buys} buys · ${t.unique} traders</span><span>🔴 ${t.sells} sells</span></div>
    </div>
    ${momentumHtml(p)}
  </article>`;
}

function filteredPools() {
  const q = $("#search").value.trim().toLowerCase();
  const dex = $("#dexFilter").value;
  const minLiq = num($("#liqFilter").value);
  const verdictF = $("#verdictFilter").value;
  const watchOnly = $("#watchOnly").checked;
  const inclTrend = $("#includeTrending").checked;
  let list = state.pools.filter((p) =>
    (inclTrend || p.source === "new") &&
    (!dex || p.dex === dex) &&
    p.reserve >= minLiq &&
    (!verdictF || p.verdict[0] === verdictF) &&
    (!watchOnly || watchlist.has(p.address)) &&
    (!q || p.name.toLowerCase().includes(q) || p.address.toLowerCase().includes(q) || p.baseToken.toLowerCase().includes(q))
  );
  const sort = $("#sortBy").value;
  const by = { score: (a, b) => b.score - a.score, new: (a, b) => b.createdAt - a.createdAt, liq: (a, b) => b.reserve - a.reserve, vol: (a, b) => b.vol.h24 - a.vol.h24, mom: (a, b) => b.chg.h1 - a.chg.h1 };
  return list.sort(by[sort] || by.score);
}

function renderGrid() {
  const list = filteredPools();
  $("#resultCount").textContent = list.length + " pools";
  $("#grid").innerHTML = list.map(cardHtml).join("");
  $("#emptyMsg").hidden = list.length > 0;
  document.querySelectorAll(".pool").forEach((el) => {
    el.addEventListener("click", (e) => {
      if (e.target.dataset.star) return;
      openDrawer(el.dataset.addr);
    });
  });
  document.querySelectorAll("[data-star]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const a = btn.dataset.star;
      watchlist.has(a) ? watchlist.delete(a) : watchlist.add(a);
      localStorage.setItem(WATCH_KEY, JSON.stringify([...watchlist]));
      renderGrid();
    });
  });
}

/* ---------- drawer ---------- */
function infoSection(p) {
  const i = p.info;
  if (!i) return "";
  const bar = (label, widthPct, val) => `<div class="rowb"><span>${label}</span><div class="track"><div class="fill" style="width:${clamp(widthPct, 0, 100)}%"></div></div><b>${val}</b></div>`;
  const breadth = i.holders_count ? clamp((100 * Math.log10(Math.max(i.holders_count, 1))) / 4, 0, 100) : 0;
  const auth = (v) => v === "yes" ? '<span class="down">⚠ yes — still active</span>' : v === "no" ? '<span class="up">✓ no</span>' : esc(v ?? "unknown");
  const rows = [
    ["Mint authority", auth(i.mint_authority)],
    ["Freeze authority", auth(i.freeze_authority)],
    ["Honeypot signal", i.is_honeypot === "yes" ? '<span class="down">⚠ yes</span>' : esc(i.is_honeypot ?? "unknown")],
  ];
  if (i.dev_holding_pct !== null && i.dev_holding_pct !== undefined) rows.push(["Developer holding", i.dev_holding_pct + "%"]);
  if (i.launchpad_graduation_pct !== null && i.launchpad_graduation_pct !== undefined)
    rows.push(["Launchpad graduation", Math.round(i.launchpad_graduation_pct) + "%" + (i.launchpad_completed ? " · graduated ✓" : "")]);
  return `
    <h3 style="margin:16px 0 4px">Holders &amp; security</h3>
    <div class="breakdown">
      ${i.holders_count ? bar("Holder breadth", breadth, fmtCount(i.holders_count)) : ""}
      ${i.top10_pct !== null && i.top10_pct !== undefined ? bar("Top-10 wallets", i.top10_pct, Math.round(i.top10_pct) + "%") : ""}
      ${i.gt_score !== null && i.gt_score !== undefined ? bar("GT score", i.gt_score, Math.round(i.gt_score) + "/100") : ""}
    </div>
    <table><tr><th>Check</th><th>Result</th></tr>${rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join("")}</table>
    <p class="tiny" style="font-size:12.5px">Holder breadth is log-scaled (10k holders = full bar). Holder &amp; security data: CoinGecko Analyst token-info endpoint — baked into the snapshot by <i>scripts/enrich-snapshot.py</i>, or fetched live when a pro key is set. GT score is GeckoTerminal's 0–100 token quality score.</p>`;
}

function openDrawer(addr) {
  const p = state.pools.find((x) => x.address === addr);
  if (!p) return;
  const rows = WINDOWS.map((w) => `<tr><td>${w}</td><td>${fmtUsd(p.vol[w])}</td><td>${p.tx[w].buys}</td><td>${p.tx[w].sells}</td><td>${p.tx[w].unique}</td><td class="${p.chg[w] >= 0 ? "up" : "down"}">${pct(p.chg[w])}</td></tr>`).join("");
  const parts = Object.entries(p.parts).map(([k, v]) => {
    const max = { "Liquidity depth": 30, "Turnover health": 20, "Two-sided flow": 20, "Trader breadth": 15, "Maturity": 10, "Volatility sanity": 5 }[k];
    return `<div class="rowb"><span>${k}</span><div class="track"><div class="fill" style="width:${(v / max) * 100}%"></div></div><b>${v.toFixed(1)}/${max}</b></div>`;
  }).join("");
  $("#drawer").innerHTML = `
    <button class="close" id="drawerClose">✕</button>
    <h2>${esc(p.baseSymbol)} <span class="verdict v-${p.verdict[0]}">${p.verdict[1]}</span></h2>
    <p class="sub">${esc(p.name)} · ${esc(p.dex)} · created ${new Date(p.createdAt).toLocaleString()} (${fmtAge(Date.now() - p.createdAt)})</p>
    <div class="kv">
      <div><b>${fmtPrice(p.priceUsd)}</b><span>price</span></div>
      <div><b>${fmtUsd(p.reserve)}</b><span>liquidity</span></div>
      <div><b>${fmtUsd(p.vol.h24)}</b><span>volume 24h</span></div>
      <div><b>${p.score}/100</b><span>survival score</span></div>
    </div>
    <h3 style="margin:16px 0 4px">Score breakdown</h3>
    <div class="breakdown">${parts}</div>
    <h3 style="margin:16px 0 4px">Flags</h3>
    ${p.flags.length ? p.flags.map(([k, label, why]) => `<p style="margin:6px 0"><span class="flag ${k}">${label}</span> <span class="tiny" style="font-size:13px">${esc(why)}</span></p>`).join("") : "<p class='tiny' style='font-size:13px'>No flags raised for this pool.</p>"}
    ${infoSection(p)}
    <h3 style="margin:16px 0 4px">Activity by window</h3>
    <table><tr><th>Window</th><th>Volume</th><th>Buys</th><th>Sells</th><th>Traders</th><th>Δ price</th></tr>${rows}</table>
    <p class="tiny" style="font-size:12.5px">For pools younger than a window, CoinGecko reports lifetime-to-date figures in that window.</p>
    <h3 style="margin:16px 0 4px">Addresses</h3>
    <p class="addr">Pool: ${esc(p.address)}<br>Token: ${esc(p.baseToken)}</p>
    <div class="row">
      <a class="btn" target="_blank" rel="noopener" href="https://solscan.io/account/${esc(p.address)}">Solscan pool</a>
      <a class="btn" target="_blank" rel="noopener" href="https://solscan.io/token/${esc(p.baseToken)}">Solscan token</a>
      <a class="btn" target="_blank" rel="noopener" href="https://www.geckoterminal.com/solana/pools/${esc(p.address)}">GeckoTerminal</a>
    </div>
    <p class="tiny">Data: CoinGecko API. Not financial advice.</p>`;
  $("#drawer").hidden = false;
  $("#drawerBackdrop").hidden = false;
  $("#drawerClose").onclick = closeDrawer;
}
function closeDrawer() { $("#drawer").hidden = true; $("#drawerBackdrop").hidden = true; }

/* ---------- wiring ---------- */
["search", "dexFilter", "liqFilter", "verdictFilter", "sortBy", "watchOnly", "includeTrending"].forEach((id) => {
  $("#" + id).addEventListener("input", renderGrid);
  $("#" + id).addEventListener("change", renderGrid);
});
$("#refreshBtn").addEventListener("click", () => loadData(true));
$("#drawerBackdrop").addEventListener("click", closeDrawer);
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeDrawer(); });
$("#keySave").addEventListener("click", () => {
  const key = $("#keyInput").value.trim();
  const type = document.querySelector('input[name="keyType"]:checked').value;
  if (key) localStorage.setItem(KEY_STORE, JSON.stringify({ key, type }));
  loadData(true);
});
$("#keyClear").addEventListener("click", () => {
  localStorage.removeItem(KEY_STORE);
  $("#keyInput").value = "";
  loadData(true);
});

loadData(false);
