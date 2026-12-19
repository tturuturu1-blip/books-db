// js/library.js
// ============================================================
// Шкафы, полки, плитка, книга-модал, drag & drop, контекстное меню.
// Использует делегирование событий для работы клонов.
// ============================================================

let draggedItem = null;
let tempSpineImage = '';
let tempCoverImage = '';

// Иконки кнопки тулбара библиотеки: карандаш ↔ крестик (свернуть/отмена).
const ICON_TOOLBAR_EDIT = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"></path></svg>`;
const ICON_TOOLBAR_CLOSE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>`;

async function renderLibrary() {
    initLibraryFab();
    updateLibraryFabVisibility();
    if (state.libraryViewMode === 'grid') {
        document.getElementById('cabinets-container').style.display = 'none';
        document.getElementById('grid-view-container').classList.add('active');
        renderGridView();
    } else {
        document.getElementById('cabinets-container').style.display = 'flex';
        document.getElementById('grid-view-container').classList.remove('active');
        renderShelvesView();
    }
    updateAllBookSelections();
}

function renderShelvesView() {
    const container = document.getElementById('cabinets-container');
    container.innerHTML = '';
    // Сбрасываем прежний обработчик прокрутки: при уменьшении числа шкафов
    // он мог бы ссылаться на уже удалённые узлы и вызывать рывки прокрутки.
    container.onscroll = null;
    // Возвращаем исходные стили прокрутки: если шкафов стало ≤ 2, ветка с клонами
    // не выполнится, и раньше здесь мог остаться scroll-snap-type: none.
    container.style.scrollSnapType = 'x mandatory';
    container.style.scrollBehavior = '';

    CABINETS.forEach(cab => {
        const totalSlots = state.library[cab].length;
        const subCabinetsCount = Math.ceil(totalSlots / TOTAL_SLOTS);

        for (let c = 0; c < subCabinetsCount; c++) {
            const cabinetDiv = document.createElement('div');
            cabinetDiv.className = 'cabinet';
            cabinetDiv.dataset.cabinet = cab;

            const labelDiv = document.createElement('div');
            labelDiv.className = 'cabinet-label';
            
            if (subCabinetsCount > 1) {
                labelDiv.textContent = `${CABINET_LABELS[cab]} ${c + 1}/${subCabinetsCount}`;
            } else {
                labelDiv.textContent = CABINET_LABELS[cab];
            }
            
            cabinetDiv.appendChild(labelDiv);

            for (let s = 0; s < SHELVES_PER_CABINET; s++) {
                const shelfDiv = document.createElement('div');
                shelfDiv.className = 'shelf';
                const booksWrapper = document.createElement('div');
                booksWrapper.className = 'books-wrapper';

                for (let i = 0; i < SLOTS_PER_SHELF; i++) {
                    const globalSlot = c * TOTAL_SLOTS + s * SLOTS_PER_SHELF + i;
                    const heightClass = globalSlot % 4 === 0 ? 'h-tall' : (globalSlot % 3 === 0 ? 'h-short' : '');
                    
                    const book = state.library[cab][globalSlot];
                    booksWrapper.appendChild(createBookElement(cab, globalSlot, heightClass, book));
                }
                shelfDiv.appendChild(booksWrapper);
                cabinetDiv.appendChild(shelfDiv);
            }

            const legsDiv = document.createElement('div');
            legsDiv.className = 'cabinet-legs';
            cabinetDiv.appendChild(legsDiv);
            container.appendChild(cabinetDiv);
        }
    });

    // --- НАДЕЖНАЯ ЛОГИКА БЕСКОНЕЧНОЙ ПРОКРУТКИ ---
    const cabinets = Array.from(container.children);
    if (cabinets.length > 2) {
        const prependClones = cabinets.slice(-2).map(c => c.cloneNode(true));
        const appendClones = cabinets.slice(0, 2).map(c => c.cloneNode(true));
        
        prependClones.forEach(clone => container.insertBefore(clone, container.firstChild));
        appendClones.forEach(clone => container.appendChild(clone));

        container.style.scrollSnapType = 'none';
        
        requestAnimationFrame(() => {
            container.scrollLeft = cabinets[0].offsetLeft;
            setTimeout(() => {
                container.style.scrollSnapType = 'x mandatory';
            }, 50);
        });

        let scrollTimeout;
        let isResetting = false;
        
        container.onscroll = () => {
            if (isResetting) return;
            clearTimeout(scrollTimeout);
            
            scrollTimeout = setTimeout(() => {
                const maxScroll = container.scrollWidth - container.clientWidth;
                const currentScroll = container.scrollLeft;
                
                const firstOriginal = cabinets[0];
                const lastOriginal = cabinets[cabinets.length - 1];
                const originalWidth = lastOriginal.offsetLeft + lastOriginal.offsetWidth - firstOriginal.offsetLeft;

                let targetScroll = null;

                if (currentScroll >= maxScroll - 30) {
                    targetScroll = currentScroll - originalWidth;
                } else if (currentScroll <= 30) {
                    targetScroll = currentScroll + originalWidth;
                }

                if (targetScroll !== null) {
                    isResetting = true;
                    container.style.scrollSnapType = 'none';
                    container.style.scrollBehavior = 'auto';
                    container.scrollLeft = targetScroll;
                    
                    requestAnimationFrame(() => {
                        container.style.scrollBehavior = '';
                        container.style.scrollSnapType = 'x mandatory';
                        setTimeout(() => { isResetting = false; }, 50);
                    });
                }
            }, 150); 
        };
    }

    // --- ДЕЛЕГИРОВАНИЕ СОБЫТИЙ (РАБОТАЕТ ДЛЯ КЛОНОВ) ---
    container.onclick = (e) => {
        const bookDiv = e.target.closest('.book');
        if (!bookDiv) return;
        e.stopPropagation();
        
        const cab = bookDiv.dataset.cabinet;
        const slot = parseInt(bookDiv.dataset.slot);
        const isEmpty = bookDiv.classList.contains('empty');
        
        // Закрываем меню плавающей кнопки при взаимодействии с книгами
        closeLibraryFabMenu();

        // Режим выбора книг: клик по книге переключает её выбор (во всех шкафах)
        if (shelfSelectionMode) {
            if (!isEmpty) toggleBookSelection(bookDiv);
            return;
        }
        
        if (isEmpty) {
            openBookModal(cab, slot, true);
        } else {
            // Клик по книге — сразу переходим на страницу с информацией о книге
            if (typeof openDetails === 'function') openDetails(cab, slot);
        }
    };

    // Контекстное меню по правому клику на книге (делегирование, работает и для клонов)
    container.oncontextmenu = (e) => {
        const bookDiv = e.target.closest('.book');
        if (!bookDiv || bookDiv.classList.contains('empty')) return;
        e.preventDefault();
        openContextMenu(e, bookDiv.dataset.cabinet, parseInt(bookDiv.dataset.slot));
    };

    // Обработчики drag&drop назначаем через свойства (а не addEventListener),
    // чтобы при каждой перерисовке они заменялись, а не накапливались.
    container.ondragstart = (e) => {
        const bookDiv = e.target.closest('.book');
        if (!bookDiv || bookDiv.classList.contains('empty')) return;
        draggedItem = { cabinet: bookDiv.dataset.cabinet, slot: parseInt(bookDiv.dataset.slot) };
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', '');
    };

    container.ondragover = (e) => {
        if (e.target.closest('.book')) e.preventDefault();
    };

    container.ondrop = (e) => {
        const bookDiv = e.target.closest('.book');
        if (!bookDiv) return;
        e.preventDefault();
        handleDrop(e, bookDiv.dataset.cabinet, parseInt(bookDiv.dataset.slot));
    };
}

// ============================================================
// РЕЖИМ ВЫБОРА КНИГ (перемещение / удаление во всех шкафах)
// ============================================================
let shelfSelectionMode = null; // { action: 'move'|'delete', targetCabinet, selected: Set }
let libraryFabMenuOpen = false;

// --- Тулбар библиотеки (вместо плавающей кнопки, итерация 12) ---
function initLibraryFab() {
    const bar = document.getElementById('library-toolbar-actions');
    if (!bar || bar.dataset.bound === '1') return;
    bar.dataset.bound = '1';
    bar.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-fab]');
        if (!btn) return;
        e.stopPropagation();
        handleLibraryFabClick(btn.dataset.fab);
    });
}

function updateLibraryFabVisibility() {
    // Тулбар — часть страницы библиотеки; отдельной плавающей кнопки больше нет.
    updateLibraryFabUI();
}

function handleLibraryFabClick(action) {
    if (action === 'edit') {
        // В режиме выбора та же кнопка (крестик) отменяет выбор.
        if (shelfSelectionMode) cancelShelfSelection();
        else toggleLibraryFabMenu();
        return;
    }
    if (shelfSelectionMode) {
        if (action === 'move-confirm') performShelfMove();
        else if (action === 'delete-confirm') performShelfDelete();
        else if (action === 'cancel') cancelShelfSelection();
        return;
    }
    // «Переместить»: сразу выбор книг, шкаф спрашиваем после подтверждения.
    if (action === 'move') startShelfSelection('move', null);
    else if (action === 'delete') startShelfSelection('delete', null);
}

function toggleLibraryFabMenu() {
    if (shelfSelectionMode) return;
    libraryFabMenuOpen = !libraryFabMenuOpen;
    updateLibraryFabUI();
}

function closeLibraryFabMenu() {
    if (!libraryFabMenuOpen) return;
    libraryFabMenuOpen = false;
    updateLibraryFabUI();
}

function updateLibraryFabUI() {
    const bar = document.getElementById('library-toolbar-actions');
    if (!bar) return;
    const sel = shelfSelectionMode;
    bar.classList.toggle('fab-menu-open', !sel && libraryFabMenuOpen);
    bar.classList.toggle('fab-selection-move', !!sel && sel.action === 'move');
    bar.classList.toggle('fab-selection-delete', !!sel && sel.action === 'delete');

    // «Редактировать» при раскрытии превращается в крестик (свернуть/отмена).
    const editBtn = document.getElementById('library-edit-btn');
    if (editBtn) {
        const expanded = !!sel || libraryFabMenuOpen;
        editBtn.innerHTML = expanded ? ICON_TOOLBAR_CLOSE : ICON_TOOLBAR_EDIT;
        editBtn.title = expanded ? 'Свернуть' : 'Редактировать';
        editBtn.setAttribute('aria-label', editBtn.title);
        editBtn.classList.toggle('active', expanded);
    }
}

// --- Выбор целевого шкафа для перемещения ---
function openShelfMoveModal() {
    closeLibraryFabMenu();
    const options = document.getElementById('shelf-move-options');
    if (!options) return;
    options.innerHTML = '';
    CABINETS.forEach(cab => {
        const btn = document.createElement('button');
        btn.className = 'btn-save';
        btn.textContent = CABINET_LABELS[cab];
        btn.onclick = () => selectShelfMoveTarget(cab);
        options.appendChild(btn);
    });
    document.getElementById('shelf-move-modal').style.display = 'flex';
}

function closeShelfMoveModal() {
    const modal = document.getElementById('shelf-move-modal');
    if (modal) modal.style.display = 'none';
}

function selectShelfMoveTarget(targetCabinet) {
    closeShelfMoveModal();
    // Если книги уже выбраны — применяем перенос к текущему выбору.
    if (shelfSelectionMode && shelfSelectionMode.action === 'move') {
        shelfSelectionMode.targetCabinet = targetCabinet;
        performShelfMove();
        return;
    }
    startShelfSelection('move', targetCabinet);
}

// --- Режим выбора книг во всех шкафах ---
function startShelfSelection(action, targetCabinet) {
    shelfSelectionMode = { action, targetCabinet: targetCabinet || null, selected: new Set() };
    libraryFabMenuOpen = false;
    setShelfSelectionUI();
    updateAllBookSelections();
    if (action === 'move') showToast('Выберите книги и нажмите «Переместить выбранные»', 'info');
    else showToast('Выберите книги и нажмите «Удалить выбранные»', 'info');
}

function cancelShelfSelection() {
    shelfSelectionMode = null;
    setShelfSelectionUI();
    updateAllBookSelections();
}

function setShelfSelectionUI() {
    const active = !!shelfSelectionMode;
    document.body.classList.toggle('library-selection-active', active);
    updateLibraryFabUI();
}

function toggleBookSelection(bookDiv) {
    if (!shelfSelectionMode) return;
    const bookId = bookDiv.dataset.bookId;
    if (!bookId) return;
    if (shelfSelectionMode.selected.has(bookId)) shelfSelectionMode.selected.delete(bookId);
    else shelfSelectionMode.selected.add(bookId);
    updateAllBookSelections();
}

function updateAllBookSelections() {
    const selected = shelfSelectionMode ? shelfSelectionMode.selected : new Set();
    document.querySelectorAll('.book.filled, .grid-book-item').forEach(el => {
        const cb = el.querySelector('.book-select-checkbox');
        if (!cb) return;
        cb.classList.toggle('checked', selected.has(el.dataset.bookId));
    });
}

async function performShelfMove() {
    if (!shelfSelectionMode || shelfSelectionMode.action !== 'move') return;
    const { targetCabinet, selected } = shelfSelectionMode;
    const ids = Array.from(selected);
    if (ids.length === 0) { showToast('Выберите хотя бы одну книгу', 'error'); return; }
    // Шкаф выбираем после выбора книг: открываем окно, выбор сохраняется.
    if (!targetCabinet) { openShelfMoveModal(); return; }

    try {
        // getBooksByCabinet() уже отфильтровывает tombstone-записи (их слоты свободны).
        const targetBooks = await getBooksByCabinet(targetCabinet);
        const usedSlots = new Set(targetBooks.map(b => b.slot));
        const freeSlots = [];
        let s = 0;
        while (freeSlots.length < ids.length) {
            if (!usedSlots.has(s)) freeSlots.push(s);
            s++;
        }
        await moveBookRecords(ids.map((id, i) => ({ id, cabinet: targetCabinet, slot: freeSlots[i] })));
        await syncLibraryFromDb();
        invalidateAuthorCache(); invalidateGenreCache(); invalidateTagsCache();
        cancelShelfSelection();
        await renderLibrary();
        if (typeof syncAll === 'function') syncAll();
        showToast('Книги перемещены', 'success');
    } catch (err) {
        showToast('Не удалось переместить: ' + err.message, 'error');
    }
}

async function performShelfDelete() {
    if (!shelfSelectionMode || shelfSelectionMode.action !== 'delete') return;
    const ids = Array.from(shelfSelectionMode.selected);
    if (ids.length === 0) { showToast('Выберите хотя бы одну книгу', 'error'); return; }
    if (!await showConfirm('Удалить книги', `Удалить выбранные книги (${ids.length}) навсегда?`)) return;

    try {
        // Мягкое удаление (tombstone), как и при одиночном удалении: если офлайн,
        // синхронизация удалит книги из облака позже, и они не «воскреснут».
        // Вместе с книгой помечаем её записи календаря, чтобы не оставалось «фантомов».
        // Из облака удаляем батчами по 25.
        await Promise.all(ids.map(id => deleteBookWithCalendar(id)));
        if (typeof deleteBookFromCloud === 'function') {
            for (let i = 0; i < ids.length; i += 25) {
                await Promise.all(ids.slice(i, i + 25).map(id => deleteBookFromCloud(id)));
            }
        }
        await syncLibraryFromDb();
        await syncCalendarFromDb();
        invalidateAuthorCache(); invalidateGenreCache(); invalidateTagsCache();
        cancelShelfSelection();
        await renderLibrary();
        if (typeof syncAll === 'function') syncAll();
        showToast('Книги удалены', 'success');
    } catch (err) {
        showToast('Ошибка удаления: ' + err.message, 'error');
    }
}

function createBookElement(cabinet, slot, heightClass, bookData) {
    const book = bookData;
    const bookDiv = document.createElement('div');
    let dynamicWidthClass = '';
    if (book && book.title) {
        const len = book.title.length;
        if (len > 22) dynamicWidthClass = 'extra-wide-spine';
        else if (len > 14) dynamicWidthClass = 'wide-spine';
    }

    bookDiv.className = `book ${heightClass} ${dynamicWidthClass}`;
    bookDiv.dataset.cabinet = cabinet;
    bookDiv.dataset.slot = slot;

    if (book) {
        bookDiv.draggable = true;
        bookDiv.classList.add('filled');

        if (book.spineImage) {
            bookDiv.style.backgroundColor = 'transparent';
            bookDiv.style.border = 'none';
            bookDiv.style.boxShadow = 'none';
            const img = document.createElement('img');
            img.src = book.spineImage;
            img.className = 'book-img-spine';
            img.alt = book.title || '';
            bookDiv.appendChild(img);
        } else {
            bookDiv.style.backgroundColor = sanitizeColor(book.color, '#fcfaf5');
            const contentDiv = document.createElement('div');
            contentDiv.className = 'spine-content';

            const textDiv = document.createElement('div');
            textDiv.className = 'spine-text';
            textDiv.textContent = book.title || '';
            textDiv.style.color = getContrastTextColor(book.color || '#fcfaf5');
            contentDiv.appendChild(textDiv);

            bookDiv.appendChild(contentDiv);
        }
        bookDiv.title = `${book.title || ''} — ${book.author || ''}`;
        bookDiv.dataset.bookId = book.id || '';

        const checkbox = document.createElement('div');
        checkbox.className = 'book-select-checkbox';
        checkbox.dataset.bookId = book.id || '';
        bookDiv.appendChild(checkbox);
    } else {
        bookDiv.classList.add('empty');
    }
    return bookDiv;
}

function renderGridView() {
    const container = document.getElementById('grid-view-container');
    container.innerHTML = '';
    // Контекстное меню по правому клику на книге в режиме плитки
    container.oncontextmenu = (e) => {
        const item = e.target.closest('.grid-book-item');
        if (!item) return;
        e.preventDefault();
        openContextMenu(e, item.dataset.cabinet, parseInt(item.dataset.slot));
    };

    CABINETS.forEach(cab => {
        const books = state.library[cab].filter(b => b !== null);
        
        const groupDiv = document.createElement('div');
        groupDiv.className = 'grid-cabinet-group';

        const headerDiv = document.createElement('div');
        headerDiv.className = 'grid-cabinet-header';
        const titleDiv = document.createElement('div');
        titleDiv.className = 'grid-cabinet-title';
        titleDiv.textContent = CABINET_LABELS[cab];
        headerDiv.appendChild(titleDiv);

        const addBtn = document.createElement('button');
        addBtn.className = 'block-add-btn';
        addBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>';
        addBtn.title = 'Добавить книгу';
        addBtn.onclick = (e) => { e.stopPropagation(); openAddBookFromGrid(cab); };
        headerDiv.appendChild(addBtn);
        groupDiv.appendChild(headerDiv);

        const wrapper = document.createElement('div');
        wrapper.className = 'grid-books-wrapper';

        if (books.length === 0) {
            wrapper.innerHTML = '<div style="color:#888; font-style:italic; font-size:14px; padding:10px 0;">Пусто</div>';
        } else {
            books.forEach(book => {
                const itemDiv = document.createElement('div');
                itemDiv.className = 'grid-book-item';
                itemDiv.dataset.bookId = book.id || '';
                const realIndex = state.library[cab].indexOf(book);
                itemDiv.dataset.cabinet = cab;
                itemDiv.dataset.slot = realIndex;
                itemDiv.onclick = (e) => {
                    e.stopPropagation();
                    if (shelfSelectionMode) { toggleBookSelection(itemDiv); return; }
                    if (typeof openDetails === 'function') openDetails(cab, realIndex);
                };

                const coverHtml = bookCoverHtml(book, 'grid-book-cover', {
                    spanStyle: "font-family:'Playfair Display',serif; font-size:11px; font-weight:600; line-height:1.1; max-height:80%; overflow:hidden; padding:2px; display:-webkit-box; -webkit-line-clamp:4; -webkit-box-orient:vertical;"
                });
                itemDiv.innerHTML = `${coverHtml}<div class="grid-book-title">${escapeHtml(book.title)}</div>`;

                const checkbox = document.createElement('div');
                checkbox.className = 'book-select-checkbox';
                checkbox.dataset.bookId = book.id || '';
                itemDiv.appendChild(checkbox);

                wrapper.appendChild(itemDiv);
            });
        }
        groupDiv.appendChild(wrapper);
        container.appendChild(groupDiv);
    });
}

async function handleDrop(e, targetCabinet, targetSlot) {
    if (!draggedItem) return;
    const src = draggedItem;
    draggedItem = null;
    if (src.cabinet === targetCabinet && src.slot === targetSlot) return;

    const srcBook = state.library[src.cabinet][src.slot];
    const targetBook = state.library[targetCabinet][targetSlot];
    if (!srcBook) return;

    try {
        const moves = [{ id: srcBook.id, cabinet: targetCabinet, slot: targetSlot }];
        if (targetBook) moves.push({ id: targetBook.id, cabinet: src.cabinet, slot: src.slot });
        await moveBookRecords(moves);
        await syncLibraryFromDb();
        invalidateAuthorCache(); invalidateGenreCache(); invalidateTagsCache();
        await renderLibrary();
        if (typeof syncAll === 'function') syncAll();
    } catch (err) {
        showToast('Не удалось переместить книгу', 'error');
    }
}

function openContextMenu(e, cabinet, slot) {
    state.editContext = { ...state.editContext, category: cabinet, index: slot, bookId: state.library[cabinet][slot]?.id || null };
    const menu = document.getElementById('context-menu');
    let x = e.clientX, y = e.clientY;
    if (x + 190 > window.innerWidth) x = window.innerWidth - 200;
    if (y + 150 > window.innerHeight) y = window.innerHeight - 160;
    menu.style.top = y + 'px'; menu.style.left = x + 'px';
    menu.classList.add('show');
}

async function ctxDetails() {
    document.getElementById('context-menu').classList.remove('show');
    const { category, index } = state.editContext;
    if (typeof openDetails === 'function') await openDetails(category, index);
}

async function ctxEdit() {
    document.getElementById('context-menu').classList.remove('show');
    const { category, index } = state.editContext;
    openBookModal(category, index, false);
}

async function ctxDelete() {
    document.getElementById('context-menu').classList.remove('show');
    const { category, index } = state.editContext;
    const book = state.library[category][index];
    if (!book || !book.id) return;
    if (!await showConfirm('Удалить книгу', `Удалить «${book.title}» навсегда?`)) return;
    
    try {
        // Вместе с книгой помечаем её записи календаря (tombstone), чтобы они
        // не оставались в БД/облаке как невидимые «фантомы».
        await deleteBookWithCalendar(book.id);
        if (typeof deleteBookFromCloud === 'function') await deleteBookFromCloud(book.id);
        await syncLibraryFromDb();
        await syncCalendarFromDb();
        invalidateAuthorCache(); invalidateGenreCache(); invalidateTagsCache();
        await renderLibrary();
        if (typeof syncAll === 'function') syncAll();
        showToast('Книга удалена', 'success');
    } catch (err) {
        showToast('Ошибка удаления: ' + err.message, 'error');
    }
}

function ctxMoveToCabinet() {
    document.getElementById('context-menu').classList.remove('show');
    state.editContext.moveSource = { ...state.editContext };
    document.getElementById('move-cabinet-modal').style.display = 'flex';
}

function closeMoveCabinetModal() {
    closeAllCustomDropdowns();
    document.getElementById('move-cabinet-modal').style.display = 'none';
}

async function executeMoveToCabinet(targetCab) {
    const src = state.editContext.moveSource;
    if (!src) return;
    const { category, index } = src;
    const book = state.library[category][index];
    if (!book || !book.id) { closeMoveCabinetModal(); return; }
    if (targetCab === category) { closeMoveCabinetModal(); return; }

    const targetGrid = state.library[targetCab];
    const emptySlot = targetGrid.findIndex(b => b === null);
    if (emptySlot === -1) {
        showToast('В этом шкафу нет свободного места', 'error');
        closeMoveCabinetModal();
        return;
    }

    try {
        await updateBookRecord(book.id, { cabinet: targetCab, slot: emptySlot });
        await syncLibraryFromDb();
        await renderLibrary();
        if (typeof syncAll === 'function') syncAll();
    } catch (err) {
        showToast('Не удалось перенести: ' + err.message, 'error');
    }
    closeMoveCabinetModal();
}

function openAddBookFromGrid(cabinet) {
    const emptySlot = state.library[cabinet].findIndex(b => b === null);
    if (emptySlot !== -1) openBookModal(cabinet, emptySlot, true);
    else showToast('В этом разделе нет свободного места', 'error');
}

function openBookModal(cabinet, slot, isNew) {
    state.editContext.category = cabinet;
    state.editContext.index = slot;
    state.editContext.isNew = isNew;
    state.bookModalSource = 'library';
    // Поле выбора шкафа показываем только при добавлении через меню «Добавить».
    const cabinetField = document.getElementById('book-cabinet-field');
    if (cabinetField) cabinetField.style.display = 'none';

    const book = isNew ? null : state.library[cabinet][slot];
    state.editContext.bookId = book?.id || null;

    document.getElementById('book-modal-title').textContent = isNew ? 'Добавить книгу' : 'Редактировать книгу';
    document.getElementById('book-title').value = book ? book.title : '';

    // Единый блок «Настройка обложки и корешка книги» + цвет корешка доступны
    // всегда: и в режиме полок, и в плитке, и при добавлении из панели навигации.
    document.getElementById('book-spine-subblock').style.display = '';
    document.getElementById('book-color-field').style.display = '';

    tempCoverImage = book?.cover || '';
    setBookCoverPreview(tempCoverImage);
    const coverStatus = document.getElementById('book-cover-status');
    if (coverStatus) { coverStatus.textContent = ''; coverStatus.style.color = ''; }

    document.getElementById('book-color').value = book?.color || '#fcfaf5';
    tempSpineImage = book?.spineImage || '';
    updateModalSpineUI();

    const authorsContainer = document.getElementById('author-inputs-container');
    authorsContainer.innerHTML = '';
    let authorsArr = [''];
    if (book && book.author) {
        const split = book.author.split(',').map(a => a.trim()).filter(Boolean);
        if (split.length > 0) authorsArr = split;
    }
    authorsArr.forEach((a, i) => addAuthorRow(i === 0, a));

    document.getElementById('book-modal').style.display = 'flex';
    if (isNew) setTimeout(() => document.getElementById('book-title')?.focus(), 100);
}

function closeBookModal() {
    closeAllCustomDropdowns();
    document.getElementById('book-modal').style.display = 'none';
    document.querySelectorAll('.author-suggestions').forEach(el => el.classList.remove('show'));
}

// Маршрутизация сохранения из единой модалки по источнику (библиотека / список желаний).
function saveBookModal() {
    if (state.bookModalSource === 'wishlist') return saveWishlistBook();
    return saveBook();
}

// Показывает превью обложки в единой модалке книги.
function setBookCoverPreview(url) {
    const img = document.getElementById('book-cover-preview');
    const container = document.getElementById('book-cover-preview-container');
    const urlInput = document.getElementById('book-cover-url');
    if (!img || !container) return;
    if (url) {
        img.src = url;
        container.style.display = 'flex';
        if (urlInput) urlInput.value = url;
    } else {
        img.src = '';
        container.style.display = 'none';
        if (urlInput) urlInput.value = '';
    }
}

async function handleBookCoverFile(event) {
    const file = event.target.files[0];
    const statusEl = document.getElementById('book-cover-status');
    if (!file) return;
    try {
        statusEl.textContent = 'Обработка…'; statusEl.style.color = '#888';
        tempCoverImage = await compressImage(file, 800, 0.75);
        statusEl.textContent = '✓ Готово'; statusEl.style.color = '#28a745';
        setBookCoverPreview(tempCoverImage);
    } catch (err) {
        statusEl.textContent = '✗ ' + (err.message || 'Ошибка'); statusEl.style.color = '#d9534f';
    }
    event.target.value = '';
}

function applyBookCoverUrl() {
    const url = document.getElementById('book-cover-url').value.trim();
    const statusEl = document.getElementById('book-cover-status');
    if (!url) { statusEl.textContent = ''; return; }
    if (!isImageUrl(url)) { statusEl.textContent = '✗ Некорректная ссылка'; statusEl.style.color = '#d9534f'; return; }
    statusEl.textContent = 'Загрузка…'; statusEl.style.color = '#888';
    const img = new Image();
    img.onload = () => {
        tempCoverImage = url;
        statusEl.textContent = '✓ Готово'; statusEl.style.color = '#28a745';
        setBookCoverPreview(url);
    };
    img.onerror = () => { statusEl.textContent = '✗ Ошибка загрузки'; statusEl.style.color = '#d9534f'; };
    img.src = url;
}

function updateModalSpineUI() {
    document.getElementById('modal-spine-url').value = '';
    const statusEl = document.getElementById('cover-status');
    if (statusEl) { statusEl.textContent = ''; statusEl.style.color = ''; }
    const preview = document.getElementById('modal-spine-preview');
    const img = document.getElementById('modal-spine-img');
    if (tempSpineImage) { img.src = tempSpineImage; preview.style.display = 'flex'; }
    else { img.src = ''; preview.style.display = 'none'; }
}

async function handleSpineFileInModal(event) {
    const file = event.target.files[0];
    const statusEl = document.getElementById('cover-status');
    if (!file) return;
    try {
        statusEl.textContent = 'Обработка…'; statusEl.style.color = '#888';
        tempSpineImage = await compressImage(file, 800, 0.75);
        statusEl.textContent = '✓ Готово'; statusEl.style.color = '#28a745';
        document.getElementById('modal-spine-img').src = tempSpineImage;
        document.getElementById('modal-spine-preview').style.display = 'flex';
    } catch (err) {
        statusEl.textContent = '✗ ' + (err.message || 'Ошибка'); statusEl.style.color = '#d9534f';
    }
    event.target.value = '';
}

function applySpineUrlInModal() {
    const url = document.getElementById('modal-spine-url').value.trim();
    const statusEl = document.getElementById('cover-status');
    if (!url) { statusEl.textContent = ''; return; }
    if (!isImageUrl(url)) { statusEl.textContent = '✗ Некорректная ссылка'; statusEl.style.color = '#d9534f'; return; }
    statusEl.textContent = 'Загрузка…'; statusEl.style.color = '#888';
    const img = new Image();
    img.onload = () => {
        tempSpineImage = url;
        statusEl.textContent = '✓ Готово'; statusEl.style.color = '#28a745';
        document.getElementById('modal-spine-img').src = url;
        document.getElementById('modal-spine-preview').style.display = 'flex';
    };
    img.onerror = () => {
        statusEl.textContent = '✗ Ошибка загрузки'; statusEl.style.color = '#d9534f';
        document.getElementById('modal-spine-preview').style.display = 'none';
    };
    img.src = url;
}

async function saveBook() {
    const title = document.getElementById('book-title').value.trim();
    const authorInputs = document.querySelectorAll('.book-author-input');
    const authors = Array.from(authorInputs).map(i => i.value.trim()).filter(Boolean);
    const author = authors.join(', ');

    if (!title) { showToast('Введите название книги', 'error'); return; }
    if (!author) { showToast('Введите хотя бы одного автора', 'error'); return; }

    const { category, index, isNew, bookId } = state.editContext;
    const existing = isNew ? null : state.library[category][index];

    const record = {
        id: bookId || generateUUID(),
        cabinet: category,
        slot: index,
        title, author,
        // Обложка и корешок задаются в едином блоке и общие для обоих режимов.
        cover: tempCoverImage || '',
        color: document.getElementById('book-color').value,
        // Узор больше не используется.
        pattern: '',
        spineImage: tempSpineImage || '',
        rating: existing?.rating || 0,
        genres: existing?.genres || [],
        tags: existing?.tags || [],
        series: existing?.series || '',
        subseries: existing?.subseries || '',
        volume: existing?.volume || 0,
        year: existing?.year || '',
        country: existing?.country || '',
        format: existing?.format || '',
        startDate: existing?.startDate || '',
        endDate: existing?.endDate || '',
        annotation: existing?.annotation || '',
        summary: existing?.summary || '',
        timeline: existing?.timeline || '',
        worldMap: existing?.worldMap || '',
        impressions: existing?.impressions || [],
        quotes: existing?.quotes || [],
        characters: existing?.characters || [],
        terms: existing?.terms || [],
        dailyProgress: existing?.dailyProgress || {},
        createdAt: existing?.createdAt || Date.now(),
        updatedAt: Date.now()
    };

    try {
        await saveBookRecord(record);
        if (existing && existing.title !== title && typeof propagateBookRename === 'function') {
            await propagateBookRename(record.id, existing.title, title);
        }
        await syncLibraryFromDb();
        await syncCalendarFromDb();
        invalidateAuthorCache(); invalidateGenreCache(); invalidateTagsCache();
        await renderLibrary();
        closeBookModal();
        if (typeof syncAll === 'function') syncAll();
        showToast('Книга сохранена', 'success');
    } catch (err) {
        showToast('Не удалось сохранить: ' + err.message, 'error');
    }
}

function addAuthorRow(isFirst, value) {
    const container = document.getElementById('author-inputs-container');
    const row = document.createElement('div');
    row.className = 'author-row';
    const removeBtnHtml = !isFirst ? `
        <button type="button" class="remove-author-btn" onclick="this.closest('.author-row').remove()" title="Удалить автора">
            <svg viewBox="0 0 24 24"><line x1="5" y1="12" x2="19" y2="12"></line></svg>
        </button>` : '';
    row.innerHTML = `
        <div class="author-input-wrap">
            <input type="text" class="book-author-input" value="${escapeHtml(value || '')}" autocomplete="off" placeholder="Начните вводить..." oninput="handleAuthorSearch(this)" onfocus="handleAuthorSearch(this)">
            <div class="custom-dropdown author-suggestions"></div>
        </div>
        ${removeBtnHtml}
        <button type="button" class="add-author-btn" onclick="addAuthorRow(false)" title="Добавить автора">
            <svg viewBox="0 0 24 24"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
        </button>`;
    container.appendChild(row);
}

const _handleAuthorSearchDebounced = debounce((input) => handleSuggestSearch(input, getAllAuthors), 180);
function handleAuthorSearch(input) { _handleAuthorSearchDebounced(input); }

function handleSuggestSearch(input, getListFunc) {
    const query = input.value.toLowerCase().trim();
    const dropdown = input.nextElementSibling;
    dropdown.innerHTML = '';
    if (query.length === 0) { dropdown.classList.remove('show'); return; }
    const matches = getListFunc().filter(a => a.toLowerCase().includes(query)).slice(0, 12);
    if (matches.length === 0) { dropdown.classList.remove('show'); return; }
    matches.forEach(item => {
        const div = document.createElement('div');
        div.className = 'suggestion-item';
        div.textContent = item;
        div.onmousedown = (e) => { e.preventDefault(); input.value = item; dropdown.classList.remove('show'); };
        dropdown.appendChild(div);
    });
    dropdown.classList.add('show');
}

const _handleTitleSearchDebounced = debounce(async (input) => {
    const query = input.value.toLowerCase().trim();
    const dropdown = input.nextElementSibling;
    if (!dropdown) return;
    if (query.length < 2) { dropdown.classList.remove('show'); return; }
    if (!isDbBooksCached()) {
        dropdown.innerHTML = '<div class="suggestion-item" style="color:#888; font-style:italic;">Загрузка базы…</div>';
        dropdown.classList.add('show');
    }
    const books = await fetchDbBooks();
    if (input.value.toLowerCase().trim() !== query) return;
    dropdown.innerHTML = '';
    if (!books || books.length === 0) { dropdown.classList.remove('show'); return; }
    const matches = new Set();
    books.forEach(b => {
        const title = b['Название'] || b['Title'] || '';
        if (title && title.toLowerCase().includes(query)) matches.add(title);
    });
    const arr = Array.from(matches).slice(0, 15);
    if (arr.length === 0) { dropdown.classList.remove('show'); return; }
    arr.forEach(title => {
        const div = document.createElement('div');
        div.className = 'suggestion-item';
        div.textContent = title;
        div.onmousedown = (e) => {
            e.preventDefault();
            input.value = title;
            dropdown.classList.remove('show');
            const matchBook = books.find(b => (b['Название'] || b['Title'] || '') === title);
            if (matchBook) {
                const authorField = matchBook['Автор(ы)'] || matchBook['Автор'] || matchBook['Author'] || '';
                if (authorField) {
                    // Заполняем всех авторов из базы: в пустые поля — по порядку,
                    // лишних добавляем новыми строками (раньше терялись все, кроме первого).
                    const authorsList = String(authorField).split(',').map(a => a.trim()).filter(Boolean);
                    const container = document.getElementById('author-inputs-container');
                    authorsList.forEach(name => {
                        const inputs = Array.from(document.querySelectorAll('.book-author-input'));
                        if (inputs.some(inp => inp.value.trim().toLowerCase() === name.toLowerCase())) return;
                        const emptyInput = inputs.find(inp => !inp.value.trim());
                        if (emptyInput) emptyInput.value = name;
                        else if (container) addAuthorRow(false, name);
                    });
                }
            }
        };
        dropdown.appendChild(div);
    });
    dropdown.classList.add('show');
}, 220);
function handleTitleSearch(input) { _handleTitleSearchDebounced(input); }

async function renderReadingNow() {
    const container = document.getElementById('reading-now-container');
    container.innerHTML = '';
    const books = state.library.reading.filter(Boolean);
    if (books.length === 0) {
        container.innerHTML = '<p class="text-center" style="font-size:1.2rem; color:#666; margin-top:50px;">Вы сейчас ничего не читаете.</p>';
        return;
    }
    books.forEach(book => {
        const slotIndex = state.library.reading.indexOf(book);
        // Единый helper обложки: цвет санитизируется, разметка не дублируется.
        const coverHtml = bookCoverHtml(book, '', {
            imgStyle: 'width:100%;height:100%;object-fit:cover;',
            fallbackStyle: "width:100%;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:5px;box-sizing:border-box;text-align:center;font-family:'Playfair Display',serif;font-size:10px;font-weight:600;line-height:1.1;overflow:hidden;",
            plainText: true,
            emptyAlt: true,
            defaultBg: '#eee'
        });
        const card = document.createElement('div');
        card.className = 'reading-now-card';
        card.innerHTML = `
            <div class="reading-now-cover">${coverHtml}</div>
            <div class="reading-now-info">
                <h3>${escapeHtml(book.title)}</h3>
                <p>${escapeHtml(book.author || '')}</p>
                <button class="btn-save" style="padding:6px 12px; font-size:13px; flex-grow:0;" onclick="openDetailsFromReadingNow(${slotIndex})">Подробнее</button>
            </div>`;
        container.appendChild(card);
    });
}

async function openDetailsFromReadingNow(slotIndex) {
    if (typeof openDetails === 'function') await openDetails('reading', slotIndex);
}

const RECOMMENDATION_DB = [
    { title: 'Дюна', author: 'Фрэнк Герберт', color: '#c2a06c' },
    { title: '1984', author: 'Джордж Оруэлл', color: '#4a4a4a' },
    { title: 'Гарри Поттер и философский камень', author: 'Дж. К. Роулинг', color: '#7b3d2e' },
    { title: 'Хоббит', author: 'Дж. Р. Р. Толкин', color: '#2e5c3b' },
    { title: 'Убить пересмешника', author: 'Харпер Ли', color: '#8f6d4e' },
    { title: 'Гордость и предубеждение', author: 'Джейн Остин', color: '#d48c8c' },
    { title: 'Цветы для Элджернона', author: 'Дэниел Киз', color: '#a4b49b' },
    { title: 'Три товарища', author: 'Эрих Мария Ремарк', color: '#3a3f4d' }
];

// Возвращает рекомендации, которых ещё нет в библиотеке. Общий helper для
// страницы «Рекомендации» и панели «Рекомендации» на главной странице.
function getUnreadRecommendations(limit = 5) {
    const readTitles = new Set();
    ['read', 'planned', 'dropped', 'reading', 'paused'].forEach(cab => {
        (state.library[cab] || []).forEach(b => { if (b && b.title) readTitles.add(b.title.toLowerCase()); });
    });
    const recSource = (typeof RECOMMENDATION_DB !== 'undefined') ? RECOMMENDATION_DB : [];
    return recSource.filter(b => !readTitles.has(b.title.toLowerCase())).slice(0, limit);
}

async function renderRecommendations() {
    const container = document.getElementById('recommendations-container');
    container.innerHTML = '';
    const recs = getUnreadRecommendations(5);
    if (recs.length === 0) {
        container.innerHTML = '<p class="text-center">Вы прочитали всё, что у нас есть в базе!</p>';
        return;
    }
    recs.forEach(rec => {
        const card = document.createElement('div');
        card.className = 'rec-card';
        card.innerHTML = `
            <div style="width:30px; height:90px; background:${escapeHtml(rec.color)}; border-radius:2px; border:1px solid #333; flex-shrink:0;"></div>
            <div>
                <h3 style="margin-bottom:5px; font-size:1.1rem;">${escapeHtml(rec.title)}</h3>
                <p style="margin:0; color:#666; font-size:0.9rem;">${escapeHtml(rec.author)}</p>
            </div>`;
        container.appendChild(card);
    });
}
