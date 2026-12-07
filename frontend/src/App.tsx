import { useCallback, useEffect, useState } from "react";
import type { Keypair } from "@solana/web3.js";
import type {
  DevnetMarket,
  DevnetReceipts,
  LiveFeedsResponse,
} from "./lib/types";
import { fetchFeeds, fetchMarkets, fetchReceipts } from "./lib/api";
import {
  fetchBurnerBalances,
  fundBurnerWallet,
  getOrCreateBurnerKeypair,
} from "./lib/burner";
import { PerpShieldDesk } from "./components/PerpShieldDesk";
import { LpHedgeDesk } from "./components/LpHedgeDesk";
import { OracleAuditDesk } from "./components/OracleAuditDesk";
import { DevnetLedger } from "./components/DevnetLedger";

type DeskTab = "shield" | "lp" | "oracle";

export default function App() {
  const [tab, setTab] = useState<DeskTab>("shield");
  const [feeds, setFeeds] = useState<LiveFeedsResponse | null>(null);
  const [markets, setMarkets] = useState<DevnetMarket[]>([]);
  const [receipts, setReceipts] = useState<DevnetReceipts | null>(null);
  const [feedError, setFeedError] = useState<string | null>(null);

  const [burnerKp, setBurnerKp] = useState<Keypair | null>(null);
  const [burnerBal, setBurnerBal] = useState<{ sol: number; mUsdc: number }>({
    sol: 0,
    mUsdc: 0,
  });
  const [faucetBusy, setFaucetBusy] = useState(false);
  const [faucetNotice, setFaucetNotice] = useState<{
    kind: "ok" | "warn";
    text: string;
  } | null>(null);

  const [sessionTxs, setSessionTxs] = useState<
    Array<{
      marketName: string;
      marketPda: string;
      direction: string;
      amountUsdc: number;
      sharesOut: number;
      signature: string;
      solscanUrl: string;
    }>
  >([]);

  const refreshAll = useCallback(async (force = false) => {
    try {
      const [f, m, r] = await Promise.all([
        fetchFeeds(force),
        fetchMarkets(force),
        fetchReceipts(),
      ]);
      setFeeds(f);
      setMarkets(m.markets || []);
      setReceipts(r);
      setFeedError(null);
    } catch (err) {
      setFeedError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    refreshAll(false);
    const kp = getOrCreateBurnerKeypair();
    setBurnerKp(kp);
    fetchBurnerBalances(kp.publicKey)
      .then(setBurnerBal)
      .catch(() => {});

    // Respect Solana public devnet RPC rate limits: refresh every 25s when visible
    const id = setInterval(() => {
      if (!document.hidden) refreshAll(false);
    }, 25000);
    return () => clearInterval(id);
  }, [refreshAll]);

  const handleFundBurner = useCallback(async () => {
    if (!burnerKp) return;
    setFaucetBusy(true);
    setFaucetNotice(null);
    try {
      const { balances, signature } = await fundBurnerWallet(burnerKp);
      setBurnerBal(balances);
      setFaucetNotice({
        kind: "ok",
        text: signature
          ? `Funded Devnet Burner Wallet (TX ${signature.slice(0, 12)}…)`
          : "Devnet Burner Wallet balances refreshed.",
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setFaucetNotice({
        kind: "warn",
        text: `PREDICT Devnet Faucet Notice: ${msg}. Verified on-chain Devnet receipts remain live below.`,
      });
      throw err;
    } finally {
      setFaucetBusy(false);
    }
  }, [burnerKp]);

  const sol = feeds?.assets?.SOL;
  const btc = feeds?.assets?.BTC;
  const eth = feeds?.assets?.ETH;

  return (
    <div className="app-shell">
      {/* Live On-Chain Telemetry Ribbon */}
      <div className="telemetry-bar mono">
        <div className="telemetry-group">
          <span className="telemetry-item">
            <span className="live-dot" />
            <span>Solana Devnet</span>
            {feeds?.rpcSlot ? (
              <span className="telemetry-muted">
                Slot #{feeds.rpcSlot.toLocaleString()}
              </span>
            ) : null}
          </span>
          {sol && (
            <span className="telemetry-item">
              <span className="telemetry-label">Pyth SOL/USD</span>
              <strong>${sol.pythPrice.toFixed(2)}</strong>
              <span className="telemetry-muted">±${sol.pythConf.toFixed(3)}</span>
            </span>
          )}
          {btc && (
            <span className="telemetry-item">
              <span className="telemetry-label">Pyth BTC/USD</span>
              <strong>${btc.pythPrice.toLocaleString("en-US", { maximumFractionDigits: 0 })}</strong>
            </span>
          )}
          {eth && (
            <span className="telemetry-item">
              <span className="telemetry-label">Pyth ETH/USD</span>
              <strong>${eth.pythPrice.toFixed(2)}</strong>
            </span>
          )}
        </div>
        <div className="telemetry-group">
          {sol && (
            <span className="telemetry-item">
              <span className="telemetry-label">Perp Funding</span>
              <span>{sol.fundingAprPct.toFixed(1)}% APR</span>
            </span>
          )}
          <span className="telemetry-item">
            <span className="telemetry-label">pm-AMM</span>
            <span>GV1FM…N16y</span>
          </span>
        </div>
      </div>

      {/* Editorial Swiss Masthead */}
      <header className="masthead">
        <div className="masthead-inner">
          <div>
            <div className="brand-eyebrow">
              Solana Perps &amp; Paradigm Dynamic pm-AMM (Deterministic Rust Core)
            </div>
            <h1 className="brand-title">BasisShield</h1>
            <p className="brand-sub">
              Event-convex liquidation armor, LP LVR hedging, and Pyth verification on Solana.
            </p>
          </div>

          <div className="wallet-box">
            <div className="wallet-meta">
              <span className="kpi-label" style={{ marginBottom: 0 }}>
                Devnet 1-Tap Burner Wallet
              </span>
              <span className="wallet-addr">
                {burnerKp
                  ? `${burnerKp.publicKey.toBase58().slice(0, 8)}…${burnerKp.publicKey.toBase58().slice(-6)}`
                  : "Initializing…"}
              </span>
              <span className="wallet-bal">
                {burnerBal.mUsdc.toFixed(1)} mUSDC / {burnerBal.sol.toFixed(3)} SOL
              </span>
            </div>
            <button
              type="button"
              className="btn-secondary"
              disabled={faucetBusy || !burnerKp}
              onClick={() => {
                handleFundBurner().catch(() => {});
              }}
            >
              {faucetBusy ? "Dripping…" : "Faucet +1,000 mUSDC"}
            </button>
          </div>
        </div>
      </header>

      {/* Desk Mode Switcher */}
      <nav className="nav-tabs-wrap" aria-label="BasisShield Desks">
        <div className="nav-tabs">
          <button
            type="button"
            className={`nav-tab ${tab === "shield" ? "active" : ""}`}
            onClick={() => setTab("shield")}
          >
            <span className="tab-index">01</span>
            <span>Perp Liquidation Armor</span>
          </button>
          <button
            type="button"
            className={`nav-tab ${tab === "lp" ? "active" : ""}`}
            onClick={() => setTab("lp")}
          >
            <span className="tab-index">02</span>
            <span>pm-AMM LP LVR Neutralizer</span>
          </button>
          <button
            type="button"
            className={`nav-tab ${tab === "oracle" ? "active" : ""}`}
            onClick={() => setTab("oracle")}
          >
            <span className="tab-index">03</span>
            <span>Pyth On-Chain Settlement Audit</span>
          </button>
        </div>
      </nav>

      {/* Main Content */}
      <main className="main-wrap">
        {feedError && (
          <div className="tx-banner error">
            <strong>Live Feed Notice:</strong> {feedError}
          </div>
        )}
        {faucetNotice && (
          <div className={`tx-banner ${faucetNotice.kind === "warn" ? "error" : ""}`}>
            <strong>{faucetNotice.kind === "ok" ? "Devnet Faucet:" : "Devnet Faucet Status:"}</strong>{" "}
            {faucetNotice.text}
          </div>
        )}

        {tab === "shield" && (
          <PerpShieldDesk
            feeds={feeds}
            markets={markets}
            burnerKeypair={burnerKp}
            burnerUsdc={burnerBal.mUsdc}
            onFundBurner={handleFundBurner}
            onSwapSuccess={(tx) => {
              setSessionTxs((prev) => [tx, ...prev]);
              if (burnerKp) fetchBurnerBalances(burnerKp.publicKey).then(setBurnerBal).catch(() => {});
              refreshAll(true);
            }}
          />
        )}

        {tab === "lp" && <LpHedgeDesk feeds={feeds} />}

        {tab === "oracle" && <OracleAuditDesk feeds={feeds} />}

        <DevnetLedger markets={markets} receipts={receipts} sessionTxs={sessionTxs} />
      </main>

      <footer className="footer-bar">
        <div className="footer-inner mono">
          <div className="footer-meta">
            <span>BasisShield</span>
            <span>Solana Foundation Perps &amp; Prediction Markets Sprint (Dec 2026)</span>
            <span>Singapore</span>
          </div>
          <div className="footer-meta">
            <span>Rust Core: 1,250+ Adversarial Invariants</span>
            <span>Zero Mainnet Keys</span>
            <a
              href="https://solscan.io/account/GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y?cluster=devnet"
              target="_blank"
              rel="noreferrer"
            >
              pm-AMM Devnet Program ↗
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
