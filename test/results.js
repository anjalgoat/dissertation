// Collects figures from test runs into results/results.json for the dissertation.
const fs = require("fs");
const path = require("path");

const data = { gas: {}, notes: {}, baseline: [], invariant: null };

const record = {
  gas(label, value) {
    data.gas[label] = Number(value);
  },
  note(label, value) {
    data.notes[label] = value;
  },
  baseline(row) {
    data.baseline.push(row);
  },
  invariant(obj) {
    data.invariant = obj;
  },
};

after(function () {
  const dir = path.join(__dirname, "..", "results");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "results.json"), JSON.stringify(data, null, 2));
});

module.exports = { record };
