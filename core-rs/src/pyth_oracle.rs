//! Native Solana Pyth `PriceUpdateV2` Anchor Account Binary Decoder and
//! 4-Layer Deterministic Settlement Circuit Breaker (solves PREDICT pm-AMM §7).

/// Anchor discriminator for Pyth `PriceUpdateV2`: sha256("account:PriceUpdateV2")[..8].
pub const PYTH_PRICE_UPDATE_V2_DISCRIMINATOR: [u8; 8] = [34, 241, 35, 99, 157, 126, 244, 205];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VerificationLevel {
    Partial(u8),
    Full,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PythPriceUpdateV2 {
    pub write_authority: [u8; 32],
    pub verification_level: VerificationLevel,
    pub feed_id: [u8; 32],
    pub raw_price: i64,
    pub raw_conf: u64,
    pub exponent: i32,
    pub publish_time: i64,
    pub prev_publish_time: i64,
    pub ema_price: i64,
    pub ema_conf: u64,
    pub posted_slot: u64,
}

impl PythPriceUpdateV2 {
    /// Scaled USD floating-point price (checked against extreme exponent overflow).
    pub fn price_usd(&self) -> Result<f64, &'static str> {
        if !(-18..=18).contains(&self.exponent) {
            return Err("exponent out of safe range [-18, 18]");
        }
        let val = (self.raw_price as f64) * 10_f64.powi(self.exponent);
        if !val.is_finite() || val <= 0.0 {
            return Err("decoded price non-positive or non-finite");
        }
        Ok(val)
    }

    /// Scaled USD confidence interval.
    pub fn conf_usd(&self) -> Result<f64, &'static str> {
        if !(-18..=18).contains(&self.exponent) {
            return Err("exponent out of safe range [-18, 18]");
        }
        let val = (self.raw_conf as f64) * 10_f64.powi(self.exponent);
        if !val.is_finite() || val < 0.0 {
            return Err("decoded conf invalid");
        }
        Ok(val)
    }

    /// Confidence interval width in basis points relative to price.
    pub fn conf_bps(&self) -> Result<f64, &'static str> {
        let p = self.price_usd()?;
        let c = self.conf_usd()?;
        Ok((c / p) * 10_000.0)
    }
}

/// Decodes raw Solana account bytes of a Pyth `PriceUpdateV2` account (e.g. from `getMultipleAccounts`).
pub fn decode_price_update_v2(data: &[u8]) -> Result<PythPriceUpdateV2, &'static str> {
    if data.len() < 133 {
        return Err("PriceUpdateV2 account too short");
    }
    if data[0..8] != PYTH_PRICE_UPDATE_V2_DISCRIMINATOR {
        return Err("invalid Pyth PriceUpdateV2 Anchor discriminator");
    }
    let mut write_authority = [0u8; 32];
    write_authority.copy_from_slice(&data[8..40]);

    let (verification_level, off) = match data[40] {
        0 => {
            if data.len() < 134 {
                return Err("truncated Partial VerificationLevel account");
            }
            (VerificationLevel::Partial(data[41]), 42usize)
        }
        1 => (VerificationLevel::Full, 41usize),
        _ => return Err("unknown Pyth VerificationLevel variant"),
    };

    if data.len() < off + 92 {
        return Err("truncated PriceFeedMessage payload");
    }

    let mut feed_id = [0u8; 32];
    feed_id.copy_from_slice(&data[off..off + 32]);

    let raw_price = i64::from_le_bytes(data[off + 32..off + 40].try_into().unwrap());
    let raw_conf = u64::from_le_bytes(data[off + 40..off + 48].try_into().unwrap());
    let exponent = i32::from_le_bytes(data[off + 48..off + 52].try_into().unwrap());
    let publish_time = i64::from_le_bytes(data[off + 52..off + 60].try_into().unwrap());
    let prev_publish_time = i64::from_le_bytes(data[off + 60..off + 68].try_into().unwrap());
    let ema_price = i64::from_le_bytes(data[off + 68..off + 76].try_into().unwrap());
    let ema_conf = u64::from_le_bytes(data[off + 76..off + 84].try_into().unwrap());
    let posted_slot = u64::from_le_bytes(data[off + 84..off + 92].try_into().unwrap());

    Ok(PythPriceUpdateV2 {
        write_authority,
        verification_level,
        feed_id,
        raw_price,
        raw_conf,
        exponent,
        publish_time,
        prev_publish_time,
        ema_price,
        ema_conf,
        posted_slot,
    })
}

/// Encodes a `PythPriceUpdateV2` struct back into exact canonical Solana Anchor account bytes
/// (used for round-trip verification and deterministic adversarial testing).
pub fn encode_price_update_v2(msg: &PythPriceUpdateV2) -> Vec<u8> {
    let mut out = Vec::with_capacity(134);
    out.extend_from_slice(&PYTH_PRICE_UPDATE_V2_DISCRIMINATOR);
    out.extend_from_slice(&msg.write_authority);
    match msg.verification_level {
        VerificationLevel::Partial(n) => {
            out.push(0);
            out.push(n);
        }
        VerificationLevel::Full => {
            out.push(1);
        }
    }
    out.extend_from_slice(&msg.feed_id);
    out.extend_from_slice(&msg.raw_price.to_le_bytes());
    out.extend_from_slice(&msg.raw_conf.to_le_bytes());
    out.extend_from_slice(&msg.exponent.to_le_bytes());
    out.extend_from_slice(&msg.publish_time.to_le_bytes());
    out.extend_from_slice(&msg.prev_publish_time.to_le_bytes());
    out.extend_from_slice(&msg.ema_price.to_le_bytes());
    out.extend_from_slice(&msg.ema_conf.to_le_bytes());
    out.extend_from_slice(&msg.posted_slot.to_le_bytes());
    out
}

#[derive(Debug, Clone, Copy)]
pub struct SettlementGuardConfig {
    pub strike_price_usd: f64,
    pub market_end_ts: i64,
    pub max_age_secs: i64,
    pub max_future_skew_secs: i64,
    pub max_conf_bps: f64,
    pub max_cross_venue_basis_bps: f64,
    /// Require confidence band [price - conf, price + conf] not to straddle strike
    pub require_clear_of_conf_band: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CircuitBreakerReason {
    PartialVerificationRejected,
    StalePriceFeed,
    FutureTimestampSpoof,
    ConfidenceTooWide,
    CrossVenueDivergence,
    StrikeInsideConfidenceBand,
    InvalidOracleData,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SettlementVerdict {
    PendingBeforeExpiry,
    ResolveYes,
    ResolveNo,
    CircuitBreakerHold(CircuitBreakerReason),
}

/// Evaluates all 4 deterministic oracle settlement safety gates before authorizing
/// a pm-AMM `resolveMarket(market, "yes" | "no")` instruction.
pub fn evaluate_settlement(
    update: &PythPriceUpdateV2,
    ref_perp_mark_usd: f64,
    now_ts: i64,
    cfg: &SettlementGuardConfig,
) -> SettlementVerdict {
    if update.verification_level != VerificationLevel::Full {
        return SettlementVerdict::CircuitBreakerHold(
            CircuitBreakerReason::PartialVerificationRejected,
        );
    }
    let Ok(price) = update.price_usd() else {
        return SettlementVerdict::CircuitBreakerHold(CircuitBreakerReason::InvalidOracleData);
    };
    let Ok(conf) = update.conf_usd() else {
        return SettlementVerdict::CircuitBreakerHold(CircuitBreakerReason::InvalidOracleData);
    };
    if !ref_perp_mark_usd.is_finite() || ref_perp_mark_usd <= 0.0 || !cfg.strike_price_usd.is_finite() || cfg.strike_price_usd <= 0.0 {
        return SettlementVerdict::CircuitBreakerHold(CircuitBreakerReason::InvalidOracleData);
    }

    // Gate 1: Staleness & future-timestamp spoofing
    let age = now_ts - update.publish_time;
    if age < -cfg.max_future_skew_secs {
        return SettlementVerdict::CircuitBreakerHold(CircuitBreakerReason::FutureTimestampSpoof);
    }
    if age > cfg.max_age_secs {
        return SettlementVerdict::CircuitBreakerHold(CircuitBreakerReason::StalePriceFeed);
    }

    // Gate 2: Confidence interval width
    let conf_bps = (conf / price) * 10_000.0;
    if conf_bps > cfg.max_conf_bps {
        return SettlementVerdict::CircuitBreakerHold(CircuitBreakerReason::ConfidenceTooWide);
    }

    // Gate 3: Cross-venue perp divergence (anti-oracle flash manipulation)
    let basis_bps = ((price - ref_perp_mark_usd).abs() / ref_perp_mark_usd) * 10_000.0;
    if basis_bps > cfg.max_cross_venue_basis_bps {
        return SettlementVerdict::CircuitBreakerHold(CircuitBreakerReason::CrossVenueDivergence);
    }

    // Gate 4: Expiry window check
    if now_ts < cfg.market_end_ts {
        return SettlementVerdict::PendingBeforeExpiry;
    }

    // Gate 5: Strike uncertainty band check (hold for dispute window if |price - strike| <= conf)
    if cfg.require_clear_of_conf_band && (price - cfg.strike_price_usd).abs() <= conf {
        return SettlementVerdict::CircuitBreakerHold(
            CircuitBreakerReason::StrikeInsideConfidenceBand,
        );
    }

    if price >= cfg.strike_price_usd {
        SettlementVerdict::ResolveYes
    } else {
        SettlementVerdict::ResolveNo
    }
}
