# BasisShield — Solana Perps × Paradigm Dynamic pm-AMM Convexity & Tail-Risk Engine

> **Solana Foundation "Perps and Prediction Markets" Sprint (Dec 2026)** · Main Track + PREDICT Spark `pm-AMM` Sponsor Bounty · **Singapore**

**BasisShield** turns live Solana `pm-AMM` binary outcome pools (`GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`) into **one-tap on-chain Liquidation Armor** for perpetual futures traders, a **delta-neutral LVR neutralizer** for `pm-AMM` liquidity providers, and a **4-layer native Pyth `PriceUpdateV2` settlement circuit breaker**.

---

## Live Solana Devnet Verification (Real On-Chain Proofs)

- **PREDICT `pm-AMM` Program ID (Devnet)**: [`GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`](https://solscan.io/account/GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y?cluster=devnet)
- **Live Devnet Shield Market 1 (`SOL > $57`, 7d)**: PDA [`EnBSrAe4Mf5Q7RxjREh7sgTGLtDNjoyJzLDNuEeh2pUd`](https://solscan.io/account/EnBSrAe4Mf5Q7RxjREh7sgTGLtDNjoyJzLDNuEeh2pUd?cluster=devnet)
  - Confirmed Shield Swap (`usdcToNo`, `25 mUSDC` → `78.08 NO shares`): [`2CdUuhPDMG7QRj...jisAMX`](https://solscan.io/tx/2CdUuhPDMG7QRjDumqebeuiuvzMQQXKyd5VHcVvzsKmfBuiEgtphPebythCSixVDyv1C3jXdMMNc9udUZKjisAMX?cluster=devnet)
- **Live Devnet Shield Market 2 (`BTC > $45500`, 7d)**: PDA [`BdYJVAu63R2qWLYAYNNdCP63RJpYNZNFFpYpvVwCQKp2`](https://solscan.io/account/BdYJVAu63R2qWLYAYNNdCP63RJpYNZNFFpYpvVwCQKp2?cluster=devnet)
  - Confirmed Shield Swap (`usdcToNo`, `20 mUSDC` → `68.12 NO shares`): [`2MxAg8PwmKbSPJ...BjVfwr`](https://solscan.io/tx/2MxAg8PwmKbSPJWucv4UGfRWeXeVn36Ybpxyx74VbgwqY1tqopFB5d6AFMokNcD9eAVPY9vTp6KKUMPFqqBjVfwr?cluster=devnet)
- **Live On-Chain Pyth Push Oracle Decoding**: Direct Solana Devnet `getMultipleAccounts` binary decoding of `PriceUpdateV2` (`7UVimff...` SOL/USD, `4cSM2e6...` BTC/USD, `42amVS4...` ETH/USD) verified inside Rust (`0x22f123639d7ef4cd`).

---

## Architecture

1. **`core-rs/` (Zero-Dependency Deterministic Rust Core)**:
   - Exact Paradigm static/dynamic `pm-AMM` Gaussian invariant $(y-x)\Phi\!\left(\frac{y-x}{L_t}\right) + L_t\phi\!\left(\frac{y-x}{L_t}\right) - y = 0$ with $L_t = L_0\sqrt{\max(T-t,1)}$, 200 bps USDC-leg fee, ±5.9 sell-side $z$-clamp, and solvency verification.
   - Perpetual futures liquidation, funding-rate accrual, partial-liquidation cascade simulator, Mode A Event-Convexity Shield bisection solver, and Mode B LP LVR delta-neutral hedge ($\Delta_{\text{LP}} = -w(y-x)\cdot\frac{\phi(d_2)}{S\sigma\sqrt{\tau}}$).
   - Native Solana Pyth `PriceUpdateV2` binary account decoder + 4-layer settlement circuit breaker (`VerificationLevel::Full`, staleness/clock-skew guard, confidence-band width cap, cross-venue perp basis divergence guard).
   - **1,250+ deterministic property, fuzz & adversarial tests** (`cargo test --release`).
2. **`server/` (Node.js + `@pm-amm/sdk` + Live Solana Devnet RPC Bridge)**:
   - Live batched Solana Devnet Pyth `PriceUpdateV2` RPC reader + Hyperliquid & OKX perpetual funding + Kraken spot cross-check.
   - Live Solana Devnet `pm-AMM` market discovery (`fetchAllMarkets(443)`), dynamic `L_eff` swap quotation, and Predict Devnet Faucet proxy.
3. **`frontend/` (React + TypeScript + Vite Swiss Quantitative Risk Desk)**:
   - Zero-popup Devnet 1-Tap Burner Wallet (auto-funded via Predict Devnet Faucet) executing real `@pm-amm/sdk` on-chain swaps directly from the browser.
   - Interactive SVG Payoff & Liquidation-Cliff Shield Curve, Paradigm Dynamic `pm-AMM` Value Manifold Chart, and Interactive Adversarial Oracle Circuit-Breaker Lab.

---

## Quick Start (1-Minute Local Launch & Verification)

```bash
# 1. Build & run 1,250+ deterministic Rust adversarial tests
cd core-rs
CARGO_BUILD_JOBS=2 cargo test --release -- --test-threads=2
CARGO_BUILD_JOBS=2 cargo build --release --bin basisshield-cli

# 2. Install & verify Node + Solana Devnet + Rust integration tests
cd ../server
npm install
npm test

# 3. Build production frontend
cd ../frontend
npm install
npm run build

# 4. Start full stack (serves built UI + live Solana Devnet API on http://127.0.0.1:8787)
cd ../server
npm start
```

Optional: execute a fresh live Solana Devnet market creation + shield swap proof (ephemeral in-memory Devnet keypair — never writes secret keys to disk):
```bash
cd server && npm run devnet-proof
```

---

## License

MIT License. Uses open-source `@pm-amm/sdk`, `@solana/web3.js`, `@anchor-lang/core`, and Solana Pyth `PriceUpdateV2` public account layouts.
