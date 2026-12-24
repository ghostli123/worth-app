// Opens the app at once from a saved copy, even offline. app.js asks for a new
// copy after each opening, so an update shows the next time the app is opened.

const FILES = ["./", "app.js", "ledger.js", "style.css", "manifest.webmanifest", "icon-180.png"];

async function update() {
  const cache = await caches.open("worth");
  // This saves all the files or none, so they always belong together.
  await cache.addAll(FILES.map((file) => new Request(file, { cache: "no-cache" })));
}

self.addEventListener("install", (event) => event.waitUntil(update()));
self.addEventListener("message", (event) => event.waitUntil(update()));
self.addEventListener("fetch", (event) => {
  if (new URL(event.request.url).origin !== location.origin) return;
  event.respondWith(
    caches.match(event.request).then((saved) => saved ?? fetch(event.request)));
});
