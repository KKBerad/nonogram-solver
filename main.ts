// Nonogram solver: exact line solving by automaton DP, constraint propagation to a fixed point,
// probing (tentative assignments whose consequences are merged back), and depth-first search that
// branches on the first unknown cell of the line with the fewest unknown cells. Any grid that
// satisfies every row and column clue is a full score, so the search stops at the first one found.
//
// Revised after the first practice runs: the line solver now walks only the automaton states a
// line can actually reach, probe trials run on work-capped propagation (partial propagation is
// still sound: it only ever sets logical consequences), and budgets scale with puzzle size so the
// 60-plus tier's bounded attempt cannot starve the rest of the set.
//
// Input:  /input/<id>/puzzle.txt  ("<width> <height>", then the row clues top to bottom, then the
//         column clues left to right; an empty clue is written "0").
// Output: /output/<id>/solution.txt, one line a row of '#' (filled) and '.' (empty).
//
// Local run on the kit's practice set:
//   MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// ---------------------------------------------------------------------------
// One line (a row or a column) as a finite automaton over its clue blocks.
//
// A state is (k, r): k blocks fully placed, and r cells of block k already
// filled in a row (r = 0 means the previous cell was empty or the line just
// started). A filled cell may only extend the current block; an empty cell
// may only appear between blocks or right after a block is complete.
// ---------------------------------------------------------------------------
interface Line {
  blocks: number[];
  states: number; // total automaton states
  nextFilled: Int32Array; // per state: state after a filled cell, or -1
  nextEmpty: Int32Array; // per state: state after an empty cell, or -1
  accepting: Uint8Array; // per state: the line may end in this state
}

function makeLine(blocks: number[]): Line {
  const m = blocks.length;
  const off: number[] = [0];
  for (let k = 0; k < m; k++) off.push(off[k]! + blocks[k]! + 1);
  const states = off[m]! + 1;
  const nextFilled = new Int32Array(states).fill(-1);
  const nextEmpty = new Int32Array(states).fill(-1);
  const accepting = new Uint8Array(states);
  for (let k = 0; k < m; k++) {
    for (let r = 0; r <= blocks[k]!; r++) {
      const s = off[k]! + r;
      if (r < blocks[k]!) nextFilled[s] = s + 1;
      if (r === 0) nextEmpty[s] = s;
      else if (r === blocks[k]!) nextEmpty[s] = off[k + 1]!;
    }
  }
  const done = off[m]!;
  nextEmpty[done] = done;
  accepting[done] = 1;
  if (m > 0) accepting[off[m - 1]! + blocks[m - 1]!] = 1;
  return { blocks, states, nextFilled, nextEmpty, accepting };
}

// ---------------------------------------------------------------------------
// A puzzle: the grid plus one Line per row and column. Cell values live in a
// flat Int8Array, row major: UNKNOWN, FILLED or EMPTY.
// ---------------------------------------------------------------------------
interface Puzzle {
  width: number;
  height: number;
  rowLines: Line[];
  colLines: Line[];
}

export function parsePuzzle(text: string): Puzzle {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0]!.trim().split(' ').map(Number) as [number, number];
  const clue = (l: string): number[] => {
    const t = l.trim();
    return t === '0' || t === '' ? [] : t.split(' ').map(Number);
  };
  const rowLines: Line[] = [];
  const colLines: Line[] = [];
  for (let y = 0; y < height; y++) rowLines.push(makeLine(clue(lines[1 + y]!)));
  for (let x = 0; x < width; x++) colLines.push(makeLine(clue(lines[1 + height + x]!)));
  return { width, height, rowLines, colLines };
}

// ---------------------------------------------------------------------------
// Line solving: forward/backward reachability over the automaton gives, for
// every cell, whether some completion of the line fills it and whether some
// completion leaves it empty. Cells that agree in all completions are set.
// Only states actually reached are ever scanned (kept as per-position lists),
// which keeps the hot loop proportional to the automaton's live width.
// ---------------------------------------------------------------------------
class LineSolver {
  private act = new Int32Array(0); // per position: the reachable states
  private actCnt = new Int32Array(0); // per position: how many are reachable
  private mark = new Int32Array(0); // per state: position stamp of last visit
  private bwd = new Uint8Array(0); // per position and state: can still finish
  private cells = new Int8Array(0);

  private grow(n: number, s: number): void {
    const need = (n + 1) * s;
    if (this.act.length < need) {
      this.act = new Int32Array(need);
      this.bwd = new Uint8Array(need);
      this.mark = new Int32Array(s);
    }
    if (this.actCnt.length < n + 1) this.actCnt = new Int32Array(n + 1);
    if (this.cells.length < n) this.cells = new Int8Array(n);
  }

  /** Returns 1 when a cell changed, 0 when nothing changed, -1 on contradiction. */
  solve(grid: Int8Array, base: number, stride: number, n: number, line: Line): number {
    const S = line.states;
    this.grow(n, S);
    const { act, actCnt, mark, bwd, cells } = this;
    for (let i = 0; i < n; i++) cells[i] = grid[base + i * stride]!;
    // A line with no unknown cell is checked directly against its clue.
    let unknowns = 0;
    for (let i = 0; i < n; i++) if (cells[i] === UNKNOWN) unknowns++;
    if (unknowns === 0) {
      let bi = 0;
      let run = 0;
      for (let i = 0; i <= n; i++) {
        if (i < n && cells[i] === FILLED) {
          run++;
          continue;
        }
        if (run > 0) {
          if (line.blocks[bi] !== run) return -1;
          bi++;
          run = 0;
        }
      }
      return bi === line.blocks.length ? 0 : -1;
    }
    // Forward pass: the states reachable after i cells, as lists.
    act[0] = 0;
    actCnt[0] = 1;
    mark.fill(0, 0, S);
    mark[0] = 1;
    for (let i = 0; i < n; i++) {
      const c = cells[i]!;
      const rowI = i * S;
      const rowN = (i + 1) * S;
      const stamp = i + 2;
      let cntNext = 0;
      const cntI = actCnt[i]!;
      for (let a = 0; a < cntI; a++) {
        const s = act[rowI + a]!;
        if (c !== EMPTY) {
          const t = line.nextFilled[s]!;
          if (t >= 0 && mark[t] !== stamp) {
            mark[t] = stamp;
            act[rowN + cntNext++] = t;
          }
        }
        if (c !== FILLED) {
          const t = line.nextEmpty[s]!;
          if (t >= 0 && mark[t] !== stamp) {
            mark[t] = stamp;
            act[rowN + cntNext++] = t;
          }
        }
      }
      actCnt[i + 1] = cntNext;
      if (cntNext === 0) return -1;
    }
    // Backward pass over the reachable states only.
    bwd.fill(0, 0, (n + 1) * S);
    let anyAccept = 0;
    const rowN = n * S;
    const cntN = actCnt[n]!;
    for (let a = 0; a < cntN; a++) {
      const s = act[rowN + a]!;
      if (line.accepting[s]) {
        bwd[rowN + s] = 1;
        anyAccept = 1;
      }
    }
    if (!anyAccept) return -1;
    for (let i = n - 1; i >= 0; i--) {
      const c = cells[i]!;
      const rowI = i * S;
      const rowNext = (i + 1) * S;
      const cntI = actCnt[i]!;
      for (let a = 0; a < cntI; a++) {
        const s = act[rowI + a]!;
        let ok = 0;
        if (c !== EMPTY) {
          const t = line.nextFilled[s]!;
          if (t >= 0 && bwd[rowNext + t]) ok = 1;
        }
        if (!ok && c !== FILLED) {
          const t = line.nextEmpty[s]!;
          if (t >= 0 && bwd[rowNext + t]) ok = 1;
        }
        if (ok) bwd[rowI + s] = 1;
      }
    }
    if (!bwd[0]) return -1;
    // Intersect: a cell keeps only the values some full completion agrees on.
    let changed = 0;
    for (let i = 0; i < n; i++) {
      const c = cells[i]!;
      const rowI = i * S;
      const rowNext = (i + 1) * S;
      let canF = 0;
      let canE = 0;
      const cntI = actCnt[i]!;
      for (let a = 0; a < cntI; a++) {
        const s = act[rowI + a]!;
        if (!canF) {
          const t = line.nextFilled[s]!;
          if (t >= 0 && bwd[rowNext + t]) canF = 1;
        }
        if (!canE) {
          const t = line.nextEmpty[s]!;
          if (t >= 0 && bwd[rowNext + t]) canE = 1;
        }
        if (canF && canE) break;
      }
      // A cell already known keeps its value: mask the side it excludes.
      if (c === FILLED) canE = 0;
      else if (c === EMPTY) canF = 0;
      if (!canF && !canE) return -1;
      const v = canF && canE ? UNKNOWN : canF ? FILLED : EMPTY;
      if (v !== c) {
        grid[base + i * stride] = v;
        changed = 1;
      }
    }
    return changed;
  }
}

// ---------------------------------------------------------------------------
// Propagation: keep solving rows and columns until a fixed point. Only lines
// through a changed cell are queued again. A run is seeded with the cells
// that changed since the grid was last propagated (null seeds every line).
// ---------------------------------------------------------------------------
export class Propagator {
  private solver = new LineSolver();
  private puzzle: Puzzle;
  private rowDirty: Uint8Array;
  private colDirty: Uint8Array;
  private rowStack: Int32Array;
  private colStack: Int32Array;
  private colBefore: Int8Array;
  private rowBefore: Int8Array;

  constructor(puzzle: Puzzle) {
    this.puzzle = puzzle;
    const { width, height } = puzzle;
    this.rowDirty = new Uint8Array(height);
    this.colDirty = new Uint8Array(width);
    this.rowStack = new Int32Array(height);
    this.colStack = new Int32Array(width);
    this.colBefore = new Int8Array(height);
    this.rowBefore = new Int8Array(width);
  }

  /** Propagate in place. Returns false on contradiction. */
  run(grid: Int8Array, seeds: number[] | null): boolean {
    return this.runCapped(grid, seeds, Infinity) !== -1;
  }

  /**
   * Propagate in place, stopping after `cap` line solves: 1 when the fixed
   * point was reached, 0 when the cap cut it short (the grid is then only
   * partially propagated, but every cell set is a logical consequence of
   * the input), -1 on contradiction.
   */
  runCapped(grid: Int8Array, seeds: number[] | null, cap: number): number {
    const { width: W, height: H } = this.puzzle;
    const { solver } = this;
    this.rowDirty.fill(0);
    this.colDirty.fill(0);
    let rn = 0;
    let cn = 0;
    if (seeds === null) {
      for (let y = 0; y < H; y++) {
        this.rowDirty[y] = 1;
        this.rowStack[rn++] = y;
      }
      for (let x = 0; x < W; x++) {
        this.colDirty[x] = 1;
        this.colStack[cn++] = x;
      }
    } else {
      for (const cell of seeds) {
        const y = (cell / W) | 0;
        const x = cell % W;
        if (!this.rowDirty[y]) {
          this.rowDirty[y] = 1;
          this.rowStack[rn++] = y;
        }
        if (!this.colDirty[x]) {
          this.colDirty[x] = 1;
          this.colStack[cn++] = x;
        }
      }
    }
    let work = 0;
    while (rn > 0 || cn > 0) {
      while (rn > 0) {
        const y = this.rowStack[--rn]!;
        this.rowDirty[y] = 0;
        for (let x = 0; x < W; x++) this.rowBefore[x] = grid[y * W + x]!;
        if (++work > cap) return 0;
        const r = solver.solve(grid, y * W, 1, W, this.puzzle.rowLines[y]!);
        if (r < 0) return -1;
        if (r > 0) {
          for (let x = 0; x < W; x++) {
            if (grid[y * W + x] !== this.rowBefore[x] && !this.colDirty[x]) {
              this.colDirty[x] = 1;
              this.colStack[cn++] = x;
            }
          }
        }
      }
      while (cn > 0) {
        const x = this.colStack[--cn]!;
        this.colDirty[x] = 0;
        for (let y = 0; y < H; y++) this.colBefore[y] = grid[y * W + x]!;
        if (++work > cap) return 0;
        const r = solver.solve(grid, x, W, H, this.puzzle.colLines[x]!);
        if (r < 0) return -1;
        if (r > 0) {
          for (let y = 0; y < H; y++) {
            if (grid[y * W + x] !== this.colBefore[y] && !this.rowDirty[y]) {
              this.rowDirty[y] = 1;
              this.rowStack[rn++] = y;
            }
          }
        }
      }
    }
    return 1;
  }
}

// ---------------------------------------------------------------------------
// Search: probing to a fixed point at every node, then depth-first branching
// on the first unknown cell of the line with the fewest unknown cells.
// Probing tries each unknown cell both ways on propagated copies: a value
// that contradicts is ruled out (the other trial's grid is adopted whole),
// and the cells both trials set the same way hold in every solution, so
// they are merged back. Budgets count search nodes and probe trials, never
// wall time, so two runs of the program always agree.
// ---------------------------------------------------------------------------
export interface SearchOutcome {
  grid: Int8Array | null;
  nodes: number;
  probes: number;
  exhausted: boolean;
}

/** Line solves allowed per probe trial before its propagation is cut. */
const TRIAL_WORK_CAP = 400;

export function solvePuzzle(puzzle: Puzzle, nodeBudget: number, probeBudget: number): SearchOutcome {
  const prop = new Propagator(puzzle);
  const { width: W, height: H } = puzzle;
  let nodes = 0;
  let probes = 0;
  let exhausted = false;

  const isSolved = (grid: Int8Array): boolean => {
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return false;
    return true;
  };

  // A full grid is a solution only if every line's blocks match its clue.
  const verify = (grid: Int8Array): boolean => {
    const matches = (cells: Int8Array, blocks: number[]): boolean => {
      let bi = 0;
      let run = 0;
      for (let i = 0; i <= cells.length; i++) {
        const filled = i < cells.length && cells[i] === FILLED;
        if (filled) {
          run++;
          continue;
        }
        if (run > 0) {
          if (blocks[bi] !== run) return false;
          bi++;
          run = 0;
        }
      }
      return bi === blocks.length;
    };
    const line = new Int8Array(Math.max(W, H));
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) line[x] = grid[y * W + x]!;
      if (!matches(line.subarray(0, W), puzzle.rowLines[y]!.blocks)) return false;
    }
    for (let x = 0; x < W; x++) {
      for (let y = 0; y < H; y++) line[y] = grid[y * W + x]!;
      if (!matches(line.subarray(0, H), puzzle.colLines[x]!.blocks)) return false;
    }
    return true;
  };

  // Probing on a propagated grid, in place. False on contradiction. Each
  // trial's propagation is work-capped: a capped trial is only partially
  // propagated, which stays sound — propagation only ever sets logical
  // consequences, so a contradiction still rules the value out and the
  // consequences both trials share still hold in every solution.
  const probe = (grid: Int8Array): boolean => {
    for (let moved = true; moved; ) {
      moved = false;
      for (let cell = 0; cell < grid.length; cell++) {
        if (grid[cell] !== UNKNOWN) continue;
        if (probes + 2 > probeBudget) return true;
        probes += 2;
        const tF = grid.slice();
        tF[cell] = FILLED;
        const okF = prop.runCapped(tF, [cell], TRIAL_WORK_CAP) !== -1;
        if (okF && isSolved(tF)) {
          grid.set(tF);
          return true;
        }
        const tE = grid.slice();
        tE[cell] = EMPTY;
        const okE = prop.runCapped(tE, [cell], TRIAL_WORK_CAP) !== -1;
        if (!okF && !okE) return false;
        if (!okF) {
          grid.set(tE);
          if (!prop.run(grid, [cell])) return false;
          moved = true;
          continue;
        }
        if (!okE) {
          grid.set(tF);
          if (!prop.run(grid, [cell])) return false;
          moved = true;
          continue;
        }
        if (okE && isSolved(tE)) {
          grid.set(tE);
          return true;
        }
        // Both values survive: merge the consequences they share.
        const merged: number[] = [];
        for (let i = 0; i < grid.length; i++) {
          if (grid[i] === UNKNOWN && tF[i] !== UNKNOWN && tF[i] === tE[i]) {
            grid[i] = tF[i]!;
            merged.push(i);
          }
        }
        if (merged.length > 0) {
          if (!prop.run(grid, merged)) return false;
          moved = true;
        }
      }
    }
    return true;
  };

  const dfs = (grid: Int8Array, seeds: number[] | null): Int8Array | null => {
    if (!prop.run(grid, seeds)) return null;
    if (!probe(grid)) return null;
    if (isSolved(grid)) return verify(grid) ? grid : null;
    // Branch on the first unknown cell of the line with fewest unknowns.
    let cell = -1;
    let bestCount = Infinity;
    for (let y = 0; y < H && bestCount > 1; y++) {
      let n = 0;
      let first = -1;
      for (let x = 0; x < W; x++) {
        if (grid[y * W + x] === UNKNOWN) {
          n++;
          if (first < 0) first = y * W + x;
        }
      }
      if (n > 0 && n < bestCount) {
        bestCount = n;
        cell = first;
      }
    }
    for (let x = 0; x < W && bestCount > 1; x++) {
      let n = 0;
      let first = -1;
      for (let y = 0; y < H; y++) {
        if (grid[y * W + x] === UNKNOWN) {
          n++;
          if (first < 0) first = y * W + x;
        }
      }
      if (n > 0 && n < bestCount) {
        bestCount = n;
        cell = first;
      }
    }
    if (cell < 0) return null;
    for (const v of [FILLED, EMPTY]) {
      if (nodes >= nodeBudget) {
        exhausted = true;
        return null;
      }
      nodes++;
      const next = grid.slice();
      next[cell] = v;
      const solved = dfs(next, [cell]);
      if (solved) return solved;
      if (exhausted) return null;
    }
    return null;
  };

  const grid = dfs(new Int8Array(W * H), null);
  return { grid, nodes, probes, exhausted };
}

// ---------------------------------------------------------------------------
// Driver: solve every instance under /input, write every solution under
// /output. Unsolved puzzles still get a well-formed grid (unknowns written
// empty) so the answer file is never malformed.
// ---------------------------------------------------------------------------
// Budgets scale with puzzle size: the small and mid tiers finish far below
// theirs, while the 60-plus tier gets a bounded attempt that cannot starve
// the rest of the set (the whole run shares one 60-second wall).
const NODE_BUDGET = 25_000;
const PROBE_BUDGET = 45_000;
const BIG_CELLS = 2_500;
const BIG_NODE_BUDGET = 1_200;
const BIG_PROBE_BUDGET = 5_000;

function main(): void {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  for (const id of readdirSync(inputDir).sort()) {
    const text = readFileSync(join(inputDir, id, 'puzzle.txt'), 'utf8');
    const puzzle = parsePuzzle(text);
    const big = puzzle.width * puzzle.height > BIG_CELLS;
    const { grid } = solvePuzzle(
      puzzle,
      big ? BIG_NODE_BUDGET : NODE_BUDGET,
      big ? BIG_PROBE_BUDGET : PROBE_BUDGET,
    );
    const out = grid ?? new Int8Array(puzzle.width * puzzle.height);
    const rows: string[] = [];
    for (let y = 0; y < puzzle.height; y++) {
      let row = '';
      for (let x = 0; x < puzzle.width; x++) {
        row += out[y * puzzle.width + x] === FILLED ? '#' : '.';
      }
      rows.push(row);
    }
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(join(outputDir, id, 'solution.txt'), rows.join('\n') + '\n');
  }
}

main();
