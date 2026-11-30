// Builds results/traceability.md: requirement -> prototype function -> tests that exercise it.
const fs = require("fs");
const path = require("path");
const dir = path.join(__dirname, "..", "test");
const tests = [];
for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".test.js"))) {
  const src = fs.readFileSync(path.join(dir, f), "utf8");
  for (const m of src.matchAll(/it\([`"]([A-Z]-?[A-Z]?\$?\{?[\w.]*\}?|\w+) \[([^\]]+)\]/g)) {
    const id = m[1].startsWith("B-") ? "B-F1..F5" : m[1];
    tests.push({ id, reqs: m[2].split(",").map((s) => s.trim()) });
  }
}
// Chapter 4, Appendix A: the 27 requirements mapped to prototype functions, and what the tests cannot show.
const REQS = [
  ["EU-O1","P-OWN","Ledger is the record; whether the NCA grants the exemption is outside the system"],
  ["EU-O6","P-OWN",""],["EU-O8","P-OWN",""],["UK-O1","P-OWN",""],["UK-O2","P-OWN",""],
  ["UK-O6","P-OWN",""],
  ["US-O3","P-OWN","Link to off-chain holder identity (master securityholder file) not built"],
  ["EU-S1","P-DVP","Fails procedure beyond retry/cancel not built"],["EU-S4","P-DVP","Disclosure and non-designation risk are procedure"],
  ["EU-S5","P-DVP",""],["UK-S1","P-DVP","Disclosure of the moments is procedure"],["UK-S2","P-DVP",""],["UK-S3","P-DVP",""],
  ["EU-T1","P-ELIG","NCA permission and the assessment itself are off-chain"],["EU-T4","P-ELIG","Good repute and competence assessed off-chain"],
  ["EU-T5","P-ELIG","Publication and fairness of criteria are procedure"],["UK-T1","P-ELIG","Criteria set off-chain"],
  ["US-T1","P-ELIG","OFAC screening off-chain"],
  ["EU-O3","P-ROLE","Written rulebook is procedure"],["UK-O3","P-ROLE","Data feed and cooperation with registrar not built"],
  ["UK-O7","P-ROLE","Use only under procedure (regulator or court basis)"],
  ["UK-T2","P-FRZ","The regulator's direction itself is external"],["US-T2","P-FRZ","Override mint/burn not built (redemption out of scope)"],
  ["EU-S2","P-CASH","Mock token only; choice of settlement asset is external"],["UK-S4","P-CASH","Mock token only; Bank account access is external"],
  ["UK-O5","P-LOG","Five-year retention is procedure"],
  ["EU-T2","P-CAP","Aggregate EUR 6bn cap is operator-level monitoring"],
];
let md = "| Req | Function | Tests | Not shown by tests |\n|---|---|---|---|\n";
let covered = 0;
for (const [r, fn, gap] of REQS) {
  const ts = [...new Set(tests.filter((t) => t.reqs.includes(r)).map((t) => t.id))];
  if (ts.length) covered++;
  md += `| ${r} | ${fn} | ${ts.join(", ") || "NONE"} | ${gap || "-"} |\n`;
}
md = `Requirements mapped: ${REQS.length}; exercised by at least one test: ${covered}\n\n` + md;
fs.mkdirSync(path.join(__dirname, "..", "results"), { recursive: true });
fs.writeFileSync(path.join(__dirname, "..", "results", "traceability.md"), md);
console.log(md);
