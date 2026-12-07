//! Deterministic CLI entrypoint for BasisShield Rust Core.
//! Allows Node/TypeScript backend and external auditors to invoke exact Rust computations
//! via clean key=value args and receive JSON on stdout with zero external dependencies.

use basisshield_core::perp_shield::{
    solve_event_convexity_shield, solve_lp_lvr_hedge, PerpPosition, PerpSide,
};
use basisshield_core::pm_amm::{accrue_state, quote_swap, seed_market, SwapDirection};
use basisshield_core::pyth_oracle::{
    decode_price_update_v2, evaluate_settlement, SettlementGuardConfig, SettlementVerdict,
};
use std::collections::HashMap;
use std::env;

fn parse_args(args: &[String]) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for a in args {
        if let Some((k, v)) = a.split_once('=') {
            map.insert(k.trim_start_matches("--").to_string(), v.to_string());
        }
    }
    map
}

fn get_f64(m: &HashMap<String, String>, k: &str, default: f64) -> f64 {
    m.get(k).and_then(|s| s.parse::<f64>().ok()).unwrap_or(default)
}

fn get_i64(m: &HashMap<String, String>, k: &str, default: i64) -> i64 {
    m.get(k).and_then(|s| s.parse::<i64>().ok()).unwrap_or(default)
}

fn decode_hex(s: &str) -> Result<Vec<u8>, &'static str> {
    let clean = s.trim().trim_start_matches("0x");
    if clean.len() % 2 != 0 {
        return Err("odd hex length");
    }
    let mut out = Vec::with_capacity(clean.len() / 2);
    for i in (0..clean.len()).step_by(2) {
        let b = u8::from_str_radix(&clean[i..i + 2], 16).map_err(|_| "invalid hex byte")?;
        out.push(b);
    }
    Ok(out)
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() < 2 {
        eprintln!("Usage: basisshield-cli <shield|lp-hedge|pm-quote|oracle-verify> [--key=val ...]");
        std::process::exit(2);
    }
    let cmd = args[1].as_str();
    let kv = parse_args(&args[2..]);

    match cmd {
        "shield" => {
            let side = match kv.get("side").map(|s| s.as_str()) {
                Some("short") | Some("SHORT") => PerpSide::Short,
                _ => PerpSide::Long,
            };
            let pos = PerpPosition {
                side,
                size_base: get_f64(&kv, "size", 20.0),
                entry_price: get_f64(&kv, "entry", 62.5),
                mark_price: get_f64(&kv, "mark", 62.5),
                collateral_usd: get_f64(&kv, "collateral", 250.0),
                maint_margin_ratio: get_f64(&kv, "maint", 0.05),
                funding_rate_per_hour: get_f64(&kv, "funding_hr", 0.0000125),
                horizon_hours: get_f64(&kv, "horizon_hrs", 24.0),
                partial_liq_fraction: get_f64(&kv, "partial_liq", 0.25),
                liq_penalty_ratio: get_f64(&kv, "liq_penalty", 0.015),
            };
            let now_ts = get_i64(&kv, "now_ts", 1_796_400_000);
            let duration_secs = get_i64(&kv, "duration_secs", 86_400);
            let pool_deposit = get_f64(&kv, "pool_usdc", 500.0);
            let init_prob = get_f64(&kv, "pool_prob", 0.72);
            let strike = get_f64(&kv, "strike", 56.0);
            let vol = get_f64(&kv, "vol", 0.85);
            let max_dd = get_f64(&kv, "max_dd_pct", 55.0);

            let market = seed_market(pool_deposit, init_prob, now_ts, duration_secs)
                .unwrap_or_else(|e| {
                    eprintln!("seed_market error: {e}");
                    std::process::exit(1);
                });
            let plan = solve_event_convexity_shield(&pos, &market, strike, vol, max_dd, now_ts)
                .unwrap_or_else(|e| {
                    eprintln!("shield error: {e}");
                    std::process::exit(1);
                });

            let dir_str = match plan.swap_direction {
                SwapDirection::UsdcToYes => "usdcToYes",
                SwapDirection::UsdcToNo => "usdcToNo",
                _ => "other",
            };
            let curve_json: Vec<String> = plan
                .payoff_curve
                .iter()
                .map(|p| {
                    format!(
                        "{{\"spot\":{:.4},\"unhedged\":{:.4},\"shielded\":{:.4},\"payout\":{:.4},\"liq\":{}}}",
                        p.spot, p.unhedged_equity, p.shielded_equity, p.shield_payout, p.liquidated_unhedged
                    )
                })
                .collect();

            println!(
                "{{\"engine\":\"basisshield-core-rs\",\"notionalUsd\":{:.4},\"leverage\":{:.4},\"liquidationPrice\":{:.4},\"distanceToLiqPct\":{:.4},\"projectedFundingUsd\":{:.4},\"shieldStrike\":{:.4},\"swapDirection\":\"{}\",\"shieldUsdcSpend\":{:.4},\"shieldSharesOut\":{:.4},\"avgSharePrice\":{:.6},\"convexityMultiple\":{:.4},\"priceImpactBps\":{:.2},\"unhedgedEquityAtLiq\":{:.4},\"shieldedEquityAtLiq\":{:.4},\"shieldedEquityPastStrike\":{:.4},\"strikeCoversLiq\":{},\"triggersAtStress\":{},\"strikeGapPct\":{:.4},\"boundedDrawdownPct\":{:.4},\"coverageRatio\":{:.4},\"fairBreachProb\":{:.6},\"pmAmmImpliedProb\":{:.6},\"mispricingEdgeBps\":{:.2},\"payoffCurve\":[{}]}}",
                plan.perp_risk.notional_usd,
                plan.perp_risk.leverage,
                plan.perp_risk.liquidation_price,
                plan.perp_risk.distance_to_liq_pct,
                plan.perp_risk.projected_funding_cost,
                plan.shield_strike,
                dir_str,
                plan.shield_usdc_spend,
                plan.shield_shares_out,
                plan.avg_share_price,
                plan.convexity_multiple,
                plan.price_impact_bps,
                plan.unhedged_equity_at_liq,
                plan.shielded_equity_at_liq,
                plan.shielded_equity_past_strike,
                plan.strike_covers_liq,
                plan.triggers_at_stress,
                plan.strike_gap_pct,
                plan.bounded_drawdown_pct,
                plan.coverage_ratio,
                plan.fair_breach_prob,
                plan.pm_amm_implied_prob,
                plan.mispricing_edge_bps,
                curve_json.join(",")
            );
        }
        "lp-hedge" => {
            let now_ts = get_i64(&kv, "now_ts", 1_796_400_000);
            let duration_secs = get_i64(&kv, "duration_secs", 86_400);
            let elapsed_secs = get_i64(&kv, "elapsed_secs", 0);
            let pool_deposit = get_f64(&kv, "pool_usdc", 1_000.0);
            let init_prob = get_f64(&kv, "pool_prob", 0.62);
            let lp_share = get_f64(&kv, "lp_share", 0.25);
            let spot = get_f64(&kv, "spot", 62.5);
            let strike = get_f64(&kv, "strike", 60.0);
            let vol = get_f64(&kv, "vol", 0.85);
            let funding_hr = get_f64(&kv, "funding_hr", 0.0000125);

            let market = seed_market(pool_deposit, init_prob, now_ts - elapsed_secs, duration_secs)
                .unwrap_or_else(|e| {
                    eprintln!("seed_market error: {e}");
                    std::process::exit(1);
                });
            let plan = solve_lp_lvr_hedge(
                &market,
                lp_share,
                spot,
                strike,
                vol,
                funding_hr,
                duration_secs,
                now_ts,
            )
            .unwrap_or_else(|e| {
                eprintln!("lp-hedge error: {e}");
                std::process::exit(1);
            });
            println!(
                "{{\"engine\":\"basisshield-core-rs\",\"lpPoolValueUsd\":{:.4},\"poolYesProb\":{:.6},\"bsFairProb\":{:.6},\"dvDp\":{:.4},\"d2vDp2\":{:.4},\"digitalDelta\":{:.6},\"lpSpotDeltaBase\":{:.6},\"recommendedPerpHedgeBase\":{:.6},\"recommendedPerpHedgeUsd\":{:.4},\"dailyLvrBleedUsd\":{:.4},\"dailyFundingPnlUsd\":{:.4},\"breakevenDailyVolumeUsd\":{:.2},\"remainingLRatio\":{:.6}}}",
                plan.lp_pool_value_usd,
                plan.pool_yes_prob,
                plan.bs_fair_prob,
                plan.dv_dp,
                plan.d2v_dp2,
                plan.digital_delta,
                plan.lp_spot_delta_base,
                plan.recommended_perp_hedge_base,
                plan.recommended_perp_hedge_usd,
                plan.daily_lvr_bleed_usd,
                plan.daily_funding_pnl_usd,
                plan.breakeven_daily_volume_usd,
                plan.remaining_l_ratio
            );
        }
        "pm-quote" => {
            let now_ts = get_i64(&kv, "now_ts", 1_796_400_000);
            let duration_secs = get_i64(&kv, "duration_secs", 86_400);
            let elapsed_secs = get_i64(&kv, "elapsed_secs", 0);
            let pool_deposit = get_f64(&kv, "pool_usdc", 250.0);
            let init_prob = get_f64(&kv, "pool_prob", 0.50);
            let amount_in = get_f64(&kv, "amount_in", 10.0);
            let dir = match kv.get("dir").map(|s| s.as_str()) {
                Some("usdcToNo") => SwapDirection::UsdcToNo,
                Some("yesToUsdc") => SwapDirection::YesToUsdc,
                Some("noToUsdc") => SwapDirection::NoToUsdc,
                Some("yesToNo") => SwapDirection::YesToNo,
                Some("noToYes") => SwapDirection::NoToYes,
                _ => SwapDirection::UsdcToYes,
            };
            let market = seed_market(pool_deposit, init_prob, now_ts - elapsed_secs, duration_secs)
                .unwrap();
            let s = accrue_state(&market, now_ts).unwrap();
            let q = quote_swap(&market, dir, amount_in, now_ts).unwrap();
            println!(
                "{{\"lEff\":{:.6},\"x\":{:.6},\"y\":{:.6},\"amountOut\":{:.6},\"feeUsdc\":{:.6},\"avgPrice\":{:.6},\"priceBefore\":{:.6},\"priceAfter\":{:.6},\"priceImpactBps\":{:.2},\"invariantResidual\":{:.12e},\"solventAfter\":{}}}",
                s.l_eff, s.x, s.y, q.amount_out, q.fee_usdc, q.avg_price, q.price_before, q.price_after, q.price_impact_bps, q.invariant_residual, q.solvent_after
            );
        }
        "oracle-verify" => {
            let hex_data = kv.get("account_hex").map(|s| s.as_str()).unwrap_or("");
            let bytes = decode_hex(hex_data).unwrap_or_else(|e| {
                eprintln!("hex error: {e}");
                std::process::exit(1);
            });
            let upd = decode_price_update_v2(&bytes).unwrap_or_else(|e| {
                eprintln!("decode error: {e}");
                std::process::exit(1);
            });
            let cfg = SettlementGuardConfig {
                strike_price_usd: get_f64(&kv, "strike", 58.0),
                market_end_ts: get_i64(&kv, "end_ts", 1_796_400_000),
                max_age_secs: get_i64(&kv, "max_age", 60),
                max_future_skew_secs: get_i64(&kv, "max_skew", 15),
                max_conf_bps: get_f64(&kv, "max_conf_bps", 50.0),
                max_cross_venue_basis_bps: get_f64(&kv, "max_basis_bps", 150.0),
                require_clear_of_conf_band: true,
            };
            let ref_mark = get_f64(&kv, "ref_mark", upd.price_usd().unwrap_or(0.0));
            let now_ts = get_i64(&kv, "now_ts", upd.publish_time + 5);
            let verdict = evaluate_settlement(&upd, ref_mark, now_ts, &cfg);
            let verdict_str = match verdict {
                SettlementVerdict::PendingBeforeExpiry => "PENDING_BEFORE_EXPIRY",
                SettlementVerdict::ResolveYes => "RESOLVE_YES",
                SettlementVerdict::ResolveNo => "RESOLVE_NO",
                SettlementVerdict::CircuitBreakerHold(r) => match r {
                    basisshield_core::pyth_oracle::CircuitBreakerReason::PartialVerificationRejected => "HOLD_PARTIAL_VERIFICATION",
                    basisshield_core::pyth_oracle::CircuitBreakerReason::StalePriceFeed => "HOLD_STALE_FEED",
                    basisshield_core::pyth_oracle::CircuitBreakerReason::FutureTimestampSpoof => "HOLD_FUTURE_SPOOF",
                    basisshield_core::pyth_oracle::CircuitBreakerReason::ConfidenceTooWide => "HOLD_CONF_TOO_WIDE",
                    basisshield_core::pyth_oracle::CircuitBreakerReason::CrossVenueDivergence => "HOLD_CROSS_VENUE_DIVERGENCE",
                    basisshield_core::pyth_oracle::CircuitBreakerReason::StrikeInsideConfidenceBand => "HOLD_STRIKE_IN_CONF_BAND",
                    basisshield_core::pyth_oracle::CircuitBreakerReason::InvalidOracleData => "HOLD_INVALID_DATA",
                },
            };
            println!(
                "{{\"priceUsd\":{:.6},\"confUsd\":{:.6},\"confBps\":{:.2},\"publishTime\":{},\"postedSlot\":{},\"verdict\":\"{}\"}}",
                upd.price_usd().unwrap_or(0.0),
                upd.conf_usd().unwrap_or(0.0),
                upd.conf_bps().unwrap_or(0.0),
                upd.publish_time,
                upd.posted_slot,
                verdict_str
            );
        }
        _ => {
            eprintln!("Unknown subcommand: {cmd}");
            std::process::exit(2);
        }
    }
}
