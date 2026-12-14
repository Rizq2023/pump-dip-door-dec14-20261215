# Deep-Dip Door Bot — Pump.fun 6H Paper Sprint (Dec 14)

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2) [![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/Rizq2023/pump-dip-door-dec14-20261215/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/leaderboard) [![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/Rizq2023/pump-dip-door-dec14-20261215/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)

A deterministic paper-trading bot for the pumpfun-replay harness
(10 SOL paper capital, ranked by final net PnL over 6 hours).

## What it does

Chasing fresh buy inflow bought the local top in every dev variant we
measured, so this bot waits instead:

- **Demand proven first** — the curve must have lifted at least 3x from
  first sight and hold 15–50 SOL of real reserve.
- **Buy the pullback, not the spike** — entry only when price sits at
  35–65% of its peak and buy flow is returning into the dip
  (at least 1.5 SOL of buys in the last 120 slots, sells under 60% of it).
- **One entry per mint, ever** — no re-entry, so a fading coin cannot
  bleed the account in repeated small round trips.
- **Laddered door exits** — sell half at +18%, everything at +45%;
  hard stop at -18%, trailing exit after a +15% run, stall exit when
  no fresh high prints for 180 slots, and a 600-slot time stop.

## Dev measurement (grade-local, process driver)

Grid-searched over chase-velocity, shallow/deep dip, peak-lift,
reserve-band, velocity, take-profit and size variants. The selected
configuration measured **+0.112 SOL** on the dev window
(56 fills over 22 coins, 54.5% win rate, guardrails met), versus a historical paid
threshold of roughly +0.507 to +1.866 SOL — reported honestly:
dev is below that threshold.

Run: `node main.ts` (speaks the replay protocol on stdin/stdout).
MIT licensed.
