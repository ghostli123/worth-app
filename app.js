import {
  dollars, issueBody, money, parseConfig, parseLedger, spentByCategory, stillPending, total,
  withPending,
} from "./ledger.js";

const API = "https://api.github.com/repos/ghostli123/worth";
const TOKEN = "worth.token";
const PENDING = "worth.pending";
const ERRORS = {
  401: "GitHub rejected the token. It may have expired, so create a new one.",
  403: "The token needs two permissions: Contents (read) and Issues (read and write).",
  404: "The token can't see the worth repo. Give it access to that repo.",
};

const $ = (id) => document.getElementById(id);
let config = null;
let ledger = [];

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
    $("message").textContent = error.message;
    if (error.badToken) showSetup();
  } finally {
    document.body.classList.remove("busy");
  }
}

/**
 * Asks for the token only in the installed app, which has its own storage. In
 * Safari, scripts on other ghostli123.github.io pages could read the token.
 */
function showSetup() {
  const installed = navigator.standalone || matchMedia("(display-mode: standalone)").matches;
  $("home").hidden = true;
  $("install").hidden = installed;
  $("setup").hidden = !installed;
}

async function load() {
  const [configText, ledgerText] = await Promise.all(
    [api("/contents/config.json"), api("/contents/ledger.csv")]);
  config = parseConfig(configText);
  ledger = parseLedger(ledgerText);
  localStorage.setItem(PENDING, JSON.stringify(stillPending(getPending(), ledger, Date.now())));
  $("setup").hidden = true;
  $("home").hidden = false;
  render();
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

function render() {
  const year = today().slice(0, 4);
  const rows = withPending(ledger, getPending()).filter((row) => row.date.startsWith(year));
  const spent = total(rows);
  $("free").textContent = dollars(config.freeMoney - spent);
  $("free-total").textContent = `of ${dollars(config.freeMoney)} free money left in ${year}`;

  $("categories").replaceChildren(...config.categories.map((category) => element("button", {
    type: "button",
    textContent: category,
    onclick: () => run(() => save(category)),
  })));

  $("spent").replaceChildren(...[...spentByCategory(rows, config.categories)].map(
    ([category, amount]) => element("li", {},
      element("span", { textContent: category }),
      element("span", { textContent: dollars(amount) }),
      element("progress", { max: spent || 1, value: amount, ariaLabel: `${category} share` }))));

  $("history").hidden = !rows.length;
  $("purchases").replaceChildren(...rows.sort((a, b) => b.id - a.id).map((row) => element("li", {},
    element("span", { textContent: describe(row) }),
    element("span", { textContent: formatDate(row.date) }),
    element("button", {
      type: "button",
      textContent: "Delete",
      ariaLabel: `Delete ${describe(row)}`,
      onclick: () => {
        if (confirm(`Delete ${describe(row)}?`)) run(() => remove(row));
      },
    }))));
}

function describe({ category, price }) {
  return `${category}, ${dollars(price)}`;
}

function formatDate(date) {
  return new Date(`${date}T00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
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

// Return on the keyboard would otherwise reload the page.
$("buy").addEventListener("submit", (event) => event.preventDefault());
$("token-form").addEventListener("submit", (event) => {
  event.preventDefault();
  localStorage.setItem(TOKEN, $("token").value.trim());
  $("token").value = "";
  run(load);
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && localStorage.getItem(TOKEN)) run(load);
});

if (localStorage.getItem(TOKEN)) run(load);
else showSetup();
