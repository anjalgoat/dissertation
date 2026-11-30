// Cross-ledger DvP experiment: bond ledger (chain A) and cash ledger (chain B) run as two
// separate Hardhat nodes, linked only by hash time-locked contracts (HTLC). Compares outcomes
// with single-ledger atomic DvP. Run: see README ("Cross-ledger experiment").
const { ethers } = require("ethers");
const fs = require("fs");
const path = require("path");

const A = new ethers.JsonRpcProvider("http://127.0.0.1:8545");
const B = new ethers.JsonRpcProvider("http://127.0.0.1:8546");
const PRICE = 10_000_000n, UNITS = 10n, CASH = UNITS * PRICE;
const PRO = ethers.encodeBytes32String("PROFESSIONAL");
const ESCROW = ethers.encodeBytes32String("ESCROW");
const art = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, "..", "artifacts", "contracts", `${n}.sol`, `${n}.json`)));

async function deploy(signer, name, args) {
  const a = art(name);
  const c = await new ethers.ContractFactory(a.abi, a.bytecode, signer).deploy(...args);
  await c.waitForDeployment();
  return c;
}
const now = async (p) => (await p.getBlock("latest")).timestamp;
async function advance(p, secs) { await p.send("evm_increaseTime", [secs]); await p.send("evm_mine", []); }

async function setup() {
  const s = async (p, i) => p.getSigner(i);
  const [adminA, regA, issA, opA, aliceA, bobA] = await Promise.all([0, 1, 2, 3, 4, 5].map((i) => s(A, i)));
  const [adminB, , , , aliceB, bobB] = await Promise.all([0, 1, 2, 3, 4, 5].map((i) => s(B, i)));
  const tA = await now(A);
  const registry = await deploy(adminA, "EligibilityRegistry", [await adminA.getAddress(), await regA.getAddress()]);
  const bond = await deploy(adminA, "BondToken", ["Fictional Industries 4.25% 2031", "FI31", await registry.getAddress(),
    100000, 50000000, 425, tA + 5 * 365 * 86400, await adminA.getAddress(), await issA.getAddress(), await opA.getAddress()]);
  const htlcA = await deploy(adminA, "HTLC", []);
  for (const a of [await aliceA.getAddress(), await bobA.getAddress()]) await (await registry.connect(regA).setEligibility(a, tA + 365 * 86400, PRO)).wait();
  // Design finding: the escrow contract must itself be on the eligibility registry.
  await (await registry.connect(regA).setEligibility(await htlcA.getAddress(), tA + 365 * 86400, ESCROW)).wait();
  await (await bond.connect(issA).issue(await aliceA.getAddress(), 300)).wait();
  const cash = await deploy(adminB, "MockCash", [await adminB.getAddress(), await adminB.getAddress()]);
  const htlcB = await deploy(adminB, "HTLC", []);
  await (await cash.mint(await bobB.getAddress(), 100n * PRICE)).wait();
  return { registry, regA, bond, htlcA, cash, htlcB, aliceA, bobA, aliceB, bobB };
}

function lockId(rc, c) {
  for (const l of rc.logs) { try { const e = c.interface.parseLog(l); if (e && e.name === "Locked") return e.args.id; } catch {} }
  throw new Error("no Locked event");
}

async function balances(x) {
  return {
    sellerBond: await x.bond.balanceOf(await x.aliceA.getAddress()), buyerBond: await x.bond.balanceOf(await x.bobA.getAddress()),
    sellerCash: await x.cash.balanceOf(await x.aliceB.getAddress()), buyerCash: await x.cash.balanceOf(await x.bobB.getAddress()),
  };
}

async function run(name, plan) {
  const x = await setup();
  let tx = 0, gas = 0n;
  const send = async (p) => { const r = await (await p).wait(); tx++; gas += r.gasUsed; return r; };
  const tryClaim = async (p) => { try { await send(p); return "ok"; } catch (e) { tx++; return (e.reason || e.shortMessage || "reverted"); } };
  const secret = ethers.id(`secret-${name}`);
  const h = ethers.sha256(secret);
  const b0 = await balances(x);
  const T1 = BigInt((await now(A)) + (plan.t1 ?? 7200));
  const T2 = BigInt((await now(B)) + (plan.t2 ?? 3600));
  await send(x.bond.connect(x.aliceA).approve(await x.htlcA.getAddress(), UNITS));
  const idA = lockId(await send(x.htlcA.connect(x.aliceA).lock(await x.bond.getAddress(), await x.bobA.getAddress(), UNITS, h, T1)), x.htlcA);
  await send(x.cash.connect(x.bobB).approve(await x.htlcB.getAddress(), CASH));
  const idB = lockId(await send(x.htlcB.connect(x.bobB).lock(await x.cash.getAddress(), await x.aliceB.getAddress(), CASH, h, T2)), x.htlcB);
  const ctx = { x, idA, idB, secret, send, tryClaim, note: "" };
  await plan.steps(ctx);
  const b1 = await balances(x);
  const buyerPaid = b0.buyerCash - b1.buyerCash, buyerGot = b1.buyerBond - b0.buyerBond;
  const sellerGot = b1.sellerCash - b0.sellerCash, sellerGave = b0.sellerBond - b1.sellerBond;
  let outcome;
  if (buyerPaid > 0n && buyerGot === 0n) outcome = "Buyer exposed: paid, no bonds";
  else if (sellerGave > 0n && sellerGot === 0n) outcome = "Seller exposed: delivered, unpaid";
  else if (buyerGot > 0n && sellerGot > 0n) outcome = "Settled: both legs delivered";
  else outcome = "Unwound: both legs refunded";
  return { scenario: name, label: plan.label, transactions: tx, gas: Number(gas), outcome,
    buyerLossEUR: buyerPaid > 0n && buyerGot === 0n ? Number(buyerPaid) / 100 : 0,
    lockSeconds: { bond: plan.t1 ?? 7200, cash: plan.t2 ?? 3600 },
    note: ctx.note };
}

(async () => {
  const rows = [];
  rows.push(await run("X1", { label: "Happy path", steps: async (c) => {
    await c.send(c.x.htlcB.connect(c.x.aliceB).claim(c.idB, c.secret));
    await c.send(c.x.htlcA.connect(c.x.bobA).claim(c.idA, c.secret));
  }}));
  rows.push(await run("X2", { label: "Buyer claims after bond timelock (latency or outage)", steps: async (c) => {
    await c.send(c.x.htlcB.connect(c.x.aliceB).claim(c.idB, c.secret));
    await advance(A, 7201);
    c.note = await c.tryClaim(c.x.htlcA.connect(c.x.bobA).claim(c.idA, c.secret));
    await c.send(c.x.htlcA.connect(c.x.aliceA).refund(c.idA));
  }}));
  rows.push(await run("X3", { label: "Buyer's eligibility revoked after seller claims cash", steps: async (c) => {
    await c.send(c.x.htlcB.connect(c.x.aliceB).claim(c.idB, c.secret));
    await c.send(c.x.registry.connect(c.x.regA).revoke(await c.x.bobA.getAddress()));
    c.note = await c.tryClaim(c.x.htlcA.connect(c.x.bobA).claim(c.idA, c.secret));
    await advance(A, 7201);
    await c.send(c.x.htlcA.connect(c.x.aliceA).refund(c.idA));
  }}));
  rows.push(await run("X4", { label: "Seller never reveals the secret", steps: async (c) => {
    await advance(B, 3601);
    await c.send(c.x.htlcB.connect(c.x.bobB).refund(c.idB));
    await advance(A, 7201);
    await c.send(c.x.htlcA.connect(c.x.aliceA).refund(c.idA));
  }}));
  rows.push(await run("X5", { label: "Timelocks mis-ordered (cash lock outlasts bond lock)", t1: 3600, t2: 7200, steps: async (c) => {
    await advance(A, 3601); await advance(B, 3601);
    await c.send(c.x.htlcB.connect(c.x.aliceB).claim(c.idB, c.secret)); // seller waits until bond lock expired
    c.note = await c.tryClaim(c.x.htlcA.connect(c.x.bobA).claim(c.idA, c.secret));
    await c.send(c.x.htlcA.connect(c.x.aliceA).refund(c.idA));
  }}));
  // Single-ledger atomic DvP on chain A for comparison (same trade size).
  {
    const [adminA, regA, issA, opA, aliceA, bobA] = await Promise.all([0, 1, 2, 3, 4, 5].map((i) => A.getSigner(i)));
    const tA = await now(A);
    const registry = await deploy(adminA, "EligibilityRegistry", [await adminA.getAddress(), await regA.getAddress()]);
    const bond = await deploy(adminA, "BondToken", ["FI31", "FI31", await registry.getAddress(), 100000, 50000000, 425, tA + 5 * 365 * 86400,
      await adminA.getAddress(), await issA.getAddress(), await opA.getAddress()]);
    const cash = await deploy(adminA, "MockCash", [await adminA.getAddress(), await adminA.getAddress()]);
    const dvp = await deploy(adminA, "DvPSettlement", [await bond.getAddress(), await cash.getAddress()]);
    for (const a of [aliceA, bobA]) await (await registry.connect(regA).setEligibility(await a.getAddress(), tA + 365 * 86400, PRO)).wait();
    await (await bond.connect(issA).issue(await aliceA.getAddress(), 300)).wait();
    await (await cash.mint(await bobA.getAddress(), 100n * PRICE)).wait();
    let tx = 0, gas = 0n;
    const send = async (p) => { const r = await (await p).wait(); tx++; gas += r.gasUsed; return r; };
    await send(bond.connect(aliceA).approve(await dvp.getAddress(), UNITS));
    await send(cash.connect(bobA).approve(await dvp.getAddress(), CASH));
    await send(dvp.connect(aliceA).enterTrade(await bobA.getAddress(), UNITS, CASH));
    await send(dvp.connect(bobA).confirmTrade(1));
    await send(dvp.connect(bobA).settle(1));
    rows.push({ scenario: "X0", label: "Single-ledger atomic DvP (baseline)", transactions: tx, gas: Number(gas),
      outcome: (await bond.balanceOf(await bobA.getAddress())) === UNITS ? "Settled: both legs delivered" : "Failed",
      buyerLossEUR: 0, lockSeconds: { bond: 0, cash: 0 }, note: "" });
  }
  const out = { chains: { bondLedger: Number((await A.getNetwork()).chainId), cashLedger: Number((await B.getNetwork()).chainId) },
    trade: { units: 10, cashEUR: Number(CASH) / 100 }, timelocks: { bondSeconds: 7200, cashSeconds: 3600 }, rows };
  fs.writeFileSync(path.join(__dirname, "..", "results", "cross_ledger.json"), JSON.stringify(out, null, 2));
  console.table(rows.map((r) => ({ id: r.scenario, outcome: r.outcome, tx: r.transactions, gas: r.gas, buyerLossEUR: r.buyerLossEUR, note: r.note })));
  console.log("chains", out.chains);
})().catch((e) => { console.error(e); process.exit(1); });
