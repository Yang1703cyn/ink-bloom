<h1 align="center"><a href="https://yang1703cyn.github.io/ink-bloom/"><img src="docs/media/hero.webp" width="100%" alt="ink bloom. A hand passes over a photo of Hallstatt. Ink bleeds into the paper, an ink wash painting of the same view comes up inside it, a red seal comes down, and the next strokes wash it with thin ochre and indigo"></a></h1>

<h3 align="center">Pass your hand over a photo.<br>The ink bleeds, and it dries as a Chinese painting.</h3>

<p align="center">
<a href="https://yang1703cyn.github.io/ink-bloom/"><img src="docs/media/button-demo.png" height="46" alt="Open the live demo"></a>&nbsp;
<a href="#paint-your-own-photo"><img src="docs/media/button-install.png" height="46" alt="Install the skill"></a>&nbsp;
<a href="docs/README.zh-CN.md"><img src="docs/media/button-zh.png" height="46" alt="中文说明"></a>
</p>

<br>

A Claude skill and a small WebGL2 player. One photo goes in. Paintings of that same photo come out, made on your own computer, and a page where real ink, simulated as a fluid in paper, turns one into the other under your hand. No API key, no upload, and the player has no dependencies.

<br>

## Painted, not filtered

<img src="docs/media/pairs.webp" width="100%" alt="Six photos, each next to its painting: a lake town in ink wash, karst peaks in blue and green, a street at night in ink, a crane and a lotus in fine line, a fishing boat in ink and light colour">

A filter keeps every leaf of the photo. A painter leaves most of it out. So the model never sees your sharp photo: it gets the big shapes, on a small sheet, and has to find its own brushstrokes. The result is then measured against the photo, painted again if it drifted, and lined up with it, so that the steeple under your finger is the steeple in the painting. It is still a painter: it leaves things out, and now and then adds one, so look before you publish.

<br>

## Five ways to paint

<p align="center">
<a href="https://yang1703cyn.github.io/ink-bloom/#lijiang"><img src="docs/media/lijiang.webp" width="49.6%" alt="Karst peaks in low cloud turn into a blue-green landscape"></a>
<a href="https://yang1703cyn.github.io/ink-bloom/#lotus"><img src="docs/media/lotus.webp" width="49.6%" alt="A lotus turns into a fine line painting"></a>
<a href="https://yang1703cyn.github.io/ink-bloom/#crane"><img src="docs/media/crane.webp" width="49.6%" alt="A red-crowned crane turns into a fine line painting"></a>
<a href="https://yang1703cyn.github.io/ink-bloom/#cat"><img src="docs/media/cat.webp" width="49.6%" alt="A kitten turns into an ink painting"></a>
</p>

| | | Good for |
|---|---|---|
| **水墨** `ink` | Ink wash: black, water, and a lot of bare paper | anything |
| **浅绛** `qianjiang` | Ink and light colour: the ink painting, then thin washes of ochre, indigo and sap green over it | towns, streets, wide views |
| **青绿** `qinglu` | The ink painting again, under ochre, malachite and azurite: the colours of Song dynasty landscapes | mountains and water |
| **工笔** `gongbi` | Fine line: an ink outline, then thin layers of colour | animals, flowers, birds |
| **没骨** `mogu` | "Boneless": colour laid straight on | flowers, fruit |

The two in colour over ink are made as they were in the workshops: the ink comes first, and the colour is laid over it. So they cost no extra time, and on the page the same painting takes colour under your hand.

Click any of them to paint it yourself. Keep painting, and the next style comes up.

<br>

## Paint your own photo

Install the skill, in Claude Code or any agent that reads skills:

```bash
npx skills add Yang1703cyn/ink-bloom
```

Then ask for it in your own words:

> Turn this photo into a Chinese painting that I can bring out with my hand.

Claude looks at the photo, picks the styles, paints, checks the paintings against the photo, tries the page on a desktop and a phone, and puts it where you want it.

| Your computer | What paints |
|---|---|
| Apple silicon, 16 GB | FLUX.2 klein 4B, on the Mac. 1.5 minutes a painting on an M5, and nothing more for `qianjiang` and `qinglu` over it; 4.6 GB is downloaded once |
| Linux with an NVIDIA card | The same model. *Not tested yet: reports are welcome* |
| Anything else | A built-in painter: pale washes, a dry brush dragged along the shapes, and lines, in five to ten seconds a painting on any processor. It works only from the photo and puts no new thing into it, so it is the better one for streets, buildings and anything that has to be right, even on a Mac: the night street above is by it (`--engine brush`). It leaves less out than the model does, and `mogu` is for flowers only. Or bring a painting from any other tool |

<img src="docs/media/no-model.webp" width="100%" alt="What the built-in painter makes without the large model: the lake town in ink and light colour, karst peaks in blue and green, a crane in ink and light colour, a lotus in fine line, a kitten in light colour">
<p align="center"><sub>Painted without FLUX, on the processor alone. (A 4.6 MB network, downloaded once, finds the subject.)</sub></p>

<details>
<summary><b>Install it as a Claude Code plugin, or by hand</b></summary>
<br>

```
/plugin marketplace add Yang1703cyn/ink-bloom
/plugin install ink-bloom@ink-bloom
```

```bash
git clone https://github.com/Yang1703cyn/ink-bloom
cp -R ink-bloom/skills/ink-bloom ~/.claude/skills/
```
</details>

<details>
<summary><b>Run it without an agent</b></summary>
<br>

It needs [uv](https://docs.astral.sh/uv/getting-started/installation/), which fetches Python and the libraries by itself.

```bash
# say what is in the photo: it makes the painting much better
uv run skills/ink-bloom/scripts/build.py photo.jpg -o out \
  --scene "an alpine lake with misty mountains and wooden houses on the right-hand shore" --styles ink,qianjiang

# look at it on http://localhost:8000
python3 -m http.server -d out 8000

# check it on a desktop and a phone
npm i -D playwright && npx playwright install chromium
node skills/ink-bloom/scripts/verify.mjs out

# record it for a README, or as a vertical video
# (uses Chrome if you have it; if not, once: uv run --with playwright playwright install chromium)
uv run skills/ink-bloom/scripts/film.py out -o film.webp
```
</details>

<br>

## Put it on your page

```html
<div data-ink-bloom="/ink/" data-touch="pan-y" style="height:80vh"></div>
<script type="module" src="/ink/ink-bloom.js"></script>
```

Or hold the brush yourself:

```js
import { createInkBloom } from './ink-bloom.js';

const ink = createInkBloom(el, { src: '/ink/', fit: 'cover', touch: 'pan-y' });
await ink.ready;
ink.stroke([[0.1, 0.3], [0.5, 0.4], [0.9, 0.3]]);   // a stroke across the sheet
ink.on('complete', ({ id }) => {});                 // the seal is down
ink.show('qinglu');                                 // the next painting, by ink
const png = await ink.toBlob();                     // the sheet with its seal, to save or share
```

There is no build step. The element of the one-line version carries the same object: `el.inkBloom.show('ink')`. Elements that a script adds later start too. Every option also works as an attribute (`data-finish-at="0.4"`), and they are all in the [types](skills/ink-bloom/template/ink-bloom.d.ts). The seal takes your own name: `--seal 山月`.

<br>

## Safe to ship

| | |
|---|---|
| **Download** | 170 to 700 KB to start on a 1280 px screen, 240 KB to 1.3 MB on a high-resolution one (`tier: 'sm'` keeps it small). The next painting loads when it is needed |
| **Frame rate** | 60 on an Apple M5, also as a phone-sized page with the processor slowed 4 times. If a device falls behind, it lowers its own quality twice |
| **At rest** | Nothing is drawn once the paper is dry. Scrolled away, its clock stops. After a lost GPU context the painting is still there |
| **Reduced motion** | Nothing moves until asked, and a finished painting fades in |
| **No WebGL2** | The same pictures on the same paper, one tap apart. Saving still works |
| **Keyboard** | Enter paints the sheet, and again for the next one |

<details>
<summary><b>How it works</b></summary>
<br>

**Paper.** Ink in paper does not spread like smoke. It creeps along fibres and stops where the paper is dry, which gives the feathered edge. The player grows that edge as a first-passage front through a map of fibres, and a fluid simulation carries the colour inside it. Dark strokes of the painting come up first, pale washes last, as they would be laid down.

**Painting.** [FLUX.2 klein 4B](https://huggingface.co/black-forest-labs/FLUX.2-klein-4B) paints a small draft from the shapes of the photo, then refines it at full size. Every draft is compared with the edges of the photo and painted again if it moved. The painting is lined up, then taken off the paper it was painted on, so that it can sit on yours.

[Read the details](skills/ink-bloom/references/how-it-works.md).
</details>

<br>

## Credits

The photos are CC0 or public domain, from Wikimedia Commons: [authors and sources](examples/photos/CREDITS.md). Paintings by FLUX.2 klein 4B from Black Forest Labs (Apache-2.0), run through [mflux](https://github.com/filipstrand/mflux) and downloaded at run time. For close-ups the built-in painter finds the subject with [U²-Net](https://github.com/xuebinqin/U-2-Net) (Apache-2.0). The code is [MIT](LICENSE). Use photos you have the right to use.
