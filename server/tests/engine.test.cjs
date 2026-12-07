"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { runRustCli } = require("../src/rustEngine.cjs");
const { getLiveMarketFeeds } = require("../src/pythSolana.cjs");
const { fetchLiveDevnetMarkets } = require("../src/pmAmmBridge.cjs");
const { startServer } = require("../src/index.cjs");

test("Rust basisshield-cli Mode A (Perp Shield) computes strict bounded drawdown", () => {
  const plan = runRustCli("shield", {
    side: "long",
    size: 20,
    entry: 62.26,
    mark: 62.26,
    collateral: 250,
    strike: 56.0,
    pool_usdc: 500,
    pool_prob: 0.72,
    max_dd_pct: 50,
  });
  assert.equal(plan.engine, "basisshield-core-rs");
  assert.equal(plan.swapDirection, "usdcToNo");
  assert.ok(plan.shieldedEquityAtLiq >= plan.unhedgedEquityAtLiq);
  assert.ok(plan.boundedDrawdownPct <= 50.05);
  assert.equal(plan.payoffCurve.length, 41);
});

test("Rust basisshield-cli Mode B (LP LVR Hedge) returns finite delta hedge", () => {
  const lp = runRustCli("lp-hedge", {
    pool_usdc: 1000,
    pool_prob: 0.65,
    lp_share: 0.25,
    spot: 62.26,
    strike: 58.0,
    vol: 0.85,
  });
  assert.equal(lp.engine, "basisshield-core-rs");
  assert.ok(Number.isFinite(lp.recommendedPerpHedgeBase));
  assert.ok(lp.d2vDp2 < 0);
  assert.ok(lp.dailyLvrBleedUsd > 0);
});

test("Live Solana Devnet Pyth PriceUpdateV2 bytes decode identically in JS and Rust CLI", async () => {
  const feeds = await getLiveMarketFeeds(true);
  assert.ok(feeds.assets.SOL && feeds.assets.BTC && feeds.assets.ETH);
  const sol = feeds.assets.SOL;
  assert.ok(sol.pythPrice > 5 && sol.pythPrice < 2000);
  assert.ok(sol.rawAccountHex && sol.rawAccountHex.length >= 266);

  const rustOut = runRustCli("oracle-verify", {
    account_hex: sol.rawAccountHex,
    strike: sol.pythPrice * 0.85,
    end_ts: sol.pythPublishTime - 10,
    ref_mark: sol.pythPrice,
    now_ts: sol.pythPublishTime + 5,
  });
  assert.ok(Math.abs(rustOut.priceUsd - sol.pythPrice) < 1e-4);
  assert.equal(rustOut.verdict, "RESOLVE_YES");

  // Stale feed injection must trigger Rust circuit breaker!
  const staleOut = runRustCli("oracle-verify", {
    account_hex: sol.rawAccountHex,
    strike: sol.pythPrice * 0.85,
    end_ts: sol.pythPublishTime - 10,
    ref_mark: sol.pythPrice,
    now_ts: sol.pythPublishTime + 500,
    max_age: 60,
  });
  assert.equal(staleOut.verdict, "HOLD_STALE_FEED");
});

test("Live Solana Devnet PREDICT pm-AMM markets fetch works", async () => {
  const data = await fetchLiveDevnetMarkets(true);
  assert.equal(data.programId, "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
  assert.ok(Array.isArray(data.markets));
  assert.ok(data.markets.length >= 1, "Expected at least 1 active Devnet pm-AMM market");
});

test("HTTP API server responds cleanly across /api/health, /api/feeds, /api/shield/plan, /api/oracle/audit", async () => {
  const server = await startServer(0, "127.0.0.1");
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const h = await (await fetch(`${baseUrl}/api/health`)).json();
    assert.equal(h.ok, true);

    const f = await (await fetch(`${baseUrl}/api/feeds`)).json();
    assert.ok(f.assets.SOL.pythPrice > 0);

    const sh = await (
      await fetch(`${baseUrl}/api/shield/plan`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ side: "long", sizeBase: 20, entryPrice: 62.26, collateralUsd: 250, shieldStrike: 56 }),
      })
    ).json();
    assert.equal(sh.engine, "basisshield-core-rs");

    const oa = await (
      await fetch(`${baseUrl}/api/oracle/audit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ asset: "SOL", simulateExpired: true }),
      })
    ).json();
    assert.ok(oa.rustVerification && oa.rustVerification.priceUsd > 0);

    // Regression: strike-in-confidence-band must deterministically trip circuit breaker
    const cb = await (
      await fetch(`${baseUrl}/api/oracle/audit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ asset: "SOL", simulateExpired: true, simulateConfStraddle: true }),
      })
    ).json();
    assert.equal(cb.rustVerification.verdict, "HOLD_STRIKE_IN_CONF_BAND");

    // Regression: elapsedSecs = 0 must preserve t=0 (remainingLRatio = 1.0), not coerce to 86400
    const lpZero = await (
      await fetch(`${baseUrl}/api/lp/plan`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ poolUsdc: 1000, poolProbYes: 0.65, lpShare: 0.25, spot: 62.26, strike: 58.0, elapsedSecs: 0, durationSecs: 7 * 86400 }),
      })
    ).json();
    assert.ok(Math.abs(lpZero.remainingLRatio - 1.0) < 1e-4, `Expected remainingLRatio=1.0 at t=0, got ${lpZero.remainingLRatio}`);

    // Regression: 10x SOL Long on $57 strike must honestly detect liquidation-vs-strike basis gap
    const gapped = await (
      await fetch(`${baseUrl}/api/shield/plan`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ side: "long", sizeBase: 40.25, entryPrice: 62.10, markPrice: 62.10, collateralUsd: 250, shieldStrike: 57.0, poolUsdc: 75, poolProbYes: 0.63 }),
      })
    ).json();
    assert.equal(gapped.strikeCoversLiq, false);
    assert.equal(gapped.triggersAtStress, false);
    assert.ok(gapped.shieldedEquityAtLiq <= gapped.unhedgedEquityAtLiq + 1e-6);
  } finally {
    server.close();
  }
});
