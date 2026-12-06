#!/usr/bin/env python3
"""Fetch a real CoinGecko snapshot for TailWatch's offline fallback.

Writes app/snapshot.json with raw responses from the CoinGecko API
(new_pools x2 pages, trending_pools x1 page, SOL simple price).

Key handling: if COINGECKO_API_KEY is set in the environment or in the
project-root .env file, the Analyst (pro) API base is used with the
x-cg-pro-api-key header — the correct pairing for an Analyst key.
Without a key the public keyless base is used. The key is never printed
and never written to disk.

Safety: if every pool page fails, the existing snapshot is left
untouched instead of being overwritten with nulls.

Usage: python3 scripts/fetch-snapshot.py
"""
import json
import os
import sys
import time
import urllib.request
from datetime import datetime, timezone


def load_key():
    key = os.environ.get("COINGECKO_API_KEY")
    if key:
        return key
    env_path = os.path.join(os.path.dirname(__file__), "..", ".env")
    try:
        with open(env_path) as f:
            for line in f:
                line = line.strip()
                if line.startswith("COINGECKO_API_KEY="):
                    return line.split("=", 1)[1].strip() or None
    except OSError:
        pass
    return None


KEY = load_key()
if KEY:
    BASE = "https://pro-api.coingecko.com/api/v3"
    HEADERS = {"x-cg-pro-api-key": KEY}
    DELAY = 2
else:
    BASE = "https://api.coingecko.com/api/v3"
    HEADERS = {}
    DELAY = 7
HEADERS.update({
    # CoinGecko's public API rejects non-browser user agents with 401.
    "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/126.0 Safari/537.36",
    "Accept": "application/json",
})

ENDPOINTS = {
    "new_pools_1": "/onchain/networks/solana/new_pools?page=1",
    "new_pools_2": "/onchain/networks/solana/new_pools?page=2",
    "trending_pools": "/onchain/networks/solana/trending_pools?page=1",
    "sol_price": "/simple/price?ids=solana&vs_currencies=usd&include_24hr_change=true",
}


def fetch(path):
    req = urllib.request.Request(BASE + path, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read().decode("utf-8"))


def main():
    out = {"fetched_at": datetime.now(timezone.utc).isoformat(), "source": "CoinGecko API"}
    pool_ok = 0
    for name, path in ENDPOINTS.items():
        try:
            out[name] = fetch(path)
            n = len(out[name].get("data", [])) if isinstance(out[name], dict) else "?"
            if name != "sol_price" and isinstance(out[name], dict) and out[name].get("data"):
                pool_ok += 1
            print(f"ok  {name}: {n} rows")
        except Exception as e:  # keep going; partial snapshot still useful
            print(f"ERR {name}: {e}", file=sys.stderr)
            out[name] = None
        time.sleep(DELAY)  # be gentle with the rate limit
    dest = os.path.join(os.path.dirname(__file__), "..", "app", "snapshot.json")
    if pool_ok == 0:
        print("all pool pages failed — keeping existing snapshot untouched", file=sys.stderr)
        sys.exit(1)
    with open(dest, "w") as f:
        json.dump(out, f)
    print("wrote", os.path.abspath(dest))


if __name__ == "__main__":
    main()
