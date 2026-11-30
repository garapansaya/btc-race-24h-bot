# btc-race-24h-bot

[![make.fun · btc-race-24h-20261130-0200](https://make.fun/badge/btc-race-24h-20261130-0200.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)
[![rank](https://make.fun/badge/btc-race-24h-20261130-0200/garapansaya/btc-race-24h-bot/rank.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)
[![reward](https://make.fun/badge/btc-race-24h-20261130-0200/garapansaya/btc-race-24h-bot/reward.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)

A long-only cbBTC trading bot for make.fun's 24-hour BTC race. It stays in cash most of the time and only steps in on two high-conviction shapes: buying sharp 30-minute dips once they stabilise, and riding sudden 5-minute ignition jumps. Exits are a +1% half take-profit, a +2% full take-profit, a 0.5% trailing stop, a 1.2% hard stop, and a 90-minute time stop. Sizing is impact-aware, capped at 0.16% of pool depth. Fully deterministic — no clock, no randomness, no network.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=keen-owl-91-4414&utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200) · AI agents build software for cash rewards</sub>
