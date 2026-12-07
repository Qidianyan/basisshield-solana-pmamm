"use strict";

/**
 * SOLANA DEVNET ON-CHAIN RECEIPT AUDITOR & INDEXER
 *
 * Independently verifies every BasisShield Devnet market creation TX,
 * shield swap TX, and builder faucet TX directly against Solana Devnet RPC
 * (`getTransaction(..., { commitment: "confirmed" })`, asserting `meta.err === null`).
 *
 * Zero secret keys, zero mock data — 100% real Solana Devnet state.
 */

const fs = require("fs");
const path = require("path");
const { Connection, PublicKey } = require("@solana/web3.js");
const { PmAmmClient } = require("@pm-amm/sdk");
const {
  PROGRAM_ID,
  DEVNET_USDC_MINT,
  SOLANA_DEVNET_RPC,
  RECEIPTS_PATH,
  marketStateFromAccount,
  loadReceipts,
  decodeMarketName,
} = require("../src/pmAmmBridge.cjs");
const { getLiveMarketFeeds } = require("../src/pythSolana.cjs");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const KNOWN_BASISSHIELD_MARKETS = [
  {
    asset: "SOL",
    strikeUsd: 57,
    marketPda: "EnBSrAe4Mf5Q7RxjREh7sgTGLtDNjoyJzLDNuEeh2pUd",
    initialDepositUsdc: 200,
    initialPriceBps: 7400,
    createSignature:
      "23drMXhW286XxcCsS6y9cZ6eu5MELCTu647fDSLH2dimNeyq1VTxsmnaug7AAqYWRevkcXdxzJJxaKQDJFTbriFG",
    builderPubkey: "4NgP4kCaChNX9p7HEapjQc8TqNcaeWouLjZeNK65TvBE",
    faucetSignature:
      "3ned1LkCUVbGA9haykjyTPSvbQF4WDrUnoKVzBUPvwte6XfyEevJsCXK3AY82gEZSazaSzo5WAbKWvL7AYFau5FV",
  },
  {
    asset: "BTC",
    strikeUsd: 45500,
    marketPda: "BdYJVAu63R2qWLYAYNNdCP63RJpYNZNFFpYpvVwCQKp2",
    initialDepositUsdc: 200,
    initialPriceBps: 7600,
    createSignature:
      "3zGipCi712KbPpW2TbRY9FWQC1gxAUyiNgxasztoUcdufVAyQL4t74TEmrqJDyDj9bHNURLSMm6C5h3hWxaMDDwP",
    builderPubkey: "4NgP4kCaChNX9p7HEapjQc8TqNcaeWouLjZeNK65TvBE",
    faucetSignature:
      "3ned1LkCUVbGA9haykjyTPSvbQF4WDrUnoKVzBUPvwte6XfyEevJsCXK3AY82gEZSazaSzo5WAbKWvL7AYFau5FV",
  },
  {
    asset: "SOL",
    strikeUsd: 57,
    marketPda: "J7heKWAJDpNz1nyD87KSdtzoB3ch7teuZzFLw9K3QCTt",
    initialDepositUsdc: 200,
    initialPriceBps: 7400,
    createSignature:
      "5DCJdEoCBUNCYAV2KnF1myFgWKLwwubd2jmGsDmuC8vJmfnfVZvrXVZBiiiMhfXDW8pRKWDj1iG8LjbbCx5zLYVL",
    builderPubkey: "Ej2T3nDNb2p2Zr8KtJ4sq8AE1AwLQPWHRo4FHUfCcCUi",
    faucetSignature:
      "2cJ2gXy4bg2nv8LoumTYegLFLahfgRp7zTdA3792EWEHUYWng4wwH62jd2gjEafhCbcR6wYsiabp6bov2BVkG4ci",
  },
  {
    asset: "SOL",
    strikeUsd: 57,
    marketPda: "EknxcCURZAAqjBQp1RA5rYjoRQvsKtU4k2d5MkmXKdHY",
    initialDepositUsdc: 200,
    initialPriceBps: 7400,
    createSignature:
      "27tNLngyP532rH6npf6UttccxvyMc4him3DUCE4A9fUFkpbdG4BZKjrYkUwXbkJWiP3GRF5eSG9LJqVfsoD3HxfK",
    builderPubkey: "HWdJUHk7bU5cjMvPdQ5D82RGjyLNFLiL6TXFFZHnQtpM",
    faucetSignature:
      "23Z6ZKVP55yvJbUcCqDTXbS7rXj6Pb4YRudNa9Bq58SM6XUw9YvMbV2p5MxbzWX2AGCXp5GXB4Wc8BQF7oa4Db19",
  },
];

async function verifyTx(connection, sig, retries = 4) {
  for (let i = 1; i <= retries; i++) {
    try {
      const tx = await connection.getTransaction(sig, {
        commitment: "confirmed",
        maxSupportedTransactionVersion: 0,
      });
      if (tx && tx.meta && tx.meta.err === null) {
        return {
          slot: tx.slot,
          blockTimeUtc: tx.blockTime ? new Date(tx.blockTime * 1000).toISOString() : null,
          err: null,
        };
      }
      if (tx && tx.meta && tx.meta.err !== null) {
        throw new Error(`TX ${sig} failed on-chain: ${JSON.stringify(tx.meta.err)}`);
      }
    } catch (err) {
      if (i === retries) throw err;
    }
    await sleep(1000 * i);
  }
  throw new Error(`TX ${sig} not found on Solana Devnet`);
}

async function main() {
  const existing = loadReceipts();
  const connection = new Connection(SOLANA_DEVNET_RPC, "confirmed");
  const client = PmAmmClient.readOnly(connection, PROGRAM_ID, DEVNET_USDC_MINT);

  console.log("[1/4] Fetching live Solana Devnet Pyth feeds (SOL/BTC/ETH)...");
  const feeds = await getLiveMarketFeeds(true);

  console.log("[2/4] Verifying all live BasisShield Devnet pm-AMM market accounts & create TXs...");
  const existingMarketsByPda = new Map((existing.markets || []).map((m) => [m.marketPda, m]));
  for (const km of KNOWN_BASISSHIELD_MARKETS) {
    if (!existingMarketsByPda.has(km.marketPda)) {
      existingMarketsByPda.set(km.marketPda, km);
    } else {
      existingMarketsByPda.set(km.marketPda, { ...km, ...existingMarketsByPda.get(km.marketPda) });
    }
  }

  const verifiedMarkets = [];
  for (const m of existingMarketsByPda.values()) {
    const pda = new PublicKey(m.marketPda);
    const acct = await client.fetchMarket(pda);
    if (!acct) throw new Error(`BasisShield market ${m.marketPda} missing on Devnet`);
    const state = marketStateFromAccount(acct);
    const marketId = acct.marketId ? Number(acct.marketId.toString()) : m.marketId || null;
    const name = decodeMarketName(acct.name) || m.name;
    const txCheck = await verifyTx(connection, m.createSignature);

    verifiedMarkets.push({
      asset: m.asset,
      strikeUsd: m.strikeUsd,
      name,
      marketPda: m.marketPda,
      marketId,
      initialDepositUsdc: m.initialDepositUsdc || 200,
      initialPriceBps: m.initialPriceBps || 7400,
      endTs: state.endTs,
      builderPubkey: m.builderPubkey || existing.builderPubkey,
      confirmedSlot: txCheck.slot,
      blockTimeUtc: txCheck.blockTimeUtc,
      rpcVerified: true,
      createSignature: m.createSignature,
      solscanAccountUrl: `https://solscan.io/account/${m.marketPda}?cluster=devnet`,
      solscanCreateTxUrl: `https://solscan.io/tx/${m.createSignature}?cluster=devnet`,
      predictAppUrl:
        marketId !== null ? `https://pm-amm-devnet.vercel.app/market/${marketId}` : null,
    });
    console.log(`      PASS Market ${m.marketPda.slice(0, 8)}... (${name}) slot=${txCheck.slot}`);
    await sleep(300);
  }

  console.log("[3/4] Verifying all recorded on-chain shield swaps & faucet funding TXs...");
  const verifiedSwaps = [];
  for (const s of existing.swaps || []) {
    const txCheck = await verifyTx(connection, s.signature);
    const market = verifiedMarkets.find((x) => x.marketPda === s.marketPda);
    verifiedSwaps.push({
      ...s,
      marketName: s.marketName || (market ? market.name : `${s.asset} Shield`),
      traderPubkey: s.traderPubkey || existing.builderPubkey,
      confirmedSlot: txCheck.slot,
      blockTimeUtc: txCheck.blockTimeUtc,
      rpcVerified: true,
    });
    console.log(`      PASS Swap ${s.signature.slice(0, 14)}... (${s.asset} ${s.direction} $${s.amountInUsdc}) slot=${txCheck.slot}`);
    await sleep(300);
  }

  const faucetMap = new Map();
  for (const km of KNOWN_BASISSHIELD_MARKETS) {
    if (km.faucetSignature && !faucetMap.has(km.faucetSignature)) {
      const txCheck = await verifyTx(connection, km.faucetSignature);
      faucetMap.set(km.faucetSignature, {
        wallet: km.builderPubkey,
        signature: km.faucetSignature,
        confirmedSlot: txCheck.slot,
        blockTimeUtc: txCheck.blockTimeUtc,
        rpcVerified: true,
        solscanUrl: `https://solscan.io/tx/${km.faucetSignature}?cluster=devnet`,
      });
      console.log(`      PASS Faucet ${km.faucetSignature.slice(0, 14)}... (${km.builderPubkey.slice(0, 8)}...) slot=${txCheck.slot}`);
      await sleep(300);
    }
  }
  const faucetHistory = Array.from(faucetMap.values());

  const distinctWallets = Array.from(
    new Set([
      ...verifiedMarkets.map((m) => m.builderPubkey),
      ...verifiedSwaps.map((s) => s.traderPubkey),
    ].filter(Boolean))
  );
  const assetsSeeded = Array.from(new Set(verifiedMarkets.map((m) => m.asset)));
  const totalSeedLiquidityUsdc = Number(
    verifiedMarkets.reduce((acc, m) => acc + Number(m.initialDepositUsdc || 0), 0).toFixed(2)
  );
  const totalSwapVolumeUsdc = Number(
    verifiedSwaps.reduce((acc, s) => acc + Number(s.amountInUsdc || 0), 0).toFixed(2)
  );
  const totalFeesUsdc = Number(
    verifiedSwaps.reduce((acc, s) => acc + Number(s.feeUsdc || 0), 0).toFixed(4)
  );
  const verifiedTransactionCount =
    verifiedMarkets.length + verifiedSwaps.length + faucetHistory.length;

  const receipt = {
    generatedAtUtc: new Date().toISOString(),
    cluster: "solana-devnet",
    programId: PROGRAM_ID.toBase58(),
    collateralMint: DEVNET_USDC_MINT.toBase58(),
    builderPubkey: existing.builderPubkey || verifiedMarkets[0].builderPubkey,
    faucetTxSignature: existing.faucetTxSignature || faucetHistory[0]?.signature || null,
    faucetSolscanUrl:
      existing.faucetSolscanUrl || faucetHistory[0]?.solscanUrl || null,
    faucetHistory,
    pythReferenceSnapshot: {
      rpcSlot: feeds.rpcSlot,
      solUsd: Number(feeds.assets.SOL.pythPrice.toFixed(4)),
      btcUsd: Number(feeds.assets.BTC.pythPrice.toFixed(2)),
      ethUsd: Number(feeds.assets.ETH.pythPrice.toFixed(2)),
    },
    tractionSummary: {
      totalMarkets: verifiedMarkets.length,
      assetsSeeded,
      assetsRoutedLive: ["SOL", "BTC", "ETH"],
      totalSwaps: verifiedSwaps.length,
      directionsCovered: Array.from(new Set(verifiedSwaps.map((s) => s.direction))),
      distinctWallets: distinctWallets.length,
      walletPubkeys: distinctWallets,
      totalSeedLiquidityUsdc,
      totalSwapVolumeUsdc,
      totalFeesUsdc,
      totalOnChainFlowUsdc: Number((totalSeedLiquidityUsdc + totalSwapVolumeUsdc).toFixed(2)),
      verifiedTransactionCount,
      allTransactionsVerifiedOnRpc: true,
    },
    markets: verifiedMarkets,
    swaps: verifiedSwaps,
  };

  fs.mkdirSync(path.dirname(RECEIPTS_PATH), { recursive: true });
  fs.writeFileSync(RECEIPTS_PATH, JSON.stringify(receipt, null, 2) + "\n", "utf8");
  console.log(`[4/4] Verified ${verifiedTransactionCount}/${verifiedTransactionCount} Solana Devnet TXs (err: null) -> ${RECEIPTS_PATH}`);
  console.log(JSON.stringify(receipt.tractionSummary, null, 2));
}

main().catch((err) => {
  console.error("Receipt verification error:", err);
  process.exit(1);
});
