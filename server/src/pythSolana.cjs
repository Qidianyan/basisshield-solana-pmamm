"use strict";

/**
 * Native Solana RPC Pyth PriceUpdateV2 decoder + Live Perp Funding Aggregator
 * (Hyperliquid metaAndAssetCtxs + OKX Perp Swap Funding + Kraken Spot Cross-Check).
 *
 * Reads live Pyth Push Oracle Anchor accounts directly from Solana Devnet/Mainnet
 * via batched `getMultipleAccounts` — immune to HTTP API 401 rate-limits.
 */

const SOLANA_DEVNET_RPC =
  process.env.SOLANA_DEVNET_RPC || "https://api.devnet.solana.com";

const PYTH_SPONSORED_ACCOUNTS = {
  SOL: {
    symbol: "SOL/USD",
    account: "7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE",
    feedId: "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
    okxInstId: "SOL-USDT-SWAP",
    krakenPair: "SOLUSD",
    defaultVol: 0.85,
  },
  BTC: {
    symbol: "BTC/USD",
    account: "4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo",
    feedId: "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43",
    okxInstId: "BTC-USDT-SWAP",
    krakenPair: "XBTUSD",
    defaultVol: 0.62,
  },
  ETH: {
    symbol: "ETH/USD",
    account: "42amVS4KgzR9rA28tkVYqVXjq9Qa8dcZQMbH5EYFX6XC",
    feedId: "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace",
    okxInstId: "ETH-USDT-SWAP",
    krakenPair: "ETHUSD",
    defaultVol: 0.72,
  },
};

const PYTH_DISCRIMINATOR_HEX = "22f123639d7ef4cd";

/**
 * Decode canonical Anchor Pyth PriceUpdateV2 account buffer.
 */
function decodePriceUpdateV2Buffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 133) {
    throw new Error("PriceUpdateV2 buffer too short");
  }
  const discHex = buf.subarray(0, 8).toString("hex");
  if (discHex !== PYTH_DISCRIMINATOR_HEX) {
    throw new Error(`Unexpected Pyth discriminator: ${discHex}`);
  }
  const vlTag = buf.readUInt8(40);
  let verificationLevel = "Unknown";
  let off = 41;
  if (vlTag === 1) {
    verificationLevel = "Full";
    off = 41;
  } else if (vlTag === 0) {
    verificationLevel = `Partial(${buf.readUInt8(41)})`;
    off = 42;
  } else {
    throw new Error(`Unknown VerificationLevel byte: ${vlTag}`);
  }

  const feedId = buf.subarray(off, off + 32).toString("hex");
  const rawPrice = Number(buf.readBigInt64LE(off + 32));
  const rawConf = Number(buf.readBigUInt64LE(off + 40));
  const expo = buf.readInt32LE(off + 48);
  const publishTime = Number(buf.readBigInt64LE(off + 52));
  const prevPublishTime = Number(buf.readBigInt64LE(off + 60));
  const emaPriceRaw = Number(buf.readBigInt64LE(off + 68));
  const emaConfRaw = Number(buf.readBigUInt64LE(off + 76));
  const postedSlot = Number(buf.readBigUInt64LE(off + 84));

  const scale = Math.pow(10, expo);
  const price = rawPrice * scale;
  const conf = rawConf * scale;
  const emaPrice = emaPriceRaw * scale;
  const emaConf = emaConfRaw * scale;
  const confBps = price > 0 ? (conf / price) * 10000 : 99999;

  return {
    verificationLevel,
    feedId,
    price,
    conf,
    confBps,
    expo,
    publishTime,
    prevPublishTime,
    emaPrice,
    emaConf,
    postedSlot,
    rawAccountHex: buf.toString("hex"),
  };
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        "User-Agent": "BasisShield/1.0",
        Accept: "application/json",
        ...(options.headers || {}),
      },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} from ${url}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchPythOnChain(cluster = "devnet") {
  const rpcUrl = SOLANA_DEVNET_RPC;
  const keys = Object.keys(PYTH_SPONSORED_ACCOUNTS);
  const pubkeys = keys.map((k) => PYTH_SPONSORED_ACCOUNTS[k].account);

  const payload = {
    jsonrpc: "2.0",
    id: 1,
    method: "getMultipleAccounts",
    params: [pubkeys, { encoding: "base64" }],
  };
  let json = null;
  let lastErr = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      json = await fetchJsonWithTimeout(
        rpcUrl,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
        15000
      );
      if (json && json.result && Array.isArray(json.result.value)) break;
      lastErr = new Error("Invalid Solana RPC getMultipleAccounts response");
    } catch (err) {
      lastErr = err;
    }
    if (attempt < 3) {
      await new Promise((r) => setTimeout(r, 800 * attempt));
    }
  }

  if (!json || !json.result || !Array.isArray(json.result.value)) {
    throw lastErr || new Error("Invalid Solana RPC getMultipleAccounts response");
  }
  const rpcSlot = json.result.context ? json.result.context.slot : 0;
  const nowSec = Math.floor(Date.now() / 1000);
  const feeds = {};

  keys.forEach((asset, idx) => {
    const acct = json.result.value[idx];
    if (!acct || !acct.data || !acct.data[0]) return;
    const buf = Buffer.from(acct.data[0], "base64");
    const decoded = decodePriceUpdateV2Buffer(buf);
    feeds[asset] = {
      asset,
      symbol: PYTH_SPONSORED_ACCOUNTS[asset].symbol,
      pythAccount: PYTH_SPONSORED_ACCOUNTS[asset].account,
      cluster,
      rpcSlot,
      ageSecs: Math.max(0, nowSec - decoded.publishTime),
      ...decoded,
    };
  });

  return { rpcUrl, rpcSlot, fetchedAt: nowSec, feeds };
}

async function fetchHyperliquidPerps() {
  const data = await fetchJsonWithTimeout(
    "https://api.hyperliquid.xyz/info",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "metaAndAssetCtxs" }),
    },
    8000
  );
  if (!Array.isArray(data) || data.length < 2) return {};
  const universe = data[0].universe || [];
  const ctxs = data[1] || [];
  const out = {};
  universe.forEach((u, i) => {
    if (["SOL", "BTC", "ETH"].includes(u.name) && ctxs[i]) {
      const c = ctxs[i];
      out[u.name] = {
        venue: "Hyperliquid Perps",
        markPx: Number(c.markPx),
        oraclePx: Number(c.oraclePx),
        fundingPerHour: Number(c.funding),
        fundingAprPct: Number(c.funding) * 24 * 365 * 100,
        openInterestBase: Number(c.openInterest),
        dayNtlVlm: Number(c.dayNtlVlm),
      };
    }
  });
  return out;
}

async function fetchOkxFunding() {
  const out = {};
  await Promise.all(
    Object.entries(PYTH_SPONSORED_ACCOUNTS).map(async ([asset, cfg]) => {
      try {
        const res = await fetchJsonWithTimeout(
          `https://www.okx.com/api/v5/public/funding-rate?instId=${cfg.okxInstId}`,
          {},
          6000
        );
        const row = res && res.data && res.data[0];
        if (row) {
          // OKX fundingRate is per 8h settlement interval
          const rate8h = Number(row.fundingRate);
          out[asset] = {
            venue: "OKX Perp Swap",
            instId: cfg.okxInstId,
            fundingRate8h: rate8h,
            fundingPerHour: rate8h / 8,
            fundingAprPct: (rate8h / 8) * 24 * 365 * 100,
          };
        }
      } catch (_) {
        // Non-fatal cross-venue supplement
      }
    })
  );
  return out;
}

async function fetchKrakenSpot() {
  try {
    const res = await fetchJsonWithTimeout(
      "https://api.kraken.com/0/public/Ticker?pair=SOLUSD,XBTUSD,ETHUSD",
      {},
      6000
    );
    const r = res && res.result ? res.result : {};
    const map = {
      SOL: r.SOLUSD,
      BTC: r.XXBTZUSD || r.XBTUSD,
      ETH: r.XETHZUSD || r.ETHUSD,
    };
    const out = {};
    for (const [asset, row] of Object.entries(map)) {
      if (!row) continue;
      const last = Number(row.c && row.c[0]);
      const high24 = Number(row.h && row.h[1]);
      const low24 = Number(row.l && row.l[1]);
      // Parkinson daily volatility proxy annualized: sqrt((ln(H/L))^2 / (4 ln 2)) * sqrt(365)
      let estAnnualVol = PYTH_SPONSORED_ACCOUNTS[asset].defaultVol;
      if (high24 > low24 && low24 > 0) {
        const hl = Math.log(high24 / low24);
        const dailyVol = Math.sqrt((hl * hl) / (4 * Math.LN2));
        estAnnualVol = Math.min(2.2, Math.max(0.25, dailyVol * Math.sqrt(365)));
      }
      out[asset] = {
        venue: "Kraken Spot",
        last,
        bid: Number(row.b && row.b[0]),
        ask: Number(row.a && row.a[0]),
        high24,
        low24,
        parkinsonAnnualVol: estAnnualVol,
      };
    }
    return out;
  } catch (_) {
    return {};
  }
}

let cachedSnapshot = null;
let cachedAtMs = 0;
const CACHE_TTL_MS = 12000;

async function getLiveMarketFeeds(forceRefresh = false) {
  const nowMs = Date.now();
  if (!forceRefresh && cachedSnapshot && nowMs - cachedAtMs < CACHE_TTL_MS) {
    return cachedSnapshot;
  }

  // Strictly opt-in deterministic replay ONLY for isolated offline test runs
  if (process.env.BASISSHIELD_OFFLINE_REPLAY === "1") {
    const nowSec = Math.floor(nowMs / 1000);
    return {
      mode: "offline-deterministic-replay",
      fetchedAt: nowSec,
      rpcSlot: 529481967,
      assets: {
        SOL: {
          asset: "SOL",
          symbol: "SOL/USD",
          pythAccount: PYTH_SPONSORED_ACCOUNTS.SOL.account,
          pythPrice: 62.26,
          pythConf: 0.046,
          pythConfBps: 7.39,
          pythAgeSecs: 5,
          verificationLevel: "Full",
          perpMark: 62.28,
          fundingPerHour: 0.0000125,
          fundingAprPct: 10.95,
          krakenSpot: 62.27,
          basisBps: 3.21,
          annualVol: 0.85,
          sources: ["Offline Replay Snapshot"],
        },
      },
    };
  }

  const [pythRes, hlRes, okxRes, krakenRes] = await Promise.allSettled([
    fetchPythOnChain("devnet"),
    fetchHyperliquidPerps(),
    fetchOkxFunding(),
    fetchKrakenSpot(),
  ]);

  const pyth = pythRes.status === "fulfilled" ? pythRes.value : null;
  const hl = hlRes.status === "fulfilled" ? hlRes.value : {};
  const okx = okxRes.status === "fulfilled" ? okxRes.value : {};
  const kraken = krakenRes.status === "fulfilled" ? krakenRes.value : {};

  if (!pyth || !pyth.feeds || Object.keys(pyth.feeds).length === 0) {
    if (cachedSnapshot) return cachedSnapshot;
    throw new Error(
      `Failed to fetch live Solana Devnet Pyth feeds: ${
        pythRes.status === "rejected" ? pythRes.reason.message : "empty"
      }`
    );
  }

  const assets = {};
  for (const asset of Object.keys(PYTH_SPONSORED_ACCOUNTS)) {
    const pf = pyth.feeds[asset];
    if (!pf) continue;
    const h = hl[asset] || null;
    const o = okx[asset] || null;
    const k = kraken[asset] || null;

    const perpMark = h ? h.markPx : k ? k.last : pf.price;
    const fundingPerHour =
      h && Number.isFinite(h.fundingPerHour)
        ? h.fundingPerHour
        : o && Number.isFinite(o.fundingPerHour)
        ? o.fundingPerHour
        : 0.0000125;

    const basisBps =
      perpMark > 0 ? (Math.abs(pf.price - perpMark) / perpMark) * 10000 : 0;
    const annualVol =
      k && Number.isFinite(k.parkinsonAnnualVol)
        ? k.parkinsonAnnualVol
        : PYTH_SPONSORED_ACCOUNTS[asset].defaultVol;

    const sources = ["Solana Devnet Pyth PriceUpdateV2"];
    if (h) sources.push("Hyperliquid Perps");
    if (o) sources.push("OKX Perp Funding");
    if (k) sources.push("Kraken Spot");

    assets[asset] = {
      asset,
      symbol: pf.symbol,
      pythAccount: pf.pythAccount,
      pythFeedId: pf.feedId,
      pythPrice: pf.price,
      pythConf: pf.conf,
      pythConfBps: pf.confBps,
      pythPublishTime: pf.publishTime,
      pythPostedSlot: pf.postedSlot,
      pythAgeSecs: pf.ageSecs,
      verificationLevel: pf.verificationLevel,
      rawAccountHex: pf.rawAccountHex,
      perpMark,
      fundingPerHour,
      fundingAprPct: fundingPerHour * 24 * 365 * 100,
      okxFunding8h: o ? o.fundingRate8h : null,
      hyperliquidOiBase: h ? h.openInterestBase : null,
      hyperliquidDayVolUsd: h ? h.dayNtlVlm : null,
      krakenSpot: k ? k.last : null,
      krakenHigh24: k ? k.high24 : null,
      krakenLow24: k ? k.low24 : null,
      basisBps,
      annualVol,
      sources,
    };
  }

  cachedSnapshot = {
    mode: "live-solana-devnet-pyth",
    rpcUrl: pyth.rpcUrl,
    rpcSlot: pyth.rpcSlot,
    fetchedAt: pyth.fetchedAt,
    assets,
  };
  cachedAtMs = nowMs;
  return cachedSnapshot;
}

module.exports = {
  PYTH_SPONSORED_ACCOUNTS,
  SOLANA_DEVNET_RPC,
  decodePriceUpdateV2Buffer,
  fetchPythOnChain,
  getLiveMarketFeeds,
};
