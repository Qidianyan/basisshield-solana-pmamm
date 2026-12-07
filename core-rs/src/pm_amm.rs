//! Paradigm Static & Dynamic pm-AMM Engine (Moallemi & Robinson, Nov 2024),
//! matching Solana on-chain Program `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`
//! (@pm-amm/sdk exact dynamic L_eff accrual, 200 bps USDC-leg fee, z-clamp ±5.9, and solvency checks).

use crate::math::{norm_cdf, norm_inv_cdf, norm_pdf};

/// Protocol swap fee on the USDC leg: 200 bps (2.00%). Pure YES <-> NO is 0 bps.
pub const PM_AMM_FEE_BPS: u64 = 200;
/// On-chain z-clamp for sell-side curve evaluation in PREDICT Anchor program.
pub const PM_AMM_Z_CLAMP: f64 = 5.9;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SwapDirection {
    UsdcToYes,
    UsdcToNo,
    YesToUsdc,
    NoToUsdc,
    YesToNo,
    NoToYes,
}

/// On-chain stored market snapshot before dynamic time-decay accrual to `now_ts`.
#[derive(Debug, Clone, Copy)]
pub struct PmAmmMarket {
    /// Stored YES reserve (human USDC-equivalent shares) at `last_accrual_ts`.
    pub reserve_yes: f64,
    /// Stored NO reserve (human USDC-equivalent shares) at `last_accrual_ts`.
    pub reserve_no: f64,
    /// Dynamic liquidity constant L_0 (such that L_eff(t) = L_0 * sqrt(max(end_ts - t, 1))).
    pub l_zero: f64,
    /// Market expiry timestamp (Unix seconds).
    pub end_ts: i64,
    /// Last accrual timestamp (Unix seconds).
    pub last_accrual_ts: i64,
    /// Vault USDC collateral balance (human USDC) for solvency verification.
    pub vault_usdc: f64,
    /// Total circulating YES shares held outside the pool.
    pub circulating_yes: f64,
    /// Total circulating NO shares held outside the pool.
    pub circulating_no: f64,
    /// Whether the market has already been resolved.
    pub resolved: bool,
    /// 0 = unresolved, 1 = YES, 2 = NO.
    pub winning_side: u8,
}

/// Accrued market state at timestamp `now_ts`.
#[derive(Debug, Clone, Copy)]
pub struct AccruedState {
    pub x: f64,
    pub y: f64,
    pub l_eff: f64,
    pub price_yes: f64,
    pub seconds_left: i64,
    pub expired: bool,
    pub scale_factor: f64,
}

/// Swap quote matching on-chain PREDICT pm-AMM program execution.
#[derive(Debug, Clone, Copy)]
pub struct SwapQuote {
    pub amount_in: f64,
    pub amount_out: f64,
    pub fee_usdc: f64,
    pub avg_price: f64,
    pub price_before: f64,
    pub price_after: f64,
    pub price_impact_bps: f64,
    pub post_x: f64,
    pub post_y: f64,
    pub invariant_residual: f64,
    pub solvent_after: bool,
}

/// Base pm-AMM function g(u) = u Φ(u) + φ(u), strictly increasing for all u ∈ ℝ.
#[inline]
pub fn pm_base(u: f64) -> f64 {
    u * norm_cdf(u) + norm_pdf(u)
}

/// Static pm-AMM invariant residual: (y - x)Φ((y - x)/L) + L φ((y - x)/L) - y.
/// On the exact manifold, this equals 0.
#[inline]
pub fn invariant_residual(x: f64, y: f64, l: f64) -> f64 {
    if l <= 0.0 || !l.is_finite() {
        return f64::NAN;
    }
    let u = (y - x) / l;
    (y - x) * norm_cdf(u) + l * norm_pdf(u) - y
}

/// Exact pool value V(P) = L φ(Φ⁻¹(P)).
#[inline]
pub fn pool_value(price_yes: f64, l_eff: f64) -> f64 {
    let p = price_yes.clamp(1e-12, 1.0 - 1e-12);
    l_eff * norm_pdf(norm_inv_cdf(p))
}

/// Closed-form first derivative ∂V/∂P = -L Φ⁻¹(P) = -(y - x).
#[inline]
pub fn pool_dv_dp(price_yes: f64, l_eff: f64) -> f64 {
    let p = price_yes.clamp(1e-12, 1.0 - 1e-12);
    -l_eff * norm_inv_cdf(p)
}

/// Closed-form second derivative ∂²V/∂P² = -L / φ(Φ⁻¹(P)) < 0 (exact LVR curvature!).
#[inline]
pub fn pool_d2v_dp2(price_yes: f64, l_eff: f64) -> f64 {
    let p = price_yes.clamp(1e-12, 1.0 - 1e-12);
    let pdf = norm_pdf(norm_inv_cdf(p)).max(1e-12);
    -l_eff / pdf
}

/// Constructs an exact on-manifold pm-AMM market from initial USDC liquidity `deposit_usdc`,
/// initial YES probability `initial_prob` ∈ [0.01, 0.99], and duration `duration_secs`.
/// At seeding, V(P_0) = L_eff * φ(Φ⁻¹(P_0)) = deposit_usdc => L_eff = deposit_usdc / φ(u_0).
pub fn seed_market(
    deposit_usdc: f64,
    initial_prob: f64,
    start_ts: i64,
    duration_secs: i64,
) -> Result<PmAmmMarket, &'static str> {
    if !deposit_usdc.is_finite() || deposit_usdc <= 0.0 {
        return Err("deposit_usdc must be positive");
    }
    if !initial_prob.is_finite() || !(0.01..=0.99).contains(&initial_prob) {
        return Err("initial_prob must be in [0.01, 0.99]");
    }
    if duration_secs < 300 {
        return Err("duration_secs must be >= 300s (on-chain pm-AMM constraint)");
    }

    let u0 = norm_inv_cdf(initial_prob);
    let pdf0 = norm_pdf(u0);
    // For a freshly seeded pool with deposit_usdc = V(P_0) = L_eff * φ(u0):
    // Wait: at initial reserves (x, y), initial deposit mints complete sets = max(x, y)?
    // Under Paradigm pm-AMM: x = L(uΦ(u) + φ(u) - u), y = L(uΦ(u) + φ(u)).
    // Pool mark-to-market value P*x + (1-P)*y = L*φ(u) = deposit_usdc.
    let l_eff = deposit_usdc / pdf0;
    let l_zero = l_eff / (duration_secs as f64).sqrt();
    let g = pm_base(u0);
    let y = l_eff * g;
    let x = l_eff * (g - u0);

    // At seeding, vault holds full complete sets backing max(x, y) or deposit_usdc;
    // to guarantee strict solvency across any outcome without deficit, backing = deposit_usdc
    // while pool holds (x, y) and circulating outside pool = 0 (LP shares own pool residual).
    Ok(PmAmmMarket {
        reserve_yes: x,
        reserve_no: y,
        l_zero,
        end_ts: start_ts + duration_secs,
        last_accrual_ts: start_ts,
        vault_usdc: deposit_usdc.max(x.max(y)),
        circulating_yes: 0.0,
        circulating_no: 0.0,
        resolved: false,
        winning_side: 0,
    })
}

/// Accrues dynamic liquidity decay L_eff = L_0 * sqrt(max(end_ts - now_ts, 1))
/// identically to PREDICT `marketState()`.
pub fn accrue_state(m: &PmAmmMarket, now_ts: i64) -> Result<AccruedState, &'static str> {
    if !m.l_zero.is_finite() || m.l_zero <= 0.0 {
        return Err("invalid l_zero");
    }
    if !m.reserve_yes.is_finite()
        || !m.reserve_no.is_finite()
        || m.reserve_yes < 0.0
        || m.reserve_no < 0.0
    {
        return Err("invalid negative or non-finite reserves");
    }
    let seconds_left = (m.end_ts - now_ts).max(0);
    let l_eff = m.l_zero * ((m.end_ts - now_ts).max(1) as f64).sqrt();
    let l_last = m.l_zero * ((m.end_ts - m.last_accrual_ts).max(1) as f64).sqrt();
    let scale = if l_last > 0.0 { l_eff / l_last } else { 0.0 };

    let x = m.reserve_yes * scale;
    let y = m.reserve_no * scale;

    let price_yes = match m.winning_side {
        1 => 1.0,
        2 => 0.0,
        _ => {
            if l_eff > 0.0 {
                norm_cdf((y - x) / l_eff)
            } else {
                0.5
            }
        }
    };

    Ok(AccruedState {
        x,
        y,
        l_eff,
        price_yes,
        seconds_left,
        expired: seconds_left == 0,
        scale_factor: scale,
    })
}

/// Solves f(u) = target by adaptive-bracket deterministic bisection (never saturates near expiry).
fn solve_u<F: Fn(f64) -> f64>(f: F, target: f64, increasing: bool) -> f64 {
    let mut lo = -40.0_f64;
    let mut hi = 40.0_f64;
    for _ in 0..16 {
        let v_lo = f(lo);
        let v_hi = f(hi);
        let ok = if increasing {
            v_lo <= target && target <= v_hi
        } else {
            v_hi <= target && target <= v_lo
        };
        if ok {
            break;
        }
        lo *= 2.0;
        hi *= 2.0;
    }
    for _ in 0..120 {
        let mid = 0.5 * (lo + hi);
        let v = f(mid);
        if (increasing && v < target) || (!increasing && v > target) {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    0.5 * (lo + hi)
}

#[inline]
fn x_from_y(y: f64, l: f64) -> f64 {
    let u = solve_u(pm_base, y / l, true);
    y - l * u
}

#[inline]
fn y_from_x(x: f64, l: f64) -> f64 {
    let u = solve_u(|v| pm_base(v) - v, x / l, false);
    x + u * l
}

/// Exact swap quotation after dynamic `L_eff` accrual, 2% USDC-leg fee, and ±5.9 z-clamp.
pub fn quote_swap(
    m: &PmAmmMarket,
    dir: SwapDirection,
    amount_in: f64,
    now_ts: i64,
) -> Result<SwapQuote, &'static str> {
    if !amount_in.is_finite() || amount_in <= 0.0 {
        return Err("amount_in must be finite and > 0");
    }
    let s = accrue_state(m, now_ts)?;
    if m.resolved || s.expired {
        return Err("market is resolved or expired: no swaps");
    }

    let usdc_in = matches!(dir, SwapDirection::UsdcToYes | SwapDirection::UsdcToNo);
    let usdc_out = matches!(dir, SwapDirection::YesToUsdc | SwapDirection::NoToUsdc);

    let fee_in = if usdc_in {
        amount_in * (PM_AMM_FEE_BPS as f64 / 10_000.0)
    } else {
        0.0
    };
    let d_in = amount_in - fee_in;
    let l = s.l_eff;

    let (gross_out, post_x, post_y) = match dir {
        SwapDirection::UsdcToYes => {
            // Mint d_in complete pairs (d_in YES + d_in NO), swap d_in NO -> YES on curve
            let new_y = s.y + d_in;
            let new_x = x_from_y(new_y, l);
            let out = (d_in + (s.x - new_x)).max(0.0);
            (out, new_x, new_y)
        }
        SwapDirection::UsdcToNo => {
            let new_x = s.x + d_in;
            let new_y = y_from_x(new_x, l);
            let out = (d_in + (s.y - new_y)).max(0.0);
            (out, new_x, new_y)
        }
        SwapDirection::YesToUsdc => {
            // Sell d_in YES tokens into pool + redeem complete sets
            let z = ((s.y - s.x - d_in) / l).clamp(-PM_AMM_Z_CLAMP, PM_AMM_Z_CLAMP);
            let new_y = l * pm_base(z);
            let new_x = new_y - l * z;
            let out = (s.y - new_y).max(0.0);
            (out, new_x, new_y)
        }
        SwapDirection::NoToUsdc => {
            let z = ((s.y - s.x + d_in) / l).clamp(-PM_AMM_Z_CLAMP, PM_AMM_Z_CLAMP);
            let new_x = l * (pm_base(z) - z);
            let new_y = new_x + l * z;
            let out = (s.x - new_x).max(0.0);
            (out, new_x, new_y)
        }
        SwapDirection::YesToNo => {
            let new_x = s.x + d_in;
            let new_y = y_from_x(new_x, l);
            let out = (s.y - new_y).max(0.0);
            (out, new_x, new_y)
        }
        SwapDirection::NoToYes => {
            let new_y = s.y + d_in;
            let new_x = x_from_y(new_y, l);
            let out = (s.x - new_x).max(0.0);
            (out, new_x, new_y)
        }
    };

    let fee_out = if usdc_out {
        gross_out * (PM_AMM_FEE_BPS as f64 / 10_000.0)
    } else {
        0.0
    };
    let amount_out = (gross_out - fee_out).max(0.0);
    let price_after = norm_cdf((post_y - post_x) / l);

    // Solvency invariant verification: post-trade vault USDC >= max(circulating YES, circulating NO)
    let (post_vault, post_circ_y, post_circ_n) = match dir {
        SwapDirection::UsdcToYes => (m.vault_usdc + d_in, m.circulating_yes + amount_out, m.circulating_no),
        SwapDirection::UsdcToNo => (m.vault_usdc + d_in, m.circulating_yes, m.circulating_no + amount_out),
        SwapDirection::YesToUsdc => (m.vault_usdc - gross_out, (m.circulating_yes - d_in).max(0.0), m.circulating_no),
        SwapDirection::NoToUsdc => (m.vault_usdc - gross_out, m.circulating_yes, (m.circulating_no - d_in).max(0.0)),
        SwapDirection::YesToNo => (m.vault_usdc, (m.circulating_yes - d_in).max(0.0), m.circulating_no + amount_out),
        SwapDirection::NoToYes => (m.vault_usdc, m.circulating_yes + amount_out, (m.circulating_no - d_in).max(0.0)),
    };
    let solvent_after = post_vault + 1e-6 >= post_circ_y.max(post_circ_n);

    let price_impact_bps = ((price_after - s.price_yes).abs()) * 10_000.0;
    let avg_price = if usdc_in {
        if amount_out > 0.0 { amount_in / amount_out } else { f64::INFINITY }
    } else if amount_in > 0.0 {
        amount_out / amount_in
    } else {
        0.0
    };

    Ok(SwapQuote {
        amount_in,
        amount_out,
        fee_usdc: fee_in + fee_out,
        avg_price,
        price_before: s.price_yes,
        price_after,
        price_impact_bps,
        post_x,
        post_y,
        invariant_residual: invariant_residual(post_x, post_y, l),
        solvent_after,
    })
}

/// Applies a quoted swap onto a mutable market snapshot (accruing to `now_ts` first).
pub fn apply_swap(
    m: &mut PmAmmMarket,
    dir: SwapDirection,
    amount_in: f64,
    now_ts: i64,
) -> Result<SwapQuote, &'static str> {
    let q = quote_swap(m, dir, amount_in, now_ts)?;
    if !q.solvent_after {
        return Err("solvency invariant violated");
    }
    let usdc_in = matches!(dir, SwapDirection::UsdcToYes | SwapDirection::UsdcToNo);
    let fee_in = if usdc_in {
        amount_in * (PM_AMM_FEE_BPS as f64 / 10_000.0)
    } else {
        0.0
    };
    let d_in = amount_in - fee_in;
    let gross_out = if matches!(dir, SwapDirection::YesToUsdc | SwapDirection::NoToUsdc) {
        q.amount_out + q.fee_usdc
    } else {
        q.amount_out
    };

    m.reserve_yes = q.post_x;
    m.reserve_no = q.post_y;
    m.last_accrual_ts = now_ts;
    match dir {
        SwapDirection::UsdcToYes => {
            m.vault_usdc += d_in;
            m.circulating_yes += q.amount_out;
        }
        SwapDirection::UsdcToNo => {
            m.vault_usdc += d_in;
            m.circulating_no += q.amount_out;
        }
        SwapDirection::YesToUsdc => {
            m.vault_usdc -= gross_out;
            m.circulating_yes = (m.circulating_yes - d_in).max(0.0);
        }
        SwapDirection::NoToUsdc => {
            m.vault_usdc -= gross_out;
            m.circulating_no = (m.circulating_no - d_in).max(0.0);
        }
        SwapDirection::YesToNo => {
            m.circulating_yes = (m.circulating_yes - d_in).max(0.0);
            m.circulating_no += q.amount_out;
        }
        SwapDirection::NoToYes => {
            m.circulating_no = (m.circulating_no - d_in).max(0.0);
            m.circulating_yes += q.amount_out;
        }
    }
    Ok(q)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seed_and_swap_preserve_gaussian_invariant() {
        let m = seed_market(500.0, 0.50, 1_700_000_000, 86_400).unwrap();
        let s = accrue_state(&m, 1_700_000_000).unwrap();
        assert!(invariant_residual(s.x, s.y, s.l_eff).abs() < 1e-10);
        assert!((s.price_yes - 0.5).abs() < 1e-12);

        let q = quote_swap(&m, SwapDirection::UsdcToYes, 25.0, 1_700_000_000).unwrap();
        assert!(q.invariant_residual.abs() < 1e-9);
        assert!(q.price_after > 0.5);
        assert!(q.solvent_after);
        assert!(q.amount_out > 25.0); // Buying at ~0.50 yields > 1 share per USDC
    }
}
