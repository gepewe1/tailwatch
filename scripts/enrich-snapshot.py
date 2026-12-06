#!/usr/bin/env python3
"""Enrich app/snapshot.json with CoinGecko Analyst token-info data.

For the top pools in the snapshot (by reserve), fetches
GET /onchain/networks/solana/tokens/{address}/info from the Analyst
(pro) API — holder count and distribution, GT score, mint/freeze
authority, honeypot flag, developer holding, launchpad graduation —
and stores a trimmed copy under the snapshot's "token_info" key,
keyed by base-token address. The app surfaces these as holder-breadth
and security signals in the pool cards and detail drawer; without
them (keyless live mode) those sections simply don't render.

The API key is read from the environment or the project-root .env,
sent as x-cg-pro-api-key, and never printed or written to disk.

Usage: python3 scripts/enrich-snapshot.py [--top 25]
"""
import json
import os
import sys
import time
import urllib.request
from datetime import datetime, timezone

BASE = "https://pro-api.coingecko.com/api/v3"
ROOT = os.path.join(os.path.dirname(__file__), "..")
SNAP = os.path.join(ROOT, "app", "snapshot.json")


def load_key():
    key = os.environ.get("COINGECKO_API_KEY")
    if key:
        return key
    try:
        with open(os.path.join(ROOT, ".env")) as f:
            for line in f:
                line = line.strip()
                if line.startswith("COINGECKO_API_KEY="):
                    return line.split("=", 1)[1].strip() or None
    except OSError:
        pass
    return None


def num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def trim(attrs):
    holders = attrs.get("holders") or {}
    dist = holders.get("distribution_percentage") or {}
    details = attrs.get("gt_score_details") or {}
    launch = attrs.get("launchpad_details") or {}
    return {
        "holders_count": holders.get("count"),
        "top10_pct": num(dist.get("top_10")),
        "gt_score": attrs.get("gt_score"),
        "gt_holders": details.get("holders"),
        "mint_authority": attrs.get("mint_authority"),
        "freeze_authority": attrs.get("freeze_authority"),
        "is_honeypot": attrs.get("is_honeypot"),
        "dev_holding_pct": num(attrs.get("developer_holding_percentage")),
        "launchpad_graduation_pct": launch.get("graduation_percentage"),
        "launchpad_completed": launch.get("completed"),
    }


def main():
    top = 25
    if "--top" in sys.argv:
        top = int(sys.argv[sys.argv.index("--top") + 1])
    key = load_key()
    if not key:
        print("no COINGECKO_API_KEY found (env or .env) — cannot enrich", file=sys.stderr)
        sys.exit(1)
    headers = {
        "x-cg-pro-api-key": key,
        "Accept": "application/json",
        "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/126.0 Safari/537.36",
    }

    with open(SNAP) as f:
        snap = json.load(f)

    pools = {}
    for section in ("new_pools_1", "new_pools_2", "trending_pools"):
        for raw in (snap.get(section) or {}).get("data") or []:
            pools[raw["attributes"]["address"]] = raw
    ranked = sorted(
        pools.values(),
        key=lambda r: float(r["attributes"].get("reserve_in_usd") or 0),
        reverse=True,
    )
    tokens = []
    seen = set()
    for raw in ranked:
        tok = (raw.get("relationships", {}).get("base_token", {}).get("data", {}).get("id") or "")
        tok = tok.replace("solana_", "")
        if tok and tok not in seen:
            seen.add(tok)
            tokens.append(tok)
        if len(tokens) >= top:
            break

    info = {}
    failed = 0
    for tok in tokens:
        url = f"{BASE}/onchain/networks/solana/tokens/{tok}/info"
        req = urllib.request.Request(url, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                payload = json.loads(r.read().decode("utf-8"))
            info[tok] = trim(payload.get("data", {}).get("attributes", {}))
        except Exception as e:
            failed += 1
            print(f"ERR {tok[:8]}…: {e}", file=sys.stderr)
        time.sleep(0.35)  # Analyst allows 500 RPM; stay far under

    snap["token_info"] = info
    snap["enriched_at"] = datetime.now(timezone.utc).isoformat()
    with open(SNAP, "w") as f:
        json.dump(snap, f)
    with_holders = sum(1 for v in info.values() if v.get("holders_count"))
    print(f"enriched {len(info)} tokens ({with_holders} with holder data, {failed} failed) "
          f"-> {os.path.abspath(SNAP)}")


if __name__ == "__main__":
    main()
