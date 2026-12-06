# 📡 TailWatch — Solana Long-Tail Survival Radar

**Built for the Long Tail Hackathon (Superteam Earn × CoinGecko API) — Analytics, Data & Media track.**

Thousands of Solana pools are born every day, and most die within hours. The tools that surface them are raw DEX screeners: walls of numbers, zero judgement. **TailWatch watches the newest Solana pools the moment the CoinGecko API sees them and answers one question per token, in plain language: is this thing alive, tradeable, and worth a second look — or already a ghost?**

🔗 **Live demo:** https://gepewe1.github.io/tailwatch/ _(GitHub Pages — link goes live when the repo is published)_
🎥 **Demo video:** _(to be added before submission)_

## What it does

- **Survival Score (0–100) for every new pool**, computed only from CoinGecko onchain data, with the full formula printed in the app: liquidity depth (30), turnover health (20), two-sided flow (20), trader breadth (15), maturity (10), volatility sanity (5). Verdicts: Alive & kicking / Fighting / Fading / Ghost.
- **Plain-English risk flags** that name the traps raw screeners hide: 👻 ghost liquidity, 🚪 one-way door (buys but zero sells), 🌀 wash-like churn, 🚀 parabolic candles, 🐋 concentrated flow, 💤 went quiet — plus ✅ two-sided market when a pool is healthy.
- **The Long-Tail Funnel** — the shareable insight: of the newest pools tracked, what % are already ghosts, how many crossed $10k / $50k / $100k of liquidity, and the median new-pool liquidity. The long tail, quantified live.
- **Survival by birthplace** — the funnel split per DEX/launchpad (pools born, ghost rate, median liquidity, % fighting or better) with an auto-written takeaway. First snapshot's headline: *Pump.fun is the long tail's factory — 35 of the 40 newest pools, 40% already ghosts, median liquidity $1.3k.*
- **Holder & security signals (CoinGecko Analyst data)** — for the top pools: holder count and top-10 wallet share, GeckoTerminal GT score, mint/freeze authority, honeypot flag and developer holding, baked into the snapshot by `scripts/enrich-snapshot.py` (or fetched live when a visitor sets a pro key). They drive extra flags — 🎯 whale grip, 🖨️ mint authority live, 🧊 freeze authority live, 🌐 broad holder base — and a "Holders & security" section in every enriched pool's drawer, with a log-scaled holder-breadth meter.
- **Auto-written Radar Brief + copy-ready X post**, generated from the same live numbers (every claim traces to the data on the page).
- **Detail drawer per pool**: score breakdown, activity by time window (volume, buys, sells, unique traders, price change), addresses, and Solscan / GeckoTerminal links.
- **Watchlist** (local, no account), filters by DEX / liquidity / verdict, sorting by score, age, volume or momentum, and trending-pool overlay.

## How CoinGecko API is used

All market data comes from the CoinGecko API. The app works **with no key at all** on the public API, and accepts an optional demo/pro key (stored only in the visitor's browser) for higher rate limits.

| Endpoint | Used for |
| --- | --- |
| `GET /onchain/networks/solana/new_pools` (pages 1–2) | The radar population: the newest Solana pools, with reserves, volume, transactions and price changes per window |
| `GET /onchain/networks/solana/trending_pools` | Trending overlay, marked 🔥 |
| `GET /simple/price?ids=solana` | SOL price + 24h change in the header and brief |
| `GET /onchain/networks/solana/tokens/{address}/info` (Analyst) | Holder count & top-10 distribution, GT score, mint/freeze authority, honeypot flag, dev holding — for the snapshot's top 25 pools, via `scripts/enrich-snapshot.py`; also fetched live in-browser when a visitor sets a pro key |

Responses are cached in `localStorage` for 5 minutes to respect rate limits. If the API is unreachable or rate-limited, the app falls back to `snapshot.json` — a real API snapshot regenerated any time with `scripts/fetch-snapshot.py` — and says so in the status chip. CoinGecko is attributed in the header, funnel, brief and footer, per the CoinGecko attribution guide.

## How Solana is used

TailWatch is built entirely on **Solana onchain data**: every pool, token, DEX (Pump.fun, Raydium, Meteora, Orca, …), reserve, trade and trader count it shows is a Solana mainnet pool served by CoinGecko's onchain API (`network = solana`). Detail views deep-link to the pool and token on Solscan and GeckoTerminal for on-chain verification.

## Run it

No build step, no dependencies, no backend:

```bash
# any static server works, e.g.
python3 -m http.server 8000 --directory app
# open http://localhost:8000
```

Or just deploy the `app/` folder to GitHub Pages / any static host.

Optional: regenerate the offline snapshot (a CoinGecko Analyst key in `.env` raises rate limits and unlocks enrichment; see `.env.example`):

```bash
python3 scripts/fetch-snapshot.py    # refresh pool data into app/snapshot.json
python3 scripts/enrich-snapshot.py   # add Analyst holder/security data for the top pools
```

## Screenshots

![The Long-Tail Funnel and the auto-written Radar Brief](screenshots/1-funnel-brief.png)

![Survival by birthplace — per-DEX ghost rates and median liquidity](screenshots/2-dex-panel.png)

![The radar — survival scores, risk flags and holder lines per pool](screenshots/3-radar.png)

![Pool drawer — score breakdown plus the Holders & security section](screenshots/4-token-drawer.png)

## Demo video (≤ 3 min) — script outline

Narration throughout, with a low ambient backsong under it (music dips under speech, lifts in the pauses). Shot on the live demo:

| Time | Visual | Narration gist |
| --- | --- | --- |
| 0:00–0:20 | Header + funnel | "Thousands of Solana pools are born every day. Most die within hours. This is TailWatch — it measures that, live." Read the ghost % off the funnel. |
| 0:20–0:50 | Funnel + Radar Brief | Walk the funnel numbers (ghosts, $10k/$100k crossings, median liquidity); show the auto-written brief and the Copy X post button. |
| 0:50–1:20 | Birthplace panel | The per-DEX split and its takeaway line — where a pool is born predicts how long it lives. |
| 1:20–2:00 | Radar cards | Scroll the radar: survival score ring, the formula is printed in the app; point at flags (one-way door, wash-like churn). |
| 2:00–2:40 | Token drawer | Open an enriched pool: score breakdown, then Holders & security — holder breadth, top-10 share, mint-authority warning. |
| 2:40–3:00 | Method section + footer | "Every number on this page comes from the CoinGecko API, keyless. The code is open — run it from the README." |

## What was built during the hackathon

Everything — TailWatch was created from scratch for the Long Tail Hackathon (build window 1–15 Dec 2026): concept, scoring model, UI, snapshot pipeline and this README.

## Roadmap (post-v2)

- Multi-day survival tracking: follow each pool across days and publish the real survival curve of the long tail
- Onchain megafilter discovery beyond new pools (Analyst endpoint)
- An embeddable funnel widget for writers

## License

MIT. Not financial advice — an analytics toy for reading the long tail.
