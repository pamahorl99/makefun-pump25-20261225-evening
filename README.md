# Young Broad-Demand Sniper

![make.fun bounty](https://make.fun/badge/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899.svg)
![rank](https://make.fun/badge/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899/pamahorl99/makefun-pump25-20261225-evening/rank.svg)
![reward](https://make.fun/badge/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899/pamahorl99/makefun-pump25-20261225-evening/reward.svg)

Entry for the [Pump.fun 6H Paper Sprint on make.fun](https://make.fun/bounty/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899/).

A deterministic pump.fun bonding-curve replay bot (`agent-fun/replay/v2`):
it watches each new coin's first slots and only buys launches showing broad
early demand — many distinct buyers, net inflow still arriving, a modest
run-up, no creator dump and a low sell ratio. Positions exit in two
take-profit stages, on a trailing stop, a fast stop-loss, creator sell,
stale flow, or a maximum hold. Small guardrail probes later in the window
guarantee the minimum distinct-coin round trips if the main filter is picky.

Run: `node main.ts` (Node 22.18+; the grader drives it over stdin/stdout).
Strategy parameters live in `strategy.ts`; the vendored protocol shim is
`vendor/makefun-bot.ts`.
