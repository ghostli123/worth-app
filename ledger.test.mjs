// Run with: node --test
// Checks that buy.py understands what the app saves, so it needs the worth repo
// next to this one (or its path in WORTH_DIR).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  areLost, balances, dollars, formatTyped, issueBody, leftByCategory, leftByWeek, money,
  parseLedger, parseQuotas, pressKey, quotasIn, quotasKey, quotasText, settle, stillPending, total,
  weekOf, withPending,
} from "./ledger.js";

const WORTH_DIR = process.env.WORTH_DIR ?? new URL("../worth", import.meta.url).pathname;

test("buy.py records what the app saves", () => {
  const history = parseQuotas(readFileSync(`${WORTH_DIR}/config.json`, "utf8"));
  const quotas = quotasIn("9999-12-31", history);
  const categories = [...quotas.keys()];
  const newQuotas = new Map([...quotas].map(([category], i) => [category, i * 123456]));
  const purchases = [35000, 1999, 50, 123456789].map((price, i) => (
    { category: categories[i % categories.length], price, date: `2026-12-0${i + 1}` }));
  const events = purchases.map((purchase, i) => (
    { issue: { number: i + 1, created_at: "2027-01-01T03:00:00Z", body: issueBody(purchase, `key-${i}`) } }));
  events.push({ issue: { number: 2 }, comment: { body: "delete" } });
  // GitHub may record a purchase before it saves the new category it is in.
  const early = { category: 'Books, "old" & new', price: 700, date: "2026-12-06" };
  events.push({ issue: { number: 6, body: issueBody(early, "key-6") } });
  // GitHub's job for this one failed, so the app asks again.
  const failed = { category: categories[0], price: 1250, date: "2026-12-07" };
  events.push({ issue: { number: 7, body: issueBody(failed, "key-7") }, comment: { body: "save" } });
  // The app sends two weeks at once if the first couldn't be sent before the next one started.
  const edited = new Map([["9999-12-20", quotas], ["9999-12-27", newQuotas]]);
  events.push({ issue: { number: 5, body: `### Settings\n\n${quotasText(edited)}` } });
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
  expected.push({ id: "6", ...early }, { id: "7", ...failed });
  assert.deepEqual(parseLedger(ledger), expected);
  assert.deepEqual(parseQuotas(config), new Map([...history, ...edited]));
});

test("reads and writes prices", () => {
  assert.equal(money("$1,350"), 135000);
  assert.equal(money("19.99"), 1999);
  assert.equal(money(".5"), 50);
  for (const text of ["", "a lot", "-5", "1.2.3", "1e5"]) assert.equal(money(text), null, text);
  assert.equal(dollars(135000), "$1,350");
  assert.equal(dollars(-1950), "-$19.50");
});

test("the number pad only makes prices", () => {
  const type = (keys) => keys.split(" ").reduce(pressKey, "");
  assert.equal(type("4 5"), "45");
  assert.equal(type("1 9 . 9 9 9 ."), "19.99");
  assert.equal(type("0 0 5"), "5");
  assert.equal(type("0 . 5"), "0.5");
  assert.equal(type("1 2 back back back"), "");
  assert.equal(type("1 2 3 4 5 6 7"), "123456");
  assert.equal(money(type("7 .")), 700);
  assert.equal(money(type(". 5")), 50);
  assert.deepEqual(["", "1350", "7.", ".5", "0.50"].map(formatTyped),
    ["$0", "$1,350", "$7.", "$0.5", "$0.50"]);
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

test("carries over what is left, using the quotas each week had", () => {
  const history = parseQuotas(JSON.stringify({ weekly_quotas: {
    "2026-12-28": { Food: 300, Events: 50 }, "2026-12-14": { Food: 100, Events: 40 },
  } }));
  assert.equal(quotasIn("2026-12-07", history).size, 0);
  assert.equal(quotasIn("2026-12-21", history).get("Food"), 10000);
  assert.equal(quotasIn("2027-01-04", history).get("Food"), 30000);
  const rows = [["2026-12-01", "Food", 99900], ["2026-12-20", "Food", 2500],
    ["2026-12-21", "Food", 12000], ["2027-01-10", "Events", 6000], ["2027-01-11", "Food", 5]]
    .map(([date, category, price]) => ({ date, category, price }));
  const weeks = leftByWeek(rows, history, "2027-01-04");
  assert.deepEqual([...weeks].map(([week, left]) => [week, ...left.values()]), [
    ["2026-12-14", 7500, 4000], ["2026-12-21", -2000, 4000],
    ["2026-12-28", 30000, 5000], ["2027-01-04", 30000, -1000]]);
  assert.deepEqual(Object.fromEntries(balances(weeks, ["Food", "Events", "New"], "2027-01-04")), {
    Food: { left: 30000, leftover: 35500 },
    Events: { left: 0, leftover: 12000 },
    New: { left: 0, leftover: 0 },
  });
});

test("going over uses the leftover first, then later weeks", () => {
  assert.deepEqual(settle({ left: 5, leftover: 7 }), { left: 5, leftover: 7 });
  assert.deepEqual(settle({ left: -3, leftover: 7 }), { left: 0, leftover: 4 });
  assert.deepEqual(settle({ left: -7, leftover: 7 }), { left: 0, leftover: 0 });
  assert.deepEqual(settle({ left: -9, leftover: 7 }), { left: -2, leftover: 0 });
  assert.deepEqual(settle({ left: 5, leftover: -2 }), { left: 3, leftover: 0 });
  assert.deepEqual(settle({ left: 5, leftover: -9 }), { left: -4, leftover: 0 });
});

test("notices quotas that GitHub never saved", () => {
  const [old, first, second, other] = [100, 200, 300, 400].map((cents) => new Map([["Food", cents]]));
  const replaced = [quotasKey(old), quotasKey(first)];
  const sent = new Map([["2026-12-28", second]]);
  const lost = (...weeks) => areLost(sent, replaced, new Map([["2026-12-21", old], ...weeks]));
  assert.equal(lost(), true);
  assert.equal(lost(["2026-12-28", first]), true);
  assert.equal(lost(["2026-12-28", second]), false);
  // Changed on GitHub since.
  assert.equal(lost(["2026-12-28", other]), false);
  assert.equal(areLost(sent, [], new Map([["2026-12-21", old]])), false);
  // Two weeks were sent, and one of them was already there.
  const both = new Map([["2026-12-21", first], ["2026-12-28", second]]);
  assert.equal(areLost(both, replaced, new Map([["2026-12-21", old], ["2026-12-28", second]])), true);
  assert.equal(areLost(both, replaced, both), false);
});

test("shows changes until the ledger has them", () => {
  const row = { id: "7" };
  const added = [{ row, sentAt: 1000 }];
  const deleted = [{ row, deleted: true, sentAt: 1000 }];
  const unsent = [{ row, todo: "add" }];
  assert.deepEqual(stillPending(unsent, [], 1e12), unsent);
  assert.deepEqual(stillPending(added, [], 2000), added);
  assert.deepEqual(stillPending(added, [row], 2000), []);
  // The ledger may not have the purchase yet when it is deleted.
  assert.deepEqual(stillPending(deleted, [], 2000), deleted);
  // A ledger loaded before that still has it, however long ago that was.
  assert.deepEqual(stillPending(deleted, [row], 500), deleted);
  // A purchase stays until the ledger has it, and a deleted one until it doesn't, however long
  // that takes.
  assert.deepEqual(stillPending([...added, ...deleted], [], 1e12), added);
  assert.deepEqual(stillPending(deleted, [row], 1e12), deleted);
  assert.deepEqual(withPending([], added), [row]);
  assert.deepEqual(withPending([row], deleted), []);
});
