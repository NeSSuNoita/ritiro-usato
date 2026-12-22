/* Ritiro moto usato – l'app si apre anche con poca rete (le schede arrivano da Firebase).
   VERSIONE cambia a ogni costruzione dell'app: così i telefoni scaricano l'aggiornamento.
   La cache "ritiro-foto" (foto già viste) non si tocca. */
const VERSIONE = "ritiro-app-20261222-144912";
const BASE = ["./", "index.html", "app.css", "shim.js", "firebase-config.js", "manifest.webmanifest", "icons/logo-192.png", "icons/logo-512.png", "icons/ruggeri.png", "icons/ruggeri-pdf.png"];
// "reload": i file si prendono da GitHub e non dalla memoria del browser
self.addEventListener("install", e => { e.waitUntil(caches.open(VERSIONE).then(c => c.addAll(BASE.map(x => new Request(x, { cache: "reload" })))).then(() => self.skipWaiting())); });
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x.startsWith("ritiro-app-") && x !== VERSIONE).map(x => caches.delete(x)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const r = e.request;
  if (r.method !== "GET") return;
  const u = new URL(r.url);
  // Firebase (login e database) passa sempre dalla rete
  if (/firebaseio\.com|firebasedatabase|identitytoolkit|securetoken|accounts\.google|apis\.google/.test(u.host + u.pathname)) return;
  // pagina e file dell'app: prima GitHub, così un aggiornamento si vede subito; senza rete la copia salvata
  const nav = r.mode === "navigate";
  if (nav || u.origin === location.origin) {
    if (u.pathname.includes("/__auth/")) return;
    const chiave = nav ? "index.html" : r;
    e.respondWith(fetch(nav ? r.url : r, { cache: "no-cache" })
      .then(res => { if (res.ok) { const c = res.clone(); caches.open(VERSIONE).then(x => x.put(chiave, c)); } return res; })
      .catch(() => caches.match(chiave)));
    return;
  }
  // librerie e caratteri (cambiano di rado): copia salvata, aggiornata in sottofondo
  e.respondWith(caches.match(r).then(hit => {
    const net = fetch(r).then(res => { if (res.ok || res.type === "opaque") { const c = res.clone(); caches.open(VERSIONE).then(x => x.put(r, c)); } return res; }).catch(() => hit);
    return hit || net;
  }));
});
