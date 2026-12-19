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
    editContext: { category: null, index: null, bookId: null, isNew: false, detailTarget: null, moveSource: null, editListTarget: null },
    progressContext: null,
    impressionContext: null,
    quoteContext: null,
    detailsOrigin: 'library'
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
    // другую в state.library. Перезаписываем книги только при реальном конфликте.
    try { await repairSlotsIfNeeded(); } catch (e) { console.error('Ошибка выравнивания слотов:', e); }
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
    // Привязываем локальную базу к аккаунту: при неявной смене пользователя
    // данные прошлого аккаунта очищаются и не попадут в облако нового.
    try {
        if (typeof ensureLocalDbForUser === 'function' && typeof currentUser !== 'undefined' && currentUser) {
            await ensureLocalDbForUser(currentUser.id);
        }
    } catch (e) { console.error('Ошибка привязки БД к аккаунту:', e); }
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
            if (document.hidden) return;
            // Пока идёт выход (или сессия уже сброшена), синхронизация не нужна:
            // иначе рендер гоняется с очисткой локальной базы в handleLogout().
            if (typeof currentUser === 'undefined' || !currentUser) return;
            if (typeof isLoggingOut !== 'undefined' && isLoggingOut) return;
            try {
                await syncAllFromDb();
                if (typeof currentUser === 'undefined' || !currentUser) return;
                await renderLibrary();
                await refreshActivePage();
            } catch (e) {
                console.error('Ошибка обновления при возврате на вкладку:', e);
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
    // Полностью сбрасываем контексты редактирования и модалок: иначе при смене
    // аккаунта на экране может остаться «протекшее» состояние прошлого пользователя.
    state.editContext = { category: null, index: null, bookId: null, isNew: false, detailTarget: null, moveSource: null, editListTarget: null };
    state.progressContext = null;
    state.impressionContext = null;
    state.quoteContext = null;
    state.bookModalSource = null;
    // Сбрасываем кэши авторов/жанров/тегов, чтобы при смене аккаунта
    // не показывались данные предыдущего пользователя.
    invalidateAuthorCache(); invalidateGenreCache(); invalidateTagsCache();
    // Закрываем поиск и открытые меню/дропдауны — иначе при смене аккаунта
    // на экране останется прежний ввод и раскрытые списки.
    if (typeof closeSearchField === 'function') closeSearchField();
    document.getElementById('context-menu')?.classList.remove('show');
    document.getElementById('wishlist-context-menu')?.classList.remove('show');
    document.getElementById('add-menu')?.classList.remove('show');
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
            const coverHtml = bookCoverHtml(book, '', { fallbackClass: 'home-cover-fallback', plainText: true, emptyAlt: true });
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
                <span class="home-rec-spine" style="background:${sanitizeColor(rec.color, '#eee')};"></span>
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
    // Клик вне поиска сворачивает поле и скрывает панель истории/результатов.
    const searchContainer = document.getElementById('search-container');
    if (searchContainer && !searchContainer.contains(e.target) && typeof closeSearchField === 'function') {
        closeSearchField();
    }
    const menu = document.getElementById('context-menu');
    if (menu && !menu.contains(e.target)) menu.classList.remove('show');
    const wMenu = document.getElementById('wishlist-context-menu');
    if (wMenu && !wMenu.contains(e.target)) wMenu.classList.remove('show');
    // Меню действий: закрываем по клику вне его и вне кнопки «три точки».
    const aMenu = document.getElementById('actions-menu');
    if (aMenu && aMenu.classList.contains('show') && !aMenu.contains(e.target) && !e.target.closest('#actions-btn')) {
        aMenu.classList.remove('show');
    }
    // Меню «Добавить»: закрываем по клику вне его и вне кнопки добавления.
    const addMenu = document.getElementById('add-menu');
    if (addMenu && addMenu.classList.contains('show') && !addMenu.contains(e.target) && !e.target.closest('#nav-add-btn')) {
        addMenu.classList.remove('show');
    }
    document.querySelectorAll('.author-suggestions').forEach(dd => {
        if (!dd.parentElement.contains(e.target)) dd.classList.remove('show');
    });

    // Закрываем меню тулбара библиотеки при клике вне его.
    const toolbarActions = document.getElementById('library-toolbar-actions');
    if (toolbarActions && !toolbarActions.contains(e.target) && typeof closeLibraryFabMenu === 'function') {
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
    'forgot-password-modal': () => closeForgotPasswordModal(),
    'nav-add-entry-modal': () => closeNavAddEntry()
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

// A11y: role/aria для модальных окон (единообразно для всех, включая динамические).
function initModalA11y() {
    document.querySelectorAll('.modal-overlay').forEach(overlay => {
        const modal = overlay.querySelector('.modal');
        if (!modal) return;
        if (!modal.hasAttribute('role')) modal.setAttribute('role', 'dialog');
        modal.setAttribute('aria-modal', 'true');
        if (!modal.hasAttribute('aria-labelledby')) {
            const title = modal.querySelector('h2');
            if (title) {
                if (!title.id) title.id = overlay.id + '-title';
                modal.setAttribute('aria-labelledby', title.id);
            }
        }
    });
}

// A11y: контекстные меню доступны с клавиатуры (Enter/Пробел активируют пункт).
function initMenuA11y() {
    ['context-menu', 'wishlist-context-menu', 'actions-menu', 'add-menu'].forEach(id => {
        const menu = document.getElementById(id);
        if (!menu) return;
        menu.setAttribute('role', 'menu');
        menu.querySelectorAll('.context-option').forEach(opt => {
            opt.setAttribute('role', 'menuitem');
            opt.setAttribute('tabindex', '0');
            if (opt.dataset.keyboardBound === '1') return;
            opt.dataset.keyboardBound = '1';
            opt.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    opt.click();
                }
            });
        });
    });
}

function handleGlobalKeydown(e) {
    if (e.key === 'Escape') {
        if (typeof closeSearchField === 'function') closeSearchField();
        const aMenu = document.getElementById('actions-menu');
        if (aMenu) aMenu.classList.remove('show');
        const addMenu = document.getElementById('add-menu');
        if (addMenu) addMenu.classList.remove('show');
        // Контекстные меню книги/списка тоже должны закрываться по Esc.
        document.getElementById('context-menu')?.classList.remove('show');
        document.getElementById('wishlist-context-menu')?.classList.remove('show');
        if (typeof closeAllCustomDropdowns === 'function') closeAllCustomDropdowns();
        const open = _getOpenModals();
        if (open.length) _closeModalById(open[open.length - 1].id);
        return;
    }
    if (e.key === 'Tab') _trapModalFocus(e);
}

const PAGE_INDEX_MAP = { 'home': 0, 'library': 1, 'reading-now': 2, 'calendar': 3, 'stats': 4, 'collections': 5, 'wishlist': 6, 'recommendations': 7 };

async function navigateTo(pageId) {
    state.currentPage = pageId;

    // При смене страницы возвращаем прокрутку контента наверх: иначе после
    // прокрученной библиотеки «Статистика»/«Календарь» открывались бы с середины.
    const appContainer = document.getElementById('app-container');
    if (appContainer) appContainer.scrollTop = 0;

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

// ============================================================
// КНОПКА «ДОБАВИТЬ» В НАВИГАЦИИ (итерация 10)
// Меню: книга / цитата / впечатление / прогресс чтения.
// ============================================================
let _navAddAction = null;

function openAddMenu() {
    const menu = document.getElementById('add-menu');
    const btn = document.getElementById('nav-add-btn');
    if (!menu) return;
    const rect = btn ? btn.getBoundingClientRect() : { left: 0, top: 0, width: 0 };
    const isDesktop = window.matchMedia('(min-width: 768px)').matches;
    menu.style.top = 'auto'; menu.style.bottom = 'auto';
    menu.style.left = 'auto'; menu.style.right = 'auto';
    if (isDesktop) {
        // Справа (вертикальная панель): меню слева от кнопки.
        menu.style.top = Math.max(10, rect.top) + 'px';
        menu.style.right = (window.innerWidth - rect.left + 10) + 'px';
    } else {
        // Снизу (горизонтальная панель): меню над кнопкой, по центру.
        menu.style.bottom = (window.innerHeight - rect.top + 10) + 'px';
        const x = rect.left + rect.width / 2 - 90;
        menu.style.left = Math.max(10, Math.min(x, window.innerWidth - 190)) + 'px';
    }
    menu.classList.add('show');
}

function closeAddMenu() {
    const menu = document.getElementById('add-menu');
    if (menu) menu.classList.remove('show');
}

function addMenuChoose(action) {
    closeAddMenu();
    if (action === 'book') { openAddBookModalWithCabinet(); return; }
    openNavAddEntry(action);
}

// --- Добавление книги: единая модалка с выбором шкафа сверху ---
function openAddBookModalWithCabinet() {
    const def = 'reading';
    let freeSlot = state.library[def].findIndex(b => b === null);
    if (freeSlot === -1) freeSlot = state.library[def].length;
    openBookModal(def, freeSlot, true);
    const field = document.getElementById('book-cabinet-field');
    if (field) field.style.display = '';
    const txt = document.getElementById('book-cabinet-selected-text');
    if (txt) txt.textContent = CABINET_LABELS[def];
}

// Выбор шкафа внутри модалки книги: обновляет кабинет и свободный слот.
function selectBookCabinet(ev, cabinet) {
    if (ev) ev.stopPropagation();
    if (typeof closeAllCustomDropdowns === 'function') closeAllCustomDropdowns();
    if (!state.library[cabinet]) return;
    let freeSlot = state.library[cabinet].findIndex(b => b === null);
    if (freeSlot === -1) freeSlot = state.library[cabinet].length;
    state.editContext.category = cabinet;
    state.editContext.index = freeSlot;
    const txt = document.getElementById('book-cabinet-selected-text');
    if (txt) txt.textContent = CABINET_LABELS[cabinet];
    const sel = document.getElementById('book-cabinet-select');
    if (sel) sel.classList.remove('open');
}

// --- Объединённая модалка: книга + данные (цитата/впечатление/прогресс) ---
function openNavAddEntry(action) {
    _navAddAction = action;
    const titles = { quote: 'Добавить цитату', impression: 'Добавить впечатление', progress: 'Прогресс чтения' };
    const titleEl = document.getElementById('nav-add-entry-title');
    if (titleEl) titleEl.textContent = titles[action] || 'Добавить';

    document.getElementById('nav-add-quote-field').style.display = action === 'quote' ? '' : 'none';
    document.getElementById('nav-add-impression-field').style.display = action === 'impression' ? '' : 'none';
    document.getElementById('nav-add-progress-fields').style.display = action === 'progress' ? '' : 'none';
    document.getElementById('nav-add-quote-text').value = '';
    document.getElementById('nav-add-impression-text').value = '';
    document.getElementById('nav-add-progress-current').value = '';

    const options = document.getElementById('nav-add-book-options');
    if (!options) return;
    options.innerHTML = '';
    document.getElementById('nav-add-book-selected-text').textContent = '-- Выберите книгу --';
    document.getElementById('nav-add-book-value').value = '';
    document.getElementById('nav-add-book-select').classList.remove('open');

    let total = 0;
    const addGroup = (label, books) => {
        if (!books.length) return;
        total += books.length;
        const g = document.createElement('div');
        g.className = 'custom-select-group'; g.textContent = label;
        options.appendChild(g);
        books.forEach(book => {
            if (!book) return;
            const opt = document.createElement('div');
            opt.className = 'custom-select-option'; opt.textContent = book.title;
            opt.onclick = (ev) => {
                ev.stopPropagation();
                document.getElementById('nav-add-book-selected-text').textContent = book.title;
                document.getElementById('nav-add-book-value').value = book.id;
                document.getElementById('nav-add-book-select').classList.remove('open');
                if (_navAddAction === 'progress') updateNavProgressPreview();
            };
            options.appendChild(opt);
        });
    };
    addGroup('Читаю', state.library.reading.filter(Boolean));
    addGroup('Прочитано', state.library.read.filter(Boolean));
    addGroup('В планах', state.library.planned.filter(Boolean));
    addGroup('На паузе', state.library.paused.filter(Boolean));
    addGroup('Брошено', state.library.dropped.filter(Boolean));

    if (total === 0) {
        const empty = document.createElement('div');
        empty.className = 'custom-select-option'; empty.textContent = 'Нет доступных книг';
        options.appendChild(empty);
    }
    if (action === 'progress') updateNavProgressPreview();
    document.getElementById('nav-add-entry-modal').style.display = 'flex';
}

function closeNavAddEntry() {
    if (typeof closeAllCustomDropdowns === 'function') closeAllCustomDropdowns();
    const modal = document.getElementById('nav-add-entry-modal');
    if (modal) modal.style.display = 'none';
    _navAddAction = null;
}

async function saveNavAddEntry() {
    const bookId = document.getElementById('nav-add-book-value').value;
    if (!bookId || bookId === 'Нет доступных книг') { showToast('Выберите книгу', 'error'); return; }
    const book = await getBookById(bookId);
    if (!book) { showToast('Книга не найдена', 'error'); return; }
    const today = getTodayIso();
    try {
        if (_navAddAction === 'quote') {
            const text = document.getElementById('nav-add-quote-text').value.trim();
            if (!text) { showToast('Введите текст цитаты', 'error'); return; }
            const quotes = Array.isArray(book.quotes) ? [...book.quotes] : [];
            quotes.push({ text, date: today });
            await updateBookRecord(book.id, { quotes });
            showToast('Цитата добавлена', 'success');
        } else if (_navAddAction === 'impression') {
            const text = document.getElementById('nav-add-impression-text').value.trim();
            if (!text) { showToast('Введите впечатление', 'error'); return; }
            const impressions = Array.isArray(book.impressions) ? [...book.impressions] : [];
            impressions.push({ text, date: today });
            await updateBookRecord(book.id, { impressions });
            showToast('Впечатление добавлено', 'success');
        } else if (_navAddAction === 'progress') {
            const slider = document.getElementById('nav-add-progress-slider');
            const curInput = document.getElementById('nav-add-progress-current');
            // «Всего страниц» — только из карточки книги, не перезаписываем book.volume.
            const total = Number(book.volume) || 0;
            let current = parseInt(curInput.value);
            if (isNaN(current)) current = parseInt(slider.value) || 0;
            if (total > 0) current = Math.max(0, Math.min(current, total));
            const dailyProgress = { ...(book.dailyProgress || {}) };
            dailyProgress[today] = { current, total };
            await updateBookRecord(book.id, { dailyProgress });
            // Чтобы прогресс был виден в календаре, добавляем запись на сегодня (если её нет).
            const todayEntries = [...(state.calendar[today] || [])];
            if (!todayEntries.some(e => (typeof e === 'string' ? e : e.bookId) === book.id)) {
                todayEntries.push({ bookId: book.id, bookTitle: book.title });
                await setCalendarEntries(today, todayEntries);
                await syncCalendarFromDb();
            }
            showToast('Прогресс сохранён', 'success');
        }
        closeNavAddEntry();
        await syncLibraryFromDb();
        if (typeof refreshActivePage === 'function') await refreshActivePage();
        // Если открыта карточка этой книги — обновляем её.
        const target = state.editContext.detailTarget;
        if (state.currentPage === 'details' && target && target.book && target.book.id === book.id && typeof refreshDetailsView === 'function') {
            const fresh = await getBookById(book.id);
            if (fresh) { target.book = fresh; await refreshDetailsView(); }
        }
        if (typeof syncAll === 'function') syncAll();
    } catch (err) {
        showToast('Ошибка сохранения: ' + err.message, 'error');
    }
}

// --- Превью прогресса: обложка + бегунок + X/Y (zzz%) ---
function _getLatestBookProgress(book) {
    const dp = book.dailyProgress || {};
    const today = getTodayIso();
    // «Всего страниц» берём только из карточки книги (book.volume), а не из
    // сохранённых записей прогресса — иначе отображалось бы старое/ошибочное значение.
    const total = Number(book.volume) || 0;
    if (dp[today]) return { current: Number(dp[today].current) || 0, total };
    const dates = Object.keys(dp).sort();
    if (dates.length) {
        const last = dp[dates[dates.length - 1]] || {};
        return { current: Number(last.current) || 0, total };
    }
    return { current: 0, total };
}

function updateNavProgressText(current, total) {
    const textEl = document.getElementById('nav-add-progress-text');
    if (!textEl) return;
    const percent = total > 0 ? Math.min(100, Math.round((current / total) * 100)) : 0;
    textEl.textContent = `${current} / ${total} (${percent}%)`;
}

function updateNavProgressPreview() {
    const bookId = document.getElementById('nav-add-book-value').value;
    const coverEl = document.getElementById('nav-progress-cover');
    const slider = document.getElementById('nav-add-progress-slider');
    const curInput = document.getElementById('nav-add-progress-current');
    const book = (bookId && typeof findBookByIdLocal === 'function') ? (findBookByIdLocal(bookId) || {}).book : null;

    if (!book) {
        if (coverEl) coverEl.innerHTML = '<div class="nav-progress-cover-empty">Обложка</div>';
        if (slider) { slider.max = 0; slider.value = 0; slider.disabled = true; }
        if (curInput) curInput.value = '';
        updateNavProgressText(0, 0);
        return;
    }
    if (coverEl) coverEl.innerHTML = bookCoverHtml(book, 'nav-progress-cover-img', {
        fallbackClass: 'nav-progress-cover-fallback', plainText: true, emptyAlt: true
    });
    const prog = _getLatestBookProgress(book);
    const total = prog.total || 0;
    let current = prog.current || 0;
    if (total > 0) current = Math.max(0, Math.min(current, total));
    if (slider) {
        slider.max = total > 0 ? total : 0;
        slider.value = total > 0 ? current : 0;
        slider.disabled = total <= 0;
    }
    if (curInput) curInput.value = current || '';
    updateNavProgressText(current, total);
}

function onNavProgressSlider(val) {
    const v = Number(val) || 0;
    const curInput = document.getElementById('nav-add-progress-current');
    if (curInput) curInput.value = v || '';
    const slider = document.getElementById('nav-add-progress-slider');
    updateNavProgressText(v, Number(slider && slider.max) || 0);
}

function onNavProgressInput(val) {
    const slider = document.getElementById('nav-add-progress-slider');
    const total = Number(slider && slider.max) || 0;
    let v = parseInt(val);
    if (isNaN(v)) v = 0;
    if (total > 0) v = Math.max(0, Math.min(v, total));
    if (slider) slider.value = v;
    updateNavProgressText(v, total);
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
// ПОИСК: РАЗВОРАЧИВАЮЩЕЕСЯ ПОЛЕ + ПАНЕЛЬ ИСТОРИИ/РЕЗУЛЬТАТОВ (итерация 11)
// ============================================================
const SEARCH_HISTORY_KEY = 'searchHistory';
const SEARCH_HISTORY_LIMIT = 20;
let _searchOpen = false;

function _searchDateStr(date = new Date()) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

// Оставляет в истории только сегодняшние и вчерашние запросы (более старые удаляются).
function _pruneSearchHistory() {
    let list = [];
    try { list = JSON.parse(localStorage.getItem(SEARCH_HISTORY_KEY) || '[]'); } catch (_) { list = []; }
    if (!Array.isArray(list)) list = [];
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const allowed = new Set([_searchDateStr(), _searchDateStr(yesterday)]);
    const pruned = list
        .filter(item => item && typeof item.q === 'string' && item.q.trim() && allowed.has(item.date))
        .slice(0, SEARCH_HISTORY_LIMIT);
    try { localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(pruned)); } catch (_) {}
    return pruned;
}

function _recordSearchHistory(query) {
    const q = String(query || '').trim();
    if (q.length < 2) return;
    const list = _pruneSearchHistory().filter(item => item.q.toLowerCase() !== q.toLowerCase());
    list.unshift({ q, date: _searchDateStr() });
    try { localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(list.slice(0, SEARCH_HISTORY_LIMIT))); } catch (_) {}
}

// Позиционирует панель под полем с привязкой к правому краю и без выхода за экран.
function _positionSearchDropdown() {
    const container = document.getElementById('search-container');
    const dropdown = document.getElementById('search-results-dropdown');
    if (!container || !dropdown) return;
    const rect = container.getBoundingClientRect();
    const width = Math.min(360, window.innerWidth - 24);
    let left = rect.right - width;
    left = Math.max(12, Math.min(left, window.innerWidth - width - 12));
    dropdown.style.width = width + 'px';
    dropdown.style.left = left + 'px';
    dropdown.style.top = (rect.bottom + 8) + 'px';
}

function _showSearchDropdown() {
    const dropdown = document.getElementById('search-results-dropdown');
    if (!dropdown) return;
    _positionSearchDropdown();
    dropdown.classList.add('show');
}

function openSearchField() {
    const container = document.getElementById('search-container');
    const input = document.getElementById('search-input');
    const btn = document.getElementById('search-open-btn');
    if (!container || !input) return;
    _searchOpen = true;
    container.classList.add('open');
    if (btn) btn.setAttribute('aria-expanded', 'true');
    input.value = '';
    _renderSearchHistory();
    // После начала анимации раскрытия сразу ставим фокус в поле.
    setTimeout(() => { if (_searchOpen) input.focus(); }, 30);
}

function closeSearchField() {
    const container = document.getElementById('search-container');
    const input = document.getElementById('search-input');
    const dropdown = document.getElementById('search-results-dropdown');
    const btn = document.getElementById('search-open-btn');
    _searchOpen = false;
    if (container) container.classList.remove('open');
    if (btn) btn.setAttribute('aria-expanded', 'false');
    if (dropdown) { dropdown.classList.remove('show'); dropdown.innerHTML = ''; }
    if (input) input.value = '';
}

function toggleSearchField(event) {
    if (event) event.stopPropagation();
    if (_searchOpen) closeSearchField();
    else openSearchField();
}

// Собирает совпадения по названию, автору, персонажам, тегам и жанрам.
function _collectSearchResults(query) {
    const q = String(query || '').toLowerCase().trim();
    if (q.length < 2) return [];
    const results = [];
    const seen = new Set();
    const addResult = (book, reason) => {
        if (!book || !book.id || seen.has(book.id)) return;
        seen.add(book.id);
        results.push({ book, reason });
    };
    for (const cab of CABINETS) {
        (state.library[cab] || []).forEach(book => {
            if (!book) return;
            if (book.title && book.title.toLowerCase().includes(q)) { addResult(book, ''); return; }
            if (book.author && book.author.toLowerCase().includes(q)) { addResult(book, 'Автор: ' + book.author); return; }
            const chars = Array.isArray(book.characters) ? book.characters : [];
            const ch = chars.find(c => c && c.name && String(c.name).toLowerCase().includes(q));
            if (ch) { addResult(book, 'Персонаж: ' + ch.name); return; }
            const tags = Array.isArray(book.tags) ? book.tags : [];
            const tag = tags.find(t => String(t).toLowerCase().includes(q));
            if (tag) { addResult(book, 'Тег: ' + tag); return; }
            const genres = Array.isArray(book.genres) ? book.genres : [];
            const genre = genres.find(g => String(g).toLowerCase().includes(q));
            if (genre) { addResult(book, 'Жанр: ' + genre); return; }
        });
    }
    return results;
}

function _renderSearchResults(query) {
    const container = document.getElementById('search-results-dropdown');
    if (!container) return;
    const results = _collectSearchResults(query);
    if (results.length === 0) {
        container.innerHTML = '<div class="search-empty">Ничего не найдено</div>';
        _showSearchDropdown();
        return;
    }
    container.innerHTML = results.slice(0, 30).map(r => {
        const coverHtml = bookCoverHtml(r.book, 'search-result-cover', { plainText: true, emptyAlt: true, defaultBg: '#eee' });
        return `
            <div class="search-result-item" data-book-id="${escapeHtml(r.book.id || '')}" tabindex="0">
                ${coverHtml}
                <div class="search-result-info">
                    <div class="search-result-title">${escapeHtml(r.book.title || 'Без названия')}</div>
                    <div class="search-result-author">${escapeHtml(r.reason || r.book.author || 'Неизвестен')}</div>
                </div>
            </div>`;
    }).join('');
    container.onclick = (e) => {
        const item = e.target.closest('.search-result-item');
        if (!item) return;
        const input = document.getElementById('search-input');
        _recordSearchHistory(input ? input.value : '');
        closeSearchField();
        goToBookFromSearchById(item.dataset.bookId);
    };
    container.onkeydown = (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        const item = e.target.closest('.search-result-item');
        if (!item) return;
        e.preventDefault();
        item.click();
    };
    _showSearchDropdown();
}

function _renderSearchHistory() {
    const container = document.getElementById('search-results-dropdown');
    if (!container) return;
    const history = _pruneSearchHistory();
    if (history.length === 0) {
        container.innerHTML = '<div class="search-empty">История поиска пуста</div>';
        _showSearchDropdown();
        return;
    }
    container.innerHTML = '<div class="search-history-title">Недавние запросы</div>' + history.map(item =>
        `<div class="search-history-item" data-query="${escapeHtml(item.q)}" tabindex="0">${escapeHtml(item.q)}</div>`
    ).join('');
    container.onclick = (e) => {
        const item = e.target.closest('.search-history-item');
        if (!item) return;
        const input = document.getElementById('search-input');
        if (input) { input.value = item.dataset.query; input.focus(); }
        _renderSearchResults(item.dataset.query);
    };
    container.onkeydown = (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        const item = e.target.closest('.search-history-item');
        if (!item) return;
        e.preventDefault();
        item.click();
    };
    _showSearchDropdown();
}

function _renderSearchHint() {
    const container = document.getElementById('search-results-dropdown');
    if (!container) return;
    container.innerHTML = '<div class="search-empty">Введите минимум 2 символа</div>';
    _showSearchDropdown();
}

const _handleSearchInputDebounced = debounce((value) => {
    if (!_searchOpen) return;
    const q = String(value || '').trim();
    if (!q) { _renderSearchHistory(); return; }
    if (q.length < 2) { _renderSearchHint(); return; }
    _renderSearchResults(q);
}, 200);

function handleSearchInput(value) {
    _handleSearchInputDebounced(value);
}

function handleSearchKeydown(event) {
    if (event.key === 'Escape') { closeSearchField(); return; }
    if (event.key !== 'Enter') return;
    const value = event.target.value.trim();
    if (value.length < 2) return;
    _recordSearchHistory(value);
    _renderSearchResults(value);
}

async function goToBookFromSearchById(bookId) {
    closeSearchField();
    if (!bookId || typeof openDetails !== 'function') return;
    // Ищем актуальную позицию по id: индекс слота мог измениться после синхронизации.
    const found = findBookByIdLocal(bookId);
    if (found) { await openDetails(found.category, found.index); return; }
    const book = await getBookById(bookId);
    if (book) await openDetails(book.cabinet, book.slot);
}

// Панель привязана к экрану — пересчитываем позицию при изменении размера окна.
window.addEventListener('resize', () => { if (_searchOpen) _positionSearchDropdown(); });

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
            // Сначала приводим облако к импортированному набору, иначе syncAll()
            // вернёт книги, которых нет в файле (импорт не «заменит» библиотеку).
            if (typeof replaceCloudDataWithLocal === 'function') {
                try { await replaceCloudDataWithLocal(); } catch (e) { console.warn('Не удалось очистить облако при импорте:', e); }
            }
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
    // A11y: роли модалок и доступность контекстных меню.
    if (typeof initModalA11y === 'function') initModalA11y();
    if (typeof initMenuA11y === 'function') initMenuA11y();
    setTimeout(async () => {
        if (typeof checkSession === 'function') await checkSession();
    }, 100);
});
