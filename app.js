import {
  balances, dollars, formatTyped, isRecent, issueBody, leftByWeek, money, parseLedger, parseQuotas,
  pressKey, quotasIn, quotasText, settle, stillPending, total, weekOf, withPending,
} from "./ledger.js";

const API = "https://api.github.com/repos/ghostli123/worth";
const TOKEN = "worth.token";
const FILES = "worth.files-3";
const PENDING = "worth.pending";
const PENDING_QUOTAS = "worth.pending-quotas-3";
const OFFLINE = "You're offline. Purchases stay on this phone and are sent later.";
const ERRORS = {
  401: "GitHub rejected the token. It may have expired, so create a new one.",
  403: "The token needs two permissions: Contents (read) and Issues (read and write).",
  404: "The token can't see the worth repo. Give it access to that repo.",
};

const $ = (id) => document.getElementById(id);
let quotaHistory = new Map();
let ledger = [];
// Changes the ledger doesn't have yet. Ones with something todo haven't reached GitHub.
let pending = JSON.parse(localStorage.getItem(PENDING) ?? "[]");
let sending = false;
let typed = "";
// Whether the price came back from an Undo, so typing starts a new one.
let restored = false;
let savedAt = 0;
let messageTimer;
// Whether a new version of the app is ready to show.
let updated = false;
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
    const error = new Error("Can't reach GitHub. Check your connection and try again.");
    error.offline = true;
    throw error;
  }
  if (!response.ok) {
    const error = new Error(ERRORS[response.status] ?? `GitHub returned error ${response.status}.`);
    error.badToken = response.status === 401;
    throw error;
  }
  return body ? response.json() : response.text();
}

/** Shows a message for a few seconds, or until the next one if there is nothing else to see. */
function say(text, undo) {
  clearTimeout(messageTimer);
  $("message").textContent = text;
  $("undo").hidden = !undo;
  $("undo").onclick = undo;
  $("toast").hidden = !text;
  if (!$("home").hidden || !$("manage").hidden) messageTimer = setTimeout(() => say(""), 6000);
}

function showError(error) {
  if (error.badToken) showSetup();
  say(error.message);
}

/** Runs one action at a time, then shows the message it returns or what went wrong. */
async function run(action) {
  if (document.body.classList.contains("busy")) return;
  document.body.classList.add("busy");
  say("");
  try {
    say(await action() ?? "");
  } catch (error) {
    showError(error);
  } finally {
    document.body.classList.remove("busy");
  }
}

function storePending() {
  localStorage.setItem(PENDING, JSON.stringify(pending));
}

/** Sends the changes that are only on this phone, one at a time. */
async function send() {
  if (sending) return;
  sending = true;
  const failed = new Map();
  try {
    let change;
    while ((change = pending.find((next) => next.todo && !failed.has(next)))) {
      try {
        await sendChange(change);
        change.sentAt = Date.now();
        storePending();
      } catch (error) {
        if (error.offline || error.badToken) throw error;
        failed.set(change, error);
      }
    }
  } finally {
    sending = false;
    render();
  }
  if (failed.size) throw failed.values().next().value;
}

async function sendChange(change) {
  if (change.todo === "add") {
    await sendPurchase(change);
  } else {
    await api(`/issues/${change.row.id}/comments`, { body: "delete" });
    change.todo = null;
  }
}

async function sendPurchase(change) {
  const { row } = change;
  // An earlier try may have reached GitHub without the app hearing back.
  let issue = change.tried && await findIssue(row.id);
  if (!issue && change.tried && change.deleted) {
    change.todo = null;
    return;
  }
  if (!issue) {
    change.tried = true;
    storePending();
    issue = await api("/issues", { title: describe(row), body: issueBody(row, row.id) });
  }
  row.id = String(issue.number);
  change.todo = change.deleted ? "delete" : null;
}

async function findIssue(key) {
  const issues = JSON.parse(await api("/issues?state=all&per_page=100"));
  return issues.find(({ body }) => body?.includes(key));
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

/** Catches up with GitHub in the background, so it never blocks saving a purchase. */
async function refresh() {
  try {
    await Promise.all([send(), load()]);
  } catch (error) {
    showError(error.offline && !$("home").hidden ? new Error(OFFLINE) : error);
  }
}

function showFiles([configText, ledgerText]) {
  const saved = JSON.parse(localStorage.getItem(PENDING_QUOTAS));
  quotaHistory = parseQuotas(configText);
  if (saved && isRecent(saved.savedAt, Date.now())) addQuotas(saved.text);
  ledger = parseLedger(ledgerText);
  pending = stillPending(pending, ledger, Date.now());
  storePending();
  render();
  // A refresh shouldn't throw away unsaved quotas.
  if ($("manage").hidden && $("home").hidden) {
    show("home");
    say("");
  }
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
  const rows = withPending(ledger, pending);
  const weeks = leftByWeek(rows, quotaHistory, thisWeek);
  const quotas = quotasIn(thisWeek, quotaHistory);
  const categories = balances(weeks, [...quotas.keys()], thisWeek);

  const all = [...categories.values()];
  const free = settle({
    left: total(all.map(({ left }) => left)), leftover: total(all.map(({ leftover }) => leftover)),
  });
  $("free").textContent = dollars(free.left);
  $("free-note").textContent = `left this week, +${dollars(free.leftover)} leftover`;

  renderCategories(categories);

  const bought = Map.groupBy(rows, (row) => weekOf(row.date));
  const shown = [...new Set([...weeks.keys(), ...bought.keys()])].sort().reverse();
  $("weeks").replaceChildren(...shown.map((week) => renderWeek(
    week, bought.get(week) ?? [], week < thisWeek && weeks.get(week), week === thisWeek)));
}

/** Updates the buttons in place, because replacing one in the middle of a tap loses the tap. */
function renderCategories(categories) {
  const names = [...categories.keys()];
  const buttons = $("categories").children;
  if (names.join("\n") !== [...buttons].map((button) => button.value).join("\n")) {
    $("categories").replaceChildren(...names.map((category) => element("button", {
      type: "button",
      value: category,
      onclick: () => save(category),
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
  details.append(element("ul", {}, ...rows.toReversed().map(renderPurchase)));
  details.addEventListener("toggle", () => toggled.set(week, details.open));
  return details;
}

/** Returns the purchase's date, or what is holding it up. */
function status(row) {
  const change = pending.find((other) => other.row === row);
  if (change?.todo) return sending ? "Sending…" : "Not sent";
  return change && !isRecent(change.sentAt, Date.now()) ? "Not recorded" : formatDate(row.date);
}

function renderPurchase(row) {
  return element("li", {},
    element("span", { textContent: describe(row) }),
    element("span", { textContent: status(row) }),
    element("button", {
      type: "button",
      textContent: "Delete",
      ariaLabel: `Delete ${describe(row)}`,
      onclick: () => {
        if (!confirm(`Delete ${describe(row)}?`)) return;
        say(`Deleted: ${describe(row)}`);
        remove(row);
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

function showTyped(text) {
  typed = text;
  restored = false;
  $("price").textContent = formatTyped(typed);
  $("price").classList.toggle("empty", !typed);
}

/** Saves on this phone at once, then sends it. */
function save(category) {
  const price = money(typed);
  if (!price) {
    // A double tap shouldn't replace the message that has the Undo button.
    if (Date.now() - savedAt > 1000) say("Type a price first.");
    return;
  }
  const row = { id: crypto.randomUUID(), date: today(), category, price };
  const undo = () => {
    remove(row);
    showTyped(String(price / 100));
    restored = true;
    say("Undone. Tap the right category, or type a new price.");
  };
  pending.push({ row, todo: "add" });
  storePending();
  showTyped("");
  savedAt = Date.now();
  say(`Saved: ${describe(row)}`, undo);
  sendNow(undo);
}

function remove(row) {
  const change = pending.find((other) => other.row.id === row.id);
  if (change?.todo === "add" && change.tried) {
    change.deleted = true;
  } else {
    pending = pending.filter((other) => other !== change);
    if (change?.todo !== "add") pending.push({ row, deleted: true, todo: "delete" });
  }
  storePending();
  sendNow();
}

/** Sends in the background. The undo is for the message shown when the phone is offline. */
async function sendNow(undo) {
  const sent = send();
  render();
  try {
    await sent;
  } catch (error) {
    if (!error.offline) showError(error);
    else if (undo) say(OFFLINE, undo);
  }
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
  say("");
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
  say("");
  show("home");
});
// Typing replaces the old amount. iOS moves the cursor after focus, so this waits for that.
$("quotas").addEventListener("focusin", ({ target }) => setTimeout(() => target.select()));
$("quota-form").addEventListener("input", renderQuotaTotal);
$("quota-form").addEventListener("submit", (event) => {
  event.preventDefault();
  run(saveQuotas);
});
$("keys").addEventListener("click", ({ target }) => {
  if (!target.value) return;
  showTyped(pressKey(restored && target.value !== "back" ? "" : typed, target.value));
  // Clears an old hint, but not a message with the Undo button.
  if ($("undo").hidden) say("");
});
$("token-form").addEventListener("submit", (event) => {
  event.preventDefault();
  localStorage.setItem(TOKEN, $("token").value.trim());
  $("token").value = "";
  run(async () => {
    await load();
    sendNow();
  });
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  navigator.serviceWorker?.controller?.postMessage("update");
  if (localStorage.getItem(TOKEN)) refresh();
  showUpdate();
});
addEventListener("online", () => {
  if (localStorage.getItem(TOKEN)) refresh();
});

/**
 * Switches to a new version when nothing is being done. Never twice in ten
 * minutes, in case GitHub is still serving both versions.
 */
function showUpdate() {
  const last = Number(sessionStorage.getItem("worth.updated"));
  const isIdle = !$("home").hidden && $("toast").hidden && !typed && !sending;
  if (!updated || !isIdle || isRecent(last, Date.now())) return;
  sessionStorage.setItem("worth.updated", Date.now());
  location.reload();
}

showTyped("");

if (localStorage.getItem(TOKEN)) {
  const files = JSON.parse(localStorage.getItem(FILES));
  if (files) showFiles(files);
  else say("Loading…");
  refresh();
} else {
  showSetup();
}

navigator.serviceWorker?.register("sw.js");
navigator.serviceWorker?.addEventListener("message", () => {
  updated = true;
  showUpdate();
});
