// Reads and writes the files in the worth repo. Amounts are in cents.

const PENDING_MS = 10 * 60 * 1000;

/** Whether the repo may not have caught up yet with something the app saved. */
export function isRecent(savedAt, now) {
  return now - savedAt < PENDING_MS;
}

/** Returns cents, or null if the text isn't a price. */
export function money(text) {
  const clean = text.replace(/[$,\s]/g, "");
  return /^(\d+\.?\d{0,2}|\.\d{1,2})$/.test(clean) ? Math.round(Number(clean) * 100) : null;
}

export function dollars(cents) {
  const text = (Math.abs(cents) / 100).toLocaleString("en-US", { minimumFractionDigits: 2 });
  return `${cents < 0 ? "-" : ""}$${text.replace(/\.00$/, "")}`;
}

/** Returns each category's quota for a week, from the text of config.json. */
export function parseQuotas(text) {
  return new Map(Object.entries(JSON.parse(text).quotas_per_week)
    .map(([category, amount]) => [category, Math.round(amount * 100)]));
}

export function quotasText(quotas) {
  const amounts = [...quotas].map(([category, cents]) => [category, cents / 100]);
  return JSON.stringify({ quotas_per_week: Object.fromEntries(amounts) });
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

/** Returns the Monday of the week a date is in. Dates look like 2026-12-24. */
export function weekOf(date) {
  const day = new Date(date);
  day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7);
  return day.toISOString().slice(0, 10);
}

export function total(amounts) {
  return [...amounts].reduce((sum, amount) => sum + amount, 0);
}

/** Returns what is left in each category, including ones that no longer have a quota. */
export function leftByCategory(rows, quotas) {
  const left = new Map(quotas);
  for (const { category, price } of rows) left.set(category, (left.get(category) ?? 0) - price);
  return left;
}

/**
 * The ledger takes about half a minute to catch up with the app. Returns the
 * changes to keep showing until then, dropping any that never arrive.
 */
export function stillPending(pending, ledger, now) {
  return pending.filter(({ row, deleted, savedAt }) => isRecent(savedAt, now) &&
    (deleted || !ledger.some((saved) => saved.id === row.id)));
}

export function withPending(ledger, pending) {
  const ids = pending.map(({ row }) => row.id);
  return [
    ...ledger.filter((row) => !ids.includes(row.id)),
    ...pending.filter(({ deleted }) => !deleted).map(({ row }) => row),
  ];
}
