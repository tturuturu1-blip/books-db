// js/supabase.js
// ============================================================
// Инициализация Supabase, управление авторизацией и сессией.
// ============================================================

const SUPABASE_URL = 'https://qkllomoiarqatvwhipnm.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_phCimARsbn_uVtFPLAjACg_ZiR4cayi'; 

const supabaseClient = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

let currentUser = null;

// id предыдущего пользователя — чтобы при смене аккаунта принудительно
// подтянуть профиль/настройки нового пользователя из облака.
let _lastUserId = null;

// Флаг: идёт переход в приложение после входа (защита от повторного запуска).
let _authTransitionInProgress = false;

// Флаг: приложение уже инициализировано для текущего пользователя. Нужен вместо
// сравнения currentUser.id, потому что TOKEN_REFRESHED может выставить currentUser
// раньше checkSession() — тогда инициализация не должна «теряться».
let _appInitialized = false;

// Флаг выхода: пока он поднят, app.js не должен синхронизироваться/рендерить,
// иначе обработчики visibilitychange гоняются с очисткой локальной базы.
let isLoggingOut = false;

// Защита от повторной проверки сессии при нескольких событиях подряд.
let _sessionCheckInProgress = false;

// ============================================================
// ИНИЦИАЛИЗАЦИЯ (вызывается один раз при загрузке страницы)
// ============================================================
function initAuth() {
    initPasswordToggle();
    createForgotPasswordModal();

    // Слушаем изменения состояния авторизации (например, обновление токена)
    supabaseClient.auth.onAuthStateChange((event, session) => {
        console.log(`[Auth Event] ${event}`);
        
        if (event === 'SIGNED_OUT') {
            const hadUser = !!currentUser;
            currentUser = null;
            _appInitialized = false;
            // Если выход инициирован не нами (сессия отозвана/истекла), приводим
            // интерфейс и локальные данные в исходное состояние.
            if (hadUser && !isLoggingOut && !_authTransitionInProgress) {
                setTimeout(() => { resetAfterExternalSignOut(); }, 0);
            }
        } else if (event === 'TOKEN_REFRESHED') {
            currentUser = session?.user || null;
        } else if (event === 'SIGNED_IN') {
            // Если пользователь вошел в другой вкладке, обновляем данные.
            // Переход откладываем: вызовы Supabase внутри колбэка onAuthStateChange
            // могут привести к взаимной блокировке (промис авторизации не разрешается).
            if (currentUser?.id !== session?.user?.id && session?.user) {
                setTimeout(() => { onAuthSuccess(session); }, 0);
            }
        }
    });

    // Проверяем сессию при возврате на вкладку
    document.addEventListener('visibilitychange', async () => {
        if (document.visibilityState !== 'visible' || !currentUser || _sessionCheckInProgress) return;
        _sessionCheckInProgress = true;
        try {
            const { data: { session }, error } = await supabaseClient.auth.getSession();
            // Пока шёл запрос, пользователь мог сам выйти или сменить аккаунт.
            if ((error || !session) && currentUser && !isLoggingOut) {
                showToast('Сессия истекла. Войдите заново.', 'error');
                await handleLogout(false); // false = без подтверждения
            }
        } finally {
            _sessionCheckInProgress = false;
        }
    });
}

// ============================================================
// АВТОРИЗАЦИЯ (Вход и Регистрация)
// ============================================================
async function handleAuth(action) {
    const isLogin = action === 'login';
    const emailEl = document.getElementById(isLogin ? 'auth-email' : 'auth-reg-email');
    const passwordEl = document.getElementById(isLogin ? 'auth-password' : 'auth-reg-password');
    const errorEl = document.getElementById(isLogin ? 'auth-error' : 'auth-reg-error');

    const email = (emailEl?.value || '').trim();
    const password = passwordEl?.value || '';

    if (!email || !password) {
        showAuthError('Введите Email и пароль', errorEl);
        return;
    }

    // Клиентская проверка длины пароля при регистрации (до запроса к Supabase).
    if (!isLogin && password.length < 6) {
        showAuthError('Пароль должен содержать минимум 6 символов', errorEl);
        return;
    }

    if (!isOnline()) {
        showAuthError('Нет подключения к интернету. Проверьте сеть.', errorEl);
        return;
    }

    if (errorEl) errorEl.style.display = 'none';

    // Блокируем элементы во время запроса
    const mainBtn = document.getElementById(isLogin ? 'auth-login-btn' : 'auth-register-btn');
    const switchLink = document.getElementById(isLogin ? 'auth-register-link' : 'auth-login-link');
    const originalMainText = mainBtn ? mainBtn.textContent : '';
    const originalSwitchText = switchLink ? switchLink.textContent : '';

    const setAuthBusy = (busy) => {
        if (mainBtn) { mainBtn.disabled = busy; mainBtn.style.opacity = busy ? '0.7' : '1'; }
        if (switchLink) {
            switchLink.style.pointerEvents = busy ? 'none' : '';
            switchLink.style.opacity = busy ? '0.5' : '';
        }
    };

    setAuthBusy(true);

    if (mainBtn) mainBtn.textContent = isLogin ? 'Вход...' : 'Регистрация...';

    try {
        console.log(`[Auth] Попытка ${action} для ${email}`);
        
        if (action === 'login') {
            const { data, error } = await supabaseClient.auth.signInWithPassword({ email, password });
            if (error) throw error;
            await onAuthSuccess(data.session);
        } else if (action === 'register') {
            const { data, error } = await supabaseClient.auth.signUp({ 
                email, 
                password,
                options: {
                    // Динамический URL (правка 5)
                    emailRedirectTo: window.location.origin + window.location.pathname
                }
            });
            if (error) throw error;
            
            if (data.session) {
                await onAuthSuccess(data.session);
            } else {
                // На случай, если Confirm Email всё-таки включится в будущем
                showToast('Регистрация успешна! Проверьте почту.', 'success');
                if (passwordEl) passwordEl.value = '';
            }
        }
    } catch (err) {
        console.error('[Auth Error]:', err);
        showAuthError(translateAuthError(err.message));
    } finally {
        // Разблокируем элементы
        setAuthBusy(false);
        if (mainBtn) mainBtn.textContent = originalMainText;
        if (switchLink) switchLink.textContent = originalSwitchText;
    }
}

function showAuthError(msg, errorEl = document.getElementById('auth-error')) {
    if (!errorEl) return;
    errorEl.textContent = msg;
    errorEl.style.display = 'block';
}

// Переключение между экраном входа и экраном регистрации
function showRegisterView() {
    const loginCard = document.getElementById('login-card');
    const registerCard = document.getElementById('register-card');
    if (loginCard) loginCard.style.display = 'none';
    if (registerCard) registerCard.style.display = 'block';
    const err = document.getElementById('auth-error'); if (err) err.style.display = 'none';
    const regErr = document.getElementById('auth-reg-error'); if (regErr) regErr.style.display = 'none';
    setTimeout(() => { const el = document.getElementById('auth-reg-email'); if (el) el.focus(); }, 100);
}

function showLoginView() {
    const loginCard = document.getElementById('login-card');
    const registerCard = document.getElementById('register-card');
    if (registerCard) registerCard.style.display = 'none';
    if (loginCard) loginCard.style.display = 'block';
    const err = document.getElementById('auth-error'); if (err) err.style.display = 'none';
    const regErr = document.getElementById('auth-reg-error'); if (regErr) regErr.style.display = 'none';
    setTimeout(() => { const el = document.getElementById('auth-email'); if (el) el.focus(); }, 100);
}

// ============================================================
// УСПЕШНЫЙ ВХОД
// ============================================================
async function onAuthSuccess(session) {
    if (!session || !session.user) return;
    const sessionUserId = session.user.id;
    // Повторную инициализацию для уже инициализированного пользователя не запускаем.
    // Проверяем именно флаг инициализации, а не currentUser: TOKEN_REFRESHED может
    // выставить currentUser раньше, и приложение осталось бы на экране входа.
    if (_appInitialized && currentUser && currentUser.id === sessionUserId) return;
    // Защита от параллельного запуска (прямой вызов из handleAuth + событие onAuthStateChange)
    if (_authTransitionInProgress) return;
    _authTransitionInProgress = true;

    currentUser = session.user;
    console.log(`[Auth] Успешный вход: ${currentUser.email}`);

    // Сбрасываем состояние и скрываем экран входа. Основной интерфейс
    // НЕ показываем до полной загрузки и синхронизации данных аккаунта.
    if (typeof resetAppState === 'function') resetAppState();

    // При смене пользователя сбрасываем отметки времени профиля/настроек,
    // чтобы syncSettings() гарантированно подтянул данные нового аккаунта
    // (иначе срабатывает 5-секундная защита от перезаписи только что сохранённого).
    if (_lastUserId && _lastUserId !== currentUser.id) {
        ['nicknameUpdatedAt', 'avatarUpdatedAt', 'goalUpdatedAt', 'themeUpdatedAt']
            .forEach(k => localStorage.removeItem(k));
    }
    _lastUserId = currentUser.id;

    document.getElementById('auth-screen').style.display = 'none';
    if (typeof showLoadingScreen === 'function') showLoadingScreen();

    const loadingStartedAt = Date.now();
    const MIN_LOADING_MS = 4000; // экран загрузки показываем минимум 4 секунды

    try {
        // 1. Инициализация локальной БД и первичный рендер.
        if (typeof initAppAfterAuth === 'function') {
            await initAppAfterAuth();
        }
        // 2. Полная синхронизация с облаком и перерисовка — до показа интерфейса,
        //    чтобы книги и профиль текущего пользователя уже были на месте.
        if (navigator.onLine && typeof syncAll === 'function') {
            try { await syncAll(); } catch (e) { console.error('[Auth] Ошибка синхронизации:', e); }
            try { if (typeof syncAllFromDb === 'function') await syncAllFromDb(); } catch (e) { console.error(e); }
            try { if (typeof renderLibrary === 'function') await renderLibrary(); } catch (e) { console.error(e); }
            try { if (typeof refreshActivePage === 'function') await refreshActivePage(); } catch (e) { console.error(e); }
        }
    } catch (err) {
        console.error('[Auth] Ошибка инициализации приложения:', err);
    } finally {
        // Экран загрузки не скрываем, пока не прошло минимум 4 секунды.
        const elapsed = Date.now() - loadingStartedAt;
        if (elapsed < MIN_LOADING_MS) {
            await new Promise(resolve => setTimeout(resolve, MIN_LOADING_MS - elapsed));
        }
        // Данные загружены — показываем приложение и убираем экран загрузки.
        document.getElementById('main-app').style.display = 'flex';
        if (typeof hideLoadingScreen === 'function') hideLoadingScreen();
        if (typeof showToast === 'function') showToast('С возвращением!', 'success');
        _appInitialized = true;
        _authTransitionInProgress = false;
    }
}

// ============================================================
// ВЫХОД ИЗ АККАУНТА
// ============================================================
async function handleLogout(askConfirm = true) {
    if (askConfirm) {
        const isConfirmed = await showConfirm('Выход', 'Вы уверены, что хотите выйти?');
        if (!isConfirmed) return;
    }

    isLoggingOut = true;
    try {
        await supabaseClient.auth.signOut();
        currentUser = null;
        _appInitialized = false;
        
        // Очищаем локальную базу данных (правка 1 - КРИТИЧНО!)
        await clearLocalDatabase();

        // Удаляем профильные данные из localStorage: иначе при входе другого
        // аккаунта (в т.ч. офлайн, до завершения синхронизации) на «Главной»
        // и в теме/цели останутся никнейм, аватар, тема и цель прошлого пользователя.
        ['nickname', 'avatar', 'theme', 'readingGoal', 'searchHistory',
         'nicknameUpdatedAt', 'avatarUpdatedAt', 'themeUpdatedAt', 'goalUpdatedAt']
            .forEach(k => localStorage.removeItem(k));
        _lastUserId = null;
        
        // Сбрасываем состояние
        if (typeof resetAppState === 'function') resetAppState();
        if (typeof hideLoadingScreen === 'function') hideLoadingScreen();

        document.getElementById('main-app').style.display = 'none';
        document.getElementById('auth-screen').style.display = 'flex';
        document.getElementById('auth-password').value = '';
        const regPass = document.getElementById('auth-reg-password');
        if (regPass) regPass.value = '';
        if (typeof showLoginView === 'function') showLoginView();
        
        showToast('Вы вышли из аккаунта', 'info');
    } catch (err) {
        showToast('Ошибка выхода: ' + err.message, 'error');
    } finally {
        isLoggingOut = false;
    }
}

// Внешнее завершение сессии (отзыв/истечение): очищаем локальные данные и
// возвращаем пользователя на экран входа, чтобы не работать с «мёртвой» сессией.
async function resetAfterExternalSignOut() {
    if (isLoggingOut) return;
    isLoggingOut = true;
    try {
        await clearLocalDatabase();
        ['nickname', 'avatar', 'theme', 'readingGoal', 'searchHistory',
         'nicknameUpdatedAt', 'avatarUpdatedAt', 'themeUpdatedAt', 'goalUpdatedAt']
            .forEach(k => localStorage.removeItem(k));
        _lastUserId = null;
        _appInitialized = false;
        if (typeof resetAppState === 'function') resetAppState();
        if (typeof hideLoadingScreen === 'function') hideLoadingScreen();
        const mainApp = document.getElementById('main-app');
        if (mainApp) mainApp.style.display = 'none';
        const authScreen = document.getElementById('auth-screen');
        if (authScreen) authScreen.style.display = 'flex';
        if (typeof showLoginView === 'function') showLoginView();
        if (typeof showToast === 'function') showToast('Сессия завершена. Войдите заново.', 'info');
    } catch (err) {
        console.error('[Auth] Ошибка сброса после внешнего выхода:', err);
    } finally {
        isLoggingOut = false;
    }
}

// ============================================================
// ПРОВЕРКА СЕССИИ ПРИ ЗАГРУЗКЕ
// ============================================================
async function checkSession() {
    try {
        const { data: { session }, error } = await supabaseClient.auth.getSession();
        if (error) throw error;
        
        if (session) {
            await onAuthSuccess(session);
        }
    } catch (err) {
        console.error('[Auth] Ошибка проверки сессии:', err);
        showToast('Не удалось восстановить сессию', 'error');
    }
}

// ============================================================
// ВОССТАНОВЛЕНИЕ ПАРОЛЯ (Забыли пароль?)
// ============================================================
async function handleForgotPassword() {
    const email = document.getElementById('forgot-email').value.trim();
    if (!email) {
        showToast('Введите email', 'error');
        return;
    }

    if (!isOnline()) {
        showToast('Нет подключения к интернету', 'error');
        return;
    }

    const btn = document.getElementById('forgot-submit-btn');
    btn.disabled = true;
    btn.textContent = 'Отправка...';

    try {
        const { error } = await supabaseClient.auth.resetPasswordForEmail(email, {
            redirectTo: window.location.origin + window.location.pathname
        });
        if (error) throw error;
        
        showToast('Письмо для сброса пароля отправлено на почту', 'success');
        document.getElementById('forgot-password-modal').style.display = 'none';
    } catch (err) {
        showToast('Ошибка: ' + translateAuthError(err.message), 'error');
    } finally {
        btn.disabled = false;
        btn.textContent = 'Отправить ссылку';
    }
}

// Закрывает модалку восстановления пароля (единообразно с другими модалками).
function closeForgotPasswordModal() {
    const modal = document.getElementById('forgot-password-modal');
    if (modal) modal.style.display = 'none';
}

// Создаем модалку динамически (чтобы не менять HTML)
function createForgotPasswordModal() {
    if (document.getElementById('forgot-password-modal')) return;
    
    const modal = document.createElement('div');
    modal.className = 'modal-overlay';
    modal.id = 'forgot-password-modal';
    modal.innerHTML = `
        <div class="modal modal-narrow">
            <button class="modal-close-x" onclick="document.getElementById('forgot-password-modal').style.display='none'">✕</button>
            <h2>Восстановление пароля</h2>
            <p class="text-center mb-15">Введите ваш Email, и мы отправим ссылку для сброса пароля.</p>
            <div class="form-group">
                <label>Email</label>
                <input type="email" id="forgot-email" placeholder="you@example.com">
            </div>
            <div class="btn-group" style="justify-content: center;">
                <button class="btn-cancel" onclick="document.getElementById('forgot-password-modal').style.display='none'">Отмена</button>
                <button class="btn-save" id="forgot-submit-btn" onclick="handleForgotPassword()">Отправить ссылку</button>
            </div>
        </div>
    `;
    document.body.appendChild(modal);
    if (typeof initModalA11y === 'function') initModalA11y();

    // Добавляем ссылку "Забыли пароль?" на экран входа
    const passwordGroup = document.getElementById('auth-password').closest('.form-group');
    if (passwordGroup) {
        const forgotLink = document.createElement('a');
        forgotLink.href = '#';
        forgotLink.textContent = 'Забыли пароль?';
        forgotLink.style.cssText = 'display: block; text-align: right; font-size: 12px; color: #888; text-decoration: none; margin-top: 5px;';
        forgotLink.onclick = (e) => {
            e.preventDefault();
            document.getElementById('forgot-password-modal').style.display = 'flex';
        };
        passwordGroup.appendChild(forgotLink);
    }
}

// ============================================================
// «ГЛАЗИК» ДЛЯ ПАРОЛЯ
// ============================================================
function initPasswordToggle() {
    // «Глазик» и на экране входа, и на экране регистрации.
    const pairs = [
        ['toggle-password', 'auth-password'],
        ['toggle-reg-password', 'auth-reg-password']
    ];
    pairs.forEach(([btnId, inputId]) => {
        const toggleBtn = document.getElementById(btnId);
        const passwordInput = document.getElementById(inputId);
        if (!toggleBtn || !passwordInput) return;
        // Убираем старый обработчик и защищаемся от повторной привязки
        toggleBtn.onclick = null;
        if (toggleBtn.dataset.bound === '1') return;
        toggleBtn.dataset.bound = '1';
        toggleBtn.addEventListener('click', function () {
            const reveal = passwordInput.getAttribute('type') === 'password';
            passwordInput.setAttribute('type', reveal ? 'text' : 'password');
            this.classList.toggle('revealed', reveal);
        });
    });
}

// ============================================================
// ПЕРЕВОД ОШИБОК (правка 6)
// ============================================================
function translateAuthError(msg) {
    if (!msg) return 'Неизвестная ошибка';
    const m = msg.toLowerCase();
    
    if (m.includes('invalid login credentials')) return 'Неверный Email или пароль';
    if (m.includes('user already registered')) return 'Пользователь с таким Email уже существует';
    if (m.includes('password should be at least')) return 'Пароль слишком короткий (минимум 6 символов)';
    if (m.includes('email not confirmed')) return 'Email не подтвержден. Проверьте почту.';
    if (m.includes('email rate limit exceeded')) return 'Слишком много попыток. Попробуйте позже.';
    if (m.includes('unable to validate email address')) return 'Некорректный формат Email';
    if (m.includes('signup requires a valid password')) return 'Введите корректный пароль';
    if (m.includes('network error') || m.includes('fetch')) return 'Ошибка сети. Проверьте интернет.';
    if (m.includes('user not found')) return 'Пользователь не найден';
    
    return msg; // Если не знаем перевод, возвращаем оригинал
}

// ============================================================
// ОЧИСТКА ЛОКАЛЬНОЙ БД (для безопасности при выходе)
// ============================================================
async function clearLocalDatabase() {
    if (typeof db === 'undefined') return;
    try {
        await db.transaction('rw', [db.books, db.calendar, db.collections, db.wishlists, db.meta], async () => {
            await db.books.clear();
            await db.calendar.clear();
            await db.collections.clear();
            await db.wishlists.clear();
            // meta тоже чистим: флаги миграций не должны «протекать» на другой аккаунт.
            await db.meta.clear();
        });
        // Сбрасываем кэш book_info.xlsx, чтобы следующий аккаунт читал базу заново.
        if (typeof resetDbBooksCache === 'function') resetDbBooksCache();
        console.log('[DB] Локальная база очищена');
    } catch (err) {
        console.error('[DB] Ошибка очистки:', err);
    }
}

// Запуск инициализации при загрузке страницы
window.addEventListener('load', () => {
    // Небольшая задержка, чтобы DOM и другие скрипты успели загрузиться
    setTimeout(initAuth, 100);
});