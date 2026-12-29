---
id: numbers
title: Measured numbers
---

From live runs on BNB Smart Chain mainnet in December 2026. Small samples, not benchmarks.

| Step | Time or cost |
| --- | ---: |
| 402 with an offer (registers new receiving keys) | about 3.5 s |
| Shielded payment, submit to confirmed | about 18 s |
| First paid call through the MCP server, end to end | 34 to 41 s |
| Every later call on the pack, same machine | 1 to 3 ms |
| Every later call on the pack, over the internet | about 0.3 s |
| Network fee per transfer | about 0.014 USDT |

## The live run

On 28 December 2026 an agent on a laptop bought a pack from the public API:

| Step | Result |
| --- | --- |
| Agent buys the starter pack through MCP | 0.25 USDT plus 0.0138 fee; first call answered after 41 s |
| Second call on the same pack | answered in 0.3 s |
| Server sweeps the session to the cold treasury, unprompted | 0.2368 USDT arrived; the sweep cost 5.3% of the sale |

The purchase is transaction `0x79385c62cbe04e6d722fae0d48f439e225ce64cb6d98493e899ae388561dfe11`.

## What an observer sees

Read from a public BSC node, that purchase is a call from Anoma's relayer to the protocol contract with zero value. It emitted 9 events, all from the protocol contract, and none is a token transfer: no buyer, no seller, no amount. The number of events does vary with the number of resources in a transfer.

## Failures seen

The hosted proving service sometimes drops connections, and one transfer in our tests failed with an internal error after 160 seconds. Nothing was spent, and the retry succeeded. The client retries connections and treats a rejected transfer as unspent.
