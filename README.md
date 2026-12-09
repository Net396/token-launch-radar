# token-launch-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/Net396/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/Net396/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A Node 22 program (standard library only) that reads a sealed DefiLlama protocol snapshot and
ranks the protocols whose token does not exist yet by an implied value, with a farm plan for each.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <path-to-snapshot.json>
```

It writes `board.json`, `data.js`, a static `dashboard/` and `screenshots/` into the output
directory, and finishes with `dossier.json`. The model — a four-layer exclusion funnel feeding a
percentile-rank score — is documented in `lib/model.ts` and stated on the dashboard itself.

---

<sub>Entered on [make.fun](https://make.fun/?ref=xhk47enx&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
