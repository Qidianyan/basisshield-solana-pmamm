"use strict";

/**
 * Bridge to the compiled deterministic Rust binary `basisshield-cli`.
 * Executes zero-mock Rust calculations for Mode A (Perp Shield), Mode B (LP LVR Hedge),
 * Mode C (Pyth PriceUpdateV2 binary verification), and exact pm-AMM quoting.
 */

const { execFileSync } = require("child_process");
const path = require("path");
const fs = require("fs");

const RUST_BIN = path.join(
  __dirname,
  "..",
  "..",
  "core-rs",
  "target",
  "release",
  "basisshield-cli"
);

function runRustCli(subcommand, params = {}) {
  if (!fs.existsSync(RUST_BIN)) {
    throw new Error(
      `Compiled Rust binary missing at ${RUST_BIN}. Run: cd code/core-rs && cargo build --release`
    );
  }
  const args = [subcommand];
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) {
      args.push(`--${k}=${String(v)}`);
    }
  }
  const out = execFileSync(RUST_BIN, args, {
    encoding: "utf8",
    timeout: 5000,
    maxBuffer: 2 * 1024 * 1024,
  });
  return JSON.parse(out.trim());
}

module.exports = {
  RUST_BIN,
  runRustCli,
};
