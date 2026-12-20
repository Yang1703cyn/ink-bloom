# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy", "opencv-python-headless"]
# ///
"""The built-in painter: no graphics card, no big model, about ten seconds a painting.

It works in the order a painter does: dilute washes with pooled rims first, darker ones over them, dry streaks in the
darkest parts, lines last. What is empty in the photo stays paper. build.py calls paint(); nothing here is run by hand.
"""

import functools, hashlib, itertools, os, sys, urllib.request
from pathlib import Path
import cv2, numpy as np

U2NETP = "https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx"  # Apache-2.0, 4.6 MB
U2NETP_SHA = "309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8"
GREY = np.array([0.30, 0.59, 0.11], np.float32)


def noise(h, w, cell, rng, octaves=4):
    out = np.zeros((h, w), np.float32)
    amp = 1.0
    tot = 0
    for _ in range(octaves):
        g = rng.random((max(2, int(h / cell) + 2), max(2, int(w / cell) + 2))).astype(np.float32)
        out += amp * cv2.resize(g, (w, h), interpolation=cv2.INTER_CUBIC)
        tot += amp
        amp *= 0.55
        cell = max(2, cell / 2.1)
    return out / tot


def smooth(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def by_colour(a, say):
    """The subject without any model. Its background is whatever the top and the sides of the frame are made of."""
    h, w = a.shape[:2]
    k = 400 / max(h, w)
    t = cv2.resize(a, None, fx=k, fy=k, interpolation=cv2.INTER_AREA)
    hh, ww = t.shape[:2]
    sharp = cv2.resize(say, (ww, hh))
    lab = cv2.cvtColor(cv2.GaussianBlur(t, (0, 0), 1), cv2.COLOR_RGB2LAB).astype(np.float32) * np.array(
        [0.7, 1.5, 1.5], np.float32
    )
    yy, xx = np.mgrid[0:hh, 0:ww]
    frame = (yy < hh * 0.10) | (((xx < ww * 0.07) | (xx > ww * 0.93)) & (yy < hh * 0.75))
    soft = frame & (sharp < 0.5)
    back = lab[soft if soft.sum() > 200 else frame]
    cv2.setRNGSeed(7)
    _, _, centres = cv2.kmeans(
        back, 6, None, (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 30, 0.5), 2, cv2.KMEANS_PP_CENTERS
    )
    bare = np.min([np.linalg.norm(lab - c, axis=2) for c in centres], axis=0)
    far = cv2.GaussianBlur(bare, (0, 0), 1.5)
    bare = bare / (np.percentile(far, 95) + 1e-6)
    far /= np.percentile(far, 95) + 1e-6
    inner = np.minimum(np.minimum(xx, ww - 1 - xx) / ww, yy / hh) > 0.06
    # two signs of the subject: a colour the background does not have, and fur, feathers or veins in focus
    g = cv2.cvtColor(t, cv2.COLOR_RGB2GRAY).astype(np.float32)
    fine = np.abs(g - cv2.GaussianBlur(g, (0, 0), 1.6))
    fine = (np.clip(fine / (np.percentile(fine, 97) + 1e-6), 0, 1) * 255).astype(np.uint8)
    fine = cv2.medianBlur(fine, 11).astype(np.float32)  # a median: one strong edge is not texture
    fine = cv2.GaussianBlur(fine, (0, 0), 3)
    fine = np.clip(fine / (np.percentile(fine, 85) + 1e-6), 0, 1)
    m = np.where((far > 0.42) | (fine > 0.45), cv2.GC_PR_FGD, cv2.GC_PR_BGD).astype(np.uint8)
    m[(((far > 0.62) & (sharp > 0.5)) | ((fine > 0.80) & (far > 0.10))) & inner] = cv2.GC_FGD
    m[((far < 0.22) & (fine < 0.18)) | ((far < 0.16) & (fine < 0.55)) | (far < 0.05)] = cv2.GC_BGD
    m[frame & (far < 0.25) & (fine < 0.4)] = cv2.GC_BGD
    if not ((m == cv2.GC_FGD).any() and (m == cv2.GC_BGD).any()):
        return np.ones((h, w), np.float32)
    cv2.grabCut(cv2.cvtColor(t, cv2.COLOR_RGB2BGR), m, None, np.zeros((1, 65)), np.zeros((1, 65)), 4, cv2.GC_INIT_WITH_MASK)
    m = ((m == cv2.GC_FGD) | (m == cv2.GC_PR_FGD)).astype(np.uint8)
    if (
        m.any() and np.median(bare[m > 0]) > 0.5
    ):  # a subject in colours of its own: take out the background seen between its petals
        m[(bare < 0.20) & (fine < 0.85)] = 0
    m = cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    n, lab_, st, _ = cv2.connectedComponentsWithStats(m)
    if n < 2 or m.mean() < 0.03:
        return np.ones((h, w), np.float32)
    keep = [i for i in range(1, n) if st[i, 4] > 0.12 * st[1:, 4].max()]
    m = np.isin(lab_, keep).astype(np.uint8) * 255  # holes inside the subject are part of it only when they are small
    holes = cv2.connectedComponentsWithStats(255 - m)
    for i in range(1, holes[0]):
        if holes[2][i, 4] < 0.004 * m.size:
            m[holes[1] == i] = 255
    m = cv2.erode(m, np.ones((3, 3), np.uint8))
    return cv2.GaussianBlur(cv2.resize(m, (w, h), interpolation=cv2.INTER_CUBIC).astype(np.float32) / 255, (0, 0), 3)


@functools.lru_cache(1)
def finder():
    """A small network that finds the subject of a photo. Fetched once; None without a connection."""
    at = Path(os.environ.get("INK_BLOOM_CACHE") or Path.home() / ".cache" / "ink-bloom") / "u2netp.onnx"
    try:
        if not at.is_file():
            print("[ink-bloom] fetching a small network that finds the subject of a photo (4.6 MB, once)", file=sys.stderr)
            data = urllib.request.urlopen(U2NETP, timeout=20).read()
            if hashlib.sha256(data).hexdigest() != U2NETP_SHA:
                raise ValueError("the file is not the expected one")
            at.parent.mkdir(parents=True, exist_ok=True)
            part = at.with_suffix(f".{os.getpid()}")
            part.write_bytes(data)
            part.replace(at)
        return cv2.dnn.readNetFromONNX(str(at))
    except Exception as e:
        print(
            f"[ink-bloom] no network to find the subject with ({e}). A close-up goes by its colours, any other photo is painted evenly",
            file=sys.stderr,
        )


def look(net, a):
    """What the network takes for the subject, 0..1, in the size of the picture."""
    x = cv2.resize(a, (320, 320), interpolation=cv2.INTER_AREA).astype(np.float32)
    x = (x / max(x.max(), 1) - [0.485, 0.456, 0.406]) / [0.229, 0.224, 0.225]
    net.setInput(x.transpose(2, 0, 1)[None].astype(np.float32))
    m = net.forward(net.getUnconnectedOutLayersNames()[0])[0, 0]
    return np.clip(cv2.resize(m, (a.shape[1], a.shape[0]), interpolation=cv2.INTER_CUBIC), 0, 1)


def find(net, t):
    """One look is not enough: a small subject is looked at again from close by, one that the frame cuts off with more room
    around it (or only the head of an animal is found), and one in the dark with the shadows lifted."""
    m = look(net, t)
    h, w = m.shape
    faint = np.zeros_like(m)
    ys, xs = np.nonzero(m > 0.5)
    if len(ys) < 0.002 * m.size:
        return m, faint
    half = 0.85 * max(np.ptp(xs), np.ptp(ys), 24)
    x0, x1 = max(0, int(xs.mean() - half)), min(w, int(xs.mean() + half) + 1)
    y0, y1 = max(0, int(ys.mean() - half)), min(h, int(ys.mean() + half) + 1)
    if (x1 - x0) * (y1 - y0) < 0.45 * m.size:
        near = np.zeros_like(m)
        near[y0:y1, x0:x1] = look(net, t[y0:y1, x0:x1])
        m = near
    elif max(m[-3:].max(), m[:, :3].max(), m[:, -3:].max()) > 0.2 or (m > 0.5).mean() > 0.3:
        p = int(0.25 * max(h, w))
        room = cv2.GaussianBlur(cv2.copyMakeBorder(t, p, p, p, p, cv2.BORDER_REPLICATE), (0, 0), 1)
        m = np.maximum(m, look(net, room)[p : p + h, p : p + w])
    if np.median(np.concatenate([t[0] @ GREY, t[:, 0] @ GREY, t[:, -1] @ GREY])) < 70:
        lifted = look(net, (255 * (t / 255.0) ** 0.4).astype(np.uint8))
        below = np.arange(h)[:, None] > np.nonzero(m > 0.5)[0].mean()  # a stem, a foot: what is held up is found already
        faint = smooth(0.03, 0.12, lifted) * below
    return m, faint


def cut_out(a, say):
    """The one subject of a close-up, 0..1."""
    net = finder()
    if net is None:
        return by_colour(a, say)
    h, w = a.shape[:2]
    k = 640 / max(h, w)
    t = cv2.resize(a, None, fx=k, fy=k, interpolation=cv2.INTER_AREA)
    m, faint = find(net, t)
    if (m > 0.5).mean() < 0.005:
        return by_colour(a, say)
    if ((m > 0.12) & (m < 0.88)).sum() > 0.16 * (m > 0.5).sum():  # fur, whiskers, out of focus: keep its soft edge
        return np.clip(cv2.GaussianBlur(cv2.resize(m, (w, h), interpolation=cv2.INTER_CUBIC), (0, 0), 3), 0, 1)
    # the network sees 320 pixels; grabCut finds the edge between what is surely in and surely out
    r = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9))
    g = np.where(m > 0.5, cv2.GC_PR_FGD, cv2.GC_PR_BGD).astype(np.uint8)
    g[cv2.erode((m > 0.85).astype(np.uint8), r) > 0] = cv2.GC_FGD
    g[cv2.dilate((m > 0.12).astype(np.uint8), r) == 0] = cv2.GC_BGD
    if (g == cv2.GC_FGD).any() and (g == cv2.GC_BGD).any():
        cv2.setRNGSeed(7)
        cv2.grabCut(cv2.cvtColor(t, cv2.COLOR_RGB2BGR), g, None, np.zeros((1, 65)), np.zeros((1, 65)), 3, cv2.GC_INIT_WITH_MASK)
    m = ((g == cv2.GC_FGD) | (g == cv2.GC_PR_FGD)).astype(np.uint8)
    m = cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    n, parts, st, _ = cv2.connectedComponentsWithStats(m)
    if n < 2:
        return by_colour(a, say)
    m = np.isin(parts, [i for i in range(1, n) if st[i, 4] > 0.04 * st[1:, 4].max()]).astype(np.float32)
    held = stem(t, m)
    m = np.maximum(m, faint if held is None else held)
    n, parts, st, _ = cv2.connectedComponentsWithStats(
        cv2.dilate((m > 0.4).astype(np.uint8), np.ones((7, 7), np.uint8))
    )  # nothing may float beside the subject
    if n > 2:
        m[parts != 1 + st[1:, 4].argmax()] *= 0 if st[1:, 4].max() > 0.8 * st[1:, 4].sum() else 1
    return np.clip(cv2.GaussianBlur(cv2.resize(m, (w, h), interpolation=cv2.INTER_CUBIC), (0, 0), 3), 0, 1)


def stem(t, m):
    """What holds a flower up, when it is lost in the dark: a band of one width that runs from under the subject to the bottom
    edge, lighter or darker than both its sides all the way. Found in the photo with its shadows lifted; None if there is none."""
    h, w = m.shape
    ys, xs = np.nonzero(m > 0.5)
    if not len(ys) or ys.max() > 0.97 * h or ys.max() < 0.4 * h:
        return None
    B = lambda v, r: cv2.GaussianBlur(v, (0, 0), r)

    def even(c):  # the same contrast in the dark as in the light
        g = B((t[..., c] / 255.0).astype(np.float32) ** 0.45, 1.2)
        g -= B(g, 14)
        return cv2.blur(g / (np.sqrt(B(g * g, 14)) + 0.012), (1, 9))

    under = [np.nonzero(m[:, x] > 0.5)[0].max() if (m[:, x] > 0.5).any() else -1 for x in range(w)]
    best = None
    mid = (xs.min() + xs.max()) / 2
    reach = 0.22 * np.ptp(xs)
    y0 = int(np.median([u for u in under if u >= 0]))
    channels = [even(c) for c in range(3)]
    for half, c, sign in itertools.product((4, 6, 8, 11), (0, 1, 2), (1, -1)):
        g = channels[c]
        inner, side = cv2.blur(g, (2 * half - 1, 1)), cv2.blur(g, (half, 1))
        l, r = np.roll(side, int(1.8 * half), 1), np.roll(side, -int(1.8 * half), 1)
        s = np.minimum(sign * (inner - l), sign * (inner - r))  # both sides must differ
        s[:, : 3 * half] = s[:, -3 * half :] = -9
        cost = np.full((h, w), -1e9, np.float32)
        first = np.full(w, -1e9, np.float32)
        a, b = max(0, int(mid - reach)), min(w, int(mid + reach) + 1)
        first[a:b] = 0
        cost[y0] = first + np.clip(s[y0], -1, 1)
        step = np.zeros((h, w), np.int8)
        for y in range(y0 + 1, h):
            p = cost[y - 1]
            three = np.stack([np.append(-1e9, p[:-1]) - 0.15, p, np.append(p[1:], -1e9) - 0.15])
            step[y] = three.argmax(0) - 1
            cost[y] = three.max(0) + np.clip(s[y], -1, 1)
        x = int(cost[-1].argmax())
        line = []
        for y in range(h - 1, y0 - 1, -1):
            line.append((y, x))
            x += int(step[y, x])
        v = np.array([s[y, x] for y, x in line if m[y, x] < 0.3])
        if len(v) < 0.04 * h:
            continue
        good = (v > 0.12).mean()
        score = good + 0.25 * np.clip(v, -1, 2).mean() - 0.3 * abs(line[-1][1] - mid) / reach
        if good > 0.80 and (best is None or score > best[0]):
            best = (score, half, line)
    if best is None:
        return None
    _, half, line = best
    while line[-1][0] > 0 and m[line[-1]] < 0.5 and line[-1][0] > y0 - 0.2 * h:  # up to where it enters the flower
        line.append((line[-1][0] - 1, line[-1][1]))

    p = np.array(line, np.float32)
    n = min(len(p) // 2 * 2 - 1, 41)
    x = np.convolve(np.pad(p[:, 1], n // 2, "edge"), np.ones(n) / n, "valid") if n > 4 else p[:, 1]
    out = np.zeros((h, w), np.float32)
    cv2.polylines(
        out, [np.round(np.stack([x, p[:, 0]], 1) * 16).astype(np.int32).reshape(-1, 1, 2)], False, 1.0, 2 * half, cv2.LINE_AA, 4
    )
    return out


def subject(a):
    """In a wide view: one clear figure (a bird, a boat, a person), or None."""
    net = finder()
    if net is None:
        return None
    h, w = a.shape[:2]
    k = 640 / max(h, w)
    t = cv2.resize(a, None, fx=k, fy=k, interpolation=cv2.INTER_AREA)
    m, _ = find(net, t)
    size, unsure = (m > 0.5).mean(), ((m > 0.15) & (m < 0.8)).sum() / max((m > 0.5).sum(), 1)
    if not 0.003 < size < 0.15 or unsure > 0.45:
        return None
    # a figure has an outline in the photo; a bank of mist the network took for one has not
    g = cv2.GaussianBlur((t @ GREY).astype(np.float32), (0, 0), 1)
    edge = cv2.morphologyEx((m > 0.5).astype(np.uint8), cv2.MORPH_GRADIENT, np.ones((3, 3), np.uint8)) > 0
    if np.median(np.hypot(cv2.Sobel(g, cv2.CV_32F, 1, 0), cv2.Sobel(g, cv2.CV_32F, 0, 1))[edge]) < 75:
        return None
    return np.clip(cv2.GaussianBlur(cv2.resize(m, (w, h), interpolation=cv2.INTER_CUBIC), (0, 0), 2), 0, 1)


def flat_areas(f, r):
    """Kuwahara with eight soft sectors: each point takes the colour of its calmest side, as a loaded brush would leave it."""
    y, x = np.mgrid[-r : r + 1, -r : r + 1].astype(np.float32)
    ball = np.exp(-(x * x + y * y) / (2 * (r * 0.5) ** 2)) * (x * x + y * y <= r * r)
    top = bottom = 0
    for i in range(8):
        t = i * np.pi / 4
        k = ball * np.clip(x * np.cos(t) + y * np.sin(t) + 0.35 * r - 0.9 * np.abs(y * np.cos(t) - x * np.sin(t)), 0, None)
        k /= k.sum()
        m = cv2.filter2D(f, -1, k)
        v = np.clip(cv2.filter2D(f * f, -1, k) - m * m, 0, None).sum(2)
        q = (1 / (v * 800 + 0.02) ** 4)[..., None]
        top, bottom = top + m * q, bottom + q
    return (top / bottom).astype(np.float32)


def settled(a, r=8):
    """Grain in the colour, drawn out along the petals and the grass: a wash has none, and the lines in it stay."""
    g = a @ GREY
    tx, ty = way(g, 2.0, 7)
    return np.stack([cv2.GaussianBlur(follow(a[..., c], tx, ty, r), (0, 0), 0.6) for c in range(3)], 2)


def steady(art):
    """Fine line work as a steady hand draws it: no halo and no grain, and the line swells and is almost lost on its way."""
    a = settled(art.astype(np.float32) / 255)
    G = lambda v, s: cv2.GaussianBlur(v, (0, 0), s)
    lum = a @ GREY
    k = max(a.shape) / 1600
    ring = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * round(8 * k) + 1,) * 2)
    bed = np.stack([cv2.morphologyEx(a[..., c], cv2.MORPH_CLOSE, ring) for c in range(3)], 2)  # the colour under the lines
    bed = G(bed, 3 * k)
    deep = np.clip(1 - lum / np.maximum(bed @ GREY, 1e-3), 0, 1)  # how dark the line is on it
    near = smooth(0.02, 0.07, cv2.dilate(G(deep, 1.0), np.ones((5, 5), np.uint8)))[..., None]
    press = smooth(0.30, 0.68, noise(*lum.shape, max(a.shape) / 11, np.random.default_rng(3), 2))
    low = 0.30 - 0.20 * press  # where the brush is lifted only the core of the line is left; pressed, all of it
    line = smooth(low, low + 0.22, deep) * np.maximum(deep, 0.35) * (0.62 + 0.75 * press)
    fine = deep * smooth(0.02, 0.08, deep) * (1 - smooth(low, low + 0.10, G(deep, 2.5 * k)))  # veins
    red = art.astype(np.float32) / 255
    red = G(smooth(0.26, 0.40, red[..., 0] - np.maximum(red[..., 1], red[..., 2])), 1.5)[..., None]  # a crane's crown is no line
    a = a * (1 - near) + (bed * np.clip(1 - np.maximum(line, fine), 0, 1)[..., None]) * near
    a = a * (1 - red) + art / 255.0 * red
    return np.clip(a * 255 + 0.5, 0, 255).astype(np.uint8)


def boneless(art):
    """Boneless colour has no contours: the thin dark seam the model leaves along a petal goes, the colour stays."""
    a = settled(art.astype(np.float32) / 255, 6)
    k = max(a.shape) / 1600
    ring = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * round(4 * k) + 1,) * 2)
    bed = np.stack([cv2.morphologyEx(a[..., c], cv2.MORPH_CLOSE, ring) for c in range(3)], 2)
    seam = np.clip((bed - a) @ GREY, 0, 1)
    take = cv2.GaussianBlur(smooth(0.015, 0.06, seam), (0, 0), 1.2)[..., None] * 0.85
    return np.clip((a * (1 - take) + cv2.GaussianBlur(bed, (0, 0), 2 * k) * take) * 255 + 0.5, 0, 255).astype(np.uint8)


def invented(art, photo):
    """What is empty in the photo stays paper: a cloud, a splash, a bird that stands alone where the photo has nothing at all was made
    up by the model. Only marks that touch nothing else go."""
    H, W = art.shape[:2]
    k = 900 / max(H, W)
    size = (round(W * k), round(H * k))
    p = cv2.GaussianBlur((cv2.resize(photo, size, interpolation=cv2.INTER_AREA).astype(np.float32) @ GREY), (0, 0), 2)
    slope = np.hypot(cv2.Sobel(p, cv2.CV_32F, 1, 0), cv2.Sobel(p, cv2.CV_32F, 0, 1)) / 8
    empty = cv2.GaussianBlur(np.minimum(slope, 4), (0, 0), 5) < 0.55
    g = cv2.GaussianBlur(cv2.resize(art, size, interpolation=cv2.INTER_AREA).astype(np.float32) @ GREY, (0, 0), 1)
    marks = cv2.morphologyEx((g < np.percentile(g, 97) - 5).astype(np.uint8), cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
    n, parts, st, _ = cv2.connectedComponentsWithStats(marks)
    alone = np.bincount(parts.ravel(), empty.ravel().astype(np.float64), n) / np.maximum(st[:, 4], 1) > 0.9
    alone[0] = False
    # splashes: round dark dots, where the photo has no dark dot
    around = cv2.medianBlur(g.astype(np.uint8), 41).astype(np.float32)
    dots = cv2.morphologyEx(255 - g, cv2.MORPH_TOPHAT, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (19, 19))) > 24
    seen = cv2.morphologyEx(255 - p, cv2.MORPH_TOPHAT, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (19, 19))) > 22
    m, spots, box, _ = cv2.connectedComponentsWithStats(dots.astype(np.uint8))
    wide, high, area = box[:, 2], box[:, 3], box[:, 4]
    there = np.bincount(spots.ravel(), seen.ravel().astype(np.float64), m) / np.maximum(area, 1)
    ring = np.bincount(spots.ravel(), around.ravel(), m) / np.maximum(area, 1)  # in the dark nobody sees them
    splash = (np.maximum(wide, high) < 17) & (np.minimum(wide, high) * 1.8 > np.maximum(wide, high)) & (area > 0.5 * wide * high)
    splash &= (there < 0.3) & (ring > 150)
    splash[0] = False
    fleck = cv2.GaussianBlur(cv2.dilate(splash[spots].astype(np.float32), np.ones((7, 7), np.uint8)), (0, 0), 1)
    fleck = cv2.resize(fleck, (W, H), interpolation=cv2.INTER_LINEAR)[..., None]
    calm = cv2.resize(
        cv2.medianBlur(cv2.resize(art, size, interpolation=cv2.INTER_AREA), 41), (W, H), interpolation=cv2.INTER_LINEAR
    )
    art = art * (1 - fleck) + calm * fleck
    out = cv2.GaussianBlur(cv2.dilate(alone[parts].astype(np.float32), np.ones((9, 9), np.uint8)), (0, 0), 2)
    out = cv2.resize(out, (W, H), interpolation=cv2.INTER_LINEAR)[..., None]
    white = cv2.resize(art, size, interpolation=cv2.INTER_AREA)[(marks == 0) & empty]
    paper = np.median(white, axis=0).astype(np.float32) if len(white) else np.full(3, 255, np.float32)
    return np.clip(art * (1 - out) + paper * out + 0.5, 0, 255).astype(np.uint8)


def pure_ink(art):
    """Ink has five colours, all of them black. The model adds blue eyes and orange rocks: they become ink with a breath of
    colour. Cinnabar, a crane's crown, a lantern, stays."""
    a = art.astype(np.float32) / 255
    g = (a @ GREY)[..., None]
    red = smooth(0.22, 0.38, a[..., 0] - np.maximum(a[..., 1], a[..., 2]))[..., None]
    hint = (a - g) * 0.22
    hint *= np.minimum(1, 0.022 / (np.abs(hint).max(2, keepdims=True) + 1e-6))  # a breath, however blue the eye was
    return np.clip((g + hint * (1 - red) + (a - g) * red) * 255 + 0.5, 0, 255).astype(np.uint8)


def sky(soft, mag):
    h, w = soft.shape[:2]
    k = 420 / max(h, w)
    t = cv2.resize(soft, None, fx=k, fy=k, interpolation=cv2.INTER_AREA)
    e = cv2.resize(mag, (t.shape[1], t.shape[0]), interpolation=cv2.INTER_AREA)
    e = cv2.GaussianBlur(np.minimum(e, np.percentile(e, 97)), (0, 0), 1.6)
    busy = (e > 0.22 * np.percentile(e, 92)).astype(np.uint8)
    busy = cv2.morphologyEx(
        busy, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (13, 13))
    )  # a ridge that fades for a moment is still a ridge
    hh, ww = t.shape[:2]
    lab = cv2.cvtColor(t, cv2.COLOR_RGB2LAB)
    got = np.zeros((hh, ww), np.uint8)
    for x in range(2, ww, max(4, ww // 60)):
        if busy[1, x] or got[1, x]:
            continue
        m = np.pad(busy, 1)
        cv2.floodFill(
            lab.copy(),
            m,
            (x, 1),
            0,
            (17, 12, 14),
            (30, 12, 14),
            4 | (2 << 8) | cv2.FLOODFILL_MASK_ONLY | cv2.FLOODFILL_FIXED_RANGE,
        )
        got |= (m[1:-1, 1:-1] == 2).astype(np.uint8)
    got = cv2.morphologyEx(got, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
    # a cloud that the flood went round is sky too
    n, parts, st, _ = cv2.connectedComponentsWithStats(1 - got)
    tone = lab.astype(np.float32)
    around = (
        cv2.GaussianBlur(tone * got[..., None], (0, 0), 9)
        / np.maximum(cv2.GaussianBlur(got.astype(np.float32), (0, 0), 9), 1e-3)[..., None]
    )
    for i in range(1, n):
        _, y, _, bh, area = st[i]
        if area < 0.03 * got.size and y + bh < 0.5 * hh and np.abs(tone - around)[parts == i].mean() < 9:
            got[parts == i] = 1
    if got.mean() < 0.02:
        return np.zeros((h, w), np.float32)
    # a clean edge along a roof or a ridge; where nothing marks the border, a long fade
    open_ = (cv2.dilate(got, np.ones((3, 3), np.uint8)) > got) & (cv2.dilate(busy, np.ones((9, 9), np.uint8)) == 0)
    away = cv2.distanceTransform((~open_).astype(np.uint8), cv2.DIST_L2, 5) if open_.any() else np.full((hh, ww), 999, np.float32)
    got = smooth(0.25, 0.85, cv2.GaussianBlur(got.astype(np.float32), (0, 0), 1.1)) * smooth(0, 0.11 * hh, away)
    got = cv2.resize(cv2.GaussianBlur(got, (0, 0), 0.8), (w, h), interpolation=cv2.INTER_LINEAR)
    return 0.985 * np.clip(got, 0, 1)


# ---------------------------------------------------------------- strokes


def clean_sky(a, rough):
    """The border of the sky at full size: near it, a point is sky when it has the colour of the sky beside it. Keeps thin
    spires and masts, and leaves no dark rim along a roof at night."""
    if rough.max() < 0.5:
        return rough
    h, w = rough.shape
    lab = cv2.cvtColor(cv2.GaussianBlur(a, (0, 0), 0.8), cv2.COLOR_RGB2LAB).astype(np.float32)
    sure = (rough > 0.9).astype(np.float32)
    r = max(h, w) * 0.02
    n = cv2.GaussianBlur(sure, (0, 0), r)
    mean = cv2.GaussianBlur(lab * sure[..., None], (0, 0), r) / np.maximum(n, 1e-3)[..., None]
    far = np.linalg.norm((lab - mean) * np.array([0.8, 1.2, 1.2], np.float32), axis=2)
    spread = np.median(far[sure > 0]) if sure.any() else 5
    like = smooth(13 + 2 * spread, 6 + 1.5 * spread, far)
    near = smooth(0.02, 0.10, n)  # how much sky is close by
    hard = cv2.GaussianBlur(np.abs(rough - 0.5) * 2, (0, 0), 2)  # a long fade stays a fade
    edge = np.where((cv2.dilate((rough > 0.9).astype(np.uint8), np.ones((25, 25), np.uint8)) > 0) & (hard > 0.1), 1, 0)
    edge = cv2.GaussianBlur(edge.astype(np.float32), (0, 0), 3)
    return np.clip(rough * (1 - edge) + like * near * edge, 0, 1)


def trace(edges, shortest):
    """Thin edges as long paths, the way a hand would draw them: on through crossings, as straight ahead as possible."""
    h, w = edges.shape
    left = edges > 0
    ring = [(-1, 0), (0, 1), (1, 0), (0, -1), (-1, -1), (-1, 1), (1, 1), (1, -1)]
    left[0] = left[-1] = left[:, 0] = left[:, -1] = False
    mine = left.copy()

    def walk(y, x):
        path, dy, dx = [], 0.0, 0.0
        while True:
            best = None
            for j, i in ring:
                if mine[y + j, x + i]:
                    score = (j * dy + i * dx) / (1.414 if j and i else 1)
                    if best is None or score > best[0]:
                        best = (score, j, i)
            if best is None or (len(path) > 6 and best[0] < -0.2):
                return path
            _, j, i = best
            y, x = y + j, x + i
            mine[y, x] = False
            path.append((x, y))
            dy, dx = 0.75 * dy + 0.25 * j, 0.75 * dx + 0.25 * i

    paths = []
    for y, x in zip(*np.nonzero(left)):
        if not mine[y, x]:
            continue
        mine[y, x] = False
        one = walk(y, x)
        p = one[::-1] + [(x, y)] + walk(y, x)
        if len(p) >= shortest:
            paths.append(np.array(p, np.float32))
    return paths


def ease(p, s):
    """A path without the steps of the pixels."""
    if len(p) < 5:
        return p
    k = cv2.getGaussianKernel(int(s * 3) * 2 + 1, s).astype(np.float32)
    m = len(k) // 2
    q = np.concatenate([2 * p[:1] - p[m:0:-1], p, 2 * p[-1:] - p[-2 : -m - 2 : -1]]) if len(p) > m + 1 else None
    if q is None:
        return ease(p, s / 2) if s > 1 else p
    return np.stack([np.convolve(q[:, i], k[:, 0], "valid") for i in (0, 1)], 1).astype(np.float32)


SUB = 16  # cv2 draws with fractions of a pixel


def line_work(h, w, paths, width, weight, rng, dry=0.25):
    """Brush lines: each begins with a press, thins, swells where the hand turns, and lifts off. weight(x, y) is the ink."""
    out = np.zeros((h, w), np.float32)
    for p in paths:
        p = ease(p, 2.5)
        step = max(1, int(len(p) / 400))
        p = p[::step]
        n = len(p)
        t = np.linspace(0, 1, n)
        long_ = min(1, n * step / 160)
        press = (0.62 + 0.38 * np.sin(t * np.pi * rng.uniform(0.7, 1.4) + rng.uniform(0, 1.0))) * (
            smooth(0, 0.05 + 4 / n, t + 0.02) * smooth(1.0, 0.72, t) * 0.85 + 0.15
        )
        press *= 0.55 + 0.45 * long_
        wob = np.interp(t, np.linspace(0, 1, max(3, n // 30)), rng.uniform(0.75, 1.15, max(3, n // 30)))
        ws = np.maximum(width * press * wob, 0.5)
        ink = weight(p) * (0.75 + 0.25 * wob)
        lift = np.interp(t, np.linspace(0, 1, max(3, n // 14)), rng.random(max(3, n // 14)))
        ink = np.where((lift < dry) & (t > 0.35), ink * 0.35, ink)
        q = np.round(p * SUB).astype(int)
        for i in range(n - 1):
            c = float(ink[i])
            if c > 0.04:
                cv2.line(out, tuple(map(int, q[i])), tuple(map(int, q[i + 1])), c, max(1, round(float(ws[i]))), cv2.LINE_AA, 4)
    return out


# ---------------------------------------------------------------- the painting


def way(g, s, r):
    """The direction shapes run in, as a field of unit vectors. Where nothing is marked, it is that of the clear edges nearby."""
    G = lambda v, q: cv2.GaussianBlur(v, (0, 0), q)
    x, y = cv2.Sobel(G(g, s), cv2.CV_32F, 1, 0), cv2.Sobel(G(g, s), cv2.CV_32F, 0, 1)
    xx, yy, xy = G(x * x, r), G(y * y, r), G(x * y, r)
    for q in (r * 2.5, r * 6):
        e = xx + yy
        weak = np.exp(-e / (np.percentile(e, 60) + 1e-9)).astype(np.float32)
        xx, yy, xy = xx + weak * G(xx, q), yy + weak * G(yy, q), xy + weak * G(xy, q)
    ang = 0.5 * np.arctan2(2 * xy, xx - yy) + np.pi / 2
    return np.cos(ang).astype(np.float32), np.sin(ang).astype(np.float32)


def follow(v, tx, ty, n, step=1.0):
    """An image averaged along a field of directions: grain becomes hairs of a brush, a row of dots becomes a line."""
    h, w = v.shape
    ys, xs = np.mgrid[0:h, 0:w].astype(np.float32)
    total, weight = v.astype(np.float32), 1.0
    at = lambda m, x, y, how: cv2.remap(m, x, y, how, borderMode=cv2.BORDER_REPLICATE)
    for sign in (-1, 1):
        x, y, dx, dy = xs.copy(), ys.copy(), tx * sign, ty * sign
        for i in range(1, n + 1):
            x += dx * step
            y += dy * step
            p, q = at(tx, x, y, cv2.INTER_NEAREST), at(ty, x, y, cv2.INTER_NEAREST)
            same = np.where(p * dx + q * dy < 0, -1, 1).astype(np.float32)
            dx, dy = p * same, q * same
            k = float(np.exp(-2 * i * i / (n * n)))
            total = total + k * at(v, x, y, cv2.INTER_LINEAR)
            weight += k
    return (total / weight).astype(np.float32)


def flow_lines(L, tx, ty, on, press, kinds):
    """What is darker than both its sides, all along: the lines a hand would draw. Also how long each one is."""
    G = lambda v, q: cv2.GaussianBlur(v, (0, 0), q)
    line = np.zeros_like(L)
    for s, n, lo, hi in kinds:
        v = np.clip(follow(G(L, s * 1.6) - G(L, s), tx, ty, n), 0, None)
        line = np.maximum(line, smooth(lo, hi, v / (np.percentile(v[on], 95) + 1e-6) * press))
    _, parts, st, _ = cv2.connectedComponentsWithStats((line > 0.25).astype(np.uint8), connectivity=8)
    size = np.hypot(st[:, 2], st[:, 3]).astype(np.float32)
    size[0] = 999
    return line.astype(np.float32), size[parts]


def ink_work(G1, there, shape, rng, closeup):
    """The ink painting: pale washes first, then the side of a dry brush dragged along the shapes, then lines. G1: the photo in grey."""
    h, w = G1.shape
    G = lambda v, q: cv2.GaussianBlur(v, (0, 0), q)
    on = there > 0.6 if (there > 0.6).mean() > 0.01 else np.ones((h, w), bool)
    # a painter sees into the shadows: a large dark mass is opened up, the small darks in it stay
    near = cv2.createCLAHE(2.0, (6, 6)).apply((np.clip(G1, 0, 1) * 255).astype(np.uint8)).astype(np.float32) / 255
    g = 0.55 * G1 + 0.45 * near
    g = g + 0.55 * np.clip(0.40 - G(g, 60), 0, 1)
    lo, hi = np.percentile(g[on], (2, 97))
    L = np.clip((g - lo) / (hi - lo + 1e-6), 0, 1).astype(np.float32)
    tx, ty = way(L, 1.4, 3.5)
    bx, by = way(L, 3, 14)
    tone = cv2.bilateralFilter(follow(cv2.bilateralFilter(L, 0, 0.12, 5), tx, ty, 6), 0, 0.08, 5)
    have = np.sort(G(tone, 3)[on][::17])
    tone = 0.55 * np.interp(tone, have, np.linspace(0, 1, len(have))).astype(np.float32) + 0.45 * tone

    # a wall of stones, a wood, has edges in every direction: the brush says it in a few masses, not stone by stone
    x, y = cv2.Sobel(G(L, 1.4), cv2.CV_32F, 1, 0), cv2.Sobel(G(L, 1.4), cv2.CV_32F, 0, 1)
    xx, yy, xy = G(x * x, 14), G(y * y, 14), G(x * y, 14)
    rough = smooth(0.62, 0.30, np.hypot(xx - yy, 2 * xy) / (xx + yy + 1e-6)) * smooth(0.004, 0.02, xx + yy) * (not closeup)
    rough = G(rough, 8)
    mass = cv2.medianBlur((G(tone, 3) * 255).astype(np.uint8), 31).astype(np.float32) / 255
    mass = np.where(np.abs(tone - mass) > 0.34, tone, mass)  # a window, a door is no stone
    tone = tone + (cv2.bilateralFilter(mass, 0, 0.15, 4) - tone) * 0.75 * rough

    def drag(size, n):
        v = follow(noise(h, w, size, rng, 2), bx, by, n, 1.6)
        some = np.sort(v[::7, ::7].ravel())
        return np.interp(v, some, np.linspace(0, 1, some.size)).astype(np.float32)

    hair, tuft, pool = drag(3.2, 22), drag(9, 20), noise(h, w, 150, rng)
    wob = (noise(h, w, 40, rng) - 0.5) * 0.16
    wide = G(tone, 2.5)

    def wash(level, edge):
        m = smooth(level + edge, level - edge, wide + wob * 0.7 + (tuft - 0.5) * 0.06)
        return m * (0.65 + 0.7 * pool) + 0.8 * np.clip(m - G(m, 6), 0, 1) + 0.4 * np.clip(m - G(m, 2), 0, 1)

    D = 0.10 * wash(0.66, 0.10) + 0.16 * wash(0.46, 0.06) + 0.30 * wash(0.26, 0.05)
    # the darker it is, the more hairs touch the paper
    dry = smooth(-0.05, 0.07, smooth(0.62, 0.02, tone) * 1.02 - 0.10 - 0.6 * hair - 0.4 * tuft)
    act = G(np.hypot(cv2.Sobel(G(L, 2), cv2.CV_32F, 1, 0), cv2.Sobel(G(L, 2), cv2.CV_32F, 0, 1)), 16)
    dry = dry * np.maximum(
        smooth(0.018, 0.060, act), smooth(0.20, 0.08, G(tone, 8))
    )  # no strokes where there is nothing to follow
    D += dry * (0.20 + 0.85 * smooth(0.42, 0.0, tone)) * (0.6 + 0.8 * pool)
    D += 0.8 * smooth(0.16, 0.05, tone + wob * 0.3) * (0.45 + 0.55 * smooth(0.9, 0.5, hair))

    press = 0.6 + 0.8 * noise(h, w, 70, rng)
    line, size = flow_lines(L, tx, ty, on, press, ((1.5, 9, 0.50, 1.15), (3.2, 12, 0.65, 1.5)))
    close = smooth(0.62, 0.15, G(tone, 12))  # far and pale: thin ink. Near and dark: full ink
    whole = np.maximum(smooth(10, 34, size), 0.8 * close * (1 - rough)) * (
        1 - 0.8 * rough * smooth(150, 70, size)
    )  # a dash that belongs to nothing is texture
    line = line * cv2.erode(whole.astype(np.float32), np.ones((3, 3), np.uint8)) * (0.42 + 0.66 * close)
    if shape is not None:  # the outline of the figure is always drawn
        rim = cv2.morphologyEx((shape > 0.5).astype(np.uint8), cv2.MORPH_GRADIENT, np.ones((3, 3), np.uint8)).astype(np.float32)
        line = np.maximum(line, smooth(0.12, 0.45, follow(G(rim, 1.3), tx, ty, 6)) * (0.35 + 0.6 * noise(h, w, 50, rng)))
    # wet in wet: the darks bleed into the damp paper beside them
    D += 0.55 * np.clip(G(np.clip(D, 0, 1.6), 16) - D, 0, 1) * smooth(0.35, 0.65, noise(h, w, 110, rng))
    D += 0.10 * G(np.clip(D, 0, 1.2), 30)
    if not closeup:
        D += haze(line, G(D, 6), L) * 0.34 * (0.65 + 0.7 * pool) * smooth(0.2, 0.8, there)
        # still water, an empty sky: where there is nothing to see, nothing is painted
        D *= 1 - 0.95 * smooth(0.050, 0.018, act) * smooth(0.22, 0.42, G(tone, 8))
    D += line * (1 + 0.25 * (hair - 0.5))
    # in a black mass the form is drawn by what is left out: an arm before a head, a fold, a branch is a pale line
    local = L - G(L, 12)
    local = np.clip(0.5 + local / (4 * np.sqrt(G(local * local, 20)) + 0.05), 0, 1)
    left, long_ = flow_lines(1 - local, tx, ty, on, press, ((1.6, 9, 0.75, 1.5),))
    D *= 1 - 0.72 * left * smooth(16, 40, long_) * smooth(0.9, 1.5, G(D, 5)) * (1 - 0.6 * rough)
    return D * (1 - 0.7 * smooth(0.06, 0.2, L - G(L, 9)) * smooth(0.35, 0.6, L)) * 1.05


def haze(lines, laid, L):
    """A far mountain nearly as pale as the sky: one thin wash along its ridge line, on the darker side only, melting away."""
    G = lambda v, r: cv2.GaussianBlur(v, (0, 0), r)
    # two wide blurs, so done on a small copy
    h, w = L.shape
    t = cv2.resize(L, (w // 4, h // 4), interpolation=cv2.INTER_AREA)
    near = cv2.resize(np.clip(lines, 0, 1), (w // 4, h // 4), interpolation=cv2.INTER_AREA)
    near = np.maximum(smooth(0.004, 0.03, G(near, 14)), 0.8 * smooth(0.002, 0.016, G(near, 30)))
    side = cv2.resize(near * smooth(0.0, 0.035, G(t, 22) - G(t, 1.2)), (w, h), interpolation=cv2.INTER_CUBIC)
    return np.clip(side, 0, 1) * np.clip(1 - laid / 0.25, 0, 1)


def paint(photo, style, seed=7, closeup=False):
    if style in OVER_INK:
        return OVER_INK[style](paint(photo, "ink", seed, closeup), photo, seed, closeup, own=True)
    rng = np.random.default_rng(seed)
    H, W = photo.shape[:2]
    k = 1600 / max(H, W)
    a = cv2.resize(
        photo, (max(16, round(W * k)), max(16, round(H * k))), interpolation=cv2.INTER_AREA if k < 1 else cv2.INTER_CUBIC
    )
    h, w = a.shape[:2]
    G = lambda x, s: cv2.GaussianBlur(x, (0, 0), s)
    f = a.astype(np.float32) / 255
    raw = G(f @ GREY, 1.2)
    mag = np.hypot(cv2.Sobel(G(raw, 1.2), cv2.CV_32F, 1, 0), cv2.Sobel(G(raw, 1.2), cv2.CV_32F, 0, 1))
    shape = None
    if closeup:
        say = G(np.minimum(mag, np.percentile(mag, 98)), 14)
        shape = cut_out(a, smooth(0.10, 0.55, say / (np.percentile(say, 92) + 1e-6)))
        # the colour just inside the edge, pushed outwards: the edge itself is half background
        sure = smooth(0.90, 0.99, shape)[..., None]
        load = G(sure[..., 0], 9)[..., None]
        near = G(f * sure, 9) / np.maximum(load, 1e-4)
        near = near + (f - near) * smooth(0.04, 0.004, load)
        f = f * sure + np.clip(near, 0, 1) * (1 - sure)
        there = body = smooth(0.30, 0.70, shape)
        f = f * body[..., None] + 1 - body[..., None]
    soft = flat_areas(flat_areas(f, 7), 5)
    if not closeup:
        bare = clean_sky(a, sky(soft, mag))
        there = 1 - bare
        shape = subject(a)
        if shape is not None:  # paper is left round the figure, so that it stands clear of what is behind it
            figure = smooth(0.35, 0.65, shape)
            there = there * (1 - 0.80 * np.clip(G(figure, 20) * 2.2, 0, 1) * (1 - figure))
            soft = soft * (1 - figure[..., None]) + flat_areas(f, 3) * figure[..., None]
    grey = soft @ GREY
    on = there > 0.6 if (there > 0.6).mean() > 0.01 else np.ones((h, w), bool)
    night = np.median(grey[on]) < 0.30
    if night:  # a painter does not paint the darkness, only what is seen in it
        up = lambda v: np.clip(v, 0, 1) ** 0.62
        soft, f = up(soft), up(f)
        grey = soft @ GREY
    lo, hi = np.percentile(grey[on], (2, 96))
    L = np.clip((grey - lo) / (hi - lo + 1e-6), 0, 1)
    G1 = f @ GREY

    def at(field, p):
        return field[np.clip(p[:, 1], 0, h - 1).astype(int), np.clip(p[:, 0], 0, w - 1).astype(int)]

    # ---- what is drawn: long edges only. A stone, a leaf, a speck is texture and belongs to the washes
    fine = {"gongbi": 1.2, "ink": 1.5, "mogu": 1.4}[style]
    base = cv2.bilateralFilter((0.5 * G1 + 0.5 * grey).astype(np.float32), 0, 0.10, 4)

    e8 = (np.clip(G(base, fine), 0, 1) * 255).astype(np.uint8)
    g = np.hypot(cv2.Sobel(e8, cv2.CV_32F, 1, 0), cv2.Sobel(e8, cv2.CV_32F, 0, 1))
    top = np.percentile(g[on], 93)
    edges = cv2.Canny(e8, max(10, 0.42 * top), max(24, 1.05 * top))
    if not closeup:  # a wall of stones is one wall: keep what is still an edge from further away
        far8 = (np.clip(G(cv2.medianBlur((grey * 255).astype(np.uint8), 9).astype(np.float32) / 255, 2.0), 0, 1) * 255).astype(
            np.uint8
        )
        g2 = np.hypot(cv2.Sobel(far8, cv2.CV_32F, 1, 0), cv2.Sobel(far8, cv2.CV_32F, 0, 1))
        edges[cv2.dilate(g2, np.ones((5, 5), np.uint8)) < 0.45 * np.percentile(g2[on], 90)] = 0
    edges[there < 0.35] = 0
    if not closeup:  # a ridge against the light is one line from end to end
        border = cv2.Canny((bare < 0.5).astype(np.uint8) * 255, 50, 100) > 0
        sharp = cv2.dilate(mag, np.ones((9, 9), np.uint8)) > np.percentile(mag, 80)
        n, parts, st, _ = cv2.connectedComponentsWithStats((border & sharp).astype(np.uint8), connectivity=8)
        ridge = np.isin(parts, np.flatnonzero(st[:, 2] > 0.08 * w)) & (parts > 0)
        edges[cv2.dilate(ridge.astype(np.uint8), np.ones((11, 11), np.uint8)) > 0] = 0
        edges[ridge] = 255
    if shape is not None:  # the outline of the figure is always drawn
        rim = cv2.morphologyEx((shape > 0.5).astype(np.uint8), cv2.MORPH_GRADIENT, np.ones((3, 3), np.uint8))
        edges[cv2.dilate(rim, np.ones((9, 9), np.uint8)) > 0] = 0
        edges[cv2.Canny((shape > 0.5).astype(np.uint8) * 255, 50, 100) > 0] = 255
    busy = G((edges > 0).astype(np.float32), 22)  # a wall of rough stone: only long lines are drawn there
    rough = smooth(0.06, 0.12, busy) * (1 if style != "mogu" else 0)
    paths = [
        p
        for p in trace(edges, 16 if closeup else 26)
        if closeup
        or len(p) < (1.45 if style == "gongbi" else 9) * np.hypot(*np.ptp(p, axis=0))
        and np.hypot(*np.ptp(p, axis=0)) > (48 if style == "gongbi" else 24) + 110 * at(rough, p).mean()
        or (shape is not None and at(shape, p).mean() > 0.2)
    ]  # a small ring is a stone or a leaf
    force = np.clip(G(g, 2) / (1.6 * top + 1e-6), 0, 1)
    if shape is not None:
        force = np.maximum(force, smooth(0.02, 0.2, G(rim.astype(np.float32), 2)))

    foot = np.ones((h, w), np.float32)
    if closeup and shape[-6:].mean() > 0.05:
        low = np.mgrid[0:h, 0:w][0].astype(np.float32) / h + (noise(h, w, 90, rng) - 0.5) * 0.25
        foot = 1 - smooth(0.82, 0.99, low)

    # ---- washes: each one a puddle with a soft wobbling edge, its pigment gathered at the rim
    wob = (noise(h, w, 60, rng) - 0.5) * 0.14 + (noise(h, w, 14, rng, 2) - 0.5) * 0.03
    water = 0.72 + 0.56 * noise(h, w, 190, rng)
    grain = 1 + (noise(h, w, 2.2, rng, 2) - 0.5) * 0.20
    calm = G(L, 5 if closeup else 7)  # what is busy in the photo is one quiet tone in a wash
    calm = cv2.medianBlur((calm * 255).astype(np.uint8), 21).astype(np.float32) / 255

    def wash(level, amount, edge, rim=0.8, tone=calm):
        m = smooth(level + edge, level - edge, tone + wob)
        pool = np.clip(m - G(m, 7), 0, 1) * 1.6 + np.clip(m - G(m, 2.5), 0, 1) * 0.7
        return amount * (m * water + rim * pool)

    if style == "ink":
        ink = ink_work(G1, there, shape, rng, closeup) * grain * there
        D = ink[..., None] * np.array([1.0, 0.98, 0.95], np.float32)
    else:
        # colour itself, thinner than in the photo. Fine line: pale layers that fade away from crisp lines. Boneless: wet, rich
        # colour that pools, and no line at all
        fine_line = style == "gongbi"
        c = (
            soft
            if closeup
            else cv2.pyrMeanShiftFiltering((np.clip(soft, 0, 1) * 255).astype(np.uint8), 14, 26).astype(np.float32) / 255
        )
        c = np.maximum(c / (c.max(2, keepdims=True) + 1e-3), 0)
        c = c.mean(2, keepdims=True) + (c - c.mean(2, keepdims=True)) * (1.05 if not fine_line else 0.80 if closeup else 0.60)
        white = smooth(0.62, 0.80, grey) * smooth(0.30, 0.16, soft.max(2) - soft.min(2))  # white feathers, white walls
        if closeup:  # white feathers over grass are white, not green
            greenish = soft[..., 1] - np.maximum(soft[..., 0], soft[..., 2])
            white = np.maximum(
                white, smooth(0.42, 0.62, grey) * smooth(-0.03, 0.0, greenish) * smooth(0.50, 0.30, soft.max(2) - soft.min(2))
            )
        c = c + (1 - c) * 0.75 * white[..., None]
        tone = L if closeup else calm
        depth = (
            0.14 * wash(0.85, 1, 0.16, 0.4, tone)
            + 0.20 * wash(0.60, 1, 0.14, 0.4, tone)
            + 0.32 * wash(0.34, 1, 0.12, 0.4, tone)
            + 0.45 * wash(0.15, 1, 0.07, 0.4, tone)
        )
        even = 0.75 + 0.25 * water if fine_line else water**1.6
        D = -np.log(np.clip(c, 0.12, 1)) * (0.46 if fine_line else 0.86) * even[..., None]
        D += (depth * (0.42 if fine_line else 0.80))[..., None]
        if fine_line:  # a black neck, a black tail, a dark stripe is black in a fine line painting too
            black = smooth(0.30, 0.12, G(f @ GREY, 1.0)) * (shape if shape is not None else 0)
            D += (black * 1.1)[..., None]
        if fine_line:
            drawn = line_work(h, w, paths, 2.4, lambda p: 0.40 + 0.75 * at(force, p), rng, dry=0.06)
            if not closeup:  # grass, windows, branches: finer lines, along what is there
                near = cv2.createCLAHE(2.0, (6, 6)).apply((np.clip(G1, 0, 1) * 255).astype(np.uint8)).astype(np.float32) / 255
                tx, ty = way(near, 1.4, 3.5)
                thin, size = flow_lines(near, tx, ty, on, 0.6 + 0.8 * noise(h, w, 70, rng), ((1.3, 9, 0.55, 1.5),))
                far = smooth(0.75, 0.30, calm)  # in the pale distance there are fewer and paler ones
                drawn = np.maximum(drawn, thin * smooth(16, 44, size) * (0.12 + 0.68 * far))
            close = np.clip(G(np.minimum(drawn, 1), 12) * 3.2, 0, 1.2)  # fenran: the colour is deep at the line and fades from it
            D *= (0.72 + 0.62 * close)[..., None]
        else:
            D = cv2.bilateralFilter(D.astype(np.float32), 0, 0.35, 6)  # no fur, no veins: only where one colour meets the next
            D = 1.5 * (1 - np.exp(-D / 1.5))
            D += np.clip(D - G(D, 7), 0, 1) * 1.6  # the rim where a wet colour stopped
        D *= (grain * there)[..., None]
        if fine_line:
            D += (np.minimum(drawn, 1.2) * (0.15 + 0.85 * there))[..., None] * np.array([0.86, 0.95, 1.0], np.float32)
    D *= foot[..., None]
    if closeup:
        D *= smooth(0.02, 0.35, shape)[..., None]
    D = cinnabar(D, a, shape, G)
    out = np.exp(-G(D.astype(np.float32), 0.6)) * 255
    return np.clip(cv2.resize(out, (W, H), interpolation=cv2.INTER_CUBIC), 0, 255).astype(np.uint8)


def cinnabar(D, a, shape, G):
    """A little red on the figure (a crane's crown) stays red, as a painter would touch it at the end."""
    if shape is None:
        return D
    p = a.astype(np.float32) / 255
    red = smooth(0.08, 0.24, G(p[..., 0] - np.maximum(p[..., 1], p[..., 2]), 1.2)) * smooth(0.08, 0.35, G(shape, 5))
    if not 0 < red.mean() < 0.06 * max(shape.mean(), 1e-6):
        return D
    return D * (1 - 0.8 * red[..., None]) + red[..., None] * np.array([0.25, 1.5, 1.6], np.float32)


def open_sky(drawn, gap=7, bare=0.045, around=False):
    """The bare paper of a painting that can be reached from its upper edge (around: from any edge); a gap in a line is not a way in."""
    free = (cv2.GaussianBlur(drawn, (0, 0), 1.5) < bare).astype(np.uint8)
    disc = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (gap, gap))
    _, parts = cv2.connectedComponents(cv2.erode(free, disc))
    top = np.unique(parts[:6])
    if around:
        top = np.unique(np.concatenate([top, *map(np.unique, (parts[-6:], parts[:, :6], parts[:, -6:]))]))
    got = cv2.dilate(np.isin(parts, top[top > 0]).astype(np.uint8), disc) * free
    return cv2.GaussianBlur(got.astype(np.float32), (0, 0), 1.5)


def tint(ink, photo, seed=7, closeup=False, own=False):
    """Qianjiang, ink and light colour: the ink painting comes first, then thin washes over it. Ochre on what is warm in the photo, indigo
    on what is cool, and sap green, which is indigo with a little yellow, on leaves. ink: a painting on white, lined up with the photo."""
    rng = np.random.default_rng(seed)
    H, W = photo.shape[:2]
    k = 1000 / max(H, W)
    a = cv2.resize(photo, None, fx=k, fy=k, interpolation=cv2.INTER_AREA if k < 1 else cv2.INTER_CUBIC)
    h, w = a.shape[:2]
    G = lambda v, r: cv2.GaussianBlur(v, (0, 0), r)
    f = cv2.pyrMeanShiftFiltering(a, 12, 28).astype(np.float32) / 255
    if np.median(f) < 0.30:
        f = f**0.62
    g = G(f @ GREY, 1.2)
    mag = np.hypot(cv2.Sobel(g, cv2.CV_32F, 1, 0), cv2.Sobel(g, cv2.CV_32F, 0, 1))
    if closeup:  # only the subject takes colour
        there = smooth(0.55, 0.95, G(cut_out(a, mag / (np.percentile(mag, 99) + 1e-6)), 4))
    else:
        air = clean_sky(a, sky(f, mag))
        there = 1 - air
    drawn = cv2.resize((255 - ink @ GREY).astype(np.float32) / 255, (w, h), interpolation=cv2.INTER_AREA)
    # the painting has its own outlines: paper that can be reached from the edge of the sheet takes no colour, whatever the photo has there
    paper = open_sky(drawn, gap=13 if closeup else 7, bare=0.10 if own else 0.045, around=True)
    if (
        own and not closeup
    ):  # the built-in painter leaves white walls open too: a sheet of paper is calm in the photo, a wall is not
        m, parts, st, _ = cv2.connectedComponentsWithStats((paper > 0.5).astype(np.uint8))
        busy = G(mag, 6) / (np.percentile(mag, 90) + 1e-6) > 0.30
        share = np.bincount(parts.ravel(), busy.ravel().astype(np.float64), m) / np.maximum(st[:, 4], 1)
        wall = cv2.dilate((share > 0.45)[parts].astype(np.uint8) * (parts > 0).astype(np.uint8), np.ones((5, 5), np.uint8))
        paper = paper * (1 - G(wall.astype(np.float32), 1.5))
    there = there * (1 - paper)
    if own:  # colour goes where there is ink, not over water that was left bare
        there = there * smooth(0.03, 0.12, G(drawn, 12))
    grey, top = f @ GREY, f.max(2) + 0.05
    strong = (f.max(2) - f.min(2)) / top  # how much colour there is at all
    temp = (f[..., 0] - f[..., 2]) / top
    most = (
        np.clip(np.percentile(temp[there > 0.5], 85), 0.08, 0.19) if (there > 0.5).any() else 0.19
    )  # grey wood is warm too, for a grey day
    leaf = smooth(0.0, 0.10, (f[..., 1] - np.maximum(f[..., 0], f[..., 2])) / top)
    wet = noise(h, w, 90, rng) - 0.5
    # a large bare wall takes less than a corner full of strokes; the paper has to breathe
    full = 0.45 + 0.55 * smooth(0.02, 0.22, G(drawn, 48))

    def puddle(m, soft):  # a few puddles with soft edges, deeper where they end: not a copy of the photo
        p = smooth(0.22, 0.80, G(m, soft) + 0.16 * wet)
        _, parts, st, _ = cv2.connectedComponentsWithStats((p > 0.25).astype(np.uint8))
        lone = (st[:, 4] < 0.0012 * h * w) & (not closeup)
        lone[0] = False
        few = cv2.dilate(lone[parts].astype(np.uint8), np.ones((9, 9), np.uint8)).astype(np.float32)
        p = G(p * (1 - few * (G(p, 40) < 0.10)), 1.0 + soft / 3)  # one dot of colour far from any other is a stain
        return (p * (0.72 + 0.9 * wet) + np.clip(p - G(p, 5), 0, 1) * 0.55) * full

    pale = smooth(0.97, 0.78, grey)
    seen = smooth(
        0.06, 0.20, G(mag, 12) / (np.percentile(mag, 90) + 1e-6)
    )  # muddy water without a mark on it is bare paper, not earth
    parts = (
        (puddle(smooth(0.24 * most, most, temp) * (1 if closeup else seen) * pale * (1 - leaf), 2.0), 0.80, [0.84, 0.64, 0.48]),
        (puddle(smooth(0.02, -0.16, temp) * smooth(0.10, 0.28, strong) * pale * (1 - leaf), 5.0), 0.75, [0.50, 0.68, 0.76]),
        (puddle(leaf * smooth(0.06, 0.20, strong) * pale, 4.0), 0.70, [0.60, 0.70, 0.52]),
    )
    D = sum((np.clip(p, 0, None) * much)[..., None] * -np.log(np.array(c, np.float32)) for p, much, c in parts)
    D = D * (there * (1 + (noise(h, w, 2.0, rng, 2) - 0.5) * 0.25))[..., None]
    D = cv2.resize(G(D.astype(np.float32), 0.8), (W, H), interpolation=cv2.INTER_CUBIC)
    base = cv2.resize(ink, (W, H), interpolation=cv2.INTER_CUBIC).astype(np.float32) / 255
    return np.clip(base**0.90 * np.exp(-np.clip(D, 0, None)) * 255, 0, 255).astype(np.uint8)


def hug(p, guide, r, eps):
    """A guided filter: p is soft inside a shape and stops where the guide has an edge."""
    mean = lambda v: cv2.boxFilter(v, -1, (2 * r + 1, 2 * r + 1))
    mg, mp = mean(guide), mean(p)
    k = (mean(guide * p) - mg * mp) / (mean(guide * guide) - mg * mg + eps)
    return np.clip(mean(k) * guide + mean(mp - k * mg), 0, None)


def mineral(ink, photo, seed=7, closeup=False, own=False):
    """Qinglu, blue and green. As in the Song workshops the ink painting comes first; over it an ochre ground, then malachite, then
    azurite, deepest right under each ridge and thinner on the way down. ink: a painting on white, lined up with the photo.
    own: it is by the built-in painter, whose lines have gaps and whose pale forms are paler."""
    rng = np.random.default_rng(seed)
    H, W = photo.shape[:2]
    k = 1200 / max(H, W)
    a = cv2.resize(photo, None, fx=k, fy=k, interpolation=cv2.INTER_AREA if k < 1 else cv2.INTER_CUBIC)
    h, w = a.shape[:2]
    G = lambda v, r: cv2.GaussianBlur(v, (0, 0), r)
    f = cv2.pyrMeanShiftFiltering(a, 12, 28).astype(np.float32) / 255
    if np.median(f) < 0.30:
        f = f**0.62
    g = G(f @ GREY, 1.2)
    mag = np.hypot(cv2.Sobel(g, cv2.CV_32F, 1, 0), cv2.Sobel(g, cv2.CV_32F, 0, 1))
    dark = cv2.resize((255 - ink @ GREY).astype(np.float32) / 255, (w, h), interpolation=cv2.INTER_AREA)
    if closeup:
        there = smooth(0.55, 0.95, G(cut_out(a, mag / (np.percentile(mag, 99) + 1e-6)), 4))
    else:
        # the sky lies above the first ridge; bare paper further down is mist, and mist has no edge
        free = open_sky(dark, bare=0.12 if own else 0.045)
        first = np.where(free.min(0) < 0.5, (free < 0.5).argmax(0), h).astype(np.float32)
        n = 31
        usual = np.median(np.lib.stride_tricks.sliding_window_view(np.pad(first, n, mode="edge"), 2 * n + 1), axis=1)
        first = np.where(first > usual + 12, usual, first)  # a gap in the line of a ridge
        above = G((np.arange(h, dtype=np.float32)[:, None] < first).astype(np.float32), 22)
        bare = free * smooth(0.12, 0.45, above)
        if own:  # where the photo has a clear skyline, that one counts
            air = clean_sky(a, sky(f, mag))
            line = (air < 0.5).argmax(0)
            clear = cv2.dilate(mag, np.ones((9, 1), np.uint8))[line, np.arange(w)] > np.percentile(mag, 80)
            clear = cv2.morphologyEx(clear.astype(np.uint8)[None], cv2.MORPH_CLOSE, np.ones((1, 61), np.uint8), borderValue=1)
            clear = cv2.morphologyEx(clear, cv2.MORPH_OPEN, np.ones((1, 161), np.uint8))[0]
            clear = np.clip(cv2.GaussianBlur(clear.astype(np.float32)[None], (0, 0), 12)[0] * 1.0, 0, 1)
            near = smooth(0.2, 0.9, cv2.GaussianBlur(above, (0, 0), sigmaX=60, sigmaY=1))  # it may not open at a gap either
            bare = air * clear + np.maximum(bare * near, air) * (1 - clear)
        there = 1 - bare
    body = smooth(0.012, 0.10, G(dark, 16)) * (0.18 + 0.82 * smooth(0.006, 0.045, G(dark, 2.5)))
    if own:
        body = np.maximum(body, 0.5 * G(there, 6) * (1 if closeup else smooth(0.75, 0.40, above)))  # nothing above the ridges
    guide = np.clip(1.4 * G(dark, 1.2), 0, 1) * 0.6 + (1 - g) * 0.4
    # every face of rock, as the lines and the darks part them, gets its own colour: deep at its top, thin at its foot
    m = G(dark, 3)
    _, seed_ = cv2.connectedComponents((m <= cv2.erode(m, np.ones((31, 31), np.uint8)) + 1e-6).astype(np.uint8))
    relief = cv2.cvtColor((np.clip(G(dark, 1.5) * 1.3, 0, 1) * 255).astype(np.uint8), cv2.COLOR_GRAY2BGR)
    face = cv2.watershed(relief, seed_.astype(np.int32))
    face = cv2.dilate(np.maximum(face, 0).astype(np.float32), np.ones((3, 3), np.uint8)).astype(
        np.int32
    )  # the borders themselves
    n = face.max() + 1
    ys = np.mgrid[0:h, 0:w][0].astype(np.float32)
    top = np.full(n, h, np.float32)
    foot = np.zeros(n, np.float32)
    np.minimum.at(top, face.ravel(), ys.ravel())
    np.maximum.at(foot, face.ravel(), ys.ravel())
    down = np.clip((ys - top[face]) / np.maximum(foot[face] - top[face], 24), 0, 1)
    # the whole slope does the same: from each ridge (light above, dark below) the colour runs down and fades
    m, r = G(dark, 5), 7
    step = np.zeros_like(m)
    step[r:-r] = np.clip(m[2 * r :] - m[: -2 * r], 0, 1)
    step = smooth(0.16, 0.60, cv2.GaussianBlur(step / (G(dark, 24) + 0.06), (0, 0), sigmaX=13, sigmaY=2))
    run, v, fall = np.zeros_like(m), np.zeros(w, np.float32), np.exp(-6 / h)
    for y in range(h):
        v = np.maximum(v * fall, step[y])
        run[y] = v
    run = cv2.GaussianBlur(run, (0, 0), sigmaX=20, sigmaY=5)
    mean = lambda q: (np.bincount(face.ravel(), q.ravel(), n) / np.maximum(np.bincount(face.ravel(), minlength=n), 1))[face]
    wet = noise(h, w, 170, rng) - 0.5
    tone = G(dark, 9)
    leaf = smooth(-0.02, 0.10, G(f[..., 1] - np.maximum(f[..., 0], f[..., 2]), 8))
    warm = smooth(0.10, 0.28, G(f[..., 0] - f[..., 2], 8)) * (1 - leaf)
    lead = 0.75 * mean(run) + 0.25 * run + 0.12 * (rng.random(n)[face] - 0.5) + 0.16 * wet + 0.34 * (0.45 - down) + 0.10
    lead = (lead + 0.07 * (noise(h, w, 15, rng, 3) - 0.5)).astype(np.float32)
    top_ = f.max(2) + 0.05
    grass = smooth(0.04, 0.16, G((f[..., 1] - np.maximum(f[..., 0], f[..., 2])) / top_, 10)) * smooth(
        0.45, 0.75, ys / h
    )  # in front, grass is green
    azure = smooth(0.55, 0.80, lead + 0.22 * tone - 0.20 * leaf - 0.45 * grass + 0.1) * (1 - 0.8 * warm)
    green = smooth(0.16, 0.42, lead + 0.40 * leaf + 0.3 * tone) * (1 - azure) * (1 - 0.8 * warm)
    ochre = np.clip(1 - azure - green, 0, 1) * smooth(0.06, 0.16, G(dark, 22))  # ochre is earth: there is none in mist
    D = 0
    for part, r, much, c in (
        (azure, 5, 1.00, [0.27, 0.50, 0.66]),
        (green, 5, 0.92, [0.42, 0.70, 0.56]),
        (ochre, 8, 0.48, [0.80, 0.62, 0.42]),
    ):
        p = hug(part.astype(np.float32), guide, r, 6e-4)
        p = np.clip(p + np.clip(p - G(p, 7), 0, 1) * 0.9, 0, 1.3)  # a layer ends in a rim
        D = D + (p * much)[..., None] * -np.log(np.array(c, np.float32))
    edge = np.minimum(hug(there * body, guide, 14, 2e-4), 1) * smooth(0, 0.5, there)
    D = D * (edge * (1 + (noise(h, w, 1.8, rng, 2) - 0.5) * 0.34) * (0.85 + 0.6 * wet))[..., None]
    D = np.clip(cv2.resize(G(D.astype(np.float32), 0.7), (W, H), interpolation=cv2.INTER_CUBIC), 0, None)
    base = cv2.resize(ink, (W, H), interpolation=cv2.INTER_CUBIC).astype(np.float32) / 255
    cover = np.clip(D.mean(2, keepdims=True) * 1.1, 0, 0.5)  # body colour covers: the ink under it is softer
    base = base ** (1 - 0.9 * cover)
    base = base + (np.array([0.5, 0.75, 0.85], np.float32) - base) * 0.10 * (1 - base)
    return np.clip(base * np.exp(-D) * 255, 0, 255).astype(np.uint8)


OVER_INK = {"qianjiang": tint, "qinglu": mineral}  # these begin as an ink painting
