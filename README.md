# BasisShield — Solana Perps × Paradigm Dynamic pm-AMM Convexity & Tail-Risk Engine

> **Solana Foundation "Perps and Prediction Markets" Sprint (Dec 2026)** · Main Track + PREDICT Spark `pm-AMM` Sponsor Bounty · **Singapore**  
> **Live Public Demo**: [`https://basisshield-solana-pmamm.onrender.com`](https://basisshield-solana-pmamm.onrender.com)

**BasisShield** turns live Solana `pm-AMM` binary outcome pools (`GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`) into **one-tap on-chain Liquidation Armor** for perpetual futures traders, a **delta-neutral LVR neutralizer** for `pm-AMM` liquidity providers, and a **4-layer native Pyth `PriceUpdateV2` settlement circuit breaker**.

---

## Live Solana Devnet Verification (9/9 RPC-Verified On-Chain Proofs · `$845 mUSDC` Flow)

Every transaction below is independently verifiable via Solana Devnet RPC (`npm run verify-receipts`, asserting `getTransaction(..., { commitment: "confirmed" }).meta.err === null`):

- **PREDICT `pm-AMM` Program ID (Devnet)**: [`GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`](https://solscan.io/account/GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y?cluster=devnet)
- **Active BasisShield Markets**: **4 live Solana Devnet pools** (`$800 mUSDC` seeded liquidity across 3 distinct ephemeral builder wallets) + live multi-asset routing across active Devnet **SOL, BTC, and ETH** `pm-AMM` pools:

| Proof Item | Asset / Scope | Capital / Output | Confirmed Slot | Solscan Devnet Verification |
| :--- | :--- | :--- | :---: | :--- |
| **Market #1 (`SOL > $57`, 7d)** | SOL Long Shield | `$200 mUSDC` LP Seed | `529,485,105` | [Account ↗](https://solscan.io/account/EnBSrAe4Mf5Q7RxjREh7sgTGLtDNjoyJzLDNuEeh2pUd?cluster=devnet) · [Create TX ↗](https://solscan.io/tx/23drMXhW286XxcCsS6y9cZ6eu5MELCTu647fDSLH2dimNeyq1VTxsmnaug7AAqYWRevkcXdxzJJxaKQDJFTbriFG?cluster=devnet) |
| **Shield Swap #1 (`usdcToNo`)** | SOL Long Armor | `25 mUSDC` → `78.08 NO` | `529,485,134` | [Swap TX ↗](https://solscan.io/tx/2CdUuhPDMG7QRjDumqebeuiuvzMQQXKyd5VHcVvzsKmfBuiEgtphPebythCSixVDyv1C3jXdMMNc9udUZKjisAMX?cluster=devnet) |
| **Market #2 (`BTC > $45500`, 7d)** | BTC Long Shield | `$200 mUSDC` LP Seed | `529,485,156` | [Account ↗](https://solscan.io/account/BdYJVAu63R2qWLYAYNNdCP63RJpYNZNFFpYpvVwCQKp2?cluster=devnet) · [Create TX ↗](https://solscan.io/tx/3zGipCi712KbPpW2TbRY9FWQC1gxAUyiNgxasztoUcdufVAyQL4t74TEmrqJDyDj9bHNURLSMm6C5h3hWxaMDDwP?cluster=devnet) |
| **Shield Swap #2 (`usdcToNo`)** | BTC Long Armor | `20 mUSDC` → `68.12 NO` | `529,485,183` | [Swap TX ↗](https://solscan.io/tx/2MxAg8PwmKbSPJWucv4UGfRWeXeVn36Ybpxyx74VbgwqY1tqopFB5d6AFMokNcD9eAVPY9vTp6KKUMPFqqBjVfwr?cluster=devnet) |
| **Market #3 (`SOL > $57`, 7d)** | SOL Pool Cohort B | `$200 mUSDC` LP Seed | `529,484,612` | [Account ↗](https://solscan.io/account/J7heKWAJDpNz1nyD87KSdtzoB3ch7teuZzFLw9K3QCTt?cluster=devnet) · [Create TX ↗](https://solscan.io/tx/5DCJdEoCBUNCYAV2KnF1myFgWKLwwubd2jmGsDmuC8vJmfnfVZvrXVZBiiiMhfXDW8pRKWDj1iG8LjbbCx5zLYVL?cluster=devnet) |
| **Market #4 (`SOL > $57`, 7d)** | SOL Pool Cohort C | `$200 mUSDC` LP Seed | `529,484,247` | [Account ↗](https://solscan.io/account/EknxcCURZAAqjBQp1RA5rYjoRQvsKtU4k2d5MkmXKdHY?cluster=devnet) · [Create TX ↗](https://solscan.io/tx/27tNLngyP532rH6npf6UttccxvyMc4him3DUCE4A9fUFkpbdG4BZKjrYkUwXbkJWiP3GRF5eSG9LJqVfsoD3HxfK?cluster=devnet) |
| **Faucet Funding (3 Wallets)** | 3 Builder Pubkeys | `3,000 mUSDC` Total | `529,484,223`–`529,485,078` | [TX #1 ↗](https://solscan.io/tx/3ned1LkCUVbGA9haykjyTPSvbQF4WDrUnoKVzBUPvwte6XfyEevJsCXK3AY82gEZSazaSzo5WAbKWvL7AYFau5FV?cluster=devnet) · [TX #2 ↗](https://solscan.io/tx/2cJ2gXy4bg2nv8LoumTYegLFLahfgRp7zTdA3792EWEHUYWng4wwH62jd2gjEafhCbcR6wYsiabp6bov2BVkG4ci?cluster=devnet) · [TX #3 ↗](https://solscan.io/tx/23Z6ZKVP55yvJbUcCqDTXbS7rXj6Pb4YRudNa9Bq58SM6XUw9YvMbV2p5MxbzWX2AGCXp5GXB4Wc8BQF7oa4Db19?cluster=devnet) |

- **Live On-Chain Pyth Push Oracle Decoding**: Direct Solana Devnet `getMultipleAccounts` binary decoding of `PriceUpdateV2` (`7UVimff...` SOL/USD, `4cSM2e6...` BTC/USD, `42amVS4...` ETH/USD) verified inside deterministic Rust (`0x22f123639d7ef4cd`).

---

## Architecture

1. **`core-rs/` (Zero-Dependency Deterministic Rust Core)**:
   - Exact Paradigm static/dynamic `pm-AMM` Gaussian invariant $(y-x)\Phi\!\left(\frac{y-x}{L_t}\right) + L_t\phi\!\left(\frac{y-x}{L_t}\right) - y = 0$ with $L_t = L_0\sqrt{\max(T-t,1)}$, 200 bps USDC-leg fee, ±5.9 sell-side $z$-clamp, and solvency verification.
   - Perpetual futures liquidation, funding-rate accrual, partial-liquidation cascade simulator, Mode A Event-Convexity Shield bisection solver, and Mode B LP LVR delta-neutral hedge ($\Delta_{\text{LP}} = -w(y-x)\cdot\frac{\phi(d_2)}{S\sigma\sqrt{\tau}}$).
   - Native Solana Pyth `PriceUpdateV2` binary account decoder + 4-layer settlement circuit breaker (`VerificationLevel::Full`, staleness/clock-skew guard, confidence-band width cap, cross-venue perp basis divergence guard).
   - **1,350+ deterministic property, fuzz & adversarial tests** (`cargo test --release`, including liquidation-vs-strike basis-gap honesty & dynamic `L_eff` solvency checks).
2. **`server/` (Node.js + `@pm-amm/sdk` + Live Solana Devnet RPC Bridge)**:
   - Live batched Solana Devnet Pyth `PriceUpdateV2` RPC reader + Hyperliquid & OKX perpetual funding + Kraken spot cross-check.
   - Live Solana Devnet `pm-AMM` market discovery (`fetchAllMarkets(443)`), dynamic `L_eff` swap quotation, RPC receipt verifier (`npm run verify-receipts`), and Predict Devnet Faucet proxy.
3. **`frontend/` (React + TypeScript + Vite Swiss Quantitative Risk Desk)**:
   - Zero-popup Devnet 1-Tap Burner Wallet (auto-funded via Predict Devnet Faucet with graceful daily-cap handling) executing real `@pm-amm/sdk` on-chain swaps directly from the browser across SOL, BTC, and ETH pools.
   - Interactive SVG Payoff & Liquidation-Cliff Shield Curve, Paradigm Dynamic `pm-AMM` Value Manifold Chart, and Interactive Adversarial Oracle Circuit-Breaker Lab.

---

## Quick Start (1-Minute Local Launch & Verification)

```bash
# 1. Build & run 1,350+ deterministic Rust adversarial tests
cd core-rs
CARGO_BUILD_JOBS=2 cargo test --release -- --test-threads=2
CARGO_BUILD_JOBS=2 cargo build --release --bin basisshield-cli

# 2. Install & verify Node + Solana Devnet + Rust integration tests
cd ../server
npm install
npm test
npm run verify-receipts

# 3. Build production frontend
cd ../frontend
npm install
npm run build

# 4. Start full stack (serves built UI + live Solana Devnet API on http://127.0.0.1:8787)
cd ../server
npm start
```

Optional: execute additional live Solana Devnet market creations + bidirectional shield swaps (ephemeral in-memory Devnet keypairs — never writes secret keys to disk; requires Predict Devnet faucet quota to be open):
```bash
cd server && npm run devnet-proof
```

---

## License

MIT License. Uses open-source `@pm-amm/sdk`, `@solana/web3.js`, `@anchor-lang/core`, and Solana Pyth `PriceUpdateV2` public account layouts.
