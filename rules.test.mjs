// Run with: node --test
// Compares rules.js with buy.py, so it needs the worth repo next to this one
// (or its path in WORTH_DIR).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";

import {
  decide, dollars, freeMoneyLeft, fundLeft, issueBody, money, parseConfig, parseLedger,
  stillPending, withPending,
} from "./rules.js";

const WORTH_DIR = process.env.WORTH_DIR ?? new URL("../worth", import.meta.url).pathname;
const CONFIG_TEXT = JSON.stringify({
  free_money_per_year: 9000,
  no_think_limit: 50,
  big_purchase: 1000,
  premium_funds_per_year: { Food: 200, Events: 300.5 },
});
const CONFIG = parseConfig(CONFIG_TEXT);

function python(script, input) {
  const setup = `
import json, sys, tempfile
from decimal import Decimal
from pathlib import Path
import buy
data = json.load(sys.stdin)
buy.CONFIG = Path(tempfile.mkdtemp()) / "config.json"
buy.CONFIG.write_text(data["config"])
buy.LEDGER = buy.CONFIG.with_name("ledger.csv")
buy.save_ledger([])
config = buy.load_config()
`;
  return JSON.parse(execFileSync("python3", ["-c", setup + script], {
    cwd: WORTH_DIR,
    input: JSON.stringify({ config: CONFIG_TEXT, ...input }),
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
  }));
}

test("gives the same verdicts and reasons as buy.py", () => {
  const cases = [];
  for (const price of [0, 4999, 5000, 5001, 35000, 99999, 100000]) {
    for (const regular of [null, 0, 20000, 34999, 35000, 90000]) {
      for (const left of [-100, 0, 1, 15000, 30050]) {
        for (const worthIt of [true, false]) {
          for (const substitute of [true, false]) {
            cases.push({ price, regular, left, worthIt, substitute, category: "Food" });
          }
        }
      }
    }
  }
  const expected = python(`
cents = lambda c: None if c is None else Decimal(c) / 100
print(json.dumps([buy.decide(cents(c["price"]), cents(c["regular"]), c["worthIt"], c["substitute"],
                             c["category"], cents(c["left"]), config) for c in data["cases"]]))
`, { cases });
  cases.forEach((c, i) => {
    const [verdict, reason] = expected[i];
    assert.deepEqual(decide(c, c.left, CONFIG), [verdict, reason.replaceAll("`", "")], JSON.stringify(c));
  });
});

test("buy.py understands saved purchases, and both agree on what is left", () => {
  const base = { category: "Events", price: 35000, regular: 20000, worthIt: true, substitute: false };
  const purchases = [
    { ...base, item: 'Lakers, "courtside"' },
    { ...base, item: "Dinner", category: "Food", price: 12345, regular: null },
    { ...base, item: "Shoes", price: 30050, regular: 20000, substitute: true },
    { ...base, item: "Concert", price: 40000 },
  ];
  const events = purchases.map((purchase, i) => ({
    issue: {
      number: i + 1, title: purchase.item, created_at: "2026-12-24T20:00:00Z", body: issueBody(purchase),
    },
  }));
  events.push({ issue: { number: 3 }, comment: { body: "regret" } });
  events.push({ issue: { number: 4 }, comment: { body: "skipped" } });
  const result = python(`
for event in data["events"]: buy.handle_event(event)
rows = buy.load_ledger()
print(json.dumps({
    "ledger": buy.LEDGER.read_text(),
    "free": float(buy.free_money_left(rows, config, 2026)),
    "funds": {c: float(buy.fund_left(rows, config, c, 2026)) for c in ("Food", "Events")},
}))
`, { events });
  const rows = parseLedger(result.ledger);
  assert.deepEqual(rows.map((row) => row.item), purchases.map((purchase) => purchase.item));
  assert.deepEqual(rows.map((row) => row.price), purchases.map((purchase) => purchase.price));
  assert.deepEqual(rows.map((row) => row.outcome), ["", "", "regret", "skipped"]);
  assert.equal(freeMoneyLeft(rows, CONFIG, "2026"), Math.round(result.free * 100));
  for (const [category, left] of Object.entries(result.funds)) {
    assert.equal(fundLeft(rows, CONFIG, category, "2026"), Math.round(left * 100));
  }
  assert.equal(freeMoneyLeft(rows, CONFIG, "2027"), 900000);
});

test("reads and writes prices", () => {
  assert.equal(money("$1,350"), 135000);
  assert.equal(money("19.99"), 1999);
  assert.equal(money(".5"), 50);
  for (const text of ["", "a lot", "-5", "1.2.3", "1e5"]) assert.equal(money(text), null, text);
  assert.equal(dollars(135000), "$1,350");
  assert.equal(dollars(-1950), "-$19.50");
});

test("shows a saved purchase until the ledger has it", () => {
  const row = { id: "7", outcome: "" };
  const rated = { id: "7", outcome: "glad" };
  const entry = (r) => [{ row: r, savedAt: 1000 }];
  assert.deepEqual(stillPending(entry(row), [], 2000), entry(row));
  assert.deepEqual(stillPending(entry(row), [row], 2000), []);
  assert.deepEqual(stillPending(entry(rated), [row], 2000), entry(rated));
  assert.deepEqual(stillPending(entry(row), [], 1000 + 10 * 60 * 1000), []);
  assert.deepEqual(withPending([row], entry(rated)), [rated]);
});
