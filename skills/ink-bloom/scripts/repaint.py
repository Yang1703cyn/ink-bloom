# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["mflux==0.24.0", "numpy", "opencv-python-headless", "pillow"]
# ///
"""Repaint a photo as Chinese paintings with FLUX.2 klein 4B (Apache-2.0), on this machine.

build.py calls this. It can also be used alone:

    uv run repaint.py photo.jpg -o out/ --scene "a steeple and wooden houses by a misty lake" --styles ink,gongbi

Why two passes. Give the model the sharp photo and it returns the photo with a filter on it: it
copies every leaf and shingle. So the first pass gets a small picture with the texture taken out.
Only the layout is left, and the model has to decide on brushstrokes of its own, large ones,
because the sheet is small. The second pass enlarges that painting and resolves ink edges, pooled
rims and dry-brush streaks at full size.
"""

import argparse, gc, os, shutil, sys, time
from pathlib import Path

REPO = "mflux-community/flux2-klein-4b-mflux-q6"
REVISION = "b9c78289d309f4836bb18a34134e1b05f7e497f4"

LAYOUT = (
    " Keep the layout of the photo: every main shape stays in the same place, at the same size, with the same"
    " silhouette. Add nothing that is not in the photo. Do not copy photographic texture: no hatching, no halftone,"
    " no pencil lines, not a western watercolour, not a cartoon. No text, no calligraphy, no seal, no signature, no border."
)
STYLES = {
    # 水墨
    "ink": "A traditional Chinese ink wash painting, xieyi freehand brushwork by an old master, on white xuan paper, of"
    " this scene: {scene}. Few, confident, broad wet brushstrokes. What is far away is only two or three pale grey"
    " boneless washes dissolving into white mist. What is near is painted in wet black ink, dots and blots that bleed"
    " into the paper. Man-made things are simplified to a handful of calligraphic ink lines. Sky, mist, water and plain"
    " background are empty bare white paper. Rich contrast from burnt black to silver grey, ink feathering at the edges,"
    " flying-white dry strokes. Monochrome ink with a tiny touch of pale ochre.",
    # 没骨
    "mogu": "A Chinese mogu painting in the manner of Yun Shouping, on white xuan paper, of this scene: {scene}. Everything is"
    " made of soft wet patches of colour laid straight onto the paper, like stains of dye. Each petal is one single brush"
    " touch of watery rouge, deep at the tip and melting away to bare white paper at the root, its edge soft and slightly"
    " blurred, and neighbouring petals are told apart only by a gap of bare white paper. Leaves are broad wet puddles of"
    " pale ink mixed with muted green, darker where they pooled. Pale, airy, delicate and translucent, with much bare"
    " white paper. The picture is colour only.",
    # 工笔
    "gongbi": "A small Song dynasty court academy album leaf, ink and colour on plain pale silk, of this scene: {scene}. Painted"
    " from life with great restraint: contours are hair-thin, light grey-brown ink, finer and paler than the colours they hold,"
    " swelling and thinning, in places lost. Form is built by many transparent washes that fade from deep to nothing"
    " (fenran), never flat fill. Ground and distance are a few soft washes melting into bare silk. Quiet mineral and plant"
    " colours, white powder. Not a comic, not a vector drawing, no heavy black lines.",
}
# A landscape prompt speaks of mist and distance, and in a close-up the model then shrinks the subject to make room for
# them. Faces, flowers and animals that fill the frame get their own words.
CLOSEUP = {
    "ink": "A traditional Chinese ink wash painting, xieyi freehand brushwork by an old master, on white xuan paper: a close-up"
    " of {scene}. The subject fills the sheet and is cut by its edges exactly as in the photo. Few, confident, wet"
    " brushstrokes: dark fur, feathers, leaves or folds are single strokes of wet black ink that bleed softly into the"
    " paper, middle tones are pale grey washes, light parts are bare paper shaped by a few thin calligraphic lines. Rich"
    " contrast from burnt black to silver grey, flying-white dry strokes. The background is empty bare white paper, with"
    " no splashes and no clouds. Monochrome ink with a tiny touch of colour where it matters most.",
}
FILLS = " It is a close-up: the subject fills the sheet and is cut by its edges exactly as in the photo, at the same size."
REFINE = (
    "A high-resolution museum scan of this exact Chinese painting. Every brushstroke, wash, shape and empty area stays exactly as"
    " it is; only resolve it finer: crisp ink edges with tiny feathered bleeding, dry-brush streaks, granulating ink, pooled"
    " pigment rims. Plain clean paper. No new objects, no text, no seal, no border."
)
REFINE_SOFT = (
    "A high-resolution museum scan of this exact Chinese painting in soft wet colour. Every patch of colour and every empty area"
    " stays exactly as it is; only resolve it finer: watery gradations, soft edges that melt into the paper, granulating pigment,"
    " faint paper grain. Petals meet at gaps of bare paper. Plain clean white paper. No new objects, no text, no seal, no border."
)
REFINE_FINE = (
    "A high-resolution museum scan of this exact Chinese gongbi court painting. Every line, colour and empty area stays exactly as"
    " it is; only resolve it finer: hair-thin light grey-brown ink lines that swell and thin, smooth translucent layers of colour from dark to light, pure"
    " clear tints, faint silk weave. No stains, no splatter, no black specks, no dry brush. Plain clean background. No new objects,"
    " no text, no seal, no border."
)
REFINES = {"mogu": REFINE_SOFT, "gongbi": REFINE_FINE}


def log(*a):
    print("[repaint]", *a, file=sys.stderr, flush=True)


def model_dir():
    """A local folder in INK_BLOOM_MODEL, else the pinned revision from the Hugging Face cache (4.6 GB, once)."""
    local = os.environ.get("INK_BLOOM_MODEL")
    if local:
        return local
    from huggingface_hub import snapshot_download

    try:
        return snapshot_download(REPO, revision=REVISION, local_files_only=True)
    except Exception:
        log(f"downloading {REPO} (4.6 GB, only the first time; set HF_ENDPOINT to use a mirror)")
        return snapshot_download(REPO, revision=REVISION)


def fit16(w, h, long_side):
    k = long_side / max(w, h)
    return tuple(max(256, round(x * k / 16) * 16) for x in (w, h))


def underdrawing(photo, long_side, softness):
    """The photo without its texture: flat areas and clean silhouettes, nothing to trace."""
    import cv2

    h, w = photo.shape[:2]
    k = 1024 / max(w, h)
    a = cv2.resize(photo, (round(w * k), round(h * k)), interpolation=cv2.INTER_AREA)
    for _ in range(3):
        a = cv2.bilateralFilter(a, 0, 28, softness)
    a = cv2.GaussianBlur(a, (0, 0), softness * 0.35)
    return cv2.resize(a, fit16(w, h, long_side), interpolation=cv2.INTER_AREA)


def keep_tones(fine, draft):
    """The second pass tends to lift the blacks. Take its detail, and the light and dark of the first pass."""
    import cv2, numpy as np

    H, W = fine.shape[:2]
    d = cv2.resize(draft, (W, H), interpolation=cv2.INTER_CUBIC)
    # the second pass may have moved things by a few pixels: bring the draft to where they are now
    k = 768 / max(H, W)
    small = lambda a: cv2.GaussianBlur(
        cv2.cvtColor(cv2.resize(a, None, fx=k, fy=k, interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY), (0, 0), 1.2
    )
    flow = cv2.calcOpticalFlowFarneback(small(fine), small(d), None, 0.5, 5, 31, 5, 7, 1.5, 0)
    flow = cv2.resize(cv2.GaussianBlur(flow, (0, 0), 5), (W, H), interpolation=cv2.INTER_CUBIC) / k
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    d = (
        cv2.remap(d, xx + flow[..., 0], yy + flow[..., 1], cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE).astype(np.float32)
        + 4
    )
    f = fine.astype(np.float32) + 4
    s = max(H, W) / 110
    gain = cv2.GaussianBlur(d, (0, 0), s) / cv2.GaussianBlur(f, (0, 0), s)
    # only where both have paint. Bare paper in either one stays as the second pass left it, or shapes get a shadow
    painted = lambda a: np.clip(
        (np.percentile(a, 97) - cv2.GaussianBlur(a, (0, 0), 2.5).min(axis=2, keepdims=True)) / 45 - 0.25, 0, 1
    )
    paint = cv2.GaussianBlur(np.minimum(painted(d), painted(f)), (0, 0), 1.5)[..., None]
    return np.clip(f * np.clip(gain, 0.45, 1.25) ** paint - 4, 0, 255).astype(np.uint8)


GOOD = 0.42  # edge correlation after lining up; good pictures reach 0.5 to 0.8


HERE = str(Path(__file__).resolve().parent)
if HERE not in sys.path:
    sys.path.insert(0, HERE)


def fits(photo, art):
    import cv2

    from build import register

    k = 900 / max(photo.shape[:2])
    small = cv2.resize(photo, None, fx=k, fy=k, interpolation=cv2.INTER_AREA)
    return register(small[..., ::-1].copy(), art[..., ::-1].copy())[2]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("photo")
    ap.add_argument("-o", "--out", required=True, help="folder for <style>.png")
    ap.add_argument("--scene", default="the scene in the photo", help="one plain sentence: what is in the photo, and where")
    ap.add_argument("--styles", default="ink", help=f"comma separated: {', '.join(STYLES)}")
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--size", type=int, default=1536, help="long side of the finished painting")
    ap.add_argument("--softness", type=float, default=6, help="3 = closer to the photo, 6 = default, 9 = freer")
    ap.add_argument("--closeup", action="store_true", help="one subject fills the frame (a face, a flower, an animal)")
    ap.add_argument("--tries", type=int, default=4, help="most drafts per style when one does not match the photo")
    ap.add_argument("--draft", action="store_true", help="first pass only: about 25 s a picture, to choose a seed")
    a = ap.parse_args()
    styles = [s.strip() for s in a.styles.split(",") if s.strip()]
    for s in styles:
        if s not in STYLES:
            sys.exit(f"unknown style '{s}'; choose from {', '.join(STYLES)}")

    import cv2, numpy as np
    from PIL import Image, ImageOps

    photo = np.asarray(ImageOps.exif_transpose(Image.open(a.photo)).convert("RGB"))[..., ::-1].copy()
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    under = out / "underdrawing.png"
    cv2.imwrite(str(under), underdrawing(photo, 768, a.softness))

    import mlx.core as mx
    from mflux.models.common.config.model_config import AVAILABLE_MODELS
    from mflux.models.flux2.variants import Flux2KleinEdit

    mx.set_cache_limit(600 * 1024 * 1024)
    path = model_dir()
    log("loading FLUX.2 klein 4B")
    model = Flux2KleinEdit(model_config=AVAILABLE_MODELS["flux2-klein-4b"], quantize=None, model_path=path)

    def paint(prompt, image, w, h, seed, to):
        t = time.time()
        model.generate_image(
            seed=seed, prompt=prompt, width=w, height=h, guidance=1.0, image_paths=[str(image)], num_inference_steps=4
        ).save(path=str(to), overwrite=True)
        gc.collect()
        mx.clear_cache()
        log(f"{Path(to).name}  {time.time() - t:.0f} s")

    from brush import boneless, invented, pure_ink, steady

    LAST = {"ink": pure_ink, "gongbi": steady, "mogu": boneless}
    H, W = photo.shape[:2]
    for s in styles:
        draft = out / f"{s}-draft.png"
        text, best = a.scene.strip().rstrip("."), (-1, 0)
        far, near = (
            STYLES[s].format(scene=text) + LAYOUT,
            CLOSEUP.get(s, STYLES[s] + FILLS).format(scene=text) + LAYOUT,
        )
        # Now and then the model moves the subject. Measure every draft against the photo and paint again if it did.
        for i in range(a.tries):
            soft = a.softness if i < 2 else a.softness * 0.6
            if i == 2:
                cv2.imwrite(str(under), underdrawing(photo, 768, soft))
            t = out / f"{s}-try{i}.png"
            paint(near if a.closeup or i % 2 else far, under, *fit16(W, H, 768), a.seed + 10 * i, t)
            score = fits(photo, cv2.imread(str(t)))
            log(f"{s}: seed {a.seed + 10 * i} matches the photo {score:.2f}" + ("" if score >= GOOD else f", want {GOOD}"))
            if score > best[0]:
                best = (score, i)
            if score >= GOOD:
                break
        cv2.imwrite(str(under), underdrawing(photo, 768, a.softness))
        shutil.copy(out / f"{s}-try{best[1]}.png", draft)
        for t in out.glob(f"{s}-try*.png"):
            t.unlink()
        if a.draft:
            continue
        w, h = fit16(W, H, a.size)
        big = out / f"{s}-enlarged.png"
        cv2.imwrite(str(big), cv2.resize(cv2.imread(str(draft)), (w, h), interpolation=cv2.INTER_CUBIC))
        paint(REFINES.get(s, REFINE), big, w, h, a.seed, out / f"{s}-fine.png")
        art = keep_tones(cv2.imread(str(out / f"{s}-fine.png")), cv2.imread(str(draft)))[..., ::-1]
        if s in LAST:
            art = LAST[s](art)
        if not a.closeup:
            art = invented(art, photo[..., ::-1])
        cv2.imwrite(str(out / f"{s}.png"), art[..., ::-1])


if __name__ == "__main__":
    main()
