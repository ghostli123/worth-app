// Run with: node --test
// Checks that buy.py understands what the app saves, so it needs the worth repo
// next to this one (or its path in WORTH_DIR).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  dollars, issueBody, leftByCategory, money, parseLedger, parseQuotas, quotasText, stillPending,
  total, weekOf, withPending,
} from "./ledger.js";

const WORTH_DIR = process.env.WORTH_DIR ?? new URL("../worth", import.meta.url).pathname;

test("buy.py records what the app saves", () => {
  const quotas = parseQuotas(readFileSync(`${WORTH_DIR}/config.json`, "utf8"));
  const categories = [...quotas.keys()];
  const newQuotas = new Map([...quotas].map(([category], i) => [category, i * 123456]));
  const purchases = [35000, 1999, 50, 123456789].map((price, i) => (
    { category: categories[i], price, date: `2026-12-0${i + 1}` }));
  const events = purchases.map((purchase, i) => (
    { issue: { number: i + 1, created_at: "2027-01-01T03:00:00Z", body: issueBody(purchase) } }));
  events.push({ issue: { number: 2 }, comment: { body: "delete" } });
  events.push({ issue: { number: 5, body: `### Settings\n\n${quotasText(newQuotas)}` } });
  const [ledger, config] = JSON.parse(execFileSync("python3", ["-c", `
import json, sys, tempfile
from pathlib import Path
import buy
tmp = Path(tempfile.mkdtemp())
(tmp / "config.json").write_text(buy.CONFIG.read_text())
buy.LEDGER, buy.CONFIG = tmp / "ledger.csv", tmp / "config.json"
buy.save_ledger([])
for event in json.load(sys.stdin):
    assert buy.handle_event(event) == ""
print(json.dumps([buy.LEDGER.read_text(), buy.CONFIG.read_text()]))
`], {
    cwd: WORTH_DIR,
    input: JSON.stringify(events),
    encoding: "utf8",
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
  }));
  const expected = purchases.map((purchase, i) => ({ id: String(i + 1), ...purchase }));
  expected.splice(1, 1);
  assert.deepEqual(parseLedger(ledger), expected);
  assert.deepEqual([...parseQuotas(config)], [...newQuotas]);
});

test("reads and writes prices", () => {
  assert.equal(money("$1,350"), 135000);
  assert.equal(money("19.99"), 1999);
  assert.equal(money(".5"), 50);
  for (const text of ["", "a lot", "-5", "1.2.3", "1e5"]) assert.equal(money(text), null, text);
  assert.equal(dollars(135000), "$1,350");
  assert.equal(dollars(-1950), "-$19.50");
});

test("works out what is left, including removed categories", () => {
  const rows = parseLedger('id,date,category,price\n1,2026-01-01,Food,10.50\n2,2026-01-02,"Books, music",5.00\n3,2026-01-03,Food,1.00\n');
  const left = leftByCategory(rows, new Map([["Food", 1000], ["Travel", 2000]]));
  assert.deepEqual([...left], [["Food", -150], ["Travel", 2000], ["Books, music", -500]]);
  assert.equal(total(left.values()), 1350);
  assert.deepEqual(parseLedger("id,date,category,price\n"), []);
});

test("starts weeks on Monday", () => {
  for (const date of ["2026-12-21", "2026-12-24", "2026-12-27"]) {
    assert.equal(weekOf(date), "2026-12-21");
  }
  assert.equal(weekOf("2026-12-20"), "2026-12-14");
  assert.equal(weekOf("2027-01-01"), "2026-12-28");
});

test("shows changes until the ledger has them", () => {
  const row = { id: "7" };
  const added = [{ row, savedAt: 1000 }];
  const deleted = [{ row, deleted: true, savedAt: 1000 }];
  assert.deepEqual(stillPending(added, [], 2000), added);
  assert.deepEqual(stillPending(added, [row], 2000), []);
  // The ledger may not have the purchase yet when it is deleted.
  assert.deepEqual(stillPending(deleted, [], 2000), deleted);
  assert.deepEqual(stillPending([...added, ...deleted], [], 1000 + 10 * 60 * 1000), []);
  assert.deepEqual(withPending([], added), [row]);
  assert.deepEqual(withPending([row], deleted), []);
});
