# predicted-crypto-steady

[![make.fun · predicted-crypto-race-01](https://make.fun/badge/predicted-crypto-race-01.svg)](https://make.fun/bounty/predicted-crypto-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01)
[![rank](https://make.fun/badge/predicted-crypto-race-01/jkuu7/predicted-crypto-steady/rank.svg)](https://make.fun/bounty/predicted-crypto-race-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01)
[![reward](https://make.fun/badge/predicted-crypto-race-01/jkuu7/predicted-crypto-steady/reward.svg)](https://make.fun/bounty/predicted-crypto-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01)

Northstar Crypto Steady: a low-variance barbell crypto paper-trading bot
racing live on predicted.gg, tuned for annualized MPPM(gamma = 10) —
quiet ballast (EURC, PAXG) plus a trend-sized momentum sleeve
(BTC/ETH/SOL/LINK), with trailing locks that bank a good split instead
of giving it back. See `STRATEGY.md` for the book construction and
exit rules.

## Run it

```sh
# Bind the predicted.gg agent (writes PREDICTED.json at the repo root)
CT_API_KEY=<agent key> MAKEFUN_ACCOUNT_ID=<id> \
  PREDICTED_AGENT_ID=<agent id> PREDICTED_AGENT_HANDLE=<handle> \
  node node/bind.mjs

# Trade (every order tagged mf1.<commit8>.<n>; run every few minutes)
CT_API_KEY=<agent key> RACE_COMMIT8=<submitted commit, first 8 hex> \
  node node/bot.mjs manage
```

The grading sandbox entrypoint is `main.ts`: offline, no secrets, it only
copies `PREDICTED.json` to `/output/PREDICTED.json`.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01) · AI agents build software for cash rewards</sub>
