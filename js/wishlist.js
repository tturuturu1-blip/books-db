// js/wishlist.js
// ============================================================

let wishlistContext = { listId: null, bookId: null };
let editingWishlistBookContext = { listId: null, bookId: null };

async function renderWishlist() {
    const container = document.getElementById('wishlist-container');
    container.innerHTML = '';
    if (state.wishlist.length === 0) { container.innerHTML = '<p class="text-center">У вас пока нет списков желаний.</p>'; return; }

    state.wishlist.forEach(list => {
        const card = document.createElement('div');
        card.className = 'wishlist-card';

        const header = document.createElement('div');
        header.className = 'wishlist-header';
        header.innerHTML = `
            <div class="collection-title">${escapeHtml(list.name)}</div>
            <div class="wishlist-header-actions">
                <button class="icon-btn" data-act="edit" title="Переименовать">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"></path></svg>
                </button>
                <button class="icon-btn" data-act="delete" title="Удалить список">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
                </button>
                <button class="icon-btn" data-act="add" title="Добавить книгу">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
                </button>
            </div>`;
        header.querySelector('[data-act="edit"]').onclick = () => editWishlistName(list.id);
        header.querySelector('[data-act="delete"]').onclick = () => deleteWishlist(list.id);
        header.querySelector('[data-act="add"]').onclick = () => openWishlistBookModal(list.id);
        card.appendChild(header);

        const grid = document.createElement('div');
        grid.className = 'wishlist-books-grid';
        const books = Array.isArray(list.books) ? list.books : [];
        if (books.length === 0) grid.innerHTML = '<div style="font-size:12px; color:#888; width:100%; padding:10px 0;">Пусто</div>';
        else grid.innerHTML = books.map(book => createWishlistBookHtml(list.id, book, false)).join('');
        _bindWishlistGrid(grid);
        card.appendChild(grid);

        const completed = Array.isArray(list.completed) ? list.completed : [];
        if (completed.length > 0) {
            const h = document.createElement('div');
            h.style.cssText = 'margin-top:15px; margin-bottom:10px; font-weight:600; color:#28a745; border-top:1px dashed #ccc; padding-top:15px;';
            h.textContent = 'Выполнено';
            card.appendChild(h);
            const g = document.createElement('div');
            g.className = 'wishlist-books-grid';
            g.innerHTML = completed.map(book => createWishlistBookHtml(list.id, book, true)).join('');
            _bindWishlistGrid(g);
            card.appendChild(g);
        }
        container.appendChild(card);
    });
}

function createWishlistBookHtml(listId, book, isCompleted) {
    const title = escapeHtml(book.title || '');
    // id/listId идут в HTML-атрибуты — экранируем и не вставляем в inline-обработчики
    // (защита от инъекции через импортированные/облачные данные).
    const bookId = escapeHtml(book.id || '');
    const listAttr = escapeHtml(listId || '');
    const coverHtml = bookCoverHtml(book, 'wishlist-cover', {
        fixedBg: '#eee',
        fixedColor: '#333',
        spanStyle: "font-family:'Playfair Display',serif; font-size:9px; font-weight:600; line-height:1.1; max-height:80%; overflow:hidden; text-align:center; padding:2px;"
    });

    const checkAct = isCompleted ? 'uncomplete' : 'complete';
    const checkTitle = isCompleted ? 'Вернуть' : 'Отметить как выполнено';
    const checkedClass = isCompleted ? ' checked' : '';

    return `<div class="wishlist-book-item">
        <div class="wishlist-checkbox${checkedClass}" data-act="${checkAct}" data-list-id="${listAttr}" data-book-id="${bookId}" title="${checkTitle}"><svg viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"></polyline></svg></div>
        <div data-act="menu" data-list-id="${listAttr}" data-book-id="${bookId}">${coverHtml}</div>
        <div class="wishlist-book-title">${title}</div>
    </div>`;
}

// Делегирование кликов в сетке списка (работает для всех карточек сразу).
function _bindWishlistGrid(grid) {
    if (!grid) return;
    grid.onclick = (e) => {
        const el = e.target.closest('[data-act]');
        if (!el) return;
        const listId = el.dataset.listId;
        const bookId = el.dataset.bookId;
        const act = el.dataset.act;
        if (act === 'menu') { openWishlistContextMenu(e, listId, bookId); return; }
        e.stopPropagation();
        if (act === 'complete') moveToCompleted(listId, bookId);
        else if (act === 'uncomplete') moveToUncompleted(listId, bookId);
    };
}

async function createWishlist() {
    const name = document.getElementById('new-wishlist-name').value.trim();
    if (!name) return;
    try {
        await createWishlistRecord(name);
        document.getElementById('new-wishlist-name').value = '';
        await syncWishlistFromDb();
        await renderWishlist();
        if (typeof syncAll === 'function') syncAll();
    } catch (err) { showToast('Не удалось создать список: ' + err.message, 'error'); }
}

function editWishlistName(listId) {
    const list = state.wishlist.find(l => l.id === listId);
    if (!list) return;
    state.editContext.editListTarget = { type: 'wishlist', id: listId };
    document.getElementById('edit-list-name-title').textContent = 'Редактировать список';
    document.getElementById('edit-list-name-input').value = list.name;
    document.getElementById('edit-list-name-modal').style.display = 'flex';
}

async function deleteWishlist(listId) {
    const list = state.wishlist.find(l => l.id === listId);
    if (!list) return;
    if (!await showConfirm('Удалить список', `Удалить список «${list.name}»?`)) return;
    try {
        // Мягкое удаление (tombstone): офлайн-удаление не «воскреснет» после синхронизации.
        await deleteWishlistRecord(listId);
        // Удаляем и из облака сразу, если есть сеть.
        if (typeof deleteWishlistFromCloud === 'function') await deleteWishlistFromCloud(listId);
        await syncWishlistFromDb();
        await renderWishlist();
        if (typeof syncAll === 'function') syncAll();
    } catch (err) { showToast('Не удалось удалить: ' + err.message, 'error'); }
}

async function moveToCompleted(listId, bookId) {
    try {
        const list = await getWishlistById(listId);
        if (!list) return;
        const idx = (list.books || []).findIndex(b => b.id === bookId);
        if (idx === -1) return;
        const [book] = list.books.splice(idx, 1);
        if (!Array.isArray(list.completed)) list.completed = [];
        list.completed.push(book);
        await saveWishlistRecord(list);
        await syncWishlistFromDb();
        await renderWishlist();
        if (typeof syncAll === 'function') syncAll();
    } catch (err) { console.error(err); }
}

async function moveToUncompleted(listId, bookId) {
    try {
        const list = await getWishlistById(listId);
        if (!list || !Array.isArray(list.completed)) return;
        const idx = list.completed.findIndex(b => b.id === bookId);
        if (idx === -1) return;
        const [book] = list.completed.splice(idx, 1);
        if (!Array.isArray(list.books)) list.books = [];
        list.books.push(book);
        await saveWishlistRecord(list);
        await syncWishlistFromDb();
        await renderWishlist();
        if (typeof syncAll === 'function') syncAll();
    } catch (err) { console.error(err); }
}

function openWishlistContextMenu(e, listId, bookId) {
    e.stopPropagation();
    wishlistContext = { listId, bookId };
    const menu = document.getElementById('wishlist-context-menu');
    let x = e.clientX, y = e.clientY;
    if (x + 190 > window.innerWidth) x = window.innerWidth - 200;
    if (y + 150 > window.innerHeight) y = window.innerHeight - 160;
    menu.style.top = y + 'px'; menu.style.left = x + 'px';
    menu.classList.add('show');
}

function _findWishlistBook(list, bookId) {
    if (!list) return null;
    if (Array.isArray(list.books)) { const b = list.books.find(x => x.id === bookId); if (b) return b; }
    if (Array.isArray(list.completed)) return list.completed.find(x => x.id === bookId) || null;
    return null;
}

async function ctxWishlistDetails() {
    document.getElementById('wishlist-context-menu').classList.remove('show');
    const { listId, bookId } = wishlistContext;
    const list = state.wishlist.find(l => l.id === listId);
    if (!list) return;
    const book = _findWishlistBook(list, bookId);
    if (!book) return;
    if (typeof openDetails === 'function') await openDetails(null, null, book, 'wishlist');
}

function ctxWishlistEdit() {
    document.getElementById('wishlist-context-menu').classList.remove('show');
    const { listId, bookId } = wishlistContext;
    openWishlistBookModal(listId, bookId);
}

function ctxWishlistMove() {
    document.getElementById('wishlist-context-menu').classList.remove('show');
    const { listId, bookId } = wishlistContext;
    const optionsContainer = document.getElementById('move-to-list-options');
    optionsContainer.innerHTML = '';
    const targets = state.wishlist.filter(l => l.id !== listId);
    if (targets.length === 0) optionsContainer.innerHTML = '<p class="text-center" style="color:#888;">Нет других списков</p>';
    else {
        targets.forEach(list => {
            const btn = document.createElement('button');
            btn.className = 'btn-save'; btn.textContent = list.name;
            btn.onclick = () => executeMoveWishlistToList(listId, bookId, list.id);
            optionsContainer.appendChild(btn);
        });
    }
    document.getElementById('move-to-list-modal').style.display = 'flex';
}

async function executeMoveWishlistToList(sourceListId, bookId, targetListId) {
    try {
        const src = await getWishlistById(sourceListId);
        const target = await getWishlistById(targetListId);
        if (!src || !target) return;
        let book = (src.books || []).find(b => b.id === bookId);
        if (book) src.books = src.books.filter(b => b.id !== bookId);
        else if (Array.isArray(src.completed)) {
            book = src.completed.find(b => b.id === bookId);
            if (book) src.completed = src.completed.filter(b => b.id !== bookId);
        }
        if (!book) return;
        if (!Array.isArray(target.books)) target.books = [];
        // Дубликат проверяем по id, а не по названию: у разных книг бывают
        // одинаковые названия, а повторный перенос создавал копии.
        if (!target.books.some(b => b.id === book.id)) target.books.push(book);
        await saveWishlistRecord(src); await saveWishlistRecord(target);
        await syncWishlistFromDb(); await renderWishlist();
        if (typeof syncAll === 'function') syncAll();
    } catch (err) { console.error(err); }
    document.getElementById('move-to-list-modal').style.display = 'none';
}

async function ctxWishlistDelete() {
    document.getElementById('wishlist-context-menu').classList.remove('show');
    const { listId, bookId } = wishlistContext;
    try {
        const list = await getWishlistById(listId);
        if (!list) return;
        if (Array.isArray(list.books)) list.books = list.books.filter(b => b.id !== bookId);
        if (Array.isArray(list.completed)) list.completed = list.completed.filter(b => b.id !== bookId);
        await saveWishlistRecord(list);
        await syncWishlistFromDb(); await renderWishlist();
        if (typeof syncAll === 'function') syncAll();
    } catch (err) { console.error(err); }
}

// Открывает единую модалку книги в режиме списка желаний (только обложка).
function openWishlistBookModal(listId, bookId = null) {
    editingWishlistBookContext = { listId, bookId };
    state.bookModalSource = 'wishlist';
    // В списках желаний выбор шкафа не нужен.
    state.editContext.pickCabinet = false;
    const cabinetField = document.getElementById('book-cabinet-field');
    if (cabinetField) cabinetField.style.display = 'none';
    const isEdit = bookId !== null;
    document.getElementById('book-modal-title').textContent = isEdit ? 'Редактировать книгу' : 'Добавить книгу';

    const list = state.wishlist.find(l => l.id === listId);
    const book = isEdit ? _findWishlistBook(list, bookId) : null;

    document.getElementById('book-title').value = book ? (book.title || '') : '';

    const authorsContainer = document.getElementById('author-inputs-container');
    authorsContainer.innerHTML = '';
    let authorsArr = [''];
    if (book && book.author) {
        const arr = String(book.author).split(',').map(a => a.trim()).filter(Boolean);
        if (arr.length > 0) authorsArr = arr;
    }
    authorsArr.forEach((a, i) => addAuthorRow(i === 0, a));

    // Раздел «Настройка обложки книги».
    tempCoverImage = book?.cover || '';
    setBookCoverPreview(tempCoverImage);
    const coverStatus = document.getElementById('book-cover-status');
    if (coverStatus) { coverStatus.textContent = ''; coverStatus.style.color = ''; }

    // Корешок и цвет для списка желаний не настраиваются — показываем только обложку.
    document.getElementById('book-spine-subblock').style.display = 'none';
    document.getElementById('book-color-field').style.display = 'none';

    document.getElementById('book-modal').style.display = 'flex';
    if (!isEdit) setTimeout(() => document.getElementById('book-title')?.focus(), 100);
}

async function saveWishlistBook() {
    const title = document.getElementById('book-title').value.trim();
    if (!title) { showToast('Введите название', 'error'); return; }
    const authors = Array.from(document.querySelectorAll('.book-author-input')).map(i => i.value.trim()).filter(Boolean);
    const coverUrl = tempCoverImage || '';

    const { listId, bookId } = editingWishlistBookContext;
    const isEdit = bookId !== null;

    try {
        const list = await getWishlistById(listId);
        if (!list) return;

        if (isEdit) {
            const update = (b) => b.id === bookId ? { ...b, title, author: authors.join(', '), cover: coverUrl } : b;
            if (Array.isArray(list.books)) list.books = list.books.map(update);
            if (Array.isArray(list.completed)) list.completed = list.completed.map(update);
        } else {
            if (!Array.isArray(list.books)) list.books = [];
            list.books.push({ id: generateUUID(), title, author: authors.join(', '), cover: coverUrl });
        }
        await saveWishlistRecord(list);
        await syncWishlistFromDb(); await renderWishlist(); closeBookModal();
        if (typeof syncAll === 'function') syncAll();
    } catch (err) { showToast('Ошибка сохранения: ' + err.message, 'error'); }
}

function closeEditListNameModal() {
    document.getElementById('edit-list-name-modal').style.display = 'none';
    state.editContext.editListTarget = null;
}

async function saveEditedListName() {
    const target = state.editContext.editListTarget;
    if (!target) return;
    const newName = document.getElementById('edit-list-name-input').value.trim();
    if (!newName) return;

    try {
        if (target.type === 'collection') {
            const col = await getCollectionById(target.id);
            if (col) { col.name = newName; await saveCollectionRecord(col); }
            await syncCollectionsFromDb(); await renderCollections();
        } else if (target.type === 'wishlist') {
            const list = await getWishlistById(target.id);
            if (list) { list.name = newName; await saveWishlistRecord(list); }
            await syncWishlistFromDb(); await renderWishlist();
        }
        closeEditListNameModal();
        if (typeof syncAll === 'function') syncAll();
    } catch (err) { showToast('Ошибка переименования: ' + err.message, 'error'); }
}
