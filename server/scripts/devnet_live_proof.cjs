"use strict";

/**
 * LIVE SOLANA DEVNET EXECUTION PROOF SCRIPT
 *
 * Security & Compliance:
 * - Targets SOLANA DEVNET ONLY (`https://api.devnet.solana.com`, mock USDC `3WQ8h...`).
 * - Generates a fresh EPHEMERAL in-memory Keypair() and NEVER writes any secret key
 *   to disk or the repository. Only public addresses and Solscan TX signatures are saved.
 *
 * Flow:
 * 1. Fetch live Solana Devnet Pyth SOL/USD & BTC/USD on-chain prices.
 * 2. Request free Devnet mUSDC + SOL from Predict Faucet for the ephemeral pubkey.
 * 3. Create 2 REAL BasisShield crypto-strike prediction markets on Solana Devnet
 *    using live PREDICT pm-AMM Program `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`.
 * 4. Execute REAL on-chain Liquidation Armor (`usdcToNo` / `usdcToYes`) swaps on both markets
 *    using exact dynamic `L_eff` accrued `quoteSwapExact` + `minOutput`.
 * 5. Save verifiable public receipts (PDAs, market IDs, Solscan Devnet TX links) to
 *    `code/server/data/devnet_receipts.json`.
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
} = require("../src/pmAmmBridge.cjs");
const { getLiveMarketFeeds } = require("../src/pythSolana.cjs");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  console.log("[1/5] Fetching live Solana Devnet Pyth PriceUpdateV2 feeds...");
  const feeds = await getLiveMarketFeeds(true);
  const solPx = feeds.assets.SOL.pythPrice;
  const btcPx = feeds.assets.BTC.pythPrice;
  console.log(
    `      Live Pyth Devnet: SOL=$${solPx.toFixed(2)}, BTC=$${btcPx.toFixed(0)} (slot ${feeds.rpcSlot})`
  );

  // Ephemeral in-memory wallet — secret key NEVER leaves RAM
  const kp = Keypair.generate();
  const walletPubkey = kp.publicKey.toBase58();
  console.log(`[2/5] Generated ephemeral Devnet builder pubkey: ${walletPubkey}`);

  console.log("[2b/5] Requesting Devnet mUSDC + SOL from Predict Faucet...");
  const faucetRes = await fetch(FAUCET_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "BasisShield/1.0" },
    body: JSON.stringify({ wallet: walletPubkey }),
  });
  const faucetJson = await faucetRes.json();
  console.log("      Faucet response:", JSON.stringify(faucetJson));
  if (!faucetRes.ok || !faucetJson.ok) {
    throw new Error(`Faucet request failed: ${JSON.stringify(faucetJson)}`);
  }

  const connection = new Connection(SOLANA_DEVNET_RPC, "confirmed");
  // Wait briefly for faucet TX finality
  await sleep(3000);
  const solBal = await connection.getBalance(kp.publicKey);
  console.log(`      Devnet SOL balance: ${(solBal / 1e9).toFixed(4)} SOL`);
  if (solBal < 0.05 * 1e9) {
    throw new Error("Insufficient Devnet SOL from faucet to create markets");
  }

  const provider = new AnchorProvider(connection, new Wallet(kp), {
    commitment: "confirmed",
    preflightCommitment: "confirmed",
  });
  const client = PmAmmClient.fromProvider(provider, PROGRAM_ID, DEVNET_USDC_MINT);

  const solStrike = Math.round(solPx * 0.90); // ~10% downside shield line
  const btcStrike = Math.round((btcPx * 0.92) / 500) * 500;

  const specs = [
    {
      asset: "SOL",
      strike: solStrike,
      name: `BasisShield: SOL > $${solStrike} (7d Perp Shield)`,
      initialPriceBps: 7400, // 74% YES (stays above shield strike) => 26% NO (~3.8x liquidation armor convexity!)
      depositUsdc: 200,
      durationSecs: 7 * 86400,
      swapDir: "usdcToNo",
      swapAmountUsdc: 25,
    },
    {
      asset: "BTC",
      strike: btcStrike,
      name: `BasisShield: BTC > $${btcStrike} (7d Perp Shield)`,
      initialPriceBps: 7600, // 76% YES => 24% NO (~4.1x liquidation armor convexity!)
      depositUsdc: 200,
      durationSecs: 7 * 86400,
      swapDir: "usdcToNo",
      swapAmountUsdc: 20,
    },
  ];

  const receipt = {
    generatedAtUtc: new Date().toISOString(),
    cluster: "solana-devnet",
    programId: PROGRAM_ID.toBase58(),
    collateralMint: DEVNET_USDC_MINT.toBase58(),
    builderPubkey: walletPubkey,
    faucetTxSignature: faucetJson.signature || null,
    faucetSolscanUrl: faucetJson.signature
      ? `https://solscan.io/tx/${faucetJson.signature}?cluster=devnet`
      : null,
    pythReferenceSnapshot: {
      rpcSlot: feeds.rpcSlot,
      solUsd: Number(solPx.toFixed(4)),
      btcUsd: Number(btcPx.toFixed(2)),
    },
    markets: [],
    swaps: [],
  };

  for (let i = 0; i < specs.length; i++) {
    const sp = specs[i];
    console.log(`[3.${i + 1}/5] Creating LIVE Devnet pm-AMM market: "${sp.name}"...`);
    const created = await client.send.createMarket({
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
    console.log(`      Created PDA=${marketPda} id=${marketId} sig=${createSig}`);

    await sleep(2500);
    const acct = await client.fetchMarket(marketPubkey);
    const stateBefore = marketStateFromAccount(acct);

    const amountInRaw = Math.round(sp.swapAmountUsdc * 1e6);
    const quote = quoteSwapExact(acct, sp.swapDir, amountInRaw);
    console.log(
      `[4.${i + 1}/5] Executing LIVE Devnet Shield Swap (${sp.swapDir} ${sp.swapAmountUsdc} mUSDC -> est ${quote.outHuman.toFixed(2)} shares, minOut=${(quote.minOutputRaw / 1e6).toFixed(2)})...`
    );

    const swapRes = await client.send.swap(
      marketPubkey,
      sp.swapDir,
      amountInRaw,
      quote.minOutputRaw
    );
    const swapSig = typeof swapRes === "string" ? swapRes : swapRes.signature || swapRes.tx || String(swapRes);
    console.log(`      Swap confirmed! Solscan: https://solscan.io/tx/${swapSig}?cluster=devnet`);

    await sleep(2000);
    const acctAfter = await client.fetchMarket(marketPubkey);
    const stateAfter = marketStateFromAccount(acctAfter);

    receipt.markets.push({
      asset: sp.asset,
      strikeUsd: sp.strike,
      name: sp.name,
      marketPda,
      marketId: marketId ?? (acct.marketId ? Number(acct.marketId.toString()) : null),
      initialDepositUsdc: sp.depositUsdc,
      initialPriceBps: sp.initialPriceBps,
      endTs: stateAfter.endTs,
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
    });

    receipt.swaps.push({
      asset: sp.asset,
      marketPda,
      direction: sp.swapDir,
      amountInUsdc: sp.swapAmountUsdc,
      quotedSharesOut: Number(quote.outHuman.toFixed(4)),
      feeUsdc: Number(quote.feeHuman.toFixed(4)),
      yesPriceBefore: Number(stateBefore.priceYes.toFixed(6)),
      yesPriceAfter: Number(stateAfter.priceYes.toFixed(6)),
      signature: swapSig,
      solscanTxUrl: `https://solscan.io/tx/${swapSig}?cluster=devnet`,
    });
  }

  fs.mkdirSync(path.dirname(RECEIPTS_PATH), { recursive: true });
  fs.writeFileSync(RECEIPTS_PATH, JSON.stringify(receipt, null, 2) + "\n", "utf8");
  console.log(`[5/5] Saved public non-secret Devnet receipts to ${RECEIPTS_PATH}`);
}

main().catch((err) => {
  console.error("Devnet live proof error:", err);
  process.exit(1);
});
