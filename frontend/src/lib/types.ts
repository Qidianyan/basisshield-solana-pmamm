export type AssetSymbol = "SOL" | "BTC" | "ETH";

export interface AssetFeed {
  asset: AssetSymbol;
  symbol: string;
  pythAccount: string;
  pythFeedId: string;
  pythPrice: number;
  pythConf: number;
  pythConfBps: number;
  pythPublishTime: number;
  pythPostedSlot: number;
  pythAgeSecs: number;
  verificationLevel: string;
  perpMark: number;
  fundingPerHour: number;
  fundingAprPct: number;
  okxFunding8h: number | null;
  hyperliquidOiBase: number | null;
  hyperliquidDayVolUsd: number | null;
  krakenSpot: number | null;
  basisBps: number;
  annualVol: number;
  sources: string[];
}

export interface LiveFeedsResponse {
  mode: string;
  rpcUrl?: string;
  rpcSlot: number;
  fetchedAt: number;
  assets: Record<AssetSymbol, AssetFeed>;
}

export interface DevnetMarket {
  pda: string;
  marketId: number | null;
  name: string;
  isBasisShield: boolean;
  xHuman: number;
  yHuman: number;
  lEffHuman: number;
  priceYes: number;
  priceNo: number;
  poolValueUsdc: number;
  endTs: number;
  secondsLeft: number;
  resolved: boolean;
  solscanUrl: string;
  predictAppUrl: string | null;
}

export interface DevnetMarketsResponse {
  cluster: string;
  programId: string;
  collateralMint: string;
  fetchedAt: number;
  activeCount: number;
  markets: DevnetMarket[];
}

export interface PayoffPoint {
  spot: number;
  unhedged: number;
  shielded: number;
  payout: number;
  liq: boolean;
}

export interface ShieldPlanResponse {
  engine: string;
  notionalUsd: number;
  leverage: number;
  liquidationPrice: number;
  distanceToLiqPct: number;
  projectedFundingUsd: number;
  shieldStrike: number;
  swapDirection: "usdcToYes" | "usdcToNo";
  shieldUsdcSpend: number;
  shieldSharesOut: number;
  avgSharePrice: number;
  convexityMultiple: number;
  priceImpactBps: number;
  unhedgedEquityAtLiq: number;
  shieldedEquityAtLiq: number;
  shieldedEquityPastStrike: number;
  strikeCoversLiq: boolean;
  triggersAtStress: boolean;
  strikeGapPct: number;
  boundedDrawdownPct: number;
  coverageRatio: number;
  fairBreachProb: number;
  pmAmmImpliedProb: number;
  mispricingEdgeBps: number;
  payoffCurve: PayoffPoint[];
}

export interface LpPlanResponse {
  engine: string;
  lpPoolValueUsd: number;
  poolYesProb: number;
  bsFairProb: number;
  dvDp: number;
  d2vDp2: number;
  digitalDelta: number;
  lpSpotDeltaBase: number;
  recommendedPerpHedgeBase: number;
  recommendedPerpHedgeUsd: number;
  dailyLvrBleedUsd: number;
  dailyFundingPnlUsd: number;
  breakevenDailyVolumeUsd: number;
  remainingLRatio: number;
}

export interface OracleAuditResponse {
  asset: AssetSymbol;
  symbol: string;
  pythAccount: string;
  pythFeedId: string;
  cluster: string;
  solscanAccountUrl: string;
  verificationLevel: string;
  refPerpMarkUsd: number;
  strikePriceUsd: number;
  basisBps: number;
  observedAgeSecs: number;
  gates: {
    maxAgeSecs: number;
    maxConfBps: number;
    maxBasisBps: number;
    endTs: number;
  };
  rustVerification: {
    priceUsd: number;
    confUsd: number;
    confBps: number;
    publishTime: number;
    postedSlot: number;
    verdict: string;
  };
}

export interface DevnetReceiptMarket {
  asset: string;
  strikeUsd: number;
  name: string;
  marketPda: string;
  marketId: number | null;
  initialDepositUsdc: number;
  initialPriceBps: number;
  endTs: number;
  createSignature: string | null;
  solscanAccountUrl: string;
  solscanCreateTxUrl: string | null;
  predictAppUrl: string | null;
}

export interface DevnetReceiptSwap {
  asset: string;
  marketName?: string;
  marketPda: string;
  direction: string;
  amountInUsdc: number;
  quotedSharesOut: number;
  feeUsdc: number;
  yesPriceBefore: number;
  yesPriceAfter: number;
  traderPubkey?: string;
  confirmedSlot?: number;
  blockTimeUtc?: string | null;
  rpcVerified?: boolean;
  signature: string;
  solscanTxUrl: string;
}

export interface DevnetTractionSummary {
  totalMarkets: number;
  assetsCovered?: string[];
  assetsSeeded?: string[];
  assetsRoutedLive?: string[];
  totalSwaps: number;
  directionsCovered: string[];
  distinctWallets: number;
  totalSeedLiquidityUsdc: number;
  totalSwapVolumeUsdc: number;
  totalFeesUsdc: number;
  totalOnChainFlowUsdc: number;
  verifiedTransactionCount: number;
  allTransactionsVerifiedOnRpc: boolean;
}

export interface DevnetReceipts {
  generatedAtUtc?: string;
  cluster?: string;
  programId?: string;
  collateralMint?: string;
  builderPubkey?: string;
  faucetTxSignature?: string | null;
  faucetSolscanUrl?: string | null;
  tractionSummary?: DevnetTractionSummary;
  markets: DevnetReceiptMarket[];
  swaps: DevnetReceiptSwap[];
}
