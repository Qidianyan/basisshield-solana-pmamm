# Multi-stage deterministic build: Rust core + Vite frontend + Node.js Solana Devnet bridge
FROM rust:1.83-slim AS rust-builder
WORKDIR /app/core-rs
COPY core-rs/Cargo.toml core-rs/Cargo.lock ./
COPY core-rs/src ./src
COPY core-rs/tests ./tests
RUN cargo build --release --bin basisshield-cli

FROM node:22-slim AS runtime
WORKDIR /app
COPY --from=rust-builder /app/core-rs/target/release/basisshield-cli /app/core-rs/target/release/basisshield-cli

COPY frontend/package.json frontend/package-lock.json ./frontend/
RUN cd frontend && npm ci
COPY frontend/index.html frontend/tsconfig.json frontend/vite.config.ts ./frontend/
COPY frontend/src ./frontend/src
RUN cd frontend && npm run build

COPY server/package.json server/package-lock.json ./server/
RUN cd server && npm ci --omit=dev
COPY server/src ./server/src
COPY server/data ./server/data
COPY server/scripts ./server/scripts

ENV HOST=0.0.0.0
ENV PORT=8787
EXPOSE 8787
WORKDIR /app/server
CMD ["node", "src/index.cjs"]
