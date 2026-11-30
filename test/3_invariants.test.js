const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture } = require("@nomicfoundation/hardhat-network-helpers");
const { deployFixture, PRO, ONE_YEAR } = require("./fixture");
const { record } = require("./results");

// Seeded pseudo-random generator so the run is repeatable (synthetic test data).
function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SEED = 20261130;
const STEPS = 1000;

describe("Automated invariant test (randomised operation sequence)", function () {
  this.timeout(600000);

  it(`I01 [EU-O6, EU-O8, UK-O1, UK-O2, EU-T1, UK-T2, EU-S5] ${STEPS} random operations, invariants checked after each`, async function () {
    const c = await loadFixture(deployFixture);
    const { bond, cash, dvp, registry, registrar, operator, alice, bob, carol, dave, outsider } = c;
    const rnd = mulberry32(SEED);
    const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
    const holders = [alice, bob, carol, dave, outsider];
    const dvpAddr = await dvp.getAddress();
    const now = (await ethers.provider.getBlock("latest")).timestamp;
    const cashSupply0 = await cash.totalSupply();

    const stats = { steps: STEPS, accepted: 0, rejected: 0, byOp: {}, violations: 0,
      rejectedChangedState: 0, ineligibleGained: 0, frozenMoved: 0, dvpPartial: 0 };

    const state = async () => {
      const b = {}, k = {};
      for (const h of holders) { b[h.address] = await bond.balanceOf(h.address); k[h.address] = await cash.balanceOf(h.address); }
      return { b, k };
    };

    for (let i = 0; i < STEPS; i++) {
      const op = pick(["transfer", "transfer", "transfer", "transfer", "dvp", "dvp", "dvp", "dvp", "toggleElig", "toggleFreeze"]);
      // eligible holders are drawn more often than the two ineligible accounts
      const weighted = [alice, bob, carol, alice, bob, carol, dave, outsider];
      const a = pick(weighted), b = pick(weighted.filter((h) => h !== a));
      const before = await state();
      const eligB = await registry.isEligible(b.address);
      const frozenA = await bond.frozen(a.address), frozenB = await bond.frozen(b.address);
      let ok = false;
      try {
        if (op === "transfer") {
          const amt = BigInt(Math.floor(rnd() * 40));
          await (await bond.connect(a).transfer(b.address, amt)).wait(); ok = true;
        } else if (op === "dvp") {
          const units = BigInt(1 + Math.floor(rnd() * 20));
          const price = units * 10_000_000n;
          await (await bond.connect(a).approve(dvpAddr, units)).wait();
          await (await cash.connect(b).approve(dvpAddr, price)).wait();
          const id = await dvp.nextTradeId();
          await (await dvp.connect(a).enterTrade(b.address, units, price)).wait();
          await (await dvp.connect(b).confirmTrade(id)).wait();
          await (await dvp.connect(a).settle(id)).wait();
          ok = (await dvp.trades(id)).status === 2n;
        } else if (op === "toggleElig") {
          if (await registry.isEligible(a.address)) { if (rnd() < 0.4) await (await registry.connect(registrar).revoke(a.address)).wait(); }
          else await (await registry.connect(registrar).setEligibility(a.address, now + ONE_YEAR, PRO)).wait();
          ok = true;
        } else {
          if (frozenA || rnd() < 0.5) await (await bond.connect(operator).setFrozen(a.address, !frozenA, ethers.encodeBytes32String("FUZZ"))).wait();
          ok = true;
        }
      } catch { ok = false; }

      const after = await state();
      stats.byOp[op] = stats.byOp[op] || { accepted: 0, rejected: 0 };
      stats.byOp[op][ok ? "accepted" : "rejected"]++;
      ok ? stats.accepted++ : stats.rejected++;

      // Invariant 1: holdings always match total supply (500) and cash is conserved
      let sumB = 0n, sumK = 0n;
      for (const h of holders) { sumB += after.b[h.address]; sumK += after.k[h.address]; }
      if (sumB !== (await bond.totalSupply()) || sumB !== 500n || sumK !== cashSupply0) stats.violations++;

      if (op === "transfer" || op === "dvp") {
        const db = after.b[b.address] - before.b[b.address];
        const dk = after.k[a.address] - before.k[a.address];
        // Invariant 2: a rejected transfer or settlement changes no balance
        if (!ok && (db !== 0n || dk !== 0n || after.b[a.address] !== before.b[a.address])) stats.rejectedChangedState++;
        // Invariant 3: an ineligible or frozen account never gains bonds
        if (db > 0n && (!eligB || frozenB)) stats.ineligibleGained++;
        if ((frozenA || frozenB) && db !== 0n) stats.frozenMoved++;
        // Invariant 4: DvP is all-or-nothing (bond moves iff cash moves)
        if (op === "dvp" && ((db > 0n) !== (dk > 0n))) stats.dvpPartial++;
      }
    }

    record.invariant({ seed: SEED, ...stats });
    expect(stats.violations).to.equal(0);
    expect(stats.rejectedChangedState).to.equal(0);
    expect(stats.ineligibleGained).to.equal(0);
    expect(stats.frozenMoved).to.equal(0);
    expect(stats.dvpPartial).to.equal(0);
  });
});
