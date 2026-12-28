# Verified benchmark results

These results come from finite synthetic tests on one local machine. They support the measured scenarios only; they are not a production capacity or latency guarantee. Raw timestamped JSON artifacts and host-specific notes are not included in this public copy.

## Search-cache comparison

A before/after comparison used the same small synthetic dataset, local Redis reset between runs, and five measured repetitions for the primary comparisons.

| Workload | Before | After | Observation |
|---|---:|---:|---|
| Cold search, concurrency 1: Redis used_memory median | 34.83 MiB | 1.74 MiB | 95.0% lower |
| Warm search, concurrency 5: throughput | 910.7 req/s | 1,122.8 req/s | 23.3% higher |
| Warm search, concurrency 5: p95 latency | 9.94 ms | 8.14 ms | 18.1% lower |

Each warm-search side completed five runs. The cold-search concurrency-1 memory comparison also used five runs on each side. Other machine activity can affect latency and throughput, so treat those as observed results rather than guaranteed gains.

For cold search at concurrency 5, the baseline stopped after one run when the Redis container reached its configured memory safety threshold; the optimized run completed five repetitions with a 2.46 MiB median Redis used_memory. The sample counts differ, and Redis-reported memory did not align exactly with the container memory reading. This is a cache-footprint observation, not an equivalent repeated latency comparison.

## Reliability and concurrency checks

- Booking capacity and overlap suite: 50/50 cases passed over ten rounds, with no observed deadlocks or capacity violations in the tested scenarios.
- Booking lifecycle suite: 30/30 assertions passed across ten rounds, covering repeated cancellation, expired pending bookings, and create/cancel races.
- Synthetic payment webhook suite: 10/10 cases passed, including duplicate deliveries and invalid-signature rejection. The harness did not call an external payment provider.

These checks cover only the finite scenarios encoded in the benchmark scripts. They do not prove universal race freedom, exactly-once delivery, or provider-wide behavior.

## Method notes

The search comparison used synthetic listings and concurrency settings up to five for the before/after cache study. Booking and webhook checks used temporary synthetic records in an isolated database. No raw customer data was used. Benchmarks are opt-in and can take much longer than unit tests.
