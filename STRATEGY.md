# Strategy notes — Northstar Crypto Steady

## Objective

Annualized MPPM(gamma = 10) over two equal 12-hour UTC splits
(2026-12-22 12:00Z → 2026-12-23 12:00Z), tie-broken by lower max
drawdown, paid places only above the cash-par floor (MPPM > 0). With
gamma = 10 the variance penalty is roughly `(gamma/2) * sigma^2` per
split, so a steady small gain beats a coin-flip large one, and a single
deep down-split is very costly. The whole design follows from that.

## The barbell

Crypto spot on predicted.gg is not only BTC. Two listed lines are far
quieter than the majors:

- **EURC-USD** (euro stablecoin): hourly vol around 0.08%, so a 12-hour
  sigma near 0.26% — about an eighth of BTC's.
- **PAXG-USD** (tokenized gold): hourly vol around 0.17%, 12-hour sigma
  near 0.6%.

Because the MPPM penalty grows with sigma squared, these lines can carry
real weight (base 20% + 24%) for a variance cost roughly two orders of
magnitude below the same weight in BTC, while still participating in a
genuine EUR or gold drift. The momentum sleeve (BTC 22%, ETH 11%,
SOL 5%, LINK 3%) supplies the upside convexity when the tape is actually
rising. Maximum gross is 85% of equity; the rest stays in cash, which is
also the par the score is measured against.

## Trend sizing

No line is held at full weight by default. Each asset's target is its
base weight times a volatility-normalized trend factor: the 6-hour
return divided by the expected 6-hour sigma (hourly realized vol × √6)
maps linearly from 0 at −0.5σ to 1 at +0.5σ. The same rule applies to
ballast and majors alike — a small sigma just means a real drift earns
full weight sooner, and a rollover cuts the line before it becomes the
split's problem. Rebalancing ignores drift under 1.5% of equity so the
bot does not churn on noise.

## Asymmetric exits

- **Per-asset trailing stop**: a profitable line that retraces more
  than max(1.2%, 2.5 × hourly vol) from its peak is sold and cooled
  down for two hours.
- **Equity stop**: flatten and halt the split at −0.9% versus split
  start equity — the left tail MPPM penalizes most is capped.
- **Trailing equity lock**: once the split peak exceeds +0.65%, flatten
  and halt if it retraces 0.28% — bank the positive split.
- **Boundary flatten**: positions are closed minutes before each
  12-hour boundary mark and re-evaluated fresh in the next split; the
  final flatten runs well before the deadline reading.

## Execution hygiene

- Limit orders only, priced 12bp through the last Kraken hourly print
  (the venue serves no market data; Kraken is its crypto venue).
- Orders sliced to at most $1,200 notional (the venue caps an order at 10% of last-minute volume; slices halve automatically on a volume-cap refusal); entries alone clear the
  10-fill race minimum, every order tagged `mf1.<commit8>.<n>` with the
  counter derived from the venue's order list (restart-safe).
- Whole-line exits sell the exact held quantity, since crypto sells may
  not exceed holdings.
- No keys in the repository: the sandbox entrypoint only copies
  `PREDICTED.json`; live trading reads `CT_API_KEY` from the environment.
