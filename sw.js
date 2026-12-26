// Opens the app at once from a saved copy, even offline. The app asks this to
// look for a new version each time it is opened or returned to, and is told if
// there is one.

const FILES = ["./", "app.js", "ledger.js", "style.css", "manifest.webmanifest", "icon-180.png"];

let updating = null;
// When the app last asked for an update.
let askedAt = 0;

function update() {
  updating ??= replaceFiles().finally(() => {
    updating = null;
  });
  return updating;
}

/** Returns whether there was a new version. */
async function replaceFiles() {
  const cache = await caches.open("worth");
  // Fetches everything before saving anything, so the files always belong together.
  const files = await Promise.all(FILES.map(async (file) => {
    const response = await fetch(file, { cache: "no-cache" });
    if (!response.ok) throw new Error(`${file}: ${response.status}`);
    const [saved, text] = await Promise.all([cache.match(file), response.clone().text()]);
    return { file, response, isSaved: Boolean(saved), isSame: await saved?.text() === text };
  }));
  if (files.every(({ isSame }) => isSame)) return false;
  await Promise.all(files.map(({ file, response }) => cache.put(file, response)));
  // The first time, the page already has these files.
  if (!files.some(({ isSaved }) => isSaved)) return false;
  const pages = await self.clients.matchAll({ includeUncontrolled: true });
  for (const page of pages) page.postMessage("updated");
  return true;
}

/**
 * Updates even if a broken version of app.js never asks for it. Then nothing in the page
 * can show the new version either, so this reloads it.
 */
async function repair(openedAt) {
  const isWorking = () => askedAt >= openedAt;
  await new Promise((done) => setTimeout(done, 5000));
  if (isWorking() || !await update() || isWorking()) return;
  for (const page of await self.clients.matchAll()) await page.navigate(page.url);
}

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(update());
});
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("message", (event) => {
  askedAt = Date.now();
  event.waitUntil(update());
});
self.addEventListener("fetch", (event) => {
  if (new URL(event.request.url).origin !== location.origin) return;
  event.respondWith(
    caches.match(event.request).then((saved) => saved ?? fetch(event.request)));
  if (event.request.mode === "navigate") event.waitUntil(repair(Date.now()).catch(() => {}));
});
