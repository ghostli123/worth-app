import {
  decide, dollars, freeMoneyLeft, fundLeft, issueBody, money, parseConfig, parseLedger,
  stillPending, withPending,
} from "./rules.js";

const API = "https://api.github.com/repos/ghostli123/worth";
const TOKEN = "worth.token";
const PENDING = "worth.pending";
const OUTCOMES = { glad: "Glad", regret: "Regret", skipped: "Didn't buy" };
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

function addPending(row) {
  const others = getPending().filter((entry) => entry.row.id !== row.id);
  localStorage.setItem(PENDING, JSON.stringify([...others, { row, savedAt: Date.now() }]));
}

/** Runs an action with the buttons disabled, and shows what went wrong if it fails. */
async function run(action, done = "") {
  document.body.classList.add("busy");
  $("message").textContent = "";
  try {
    await action();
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

function currentRows() {
  return withPending(ledger, getPending());
}

// GitHub dates issues in UTC, and the ledger uses that date.
function currentYear() {
  return new Date().toISOString().slice(0, 4);
}

function render() {
  const rows = currentRows();
  const year = currentYear();
  $("free").textContent = dollars(freeMoneyLeft(rows, config, year));
  $("free-total").textContent = `of ${dollars(config.freeMoney)} free money left in ${year}`;

  const names = [...config.funds.keys()];
  const shown = [...$("categories").querySelectorAll("input")].map((input) => input.value);
  if (names.join("\n") !== shown.join("\n")) {
    $("categories").replaceChildren(...names.map((name) => element("label", {},
      element("input", { type: "radio", name: "category", value: name }),
      element("span", { textContent: name }))));
  }

  $("funds").replaceChildren(...names.map((name) => {
    const left = fundLeft(rows, config, name, year);
    const total = config.funds.get(name);
    return element("li", {},
      element("span", { textContent: name }),
      element("span", { textContent: `${dollars(left)} of ${dollars(total)}` }),
      element("progress", { max: total || 1, value: Math.max(left, 0), ariaLabel: `${name} fund left` }));
  }));

  const open = rows.filter((row) => !row.outcome).sort((a, b) => b.id - a.id);
  $("open").hidden = !open.length;
  $("open-list").replaceChildren(...open.map((row) => element("li", {},
    element("strong", { textContent: row.item }),
    element("span", { textContent: `${dollars(row.price)} · ${row.verdict}` }),
    element("div", { className: "choices" },
      ...Object.entries(OUTCOMES).map(([outcome, label]) => element("button", {
        type: "button",
        textContent: label,
        onclick: () => run(() => rate(row, outcome), `Saved: ${label}.`),
      }))))));
  renderVerdict();
}

/** Returns the purchase in the form, or null until there is enough to judge it. */
function readForm() {
  const form = new FormData($("buy"));
  const price = money(form.get("price"));
  if (price === null) return null;
  if (price <= config.noThinkLimit) {
    return { price, regular: null, worthIt: true, substitute: false, small: true };
  }
  const category = form.get("category");
  const want = form.get("want");
  const regularText = form.get("regular").trim();
  const regular = regularText ? money(regularText) : null;
  if (!category || !want || (regularText && regular === null)) return null;
  return {
    category, price, regular, worthIt: want !== "no", substitute: want === "cheaper", small: false,
  };
}

function judge(purchase) {
  const left = purchase.small
    ? 0 : fundLeft(currentRows(), config, purchase.category, currentYear());
  return decide(purchase, left, config);
}

function renderVerdict() {
  const purchase = readForm();
  const price = money($("price").value);
  $("questions").hidden = price === null || price <= config.noThinkLimit;
  $("verdict").hidden = !purchase;
  $("save").hidden = !purchase || purchase.small;
  if (!purchase) return;
  const [verdict, reason] = judge(purchase);
  $("verdict").dataset.verdict = verdict;
  $("verdict-name").textContent = verdict;
  $("verdict-reason").textContent = purchase.small
    ? `It's within your ${dollars(config.noThinkLimit)} no-think limit. No need to save it.` : reason;
}

async function save() {
  const { small, worthIt, substitute, ...purchase } = readForm();
  const [verdict] = judge({ ...purchase, worthIt, substitute });
  const issue = await api("/issues", {
    title: purchase.category,
    body: issueBody({ ...purchase, worthIt, substitute }),
  });
  addPending({
    ...purchase,
    verdict,
    id: String(issue.number),
    date: issue.created_at.slice(0, 10),
    item: purchase.category,
    outcome: "",
  });
  $("buy").reset();
  $("extra").open = false;
  render();
}

async function rate(row, outcome) {
  await api(`/issues/${row.id}/comments`, { body: outcome });
  addPending({ ...row, outcome });
  render();
}

let typing;
$("buy").addEventListener("input", (event) => {
  clearTimeout(typing);
  if (event.target.type === "radio") {
    // iOS can leave the keyboard open over the verdict.
    $("price").blur();
    renderVerdict();
  } else {
    // Wait for the whole price, so typing 350 doesn't flash BUY for $3.
    typing = setTimeout(renderVerdict, 400);
  }
});
$("buy").addEventListener("submit", (event) => {
  event.preventDefault();
  renderVerdict();
  // Return on the keyboard submits too, even with the Save button hidden.
  if (!$("save").hidden && !document.body.classList.contains("busy")) {
    run(save, "Saved. Come back and say how it turned out.");
  }
});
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
