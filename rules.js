// The rules from buy.py in the worth repo, so the verdict is instant. Keep the
// two in step: rules.test.mjs compares them. Amounts are in cents.

const BOUGHT = ["glad", "regret"];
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
  const cents = (amount) => Math.round(amount * 100);
  return {
    freeMoney: cents(config.free_money_per_year),
    noThinkLimit: cents(config.no_think_limit),
    bigPurchase: cents(config.big_purchase),
    funds: new Map(
      Object.entries(config.premium_funds_per_year).map(([name, fund]) => [name, cents(fund)])),
  };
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
    return { ...row, price: money(row.price), regular: row.regular ? money(row.regular) : null };
  });
}

function premium({ price, regular }) {
  return regular === null ? 0 : Math.max(price - regular, 0);
}

function boughtIn(rows, year) {
  return rows.filter((row) => row.date.startsWith(year) &&
    (BOUGHT.includes(row.outcome) || (row.verdict === "BUY" && !row.outcome)));
}

export function fundLeft(rows, config, category, year) {
  return boughtIn(rows, year)
    .filter((row) => row.category === category)
    .reduce((left, row) => left - premium(row), config.funds.get(category));
}

export function freeMoneyLeft(rows, config, year) {
  return boughtIn(rows, year).reduce((left, row) => left - row.price, config.freeMoney);
}

export function decide({ price, regular, worthIt, substitute, category }, left, config) {
  const extra = premium({ price, regular });
  if (!worthIt) {
    return ["SKIP", "It isn't worth this price to you."];
  }
  if (price <= config.noThinkLimit) {
    return ["BUY", `It's within your ${dollars(config.noThinkLimit)} no-think limit. ` +
      "Next time, just buy it without logging it."];
  }
  if (substitute) {
    return ["WAIT", "A cheaper option would make you just as happy, so the saving is real."];
  }
  if (price >= config.bigPurchase) {
    return ["RESEARCH", "This is big enough for comparing prices to be worth your time. " +
      "Set a deadline, then decide."];
  }
  if (extra > left) {
    return ["WAIT", `It's ${dollars(extra)} over the regular price and your ${category} fund has ` +
      `${dollars(Math.max(left, 0))} left. Wait, or raise the fund in config.json.`];
  }
  if (extra) {
    return ["BUY", `It's worth the price to you. The extra ${dollars(extra)} comes out of your ` +
      `${category} fund, which exists for exactly this.`];
  }
  if (regular === null) return ["BUY", "It's worth the price to you."];
  return ["BUY", "It's worth the price to you, and you aren't paying extra."];
}

/** Writes the purchase the way the issue form in the worth repo does. */
export function issueBody({ category, price, regular, worthIt, substitute }) {
  const yesNo = (answer) => (answer ? "Yes" : "No");
  return [
    ["Category", category],
    ["Price", price / 100],
    ["Regular price", regular === null ? "_No response_" : regular / 100],
    ["If you didn't know the regular price, would you pay this?", yesNo(worthIt)],
    ["Would a cheaper option make you just as happy?", yesNo(substitute)],
  ].map(([label, value]) => `### ${label}\n\n${value}`).join("\n\n");
}

/**
 * The ledger takes about half a minute to catch up with what the app saved.
 * Returns the saved rows it doesn't have yet, dropping any that never arrive.
 */
export function stillPending(pending, ledger, now) {
  return pending.filter(({ row, savedAt }) => now - savedAt < PENDING_MS &&
    !ledger.some((saved) => saved.id === row.id && saved.outcome === row.outcome));
}

export function withPending(ledger, pending) {
  const ids = pending.map(({ row }) => row.id);
  return [...ledger.filter((row) => !ids.includes(row.id)), ...pending.map(({ row }) => row)];
}
