import {
  areLost, balances, dollars, formatTyped, isRecent, issueBody, leftByWeek, money, parseLedger,
  parseQuotas, pressKey, quotasIn, quotasKey, quotasText, settle, stillPending, total, weekOf,
  withPending,
} from "./ledger.js";

// By the load event this page has all its files, so the saved ones can be replaced.
addEventListener("load", () => askForUpdate());

const API = "https://api.github.com/repos/ghostli123/worth";
const TOKEN = "worth.token";
const FILES = "worth.files-3";
const PENDING = "worth.pending";
const PENDING_QUOTAS = "worth.pending-quotas-3";
const RETRY_MS = 30 * 1000;
// Without a limit, a request that never gets an answer would stop everything after it from being
// sent, until the app is closed.
const ANSWER_MS = 60 * 1000;
// How long GitHub may still be working on something after the connection was lost. It gives up
// after ten seconds.
const LOST_MS = 12 * 1000;
// How long nobody must have touched the app before it switches to a new version.
const QUIET_MS = 10 * 1000;
const RECENT_WEEKS = 8;
const HALF_YEAR_MS = 182 * 24 * 60 * 60 * 1000;
// Making these is slow, and the list has many dates. They keep the time zone they were made
// in, even after flying to another one, so dates are read and written in UTC.
const SHORT_DATE = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const LONG_DATE = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
const OFFLINE = "You're offline. What you save stays on this phone and is sent later.";
const DOWN = "GitHub has a problem. What you save stays on this phone and is sent later.";
const REJECTED = "Connect again to send what you save.";
const ERRORS = {
  401: "GitHub rejected the token. It may have expired, so create a new one.",
  // Setup says which. Longer messages would cover a category on small iPhones.
  403: "The token needs more permissions.",
  404: "The token can't see the worth repo.",
};

const $ = (id) => document.getElementById(id);
let quotaHistory = new Map();
let ledger = [];
// When the ledger was loaded, or 0 if a version that didn't store that saved it.
let loadedAt = 0;
// Loads are numbered, because an older one can answer after a newer one was shown.
let loads = 0;
let shownLoad = 0;
// Changes the ledger doesn't have yet. Ones with something todo haven't reached GitHub.
let pending = JSON.parse(localStorage.getItem(PENDING) ?? "[]");
// The latest quotas saved here, and the ones they replaced. Ones with todo haven't reached GitHub.
let pendingQuotas = JSON.parse(localStorage.getItem(PENDING_QUOTAS));
// The promise for the sending in progress.
let sending = null;
let sendAgain = false;
let retryTimer;
// The screen being shown, and how far down the home screen was before another one.
let screen = "";
let homeScroll = 0;
// What the fields on that screen had when it opened.
let openedWith = "";
// The purchase on the change screen.
let changing = null;
let typed = "";
// When the price was typed, or 0 if it came back from an Undo. After ten minutes, typing
// starts a new one, because adding to a forgotten price would save far too much.
let typedAt = 0;
let savedAt = 0;
let eraseTimer;
// The fingers on the screen, in the order they landed, and whether two were there at once.
let fingers = [];
let isOverlapping = false;
// The last tap, and the screen it was on.
let lastTap = null;
// When the app was last left, for another app or a locked phone.
let leftAt = Date.now();
// The message being shown, without any error added to it.
let message = "";
let messageTimer;
// Whether a new version of the app is ready to show.
let updated = false;
let updateTimer;
// When the app was last opened, returned to or touched.
let usedAt = Date.now();
// Which weeks have been opened or closed by hand.
const toggled = new Map();
let showsAllWeeks = false;

async function api(path, body) {
  let response;
  let reply;
  try {
    response = await fetch(API + path, {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${localStorage.getItem(TOKEN)}`,
        Accept: body ? "application/vnd.github+json" : "application/vnd.github.raw+json",
      },
      body: body && JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(ANSWER_MS),
    });
    // The connection can also break halfway through the reply.
    if (response.ok) reply = await (body ? response.json() : response.text());
  } catch {
    const error = new Error("Can't reach GitHub. Check your connection and try again.");
    error.offline = true;
    throw error;
  }
  if (!response.ok) {
    const { status } = response;
    const isLimited = refusesMore(response);
    const error = new Error(!isLimited && ERRORS[status] || `GitHub returned error ${status}.`);
    error.badToken = status === 401;
    error.needsToken = !isLimited && status in ERRORS;
    error.isLimited = isLimited;
    error.down = isLimited || status >= 500;
    throw error;
  }
  return reply;
}

/** Whether GitHub refuses because of too many requests, which it also reports as a 403. */
function refusesMore({ status, headers }) {
  return status === 429 || (status === 403 &&
    (headers.has("retry-after") || headers.get("x-ratelimit-remaining") === "0"));
}

/** Shows a message for a few seconds, or until the next one if there is nothing else to see. */
function say(text, undo, problem) {
  clearTimeout(messageTimer);
  message = text;
  $("message").textContent = problem ? `${text}\n${problem}` : text;
  $("undo").hidden = !undo;
  $("undo").onclick = undo;
  $("connect").hidden = true;
  $("toast").hidden = !text;
  if (isConnected()) messageTimer = setTimeout(() => say(""), 6000);
}

/** Shows an error, below the latest action if that can still be undone. */
function showError(error) {
  const canUndo = !$("undo").hidden;
  let problem = error.message;
  if (canWait(error)) {
    const isWaiting = canUndo && pending.some(({ todo }) => todo);
    if (error.offline) problem = isWaiting ? "Offline, so it's sent later." : OFFLINE;
    else if (error.down) problem = isWaiting ? "GitHub has a problem, so it's sent later." : DOWN;
    else problem = isWaiting ? "GitHub rejected the token, so it's sent later." : REJECTED;
  } else if (error.needsToken && !isConnected()) {
    showSetup();
  }
  if (canUndo) return say(message, $("undo").onclick, problem);
  say(problem);
  $("connect").hidden = !(error.needsToken && isConnected());
}

/** Whether the app works on without GitHub, and sends what is saved later. */
function canWait(error) {
  return isConnected() && Boolean(error.offline || error.down || error.badToken);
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

function storeQuotas(quotas) {
  pendingQuotas = quotas;
  localStorage.setItem(PENDING_QUOTAS, JSON.stringify(quotas));
}

/** Returns the quotas saved here that the saved files may not have yet, by week. */
function newQuotas() {
  return pendingQuotas ? parseQuotas(pendingQuotas.text) : new Map();
}

/** Whether some changes are only on this phone. */
function hasUnsent() {
  return pending.some(({ todo }) => todo) || Boolean(pendingQuotas?.todo);
}

/** Sends the changes that are only on this phone, and tries again later if some fail. */
function send() {
  if (sending) sendAgain = true;
  else {
    sending = sendUntilDone().finally(() => {
      sending = null;
      render();
    });
  }
  return sending;
}

async function sendUntilDone() {
  clearTimeout(retryTimer);
  do {
    sendAgain = false;
    try {
      await sendAll();
    } catch (error) {
      // Tries again at once if something changed meanwhile, such as the phone coming back online.
      if (!sendAgain) {
        // GitHub blocks an account for a while after many tries with a bad token.
        if (!error.badToken) retryTimer = setTimeout(() => send().catch(() => {}), RETRY_MS);
        throw error;
      }
    }
  } while (sendAgain);
}

async function sendAll() {
  const failed = new Map();
  let change;
  const canSend = (next) => (next.todo || isLost(next)) && !failed.has(next);
  while ((change = pending.find(canSend))) {
    try {
      await sendChange(change);
      // If the phone's clock was set back, the ledger was loaded in the future. Without this,
      // the change would seem lost again at once.
      change.sentAt = Math.max(Date.now(), loadedAt);
      storePending();
    } catch (error) {
      if (error.offline || error.badToken || error.isLimited) throw error;
      failed.set(change, error);
    }
  }
  await sendQuotas();
  if (failed.size) throw failed.values().next().value;
}

/** Sending the same quotas twice is harmless, so this doesn't look for an earlier try. */
async function sendQuotas() {
  const sent = pendingQuotas;
  if (!sent?.todo) return;
  await api("/issues", { title: "Settings", body: `### Settings\n\n${sent.text}` });
  // Newer ones saved meanwhile still have to be sent.
  if (pendingQuotas === sent) storeQuotas({ ...sent, savedAt: Date.now(), todo: false });
}

/**
 * Whether GitHub got a change a while before the ledger was loaded, but the ledger doesn't show
 * it, because GitHub's job failed or ran before an older one. Doing it twice is harmless.
 */
function isLost({ todo, sentAt }) {
  return !todo && !isRecent(sentAt, loadedAt);
}

async function sendChange(change) {
  if (change.todo === "add") {
    await sendPurchase(change);
    return;
  }
  await api(`/issues/${change.row.id}/comments`, { body: change.deleted ? "delete" : "save" });
  if (!change.deleted) change.resent = (change.resent ?? 0) + 1;
  change.todo = null;
}

async function sendPurchase(change) {
  const { row } = change;
  // An earlier try may have reached GitHub without the app hearing back.
  let issue = change.tried && await findIssue(row.id);
  // If that was just now, GitHub may not be done. Older versions stored true, not the time.
  const wait = change.tried + LOST_MS - Date.now();
  if (!issue && wait > 0) {
    await new Promise((done) => setTimeout(done, Math.min(wait, LOST_MS)));
    issue = await findIssue(row.id);
  }
  if (!issue && change.tried && change.deleted) {
    change.todo = null;
    return;
  }
  if (!issue) {
    change.tried = Date.now();
    storePending();
    issue = await api("/issues", { title: describe(row), body: issueBody(row, row.id) })
      .finally(() => {
        change.tried = Date.now();
        storePending();
      });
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
  if (screen === "home") homeScroll = scrollY;
  screen = id;
  for (const name of ["install", "setup", "home", "manage", "change"]) $(name).hidden = name !== id;
  scrollTo(0, id === "home" ? homeScroll : 0);
  openedWith = fieldsOn(id);
}

function fieldsOn(id) {
  return JSON.stringify([...$(id).querySelectorAll("input, select")].map(({ value }) => value));
}

/** Whether the app has something to show, not just the steps to set it up. */
function isConnected() {
  return ["home", "manage", "change"].includes(screen);
}

function isInstalled() {
  return navigator.standalone || matchMedia("(display-mode: standalone)").matches;
}

/**
 * Asks for the token only in the installed app, which has its own storage. In
 * Safari, scripts on other ghostli123.github.io pages could read the token.
 */
function showSetup() {
  $("cancel-setup").hidden = !quotaHistory.size;
  show(isInstalled() ? "setup" : "install");
}

async function load() {
  const number = ++loads;
  const startedAt = Date.now();
  const files = await Promise.all([api("/contents/config.json"), api("/contents/ledger.csv")])
    .catch((error) => {
      if (number > shownLoad) throw error;
    });
  if (number < shownLoad) return;
  files.push(startedAt);
  // The new ledger may already have a purchase whose reply was lost, and would show it twice.
  if (isConnected() && pending.some(({ todo, tried }) => todo === "add" && tried)) return;
  checkFiles(files);
  shownLoad = number;
  localStorage.setItem(FILES, JSON.stringify(files));
  // By now these files have the quotas sent a while ago, or newer ones, unless GitHub's job failed.
  let resend = false;
  if (pendingQuotas && !pendingQuotas.todo && !isRecent(pendingQuotas.savedAt, startedAt)) {
    // Older versions didn't store what was replaced.
    resend = areLost(newQuotas(), pendingQuotas.replaced ?? [], parseQuotas(files[0]));
    storeQuotas(resend ? { ...pendingQuotas, todo: true } : null);
  }
  showFiles(files);
  if (resend) sendNow();
}

/**
 * Throws an error if the files can't be shown, such as after a mistake in editing one by hand.
 * Once saved, they would leave the app blank each time it is opened.
 */
function checkFiles([configText, ledgerText]) {
  try {
    leftByWeek(parseLedger(ledgerText), parseQuotas(configText), weekOf(today()));
  } catch {
    const error = new Error("The files on GitHub have a mistake in them.");
    error.down = true;
    throw error;
  }
}

/** Catches up with GitHub in the background, so it never blocks saving a purchase. */
async function refresh() {
  try {
    // Sending first settles which purchases GitHub has, so none is shown twice.
    const sent = send();
    // It can take long, and a new week may have started since the app was last used.
    if (hasUnsent()) render();
    await sent.finally(load);
    if (message === OFFLINE || message === DOWN) say("");
  } catch (error) {
    // Being offline only matters once something is saved, and saving says so.
    const canIgnore = error.offline && isConnected();
    // Coming back with a new token shouldn't show an error about the old one.
    if (!canIgnore && screen !== "setup") showError(error);
  }
  showUpdate();
}

function showFiles([configText, ledgerText, time = 0]) {
  quotaHistory = new Map([...parseQuotas(configText), ...newQuotas()]);
  ledger = parseLedger(ledgerText);
  loadedAt = time;
  pending = stillPending(pending, ledger, loadedAt);
  storePending();
  render();
  // A refresh shouldn't throw away what is being edited.
  if (!isConnected()) {
    show("home");
    say("");
  }
  if (pending.some(isLost)) sendNow();
}

function element(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

/** Changes the text in its text node, because Safari loses a tap if that is replaced. */
function setText(node, text) {
  if (node.firstChild) node.firstChild.data = text;
  else node.textContent = text;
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
  $("free-note").textContent = `left this week, +${dollars(wholeDollars(free.leftover))} leftover`;

  renderCategories(categories);

  const bought = Map.groupBy(rows, (row) => weekOf(row.date));
  const shown = [...new Set([...weeks.keys(), ...bought.keys()])].sort().reverse();
  $("history-hint").hidden = !rows.length;
  $("all-weeks").hidden = showsAllWeeks || shown.length <= RECENT_WEEKS;
  if (!showsAllWeeks) shown.splice(RECENT_WEEKS);
  renderList($("weeks"), shown.map((week) => ({
    id: week,
    rows: bought.get(week) ?? [],
    left: week < thisWeek && weeks.get(week),
    isThisWeek: week === thisWeek,
  })), createWeek, updateWeek);
}

/**
 * Shows an element for each item. Keeps the ones already there, because replacing
 * one in the middle of a tap loses the tap.
 */
function renderList(list, items, create, update) {
  const existing = new Map([...list.children].map((node) => [node.item.id, node]));
  const nodes = items.map((item) => {
    const node = existing.get(item.id) ?? create();
    node.item = item;
    update(node);
    return node;
  });
  for (const node of [...list.children]) if (!nodes.includes(node)) node.remove();
  nodes.forEach((node, i) => {
    if (list.children[i] !== node) list.insertBefore(node, list.children[i]);
  });
}

/** Updates the buttons in place, like renderList. */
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
    setText(thisWeek, leftOrOver(wholeDollars(left)));
    setText(earlier, `+${dollars(wholeDollars(leftover))} leftover`);
  });
}

function createWeek() {
  const details = element("details", {},
    element("summary", {}, element("span", {}, "", element("small")), element("span")),
    element("p"),
    element("ul"));
  details.firstChild.addEventListener("click", () => {
    toggled.set(details.item.id, !details.open);
    if (!details.open) renderPurchases(details);
  });
  return details;
}

/** Shows a week's purchases, and what it left in each category if it is over. */
function updateWeek(details) {
  const { id: week, rows, left, isThisWeek } = details.item;
  const [summary, amounts] = details.children;
  const [name, sum] = summary.children;
  setText(name, isThisWeek ? "This week" : formatWeek(week));
  setText(name.lastChild, `${dollars(total(rows.map((row) => row.price)))} spent`);
  setText(sum, left ? leftOrOver(total(left.values())) : "");
  amounts.hidden = !left;
  // The spaces that don't break keep an amount on the same line as its category.
  amounts.textContent = [...left || []]
    .map(([category, amount]) => `${category}\u00a0${leftOrOver(amount).replace(" ", "\u00a0")}`)
    .join(", ");
  details.open = toggled.get(week) ?? isThisWeek;
  // Only draws the purchases of open weeks, so saving stays fast after years of them.
  if (details.open) renderPurchases(details);
}

function renderPurchases(details) {
  const newestFirst = details.item.rows.toReversed().sort((a, b) => b.date.localeCompare(a.date));
  renderList(details.lastChild, newestFirst, createPurchase, updatePurchase);
}

/** Returns the purchase's date, or what is holding it up. */
function status(row) {
  const change = pending.find((other) => other.row === row);
  if (sending && change && (change.todo || isLost(change))) return "Sending…";
  if (change?.todo) return "Not sent";
  return isStuck(row) ? "Not recorded" : formatDate(row.date);
}

/** Whether the purchase isn't in the ledger, and sending it again by itself didn't help. */
function isStuck(row) {
  const change = pending.find((other) => other.row === row);
  return Boolean(change && !change.todo && (isLost(change) || change.resent > 1));
}

function createPurchase() {
  const purchase = element("li", {},
    element("button", { type: "button", onclick: () => editPurchase(purchase.item) },
      element("span"), element("span")));
  return purchase;
}

function updatePurchase(purchase) {
  const [description, state] = purchase.firstChild.children;
  setText(description, describe(purchase.item));
  setText(state, status(purchase.item));
}

function describe({ category, price }) {
  return `${category}, ${dollars(price)}`;
}

function formatDate(date) {
  return SHORT_DATE.format(new Date(date));
}

/** Returns the week's dates, like Dec 14 – 20, with the year if it's long ago and not this one. */
function formatWeek(monday) {
  const start = new Date(monday);
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 6);
  const now = new Date();
  const isLongAgo = now - end > HALF_YEAR_MS;
  // formatRange adds both years to the week across New Year, which then takes two lines.
  if (!isLongAgo && start.getUTCFullYear() !== end.getUTCFullYear()) {
    return `${SHORT_DATE.format(start)} – ${SHORT_DATE.format(end)}`;
  }
  const needsYear = isLongAgo && end.getUTCFullYear() !== now.getFullYear();
  return (needsYear ? LONG_DATE : SHORT_DATE).formatRange(start, end);
}

function showTyped(text) {
  typed = text;
  typedAt = Date.now();
  $("price").textContent = formatTyped(typed);
  $("price").classList.toggle("empty", !typed);
}

/** Saves on this phone at once, then sends it. */
function save(category) {
  const price = money(typed);
  if (!price) {
    // A double tap changes nothing. A later one may be the right category after a wrong one,
    // so this keeps the Undo button.
    if (Date.now() - savedAt > 1000) showError(new Error("Type a price first."));
    return;
  }
  const row = add({ date: today(), category, price });
  const undo = () => {
    remove(row);
    showTyped(dollars(price).replace(/[$,]/g, ""));
    typedAt = 0;
    say("Undone. Tap the right category, or type a new price.");
  };
  showTyped("");
  savedAt = Date.now();
  say(`Saved: ${describe(row)}`, undo);
  sendNow({ sayIfWaiting: true });
}

function add({ date, category, price }) {
  const row = { id: crypto.randomUUID(), date, category, price };
  pending.push({ row, todo: "add" });
  storePending();
  return row;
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

/** Sends in the background. */
async function sendNow({ sayIfWaiting = false } = {}) {
  const sent = send();
  render();
  try {
    await sent;
  } catch (error) {
    if (sayIfWaiting || !canWait(error)) showError(error);
  }
}

function editPurchase(row) {
  changing = row;
  const { price, category, date } = $("change-form").elements;
  price.value = dollars(row.price);
  // The purchase's own category may have been removed since.
  const names = new Set([...quotasIn(weekOf(today()), quotaHistory).keys(), row.category]);
  // Without a value, an option shortens two spaces in the name to one.
  category.replaceChildren(...[...names].map((name) => (
    element("option", { textContent: name, value: name }))));
  category.value = row.category;
  date.value = row.date;
  date.max = today();
  show("change");
  say(isStuck(row) ? "This one never reached your ledger. Tap Save to send it again." : "");
}

/** Replaces the purchase, because that works offline just like adding and deleting. */
function savePurchase() {
  const { price, category, date } = $("change-form").elements;
  const changed = { price: money(price.value), category: category.value, date: date.value };
  const first = [...quotaHistory.keys()].sort()[0];
  if (!changed.price) return say("Check the price.");
  if (!changed.category) return say("Pick a category.");
  // After flying west, its own date can still be tomorrow.
  const isMoved = changed.date !== changing.date;
  if (isMoved && (!changed.date || changed.date < first || changed.date > today())) {
    return say(`Pick a date from ${formatDate(first)} to today.`);
  }
  show("home");
  const isSame = Object.entries(changed).every(([key, value]) => changing[key] === value);
  if (isSame && !isStuck(changing)) return;
  add(changed);
  remove(changing);
  say(`${isSame ? "Sent again" : "Changed"}: ${describe(changed)}`);
}

function deletePurchase() {
  const row = changing;
  remove(row);
  show("home");
  say(`Deleted: ${describe(row)}`, () => {
    add(row);
    sendNow();
    say(`Restored: ${describe(row)}`);
  });
}

/** Returns the category and the amount typed in each row. */
function readQuotas() {
  return [...$("quotas").children].map(({ firstChild, lastChild }) => ({
    category: lastChild.name || firstChild.value.trim(),
    amount: lastChild.value.trim(),
    isNew: !lastChild.name,
  }));
}

function renderQuotaTotal() {
  const week = total(readQuotas().map(({ amount }) => money(amount)));
  $("quota-total").textContent = `Total: ${dollars(week)} a week`;
  $("quota-year").textContent = `About ${dollars(week * 52)} a year`;
}

function editQuotas() {
  const quotas = quotasIn(weekOf(today()), quotaHistory);
  $("quotas").replaceChildren(...[...quotas].map(([category, amount]) => element("label", {},
    category,
    element("input", {
      name: category, inputMode: "decimal", value: dollars(amount), placeholder: "Remove",
    }))));
  renderQuotaTotal();
  say("");
  show("manage");
}

function addCategory() {
  const name = element("input", {
    placeholder: "Name", ariaLabel: "New category", autocapitalize: "words", maxLength: 20,
  });
  $("quotas").append(element("div", {}, name,
    element("input", { inputMode: "decimal", placeholder: "$0", ariaLabel: "Amount" })));
  name.focus();
}

/** Saves on this phone at once, then sends them, just like a purchase. */
function saveQuotas() {
  const edited = new Map();
  const removed = [];
  for (const { category, amount, isNew } of readQuotas()) {
    if (!amount && !isNew) removed.push(category);
    else if (amount || category) {
      if (!category) return say("Type a name for the new category.");
      if (money(amount) === null) return say(`Check the amount for ${category}.`);
      if ([...edited.keys()].some((other) => other.toLowerCase() === category.toLowerCase())) {
        return say(`${category} is there twice.`);
      }
      edited.set(category, money(amount));
    }
  }
  if (!edited.size) return say("Keep at least one category.");
  const week = weekOf(today());
  // Keeps unsent ones of an earlier week, which that week still uses.
  const text = quotasText(new Map([...newQuotas(), [week, edited]]));
  const replaced = [...pendingQuotas?.replaced ?? [], quotasKey(quotasIn(week, quotaHistory))];
  storeQuotas({ text, replaced, savedAt: Date.now(), todo: true });
  quotaHistory.set(week, edited);
  show("home");
  say(removed.length ? `Quotas saved. Removed: ${removed.join(", ")}` : "Quotas saved");
  sendNow({ sayIfWaiting: true });
}

$("all-weeks").addEventListener("click", () => {
  showsAllWeeks = true;
  render();
});
$("edit").addEventListener("click", editQuotas);
$("connect").addEventListener("click", () => {
  say("");
  showSetup();
});
$("add-category").addEventListener("click", addCategory);
for (const button of document.querySelectorAll(".cancel")) {
  button.addEventListener("click", () => {
    say("");
    show("home");
  });
}
$("delete").addEventListener("click", deletePurchase);
$("change-form").addEventListener("submit", (event) => {
  event.preventDefault();
  savePurchase();
});
// Typing replaces the old amount. iOS moves the cursor after focus, so this waits for that.
for (const id of ["quotas", "change-form"]) {
  $(id).addEventListener("focusin", ({ target }) => {
    if (target.inputMode === "decimal") setTimeout(() => target.select());
  });
}
$("quota-form").addEventListener("input", renderQuotaTotal);
$("quota-form").addEventListener("submit", (event) => {
  event.preventDefault();
  saveQuotas();
});
$("keys").addEventListener("click", ({ target }) => {
  if (!target.value) return;
  const isOld = !isRecent(typedAt, Date.now());
  showTyped(pressKey(isOld && target.value !== "back" ? "" : typed, target.value));
  // Clears an old hint, but not a message with the Undo button.
  if ($("undo").hidden) say("");
});
// Holding ⌫ clears the whole price. The tap that ends it finds nothing left to erase.
const erase = document.querySelector('#keys [value="back"]');
erase.addEventListener("pointerdown", ({ pointerId }) => {
  // Otherwise the button keeps a finger that slides away, and pointerleave never comes.
  erase.releasePointerCapture(pointerId);
  clearTimeout(eraseTimer);
  eraseTimer = setTimeout(() => showTyped(""), 500);
});
for (const type of ["pointerup", "pointerleave", "pointercancel"]) {
  erase.addEventListener(type, () => clearTimeout(eraseTimer));
}
// When typing fast with two thumbs, one lands before the other has left. Browsers give no click
// for either then, so this taps the buttons itself, in the order the fingers landed.
const TAPPED = "#keys button, #categories button";
document.addEventListener("pointerdown", ({ pointerId, target }) => {
  usedAt = Date.now();
  isOverlapping = fingers.length > 0;
  fingers.push({ pointerId, button: target.closest(TAPPED) });
});
document.addEventListener("pointerup", ({ pointerId, clientX, clientY }) => {
  const i = fingers.findIndex((finger) => finger.pointerId === pointerId);
  const [finger] = fingers.splice(i, i < 0 ? 0 : 1);
  if (!finger || !isOverlapping) return;
  for (const earlier of fingers.slice(0, i)) {
    earlier.button?.click();
    earlier.button = null;
  }
  const isStillThere = finger.button?.contains(document.elementFromPoint(clientX, clientY));
  if (isStillThere) finger.button.click();
});
document.addEventListener("pointercancel", ({ pointerId }) => {
  fingers = fingers.filter((finger) => finger.pointerId !== pointerId);
});
// In case a browser does give a click, it was already counted.
document.addEventListener("click", (event) => {
  if (event.isTrusted && isOverlapping && event.target.closest(TAPPED)) event.stopPropagation();
}, true);
// If the first tap of a double tap opens another screen, the second one would press whatever is
// there, such as Delete purchase.
document.addEventListener("click", (event) => {
  // A press by the code above has no position.
  if (!event.isTrusted) return;
  const { timeStamp, clientX: x, clientY: y } = event;
  const isSecond = lastTap && lastTap.screen !== screen && timeStamp - lastTap.timeStamp < 500 &&
    Math.hypot(x - lastTap.x, y - lastTap.y) < 30;
  if (isSecond) {
    event.preventDefault();
    event.stopPropagation();
  } else {
    lastTap = { screen, timeStamp, x, y };
  }
}, true);
$("token-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const token = $("token").value.trim();
  $("token").value = "";
  // Browsers can't send some characters, which would look like being offline for good.
  if (!/^[!-~]+$/.test(token)) return say("That isn't a token. Copy it from GitHub again.");
  localStorage.setItem(TOKEN, token);
  run(async () => {
    await load();
    sendNow();
  });
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    leftAt = Date.now();
    fingers = [];
    return;
  }
  usedAt = Date.now();
  // After a while it is probably a new purchase, so this starts at the number pad, without
  // the last message, whose timer may have stopped while the phone was locked. A price typed on
  // a purchase that was only looked at would replace the old one. Edits stay.
  if (isConnected() && !isRecent(leftAt, Date.now()) && fieldsOn(screen) === openedWith) {
    show("home");
    scrollTo(0, 0);
    say("");
  }
  askForUpdate();
  if (localStorage.getItem(TOKEN)) refresh();
});
addEventListener("online", () => {
  if (localStorage.getItem(TOKEN)) refresh();
});

function askForUpdate() {
  navigator.serviceWorker?.controller?.postMessage("update");
}

/**
 * Switches to a new version once nobody is using the app, because a digit tapped during
 * the reload is lost, and 45 would become 5. Never twice in ten minutes, in case GitHub is
 * still serving both versions.
 */
function showUpdate() {
  clearTimeout(updateTimer);
  if (!updated) return;
  const last = Number(sessionStorage.getItem("worth.updated"));
  const isQuiet = !document.hidden && scrollY <= 0 && Date.now() - usedAt >= QUIET_MS;
  const isIdle = screen === "home" && $("toast").hidden && !typed && !hasUnsent();
  if (!isQuiet || !isIdle || isRecent(last, Date.now())) {
    updateTimer = setTimeout(showUpdate, QUIET_MS);
    return;
  }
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

// Asks iOS not to delete the token and unsent purchases when the phone is full.
if (isInstalled()) navigator.storage?.persist?.().catch(() => {});

navigator.serviceWorker?.register("sw.js");
navigator.serviceWorker?.addEventListener("message", () => {
  updated = true;
  showUpdate();
});
