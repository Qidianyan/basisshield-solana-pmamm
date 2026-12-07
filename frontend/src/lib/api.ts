import type {
  DevnetMarketsResponse,
  DevnetReceipts,
  LiveFeedsResponse,
  LpPlanResponse,
  OracleAuditResponse,
  ShieldPlanResponse,
} from "./types";

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} (upstream unavailable)`);
    }
    throw new Error("Invalid JSON response from server");
  }
  if (!res.ok) {
    throw new Error(String(data?.error || `HTTP ${res.status}`));
  }
  return data as T;
}

export function fetchFeeds(refresh = false): Promise<LiveFeedsResponse> {
  return jsonFetch(`/api/feeds${refresh ? "?refresh=1" : ""}`);
}

export function fetchMarkets(refresh = false): Promise<DevnetMarketsResponse> {
  return jsonFetch(`/api/markets${refresh ? "?refresh=1" : ""}`);
}

export function fetchReceipts(): Promise<DevnetReceipts> {
  return jsonFetch("/api/devnet/receipts");
}

export function requestFaucet(wallet: string): Promise<{
  ok?: boolean;
  signature?: string;
  amount?: number;
  sol?: number;
  error?: string;
}> {
  return jsonFetch("/api/devnet/faucet", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ wallet, role: "player" }),
  });
}

export function solveShieldPlan(payload: Record<string, unknown>): Promise<ShieldPlanResponse> {
  return jsonFetch("/api/shield/plan", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export function solveLpPlan(payload: Record<string, unknown>): Promise<LpPlanResponse> {
  return jsonFetch("/api/lp/plan", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export function runOracleAudit(payload: Record<string, unknown>): Promise<OracleAuditResponse> {
  return jsonFetch("/api/oracle/audit", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}
