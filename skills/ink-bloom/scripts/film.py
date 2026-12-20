# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright>=1.49", "pillow>=10", "imageio>=2.34", "imageio-ffmpeg>=0.5"]
# ///
"""Record a built folder as a film, frame by frame, so it is smooth on any computer.

    uv run film.py out/ -o film.webp                       a README animation
    uv run film.py out/ -o film.mp4 --size 1080x1920 --scale 1 --fps 30      a vertical video
    uv run film.py out/ -o film.gif --width 640

Records with Playwright's Chromium, else with the Chrome or Edge that is installed, or with CHROMIUM_PATH.
"""

import argparse, functools, http.server, io, os, sys, threading
from pathlib import Path

HAND = """({f, fps}) => {           // the hand: three strokes over the photo, a pause to look, three more for the next style
  const s = f / fps, set = (a, b, g) => s >= a && s < b ? g((s - a) / (b - a)) : null, e = (k) => k * k * (3 - 2 * k);
  const S = [
    [0.5, 1.9, (k) => [0.08 + 0.82 * e(k), 0.30 + 0.10 * Math.sin(k * 6.5)]],
    [2.3, 3.6, (k) => [0.92 - 0.80 * e(k), 0.60 + 0.08 * Math.sin(k * 6 + 1)]],
    [4.0, 5.1, (k) => [0.14 + 0.74 * e(k), 0.86 - 0.04 * k]],
  ];
  let q = null; for (const base of window.__starts) for (const [a, b, g] of S) q = q || set(base + a, base + b, g);
  if (q) { const i = window.ink; if (!window.__down) { window.__down = 1; i.lift(); } i.dab(q[0], q[1], 1000 / fps, 1); } else if (window.__down) { window.__down = 0; ink.lift(); }
  for (let k = 0; k < 60 / fps; k++) ink.tick(1 / 60);
}"""


def size(text):
    try:
        w, h = (int(x) for x in text.lower().split("x"))
        assert min(w, h) >= 100
        return w, h
    except (ValueError, AssertionError):
        raise argparse.ArgumentTypeError(f"'{text}' is not a size like 1200x750")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("folder")
    ap.add_argument("-o", "--out", default="film.webp", help=".webp, .gif or .mp4")
    ap.add_argument("--size", type=size, default=(1200, 750), metavar="WxH")
    ap.add_argument("--scale", type=float, default=1.5, help="pixel density while recording")
    ap.add_argument("--width", type=int, help="width of the finished file; default: the size")
    ap.add_argument("--fps", type=int, default=15, choices=[10, 12, 15, 20, 30, 60])
    ap.add_argument("--quality", type=int, default=72)
    ap.add_argument("--styles", type=lambda t: max(1, int(t)), default=2, help="how many paintings to show")
    ap.add_argument("--hold", type=float, default=3.2, help="seconds to look at each finished painting")
    ap.add_argument("--buttons", action="store_true", help="keep the buttons in the picture")
    a = ap.parse_args()
    if not (Path(a.folder) / "scene.json").is_file():
        sys.exit(f"[film] {a.folder} is not a folder made by build.py (no scene.json in it)")
    if not (Path(a.folder) / "index.html").is_file():
        sys.exit(
            f"[film] {a.folder} has no page to record (built with --no-page). Build it once more without that: the paintings are kept"
        )
    out = Path(a.out)
    if out.suffix not in (".webp", ".gif", ".mp4"):
        sys.exit(f"[film] {out.name}: the film can be .webp, .gif or .mp4")
    try:
        out.parent.mkdir(parents=True, exist_ok=True)
    except OSError as e:
        sys.exit(f"[film] cannot write to {out.parent}: {e.strerror}")
    from PIL import Image
    from playwright.sync_api import Error, sync_playwright

    h = functools.partial(
        type("Q", (http.server.SimpleHTTPRequestHandler,), {"log_message": lambda *x: None}),
        directory=str(Path(a.folder).resolve()),
    )
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), h)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    W, H = a.size
    frames = []
    paint = 7.4
    each = paint + a.hold
    with sync_playwright() as p:
        args = ["--mute-audio", "--ignore-gpu-blocklist", "--enable-gpu"] + (
            ["--use-angle=metal"] if sys.platform == "darwin" else []
        )
        own = os.environ.get("CHROMIUM_PATH")
        b = None
        for how in (
            [dict(executable_path=own)] if own else [{}, dict(channel="chrome"), dict(channel="msedge")]
        ):  # its own Chromium, else the browser that is already here
            try:
                b = p.chromium.launch(args=args, **how)
                break
            except Error:
                pass
        if not b:
            sys.exit("[film] no browser to record with. Once:  uv run --with playwright playwright install chromium")
        pg = b.new_page(viewport={"width": W, "height": H}, device_scale_factor=a.scale)
        pg.goto(f"http://127.0.0.1:{srv.server_address[1]}/index.html?manual=1&demo=0")
        try:
            pg.wait_for_function(
                "window.ink && ink.state.webgl && document.querySelectorAll('#bar button').length > 2", timeout=20000
            )
        except Error:
            sys.exit(
                "[film] the page did not start: either index.html is no longer the one build.py made (build into another folder and"
                " record that), or this browser has no WebGL2"
            )
        n = min(a.styles, pg.evaluate("ink.styles.length"))
        pg.evaluate("([n, d]) => { window.__starts = Array.from({ length: n }, (_, i) => i * d) }", [n, each])
        if not a.buttons:
            pg.add_style_tag(content=".bar{display:none!important}")
        total = round((n * each) * a.fps)

        def shot():
            im = Image.open(io.BytesIO(pg.screenshot())).convert("RGB")
            w = a.width or W
            return im.resize((w - w % 2, round(w * im.height / im.width) // 2 * 2), Image.LANCZOS)

        for f in range(total):
            pg.evaluate(HAND, {"f": f, "fps": a.fps})
            frames.append(shot())
            if f % 30 == 0:
                print(f"[film] {f}/{total}", file=sys.stderr, flush=True)
        # the ink runs once more and brings the photo back: the film ends where it began
        pg.evaluate("() => { ink.lift(); ink.show('photo') }")
        after = 0
        for _ in range(round(9 * a.fps)):
            pg.evaluate("(n) => { for (let k = 0; k < n; k++) ink.tick(1 / 60) }", round(60 / a.fps))
            frames.append(shot())
            after += pg.evaluate("ink.state.done && ink.state.to === 'photo'")
            if after > a.fps * 0.5:
                break
        b.close()
    k = max(2, round(a.fps * 0.25))
    frames += [Image.blend(frames[-1], frames[0], (i + 1) / (k + 1)) for i in range(k)]
    if out.suffix == ".mp4":
        import imageio.v2 as iio, numpy as np

        with iio.get_writer(
            out,
            fps=a.fps,
            codec="libx264",
            quality=None,
            macro_block_size=2,
            output_params=["-crf", "17", "-movflags", "+faststart"],
        ) as w:
            for im in frames:
                w.append_data(np.asarray(im))
    elif out.suffix == ".gif":
        g = [im.quantize(160, dither=Image.Dither.FLOYDSTEINBERG) for im in frames[::2]]
        g[0].save(out, save_all=True, append_images=g[1:], duration=round(2000 / a.fps), loop=0, optimize=True)
    else:
        frames[0].save(
            out, save_all=True, append_images=frames[1:], duration=round(1000 / a.fps), loop=0, quality=a.quality, method=4
        )
    print(f"[film] {out}  {len(frames)} frames  {out.stat().st_size / 1e6:.1f} MB", file=sys.stderr)


if __name__ == "__main__":
    main()
