import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addressProblemText, type AddressProblem } from '../src/address-problems.ts';

test('the address\'s problems in words: each kind and form as the status line says it', () => {
  const said: [AddressProblem, string][] = [
    [{ kind: 'notOneOf', param: 'view', value: 'up', allowed: ['top', 'iso'] }, 'view: not one of top, iso: up'],
    [{ kind: 'malformed', param: 'camera', value: '1,2', form: 'camera' },
      'camera: 10 or 12 numbers expected (position, target, up, height > 0, pan): 1,2'],
    [{ kind: 'malformed', param: 'cut', value: 'w:1', form: 'cut' }, 'cut: <x|y|z>:<position>[:flip] expected: w:1'],
    [{ kind: 'malformed', param: 'aoRadius', value: '-1', form: 'atLeastZero' },
      'aoRadius: a number >= 0 expected: -1'],
    [{ kind: 'malformed', param: 'background', value: 'red', form: 'hexColour' },
      'background: six hex digits expected: red'],
    [{ kind: 'malformed', param: 'tri', value: 'x', form: 'tri' }, 'tri: <on or off>:<path> expected: x'],
    [{ kind: 'malformed', param: 'alpha', value: '2:a', form: 'alpha' },
      'alpha: <opacity 0 to 1, or default>:<path> expected: 2:a'],
    [{ kind: 'malformed', param: 'minAngle', value: '31', form: 'degreesFromZero', max: 30 },
      'minAngle: not a number of degrees from 0 to 30: 31'],
    [{ kind: 'malformed', param: 'healFit', value: '0', form: 'positiveMm' },
      'healFit: not a positive number of mm: 0'],
    [{ kind: 'malformed', param: 'linearDeflection', value: 'x', form: 'positiveMillimetres' },
      'linearDeflection: not a positive number of millimetres: x'],
    [{ kind: 'malformed', param: 'angularDeflection', value: '91', form: 'degreesAboveZero', max: 90 },
      'angularDeflection: not a number of degrees above 0, at most 90: 91'],
    [{ kind: 'kerneOnly', param: 'minAngle' }, 'minAngle: only tess-kerne (backend=kerne or fallback=kerne) reads it: '
      + 'ignored'],
    [{ kind: 'kerneOnly', param: 'keepFailing' }, 'keepFailing: only tess-kerne (backend=kerne or fallback=kerne) has '
      + 'it: ignored'],
    [{ kind: 'healOff' }, 'heal=0 with healOn, healOff or healFit: ignored'],
    [{ kind: 'onAndOff', fix: 'strayPole' }, 'healOn and healOff: strayPole in both, left as it is'],
    [{ kind: 'custom', profile: 'fine' }, 'profile=fine with a deflection: custom'],
    [{ kind: 'modelAndUrl' }, 'model and url both given: url ignored'],
    [{ kind: 'nothingHas', param: 'face', ids: [999999, 3] }, 'face=: nothing has #999999, #3'],
    [{ kind: 'notIds', param: 'face', values: ['x1', 'y'] }, 'face=: not STEP ids: x1, y'],
    [{ kind: 'noModel' }, 'part= and face=: no model to find them in'],
    [{ kind: 'noNode', path: 'asm/nut_1' }, 'no node at asm/nut_1'],
    [{ kind: 'notAUrl', value: 'x' }, 'model=x: not a URL nor a path within the content root'],
  ];
  for (const [p, words] of said) assert.equal(addressProblemText(p), words, JSON.stringify(p));
});
