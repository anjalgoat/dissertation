const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

const PRO = ethers.encodeBytes32String("PROFESSIONAL");
const ONE_YEAR = 365 * 24 * 3600;

// Fictional bond: "Fictional Industries 4.25% 2031", EUR 100,000 denomination, EUR 50m issue (500 units).
async function deployFixture() {
  const [admin, registrar, issuer, operator, alice, bob, carol, dave, outsider] = await ethers.getSigners();
  const now = await time.latest();

  const Registry = await ethers.getContractFactory("EligibilityRegistry");
  const registry = await Registry.deploy(admin.address, registrar.address);

  const Bond = await ethers.getContractFactory("BondToken");
  const bond = await Bond.deploy(
    "Fictional Industries 4.25% 2031", "FI31", await registry.getAddress(),
    100_000, 50_000_000, 425, now + 5 * ONE_YEAR,
    admin.address, issuer.address, operator.address
  );

  const Cash = await ethers.getContractFactory("MockCash");
  const cash = await Cash.deploy(admin.address, admin.address);

  const DvP = await ethers.getContractFactory("DvPSettlement");
  const dvp = await DvP.deploy(await bond.getAddress(), await cash.getAddress());

  const Sep = await ethers.getContractFactory("SeparateSettlement");
  const sep = await Sep.deploy(await bond.getAddress(), await cash.getAddress());

  // Eligible professional holders: alice, bob, carol. dave and outsider are NOT eligible.
  for (const s of [alice, bob, carol]) {
    await registry.connect(registrar).setEligibility(s.address, now + ONE_YEAR, PRO);
  }
  await bond.connect(issuer).issue(alice.address, 300);
  await bond.connect(issuer).issue(bob.address, 200);
  await bond.connect(issuer).closeIssuance();

  // Cash: 1 bond = EUR 100,000 = 10,000,000 cents
  for (const s of [alice, bob, carol, dave]) await cash.mint(s.address, 50_000_000_00n);

  return { admin, registrar, issuer, operator, alice, bob, carol, dave, outsider, registry, bond, cash, dvp, sep, now };
}

module.exports = { deployFixture, PRO, ONE_YEAR };
