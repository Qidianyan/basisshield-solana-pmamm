//! Adversarial & Property Fuzz Suite for BasisShield Rust Core.
//! Runs 1,200+ deterministic invariant checks across 7 critical DeFi attack classes:
//! 1. Stale Pyth price feeds & future-timestamp spoofing
//! 2. Oracle confidence blowups, partial-verification spoofing, & cross-venue flash manipulation
//! 3. Sudden oracle jump / gap-through liquidation cliffs
//! 4. Funding-rate overflow, extreme positive/negative carry, & NaN/Inf sanitization
//! 5. Binary-resolution cliff (tau -> 0) stability
//! 6. Partial-liquidation cascades & isolated margin non-negativity
//! 7. Paradigm dynamic pm-AMM Gaussian invariant, L_eff decay drift, no-free-lunch round-trips, & solvency

use basisshield_core::math::{digital_binary_greeks, norm_cdf, norm_inv_cdf};
use basisshield_core::perp_shield::{
    compute_perp_risk, perp_equity_at_spot, solve_event_convexity_shield, solve_lp_lvr_hedge,
    PerpPosition, PerpSide,
};
use basisshield_core::pm_amm::{
    accrue_state, apply_swap, invariant_residual, pool_d2v_dp2, pool_dv_dp, pool_value, quote_swap,
    seed_market, SwapDirection,
};
use basisshield_core::pyth_oracle::{
    decode_price_update_v2, encode_price_update_v2, evaluate_settlement, CircuitBreakerReason,
    PythPriceUpdateV2, SettlementGuardConfig, SettlementVerdict, VerificationLevel,
};

struct XorShift64(u64);
impl XorShift64 {
    fn next_u64(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }
    fn unit(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 / ((1u64 << 53) as f64)
    }
    fn range(&mut self, lo: f64, hi: f64) -> f64 {
        lo + (hi - lo) * self.unit()
    }
}

fn sample_pyth_msg(price: i64, conf: u64, pub_time: i64, vl: VerificationLevel) -> PythPriceUpdateV2 {
    PythPriceUpdateV2 {
        write_authority: [7u8; 32],
        verification_level: vl,
        feed_id: [0xef; 32],
        raw_price: price,
        raw_conf: conf,
        exponent: -8,
        publish_time: pub_time,
        prev_publish_time: pub_time - 1,
        ema_price: price,
        ema_conf: conf,
        posted_slot: 529_481_967,
    }
}

#[test]
fn attack_01_stale_pyth_and_future_spoof_150_cases() {
    let mut rng = XorShift64(0xB451_5541_E1D1);
    let base_ts = 1_796_400_000i64;
    let cfg = SettlementGuardConfig {
        strike_price_usd: 58.0,
        market_end_ts: base_ts - 10,
        max_age_secs: 60,
        max_future_skew_secs: 15,
        max_conf_bps: 50.0,
        max_cross_venue_basis_bps: 150.0,
        require_clear_of_conf_band: true,
    };

    let mut checks = 0usize;
    for i in 0..150 {
        let price_cents = (rng.range(40.0, 90.0) * 1e8) as i64;
        let conf = (price_cents as f64 * 0.0005) as u64; // 5 bps clean conf
        let pub_time = if i < 75 {
            // Stale by 61..10,000 seconds
            base_ts - 61 - (rng.next_u64() % 9_940) as i64
        } else {
            // Future spoof by 16..5,000 seconds
            base_ts + 16 + (rng.next_u64() % 4_984) as i64
        };
        let msg = sample_pyth_msg(price_cents, conf, pub_time, VerificationLevel::Full);
        let bytes = encode_price_update_v2(&msg);
        let decoded = decode_price_update_v2(&bytes).expect("canonical decode");
        assert_eq!(decoded, msg);

        let verdict = evaluate_settlement(&decoded, decoded.price_usd().unwrap(), base_ts, &cfg);
        if i < 75 {
            assert_eq!(
                verdict,
                SettlementVerdict::CircuitBreakerHold(CircuitBreakerReason::StalePriceFeed)
            );
        } else {
            assert_eq!(
                verdict,
                SettlementVerdict::CircuitBreakerHold(CircuitBreakerReason::FutureTimestampSpoof)
            );
        }
        checks += 1;
    }
    assert_eq!(checks, 150);
}

#[test]
fn attack_02_oracle_conf_partial_and_flash_divergence_150_cases() {
    let mut rng = XorShift64(0xC0FF_EE02_1234);
    let base_ts = 1_796_400_000i64;
    let cfg = SettlementGuardConfig {
        strike_price_usd: 60.0,
        market_end_ts: base_ts - 5,
        max_age_secs: 60,
        max_future_skew_secs: 15,
        max_conf_bps: 50.0,
        max_cross_venue_basis_bps: 150.0,
        require_clear_of_conf_band: true,
    };

    for i in 0..150 {
        let spot = rng.range(45.0, 80.0);
        let raw_p = (spot * 1e8) as i64;
        if i < 50 {
            // Partial verification attack (e.g., 5/19 wormhole guardians)
            let msg = sample_pyth_msg(raw_p, (spot * 1e4) as u64, base_ts - 2, VerificationLevel::Partial(5));
            let decoded = decode_price_update_v2(&encode_price_update_v2(&msg)).unwrap();
            assert_eq!(
                evaluate_settlement(&decoded, spot, base_ts, &cfg),
                SettlementVerdict::CircuitBreakerHold(CircuitBreakerReason::PartialVerificationRejected)
            );
        } else if i < 100 {
            // Widened confidence interval (>50 bps)
            let wide_conf = (spot * rng.range(0.0055, 0.15) * 1e8) as u64;
            let msg = sample_pyth_msg(raw_p, wide_conf, base_ts - 2, VerificationLevel::Full);
            let decoded = decode_price_update_v2(&encode_price_update_v2(&msg)).unwrap();
            assert_eq!(
                evaluate_settlement(&decoded, spot, base_ts, &cfg),
                SettlementVerdict::CircuitBreakerHold(CircuitBreakerReason::ConfidenceTooWide)
            );
        } else {
            // Single-venue flash manipulation (>150 bps off reference perp mark)
            let clean_conf = (spot * 0.0004 * 1e8) as u64;
            let manipulated_ref = spot * (1.0 + rng.range(0.02, 0.25));
            let msg = sample_pyth_msg(raw_p, clean_conf, base_ts - 2, VerificationLevel::Full);
            let decoded = decode_price_update_v2(&encode_price_update_v2(&msg)).unwrap();
            assert_eq!(
                evaluate_settlement(&decoded, manipulated_ref, base_ts, &cfg),
                SettlementVerdict::CircuitBreakerHold(CircuitBreakerReason::CrossVenueDivergence)
            );
        }
    }

    // Also test strike straddling confidence band
    let border_msg = sample_pyth_msg(60_0050_0000, 1000_0000, base_ts - 2, VerificationLevel::Full); // $60.005 +/- $0.10
    assert_eq!(
        evaluate_settlement(&border_msg, 60.005, base_ts, &cfg),
        SettlementVerdict::CircuitBreakerHold(CircuitBreakerReason::StrikeInsideConfidenceBand)
    );
}

#[test]
fn attack_03_oracle_jump_and_liquidation_cliff_shield_200_cases() {
    let mut rng = XorShift64(0x900D_541E_1D03);
    let now_ts = 1_796_400_000i64;

    for i in 0..200 {
        let is_long = i % 2 == 0;
        let spot = rng.range(20.0, 50_000.0);
        let lev = rng.range(3.0, 12.0);
        let collateral = rng.range(100.0, 10_000.0);
        let size_base = (collateral * lev) / spot;

        let pos = PerpPosition {
            side: if is_long { PerpSide::Long } else { PerpSide::Short },
            size_base,
            entry_price: spot,
            mark_price: spot,
            collateral_usd: collateral,
            maint_margin_ratio: 0.05,
            funding_rate_per_hour: rng.range(-0.0002, 0.0002),
            horizon_hours: rng.range(4.0, 72.0),
            partial_liq_fraction: 0.25,
            liq_penalty_ratio: 0.015,
        };
        let risk = compute_perp_risk(&pos).unwrap();
        let strike = if is_long {
            (risk.liquidation_price * 1.03).min(spot * 0.96)
        } else {
            (risk.liquidation_price * 0.97).max(spot * 1.04)
        };
        let init_prob = if is_long { rng.range(0.60, 0.88) } else { rng.range(0.12, 0.40) };
        let pool_depth = collateral * rng.range(2.0, 12.0);
        let market = seed_market(pool_depth, init_prob, now_ts, 86_400).unwrap();

        let plan = solve_event_convexity_shield(&pos, &market, strike, rng.range(0.45, 1.4), 55.0, now_ts)
            .expect("valid shield plan");

        // Core mathematical invariant: shielded equity at liquidation cliff strictly dominates unhedged
        assert!(
            plan.shielded_equity_at_liq >= plan.unhedged_equity_at_liq - 1e-6,
            "case {i}: shielded {} < unhedged {}",
            plan.shielded_equity_at_liq,
            plan.unhedged_equity_at_liq
        );
        // Payoff curve non-negative & finite everywhere
        for pt in &plan.payoff_curve {
            assert!(pt.unhedged_equity.is_finite() && pt.unhedged_equity >= 0.0);
            assert!(pt.shielded_equity.is_finite() && pt.shielded_equity >= 0.0);
        }
        // Extreme flash crash (-55% for long, +85% for short) still pays out full binary shield
        let extreme_spot = if is_long { spot * 0.45 } else { spot * 1.85 };
        let (unh_ext, _, liq_ext) = perp_equity_at_spot(&pos, extreme_spot).unwrap();
        assert!(liq_ext || lev < 3.5);
        let sh_ext = unh_ext + plan.shield_shares_out - plan.shield_usdc_spend;
        assert!(sh_ext > unh_ext || plan.shield_usdc_spend == 0.0);
    }
}

#[test]
fn attack_04_funding_overflow_and_nan_sanitization_150_cases() {
    let mut rng = XorShift64(0xF0AD_1234_5678);
    for i in 0..150 {
        let mut pos = PerpPosition {
            side: if i % 2 == 0 { PerpSide::Long } else { PerpSide::Short },
            size_base: 100.0,
            entry_price: 62.0,
            mark_price: 62.0,
            collateral_usd: 1_000.0,
            maint_margin_ratio: 0.05,
            funding_rate_per_hour: 0.0001,
            horizon_hours: 24.0,
            partial_liq_fraction: 0.25,
            liq_penalty_ratio: 0.015,
        };
        match i % 5 {
            0 => pos.funding_rate_per_hour = rng.range(0.06, 100.0) * if i % 2 == 0 { 1.0 } else { -1.0 },
            1 => pos.funding_rate_per_hour = f64::NAN,
            2 => pos.funding_rate_per_hour = f64::INFINITY,
            3 => pos.horizon_hours = rng.range(9_000.0, 1e6),
            _ => pos.collateral_usd = -rng.range(1.0, 1_000.0),
        }
        assert!(compute_perp_risk(&pos).is_err(), "expected error on bad input case {i}");
    }
}

#[test]
fn attack_05_binary_resolution_cliff_150_cases() {
    let mut rng = XorShift64(0xC11F_F005_9876);
    for i in 0..150 {
        let strike = rng.range(10.0, 100_000.0);
        let spot = if i % 3 == 0 {
            strike * (1.0 + rng.range(0.001, 0.20))
        } else if i % 3 == 1 {
            strike * (1.0 - rng.range(0.001, 0.20))
        } else {
            strike
        };
        let tau = match i % 5 {
            0 => 0.0,
            1 => 1e-10,
            2 => 1.0 / (365.0 * 86_400.0), // 1 second before expiry
            3 => 60.0 / (365.0 * 86_400.0), // 1 minute before expiry
            _ => 3600.0 / (365.0 * 86_400.0),
        };
        let g = digital_binary_greeks(spot, strike, rng.range(0.2, 2.5), tau, 0.0, true).unwrap();
        assert!(g.fair_prob.is_finite() && (0.0..=1.0).contains(&g.fair_prob));
        assert!(g.delta.is_finite() && g.gamma.is_finite() && g.vega.is_finite());
        if tau == 0.0 {
            assert!(g.at_cliff);
            if spot > strike {
                assert_eq!(g.fair_prob, 1.0);
            } else if spot < strike {
                assert_eq!(g.fair_prob, 0.0);
            } else {
                assert_eq!(g.fair_prob, 0.5);
            }
        }
    }
}

#[test]
fn attack_06_partial_liquidation_cascade_150_cases() {
    let mut rng = XorShift64(0xCA5C_ADE6_7777);
    for i in 0..150 {
        let is_long = i % 2 == 0;
        let entry = rng.range(50.0, 5_000.0);
        let lev = rng.range(4.0, 18.0);
        let collateral = rng.range(200.0, 5_000.0);
        let pos = PerpPosition {
            side: if is_long { PerpSide::Long } else { PerpSide::Short },
            size_base: (collateral * lev) / entry,
            entry_price: entry,
            mark_price: entry,
            collateral_usd: collateral,
            maint_margin_ratio: rng.range(0.03, 0.08),
            funding_rate_per_hour: 0.0001,
            horizon_hours: 12.0,
            partial_liq_fraction: rng.range(0.15, 0.50),
            liq_penalty_ratio: rng.range(0.005, 0.03),
        };
        let shock_mild = if is_long { entry * 0.92 } else { entry * 1.08 };
        let shock_severe = if is_long { entry * 0.65 } else { entry * 1.45 };
        let (eq_mild, _, _) = perp_equity_at_spot(&pos, shock_mild).unwrap();
        let (eq_sev, steps_sev, liq_sev) = perp_equity_at_spot(&pos, shock_severe).unwrap();

        assert!(eq_mild >= 0.0 && eq_sev >= 0.0);
        assert!(eq_mild >= eq_sev - 1e-6, "monotone adverse shock violation");
        assert!(liq_sev && steps_sev >= 1, "severe shock must trigger liquidation cascade");
    }
}

#[test]
fn attack_07_pm_amm_invariant_l_eff_decay_no_free_lunch_and_solvency_300_cases() {
    let mut rng = XorShift64(0xD9A1_71C7_3000);
    let t0 = 1_796_400_000i64;

    for i in 0..300 {
        let deposit = rng.range(50.0, 20_000.0);
        let p0 = rng.range(0.05, 0.95);
        let dur = rng.range(3_600.0, 14.0 * 86_400.0) as i64;
        let mut m = seed_market(deposit, p0, t0, dur).unwrap();

        // Advance time to test dynamic L_eff = L_0 * sqrt(T - t) decay!
        let elapsed = (rng.unit() * (dur as f64) * 0.85) as i64;
        let now = t0 + elapsed;
        let st = accrue_state(&m, now).unwrap();

        // 1. Invariant residual must stay < 1e-8 even after time decay
        assert!(
            invariant_residual(st.x, st.y, st.l_eff).abs() < 1e-8,
            "case {i}: residual after decay too large"
        );
        // 2. Verify closed-form pool derivatives ∂V/∂P = -(y - x) and ∂²V/∂P² < 0
        let dv = pool_dv_dp(st.price_yes, st.l_eff);
        assert!((dv - (-(st.y - st.x))).abs() < 1e-7);
        assert!(pool_d2v_dp2(st.price_yes, st.l_eff) < 0.0);
        assert!(pool_value(st.price_yes, st.l_eff) > 0.0);

        // 3. Demonstrate why stale-reserve quoting fails (matches PREDICT hackathon.md Gotcha #5)
        if elapsed > dur / 4 {
            let stale_out = quote_swap(&m, SwapDirection::UsdcToYes, deposit * 0.05, t0)
                .unwrap()
                .amount_out;
            let accrued_out = quote_swap(&m, SwapDirection::UsdcToYes, deposit * 0.05, now)
                .unwrap()
                .amount_out;
            // After liquidity decays, the same buy experiences MORE price impact => strictly fewer shares!
            assert!(
                accrued_out <= stale_out + 1e-9,
                "case {i}: L_eff decay must tighten output (accrued={accrued_out}, stale={stale_out})"
            );
        }

        // 4. Execute buy -> immediate sell round-trip: strictly no free lunch!
        let spend = deposit * rng.range(0.01, 0.15);
        let dir_buy = if i % 2 == 0 { SwapDirection::UsdcToYes } else { SwapDirection::UsdcToNo };
        let dir_sell = if i % 2 == 0 { SwapDirection::YesToUsdc } else { SwapDirection::NoToUsdc };

        let q_buy = apply_swap(&mut m, dir_buy, spend, now).unwrap();
        assert!(q_buy.invariant_residual.abs() < 1e-7);
        assert!(q_buy.solvent_after);

        let q_sell = apply_swap(&mut m, dir_sell, q_buy.amount_out, now).unwrap();
        assert!(q_sell.solvent_after);
        assert!(
            q_sell.amount_out < spend,
            "ARBITRAGE / FREE LUNCH DETECTED in case {i}: spend={spend}, back={}",
            q_sell.amount_out
        );

        // 5. Verify LP LVR neutralizer produces finite, bounded perp hedge & breakeven volume
        let lp = solve_lp_lvr_hedge(
            &m,
            rng.range(0.05, 1.0),
            62.5,
            62.5 * rng.range(0.85, 1.15),
            rng.range(0.4, 1.5),
            rng.range(-0.0002, 0.0002),
            dur,
            now,
        )
        .unwrap();
        assert!(lp.recommended_perp_hedge_base.is_finite());
        assert!(lp.daily_lvr_bleed_usd >= 0.0 && lp.daily_lvr_bleed_usd <= lp.lp_pool_value_usd + 1e-6);
        assert!(norm_cdf(norm_inv_cdf(st.price_yes.clamp(1e-6, 1.0 - 1e-6))).is_finite());
    }
}

#[test]
fn attack_08_liquidation_strike_basis_gap_honesty_100_cases() {
    let mut rng = XorShift64(0xB451_56A9_0100);
    let now_ts = 1_796_400_000i64;

    for i in 0..100 {
        let is_long = i % 2 == 0;
        let spot = rng.range(40.0, 60_000.0);
        let lev = rng.range(10.0, 15.0);
        let collateral = rng.range(200.0, 5_000.0);
        let pos = PerpPosition {
            side: if is_long { PerpSide::Long } else { PerpSide::Short },
            size_base: (collateral * lev) / spot,
            entry_price: spot,
            mark_price: spot,
            collateral_usd: collateral,
            maint_margin_ratio: 0.05,
            funding_rate_per_hour: 0.00002,
            horizon_hours: 24.0,
            partial_liq_fraction: 0.25,
            liq_penalty_ratio: 0.015,
        };
        let risk = compute_perp_risk(&pos).unwrap();
        // Deliberately pick a strike FURTHER away than 2% past liquidation (basis gap!)
        let gapped_strike = if is_long {
            risk.liquidation_price * 0.94
        } else {
            risk.liquidation_price * 1.06
        };
        let market = seed_market(collateral * 4.0, if is_long { 0.75 } else { 0.25 }, now_ts, 86_400).unwrap();
        let plan = solve_event_convexity_shield(&pos, &market, gapped_strike, 0.85, 50.0, now_ts)
            .expect("valid shield plan");

        assert!(!plan.strike_covers_liq, "case {i}: strike must NOT claim to cover liq");
        assert!(!plan.triggers_at_stress, "case {i}: strike must NOT claim trigger at stress_spot");
        assert!(plan.strike_gap_pct > 0.0, "case {i}: strike_gap_pct must be positive");
        assert_eq!(plan.coverage_ratio, 0.0, "case {i}: un-triggered strike must report 0 coverage at cliff");
        assert!(
            plan.shielded_equity_at_liq <= plan.unhedged_equity_at_liq + 1e-9,
            "case {i}: un-triggered shield MUST NOT fabricate unearned payout (shielded={} > unhedged={})",
            plan.shielded_equity_at_liq,
            plan.unhedged_equity_at_liq
        );
        assert!(
            plan.shielded_equity_past_strike >= plan.unhedged_equity_at_liq,
            "case {i}: past-strike tail rescue floor must still reflect payout beyond strike"
        );
    }
}
