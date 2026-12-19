// js/db.js
// ============================================================
// Слой данных: Dexie (IndexedDB), миграция из localStorage.
// Версия 6: tombstone-удаление для книг, календаря, коллекций и списков желаний.
// ============================================================

const CABINETS = ['reading', 'read', 'planned', 'paused', 'dropped'];
const CABINET_LABELS = { reading: 'Читаю', read: 'Прочитано', planned: 'В планах', paused: 'На паузе', dropped: 'Брошено' };

const SHELVES_PER_CABINET = 4;
const SLOTS_PER_SHELF = 7;
const TOTAL_SLOTS = SHELVES_PER_CABINET * SLOTS_PER_SHELF; // 28

const EMERGENCY_BACKUP_KEY = 'emergency_backup_v1';
// Ключ в meta: к какому аккаунту привязана локальная база. Нужен, чтобы данные
// прошлого пользователя не попали в облако нового при неявной смене аккаунта.
const LOCAL_DB_USER_KEY = 'localDbUserId';
// Ключ в meta: дефолтный список «Хочу купить» уже создавался/проверялся.
const WISHLISTS_INIT_KEY = 'wishlistsInitialized_v1';

// Детерминированный id дефолтного списка «Хочу купить». Фиксированный id нужен,
// чтобы у одного пользователя не появлялись две копии списка: локально созданный
// и подтянутый из облака (иначе они расходятся по id и не объединяются).
const DEFAULT_WISHLIST_ID = '11111111-1111-4111-8111-111111111111';

const db = new Dexie('ReadingDiaryDB');

// ВЕРСИЯ 1 (Старая, не трогаем)
db.version(1).stores({
    books: '++id, cabinet, slot, title, author, *genres, *tags, rating, startDate, endDate, createdAt',
    calendar: 'date',
    collections: '++id, name',
    wishlists: '++id, name',
    meta: 'key'
});

// ВЕРСИЯ 2 (UUID для облака)
db.version(2).stores({
    books: 'id, cabinet, slot, title, author, *genres, *tags, rating, startDate, endDate, createdAt, updatedAt',
    calendar: 'date',
    collections: 'id, name, updatedAt',
    wishlists: 'id, name, updatedAt',
    meta: 'key'
});

// ВЕРСИЯ 3 (Нормализованный календарь)
db.version(3).stores({
    books: 'id, cabinet, slot, title, author, *genres, *tags, rating, startDate, endDate, createdAt, updatedAt',
    calendar: 'id, date, bookTitle, updatedAt, deleted', // <-- Новая структура
    collections: 'id, name, updatedAt',
    wishlists: 'id, name, updatedAt',
    meta: 'key'
}).upgrade(async tx => {
    // Переносим старый календарь в новый формат
    console.log('🔄 Миграция календаря на версию 3...');
    const oldEntries = await tx.table('calendar').toArray();
    const newRecords = [];
    const now = Date.now();
    
    for (const entry of oldEntries) {
        if (entry.date && Array.isArray(entry.books)) {
            for (const title of entry.books) {
                newRecords.push({
                    id: generateUUID(),
                    date: entry.date,
                    bookTitle: title,
                    updatedAt: now,
                    deleted: false
                });
            }
        }
    }
    await tx.table('calendar').clear();
    if (newRecords.length) await tx.table('calendar').bulkPut(newRecords);
});

// ВЕРСИЯ 4 (Привязка календаря к книге по внутреннему id)
db.version(4).stores({
    books: 'id, cabinet, slot, title, author, *genres, *tags, rating, startDate, endDate, createdAt, updatedAt',
    calendar: 'id, date, bookId, bookTitle, updatedAt, deleted',
    collections: 'id, name, updatedAt',
    wishlists: 'id, name, updatedAt',
    meta: 'key'
});

// ВЕРСИЯ 5 (Tombstone-удаление книг для корректной синхронизации)
// Удалённая книга не стирается физически сразу, а помечается `deleted: true`.
// Так синхронизация успевает удалить её из облака, и она не «воскресает»
// при повторном скачивании (в т.ч. после офлайн-удаления).
db.version(5).stores({
    books: 'id, cabinet, slot, title, author, *genres, *tags, rating, startDate, endDate, createdAt, updatedAt, deleted',
    calendar: 'id, date, bookId, bookTitle, updatedAt, deleted',
    collections: 'id, name, updatedAt',
    wishlists: 'id, name, updatedAt',
    meta: 'key'
});

// ВЕРСИЯ 6 (Tombstone-удаление коллекций и списков желаний)
// Позволяет корректно удалять коллекции/списки офлайн: запись помечается
// `deleted: true`, синхронизация убирает её из облака, и только потом она
// физически удаляется локально (иначе данные «воскресают» из Supabase).
db.version(6).stores({
    books: 'id, cabinet, slot, title, author, *genres, *tags, rating, startDate, endDate, createdAt, updatedAt, deleted',
    calendar: 'id, date, bookId, bookTitle, updatedAt, deleted',
    collections: 'id, name, updatedAt, deleted',
    wishlists: 'id, name, updatedAt, deleted',
    meta: 'key'
});

// ============================================================
// КНИГИ (без изменений)
// ============================================================
async function getAllBooks() { return await db.books.filter(b => !b.deleted).toArray(); }
async function getBooksByCabinet(cabinet) {
    const books = await db.books.where('cabinet').equals(cabinet).toArray();
    return books.filter(b => !b.deleted).sort((a, b) => a.slot - b.slot);
}
async function getBookById(id) {
    const book = id ? await db.books.get(id) : null;
    return (book && !book.deleted) ? book : null;
}

async function saveBookRecord(book) {
    if (!book) throw new Error('Нет данных для сохранения');
    const now = Date.now();
    book.updatedAt = now;
    if (!book.createdAt) book.createdAt = now;
    if (!book.id) book.id = generateUUID();
    // put() вставляет новую запись или заменяет существующую по первичному ключу id.
    // Раньше использовался update(), который для новой книги (с уже сгенерированным id)
    // ничего не делал — из-за этого добавленные книги не сохранялись.
    await db.books.put(book);
    return book.id;
}

async function deleteBookRecord(id) {
    if (!id) return;
    // Мягкое удаление (tombstone): помечаем запись удалённой, чтобы синхронизация
    // успела убрать её из облака. Физически запись удалит syncBooks().
    await db.books.update(id, { deleted: true, updatedAt: Date.now() });
}

// Помечает записи календаря удалённой книги как tombstone: иначе они остаются
// «фантомами» в IndexedDB/облаке и не отображаются (книгу уже не найти).
async function deleteCalendarEntriesForBook(bookId, bookTitle) {
    const now = Date.now();
    const records = new Map();
    if (bookId) {
        (await db.calendar.where('bookId').equals(bookId).toArray()).forEach(r => records.set(r.id, r));
    }
    if (bookTitle) {
        (await db.calendar.where('bookTitle').equals(bookTitle).toArray()).forEach(r => records.set(r.id, r));
    }
    for (const r of records.values()) {
        if (!r.deleted) await db.calendar.update(r.id, { deleted: true, updatedAt: now });
    }
}

// Удаление книги «каскадом»: tombstone книги и связанных записей календаря.
async function deleteBookWithCalendar(id) {
    if (!id) return;
    const book = await db.books.get(id);
    await deleteBookRecord(id);
    if (book) await deleteCalendarEntriesForBook(book.id, book.title);
}

async function repairSlots(cabinet) {
    const books = await getBooksByCabinet(cabinet);
    const usedSlots = new Set();
    const toMove = [];
    for (const book of books) {
        if (book.slot == null || book.slot < 0 || usedSlots.has(book.slot)) toMove.push(book);
        else usedSlots.add(book.slot);
    }
    for (const book of toMove) {
        let freeSlot = 0;
        while (usedSlots.has(freeSlot)) freeSlot++;
        usedSlots.add(freeSlot);
        await db.books.update(book.id, { slot: freeSlot, updatedAt: Date.now() });
    }
}

// Выравнивает слоты только при реальном конфликте. Обычные вызовы (возврат на
// вкладку, сохранение) больше не перезаписывают книги без необходимости.
async function repairSlotsIfNeeded() {
    for (const cab of CABINETS) {
        const books = await getBooksByCabinet(cab);
        const used = new Set();
        let needRepair = false;
        for (const book of books) {
            if (book.slot == null || book.slot < 0 || used.has(book.slot)) { needRepair = true; break; }
            used.add(book.slot);
        }
        if (needRepair) await repairSlots(cab);
    }
}

// ============================================================
// КАЛЕНДАРЬ (НОВЫЕ ФУНКЦИИ)
// ============================================================
function _calendarKey(bookId, bookTitle) {
    return bookId ? bookId : ('title:' + (bookTitle || ''));
}

async function setCalendarEntries(date, entries) {
    // entries: [{ bookId, bookTitle }]
    const normalized = [];
    const seen = new Set();
    for (const e of (entries || [])) {
        if (!e) continue;
        const bookId = e.bookId || '';
        const bookTitle = (e.bookTitle || '').trim();
        if (!bookId && !bookTitle) continue;
        const key = _calendarKey(bookId, bookTitle);
        if (seen.has(key)) continue;
        seen.add(key);
        normalized.push({ bookId, bookTitle });
    }
    
    await db.transaction('rw', db.calendar, async () => {
        const existing = await db.calendar.where('date').equals(date).toArray();
        const existingMap = new Map(existing.map(e => [_calendarKey(e.bookId, e.bookTitle), e]));
        
        // 1. Помечаем удалённые (Tombstone)
        for (const e of existing) {
            const k = _calendarKey(e.bookId, e.bookTitle);
            if (!seen.has(k) && !e.deleted) {
                await db.calendar.update(e.id, { deleted: true, updatedAt: Date.now() });
            }
        }
        
        // 2. Добавляем новые или восстанавливаем/обновляем существующие
        for (const n of normalized) {
            const k = _calendarKey(n.bookId, n.bookTitle);
            const existingRecord = existingMap.get(k);
            if (!existingRecord) {
                await db.calendar.add({
                    id: generateUUID(), date, bookId: n.bookId, bookTitle: n.bookTitle,
                    updatedAt: Date.now(), deleted: false
                });
            } else if (existingRecord.deleted || existingRecord.bookId !== n.bookId || existingRecord.bookTitle !== n.bookTitle) {
                await db.calendar.update(existingRecord.id, {
                    bookId: n.bookId, bookTitle: n.bookTitle, deleted: false, updatedAt: Date.now()
                });
            }
        }
    });
}

// Возвращает массив { date, books: [{bookId, bookTitle}] } (совместимость с app.js)
async function getAllCalendar() {
    const records = await db.calendar.filter(r => !r.deleted).toArray();
    const map = {};
    for (const r of records) {
        if (!map[r.date]) map[r.date] = [];
        map[r.date].push({ bookId: r.bookId || '', bookTitle: r.bookTitle || '' });
    }
    return Object.keys(map).map(date => ({ date, books: map[date] }));
}

// ============================================================
// КОЛЛЕКЦИИ И WISHLIST
// ============================================================
async function getCollections() { return db.collections.filter(c => !c.deleted).toArray(); }
// Мягкое удаление коллекции (tombstone): синхронизация успеет убрать её из облака.
async function deleteCollectionRecord(id) {
    if (!id) return;
    await db.collections.update(id, { deleted: true, updatedAt: Date.now() });
}

async function getWishlists() { return db.wishlists.filter(w => !w.deleted).toArray(); }
// Мягкое удаление списка желаний (tombstone) — аналогично коллекциям.
async function deleteWishlistRecord(id) {
    if (!id) return;
    await db.wishlists.update(id, { deleted: true, updatedAt: Date.now() });
}

// ============================================================
// XLSX БАЗА И ЭКСПОРТ/ИМПОРТ
// ============================================================
let cachedDbBooks = null;
let dbFetchPromise = null;
// Сбрасывает кэш базы book_info.xlsx (например, при выходе из аккаунта).
function resetDbBooksCache() { cachedDbBooks = null; dbFetchPromise = null; }
// Для UI: не обращаемся к внутренней переменной кэша напрямую.
function isDbBooksCached() { return !!cachedDbBooks; }
async function fetchDbBooks(forceReload = false) {
    if (forceReload) { cachedDbBooks = null; dbFetchPromise = null; }
    if (cachedDbBooks) return cachedDbBooks;
    if (dbFetchPromise) return dbFetchPromise;
    
    dbFetchPromise = (async () => {
        try {
            if (typeof XLSX === 'undefined') throw new Error('XLSX не загружен');
            const res = await fetch('book_info.xlsx');
            if (!res.ok) throw new Error('Ошибка XLSX: ' + res.status);
            const arrayBuffer = await res.arrayBuffer();
            const workbook = XLSX.read(arrayBuffer, { type: 'array' });
            const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
            cachedDbBooks = XLSX.utils.sheet_to_json(firstSheet, { defval: '' });
            return cachedDbBooks;
        } catch (err) {
            dbFetchPromise = null; return [];
        }
    })();
    try { return await dbFetchPromise; } catch (e) { dbFetchPromise = null; return []; }
}

async function dumpAllData() {
    // Экспортируем только «живые» записи — tombstone-удалённые в резервную копию не попадают.
    const [books, calendarRecords, collections, wishlists] = await Promise.all([
        db.books.filter(b => !b.deleted).toArray(),
        db.calendar.filter(r => !r.deleted).toArray(),
        db.collections.filter(c => !c.deleted).toArray(),
        db.wishlists.filter(w => !w.deleted).toArray()
    ]);
    return { version: 2, exportedAt: new Date().toISOString(), books, calendarRecords, collections, wishlists };
}

async function replaceAllData(data) {
    if (!data || typeof data !== 'object') throw new Error('Некорректный формат файла');
    const now = Date.now();
    // Нормализуем книги: у старых/повреждённых бэкапов может не быть id и updatedAt,
    // из-за чего bulkPut по keyPath 'id' падал бы, а записи терялись.
    const rawBooks = Array.isArray(data.books) ? data.books : [];
    const books = rawBooks.filter(b => b && typeof b === 'object').map(b => ({
        ...b,
        id: b.id || generateUUID(),
        createdAt: b.createdAt || now,
        // Импорт считаем «свежим»: иначе при следующей синхронизации более новые
        // облачные записи перезапишут импортированные (особенно офлайн-импорт).
        updatedAt: now
    }));
    // Нормализуем шкаф и слот: неизвестный cabinet или конфликтующие slot иначе
    // «теряют» книгу из интерфейса (state.library её не покажет).
    const usedSlots = {};
    for (const b of books) {
        if (!CABINETS.includes(b.cabinet)) b.cabinet = 'reading';
        if (!usedSlots[b.cabinet]) usedSlots[b.cabinet] = new Set();
        const slotNum = Number(b.slot);
        if (!Number.isInteger(slotNum) || slotNum < 0 || usedSlots[b.cabinet].has(slotNum)) {
            let free = 0;
            while (usedSlots[b.cabinet].has(free)) free++;
            b.slot = free;
        } else {
            b.slot = slotNum;
        }
        usedSlots[b.cabinet].add(b.slot);
    }
    const rawCalendar = Array.isArray(data.calendarRecords) ? data.calendarRecords : (Array.isArray(data.calendar) ? data.calendar : []);
    // Коллекции и списки тоже нормализуем: запись без id валит bulkPut по keyPath 'id',
    // и импорт откатывался целиком (частая ситуация на старых бэкапах).
    const collections = (Array.isArray(data.collections) ? data.collections : [])
        .filter(c => c && typeof c === 'object')
        .map(c => ({
            ...c,
            id: c.id || generateUUID(),
            name: c.name || '',
            books: Array.isArray(c.books) ? c.books : [],
            updatedAt: now
        }));
    const wishlists = (Array.isArray(data.wishlists) ? data.wishlists : [])
        .filter(w => w && typeof w === 'object')
        .map(w => ({
            ...w,
            id: w.id || generateUUID(),
            name: w.name || '',
            books: Array.isArray(w.books) ? w.books : [],
            completed: Array.isArray(w.completed) ? w.completed : [],
            updatedAt: now
        }));

    // Миграция календаря в формат с привязкой к id книги
    const bookByTitle = new Map();
    books.forEach(b => { if (b && b.title && b.id) bookByTitle.set(b.title, b.id); });

    let normalizedCalendar = [];
    if (rawCalendar.length > 0 && rawCalendar[0] && rawCalendar[0].books) {
        // Старый формат: { date, books: [titles] }
        for (const entry of rawCalendar) {
            if (!entry || !entry.date || !Array.isArray(entry.books)) continue;
            for (const title of entry.books) {
                if (!title) continue;
                normalizedCalendar.push({
                    id: generateUUID(), date: entry.date,
                    bookId: bookByTitle.get(title) || '', bookTitle: title,
                    updatedAt: now, deleted: false
                });
            }
        }
    } else {
        normalizedCalendar = rawCalendar
            .filter(r => r && typeof r === 'object' && r.date)
            .map(r => ({
                ...r,
                id: r.id || generateUUID(),
                bookTitle: r.bookTitle || '',
                bookId: r.bookId || (r.bookTitle ? (bookByTitle.get(r.bookTitle) || '') : ''),
                updatedAt: now,
                deleted: !!r.deleted
            }));
    }

    await db.transaction('rw', [db.books, db.calendar, db.collections, db.wishlists], async () => {
        await db.books.clear(); await db.calendar.clear();
        await db.collections.clear(); await db.wishlists.clear();
        if (books.length) await db.books.bulkPut(books);
        if (normalizedCalendar.length) await db.calendar.bulkPut(normalizedCalendar);
        if (collections.length) await db.collections.bulkPut(collections);
        if (wishlists.length) await db.wishlists.bulkPut(wishlists);
    });
}

// ============================================================
// ИНИЦИАЛИЗАЦИЯ
// ============================================================
async function initDb() {
    try { await db.open(); } catch (error) {
        if (error.name === 'UpgradeError' || error.name === 'VersionError') {
            try {
                const backup = await dumpAllData().catch(() => null);
                if (backup) localStorage.setItem(EMERGENCY_BACKUP_KEY, JSON.stringify(backup));
            } catch (e) {}
            await db.delete(); await db.open();
        } else {
            // Раньше здесь был молчаливый return: приложение продолжало работать
            // с нерабочей БД и падало позже без объяснения причины.
            console.error('[DB] Не удалось открыть локальную базу:', error);
            if (typeof showToast === 'function') {
                showToast('Не удалось открыть локальную базу. Перезагрузите страницу.', 'error');
            }
            return;
        }
    }
    // Дефолтный список здесь НЕ создаём: сначала нужна синхронизация, иначе у
    // существующего пользователя на новом устройстве появится дубль «Хочу купить».
    // Создание выполняется после облачной синхронизации (syncWishlists).
    try { await runLinksMigrationOnce(); fetchDbBooks().catch(() => {}); } catch (err) {}
}

// Гарантирует наличие дефолтного списка «Хочу купить». Вызывается ПОСЛЕ синхронизации.
// Дефолтный список создаём только один раз за жизнь аккаунта и только если списков
// ещё не было (ни локально, ни в облаке, включая tombstone-записи). Удалённый
// пользователем список повторно не навязываем.
async function ensureDefaultWishlist(remoteHasAny = false) {
    const initialized = await db.meta.get(WISHLISTS_INIT_KEY);
    if (initialized) return;
    const anyLocal = await db.wishlists.count();
    if (anyLocal > 0 || remoteHasAny) {
        await db.meta.put({ key: WISHLISTS_INIT_KEY, value: true, at: Date.now() });
        return;
    }
    await db.wishlists.add({ id: DEFAULT_WISHLIST_ID, name: 'Хочу купить', books: [], completed: [], updatedAt: Date.now() });
    await db.meta.put({ key: WISHLISTS_INIT_KEY, value: true, at: Date.now() });
}

// Привязывает локальную базу к аккаунту. Если база принадлежала другому
// пользователю (неявная смена аккаунта без «Выхода»), данные очищаются, чтобы
// они не были выгружены в облако нового аккаунта.
async function ensureLocalDbForUser(userId) {
    if (!userId) return;
    let stored = null;
    try {
        const rec = await db.meta.get(LOCAL_DB_USER_KEY);
        stored = rec ? rec.value : null;
    } catch (e) { stored = null; }
    if (stored && stored !== userId) {
        await db.transaction('rw', [db.books, db.calendar, db.collections, db.wishlists, db.meta], async () => {
            await db.books.clear(); await db.calendar.clear();
            await db.collections.clear(); await db.wishlists.clear();
            await db.meta.clear();
        });
        resetDbBooksCache();
        console.warn('[DB] Локальная база принадлежала другому аккаунту — очищена.');
    }
    await db.meta.put({ key: LOCAL_DB_USER_KEY, value: userId, at: Date.now() });
}

// Миграция привязки выполняется один раз за всё время жизни базы:
// флаг хранится в meta, чтобы не перебирать календарь/коллекции при каждом входе.
async function runLinksMigrationOnce() {
    const done = await db.meta.get('linksMigrated_v1');
    if (done) return;
    await migrateLinksToIds();
    await db.meta.put({ key: 'linksMigrated_v1', value: true, at: Date.now() });
}

// Одноразовая миграция: привязка календаря и коллекций к id книги.
// Старые данные (по названию) сопоставляются с книгами по названию.
async function migrateLinksToIds() {
    const books = (await db.books.toArray()).filter(b => !b.deleted);
    const byId = new Set();
    const idByTitle = new Map();
    books.forEach(b => {
        if (b && b.id) { byId.add(b.id); if (b.title) idByTitle.set(b.title, b.id); }
    });

    // Календарь: заполняем bookId по названию, если его ещё нет
    const calRecords = await db.calendar.toArray();
    for (const r of calRecords) {
        if (!r.bookId && r.bookTitle) {
            const id = idByTitle.get(r.bookTitle);
            if (id) await db.calendar.update(r.id, { bookId: id, updatedAt: Date.now() });
        }
    }

    // Коллекции: заменяем названия на id (если запись ещё не является id)
    const cols = await db.collections.toArray();
    for (const c of cols) {
        if (!Array.isArray(c.books)) continue;
        let changed = false;
        const newBooks = c.books.map(entry => {
            if (byId.has(entry)) return entry;
            const id = idByTitle.get(entry);
            if (id) { changed = true; return id; }
            return entry; // не удалось сопоставить — оставляем как есть
        });
        if (changed) await db.collections.update(c.id, { books: newBooks, updatedAt: Date.now() });
    }
}

// При переименовании книги обновляет связанные данные (календарь и коллекции).
// Обновляет денормализованное название в календаре и переводит старые
// текстовые записи коллекций на id книги.
async function propagateBookRename(bookId, oldTitle, newTitle) {
    const now = Date.now();

    // Календарь: записи, уже привязанные к книге по id
    if (bookId) {
        const byId = await db.calendar.where('bookId').equals(bookId).toArray();
        for (const r of byId) {
            if (r.bookTitle !== newTitle) {
                await db.calendar.update(r.id, { bookTitle: newTitle, updatedAt: now });
            }
        }
    }

    // Календарь: старые записи без bookId — привязываем и обновляем название
    if (oldTitle) {
        const byTitle = await db.calendar.where('bookTitle').equals(oldTitle).toArray();
        for (const r of byTitle) {
            if (!r.bookId || r.bookId === bookId) {
                await db.calendar.update(r.id, {
                    bookId: bookId || r.bookId || '',
                    bookTitle: newTitle,
                    updatedAt: now
                });
            }
        }
    }

    // Коллекции: заменяем старые текстовые записи на id книги
    const cols = await db.collections.toArray();
    for (const c of cols) {
        if (!Array.isArray(c.books)) continue;
        let changed = false;
        const newBooks = c.books.map(entry => {
            if (oldTitle && entry === oldTitle) { changed = true; return bookId; }
            return entry;
        });
        if (changed) await db.collections.update(c.id, { books: newBooks, updatedAt: now });
    }
}

// ============================================================
// ОБЁРТКИ ДЛЯ UI (весь доступ к данным — через db.js)
// ============================================================

async function getWishlistById(id) {
    const w = id ? await db.wishlists.get(id) : null;
    return (w && !w.deleted) ? w : null;
}
async function createWishlistRecord(name) {
    const record = { id: generateUUID(), name, books: [], completed: [], updatedAt: Date.now() };
    await db.wishlists.add(record);
    return record.id;
}
async function saveWishlistRecord(list) {
    if (!list || !list.id) return;
    list.updatedAt = Date.now();
    await db.wishlists.put(list);
}

async function getCollectionById(id) {
    const c = id ? await db.collections.get(id) : null;
    return (c && !c.deleted) ? c : null;
}
async function createCollectionRecord(name) {
    const record = { id: generateUUID(), name, books: [], updatedAt: Date.now() };
    await db.collections.add(record);
    return record.id;
}
async function saveCollectionRecord(col) {
    if (!col || !col.id) return;
    col.updatedAt = Date.now();
    await db.collections.put(col);
}

// Обновляет поля книги и её updatedAt (единая точка записи из UI).
async function updateBookRecord(id, changes) {
    if (!id) return;
    await db.books.update(id, { ...changes, updatedAt: Date.now() });
}

// Перемещает книги между шкафами/слотами в одной транзакции.
// moves: [{ id, cabinet, slot }]
async function moveBookRecords(moves) {
    if (!Array.isArray(moves) || moves.length === 0) return;
    await db.transaction('rw', db.books, async () => {
        for (const m of moves) {
            if (!m || !m.id) continue;
            await db.books.update(m.id, { cabinet: m.cabinet, slot: m.slot, updatedAt: Date.now() });
        }
    });
}
