// Guarda as telas do app no celular para abrir mesmo sem sinal.
// Ao publicar uma versão nova, aumente o número abaixo.
const VERSAO = "app-motorista-v12";
const ARQUIVOS = ["./", "index.html", "estilo.css", "config.js", "app.js", "manifest.webmanifest", "icon.svg", "icon-192.png", "icon-512.png", "ocr.js"];
self.addEventListener("install", e => { e.waitUntil(caches.open(VERSAO).then(c => c.addAll(ARQUIVOS)).then(() => self.skipWaiting())); });
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSAO).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin) return; // dados do Supabase não passam por aqui
  // rede primeiro (pega versão nova), cai no guardado se estiver sem sinal
  e.respondWith(fetch(e.request).then(r => { const cp = r.clone(); caches.open(VERSAO).then(c => c.put(e.request, cp)); return r; })
    .catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match("index.html"))));
});
