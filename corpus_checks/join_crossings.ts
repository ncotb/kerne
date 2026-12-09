// Crossings between a mesh's faces: for each face asked, its triangles crossing those of the faces sharing an edge
// with it (its neighbours: edgeUsers) and its own, pairs sharing a corner's position left out. Two triangles cross
// where a side of one passes through the other's interior, or, in one plane, where their sides cross or a corner of
// one is inside the other. Of the crossings with neighbours, the deep ones: one triangle's centroid inside the other
// and within `deflection` of its plane, an overlap reaching past the slivers two faces' unjoined boundaries make
// along their edge.
import type { BrepData } from '../packages/cad-brep/src/index.ts';
import { edgeUsers, KeyIndex, pointKey, type TessellationResult } from '../packages/cad-scene/src/index.ts';

type V = [number, number, number];
const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: V) => Math.hypot(a[0], a[1], a[2]);
const unit = (t: V[]): V | undefined => {
  const n = cross(sub(t[1]!, t[0]!), sub(t[2]!, t[0]!)), l = len(n);
  return l > 0 ? [n[0] / l, n[1] / l, n[2] / l] : undefined;
};

/** Whether p is inside triangle b (facing u), further than eps from each of its sides. */
function inside(p: V, b: V[], u: V, eps: number): boolean {
  for (let k = 0; k < 3; k++) {
    const a = b[k]!, e = sub(b[(k + 1) % 3]!, a);
    if (!(dot(cross(e, sub(p, a)), u) / len(e) > eps)) return false;
  }
  return true;
}

/** Whether segments ab and cd cross, each's ends further than eps on either side of the other (in a plane facing u). */
function segsCross(a: V, b: V, c: V, d: V, u: V, eps: number): boolean {
  const side = (p: V, q: V, r: V) => dot(cross(sub(q, p), sub(r, p)), u) / len(sub(q, p));
  const apart = (x: number, y: number) => (x > eps && y < -eps) || (x < -eps && y > eps);
  return apart(side(a, b, c), side(a, b, d)) && apart(side(c, d, a), side(c, d, b));
}

/** Whether triangles s and t cross, eps the length below which points count as the same. */
export function trianglesCross(s: V[], t: V[], eps: number): boolean {
  const u1 = unit(s), u2 = unit(t);
  if (!u1 || !u2) return false;
  // A side of a through b's interior.
  const through = (a: V[], b: V[], u: V) => {
    for (let k = 0; k < 3; k++) {
      const p = a[k]!, q = a[(k + 1) % 3]!, dp = dot(sub(p, b[0]!), u), dq = dot(sub(q, b[0]!), u);
      if (!((dp > eps && dq < -eps) || (dp < -eps && dq > eps))) continue;
      const w = dp / (dp - dq);
      if (inside([p[0] + (q[0] - p[0]) * w, p[1] + (q[1] - p[1]) * w, p[2] + (q[2] - p[2]) * w], b, u, eps)) {
        return true;
      }
    }
    return false;
  };
  if (Math.abs(dot(u1, u2)) < 1 - 1e-9) return through(s, t, u2) || through(t, s, u1);
  if (Math.abs(dot(sub(t[0]!, s[0]!), u1)) > eps) return false;
  for (const p of s) if (inside(p, t, u2, eps)) return true;
  for (const p of t) if (inside(p, s, u1, eps)) return true;
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    if (segsCross(s[i]!, s[(i + 1) % 3]!, t[j]!, t[(j + 1) % 3]!, u1, eps)) return true;
  }
  return false;
}

/** Whether t's centroid is inside s and within `off` of its plane. */
export function covers(s: V[], t: V[], off: number): boolean {
  const u = unit(s);
  if (!u) return false;
  const c: V = [(t[0]![0] + t[1]![0] + t[2]![0]) / 3, (t[0]![1] + t[1]![1] + t[2]![1]) / 3,
    (t[0]![2] + t[1]![2] + t[2]![2]) / 3];
  return Math.abs(dot(sub(c, s[0]!), u)) <= off && inside(c, s, u, 0);
}

export interface Crossings {
  /** Pairs of its triangles and its neighbours' that cross; of them, the deep ones; and pairs of its own. */
  neighbours: number;
  deep: number;
  self: number;
  /** The neighbours it overlaps deeply, by face id, in order. */
  over: number[];
}

/** The crossings of each face of `faces` in `r`, by face id. */
export function faceCrossings(d: BrepData, r: TessellationResult, faces: Iterable<number>, deflection: number):
  Map<number, Crossings> {
  const users = edgeUsers(d), nbrs = new Map<number, Set<number>>();
  for (const fs of users.values()) for (const f of fs) {
    let s = nbrs.get(f);
    if (!s) nbrs.set(f, s = new Set());
    for (const g of fs) if (g !== f) s.add(g);
  }
  const p = r.positions, weld = new KeyIndex(6), vid = new Int32Array(p.length / 3);
  let size = 1;
  for (let i = 0; i < vid.length; i++) {
    vid[i] = pointKey(weld, [p[3 * i]!, p[3 * i + 1]!, p[3 * i + 2]!]);
    size = Math.max(size, Math.abs(p[3 * i]!), Math.abs(p[3 * i + 1]!), Math.abs(p[3 * i + 2]!));
  }
  const eps = 1e-6 * size;
  // Each triangle's corners, box along x and welded corners; by face.
  type Tri = { face: number; c: V[]; lo: number; hi: number; v: number[] };
  const byFace = new Map<number, Tri[]>();
  for (const f of r.faces) {
    if (f.entityId === null) continue;
    let list = byFace.get(f.entityId);
    if (!list) byFace.set(f.entityId, list = []);
    for (let t = f.start; t < f.start + f.count; t += 3) {
      const ix = [r.indices[t]!, r.indices[t + 1]!, r.indices[t + 2]!];
      const c = ix.map((i) => [p[3 * i]!, p[3 * i + 1]!, p[3 * i + 2]!] as V);
      list.push({ face: f.entityId, c, lo: Math.min(c[0]![0], c[1]![0], c[2]![0]) - eps,
        hi: Math.max(c[0]![0], c[1]![0], c[2]![0]) + eps, v: ix.map((i) => vid[i]!) });
    }
  }
  const out = new Map<number, Crossings>();
  for (const face of faces) {
    const mine = [...(byFace.get(face) ?? [])].sort((x, y) => x.lo - y.lo);
    const local = [...mine];
    for (const g of nbrs.get(face) ?? []) for (const t of byFace.get(g) ?? []) local.push(t);
    local.sort((x, y) => x.lo - y.lo);
    const own = new Map(mine.map((t, k) => [t, k]));
    const res: Crossings = { neighbours: 0, deep: 0, self: 0, over: [] };
    const over = new Set<number>();
    let start = 0;
    // (Swept along x: each of the face's triangles against those whose boxes along x meet its own.)
    for (const [k, a] of mine.entries()) {
      while (start < local.length && local[start]!.hi < a.lo) start++;
      for (let j = start; j < local.length && local[j]!.lo <= a.hi; j++) {
        const b = local[j]!, ob = own.get(b);
        if (b === a || b.hi < a.lo || (ob !== undefined && ob < k) || a.v.some((x) => b.v.includes(x))) continue;
        if (!trianglesCross(a.c, b.c, eps)) continue;
        if (ob !== undefined) { res.self++; continue; }
        res.neighbours++;
        if (covers(a.c, b.c, deflection) || covers(b.c, a.c, deflection)) {
          res.deep++;
          over.add(b.face);
        }
      }
    }
    res.over = [...over].sort((x, y) => x - y);
    out.set(face, res);
  }
  return out;
}
