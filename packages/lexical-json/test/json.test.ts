import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { formatInt, formatReal, formatString, JSON_PARSE_MESSAGES, type JsonParseCode, JsonParseError, parseJson,
  stringify, type JsonValue } from '../src/index.ts';

let seed = 4242;
const rand = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0);

test('numbers: integers are bigints, reals are numbers, by lexical form', () => {
  assert.deepEqual(parseJson('[0,-0,5,-12,9007199254740993,123456789012345678901234567890]'),
    [0n, 0n, 5n, -12n, 9007199254740993n, 123456789012345678901234567890n]);
  const reals = parseJson('[0.0,-0.0,5.0,5e0,5E+0,1e-7,-1.5e-300,0.1,1e-400]') as number[];
  assert.ok(Object.is(reals[1], -0));
  assert.deepEqual(reals.slice(2), [5, 5, 5, 1e-7, -1.5e-300, 0.1, 0]); // underflow reads as 0, as with JSON.parse
});

test('formatReal: a point or exponent always; exact round trip of random doubles', () => {
  const cases: [number, string][] = [
    [5, '5.0'], [0, '0.0'], [-0, '-0.0'], [0.25, '0.25'], [-1.5, '-1.5'], [1e-7, '1e-7'], [1e21, '1e+21'],
    [123456789012345680000, '123456789012345680000.0'], [5e-324, '5e-324'],
    [Number.MAX_VALUE, '1.7976931348623157e+308'],
  ];
  for (const [x, s] of cases) assert.equal(formatReal(x), s);
  for (const x of [NaN, Infinity, -Infinity]) assert.throws(() => formatReal(x), RangeError);

  const bits = new Float64Array(1);
  const words = new Uint32Array(bits.buffer);
  const xs: number[] = [];
  while (xs.length < 20000) {
    words[0] = rand();
    words[1] = rand();
    if (Number.isFinite(bits[0]!)) xs.push(bits[0]!);
  }
  const text = `[${xs.map(formatReal).join(',')}]`;
  assert.deepEqual(parseJson(text), xs);
  assert.deepEqual(JSON.parse(text), xs); // standard JSON too
});

test('formatInt', () => {
  assert.equal(formatInt(5), '5');
  assert.equal(formatInt(-0), '0');
  assert.equal(formatInt(2 ** 60), '1152921504606846976');
  assert.equal(formatInt(-(2n ** 70n)), '-1180591620717411303424');
  assert.throws(() => formatInt(1.5), RangeError);
});

test('strings: escapes, raw UTF-8, lone surrogates, BOM inside a string', () => {
  assert.deepEqual(parseJson(`["a\\"b\\\\c\\/d\\b\\f\\n\\r\\t", "\u00C4\u00E4", "\u{1F600}", "\\udc00x"]`),
    ['a"b\\c/d\b\f\n\r\t', '\u00C4\u00E4', '\u{1F600}', '\udc00x']);
  assert.equal(parseJson(new TextEncoder().encode('"\u00C4rger \u03C0 \u{1F600} \uFEFFx"')),
    '\u00C4rger \u03C0 \u{1F600} \uFEFFx');
  assert.equal(parseJson('"\uFEFF"'), '\uFEFF');
  assert.equal(parseJson('\uFEFF "x"'), 'x'); // a BOM before the value is skipped
  // Random strings from awkward characters round trip through formatString.
  const pool = ['a', 'Z', ' ', '"', '\\', '/', '\n', '\t', '\0', '\x7f', '\u00E9', '\u0416', '\uFFFF', '\u{1F600}',
    '\ud800', '\udfff', '\uFEFF'];
  for (let n = 0; n < 5000; n++) {
    let s = '';
    for (let k = rand() % 12; k > 0; k--) s += pool[rand() % pool.length];
    assert.equal(parseJson(formatString(s)), s);
    assert.equal(parseJson(new TextEncoder().encode(formatString(s))), s);
  }
  // A long ASCII string and a long non-ASCII string take the TextDecoder path.
  const long = 'x'.repeat(1000) + '\u00E9'.repeat(1000);
  assert.equal(parseJson(formatString(long)), long);
});

test('structure matches JSON.parse on documents without numbers', () => {
  const gen = (d: number): JsonValue => {
    const r = rand() % (d > 3 ? 4 : 6);
    if (r === 0) return null;
    if (r === 1) return rand() % 2 === 0;
    if (r === 2 || r === 3) return ['', 'k', 'a b', '\u00E9', '"q"'][rand() % 5]!;
    if (r === 4) return Array.from({ length: rand() % 4 }, () => gen(d + 1));
    const o: Record<string, JsonValue> = {};
    for (let k = rand() % 4; k > 0; k--) o['k' + (rand() % 6)] = gen(d + 1);
    return o;
  };
  for (let n = 0; n < 500; n++) {
    const v = gen(0);
    const pretty = JSON.stringify(v, null, rand() % 3);
    assert.deepEqual(parseJson(pretty), JSON.parse(pretty));
    assert.equal(stringify(v), JSON.stringify(v));
  }
  const o = parseJson('{"__proto__": 1}') as Record<string, unknown>;
  assert.deepEqual(Object.keys(o), ['__proto__']);
  assert.equal(Object.getPrototypeOf(o), Object.prototype);
});

test('errors: each kind by its code and data, where it is by its offset', () => {
  const none = {};
  const bad: [string, JsonParseCode, unknown, number][] = [
    ['', 'endOfInput', none, 0], ['[1,]', 'unexpected', { char: ']' }, 3],
    ['[1 2]', 'expectedCommaOrBracket', none, 3], ['{"a":1,}', 'expectedKey', none, 7],
    ['{"a" 1}', 'expectedColon', none, 5], ['{"a":1 "b":2}', 'expectedCommaOrBrace', none, 7],
    ['{"a":1,"a":2}', 'duplicateKey', { key: 'a' }, 7], ['01', 'trailingText', none, 1],
    ['1.', 'expectedDigit', { at: 'fraction' }, 2], ['.5', 'unexpected', { char: '.' }, 0],
    ['+1', 'unexpected', { char: '+' }, 0], ['-', 'expectedDigit', { at: 'start' }, 1],
    ['1e', 'expectedDigit', { at: 'exponent' }, 2], ['1e400', 'realOutOfRange', { text: '1e400' }, 0],
    ['NaN', 'unexpected', { char: 'N' }, 0], ['"abc', 'unterminatedString', none, 4],
    ['"a\nb"', 'controlCharacter', none, 2], ['"\\x"', 'invalidEscape', none, 2],
    ['"\\u12G4"', 'invalidUnicodeEscape', none, 5], ['tru', 'expectedLiteral', { word: 'true' }, 0],
    ['[1] x', 'trailingText', none, 4], ["'a'", 'unexpected', { char: "'" }, 0],
    ['"a\\nb', 'unterminatedString', none, 5], ['"a\\n\x01"', 'controlCharacter', none, 4],
    ['[1, ]', 'unexpected', { char: ']' }, 4],
  ];
  for (const [text, code, data, offset] of bad) {
    assert.throws(() => parseJson(text), (e) => e instanceof JsonParseError && e.code === code
      && isDeepStrictEqual(e.data, data) && e.offset === offset, `${JSON.stringify(text)}: ${code}`);
  }
  assert.throws(() => parseJson(Uint8Array.of(0x22, 0xc3, 0x28, 0x22)),
    (e) => e instanceof JsonParseError && e.code === 'invalidUtf8' && e.offset === 1);
});

test('JsonParseError: its words from its code and data, then where', () => {
  const said: [JsonParseCode, unknown, string][] = [
    ['endOfInput', {}, 'unexpected end of input'], ['unexpected', { char: ']' }, "unexpected ']'"],
    ['expectedLiteral', { word: 'null' }, "expected 'null'"], ['expectedKey', {}, 'expected a key'],
    ['expectedColon', {}, "expected ':'"], ['duplicateKey', { key: 'a"b' }, 'duplicate key "a\\"b"'],
    ['expectedCommaOrBrace', {}, "expected ',' or '}'"], ['expectedCommaOrBracket', {}, "expected ',' or ']'"],
    ['trailingText', {}, 'unexpected text after the value'], ['expectedDigit', { at: 'start' }, 'expected a digit'],
    ['expectedDigit', { at: 'fraction' }, 'expected a digit after the decimal point'],
    ['expectedDigit', { at: 'exponent' }, 'expected a digit in the exponent'],
    ['realOutOfRange', { text: '1e400' }, 'real 1e400 is out of range'],
    ['unterminatedString', {}, 'unterminated string'],
    ['controlCharacter', {}, 'control character in string'], ['invalidEscape', {}, 'invalid escape'],
    ['invalidUnicodeEscape', {}, 'invalid \\u escape'], ['invalidUtf8', {}, 'invalid UTF-8 in string'],
  ];
  assert.deepEqual(new Set(said.map(([c]) => c)), new Set(Object.keys(JSON_PARSE_MESSAGES)));
  for (const [code, data, words] of said) {
    const e = new JsonParseError(code, data as never, 7);
    assert.equal(e.message, `${words} at byte 7`);
    assert.deepEqual([e.name, e.code, e.data, e.offset], ['JsonParseError', code, data, 7]);
  }
});

test('stringify: kinds, typed arrays, indentation', () => {
  assert.equal(stringify([1, 1n, -0, 'x', null, true, { a: undefined, b: 2n }]), '[1.0,1,-0.0,"x",null,true,{"b":2}]');
  assert.equal(stringify({ f: new Float32Array([0.5, 1]), d: new Float64Array([2]), i: new Int32Array([-1, 2]),
    u: new BigUint64Array([3n]) }),
    '{"f":[0.5,1.0],"d":[2.0],"i":[-1,2],"u":[3]}');
  assert.equal(stringify({ a: [1, [2n]], b: {}, c: [] }, { indent: 2 }),
    '{\n  "a": [\n    1.0,\n    [2]\n  ],\n  "b": {},\n  "c": []\n}');
  const v = { pts: new Float64Array([0, 1.5]), n: [3n, 4n], s: '\u00E9' };
  assert.deepEqual(parseJson(stringify(v, { indent: 1 })), { pts: [0, 1.5], n: [3n, 4n], s: '\u00E9' });
  assert.throws(() => stringify([NaN]), RangeError);
});
