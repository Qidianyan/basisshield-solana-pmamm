"use strict";

/**
 * Solana Devnet PREDICT pm-AMM Integration Bridge
 * Live Program ID: GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y
 * Devnet mUSDC Mint: 3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ
 *
 * Implements exact dynamic L_eff = L_0 * sqrt(max(T - t, 1)) accrual and
 * fee-inclusive swap quotation matching on-chain Anchor program invariants.
 */

const fs = require("fs");
const path = require("path");
const { Connection, PublicKey } = require("@solana/web3.js");
const { PmAmmClient } = require("@pm-amm/sdk");
const { capitalPhi, i80f48ToNumber, phi } = require("@pm-amm/sdk/math");

const PROGRAM_ID = new PublicKey(
  "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y"
);
const DEVNET_USDC_MINT = new PublicKey(
  "3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ"
);
const SOLANA_DEVNET_RPC =
  process.env.SOLANA_DEVNET_RPC || "https://api.devnet.solana.com";
const FAUCET_URL = "https://pm-amm-devnet.vercel.app/api/faucet";
const RECEIPTS_PATH = path.join(__dirname, "..", "data", "devnet_receipts.json");

const FEE_BPS = 200;
const Z_CLAMP = 5.9;
const base = (u) => u * capitalPhi(u) + phi(u);

function solveU(f, target, increasing) {
  let lo = -40;
  let hi = 40;
  for (let i = 0; i < 160; i++) {
    const mid = (lo + hi) / 2;
    const v = f(mid);
    if (increasing ? v < target : v > target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

const xFromY = (y, L) => y - L * solveU(base, y / L, true);
const yFromX = (x, L) => {
  const u = solveU((v) => base(v) - v, x / L, false);
  return x + u * L;
};

function marketStateFromAccount(m, nowSec = Math.floor(Date.now() / 1000)) {
  const endTs = Number(m.endTs.toString());
  const lastAccrualTs = Number(m.lastAccrualTs.toString());
  const lZero = i80f48ToNumber(m.lZero);
  const secondsLeft = Math.max(endTs - nowSec, 0);
  const lEff = lZero * Math.sqrt(Math.max(endTs - nowSec, 1));
  const lLast = lZero * Math.sqrt(Math.max(endTs - lastAccrualTs, 1));
  const scale = lLast > 0 ? lEff / lLast : 0;
  const x = i80f48ToNumber(m.reserveYes) * scale;
  const y = i80f48ToNumber(m.reserveNo) * scale;
  const winner = m.winningSide === 1 ? "yes" : m.winningSide === 2 ? "no" : null;
  const priceYes = winner
    ? winner === "yes"
      ? 1
      : 0
    : lEff > 0
    ? capitalPhi((y - x) / lEff)
    : 0.5;
  const poolValueRaw = lEff > 0 ? lEff * phi((y - x) / lEff) : 0;
  return {
    x,
    y,
    lZero,
    lEff,
    priceYes,
    priceNo: 1 - priceYes,
    poolValueUsdc: poolValueRaw / 1e6,
    endTs,
    lastAccrualTs,
    secondsLeft,
    expired: secondsLeft === 0,
    resolved: Boolean(m.resolved),
    winner,
  };
}

function quoteSwapExact(m, direction, amountInRaw, nowSec = Math.floor(Date.now() / 1000)) {
  const s = marketStateFromAccount(m, nowSec);
  if (s.resolved || s.expired) {
    throw new Error("Market is resolved or expired");
  }
  const usdcIn = direction === "usdcToYes" || direction === "usdcToNo";
  const usdcOut = direction === "yesToUsdc" || direction === "noToUsdc";
  const feeIn = usdcIn ? Math.floor((amountInRaw * FEE_BPS) / 10000) : 0;
  const dIn = amountInRaw - feeIn;
  const L = s.lEff;
  const clampZ = (z) => Math.max(-Z_CLAMP, Math.min(Z_CLAMP, z));

  let gross = 0;
  if (direction === "usdcToYes") {
    gross = dIn + (s.x - xFromY(s.y + dIn, L));
  } else if (direction === "usdcToNo") {
    gross = dIn + (s.y - yFromX(s.x + dIn, L));
  } else if (direction === "yesToUsdc") {
    gross = s.y - L * base(clampZ((s.y - s.x - dIn) / L));
  } else if (direction === "noToUsdc") {
    const z = clampZ((s.y - s.x + dIn) / L);
    gross = s.x - L * (base(z) - z);
  } else if (direction === "yesToNo") {
    gross = s.y - yFromX(s.x + dIn, L);
  } else if (direction === "noToYes") {
    gross = s.x - xFromY(s.y + dIn, L);
  }
  gross = Math.max(Math.floor(gross), 0);
  const feeOut = usdcOut ? Math.floor((gross * FEE_BPS) / 10000) : 0;
  const out = gross - feeOut;
  return {
    outRaw: out,
    outHuman: out / 1e6,
    feeRaw: feeIn + feeOut,
    feeHuman: (feeIn + feeOut) / 1e6,
    avgPrice: out > 0 ? amountInRaw / out : 0,
    minOutputRaw: Math.floor((out * 9900) / 10000),
  };
}

function decodeMarketName(rawName) {
  if (!rawName) return "";
  if (typeof rawName === "string") return rawName.replace(/\0+$/, "").trim();
  return Buffer.from(rawName).toString("utf8").replace(/\0+$/, "").trim();
}

function loadReceipts() {
  try {
    if (!fs.existsSync(RECEIPTS_PATH)) return { markets: [], swaps: [] };
    return JSON.parse(fs.readFileSync(RECEIPTS_PATH, "utf8"));
  } catch (_) {
    return { markets: [], swaps: [] };
  }
}

let cachedMarkets = null;
let cachedMarketsAt = 0;
const MARKETS_TTL_MS = 20000;

async function fetchLiveDevnetMarkets(forceRefresh = false) {
  const nowMs = Date.now();
  if (!forceRefresh && cachedMarkets && nowMs - cachedMarketsAt < MARKETS_TTL_MS) {
    return cachedMarkets;
  }

  const connection = new Connection(SOLANA_DEVNET_RPC, "confirmed");
  const client = PmAmmClient.readOnly(
    connection,
    PROGRAM_ID,
    DEVNET_USDC_MINT
  );

  const nowSec = Math.floor(nowMs / 1000);
  const receipts = loadReceipts();
  const pinnedPdas = new Set((receipts.markets || []).map((m) => m.marketPda));

  let rows = [];
  try {
    // Prefer fetching our pinned BasisShield markets + active protocol markets cleanly
    const all = await client.fetchAllMarkets(443);
    rows = all
      .map((entry) => {
        const pubkey = entry.publicKey.toBase58();
        const acct = entry.account;
        const name = decodeMarketName(acct.name);
        const state = marketStateFromAccount(acct, nowSec);
        const marketId = acct.marketId ? Number(acct.marketId.toString()) : null;
        return {
          pda: pubkey,
          marketId,
          name: name || `Market #${marketId}`,
          isBasisShield:
            pinnedPdas.has(pubkey) ||
            name.toLowerCase().includes("basisshield"),
          ...state,
          xHuman: state.x / 1e6,
          yHuman: state.y / 1e6,
          lEffHuman: state.lEff / 1e6,
          solscanUrl: `https://solscan.io/account/${pubkey}?cluster=devnet`,
          predictAppUrl:
            marketId !== null
              ? `https://pm-amm-devnet.vercel.app/market/${marketId}`
              : null,
        };
      })
      .filter((m) => !m.resolved && !m.expired)
      .sort((a, b) => {
        if (a.isBasisShield !== b.isBasisShield) return a.isBasisShield ? -1 : 1;
        return b.poolValueUsdc - a.poolValueUsdc;
      })
      .slice(0, 24);
  } catch (err) {
    // Fallback: batch-fetch only our pinned Devnet markets if getProgramAccounts hits 429
    if (pinnedPdas.size > 0) {
      for (const pdaStr of pinnedPdas) {
        try {
          const pda = new PublicKey(pdaStr);
          const acct = await client.fetchMarket(pda);
          const state = marketStateFromAccount(acct, nowSec);
          const marketId = acct.marketId ? Number(acct.marketId.toString()) : null;
          rows.push({
            pda: pdaStr,
            marketId,
            name: decodeMarketName(acct.name),
            isBasisShield: true,
            ...state,
            xHuman: state.x / 1e6,
            yHuman: state.y / 1e6,
            lEffHuman: state.lEff / 1e6,
            solscanUrl: `https://solscan.io/account/${pdaStr}?cluster=devnet`,
            predictAppUrl:
              marketId !== null
                ? `https://pm-amm-devnet.vercel.app/market/${marketId}`
                : null,
          });
        } catch (_) {}
      }
    } else {
      throw err;
    }
  }

  cachedMarkets = {
    cluster: "devnet",
    programId: PROGRAM_ID.toBase58(),
    collateralMint: DEVNET_USDC_MINT.toBase58(),
    fetchedAt: nowSec,
    activeCount: rows.length,
    markets: rows,
  };
  cachedMarketsAt = nowMs;
  return cachedMarkets;
}

async function requestDevnetFaucet(walletPubkey, role = "player") {
  // Validate valid Solana Base58 pubkey before forwarding
  new PublicKey(walletPubkey);
  const res = await fetch(FAUCET_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "BasisShield/1.0" },
    body: JSON.stringify({ wallet: walletPubkey, role }),
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

module.exports = {
  PROGRAM_ID,
  DEVNET_USDC_MINT,
  SOLANA_DEVNET_RPC,
  FAUCET_URL,
  RECEIPTS_PATH,
  marketStateFromAccount,
  quoteSwapExact,
  decodeMarketName,
  fetchLiveDevnetMarkets,
  requestDevnetFaucet,
  loadReceipts,
};
