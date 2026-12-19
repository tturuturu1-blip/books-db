// js/app.js
// ============================================================

const state = {
    currentPage: 'library',
    libraryViewMode: 'shelves',
    isEditingDetails: false,
    library: { reading: [], read: [], planned: [], paused: [], dropped: [] },
    calendar: {},
    collections: [],
    wishlist: [],
    editContext: { category: null, index: null, bookId: null, isNew: false, isGrid: false, detailTarget: null, moveSource: null, editListTarget: null },
    progressContext: null,
    impressionContext: null,
    quoteContext: null,
    detailsOrigin: 'library',
    searchQuery: ''
};

const ICON_EDIT = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"></path></svg>`;
const ICON_SAVE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"></path><polyline points="17 21 17 13 7 13 7 21"></polyline><polyline points="7 3 7 8 15 8"></polyline></svg>`;

// Защита от повторного навешивания глобальных обработчиков (при повторном входе)
let _globalListenersBound = false;

let _authorCache = null, _genreCache = null, _tagCache = null;
function invalidateAuthorCache() { _authorCache = null; }
function invalidateGenreCache() { _genreCache = null; }
function invalidateTagsCache() { _tagCache = null; }

async function syncLibraryFromDb() {
    const library = { reading: [], read: [], planned: [], paused: [], dropped: [] };
    const books = await getAllBooks();
    const maxSlots = { reading: -1, read: -1, planned: -1, paused: -1, dropped: -1 };
    
    books.forEach(b => {
        if (maxSlots[b.cabinet] !== undefined && b.slot >= 0) {
            if (b.slot > maxSlots[b.cabinet]) maxSlots[b.cabinet] = b.slot;
        }
    });

    for (const cab of CABINETS) {
        let slotsNeeded = Math.ceil((maxSlots[cab] + 1) / TOTAL_SLOTS) * TOTAL_SLOTS;
        if (slotsNeeded === 0) slotsNeeded = TOTAL_SLOTS;
        if (maxSlots[cab] + 1 >= slotsNeeded) slotsNeeded += TOTAL_SLOTS;
        library[cab] = new Array(slotsNeeded).fill(null);
    }

    books.forEach(b => {
        if (library[b.cabinet] && b.slot >= 0 && b.slot < library[b.cabinet].length) {
            library[b.cabinet][b.slot] = b;
        }
    });
    state.library = library;
}

async function syncCalendarFromDb() {
    const entries = await getAllCalendar();
    const map = {};
    entries.forEach(e => { if (e && e.date && Array.isArray(e.books)) map[e.date] = e.books; });
    state.calendar = map;
}

async function syncCollectionsFromDb() { state.collections = await getCollections(); }
async function syncWishlistFromDb() { state.wishlist = await getWishlists(); }

async function syncAllFromDb() {
    // Выравниваем слоты до построения представления: если после скачивания из
    // облака у двух книг одного шкафа совпал slot, одна из них «затёрла» бы
    // другую в state.library. repairSlots() переносит лишние книги в свободные слоты.
    try { for (const cab of CABINETS) await repairSlots(cab); } catch (e) { console.error('Ошибка выравнивания слотов:', e); }
    await Promise.all([syncLibraryFromDb(), syncCalendarFromDb(), syncCollectionsFromDb(), syncWishlistFromDb()]);
    invalidateAuthorCache(); invalidateGenreCache(); invalidateTagsCache();
}

function getAllAuthors() {
    if (_authorCache) return _authorCache;
    const authors = new Set();
    for (const cab of CABINETS) for (const book of state.library[cab]) {
        if (!book || !book.author) continue;
        String(book.author).split(',').forEach(a => { const t = a.trim(); if (t) authors.add(t); });
    }
    _authorCache = Array.from(authors).sort((a, b) => a.localeCompare(b, 'ru'));
    return _authorCache;
}
function getAllGenres() {
    if (_genreCache) return _genreCache;
    const genres = new Set();
    for (const cab of CABINETS) for (const book of state.library[cab]) {
        if (!book || !Array.isArray(book.genres)) continue;
        book.genres.forEach(g => { if (g) genres.add(g); });
    }
    _genreCache = Array.from(genres).sort((a, b) => a.localeCompare(b, 'ru'));
    return _genreCache;
}
function getAllTags() {
    if (_tagCache) return _tagCache;
    const tags = new Set();
    for (const cab of CABINETS) for (const book of state.library[cab]) {
        if (!book || !Array.isArray(book.tags)) continue;
        book.tags.forEach(t => { if (t) tags.add(t); });
    }
    _tagCache = Array.from(tags).sort((a, b) => a.localeCompare(b, 'ru'));
    return _tagCache;
}
function findBookByTitleLocal(title) {
    if (!title) return null;
    for (const cab of CABINETS) {
        const slots = state.library[cab] || [];
        for (let i = 0; i < slots.length; i++) {
            if (slots[i] && slots[i].title === title) return { book: slots[i], category: cab, index: i };
        }
    }
    return null;
}

function findBookByIdLocal(id) {
    if (!id) return null;
    for (const cab of CABINETS) {
        const slots = state.library[cab] || [];
        for (let i = 0; i < slots.length; i++) {
            if (slots[i] && slots[i].id === id) return { book: slots[i], category: cab, index: i };
        }
    }
    return null;
}

// Разрешает запись календаря в книгу: сначала по внутреннему id, затем по названию (совместимость).
function resolveCalendarEntry(entry) {
    if (!entry) return null;
    if (typeof entry === 'string') return findBookByIdLocal(entry) || findBookByTitleLocal(entry);
    if (entry.bookId) {
        const byId = findBookByIdLocal(entry.bookId);
        if (byId) return byId;
    }
    if (entry.bookTitle) return findBookByTitleLocal(entry.bookTitle);
    return null;
}

async function initAppAfterAuth() {
    try { await initDb(); } catch (e) { console.error('Ошибка инициализации БД:', e); }
    try { await syncAllFromDb(); } catch (e) { console.error('Ошибка загрузки данных:', e); }
    
    // Синхронизация с облаком выполняется вызывающей стороной (onAuthSuccess)
    // и ожидается до показа интерфейса — здесь её не запускаем.
    // Предзагрузку book_info.xlsx уже запускает initDb() — повторно не вызываем.

    if (typeof initStarRating === 'function') initStarRating();
    loadTheme();
    
    const shelvesBtn = document.getElementById('view-shelves-btn');
    const gridBtn = document.getElementById('view-grid-btn');
    if (shelvesBtn) shelvesBtn.classList.toggle('active', state.libraryViewMode === 'shelves');
    if (gridBtn) gridBtn.classList.toggle('active', state.libraryViewMode === 'grid');

    await renderLibrary();
    await navigateTo('home');

    // Глобальные обработчики навешиваем только один раз,
    // иначе при повторном входе (после выхода) они дублируются.
    if (!_globalListenersBound) {
        _globalListenersBound = true;
        // Один обработчик click: закрытие меню/дропдаунов и клик по фону модалки
        // (handleGlobalClick вызывает handleModalBackdrop внутри себя).
        document.addEventListener('click', handleGlobalClick);
        document.addEventListener('keydown', handleGlobalKeydown);
        window.addEventListener('scroll', handleGlobalScroll, true);

        document.addEventListener('visibilitychange', async () => {
            if (!document.hidden) {
                await syncAllFromDb();
                await renderLibrary();
                await refreshActivePage();
            }
        });
    }
}

function resetAppState() {
    state.currentPage = 'home';
    state.library = { reading: [], read: [], planned: [], paused: [], dropped: [] };
    state.calendar = {}; state.collections = []; state.wishlist = [];
    state.isEditingDetails = false;
    state.detailsOrigin = 'home';
    state.editContext.detailTarget = null;
    state.searchQuery = '';
    // Сбрасываем кэши авторов/жанров/тегов, чтобы при смене аккаунта
    // не показывались данные предыдущего пользователя.
    invalidateAuthorCache(); invalidateGenreCache(); invalidateTagsCache();
    // Сбрасываем поиск и открытые меню/дропдауны — иначе при смене аккаунта
    // на экране останется прежний ввод и раскрытые списки.
    const searchInput = document.getElementById('search-input');
    if (searchInput) searchInput.value = '';
    const searchDropdown = document.getElementById('search-results-dropdown');
    if (searchDropdown) { searchDropdown.classList.remove('show'); searchDropdown.innerHTML = ''; }
    document.getElementById('context-menu')?.classList.remove('show');
    document.getElementById('wishlist-context-menu')?.classList.remove('show');
    if (typeof closeAllCustomDropdowns === 'function') closeAllCustomDropdowns();
    document.querySelectorAll('.page-content').forEach(el => el.classList.remove('active'));
    document.getElementById('page-home').classList.add('active');
}

// ============================================================
// ГЛАВНАЯ СТРАНИЦА
// ============================================================
async function renderHome() {
    // --- Профиль ---
    const emailEl = document.getElementById('home-user-email');
    if (emailEl) emailEl.textContent = (typeof currentUser !== 'undefined' && currentUser && currentUser.email) ? currentUser.email : '';
    const nickInput = document.getElementById('home-nickname');
    if (nickInput && document.activeElement !== nickInput) nickInput.value = localStorage.getItem('nickname') || '';
    const avatarImg = document.getElementById('home-avatar-img');
    if (avatarImg) avatarImg.src = localStorage.getItem('avatar') || 'assets/avatar.png';

    // --- Читаю сейчас (компактно, до 4 книг) ---
    const rnContainer = document.getElementById('home-reading-now');
    if (rnContainer) {
        const books = state.library.reading.filter(Boolean).slice(0, 4);
        rnContainer.innerHTML = books.length ? `<div class="home-books-row">${books.map(book => {
            const slotIndex = state.library.reading.indexOf(book);
            const coverHtml = book.cover
                ? `<img src="${escapeHtml(book.cover)}" alt="" loading="lazy">`
                : `<div class="home-cover-fallback" style="background-color:${escapeHtml(book.color || '#eee')}; color:${getContrastTextColor(book.color)};">${escapeHtml(book.title || '')}</div>`;
            return `<div class="home-book-item" onclick="openDetailsFromReadingNow(${slotIndex})">${coverHtml}<div class="home-book-title">${escapeHtml(book.title || '')}</div></div>`;
        }).join('')}</div>` : '<div class="home-empty">Вы сейчас ничего не читаете.</div>';
    }

    // --- Коллекции ---
    const colContainer = document.getElementById('home-collections');
    if (colContainer) {
        colContainer.innerHTML = state.collections.length ? state.collections.slice(0, 5).map(col => {
            const count = Array.isArray(col.books) ? col.books.length : 0;
            return `<div class="home-list-row"><span class="home-list-name">${escapeHtml(col.name)}</span><span class="home-list-count">${count}</span></div>`;
        }).join('') : '<div class="home-empty">У вас пока нет коллекций.</div>';
    }

    // --- Списки желаний ---
    const wlContainer = document.getElementById('home-wishlist');
    if (wlContainer) {
        wlContainer.innerHTML = state.wishlist.length ? state.wishlist.slice(0, 5).map(list => {
            const count = (Array.isArray(list.books) ? list.books.length : 0) + (Array.isArray(list.completed) ? list.completed.length : 0);
            return `<div class="home-list-row"><span class="home-list-name">${escapeHtml(list.name)}</span><span class="home-list-count">${count}</span></div>`;
        }).join('') : '<div class="home-empty">У вас пока нет списков желаний.</div>';
    }

    // --- Рекомендации ---
    const recContainer = document.getElementById('home-recommendations');
    if (recContainer) {
        const recs = (typeof getUnreadRecommendations === 'function') ? getUnreadRecommendations(4) : [];
        recContainer.innerHTML = recs.length ? recs.map(rec => `
            <div class="home-rec-row">
                <span class="home-rec-spine" style="background:${escapeHtml(rec.color)};"></span>
                <div style="min-width:0;">
                    <div class="home-list-name">${escapeHtml(rec.title)}</div>
                    <div class="home-rec-author">${escapeHtml(rec.author)}</div>
                </div>
            </div>`).join('') : '<div class="home-empty">Все рекомендации уже прочитаны.</div>';
    }
}

// Сохраняет никнейм (localStorage + облако через syncSettings).
function saveNickname() {
    const el = document.getElementById('home-nickname');
    if (!el) return;
    const nickname = el.value.trim().slice(0, 40);
    el.value = nickname;
    localStorage.setItem('nickname', nickname);
    localStorage.setItem('nicknameUpdatedAt', Date.now());
    if (typeof syncSettings === 'function' && typeof currentUser !== 'undefined' && currentUser) syncSettings(currentUser.id);
    if (typeof showToast === 'function') showToast('Никнейм сохранён', 'success');
}

// Загружает аватар: сжимает через compressImage и сохраняет (localStorage + облако).
async function handleHomeAvatarUpload(event) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    try {
        const dataUrl = await compressImage(file, 256, 0.8);
        localStorage.setItem('avatar', dataUrl);
        localStorage.setItem('avatarUpdatedAt', Date.now());
        const img = document.getElementById('home-avatar-img');
        if (img) img.src = dataUrl;
        if (typeof syncSettings === 'function' && typeof currentUser !== 'undefined' && currentUser) syncSettings(currentUser.id);
        if (typeof showToast === 'function') showToast('Аватар обновлён', 'success');
    } catch (err) {
        if (typeof showToast === 'function') showToast('Ошибка загрузки аватара', 'error');
    }
    event.target.value = '';
}

// Перерисовывает активную страницу (кроме библиотеки) после фонового обновления данных,
// чтобы на экране не оставались устаревшие данные.
async function refreshActivePage() {
    const page = state.currentPage;
    if (page === 'home' && typeof renderHome === 'function') await renderHome();
    else if (page === 'reading-now' && typeof renderReadingNow === 'function') await renderReadingNow();
    else if (page === 'calendar' && typeof renderCalendar === 'function') await renderCalendar();
    else if (page === 'stats' && typeof renderStats === 'function') await renderStats();
    else if (page === 'collections' && typeof renderCollections === 'function') await renderCollections();
    else if (page === 'wishlist' && typeof renderWishlist === 'function') await renderWishlist();
    else if (page === 'recommendations' && typeof renderRecommendations === 'function') await renderRecommendations();
}

function handleGlobalClick(e) {
    if (!e.target.closest('.custom-select-wrapper')) closeAllCustomDropdowns();
    const menu = document.getElementById('context-menu');
    if (menu && !menu.contains(e.target)) menu.classList.remove('show');
    const wMenu = document.getElementById('wishlist-context-menu');
    if (wMenu && !wMenu.contains(e.target)) wMenu.classList.remove('show');
    // Меню действий: закрываем по клику вне его и вне кнопки «три точки».
    const aMenu = document.getElementById('actions-menu');
    if (aMenu && aMenu.classList.contains('show') && !aMenu.contains(e.target) && !e.target.closest('#actions-btn')) {
        aMenu.classList.remove('show');
    }
    document.querySelectorAll('.author-suggestions').forEach(dd => {
        if (!dd.parentElement.contains(e.target)) dd.classList.remove('show');
    });
    
    // Закрываем поиск при клике вне его
    const searchDropdown = document.getElementById('search-results-dropdown');
    if (searchDropdown && !e.target.closest('.search-container')) {
        searchDropdown.classList.remove('show');
    }

    // Закрываем меню плавающей кнопки редактирования при клике вне её
    const fab = document.getElementById('library-edit-fab');
    if (fab && !fab.contains(e.target) && typeof closeLibraryFabMenu === 'function') {
        closeLibraryFabMenu();
    }

    // Клик по фону (оверлею) модального окна — закрываем его.
    handleModalBackdrop(e);
}
function handleGlobalScroll(e) {
    if (e.target.closest && e.target.closest('.custom-select-options')) return;
    closeAllCustomDropdowns();
}

// Закрытие модальных окон кликом по фону (оверлею) и по клавише Esc.
const _MODAL_CLOSERS = {
    'goal-modal': () => closeGoalModal(),
    'custom-confirm-modal': () => resolveConfirm(false),
    'calendar-modal': () => closeCalendarModal(),
    'progress-modal': () => closeProgressModal(),
    'move-date-modal': () => closeMoveDateModal(),
    'add-impression-modal': () => closeAddImpressionModal(),
    'add-quote-modal': () => closeAddQuoteModal(),
    'character-modal': () => closeCharacterModal(),
    'quote-modal': () => closeQuoteModal(),
    'term-modal': () => closeTermModal(),
    'edit-list-name-modal': () => closeEditListNameModal(),
    'book-modal': () => closeBookModal(),
    'move-to-list-modal': () => closeMoveToListModal(),
    'move-cabinet-modal': () => closeMoveCabinetModal(),
    'shelf-move-modal': () => closeShelfMoveModal(),
    'collection-modal': () => closeCollectionModal(),
    'forgot-password-modal': () => closeForgotPasswordModal()
};

// Закрывает окно «Переместить в список» (единообразно с другими модалками).
function closeMoveToListModal() {
    const modal = document.getElementById('move-to-list-modal');
    if (modal) modal.style.display = 'none';
}

function _closeModalById(id) {
    const closer = _MODAL_CLOSERS[id];
    if (closer) { closer(); return; }
    const el = document.getElementById(id);
    if (el) el.style.display = 'none';
}

function handleModalBackdrop(e) {
    // Закрываем только при клике по самому оверлею, а не по его содержимому.
    if (e.target && e.target.classList && e.target.classList.contains('modal-overlay')) {
        _closeModalById(e.target.id);
    }
}

// Возвращает открытые (видимые) модальные окна.
function _getOpenModals() {
    return Array.from(document.querySelectorAll('.modal-overlay'))
        .filter(el => el.style.display && el.style.display !== 'none');
}

// Возвращает фокусируемые элементы внутри контейнера (видимые).
function _getFocusable(container) {
    const selector = 'a[href], button:not([disabled]), textarea:not([disabled]), ' +
        'input:not([type="hidden"]):not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
    return Array.from(container.querySelectorAll(selector)).filter(el => el.offsetParent !== null);
}

// Ловушка фокуса: Tab/Shift+Tab не выходят за пределы верхнего открытого окна.
function _trapModalFocus(e) {
    const open = _getOpenModals();
    if (!open.length) return;
    const modal = open[open.length - 1].querySelector('.modal');
    if (!modal) return;
    const list = _getFocusable(modal);
    if (!list.length) return;
    const first = list[0];
    const last = list[list.length - 1];
    const active = document.activeElement;
    if (!modal.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
    } else if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
    } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
    }
}

// Ставит фокус на первый доступный элемент при открытии модалки.
function _focusFirstInModal(overlay) {
    const modal = overlay.querySelector('.modal');
    if (!modal) return;
    const list = _getFocusable(modal);
    if (list.length) setTimeout(() => list[0].focus(), 30);
}

// Наблюдаем за открытием модалок (style → flex) и переводим в них фокус.
let _modalFocusObserverBound = false;
function initModalFocusTrap() {
    if (_modalFocusObserverBound) return;
    _modalFocusObserverBound = true;
    const observer = new MutationObserver((mutations) => {
        for (const m of mutations) {
            if (m.type !== 'attributes' || m.attributeName !== 'style') continue;
            const el = m.target;
            if (!el.classList || !el.classList.contains('modal-overlay')) continue;
            if (el.style.display === 'flex') _focusFirstInModal(el);
        }
    });
    observer.observe(document.body, { attributes: true, attributeFilter: ['style'], subtree: true });
}

function handleGlobalKeydown(e) {
    if (e.key === 'Escape') {
        const aMenu = document.getElementById('actions-menu');
        if (aMenu) aMenu.classList.remove('show');
        const open = _getOpenModals();
        if (open.length) _closeModalById(open[open.length - 1].id);
        return;
    }
    if (e.key === 'Tab') _trapModalFocus(e);
}

const PAGE_INDEX_MAP = { 'home': 0, 'library': 1, 'reading-now': 2, 'calendar': 3, 'stats': 4, 'collections': 5, 'wishlist': 6, 'recommendations': 7 };

async function navigateTo(pageId) {
    state.currentPage = pageId;

    // Плавающая кнопка редактирования видна только на странице библиотеки (в режиме полок)
    if (typeof updateLibraryFabVisibility === 'function') updateLibraryFabVisibility();
    if (pageId !== 'library' && typeof cancelShelfSelection === 'function') cancelShelfSelection();

    document.querySelectorAll('.page-content').forEach(el => el.classList.remove('active'));
    const pageEl = document.getElementById('page-' + pageId);
    if (pageEl) pageEl.classList.add('active');
    // Подсветка активного пункта навигации по data-page.
    document.querySelectorAll('#main-nav .nav-item[data-page]').forEach(el => el.classList.toggle('active', el.dataset.page === pageId));

    document.getElementById('context-menu').classList.remove('show');
    document.getElementById('wishlist-context-menu').classList.remove('show');
    closeAllCustomDropdowns();

    const topBackBtn = document.getElementById('top-back-btn');
    const topActionBtn = document.getElementById('top-action-btn');
    
    // Поиск больше не скрывается, убрали строку searchContainer.style.display = ...

    if (pageId === 'details') {
        topBackBtn.style.display = 'flex'; topActionBtn.style.display = 'flex';
    } else {
        topBackBtn.style.display = 'none'; topActionBtn.style.display = 'none';
    }

    if (pageId === 'home' && typeof renderHome === 'function') await renderHome();
    if (pageId === 'reading-now' && typeof renderReadingNow === 'function') await renderReadingNow();
    if (pageId === 'calendar' && typeof renderCalendar === 'function') await renderCalendar();
    if (pageId === 'stats' && typeof renderStats === 'function') await renderStats();
    if (pageId === 'collections' && typeof renderCollections === 'function') await renderCollections();
    if (pageId === 'wishlist' && typeof renderWishlist === 'function') await renderWishlist();
    if (pageId === 'recommendations' && typeof renderRecommendations === 'function') await renderRecommendations();
    if (typeof updateUrlHash === 'function') updateUrlHash(pageId);
}

async function goBack() {
    if (state.currentPage === 'details') await navigateTo(state.detailsOrigin || 'library');
    else await navigateTo('library');
}

async function handleDetailsAction() {
    const btn = document.getElementById('top-action-btn');
    if (!btn) return;
    if (state.isEditingDetails) {
        if (typeof saveDetails === 'function') await saveDetails();
    } else {
        state.isEditingDetails = true;
        document.getElementById('page-details').classList.add('edit-mode');
        btn.classList.add('active'); btn.title = 'Сохранить'; btn.innerHTML = ICON_SAVE;
        if (typeof refreshDetailsView === 'function') await refreshDetailsView();
    }
}

async function switchLibraryView(mode) {
    state.libraryViewMode = mode;
    const shelvesBtn = document.getElementById('view-shelves-btn');
    const gridBtn = document.getElementById('view-grid-btn');
    if (shelvesBtn) shelvesBtn.classList.toggle('active', mode === 'shelves');
    if (gridBtn) gridBtn.classList.toggle('active', mode === 'grid');
    await renderLibrary();
}

// Флаг ручной синхронизации — не зависит от наличия кнопки в DOM.
let _isManualSyncing = false;

async function manualSync() {
    if (_isManualSyncing) return;
    // Не запускаем, если нет сети или уже идёт синхронизация: иначе syncAll()
    // молча выйдет, а пользователь увидит ложное «Данные обновлены».
    if (typeof isOnline === 'function' && !isOnline()) {
        if (typeof showToast === 'function') showToast('Нет подключения к интернету', 'error');
        return;
    }
    if (typeof isSyncing !== 'undefined' && isSyncing) {
        if (typeof showToast === 'function') showToast('Синхронизация уже выполняется', 'info');
        return;
    }
    _isManualSyncing = true;
    // Кнопка «обновить» может отсутствовать (перенесена в модалку действий) —
    // не завязываемся на неё, только подсвечиваем состояние, если она есть.
    const btn = document.getElementById('refresh-btn');
    if (btn) { btn.disabled = true; btn.style.opacity = '0.5'; }
    if (typeof showToast === 'function') showToast('Синхронизация...', 'info');

    try {
        if (typeof syncAll === 'function') await syncAll();
        await syncAllFromDb();
        await renderLibrary();
        // Перерисовываем активную страницу целиком (главная, календарь, статистика,
        // коллекции, списки, рекомендации, «Читаю сейчас») — единообразно.
        if (typeof refreshActivePage === 'function') await refreshActivePage();
        if (typeof showToast === 'function') showToast('Данные обновлены', 'success');
    } catch (err) {
        console.error('Ошибка синхронизации:', err);
        if (typeof showToast === 'function') showToast('Ошибка: ' + err.message, 'error');
    } finally {
        _isManualSyncing = false;
        if (btn) { btn.disabled = false; btn.style.opacity = '1'; }
    }
}

function loadTheme() {
    const isDark = localStorage.getItem('theme') === 'dark';
    document.body.classList.toggle('dark-theme', isDark);
    updateThemeBtn(isDark);
}
function toggleTheme() {
    const isDark = !document.body.classList.contains('dark-theme');
    document.body.classList.toggle('dark-theme', isDark);
    localStorage.setItem('theme', isDark ? 'dark' : 'light');
    localStorage.setItem('themeUpdatedAt', Date.now());
    updateThemeBtn(isDark);
    if (typeof syncSettings === 'function' && typeof currentUser !== 'undefined' && currentUser) syncSettings(currentUser.id);
}
function updateThemeBtn(isDark) {
    const btn = document.getElementById('theme-toggle-btn');
    if (btn) btn.textContent = isDark ? '☀️ Светлая тема' : '🌙 Тёмная тема';
}

// «Дополнительные действия» — контекстное меню у кнопки «три точки».
function openActionsModal() {
    const menu = document.getElementById('actions-menu');
    const btn = document.getElementById('actions-btn');
    if (!menu) return;
    // Позиционируем под кнопкой, прижимая к правому краю экрана.
    const rect = btn ? btn.getBoundingClientRect() : { right: window.innerWidth - 20, bottom: 60 };
    let x = rect.right - 180;
    if (x < 10) x = 10;
    const y = rect.bottom + 6;
    menu.style.top = y + 'px';
    menu.style.left = x + 'px';
    menu.classList.add('show');
}
function closeActionsModal() {
    const menu = document.getElementById('actions-menu');
    if (menu) menu.classList.remove('show');
}

// «Обновить данные» из модалки действий: закрываем модалку и запускаем синхронизацию
// (сам manualSync больше не привязан к кнопке в верхней панели).
function manualSyncFromActions() {
    closeActionsModal();
    if (typeof manualSync === 'function') manualSync();
}

// Кнопка «Добавить» в панели навигации. В итерации 10 станет меню выбора
// (книга / цитата / впечатление / прогресс).
function handleNavAdd() {
    if (typeof openAddBookFromGrid === 'function') openAddBookFromGrid('reading');
}

// Экран загрузки: показывается, пока данные аккаунта не подгружены,
// чтобы не мелькали данные предыдущего пользователя.
function showLoadingScreen() {
    const el = document.getElementById('loading-screen');
    if (el) el.style.display = 'flex';
}
function hideLoadingScreen() {
    const el = document.getElementById('loading-screen');
    if (el) el.style.display = 'none';
}

// Выход из модалки «Дополнительные действия»: сначала закрываем её,
// чтобы окно подтверждения не оказалось под ней.
function logoutFromActions() {
    closeActionsModal();
    if (typeof handleLogout === 'function') handleLogout();
}

function openGoalModal() {
    const goal = parseInt(localStorage.getItem('readingGoal')) || 0;
    document.getElementById('goal-input').value = goal || '';
    document.getElementById('goal-modal').style.display = 'flex';
}
function closeGoalModal() { document.getElementById('goal-modal').style.display = 'none'; }
function saveGoal() {
    const goal = parseInt(document.getElementById('goal-input').value) || 0;
    localStorage.setItem('readingGoal', goal);
    localStorage.setItem('goalUpdatedAt', Date.now());
    closeGoalModal();
    if (typeof renderStats === 'function') renderStats();
    if (typeof syncSettings === 'function' && typeof currentUser !== 'undefined' && currentUser) syncSettings(currentUser.id);
    if (typeof showToast === 'function') showToast('Цель обновлена', 'success');
}

// ============================================================
// ПОИСК ПО БИБЛИОТЕКЕ (АВТОДОПОЛНЕНИЕ)
// ============================================================
const _handleGlobalSearchDebounced = debounce((query) => {
    const dropdown = document.getElementById('search-results-dropdown');
    if (!dropdown) return;
    
    query = query.toLowerCase().trim();
    if (query.length < 2) {
        dropdown.classList.remove('show');
        dropdown.innerHTML = '';
        return;
    }

    const results = [];
    for (const cab of CABINETS) {
        const books = state.library[cab] || [];
        books.forEach((book, index) => {
            if (!book) return;
            const titleMatch = book.title && book.title.toLowerCase().includes(query);
            const authorMatch = book.author && book.author.toLowerCase().includes(query);
            if (titleMatch || authorMatch) {
                results.push({ book, cabinet: cab, index });
            }
        });
    }

    if (results.length === 0) {
        dropdown.innerHTML = '<div style="padding: 15px; text-align: center; color: #888;">Ничего не найдено</div>';
        dropdown.classList.add('show');
        return;
    }

    dropdown.innerHTML = results.slice(0, 10).map(r => {
        let coverHtml = '';
        if (r.book.cover) {
            coverHtml = `<img src="${escapeHtml(r.book.cover)}" class="search-result-cover" alt="">`;
        } else {
            const textColor = getContrastTextColor(r.book.color);
            const bgColor = escapeHtml(r.book.color || '#eee');
            const shortTitle = escapeHtml((r.book.title || 'Без названия').substring(0, 10)) + '...';
            coverHtml = `<div class="search-result-cover" style="background-color:${bgColor}; color:${textColor};">${shortTitle}</div>`;
        }
        return `
            <div class="search-result-item" onclick="goToBookFromSearch('${r.cabinet}', ${r.index})">
                ${coverHtml}
                <div class="search-result-info">
                    <div class="search-result-title">${escapeHtml(r.book.title)}</div>
                    <div class="search-result-author">${escapeHtml(r.book.author || 'Неизвестен')}</div>
                </div>
            </div>
        `;
    }).join('');
    
    dropdown.classList.add('show');
}, 300);

function handleGlobalSearch(query) {
    _handleGlobalSearchDebounced(query);
}

async function goToBookFromSearch(cabinet, index) {
    document.getElementById('search-input').value = '';
    document.getElementById('search-results-dropdown').classList.remove('show');
    if (typeof openDetails === 'function') {
        await openDetails(cabinet, index);
    }
}

async function exportData() {
    try {
        const data = await dumpAllData();
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = `library_backup_${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(a); a.click(); document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) { if (typeof showToast === 'function') showToast('Ошибка экспорта', 'error'); }
}

async function importData(event) {
    const file = event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async (e) => {
        try {
            const data = JSON.parse(e.target.result);
            if (!await showConfirm('Импорт', 'Импорт заменит текущую библиотеку. Продолжить?')) return;
            await replaceAllData(data);
            await syncAllFromDb();
            await renderLibrary();
            // Карточку книги после импорта восстановить нельзя — уходим на исходную страницу.
            const target = state.currentPage === 'details' ? (state.detailsOrigin || 'library') : (state.currentPage || 'library');
            await navigateTo(target);
            if (typeof syncAll === 'function') syncAll();
            if (typeof showToast === 'function') showToast('Импорт завершён', 'success');
        } catch (err) { if (typeof showToast === 'function') showToast('Ошибка импорта', 'error'); }
    };
    reader.readAsText(file);
    event.target.value = '';
}

// Обработка кнопки «Назад» в браузере: возврат на предыдущий экран приложения.
// updateUrlHash использует pushState, поэтому при возврате браузер сам меняет hash,
// и повторной записи в историю не происходит.
window.addEventListener('popstate', (e) => {
    let page = (e.state && e.state.page) || location.hash.replace(/^#\//, '') || 'library';
    // Карточка книги не входит в PAGE_INDEX_MAP и не может быть восстановлена
    // без данных книги — возвращаем на страницу, откуда её открыли.
    if (page === 'details') page = state.detailsOrigin || 'library';
    if (!(page in PAGE_INDEX_MAP)) page = 'library';
    if (page !== state.currentPage) navigateTo(page);
});

window.addEventListener('load', async () => {
    // Регистрируем service worker для офлайн-режима (работает по http/https).
    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.register('sw.js').catch(() => {});
    }
    // Ловушка фокуса для модальных окон (Tab/Shift+Tab внутри окна).
    if (typeof initModalFocusTrap === 'function') initModalFocusTrap();
    setTimeout(async () => {
        if (typeof checkSession === 'function') await checkSession();
    }, 100);
});
