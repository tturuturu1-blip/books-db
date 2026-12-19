// sw.js
// ============================================================
// Service worker: кэширование оболочки приложения для офлайн-режима.
// Кэшируем только same-origin ресурсы оболочки; запросы к Supabase
// и другие cross-origin запросы всегда идут в сеть.
// ============================================================

const CACHE_NAME = 'knibum-shell-v11';

// Ресурсы оболочки приложения (должны открываться без сети).
const SHELL_ASSETS = [
    './',
    './index.html',
    './style.css',
    './manifest.json',
    './book_info.xlsx',
    './vendor/dexie.min.js',
    './vendor/xlsx.full.min.js',
    './vendor/chart.umd.min.js',
    './vendor/supabase.min.js',
    './js/utils.js',
    './js/supabase.js',
    './js/db.js',
    './js/sync.js',
    './js/app.js',
    './js/library.js',
    './js/calendar.js',
    './js/details.js',
    './js/wishlist.js',
    './js/collections.js',
    './js/stats.js',
    './assets/icon.png',
    './assets/avatar.png',
    './fonts/montserrat-v31-cyrillic-regular.woff2',
    './fonts/montserrat-v31-cyrillic-600.woff2',
    './fonts/montserrat-v31-cyrillic-800.woff2',
    './fonts/montserrat-v31-latin-regular.woff2',
    './fonts/montserrat-v31-latin-600.woff2',
    './fonts/montserrat-v31-latin-800.woff2',
    './fonts/playfair-display-v40-cyrillic_latin-regular.woff2',
    './fonts/playfair-display-v40-cyrillic_latin-600.woff2',
    './fonts/playfair-display-v40-cyrillic_latin-600italic.woff2',
    './fonts/playfair-display-v40-cyrillic_latin-900.woff2',
    './fonts/playfair-display-v40-cyrillic_latin-900italic.woff2',
    './fonts/playfair-display-v40-cyrillic_latin-italic.woff2'
];

// Установка: кладём оболочку в кэш и сразу активируем новую версию.
// Каждый ресурс кэшируем отдельно: если один файл недоступен, установка
// service worker не падает целиком и офлайн-режим всё равно включается.
self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then((cache) => Promise.all(
                SHELL_ASSETS.map((url) => cache.add(url).catch(() => {}))
            ))
            .then(() => self.skipWaiting())
    );
});

// Активация: удаляем устаревшие кэши и берём управление клиентами.
self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys()
            .then((keys) => Promise.all(
                keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
            ))
            .then(() => self.clients.claim())
    );
});

// Перехват запросов: cache-first для оболочки с фоновым обновлением.
self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.method !== 'GET') return;

    const url = new URL(req.url);

    // Supabase и прочие cross-origin запросы не кэшируем — идём напрямую в сеть.
    if (url.origin !== self.location.origin) return;

    event.respondWith(
        caches.match(req).then((cached) => {
            const network = fetch(req).then((res) => {
                if (res && res.ok) {
                    const copy = res.clone();
                    caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
                }
                return res;
            }).catch(() => cached);
            return cached || network;
        })
    );
});
