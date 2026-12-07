import { useEffect, useState } from "react";
import type { Keypair } from "@solana/web3.js";
import type {
  AssetSymbol,
  DevnetMarket,
  LiveFeedsResponse,
  ShieldPlanResponse,
} from "../lib/types";
import { solveShieldPlan } from "../lib/api";
import { executeDevnetShieldSwap } from "../lib/burner";
import { PayoffChart } from "./PayoffChart";

interface Props {
  feeds: LiveFeedsResponse | null;
  markets: DevnetMarket[];
  burnerKeypair: Keypair | null;
  burnerUsdc: number;
  onFundBurner: () => Promise<void>;
  onSwapSuccess: (tx: {
    marketName: string;
    marketPda: string;
    direction: string;
    amountUsdc: number;
    sharesOut: number;
    signature: string;
    solscanUrl: string;
  }) => void;
}

export function PerpShieldDesk({
  feeds,
  markets,
  burnerKeypair,
  burnerUsdc,
  onFundBurner,
  onSwapSuccess,
}: Props) {
  const [asset, setAsset] = useState<AssetSymbol>("SOL");
  const [side, setSide] = useState<"long" | "short">("long");
  const [collateralUsd, setCollateralUsd] = useState(250);
  const [leverage, setLeverage] = useState(5);
  const [maxDrawdownPct, setMaxDrawdownPct] = useState(50);
  const [horizonHours, setHorizonHours] = useState(24);
  const [selectedMarketPda, setSelectedMarketPda] = useState<string>("");

  const [plan, setPlan] = useState<ShieldPlanResponse | null>(null);
  const [loadingPlan, setLoadingPlan] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);

  const [execBusy, setExecBusy] = useState(false);
  const [execResult, setExecResult] = useState<{
    signature: string;
    solscanUrl: string;
    sharesOut: number;
    spendUsdc: number;
  } | null>(null);
  const [execError, setExecError] = useState<string | null>(null);

  const feed = feeds?.assets?.[asset];
  const markPrice = feed?.pythPrice ?? (asset === "BTC" ? 49500 : asset === "ETH" ? 1545 : 62.8);
  const fundingPerHour = feed?.fundingPerHour ?? 0.0000125;
  const annualVol = feed?.annualVol ?? 0.85;

  // Pick matching live Devnet pm-AMM market whenever asset, side, or markets change
  useEffect(() => {
    if (!markets.length) return;
    const isShort = side === "short";
    const parseStrike = (name: string) => {
      const m = name.match(/\$([0-9,]+(?:\.[0-9]+)?)/);
      return m ? Number(m[1].replace(/,/g, "")) : null;
    };
    const assetMarkets = markets.filter((m) =>
      m.name.toUpperCase().includes(asset)
    );
    const match =
      assetMarkets.find(
        (m) =>
          m.isBasisShield &&
          (isShort
            ? m.name.toUpperCase().includes("SHORT")
            : !m.name.toUpperCase().includes("SHORT"))
      ) ||
      (isShort
        ? assetMarkets.find((m) => {
            const s = parseStrike(m.name);
            return s !== null && s > markPrice;
          })
        : assetMarkets.find((m) => {
            const s = parseStrike(m.name);
            return s !== null && s < markPrice;
          })) ||
      assetMarkets[0] ||
      markets.find((m) => m.isBasisShield) ||
      markets[0];
    if (match) {
      setSelectedMarketPda((prev) => {
        const current = markets.find((m) => m.pda === prev);
        if (current && current.name.toUpperCase().includes(asset)) {
          const curStrike = parseStrike(current.name);
          const curMatchesOrientation =
            curStrike === null || (isShort ? curStrike > markPrice : curStrike < markPrice);
          if (curMatchesOrientation) {
            return prev;
          }
        }
        return match.pda;
      });
    }
  }, [asset, side, markets, markPrice]);

  const activeMarket = markets.find((m) => m.pda === selectedMarketPda) || markets[0] || null;

  // Derive shield strike from live market name if it contains "$XX", else smart default (~9% OTM)
  const parsedStrike = (() => {
    if (activeMarket) {
      const m = activeMarket.name.match(/\$([0-9,]+(?:\.[0-9]+)?)/);
      if (m) {
        const val = Number(m[1].replace(/,/g, ""));
        if (val > 0 && val > markPrice * 0.4 && val < markPrice * 1.8) return val;
      }
    }
    return side === "long"
      ? Number((markPrice * 0.90).toFixed(markPrice > 500 ? 0 : 2))
      : Number((markPrice * 1.10).toFixed(markPrice > 500 ? 0 : 2));
  })();

  const sizeBase = (collateralUsd * leverage) / Math.max(1e-6, markPrice);

  // Run compiled Rust `basisshield-cli shield` solver whenever parameters change
  useEffect(() => {
    let cancelled = false;
    setLoadingPlan(true);
    setPlanError(null);
    const timer = setTimeout(() => {
      solveShieldPlan({
        side,
        sizeBase,
        entryPrice: markPrice,
        markPrice,
        collateralUsd,
        maintMarginRatio: 0.05,
        fundingPerHour,
        horizonHours,
        shieldStrike: parsedStrike,
        poolUsdc: activeMarket ? Math.max(50, activeMarket.poolValueUsdc) : 250,
        poolProbYes: activeMarket ? activeMarket.priceYes : side === "long" ? 0.74 : 0.26,
        annualVol,
        maxDrawdownPct,
        durationSecs: activeMarket ? Math.max(300, activeMarket.secondsLeft) : 7 * 86400,
      })
        .then((res) => {
          if (!cancelled) setPlan(res);
        })
        .catch((err) => {
          if (!cancelled) setPlanError(err.message);
        })
        .finally(() => {
          if (!cancelled) setLoadingPlan(false);
        });
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    side,
    sizeBase,
    markPrice,
    collateralUsd,
    fundingPerHour,
    horizonHours,
    parsedStrike,
    activeMarket?.pda,
    activeMarket?.poolValueUsdc,
    activeMarket?.priceYes,
    activeMarket?.secondsLeft,
    annualVol,
    maxDrawdownPct,
  ]);

  const handleExecuteOnDevnet = async () => {
    if (!burnerKeypair || !activeMarket || !plan) return;
    setExecBusy(true);
    setExecError(null);
    setExecResult(null);
    try {
      // Auto-fund burner wallet if balance too low
      const tradeUsdc = Math.min(50, Math.max(5, Number(plan.shieldUsdcSpend.toFixed(2))));
      if (burnerUsdc < tradeUsdc + 1) {
        await onFundBurner();
      }
      const res = await executeDevnetShieldSwap(
        burnerKeypair,
        activeMarket.pda,
        plan.swapDirection,
        tradeUsdc
      );
      setExecResult({
        signature: res.signature,
        solscanUrl: res.solscanUrl,
        sharesOut: res.estimatedSharesOut,
        spendUsdc: tradeUsdc,
      });
      onSwapSuccess({
        marketName: activeMarket.name,
        marketPda: activeMarket.pda,
        direction: plan.swapDirection,
        amountUsdc: tradeUsdc,
        sharesOut: res.estimatedSharesOut,
        signature: res.signature,
        solscanUrl: res.solscanUrl,
      });
    } catch (err) {
      setExecError(err instanceof Error ? err.message : String(err));
    } finally {
      setExecBusy(false);
    }
  };

  const fmtUsd = (v: number) =>
    v >= 1000 ? `$${v.toLocaleString("en-US", { maximumFractionDigits: 2 })}` : `$${v.toFixed(2)}`;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      {/* Hero KPI Strip */}
      <div className="kpi-strip">
        <div className="kpi-cell">
          <div className="kpi-label">Perp Liquidation Cliff</div>
          <div className="kpi-value risk">
            {plan ? fmtUsd(plan.liquidationPrice) : "—"}
          </div>
          <div className="kpi-sub">
            {plan
              ? `${plan.distanceToLiqPct.toFixed(1)}% buffer · Unhedged at cliff: ${fmtUsd(plan.unhedgedEquityAtLiq)}`
              : "Computing Rust margin invariant..."}
          </div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">BasisShield Bounded Floor</div>
          <div className={`kpi-value ${plan && !plan.triggersAtStress ? "risk" : "shield"}`}>
            {plan ? fmtUsd(plan.shieldedEquityAtLiq) : "—"}
          </div>
          <div className="kpi-sub">
            {plan
              ? plan.triggersAtStress
                ? `Max drawdown capped at ${plan.boundedDrawdownPct.toFixed(1)}% (${(plan.coverageRatio * 100).toFixed(0)}% coverage)`
                : `Strike gap ${plan.strikeGapPct.toFixed(1)}%: past-strike tail floor ${fmtUsd(plan.shieldedEquityPastStrike)}`
              : "—"}
          </div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">pm-AMM Shield Cost & Convexity</div>
          <div className="kpi-value">
            {plan ? `${fmtUsd(plan.shieldUsdcSpend)}` : "—"}
          </div>
          <div className="kpi-sub">
            {plan
              ? `${plan.shieldSharesOut.toFixed(1)} ${plan.swapDirection === "usdcToNo" ? "NO" : "YES"} shares · ${plan.convexityMultiple.toFixed(2)}× payoff convexity`
              : "—"}
          </div>
        </div>
        <div className="kpi-cell">
          <div className="kpi-label">Projected Perp Funding ({horizonHours}h)</div>
          <div className="kpi-value carry">
            {plan ? `${plan.projectedFundingUsd >= 0 ? "-" : "+"}${fmtUsd(Math.abs(plan.projectedFundingUsd))}` : "—"}
          </div>
          <div className="kpi-sub">
            {feed
              ? `Live Perp APR ${feed.fundingAprPct.toFixed(1)}% · Realized Vol ${(annualVol * 100).toFixed(0)}%`
              : "Live Hyperliquid + OKX funding"}
          </div>
        </div>
      </div>

      {/* Main 2-Column Workspace */}
      <div className="desk-grid">
        {/* Left: Position Controls + 1-Tap Solana Devnet Execution */}
        <div className="panel">
          <div className="panel-header">
            <h2 className="panel-title">Perpetual Risk Parameters</h2>
            <span className="panel-tag shield">Rust Core v0.1</span>
          </div>
          <div className="panel-body">
            <div className="field">
              <label>Underlying Solana Perp</label>
              <div className="segmented">
                {(["SOL", "BTC", "ETH"] as AssetSymbol[]).map((sym) => (
                  <button
                    key={sym}
                    type="button"
                    className={`seg-btn ${asset === sym ? "active" : ""}`}
                    onClick={() => setAsset(sym)}
                  >
                    {sym}-PERP
                  </button>
                ))}
              </div>
            </div>

            <div className="field">
              <label>Position Direction</label>
              <div className="segmented two">
                <button
                  type="button"
                  className={`seg-btn ${side === "long" ? "active-shield" : ""}`}
                  onClick={() => setSide("long")}
                >
                  LONG (Buy NO Armor)
                </button>
                <button
                  type="button"
                  className={`seg-btn ${side === "short" ? "active-risk" : ""}`}
                  onClick={() => setSide("short")}
                >
                  SHORT (Buy YES Armor)
                </button>
              </div>
            </div>

            <div className="field-row">
              <div className="field">
                <label>
                  <span>Collateral (USDC)</span>
                </label>
                <input
                  type="number"
                  min={25}
                  max={25000}
                  step={25}
                  value={collateralUsd}
                  onChange={(e) => setCollateralUsd(Math.max(25, Number(e.target.value) || 25))}
                />
              </div>
              <div className="field">
                <label>
                  <span>Horizon (Hours)</span>
                </label>
                <input
                  type="number"
                  min={1}
                  max={168}
                  step={1}
                  value={horizonHours}
                  onChange={(e) => setHorizonHours(Math.max(1, Number(e.target.value) || 1))}
                />
              </div>
            </div>

            <div className="field">
              <label>
                <span>Leverage</span>
                <span className="mono">{leverage.toFixed(1)}× ({fmtUsd(collateralUsd * leverage)} notional)</span>
              </label>
              <input
                type="range"
                min={2}
                max={15}
                step={0.5}
                value={leverage}
                onChange={(e) => setLeverage(Number(e.target.value))}
              />
            </div>

            <div className="field">
              <label>
                <span>Max Drawdown Floor Target</span>
                <span className="mono">{maxDrawdownPct}% max loss</span>
              </label>
              <input
                type="range"
                min={20}
                max={80}
                step={5}
                value={maxDrawdownPct}
                onChange={(e) => setMaxDrawdownPct(Number(e.target.value))}
              />
            </div>

            <div className="field">
              <label>Target Live Devnet pm-AMM Market</label>
              <select
                value={selectedMarketPda}
                onChange={(e) => setSelectedMarketPda(e.target.value)}
              >
                {markets.map((m) => (
                  <option key={m.pda} value={m.pda}>
                    {m.isBasisShield ? "[BasisShield] " : ""}
                    {m.name} (YES {(m.priceYes * 100).toFixed(0)}%, TVL ${m.poolValueUsdc.toFixed(0)})
                  </option>
                ))}
              </select>
            </div>

            <div className="formula-box">
              <div>
                <strong>On-Chain Program:</strong> PREDICT pm-AMM (<code>GV1FM…N16y</code>)
              </div>
              <div>
                <strong>Swap Route:</strong>{" "}
                {plan ? `${plan.swapDirection}, avg ${fmtUsd(plan.avgSharePrice)}/share, 2% fee` : "Pending"}
              </div>
              <div>
                <strong>Price Impact:</strong>{" "}
                {plan ? `${plan.priceImpactBps.toFixed(1)} bps after dynamic L_eff = L₀√(T−t)` : "Pending"}
              </div>
            </div>

            <button
              type="button"
              className="btn-primary"
              disabled={execBusy || !activeMarket || !plan}
              onClick={handleExecuteOnDevnet}
            >
              {execBusy
                ? "Broadcasting Devnet Swap…"
                : `Execute 1-Tap Shield on Devnet (${
                    plan ? Math.min(50, Math.max(5, Number(plan.shieldUsdcSpend.toFixed(0)))) : 10
                  } mUSDC)`}
            </button>

            {execResult && (
              <div className="tx-banner">
                <strong>Confirmed on Solana Devnet!</strong>
                <span className="mono">
                  Spent {execResult.spendUsdc.toFixed(2)} mUSDC → ~{execResult.sharesOut.toFixed(2)} shield shares
                </span>
                <a href={execResult.solscanUrl} target="_blank" rel="noreferrer" className="mono">
                  Inspect TX {execResult.signature.slice(0, 16)}… on Solscan Devnet ↗
                </a>
              </div>
            )}

            {execError && (
              <div className="tx-banner error">
                <strong>Execution Error:</strong> {execError}
              </div>
            )}
            {planError && (
              <div className="tx-banner error">
                <strong>Solver Error:</strong> {planError}
              </div>
            )}
          </div>
        </div>

        {/* Right: Payoff & Liquidation Cliff Chart + Microstructure Breakdown */}
        <div className="panel">
          <div className="panel-header">
            <h2 className="panel-title">Terminal Equity & Liquidation-Cliff Shield Curve</h2>
            <span className="panel-tag">
              {loadingPlan ? "Recalculating..." : "Zero-Mock Rust Invariant"}
            </span>
          </div>
          <div className="panel-body">
            {plan && !plan.triggersAtStress && (
              <div className="tx-banner error">
                <strong>Strike-to-Liquidation Basis Gap ({plan.strikeGapPct.toFixed(1)}%):</strong>{" "}
                Perp liquidation ({fmtUsd(plan.liquidationPrice)}) triggers before the {fmtUsd(plan.shieldStrike)}{" "}
                pm-AMM strike pays out. Lower leverage or route to a closer strike pool for zero-gap cliff armor.
              </div>
            )}
            {plan && (
              <PayoffChart
                curve={plan.payoffCurve}
                markPrice={markPrice}
                liquidationPrice={plan.liquidationPrice}
                shieldStrike={plan.shieldStrike}
                collateralUsd={collateralUsd}
                shieldedAtLiq={plan.shieldedEquityAtLiq}
                unhedgedAtLiq={plan.unhedgedEquityAtLiq}
                side={side}
              />
            )}

            {plan && (
              <div className="ledger-table-wrap">
                <table className="ledger-table">
                  <thead>
                    <tr>
                      <th>Metric</th>
                      <th>Unhedged Perp</th>
                      <th>BasisShield (Perp + pm-AMM)</th>
                      <th>Delta / Edge</th>
                    </tr>
                  </thead>
                  <tbody className="mono">
                    <tr>
                      <td>Position Notional & Size</td>
                      <td>{fmtUsd(plan.notionalUsd)} ({sizeBase.toFixed(3)} {asset})</td>
                      <td>+ {plan.shieldSharesOut.toFixed(2)} binary shares ($1 payout)</td>
                      <td>{plan.convexityMultiple.toFixed(2)}× convexity</td>
                    </tr>
                    <tr>
                      <td>Equity at Liquidation Cliff ({fmtUsd(plan.liquidationPrice)})</td>
                      <td style={{ color: "var(--accent-risk)" }}>{fmtUsd(plan.unhedgedEquityAtLiq)}</td>
                      <td style={{ color: plan.triggersAtStress ? "var(--accent-shield)" : "var(--accent-risk)", fontWeight: 600 }}>
                        {fmtUsd(plan.shieldedEquityAtLiq)}
                      </td>
                      <td style={{ color: plan.triggersAtStress ? "var(--accent-shield)" : "var(--accent-risk)" }}>
                        {plan.triggersAtStress
                          ? `+${fmtUsd(plan.shieldedEquityAtLiq - plan.unhedgedEquityAtLiq)} saved`
                          : `Gap (${fmtUsd(plan.shieldedEquityPastStrike)} past strike)`}
                      </td>
                    </tr>
                    <tr>
                      <td>Breach Probability (Black-Scholes vs pm-AMM)</td>
                      <td>BS Fair: {(plan.fairBreachProb * 100).toFixed(2)}%</td>
                      <td>pm-AMM Implied: {(plan.pmAmmImpliedProb * 100).toFixed(2)}%</td>
                      <td>
                        {plan.mispricingEdgeBps >= 0 ? "+" : ""}
                        {plan.mispricingEdgeBps.toFixed(0)} bps edge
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
