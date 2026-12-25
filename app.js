import {
  balances, dollars, isRecent, issueBody, leftByWeek, money, parseLedger, parseQuotas, quotasIn,
  quotasText, settle, stillPending, total, weekOf, withPending,
} from "./ledger.js";

const API = "https://api.github.com/repos/ghostli123/worth";
const TOKEN = "worth.token";
const FILES = "worth.files-3";
const PENDING = "worth.pending";
const PENDING_QUOTAS = "worth.pending-quotas-3";
const ERRORS = {
  401: "GitHub rejected the token. It may have expired, so create a new one.",
  403: "The token needs two permissions: Contents (read) and Issues (read and write).",
  404: "The token can't see the worth repo. Give it access to that repo.",
};

const $ = (id) => document.getElementById(id);
let quotaHistory = new Map();
let ledger = [];
let notice = "";
// Which weeks have been opened or closed by hand.
const toggled = new Map();

async function api(path, body) {
  let response;
  try {
    response = await fetch(API + path, {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${localStorage.getItem(TOKEN)}`,
        Accept: body ? "application/vnd.github+json" : "application/vnd.github.raw+json",
      },
      body: body && JSON.stringify(body),
      cache: "no-store",
    });
  } catch {
    throw new Error("Can't reach GitHub. Check your connection and try again.");
  }
  if (!response.ok) {
    const error = new Error(ERRORS[response.status] ?? `GitHub returned error ${response.status}.`);
    error.badToken = response.status === 401;
    throw error;
  }
  return body ? response.json() : response.text();
}

function getPending() {
  return JSON.parse(localStorage.getItem(PENDING) ?? "[]");
}

function addPending(change) {
  const others = getPending().filter(({ row }) => row.id !== change.row.id);
  localStorage.setItem(PENDING, JSON.stringify([...others, { ...change, savedAt: Date.now() }]));
}

function showError(error) {
  $("message").textContent = error.message;
  if (error.badToken) showSetup();
}

/** Runs one action at a time, then shows the message it returns or what went wrong. */
async function run(action) {
  if (document.body.classList.contains("busy")) return;
  document.body.classList.add("busy");
  $("message").textContent = "";
  try {
    const done = await action() ?? "";
    $("message").textContent = done;
    setTimeout(() => {
      if ($("message").textContent === done) $("message").textContent = "";
    }, 3000);
  } catch (error) {
    showError(error);
  } finally {
    document.body.classList.remove("busy");
  }
}

/** Shows one screen and hides the others. */
function show(id) {
  for (const screen of ["install", "setup", "home", "manage"]) $(screen).hidden = screen !== id;
  scrollTo(0, 0);
}

/**
 * Asks for the token only in the installed app, which has its own storage. In
 * Safari, scripts on other ghostli123.github.io pages could read the token.
 */
function showSetup() {
  const installed = navigator.standalone || matchMedia("(display-mode: standalone)").matches;
  show(installed ? "setup" : "install");
}

async function load() {
  const files = await Promise.all([api("/contents/config.json"), api("/contents/ledger.csv")]);
  localStorage.setItem(FILES, JSON.stringify(files));
  showFiles(files);
}

/** Loads in the background, so it never blocks saving a purchase. */
async function refresh() {
  try {
    await load();
    // Clears its own message, but not one about a purchase.
    if ($("message").textContent === notice) $("message").textContent = "";
    notice = "";
  } catch (error) {
    notice = error.message;
    showError(error);
  }
}

function showFiles([configText, ledgerText]) {
  const saved = JSON.parse(localStorage.getItem(PENDING_QUOTAS));
  quotaHistory = parseQuotas(configText);
  if (saved && isRecent(saved.savedAt, Date.now())) addQuotas(saved.text);
  ledger = parseLedger(ledgerText);
  localStorage.setItem(PENDING, JSON.stringify(stillPending(getPending(), ledger, Date.now())));
  render();
  // A refresh shouldn't throw away unsaved quotas.
  if ($("manage").hidden && $("home").hidden) show("home");
}

function addQuotas(text) {
  quotaHistory = new Map([...quotaHistory, ...parseQuotas(text)]);
}

function element(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

/** Returns today's date where the phone is, like 2026-12-24. */
function today() {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((part) => String(part).padStart(2, "0")).join("-");
}

function leftOrOver(amount) {
  return amount < 0 ? `${dollars(-amount)} over` : `${dollars(amount)} left`;
}

function wholeDollars(amount) {
  return Math.floor(amount / 100) * 100;
}

function render() {
  const thisWeek = weekOf(today());
  const rows = withPending(ledger, getPending());
  const weeks = leftByWeek(rows, quotaHistory, thisWeek);
  const quotas = quotasIn(thisWeek, quotaHistory);
  const categories = balances(weeks, [...quotas.keys()], thisWeek);

  const all = [...categories.values()];
  const free = settle({
    left: total(all.map(({ left }) => left)), leftover: total(all.map(({ leftover }) => leftover)),
  });
  $("free").textContent = dollars(free.left);
  $("free-total").textContent = `of ${dollars(total(quotas.values()))} free money left this week`;
  $("free-leftover").textContent = `+ ${dollars(free.leftover)} leftover from earlier weeks`;

  renderCategories(categories);

  const bought = Map.groupBy(rows, (row) => weekOf(row.date));
  const shown = [...new Set([...weeks.keys(), ...bought.keys()])].sort().reverse();
  $("weeks").replaceChildren(...shown.map((week) =>
    renderWeek(week, bought.get(week) ?? [], week < thisWeek && weeks.get(week), week === thisWeek)));
}

/** Updates the buttons in place, because replacing one in the middle of a tap loses the tap. */
function renderCategories(categories) {
  const names = [...categories.keys()];
  const buttons = $("categories").children;
  if (names.join("\n") !== [...buttons].map((button) => button.value).join("\n")) {
    $("categories").replaceChildren(...names.map((category) => element("button", {
      type: "button",
      value: category,
      onclick: () => run(() => save(category)),
    }, element("strong", { textContent: category }), element("span"), element("span"))));
  }
  [...categories.values()].forEach(({ left, leftover }, i) => {
    const [, thisWeek, earlier] = buttons[i].children;
    buttons[i].className = left < 0 ? "over" : "";
    thisWeek.textContent = leftOrOver(wholeDollars(left));
    earlier.textContent = `+${dollars(wholeDollars(leftover))} leftover`;
  });
}

/** Shows a week's purchases, and what it left in each category if it is over. */
function renderWeek(week, rows, left, isThisWeek) {
  const details = element("details", { open: toggled.get(week) ?? isThisWeek },
    element("summary", {},
      element("span", {},
        isThisWeek ? "This week" : formatWeek(week),
        element("small", { textContent: `${dollars(total(rows.map((row) => row.price)))} spent` })),
      element("span", { textContent: left ? leftOrOver(total(left.values())) : "" })));
  if (left) {
    const amounts = [...left].map(([category, amount]) => `${category} ${leftOrOver(amount)}`);
    details.append(element("p", { textContent: amounts.join(", ") }));
  }
  details.append(element("ul", {}, ...rows.sort((a, b) => b.id - a.id).map(renderPurchase)));
  details.addEventListener("toggle", () => toggled.set(week, details.open));
  return details;
}

function renderPurchase(row) {
  return element("li", {},
    element("span", { textContent: describe(row) }),
    element("span", { textContent: formatDate(row.date) }),
    element("button", {
      type: "button",
      textContent: "Delete",
      ariaLabel: `Delete ${describe(row)}`,
      onclick: () => {
        if (confirm(`Delete ${describe(row)}?`)) run(() => remove(row));
      },
    }));
}

function describe({ category, price }) {
  return `${category}, ${dollars(price)}`;
}

function formatDate(date) {
  return new Date(`${date}T00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** Returns the week's dates, like Dec 14 – 20, with the year if it isn't this one. */
function formatWeek(monday) {
  const start = new Date(`${monday}T00:00`);
  const end = new Date(start);
  end.setDate(end.getDate() + 6);
  const year = end.getFullYear() === new Date().getFullYear() ? undefined : "numeric";
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year })
    .formatRange(start, end);
}

async function save(category) {
  const price = money($("price").value);
  if (!price) throw new Error("Type a price first, like 45 or 19.99.");
  const purchase = { date: today(), category, price };
  const issue = await api("/issues", { title: describe(purchase), body: issueBody(purchase) });
  addPending({ row: { id: String(issue.number), ...purchase } });
  $("price").value = "";
  $("price").blur();
  render();
  return `Saved: ${describe(purchase)}`;
}

async function remove(row) {
  await api(`/issues/${row.id}/comments`, { body: "delete" });
  addPending({ row, deleted: true });
  render();
  return `Deleted: ${describe(row)}`;
}

function readQuotas() {
  return new Map([...$("quotas").querySelectorAll("input")]
    .map((input) => [input.name, money(input.value)]));
}

function renderQuotaTotal() {
  const week = total(readQuotas().values());
  $("quota-total").textContent = `Total: ${dollars(week)} a week`;
  $("quota-year").textContent = `About ${dollars(week * 52)} a year`;
}

function editQuotas() {
  const quotas = quotasIn(weekOf(today()), quotaHistory);
  $("quotas").replaceChildren(...[...quotas].map(([category, amount]) => element("label", {},
    category,
    element("input", { name: category, inputMode: "decimal", value: dollars(amount) }))));
  renderQuotaTotal();
  $("message").textContent = "";
  show("manage");
}

async function saveQuotas() {
  const edited = readQuotas();
  for (const [category, amount] of edited) {
    if (amount === null) throw new Error(`Check the amount for ${category}.`);
  }
  const text = quotasText(weekOf(today()), edited);
  await api("/issues", { title: "Settings", body: `### Settings\n\n${text}` });
  localStorage.setItem(PENDING_QUOTAS, JSON.stringify({ text, savedAt: Date.now() }));
  addQuotas(text);
  render();
  show("home");
  return "Quotas saved";
}

$("edit").addEventListener("click", editQuotas);
$("cancel").addEventListener("click", () => {
  $("message").textContent = "";
  show("home");
});
$("quota-form").addEventListener("input", renderQuotaTotal);
$("quota-form").addEventListener("submit", (event) => {
  event.preventDefault();
  run(saveQuotas);
});
// Clears an old error, such as a missing price.
$("buy").addEventListener("input", () => {
  $("message").textContent = "";
});
// Return on the keyboard would otherwise reload the page.
$("buy").addEventListener("submit", (event) => event.preventDefault());
$("token-form").addEventListener("submit", (event) => {
  event.preventDefault();
  localStorage.setItem(TOKEN, $("token").value.trim());
  $("token").value = "";
  run(load);
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && localStorage.getItem(TOKEN)) refresh();
});

if (localStorage.getItem(TOKEN)) {
  const files = JSON.parse(localStorage.getItem(FILES));
  if (files) showFiles(files);
  else $("message").textContent = notice = "Loading…";
  refresh();
} else {
  showSetup();
}

navigator.serviceWorker?.register("sw.js");
// By now this page has all its files, so the saved copy is safe to replace.
addEventListener("load", () => navigator.serviceWorker?.controller?.postMessage("update"));
