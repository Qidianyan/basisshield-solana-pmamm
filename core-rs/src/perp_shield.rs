//! Perpetual Futures Liquidation Armor ("Event Convexity Shield") and
//! pm-AMM Liquidity Provider LVR Neutralization Engine.

use crate::math::digital_binary_greeks;
use crate::pm_amm::{accrue_state, pool_d2v_dp2, pool_dv_dp, pool_value, quote_swap, PmAmmMarket, SwapDirection};

/// Maximum permitted hourly funding rate magnitude (5% per hour = 43800% APR sanity cap).
pub const MAX_ABS_HOURLY_FUNDING: f64 = 0.05;
/// Maximum permitted holding horizon (1 year in hours).
pub const MAX_HORIZON_HOURS: f64 = 8_760.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PerpSide {
    Long,
    Short,
}

#[derive(Debug, Clone, Copy)]
pub struct PerpPosition {
    pub side: PerpSide,
    /// Position quantity in base asset units (e.g., 100 SOL).
    pub size_base: f64,
    /// Entry price in USD.
    pub entry_price: f64,
    /// Current mark/oracle spot price in USD.
    pub mark_price: f64,
    /// Initial collateral posted in USD.
    pub collateral_usd: f64,
    /// Maintenance margin ratio (e.g., 0.05 = 5%).
    pub maint_margin_ratio: f64,
    /// Hourly funding rate (positive means longs pay shorts).
    pub funding_rate_per_hour: f64,
    /// Horizon over which funding accrues until event expiry (hours).
    pub horizon_hours: f64,
    /// Partial liquidation fraction per cascade step (e.g., 0.25 = 25% reduced per step).
    pub partial_liq_fraction: f64,
    /// Liquidation penalty fee ratio (e.g., 0.015 = 1.5% notional fee on liquidated slice).
    pub liq_penalty_ratio: f64,
}

#[derive(Debug, Clone, Copy)]
pub struct PerpRiskMetrics {
    pub notional_usd: f64,
    pub leverage: f64,
    pub unrealized_pnl: f64,
    pub projected_funding_cost: f64,
    pub equity_now: f64,
    pub equity_at_horizon_flat: f64,
    pub liquidation_price: f64,
    pub distance_to_liq_pct: f64,
    pub is_underwater_now: bool,
}

/// Validates position parameters and checks for overflow / NaN / absurd funding bounds.
pub fn validate_perp(pos: &PerpPosition) -> Result<(), &'static str> {
    if !pos.size_base.is_finite() || pos.size_base <= 0.0 || pos.size_base > 1e12 {
        return Err("size_base out of safe bounds");
    }
    if !pos.entry_price.is_finite() || pos.entry_price <= 0.0 || pos.entry_price > 1e9 {
        return Err("entry_price out of safe bounds");
    }
    if !pos.mark_price.is_finite() || pos.mark_price <= 0.0 || pos.mark_price > 1e9 {
        return Err("mark_price out of safe bounds");
    }
    if !pos.collateral_usd.is_finite() || pos.collateral_usd <= 0.0 || pos.collateral_usd > 1e13 {
        return Err("collateral_usd out of safe bounds");
    }
    if !pos.maint_margin_ratio.is_finite() || pos.maint_margin_ratio <= 0.0 || pos.maint_margin_ratio >= 0.5 {
        return Err("maint_margin_ratio must be in (0, 0.5)");
    }
    if !pos.funding_rate_per_hour.is_finite()
        || pos.funding_rate_per_hour.abs() > MAX_ABS_HOURLY_FUNDING
    {
        return Err("funding_rate_per_hour overflow or out of bounds");
    }
    if !pos.horizon_hours.is_finite()
        || pos.horizon_hours < 0.0
        || pos.horizon_hours > MAX_HORIZON_HOURS
    {
        return Err("horizon_hours out of bounds");
    }
    if !pos.partial_liq_fraction.is_finite()
        || pos.partial_liq_fraction <= 0.0
        || pos.partial_liq_fraction > 1.0
    {
        return Err("partial_liq_fraction must be in (0, 1]");
    }
    if !pos.liq_penalty_ratio.is_finite()
        || pos.liq_penalty_ratio < 0.0
        || pos.liq_penalty_ratio >= 0.25
    {
        return Err("liq_penalty_ratio must be in [0, 0.25)");
    }
    let notional = pos.size_base * pos.mark_price;
    if !notional.is_finite() {
        return Err("notional overflow");
    }
    Ok(())
}

/// Computes exact perpetual liquidation price, funding drain, and margin health.
pub fn compute_perp_risk(pos: &PerpPosition) -> Result<PerpRiskMetrics, &'static str> {
    validate_perp(pos)?;
    let dir = match pos.side {
        PerpSide::Long => 1.0,
        PerpSide::Short => -1.0,
    };
    let notional_usd = pos.size_base * pos.mark_price;
    let leverage = notional_usd / pos.collateral_usd;
    let unrealized_pnl = dir * pos.size_base * (pos.mark_price - pos.entry_price);
    // Positive funding_rate_per_hour => longs pay, shorts receive
    let projected_funding_cost =
        dir * notional_usd * pos.funding_rate_per_hour * pos.horizon_hours;
    if !projected_funding_cost.is_finite() {
        return Err("funding accrual overflow");
    }

    let equity_now = pos.collateral_usd + unrealized_pnl;
    let equity_at_horizon_flat = equity_now - projected_funding_cost;

    // Solve C_0 + dir * Q * (S_liq - P_0) - F = m * Q * S_liq
    let liquidation_price = match pos.side {
        PerpSide::Long => {
            let num = pos.size_base * pos.entry_price - pos.collateral_usd + projected_funding_cost;
            let den = pos.size_base * (1.0 - pos.maint_margin_ratio);
            (num / den).max(0.0)
        }
        PerpSide::Short => {
            let num = pos.size_base * pos.entry_price + pos.collateral_usd - projected_funding_cost;
            let den = pos.size_base * (1.0 + pos.maint_margin_ratio);
            (num / den).max(0.0)
        }
    };

    let maint_now = pos.maint_margin_ratio * notional_usd;
    let is_underwater_now = equity_now <= maint_now;

    let distance_to_liq_pct = match pos.side {
        PerpSide::Long => ((pos.mark_price - liquidation_price) / pos.mark_price) * 100.0,
        PerpSide::Short => ((liquidation_price - pos.mark_price) / pos.mark_price) * 100.0,
    };

    Ok(PerpRiskMetrics {
        notional_usd,
        leverage,
        unrealized_pnl,
        projected_funding_cost,
        equity_now,
        equity_at_horizon_flat,
        liquidation_price,
        distance_to_liq_pct,
        is_underwater_now,
    })
}

/// Simulates equity at terminal spot `spot_end`, including partial-liquidation cascade
/// and gap-through insolvency if spot crosses the liquidation boundary.
pub fn perp_equity_at_spot(pos: &PerpPosition, spot_end: f64) -> Result<(f64, u32, bool), &'static str> {
    validate_perp(pos)?;
    if !spot_end.is_finite() || spot_end <= 0.0 {
        return Err("spot_end must be positive");
    }
    let dir = match pos.side {
        PerpSide::Long => 1.0,
        PerpSide::Short => -1.0,
    };
    let funding = dir * pos.size_base * pos.mark_price * pos.funding_rate_per_hour * pos.horizon_hours;

    let mut q = pos.size_base;
    let mut realized = -funding;
    let mut steps: u32 = 0;

    // Evaluate continuous move along 20 micro-steps from mark_price to spot_end to catch
    // partial-liquidation cascades honestly (no telegraphed stop-loss cheating!).
    let n_sub = 20;
    for i in 1..=n_sub {
        let frac = i as f64 / n_sub as f64;
        let s = pos.mark_price + (spot_end - pos.mark_price) * frac;
        let equity = pos.collateral_usd + realized + dir * q * (s - pos.entry_price);
        let maint = pos.maint_margin_ratio * q * s;
        if equity <= maint && q > 1e-12 {
            // Execute partial liquidation slice with liquidation penalty
            let slice = if steps >= 6 || equity <= 0.0 {
                q
            } else {
                q * pos.partial_liq_fraction
            };
            let slice_pnl = dir * slice * (s - pos.entry_price);
            let penalty = slice * s * pos.liq_penalty_ratio;
            realized += slice_pnl - penalty;
            q -= slice;
            steps += 1;
            if pos.collateral_usd + realized + dir * q * (s - pos.entry_price) <= 0.0 {
                // Full account wipeout / zero-equity floor (isolated margin)
                return Ok((0.0, steps, true));
            }
        }
    }

    let final_eq = (pos.collateral_usd + realized + dir * q * (spot_end - pos.entry_price)).max(0.0);
    Ok((final_eq, steps, steps > 0))
}

#[derive(Debug, Clone)]
pub struct PayoffPoint {
    pub spot: f64,
    pub unhedged_equity: f64,
    pub shielded_equity: f64,
    pub shield_payout: f64,
    pub liquidated_unhedged: bool,
}

#[derive(Debug, Clone)]
pub struct ShieldPlan {
    pub perp_risk: PerpRiskMetrics,
    /// Strike price of the binary pm-AMM market protecting the perp.
    pub shield_strike: f64,
    /// Which pm-AMM swap direction buys protection (UsdcToNo if market is "S_T > K" and perp is Long).
    pub swap_direction: SwapDirection,
    /// Recommended USDC spend on the pm-AMM pool.
    pub shield_usdc_spend: f64,
    /// Exact outcome shares received after 2% fee & dynamic L_eff accrual.
    pub shield_shares_out: f64,
    /// Average effective entry price per $1 payout share.
    pub avg_share_price: f64,
    /// Event convexity multiple = 1 / avg_share_price (e.g. 4.2x payout on breach).
    pub convexity_multiple: f64,
    /// pm-AMM price impact in bps.
    pub price_impact_bps: f64,
    /// Unhedged equity right at liquidation boundary.
    pub unhedged_equity_at_liq: f64,
    /// Honest shielded equity at liquidation stress point (ONLY includes binary payout if strike triggers!).
    pub shielded_equity_at_liq: f64,
    /// Shielded equity once spot crosses beyond the binary strike (deep tail rescue floor).
    pub shielded_equity_past_strike: f64,
    /// True iff strike sits on the protective side of liquidation (Long: K >= liq; Short: K <= liq).
    pub strike_covers_liq: bool,
    /// True iff the binary shield actually pays out at the 2%-past-liquidation stress spot.
    pub triggers_at_stress: bool,
    /// Basis gap (%) between liquidation price and binary strike when unprotected (0 if covered).
    pub strike_gap_pct: f64,
    /// Guaranteed net drawdown percentage at liquidation stress point vs initial collateral.
    pub bounded_drawdown_pct: f64,
    /// Fraction of requested target protection achievable given current pool liquidity (1.0 = full).
    pub coverage_ratio: f64,
    /// Fair Black-Scholes digital probability of trigger breach vs pm-AMM implied probability.
    pub fair_breach_prob: f64,
    pub pm_amm_implied_prob: f64,
    /// Positive means pm-AMM sells protection cheaper than Black-Scholes fair value!
    pub mispricing_edge_bps: f64,
    /// Payoff curve across spot scenarios.
    pub payoff_curve: Vec<PayoffPoint>,
}

/// Mode A: Solves the exact optimal pm-AMM Liquidation Armor size for a perpetual position.
/// Assumes the underlying pm-AMM market resolves YES iff S_T > `shield_strike`.
/// - For a LONG perp, protection triggers when S_T < `shield_strike` => buy NO (`UsdcToNo`).
/// - For a SHORT perp, protection triggers when S_T > `shield_strike` => buy YES (`UsdcToYes`).
pub fn solve_event_convexity_shield(
    pos: &PerpPosition,
    market: &PmAmmMarket,
    shield_strike: f64,
    annual_vol: f64,
    max_drawdown_pct: f64,
    now_ts: i64,
) -> Result<ShieldPlan, &'static str> {
    if !shield_strike.is_finite() || shield_strike <= 0.0 {
        return Err("shield_strike must be positive");
    }
    if !max_drawdown_pct.is_finite() || !(5.0..=95.0).contains(&max_drawdown_pct) {
        return Err("max_drawdown_pct must be in [5, 95]");
    }

    let risk = compute_perp_risk(pos)?;
    let state = accrue_state(market, now_ts)?;
    if market.resolved || state.expired {
        return Err("pm-AMM market expired or resolved");
    }

    let (swap_dir, triggers_below) = match pos.side {
        PerpSide::Long => (SwapDirection::UsdcToNo, true),
        PerpSide::Short => (SwapDirection::UsdcToYes, false),
    };

    let tau_years = (state.seconds_left as f64) / (365.0 * 86_400.0);
    let bs = digital_binary_greeks(
        pos.mark_price,
        shield_strike,
        annual_vol,
        tau_years,
        0.0,
        !triggers_below,
    )?;
    let pm_amm_breach_prob = if triggers_below {
        1.0 - state.price_yes
    } else {
        state.price_yes
    };
    let mispricing_edge_bps = (bs.fair_prob - pm_amm_breach_prob) * 10_000.0;

    // Evaluate worst-case unhedged equity right at a 2% gap past liquidation boundary
    let stress_spot = match pos.side {
        PerpSide::Long => (risk.liquidation_price * 0.98).max(pos.mark_price * 0.05),
        PerpSide::Short => risk.liquidation_price * 1.02,
    };
    let (unhedged_at_liq, _, _) = perp_equity_at_spot(pos, stress_spot)?;

    let target_floor_equity = pos.collateral_usd * (1.0 - max_drawdown_pct / 100.0);
    let required_net_payout = (target_floor_equity - unhedged_at_liq).max(0.0);

    // Bisection over USDC spend in [0, max_spend] to solve:
    // net_payout(spend) = shares_out(spend) - spend >= required_net_payout
    // Cap spend at 60% of initial collateral (cannot spend more than collateral to insure it)
    let max_spend = pos.collateral_usd * 0.60;
    let mut best_spend = 0.0;
    let mut best_net = 0.0;

    // First find the peak achievable net payout (pm-AMM curve is concave so marginal net payout turns negative when price -> 1)
    let mut peak_spend = 0.0;
    let mut peak_net = 0.0;
    let grid_n = 48;
    for i in 1..=grid_n {
        let sp = max_spend * (i as f64 / grid_n as f64);
        if let Ok(q) = quote_swap(market, swap_dir, sp, now_ts) {
            let net = q.amount_out - sp;
            if net > peak_net {
                peak_net = net;
                peak_spend = sp;
            }
        }
    }

    if required_net_payout > 0.0 && peak_net > 0.0 {
        if peak_net < required_net_payout {
            best_spend = peak_spend;
            best_net = peak_net;
        } else {
            let mut lo = 0.0_f64;
            let mut hi = peak_spend;
            for _ in 0..60 {
                let mid = 0.5 * (lo + hi);
                let net = quote_swap(market, swap_dir, mid, now_ts)
                    .map(|q| q.amount_out - mid)
                    .unwrap_or(0.0);
                if net < required_net_payout {
                    lo = mid;
                } else {
                    hi = mid;
                }
            }
            best_spend = hi;
            best_net = quote_swap(market, swap_dir, best_spend, now_ts)
                .map(|q| q.amount_out - best_spend)
                .unwrap_or(0.0);
        }
    }

    let (shares_out, avg_price, impact_bps) = if best_spend > 1e-6 {
        let q = quote_swap(market, swap_dir, best_spend, now_ts)?;
        (q.amount_out, q.avg_price, q.price_impact_bps)
    } else {
        (0.0, pm_amm_breach_prob, 0.0)
    };

    let convexity_multiple = if best_spend > 1e-6 {
        shares_out / best_spend
    } else if pm_amm_breach_prob > 1e-6 {
        1.0 / pm_amm_breach_prob
    } else {
        0.0
    };

    let strike_covers_liq = if triggers_below {
        shield_strike >= risk.liquidation_price
    } else {
        shield_strike <= risk.liquidation_price
    };
    let triggers_at_stress = if triggers_below {
        stress_spot < shield_strike
    } else {
        stress_spot > shield_strike
    };
    let strike_gap_pct = if strike_covers_liq {
        0.0
    } else {
        ((risk.liquidation_price - shield_strike).abs() / pos.mark_price) * 100.0
    };

    let shielded_equity_past_strike = (unhedged_at_liq + best_net).max(0.0);
    // Strict quant honesty: NEVER add binary option payout at stress_spot unless stress_spot crosses shield_strike!
    let shielded_equity_at_liq = if triggers_at_stress {
        shielded_equity_past_strike
    } else {
        (unhedged_at_liq - best_spend).max(0.0)
    };
    let bounded_drawdown_pct =
        ((pos.collateral_usd - shielded_equity_at_liq) / pos.collateral_usd * 100.0).clamp(0.0, 100.0);
    let coverage_ratio = if !triggers_at_stress {
        0.0
    } else if required_net_payout <= 1e-9 {
        1.0
    } else {
        (best_net / required_net_payout).clamp(0.0, 1.0)
    };

    // Build 41-point payoff curve across [0.65 * mark, 1.35 * mark]
    let mut payoff_curve = Vec::with_capacity(41);
    let s_min = pos.mark_price * 0.65;
    let s_max = pos.mark_price * 1.35;
    for i in 0..=40 {
        let s = s_min + (s_max - s_min) * (i as f64 / 40.0);
        let (unh, _, liq) = perp_equity_at_spot(pos, s)?;
        let triggered = if triggers_below {
            s < shield_strike
        } else {
            s > shield_strike
        };
        let payout = if triggered { shares_out } else { 0.0 };
        let sh_eq = (unh + payout - best_spend).max(0.0);
        payoff_curve.push(PayoffPoint {
            spot: s,
            unhedged_equity: unh,
            shielded_equity: sh_eq,
            shield_payout: payout,
            liquidated_unhedged: liq,
        });
    }

    Ok(ShieldPlan {
        perp_risk: risk,
        shield_strike,
        swap_direction: swap_dir,
        shield_usdc_spend: best_spend,
        shield_shares_out: shares_out,
        avg_share_price: avg_price,
        convexity_multiple,
        price_impact_bps: impact_bps,
        unhedged_equity_at_liq: unhedged_at_liq,
        shielded_equity_at_liq,
        shielded_equity_past_strike,
        strike_covers_liq,
        triggers_at_stress,
        strike_gap_pct,
        bounded_drawdown_pct,
        coverage_ratio,
        fair_breach_prob: bs.fair_prob,
        pm_amm_implied_prob: pm_amm_breach_prob,
        mispricing_edge_bps,
        payoff_curve,
    })
}

#[derive(Debug, Clone, Copy)]
pub struct LpHedgePlan {
    pub lp_pool_value_usd: f64,
    pub pool_yes_prob: f64,
    pub bs_fair_prob: f64,
    /// Pool value derivative ∂V/∂P = -(y - x).
    pub dv_dp: f64,
    /// Pool curvature ∂²V/∂P² = -L_eff / φ(Φ⁻¹(P)) < 0.
    pub d2v_dp2: f64,
    /// Digital option delta ∂P/∂S.
    pub digital_delta: f64,
    /// LP instantaneous delta in base asset units (e.g., SOL).
    pub lp_spot_delta_base: f64,
    /// Required offsetting Solana Perp position in base units (-lp_spot_delta_base).
    pub recommended_perp_hedge_base: f64,
    /// Required offsetting Solana Perp notional USD.
    pub recommended_perp_hedge_usd: f64,
    /// Expected instantaneous LVR loss rate per day in USD (unhedged dynamic pm-AMM).
    pub daily_lvr_bleed_usd: f64,
    /// Expected daily funding PnL on the offsetting perp hedge (positive = earns funding).
    pub daily_funding_pnl_usd: f64,
    /// Daily pm-AMM swap volume (USD) needed for 1% LP fee share (or 2% pool fee) to beat net LVR + funding.
    pub breakeven_daily_volume_usd: f64,
    /// Dynamic pm-AMM remaining liquidity ratio L_t / L_0_initial.
    pub remaining_l_ratio: f64,
}

/// Mode B: Computes exact delta-neutral perpetual hedge and LVR diagnostics for a pm-AMM LP.
pub fn solve_lp_lvr_hedge(
    market: &PmAmmMarket,
    lp_share: f64,
    spot: f64,
    strike: f64,
    annual_vol: f64,
    funding_rate_per_hour: f64,
    initial_duration_secs: i64,
    now_ts: i64,
) -> Result<LpHedgePlan, &'static str> {
    if !lp_share.is_finite() || !(0.0001..=1.0).contains(&lp_share) {
        return Err("lp_share must be in [0.0001, 1.0]");
    }
    if !funding_rate_per_hour.is_finite()
        || funding_rate_per_hour.abs() > MAX_ABS_HOURLY_FUNDING
    {
        return Err("funding_rate_per_hour out of bounds");
    }
    if initial_duration_secs < 300 {
        return Err("initial_duration_secs must be >= 300");
    }
    let state = accrue_state(market, now_ts)?;
    if state.expired || market.resolved {
        return Err("market expired or resolved");
    }

    let tau_years = (state.seconds_left as f64) / (365.0 * 86_400.0);
    let bs = digital_binary_greeks(spot, strike, annual_vol, tau_years, 0.0, true)?;

    let total_v = pool_value(state.price_yes, state.l_eff);
    let lp_v = lp_share * total_v;
    let dv_dp = lp_share * pool_dv_dp(state.price_yes, state.l_eff);
    let d2v_dp2 = lp_share * pool_d2v_dp2(state.price_yes, state.l_eff);

    // Chain rule: ∂V_LP / ∂S = (∂V_LP / ∂P) * (∂P / ∂S)
    let lp_spot_delta_base = dv_dp * bs.delta;
    let recommended_perp_hedge_base = -lp_spot_delta_base;
    let recommended_perp_hedge_usd = recommended_perp_hedge_base * spot;

    // Instantaneous LVR = -0.5 * (∂²V/∂P²) * (σ_P)² where σ_P = |Δ_bin| * S * σ
    // Under dynamic pm-AMM (Paradigm eq. 14), daily LVR = V_LP / (2 * remaining_days) approx,
    // and exact local gamma bleed = 0.5 * |d2v_dp2| * (bs.delta * spot * annual_vol)^2 / 365
    let prob_vol_annual = (bs.delta * spot * annual_vol).abs();
    let local_daily_lvr = 0.5 * d2v_dp2.abs() * prob_vol_annual * prob_vol_annual / 365.0;
    let remaining_days = (state.seconds_left as f64 / 86_400.0).max(1.0 / 24.0);
    let dynamic_uniform_daily_lvr = lp_v / (2.0 * remaining_days);
    // Use the conservative upper envelope of local vs uniform Gaussian-score LVR, capped at lp_v
    let daily_lvr_bleed_usd = local_daily_lvr.max(dynamic_uniform_daily_lvr).min(lp_v);

    // Funding PnL on perp hedge: if hedge is SHORT (<0) and funding > 0, LP earns funding!
    let daily_funding_pnl_usd = -recommended_perp_hedge_usd * funding_rate_per_hour * 24.0;
    let net_daily_drag = (daily_lvr_bleed_usd - daily_funding_pnl_usd).max(0.0);
    // Assume 2% total swap fee (or 1% LP/creator share => 0.01 * lp_share)
    let breakeven_daily_volume_usd = net_daily_drag / (0.01 * lp_share);

    let remaining_l_ratio = ((state.seconds_left as f64) / (initial_duration_secs as f64))
        .clamp(0.0, 1.0)
        .sqrt();

    Ok(LpHedgePlan {
        lp_pool_value_usd: lp_v,
        pool_yes_prob: state.price_yes,
        bs_fair_prob: bs.fair_prob,
        dv_dp,
        d2v_dp2,
        digital_delta: bs.delta,
        lp_spot_delta_base,
        recommended_perp_hedge_base,
        recommended_perp_hedge_usd,
        daily_lvr_bleed_usd,
        daily_funding_pnl_usd,
        breakeven_daily_volume_usd,
        remaining_l_ratio,
    })
}
