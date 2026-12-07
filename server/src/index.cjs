"use strict";

/**
 * BasisShield Local & Production API Server
 * Serves:
 *  - GET  /api/health
 *  - GET  /api/feeds              (Live Solana Devnet Pyth PriceUpdateV2 + Hyperliquid/OKX Funding + Kraken)
 *  - GET  /api/markets            (Live Solana Devnet PREDICT pm-AMM active markets)
 *  - GET  /api/devnet/receipts    (Verifiable Solana Devnet TX receipts & Solscan links)
 *  - POST /api/devnet/faucet      (Proxy to Predict Devnet Faucet for 1-tap Burner Wallet)
 *  - POST /api/shield/plan        (Mode A: Rust basisshield-cli Liquidation Armor solver)
 *  - POST /api/lp/plan            (Mode B: Rust basisshield-cli pm-AMM LP LVR Neutralizer)
 *  - POST /api/oracle/audit       (Mode C: Live Solana Devnet Pyth bytes -> Rust 4-layer circuit breaker)
 *  - Static frontend build from ../frontend/dist (if built)
 */

const http = require("http");
const fs = require("fs");
const path = require("path");
const { getLiveMarketFeeds } = require("./pythSolana.cjs");
const {
  fetchLiveDevnetMarkets,
  requestDevnetFaucet,
  loadReceipts,
  PROGRAM_ID,
  DEVNET_USDC_MINT,
} = require("./pmAmmBridge.cjs");
const { runRustCli, RUST_BIN } = require("./rustEngine.cjs");

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "127.0.0.1";
const FRONTEND_DIST = path.join(__dirname, "..", "..", "frontend", "dist");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

function sendJson(res, status, obj) {
  const payload = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 512 * 1024) {
        reject(new Error("Request body too large"));
      }
    });
    req.on("end", () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(new Error("Invalid JSON payload"));
      }
    });
    req.on("error", reject);
  });
}

function serveStatic(req, res, pathname) {
  if (!fs.existsSync(FRONTEND_DIST)) {
    return sendJson(res, 404, {
      error: "Frontend dist not built yet. Run npm run build in code/frontend.",
    });
  }
  const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  let fullPath = path.join(FRONTEND_DIST, rel);
  if (fullPath !== FRONTEND_DIST && !fullPath.startsWith(FRONTEND_DIST + path.sep)) {
    return sendJson(res, 403, { error: "Forbidden" });
  }
  if (!fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    fullPath = path.join(FRONTEND_DIST, "index.html");
  }
  const ext = path.extname(fullPath);
  res.writeHead(200, {
    "Content-Type": MIME[ext] || "application/octet-stream",
  });
  fs.createReadStream(fullPath).pipe(res);
}

async function handleRequest(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || "127.0.0.1"}`);
  const pathname = url.pathname;

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    });
    return res.end();
  }

  try {
    if (pathname === "/api/health" && req.method === "GET") {
      return sendJson(res, 200, {
        ok: true,
        service: "BasisShield Solana Perps x pm-AMM Engine",
        cluster: "devnet",
        pmAmmProgramId: PROGRAM_ID.toBase58(),
        collateralMint: DEVNET_USDC_MINT.toBase58(),
        rustEngineReady: fs.existsSync(RUST_BIN),
        timestamp: Math.floor(Date.now() / 1000),
      });
    }

    if (pathname === "/api/feeds" && req.method === "GET") {
      const force = url.searchParams.get("refresh") === "1";
      const data = await getLiveMarketFeeds(force);
      // Strip huge rawAccountHex from summary endpoint to keep payload crisp
      const slimAssets = {};
      for (const [k, v] of Object.entries(data.assets || {})) {
        const { rawAccountHex, ...rest } = v;
        slimAssets[k] = { ...rest, hasOnChainBytes: Boolean(rawAccountHex) };
      }
      return sendJson(res, 200, { ...data, assets: slimAssets });
    }

    if (pathname === "/api/markets" && req.method === "GET") {
      const force = url.searchParams.get("refresh") === "1";
      const data = await fetchLiveDevnetMarkets(force);
      return sendJson(res, 200, data);
    }

    if (pathname === "/api/devnet/receipts" && req.method === "GET") {
      return sendJson(res, 200, loadReceipts());
    }

    if (pathname === "/api/devnet/faucet" && req.method === "POST") {
      const body = await readJsonBody(req);
      if (!body.wallet) {
        return sendJson(res, 400, { error: "Missing wallet public key" });
      }
      const out = await requestDevnetFaucet(body.wallet, body.role || "player");
      return sendJson(res, out.status, out.body);
    }

    if (pathname === "/api/shield/plan" && req.method === "POST") {
      const b = await readJsonBody(req);
      const nowTs = Math.floor(Date.now() / 1000);
      const plan = runRustCli("shield", {
        side: b.side === "short" ? "short" : "long",
        size: Number(b.sizeBase ?? 20),
        entry: Number(b.entryPrice ?? 62.26),
        mark: Number(b.markPrice ?? b.entryPrice ?? 62.26),
        collateral: Number(b.collateralUsd ?? 250),
        maint: Number(b.maintMarginRatio ?? 0.05),
        funding_hr: Number(b.fundingPerHour ?? 0.0000125),
        horizon_hrs: Number(b.horizonHours ?? 24),
        strike: Number(b.shieldStrike ?? 56.0),
        pool_usdc: Number(b.poolUsdc ?? 500),
        pool_prob: Math.min(0.98, Math.max(0.02, Number(b.poolProbYes ?? 0.72))),
        vol: Number(b.annualVol ?? 0.85),
        max_dd_pct: Math.min(90, Math.max(10, Number(b.maxDrawdownPct ?? 50))),
        duration_secs: Math.max(300, Math.floor(Number(b.durationSecs ?? 86400))),
        now_ts: nowTs,
      });
      return sendJson(res, 200, plan);
    }

    if (pathname === "/api/lp/plan" && req.method === "POST") {
      const b = await readJsonBody(req);
      const nowTs = Math.floor(Date.now() / 1000);
      const plan = runRustCli("lp-hedge", {
        pool_usdc: Number(b.poolUsdc ?? 1000),
        pool_prob: Math.min(0.98, Math.max(0.02, Number(b.poolProbYes ?? 0.65))),
        lp_share: Math.min(1.0, Math.max(0.001, Number(b.lpShare ?? 0.25))),
        spot: Number(b.spot ?? 62.26),
        strike: Number(b.strike ?? 58.0),
        vol: Number(b.annualVol ?? 0.85),
        funding_hr: Number(b.fundingPerHour ?? 0.0000125),
        duration_secs: Math.max(300, Math.floor(Number(b.durationSecs ?? 7 * 86400))),
        elapsed_secs: Math.max(0, Math.floor(Number(b.elapsedSecs ?? 86400))),
        now_ts: nowTs,
      });
      return sendJson(res, 200, plan);
    }

    if (pathname === "/api/oracle/audit" && req.method === "POST") {
      const b = await readJsonBody(req);
      const asset = ["SOL", "BTC", "ETH"].includes(b.asset) ? b.asset : "SOL";
      const feeds = await getLiveMarketFeeds(false);
      const feed = feeds.assets && feeds.assets[asset];
      if (!feed || !feed.rawAccountHex) {
        return sendJson(res, 503, { error: `No live on-chain Pyth account bytes for ${asset}` });
      }
      const nowSec = Math.floor(Date.now() / 1000);
      const strike =
        b.simulateConfStraddle === true
          ? feed.pythPrice
          : Number(b.strikePriceUsd || (feed.pythPrice * 0.92));
      const endTs =
        b.simulateExpired === true
          ? nowSec - 60
          : Number(b.marketEndTs || nowSec + 86400);
      const refMark = Number(b.overrideRefMark || feed.perpMark || feed.pythPrice);
      const maxAge = Number(b.maxAgeSecs || 60);
      const maxConfBps = Number(b.maxConfBps || 50);
      const maxBasisBps = Number(b.maxBasisBps || 150);
      const simulatedNowTs =
        b.simulateStaleSecs && Number(b.simulateStaleSecs) > 0
          ? feed.pythPublishTime + Number(b.simulateStaleSecs)
          : nowSec;

      const rustVerdict = runRustCli("oracle-verify", {
        account_hex: feed.rawAccountHex,
        strike,
        end_ts: endTs,
        ref_mark: refMark,
        max_age: maxAge,
        max_conf_bps: maxConfBps,
        max_basis_bps: maxBasisBps,
        now_ts: simulatedNowTs,
      });

      return sendJson(res, 200, {
        asset,
        symbol: feed.symbol,
        pythAccount: feed.pythAccount,
        pythFeedId: feed.pythFeedId,
        cluster: "devnet",
        solscanAccountUrl: `https://solscan.io/account/${feed.pythAccount}?cluster=devnet`,
        verificationLevel: feed.verificationLevel,
        refPerpMarkUsd: refMark,
        strikePriceUsd: strike,
        basisBps:
          refMark > 0
            ? (Math.abs(rustVerdict.priceUsd - refMark) / refMark) * 10000
            : 0,
        observedAgeSecs: simulatedNowTs - rustVerdict.publishTime,
        gates: {
          maxAgeSecs: maxAge,
          maxConfBps,
          maxBasisBps,
          endTs,
        },
        rustVerification: rustVerdict,
      });
    }

    if (req.method === "GET") {
      return serveStatic(req, res, pathname);
    }
    return sendJson(res, 404, { error: "Not found" });
  } catch (err) {
    return sendJson(res, 500, {
      error: err && err.message ? err.message : String(err),
    });
  }
}

function startServer(port = PORT, host = HOST) {
  const server = http.createServer((req, res) => {
    handleRequest(req, res);
  });
  return new Promise((resolve) => {
    server.listen(port, host, () => {
      console.log(`BasisShield API listening on http://${host}:${port}`);
      resolve(server);
    });
  });
}

if (require.main === module) {
  startServer();
}

module.exports = { startServer, handleRequest };
