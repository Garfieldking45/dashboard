"""Run the Lip Reader evaluation page headlessly and save its JSON report (needs internet for the face
tracker and ONNX Runtime from their CDNs, Python Playwright, and Chrome or Chromium).
  python run_eval.py --model <dir with lrs3-vsr-encoder.onnx and lrs3-vsr-decoder.onnx> [--clips <files...>] --report out.json
Without --clips it uses the bundled GRID clips. With --clips, pass videos and their .json transcript files."""
import argparse, asyncio, functools, http.server, json, os, threading
from playwright.async_api import async_playwright

ap = argparse.ArgumentParser()
ap.add_argument("--model", required=True); ap.add_argument("--clips", nargs="*"); ap.add_argument("--train")
ap.add_argument("--report", default="lipreader-eval.json"); ap.add_argument("--chrome", default=None, help="path to a Chrome/Chromium executable")
ap.add_argument("--port", type=int, default=8765)
a = ap.parse_args()
root = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))       # tracklab/

class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args): pass
srv = http.server.ThreadingHTTPServer(("127.0.0.1", a.port), functools.partial(Quiet, directory=root))
threading.Thread(target=srv.serve_forever, daemon=True).start()

async def main():
    async with async_playwright() as p:
        browser = await p.chromium.launch(executable_path=a.chrome) if a.chrome else await p.chromium.launch()
        page = await (await browser.new_context(accept_downloads=True)).new_page()
        page.on("pageerror", lambda e: print("page error:", e))
        await page.goto(f"http://127.0.0.1:{a.port}/eval/index.html")
        await page.wait_for_selector("#pickModel, #model .callout.good", state="attached", timeout=60000)
        if await page.query_selector("#pickModel"):
            await page.set_input_files("#pickModel", [os.path.join(a.model, f) for f in ("lrs3-vsr-encoder.onnx", "lrs3-vsr-decoder.onnx")])
        await page.wait_for_selector("#model .callout", timeout=300000)      # good = loaded, bad = error
        if await page.query_selector("#model .callout.bad"): raise SystemExit("Model didn't load: " + await page.inner_text("#model .callout.bad"))
        print(await page.inner_text("#model"))
        if a.train: await page.set_input_files("#pickTrain", a.train)
        if a.clips: await page.set_input_files("#pickClips", a.clips)
        else: await page.click("#useGrid")
        await page.wait_for_function("!document.querySelector('#run').disabled", timeout=30000)
        print(await page.inner_text("#clipInfo"))
        await page.click("#run")
        await page.wait_for_function("!document.querySelector('#results').hidden || /Stopped/.test(document.querySelector('#progText').textContent)", timeout=6 * 3600 * 1000)
        if await page.is_hidden("#results"): raise SystemExit(await page.inner_text("#progText"))
        async with page.expect_download() as d: await page.click("#dl")
        report = json.load(open(await (await d.value).path()))
        json.dump(report, open(a.report, "w"), indent=1)
        s = report["summary"]
        print(f"Lip Reader 2.0  WER {s['vsr']['wer']['rate']*100:.1f}%  CER {s['vsr']['cer']['rate']*100:.1f}%  over {s['vsr']['wer']['n']} words, {s['clips']} clips")
        print(f"Classic ({s['classic']['mode']})  WER {s['classic']['wer']['rate']*100:.1f}%  CER {s['classic']['cer']['rate']*100:.1f}%")
        print(f"read time median {s['readMsMedian']:.0f} ms, real-time factor {s['realTimeFactor']:.2f}, pipeline {s['processingFps']:.1f} frames/s; report: {a.report}")
        await browser.close()
asyncio.run(main())
