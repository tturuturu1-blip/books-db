// js/sync.js
// ============================================================
// Движок синхронизации с прогресс-баром и tombstone-календарём
// ============================================================

let isSyncing = false;

// Кэш результата проверки наличия колонки book_id в таблице calendar (один раз за сессию).
let _calendarHasBookId = null;

// Функция для отправки события прогресса
function emitSyncProgress(percent, text) {
    document.dispatchEvent(new CustomEvent('syncProgress', { detail: { percent, text } }));
}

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

async function syncAll() {
    if (!currentUser || !navigator.onLine || isSyncing) return;
    isSyncing = true;
    
    emitSyncProgress(5, 'Запуск...');
    
    try {
        const userId = currentUser.id;
        
        try { await syncBooks(userId); } catch(e) { console.error('Ошибка книг:', e); }
        emitSyncProgress(40, 'Календарь...');
        
        try { await syncCalendar(userId); } catch(e) { console.error('Ошибка календаря:', e); }
        emitSyncProgress(60, 'Коллекции...');
        
        try { await syncCollections(userId); } catch(e) { console.error('Ошибка коллекций:', e); }
        emitSyncProgress(75, 'Списки...');
        
        try { await syncWishlists(userId); } catch(e) { console.error('Ошибка списков:', e); }
        emitSyncProgress(90, 'Настройки...');
        
        try { await syncSettings(userId); } catch(e) { console.error('Ошибка настроек:', e); }
        
        emitSyncProgress(100, 'Готово');
    } catch (err) {
        console.error('Критическая ошибка:', err);
        emitSyncProgress(0, 'Ошибка');
    } finally {
        isSyncing = false;
    }
}

async function syncBooks(userId) {
    const { data: remoteBooks, error: pullError } = await supabaseClient.from('books').select('*').eq('user_id', userId);
    if (pullError) throw pullError;

    const localBooks = await db.books.toArray();
    const remoteMap = new Map(remoteBooks.map(r => [r.id, r]));
    const localMap = new Map(localBooks.map(l => [l.id, l]));

    // Скачиваем
    for (const rBook of remoteBooks) {
        const lBook = localMap.get(rBook.id);
        const rTime = rBook.updated_at ? new Date(rBook.updated_at).getTime() : 0;
        const lTime = lBook ? lBook.updatedAt : 0;
        if (!lBook || rTime > lTime) await db.books.put(fromDbBook(rBook));
    }

    // Отправляем
    const booksToUpload = [];
    for (const lBook of localBooks) {
        const rBook = remoteMap.get(lBook.id);
        const rTime = rBook && rBook.updated_at ? new Date(rBook.updated_at).getTime() : 0;
        const lTime = lBook.updatedAt || 0;
        if (!rBook || lTime > rTime) booksToUpload.push(toDbBook(lBook, userId));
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

    const local = await db.calendar.toArray();
    
    // Проверяем наличие колонки book_id один раз за сессию (миграция могла ещё не выполняться).
    if (_calendarHasBookId === null) {
        const probe = await supabaseClient.from('calendar').select('book_id').limit(1);
        _calendarHasBookId = !probe.error;
    }
    const useBookId = _calendarHasBookId;

    const localBooks = await db.books.toArray();
    const bookById = new Map(localBooks.map(b => [b.id, b]));
    const idByTitle = new Map();
    localBooks.forEach(b => { if (b.title) idByTitle.set(b.title, b.id); });

    const findLocal = (r) => {
        if (r.book_id) {
            const m = local.find(x => x.date === r.date && x.bookId === r.book_id);
            if (m) return m;
        }
        return local.find(x => x.date === r.date && x.bookTitle === r.book_title);
    };

    // 1. Скачиваем/Обновляем из облака
    for (const r of remote) {
        const bookId = r.book_id || idByTitle.get(r.book_title) || '';
        const l = findLocal(r);
        
        if (!l) {
            // Нет локально - добавляем
            await db.calendar.add({
                id: r.id || generateUUID(), date: r.date,
                bookId, bookTitle: r.book_title || '',
                updatedAt: r.updated_at ? new Date(r.updated_at).getTime() : Date.now(), deleted: !!r.deleted
            });
        } else {
            // Есть локально - проверяем время и флаг удаления
            const rTime = r.updated_at ? new Date(r.updated_at).getTime() : 0;
            if (rTime > l.updatedAt) {
                await db.calendar.update(l.id, { deleted: !!r.deleted, bookId: bookId || l.bookId, updatedAt: rTime });
            }
        }
    }

    // 2. Отправляем локальные изменения.
    // ВАЖНО: не используем upsert с onConflict по (user_id,date,book_title),
    // чтобы не зависеть от наличия составного уникального ключа в базе.
    // Есть запись в облаке — обновляем её по id; нет — вставляем новую.
    const updatedLocal = await db.calendar.toArray();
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
            deleted: l.deleted, updated_at: new Date(l.updatedAt).toISOString()
        };
        if (!useBookId) delete payload.book_id;
        
        if (!r) {
            toInsert.push(payload);
        } else {
            const rTime = r.updated_at ? new Date(r.updated_at).getTime() : 0;
            // Обновляем, если локальная запись новее ИЛИ в облаке ещё нет book_id, а локально он есть
            const needUpdate = l.updatedAt > rTime || (useBookId && l.bookId && r.book_id !== l.bookId);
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

    const local = await db.collections.toArray();
    const localBooks = await db.books.toArray();
    const bookIds = new Set(localBooks.map(b => b.id));
    const idByTitle = new Map();
    localBooks.forEach(b => { if (b.title) idByTitle.set(b.title, b.id); });
    const toIds = (arr) => (arr || []).map(e => bookIds.has(e) ? e : (idByTitle.get(e) || e));
    const localMap = new Map(local.map(l => [l.id, l]));
    const remoteMap = new Map(remote.map(r => [r.id, r]));
    const toUpload = [];

    for (const r of remote) {
        const l = localMap.get(r.id);
        const rTime = r.updated_at ? new Date(r.updated_at).getTime() : 0;
        if (!l || rTime > l.updatedAt) await db.collections.put({ id: r.id, name: r.name, books: toIds(r.books), updatedAt: rTime });
    }

    for (const l of local) {
        const r = remoteMap.get(l.id);
        const rTime = r && r.updated_at ? new Date(r.updated_at).getTime() : 0;
        if (!r || l.updatedAt > rTime) {
            toUpload.push({ id: l.id, user_id: userId, name: l.name, books: l.books, updated_at: new Date(l.updatedAt || Date.now()).toISOString() });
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

    const local = await db.wishlists.toArray();
    const localMap = new Map(local.map(l => [l.id, l]));
    const remoteMap = new Map(remote.map(r => [r.id, r]));
    const toUpload = [];

    for (const r of remote) {
        const l = localMap.get(r.id);
        const rTime = r.updated_at ? new Date(r.updated_at).getTime() : 0;
        if (!l || rTime > l.updatedAt) await db.wishlists.put({ id: r.id, name: r.name, books: r.books || [], completed: r.completed || [], updatedAt: rTime });
    }

    for (const l of local) {
        const r = remoteMap.get(l.id);
        const rTime = r && r.updated_at ? new Date(r.updated_at).getTime() : 0;
        if (!r || l.updatedAt > rTime) {
            toUpload.push({ id: l.id, user_id: userId, name: l.name, books: l.books, completed: l.completed, updated_at: new Date(l.updatedAt || Date.now()).toISOString() });
        }
    }

    if (toUpload.length > 0) {
        const { error } = await supabaseClient.from('wishlists').upsert(toUpload, { onConflict: 'id' });
        if (error) throw error;
    }
}

async function syncSettings(userId) {
    const { data: remote, error } = await supabaseClient.from('user_settings').select('*').eq('user_id', userId).maybeSingle();
    let themeChanged = false;
    let goalChanged = false;

    if (error) { console.warn('Ошибка настроек:', error.message); }
    else if (remote) {
        if (remote.goal_books !== undefined) {
            const localTime = parseInt(localStorage.getItem('goalUpdatedAt') || '0');
            if (Date.now() - localTime > 5000) {
                if (String(remote.goal_books) !== localStorage.getItem('readingGoal')) goalChanged = true;
                localStorage.setItem('readingGoal', remote.goal_books);
            }
        }
        if (remote.theme) {
            const localTime = parseInt(localStorage.getItem('themeUpdatedAt') || '0');
            if (Date.now() - localTime > 5000) {
                if (remote.theme !== localStorage.getItem('theme')) themeChanged = true;
                localStorage.setItem('theme', remote.theme);
            }
        }
    }

    // Применяем полученные из облака настройки к интерфейсу сразу,
    // иначе тема и цель обновятся только после перезагрузки страницы.
    if (themeChanged && typeof loadTheme === 'function') loadTheme();
    if (goalChanged && typeof state !== 'undefined' && state.currentPage === 'stats' && typeof renderStats === 'function') renderStats();

    const goal = parseInt(localStorage.getItem('readingGoal')) || 0;
    const theme = localStorage.getItem('theme') || 'light';

    // Не пишем в облако, если значения не изменились — иначе upsert
    // выполняется при каждой синхронизации без необходимости.
    if (remote && remote.goal_books === goal && remote.theme === theme) return;

    await supabaseClient.from('user_settings').upsert({ user_id: userId, goal_books: goal, theme: theme }, { onConflict: 'user_id' });
}

// Удаляет книгу из облака. Нужно вызывать вместе с локальным удалением,
// иначе syncBooks() снова скачает книгу из Supabase и она появится в шкафу.
async function deleteBookFromCloud(id) {
    if (!id) return;
    if (typeof currentUser === 'undefined' || !currentUser || !navigator.onLine) return;
    try {
        const { error } = await supabaseClient.from('books').delete().eq('id', id).eq('user_id', currentUser.id);
        if (error) console.warn('Не удалось удалить книгу из облака:', error.message);
    } catch (e) {
        console.warn('Ошибка удаления книги из облака:', e);
    }
}

window.addEventListener('online', () => { if (typeof syncAll === 'function') syncAll(); });
