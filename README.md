# Rubik's Cube Solver — make.fun rubiks-cube-solver-01-run-20261206

[![Bounty](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206) [![Rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/Azizghandos/rubiks-cube-solver-01-run-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206) [![Reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/Azizghandos/rubiks-cube-solver-01-run-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

A solver for 3x3x3 cubes, written from scratch in this session. It implements
Herbert Kociemba's two-phase algorithm: a scrambled cube is first brought
into the subgroup H (corners and edges oriented, the four UD-slice edges back
in the slice) and then solved inside H, where only U/D quarter turns and
R/F/L/B half turns are needed.

## How it works

- **Coordinates.** Phase 1 tracks corner orientation (2187), edge
  orientation (2048) and the UD-slice edge positions (495). Phase 2 tracks
  the corner permutation (40320), the six U/D edges (20160), the slice-edge
  order (24) and the corner parity.
- **Pruning tables.** Combined coordinates are tabulated by breadth-first
  search once at startup (slice+twist, slice+flip, corner+slice, and
  U/D-edges+slice+parity), so the search has a tight lower bound at every
  node.
- **Search.** Both phases use iterative deepening (IDA*) with canonical move
  order (never the same face twice, opposite faces in one order only).
  Phase 1 is explored to depth 12, then a node-capped pass tries depth 13,
  where a longer prefix can still pay off with a very short phase 2. The
  search keeps the shortest solution it finds.
- **Determinism.** The search is bounded by counting nodes, never by the
  clock, so two executions write byte-identical output.

## Running it

```sh
node main.ts
```

It reads `/input/<id>/cube.txt` (or `$MAKEFUN_INPUT_DIR`) and writes
`/output/<id>/solution.txt` (or `$MAKEFUN_OUTPUT_DIR`) for every instance,
one run for the whole set of 10 cubes. Plain JavaScript, no dependencies,
no network, no install. Node 22.

## Practice-set result

Score **667,388** of 1,000,000 on the kit's practice set (house baseline
two-phase 1.0.0 scores 585,405 there): 10/10 cubes solved, in
20, 20, 20, 20, 19, 20, 21, 18, 19, 20 moves. Two runs produce
byte-identical output; total wall time about 13 s on one CPU, well inside
the 60 s budget.
