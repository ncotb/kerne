import assert from 'node:assert/strict';
import test from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { brepMessage, brepNamed, type BrepDiagnosticCode, type BrepDiagnosticData, type Named } from '../src/index.ts';

/** Each code's data and the entities it names, written from the data's meaning (ids 0: no id, so none named). */
const CASES: { [C in BrepDiagnosticCode]: [BrepDiagnosticData[C], Named[]][] } = {
  'brep.uncertainty': [[{ value: -1 }, []]],
  'brep.curveDimension': [[{ row: 1, id: 11, kind: 'line', dim: 4 }, [{ kind: 'curve', id: 11 }]],
    [{ row: 1, id: 0, dim: 4 }, []]],
  'brep.geometry': [[{ row: 2, id: 12, table: 'surface', problems: [{ kind: 'placementOrigin' }] },
    [{ kind: 'surface', id: 12 }]], [{ row: 2, id: 13, table: 'curve', problems: [{ kind: 'placementOrigin' }] },
    [{ kind: 'curve', id: 13 }]]],
  'brep.tolerance': [[{ row: 3, id: 14, table: 'edge', value: -1 }, [{ kind: 'edge', id: 14 }]],
    [{ row: 3, id: 15, table: 'part', value: -1 }, [{ kind: 'entity', id: 15 }]]],
  'brep.range': [[{ row: 4, id: 16, table: 'edge', range: [1, 0] }, [{ kind: 'edge', id: 16 }]]],
  'brep.vertexPoint': [[{ row: 5, id: 17 }, [{ kind: 'vertex', id: 17 }]]],
  'brep.edgeCurve': [[{ row: 6, id: 18, curve: 2 }, [{ kind: 'edge', id: 18 }]]],
  'brep.refOutOfRange': [[{ row: 7, id: 19, table: 'face', ref: 'surface', index: 99 }, [{ kind: 'face', id: 19 }]],
    [{ row: 7, id: 20, table: 'faceUse', ref: 'face', index: 99 }, [{ kind: 'entity', id: 20 }]]],
  'brep.edgeOneVertex': [[{ row: 8, id: 21 }, [{ kind: 'edge', id: 21 }]]],
  'brep.edgeUndefined': [[{ row: 9, id: 22, used: true }, [{ kind: 'edge', id: 22 }]]],
  'brep.field': [[{ row: 10, id: 23, table: 'coedge', field: 'orientation', value: 7 }, [{ kind: 'coedge', id: 23 }]]],
  'brep.pcurve': [[{ row: 11, id: 24, curve: 3 }, [{ kind: 'coedge', id: 24 }]]],
  'brep.childrenOutOfRange': [[{ row: 12, id: 25, table: 'loop', child: 'coedge', first: 5, count: 9 },
    [{ kind: 'loop', id: 25 }]]],
  'brep.childOwned': [[{ row: 13, id: 26, table: 'shell', child: 'faceUse', index: 4 }, [{ kind: 'shell', id: 26 }]]],
  'brep.loopEmpty': [[{ row: 14, id: 27, count: 0 }, [{ kind: 'loop', id: 27 }]]],
  'brep.loopOpen': [[{ row: 15, id: 28, coedge: 3, end: 4, start: 5 }, [{ kind: 'loop', id: 28 }]]],
  'brep.vertexLoop': [[{ row: 16, id: 29, vertex: 2, count: 2 }, [{ kind: 'loop', id: 29 }]]],
  'brep.orphan': [[{ table: 'coedge', row: 17 }, []]],
  'brep.outerBounds': [[{ row: 18, id: 30, count: 2 }, [{ kind: 'face', id: 30 }]]],
  'brep.outerNotFirst': [[{ row: 19, id: 31 }, [{ kind: 'face', id: 31 }]]],
  'brep.shellPieces': [[{ row: 20, id: 32, pieces: 2 }, [{ kind: 'shell', id: 32 }]]],
  'brep.shellClosed': [[{ row: 21, id: 33, declared: 'closed' }, [{ kind: 'shell', id: 33 }]]],
  'brep.sheetClosed': [[{ row: 22, id: 34 }, [{ kind: 'body', id: 34 }]]],
  'brep.bodyEmpty': [[{ row: 23, id: 35 }, [{ kind: 'body', id: 35 }]]],
  'brep.solidOpenShell': [[{ row: 24, id: 36, shell: 1 }, [{ kind: 'body', id: 36 }]]],
  'brep.shellsShare': [[{ row: 25, id: 37, shells: [1, 2], edge: 3 }, [{ kind: 'body', id: 37 }]]],
  'brep.itemPoint': [[{ row: 26, id: 38, at: 4 }, [{ kind: 'item', id: 38 }]]],
  'brep.copyIds': [[{ row: 27 }, []]],
  'brep.copyIdTwice': [[{ row: 28, id: 39 }, [{ kind: 'entity', id: 39 }]]],
  'brep.copyWithoutRow': [[{ row: 2, id: 41 }, [{ kind: 'entity', id: 41 }]]],
  'brep.copyPath': [[{ row: 29, first: 1, count: 2 }, []]],
  'brep.copyPathId': [[{ row: 30 }, []]],
  'brep.duplicateId': [[{ table: 'vertex', row: 31, id: 40, firstTable: 'vertex', first: 2 },
    [{ kind: 'vertex', id: 40 }]]],
  'brep.noId': [[{ table: 'loop', row: 4 }, []]],
  'brep.idPastCounter': [[{ table: 'shell', row: 0, id: 150, next: 150 }, [{ kind: 'shell', id: 150 }]]],
  'brep.more': [[{ count: 5 }, []]],
  'brep.faceSegmentsApart': [[{ id: 41 }, [{ kind: 'face', id: 41 }]], [{ id: 0 }, []]],
  'brep.faceSegmentNoEnds': [[{ id: 42 }, [{ kind: 'face', id: 42 }]]],
  'brep.edgeSplitAtJunction': [[{ id: 43 }, [{ kind: 'edge', id: 43 }]]],
  'brep.edgeEndAmbiguous': [[{ id: 44, point: [0, 0, 0], params: [1, 3] }, [{ kind: 'edge', id: 44 }]],
    [{ id: 0, point: [0, 0, 0], params: [1, 3] }, []]],
  'brep.trimAmbiguous': [[{ row: 2, id: 45, trim: 1, point: [0, 0, 0], params: [1, 3] },
    [{ kind: 'curve', id: 45 }]]],
  'brep.copiesWithoutIds': [[{}, []]],
  'brep.itemNotSimilarity': [[{ id: 44, kind: 'body' }, [{ kind: 'item', id: 44 }]]],
  'brep.instanceOfLeftOut': [[{ id: 45, kind: 'body' }, [{ kind: 'item', id: 45 }]]],
  'brep.curve2Refused': [[{ row: 32, id: 46, why: 'conicMirrored' }, [{ kind: 'curve', id: 46 }]]],
  'brep.sweptMirrored': [[{ row: 33, id: 47, kind: 'extrusion' }, [{ kind: 'surface', id: 47 }]]],
};

test('brepNamed: each code\'s entities from its data; none where an id is 0', () => {
  const wrong: string[] = [];
  for (const [code, cases] of Object.entries(CASES) as [BrepDiagnosticCode, [never, Named[]][]][]) {
    for (const [data, want] of cases) {
      const got = brepNamed(code, data);
      if (!isDeepStrictEqual(got, want)) wrong.push(`${code} ${JSON.stringify(data)}: ${JSON.stringify(got)}`);
    }
  }
  assert.deepEqual(wrong, []);
});

// An independent check: every #id the words name is among the ids named (the words are made from the same data by
// the builder, written apart from the extractors).
test('brepNamed: every #id the builder\'s words name is named', () => {
  const missed: string[] = [];
  for (const [code, cases] of Object.entries(CASES) as [BrepDiagnosticCode, [never, Named[]][]][]) {
    for (const [data] of cases) {
      const ids = new Set(brepNamed(code, data).map((x) => x.id));
      for (const m of brepMessage(code, data).matchAll(/#(\d+)/g)) {
        if (!ids.has(Number(m[1]))) missed.push(`${code}: #${m[1]}`);
      }
    }
  }
  assert.deepEqual(missed, []);
});
