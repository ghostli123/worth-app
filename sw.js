// Opens the app at once from a saved copy, even offline. Each time the app is
// opened or returned to, this looks for a new version and tells the app if
// there is one.

const FILES = ["./", "app.js", "ledger.js", "style.css", "manifest.webmanifest", "icon-180.png"];

async function update() {
  const cache = await caches.open("worth");
  // Fetches everything before saving anything, so the files always belong together.
  const files = await Promise.all(FILES.map(async (file) => {
    const response = await fetch(file, { cache: "no-cache" });
    if (!response.ok) throw new Error(`${file}: ${response.status}`);
    const [saved, text] = await Promise.all([cache.match(file), response.clone().text()]);
    return { file, response, isNew: !saved || await saved.text() !== text };
  }));
  if (!files.some(({ isNew }) => isNew)) return;
  await Promise.all(files.map(({ file, response }) => cache.put(file, response)));
  const pages = await self.clients.matchAll({ includeUncontrolled: true });
  for (const page of pages) page.postMessage("updated");
}

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(update());
});
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("message", (event) => event.waitUntil(update()));
self.addEventListener("fetch", (event) => {
  if (new URL(event.request.url).origin !== location.origin) return;
  event.respondWith(
    caches.match(event.request).then((saved) => saved ?? fetch(event.request)));
  if (event.request.mode === "navigate") {
    // Doesn't rely on app.js, so a broken version can still be replaced. Waits
    // until the page has its files, so it doesn't get some old and some new.
    event.waitUntil(new Promise((done) => setTimeout(done, 2000)).then(update).catch(() => {}));
  }
});
