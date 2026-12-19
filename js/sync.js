// js/sync.js
// ============================================================
// Движок синхронизации с прогресс-баром и tombstone-календарём
// ============================================================

let isSyncing = false;

// Кэш результата проверки наличия колонки book_id в таблице calendar (один раз за сессию).
let _calendarHasBookId = null;

// Кэш проверки наличия колонок nickname/avatar в user_settings (один раз за сессию).
// Если колонок нет, не шлём заведомо неудачный upsert при каждой синхронизации.
let _settingsHasProfileColumns = null;

function toDbBook(b, userId) {
    return {
        id: b.id, user_id: userId, cabinet: b.cabinet || 'reading', slot: b.slot || 0,
        title: b.title || 'Без названия', author: b.author || 'Неизвестен',
        color: b.color || '#fcfaf5', pattern: b.pattern || '', cover: b.cover || '',
        spine_image: b.spineImage || '', rating: b.rating || 0,
        genres: Array.isArray(b.genres) ? b.genres : [], tags: Array.isArray(b.tags) ? b.tags : [],
        series: b.series || '', subseries: b.subseries || '', volume: b.volume || 0,
        year: b.year || '', country: b.country || '', format: b.format || '',
        start_date: b.startDate || '', end_date: b.endDate || '', annotation: b.annotation || '',
        summary: b.summary || '', timeline: b.timeline || '', world_map: b.worldMap || '',
        impressions: b.impressions || [], quotes: b.quotes || [],
        characters: b.characters || [], terms: b.terms || [],
        daily_progress: b.dailyProgress || {},
        created_at: b.createdAt ? new Date(b.createdAt).toISOString() : new Date().toISOString(),
        updated_at: b.updatedAt ? new Date(b.updatedAt).toISOString() : new Date().toISOString()
    };
}

function fromDbBook(r) {
    return {
        id: r.id, cabinet: r.cabinet, slot: r.slot, title: r.title, author: r.author,
        color: r.color, pattern: r.pattern, cover: r.cover, spineImage: r.spine_image,
        rating: r.rating, genres: r.genres || [], tags: r.tags || [],
        series: r.series, subseries: r.subseries, volume: r.volume, year: r.year,
        country: r.country, format: r.format, startDate: r.start_date, endDate: r.end_date,
        annotation: r.annotation, summary: r.summary, timeline: r.timeline, worldMap: r.world_map,
        impressions: r.impressions || [], quotes: r.quotes || [],
        characters: r.characters || [], terms: r.terms || [],
        dailyProgress: r.daily_progress || {},
        createdAt: r.created_at ? new Date(r.created_at).getTime() : Date.now(),
        updatedAt: r.updated_at ? new Date(r.updated_at).getTime() : Date.now()
    };
}

// Время облачной записи с учётом tombstone-метки: сравниваем по более позднему
// из updated_at и deleted_at (иначе удаление «проиграет» старой правке).
function remoteTimestamp(r) {
    if (!r) return 0;
    const u = r.updated_at ? new Date(r.updated_at).getTime() : 0;
    const d = r.deleted_at ? new Date(r.deleted_at).getTime() : 0;
    return Math.max(u, d);
}

async function syncAll() {
    if (!currentUser || !navigator.onLine || isSyncing) return;
    isSyncing = true;

    try {
        const userId = currentUser.id;

        try { await syncBooks(userId); } catch(e) { console.error('Ошибка книг:', e); }
        try { await syncCalendar(userId); } catch(e) { console.error('Ошибка календаря:', e); }
        try { await syncCollections(userId); } catch(e) { console.error('Ошибка коллекций:', e); }
        try { await syncWishlists(userId); } catch(e) { console.error('Ошибка списков:', e); }
        try { await syncSettings(userId); } catch(e) { console.error('Ошибка настроек:', e); }
    } catch (err) {
        console.error('Критическая ошибка:', err);
    } finally {
        isSyncing = false;
    }
}

async function syncBooks(userId) {
    const { data: remoteBooks, error: pullError } = await supabaseClient.from('books').select('*').eq('user_id', userId);
    if (pullError) throw pullError;

    const localBooks = await db.books.toArray(); // включает tombstone-записи (deleted: true)
    const localMap = new Map(localBooks.map(l => [l.id, l]));
    const remoteMap = new Map(remoteBooks.map(r => [r.id, r]));

    // 1. Локальные tombstone: помечаем строку в облаке deleted_at (физически НЕ
    // удаляем), чтобы удаление дошло до других устройств. Локально стираем только
    // после успешной записи в облако — при отсутствии сети повторим позже.
    const tombstones = localBooks.filter(t => t.deleted);
    for (let i = 0; i < tombstones.length; i += 25) {
        const chunk = tombstones.slice(i, i + 25);
        const payload = chunk.map(t => {
            const rec = toDbBook(t, userId);
            const ts = new Date(t.updatedAt || Date.now()).toISOString();
            rec.deleted_at = ts;
            rec.updated_at = ts;
            return rec;
        });
        const { error } = await supabaseClient.from('books').upsert(payload, { onConflict: 'id' });
        if (error) { console.warn('Не удалось пометить удаление книги в облаке:', error.message); continue; }
        for (const t of chunk) await db.books.delete(t.id);
    }

    // 2. Скачиваем облачные изменения. Облачный tombstone удаляет локальную
    // запись, если она не новее метки удаления (иначе локальная правка побеждает).
    const removedByRemote = new Set();
    for (const rBook of remoteBooks) {
        const lBook = localMap.get(rBook.id);
        const rTime = remoteTimestamp(rBook);
        if (rBook.deleted_at) {
            if (lBook && !lBook.deleted && (lBook.updatedAt || 0) > rTime) continue;
            if (lBook) { await db.books.delete(rBook.id); removedByRemote.add(rBook.id); }
            continue;
        }
        if (lBook && lBook.deleted) continue; // не воскрешаем удалённую книгу
        const lTime = lBook ? (lBook.updatedAt || 0) : 0;
        if (!lBook || rTime > lTime) await db.books.put(fromDbBook(rBook));
    }

    // 3. Отправляем локальные изменения (tombstone уже обработаны в шаге 1).
    const booksToUpload = [];
    for (const lBook of localBooks) {
        if (lBook.deleted) continue;
        if (removedByRemote.has(lBook.id)) continue; // удалено облачным tombstone
        const rBook = remoteMap.get(lBook.id);
        const rTime = remoteTimestamp(rBook);
        const lTime = lBook.updatedAt || 0;
        if (!rBook || lTime > rTime) {
            const rec = toDbBook(lBook, userId);
            rec.deleted_at = null; // снимаем облачный tombstone, если он был
            booksToUpload.push(rec);
        }
    }

    if (booksToUpload.length > 0) {
        for (let i = 0; i < booksToUpload.length; i += 50) {
            const { error } = await supabaseClient.from('books').upsert(booksToUpload.slice(i, i + 50), { onConflict: 'id' });
            if (error) throw error;
        }
    }
}

async function syncCalendar(userId) {
    const { data: remote, error } = await supabaseClient.from('calendar').select('*').eq('user_id', userId);
    if (error) throw error;

    const local = await db.calendar.toArray(); // включает tombstone-записи
    const localById = new Map(local.map(l => [l.id, l]));

    // 1. Локальные tombstone → deleted_at в облаке (физически не удаляем),
    // чтобы удаление распространялось на другие устройства.
    const tombstoneList = local.filter(l => l.deleted);
    for (let i = 0; i < tombstoneList.length; i += 25) {
        const chunk = tombstoneList.slice(i, i + 25);
        const results = await Promise.all(chunk.map(t => {
            const ts = new Date(t.updatedAt || Date.now()).toISOString();
            return supabaseClient.from('calendar')
                .update({ deleted: true, deleted_at: ts, updated_at: ts })
                .eq('id', t.id).eq('user_id', userId);
        }));
        for (let j = 0; j < chunk.length; j++) {
            if (!results[j].error) await db.calendar.delete(chunk[j].id);
        }
    }

    // Проверяем наличие колонки book_id один раз за сессию (миграция могла ещё не выполняться).
    if (_calendarHasBookId === null) {
        const probe = await supabaseClient.from('calendar').select('book_id').limit(1);
        _calendarHasBookId = !probe.error;
    }
    const useBookId = _calendarHasBookId;

    const localBooks = await db.books.toArray();
    const bookById = new Map(localBooks.map(b => [b.id, b]));
    // Tombstone-книги не индексируем по названию: иначе запись календаря,
    // оставшаяся без book_id, «прилипнет» к удалённой книге и не будет находиться.
    const idByTitle = new Map();
    localBooks.forEach(b => { if (!b.deleted && b.title) idByTitle.set(b.title, b.id); });

    // Индексы «живых» локальных записей по ключу «дата|id» и «дата|название».
    const aliveLocal = await db.calendar.filter(x => !x.deleted).toArray();
    const localByIdKey = new Map();
    const localByTitleKey = new Map();
    aliveLocal.forEach(x => {
        if (x.bookId) localByIdKey.set(`${x.date}|${x.bookId}`, x);
        localByTitleKey.set(`${x.date}|${x.bookTitle}`, x);
    });
    const findLocal = (r) => {
        if (r.book_id) {
            const m = localByIdKey.get(`${r.date}|${r.book_id}`);
            if (m) return m;
        }
        return localByTitleKey.get(`${r.date}|${r.book_title}`);
    };

    // 2. Скачиваем/обновляем из облака; облачный tombstone удаляет локальную
    // запись, если она не новее метки удаления.
    for (const r of remote) {
        const rTime = remoteTimestamp(r);
        const isTombstone = !!r.deleted || !!r.deleted_at;
        if (isTombstone) {
            const l = localById.get(r.id);
            if (l && !l.deleted && (l.updatedAt || 0) > rTime) continue;
            if (l) await db.calendar.delete(r.id);
            continue;
        }
        const bookId = r.book_id || idByTitle.get(r.book_title) || '';
        const l = findLocal(r);
        if (!l) {
            await db.calendar.add({
                id: r.id || generateUUID(), date: r.date,
                bookId, bookTitle: r.book_title || '',
                updatedAt: rTime || Date.now(), deleted: false
            });
        } else if (rTime > l.updatedAt) {
            const updates = { updatedAt: rTime };
            if (bookId) updates.bookId = bookId;
            // Переименование книги на другом устройстве должно доехать и до названия
            // в записи календаря (раньше обновлялся только bookId).
            if (r.book_title && r.book_title !== l.bookTitle) updates.bookTitle = r.book_title;
            await db.calendar.update(l.id, updates);
        }
    }

    // 3. Отправляем локальные изменения (tombstone уже обработаны в шаге 1).
    // ВАЖНО: не используем upsert с onConflict по (user_id,date,book_title),
    // чтобы не зависеть от наличия составного уникального ключа в базе.
    // Есть запись в облаке — обновляем её по id; нет — вставляем новую.
    const updatedLocal = await db.calendar.filter(x => !x.deleted).toArray();
    const remoteByIdKey = new Map();
    const remoteByTitleKey = new Map();
    remote.forEach(r => {
        if (r.book_id) remoteByIdKey.set(`${r.date}|${r.book_id}`, r);
        remoteByTitleKey.set(`${r.date}|${r.book_title}`, r);
    });
    const findRemote = (l) => {
        if (useBookId && l.bookId) {
            const m = remoteByIdKey.get(`${l.date}|${l.bookId}`);
            if (m) return m;
        }
        return remoteByTitleKey.get(`${l.date}|${l.bookTitle}`) || null;
    };
    const toInsert = [];
    const toUpdate = [];

    for (const l of updatedLocal) {
        const r = findRemote(l);
        const title = l.bookTitle || (l.bookId && bookById.get(l.bookId) ? bookById.get(l.bookId).title : '') || 'Без названия';
        const payload = {
            user_id: userId, date: l.date, book_title: title,
            book_id: l.bookId || null,
            deleted: false,
            deleted_at: null,
            updated_at: new Date(l.updatedAt).toISOString()
        };
        if (!useBookId) delete payload.book_id;

        if (!r) {
            toInsert.push(payload);
        } else {
            const rTime = remoteTimestamp(r);
            // Обновляем, если локальная запись новее, в облаке ещё нет book_id,
            // либо облачная запись помечена удалённой (нужно «оживить»).
            const needUpdate = l.updatedAt > rTime
                || (useBookId && l.bookId && r.book_id !== l.bookId)
                || !!r.deleted || !!r.deleted_at;
            if (needUpdate) toUpdate.push({ id: r.id, payload });
        }
    }

    // Обновления выполняем параллельно батчами — вместо «лестницы» последовательных запросов.
    for (let i = 0; i < toUpdate.length; i += 25) {
        const chunk = toUpdate.slice(i, i + 25);
        const results = await Promise.all(
            chunk.map(u => supabaseClient.from('calendar').update(u.payload).eq('id', u.id))
        );
        const failed = results.find(res => res.error);
        if (failed) throw failed.error;
    }

    if (toInsert.length > 0) {
        for (let i = 0; i < toInsert.length; i += 50) {
            const chunk = toInsert.slice(i, i + 50);
            const { error: insErr } = await supabaseClient.from('calendar').insert(chunk);
            if (insErr) throw insErr;
        }
    }
}

async function syncCollections(userId) {
    const { data: remote, error } = await supabaseClient.from('collections').select('*').eq('user_id', userId);
    if (error) throw error;

    const local = await db.collections.toArray(); // включает tombstone-записи
    const localById = new Map(local.map(l => [l.id, l]));

    // 1. Tombstone → deleted_at в облаке (без физического удаления), чтобы
    // удаление коллекции дошло до других устройств.
    const tombstoneList = local.filter(l => l.deleted);
    for (let i = 0; i < tombstoneList.length; i += 25) {
        const chunk = tombstoneList.slice(i, i + 25);
        const payload = chunk.map(t => {
            const ts = new Date(t.updatedAt || Date.now()).toISOString();
            return {
                id: t.id, user_id: userId, name: t.name || '',
                books: Array.isArray(t.books) ? t.books : [],
                updated_at: ts, deleted_at: ts
            };
        });
        const { error: upErr } = await supabaseClient.from('collections').upsert(payload, { onConflict: 'id' });
        if (upErr) { console.warn('Не удалось пометить удаление коллекции:', upErr.message); continue; }
        for (const t of chunk) await db.collections.delete(t.id);
    }

    const aliveLocal = await db.collections.filter(l => !l.deleted).toArray();
    const localBooks = await db.books.toArray();
    // Tombstone-книги не индексируем: иначе книги коллекции «прилипнут» к
    // удалённым записям и будут показываться как «Книга недоступна».
    const aliveBooks = localBooks.filter(b => !b.deleted);
    const bookIds = new Set(aliveBooks.map(b => b.id));
    const idByTitle = new Map();
    aliveBooks.forEach(b => { if (b.title) idByTitle.set(b.title, b.id); });
    const toIds = (arr) => (arr || []).map(e => bookIds.has(e) ? e : (idByTitle.get(e) || e));
    const localMap = new Map(aliveLocal.map(l => [l.id, l]));
    const remoteMap = new Map(remote.map(r => [r.id, r]));
    const toUpload = [];
    const removedByRemote = new Set();

    for (const r of remote) {
        const rTime = remoteTimestamp(r);
        if (r.deleted_at) {
            const l = localById.get(r.id);
            if (l && !l.deleted && (l.updatedAt || 0) > rTime) continue;
            if (l) { await db.collections.delete(r.id); removedByRemote.add(r.id); }
            continue;
        }
        // Локальный tombstone не перезаписываем живой облачной записью (как в книгах):
        // иначе удаление офлайн может «воскреснуть», если выгрузка tombstone не удалась.
        const existing = localById.get(r.id);
        if (existing && existing.deleted) continue;
        const l = localMap.get(r.id);
        if (!l || rTime > l.updatedAt) await db.collections.put({ id: r.id, name: r.name, books: toIds(r.books), updatedAt: rTime, deleted: false });
    }

    for (const l of aliveLocal) {
        if (removedByRemote.has(l.id)) continue; // удалено облачным tombstone
        const r = remoteMap.get(l.id);
        const rTime = remoteTimestamp(r);
        if (!r || l.updatedAt > rTime) {
            toUpload.push({
                id: l.id, user_id: userId, name: l.name, books: l.books,
                updated_at: new Date(l.updatedAt || Date.now()).toISOString(), deleted_at: null
            });
        }
    }

    if (toUpload.length > 0) {
        const { error } = await supabaseClient.from('collections').upsert(toUpload, { onConflict: 'id' });
        if (error) throw error;
    }
}

async function syncWishlists(userId) {
    const { data: remote, error } = await supabaseClient.from('wishlists').select('*').eq('user_id', userId);
    if (error) throw error;

    const local = await db.wishlists.toArray(); // включает tombstone-записи
    const localById = new Map(local.map(l => [l.id, l]));

    // 1. Tombstone → deleted_at в облаке (без физического удаления).
    const tombstoneList = local.filter(l => l.deleted);
    for (let i = 0; i < tombstoneList.length; i += 25) {
        const chunk = tombstoneList.slice(i, i + 25);
        const payload = chunk.map(t => {
            const ts = new Date(t.updatedAt || Date.now()).toISOString();
            return {
                id: t.id, user_id: userId, name: t.name || '',
                books: Array.isArray(t.books) ? t.books : [],
                completed: Array.isArray(t.completed) ? t.completed : [],
                updated_at: ts, deleted_at: ts
            };
        });
        const { error: upErr } = await supabaseClient.from('wishlists').upsert(payload, { onConflict: 'id' });
        if (upErr) { console.warn('Не удалось пометить удаление списка:', upErr.message); continue; }
        for (const t of chunk) await db.wishlists.delete(t.id);
    }

    const aliveLocal = await db.wishlists.filter(l => !l.deleted).toArray();
    const localMap = new Map(aliveLocal.map(l => [l.id, l]));
    const remoteMap = new Map(remote.map(r => [r.id, r]));
    const toUpload = [];
    const removedByRemote = new Set();

    for (const r of remote) {
        const rTime = remoteTimestamp(r);
        if (r.deleted_at) {
            const l = localById.get(r.id);
            if (l && !l.deleted && (l.updatedAt || 0) > rTime) continue;
            if (l) { await db.wishlists.delete(r.id); removedByRemote.add(r.id); }
            continue;
        }
        // Локальный tombstone не перезаписываем живой облачной записью.
        const existing = localById.get(r.id);
        if (existing && existing.deleted) continue;
        const l = localMap.get(r.id);
        if (!l || rTime > l.updatedAt) await db.wishlists.put({ id: r.id, name: r.name, books: r.books || [], completed: r.completed || [], updatedAt: rTime, deleted: false });
    }

    for (const l of aliveLocal) {
        if (removedByRemote.has(l.id)) continue; // удалено облачным tombstone
        const r = remoteMap.get(l.id);
        const rTime = remoteTimestamp(r);
        if (!r || l.updatedAt > rTime) {
            toUpload.push({
                id: l.id, user_id: userId, name: l.name, books: l.books, completed: l.completed,
                updated_at: new Date(l.updatedAt || Date.now()).toISOString(), deleted_at: null
            });
        }
    }

    if (toUpload.length > 0) {
        const { error } = await supabaseClient.from('wishlists').upsert(toUpload, { onConflict: 'id' });
        if (error) throw error;
    }

    // Объединяем дубликаты списков с одинаковым названием (баг: копии «Хочу купить»).
    await dedupeWishlistsByName();
    // Дефолтный список создаём только после синхронизации и только если списков
    // ещё не было (в т.ч. в облаке). Удалённый пользователем список не воскрешаем.
    await ensureDefaultWishlist(Array.isArray(remote) && remote.length > 0);
}

// Объединяет списки желаний с одинаковым названием в один: сохраняет список с
// детерминированным id (дефолтный) либо самый ранний, переносит в него книги из
// дубликатов, а сами дубликаты помечает удалёнными (tombstone). Облачные копии
// удалит шаг обработки tombstone при следующей синхронизации, локально они скрыты.
async function dedupeWishlistsByName() {
    const lists = await db.wishlists.filter(w => !w.deleted).toArray();
    if (lists.length < 2) return;

    const groups = new Map();
    for (const l of lists) {
        const key = (l.name || '').trim();
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(l);
    }

    for (const group of groups.values()) {
        if (group.length < 2) continue;
        // Приоритет хранимого списка: дефолтный по id, иначе — самый ранний.
        group.sort((a, b) => {
            if (a.id === DEFAULT_WISHLIST_ID) return -1;
            if (b.id === DEFAULT_WISHLIST_ID) return 1;
            return (a.updatedAt || 0) - (b.updatedAt || 0);
        });
        const keeper = group[0];
        const books = Array.isArray(keeper.books) ? [...keeper.books] : [];
        const completed = Array.isArray(keeper.completed) ? [...keeper.completed] : [];
        const bookIds = new Set(books.map(b => b && b.id));
        const completedIds = new Set(completed.map(b => b && b.id));

        for (const dup of group.slice(1)) {
            (Array.isArray(dup.books) ? dup.books : []).forEach(b => {
                if (b && b.id && !bookIds.has(b.id)) { books.push(b); bookIds.add(b.id); }
            });
            (Array.isArray(dup.completed) ? dup.completed : []).forEach(b => {
                if (b && b.id && !completedIds.has(b.id)) { completed.push(b); completedIds.add(b.id); }
            });
        }

        keeper.books = books;
        keeper.completed = completed;
        keeper.updatedAt = Date.now();
        await db.wishlists.put(keeper);

        for (const dup of group.slice(1)) {
            await deleteWishlistFromCloud(dup.id);
            await deleteWishlistRecord(dup.id);
        }
    }
}

async function syncSettings(userId) {
    const { data: remote, error } = await supabaseClient.from('user_settings').select('*').eq('user_id', userId).maybeSingle();
    let themeChanged = false;
    let goalChanged = false;
    let profileChanged = false;

    if (error) { console.warn('Ошибка настроек:', error.message); }
    else if (remote) {
        // goal_books может быть null: раньше в localStorage попадала строка "null".
        if (remote.goal_books !== undefined && remote.goal_books !== null) {
            const localTime = parseInt(localStorage.getItem('goalUpdatedAt') || '0');
            if (Date.now() - localTime > 5000) {
                if (String(remote.goal_books) !== localStorage.getItem('readingGoal')) goalChanged = true;
                localStorage.setItem('readingGoal', String(remote.goal_books));
            }
        }
        if (remote.theme) {
            const localTime = parseInt(localStorage.getItem('themeUpdatedAt') || '0');
            if (Date.now() - localTime > 5000) {
                if (remote.theme !== localStorage.getItem('theme')) themeChanged = true;
                localStorage.setItem('theme', remote.theme);
            }
        }
        // Никнейм и аватар (колонки могут отсутствовать в облаке — тогда undefined).
        if (remote.nickname !== undefined) {
            const localTime = parseInt(localStorage.getItem('nicknameUpdatedAt') || '0');
            if (Date.now() - localTime > 5000) {
                if ((remote.nickname || '') !== (localStorage.getItem('nickname') || '')) profileChanged = true;
                localStorage.setItem('nickname', remote.nickname || '');
            }
        }
        if (remote.avatar !== undefined) {
            const localTime = parseInt(localStorage.getItem('avatarUpdatedAt') || '0');
            if (Date.now() - localTime > 5000) {
                if ((remote.avatar || '') !== (localStorage.getItem('avatar') || '')) profileChanged = true;
                localStorage.setItem('avatar', remote.avatar || '');
            }
        }
    }

    // Применяем полученные из облака настройки к интерфейсу сразу,
    // иначе тема и цель обновятся только после перезагрузки страницы.
    if (themeChanged && typeof loadTheme === 'function') loadTheme();
    if (goalChanged && typeof state !== 'undefined' && state.currentPage === 'stats' && typeof renderStats === 'function') renderStats();
    if (profileChanged && typeof state !== 'undefined' && state.currentPage === 'home' && typeof renderHome === 'function') renderHome();

    const goal = parseInt(localStorage.getItem('readingGoal')) || 0;
    const theme = localStorage.getItem('theme') || 'light';
    const nickname = localStorage.getItem('nickname') || '';
    const avatar = localStorage.getItem('avatar') || '';

    // Не пишем в облако, если значения не изменились — иначе upsert
    // выполняется при каждой синхронизации без необходимости.
    // Если колонок профиля в облаке нет, сравнение по ним пропускаем.
    const profileMatch = _settingsHasProfileColumns === false
        || ((remote?.nickname ?? '') === nickname && (remote?.avatar ?? '') === avatar);
    if (remote && remote.goal_books === goal && remote.theme === theme && profileMatch) return;

    const basePayload = { user_id: userId, goal_books: goal, theme: theme };
    const includeProfile = _settingsHasProfileColumns !== false;
    const { error: upErr } = await supabaseClient.from('user_settings')
        .upsert(includeProfile ? { ...basePayload, nickname: nickname, avatar: avatar } : basePayload, { onConflict: 'user_id' });
    // Если колонок nickname/avatar ещё нет в облаке — запоминаем это и сохраняем
    // только базовые настройки, чтобы не слать неудачный запрос каждый раз.
    if (upErr && includeProfile) {
        const { error: baseErr } = await supabaseClient.from('user_settings').upsert(basePayload, { onConflict: 'user_id' });
        if (!baseErr) _settingsHasProfileColumns = false;
    } else if (!upErr && includeProfile) {
        _settingsHasProfileColumns = true;
    }
}

// Приводит облако в соответствие с локальной базой после импорта резервной копии.
// Импорт заменяет библиотеку локально, но без этого шага syncAll() снова
// скачал бы из Supabase книги, которых нет в импортированном файле.
async function replaceCloudDataWithLocal() {
    if (typeof currentUser === 'undefined' || !currentUser || !isOnline()) return;
    const userId = currentUser.id;
    const chunkSize = 100;

    const removeMissing = async (table, localIds) => {
        const { data: remote, error } = await supabaseClient.from(table).select('id').eq('user_id', userId);
        if (error) { console.warn(`Не удалось прочитать ${table}:`, error.message); return; }
        const localSet = new Set((localIds || []).filter(Boolean));
        const toDelete = (remote || []).map(r => r.id).filter(id => !localSet.has(id));
        for (let i = 0; i < toDelete.length; i += chunkSize) {
            const chunk = toDelete.slice(i, i + chunkSize);
            const { error: delErr } = await supabaseClient.from(table).delete().eq('user_id', userId).in('id', chunk);
            if (delErr) console.warn(`Не удалось очистить ${table}:`, delErr.message);
        }
    };

    const [books, calendar, collections, wishlists] = await Promise.all([
        db.books.toArray(), db.calendar.toArray(), db.collections.toArray(), db.wishlists.toArray()
    ]);

    await removeMissing('books', books.map(b => b.id));
    await removeMissing('calendar', calendar.map(r => r.id));
    await removeMissing('collections', collections.map(c => c.id));
    await removeMissing('wishlists', wishlists.map(w => w.id));
}

// Помечает книгу удалённой в облаке (deleted_at), а не стирает строку:
// иначе другое устройство при синхронизации загрузит книгу обратно.
async function deleteBookFromCloud(id) {
    if (!id) return;
    if (typeof currentUser === 'undefined' || !currentUser || !navigator.onLine) return;
    try {
        const local = await db.books.get(id);
        const ts = new Date().toISOString();
        if (local) {
            const rec = toDbBook(local, currentUser.id);
            rec.deleted_at = ts;
            rec.updated_at = ts;
            const { error } = await supabaseClient.from('books').upsert(rec, { onConflict: 'id' });
            if (error) console.warn('Не удалось пометить удаление книги в облаке:', error.message);
            return;
        }
        const { error } = await supabaseClient.from('books').delete().eq('id', id).eq('user_id', currentUser.id);
        if (error) console.warn('Не удалось удалить книгу из облака:', error.message);
    } catch (e) {
        console.warn('Ошибка удаления книги из облака:', e);
    }
}

// Помечает коллекцию удалённой в облаке (deleted_at).
async function deleteCollectionFromCloud(id) {
    if (!id) return;
    if (typeof currentUser === 'undefined' || !currentUser || !navigator.onLine) return;
    try {
        const local = await db.collections.get(id);
        const ts = new Date().toISOString();
        if (local) {
            const { error } = await supabaseClient.from('collections').upsert({
                id, user_id: currentUser.id, name: local.name || '',
                books: Array.isArray(local.books) ? local.books : [],
                updated_at: ts, deleted_at: ts
            }, { onConflict: 'id' });
            if (error) console.warn('Не удалось пометить удаление коллекции в облаке:', error.message);
            return;
        }
        const { error } = await supabaseClient.from('collections').delete().eq('id', id).eq('user_id', currentUser.id);
        if (error) console.warn('Не удалось удалить коллекцию из облака:', error.message);
    } catch (e) {
        console.warn('Ошибка удаления коллекции из облака:', e);
    }
}

// Помечает список желаний удалённым в облаке (deleted_at).
async function deleteWishlistFromCloud(id) {
    if (!id) return;
    if (typeof currentUser === 'undefined' || !currentUser || !navigator.onLine) return;
    try {
        const local = await db.wishlists.get(id);
        const ts = new Date().toISOString();
        if (local) {
            const { error } = await supabaseClient.from('wishlists').upsert({
                id, user_id: currentUser.id, name: local.name || '',
                books: Array.isArray(local.books) ? local.books : [],
                completed: Array.isArray(local.completed) ? local.completed : [],
                updated_at: ts, deleted_at: ts
            }, { onConflict: 'id' });
            if (error) console.warn('Не удалось пометить удаление списка в облаке:', error.message);
            return;
        }
        const { error } = await supabaseClient.from('wishlists').delete().eq('id', id).eq('user_id', currentUser.id);
        if (error) console.warn('Не удалось удалить список из облака:', error.message);
    } catch (e) {
        console.warn('Ошибка удаления списка из облака:', e);
    }
}

window.addEventListener('online', () => { if (typeof syncAll === 'function') syncAll(); });
