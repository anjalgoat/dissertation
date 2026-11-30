const { expect } = require("chai");
const { ethers, network } = require("hardhat");
const { loadFixture, mine, time } = require("@nomicfoundation/hardhat-network-helpers");
const { deployFixture, PRO, ONE_YEAR } = require("./fixture");
const { record } = require("./results");

const PRICE = 10_000_000n; // EUR 100,000.00 per bond, in cents
const gwei = (n) => ethers.parseUnits(String(n), "gwei");

// Small seeded PRNG so every run draws the same sequence.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function dvpTrade(ctx, seller, buyer, units, amount, dvp = ctx.dvp, cash = ctx.cash) {
  await ctx.bond.connect(seller).approve(await dvp.getAddress(), units);
  await cash.connect(buyer).approve(await dvp.getAddress(), amount);
  const id = await dvp.nextTradeId();
  await dvp.connect(seller).enterTrade(buyer.address, units, amount);
  await dvp.connect(buyer).confirmTrade(id);
  return id;
}


// Send a transaction without waiting (manual mining): returns the hash only.
async function rawSend(from, to, data, tip) {
  return network.provider.send("eth_sendTransaction", [{
    from, to, data, gas: "0x7a120",
    maxPriorityFeePerGas: ethers.toQuantity(gwei(tip)), maxFeePerGas: ethers.toQuantity(gwei(300)),
  }]);
}

async function withManualMining(fn) {
  await network.provider.send("evm_setAutomine", [false]);
  try { return await fn(); } finally { await network.provider.send("evm_setAutomine", [true]); }
}

describe("Adversarial tests (threat model, Section 5)", function () {
  it("A01 [EU-S5, UK-S3] Re-entrant cash token cannot settle a trade twice", async function () {
    const ctx = await loadFixture(deployFixture);
    const { bond, alice, carol } = ctx;
    const Evil = await ethers.getContractFactory("ReentrantCash");
    const evil = await Evil.deploy();
    const DvP = await ethers.getContractFactory("DvPSettlement");
    const dvp = await DvP.deploy(await bond.getAddress(), await evil.getAddress());
    await evil.mint(carol.address, 100n * PRICE);
    const id = await dvpTrade(ctx, alice, carol, 10n, 10n * PRICE, dvp, evil);
    await evil.arm(await dvp.getAddress(), id);
    const b0 = await bond.balanceOf(carol.address);
    await expect(dvp.connect(carol).settle(id)).to.emit(dvp, "TradeSettled");
    expect(await bond.balanceOf(carol.address)).to.equal(b0 + 10n);
    expect(await evil.balanceOf(alice.address)).to.equal(10n * PRICE); // paid exactly once
    expect(await evil.reentryAttempts()).to.equal(2n);
    expect(await evil.reentryBlocked()).to.equal(2n);
    record.note("A01 reentrancy", { attempts: 2, blocked: 2, settledOnce: true });
  });

  it("A02 [EU-S5] Outsider cannot call the internal settlement function directly", async function () {
    const { dvp, alice, carol, outsider } = await loadFixture(deployFixture);
    const ctx = await loadFixture(deployFixture);
    const id = await dvpTrade(ctx, alice, carol, 1n, PRICE);
    await expect(dvp.connect(outsider).executeAtomic(id)).to.be.revertedWith("DvP: internal only");
  });

  it("A03 [EU-S1, EU-S5, UK-S3] Seller front-runs settlement by moving bonds away: atomic DvP moves nothing", async function () {
    const ctx = await loadFixture(deployFixture);
    const { dvp, bond, cash, alice, bob, carol } = ctx;
    const id = await dvpTrade(ctx, alice, bob, 300n, 300n * PRICE);
    const cashBefore = await cash.balanceOf(bob.address);
    const bondBefore = await bond.balanceOf(bob.address);
    const [hs, hf] = await withManualMining(async () => {
      const s = await rawSend(bob.address, await dvp.getAddress(), dvp.interface.encodeFunctionData("settle", [id]), 1);
      const f = await rawSend(alice.address, await bond.getAddress(), bond.interface.encodeFunctionData("transfer", [carol.address, 300n]), 50);
      await network.provider.send("evm_mine");
      return [s, f];
    });
    const rs = await ethers.provider.getTransactionReceipt(hs);
    const rf = await ethers.provider.getTransactionReceipt(hf);
    expect(rs.blockNumber).to.equal(rf.blockNumber);
    expect(rf.index).to.be.lessThan(rs.index); // attacker ordered first
    const failed = rs.logs.map((l) => { try { return dvp.interface.parseLog(l); } catch { return null; } })
      .filter((e) => e && e.name === "SettlementFailed");
    expect(failed.length).to.equal(1);
    expect(await cash.balanceOf(bob.address)).to.equal(cashBefore);
    expect(await bond.balanceOf(bob.address)).to.equal(bondBefore);
    record.note("A03 front-run atomic", { attackerFirst: true, buyerLoss: 0 });
  });

  it("A04 [contrast] Same front-run under separate settlement leaves the buyer exposed", async function () {
    const ctx = await loadFixture(deployFixture);
    const { sep, bond, cash, alice, bob, carol } = ctx;
    await bond.connect(alice).approve(await sep.getAddress(), 300n);
    await cash.connect(bob).approve(await sep.getAddress(), 300n * PRICE);
    const id = await sep.nextTradeId();
    await sep.connect(alice).enterTrade(bob.address, 300n, 300n * PRICE);
    const cashBefore = await cash.balanceOf(bob.address);
    const bondBefore = await bond.balanceOf(bob.address);
    const [hp, hf] = await withManualMining(async () => {
      const p = await rawSend(bob.address, await sep.getAddress(), sep.interface.encodeFunctionData("pay", [id]), 1);
      const f = await rawSend(alice.address, await bond.getAddress(), bond.interface.encodeFunctionData("transfer", [carol.address, 300n]), 50);
      await network.provider.send("evm_mine");
      return [p, f];
    });
    const rp = await ethers.provider.getTransactionReceipt(hp);
    const rf = await ethers.provider.getTransactionReceipt(hf);
    expect(rp.status).to.equal(1);
    expect(rf.index).to.be.lessThan(rp.index);
    await expect(sep.connect(alice).deliver(id)).to.be.reverted;
    const loss = cashBefore - (await cash.balanceOf(bob.address));
    expect(loss).to.equal(300n * PRICE);
    expect(await bond.balanceOf(bob.address)).to.equal(bondBefore);
    record.note("A04 front-run separate", { buyerLossCents: loss.toString() });
  });

  it("A05 [EU-T1, UK-T1, US-T1] Negative control: the tests detect a token with its transfer controls removed", async function () {
    const signers = await ethers.getSigners();
    const [admin, registrar, issuer, operator, alice, bob, carol, dave, outsider] = signers;
    const now = await time.latest();
    async function deploy(name) {
      const reg = await (await ethers.getContractFactory("EligibilityRegistry")).deploy(admin.address, registrar.address);
      const tok = await (await ethers.getContractFactory(name)).deploy(
        "FI31", "FI31", await reg.getAddress(), 100_000, 50_000_000, 425, now + 5 * ONE_YEAR,
        admin.address, issuer.address, operator.address);
      for (const s of [alice, bob, carol]) await reg.connect(registrar).setEligibility(s.address, now + ONE_YEAR, PRO);
      await tok.connect(issuer).issue(alice.address, 300);
      await tok.connect(issuer).issue(bob.address, 200);
      return tok;
    }
    async function run(tok, steps) {
      const r = rng(20261123);
      const from = [alice, bob, carol];
      const to = [alice, bob, carol, dave, outsider];
      let violations = 0, accepted = 0;
      for (let i = 0; i < steps; i++) {
        const f = from[Math.floor(r() * from.length)];
        const t = to[Math.floor(r() * to.length)];
        const amt = BigInt(1 + Math.floor(r() * 5));
        const before = (await tok.balanceOf(dave.address)) + (await tok.balanceOf(outsider.address));
        try { await (await tok.connect(f).transfer(t.address, amt)).wait(); accepted++; } catch (e) { /* rejected */ }
        const after = (await tok.balanceOf(dave.address)) + (await tok.balanceOf(outsider.address));
        if (after > before) violations++;
      }
      return { violations, accepted };
    }
    const real = await run(await deploy("BondToken"), 300);
    const mutant = await run(await deploy("BondTokenMutant"), 300);
    expect(real.violations).to.equal(0);
    expect(mutant.violations).to.be.greaterThan(0);
    record.note("A05 negative control", { steps: 300, realViolations: real.violations, mutantViolations: mutant.violations, realAccepted: real.accepted, mutantAccepted: mutant.accepted });
  });

  it("A06 [EU-O6, UK-O1] On-demand reconciliation cost grows faster than linearly with holders", async function () {
    const [admin, registrar, issuer, operator] = await ethers.getSigners();
    const now = await time.latest();
    const rows = [];
    for (const n of [10, 25, 50, 100]) {
      const reg = await (await ethers.getContractFactory("EligibilityRegistry")).deploy(admin.address, registrar.address);
      const tok = await (await ethers.getContractFactory("BondToken")).deploy(
        "FI31", "FI31", await reg.getAddress(), 100_000, 50_000_000, 425, now + 5 * ONE_YEAR,
        admin.address, issuer.address, operator.address);
      const holders = [];
      for (let i = 0; i < n; i++) {
        const a = ethers.Wallet.createRandom().address;
        holders.push(a);
        await reg.connect(registrar).setEligibility(a, now + ONE_YEAR, PRO);
        await tok.connect(issuer).issue(a, 1);
      }
      const gas = await tok.reconcile.estimateGas(holders);
      rows.push({ holders: n, gas: Number(gas) });
    }
    expect(rows[3].gas / rows[0].gas).to.be.greaterThan(10); // 10x holders -> >10x gas
    record.note("A06 reconciliation gas", rows);
  });

  it("R01 [UK-S1, UK-S2, EU-S4] Simulated 2-block reorganisation undoes a 'settled' trade; a 3-confirmation rule would not have reported it final", async function () {
    const ctx = await loadFixture(deployFixture);
    const { dvp, bond, cash, alice, carol } = ctx;
    const id = await dvpTrade(ctx, alice, carol, 10n, 10n * PRICE);
    const snap = await network.provider.send("evm_snapshot");
    const before = [await bond.balanceOf(alice.address), await bond.balanceOf(carol.address), await cash.balanceOf(alice.address), await cash.balanceOf(carol.address)];
    const rc = await (await dvp.connect(carol).settle(id)).wait();
    await mine(1);
    const head = await ethers.provider.getBlockNumber();
    const confirmations = head - rc.blockNumber + 1; // = 2
    const reportedFinalK1 = confirmations >= 1;
    const reportedFinalK3 = confirmations >= 3;
    expect((await dvp.trades(id)).status).to.equal(2n); // Settled
    await network.provider.send("evm_revert", [snap]); // discard the 2 blocks: the effect of a reorg
    const after = [await bond.balanceOf(alice.address), await bond.balanceOf(carol.address), await cash.balanceOf(alice.address), await cash.balanceOf(carol.address)];
    expect((await dvp.trades(id)).status).to.equal(1n); // back to Pending
    expect(after).to.deep.equal(before); // both legs undone together: atomicity survives, finality does not
    expect(reportedFinalK1).to.equal(true);
    expect(reportedFinalK3).to.equal(false);
    record.note("R01 reorg", { depth: confirmations, finalAtK1: reportedFinalK1, finalAtK3: reportedFinalK3, legsConsistentAfterReorg: true });
  });
});
