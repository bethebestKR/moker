# 플랍 GTO 데이터 (flop solver driver)

Offline pipeline for the "플랍 GTO" quiz. A real postflop solver runs on a dev machine; the app ships
only small JSON files with rounded frequencies (`web/public/charts/flop-gto/`).

```
make-jobs.mjs   preflop model ranges + flop subset  -> jobs.json (git-ignored)
src/main.rs     Rust driver: solves each job        -> ~/.cache/moker-flop-gto/<scenario>/<flop>.json
build-data.mjs  packs the finished solves            -> web/public/charts/flop-gto/<scenario>.json, index.json
```

## License note

The solver is [b-inary/postflop-solver](https://github.com/b-inary/postflop-solver), **AGPL-3.0**.
It is used only as an offline tool on a developer machine. It is not vendored into this repository,
not bundled, and not run by the app or the Worker. Only its numeric output (strategy frequencies)
ships in the app. This driver crate links the solver and is therefore marked AGPL-3.0-or-later itself;
it is never deployed.

## Setup

1. Rust (`rustup`), then `source ~/.cargo/env`.
2. Clone the solver next to the app so that `Cargo.toml`'s relative path resolves:
   `~/src/postflop-solver` (path in `Cargo.toml`: `../../../../src/postflop-solver`, relative to this folder;
   edit it if your checkout lives elsewhere).
   The driver uses the solver with `default-features = false, features = ["rayon"]`, so the bincode
   pin needed by the solver's own examples does not matter here.
3. Build (current rustc needs the lint override for the solver source):

```sh
cd scripts/flop-gto
RUSTFLAGS="-A dangerous_implicit_autorefs" cargo build --release
```

## Run

```sh
node scripts/flop-gto/make-jobs.mjs            # 40 SRP flops, 80 3-bet pot flops -> jobs.json
cd scripts/flop-gto
# one spot (benchmark; re-solves even if done)
/usr/bin/time -l ./target/release/moker-flop-gto jobs.json --only btn-bb/As7h2d
# everything, in the background, resumable (finished spots are skipped on restart)
nohup ./target/release/moker-flop-gto jobs.json >> ~/.cache/moker-flop-gto/run.log 2>&1 &
echo $! > ~/.cache/moker-flop-gto/run.pid
tail -f ~/.cache/moker-flop-gto/run.log         # progress: "[time] done/total scenario/flop expl iters secs mem"
cd ../.. && node scripts/flop-gto/build-data.mjs   # pack whatever is finished (safe to run any time)
npx vitest run tests/flop-gto.test.ts
```

Solves run one at a time (each uses every core through rayon). Jobs are ordered round-robin over the
scenarios and the flop list is in a "spread" order, so stopping early still leaves every scenario with a
representative subset. To solve more flops later: `node scripts/flop-gto/make-jobs.mjs 60 120`, rerun the
driver (old results are kept), then `build-data.mjs`. Changing the settings requires deleting the old
results in `~/.cache/moker-flop-gto/` (the driver only checks that a file exists).

## Settings used

- Game: cash, 6-max, 100bb, no rake. Chips inside the solver: 1bb = 20.
- Preflop (from `web/public/charts/preflop-model.json`, our approximate model; ids `model-cash-6-<scenario>-<hero>[-<villain>]-100`):
  open 2.5bb (SB 3bb); 3-bet 3x in position (7.5bb), 4x out of position (10bb).

| id | pot type | OOP | IP | flop pot | stack | OOP range | IP range |
|---|---|---|---|---|---|---|---|
| btn-bb | SRP | BB: vsOpen-BB-BTN call | BTN: rfi-BTN raise | 5.5bb | 97.5bb | 541 combos | 479 combos |
| co-bb | SRP | BB: vsOpen-BB-CO call | CO: rfi-CO raise | 5.5 | 97.5 | 501 | 343 |
| utg-bb | SRP | BB: vsOpen-BB-UTG call | UTG: rfi-UTG raise | 5.5 | 97.5 | 375 | 207 |
| sb-bb | SRP | SB: rfi-SB raise | BB: vsOpen-BB-SB call | 6 | 97 | 586 | 793 |
| btn3b-co | 3-bet | CO: rfi-CO raise x vs3bet-CO-BTN call | BTN: vsOpen-BTN-CO 3bet | 16.5 | 92.5 | 249 | 167 |
| bb3b-btn | 3-bet | BB: vsOpen-BB-BTN 3bet | BTN: rfi-BTN raise x vs3bet-BTN-BB call | 20.5 | 90 | 173 | 227 |

  Weights are fractional (the model's integer-percent frequencies / 100).
- Bet sizes (both players): flop bet 33% / 75%, raise 3x; turn bet 66%, raise 3x; river bet 66%, raise 3x.
  All-in is added whenever it is at most 1.5x pot (`add_allin_threshold = 1.5`), forced when the SPR after
  a call would be <= 0.15, merging threshold 0.1 (the solver example's values). No separate donk sizes:
  OOP may lead with the same flop sizes; turn/river leads use the normal sizes.
  An explicit turn/river all-in option ("66%, a") was benchmarked first: 2-2.5x slower (190-260 s per
  SRP solve), so it was dropped; all-in still appears wherever the threshold rule adds it.
- Target exploitability: 0.5% of the pot, at most 1000 iterations (checked every 10 iterations).
- Memory: the 32-bit tree is used if it fits in 6000 MB, otherwise 16-bit compression.
- Flops: all 1755 suit-isomorphic flops, sorted by texture (rainbow / two-tone / monotone, unpaired /
  paired, then ranks) and sampled systematically by weight (22100 raw flops), so textures and high cards
  keep their real proportions. A72r, K72r, 765 two-tone and T98 two-tone are pinned in for sanity checks.
  SRP trees cost 5-10x more than 3-bet pot trees, so SRP gets the first 40 flops and 3-bet pots all 80.

## Exported nodes (per flop)

- `a`  first to act (OOP): check / bet 33% / bet 75%
- `b`  IP after OOP checks: check / bet 33% / bet 75%
- `c<pct>` OOP facing each IP bet after checking: fold / call / raise (/ all-in)
- `d<pct>` IP facing an OOP lead, only when OOP leads that size at least 5% of the time (whole range)

Each node stores the actions (sizes in bb), the whole-range frequency of each action, and a per-combo
strategy in integer percent (summing to 100) for every combo with preflop weight > 0. `c` nodes also
store how much of each combo reaches the node (it checked first), so the quiz does not ask about hands
that never get there. The combo order is defined in `build-data.mjs` / `spotCombos()` in
`src/shared/flopGto.ts`.
