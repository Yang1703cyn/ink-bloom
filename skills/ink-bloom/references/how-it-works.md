# How it works, and what to turn

## Painting (`repaint.py`)
1. **Underdrawing.** The photo at 768 px with its texture removed (bilateral filter, light blur). Given the sharp
   photo, FLUX.2 klein copies every leaf, and you get a filter. Given only masses and silhouettes on a small sheet, it
   has to choose brushstrokes, and they come out large. This is the step that makes it a painting.
2. **Draft**, 4 steps, 768 px. Every draft is measured against the photo. Under 0.42 it is painted again with another
   seed, alternating the landscape and the close-up wording. (A landscape prompt speaks of mist and distance; on a
   close-up the model shrinks the subject to make room. The close-up wording took a cat from 0.29 to 0.79.)
3. **Refine**, 1536 px: the draft enlarged and "scanned" again, for crisp edges and pooled rims. `keep_tones` puts the
   draft's lights and darks back, on painted areas only. Each style has its own words here: ink wants dry-brush streaks and
   pooled rims, and the same words put black specks on a fine line painting.
4. **Last touch** (in `brush.py`). `pure_ink`: the model gives an ink painting blue eyes and orange rocks; only a breath of
   colour is left, and cinnabar. `steady` (fine line): `settled` draws the grain of the model
   out along the shapes, the halo round each line goes, and the brush is pressed and lifted on its way. `boneless`: the thin dark
   seams along the petals go. `invented`: marks that touch nothing else and stand where the photo has nothing at all were made up by the model (a
   cloud, a bird, splashes, a false signature) and become paper again.

Every noun in a prompt gets painted, the style's own words included.

## Colour over ink (`tint`, `mineral` in `brush.py`)
`qianjiang` and `qinglu` are not painted by the model. Asked for a coloured town it gives a western pen and wash, asked for blue and
green it gives neon rims and airbrush. So they are made as they always were: the ink painting first, the colour over it. The
brushwork stays, the two pictures fit each other exactly, and on the page the same painting takes colour.

**`tint`**, ink and light colour. Ochre where the photo is warm, indigo where it is cool, sap green where there are leaves, in
puddles with soft edges, deeper where they end. A large bare wall takes less than a corner full of strokes. Paper that can be
reached from the edge of the sheet takes none (`open_sky`), so nothing runs out over the outlines.

**`mineral`**, blue and green. A watershed over the ink parts the rock into faces, as the lines and darks enclose them. `run` finds
every ridge (light above, dark below) and lets a value fall from it. Each face takes its colour from both: azurite high under a ridge,
malachite lower, ochre at the foot, and each is deeper at its own top. A guided filter (`hug`) stops each layer at the outlines, where it
ends in a rim. Body colour covers, so the ink under it is softened. Above the first ridge nothing is
painted, and mist between ridges stays paper, without an edge.

## The built-in painter (`brush.py`)
Big wet shapes first, then strokes, then lines, as on paper.
1. **Shapes.** `flat_areas`: every point takes the colour of its calmest neighbouring sector (Kuwahara, eight sectors,
   twice). Leaves become clumps, edges stay. A night photo is lifted first.
2. **Bare paper.** `sky` is the plain area that can be reached from the top edge; `clean_sky` gives spires and branches back
   to the painting. Where nothing marks the border, it fades.
3. **Washes** (`ink_work`). Tones by share of the sheet, not by brightness: however dark the photo, part of the sheet stays paper
   and only a small part turns black. Large dark masses are opened up first. Each tone is a puddle with pigment pooled at the rim.
4. **The dry brush.** `way` is the direction shapes run in; `follow` averages an image along it. Noise treated like that becomes
   the hairs of a dragged brush. The darker the place, the more of them touch the paper: texture strokes that follow roofs, rock
   and fur. No stroke is placed by itself, so it is quick and nothing is lost between them.
5. **Lines** (`flow_lines`). What is darker than both its sides, averaged along the same direction, so that dots become one line.
   Scraps are dropped; far and pale things get thin ink. `gongbi` also follows the long edges from end to end (`trace`, `line_work`).
   Last, the darks bleed a little into the damp paper beside them.
6. **Far mountains** (`haze`) nearly as pale as the sky: one thin wash along the ridge line, on its darker side only, that
   melts away.
7. A red crown or a red lantern keeps its cinnabar in `ink`. `gongbi` shades from the line inwards. Pieces that float free of
   the subject are dropped, but `stem` follows a flower's stem to the lower edge even where it is nearly black.

With `--closeup`, `cut_out` finds the subject with U2-Net's small network, refined by grabCut; fur and whiskers keep the
network's soft edge. The network sees 320 pixels, so `find` looks more than once: again from close by when the subject is
small, with more room around it when the frame cuts it off (or only a cat's head is found), and with the shadows lifted
when it is dark. Without `--closeup` the same network looks for one clear figure (a bird, a boat) and leaves paper round it. Without a connection, `by_colour` takes whatever has a colour the top and sides do not have.
`INK_BLOOM_CACHE` is where the 4.6 MB file is kept (default `~/.cache/ink-bloom`).

## Lining up (`build.py: register`)
Affine ECC on edge maps, then a smooth optical flow of at most 1.6 % of the width, weighted to where both pictures have
edges. Each step is kept only if the edge correlation rises. A painting that ends a little before the photo is stretched to
its edge over a wide strip.

## Off its paper (`lift_off`)
Every picture is stored with its ground colour, and the player divides: `transmittance = painting / ground`. The page
has one sheet of paper for all styles, so a finished painting has no rectangle around it. White paint may exceed 1.

## Ink (`ink-bloom.js`), passes per frame
| Pass | What |
|---|---|
| `curl vel div prs grad` | stable fluids, 224 cells; the hand sets the velocity, wet paper keeps it, dry paper stops it |
| `disp` | where the colour at a point was carried from; relaxes to zero, so pictures end up undistorted |
| `reach` | first-passage percolation: `R = max(neighbour R - cost)`, cost from a fibre map. Grows the feathered edge. 4 and 8 neighbours alternate, or drops turn square |
| `pour` | brush with bristles, water, ink, the rim, and `B`: how far the painting has developed |
| `seep` | ink and water even out inside the wet patch |
| `show` | `paper x photo^(1-gone) x painting^dev x ink`. `dev` starts earlier where the painting is dark: lines, then washes |

| To change | Where |
|---|---|
| How far ink runs | option `bloom`, or `0.30` in `uStep` |
| Speed of the front | `2.0` in `steps` |
| How fast the painting comes up | `uRate: 0.62` |
| How long ink stays black | the two decay constants on `g *= exp(...)` in `pour` |
| Feathering | `cost` in `soak` |
| Dry-brush edge of the finished sheet | `brushed()` in `show`: hairs at the sides, a plain fade above and below |

A sheet painted by a button gets two sweeps of a hand of its own (`sweepPath`), then the flood. Ink that ran past the
photo dries away during the flood (`uOut`), so no frame is left around the painting.

The player lowers its own quality, at most twice, when frames take over 20 ms for half a second or so (one long frame does not count), stops when the paper is dry, and rebuilds after a lost
GPU context. With `{ manual: true }` time only moves when you call `tick()`.
