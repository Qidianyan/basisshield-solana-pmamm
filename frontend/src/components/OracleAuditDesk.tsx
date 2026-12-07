import { useEffect, useState } from "react";
import type { AssetSymbol, LiveFeedsResponse, OracleAuditResponse } from "../lib/types";
import { runOracleAudit } from "../lib/api";

interface Props {
  feeds: LiveFeedsResponse | null;
}

type AttackScenario = "clean_expired" | "pending" | "stale_180s" | "flash_divergence" | "conf_straddle";

export function OracleAuditDesk({ feeds }: Props) {
  const [asset, setAsset] = useState<AssetSymbol>("SOL");
  const [scenario, setScenario] = useState<AttackScenario>("clean_expired");
  const [audit, setAudit] = useState<OracleAuditResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const feed = feeds?.assets?.[asset];
  const livePx = feed?.pythPrice ?? 62.8;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    const payload: Record<string, unknown> = {
      asset,
      strikePriceUsd:
        scenario === "conf_straddle"
          ? livePx
          : Number((livePx * 0.92).toFixed(livePx > 500 ? 0 : 2)),
      simulateExpired: scenario !== "pending",
      maxAgeSecs: 60,
      maxConfBps: 50,
      maxBasisBps: 150,
    };

    if (scenario === "stale_180s") {
      payload.simulateStaleSecs = 180;
    } else if (scenario === "flash_divergence") {
      payload.overrideRefMark = livePx * 1.042; // +420 bps cross-venue anomaly
    } else if (scenario === "conf_straddle") {
      payload.simulateConfStraddle = true;
    }

    runOracleAudit(payload)
      .then((res) => {
        if (!cancelled) setAudit(res);
      })
      .catch((err) => {
        if (!cancelled) setError(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [asset, scenario, livePx]);

  const verdict = audit?.rustVerification.verdict || "—";
  const isHold = verdict.startsWith("HOLD_");
  const isResolve = verdict.startsWith("RESOLVE_");

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <div className="kpi-strip">
        <div className="kpi-cell">
          <div className="kpi-label">Rust Settlement Verdict</div>
          <div className={`kpi-value ${isHold ? "risk" : isResolve ? "shield" : "carry"}`} style={{ fontSize: 16, lineHeight: 1.25, wordBreak: "break-word" }}>
            {loading ? "VERIFYING..." : verdict}
          </div>
          <div className="kpi-sub">
            Solves PREDICT pm-AMM §7 centralized resolution limitation
          </div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">Decoded On-Chain Pyth Price</div>
          <div className="kpi-value">
            {audit ? `$${audit.rustVerification.priceUsd.toFixed(audit.rustVerification.priceUsd > 500 ? 2 : 4)}` : "—"}
          </div>
          <div className="kpi-sub">
            {audit
              ? `± $${audit.rustVerification.confUsd.toFixed(4)} (${audit.rustVerification.confBps.toFixed(1)} bps)`
              : "Direct Solana Devnet PriceUpdateV2 bytes"}
          </div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">Cross-Venue Perp Basis</div>
          <div className={`kpi-value ${audit && audit.basisBps > 150 ? "risk" : ""}`}>
            {audit ? `${audit.basisBps.toFixed(1)} bps` : "—"}
          </div>
          <div className="kpi-sub">
            {audit ? `Ref Perp Mark: $${audit.refPerpMarkUsd.toFixed(2)} (Limit 150 bps)` : "—"}
          </div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">Oracle Freshness & Slot</div>
          <div className={`kpi-value ${audit && audit.observedAgeSecs > 60 ? "risk" : ""}`}>
            {audit ? `${audit.observedAgeSecs}s` : "—"}
          </div>
          <div className="kpi-sub">
            {audit ? `Posted Slot #${audit.rustVerification.postedSlot.toLocaleString()}` : "—"}
          </div>
        </div>
      </div>

      <div className="desk-grid">
        <div className="panel">
          <div className="panel-header">
            <h2 className="panel-title">Adversarial Circuit-Breaker Lab</h2>
            <span className="panel-tag">Mode 03 · Pyth Anchor V2</span>
          </div>
          <div className="panel-body">
            <div className="field">
              <label>Live Solana Devnet Pyth Account</label>
              <div className="segmented">
                {(["SOL", "BTC", "ETH"] as AssetSymbol[]).map((sym) => (
                  <button
                    key={sym}
                    type="button"
                    className={`seg-btn ${asset === sym ? "active" : ""}`}
                    onClick={() => setAsset(sym)}
                  >
                    {sym}/USD
                  </button>
                ))}
              </div>
            </div>

            <div className="field">
              <label>Test Settlement Scenario (Live On-Chain Bytes → Rust Verifier)</label>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <button
                  type="button"
                  className={scenario === "clean_expired" ? "btn-primary" : "btn-secondary"}
                  onClick={() => setScenario("clean_expired")}
                >
                  1. Clean Post-Expiry Settlement
                </button>
                <button
                  type="button"
                  className={scenario === "pending" ? "btn-primary" : "btn-secondary"}
                  onClick={() => setScenario("pending")}
                >
                  2. Pre-Expiry Market Guard
                </button>
                <button
                  type="button"
                  className={scenario === "stale_180s" ? "btn-danger-outline" : "btn-secondary"}
                  onClick={() => setScenario("stale_180s")}
                >
                  3. Attack: 180s Stale Pyth Feed
                </button>
                <button
                  type="button"
                  className={scenario === "flash_divergence" ? "btn-danger-outline" : "btn-secondary"}
                  onClick={() => setScenario("flash_divergence")}
                >
                  4. Attack: +420 bps Flash Basis
                </button>
                <button
                  type="button"
                  className={scenario === "conf_straddle" ? "btn-danger-outline" : "btn-secondary"}
                  onClick={() => setScenario("conf_straddle")}
                >
                  5. Strike Inside Confidence Band
                </button>
              </div>
            </div>

            {audit && (
              <div className="formula-box">
                <div>
                  <strong>Pyth Account:</strong>{" "}
                  <a href={audit.solscanAccountUrl} target="_blank" rel="noreferrer">
                    {audit.pythAccount.slice(0, 12)}…{audit.pythAccount.slice(-6)} ↗
                  </a>
                </div>
                <div>
                  <strong>Feed ID:</strong> 0x{audit.pythFeedId.slice(0, 16)}…
                </div>
                <div>
                  <strong>Discriminator:</strong> 0x22f123639d7ef4cd (Verified in Rust)
                </div>
              </div>
            )}
            {error && <div className="tx-banner error">{error}</div>}
          </div>
        </div>

        <div className="panel">
          <div className="panel-header">
            <h2 className="panel-title">4-Layer Deterministic Settlement Gate Inspection</h2>
            <span className={`panel-tag ${isHold ? "risk" : "shield"}`}>
              {isHold ? "CIRCUIT BREAKER ENGAGED" : "SETTLEMENT AUTHORIZED"}
            </span>
          </div>
          <div className="panel-body">
            {audit && (
              <div className="gate-grid">
                <div className={`gate-item ${audit.verificationLevel === "Full" ? "pass" : "fail"}`}>
                  <div className="kpi-label">Gate 1 · Wormhole Guardian Quorum</div>
                  <div className="mono" style={{ fontWeight: 600 }}>
                    VerificationLevel::{audit.verificationLevel}
                  </div>
                  <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                    Rejects Partial(k) spoofed oracle postings before parsing price.
                  </div>
                </div>

                <div className={`gate-item ${audit.observedAgeSecs <= audit.gates.maxAgeSecs ? "pass" : "fail"}`}>
                  <div className="kpi-label">Gate 2 · Publish Staleness & Clock Skew</div>
                  <div className="mono" style={{ fontWeight: 600 }}>
                    Age {audit.observedAgeSecs}s / Max {audit.gates.maxAgeSecs}s
                  </div>
                  <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                    Blocks delayed RPC snapshots and future-timestamp manipulation.
                  </div>
                </div>

                <div className={`gate-item ${audit.rustVerification.confBps <= audit.gates.maxConfBps ? "pass" : "fail"}`}>
                  <div className="kpi-label">Gate 3 · Pyth Confidence Width</div>
                  <div className="mono" style={{ fontWeight: 600 }}>
                    {audit.rustVerification.confBps.toFixed(2)} bps / Max {audit.gates.maxConfBps} bps
                  </div>
                  <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                    Halts binary resolution when market dispersion widens across publishers.
                  </div>
                </div>

                <div className={`gate-item ${audit.basisBps <= audit.gates.maxBasisBps ? "pass" : "fail"}`}>
                  <div className="kpi-label">Gate 4 · Cross-Venue Perp Basis</div>
                  <div className="mono" style={{ fontWeight: 600 }}>
                    {audit.basisBps.toFixed(1)} bps / Max {audit.gates.maxBasisBps} bps
                  </div>
                  <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                    Cross-checks on-chain Pyth mark against Hyperliquid/Kraken consensus.
                  </div>
                </div>
              </div>
            )}

            <div className="formula-box">
              <strong>Why this matters for PREDICT pm-AMM (§7):</strong> Today, pm-AMM markets resolve via a single
              authority key. BasisShield decodes raw Solana Pyth <code>PriceUpdateV2</code> accounts directly from RPC
              bytes inside deterministic Rust, gating <code>resolveMarket</code> behind 4 mechanical circuit breakers +
              confidence-band straddle protection so neither stale feeds nor flash wicks can mis-settle a binary cliff.
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
