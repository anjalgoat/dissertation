const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture } = require("@nomicfoundation/hardhat-network-helpers");
const { deployFixture } = require("./fixture");
const { record } = require("./results");

const R = (s) => ethers.encodeBytes32String(s);
const PRICE = 10_000_000n; // EUR 100,000.00 per bond, in cents
const UNITS = 10n;
const CASH = UNITS * PRICE;

async function snapshot(bond, cash, seller, buyer) {
  return {
    sb: await bond.balanceOf(seller.address), bb: await bond.balanceOf(buyer.address),
    sc: await cash.balanceOf(seller.address), bc: await cash.balanceOf(buyer.address),
  };
}

// Prepare a trade on the DvP contract: seller enters, buyer confirms, both approve.
async function dvpTrade(ctx, seller, buyer, units = UNITS, amount = CASH) {
  const { bond, cash, dvp } = ctx;
  await bond.connect(seller).approve(await dvp.getAddress(), units);
  await cash.connect(buyer).approve(await dvp.getAddress(), amount);
  const id = await dvp.nextTradeId();
  await dvp.connect(seller).enterTrade(buyer.address, units, amount);
  await dvp.connect(buyer).confirmTrade(id);
  return id;
}

describe("Scenario tests: atomic DvP settlement (P-DVP, P-CASH)", function () {
  it("D01 [EU-S5, UK-S3, EU-S4, UK-S2] successful DvP moves both legs in one transaction", async function () {
    const ctx = await loadFixture(deployFixture);
    const { dvp, bond, cash, alice, carol } = ctx;
    const id = await dvpTrade(ctx, alice, carol);
    const before = await snapshot(bond, cash, alice, carol);
    const tx = await dvp.connect(carol).settle(id);
    const rc = await tx.wait();
    record.gas("Atomic DvP settlement (both legs)", rc.gasUsed);
    const after = await snapshot(bond, cash, alice, carol);
    expect(after.sb).to.equal(before.sb - UNITS);
    expect(after.bb).to.equal(before.bb + UNITS);
    expect(after.sc).to.equal(before.sc + CASH);
    expect(after.bc).to.equal(before.bc - CASH);
    // Both Transfer events in the same block as the settlement record
    const t = await dvp.trades(id);
    expect(t.status).to.equal(2n);
    const blk = await ethers.provider.getBlock(rc.blockNumber);
    expect(t.settledAt).to.equal(BigInt(blk.timestamp));
    const legs = rc.logs.filter((l) => l.topics[0] === bond.interface.getEvent("Transfer").topicHash);
    expect(legs.length).to.equal(2); // bond Transfer + cash Transfer share the topic hash
  });

  it("D02 [EU-S1] unconfirmed trade cannot settle", async function () {
    const { dvp, bond, cash, alice, carol } = await loadFixture(deployFixture);
    await bond.connect(alice).approve(await dvp.getAddress(), UNITS);
    await cash.connect(carol).approve(await dvp.getAddress(), CASH);
    await dvp.connect(alice).enterTrade(carol.address, UNITS, CASH);
    await expect(dvp.connect(alice).settle(1)).to.be.revertedWith("DvP: not confirmed");
  });

  it("D03 [UK-S1] settled trade is irrevocable: cannot be settled again or cancelled", async function () {
    const ctx = await loadFixture(deployFixture);
    const id = await dvpTrade(ctx, ctx.alice, ctx.carol);
    await ctx.dvp.connect(ctx.alice).settle(id);
    await expect(ctx.dvp.connect(ctx.alice).settle(id)).to.be.revertedWith("DvP: not pending");
    await expect(ctx.dvp.connect(ctx.carol).cancel(id)).to.be.revertedWith("DvP: not pending");
  });

  it("D04 [EU-S1] failed attempt is recorded, moves nothing, and the trade can be retried", async function () {
    const ctx = await loadFixture(deployFixture);
    const { dvp, cash, alice, carol } = ctx;
    const id = await dvpTrade(ctx, alice, carol);
    await cash.connect(carol).transfer(alice.address, await cash.balanceOf(carol.address)); // carol now has no cash
    await expect(dvp.connect(alice).settle(id)).to.emit(dvp, "SettlementFailed");
    expect((await dvp.trades(id)).failedAttempts).to.equal(1);
    await cash.mint(carol.address, CASH); // fail addressed: buyer funded
    await expect(dvp.connect(alice).settle(id)).to.emit(dvp, "TradeSettled");
  });

  it("D05 [EU-S2, UK-S4] cash leg uses the external cash token; the DvP contract holds no assets", async function () {
    const ctx = await loadFixture(deployFixture);
    const id = await dvpTrade(ctx, ctx.alice, ctx.carol);
    await ctx.dvp.connect(ctx.carol).settle(id);
    const addr = await ctx.dvp.getAddress();
    expect(await ctx.bond.balanceOf(addr)).to.equal(0);
    expect(await ctx.cash.balanceOf(addr)).to.equal(0);
  });
});

describe("Baseline happy path", function () {
  it("D06 [baseline] separate delivery then payment succeeds when nothing fails (two transactions)", async function () {
    const c = await loadFixture(deployFixture);
    const a = await c.sep.getAddress();
    await c.bond.connect(c.alice).approve(a, UNITS);
    await c.cash.connect(c.carol).approve(a, CASH);
    await c.sep.connect(c.alice).enterTrade(c.carol.address, UNITS, CASH);
    const g1 = (await (await c.sep.connect(c.alice).deliver(1)).wait()).gasUsed;
    const g2 = (await (await c.sep.connect(c.carol).pay(1)).wait()).gasUsed;
    record.gas("Separate delivery + payment (two transactions)", g1 + g2);
    expect(await c.bond.balanceOf(c.carol.address)).to.equal(UNITS);
  });
});

// ---------------- Baseline comparison: same failure conditions ----------------
const CONDITIONS = [
  { id: "F1", label: "Buyer has insufficient cash", apply: async (c) => c.cash.connect(c.carol).transfer(c.bob.address, await c.cash.balanceOf(c.carol.address)) },
  { id: "F2", label: "Buyer eligibility revoked before settlement", apply: async (c) => c.registry.connect(c.registrar).revoke(c.carol.address) },
  { id: "F3", label: "Buyer frozen on regulator direction", apply: async (c) => c.bond.connect(c.operator).setFrozen(c.carol.address, true, R("DIR")) },
  { id: "F4", label: "Seller has insufficient bonds", apply: async (c) => c.bond.connect(c.alice).transfer(c.bob.address, await c.bond.balanceOf(c.alice.address)) },
  { id: "F5", label: "Buyer withdraws cash approval after agreeing", apply: async (c, spender) => c.cash.connect(c.carol).approve(spender, 0) },
];

function classify(bondMoved, cashMoved) {
  if (bondMoved && cashMoved) return "Settled";
  if (!bondMoved && !cashMoved) return "Failed, no exposure";
  if (bondMoved) return "Seller exposed (delivered, unpaid)";
  return "Buyer exposed (paid, not delivered)";
}

async function tryTx(p) {
  try { await (await p).wait(); return true; } catch { return false; }
}

describe("Failure tests: separate delivery and payment vs atomic DvP", function () {
  for (const f of CONDITIONS) {
    it(`B-${f.id} [EU-S1, EU-S5, UK-S3] ${f.label}`, async function () {
      // --- separate settlement (baseline) ---
      const c1 = await loadFixture(deployFixture);
      const sepAddr = await c1.sep.getAddress();
      await c1.bond.connect(c1.alice).approve(sepAddr, UNITS);
      await c1.cash.connect(c1.carol).approve(sepAddr, CASH);
      await c1.sep.connect(c1.alice).enterTrade(c1.carol.address, UNITS, CASH);
      await f.apply(c1, sepAddr);
      const s0 = await snapshot(c1.bond, c1.cash, c1.alice, c1.carol);
      const delivered = await tryTx(c1.sep.connect(c1.alice).deliver(1));
      const paid = await tryTx(c1.sep.connect(c1.carol).pay(1));
      const s1 = await snapshot(c1.bond, c1.cash, c1.alice, c1.carol);
      const sepOutcome = classify(s1.bb > s0.bb, s1.sc > s0.sc);

      // --- atomic DvP ---
      const c2 = await loadFixture(deployFixture);
      const dvpAddr = await c2.dvp.getAddress();
      const id = await dvpTrade(c2, c2.alice, c2.carol);
      await f.apply(c2, dvpAddr);
      const d0 = await snapshot(c2.bond, c2.cash, c2.alice, c2.carol);
      await (await c2.dvp.connect(c2.alice).settle(id)).wait();
      const d1 = await snapshot(c2.bond, c2.cash, c2.alice, c2.carol);
      const dvpOutcome = classify(d1.bb > d0.bb, d1.sc > d0.sc);
      const failedEvt = (await c2.dvp.queryFilter(c2.dvp.filters.SettlementFailed(id))).map((e) => e.args.reason);

      record.baseline({ id: f.id, condition: f.label, separate: { delivered, paid, outcome: sepOutcome },
        dvp: { outcome: dvpOutcome, recordedReason: failedEvt[0] || null }, exposureEUR: sepOutcome.includes("exposed") ? Number(CASH / 100n) : 0 });

      expect(dvpOutcome).to.equal("Failed, no exposure");
      expect(d1).to.deep.equal(d0);
    });
  }
});
