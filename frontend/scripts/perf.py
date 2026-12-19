#!/usr/bin/env python3
"""Banco di prova condiviso: profilo FPS e long tasks con CPU rallentata x4 su mobile 390 px."""

import argparse
import json
import sys
from playwright.sync_api import sync_playwright

CHROMIUM_PATH = "/usr/bin/chromium-browser"


def main() -> int:
    parser = argparse.ArgumentParser(description="Misura frame rate e long tasks su mobile")
    parser.add_argument("--url", default="http://127.0.0.1:5173", help="Base URL del dev/preview server")
    parser.add_argument("--route", default="/adesso", help="Rotta SPA da misurare")
    parser.add_argument("--duration", type=float, default=4.0, help="Durata della finestra di misura (s)")
    parser.add_argument("--throttle", type=float, default=4.0, help="Fattore di rallentamento CPU")
    args = parser.parse_args()

    base = args.url.rstrip("/")
    route = args.route if args.route.startswith("/") else f"/{args.route}"
    target = f"{base}{route}"

    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=CHROMIUM_PATH, headless=True)
        context = browser.new_context(
            viewport={"width": 390, "height": 844},
            device_scale_factor=2,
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

        # Inietta observer longtask prima del caricamento
        page.add_init_script(
            """
            window.__mpptLongTasks = [];
            if (window.PerformanceObserver) {
              try {
                const po = new PerformanceObserver((list) => {
                  for (const entry of list.getEntries()) {
                    window.__mpptLongTasks.push({
                      start: entry.startTime,
                      duration: entry.duration,
                      name: entry.name
                    });
                  }
                });
                po.observe({ type: 'longtask', buffered: true });
              } catch (e) {}
            }
            """
        )

        cdp = context.new_cdp_session(page)
        cdp.send("Emulation.setCPUThrottlingRate", {"rate": args.throttle})

        page.goto(target, wait_until="domcontentloaded", timeout=15000)
        # Attende stabilizzazione iniziale prima di misurare il regime continuo
        page.wait_for_timeout(1200)

        # Azzera i long task del boot per misurare il regime continuo
        page.evaluate("window.__mpptLongTasks = [];")

        duration_ms = int(args.duration * 1000)
        metrics = page.evaluate(
            f"""
            () => new Promise((resolve) => {{
              const deltas = [];
              let prev = performance.now();
              const start = prev;
              function step(now) {{
                deltas.push(now - prev);
                prev = now;
                if (now - start >= {duration_ms}) {{
                  const valid = deltas.slice(1);
                  const totalMs = valid.reduce((a, b) => a + b, 0);
                  const avgFps = valid.length > 0 ? (valid.length * 1000) / totalMs : 0;
                  const sorted = [...valid].sort((a, b) => b - a);
                  const p5 = sorted[Math.max(0, Math.floor(sorted.length * 0.05) - 1)] || 0;
                  const maxDelta = sorted[0] || 0;
                  const minFps = maxDelta > 0 ? 1000 / maxDelta : 0;
                  const droppedOver25ms = valid.filter((d) => d > 25).length;
                  const longTasks = window.__mpptLongTasks || [];
                  const maxLongTask = longTasks.reduce((m, t) => Math.max(m, t.duration), 0);
                  resolve({{
                    frames: valid.length,
                    avg_fps: Number(avgFps.toFixed(1)),
                    min_fps: Number(minFps.toFixed(1)),
                    p5_frame_ms: Number(p5.toFixed(2)),
                    max_frame_ms: Number(maxDelta.toFixed(2)),
                    dropped_over_25ms: droppedOver25ms,
                    long_tasks_count: longTasks.length,
                    max_long_task_ms: Number(maxLongTask.toFixed(2))
                  }});
                }} else {{
                  requestAnimationFrame(step);
                }}
              }}
              requestAnimationFrame(step);
            }})
            """
        )

        context.close()
        browser.close()

    output = {
        "route": route,
        "throttle": args.throttle,
        "duration_s": args.duration,
        **metrics,
    }
    print(json.dumps(output, indent=2, ensure_ascii=False))

    ok = metrics["avg_fps"] >= 55 and metrics["max_long_task_ms"] <= 50
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
