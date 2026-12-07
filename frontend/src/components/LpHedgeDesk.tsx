import { useEffect, useState } from "react";
import type { AssetSymbol, LiveFeedsResponse, LpPlanResponse } from "../lib/types";
import { solveLpPlan } from "../lib/api";
import { PmAmmCurveChart } from "./PmAmmCurveChart";

interface Props {
  feeds: LiveFeedsResponse | null;
}

export function LpHedgeDesk({ feeds }: Props) {
  const [asset, setAsset] = useState<AssetSymbol>("SOL");
  const [poolUsdc, setPoolUsdc] = useState(2500);
  const [lpSharePct, setLpSharePct] = useState(25);
  const [poolProbPct, setPoolProbPct] = useState(66);
  const [elapsedDays, setElapsedDays] = useState(2);
  const [totalDays, setTotalDays] = useState(7);

  const [plan, setPlan] = useState<LpPlanResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const feed = feeds?.assets?.[asset];
  const spot = feed?.pythPrice ?? (asset === "BTC" ? 49500 : asset === "ETH" ? 1545 : 62.8);
  const strike = Number((spot * 0.94).toFixed(spot > 500 ? 0 : 2));
  const annualVol = feed?.annualVol ?? 0.85;
  const fundingPerHour = feed?.fundingPerHour ?? 0.0000125;

  useEffect(() => {
    let cancelled = false;
    setError(null);
    const timer = setTimeout(() => {
      solveLpPlan({
        poolUsdc,
        poolProbYes: poolProbPct / 100,
        lpShare: lpSharePct / 100,
        spot,
        strike,
        annualVol,
        fundingPerHour,
        durationSecs: totalDays * 86400,
        elapsedSecs: Math.min(elapsedDays, totalDays - 0.1) * 86400,
      })
        .then((res) => {
          if (!cancelled) setPlan(res);
        })
        .catch((err) => {
          if (!cancelled) setError(err.message);
        });
    }, 100);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [poolUsdc, lpSharePct, poolProbPct, elapsedDays, totalDays, spot, strike, annualVol, fundingPerHour]);

  const hedgeSide =
    plan && plan.recommendedPerpHedgeBase < 0 ? "SHORT" : "LONG";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <div className="kpi-strip">
        <div className="kpi-cell">
          <div className="kpi-label">LP Mark-to-Market Pool Value</div>
          <div className="kpi-value">
            {plan ? `$${plan.lpPoolValueUsd.toFixed(2)}` : "—"}
          </div>
          <div className="kpi-sub">
            {lpSharePct}% share of ${poolUsdc.toLocaleString()} dynamic pm-AMM
          </div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">Required Solana Perp Hedge</div>
          <div className="kpi-value shield">
            {plan
              ? `${hedgeSide} ${Math.abs(plan.recommendedPerpHedgeBase).toFixed(3)} ${asset}`
              : "—"}
          </div>
          <div className="kpi-sub">
            {plan
              ? `Notional $${Math.abs(plan.recommendedPerpHedgeUsd).toFixed(2)} · Neutralizes ∂V/∂S`
              : "—"}
          </div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">Unhedged Daily LVR Bleed</div>
          <div className="kpi-value risk">
            {plan ? `-$${plan.dailyLvrBleedUsd.toFixed(2)}/d` : "—"}
          </div>
          <div className="kpi-sub">
            Paradigm dynamic pm-AMM loses 50% expected wealth without fee/perp offset
          </div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">LP Fee Breakeven Volume</div>
          <div className="kpi-value carry">
            {plan ? `$${plan.breakevenDailyVolumeUsd.toLocaleString("en-US", { maximumFractionDigits: 0 })}/d` : "—"}
          </div>
          <div className="kpi-sub">
            {plan
              ? `1% LP fee share (50% of 2% swap fee) · Carry: ${plan.dailyFundingPnlUsd >= 0 ? "+" : "-"}$${Math.abs(plan.dailyFundingPnlUsd).toFixed(2)}/d`
              : "—"}
          </div>
        </div>
      </div>

      <div className="desk-grid">
        <div className="panel">
          <div className="panel-header">
            <h2 className="panel-title">pm-AMM LP Inventory</h2>
            <span className="panel-tag">Mode 02 · LVR Engine</span>
          </div>
          <div className="panel-body">
            <div className="field">
              <label>Crypto-Strike Market Asset</label>
              <div className="segmented">
                {(["SOL", "BTC", "ETH"] as AssetSymbol[]).map((sym) => (
                  <button
                    key={sym}
                    type="button"
                    className={`seg-btn ${asset === sym ? "active" : ""}`}
                    onClick={() => setAsset(sym)}
                  >
                    {sym}
                  </button>
                ))}
              </div>
            </div>

            <div className="field-row">
              <div className="field">
                <label>Pool Initial TVL (USDC)</label>
                <input
                  type="number"
                  min={100}
                  max={250000}
                  step={100}
                  value={poolUsdc}
                  onChange={(e) => setPoolUsdc(Math.max(100, Number(e.target.value) || 100))}
                />
              </div>
              <div className="field">
                <label>Total Term (Days)</label>
                <input
                  type="number"
                  min={1}
                  max={30}
                  value={totalDays}
                  onChange={(e) => setTotalDays(Math.max(1, Number(e.target.value) || 1))}
                />
              </div>
            </div>

            <div className="field">
              <label>
                <span>Your LP Pool Share</span>
                <span className="mono">{lpSharePct}%</span>
              </label>
              <input
                type="range"
                min={5}
                max={100}
                step={5}
                value={lpSharePct}
                onChange={(e) => setLpSharePct(Number(e.target.value))}
              />
            </div>

            <div className="field">
              <label>
                <span>Current Market YES Probability</span>
                <span className="mono">{poolProbPct}%</span>
              </label>
              <input
                type="range"
                min={5}
                max={95}
                step={1}
                value={poolProbPct}
                onChange={(e) => setPoolProbPct(Number(e.target.value))}
              />
            </div>

            <div className="field">
              <label>
                <span>Elapsed Time (Dynamic Lₜ Decay)</span>
                <span className="mono">{elapsedDays}d / {totalDays}d</span>
              </label>
              <input
                type="range"
                min={0}
                max={Math.max(1, totalDays - 1)}
                step={0.5}
                value={elapsedDays}
                onChange={(e) => setElapsedDays(Number(e.target.value))}
              />
            </div>

            <div className="formula-box">
              <div>
                <strong>Chain Rule Delta:</strong> Δ_LP = w × (∂V/∂P) × (∂P/∂S) = −w(y−x) × φ(d₂)/(Sσ√τ)
              </div>
              <div>
                <strong>Reference Strike:</strong> {asset} &gt; ${strike} (Live Pyth ${spot.toFixed(2)})
              </div>
            </div>

            {error && <div className="tx-banner error">{error}</div>}
          </div>
        </div>

        <div className="panel">
          <div className="panel-header">
            <h2 className="panel-title">Dynamic pm-AMM Value Manifold & Closed-Form Greeks</h2>
            <span className="panel-tag shield">Paradigm 2024 Invariant</span>
          </div>
          <div className="panel-body">
            {plan && (
              <PmAmmCurveChart
                poolProbYes={plan.poolYesProb}
                remainingLRatio={plan.remainingLRatio}
                poolValueUsd={plan.lpPoolValueUsd}
              />
            )}

            {plan && (
              <div className="ledger-table-wrap">
                <table className="ledger-table">
                  <thead>
                    <tr>
                      <th>Closed-Form Sensitivity</th>
                      <th>Analytical Expression</th>
                      <th>Live Rust Value</th>
                    </tr>
                  </thead>
                  <tbody className="mono">
                    <tr>
                      <td>Pool Probability Delta (LP Share)</td>
                      <td>∂V_LP / ∂P = −w·(y − x)</td>
                      <td>{plan.dvDp.toFixed(3)} USDC / prob</td>
                    </tr>
                    <tr>
                      <td>Pool Short-Gamma LVR Curvature</td>
                      <td>∂²V_LP / ∂P² = −w·Lₜ / φ(Φ⁻¹(P))</td>
                      <td style={{ color: "var(--accent-risk)" }}>{plan.d2vDp2.toFixed(2)}</td>
                    </tr>
                    <tr>
                      <td>Digital Option Spot Delta</td>
                      <td>∂P / ∂S = φ(d₂) / (S·σ·√τ)</td>
                      <td>{plan.digitalDelta.toFixed(6)} / USD</td>
                    </tr>
                    <tr>
                      <td>Net LP Spot Exposure → Offset Perp</td>
                      <td>Q*_perp = −(∂V_LP/∂P)·(∂P/∂S)</td>
                      <td style={{ color: "var(--accent-shield)", fontWeight: 600 }}>
                        {hedgeSide} {Math.abs(plan.recommendedPerpHedgeBase).toFixed(4)} {asset} ($
                        {Math.abs(plan.recommendedPerpHedgeUsd).toFixed(2)})
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
