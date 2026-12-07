import { useState } from "react";
import type { PayoffPoint } from "../lib/types";

interface Props {
  curve: PayoffPoint[];
  markPrice: number;
  liquidationPrice: number;
  shieldStrike: number;
  collateralUsd: number;
  shieldedAtLiq: number;
  unhedgedAtLiq: number;
  side: "long" | "short";
}

export function PayoffChart({
  curve,
  markPrice,
  liquidationPrice,
  shieldStrike,
  collateralUsd,
  shieldedAtLiq,
  unhedgedAtLiq,
  side,
}: Props) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  if (!curve.length) return null;

  const W = 740;
  const H = 310;
  const padL = 62;
  const padR = 24;
  const padT = 24;
  const padB = 42;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const minS = curve[0].spot;
  const maxS = curve[curve.length - 1].spot;
  const maxY = Math.max(
    collateralUsd * 1.65,
    ...curve.map((p) => Math.max(p.unhedged, p.shielded))
  );

  const sx = (s: number) => padL + ((s - minS) / Math.max(1e-9, maxS - minS)) * plotW;
  const sy = (v: number) => padT + plotH - (Math.max(0, v) / Math.max(1e-9, maxY)) * plotH;

  const toPath = (pts: PayoffPoint[], key: "unhedged" | "shielded") =>
    pts
      .map((p, i) => `${i === 0 ? "M" : "L"}${sx(p.spot).toFixed(1)},${sy(p[key]).toFixed(1)}`)
      .join(" ");

  const unhedgedPath = toPath(curve, "unhedged");
  const shieldedPath = toPath(curve, "shielded");

  // Highlight liquidation danger zone on x-axis
  const liqX = Math.max(padL, Math.min(W - padR, sx(liquidationPrice)));
  const dangerX = side === "long" ? padL : liqX;
  const dangerW = side === "long" ? Math.max(0, liqX - padL) : Math.max(0, W - padR - liqX);

  const strikeX = Math.max(padL, Math.min(W - padR, sx(shieldStrike)));
  const markX = Math.max(padL, Math.min(W - padR, sx(markPrice)));

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * maxY);
  const xTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => minS + f * (maxS - minS));

  const hovered = hoverIdx !== null ? curve[hoverIdx] : null;
  const fmtPx = (v: number) => (v >= 1000 ? `$${v.toFixed(0)}` : `$${v.toFixed(2)}`);

  return (
    <div className="chart-wrap">
      <div className="chart-legend">
        <span className="legend-swatch">
          <span className="swatch-line" style={{ background: "var(--accent-shield)", height: 3 }} />
          <span>BasisShield Bounded Equity</span>
        </span>
        <span className="legend-swatch">
          <span
            className="swatch-line"
            style={{
              background: "transparent",
              borderTop: "2px dashed var(--accent-risk)",
            }}
          />
          <span>Unhedged Perp Equity</span>
        </span>
        <span className="legend-swatch">
          <span className="swatch-line" style={{ background: "var(--accent-carry)" }} />
          <span>pm-AMM Strike ({fmtPx(shieldStrike)})</span>
        </span>
        {hovered && (
          <span className="mono" style={{ marginLeft: "auto", color: "var(--text-primary)", fontSize: 12 }}>
            Spot {fmtPx(hovered.spot)}, Unhedged ${hovered.unhedged.toFixed(1)},{" "}
            <strong style={{ color: "var(--accent-shield)" }}>
              Shielded ${hovered.shielded.toFixed(1)}
            </strong>{" "}
            {hovered.payout > 0 ? `(+${hovered.payout.toFixed(1)} payout)` : ""}
          </span>
        )}
      </div>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        style={{ width: "100%", height: "auto", display: "block", background: "var(--bg-ground)", border: "1px solid var(--border-subtle)" }}
        onMouseLeave={() => setHoverIdx(null)}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const mx = ((e.clientX - rect.left) / rect.width) * W;
          const rel = (mx - padL) / plotW;
          if (rel >= 0 && rel <= 1) {
            setHoverIdx(Math.min(curve.length - 1, Math.max(0, Math.round(rel * (curve.length - 1)))));
          }
        }}
        role="img"
        aria-label="Perpetual equity versus BasisShield hedged equity payoff curve"
      >
        {/* Liquidation Danger Zone */}
        <rect
          x={dangerX}
          y={padT}
          width={dangerW}
          height={plotH}
          fill="oklch(50% 0.175 28 / 0.08)"
        />
        <text
          x={dangerX + 8}
          y={padT + 16}
          fontSize="10"
          fontFamily="var(--font-mono)"
          fill="var(--accent-risk)"
          fontWeight="600"
        >
          LIQUIDATION CLIFF ZONE
        </text>

        {/* Horizontal Grid */}
        {yTicks.map((val, idx) => {
          const y = sy(val);
          return (
            <g key={idx}>
              <line
                x1={padL}
                y1={y}
                x2={W - padR}
                y2={y}
                stroke="var(--border-subtle)"
                strokeWidth={idx === 0 ? 1.2 : 0.7}
              />
              <text
                x={padL - 8}
                y={y + 3.5}
                textAnchor="end"
                fontSize="10.5"
                fontFamily="var(--font-mono)"
                fill="var(--text-muted)"
              >
                ${val.toFixed(0)}
              </text>
            </g>
          );
        })}

        {/* Initial Collateral Reference */}
        <line
          x1={padL}
          y1={sy(collateralUsd)}
          x2={W - padR}
          y2={sy(collateralUsd)}
          stroke="var(--text-muted)"
          strokeDasharray="2 4"
          strokeWidth={1}
        />
        <text
          x={W - padR - 4}
          y={sy(collateralUsd) - 5}
          textAnchor="end"
          fontSize="10"
          fontFamily="var(--font-mono)"
          fill="var(--text-muted)"
        >
          Initial Collateral (${collateralUsd.toFixed(0)})
        </text>

        {/* Vertical Guides: Liquidation, Shield Strike, Mark */}
        <line
          x1={liqX}
          y1={padT}
          x2={liqX}
          y2={padT + plotH}
          stroke="var(--accent-risk)"
          strokeWidth={1.3}
          strokeDasharray="3 3"
        />
        <line
          x1={strikeX}
          y1={padT}
          x2={strikeX}
          y2={padT + plotH}
          stroke="var(--accent-carry)"
          strokeWidth={1.2}
          strokeDasharray="4 2"
        />
        <line
          x1={markX}
          y1={padT}
          x2={markX}
          y2={padT + plotH}
          stroke="var(--text-primary)"
          strokeWidth={1}
          opacity={0.45}
        />

        {/* Curves */}
        <path
          d={unhedgedPath}
          fill="none"
          stroke="var(--accent-risk)"
          strokeWidth={2}
          strokeDasharray="6 4"
        />
        <path
          d={shieldedPath}
          fill="none"
          stroke="var(--accent-shield)"
          strokeWidth={2.7}
        />

        {/* Floor Rescue Annotation Badge cleanly offset left of jump */}
        {shieldedAtLiq > unhedgedAtLiq + 2 && (
          <g>
            <line
              x1={liqX}
              y1={sy(unhedgedAtLiq)}
              x2={liqX}
              y2={sy(shieldedAtLiq)}
              stroke="var(--accent-shield)"
              strokeWidth={3}
            />
            <circle cx={liqX} cy={sy(shieldedAtLiq)} r={4.5} fill="var(--accent-shield)" />
            <circle cx={liqX} cy={sy(unhedgedAtLiq)} r={3.5} fill="var(--accent-risk)" />
            <rect
              x={liqX > W * 0.55 ? liqX - 154 : padL + 8}
              y={Math.max(padT + 22, sy(shieldedAtLiq) - 28)}
              width={142}
              height={20}
              rx={2}
              fill="var(--bg-surface)"
              stroke="var(--accent-shield)"
              strokeWidth={1}
            />
            <text
              x={(liqX > W * 0.55 ? liqX - 154 : padL + 8) + 71}
              y={Math.max(padT + 22, sy(shieldedAtLiq) - 28) + 13.5}
              textAnchor="middle"
              fontSize="10.5"
              fontFamily="var(--font-mono)"
              fontWeight="600"
              fill="var(--accent-shield)"
            >
              FLOOR +${(shieldedAtLiq - unhedgedAtLiq).toFixed(0)} SAVED
            </text>
          </g>
        )}

        {/* Interactive Hover Crosshair */}
        {hovered && (
          <g>
            <line
              x1={sx(hovered.spot)}
              y1={padT}
              x2={sx(hovered.spot)}
              y2={padT + plotH}
              stroke="var(--text-primary)"
              strokeWidth={1}
              opacity={0.6}
            />
            <circle cx={sx(hovered.spot)} cy={sy(hovered.shielded)} r={4.5} fill="var(--accent-shield)" />
            <circle cx={sx(hovered.spot)} cy={sy(hovered.unhedged)} r={3.5} fill="var(--accent-risk)" />
          </g>
        )}

        {/* X Axis Ticks */}
        {xTicks.map((val, idx) => (
          <text
            key={idx}
            x={sx(val)}
            y={H - 16}
            textAnchor="middle"
            fontSize="10.5"
            fontFamily="var(--font-mono)"
            fill="var(--text-muted)"
          >
            {fmtPx(val)}
          </text>
        ))}
        <text
          x={padL + plotW / 2}
          y={H - 3}
          textAnchor="middle"
          fontSize="10"
          fontFamily="var(--font-mono)"
          fill="var(--text-muted)"
        >
          Terminal spot price at expiry (USD) | Mark {fmtPx(markPrice)} | Liq {fmtPx(liquidationPrice)}
        </text>
      </svg>
    </div>
  );
}
