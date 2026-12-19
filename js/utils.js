// js/utils.js
// ============================================================
// Утилиты (без зависимостей). Подключается ПЕРВЫМ.
// ============================================================

/**
 * Экранирует HTML-спецсимволы для безопасной вставки в DOM.
 * Защищает от XSS-атак.
 */
function escapeHtml(str) {
    if (str == null) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * Откладывает вызов функции до тех пор, пока не пройдёт ms миллисекунд без новых вызовов.
 * Полезно для поиска при вводе с клавиатуры.
 * @param {boolean} immediate - если true, вызов произойдёт сразу, а последующие будут отложены.
 */
function debounce(fn, ms = 200, immediate = false) {
    let timer = null;
    return function (...args) {
        const callNow = immediate && !timer;
        clearTimeout(timer);
        timer = setTimeout(() => {
            timer = null;
            if (!immediate) fn.apply(this, args);
        }, ms);
        if (callNow) fn.apply(this, args);
    };
}

/**
 * Форматирует дату из технического вида (ГГГГ-ММ-ДД[ с временем]) в человеческий (ДД.ММ.ГГГГ).
 * Если пришла дата с временем ("2024-05-20T10:30:00"), время отбрасывается.
 * Если формат не распознан — возвращает исходную строку как есть.
 */
function formatDateRu(dateStr) {
    if (!dateStr) return '';
    // Отрезаем время, если оно есть
    const cleanDate = String(dateStr).split('T')[0].split(' ')[0];
    const parts = cleanDate.split('-');
    if (parts.length !== 3) return String(dateStr);
    return `${parts[2]}.${parts[1]}.${parts[0]}`;
}

/**
 * Возвращает сегодняшнюю дату в техническом формате ISO (ГГГГ-ММ-ДД).
 * Используется для хранения в БД, для input[type=date] и для ключей календаря.
 * ⚠️ НЕ ИСПОЛЬЗОВАТЬ для показа пользователю — для этого есть formatDateRu().
 */
function getTodayIso() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Нормализует строку для поиска/сравнения: приводит к нижнему регистру,
 * убирает спецсимволы.
 * @param {boolean} strict - если true, удаляет и пробелы (для жёсткого сравнения).
 */
function normalizeString(s, strict = false) {
    let result = String(s || '').toLowerCase();
    if (strict) {
        result = result.replace(/[^а-яёa-z0-9]/gi, '');
    } else {
        result = result.replace(/[^а-яёa-z0-9\s]/gi, '').replace(/\s+/g, ' ');
    }
    return result.trim();
}

/**
 * Возвращает чёрный или белый цвет текста для контраста на заданном фоне.
 * Поддерживает 3-символьный и 6-символьный hex. Невалидный формат → чёрный.
 */
function getContrastTextColor(hexColor) {
    if (!hexColor) return '#000';
    const hex = String(hexColor).replace('#', '').trim();
    let r, g, b;
    if (hex.length === 3) {
        r = parseInt(hex[0] + hex[0], 16);
        g = parseInt(hex[1] + hex[1], 16);
        b = parseInt(hex[2] + hex[2], 16);
    } else if (hex.length === 6) {
        r = parseInt(hex.substring(0, 2), 16);
        g = parseInt(hex.substring(2, 4), 16);
        b = parseInt(hex.substring(4, 6), 16);
    } else {
        return '#000';
    }
    if (isNaN(r) || isNaN(g) || isNaN(b)) return '#000';
    const yiq = ((r * 299) + (g * 587) + (b * 114)) / 1000;
    return yiq >= 128 ? '#000' : '#fff';
}

/**
 * Сжимает изображение: уменьшает до maxWidth, конвертирует в JPEG с качеством quality.
 * Возвращает base64 data URL.
 */
function compressImage(file, maxWidth = 800, quality = 0.75) {
    return new Promise((resolve, reject) => {
        if (!file) return reject(new Error('Нет файла'));
        if (!file.type || !file.type.startsWith('image/')) return reject(new Error('Не изображение'));
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('Ошибка чтения файла'));
        reader.onload = (e) => {
            const img = new Image();
            img.onerror = () => reject(new Error('Некорректное изображение'));
            img.onload = () => {
                let { width, height } = img;
                if (width > maxWidth) {
                    height = Math.round(height * (maxWidth / width));
                    width = maxWidth;
                }
                const canvas = document.createElement('canvas');
                canvas.width = width;
                canvas.height = height;
                const ctx = canvas.getContext('2d');
                // Белый фон — чтобы прозрачные PNG не стали чёрными
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(0, 0, width, height);
                ctx.drawImage(img, 0, 0, width, height);
                try {
                    resolve(canvas.toDataURL('image/jpeg', quality));
                } catch (err) {
                    reject(err);
                }
            };
            img.src = e.target.result;
        };
        reader.readAsDataURL(file);
    });
}

/**
 * Проверяет, что строка похожа на URL изображения (http(s) или base64).
 */
function isImageUrl(str) {
    if (!str || typeof str !== 'string') return false;
    return str.startsWith('data:image/') || /^https?:\/\//i.test(str);
}

/**
 * Обновляет URL-хэш при навигации.
 * Использует pushState — это позволяет кнопке «Назад» в браузере
 * возвращать пользователя на предыдущий экран приложения.
 * ⚠️ В app.js нужно добавить обработчик window.addEventListener('popstate', ...)
 */
function updateUrlHash(pageId) {
    try {
        const newHash = '#/' + pageId;
        if (location.hash !== newHash) {
            history.pushState({ page: pageId }, '', newHash);
        }
    } catch (_) { /* игнорируем — в некоторых песочницах pushState запрещён */ }
}

/**
 * Генерирует UUID v4.
 * Использует crypto.randomUUID() если доступен, иначе — надёжный fallback.
 */
function generateUUID() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
        const r = Math.random() * 16 | 0;
        const v = c === 'x' ? r : (r & 0x3 | 0x8);
        return v.toString(16);
    });
}

let _lastToastMessage = null;
let _lastToastTime = 0;

/**
 * Показывает всплывающее уведомление (тост) внизу экрана.
 * Цвета задаются через CSS-классы .toast-success / .toast-error / .toast-info.
 * Одинаковые уведомления подряд (в пределах 1 секунды) не дублируются.
 */
function showToast(message, type = 'info') {
    const container = document.getElementById('toast-container');
    if (!container) return;

    // Защита от дублирования одинаковых уведомлений подряд
    const now = Date.now();
    if (message === _lastToastMessage && now - _lastToastTime < 1000) return;
    _lastToastMessage = message;
    _lastToastTime = now;

    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.textContent = message;
    container.appendChild(toast);

    setTimeout(() => {
        if (toast.parentNode) toast.parentNode.removeChild(toast);
    }, 3000);
}

/**
 * Кастомное модальное окно подтверждения.
 * Возвращает Promise<boolean>. Если открывается новое окно, пока предыдущее ещё не закрыто,
 * предыдущий промис разрешается как false (никаких «зависаний»).
 */
let _confirmResolve = null;
function showConfirm(title, text) {
    return new Promise((resolve) => {
        // Если предыдущее окно не было закрыто — отклоняем его
        if (_confirmResolve) {
            _confirmResolve(false);
            _confirmResolve = null;
        }
        _confirmResolve = resolve;
        document.getElementById('confirm-title').textContent = title;
        document.getElementById('confirm-text').textContent = text;
        document.getElementById('custom-confirm-modal').style.display = 'flex';
    });
}

function resolveConfirm(result) {
    document.getElementById('custom-confirm-modal').style.display = 'none';
    if (_confirmResolve) {
        _confirmResolve(result);
        _confirmResolve = null;
    }
}

/**
 * Проверяет, есть ли интернет.
 */
function isOnline() {
    return typeof navigator !== 'undefined' && navigator.onLine !== false;
}

/**
 * Проверяет, что строка — корректный hex-цвет (#rgb или #rrggbb).
 * Возвращает исходное значение, если оно валидно, иначе fallback.
 * Защищает inline-стили от CSS-инъекции (например, через импортированный бэкап).
 */
function sanitizeColor(value, fallback = '#eee') {
    const v = String(value || '').trim();
    return /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v) ? v : fallback;
}

/**
 * Возвращает HTML обложки книги: <img> при наличии обложки или сгенерированную
 * заглушку с названием. Общий helper, чтобы не дублировать разметку в разных модулях.
 *
 * @param {object} book       — книга (поля cover, title, color).
 * @param {string} className  — CSS-класс для <img> (и для заглушки, если не задан fallbackClass).
 * @param {object} [opts]
 *   opts.fallbackClass — класс заглушки (по умолчанию = className);
 *   opts.imgStyle      — inline-стили для <img>;
 *   opts.fallbackStyle — доп. inline-стили заглушки;
 *   opts.spanStyle     — inline-стили <span> с названием;
 *   opts.plainText     — true: название как текст без <span>;
 *   opts.emptyAlt      — true: alt="" (иначе alt=название);
 *   opts.imgTitle      — true: добавить title с названием на <img> и заглушку;
 *   opts.fixedBg / opts.fixedColor — зафиксированные цвета заглушки;
 *   opts.defaultBg     — цвет заглушки по умолчанию, если у книги нет color.
 */
function bookCoverHtml(book, className, opts = {}) {
    const title = book.title || '';
    const classAttr = className ? ` class="${className}"` : '';
    const titleAttr = opts.imgTitle ? ` title="${escapeHtml(title)}"` : '';
    if (book.cover) {
        const imgStyle = opts.imgStyle ? ` style="${opts.imgStyle}"` : '';
        const alt = opts.emptyAlt ? '' : escapeHtml(title);
        return `<img src="${escapeHtml(book.cover)}"${classAttr} alt="${alt}" loading="lazy"${titleAttr}${imgStyle}>`;
    }
    const bg = opts.fixedBg || sanitizeColor(book.color, opts.defaultBg || '#eee');
    const color = opts.fixedColor || getContrastTextColor(book.color);
    const fallbackClassAttr = opts.fallbackClass ? ` class="${opts.fallbackClass}"` : classAttr;
    const extra = opts.fallbackStyle ? ' ' + opts.fallbackStyle : '';
    const spanStyle = opts.spanStyle ? ` style="${opts.spanStyle}"` : '';
    const inner = opts.plainText ? escapeHtml(title) : `<span${spanStyle}>${escapeHtml(title)}</span>`;
    return `<div${fallbackClassAttr} style="background-color:${bg}; color:${color};${extra}"${titleAttr}>${inner}</div>`;
}