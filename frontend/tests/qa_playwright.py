#!/usr/bin/env python3
"""
BasisShield Headless Playwright End-to-End & Visual QA Suite
- Boots the real production server (`code/server/src/index.cjs`) serving `code/frontend/dist`
- Asserts ZERO console errors and ZERO uncaught page errors
- Verifies live Solana Devnet Pyth feeds, Rust solver KPIs, SVG payoff & pm-AMM curves,
  4-layer Pyth Oracle Circuit Breaker live attack toggles, and Solscan Devnet TX receipts
- Captures desktop (1440x900) & mobile (390x844) screenshots for direct visual inspection
"""

import json
import os
import subprocess
import sys
import time
import urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
SERVER_ENTRY = ROOT / "server" / "src" / "index.cjs"
SHOT_DIR = Path(
    os.environ.get(
        "BASISSHIELD_SHOT_DIR",
        str(ROOT.parent / "materials" / "qa_screenshots"),
    )
)
SHOT_DIR.mkdir(parents=True, exist_ok=True)
PORT = 18787
BASE_URL = f"http://127.0.0.1:{PORT}"


def wait_for_health(timeout_s=15.0):
    t0 = time.time()
    while time.time() - t0 < timeout_s:
        try:
            with urllib.request.urlopen(f"{BASE_URL}/api/health", timeout=2) as r:
                if r.status == 200:
                    return True
        except Exception:
            time.sleep(0.25)
    return False


def main():
    env = os.environ.copy()
    env["PORT"] = str(PORT)
    env["HOST"] = "127.0.0.1"

    proc = subprocess.Popen(
        ["node", str(SERVER_ENTRY)],
        cwd=str(ROOT / "server"),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )

    console_errors = []
    page_errors = []

    try:
        assert wait_for_health(), "BasisShield server failed to become healthy"

        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            context = browser.new_context(viewport={"width": 1440, "height": 900})
            page = context.new_page()

            page.on(
                "console",
                lambda msg: console_errors.append(msg.text)
                if msg.type == "error"
                else None,
            )
            page.on("pageerror", lambda err: page_errors.append(str(err)))

            page.goto(BASE_URL, wait_until="domcontentloaded", timeout=30000)
            # Wait for live Pyth SOL price + Rust shield solver to finish
            page.wait_for_selector("text=Pyth SOL/USD", timeout=25000)
            page.wait_for_selector("text=FLOOR +$", timeout=20000)
            page.wait_for_selector("text=Confirmed On-Chain Swaps", timeout=20000)
            page.wait_for_timeout(500)

            body_text = page.inner_text("body")
            assert "BasisShield" in body_text
            assert "Solana Devnet" in body_text
            assert "EnBSrAe4" in body_text or "Protocol Seed Proof" in body_text
            assert "LIQUIDATION CLIFF ZONE" in body_text

            # Check no horizontal overflow at 1440px
            overflow_1440 = page.evaluate(
                "document.documentElement.scrollWidth > document.documentElement.clientWidth"
            )
            assert not overflow_1440, "Horizontal overflow detected on 1440px desktop!"

            page.screenshot(
                path=str(SHOT_DIR / "01_perp_shield_desktop.png"), full_page=True
            )

            # Tab 2: LP LVR Neutralizer
            page.get_by_role("button", name="02 pm-AMM LP LVR Neutralizer").click()
            page.wait_for_selector("text=Paradigm 2024 Invariant", timeout=10000)
            page.wait_for_selector("text=∂V_LP / ∂P", timeout=10000)
            page.wait_for_timeout(400)
            page.screenshot(
                path=str(SHOT_DIR / "02_lp_lvr_desktop.png"), full_page=True
            )

            # Tab 3: Pyth On-Chain Settlement Audit + live attack toggles
            page.get_by_role("button", name="03 Pyth On-Chain Settlement Audit").click()
            page.wait_for_selector("text=RESOLVE_YES", timeout=12000)
            page.wait_for_timeout(300)

            # Trigger Stale Oracle Attack -> must flip to HOLD_STALE_FEED
            page.get_by_role(
                "button", name="3. Attack: 180s Stale Pyth Feed"
            ).click()
            page.wait_for_selector("text=HOLD_STALE_FEED", timeout=10000)
            page.wait_for_selector("text=CIRCUIT BREAKER ENGAGED", timeout=10000)
            page.wait_for_timeout(300)
            page.screenshot(
                path=str(SHOT_DIR / "03_oracle_audit_circuit_breaker.png"),
                full_page=True,
            )

            # Trigger Flash Divergence Attack -> must flip to HOLD_CROSS_VENUE_DIVERGENCE
            page.get_by_role(
                "button", name="4. Attack: +420 bps Flash Basis"
            ).click()
            page.wait_for_selector("text=HOLD_CROSS_VENUE_DIVERGENCE", timeout=10000)

            # Trigger Strike-in-Confidence-Band Guard -> must flip to HOLD_STRIKE_IN_CONF_BAND
            page.get_by_role(
                "button", name="5. Strike Inside Confidence Band"
            ).click()
            page.wait_for_selector("text=HOLD_STRIKE_IN_CONF_BAND", timeout=10000)

            # Switch back to Tab 1 and capture mobile responsive check (390x844)
            page.get_by_role("button", name="01 Perp Liquidation Armor").click()
            page.set_viewport_size({"width": 390, "height": 844})
            page.wait_for_timeout(400)
            overflow_390 = page.evaluate(
                "document.documentElement.scrollWidth > document.documentElement.clientWidth"
            )
            page.screenshot(
                path=str(SHOT_DIR / "04_mobile_390.png"), full_page=False
            )

            browser.close()

        report = {
            "ok": len(console_errors) == 0 and len(page_errors) == 0 and not overflow_1440 and not overflow_390,
            "consoleErrors": console_errors,
            "pageErrors": page_errors,
            "overflowDesktop1440": overflow_1440,
            "overflowMobile390": overflow_390,
            "screenshots": sorted([str(x) for x in SHOT_DIR.glob("*.png")]),
        }
        print(json.dumps(report, indent=2))
        if not report["ok"]:
            sys.exit(1)
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()


if __name__ == "__main__":
    main()
