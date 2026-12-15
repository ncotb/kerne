import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coverBox, heightFor, matte, modelRect, placement } from '../src/screenshot.ts';
import { atFullSize, withAspect, withBorder, withHeight, withWidth } from '../src/screenshot-dialog.ts';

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

test('placement: as it is where it fits, else scaled down to fit, centred, an odd pixel over to the right and below',
  () => {
  assert.deepEqual(placement(100, 50, 120, 70, 4), { left: 10, top: 10, width: 100, height: 50 });
  assert.deepEqual(placement(100, 50, 121, 71, 4), { left: 10, top: 10, width: 100, height: 50 });
  assert.deepEqual(placement(100, 50, 122, 72, 4), { left: 11, top: 11, width: 100, height: 50 });
  // Wider than the inside: halved, its proportions kept; centred down.
  assert.deepEqual(placement(200, 100, 108, 108, 4), { left: 4, top: 29, width: 100, height: 50 });
  // Taller: a quarter, 12.5 wide cut to 12.
  assert.deepEqual(placement(50, 400, 100, 100, 0), { left: 44, top: 0, width: 12, height: 100 });
  // A third: the width the inside's whole, not a pixel short.
  assert.deepEqual(placement(300, 7, 104, 100, 2), { left: 2, top: 49, width: 100, height: 2 });
  // 22 x 15 / 22 is a hair under 15 in doubles: still 15.
  assert.deepEqual(placement(22, 1, 15, 10, 0), { left: 0, top: 4, width: 15, height: 1 });
  // Scaled below a pixel: a pixel.
  assert.deepEqual(placement(1000, 1, 10, 10, 0), { left: 0, top: 4, width: 10, height: 1 });
  // Exactly the inside: as it is.
  assert.deepEqual(placement(100, 50, 100, 50, 0), { left: 0, top: 0, width: 100, height: 50 });
});

test('the size fields: full size with the border; width or height typed, the ratio follows; the ratio typed, the '
  + 'height; the border typed, the size by twice the change; each side 1 to 10000, a pixel inside the border', () => {
  const f = atFullSize(100, 50, 4);
  assert.deepEqual(f, { width: 108, height: 58, aspect: 1.862, border: 4 });
  assert.deepEqual(atFullSize(20000, 10, 4), { width: 10000, height: 18, aspect: 555.556, border: 4 });
  assert.deepEqual(withWidth(f, 200), { width: 200, height: 58, aspect: 3.448, border: 4 });
  assert.deepEqual(withWidth(f, 199.6), { width: 200, height: 58, aspect: 3.448, border: 4 });
  // (Below 1: 1, and no border left room.)
  assert.deepEqual(withWidth(f, 0), { width: 1, height: 58, aspect: 0.017, border: 0 });
  assert.deepEqual(withWidth(f, NaN), f);
  assert.deepEqual(withHeight(f, 1e6), { width: 108, height: 10000, aspect: 0.011, border: 4 });
  assert.deepEqual(withHeight(f, 5), { width: 108, height: 5, aspect: 21.6, border: 2 });
  // (Even: a pixel left inside, not none.)
  assert.deepEqual(withHeight(f, 6), { width: 108, height: 6, aspect: 18, border: 2 });
  assert.deepEqual(withAspect(f, -2), { width: 108, height: 54, aspect: 2, border: 4 });
  assert.deepEqual(withAspect(f, 1.23456), { width: 108, height: 87, aspect: 1.235, border: 4 });
  // (0: the least, 0.001; the height then past 10000, cut, and the ratio the size's.)
  assert.deepEqual(withAspect(f, 0), { width: 108, height: 10000, aspect: 0.011, border: 4 });
  assert.deepEqual(withAspect(f, NaN), f);
  assert.deepEqual(withBorder(f, 10), { width: 120, height: 70, aspect: 1.714, border: 10 });
  assert.deepEqual(withBorder(f, 0), { width: 100, height: 50, aspect: 2, border: 0 });
  assert.deepEqual(withBorder(f, -3), { width: 100, height: 50, aspect: 2, border: 0 });
  assert.deepEqual(withBorder(f, 100), { width: 300, height: 250, aspect: 1.2, border: 100 });
  assert.deepEqual(withBorder(f, NaN), f);
  // A border past what the size leaves: cut.
  assert.deepEqual(withBorder(withWidth(f, 9), 6), { width: 13, height: 62, aspect: 0.21, border: 6 });
  assert.deepEqual(withBorder(withWidth(f, 9), 7), { width: 15, height: 64, aspect: 0.234, border: 7 });
  assert.deepEqual(withWidth(withBorder(f, 7), 9), { width: 9, height: 64, aspect: 0.141, border: 4 });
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
