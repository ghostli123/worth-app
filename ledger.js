// Reads and writes the files in the worth repo. Amounts are in cents.

const PENDING_MS = 10 * 60 * 1000;

/** Returns cents, or null if the text isn't a price. */
export function money(text) {
  const clean = text.replace(/[$,\s]/g, "");
  return /^(\d+\.?\d{0,2}|\.\d{1,2})$/.test(clean) ? Math.round(Number(clean) * 100) : null;
}

export function dollars(cents) {
  const text = (Math.abs(cents) / 100).toLocaleString("en-US", { minimumFractionDigits: 2 });
  return `${cents < 0 ? "-" : ""}$${text.replace(/\.00$/, "")}`;
}

export function parseConfig(text) {
  const config = JSON.parse(text);
  return { freeMoney: Math.round(config.free_money_per_year * 100), categories: config.categories };
}

function parseCsv(text) {
  const records = [[]];
  for (const [, quoted, plain, end] of text.matchAll(/(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r?\n|$)/g)) {
    records.at(-1).push(quoted === undefined ? plain : quoted.replaceAll('""', '"'));
    if (end !== ",") records.push([]);
  }
  return records.filter((record) => record.length > 1);
}

export function parseLedger(text) {
  const [columns, ...records] = parseCsv(text);
  return records.map((record) => {
    const row = Object.fromEntries(columns.map((column, i) => [column, record[i]]));
    return { ...row, price: money(row.price) };
  });
}

/** Writes the purchase the way the issue form in the worth repo does. */
export function issueBody({ category, price, date }) {
  return `### Category\n\n${category}\n\n### Price\n\n${price / 100}\n\n### Date\n\n${date}`;
}

export function total(rows) {
  return rows.reduce((sum, row) => sum + row.price, 0);
}

/** Returns what was spent in each category, including ones no longer in the settings. */
export function spentByCategory(rows, categories) {
  const spent = new Map(categories.map((category) => [category, 0]));
  for (const { category, price } of rows) spent.set(category, (spent.get(category) ?? 0) + price);
  return spent;
}

/**
 * The ledger takes about half a minute to catch up with the app. Returns the
 * changes to keep showing until then, dropping any that never arrive.
 */
export function stillPending(pending, ledger, now) {
  return pending.filter(({ row, deleted, savedAt }) => now - savedAt < PENDING_MS &&
    (deleted || !ledger.some((saved) => saved.id === row.id)));
}

export function withPending(ledger, pending) {
  const ids = pending.map(({ row }) => row.id);
  return [
    ...ledger.filter((row) => !ids.includes(row.id)),
    ...pending.filter(({ deleted }) => !deleted).map(({ row }) => row),
  ];
}
