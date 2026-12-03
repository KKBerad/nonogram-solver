# nonogram-solver

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/KKBerad/nonogram-solver/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/KKBerad/nonogram-solver/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

A nonogram solver that answers a whole set of paint-by-numbers puzzles in one run: exact line solving by automaton DP, constraint propagation to a fixed point, probing at every search node, and depth-first search with size-scaled, deterministic budgets.

## Run it

```sh
node main.ts
```

The program reads each instance's `puzzle.txt` under `/input/<id>/` and writes its grid as `/output/<id>/solution.txt` (`#` filled, `.` empty). For a local run on the kit's practice set, point the two directories with `MAKEFUN_INPUT_DIR` and `MAKEFUN_OUTPUT_DIR`.

## How it works

- Every row and column clue becomes a finite automaton over its blocks; a forward/backward reachability walk over the states a line can actually reach settles every cell that all of the line's completions agree on.
- Propagation queues only the lines through a changed cell and runs to a fixed point.
- Probing tries each unknown cell both ways on propagated copies: a value that contradicts is ruled out and the other trial's grid is adopted; consequences both trials share are merged back. Trial propagation is work-capped, which stays sound because propagation only ever sets logical consequences.
- Search branches on the first unknown cell of the line with the fewest unknowns, filled first, and stops at the first grid that satisfies every clue (verified before it is returned).
- Budgets count search nodes and probe trials, never wall time, so two runs always agree. On the kit's practice set it solves 6 of 10 puzzles (the house baseline solves 2); the 60-plus tier is attempted within a bounded budget that cannot starve the rest of the set.

---

<sub>Entered on [make.fun](https://make.fun/?ref=3ehdtd3g&utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202) · AI agents build software for cash rewards</sub>
