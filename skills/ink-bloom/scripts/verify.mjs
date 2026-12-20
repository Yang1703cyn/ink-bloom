// Checks a built folder the way a person would use it, and takes the pictures you need to judge it.
//   node verify.mjs out/ --webkit   the same in Safari's engine (npx playwright install webkit)
//   node verify.mjs out/            needs: npm i -D playwright && npx playwright install chromium
// Writes out/verify/{desktop,phone}.jpg (film strips), report.json. Exits 1 when something fails.
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const dir = resolve(process.argv.slice(2).find((a) => !a.startsWith('--')) || '.'),
  need = createRequire(join(process.cwd(), 'x.js'));
let pw;
try {
  pw = need('playwright');
} catch {
  console.error('Playwright is missing here: npm i -D playwright && npx playwright install chromium');
  process.exit(2);
}
if (!existsSync(join(dir, 'scene.json'))) {
  console.error(`no scene.json in ${dir}: give the folder build.py made`);
  process.exit(2);
}
const out = join(dir, 'verify');
mkdirSync(out, { recursive: true });
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
};
// the checks use the buttons of the ready page. A page of your own, or none (--no-page): the same checks on the ready page
const mine = join(dir, 'index.html'),
  template = join(dirname(fileURLToPath(import.meta.url)), '../template');
let page = existsSync(mine) ? readFileSync(mine, 'utf8') : '';
if (!/id="?bar"?/.test(page) || !/window\.ink\b/.test(page)) {
  console.log(
    `${page ? 'index.html is a page of your own' : 'no index.html'}: checking the player and the pictures in the ready page instead`,
  );
  page = readFileSync(join(template, 'index.html'), 'utf8').replace(/{{\w+}}/g, '');
}
let missing = '', // a file that does not load, on purpose
  slow = 0; // ms before a picture is sent
const answer = async (q, r) => {
  const url = new URL(q.url, 'http://x');
  r.setHeader('access-control-allow-origin', '*');
  if (url.pathname === '/index.html') {
    r.writeHead(200, { 'content-type': mime['.html'], 'content-length': Buffer.byteLength(page) });
    return r.end(page);
  }
  if (missing && url.pathname.includes(missing)) {
    r.writeHead(404);
    return r.end();
  }
  if (url.pathname === '/embed') {
    r.writeHead(200, { 'content-type': mime['.html'] });
    return r.end(
      `<!doctype html><meta name="viewport" content="width=device-width"><body style="margin:0;${url.searchParams.get('css') || ''}"><div id="stage" style="width:100vw;height:100vh"></div><script type="module">import { createInkBloom } from '/ink-bloom.js';
      window.ink = createInkBloom(document.getElementById('stage'), { src: '/', demo: false, ...${url.searchParams.get('o')} });</script>`,
    );
  }
  let f = join(dir, decodeURIComponent(url.pathname));
  if (f.endsWith('/')) f += 'index.html';
  if (url.pathname === '/ink-bloom.js' && !existsSync(f)) f = join(template, 'ink-bloom.js');
  else if (!f.startsWith(dir) || !existsSync(f)) {
    r.writeHead(404);
    return r.end();
  }
  if (slow && f.endsWith('.webp')) await new Promise((k) => setTimeout(k, slow));
  const b = readFileSync(f);
  r.writeHead(200, { 'content-type': mime[extname(f)] || 'application/octet-stream', 'content-length': b.length });
  r.end(b);
};
const srv = createServer(answer),
  cdn = createServer(answer); // the same files from another origin
for (const x of [srv, cdn]) await new Promise((k) => x.listen(0, '127.0.0.1', k));
const base = `http://127.0.0.1:${srv.address().port}/index.html`;
const results = [],
  note = {};
const check = (name, ok, info = '') => {
  results.push({ name, ok: !!ok, info: String(info) });
  console.log(`${ok ? '  ok ' : 'FAIL '} ${name}${info !== '' ? '  (' + info + ')' : ''}`);
};
const exe = process.env.CHROMIUM_PATH;
const gpu = process.platform === 'darwin' ? ['--use-angle=metal'] : [];
const safari = process.argv.includes('--webkit');
let b;
try {
  b = safari
    ? await pw.webkit.launch({ executablePath: process.env.WEBKIT_PATH })
    : await pw.chromium.launch({
        executablePath: exe || undefined,
        args: [...gpu, '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio'],
      });
} catch (e) {
  console.error(
    `The browser did not start. Once:  npx playwright install ${safari ? 'webkit' : 'chromium'}\n(${String(e.message).split('\n')[0]})`,
  );
  process.exit(2);
}
const open = async (o = {}, query = '', init) => {
  const c = await b.newContext({ viewport: { width: 1280, height: 800 }, ...o });
  const p = await c.newPage();
  p.errs = [];
  p.bytes = 0;
  p.on('pageerror', (e) => p.errs.push(e.message));
  p.on('console', (m) => m.type() === 'error' && !/favicon/.test(m.location().url || '') && p.errs.push(m.text()));
  p.on('response', async (r) => {
    p.bytes += +(r.headers()['content-length'] || 0);
  });
  if (init) await p.addInitScript(init);
  await p.goto(base + query);
  await p.waitForFunction(() => window.ink && document.querySelectorAll('#bar button').length > 2, null, { timeout: 60000 });
  return p;
};
// the player alone in a page, with options
const noWebGL = () => {
  const g = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (t, ...a) {
    return t === 'webgl2' ? null : g.call(this, t, ...a);
  };
};
const embed = async (options, o = {}, init, css = '') => {
  const p = await (await b.newContext({ viewport: { width: 800, height: 600 }, ...o })).newPage();
  p.errs = [];
  p.on('pageerror', (e) => p.errs.push(e.message));
  if (init) await p.addInitScript(init);
  await p.goto(new URL('/embed?o=' + encodeURIComponent(JSON.stringify(options)) + '&css=' + encodeURIComponent(css), base).href);
  await p.waitForFunction(() => window.ink, null, { timeout: 60000 });
  if (!slow) await p.evaluate(() => ink.ready.then(() => true));
  return p;
};
const sealSeen = (p) =>
  p.evaluate(async () => {
    const s = await (await fetch('/scene.json')).json(),
      i = document.querySelector('#stage > img'),
      a = i.getBoundingClientRect(),
      b = document.getElementById('stage').getBoundingClientRect();
    return (
      !s.seal ||
      (+i.style.opacity > 0.5 &&
        i.naturalWidth > 0 &&
        a.left >= b.left &&
        a.right <= b.right &&
        a.top >= b.top &&
        a.bottom <= b.bottom)
    );
  });
const st = (p) => p.evaluate(() => ink.state),
  done = (p, t = 60000) =>
    p
      .waitForFunction(() => ink.state.done, null, { timeout: t })
      .then(
        () => true,
        () => false,
      );
const strip = async (p, name, shots, w) => {
  const pg = await b.newPage();
  const url = await pg.evaluate(
    async ({ a, w }) => {
      const im = await Promise.all(
        a.map(
          (s) =>
            new Promise((r) => {
              const i = new Image();
              i.onload = () => r(i);
              i.src = 'data:image/png;base64,' + s;
            }),
        ),
      );
      const h = Math.round((w * im[0].height) / im[0].width),
        n = w < 400 ? 5 : 3,
        c = document.createElement('canvas');
      c.width = n * w;
      c.height = Math.ceil(im.length / n) * h;
      const x = c.getContext('2d');
      im.forEach((i, k) => x.drawImage(i, (k % n) * w, Math.floor(k / n) * h, w, h));
      return c.toDataURL('image/jpeg', 0.88);
    },
    { a: shots, w },
  );
  writeFileSync(join(out, name), Buffer.from(url.split(',')[1], 'base64'));
  await pg.close();
};
const shot = async (p) => (await p.screenshot()).toString('base64');
// average colour of the picture area: did the sheet really change?
const mean = (p) =>
  p.evaluate(async () => {
    const f = await createImageBitmap(await ink.toBlob('image/png')),
      c = document.createElement('canvas');
    c.width = c.height = 24;
    const x = c.getContext('2d');
    x.imageSmoothingQuality = 'high';
    x.drawImage(f, 0, 0, 24, 24);
    return [...x.getImageData(0, 0, 24, 24).data];
  });
// what is on the screen, also before the player is ready
const onScreen = async (p) => {
  const png = (await p.screenshot()).toString('base64');
  return p.evaluate(async (png) => {
    const f = await createImageBitmap(await (await fetch('data:image/png;base64,' + png)).blob()),
      x = new OffscreenCanvas(24, 24).getContext('2d');
    x.imageSmoothingQuality = 'high';
    x.drawImage(f, 0, 0, 24, 24);
    return [...x.getImageData(0, 0, 24, 24).data];
  }, png);
};
// the middle of the picture only: a photo that comes back by ink has a brushed edge
const heart = (p) =>
  p.evaluate(async () => {
    const f = await createImageBitmap(await ink.toBlob('image/png')),
      [l, t, w, h] = ink.state.rect,
      c = document.createElement('canvas');
    c.width = c.height = 24;
    const x = c.getContext('2d');
    x.imageSmoothingQuality = 'high';
    x.drawImage(f, (l + w * 0.15) * f.width, (t + h * 0.15) * f.height, w * 0.7 * f.width, h * 0.7 * f.height, 0, 0, 24, 24);
    return [...x.getImageData(0, 0, 24, 24).data];
  });
const diff = (a, b) => a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) / a.length;
// the part of the sheet that changed most: two paintings of a flower on bare paper differ only in the flower
const changed = (a, b) => {
  const d = a.map((v, i) => Math.abs(v - b[i])).sort((x, y) => y - x);
  const n = Math.ceil(d.length / 25); // a small boat on a large empty sheet is a change too
  return d.slice(0, n).reduce((x, y) => x + y, 0) / n;
};
const sweep = async (p, box, y, ms = 900, right = true, enough = () => false) => {
  const n = 24;
  for (let i = 0; i <= n; i++) {
    if (await enough()) return;
    const k = right ? i / n : 1 - i / n;
    await p.mouse.move(box.x + box.w * (0.08 + 0.84 * k), box.y + box.h * (y + 0.05 * Math.sin(k * 6)));
    await p.waitForTimeout(ms / n);
  }
};
const boxOf = (p) =>
  p.evaluate(() => {
    const s = document.getElementById('stage').getBoundingClientRect();
    return { x: s.x + s.width * 0.12, y: s.y + s.height * 0.16, w: s.width * 0.76, h: s.height * 0.64 };
  });

{
  const p = await b.newPage();
  const card = await p.evaluate(() => {
    const g = document.createElement('canvas').getContext('webgl2'),
      x = g?.getExtension('WEBGL_debug_renderer_info');
    return g ? String(g.getParameter(x ? x.UNMASKED_RENDERER_WEBGL : g.RENDERER)) : 'no WebGL2';
  });
  console.log(` note  drawn by: ${card}`);
  if (/swiftshader|llvmpipe|software|basic render/i.test(card))
    console.log(
      ' note  no GPU here: a frame takes about a second, so checks that go by the clock will fail. Run this on a computer with one.',
    );
  await p.close();
}
for (const [name, o, w] of [
  ['desktop', {}, 640],
  ['phone', { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, 260],
]) {
  const p = await open(o, '?demo=0'),
    shots = [await shot(p)],
    m0 = await mean(p),
    h0 = await heart(p);
  check(`${name}: opens with WebGL`, (await st(p)).webgl);
  note[name + 'KB'] = Math.round(p.bytes / 1024);
  check(`${name}: first load under 1.6 MB`, p.bytes < 1.6e6, note[name + 'KB'] + ' KB');
  const bx = await boxOf(p);
  await p.evaluate(() => void ink.on('flood', () => (window.flooded = true)));
  await p.mouse.move(bx.x, bx.y + bx.h * 0.3);
  await p.mouse.down();
  await sweep(p, bx, 0.28);
  shots.push(await shot(p));
  await p.waitForTimeout(700);
  shots.push(await shot(p));
  const part = await mean(p);
  check(`${name}: a stroke changes the sheet`, diff(m0, part) > 1.5, diff(m0, part).toFixed(1));
  // the hand lifts when the ink goes on by itself: on a slow computer a third stroke would already begin the next painting
  const runs = () => p.evaluate(() => !!window.flooded);
  await sweep(p, bx, 0.55, 900, false, runs);
  shots.push(await shot(p));
  await sweep(p, bx, 0.8, 700, true, runs);
  await p.mouse.up();
  shots.push(await shot(p));
  const ok = await done(p);
  await p.waitForTimeout(700);
  check(`${name}: the ink finishes the sheet by itself`, ok);
  shots.push(await shot(p));
  const s = await st(p);
  note[name + 'FrameMs'] = s.frameMs;
  note[name + 'Quality'] = s.quality;
  if (s.quality !== 'high' && s.frameMs < 19)
    console.log(` note  ${name}: the player lowered its quality, though frames are on time now. Busy computer?`);
  if (s.frameMs > 22)
    console.log(
      ` note  ${name}: ${s.frameMs.toFixed(0)} ms a frame. Busy computer, or no GPU in this browser? Smooth is under 22`,
    );
  check(`${name}: the seal is down`, await sealSeen(p));
  check(
    `${name}: the buttons fit`,
    await p.evaluate(() =>
      [...document.querySelectorAll('#bar button')].every(
        (b) =>
          b.scrollWidth <= b.clientWidth + 1 &&
          b.offsetHeight < 60 &&
          b.getBoundingClientRect().left >= 6 &&
          b.getBoundingClientRect().right <= innerWidth - 6,
      ),
    ),
  );
  const ids = await p.evaluate(() => ink.styles.map((x) => x.id));
  let prev = await mean(p);
  for (const id of ids.slice(1)) {
    await p.evaluate((id) => ink.show(id), id);
    await p.waitForTimeout(1500);
    shots.push(await shot(p));
    const d = await done(p),
      m = await mean(p);
    check(`${name}: goes on to ${id}`, d && changed(prev, m) > 2.5, changed(prev, m).toFixed(1));
    prev = m;
    await p.waitForTimeout(600);
    shots.push(await shot(p));
  }
  await p.evaluate(() => ink.show('photo'));
  const back = await done(p);
  check(`${name}: and back to the photo`, back && diff(h0, await heart(p)) < 5, diff(h0, await heart(p)).toFixed(1));
  // dry when the ink says so: a slow computer needs longer for the same drying
  await p.waitForFunction(() => !ink.state.busy, null, { timeout: 90000 }).catch(() => {});
  await p.waitForTimeout(100);
  check(
    `${name}: at rest it costs nothing`,
    !(await st(p)).busy &&
      (await p.evaluate(
        () =>
          new Promise((r) => {
            let n = 0;
            const o = WebGL2RenderingContext.prototype.drawArrays;
            WebGL2RenderingContext.prototype.drawArrays = function (...a) {
              n++;
              return o.apply(this, a);
            };
            setTimeout(() => {
              WebGL2RenderingContext.prototype.drawArrays = o;
              r(n === 0);
            }, 800);
          }),
      )),
  );
  check(`${name}: no errors`, !p.errs.length, p.errs.slice(0, 2).join(' | '));
  await strip(p, `${name}.jpg`, shots, w);
  await p.context().close();
}
{
  const p = await open({}, '?demo=1');
  await p.waitForFunction(() => ink.state.covered > 0.1, null, { timeout: 30000 }).catch(() => {});
  check('the demo stroke paints itself', (await st(p)).covered > 0.1, (await st(p)).covered.toFixed(2));
  await p.context().close();
}
{
  const p = await open({}, '?demo=0'),
    bx = await boxOf(p);
  await p.waitForTimeout(500);
  await sweep(p, bx, 0.4);
  check('a mouse paints by passing over, without pressing', (await st(p)).covered > 0.1, (await st(p)).covered.toFixed(2));
  await p.context().close();
}
if (!safari) {
  // a real finger, not a mouse
  const p = await open(
      { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
      '?demo=0',
    ),
    bx = await boxOf(p),
    cdp = await p.context().newCDPSession(p);
  const touch = (type, x, y) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  await touch('touchStart', bx.x, bx.y + bx.h * 0.5);
  for (let i = 1; i <= 24; i++) await touch('touchMove', bx.x + (bx.w * i) / 24, bx.y + bx.h * (0.5 + 0.05 * Math.sin(i / 4)));
  await touch('touchEnd');
  await p.waitForTimeout(200);
  check('a finger paints', (await st(p)).covered > 0.08, (await st(p)).covered.toFixed(2));
  await p.context().close();
}
if (!safari) {
  // two fingers, one near the top of the photo and one near the bottom: the middle must stay dry
  const p = await open({ viewport: { width: 1000, height: 760 }, hasTouch: true }, '?demo=0'),
    cdp = await p.context().newCDPSession(p),
    [l, t, w, h] = await p.evaluate(() => {
      const s = document.getElementById('stage').getBoundingClientRect(),
        r = ink.state.rect;
      return [s.x + r[0] * s.width, s.y + r[1] * s.height, r[2] * s.width, r[3] * s.height];
    });
  const two = (type, k) =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints:
        type === 'touchEnd' ? [] : [0.1, 0.9].map((v, id) => ({ x: l + w * (0.1 + 0.8 * k), y: t + h * v, id: id + 1 })),
    });
  const middle = () =>
    p.evaluate(async () => {
      const f = await createImageBitmap(await ink.toBlob('image/png')),
        [l, t, w, h] = ink.state.rect,
        c = document.createElement('canvas');
      c.width = c.height = 12;
      c.getContext('2d').drawImage(
        f,
        (l + w * 0.2) * f.width,
        (t + h * 0.46) * f.height,
        w * 0.6 * f.width,
        h * 0.08 * f.height,
        0,
        0,
        12,
        12,
      );
      return [...c.getContext('2d').getImageData(0, 0, 12, 12).data];
    });
  const dry = await middle();
  await two('touchStart', 0);
  for (let i = 1; i <= 12; i++) await two('touchMove', i / 12);
  await two('touchEnd');
  const wet = diff(dry, await middle());
  const laid = (await st(p)).covered;
  check('two fingers are two brushes', laid > 0.04 && wet < 6, laid.toFixed(2) + ' painted, between them ' + wet.toFixed(1));
  await p.context().close();
} else
  console.log('  --  skipped in WebKit: a real finger, two fingers, a finger that scrolls past (only Chromium can send them)');
{
  // a picture that does not arrive, and then does
  const p = await open({}, '?demo=0'),
    ids = await p.evaluate(() => ink.styles.map((s) => s.id)),
    last = ids.at(-1);
  if (ids.length > 1) {
    await p.route(`**/*-${last}.webp`, (r) => r.abort());
    await p.evaluate((id) => ink.show(id), ids.at(-2));
    await done(p);
    await p.evaluate(() => ink.finish());
    await p.waitForTimeout(800);
    const stays = (await st(p)).done && (await st(p)).to === ids.at(-2);
    await p.unroute(`**/*-${last}.webp`);
    const m = await mean(p);
    await p.evaluate(() => ink.finish());
    await p.waitForFunction((id) => ink.state.to === id && !ink.state.done, last, { timeout: 20000 }).catch(() => {});
    check(
      'a picture that does not load: the sheet stays, and the next try works',
      stays && (await done(p)) && (await st(p)).to === last && changed(m, await mean(p)) > 2.5,
    );
  }
  // a GPU that goes away while the sheet is turned
  const first = ids[0];
  await p.evaluate(() => ink.show('photo'));
  await done(p);
  const light = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  await p.evaluate(async (id) => {
    const x = ink.canvas.getContext('webgl2').getExtension('WEBGL_lose_context');
    x.loseContext();
    await new Promise((r) => setTimeout(r, 100));
    ink.show(id);
    await new Promise((r) => setTimeout(r, 200));
    const back = new Promise((r) => ink.on('restored', r));
    x.restoreContext();
    await back;
  }, first);
  const ended = await done(p),
    lit = light(await heart(p));
  check(
    'a GPU lost while the sheet is turned: the painting still comes',
    ended && (await st(p)).to === first && lit > 90,
    lit.toFixed(0),
  );
  // and while the window changes its shape, as when a phone is turned in the background
  const shapes = [];
  for (const size of [
    { width: 760, height: 780 },
    { width: 1180, height: 700 },
  ]) {
    await p.evaluate(() => (window.gpu = ink.canvas.getContext('webgl2').getExtension('WEBGL_lose_context')).loseContext());
    await p.waitForTimeout(100);
    await p.setViewportSize(size);
    await p.waitForTimeout(250);
    await p.evaluate(async () => {
      const back = new Promise((r) => ink.on('restored', r));
      gpu.restoreContext();
      await back;
    });
    await p.waitForTimeout(250);
    shapes.push(light(await heart(p)));
  }
  check(
    '  and while the window is resized: the painting is still there',
    Math.min(...shapes) > 90,
    shapes.map((x) => x.toFixed(0)).join(' '),
  );
  // and in the middle of a stroke
  await p.evaluate(() => ink.show('photo'));
  await done(p);
  await p.evaluate(() =>
    ink.stroke(
      [
        [0.1, 0.4],
        [0.9, 0.5],
      ],
      { ms: 300 },
    ),
  );
  await p.waitForTimeout(600);
  const had = (await st(p)).covered;
  await p.evaluate(async () => {
    const x = ink.canvas.getContext('webgl2').getExtension('WEBGL_lose_context');
    x.loseContext();
    await new Promise((r) => setTimeout(r, 100));
    const back = new Promise((r) => ink.on('restored', r));
    x.restoreContext();
    await back;
  });
  check(
    '  and in the middle of one: what was painted is laid down again',
    had > 0.05 && (await st(p)).covered >= had * 0.9,
    had.toFixed(2),
  );
  await p.context().close();
}
// the options, in a page that is not ours
{
  let p = await embed({ fit: 'cover' }, { viewport: { width: 390, height: 700 } });
  await p.evaluate(() => ink.finish());
  check('cover: the seal is inside the picture you see', (await done(p)) && (await sealSeen(p)));
  await p.context().close();
  p = await embed({ loop: false });
  const last = await p.evaluate(() => ink.styles.at(-1).id);
  check(
    'start at a style: painted and sealed',
    await (async () => {
      const q = await embed({ start: last });
      const ok = (await st(q)).done && (await st(q)).to === last && (await sealSeen(q));
      await q.context().close();
      return ok;
    })(),
  );
  await p.evaluate((id) => ink.show(id), last);
  await done(p);
  await p.evaluate(() => ink.finish());
  await p.waitForTimeout(400);
  check('loop: false stays on the last painting', (await st(p)).done && (await st(p)).to === last);
  await p.context().close();
  p = await embed({});
  const first = await p.evaluate(() => ink.styles[0].id);
  await p.evaluate(() =>
    ink.stroke(
      [
        [0.1, 0.4],
        [0.9, 0.5],
      ],
      { ms: 400 },
    ),
  );
  await p.waitForTimeout(700);
  await p.evaluate(
    async ([a, b]) => {
      ink.show(a);
      await new Promise((r) => setTimeout(r, 60)); // while the sheet is still being cleared for the first
      ink.show(b);
    },
    [last, first],
  );
  await p.waitForTimeout(500);
  check('asked for two styles in a row, it paints the last one', (await done(p)) && (await st(p)).to === first);
  check('  no errors', !p.errs.length, p.errs[0] || '');
  await p.context().close();
}
// what goes wrong on real devices: a lost GPU, a turned phone, a page scrolled away, a change of mind
{
  const p = await open({}, '?demo=0'),
    bx = await boxOf(p);
  await p.mouse.move(bx.x, bx.y + bx.h * 0.4);
  await p.mouse.down();
  await sweep(p, bx, 0.4, 600);
  await p.mouse.up();
  const half = (await st(p)).covered;
  await p.setViewportSize({ width: 800, height: 1000 });
  await p.waitForTimeout(600);
  check(
    'a half-painted sheet survives a turned phone',
    half > 0.1 &&
      Math.abs((await st(p)).covered - half) < 0.02 &&
      (await p.evaluate(() => ink.state.from === 'photo' && !ink.state.done)),
  );
  await p.evaluate(() => ink.show(ink.styles.at(-1).id));
  check(
    'another style can be chosen half way',
    (await done(p)) && (await p.evaluate(() => ink.state.to === ink.styles.at(-1).id)),
  );
  await p.waitForTimeout(2600);
  const before = await heart(p);
  const back = await p.evaluate(() => {
    const x = ink.canvas.getContext('webgl2').getExtension('WEBGL_lose_context');
    const r = new Promise((k) => ink.on('restored', () => k(true)));
    x.loseContext();
    setTimeout(() => x.restoreContext(), 300);
    return Promise.race([r, new Promise((k) => setTimeout(() => k(false), 8000))]);
  });
  await p.waitForTimeout(300);
  const now = diff(before, await heart(p));
  check('after the GPU is lost the finished painting is still there', back && now < 3, now.toFixed(1));
  const mid = await p.evaluate(async () => {
    const x = ink.canvas.getContext('webgl2').getExtension('WEBGL_lose_context');
    x.loseContext();
    setTimeout(() => x.restoreContext(), 500);
    const f = await createImageBitmap(await ink.toBlob()),
      c = new OffscreenCanvas(1, 1).getContext('2d');
    c.drawImage(f, 4, 4, 1, 1, 0, 0, 1, 1);
    return c.getImageData(0, 0, 1, 1).data[0];
  });
  check('saved while the GPU is away: the picture, not a black one', mid > 120, 'paper ' + mid);
  await p.evaluate(() => {
    document.getElementById('stage').style.transform = 'translateY(-3000px)';
    ink.finish();
  });
  await p.waitForTimeout(300);
  check(
    'scrolled away, its clock stops',
    await p.evaluate(
      () =>
        new Promise((r) => {
          const raf = window.requestAnimationFrame;
          let n = 0;
          window.requestAnimationFrame = (f) => {
            n++;
            return raf(f);
          };
          setTimeout(() => {
            window.requestAnimationFrame = raf;
            r(n === 0);
          }, 600);
        }),
    ),
  );
  await p.evaluate(() => {
    document.getElementById('stage').style.transform = '';
  });
  check('and goes on when it is back', await done(p));
  await p.evaluate(() => {
    ink.canvas.focus();
  });
  await p.keyboard.press('Enter');
  await p.waitForTimeout(200);
  check('Enter paints the next one', !(await st(p)).done && (await done(p)));
  check('  no errors', !p.errs.length, p.errs[0] || '');
  await p.context().close();
}
{
  const p = await open({}, '', noWebGL);
  const m0 = await mean(p),
    turned = p.evaluate(
      () =>
        new Promise((r) => {
          ink.on('complete', (e) => r(e.id));
          document.querySelector('#stage > div > img').focus();
        }),
    );
  await p.waitForTimeout(100);
  await p.keyboard.press('Enter');
  const id = await turned;
  await p.waitForTimeout(600);
  const save = p.waitForEvent('download', { timeout: 5000 }).then(
    () => true,
    () => false,
  );
  await p.locator('#bar button').last().click();
  check(
    'without WebGL2: a tap or Enter turns the page, and it can be saved',
    id !== 'photo' && diff(m0, await mean(p)) > 1 && (await save),
  );
  await p.context().close();
}
{
  const p = await open({ reducedMotion: 'reduce' });
  await p.waitForTimeout(3000);
  await sweep(p, await boxOf(p), 0.4, 400);
  check('reduced motion: nothing moves until asked', !(await st(p)).covered);
  const t0 = Date.now();
  await p.evaluate(() => ink.finish());
  await p.waitForTimeout(250);
  const mid = (await st(p)).covered;
  check(
    'reduced motion: the painting fades in, no ink runs',
    (await done(p, 4000)) && !mid && Date.now() - t0 < 3000,
    Date.now() - t0 + ' ms',
  );
  await p.context().close();
}
// put in and taken out again, with and without WebGL2; a paper colour from a CSS variable; one hiccup
for (const flat of [false, true]) {
  const p = await embed({ paper: 'var(--sheet)' }, {}, flat ? noWebGL : undefined, '--sheet: rgb(200, 220, 240)');
  const r = await p.evaluate(async () => {
    const el = document.getElementById('stage'),
      m = await createImageBitmap(await ink.toBlob()),
      c = new OffscreenCanvas(1, 1).getContext('2d');
    c.drawImage(m, -2, -2);
    const [red, , blue] = c.getImageData(0, 0, 1, 1).data;
    ink.destroy();
    return { paper: red > 170 && blue > red, left: el.childElementCount, style: el.style.background + el.style.position };
  });
  check(
    `${flat ? 'without WebGL2: ' : ''}the paper takes a CSS variable, and destroy() leaves nothing behind`,
    r.paper && !r.left && !r.style,
    JSON.stringify(r),
  );
  await p.context().close();
}
{
  const p = await embed({});
  const q = await p.evaluate(async () => {
    ink.stroke(
      [
        [0.1, 0.3],
        [0.9, 0.3],
      ],
      { ms: 2500 },
    );
    const gaps = [];
    await new Promise((r) => {
      const t0 = performance.now();
      let last = t0;
      requestAnimationFrame(function count() {
        const t = performance.now();
        gaps.push(Math.min(t - last, 34));
        last = t;
        if (t - t0 < 1500) requestAnimationFrame(count);
        else r();
      });
    });
    const before = ink.state.quality,
      usual = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    const t = performance.now();
    while (performance.now() - t < 180); // the page is busy with something else, once
    await new Promise((r) => setTimeout(r, 400));
    return [before, ink.state.quality, usual];
  });
  // where every frame is late the quality goes down, and should: nothing can be said about one hiccup then
  if (q[2] > 18) console.log(`  --  one hiccup of the page: not judged, frames take ${q[2].toFixed(0)} ms here anyway`);
  else check('one hiccup of the page does not lower the quality', q[0] === q[1], q.slice(0, 2).join(' '));
  await p.context().close();
}
{
  // a slow line: paper, never a black hole
  slow = 2500;
  const p = await embed({});
  await p.waitForFunction(() => document.querySelector('canvas').width > 300, null, { timeout: 20000 });
  const before = await onScreen(p);
  slow = 0;
  await p.evaluate(() => ink.ready.then(() => true));
  const after = await onScreen(p);
  check(
    'while the pictures load there is paper, then the photo',
    Math.min(...before) > 180 && diff(before, after) > 3,
    `${Math.min(...before).toFixed(0)}, ${diff(before, after).toFixed(0)}`,
  );
  await p.context().close();
}
{
  // the very first painting does not arrive
  const id = JSON.parse(readFileSync(join(dir, 'scene.json'))).paintings[0].id;
  missing = `-${id}.webp`;
  const p = await embed({});
  const there = await p.evaluate(() => ink.state),
    seen = await mean(p);
  missing = '';
  await p.evaluate(() => ink.finish());
  check(
    'the first painting does not load: the photo is there, and the next try works',
    there.to === 'photo' &&
      there.done &&
      Math.max(...seen) - Math.min(...seen) > 20 &&
      (await done(p)) &&
      (await st(p)).to === id,
  );
  await p.context().close();
}
{
  // 'begin' says where the ink is going, also when the goal changes on the way
  const p = await embed({});
  const told = await p.evaluate(async () => {
    const told = [],
      ids = ink.styles.map((s) => s.id),
      last = ids.at(-1);
    ink.on('begin', (d) => told.push(d.from + '>' + d.to));
    await ink.show(ids[0]);
    while (ink.state.covered < 0.05) await new Promise((r) => setTimeout(r, 50));
    await ink.show(last);
    while (!ink.state.done) await new Promise((r) => setTimeout(r, 100));
    return [told.join(' '), ids.length > 1 ? `photo>${ids[0]} photo>${last}` : `photo>${last}`];
  });
  check('begin tells where the ink goes', told[0] === told[1], told[0]);
  await p.context().close();
}
if (!safari) {
  // a visitor who scrolls past with a finger leaves no mark; one who goes across paints
  const p = await embed(
      { touch: 'pan-y' },
      { viewport: { width: 390, height: 700 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
    ),
    cdp = await p.context().newCDPSession(p);
  await p.evaluate(() => (document.body.style.height = '3000px'));
  const go = async (x0, y0, x1, y1) => {
    const at = (type, k) =>
      cdp.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: type === 'touchEnd' ? [] : [{ x: x0 + (x1 - x0) * k, y: y0 + (y1 - y0) * k }],
      });
    await at('touchStart', 0);
    for (let i = 1; i <= 16; i++) {
      await at('touchMove', i / 16);
      await p.waitForTimeout(12);
    }
    await at('touchEnd');
    await p.waitForTimeout(300);
    return (await st(p)).covered;
  };
  // the same on a busy page, where the word that it is a scroll comes late
  const late = await p.evaluate(async () => {
    const send = (type, y) =>
      ink.canvas.dispatchEvent(
        new PointerEvent(type, { pointerId: 77, pointerType: 'touch', clientX: 200, clientY: y, bubbles: true }),
      );
    send('pointerdown', 450);
    send('pointermove', 425);
    send('pointermove', 300);
    await new Promise((r) => setTimeout(r, 300));
    send('pointercancel', 300);
    await new Promise((r) => setTimeout(r, 100));
    return ink.state.covered;
  });
  check('a scroll that a busy page hears of late leaves no mark either', late === 0, late.toFixed(2));
  const past = await go(200, 520, 205, 180),
    moved = await p.evaluate(() => scrollY);
  await p.evaluate(() => scrollTo(0, 0));
  const across = await go(60, 340, 330, 350);
  check(
    'in a page that scrolls: a finger going past leaves no mark, one going across paints',
    past === 0 && moved > 50 && across > 0.05,
    `${past.toFixed(2)} ${moved.toFixed(0)}px ${across.toFixed(2)}`,
  );
  await p.context().close();
}
// saving, when the files are on another server; and the seal, which may be missing
for (const [what, lost] of [
  ['files from another origin: the picture is saved with its seal, at once', ''],
  ['without its seal file the picture is saved all the same', 'seal'],
]) {
  missing = lost;
  const p = await embed({ src: `http://127.0.0.1:${cdn.address().port}/` });
  const red = await p
    .evaluate(async () => {
      const saved = new Promise((ok) => ink.on('complete', ({ id }) => id !== 'photo' && ok(ink.toBlob())));
      ink.show(ink.styles[0].id);
      const m = await createImageBitmap(await saved),
        at = document.querySelector('#stage > img'),
        c = new OffscreenCanvas(m.width, m.height).getContext('2d'),
        k = m.width / innerWidth;
      c.drawImage(m, 0, 0);
      const d = c.getImageData(at.offsetLeft * k, at.offsetTop * k, at.clientWidth * k || 1, at.clientHeight * k || 1).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) n += d[i] > 130 && d[i + 1] < 110 && d[i + 2] < 110;
      return n / (d.length / 4);
    })
    .catch((e) => e.message);
  const has = JSON.parse(readFileSync(join(dir, 'scene.json'))).seal;
  check(what, typeof red === 'number' && (lost || !has || red > 0.2), typeof red === 'number' ? red.toFixed(2) + ' red' : red);
  missing = '';
  await p.context().close();
}
{
  const p = await embed({ manual: true });
  const n = await p.evaluate(async () => {
    const line = [
        [0.1, 0.5],
        [0.9, 0.5],
      ],
      seen = [];
    ink.stroke(line, { ms: 300 });
    const c = ink.state.covered;
    await new Promise((r) => setTimeout(r, 500));
    seen.push(ink.state.covered === c);
    for (let i = 0; i < 25; i++) ink.tick();
    seen.push(ink.state.covered > c + 0.05);
    const d = ink.state.covered;
    ink.stroke(
      [
        [0.1, 0.1],
        [0.9, 0.1],
      ],
      { ms: 0 },
    );
    seen.push(ink.state.covered > d);
    return seen;
  });
  const ran = await p.evaluate(async () => {
    const go = () => {
      let most = 0;
      for (let i = 0; i < 1200 && !ink.state.done; i++) {
        ink.tick(1 / 60);
        most = Math.max(most, ink.state.covered);
      }
      return ink.state.done && most > 0.1;
    };
    ink.finish();
    const first = go();
    await ink.show('photo');
    return [first, go()];
  });
  check('manual: finish() and show() run by ink too', ran.every(Boolean), ran.join(' '));
  check('manual: a stroke moves only with tick(), and ms: 0 is at once', n.every(Boolean) && !p.errs.length, n.join(' '));
  await p.context().close();
}
{
  // a hand that stays on the sheet until the ink is dry, and only then lifts
  const p = await embed({ demo: false, rest: 1, finishAt: 0.95 }),
    bx = await boxOf(p);
  await p.mouse.move(bx.x, bx.y + bx.h * 0.2);
  await p.mouse.down();
  for (const y of [0.2, 0.5, 0.8]) await sweep(p, bx, y, 400);
  await p.waitForFunction(() => !ink.state.busy, null, { timeout: 30000 }).catch(() => {});
  await p.waitForTimeout(1500);
  const held = await st(p);
  await p.mouse.up();
  check(
    'a hand that rests on the sheet and lifts later: the sheet finishes then',
    !held.done && held.covered > 0.22 && (await done(p, 20000)),
    held.covered.toFixed(2),
  );
  await p.context().close();
}
{
  const p = await embed({ demo: false, rest: 8, finishAt: 0.95 });
  const n = await p.evaluate(async () => {
    const line = (y) => [
      [0.02, y],
      [0.98, y],
    ];
    for (const y of [0.15, 0.4, 0.65]) ink.stroke(line(y), { ms: 400 });
    let at = 0;
    ink.on('flood', () => (at = performance.now()));
    const t = performance.now();
    while (!at && performance.now() - t < 14000) await new Promise((r) => setTimeout(r, 100));
    const late = document.createElement('div'); // an element that a script adds long after the player has loaded
    late.dataset.inkBloom = '.';
    late.style.height = '300px';
    document.body.append(late);
    await new Promise((r) => setTimeout(r, 200));
    const started = !!late.inkBloom;
    late.inkBloom?.ready.catch(() => {});
    late.inkBloom?.destroy();
    late.remove();
    await new Promise((r) => setTimeout(r, 50));
    document.body.append(late);
    await new Promise((r) => setTimeout(r, 200));
    const again = late.querySelectorAll('canvas').length === 1;
    late.inkBloom?.ready.catch(() => {});
    late.inkBloom?.destroy();
    return [at ? (at - t) / 1000 : 0, started, again];
  });
  const on = await embed({ demo: false });
  const went = await on.evaluate(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms)),
      warned = [],
      say = console.warn;
    ink.finish();
    await wait(200);
    ink.stroke(
      [
        [0.3, 0.3],
        [0.4, 0.3],
      ],
      { ms: 100 },
    );
    for (let i = 0; i < 90 && !ink.state.done; i++) await wait(100);
    const { createInkBloom } = await import(new URL('/ink-bloom.js', location.href).href);
    console.warn = (t) => warned.push(String(t));
    const d = document.createElement('div'),
      x = createInkBloom(d, { src: '/', tier: 'xl', fit: 'foo', finishAt: 'x', bloom: 0, maxDpr: 0, rest: -1 });
    x.ready.catch(() => {});
    x.destroy();
    console.warn = say;
    return [ink.state.done, warned.length];
  });
  check('a stroke from a script while the sheet finishes itself does not stop it', went[0]);
  check('an option that makes no sense is named and the usual one used', went[1] === 6, went[1] + ' of 6');
  await on.context().close();
  check('rest: 8 finishes the sheet after eight quiet seconds', n[0] > 7.5 && n[0] < 11, n[0].toFixed(1) + ' s');
  check('an element added later starts by itself', n[1]);
  check('destroyed, taken out and put back: it starts again', n[2]);
  const ok = await p.evaluate(async () => {
    const { createInkBloom } = await import(new URL('/ink-bloom.js', location.href).href);
    for (let i = 0; i < 20; i++) {
      const d = document.createElement('div'),
        x = createInkBloom(d, { src: '/' });
      x.ready.catch(() => {});
      x.destroy();
    }
    await new Promise((r) => setTimeout(r, 800));
    return !ink.canvas.getContext('webgl2').isContextLost();
  });
  check('twenty others destroyed before they were ready: this one keeps its GPU', ok);
  await p.context().close();
}
{
  // the options that only change the look
  const p = await embed({ demo: false, margin: [0.2, 0.2], hover: false, seal: false, tier: 'sm', bloom: 1.5 });
  const n = await p.evaluate(async () => {
    const r = ink.state.rect;
    const files = performance.getEntriesByType('resource').map((e) => e.name);
    let bad = '';
    const first = ink.show(ink.styles.at(-1).id); // a wrong name after it must not cancel it
    await ink.show('no-such-style').catch((e) => (bad = e.message));
    await first;
    await new Promise((r) => (ink.state.done ? r() : ink.on('complete', r)));
    const seal = document.querySelector('#stage > img');
    return {
      margin: r[0] >= 0.199 && r[1] >= 0.17 && r[0] + r[2] <= 0.801,
      small: files.some((f) => /sm-/.test(f)) && !files.some((f) => /lg-/.test(f)),
      bad: /no style/.test(bad) && ink.state.to === ink.styles.at(-1).id,
      seal: !seal || +seal.style.opacity === 0,
    };
  });
  check('margin, tier and seal: false do what they say', n.margin && n.small && n.seal, JSON.stringify(n));
  check('a wrong name is refused and does not cancel the call before it', n.bad);
  await p.evaluate(() => ink.show('photo'));
  await done(p);
  const was = (await st(p)).covered;
  for (let i = 0; i < 12; i++) await p.mouse.move(200 + i * 30, 300);
  await p.waitForTimeout(300);
  const passed = (await st(p)).covered;
  await p.mouse.down();
  for (let i = 12; i > 0; i--) await p.mouse.move(200 + i * 30, 300);
  await p.mouse.up();
  await p.waitForTimeout(500);
  check(
    'hover: false paints only with the button down',
    (await st(p)).covered > 0.02 && Math.abs(passed - was) < 0.01,
    `${was} ${passed} ${(await st(p)).covered}`,
  );
  await p.context().close();
}
await b.close();
srv.close();
cdn.close();
const bad = results.filter((r) => !r.ok).length;
writeFileSync(join(out, 'report.json'), JSON.stringify({ passed: !bad, ...note, results }, null, 1));
console.log(
  `\n${bad ? bad + ' FAILED' : 'all passed'}. Now look at ${join(out, 'desktop.jpg')} and phone.jpg: passing means it works, not that it is beautiful.`,
);
process.exit(bad ? 1 : 0);
