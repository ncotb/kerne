import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coverBox, grown, heightFor, matte, modelRect, modelShot } from '../src/screenshot.ts';

const view = { left: 300, top: 0, width: 900, height: 800 };

test("the model's box: its circle's square within the view; none when out of it", () => {
  const free = { left: 300, top: 0, width: 655, height: 800 };
  assert.deepEqual(modelRect({ x: 600, y: 400, r: 100 }, free), { left: 500, top: 300, width: 200, height: 200 });
  // Larger than the view: cut to it, on each side.
  assert.deepEqual(modelRect({ x: 600, y: 400, r: 1000 }, free), free);
  // Partly past the right and the top.
  assert.deepEqual(modelRect({ x: 900, y: 50, r: 100 }, free), { left: 800, top: 0, width: 155, height: 150 });
  assert.equal(modelRect({ x: 100, y: 400, r: 100 }, free), undefined);
  assert.equal(modelRect({ x: 600, y: 400, r: 0.2 }, free), undefined);
});

test("the model's image: its box scaled down, or wider, more of the view around it, within the view", () => {
  // Two device pixels a CSS pixel; the box 200 x 100 CSS pixels, so 400 x 200 at full size.
  const k = 2, box = { left: 500, top: 300, width: 200, height: 100 };
  assert.deepEqual(modelShot(box, view, k, 400), { crop: box, width: 400, height: 200 });
  assert.deepEqual(modelShot(box, view, k, 200), { crop: box, width: 200, height: 100 });
  // Twice as wide: twice the box about its centre (600, 350), read one to one.
  assert.deepEqual(modelShot(box, view, k, 800), { crop: { left: 400, top: 250, width: 400, height: 200 },
    width: 800, height: 400 });
  // At the view's left edge: grown, then shifted right to stay within it.
  assert.deepEqual(modelShot({ ...box, left: 300 }, view, k, 800).crop, { left: 300, top: 250, width: 400,
    height: 200 });
  // Taller than the view when grown: cut to its height, the image with it.
  assert.deepEqual(modelShot({ left: 500, top: 100, width: 200, height: 500 }, view, k, 800),
    { crop: { left: 400, top: 0, width: 400, height: 800 }, width: 800, height: 1600 });
  // The view's whole width.
  assert.deepEqual(modelShot(box, view, k, 1800), { crop: { left: 300, top: 125, width: 900, height: 450 },
    width: 1800, height: 900 });
});

test("the model's pixels: where the view on black and on white differ by less than the backgrounds do", () => {
  // 6 x 5 pixels, the background (black, white) everywhere but where set.
  const w = 6, h = 5;
  const area = () => {
    const black = new Uint8ClampedArray(4 * w * h), white = new Uint8ClampedArray(4 * w * h).fill(255);
    const set = (x: number, y: number, b: number[], c: number[]) => {
      const i = 4 * (y * w + x);
      for (let k = 0; k < 3; k++) { black[i + k] = b[k]!; white[i + k] = c[k]!; }
    };
    return { black, white, set };
  };
  const a = area();
  assert.equal(coverBox(a.black, a.white, w, h), undefined);
  // An opaque pixel (the same on both) and a faint outline pixel (a coverage of 2/255: 253 apart, not 255).
  a.set(1, 3, [90, 90, 90], [90, 90, 90]);
  a.set(4, 1, [0, 0, 0], [253, 253, 253]);
  assert.deepEqual(coverBox(a.black, a.white, w, h), { left: 1, top: 1, width: 4, height: 3 });
  // Two levels off the backgrounds in all (rounding): not the model's; three are.
  const b = area();
  b.set(0, 0, [1, 0, 0], [255, 255, 255]);
  b.set(5, 4, [0, 0, 0], [254, 255, 255]);
  b.set(2, 2, [1, 0, 0], [255, 254, 255]);
  assert.equal(coverBox(b.black, b.white, w, h), undefined);
  b.set(3, 1, [1, 1, 0], [255, 254, 255]);
  assert.deepEqual(coverBox(b.black, b.white, w, h), { left: 3, top: 1, width: 1, height: 1 });
  // Every corner.
  const c = area();
  for (const [x, y] of [[0, 0], [5, 4]] as const) c.set(x, y, [10, 20, 30], [10, 20, 30]);
  assert.deepEqual(coverBox(c.black, c.white, w, h), { left: 0, top: 0, width: 6, height: 5 });
});

test('a border: the box grown on each side, cut to what can be seen', () => {
  const free = { left: 300, top: 0, width: 655, height: 800 };
  assert.deepEqual(grown({ left: 500, top: 300, width: 200, height: 100 }, 4, free), { left: 496, top: 296,
    width: 208, height: 108 });
  assert.deepEqual(grown({ left: 500, top: 300, width: 200, height: 100 }, 0, free), { left: 500, top: 300,
    width: 200, height: 100 });
  // At the free area's left and top, and past its right: cut there.
  assert.deepEqual(grown({ left: 301, top: 2, width: 100, height: 100 }, 4, free), { left: 300, top: 0, width: 105,
    height: 106 });
  assert.deepEqual(grown({ left: 900, top: 700, width: 53, height: 99 }, 4, free), { left: 896, top: 696, width: 59,
    height: 104 });
});

test('the height in proportion', () => {
  assert.equal(heightFor(200, { width: 100, height: 50 }), 100);
  assert.equal(heightFor(333, { width: 1000, height: 1 }), 1);
  assert.equal(heightFor(1001, { width: 1000, height: 333 }), 333);
});

test('matte: coverage and colour back from the view on black and on white, blended in sRGB values', () => {
  // Pixels of colour F (sRGB) at coverage a, blended over black and white as the antialiasing does, after encoding.
  const cases: [number[], number][] = [[[200, 40, 10], 1], [[0, 0, 0], 0], [[30, 160, 250], 0.5], [[255, 255, 255],
    0.25], [[0, 0, 0], 1], [[0, 0, 0], 0.12]];
  const black = new Uint8ClampedArray(cases.length * 4), white = new Uint8ClampedArray(cases.length * 4);
  cases.forEach(([f, a], i) => {
    for (let k = 0; k < 3; k++) {
      black[4 * i + k] = Math.round(a * f[k]!);
      white[4 * i + k] = Math.round(a * f[k]! + (1 - a) * 255);
    }
    black[4 * i + 3] = white[4 * i + 3] = 255;
  });
  const out = matte(black, white);
  cases.forEach(([f, a], i) => {
    assert.ok(Math.abs(out[4 * i + 3]! - 255 * a) <= 1, `alpha ${i}: ${out[4 * i + 3]} for ${a}`);
    if (a > 0.2) for (let k = 0; k < 3; k++) assert.ok(Math.abs(out[4 * i + k]! - f[k]!) <= 3, `colour ${i}: ${[
      ...out.slice(4 * i, 4 * i + 3)]} for ${f}`);
    // Over white again, in sRGB: the pixel as it was drawn on white.
    for (let k = 0; k < 3; k++) {
      const back = out[4 * i + 3]! / 255 * out[4 * i + k]! + (1 - out[4 * i + 3]! / 255) * 255;
      assert.ok(Math.abs(back - white[4 * i + k]!) <= 1.5, `over white ${i}: ${back} for ${white[4 * i + k]}`);
    }
  });
  // A pixel the same on both (a solid part, whatever its colour): opaque, as it is.
  assert.deepEqual([...matte(new Uint8ClampedArray([12, 34, 56, 255]), new Uint8ClampedArray([12, 34, 56, 255]))],
    [12, 34, 56, 255]);
});
