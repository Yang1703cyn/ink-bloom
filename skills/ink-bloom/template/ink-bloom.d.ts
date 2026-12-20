export interface InkBloomOptions {
  /** Folder made by build.py. Default '.' */
  src?: string;
  /** 'paper': the photo lies on a sheet of xuan paper and the ink runs past its edge. 'cover': it fills the element. Default 'paper' */
  fit?: 'paper' | 'cover';
  /** [x, y] margins of the sheet, as fractions of the element ('paper' only). */
  margin?: [number, number];
  /** One stroke paints itself at the start, to show what to do. Default true (never with reduced motion, nor when start is a style) */
  demo?: boolean;
  /** A mouse paints by passing over, without pressing. Default true (never with reduced motion) */
  hover?: boolean;
  /** How far the ink runs. 0.6 = tight, 1 = default, 1.5 = very wet; at least 0.1 */
  bloom?: number;
  /** Painted share (0..1) after which the ink finishes the sheet by itself. Use 2 for never: then only finish() or Enter does. Default 0.5 */
  finishAt?: number;
  /** Seconds without a touch after which a sheet that is more than 22% painted finishes itself. Default 3.5 */
  rest?: number;
  /** After the last painting, go back to the photo. false: the last painting stays. Default true */
  loop?: boolean;
  /** Put the red seal on a finished painting. Default true */
  seal?: boolean;
  /** Paper colour, any solid CSS colour, var(--my-paper) too. Match it to your page, and keep it light: ink darkens what it lies on, so on a dark sheet nothing can be seen. Default from scene.json */
  paper?: string;
  /** CSS touch-action. 'none' for a full page, 'pan-y' inside a page that scrolls. Default 'none' */
  touch?: string;
  /** Begin at 'photo' or at a style id, already painted. Default 'photo' */
  start?: string;
  /** Which size of the pictures to load; 'auto' goes by the pixels of the sheet. A size the folder does not have falls back to the one it has. Default 'auto' */
  tier?: 'auto' | 'sm' | 'lg';
  /** Most device pixels per CSS pixel. Default 2. Browsers keep about 16 WebGL canvases alive in a page: with more, the oldest lose theirs. destroy() those that are far away */
  maxDpr?: number;
  /** No clock of its own: ink, seal and stroke() move only when you call tick(). For films and tests. */
  manual?: boolean;
}
export interface InkBloomState {
  /** 'photo' or a style id; undefined before `ready` */ from: string | undefined;
  to: string | undefined;
  done: boolean;
  covered: number;
  busy: boolean;
  frameMs: number;
  quality: 'high' | 'medium' | 'low';
  webgl: boolean;
  /** Where the picture lies in the element: [left, top, width, height], 0..1 */ rect: [number, number, number, number];
}
export interface InkBloom {
  ready: Promise<InkBloom>;
  canvas: HTMLCanvasElement;
  element: HTMLElement;
  readonly state: InkBloomState;
  readonly styles: { id: string; name: string; title: string }[];
  /** ready · begin (the first ink on a sheet, the demo stroke's too: { from, to }) · flood (it starts finishing itself) · complete (seal down) · hint (the demo stroke ended) · restored (the GPU came back) · error (a picture did not load: { id, error }; the sheet before it stays, and it is tried again next time. When the first painting is missing the photo stays and `ready` still resolves; `ready` rejects only without scene.json or the photo). Without WebGL2 there is no ink to wait for: begin and complete, no flood. Also sent as DOM events: 'inkready', 'inkcomplete', … Returns an unsubscribe function. */
  on(name: 'ready' | 'begin' | 'flood' | 'complete' | 'hint' | 'restored' | 'error', fn: (detail: any) => void): () => void;
  /** Paint a stroke by code. Points are [x, y] in 0..1 of the photo, from the top left. Each stroke has a brush of its own, so several can run at once. ms: 0 is at once. */
  stroke(points: [number, number][], options?: { ms?: number; ink?: number }): void;
  /** One touch of the brush; it joins the one before it until lift(). Before `ready` dab, tick and redraw do nothing; stroke, finish and show wait. */
  dab(x: number, y: number, ms?: number, ink?: number): void;
  lift(): void;
  /** Let the ink finish the sheet by itself. On a finished sheet: go on to the next painting. Enter and Space do this. */
  finish(): void;
  /** Go to a style id, or 'photo', by ink. Rejects when there is no such style, or (with an `error` event) when its picture does not load. Called twice in a row, the last call wins. Resolves when the ink sets out, not when it is dry: for that, on('complete'). */
  show(id: string): Promise<void>;
  /** The sheet with its seal, as you see it now. If the GPU is lost at that moment it waits for it, and gives null when it does not come back within 4 s. The pictures may come from another origin if it sends CORS headers. */
  toBlob(type?: string, quality?: number): Promise<Blob | null>;
  tick(dt?: number): void;
  redraw(): void;
  destroy(): void;
}
/** The same without a script: `<div data-ink-bloom="/ink/" data-touch="pan-y">`. Its object is then `el.inkBloom`. Elements added later start too; call `el.inkBloom.destroy()` before you take one away; put back into the page, it starts again. */
export function createInkBloom(element: HTMLElement, options?: InkBloomOptions): InkBloom;
declare global {
  interface HTMLElement {
    /** The object of an element that started by itself (`data-ink-bloom`). */
    inkBloom?: InkBloom;
  }
}
