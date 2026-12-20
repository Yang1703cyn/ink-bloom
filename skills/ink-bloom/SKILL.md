---
name: ink-bloom
description: "Turn a photo into Chinese paintings (水墨 ink wash, 浅绛 ink and light colour, 青绿 blue-green, 没骨 boneless, 工笔 gongbi) that line up with the photo, and build a web page where passing a hand or mouse over the photo makes real ink bleed into it and the painting comes up, finished with a red seal. Use when the user wants a photo turned into a Chinese / ink / shuimo / sumi-e style painting, an ink-bleed or ink-reveal effect, a brush or scratch-to-reveal photo interaction, a before/after that is painted by hand, or an interactive hero, card or gift page with Chinese aesthetics — 照片转中国画, 照片变水墨画, 国画风, 墨晕开, 水墨晕染, 手划过去墨晕开. Runs locally: one command, no API key."
license: MIT
compatibility: "Needs uv. Best paintings: Apple silicon with 16 GB, or Linux with an NVIDIA card (untested), and 4.6 GB of disk for FLUX.2 klein 4B, downloaded once. Anywhere else: a built-in painter that runs on any processor (closer to the photo), or paintings from another tool. verify.mjs needs Node 18+ and Playwright. The page runs in any modern browser."
---

# ink-bloom

One photo in, a folder out that you can open, host or embed:

```
out/
  index.html        ready page: photo on xuan paper, style names, save button
  ink-bloom.js      the player: one ES module, no dependencies
  ink-bloom.d.ts    types
  sm|lg-*.webp      the photo and each painting (1280 / 2048 px; one size is downloaded)
  seal.png          the red seal
  scene.json        sizes, paper colours, where the seal goes
  check.jpg, work/  for you: contact sheet and originals. Do not deploy
```

The hand drags black ink; the ink runs along the paper's fibres; inside it the painting develops, dark lines
first, pale washes last; when half is painted the ink finishes the sheet, and the seal comes down. The next
stroke starts the next style.

## Workflow

`SKILL_DIR` is the folder that holds this file. Run from the user's project.

1. **Look at the photo yourself.** Open it. From it, decide three things; do not ask the user about them:
   - **`--scene`**: one plain English sentence naming what is there and where. *This matters more than any other
     setting.* Name only what is visible: the model paints every noun you write.
     Name every landmark, above all the dark or distant ones: what you leave out may be painted as bare paper.
     Do not write "forest", "pines" or "village" for a vague dark patch: it becomes exactly that. For an empty part, say "empty sky".
     Good: `"an alpine lake with misty mountains, a church steeple and wooden houses on the right-hand shore"`.
     Bad: `"a beautiful poetic landscape with a fisherman"` (no fisherman in the photo, but there will be one).
   - **`--styles`**, in the order they appear:

     | Photo | Styles |
     |---|---|
     | Mountains, water, mist | `ink,qinglu` |
     | Towns, buildings, streets | `ink,qianjiang` (`qinglu` paints the houses blue too). Lettering, many windows, a street at night: `--engine brush`, which draws only from the photo and puts no new thing into it |
     | Animals, people | `ink,qianjiang` or `ink,gongbi` |
     | Birds | `gongbi,ink` |
     | Flowers, fruit | `gongbi,mogu` |

     `qianjiang` and `qinglu` are the `ink` painting with colour over it: thin washes of ochre, indigo and sap green, or body colour,
     ochre, malachite and azurite. After `ink` they cost no extra time, and on the page the ink takes colour. `qinglu` is for
     landscapes; a face or an animal in it turns blue.
   - **`--closeup`** when one subject fills the frame (a face, a flower, an animal's head). With `brush` it also cuts the subject out of its background. (`brush` downloads a 4.6 MB network once that finds the subject; offline a close-up goes by colour.)

   If there is no photo, ask for one. If it is not the user's own, they need the right to publish it.

2. **Build**, into a folder of its own (a file of somebody else with a name it needs is never overwritten: it stops and says so. An `index.html` you edited is kept). About 1.5 minutes a style on an Apple M5, `qianjiang` and `qinglu` over `ink` seconds; 4.6 GB is downloaded the first time (say so before you start).
   ```bash
   uv run "$SKILL_DIR/scripts/build.py" photo.jpg -o public/ink \
     --scene "a river among steep karst peaks in low cloud, dark trees at the waterside" --styles ink,qinglu
   ```
   | Flag | Default | |
   |---|---|---|
   | `--seal 文字` | 墨韵 | 1 to 4 characters, e.g. the user's name; `none` for no seal. Without a Chinese font it is a small picture of a mountain |
   | `--seal-at u,v` | found by itself | 0..1 from the top left |
   | `--focus u,v` | 0.5,0.5 | the subject; where the demo stroke passes |
   | `--title`, `--alt` | none, the scene | title over the picture; text for screen readers |
   | `--closeup` | off | see step 1 |
   | `--seed` | 7 | another seed is another painting |
   | `--softness` | 6 | 2 to 14: 3 = closer to the photo, 9 = freer |
   | `--no-page`, `--seal-font`, `--no-align` | | pictures only; a font for rare characters; leave a painting where it is |
   | `--painting ink=file.png` | | use a painting made elsewhere; it is lined up and taken off its paper like the others |
   | `--engine` | auto | `klein` = the model, `brush` = the built-in painter |
   | `--fresh` | off | paint again. Without it, a painting is kept while photo, scene, seed, softness and closeup stay the same, so a new seal or title takes seconds |

3. **Look at `out/check.jpg`.** Do this every time. Each row: photo, painting, painting with the photo's edges in red.
   - The red lines sit on the painted shapes. The log prints the match: 0.5 and up is good, under 0.4 is not.
   - It is a painting, not a filtered photo: you can see brushstrokes, and the sky or background is bare paper.
   - Nothing was invented, no writing, no extra seal.
   - Go through the landmarks one by one, and the colours that make the subject what it is (a crane's black neck, a
     castle's steep roof). The match only compares edges: it cannot see a tower replaced by another tower.
   - `brush` prints no match, since it draws from the photo itself. Check instead that the subject is whole, and that the
     sky is bare. If not: `--closeup` on or off. If a part of the subject is lost in the dark (a foot, a tail), brighten the
     photo's shadows first, or leave `--closeup` out: the background is then painted too and nothing can be lost.

   If a style fails, change the setting named below and build again. To keep a style you like while you redo the other, pass
   the finished one back, with the same `-o` and the full `--styles` list: `--painting ink=out/work/finished/ink.png --seed 18`. A finished one is used as it is, to the pixel.

4. **Check that it works, then look.** Run where Playwright is installed:
   ```bash
   npm i -D playwright && npx playwright install chromium     # once
   node "$SKILL_DIR/scripts/verify.mjs" public/ink
   ```
   It checks the ready page; if `index.html` has become a page of your own, or with `--no-page`, it checks the player and the pictures in a
   ready page of its own, and your page is yours to try. It paints with a real mouse on a desktop and a phone, and checks every style, the seal, the download size, zero
   cost at rest and off screen, a lost GPU, a long `rest`, elements added later, a picture that does not load, files from another origin, a turned phone, one finger and two, the keyboard, the options `margin`, `tier`, `bloom`, `hover`, `seal`, `rest`, `fit`, `paper`, no WebGL2 and reduced motion. `--webkit` runs it in Safari's engine, without the three checks that need a real finger. Then open `verify/desktop.jpg` and `verify/phone.jpg`.

5. **Hand over.** Remove `check.jpg`, `work/` and `verify/` from what is deployed. Show the user the page
   (`python3 -m http.server -d public/ink 8000`; ES modules do not load from `file://`) and tell them: pass the
   mouse or a finger over the photo; press and drag on a finished painting for the next style.

## When a painting is wrong

| What you see | Do |
|---|---|
| Subject moved or shrunk; match under 0.4 | `--closeup` if it fills the frame, else `--seed 17`, then `--softness 4` |
| Looks like a photo with a filter | `--softness 8` |
| Something appeared that is not in the photo | take that word, and words that suggest it, out of `--scene` |
| Something important is missing | name it, with its place: "a small boat at the lower left" |
| Dull, grey, little bare paper | dark or busy photo: crop it, or brighten it first |
| `uv: command not found` | install it: https://docs.astral.sh/uv/getting-started/installation/ |
| `brush`: grey instead of bare sky, a black mass in front | the photo is too dark or the sky too busy: brighten the shadows, or crop the sky |
| The model does not download | no space (4.6 GB), or no way to huggingface.co: set `HF_ENDPOINT` to a mirror, or `INK_BLOOM_MODEL` to a folder that already has `mflux-community/flux2-klein-4b-mflux-q6`. No uv for the model: `INK_BLOOM_PYTHON` is a Python that has `mflux` |
| Dark lines round every petal in `mogu` | another `--seed`; that style should have none |
| Houses, pines, people or a second mountain that are not there | take "village", "forest" and the like out of `--scene`; another `--seed`. The model gives a faint shadow in mist a shape of its own: if that stays, `--engine brush` |
| A bird's or a person's feet stand on a plank or in mid-air | say what hides them: "standing in long grass that hides its feet" |
| Faces are not a likeness | expected with a small model: prefer wider shots for people, or `--painting` from another tool |
| "no font here has every character" | other characters, or `--seal-font` with a font that has them |
| `brush` was used | the log says why. Offer `--painting` with a picture from the user's own image tool. Ask that tool to keep every shape in place and leave the background bare |

## Embedding

```html
<div data-ink-bloom="/ink/" data-touch="pan-y" style="height:80vh"></div>
<script type="module" src="/ink/ink-bloom.js"></script>
```
```js
import { createInkBloom } from '/ink/ink-bloom.js';
const ink = createInkBloom(el, { src: '/ink/', fit: 'paper', paper: '#f3ecdd', touch: 'pan-y' });
await ink.ready;
ink.on('complete', ({ id }) => {});     // the seal is down
ink.show('qinglu');                     // go to a style, by ink
ink.finish();                           // let the ink do the rest
const blob = await ink.toBlob();        // the sheet with its seal
```
- `fit: 'paper'` lays the photo on paper and the ink runs past its edge: set `paper` to the page's background and
  the frame disappears. `fit: 'cover'` fills the element.
- Inside a page that scrolls, use `touch: 'pan-y'`, or a phone cannot scroll past it.
- All options and events are in `template/ink-bloom.d.ts`. Each option is also an attribute: `finishAt` is `data-finish-at`; the object is then `el.inkBloom`. `ink.destroy()` when the element goes away.

For a README animation or a vertical video: `uv run "$SKILL_DIR/scripts/film.py" public/ink -o film.webp` (or `.mp4 --size 1080x1920 --scale 1 --fps 30`). It records with Playwright's Chromium or the Chrome that is installed; with neither, once: `uv run --with playwright playwright install chromium`.

Changing the look of the ink, or how the paintings are made: read [references/how-it-works.md](references/how-it-works.md) first.
