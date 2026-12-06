// Rubik's Cube solver for make.fun's rubiks-cube-solver-01-run-20261206.
//
// My own implementation of Herbert Kociemba's two-phase algorithm, written from
// scratch in this session. A scrambled cube is first brought into the subgroup H
// (all corners and edges oriented, the four UD-slice edges back in the slice)
// and then solved inside H, where only U/D quarter turns and R/F/L/B half
// turns are needed. Both phases are searched with iterative deepening (IDA*)
// over small coordinates, guided by pruning tables that are built once by
// breadth-first search. The search is bounded by counting nodes, never by the
// clock, so two executions write identical bytes.
//
// Coordinates (all my own indexing, standard combinatorics):
//   phase 1: twist (corner orientation, 2187), flip (edge orientation, 2048),
//            slice (which 4 of the 12 edge slots hold the UD-slice edges, 495)
//   phase 2: cp (corner permutation, 40320), urtodf (the six U/D edges
//            UR,UF,UL,UB,DR,DF among their slots, 20160 at H-states), sp
//            (the order of the four slice edges in the slice, 24), and the
//            corner parity (0/1).
// Pruning tables combine coordinates so the lower bound is tight:
//   slice+twist, slice+flip (phase 1); cp+slice-perm and
//   urtodf+slice-perm+parity (phase 2).
//
// Input:  /input/<id>/cube.txt, a 54-letter facelet string (Kociemba order
//         U,R,F,D,L,B). Output: /output/<id>/solution.txt, moves separated by
//         spaces. Reads MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR, defaulting to
//         /input and /output.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
const MOVE_NAMES = [];
for (let f = 0; f < 6; f++) for (const p of ['', '2', "'"]) MOVE_NAMES.push(FACES[f] + p);

// ---------------------------------------------------------------- the cube
// The six quarter turns as cubie permutations (the cube's definition: a move
// sends the cubie now at slot `to` from slot `cp[to]` / `ep[to]`, twisting it
// by `co[to]` / `eo[to]`). Corners are URF,UFL,ULB,UBR,DFR,DLF,DBL,DRB and
// edges UR,UF,UL,UB,DR,DF,DL,DB,FR,FL,BL,BR.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

// The facelet string: 54 letters, faces U,R,F,D,L,B, nine facelets each read
// row by row as the face is seen from outside (U up for the side faces).
// A corner's three facelets / an edge's two, as positions in the string.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// Binomial coefficients C(n,k) for n <= 12.
const CNK = [];
for (let n = 0; n <= 12; n++) {
  CNK.push(new Array(13).fill(0));
  for (let k = 0; k <= n; k++) CNK[n][k] = k === 0 || k === n ? 1 : CNK[n - 1][k - 1] + CNK[n - 1][k];
}
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

// A scratch cube in cubie form.
function freshCube() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

// Applies one basic quarter turn to the scratch cube.
function turnBasic(c, b) {
  const ncp = new Array(8);
  const nco = new Array(8);
  const nep = new Array(12);
  const neo = new Array(12);
  for (let i = 0; i < 8; i++) {
    ncp[i] = c.cp[b.cp[i]];
    nco[i] = (c.co[b.cp[i]] + b.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    nep[i] = c.ep[b.ep[i]];
    neo[i] = (c.eo[b.ep[i]] + b.eo[i]) % 2;
  }
  c.cp = ncp; c.co = nco; c.ep = nep; c.eo = neo;
}

// Applies move m (face*3 + power: 0 quarter, 1 half, 2 counter-quarter).
function applyMove(c, m) {
  const b = BASIC[(m / 3) | 0];
  const reps = (m % 3) + 1;
  for (let k = 0; k < reps; k++) turnBasic(c, b);
}

// The facelet string a cubie cube names.
function toFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  }
  return out.join('');
}

// The cube a facelet string names, or null when it names none.
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = freshCube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex(
      (cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2,
    );
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (toFacelets(c) !== s) return null;
  return c;
}

// ---------------------------------------------------------------- coordinates
// A coordinate is an index for one aspect of the cube. Combination ranks use
// the combinadic: for sorted positions p[0] < ... < p[k-1], rank = sum of
// C(p[i], i+1). Permutation parts use the factorial number system (Lehmer code).

function combRank(pos) {
  let r = 0;
  for (let i = 0; i < pos.length; i++) r += CNK[pos[i]][i + 1];
  return r;
}

// The sorted positions (each < 12) of combinadic rank `rank` among k-subsets.
function combUnrank(rank, k) {
  const p = new Array(k);
  let hi = 12;
  for (let i = k - 1; i >= 0; i--) {
    let v = hi - 1;
    while (v >= 0 && CNK[v][i + 1] > rank) v--;
    p[i] = v;
    rank -= CNK[v][i + 1];
    hi = v;
  }
  return p;
}

// Lehmer code of a permutation of 0..n-1.
function lehmerOf(a, n) {
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let d = 0;
    for (let j = i + 1; j < n; j++) if (a[j] < a[i]) d++;
    idx = idx * (n - i) + d;
  }
  return idx;
}

function lehmerUnrank(idx, n) {
  const rem = [];
  for (let i = 0; i < n; i++) rem.push(i);
  const a = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (idx / f) | 0;
    idx -= d * f;
    a[i] = rem.splice(d, 1)[0];
  }
  return a;
}

// Corner orientation: base-3 digits of co[0..6] (co[7] is forced). 0..2186.
function twistOf(co) {
  let v = 0;
  for (let i = 0; i < 7; i++) v = 3 * v + co[i];
  return v;
}
function setTwist(co, v) {
  let s = 0;
  for (let i = 6; i >= 0; i--) {
    co[i] = v % 3;
    s += co[i];
    v = (v / 3) | 0;
  }
  co[7] = (3 - (s % 3)) % 3;
}

// Edge orientation: base-2 digits of eo[0..10] (eo[11] is forced). 0..2047.
function flipOf(eo) {
  let v = 0;
  for (let i = 0; i < 11; i++) v = 2 * v + eo[i];
  return v;
}
function setFlip(eo, v) {
  let s = 0;
  for (let i = 10; i >= 0; i--) {
    eo[i] = v % 2;
    s += eo[i];
    v = (v / 2) | 0;
  }
  eo[11] = (2 - (s % 2)) % 2;
}

// The reverse combinadic: rank 0 is the home slots. For sorted positions
// p[0] < ... < p[k-1] among the 12 edge slots, rank = sum of C(11 - p[k-1-i],
// i+1): counting from the top of the slot list, so the UD-slice edges sitting
// in their home slots 8..11 rank 0 (the solved state must be index 0, where
// the pruning searches start and where phase 1 tests for the subgroup H).
function combRankRev(pos) {
  let r = 0;
  for (let i = 0; i < pos.length; i++) r += CNK[11 - pos[pos.length - 1 - i]][i + 1];
  return r;
}

// Inverse of combRankRev: unrank the forward combinadic, then mirror.
function combUnrankRev(rank, k) {
  const q = combUnrank(rank, k);
  const p = new Array(k);
  for (let i = 0; i < k; i++) p[i] = 11 - q[k - 1 - i];
  return p;
}

// The four UD-slice edges (FR,FL,BL,BR = 8..11): which slots they sit in
// (combination, 0..494) times their order in those slots (0..23). 0..11879.
function frtobrOf(ep) {
  const pos = [];
  const vals = [];
  for (let s = 0; s < 12; s++) {
    if (ep[s] >= 8) {
      pos.push(s);
      vals.push(ep[s] - 8);
    }
  }
  return combRankRev(pos) * 24 + lehmerOf(vals, 4);
}
function setFrtobr(ep, idx) {
  const slice = (idx / 24) | 0;
  const order = lehmerUnrank(idx % 24, 4);
  const pos = combUnrankRev(slice, 4);
  const rest = [0, 1, 2, 3, 4, 5, 6, 7];
  for (let i = 0; i < 12; i++) ep[i] = -1;
  for (let i = 0; i < 4; i++) ep[pos[i]] = 8 + order[i];
  let r = 0;
  for (let i = 0; i < 12; i++) if (ep[i] === -1) ep[i] = rest[r++];
}

// Corner permutation: Lehmer code of cp. 0..40319.
function cpOf(cp) {
  return lehmerOf(cp, 8);
}
function setCp(cp, idx) {
  const a = lehmerUnrank(idx, 8);
  for (let i = 0; i < 8; i++) cp[i] = a[i];
}

// Three U/D edges among the 12 slots: combination (0..219) times order (0..5).
// `edges` are the three edge numbers, e.g. [0,1,2] for UR,UF,UL. 0..1319.
function subset3Of(ep, edges) {
  const pos = [];
  const vals = [];
  for (let s = 0; s < 12; s++) {
    if (ep[s] === edges[0] || ep[s] === edges[1] || ep[s] === edges[2]) {
      pos.push(s);
      vals.push(ep[s]);
    }
  }
  // Order of the three edges in slot order, as a Lehmer code over their rank.
  const rank = [0, 0, 0];
  for (let i = 0; i < 3; i++) rank[i] = edges.indexOf(vals[i]);
  return combRank(pos) * 6 + lehmerOf(rank, 3);
}
function setSubset3(ep, edges, idx) {
  const pos = combUnrank((idx / 6) | 0, 3);
  const order = lehmerUnrank(idx % 6, 3);
  const rest = [];
  for (let e = 0; e < 12; e++) if (e !== edges[0] && e !== edges[1] && e !== edges[2]) rest.push(e);
  for (let i = 0; i < 12; i++) ep[i] = -1;
  for (let i = 0; i < 3; i++) ep[pos[i]] = edges[order[i]];
  let r = 0;
  for (let i = 0; i < 12; i++) if (ep[i] === -1) ep[i] = rest[r++];
}
const urtoulOf = (ep) => subset3Of(ep, [0, 1, 2]);
const ubtodfOf = (ep) => subset3Of(ep, [3, 4, 5]);
const setUrtoul = (ep, idx) => setSubset3(ep, [0, 1, 2], idx);
const setUbtodf = (ep, idx) => setSubset3(ep, [3, 4, 5], idx);

// The six U/D edges (0..5) among the slots: combination (0..27 at H-states)
// times their order (0..719). 0..20159 at H-states.
function urtodfOf(ep) {
  const pos = [];
  const vals = [];
  for (let s = 0; s < 12; s++) {
    if (ep[s] <= 5) {
      pos.push(s);
      vals.push(ep[s]);
    }
  }
  return combRank(pos) * 720 + lehmerOf(vals, 6);
}
function setUrtodf(ep, idx) {
  const pos = combUnrank((idx / 720) | 0, 6);
  const order = lehmerUnrank(idx % 720, 6);
  const rest = [6, 7, 8, 9, 10, 11];
  for (let i = 0; i < 12; i++) ep[i] = -1;
  for (let i = 0; i < 6; i++) ep[pos[i]] = order[i];
  let r = 0;
  for (let i = 0; i < 12; i++) if (ep[i] === -1) ep[i] = rest[r++];
}

// Parity of a permutation (inversion count mod 2).
function permParity(a) {
  let s = 0;
  for (let i = 0; i < a.length; i++) for (let j = i + 1; j < a.length; j++) if (a[i] > a[j]) s++;
  return s % 2;
}

// ---------------------------------------------------------------- tables
// Phase 2's moves: U/D quarter turns and R/F/L/B half turns.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

// Moves allowed after a move of face `last` (0..5, 6 = start): never the same
// face twice, and of two opposite faces only the lower-indexed one may come
// first (they commute, so the other order is the same search).
function allowedAfter(moves) {
  const out = [];
  for (let last = 0; last <= 6; last++) {
    const list = [];
    for (const m of moves) {
      const f = (m / 3) | 0;
      if (last === 6 || (f !== last && f !== last - 3)) list.push(m);
    }
    out.push(list);
  }
  return out;
}
const ALL_MOVES = Array.from({ length: 18 }, (_, m) => m);
const AFTER1 = allowedAfter(ALL_MOVES);
const AFTER2 = allowedAfter(MOVES2);

let twistMove; // [2187][18]
let flipMove; // [2048][18]
let frtobrMove; // [11880][18]
let sliceMove; // [495][18]  (slice part of frtobr)
let cpMove; // [40320][18]
let urtoulMove; // [1320][18]
let ubtodfMove; // [1320][18]
let urtodfMove; // [20160][18], only phase-2 moves hold values
let merge; // [336][336] -> urtodf, for the two 3-edge coordinates at H-states
let parityOfCp; // [40320] -> 0/1
let sliceTwistPrun; // [2187*495]
let sliceFlipPrun; // [2048*495]
let cpSpPrun; // [40320*24]
let urtodfSpParityPrun; // [20160*24*2]

// Builds a move table: for each coordinate value, set it on the scratch cube,
// turn each face three times, and read the coordinate back after each turn.
function buildMoveTable(size, setFn, getFn) {
  const table = new Int32Array(size * 18);
  const c = freshCube();
  for (let i = 0; i < size; i++) {
    setFn(c, i);
    for (let f = 0; f < 6; f++) {
      for (let k = 0; k < 3; k++) {
        turnBasic(c, BASIC[f]);
        table[i * 18 + f * 3 + k] = getFn(c);
      }
      turnBasic(c, BASIC[f]); // fourth turn restores the set state
    }
  }
  return table;
}

// Breadth-first distances from 0 over paired coordinates: index = a*stride + b,
// a step applies move m to both parts through their move tables.
function bfsPair(size, stride, moves, tabA, tabB) {
  const dist = new Uint8Array(size).fill(255);
  const q = new Int32Array(size);
  let head = 0;
  let tail = 0;
  dist[0] = 0;
  q[tail++] = 0;
  while (head < tail) {
    const cur = q[head++];
    const d = dist[cur];
    const a = (cur / stride) | 0;
    const b = cur - a * stride;
    const ab = a * 18;
    const bb = b * 18;
    for (let k = 0; k < moves.length; k++) {
      const m = moves[k];
      const nxt = tabA[ab + m] * stride + tabB[bb + m];
      if (dist[nxt] === 255) {
        dist[nxt] = d + 1;
        q[tail++] = nxt;
      }
    }
  }
  return dist;
}

// Same, with a parity bit carried alongside: index = (a*24 + b)*2 + parity.
// A quarter turn flips the corner parity, a half turn leaves it.
function bfsTriple(size, moves, tabA, tabB) {
  const dist = new Uint8Array(size).fill(255);
  const q = new Int32Array(size);
  let head = 0;
  let tail = 0;
  dist[0] = 0;
  q[tail++] = 0;
  while (head < tail) {
    const cur = q[head++];
    const d = dist[cur];
    const p = cur % 2;
    const half = (cur / 2) | 0;
    const sp = half % 24;
    const a = (half / 24) | 0;
    const aBase = a * 18;
    const bBase = sp * 18;
    for (let k = 0; k < moves.length; k++) {
      const m = moves[k];
      const nxt = (tabA[aBase + m] * 24 + tabB[bBase + m]) * 2 + (p ^ (m % 3 === 1 ? 0 : 1));
      if (dist[nxt] === 255) {
        dist[nxt] = d + 1;
        q[tail++] = nxt;
      }
    }
  }
  return dist;
}

function initTables() {
  twistMove = buildMoveTable(2187, (c, i) => setTwist(c.co, i), (c) => twistOf(c.co));
  flipMove = buildMoveTable(2048, (c, i) => setFlip(c.eo, i), (c) => flipOf(c.eo));
  frtobrMove = buildMoveTable(11880, (c, i) => setFrtobr(c.ep, i), (c) => frtobrOf(c.ep));
  sliceMove = buildMoveTable(495, (c, i) => setFrtobr(c.ep, i * 24), (c) => (frtobrOf(c.ep) / 24) | 0);
  cpMove = buildMoveTable(40320, (c, i) => setCp(c.cp, i), (c) => cpOf(c.cp));
  urtoulMove = buildMoveTable(1320, (c, i) => setUrtoul(c.ep, i), (c) => urtoulOf(c.ep));
  ubtodfMove = buildMoveTable(1320, (c, i) => setUbtodf(c.ep, i), (c) => ubtodfOf(c.ep));
  urtodfMove = buildMoveTable(20160, (c, i) => setUrtodf(c.ep, i), (c) => urtodfOf(c.ep));

  // Merge the two 3-edge coordinates into the 6-edge one. At an H-state both
  // are under 336 (their three edges sit in the eight U/D slots), so the
  // table is 336x336; overlapping slots mean no such cube exists (-1).
  merge = new Int32Array(336 * 336).fill(-1);
  const ea = freshCube();
  const eb = freshCube();
  const ec = freshCube();
  for (let x = 0; x < 336; x++) {
    setUrtoul(ea.ep, x);
    for (let y = 0; y < 336; y++) {
      setUbtodf(eb.ep, y);
      let ok = true;
      for (let i = 0; i < 12; i++) ec.ep[i] = -1;
      for (let s = 0; s < 8; s++) {
        if (ea.ep[s] <= 2) {
          if (eb.ep[s] >= 3 && eb.ep[s] <= 5) { ok = false; break; }
          ec.ep[s] = ea.ep[s];
        } else if (eb.ep[s] >= 3 && eb.ep[s] <= 5) {
          ec.ep[s] = eb.ep[s];
        }
      }
      if (!ok) continue;
      let r = 6;
      for (let s = 0; s < 12; s++) if (ec.ep[s] === -1) ec.ep[s] = r++;
      merge[x * 336 + y] = urtodfOf(ec.ep);
    }
  }

  // Corner parity for every corner permutation.
  parityOfCp = new Uint8Array(40320);
  {
    const c = freshCube();
    for (let i = 0; i < 40320; i++) {
      setCp(c.cp, i);
      parityOfCp[i] = permParity(c.cp);
    }
  }

  // Pruning tables: exact distances of combined coordinates from solved.
  sliceTwistPrun = bfsPair(495 * 2187, 495, ALL_MOVES, twistMove, sliceMove);
  sliceFlipPrun = bfsPair(495 * 2048, 495, ALL_MOVES, flipMove, sliceMove);
  cpSpPrun = bfsPair(40320 * 24, 24, MOVES2, cpMove, frtobrMove);
  urtodfSpParityPrun = bfsTriple(20160 * 24 * 2, MOVES2, urtodfMove, frtobrMove);
}

// ---------------------------------------------------------------- the search
// Node budgets (work, never the clock): the search keeps improving a cube's
// solution until `IMPROVE_NODES` nodes are spent on it, and it never spends
// more than `HARD_NODES` on one cube even before any solution is found.
// Phase 1 never goes deeper than 12 in the main pass: every cube reaches H
// within 12 moves, so deeper phase-1 paths only revisit the same H-states
// with longer prefixes. A second, node-capped pass then tries phase-1 depth
// 13, where a longer prefix can still pay off with a very short phase 2.
const IMPROVE_NODES = 25000000;
const HARD_NODES = 120000000;
const DEEP_NODES = 10000000;
const DEEP_MAX_D1 = 13;

let nodes = 0;
let nodeCap = IMPROVE_NODES;
let abortSearch = false;
let haveSolution = false;
let bestLen = 23;
let bestMoves = null;
let cp0 = 0;
let frtobr0 = 0;
let urtoul0 = 0;
let ubtodf0 = 0;
const path = new Int8Array(32);

function nodeLimitHit() {
  return nodes > HARD_NODES || (haveSolution && nodes > nodeCap);
}

// Phase 2: IDA* inside H from (cp, urtodf, sp, parity). Returns true with the
// moves in path[depth..depth+togo) when the cube is solved within `togo`.
function phase2(depth, togo, cp, urtodf, sp, parity, lastFace) {
  nodes++;
  if (nodeLimitHit()) {
    abortSearch = true;
    return false;
  }
  const lb = Math.max(
    cpSpPrun[cp * 24 + sp],
    urtodfSpParityPrun[(urtodf * 24 + sp) * 2 + parity],
  );
  if (lb > togo) return false;
  if (togo === 0) return true;
  const moves = AFTER2[lastFace];
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    path[depth] = m;
    if (
      phase2(
        depth + 1,
        togo - 1,
        cpMove[cp * 18 + m],
        urtodfMove[urtodf * 18 + m],
        frtobrMove[sp * 18 + m],
        parity ^ (m % 3 === 1 ? 0 : 1),
        (m / 3) | 0,
      )
    ) {
      return true;
    }
    if (abortSearch) return false;
  }
  return false;
}

// Runs phase 2 from the H-state the phase-1 path of length d1 reaches, for
// increasing phase-2 depths while the total stays under the best so far.
function tryPhase2(d1) {
  let cp = cp0;
  let frtobr = frtobr0;
  let urtoul = urtoul0;
  let ubtodf = ubtodf0;
  for (let i = 0; i < d1; i++) {
    const m = path[i];
    cp = cpMove[cp * 18 + m];
    frtobr = frtobrMove[frtobr * 18 + m];
    urtoul = urtoulMove[urtoul * 18 + m];
    ubtodf = ubtodfMove[ubtodf * 18 + m];
  }
  const sp = frtobr % 24;
  const urtodf = merge[urtoul * 336 + ubtodf];
  if (urtodf < 0) return; // no such cube exists at an H-state
  const parity = parityOfCp[cp];
  const lastFace = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
  const d2min = Math.max(
    cpSpPrun[cp * 24 + sp],
    urtodfSpParityPrun[(urtodf * 24 + sp) * 2 + parity],
  );
  for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
    if (phase2(d1, d2, cp, urtodf, sp, parity, lastFace)) {
      bestMoves = Array.from(path.subarray(0, d1 + d2));
      bestLen = d1 + d2;
      haveSolution = true;
      return;
    }
    if (abortSearch) return;
  }
}

// Phase 1: IDA* over (twist, flip, slice) to exactly `togo` more moves. When
// the state is in H, phase 2 is tried from it.
function phase1(depth, togo, twist, flip, slice, lastFace) {
  nodes++;
  if (nodeLimitHit()) {
    abortSearch = true;
    return;
  }
  if (togo === 0) {
    if (twist === 0 && flip === 0 && slice === 0) {
      // A phase-2 move as the last phase-1 move means the state was already
      // in H one move earlier, so it was tried at a shorter depth already.
      if (depth === 0 || !IN_MOVES2[path[depth - 1]]) tryPhase2(depth);
    }
    return;
  }
  const lb = Math.max(
    sliceTwistPrun[twist * 495 + slice],
    sliceFlipPrun[flip * 495 + slice],
  );
  if (lb > togo) return;
  const moves = AFTER1[lastFace];
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    path[depth] = m;
    phase1(
      depth + 1,
      togo - 1,
      twistMove[twist * 18 + m],
      flipMove[flip * 18 + m],
      sliceMove[slice * 18 + m],
      (m / 3) | 0,
    );
    if (abortSearch) return;
  }
}

// Solves one cube: the shortest solution the node budget finds, or null.
function solveCube(cube) {
  const twist0 = twistOf(cube.co);
  const flip0 = flipOf(cube.eo);
  frtobr0 = frtobrOf(cube.ep);
  const slice0 = (frtobr0 / 24) | 0;
  cp0 = cpOf(cube.cp);
  urtoul0 = urtoulOf(cube.ep);
  ubtodf0 = ubtodfOf(cube.ep);
  nodes = 0;
  nodeCap = IMPROVE_NODES;
  abortSearch = false;
  haveSolution = false;
  bestLen = 23;
  bestMoves = null;
  for (let d1 = 0; d1 <= 12 && d1 < bestLen && !abortSearch; d1++) {
    phase1(0, d1, twist0, flip0, slice0, 6);
  }
  // Deeper phase-1 prefixes (13): only totals under the best so far can win,
  // so phase 2 is tried with a short leash; the pass is node-capped.
  if (haveSolution && bestLen > 13) {
    nodes = 0;
    nodeCap = DEEP_NODES;
    abortSearch = false;
    for (let d1 = 13; d1 <= DEEP_MAX_D1 && d1 < bestLen && !abortSearch; d1++) {
      phase1(0, d1, twist0, flip0, slice0, 6);
    }
  }
  return bestMoves;
}

// ---------------------------------------------------------------- the driver
const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

initTables();
for (const id of readdirSync(INPUT_DIR).sort()) {
  let moves = null;
  try {
    const text = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
    const cube = fromFacelets(text);
    if (cube !== null) moves = solveCube(cube);
  } catch {
    moves = null;
  }
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(
    join(OUTPUT_DIR, id, 'solution.txt'),
    (moves ?? []).map((m) => MOVE_NAMES[m]).join(' ') + '\n',
  );
}
