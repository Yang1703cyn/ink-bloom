# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy", "opencv-python-headless", "pillow", "pillow-heif"]
# ///
"""One photo in, a folder out: the photo, its Chinese paintings, a seal, and a page where a hand passed over
the photo makes ink bleed into it.

    uv run build.py photo.jpg -o out/ --scene "a steeple and wooden houses by a misty lake" --styles ink,qinglu

The paintings come from one of three places (--engine):
  klein   FLUX.2 klein 4B on this machine (Apple silicon, or Linux with an NVIDIA card). See repaint.py.
  brush   no large model, any computer: layered washes and lines drawn from the photo itself. Ten seconds. See brush.py.
  auto    klein where it can run, else brush.
Or bring your own, painted by any tool or hand:  --painting ink=my-painting.png
"""

import argparse
import hashlib
import io
import json
import math
import os
import platform
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

import cv2
import numpy as np
from brush import OVER_INK, noise, paint, smooth
from PIL import Image, ImageCms, ImageDraw, ImageFont, ImageOps
from PIL.PngImagePlugin import PngInfo

try:
    import pillow_heif

    pillow_heif.register_heif_opener()  # photos straight from an iPhone
except ImportError:
    pass

HERE = Path(__file__).resolve().parent
NAMES = {
    "ink": ("水墨", "Ink wash"),
    "qinglu": ("青绿", "Blue and green"),
    "qianjiang": ("浅绛", "Ink and light colour"),
    "mogu": ("没骨", "Boneless colour"),
    "gongbi": ("工笔", "Fine line"),
}
PAPER = "#f3ecdd"
TIERS = {"sm": 1280, "lg": 2048}


def log(*a):
    print("[ink-bloom]", *a, file=sys.stderr, flush=True)


def to_srgb(im):
    """Phone photos are often Display P3: the same numbers mean stronger colours there. And 16 bits of grey become 8."""
    if im.mode.startswith("I") or im.mode == "F":
        a = np.asarray(im).astype(np.float32)
        return Image.fromarray((a * 255 / max(65535 if a.max() > 255 else 255, a.max())).astype(np.uint8))
    icc = im.info.get("icc_profile")
    if icc and im.mode in ("RGB", "RGBA", "L", "CMYK"):
        try:
            have = ImageCms.ImageCmsProfile(io.BytesIO(icc))
            return ImageCms.profileToProfile(
                im, have, ImageCms.createProfile("sRGB"), outputMode="RGBA" if im.mode == "RGBA" else "RGB"
            )
        except ImageCms.PyCMSError:
            pass  # a broken profile: take the numbers as they are
    return im


def read(path, long_side=None):
    try:
        im = to_srgb(ImageOps.exif_transpose(Image.open(path)))
        if im.mode in ("RGBA", "LA", "PA") or "transparency" in im.info:  # see-through parts are paper, not black
            im = im.convert("RGBA")
            im = Image.alpha_composite(Image.new("RGBA", im.size, "white"), im)
        im = im.convert("RGB")
    except Exception as e:
        sys.exit(f"[ink-bloom] cannot read {path}: {e}")
    if long_side and max(im.size) > long_side:
        k = long_side / max(im.size)
        im = im.resize((round(im.width * k), round(im.height * k)), Image.LANCZOS)
    return np.asarray(im).copy()


# ---------------------------------------------------------------- lining the painting up with the photo


def edges(a):
    g = cv2.cvtColor(a, cv2.COLOR_RGB2GRAY)
    g = cv2.GaussianBlur(cv2.createCLAHE(3.0, (8, 8)).apply(g), (0, 0), 2.0)
    m = cv2.magnitude(cv2.Sobel(g, cv2.CV_32F, 1, 0), cv2.Sobel(g, cv2.CV_32F, 0, 1))
    return np.clip(m / (np.percentile(m, 99) + 1e-6), 0, 1).astype(np.float32)


def corr(a, b):
    a, b = a - a.mean(), b - b.mean()
    return float((a * b).sum() / np.sqrt((a * a).sum() * (b * b).sum() + 1e-9))


def register(photo, art):
    """Warp `art` onto `photo`: one affine move, then a smooth local one, each kept only if it helps."""
    H, W = photo.shape[:2]
    art = cv2.resize(art, (W, H), interpolation=cv2.INTER_CUBIC)
    k = 900 / max(W, H)
    w, h = round(W * k), round(H * k)
    P = edges(cv2.resize(photo, (w, h), interpolation=cv2.INTER_AREA))
    A = edges(cv2.resize(art, (w, h), interpolation=cv2.INTER_AREA))
    s0 = best = corr(cv2.GaussianBlur(P, (0, 0), 2), cv2.GaussianBlur(A, (0, 0), 2))
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    mx, my, A1 = xx, yy, A
    crit = (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 200, 1e-6)
    try:
        M = np.eye(2, 3, dtype=np.float32)
        for blur in (9, 4):
            _, M = cv2.findTransformECC(
                cv2.GaussianBlur(P, (0, 0), blur), cv2.GaussianBlur(A, (0, 0), blur), M, cv2.MOTION_AFFINE, crit, None, 5
            )
        sane = (
            abs(M[0, 0] - 1) < 0.08
            and abs(M[1, 1] - 1) < 0.08
            and abs(M[0, 1]) < 0.06
            and abs(M[1, 0]) < 0.06
            and abs(M[0, 2]) < w * 0.07
            and abs(M[1, 2]) < h * 0.07
        )
        x1, y1 = M[0, 0] * xx + M[0, 1] * yy + M[0, 2], M[1, 0] * xx + M[1, 1] * yy + M[1, 2]
        a = cv2.remap(A, x1, y1, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)
        s = corr(cv2.GaussianBlur(P, (0, 0), 2), cv2.GaussianBlur(a, (0, 0), 2))
        if sane and s > best:
            best, mx, my, A1 = s, x1, y1, a
    except cv2.error:
        pass
    u8 = lambda x: (np.clip(cv2.GaussianBlur(x, (0, 0), 2.5), 0, 1) * 255).astype(np.uint8)
    f = cv2.calcOpticalFlowFarneback(u8(P), u8(A1), None, 0.5, 4, 45, 5, 7, 1.5, 0)
    trust = cv2.GaussianBlur(np.minimum(P, A1), (0, 0), 14)[..., None] + 1e-3  # only where both have something to match
    f = cv2.GaussianBlur(f * trust, (0, 0), 16) / cv2.GaussianBlur(trust, (0, 0), 16).reshape(h, w, 1)
    n = np.linalg.norm(f, axis=2, keepdims=True)
    f *= np.minimum(1, w * 0.016 / (n + 1e-6))
    a = cv2.remap(A1, xx + f[..., 0], yy + f[..., 1], cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)
    s = corr(cv2.GaussianBlur(P, (0, 0), 2), cv2.GaussianBlur(a, (0, 0), 2))
    if s > best:
        best = s
        mx, my = (
            cv2.remap(m, xx + f[..., 0], yy + f[..., 1], cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE) for m in (mx, my)
        )
    up = lambda m: cv2.resize(m, (W, H), interpolation=cv2.INTER_CUBIC) / k
    X, Y = up(mx), up(my)
    # a painting that ends a little before the photo is stretched to its edge, over a wide strip, so nothing is cut off
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    strip = 0.22
    calm = lambda v: (
        cv2.GaussianBlur(np.maximum(v, 0).astype(np.float32).reshape(1, -1), (0, 0), max(W, H) * 0.03).ravel()
        + np.maximum(v, 0).max() * 0.15 * (v.max() > 0)
    )
    ease = lambda t: smooth(1, 0, np.clip(t / strip, 0, 1))
    X = X + calm(-X[:, 0])[:, None] * ease(xx / W) - calm(X[:, -1] - (W - 1))[:, None] * ease(1 - xx / W)
    Y = Y + calm(-Y[0])[None] * ease(yy / H) - calm(Y[-1] - (H - 1))[None] * ease(1 - yy / H)
    out = cv2.remap(art, X, Y, cv2.INTER_CUBIC, borderMode=cv2.BORDER_REFLECT).astype(np.float32)
    # a hair beyond the painted sheet it is mirrored; further out there is paper
    inside = np.clip(np.minimum(np.minimum(X, W - 1 - X), np.minimum(Y, H - 1 - Y)) / (max(W, H) * 0.012) + 0.5, 0, 1)[..., None]
    if inside.min() < 1:
        paper = np.percentile(art.reshape(-1, 3)[::97], 95, axis=0)
        inside = np.where((X < 0) | (Y < 0) | (X > W - 1) | (Y > H - 1), inside[..., 0], 1)[..., None]
        inside = cv2.GaussianBlur(inside.astype(np.float32), (0, 0), 3)[..., None]
        out = out * inside + paper * (1 - inside)
    return np.clip(out, 0, 255).astype(np.uint8), s0, best


# ---------------------------------------------------------------- taking the painting off its paper


def lift_off(art):
    """The page has its own paper, so the painting must lose the one it came on. Finds the ground colour, evens
    out how it was lit, and returns (painting on an even ground, ground colour). The player divides the two."""
    a = art.astype(np.float32) / 255
    small = cv2.resize(a, (256, max(8, round(256 * a.shape[0] / a.shape[1]))), interpolation=cv2.INTER_AREA)
    s = small.reshape(-1, 3)
    l = s @ np.array([0.30, 0.59, 0.11], np.float32)
    # the ground is the most common bright colour, not the brightest (that may be white paint)
    bright = s[l >= max(0.55, np.percentile(l, 55))]
    if len(bright) < 50:
        bright = s[l >= np.percentile(l, 90)]
    q = np.round(bright * 40).astype(int)
    key, cnt = np.unique(q, axis=0, return_counts=True)
    near = np.linalg.norm(bright - key[cnt.argmax()] / 40, axis=1) < 0.07
    ground = np.median(bright[near], axis=0)
    # slow drift of the ground (a scan darker on one side): measure it only where there is bare ground
    d = np.linalg.norm(small - ground, axis=2)
    bare = (d < 0.075).astype(np.float32)[..., None]
    k = 22
    num = cv2.GaussianBlur(small * bare, (0, 0), k)
    den = cv2.GaussianBlur(bare, (0, 0), k).reshape(*bare.shape[:2], 1)
    field = (num + ground * 0.04) / (den + 0.04)
    field = cv2.resize(field.astype(np.float32), (a.shape[1], a.shape[0]), interpolation=cv2.INTER_CUBIC)
    t = a / field
    # last few percent around "bare paper": make it truly bare, so no grey film is left on the page
    lum = (t @ np.array([0.30, 0.59, 0.11], np.float32))[..., None]
    chroma = (t.max(2) - t.min(2))[..., None]
    soft = cv2.GaussianBlur(lum[..., 0], (0, 0), 3)[..., None]  # judged on a blurred copy, so a pale wash keeps its edge
    bare = np.clip((soft - 0.945) / 0.05, 0, 1) ** 1.5 * np.clip(1 - (chroma - 0.03) / 0.06, 0, 1)
    t = t * (1 - bare) + bare
    t = np.minimum(t, 1 + 0.5 * np.clip(t - 1.05, 0, 0.1))  # no pale halo round a dark shape
    ground = np.clip(ground, 0.5, 0.95)
    return (np.clip(t * ground, 0, 1) * 255 + 0.5).astype(np.uint8), "#%02x%02x%02x" % tuple(int(round(c * 255)) for c in ground)


# ---------------------------------------------------------------- the seal

FONTS = [
    "/System/Library/AssetsV2/com_apple_MobileAsset_Font*/*/AssetData/WeibeiSC-Bold.otf",
    "/System/Library/AssetsV2/com_apple_MobileAsset_Font*/*/AssetData/Libian.ttc",
    "/System/Library/AssetsV2/com_apple_MobileAsset_Font*/*/AssetData/Kaiti.ttc",
    "/System/Library/Fonts/Supplemental/Songti.ttc",
    "/System/Library/Fonts/STHeiti Medium.ttc",
    "C:/Windows/Fonts/simli.ttf",
    "C:/Windows/Fonts/STLITI.TTF",
    "C:/Windows/Fonts/simkai.ttf",
    "C:/Windows/Fonts/msyhbd.ttc",
    "/usr/share/fonts/**/NotoSerifCJK-Bold.ttc",
    "/usr/share/fonts/**/NotoSansCJK-Bold.ttc",
    "/usr/share/fonts/**/wqy*.ttc",
]


def missing(path, text):
    """The characters of `text` that this font can only draw as an empty box."""
    font = ImageFont.truetype(path, 60)
    look = lambda c: (font.getbbox(c), bytes(font.getmask(c)))
    box = [look(c) for c in ("\U0010fffe", "\uffff")]
    return [c for c in text if look(c) in box or not font.getmask(c).getbbox()]


def seal_font(text):
    import glob

    found = [p for f in FONTS for p in sorted(glob.glob(f, recursive=True))]
    for p in found:
        if not missing(p, text):
            return p
    if found:
        sys.exit(
            f"[ink-bloom] no font here has every character of '{text}'; choose others, or pass --seal-font a.ttf that has them"
        )


def make_seal(text, font=None, seed=3):
    """White characters cut into red, read top to bottom, right to left, with the chips and thin spots of a real stone."""
    path = font or seal_font(text)
    if not path:
        log("no Chinese font on this machine: the seal is a small picture instead (pass --seal-font a.ttf for characters)")
        text = " "
    n = len(text)
    cols = 1 if n <= 2 else 2
    rows = -(-n // cols)
    c = 200
    w, h = cols * c + 64, rows * c + 64
    m = Image.new("L", (w, h), 0)
    d = ImageDraw.Draw(m)
    d.rounded_rectangle((8, 8, w - 9, h - 9), 22, fill=255)
    d.rounded_rectangle((20, 20, w - 21, h - 21), 14, outline=0, width=5)
    if not path:  # a pictorial seal, as old as the written ones: the moon, a mountain, water
        d.ellipse((150, 52, 190, 92), fill=0)
        d.polygon([(44, 168), (84, 96), (104, 126), (134, 74), (180, 136), (192, 124), (220, 168)], fill=0)
        for y in (186, 208):
            d.line([(44 + 4 * x, y + 6 * math.sin(x / 3.5 + y)) for x in range(45)], fill=0, width=8, joint="curve")
    for i, ch in enumerate(text if path else ""):
        col, row = cols - 1 - i // rows, i % rows
        hh = c if n != 3 or i < 2 else 2 * c
        g = Image.new("L", (300, 300), 0)
        ImageDraw.Draw(g).text(
            (150, 150), ch, font=ImageFont.truetype(path, 230), fill=255, anchor="mm", stroke_width=3, stroke_fill=255
        )
        g = g.crop(g.getbbox() or (0, 0, 1, 1)).resize((c - 34, hh - 30), Image.LANCZOS)
        m.paste(0, (32 + col * c + 17, 32 + row * c + 15), g)
    a = np.asarray(m).astype(np.float32) / 255
    rng = np.random.default_rng(seed)
    nz, nf = noise(h, w, 46, rng), noise(h, w, 7, rng, 3)
    a = np.clip((cv2.GaussianBlur(a, (0, 0), 2.4) + (nf - 0.5) * 0.42 - 0.5) * 5 + 0.5, 0, 1)
    a *= np.clip((nz - 0.26) * 9, 0, 1) * (0.80 + 0.20 * nf / nf.max())
    rgb = np.array([186, 38, 28], np.float32) * (1 - 0.10 * (nz[..., None] - 0.5))
    return Image.fromarray(np.dstack([np.clip(rgb, 0, 255), a * 245]).astype(np.uint8), "RGBA"), w / h


def seal_spot(paintings, aspect, ratio):
    """A quiet corner for it: bare paper in every style, near an edge, on the lighter side of the picture."""
    size = 0.050 if aspect >= 1 else 0.075
    d = None
    for art, ground in paintings:
        g = np.array([int(ground[i : i + 2], 16) for i in (1, 3, 5)], np.float32)
        x = 1 - (cv2.resize(art, (200, round(200 / aspect)), interpolation=cv2.INTER_AREA).astype(np.float32) / g).mean(2)
        x = np.abs(x) + cv2.GaussianBlur(np.abs(cv2.Laplacian(x.astype(np.float32), cv2.CV_32F)), (0, 0), 2)
        d = x if d is None else np.maximum(d, x)
    d = cv2.boxFilter(d.astype(np.float32), -1, (int(200 * size * 1.9), int(200 * size / ratio * 1.9)))
    H = d.shape[0]
    best = None
    spots = []
    for y in np.linspace(0.12, 0.88, 27):
        for x in np.linspace(0.085, 0.915, 31):
            s = (
                d[int(y * (H - 1)), int(x * 199)]
                + 0.10 * min(abs(y - 0.80), abs(y - 0.20) + 0.12)
                + 0.22 * max(0, min(x, 1 - x) - 0.14)
            )  # near a side, unless only the middle is bare
            if best is None or s < best[0]:
                best = (float(s), x, float(y))
    # quiet places in every column, for a page that shows only a part of the picture (fit: cover)
    for x in np.linspace(0.12, 0.88, 11):
        s, y = min((float(d[int(y * (H - 1)), int(x * 199)]), float(y)) for y in np.linspace(0.14, 0.86, 25))
        spots.append((s, round(float(x), 3), round(y, 3)))
    return dict(x=round(float(best[1]), 3), y=round(best[2], 3), size=size, spots=[list(p[1:]) for p in sorted(spots)])


# ---------------------------------------------------------------- everything


def can_run_klein():
    if shutil.which("uv") is None and not os.environ.get("INK_BLOOM_PYTHON"):
        return False, "needs uv (https://docs.astral.sh/uv/)"
    if sys.platform == "darwin" and platform.machine() == "arm64":
        gb = int(subprocess.check_output(["sysctl", "-n", "hw.memsize"])) / 2**30
        return (True, "") if gb >= 15 else (False, f"needs 16 GB of memory, this Mac has {gb:.0f}")
    if sys.platform.startswith("linux") and shutil.which("nvidia-smi"):
        return True, ""
    return False, "needs Apple silicon, or Linux with an NVIDIA card"


def repaint(photo, work, styles, a):
    """Paint what is not painted yet. A painting is kept as long as the photo and the settings it came from are the same."""
    key = hashlib.sha256(photo.tobytes() + repr((a.scene, a.seed, a.softness, a.closeup)).encode()).hexdigest()[:16]
    book = work / "painted.json"
    keys = json.loads(book.read_text()) if book.exists() else {}
    todo = [s for s in styles if a.fresh or keys.get(s) != key or not (work / f"{s}.png").exists()]
    if not todo:
        log("same photo, same settings: using the paintings already in", work)
        return
    src = work / "photo.png"
    Image.fromarray(photo).save(src)
    cmd = (
        ([os.environ["INK_BLOOM_PYTHON"]] if os.environ.get("INK_BLOOM_PYTHON") else ["uv", "run"])
        + [
            str(HERE / "repaint.py"),
            str(src),
            "-o",
            str(work),
            "--scene",
            a.scene,
            "--styles",
            ",".join(todo),
            "--seed",
            str(a.seed),
            "--softness",
            str(a.softness),
        ]
        + (["--closeup"] if a.closeup else [])
    )
    log(f"painting {', '.join(todo)} (about 1.5 minutes a picture on an Apple M5; the first run also downloads 4.6 GB)")
    t0 = time.time()
    failed = subprocess.run(cmd).returncode
    made = [s for s in todo if (work / f"{s}.png").exists() and (work / f"{s}.png").stat().st_mtime >= t0 - 1]
    book.write_text(json.dumps({**keys, **{s: key for s in made}}))  # what is finished need not be painted again
    if failed:
        sys.exit(
            "[ink-bloom] the repaint failed, see above. `--engine brush` works without the model, `--painting ink=file.png` takes a painting from elsewhere."
        )


def point(text):
    try:
        u, v = (float(x) for x in text.split(","))
    except ValueError:
        raise argparse.ArgumentTypeError(f"'{text}' is not two numbers like 0.5,0.4")
    if not (0 <= u <= 1 and 0 <= v <= 1):
        raise argparse.ArgumentTypeError(f"'{text}': both numbers go from 0 to 1, from the top left")
    return u, v


def styles_list(text):
    names = [s.strip() for s in text.split(",") if s.strip()]
    if not names:
        raise argparse.ArgumentTypeError(f"name at least one of {', '.join(NAMES)}")
    return list(dict.fromkeys(names))


def whole(text):
    if not text.isdigit() or int(text) >= 2**31:
        raise argparse.ArgumentTypeError(f"'{text}' is not a whole number from 0 up")
    return int(text)


def mine(out):
    """What an earlier run left in this folder, by name. Anything else in there belongs to someone else."""
    try:
        old = json.loads((out / "scene.json").read_text(encoding="utf-8"))
        files = [old["photo"]] + [p["file"] for p in old["paintings"]]
        tiers = old["tiers"]
    except (OSError, ValueError, KeyError, TypeError):
        return None
    return (
        {f"{t}-{f}" for t in tiers for f in files}
        | ({old["seal"]["file"]} if old.get("seal") else set())
        | {"scene.json", "ink-bloom.js", "ink-bloom.d.ts", "check.jpg"}
    )


def seal_text(text):
    text = text.strip()
    if text != "none" and len(text) > 4:
        raise argparse.ArgumentTypeError(f"'{text}' has {len(text)} characters, a seal holds 1 to 4")
    return text


def font_file(text):
    try:
        ImageFont.truetype(text, 20)
    except OSError:
        raise argparse.ArgumentTypeError(f"cannot read the font {text}")
    return text


def softness(text):
    try:
        v = float(text)
        assert 2 <= v <= 14
        return v
    except (ValueError, AssertionError):
        raise argparse.ArgumentTypeError(f"'{text}' is not a number from 2 to 14")


class Parser(argparse.ArgumentParser):
    def error(self, message):  # one line, not a screen of options
        sys.exit(f"[ink-bloom] {message}   (all options: --help)")


def main():
    ap = Parser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("photo")
    ap.add_argument("-o", "--out", help="default: <photo>-ink/")
    ap.add_argument("--scene", default="", help="one plain English sentence: what is in the photo, and where. It matters a lot.")
    ap.add_argument(
        "--styles", type=styles_list, help="in the order they appear: ink, qinglu, qianjiang, mogu, gongbi (default: ink,qinglu)"
    )
    ap.add_argument("--engine", choices=["auto", "klein", "brush"], default="auto")
    ap.add_argument(
        "--painting", action="append", default=[], metavar="STYLE=FILE", help="use this picture for a style (repeatable)"
    )
    ap.add_argument("--seed", type=whole, default=7, help="another number, another painting")
    ap.add_argument("--softness", type=softness, default=6, help="2 to 14: 3 = closer to the photo, 9 = freer")
    ap.add_argument("--closeup", action="store_true", help="one subject fills the frame: a face, a flower, an animal")
    ap.add_argument("--fresh", action="store_true", help="paint again even if <out>/work has the pictures")
    ap.add_argument("--no-align", action="store_true", help="leave the paintings where they are")
    ap.add_argument("--seal", type=seal_text, default="墨韵", help="1 to 4 characters, or 'none'")
    ap.add_argument("--seal-font", type=font_file, help="a font file that has those characters")
    ap.add_argument("--seal-at", type=point, metavar="U,V", help="where, 0..1 from the top left; default: found by itself")
    ap.add_argument("--focus", type=point, metavar="U,V", default=(0.5, 0.5), help="the subject, 0..1 from the top left")
    ap.add_argument("--title", default="", help="title over the picture, and the page's <title>")
    ap.add_argument("--alt", default="", help="what a screen reader says; default: the scene")
    ap.add_argument("--no-page", action="store_true", help="only the pictures and scene.json")
    a = ap.parse_args()

    src = Path(a.photo)
    if not src.is_file():
        sys.exit(f"[ink-bloom] no such photo: {src}")
    out = Path(a.out or src.with_name(src.stem + "-ink"))
    work = out / "work"
    photo = read(src, 2048)
    H, W = photo.shape[:2]
    if min(H, W) < 64:
        sys.exit(f"[ink-bloom] the photo is {W} x {H}, too small to paint from")
    if a.seal and a.seal != "none":  # find out now, not after three minutes of painting
        if a.seal_font and missing(a.seal_font, a.seal):
            sys.exit(
                f"[ink-bloom] {a.seal_font} has no {' '.join(missing(a.seal_font, a.seal))}; choose another font or other characters"
            )
        a.seal_font = a.seal_font or seal_font(a.seal)
    if max(H, W) < 900:
        log(f"the photo is only {W} x {H}; it will look soft on a large screen")

    if cv2.cvtColor(photo, cv2.COLOR_RGB2GRAY).std() < 6:
        log("warning: the photo is almost one flat tone; there is next to nothing in it to paint")
    if max(H, W) / min(H, W) > 4:
        log(f"warning: {W} x {H} is a very long strip; it will lie small on the page. A crop nearer 3:2 looks better")

    given, done = {}, {}
    for p in a.painting:
        if "=" not in p:
            sys.exit("[ink-bloom] --painting takes STYLE=FILE, e.g. --painting ink=painting.png")
        k, f = (x.strip() for x in p.split("=", 1))
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,30}", k) or k == "photo":
            sys.exit(
                f"[ink-bloom] '{k}' cannot be the name of a style: use small letters, digits and dashes, e.g. ink or my-style"
            )
        if not Path(f).is_file():
            sys.exit(f"[ink-bloom] no such painting: {f}")
        given[k] = read(f)
        with Image.open(f) as im:
            done[k] = im.info.get("ink-bloom")  # made by this script and kept in work/finished: used as it is
        # a broken file is found now, not after the model has painted
    styles = a.styles or list(given) or ["ink", "qinglu"]
    if extra := [k for k in given if k not in styles]:
        log(f"--styles does not name {', '.join(extra)}; added at the end, because you gave a painting for it")
        styles += extra
    for s in styles:
        if s not in NAMES and s not in given:
            sys.exit(f"[ink-bloom] unknown style '{s}'; choose from {', '.join(NAMES)}")
    ours = mine(out)
    page = out / "index.html"
    stamp = work / "page.sha"
    write = {"scene.json", "seal.png", "check.jpg", "ink-bloom.js", "ink-bloom.d.ts", "index.html"}
    write |= {f"{t}-{n}.webp" for t in TIERS for n in ["photo", *styles]}
    if a.no_page:
        write -= {"index.html", "ink-bloom.js", "ink-bloom.d.ts"}
    # index.html of an earlier run may be edited by hand: that one is looked after further down
    begun = work / "begun.json"  # there only while the pictures are being written, or after a run that was cut short
    try:
        write -= set(json.loads(begun.read_text(encoding="utf-8"))) - {"index.html"}
    except (OSError, ValueError, TypeError):
        pass
    taken = sorted(n for n in write - (ours | {"index.html"} if ours else set()) if (out / n).exists())
    if taken:
        sys.exit(
            f"[ink-bloom] {out} already has {', '.join(taken)}, not made by this script. Nothing was changed; choose another folder with -o"
        )
    try:
        work.mkdir(parents=True, exist_ok=True)
    except OSError as e:
        sys.exit(f"[ink-bloom] cannot write to {out}: {e.strerror}")
    need = [s for s in styles if s not in given]
    ok, why = can_run_klein()
    engine = a.engine if a.engine != "auto" else ("klein" if ok else "brush")
    if need and engine == "klein":
        if a.engine == "klein" and not ok:
            sys.exit(f"[ink-bloom] klein {why}")
        if not a.scene and any(s not in OVER_INK or "ink" not in given for s in need):
            log('tip: --scene "..." was not given. One sentence about the photo makes the paintings much better.')
            a.scene = "the scene in the photo"
        # ink and light colour is the ink painting with two washes over it: the model paints only the ink
        todo = list(dict.fromkeys("ink" if s in OVER_INK else s for s in need if s not in OVER_INK or "ink" not in given))
        if todo:
            repaint(photo, work, todo, a)

    elif need:
        log("painting with --engine brush" + (f" ({why})" if not ok and a.engine == "auto" else ""))

    arts, report, plain = [], [], None
    for s in styles:
        tinted = s in OVER_INK and s not in given and (engine == "klein" or "ink" in given)
        src = "ink" if tinted else s
        if engine == "brush" and src not in given:
            log(f"{s}: painting")
        if src in given:
            raw = given[src]
        elif engine == "klein":
            raw = read(work / f"{src}.png")
        elif s == "ink" or s in OVER_INK:  # the same ink painting lies under both
            plain = raw = paint(photo, "ink", a.seed, a.closeup) if plain is None else plain
            if s in OVER_INK:
                raw = OVER_INK[s](plain, photo, a.seed, a.closeup, own=True)
        else:
            raw = paint(photo, s, a.seed, a.closeup)
        kept = src in given and done[src] and raw.shape == photo.shape
        if abs(raw.shape[1] / raw.shape[0] - W / H) > 0.06:
            log(f"warning: {s} has another shape than the photo ({raw.shape[1]}x{raw.shape[0]}); it will be stretched")
        if kept or a.no_align or (engine == "brush" and src not in given):
            art, s0, s1 = raw if raw.shape == photo.shape else cv2.resize(raw, (W, H), interpolation=cv2.INTER_CUBIC), None, None
        else:
            art, s0, s1 = register(photo, raw)
            log(
                f"{s}: lined up with the photo, {s0:.2f} -> {s1:.2f}"
                + ("   LOW: look at check.jpg, then try --closeup or another --seed" if s1 < 0.4 else "")
            )
        art, ground = (art, done[src]) if kept else lift_off(art)
        if tinted:
            on = np.array([int(ground[i : i + 2], 16) for i in (1, 3, 5)], np.float32)
            over = OVER_INK[s](np.clip(art / on * 255, 0, 255).astype(np.uint8), photo, a.seed, a.closeup)
            art = (over / 255.0 * on).astype(np.uint8)
        arts.append((art, ground))
        (work / "finished").mkdir(exist_ok=True)
        tag = PngInfo()
        tag.add_text("ink-bloom", ground)
        Image.fromarray(art).save(
            work / "finished" / f"{s}.png", pnginfo=tag
        )  # for --painting, to keep it while another style is redone
        report.append(
            dict(
                style=s,
                engine="given" if s in given else engine,
                match_before=s0 and round(s0, 3),
                match=s1 and round(s1, 3),
                ground=ground,
            )
        )

    tiers = [t for t, n in TIERS.items() if t == "sm" or max(H, W) > 1400]

    def save(img, name, q):
        for t in tiers:
            k = min(1, TIERS[t] / max(H, W))
            im = Image.fromarray(img)
            if k < 1:
                im = im.resize((round(W * k), round(H * k)), Image.LANCZOS)
            im.save(out / f"{t}-{name}", quality=q, method=6)

    begun.write_text(
        json.dumps([f"{t}-{n}" for t in TIERS for n in ["photo.webp"] + [f"{s}.webp" for s in styles]] + ["seal.png"])
    )
    save(photo, "photo.webp", 84)
    for s, (art, _) in zip(styles, arts):
        save(art, f"{s}.webp", 88)

    scene = dict(
        version=1,
        width=W,
        height=H,
        paper=PAPER,
        focus=a.focus,
        alt=a.alt or (a.scene if a.scene != "the scene in the photo" else "") or a.title,
        title=a.title,
        tiers=tiers,
        photo="photo.webp",
        paintings=[
            dict(id=s, name=NAMES.get(s, (s, s))[0], title=NAMES.get(s, (s, s))[1], file=f"{s}.webp", ground=g)
            for s, (_, g) in zip(styles, arts)
        ],
    )
    # what an earlier run left here and this one does not use
    keep = {f"{t}-{n}" for t in tiers for n in ["photo.webp"] + [f"{s}.webp" for s in styles]}
    for name in (ours or set()) - keep - {"scene.json", "ink-bloom.js", "ink-bloom.d.ts", "check.jpg"}:
        if Path(name).name == name:
            (out / name).unlink(missing_ok=True)
    if a.seal and a.seal != "none":
        im, ratio = make_seal(a.seal, a.seal_font)
        im.quantize(48, method=Image.Quantize.FASTOCTREE).save(
            out / "seal.png", optimize=True
        )  # one red: 48 steps of it are plenty
        spot = seal_spot(arts, W / H, ratio)
        if a.seal_at:
            spot["x"], spot["y"] = a.seal_at
        scene["seal"] = dict(file="seal.png", ratio=round(1 / ratio, 3), **spot)
    (out / "scene.json").write_text(json.dumps(scene, ensure_ascii=False, indent=1), encoding="utf-8")
    begun.unlink(missing_ok=True)

    if not a.no_page:
        T = HERE.parent / "template"
        for f in ("ink-bloom.js", "ink-bloom.d.ts"):
            if (T / f).exists():
                shutil.copy(T / f, out / f)
        esc = lambda t: t.replace("&", "&amp;").replace("<", "&lt;").replace('"', "&quot;")
        html = (
            (T / "index.html")
            .read_text(encoding="utf-8")
            .replace("{{title}}", esc(a.title or "Ink bloom"))
            .replace("{{caption}}", esc(a.title))
            .replace("{{alt}}", esc(scene["alt"]))
        )
        sha = lambda t: hashlib.sha256(t.encode()).hexdigest()
        if page.exists() and (not stamp.exists() or stamp.read_text() != sha(page.read_text(encoding="utf-8"))):
            log("index.html was edited since it was made: yours is kept. Delete it to get a new one")
        else:
            page.write_text(html, encoding="utf-8")
            stamp.write_text(sha(html))

    # contact sheet: photo, every painting on the page's paper, and the photo's edges in red over it to judge the alignment
    paper = np.array([int(PAPER[i : i + 2], 16) for i in (1, 3, 5)], np.float32)
    cells = [("photo", photo)]
    for s, (art, g) in zip(styles, arts):
        gr = np.array([int(g[i : i + 2], 16) for i in (1, 3, 5)], np.float32)
        on = np.clip(art / gr * paper, 0, 255).astype(np.uint8)
        e = (edges(photo)[..., None] * np.array([235, 40, 40]) * 1.3).clip(0, 255)
        cells += [
            (s, on),
            (s + " + photo edges (red)", np.clip(on * (1 - edges(photo)[..., None] * 0.9) + e * 0.9, 0, 255).astype(np.uint8)),
        ]
    cw = 760
    ch = round(cw * H / W)
    rows = len(styles)
    S = Image.new("RGB", (cw * 3, (ch + 22) * rows), (30, 30, 30))
    d = ImageDraw.Draw(S)
    for r in range(rows):
        for c, (n, im) in enumerate([cells[0], cells[1 + 2 * r], cells[2 + 2 * r]]):
            S.paste(Image.fromarray(im).resize((cw, ch), Image.LANCZOS), (c * cw, r * (ch + 22) + 22))
            d.text((c * cw + 6, r * (ch + 22) + 5), n, fill=(255, 220, 120))
    S.save(out / "check.jpg", quality=86)
    (work / "report.json").write_text(json.dumps(report, indent=1))
    kb = lambda t: sum((out / f"{t}-{n}").stat().st_size for n in ["photo.webp"] + [f"{s}.webp" for s in styles]) // 1024
    log(
        "done:",
        out,
        "|",
        ", ".join(f"{t} {kb(t)} KB" for t in tiers),
        "| look at check.jpg, then serve the folder; work/ and check.jpg are not for deployment",
    )


if __name__ == "__main__":
    main()
