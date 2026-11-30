# Tokenised bond prototype

Prototype and test suite for the MSc dissertation on regulatory requirements for tokenised bond settlement in the EU, UK and US (University of the West of Scotland, 2026). Chapter 4 (prototype results) and Appendix D of the dissertation report the results produced by this code.

Fictional fixed-coupon corporate bond ("Fictional Industries 4.25% 2031", EUR 100,000 denomination, EUR 50m issue = 500 units) on a local Hardhat network. Shows system behaviour only, not legal compliance.

## Contracts
| Contract | Prototype code | Role |
|---|---|---|
| EligibilityRegistry | P-ELIG, P-ROLE | Registrar records the result of off-chain eligibility checks, with expiry |
| BondToken | P-OWN, P-CAP, P-FRZ, P-ROLE, P-LOG | Ownership record; checks registry and freeze on every transfer; issue cap; forced transfer with reason; reconciliation |
| MockCash | P-CASH | Mock cash token (EUR, 2 decimals) for the cash leg |
| DvPSettlement | P-DVP | Atomic bond-against-cash settlement in one transaction; confirmation; failed attempts recorded |
| SeparateSettlement | baseline | Delivery and payment as two independent transactions, for failure tests |

## Run
    npm install --legacy-peer-deps
    npx hardhat test          # 34 tests (or: npm test)
    node scripts/trace.js     # requirement -> test map (results/traceability.md)

Compiler: solc-js 0.8.24 from npm (see hardhat.config.js), OpenZeppelin Contracts 5.1.0, Hardhat 2.22.17.
Outputs: results/results.json (gas, baseline outcomes, invariant statistics), results/test_log.txt, results/traceability.md.
The invariant test uses a fixed seed (20261130) so the run repeats exactly.

## Added 23 Nov 2026: adversarial, negative-control, reorganisation and cross-ledger tests

- `test/4_adversarial.test.js` (7 tests): A01 re-entrant cash token, A02 direct call to the internal settlement function, A03/A04 front-running under atomic vs separate settlement (manual mining, priority fees), A05 negative control against `BondTokenMutant` (transfer controls removed), A06 reconciliation gas for 10/25/50/100 holders, R01 simulated two-block reorganisation (`evm_snapshot`/`evm_revert`) against a k-confirmation finality rule.
- Test-only contracts: `HTLC.sol`, `BondTokenMutant.sol`, `ReentrantCash.sol`. `BondToken._update` is now `virtual` (no behaviour change) so the mutant can override it.
- Full suite: `npx hardhat test` -> 34 passing (results/test_log.txt, results/results.json).

### Cross-ledger experiment (two separate chains)
Bond ledger = chain 31337 on port 8545, cash ledger = chain 31338 on port 8546, linked only by HTLCs.

```
CHAIN_ID=31337 npx hardhat node --port 8545 &
CHAIN_ID=31338 npx hardhat node --port 8546 &
node scripts/cross_ledger.js        # writes results/cross_ledger.json
```
Scenarios X1-X5 (happy path, late buyer claim, eligibility revoked mid-swap, seller never reveals, mis-ordered timelocks) and X0 (single-ledger atomic DvP baseline).

## Gas figures vary slightly between runs
All test outcomes, pass/fail results, transaction counts and invariant statistics repeat exactly. A few gas figures do not:

- **A06 reconciliation gas** creates new random holder addresses on every run (`ethers.Wallet.createRandom()`). Gas depends partly on the bytes of each address, so the figures change by a few dozen gas per run (for example, 100 holders: 2,953,742 in the 23 Nov 2026 run reported in the dissertation, 2,953,778 in a later re-run).
- **Cross-ledger X1-X5** totals can differ by a few gas because the HTLC timelocks are set from the current block time, so the values passed to the contracts differ on each run.

These differences are well under 0.01% and do not change any result: reconciliation cost still grows faster than linearly with the number of holders. All gas figures come from a local test network and are not cost estimates. The dissertation reports the 23 Nov 2026 run (`results/results.json`, `results/cross_ledger.json`).
