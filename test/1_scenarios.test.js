const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, time } = require("@nomicfoundation/hardhat-network-helpers");
const { deployFixture, PRO, ONE_YEAR } = require("./fixture");
const { record } = require("./results");

const R = (s) => ethers.encodeBytes32String(s);

async function balances(bond, signers) {
  return Promise.all(signers.map((s) => bond.balanceOf(s.address)));
}

describe("Scenario tests: transfer controls (P-ELIG, P-FRZ, P-ROLE)", function () {
  it("S01 [EU-T1, EU-T4, UK-T1, US-T1] authorised transfer between eligible holders succeeds", async function () {
    const { bond, alice, carol } = await loadFixture(deployFixture);
    const tx = await bond.connect(alice).transfer(carol.address, 10);
    const rc = await tx.wait();
    record.gas("Bond transfer (eligibility checked)", rc.gasUsed);
    expect(await bond.balanceOf(carol.address)).to.equal(10);
    expect(await bond.balanceOf(alice.address)).to.equal(290);
  });

  it("S02 [EU-T1, UK-T1, US-T1] transfer to an ineligible recipient is rejected and changes no balance", async function () {
    const { bond, alice, bob, dave } = await loadFixture(deployFixture);
    const before = await balances(bond, [alice, bob, dave]);
    await expect(bond.connect(alice).transfer(dave.address, 10)).to.be.revertedWith("Bond: recipient not eligible");
    expect(await balances(bond, [alice, bob, dave])).to.deep.equal(before);
  });

  it("S03 [EU-T4, UK-T1] sender whose eligibility was revoked cannot transfer", async function () {
    const { bond, registry, registrar, alice, bob } = await loadFixture(deployFixture);
    await registry.connect(registrar).revoke(alice.address);
    await expect(bond.connect(alice).transfer(bob.address, 1)).to.be.revertedWith("Bond: sender not eligible");
  });

  it("S04 [EU-T4, US-T1] eligibility lapses at its expiry date without any further action", async function () {
    const { bond, alice, carol } = await loadFixture(deployFixture);
    await time.increase(ONE_YEAR + 1);
    await expect(bond.connect(alice).transfer(carol.address, 1)).to.be.revertedWith("Bond: sender not eligible");
  });

  it("S05 [EU-T5, EU-O3, UK-O3] only the registrar can change eligibility; issuer and operator cannot", async function () {
    const { registry, issuer, operator, dave, now } = await loadFixture(deployFixture);
    for (const who of [issuer, operator]) {
      await expect(registry.connect(who).setEligibility(dave.address, now + ONE_YEAR, PRO))
        .to.be.revertedWithCustomError(registry, "AccessControlUnauthorizedAccount");
    }
  });

  it("S06 [UK-T2] account frozen on regulator direction can neither send nor receive", async function () {
    const { bond, operator, alice, bob } = await loadFixture(deployFixture);
    await bond.connect(operator).setFrozen(bob.address, true, R("REG-DIRECTION-01"));
    await expect(bond.connect(alice).transfer(bob.address, 1)).to.be.revertedWith("Bond: recipient frozen");
    await expect(bond.connect(bob).transfer(alice.address, 1)).to.be.revertedWith("Bond: sender frozen");
  });

  it("S07 [UK-T2] operator can prohibit all transfers; ownership record is unchanged while paused", async function () {
    const { bond, operator, alice, bob } = await loadFixture(deployFixture);
    await bond.connect(operator).setTransfersPaused(true, R("REG-DIRECTION-02"));
    await expect(bond.connect(alice).transfer(bob.address, 1)).to.be.revertedWith("Bond: transfers paused");
    expect(await bond.totalSupply()).to.equal(500);
  });

  it("S08 [UK-O7, US-T2, EU-O3] forced transfer (rectification) only by operator, needs a reason, logs an event", async function () {
    const { bond, operator, alice, bob, carol } = await loadFixture(deployFixture);
    await expect(bond.connect(alice).forcedTransfer(bob.address, carol.address, 5, R("X")))
      .to.be.revertedWithCustomError(bond, "AccessControlUnauthorizedAccount");
    await expect(bond.connect(operator).forcedTransfer(bob.address, carol.address, 5, ethers.ZeroHash))
      .to.be.revertedWith("Bond: reason required");
    await expect(bond.connect(operator).forcedTransfer(bob.address, carol.address, 5, R("RECTIFY-ERR-17")))
      .to.emit(bond, "ForcedTransfer").withArgs(bob.address, carol.address, 5, R("RECTIFY-ERR-17"), operator.address);
  });

  it("S09 [UK-O7] forced transfer cannot move bonds to an ineligible account", async function () {
    const { bond, operator, bob, dave } = await loadFixture(deployFixture);
    await expect(bond.connect(operator).forcedTransfer(bob.address, dave.address, 5, R("RECTIFY")))
      .to.be.revertedWith("Bond: recipient not eligible");
  });
});

describe("Scenario tests: ownership record and issuance (P-OWN, P-CAP, P-LOG)", function () {
  it("S10 [EU-O8, UK-O2] transfer above balance is rejected (no overdraft or debit balance)", async function () {
    const { bond, alice, bob } = await loadFixture(deployFixture);
    await expect(bond.connect(alice).transfer(bob.address, 301)).to.be.revertedWithCustomError(bond, "ERC20InsufficientBalance");
  });

  it("S11 [EU-O8, UK-O2, EU-O3] no creation after issuance closed; only issuer may issue", async function () {
    const { bond, issuer, alice } = await loadFixture(deployFixture);
    await expect(bond.connect(issuer).issue(alice.address, 1)).to.be.revertedWith("Bond: issuance closed");
    await expect(bond.connect(alice).issue(alice.address, 1)).to.be.revertedWithCustomError(bond, "AccessControlUnauthorizedAccount");
  });

  it("S12 [EU-T2] issue cap enforced and EUR 1bn pilot limit checked at deployment", async function () {
    const { registry, admin, issuer, operator, alice } = await loadFixture(deployFixture);
    const Bond = await ethers.getContractFactory("BondToken");
    await expect(Bond.deploy("Too big", "TB", await registry.getAddress(), 100_000, 1_000_000_000, 425, 2e9,
      admin.address, issuer.address, operator.address)).to.be.revertedWith("Bond: issue size >= EUR 1bn");
    const small = await Bond.deploy("Small", "SM", await registry.getAddress(), 100_000, 1_000_000, 425, 2e9,
      admin.address, issuer.address, operator.address);
    await small.connect(issuer).issue(alice.address, 10);
    await expect(small.connect(issuer).issue(alice.address, 1)).to.be.revertedWith("Bond: issue cap exceeded");
  });

  it("S13 [EU-O1, EU-O6, UK-O1, UK-O6] reconciliation: sum of holder balances equals total issue", async function () {
    const { bond, alice, bob, carol } = await loadFixture(deployFixture);
    await bond.connect(alice).transfer(carol.address, 40);
    await expect(bond.reconcile([alice.address, bob.address, carol.address]))
      .to.emit(bond, "Reconciled").withArgs(500, 500, true, 3);
    await expect(bond.reconcile([alice.address, alice.address])).to.be.revertedWith("Bond: duplicate holder");
  });

  it("S14 [UK-O5, US-O3, EU-O1, UK-O6] holder register rebuilt from the event log matches on-chain balances", async function () {
    const { bond, alice, bob, carol, operator } = await loadFixture(deployFixture);
    await bond.connect(alice).transfer(carol.address, 25);
    await bond.connect(bob).transfer(alice.address, 7);
    await bond.connect(operator).forcedTransfer(carol.address, bob.address, 3, R("RECTIFY"));
    const logs = await bond.queryFilter(bond.filters.Transfer());
    const reg = {};
    for (const l of logs) {
      const [from, to, v] = l.args;
      if (from !== ethers.ZeroAddress) reg[from] = (reg[from] || 0n) - v;
      reg[to] = (reg[to] || 0n) + v;
    }
    for (const s of [alice, bob, carol]) expect(reg[s.address]).to.equal(await bond.balanceOf(s.address));
    record.note("S14 events replayed", logs.length);
  });

  it("S15 [EU-O8, EU-O3] redemption/burn path is closed (out of scope) and cannot delete securities", async function () {
    const { bond, operator, alice } = await loadFixture(deployFixture);
    await expect(bond.connect(operator).forcedTransfer(alice.address, ethers.ZeroAddress, 1, R("X")))
      .to.be.revertedWithCustomError(bond, "ERC20InvalidReceiver");
  });
});
