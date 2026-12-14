// Screenshots (View's Screenshot...): the model, or the whole window with its controls, as PNG or JPEG, at a width in
// device pixels (the height in proportion). The model is the 3D view alone (the model and the view's background, not
// what's over it: the tree panel, the controls, the status and details, the gnomon), cropped to the pixels the model
// covers (coverBox: the view drawn on black and on white, where they differ, searched for within the box of the
// model's sphere in the view) with a border of the view around them (cut at its edge), read at the canvas's
// resolution: scaled down for a narrower image, and for a wider one more of the view around it, up to the canvas
// (modelShot). The whole window is redrawn from the page's elements by modern-screenshot, or taken from the browser's
// tab capture (getDisplayMedia) where it has one, scaled to the width.
//
// A WebGL canvas reads back blank once its frame has been presented (no preserveDrawingBuffer), so the view is drawn
// and copied in one task (Viewer.snapshot, Viewer.drawView); modern-screenshot is async, so for it the view is laid
// over the canvas as an image first. modern-screenshot is imported only when used (a chunk of its own; Node's tests
// import this module for its geometry).

/** A rectangle in CSS pixels of the window. */
export interface Rect { left: number; top: number; width: number; height: number }

/** A circle in CSS pixels of the window: a sphere as the camera shows it. */
export interface Circle { x: number; y: number; r: number }

/**
 * The model's on-screen box: its circle's square, within the view (what's over the view, the tree panel, the
 * controls, the status and details, isn't in the picture: the model's drawn under them); undefined if none of it is.
 */
export function modelRect(circle: Circle, view: Rect): Rect | undefined {
  const left = Math.max(view.left, circle.x - circle.r), right = Math.min(view.left + view.width, circle.x + circle.r);
  const top = Math.max(view.top, circle.y - circle.r), bottom = Math.min(view.top + view.height, circle.y + circle.r);
  if (!(right - left >= 1 && bottom - top >= 1)) return undefined;
  return { left, top, width: right - left, height: bottom - top };
}

/**
 * The pixels something covers, from the same area drawn on black and on white (RGBA, `width` x `height`): the box of
 * those whose two differ less than the backgrounds do, by three levels or more summed over the channels (less is
 * rounding), in the arrays' pixels; undefined if none do.
 */
export function coverBox(onBlack: Uint8ClampedArray, onWhite: Uint8ClampedArray, width: number, height: number):
  Rect | undefined {
  let left = width, right = -1, top = height, bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = 4 * (y * width + x);
      let d = 0;
      for (let k = 0; k < 3; k++) d += onWhite[i + k]! - onBlack[i + k]!;
      if (d > 762) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      bottom = y;
    }
  }
  return right < 0 ? undefined : { left, top, width: right - left + 1, height: bottom - top + 1 };
}

/** A box grown by `by` on each side, within `within`. */
export function grown(box: Rect, by: number, within: Rect): Rect {
  const left = Math.max(within.left, box.left - by), top = Math.max(within.top, box.top - by);
  const right = Math.min(within.left + within.width, box.left + box.width + by);
  const bottom = Math.min(within.top + within.height, box.top + box.height + by);
  return { left, top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
}

/**
 * The model's image `width` device pixels wide (`k` device pixels a CSS pixel, the canvas's): its box scaled down, or,
 * wider than the box, the box grown about its centre in proportion (a wider border of the view around it) and read at
 * one pixel each, shifted to stay within the view and cut to it where it's larger (`width` beyond the view's is a
 * caller's bug: the dialog clamps it). `crop` in CSS pixels; `width` and `height` the image's.
 */
export function modelShot(box: Rect, view: Rect, k: number, width: number): { crop: Rect; width: number;
  height: number } {
  const full = Math.round(box.width * k);
  if (width <= full) return { crop: box, width: Math.max(1, Math.round(width)), height: heightFor(width, box) };
  const s = width / full;
  const w = Math.min(box.width * s, view.width), h = Math.min(box.height * s, view.height);
  const fit = (centre: number, size: number, start: number, span: number) =>
    Math.min(Math.max(centre - size / 2, start), start + span - size);
  const crop = { left: fit(box.left + box.width / 2, w, view.left, view.width),
    top: fit(box.top + box.height / 2, h, view.top, view.height), width: w, height: h };
  return { crop, width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) };
}

/** The height of an image `width` wide, in proportion to a box. */
export function heightFor(width: number, box: { width: number; height: number }): number {
  return Math.max(1, Math.round(width * box.height / box.width));
}

/** A canvas `width` pixels wide of `source`'s part `crop` (in the source's own pixels), scaled smoothly. */
export function scaledCanvas(source: CanvasImageSource, crop: Rect, width: number): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(width));
  out.height = heightFor(out.width, crop);
  const g = out.getContext('2d')!;
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  g.drawImage(source, crop.left, crop.top, crop.width, crop.height, 0, 0, out.width, out.height);
  return out;
}

/**
 * The view's pixels with a transparent background, from the same view drawn on black and on white (difference
 * matting): the renderer's canvas is opaque and its post-processing doesn't carry alpha, but every pass blends with
 * the background alike, so where a pixel is a coverage a of colour F, on black it's a F and on white a F + (1 - a).
 * In sRGB values, not linear: the antialiasing (SMAA) runs after the output's sRGB encoding, and image viewers
 * composite in sRGB too, so the image over the view's background is the view again (exactly over black or white,
 * transparent parts included, whose blending happens before the encoding), but for a few pixels of the outline, where
 * SMAA's edge detection itself depends on the background. Both arrays are RGBA of the same size; the result is RGBA
 * with straight (not premultiplied) alpha.
 */
export function matte(onBlack: Uint8ClampedArray, onWhite: Uint8ClampedArray): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(onBlack.length);
  for (let i = 0; i < onBlack.length; i += 4) {
    let d = 0;
    for (let k = 0; k < 3; k++) d += onWhite[i + k]! - onBlack[i + k]!;
    const a = Math.min(255, Math.max(0, 255 - d / 3));
    for (let k = 0; k < 3; k++) out[i + k] = a > 0 ? Math.round(255 * onBlack[i + k]! / a) : 0;
    out[i + 3] = Math.round(a);
  }
  return out;
}

export type ImageFormat = 'png' | 'jpeg';

/** A canvas's image as bytes; JPEG on the view's own background (it has no alpha). */
export function encode(canvas: HTMLCanvasElement, format: ImageFormat, background: string): Promise<Blob> {
  let c = canvas;
  if (format === 'jpeg') {
    c = document.createElement('canvas');
    c.width = canvas.width;
    c.height = canvas.height;
    const g = c.getContext('2d')!;
    g.fillStyle = background;
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(canvas, 0, 0);
  }
  return new Promise((resolve, reject) => c.toBlob((b) => b ? resolve(b) : reject(new Error('the image could not be '
    + 'encoded')), format === 'png' ? 'image/png' : 'image/jpeg', 0.92));
}

/**
 * The whole window redrawn from its elements, `width` pixels wide. `view` gives the 3D view as an image (drawn and
 * read in one task), laid over its canvas while the page is drawn, under what's drawn over the view (the details box,
 * the status line: being positioned, it would hide those that come before it); dialogs are left out.
 */
export async function redrawWindow(canvas: HTMLCanvasElement, view: () => string, width: number):
  Promise<HTMLCanvasElement> {
  const r = canvas.getBoundingClientRect();
  const img = document.createElement('img');
  img.src = view();
  Object.assign(img.style, { position: 'fixed', left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`,
    height: `${r.height}px`, pointerEvents: 'none', zIndex: '0' });
  canvas.parentElement!.prepend(img);
  try {
    await img.decode();
    const { domToCanvas } = await import('modern-screenshot');
    const w = window.innerWidth, h = window.innerHeight;
    return await domToCanvas(document.body, { width: w, height: h, scale: width / w,
      filter: (n) => n !== canvas && !(n instanceof HTMLDialogElement) });
  } finally {
    img.remove();
  }
}

/** Whether the browser can capture its tab (getDisplayMedia): desktop browsers, not phones and tablets. */
export function canCaptureTab(): boolean {
  return typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getDisplayMedia;
}

/**
 * One frame of the browser's capture of this tab (the browser asks first; it may offer other tabs or windows, and
 * then that's what's taken), `width` pixels wide. Rejects if the user refuses.
 */
export async function captureTab(width: number): Promise<HTMLCanvasElement> {
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: 'browser' }, audio: false,
    preferCurrentTab: true, selfBrowserSurface: 'include' } as DisplayMediaStreamOptions);
  try {
    const video = document.createElement('video');
    video.muted = true;
    video.srcObject = stream;
    await video.play();
    // (A couple of frames, so the frame is of the page as it is, not as the capture began.)
    for (let k = 0; k < 2; k++) await new Promise((r) => requestAnimationFrame(r));
    return scaledCanvas(video, { left: 0, top: 0, width: video.videoWidth, height: video.videoHeight }, width);
  } finally {
    for (const t of stream.getTracks()) t.stop();
  }
}
