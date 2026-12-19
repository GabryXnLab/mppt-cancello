#!/usr/bin/env python3
"""Banco di prova condiviso: screenshot multi-stato a 390 px e 1440 px."""

import argparse
import json
import pathlib
import sys
from playwright.sync_api import sync_playwright

CHROMIUM_PATH = "/usr/bin/chromium-browser"


def build_url(base: str, route: str, state: str) -> str:
    base = base.rstrip("/")
    route = route if route.startswith("/") else f"/{route}"
    if state == "real":
        return f"{base}{route}"
    sep = "&" if "?" in route else "?"
    return f"{base}{route}{sep}__state={state}"


def main() -> int:
    parser = argparse.ArgumentParser(description="Screenshot multi-stato Cancello Solare")
    parser.add_argument("--url", default="http://127.0.0.1:5173", help="Base URL del dev/preview server")
    parser.add_argument("--route", default="/adesso", help="Rotta SPA da catturare")
    parser.add_argument("--out", required=True, help="Cartella di destinazione degli screenshot")
    parser.add_argument(
        "--states",
        default="real,empty,loading,error,stale",
        help="Lista stati separati da virgola (es. real,empty,loading,error,stale)",
    )
    args = parser.parse_args()

    out_dir = pathlib.Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    states = [s.strip() for s in args.states.split(",") if s.strip()]

    report = []
    has_errors = False

    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=CHROMIUM_PATH, headless=True)
        viewports = [
            ("390", 390, 844, 2),
            ("1440", 1440, 900, 1),
        ]

        for label, width, height, dpr in viewports:
            context = browser.new_context(
                viewport={"width": width, "height": height},
                device_scale_factor=dpr,
            )
            context.add_init_script(
                """
                if (!localStorage.getItem('mppt_auth_token')) {
                  localStorage.setItem('mppt_auth_token', 'mppt_demo-solo-dimostrazione');
                  localStorage.setItem('mppt_auth_mode', 'demo');
                  localStorage.removeItem('mppt_logged_out');
                }
                """
            )
            page = context.new_page()

            for st in states:
                console_errors = []
                page_errors = []

                def on_console(msg):
                    if msg.type == "error":
                        console_errors.append(msg.text)

                def on_page_error(exc):
                    page_errors.append(str(exc))

                page.on("console", on_console)
                page.on("pageerror", on_page_error)

                target = build_url(args.url, args.route, st)
                page.goto(target, wait_until="domcontentloaded", timeout=15000)
                page.wait_for_timeout(1400 if st == "real" else 600)

                shot_path = out_dir / f"{st}-{label}.png"
                page.screenshot(path=str(shot_path))

                page.remove_listener("console", on_console)
                page.remove_listener("pageerror", on_page_error)

                if page_errors or (st == "real" and console_errors):
                    has_errors = True

                report.append(
                    {
                        "state": st,
                        "viewport": f"{width}x{height}",
                        "file": str(shot_path),
                        "console_errors": console_errors,
                        "page_errors": page_errors,
                    }
                )

            context.close()

        browser.close()

    print(json.dumps({"route": args.route, "results": report}, indent=2, ensure_ascii=False))
    return 1 if has_errors else 0


if __name__ == "__main__":
    sys.exit(main())
