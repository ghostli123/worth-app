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

/** Returns the typed price after a key on the number pad. Ignores keys that don't fit. */
export function pressKey(typed, key) {
  if (key === "back") return typed.slice(0, -1);
  const next = typed === "0" && key !== "." ? key : typed + key;
  return /^\d{0,6}(\.\d{0,2})?$/.test(next) ? next : typed;
}

export function formatTyped(typed) {
  const [whole, cents] = typed.split(".");
  return `$${Number(whole).toLocaleString("en-US")}${cents === undefined ? "" : `.${cents}`}`;
}

/**
 * Returns the quotas in config.json: a map from the Monday they start on to
 * each category's amount for a week.
 */
export function parseQuotas(text) {
  return new Map(Object.entries(JSON.parse(text).weekly_quotas).map(([week, quotas]) => [
    week,
    new Map(Object.entries(quotas).map(([name, amount]) => [name, Math.round(amount * 100)])),
  ]));
}

/** Writes quotas the way parseQuotas reads them. */
export function quotasText(history) {
  const weeks = [...history].map(([week, quotas]) => [
    week,
    Object.fromEntries([...quotas].map(([name, cents]) => [name, cents / 100])),
  ]);
  return JSON.stringify({ weekly_quotas: Object.fromEntries(weeks) });
}

/** Returns the quotas that apply in a week. */
export function quotasIn(week, history) {
  const start = [...history.keys()].filter((monday) => monday <= week).sort().at(-1);
  return history.get(start) ?? new Map();
}

/** Writes one week's quotas in a way that can be compared. */
export function quotasKey(quotas) {
  return JSON.stringify([...quotas]);
}

/**
 * Whether GitHub should have quotas that were sent a while ago, but still has ones they
 * replaced, because its job failed or an older one ran last. If it has any others, someone
 * changed them there since, and those count.
 */
export function areLost(sent, replaced, history) {
  const missing = [...sent].filter(([week, quotas]) => (
    !history.has(week) || quotasKey(history.get(week)) !== quotasKey(quotas)));
  return missing.length > 0 && missing.every(([week]) => (
    replaced.includes(quotasKey(quotasIn(week, history)))));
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

/**
 * Writes the purchase the way the issue form in the worth repo does. The key
 * lets the app recognize a purchase it has already sent.
 */
export function issueBody({ category, price, date }, key) {
  return [["Category", category], ["Price", price / 100], ["Date", date], ["Key", key]]
    .map(([label, value]) => `### ${label}\n\n${value}`).join("\n\n");
}

function addDays(date, days) {
  const day = new Date(date);
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
}

/** Returns the Monday of the week a date is in. Dates look like 2026-12-24. */
export function weekOf(date) {
  return addDays(date, -(new Date(date).getUTCDay() + 6) % 7);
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

/** Returns what each week left in each category, from the first quotas through this week. */
export function leftByWeek(rows, history, thisWeek) {
  const bought = Map.groupBy(rows, (row) => weekOf(row.date));
  const weeks = new Map();
  for (let week = [...history.keys()].sort()[0]; week <= thisWeek; week = addDays(week, 7)) {
    weeks.set(week, leftByCategory(bought.get(week) ?? [], quotasIn(week, history)));
  }
  return weeks;
}

/**
 * Going over uses up the leftover from earlier weeks first. If earlier weeks
 * went over, that comes out of this week.
 */
export function settle({ left, leftover }) {
  if (left >= 0 && leftover >= 0) return { left, leftover };
  const both = left + leftover;
  return left < 0 && both > 0 ? { left: 0, leftover: both } : { left: both, leftover: 0 };
}

/** Returns what is left this week and left over from earlier weeks in each category. */
export function balances(weeks, categories, thisWeek) {
  const earlier = [...weeks].filter(([week]) => week < thisWeek).map(([, left]) => left);
  return new Map(categories.map((category) => [category, settle({
    left: weeks.get(thisWeek)?.get(category) ?? 0,
    leftover: total(earlier.map((left) => left.get(category) ?? 0)),
  })]));
}

/**
 * Returns the changes to keep on the phone: ones still to send, and purchases
 * the ledger didn't have yet when it was loaded. It takes about half a minute
 * to catch up. A deleted purchase is kept for a while, and then for as long as
 * the ledger still has it.
 */
export function stillPending(pending, ledger, loadedAt) {
  return pending.filter(({ row, deleted, todo, sentAt }) => {
    const isSaved = ledger.some((saved) => saved.id === row.id);
    return todo || (deleted ? isSaved || isRecent(sentAt, loadedAt) : !isSaved);
  });
}

export function withPending(ledger, pending) {
  const ids = pending.map(({ row }) => row.id);
  return [
    ...ledger.filter((row) => !ids.includes(row.id)),
    ...pending.filter(({ deleted }) => !deleted).map(({ row }) => row),
  ];
}
