"use strict";

/**
 * LIVE SOLANA DEVNET TRACTION & VERIFICATION PROOF SCRIPT (V2)
 *
 * Security & Compliance:
 * - Targets SOLANA DEVNET ONLY (`https://api.devnet.solana.com`, mock USDC `3WQ8h...`).
 * - Generates fresh EPHEMERAL in-memory Keypair() instances and NEVER writes any secret key
 *   to disk, logs, or the repository. Only public addresses, PDAs, and Solscan TX signatures are saved.
 *
 * Flow:
 * 1. Load existing verified receipts (preserving V1 SOL & BTC markets + swaps unless --fresh).
 * 2. Fetch live Solana Devnet Pyth SOL/USD, BTC/USD & ETH/USD on-chain prices.
 * 3. Request free Devnet mUSDC + SOL from Predict Faucet for ephemeral in-memory pubkeys.
 * 4. Expand real BasisShield markets on live PREDICT pm-AMM (`GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`)
 *    across SOL (Long & Short), BTC, and ETH.
 * 5. Execute real bidirectional on-chain Liquidation Armor swaps (`usdcToNo` + `usdcToYes`) across
 *    all three assets using exact dynamic `L_eff` accrued `quoteSwapExact` + `minOutput`.
 * 6. Verify EVERY create & swap TX signature on Solana Devnet via `getTransaction` (`err === null`),
 *    record confirmed slots, and save verifiable public receipts to `code/server/data/devnet_receipts.json`.
 */

const fs = require("fs");
const path = require("path");
const { Connection, Keypair, PublicKey } = require("@solana/web3.js");
const { AnchorProvider, Wallet } = require("@anchor-lang/core");
const { PmAmmClient } = require("@pm-amm/sdk");
const {
  PROGRAM_ID,
  DEVNET_USDC_MINT,
  SOLANA_DEVNET_RPC,
  FAUCET_URL,
  RECEIPTS_PATH,
  quoteSwapExact,
  marketStateFromAccount,
  loadReceipts,
} = require("../src/pmAmmBridge.cjs");
const { getLiveMarketFeeds } = require("../src/pythSolana.cjs");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function requestFaucetSafe(walletPubkey) {
  const res = await fetch(FAUCET_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "BasisShield/2.0" },
    body: JSON.stringify({ wallet: walletPubkey }),
  });
  const json = await res.json().catch(() => ({}));
  return { ok: res.ok && Boolean(json.ok), status: res.status, json };
}

async function verifyTxOnDevnet(connection, sig, retries = 5) {
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const tx = await connection.getTransaction(sig, {
        commitment: "confirmed",
        maxSupportedTransactionVersion: 0,
      });
      if (tx && tx.meta && tx.meta.err === null) {
        return {
          verified: true,
          slot: tx.slot,
          blockTimeUtc: tx.blockTime ? new Date(tx.blockTime * 1000).toISOString() : null,
        };
      }
      if (tx && tx.meta && tx.meta.err !== null) {
        throw new Error(`TX ${sig} failed on-chain: ${JSON.stringify(tx.meta.err)}`);
      }
    } catch (err) {
      if (attempt === retries) throw err;
    }
    await sleep(1800 * attempt);
  }
  throw new Error(`TX ${sig} could not be verified on Solana Devnet RPC`);
}

async function executeConfirmedSwap(client, connection, marketPubkey, asset, marketName, direction, amountUsdc, traderPubkey) {
  const acct = await client.fetchMarket(marketPubkey);
  if (!acct) throw new Error(`Market ${marketPubkey.toBase58()} not found on Devnet`);
  const stateBefore = marketStateFromAccount(acct);
  if (stateBefore.resolved || stateBefore.expired) {
    throw new Error(`Market ${marketPubkey.toBase58()} is expired/resolved`);
  }

  const amountInRaw = Math.round(amountUsdc * 1e6);
  const quote = quoteSwapExact(acct, direction, amountInRaw);
  // Use 1.5% slippage guard for dynamic L_eff accrual during confirmation window
  const minOutRaw = Math.floor((quote.outRaw * 9850) / 10000);

  console.log(
    `      Swapping ${direction} ${amountUsdc} mUSDC on ${asset} (${marketPubkey.toBase58().slice(0, 8)}...) -> est ${quote.outHuman.toFixed(2)} shares...`
  );
  const swapRes = await client.send.swap(marketPubkey, direction, amountInRaw, minOutRaw);
  const swapSig =
    typeof swapRes === "string" ? swapRes : swapRes.signature || swapRes.tx || String(swapRes);
  console.log(`      Confirmed TX: https://solscan.io/tx/${swapSig}?cluster=devnet`);

  await sleep(2200);
  const acctAfter = await client.fetchMarket(marketPubkey);
  const stateAfter = marketStateFromAccount(acctAfter);
  const rpcCheck = await verifyTxOnDevnet(connection, swapSig);

  return {
    asset,
    marketName,
    marketPda: marketPubkey.toBase58(),
    direction,
    amountInUsdc: amountUsdc,
    quotedSharesOut: Number(quote.outHuman.toFixed(4)),
    feeUsdc: Number(quote.feeHuman.toFixed(4)),
    yesPriceBefore: Number(stateBefore.priceYes.toFixed(6)),
    yesPriceAfter: Number(stateAfter.priceYes.toFixed(6)),
    traderPubkey,
    confirmedSlot: rpcCheck.slot,
    blockTimeUtc: rpcCheck.blockTimeUtc,
    signature: swapSig,
    solscanTxUrl: `https://solscan.io/tx/${swapSig}?cluster=devnet`,
  };
}

async function main() {
  const freshMode = process.argv.includes("--fresh");
  const existing = freshMode ? { markets: [], swaps: [] } : loadReceipts();

  console.log("[1/6] Fetching live Solana Devnet Pyth PriceUpdateV2 feeds (SOL/BTC/ETH)...");
  const feeds = await getLiveMarketFeeds(true);
  const solPx = feeds.assets.SOL.pythPrice;
  const btcPx = feeds.assets.BTC.pythPrice;
  const ethPx = feeds.assets.ETH.pythPrice;
  console.log(
    `      Live Pyth Devnet: SOL=$${solPx.toFixed(2)}, BTC=$${btcPx.toFixed(0)}, ETH=$${ethPx.toFixed(2)} (slot ${feeds.rpcSlot})`
  );

  // Ephemeral in-memory keypair #1 (secret key NEVER leaves RAM)
  const kp1 = Keypair.generate();
  const wallet1 = kp1.publicKey.toBase58();
  console.log(`[2/6] Generated ephemeral Devnet pubkey #1: ${wallet1}`);

  const f1 = await requestFaucetSafe(wallet1);
  console.log("      Faucet #1 response:", JSON.stringify(f1.json));
  if (!f1.ok) {
    throw new Error(`Faucet #1 failed: ${JSON.stringify(f1.json)}`);
  }

  const connection = new Connection(SOLANA_DEVNET_RPC, "confirmed");
  await sleep(3200);
  const solBal1 = await connection.getBalance(kp1.publicKey);
  console.log(`      Pubkey #1 Devnet SOL balance: ${(solBal1 / 1e9).toFixed(4)} SOL`);
  if (solBal1 < 0.05 * 1e9) {
    throw new Error("Insufficient Devnet SOL from faucet #1");
  }

  // Try ephemeral in-memory keypair #2 for multi-wallet traction realism (graceful fallback if faucet throttles)
  let kp2 = null;
  let wallet2 = null;
  let faucet2Sig = null;
  try {
    const candidate = Keypair.generate();
    const pub2 = candidate.publicKey.toBase58();
    await sleep(1500);
    const f2 = await requestFaucetSafe(pub2);
    if (f2.ok) {
      await sleep(3000);
      const bal2 = await connection.getBalance(candidate.publicKey);
      if (bal2 >= 0.02 * 1e9) {
        kp2 = candidate;
        wallet2 = pub2;
        faucet2Sig = f2.json.signature || null;
        console.log(`      Funded ephemeral Devnet pubkey #2: ${wallet2} (${(bal2 / 1e9).toFixed(4)} SOL)`);
      }
    } else {
      console.log("      Faucet #2 skipped (rate-limit); continuing with ephemeral pubkey #1.");
    }
  } catch (_) {
    console.log("      Faucet #2 unavailable; continuing with ephemeral pubkey #1.");
  }

  const provider1 = new AnchorProvider(connection, new Wallet(kp1), {
    commitment: "confirmed",
    preflightCommitment: "confirmed",
  });
  const client1 = PmAmmClient.fromProvider(provider1, PROGRAM_ID, DEVNET_USDC_MINT);

  const client2 = kp2
    ? PmAmmClient.fromProvider(
        new AnchorProvider(connection, new Wallet(kp2), {
          commitment: "confirmed",
          preflightCommitment: "confirmed",
        }),
        PROGRAM_ID,
        DEVNET_USDC_MINT
      )
    : client1;
  const activeWallet2 = wallet2 || wallet1;

  const markets = Array.isArray(existing.markets) ? [...existing.markets] : [];
  const swaps = Array.isArray(existing.swaps) ? [...existing.swaps] : [];

  // Ensure existing SOL & BTC markets are active; create ETH Long Shield + SOL Short Squeeze Shield
  const ethStrike = Math.round((ethPx * 0.90) / 10) * 10;
  const solShortStrike = Math.round(solPx * 1.10);

  const newMarketSpecs = [
    {
      asset: "ETH",
      strike: ethStrike,
      name: `BasisShield: ETH > $${ethStrike} (7d Perp Shield)`,
      initialPriceBps: 7500, // 75% YES => 25% NO (~4.0x downside armor convexity)
      depositUsdc: 200,
      durationSecs: 7 * 86400,
    },
    {
      asset: "SOL",
      strike: solShortStrike,
      name: `BasisShield: SOL > $${solShortStrike} (7d Short Shield)`,
      initialPriceBps: 2600, // 26% YES => ~3.8x upside short-squeeze armor convexity
      depositUsdc: 200,
      durationSecs: 7 * 86400,
    },
  ];

  console.log("[3/6] Creating 2 NEW live Devnet pm-AMM markets (ETH Long Shield + SOL Short Shield)...");
  const createdMarkets = {};
  for (let i = 0; i < newMarketSpecs.length; i++) {
    const sp = newMarketSpecs[i];
    console.log(`      Creating "${sp.name}" (deposit ${sp.depositUsdc} mUSDC, YES ${sp.initialPriceBps / 100}%)...`);
    const created = await client1.send.createMarket({
      name: sp.name,
      durationSecs: sp.durationSecs,
      initialPriceBps: sp.initialPriceBps,
      depositUsdc: sp.depositUsdc,
    });
    const marketPda =
      typeof created.marketPda === "string"
        ? created.marketPda
        : created.marketPda.toBase58();
    const marketPubkey = new PublicKey(marketPda);
    const createSig = created.signature || created.tx || null;
    const marketId = created.marketId ? Number(created.marketId.toString()) : null;

    await sleep(2500);
    const acct = await client1.fetchMarket(marketPubkey);
    const state = marketStateFromAccount(acct);
    const rpcCheck = createSig ? await verifyTxOnDevnet(connection, createSig) : null;

    const entry = {
      asset: sp.asset,
      strikeUsd: sp.strike,
      name: sp.name,
      marketPda,
      marketId: marketId ?? (acct.marketId ? Number(acct.marketId.toString()) : null),
      initialDepositUsdc: sp.depositUsdc,
      initialPriceBps: sp.initialPriceBps,
      endTs: state.endTs,
      builderPubkey: wallet1,
      confirmedSlot: rpcCheck ? rpcCheck.slot : null,
      blockTimeUtc: rpcCheck ? rpcCheck.blockTimeUtc : null,
      createSignature: createSig,
      solscanAccountUrl: `https://solscan.io/account/${marketPda}?cluster=devnet`,
      solscanCreateTxUrl: createSig
        ? `https://solscan.io/tx/${createSig}?cluster=devnet`
        : null,
      predictAppUrl:
        (marketId ?? (acct.marketId ? Number(acct.marketId.toString()) : null)) !== null
          ? `https://pm-amm-devnet.vercel.app/market/${
              marketId ?? Number(acct.marketId.toString())
            }`
          : null,
    };
    markets.push(entry);
    createdMarkets[i === 0 ? "ETH_LONG" : "SOL_SHORT"] = entry;
    console.log(`      Created PDA=${marketPda} id=${entry.marketId} slot=${entry.confirmedSlot}`);
  }

  // Resolve target markets for the 6 new bidirectional swaps across SOL, BTC, ETH
  const solLongMarket = markets.find((m) => m.asset === "SOL" && m.name.includes("Perp Shield")) || markets[0];
  const btcLongMarket = markets.find((m) => m.asset === "BTC") || markets[1];
  const ethLongMarket = createdMarkets.ETH_LONG;
  const solShortMarket = createdMarkets.SOL_SHORT;

  const swapPlan = [
    {
      market: solLongMarket,
      direction: "usdcToNo",
      amountUsdc: 30,
      client: client2,
      trader: activeWallet2,
    },
    {
      market: solLongMarket,
      direction: "usdcToYes",
      amountUsdc: 15,
      client: client1,
      trader: wallet1,
    },
    {
      market: btcLongMarket,
      direction: "usdcToNo",
      amountUsdc: 35,
      client: client2,
      trader: activeWallet2,
    },
    {
      market: ethLongMarket,
      direction: "usdcToNo",
      amountUsdc: 30,
      client: client1,
      trader: wallet1,
    },
    {
      market: ethLongMarket,
      direction: "usdcToYes",
      amountUsdc: 15,
      client: client2,
      trader: activeWallet2,
    },
    {
      market: solShortMarket,
      direction: "usdcToYes",
      amountUsdc: 25,
      client: client1,
      trader: wallet1,
    },
  ];

  console.log(`[4/6] Executing ${swapPlan.length} live bidirectional Solana Devnet shield swaps (SOL / BTC / ETH)...`);
  for (let i = 0; i < swapPlan.length; i++) {
    const leg = swapPlan[i];
    const swapReceipt = await executeConfirmedSwap(
      leg.client,
      connection,
      new PublicKey(leg.market.marketPda),
      leg.market.asset,
      leg.market.name,
      leg.direction,
      leg.amountUsdc,
      leg.trader
    );
    swaps.push(swapReceipt);
    await sleep(1400);
  }

  console.log("[5/6] Independently verifying EVERY historical + new TX signature via Solana Devnet getTransaction...");
  let verifiedCount = 0;
  for (const m of markets) {
    if (m.createSignature) {
      const check = await verifyTxOnDevnet(connection, m.createSignature);
      m.confirmedSlot = check.slot;
      m.blockTimeUtc = check.blockTimeUtc;
      m.rpcVerified = true;
      verifiedCount++;
    }
  }
  for (const s of swaps) {
    const check = await verifyTxOnDevnet(connection, s.signature);
    s.confirmedSlot = check.slot;
    s.blockTimeUtc = check.blockTimeUtc;
    s.rpcVerified = true;
    if (!s.marketName) {
      const m = markets.find((x) => x.marketPda === s.marketPda);
      if (m) s.marketName = m.name;
    }
    if (!s.traderPubkey && existing.builderPubkey) {
      s.traderPubkey = existing.builderPubkey;
    }
    verifiedCount++;
  }

  const distinctWallets = Array.from(
    new Set(
      [
        existing.builderPubkey,
        wallet1,
        wallet2,
        ...markets.map((m) => m.builderPubkey),
        ...swaps.map((s) => s.traderPubkey),
      ].filter(Boolean)
    )
  );
  const assetsCovered = Array.from(new Set(markets.map((m) => m.asset)));
  const directionsCovered = Array.from(new Set(swaps.map((s) => s.direction)));
  const totalSeedLiquidityUsdc = Number(
    markets.reduce((acc, m) => acc + Number(m.initialDepositUsdc || 0), 0).toFixed(2)
  );
  const totalSwapVolumeUsdc = Number(
    swaps.reduce((acc, s) => acc + Number(s.amountInUsdc || 0), 0).toFixed(2)
  );
  const totalFeesUsdc = Number(
    swaps.reduce((acc, s) => acc + Number(s.feeUsdc || 0), 0).toFixed(4)
  );

  const faucetHistory = Array.isArray(existing.faucetHistory) ? [...existing.faucetHistory] : [];
  if (existing.faucetTxSignature && !faucetHistory.some((x) => x.signature === existing.faucetTxSignature)) {
    faucetHistory.push({
      wallet: existing.builderPubkey,
      signature: existing.faucetTxSignature,
      solscanUrl: existing.faucetSolscanUrl,
    });
  }
  if (f1.json.signature) {
    faucetHistory.push({
      wallet: wallet1,
      signature: f1.json.signature,
      solscanUrl: `https://solscan.io/tx/${f1.json.signature}?cluster=devnet`,
    });
  }
  if (faucet2Sig && wallet2) {
    faucetHistory.push({
      wallet: wallet2,
      signature: faucet2Sig,
      solscanUrl: `https://solscan.io/tx/${faucet2Sig}?cluster=devnet`,
    });
  }

  const receipt = {
    generatedAtUtc: new Date().toISOString(),
    cluster: "solana-devnet",
    programId: PROGRAM_ID.toBase58(),
    collateralMint: DEVNET_USDC_MINT.toBase58(),
    builderPubkey: wallet1,
    faucetTxSignature: f1.json.signature || existing.faucetTxSignature || null,
    faucetSolscanUrl: f1.json.signature
      ? `https://solscan.io/tx/${f1.json.signature}?cluster=devnet`
      : existing.faucetSolscanUrl || null,
    faucetHistory,
    pythReferenceSnapshot: {
      rpcSlot: feeds.rpcSlot,
      solUsd: Number(solPx.toFixed(4)),
      btcUsd: Number(btcPx.toFixed(2)),
      ethUsd: Number(ethPx.toFixed(2)),
    },
    tractionSummary: {
      totalMarkets: markets.length,
      assetsCovered,
      totalSwaps: swaps.length,
      directionsCovered,
      distinctWallets: distinctWallets.length,
      walletPubkeys: distinctWallets,
      totalSeedLiquidityUsdc,
      totalSwapVolumeUsdc,
      totalFeesUsdc,
      totalOnChainFlowUsdc: Number((totalSeedLiquidityUsdc + totalSwapVolumeUsdc).toFixed(2)),
      verifiedTransactionCount: verifiedCount,
      allTransactionsVerifiedOnRpc: true,
    },
    markets,
    swaps,
  };

  fs.mkdirSync(path.dirname(RECEIPTS_PATH), { recursive: true });
  fs.writeFileSync(RECEIPTS_PATH, JSON.stringify(receipt, null, 2) + "\n", "utf8");
  console.log(`[6/6] Saved & RPC-verified ${verifiedCount} Devnet TXs to ${RECEIPTS_PATH}`);
  console.log("      Traction Summary:", JSON.stringify(receipt.tractionSummary, null, 2));
}

main().catch((err) => {
  console.error("Devnet live proof error:", err);
  process.exit(1);
});
