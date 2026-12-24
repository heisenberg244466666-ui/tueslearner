/* Offline cache and best-effort background reminders.
   Change VERSION whenever you replace any app file. */
importScripts('schedule.js', 'db.js');
const VERSION = 'tueslearner-v2';
const FILES = ['./', 'index.html', 'styles.css', 'schedule.js', 'db.js', 'app.js', 'manifest.webmanifest',
  'icon-192.png', 'icon-512.png', 'maskable-512.png'];

self.addEventListener('install', e => e.waitUntil(
  caches.open(VERSION).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));

self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('tueslearner-') && k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim())));

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.open(VERSION).then(async c =>
    await c.match(e.request, { ignoreSearch: true }) ||
    fetch(e.request).catch(() => e.request.mode === 'navigate' ? c.match('index.html') : Response.error())));
});

async function remind() {
  if (Notification.permission !== 'granted' || !await Store.open()) return;
  const [meta, journal, revisions] = await Promise.all(['meta', 'journal', 'revisions'].map(Store.all));
  const m = Object.fromEntries(meta.map(x => [x.id, x.value]));
  const s = { reminders: true, journalTime: '21:00', revisionTime: '18:00', ...m.settings };
  if (!s.reminders) return;
  const now = new Date(), today = Plan.today(now), time = now.toTimeString().slice(0, 5), sent = { ...m.sent };
  const fire = async (kind, at, title, body) => {
    if (time < at || sent[kind] === today) return;
    sent[kind] = today;
    await self.registration.showNotification(title, { body, tag: kind, icon: 'icon-192.png' });
  };
  const b = Plan.buckets(revisions, today), n = b.today.length + b.overdue.length;
  if (n) await fire('revision', s.revisionTime, 'Revision due', `${n} topic(s) waiting.`);
  if (!journal.some(j => j.date === today)) await fire('journal', s.journalTime, 'Study journal', "Write today's entry.");
  await Store.batch([['meta', 'put', { id: 'sent', value: sent }]]);
}
self.addEventListener('periodicsync', e => { if (e.tag === 'tl-reminders') e.waitUntil(remind()); });
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then(w => w.length ? w[0].focus() : self.clients.openWindow('./')));
});
