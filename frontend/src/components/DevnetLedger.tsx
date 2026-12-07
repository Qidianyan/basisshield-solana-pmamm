import type { DevnetMarket, DevnetReceipts } from "../lib/types";

interface LiveUserTx {
  marketName: string;
  marketPda: string;
  direction: string;
  amountUsdc: number;
  sharesOut: number;
  signature: string;
  solscanUrl: string;
}

interface Props {
  markets: DevnetMarket[];
  receipts: DevnetReceipts | null;
  sessionTxs: LiveUserTx[];
}

export function DevnetLedger({ markets, receipts, sessionTxs }: Props) {
  const allSwaps = [
    ...sessionTxs.map((t) => ({
      origin: "Session Burner",
      asset: t.marketName.slice(0, 34),
      direction: t.direction,
      amountInUsdc: t.amountUsdc,
      sharesOut: t.sharesOut,
      confirmedSlot: undefined as number | undefined,
      signature: t.signature,
      solscanTxUrl: t.solscanUrl,
    })),
    ...(receipts?.swaps || []).map((s) => ({
      origin: "Protocol Seed Proof",
      asset: (s.marketName || `${s.asset} Shield`).replace(/^BasisShield:\s*/i, ""),
      direction: s.direction,
      amountInUsdc: s.amountInUsdc,
      sharesOut: s.quotedSharesOut,
      confirmedSlot: s.confirmedSlot,
      signature: s.signature,
      solscanTxUrl: s.solscanTxUrl,
    })),
  ];

  const marketSeeds = (receipts?.markets || [])
    .filter((m) => Boolean(m.createSignature && m.solscanCreateTxUrl))
    .map((m) => ({
      origin: "Pool Seed Proof",
      asset: m.name.replace(/^BasisShield:\s*/i, ""),
      direction: "createMarket",
      amountInUsdc: m.initialDepositUsdc,
      sharesOut: m.initialDepositUsdc,
      signature: m.createSignature as string,
      solscanTxUrl: m.solscanCreateTxUrl as string,
    }));

  const receiptRows = [...allSwaps, ...marketSeeds];

  const totalSwapVol = allSwaps.reduce((sum, s) => sum + s.amountInUsdc, 0);
  const seedLiquidity = receipts?.tractionSummary?.totalSeedLiquidityUsdc ?? 0;
  const totalFlow = totalSwapVol + seedLiquidity;
  const verifiedTxCount =
    (receipts?.tractionSummary?.verifiedTransactionCount ?? 0) + sessionTxs.length;
  const assetsLabel =
    receipts?.tractionSummary?.assetsSeeded?.join("/") ||
    receipts?.tractionSummary?.assetsCovered?.join("/") ||
    "SOL/BTC";

  return (
    <div style={{ display: "grid", gridTemplateColumns: "1fr", gap: 20 }}>
      {/* Live Devnet TX Receipts */}
      <div className="panel">
        <div className="panel-header">
          <h2 className="panel-title">Verifiable Solana Devnet Execution Receipts</h2>
          <span className="panel-tag shield">
            {allSwaps.length} Confirmed On-Chain Swaps ({verifiedTxCount} RPC-Verified TXs, ${totalFlow.toFixed(0)} {assetsLabel} On-Chain Flow)
          </span>
        </div>
        <div className="ledger-table-wrap">
          <table className="ledger-table">
            <thead>
              <tr>
                <th>Origin</th>
                <th>Market / Shield</th>
                <th>Instruction</th>
                <th>Capital (mUSDC)</th>
                <th>Shares / TVL</th>
                <th>Solscan Devnet Proof</th>
              </tr>
            </thead>
            <tbody className="mono">
              {receiptRows.length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ color: "var(--text-muted)" }}>
                    No confirmed Devnet receipts recorded yet. Click Execute 1-Tap Shield above to broadcast a live swap.
                  </td>
                </tr>
              ) : (
                receiptRows.map((s) => (
                  <tr key={s.signature}>
                    <td>
                      <span className={`pill ${s.origin === "Session Burner" ? "pill-shield" : "pill-neutral"}`}>
                        {s.origin}
                      </span>
                    </td>
                    <td>{s.asset}</td>
                    <td>{s.direction}</td>
                    <td>${s.amountInUsdc.toFixed(2)}</td>
                    <td>
                      {s.direction === "createMarket"
                        ? `$${s.sharesOut.toFixed(0)} LP Seed`
                        : `${s.sharesOut.toFixed(2)} shares`}
                    </td>
                    <td>
                      <a href={s.solscanTxUrl} target="_blank" rel="noreferrer">
                        {s.signature.slice(0, 14)}…{s.signature.slice(-6)} ↗
                      </a>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Live Active Devnet pm-AMM Markets */}
      <div className="panel">
        <div className="panel-header">
          <h2 className="panel-title">Live Solana Devnet pm-AMM Markets (Accrued Dynamic Lₜ)</h2>
          <span className="panel-tag">{markets.length} Active On-Chain Pools</span>
        </div>
        <div className="ledger-table-wrap">
          <table className="ledger-table">
            <thead>
              <tr>
                <th>Market</th>
                <th>YES / NO Prob</th>
                <th>Pool TVL (mUSDC)</th>
                <th>Time Left</th>
                <th>On-Chain Account</th>
              </tr>
            </thead>
            <tbody className="mono">
              {markets.slice(0, 10).map((m) => (
                <tr key={m.pda}>
                  <td style={{ fontFamily: "var(--font-sans)", fontWeight: m.isBasisShield ? 600 : 400 }}>
                    {m.isBasisShield && (
                      <span className="pill pill-shield" style={{ marginRight: 8 }}>
                        BASISSHIELD
                      </span>
                    )}
                    {m.name}
                  </td>
                  <td>
                    <span style={{ color: "var(--accent-shield)" }}>{(m.priceYes * 100).toFixed(1)}%</span>
                    {" / "}
                    <span style={{ color: "var(--accent-risk)" }}>{(m.priceNo * 100).toFixed(1)}%</span>
                  </td>
                  <td>${m.poolValueUsdc.toFixed(2)}</td>
                  <td>{(m.secondsLeft / 3600).toFixed(1)}h</td>
                  <td>
                    <a href={m.solscanUrl} target="_blank" rel="noreferrer">
                      {m.pda.slice(0, 8)}…{m.pda.slice(-4)} ↗
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
