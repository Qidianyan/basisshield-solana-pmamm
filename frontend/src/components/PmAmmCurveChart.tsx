interface Props {
  poolProbYes: number;
  remainingLRatio: number;
  poolValueUsd: number;
}

// Fast accurate normal PDF & inverse CDF for smooth SVG curve plotting
function normPdf(z: number): number {
  return 0.3989422804014327 * Math.exp(-0.5 * z * z);
}

function normInvCdf(p: number): number {
  const pc = Math.min(0.9999, Math.max(0.0001, p));
  // Beasley-Springer-Moro approximation
  const a = [2.50662823884, -18.61500062529, 41.39119773534, -25.44106049637];
  const b = [-8.4735109309, 23.08336743743, -21.06224101826, 3.13082909833];
  const c = [
    0.3374754822726147, 0.9761690190917186, 0.1607979714918209,
    0.0276438810333863, 0.0038405729373609, 0.0003951896511919,
    0.0000321767881768, 0.0000002888167364, 0.0000003960315187,
  ];
  const y = pc - 0.5;
  if (Math.abs(y) < 0.42) {
    const r = y * y;
    return (
      (y * (((a[3] * r + a[2]) * r + a[1]) * r + a[0])) /
      ((((b[3] * r + b[2]) * r + b[1]) * r + b[0]) * r + 1)
    );
  }
  const r = Math.log(-Math.log(y > 0 ? 1 - pc : pc));
  let x = c[0];
  let pwr = 1;
  for (let i = 1; i < c.length; i++) {
    pwr *= r;
    x += c[i] * pwr;
  }
  return y < 0 ? -x : x;
}

export function PmAmmCurveChart({ poolProbYes, remainingLRatio, poolValueUsd }: Props) {
  const W = 740;
  const H = 260;
  const padL = 58;
  const padR = 24;
  const padT = 22;
  const padB = 38;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const pClamped = Math.min(0.98, Math.max(0.02, poolProbYes));
  const lRatio = Math.min(1, Math.max(0.15, remainingLRatio));
  // Normalize peak V_0(0.5) = 1.0
  const peak = normPdf(0);
  const probs = Array.from({ length: 81 }, (_, i) => 0.01 + (0.98 * i) / 80);

  const sx = (p: number) => padL + p * plotW;
  const sy = (normV: number) => padT + plotH - (normV / peak) * plotH * 0.92;

  const staticPath = probs
    .map((p, i) => `${i === 0 ? "M" : "L"}${sx(p).toFixed(1)},${sy(normPdf(normInvCdf(p))).toFixed(1)}`)
    .join(" ");

  const dynamicPath = probs
    .map(
      (p, i) =>
        `${i === 0 ? "M" : "L"}${sx(p).toFixed(1)},${sy(lRatio * normPdf(normInvCdf(p))).toFixed(1)}`
    )
    .join(" ");

  const curZ = normInvCdf(pClamped);
  const curV = lRatio * normPdf(curZ);
  // Tangent slope dV/dP = -L_t * z
  const slope = -lRatio * curZ;
  const dp = 0.14;
  const t1P = Math.max(0.02, pClamped - dp);
  const t2P = Math.min(0.98, pClamped + dp);
  const t1V = Math.max(0, Math.min(peak * 1.04, curV + slope * (t1P - pClamped)));
  const t2V = Math.max(0, Math.min(peak * 1.04, curV + slope * (t2P - pClamped)));

  return (
    <div className="chart-wrap">
      <div className="chart-legend">
        <span className="legend-swatch">
          <span className="swatch-line" style={{ background: "var(--text-muted)", borderTop: "1.5px dashed var(--text-muted)" }} />
          <span>Static pm-AMM V₀(P) = L₀·φ(Φ⁻¹(P))</span>
        </span>
        <span className="legend-swatch">
          <span className="swatch-line" style={{ background: "var(--accent-shield)", height: 3 }} />
          <span>Dynamic Lₜ = L₀√(1 − t/T) ({(lRatio * 100).toFixed(0)}% remaining)</span>
        </span>
        <span className="legend-swatch">
          <span className="swatch-line" style={{ background: "var(--accent-carry)" }} />
          <span>LP Tangent ∂V/∂P = −(y − x) (Perp Hedge Slope)</span>
        </span>
      </div>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        style={{ width: "100%", height: "auto", display: "block", background: "var(--bg-ground)", border: "1px solid var(--border-subtle)" }}
        role="img"
        aria-label="Paradigm dynamic pm-AMM pool value curve and tangent hedge slope"
      >
        {[0, 0.25, 0.5, 0.75, 1].map((p) => (
          <g key={p}>
            <line
              x1={sx(p)}
              y1={padT}
              x2={sx(p)}
              y2={padT + plotH}
              stroke="var(--border-subtle)"
              strokeWidth={p === 0.5 ? 1.1 : 0.7}
            />
            <text
              x={sx(p)}
              y={H - 16}
              textAnchor="middle"
              fontSize="10.5"
              fontFamily="var(--font-mono)"
              fill="var(--text-muted)"
            >
              {(p * 100).toFixed(0)}%
            </text>
          </g>
        ))}
        <line x1={padL} y1={padT + plotH} x2={W - padR} y2={padT + plotH} stroke="var(--border-strong)" />

        <path d={staticPath} fill="none" stroke="var(--text-muted)" strokeWidth={1.6} strokeDasharray="5 4" />
        <path d={dynamicPath} fill="none" stroke="var(--accent-shield)" strokeWidth={2.6} />

        {/* Tangent Line showing exact directional delta hedged by Solana Perps */}
        <line
          x1={sx(t1P)}
          y1={sy(t1V)}
          x2={sx(t2P)}
          y2={sy(t2V)}
          stroke="var(--accent-carry)"
          strokeWidth={2.2}
        />
        <circle cx={sx(pClamped)} cy={sy(curV)} r={5} fill="var(--accent-shield)" stroke="var(--bg-surface)" strokeWidth={1.5} />
        <rect
          x={pClamped > 0.58 ? sx(pClamped) - 188 : sx(pClamped) + 10}
          y={Math.min(padT + plotH - 28, sy(curV) + 10)}
          width={178}
          height={20}
          rx={2}
          fill="var(--bg-surface)"
          stroke="var(--border-strong)"
          strokeWidth={1}
        />
        <text
          x={(pClamped > 0.58 ? sx(pClamped) - 188 : sx(pClamped) + 10) + 89}
          y={Math.min(padT + plotH - 28, sy(curV) + 10) + 13.5}
          textAnchor="middle"
          fontSize="10.5"
          fontFamily="var(--font-mono)"
          fontWeight="600"
          fill="var(--text-primary)"
        >
          P={(pClamped * 100).toFixed(1)}% | LP ${poolValueUsd.toFixed(0)}
        </text>

        <text
          x={padL + plotW / 2}
          y={H - 3}
          textAnchor="middle"
          fontSize="10"
          fontFamily="var(--font-mono)"
          fill="var(--text-muted)"
        >
          Outcome token implied probability P(YES) | Paradigm Gaussian invariant
        </text>
      </svg>
    </div>
  );
}
