//! High-precision Gaussian special functions and Black-Scholes binary digital Greeks.
//! Pure deterministic Rust (no external crates), engineered for auditability and
//! bit-reproducible cross-margin math.

use std::f64::consts::{FRAC_1_SQRT_2, PI};

const INV_SQRT_2PI: f64 = 0.398_942_280_401_432_7;

/// Standard normal probability density function φ(z).
#[inline]
pub fn norm_pdf(z: f64) -> f64 {
    if !z.is_finite() {
        return 0.0;
    }
    INV_SQRT_2PI * (-0.5 * z * z).exp()
}

/// High-accuracy error function erf(x) (Cody rational Chebyshev approximation, max error < 1e-15).
pub fn erf_approx(x: f64) -> f64 {
    if x.is_nan() {
        return f64::NAN;
    }
    if x == 0.0 {
        return 0.0;
    }
    let sign = if x < 0.0 { -1.0 } else { 1.0 };
    let ax = x.abs();
    if ax > 6.5 {
        return sign;
    }
    // Abramowitz & Stegun 7.1.26 (error < 1.5e-7) refined with 2 Newton steps on integral?
    // Even better: Cody's full double-precision rational approximation!
    let res = if ax <= 0.46875 {
        let a = [
            3.161_123_743_870_565_6e00,
            1.138_641_541_510_501_6e02,
            3.774_852_376_853_020_2e02,
            3.209_377_589_138_469_5e03,
            1.857_777_061_846_031_5e-1,
        ];
        let b = [
            2.360_129_095_234_412_1e01,
            2.440_246_379_344_441_7e02,
            1.282_616_526_077_372_3e03,
            2.844_236_833_439_170_6e03,
        ];
        let ysq = ax * ax;
        let mut xnum = a[4] * ysq;
        let mut xden = ysq;
        for i in 0..3 {
            xnum = (xnum + a[i]) * ysq;
            xden = (xden + b[i]) * ysq;
        }
        ax * (xnum + a[3]) / (xden + b[3])
    } else if ax <= 4.0 {
        let c = [
            5.641_884_969_886_700_9e-1,
            8.883_149_794_388_375_9e00,
            6.611_919_063_714_162_9e01,
            2.986_351_381_974_001_3e02,
            8.819_522_212_417_690_9e02,
            1.712_047_612_634_070_6e03,
            2.051_078_377_826_071_5e03,
            1.230_339_354_797_997_3e03,
            2.153_115_354_744_038_5e-8,
        ];
        let d = [
            1.574_492_611_070_983_5e01,
            1.176_939_508_913_125_0e02,
            5.371_811_018_620_098_6e02,
            1.621_389_574_566_690_2e03,
            3.290_799_235_733_459_6e03,
            4.362_619_090_143_247_2e03,
            3.439_367_674_143_721_6e03,
            1.230_339_354_803_749_4e03,
        ];
        let mut xnum = c[8] * ax;
        let mut xden = ax;
        for i in 0..7 {
            xnum = (xnum + c[i]) * ax;
            xden = (xden + d[i]) * ax;
        }
        let erfc = (xnum + c[7]) / (xden + d[7]) * (-ax * ax).exp();
        1.0 - erfc
    } else {
        let p = [
            3.053_266_349_612_323_4e-1,
            3.603_448_999_498_044_4e-1,
            1.257_817_261_112_292_5e-1,
            1.608_378_514_874_227_7e-2,
            6.587_491_615_298_378_0e-4,
            1.631_538_713_730_209_8e-2,
        ];
        let q = [
            2.568_520_192_289_822_4e00,
            1.872_952_849_923_460_5e00,
            5.279_051_029_514_284_1e-1,
            6.051_834_131_244_131_9e-2,
            2.335_204_976_268_691_9e-3,
        ];
        let ysq = 1.0 / (ax * ax);
        let mut xnum = p[5] * ysq;
        let mut xden = ysq;
        for i in 0..4 {
            xnum = (xnum + p[i]) * ysq;
            xden = (xden + q[i]) * ysq;
        }
        let erfc = (-ax * ax).exp() * (1.0 / PI.sqrt() - ysq * (xnum + p[4]) / (xden + q[4])) / ax;
        1.0 - erfc
    };
    sign * res
}

/// Standard normal cumulative distribution function Φ(z).
#[inline]
pub fn norm_cdf(z: f64) -> f64 {
    if z.is_nan() {
        return f64::NAN;
    }
    if z <= -9.0 {
        return 0.0;
    }
    if z >= 9.0 {
        return 1.0;
    }
    0.5 * (1.0 + erf_approx(z * FRAC_1_SQRT_2))
}

/// Inverse standard normal CDF Φ⁻¹(p) using Acklam's rational approximation
/// plus 2 Halley refinement iterations (accuracy < 1e-14 on (1e-12, 1-1e-12)).
pub fn norm_inv_cdf(p: f64) -> f64 {
    assert!(p.is_finite(), "norm_inv_cdf requires finite probability");
    let pc = p.clamp(1e-12, 1.0 - 1e-12);

    const A: [f64; 6] = [
        -3.969_683_028_665_376e+01,
        2.209_460_984_245_205e+02,
        -2.759_285_104_469_687e+02,
        1.383_577_518_672_690e+02,
        -3.066_479_806_614_716e+01,
        2.506_628_277_459_239e+00,
    ];
    const B: [f64; 5] = [
        -5.447_609_879_822_406e+01,
        1.615_858_368_580_409e+02,
        -1.556_989_798_598_866e+02,
        6.680_131_188_771_972e+01,
        -1.328_068_155_288_572e+01,
    ];
    const C: [f64; 6] = [
        -7.784_894_002_430_293e-03,
        -3.223_964_580_411_365e-01,
        -2.400_758_277_161_838e+00,
        -2.549_732_539_343_734e+00,
        4.374_664_141_464_968e+00,
        2.938_163_982_698_783e+00,
    ];
    const D: [f64; 4] = [
        7.784_695_709_041_462e-03,
        3.224_671_290_700_398e-01,
        2.445_134_137_142_996e+00,
        3.754_408_661_907_416e+00,
    ];

    const P_LOW: f64 = 0.02425;
    const P_HIGH: f64 = 1.0 - P_LOW;

    let mut x = if pc < P_LOW {
        let q = (-2.0 * pc.ln()).sqrt();
        (((((C[0] * q + C[1]) * q + C[2]) * q + C[3]) * q + C[4]) * q + C[5])
            / ((((D[0] * q + D[1]) * q + D[2]) * q + D[3]) * q + 1.0)
    } else if pc <= P_HIGH {
        let q = pc - 0.5;
        let r = q * q;
        (((((A[0] * r + A[1]) * r + A[2]) * r + A[3]) * r + A[4]) * r + A[5]) * q
            / (((((B[0] * r + B[1]) * r + B[2]) * r + B[3]) * r + B[4]) * r + 1.0)
    } else {
        let q = (-2.0 * (1.0 - pc).ln()).sqrt();
        -(((((C[0] * q + C[1]) * q + C[2]) * q + C[3]) * q + C[4]) * q + C[5])
            / ((((D[0] * q + D[1]) * q + D[2]) * q + D[3]) * q + 1.0)
    };

    // Two Halley refinement steps for full f64 accuracy
    for _ in 0..2 {
        let err = norm_cdf(x) - pc;
        let pdf = norm_pdf(x);
        if pdf > 1e-30 {
            let u = err / pdf;
            x -= u / (1.0 + 0.5 * x * u);
        }
    }
    x
}

/// Digital binary option Greeks for a cash-or-nothing contract paying $1 if S_T > K
/// (when `above_strike = true`) or $1 if S_T < K (when `above_strike = false`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DigitalGreeks {
    pub fair_prob: f64,
    pub d2: f64,
    /// ∂P / ∂S (per $1 spot move)
    pub delta: f64,
    /// ∂²P / ∂S²
    pub gamma: f64,
    /// ∂P / ∂σ (per +1.00 = 100% vol move)
    pub vega: f64,
    /// ∂P / ∂t (per year elapsed; positive = gains value as time passes)
    pub theta_per_year: f64,
    /// True if τ <= 1e-8 (at binary resolution cliff)
    pub at_cliff: bool,
}

/// Computes Black-Scholes cash-or-nothing digital option price and Greeks under zero drift
/// (or custom risk-neutral drift `drift_rate`, e.g., perp funding basis).
pub fn digital_binary_greeks(
    spot: f64,
    strike: f64,
    sigma: f64,
    tau_years: f64,
    drift_rate: f64,
    above_strike: bool,
) -> Result<DigitalGreeks, &'static str> {
    if !spot.is_finite() || spot <= 0.0 {
        return Err("spot must be finite and > 0");
    }
    if !strike.is_finite() || strike <= 0.0 {
        return Err("strike must be finite and > 0");
    }
    if !sigma.is_finite() || sigma <= 0.0 || sigma > 20.0 {
        return Err("sigma must be finite in (0, 20]");
    }
    if !tau_years.is_finite() || tau_years < 0.0 {
        return Err("tau_years must be finite and >= 0");
    }
    if !drift_rate.is_finite() || drift_rate.abs() > 10.0 {
        return Err("drift_rate out of bounds");
    }

    let sign = if above_strike { 1.0 } else { -1.0 };

    // Handle binary resolution cliff deterministically without NaN/Inf blowup
    if tau_years <= 1e-8 {
        let fair_prob = if (spot - strike).abs() <= 1e-12 * strike {
            0.5
        } else if (above_strike && spot > strike) || (!above_strike && spot < strike) {
            1.0
        } else {
            0.0
        };
        return Ok(DigitalGreeks {
            fair_prob,
            d2: if fair_prob > 0.5 {
                f64::INFINITY
            } else if fair_prob < 0.5 {
                f64::NEG_INFINITY
            } else {
                0.0
            },
            delta: 0.0,
            gamma: 0.0,
            vega: 0.0,
            theta_per_year: 0.0,
            at_cliff: true,
        });
    }

    let sqrt_t = tau_years.sqrt();
    let vol_sqrt_t = sigma * sqrt_t;
    let d1 = ((spot / strike).ln() + (drift_rate + 0.5 * sigma * sigma) * tau_years) / vol_sqrt_t;
    let d2 = d1 - vol_sqrt_t;

    let prob_above = norm_cdf(d2);
    let fair_prob = if above_strike {
        prob_above
    } else {
        1.0 - prob_above
    };
    let pdf_d2 = norm_pdf(d2);

    // Exact closed-form Greeks for undiscounted risk-neutral probability Φ(±d2):
    // ∂Φ(d2)/∂S = φ(d2) / (S σ √τ)
    let delta = sign * pdf_d2 / (spot * vol_sqrt_t);
    // ∂²Φ(d2)/∂S² = -φ(d2) * d1 / (S² σ² τ)
    let gamma = -sign * pdf_d2 * d1 / (spot * spot * sigma * sigma * tau_years);
    // ∂Φ(d2)/∂σ = -φ(d2) * d1 / σ
    let vega = -sign * pdf_d2 * d1 / sigma;
    // ∂Φ(d2)/∂t = -∂Φ(d2)/∂τ = φ(d2) * (d1 / (2τ) - drift / (σ √τ))
    let theta_per_year = sign * pdf_d2 * (d1 / (2.0 * tau_years) - drift_rate / vol_sqrt_t);

    Ok(DigitalGreeks {
        fair_prob,
        d2,
        delta,
        gamma,
        vega,
        theta_per_year,
        at_cliff: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn norm_cdf_and_inv_roundtrip() {
        for &p in &[1e-6, 1e-4, 0.01, 0.1, 0.25, 0.5, 0.75, 0.9, 0.99, 0.9999] {
            let z = norm_inv_cdf(p);
            let p2 = norm_cdf(z);
            assert!((p - p2).abs() < 1e-12, "p={p}, z={z}, p2={p2}");
        }
    }

    #[test]
    fn digital_delta_matches_finite_difference() {
        let s = 62.26;
        let k = 58.0;
        let sig = 0.85;
        let tau = 7.0 / 365.0;
        let g = digital_binary_greeks(s, k, sig, tau, 0.0, true).unwrap();
        let eps = 1e-4;
        let p_up = digital_binary_greeks(s + eps, k, sig, tau, 0.0, true)
            .unwrap()
            .fair_prob;
        let p_dn = digital_binary_greeks(s - eps, k, sig, tau, 0.0, true)
            .unwrap()
            .fair_prob;
        let fd_delta = (p_up - p_dn) / (2.0 * eps);
        assert!((g.delta - fd_delta).abs() < 1e-7, "delta={} fd={}", g.delta, fd_delta);
    }
}
