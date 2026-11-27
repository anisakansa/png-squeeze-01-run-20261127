[![make.fun · png-squeeze-01-run-20261127](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/anisakansa/png-squeeze-01-run-20261127/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/anisakansa/png-squeeze-01-run-20261127/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

# PNG Squeeze — smallest lossless PNG for 1280×720 screenshots

A make.fun bounty entry. `main.ts` (Node 22, standard library only) reads a set
of 8 screenshots from `MAKEFUN_INPUT_DIR` (default `/input`) and writes the
losslessly recompressed PNGs to `MAKEFUN_OUTPUT_DIR` (default `/output`),
one per instance, inside a single 60-second wall budget.

## How it works

1. **Colour-type reduction, chosen per instance by a deterministic rule.**
   All grey → colour type 0 (opaque) or 4 (grey+alpha); ≤ 256 distinct RGBA
   colours → palette type 3 (frequency-desc order, `tRNS` when any alpha < 255);
   all opaque → RGB type 2; otherwise RGBA type 6. Alpha is never dropped.
2. **Filter search.** For the chosen colour type, all 5 PNG filters are computed
   once per row and assembled into 7 candidate streams: per-row minimum-sum,
   entropy-2pass, and all-None / all-Sub / all-Up / all-Average / all-Paeth.
   Candidates are ranked by measured bytes, never by heuristic alone.
3. **Deflate.** Each candidate is deflated with Node zlib level 9, strategy 0
   and strategy 1 (Z_FILTERED); the smallest actual PNG wins. Fixed work only
   (≤ 14 deflates per instance), no wall clock, no randomness — two runs are
   byte-for-byte identical.
4. **Writer.** Only IHDR / PLTE / tRNS / IDAT / IEND chunks, bit depth 8, one
   zlib stream, correct CRCs.

## Measured results (practice set, kit scorer)

| instance | theme | bytes | points |
|----------|-------|------:|-------:|
| i001 | flat  | 12,496  | 718.4 |
| i002 | rich  | 51,852  | 705.5 |
| i003 | alpha | 106,935 | 672.6 |
| i004 | grey  | 110,875 | 664.5 |
| i005 | flat  | 16,552  | 742.3 |
| i006 | rich  | 178,848 | 689.9 |
| i007 | alpha | 60,935  | 701.4 |
| i008 | grey  | 24,897  | 714.2 |

**Total practice score: 701,087 / 1,000,000** (house baseline fixed-paeth:
420,399; reference compressor: ~760,000–790,000). All 8 instances exact,
`passed: 1`. Runtime for the full set: ~22 s (limit 60 s). Two runs produce
byte-identical outputs (verified by SHA-256).

## Run it locally

```sh
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## Licence

MIT — see `LICENSE`.
