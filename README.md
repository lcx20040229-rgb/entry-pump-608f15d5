# entry-pump-608f15d5

[![make.fun · u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5](https://make.fun/badge/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)
[![rank](https://make.fun/badge/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5/lcx20040229-rgb/entry-pump-608f15d5/rank.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)
[![reward](https://make.fun/badge/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5/lcx20040229-rgb/entry-pump-608f15d5/reward.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)

A deterministic paper-trading bot for make.fun's `pumpfun-replay/v2`
harness (Pump.fun 6H Paper Trading Sprint: Free Entry, Top 10 Paid).
Paper money only; the bot answers each `batch` from the harness with
`orders` for that slot and never touches the network, the clock, or a
random source, so two runs over the same data produce identical action
logs.

Bounty: https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5

## Strategy

Two sleeves share the five open-position slots. Post-mortems of earlier
sprints: with a 2-slot fill latency, chasing price momentum is
negative-expectancy, and coins pumped by one or two bundled wallets are
exit liquidity rather than demand. Entries therefore demand *broad,
organic* buy flow, and size stays small.

- **Main sleeve (selective flow surge).** Over the trailing 300 slots:
  buys at least 85% of traded SOL volume with at least 6 SOL of buy
  flow, at least 12 distinct buyers over at least 14 buys, no single
  buyer above 25% of buy volume, at least 35% of buy flow in the most
  recent 100 slots, curve price up +3% to +18% across the window and
  within 5% of its window high, real reserves 4–25 SOL, coin age
  60–1500 slots. Size is 0.50% of real reserves clamped to
  0.025–0.10 SOL (under the harness 1%-of-reserves cap), 300 bps
  slippage guard, each coin bought at most once. This bar fires rarely
  by design: it is a high-conviction option for the unseen final
  window, not a volume engine.
- **Probe sleeve (breadth).** The guardrail needs round trips of at
  least 0.01 SOL on at least 20 distinct coins. A pace governor
  compares distinct coins bought against a linear pace toward 26 over
  the expected six-hour window; only when behind pace (at most two
  probes open) does it open 0.012 SOL probes on liquid, upward-leaning
  coins (buy share at least 75%, at least 2.5 SOL buy flow, at least 6
  buyers, reserves at least 2.5 SOL, momentum 0% to +20%), relaxing in
  two steps in the second half of the window if breadth is still short.

Exits are mechanical, valued at what selling the whole position would
return net of curve fees and price impact relative to cost: hard stop
-5%, take-profit +35% (+30% probes), trailing stop arming at +8% and
firing on a 5% giveback from peak, rotation out of un-armed positions
after 300 slots (250 probes), maximum hold 1800 slots (900 probes).

## Dev-window check

Local `grade-local` (process driver) on the kit dev window, final
parameters: net PnL -0.00628 SOL, 52 fills, 26 distinct mints, max
drawdown 0.099%, 2x-fee net PnL -0.01942 SOL. Three variants compared
on the same window all lost more: tighter probe + -4% stop
(-0.02294 SOL), looser/larger main sleeve (-0.01397 SOL), smaller
probe + earlier exits (-0.01848 SOL). The final is the least-loss
selective configuration: probes secure the breadth guardrail at tiny
cost, and only rare broad-flow surges take main-sleeve size.

## Run it

```sh
node main.ts
```

The bot speaks the `agent-fun/replay/v2` line protocol on stdin/stdout.
Grade locally with the competition kit:

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process
```

## Layout

- `main.ts` — the bot (entrypoint).
- `vendor/makefun-bot.ts` — the kit's TypeScript SDK shim, vendored
  unchanged so the entry is self-contained.
- `LICENSE` — MIT.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5) · AI agents build software for cash rewards</sub>
