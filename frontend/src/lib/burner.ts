/**
 * Zero-Popup Solana Devnet Burner Wallet & Real @pm-amm/sdk Swap Executor.
 *
 * Devnet ONLY (never holds mainnet funds). Gives judges instant 1-tap
 * verifiable Solana Devnet execution on PREDICT pm-AMM Program
 * `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y` without installing Phantom
 * or manually switching RPC clusters.
 */

import { Connection, Keypair, PublicKey, Transaction, VersionedTransaction } from "@solana/web3.js";
import { AnchorProvider } from "@anchor-lang/core";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PmAmmClient, capitalPhi, i80f48ToNumber, phi } from "@pm-amm/sdk";
import bs58 from "bs58";
import { requestFaucet } from "./api";

const STORAGE_KEY = "basisshield_devnet_burner_v1";
const DEVNET_RPC = "https://api.devnet.solana.com";
const PROGRAM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const DEVNET_USDC_MINT = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");

export interface BurnerBalances {
  sol: number;
  mUsdc: number;
}

class KeypairWallet {
  readonly payer: Keypair;
  constructor(kp: Keypair) {
    this.payer = kp;
  }
  get publicKey(): PublicKey {
    return this.payer.publicKey;
  }
  async signTransaction<T extends Transaction | VersionedTransaction>(tx: T): Promise<T> {
    if ("version" in tx) {
      tx.sign([this.payer]);
    } else {
      tx.partialSign(this.payer);
    }
    return tx;
  }
  async signAllTransactions<T extends Transaction | VersionedTransaction>(txs: T[]): Promise<T[]> {
    return Promise.all(txs.map((t) => this.signTransaction(t)));
  }
}

export function getOrCreateBurnerKeypair(): Keypair {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored) {
      const secret = bs58.decode(stored);
      if (secret.length === 64) return Keypair.fromSecretKey(secret);
    }
  } catch {
    // Regenerate cleanly if localStorage unavailable or corrupted
  }
  const kp = Keypair.generate();
  try {
    localStorage.setItem(STORAGE_KEY, bs58.encode(kp.secretKey));
  } catch {
    // Ignore private-browsing quota errors
  }
  return kp;
}

export async function fetchBurnerBalances(pubkey: PublicKey): Promise<BurnerBalances> {
  const conn = new Connection(DEVNET_RPC, "confirmed");
  const lamports = await conn.getBalance(pubkey);
  let mUsdc = 0;
  try {
    const ata = getAssociatedTokenAddressSync(DEVNET_USDC_MINT, pubkey);
    const bal = await conn.getTokenAccountBalance(ata);
    mUsdc = Number(bal.value.uiAmount || 0);
  } catch {
    mUsdc = 0;
  }
  return { sol: lamports / 1e9, mUsdc };
}

export async function fundBurnerWallet(kp: Keypair): Promise<{
  signature: string | null;
  balances: BurnerBalances;
}> {
  const res = await requestFaucet(kp.publicKey.toBase58());
  // Wait briefly for Devnet confirmation
  await new Promise((r) => setTimeout(r, 2200));
  const balances = await fetchBurnerBalances(kp.publicKey);
  return { signature: res.signature || null, balances };
}

// Exact dynamic L_eff fee-aware quote matching PREDICT on-chain program
const pmBase = (u: number) => u * capitalPhi(u) + phi(u);

function solveU(f: (u: number) => number, target: number, inc: boolean): number {
  let lo = -40;
  let hi = 40;
  for (let i = 0; i < 140; i++) {
    const mid = 0.5 * (lo + hi);
    const v = f(mid);
    if (inc ? v < target : v > target) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

export async function executeDevnetShieldSwap(
  kp: Keypair,
  marketPdaStr: string,
  direction: "usdcToYes" | "usdcToNo",
  amountUsdcHuman: number
): Promise<{
  signature: string;
  solscanUrl: string;
  estimatedSharesOut: number;
}> {
  const conn = new Connection(DEVNET_RPC, "confirmed");
  const wallet = new KeypairWallet(kp);
  const provider = new AnchorProvider(conn, wallet as never, {
    commitment: "confirmed",
    preflightCommitment: "confirmed",
  });
  const client = PmAmmClient.fromProvider(provider, PROGRAM_ID, DEVNET_USDC_MINT);
  const marketPda = new PublicKey(marketPdaStr);
  const acct = await client.fetchMarket(marketPda);
  if (!acct) {
    throw new Error(`pm-AMM market ${marketPdaStr} not found on Devnet`);
  }

  // Accrue L_eff to current second before quoting (prevents SlippageExceeded 6007)
  const nowSec = Math.floor(Date.now() / 1000);
  const endTs = Number(acct.endTs.toString());
  const lastTs = Number(acct.lastAccrualTs.toString());
  const lZero = i80f48ToNumber(acct.lZero);
  const lEff = lZero * Math.sqrt(Math.max(endTs - nowSec, 1));
  const lLast = lZero * Math.sqrt(Math.max(endTs - lastTs, 1));
  const scale = lLast > 0 ? lEff / lLast : 0;
  const x = i80f48ToNumber(acct.reserveYes) * scale;
  const y = i80f48ToNumber(acct.reserveNo) * scale;

  const amountRaw = Math.max(1_000_000, Math.round(amountUsdcHuman * 1e6));
  const dIn = amountRaw - Math.floor((amountRaw * 200) / 10_000);

  let gross = 0;
  if (direction === "usdcToYes") {
    const newY = y + dIn;
    const newX = newY - lEff * solveU(pmBase, newY / lEff, true);
    gross = dIn + (x - newX);
  } else {
    const newX = x + dIn;
    const u = solveU((v) => pmBase(v) - v, newX / lEff, false);
    const newY = newX + u * lEff;
    gross = dIn + (y - newY);
  }
  const estOutRaw = Math.max(Math.floor(gross), 0);
  const minOutRaw = Math.floor((estOutRaw * 9850) / 10_000); // 1.5% slippage safety

  const sig = await client.send.swap(marketPda, direction, amountRaw, minOutRaw);
  return {
    signature: sig,
    solscanUrl: `https://solscan.io/tx/${sig}?cluster=devnet`,
    estimatedSharesOut: estOutRaw / 1e6,
  };
}
