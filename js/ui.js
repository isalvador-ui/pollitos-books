// Utilidades de interfaz: hojas, avisos, iconos y portadas.
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(s = '') {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function h(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

export const icons = {
  more: '<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="19" cy="12" r="1.9"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M11 4h2v7h7v2h-7v7h-2v-7H4v-2h7z"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="m6.4 5 5.6 5.6L17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6L5 6.4z"/></svg>',
  list: '<svg viewBox="0 0 24 24"><path d="M4 5.5h2v2H4zm4 0h12v2H8zM4 11h2v2H4zm4 0h12v2H8zm-4 5.5h2v2H4zm4 0h12v2H8z"/></svg>',
  search: '<svg viewBox="0 0 24 24"><path d="M10.5 3a7.5 7.5 0 0 1 5.96 12.06l4.24 4.24-1.4 1.4-4.24-4.24A7.5 7.5 0 1 1 10.5 3m0 2a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11"/></svg>',
  aa: '<svg viewBox="0 0 24 24"><path d="M8.6 5h1.9l5.3 14h-2.1l-1.3-3.6H6.6L5.3 19H3.2zm-1.4 8.6h4.7L9.6 7.3zM19 10.2c1.8 0 2.9 1 2.9 2.7V19h-1.7v-1.1c-.5.8-1.4 1.3-2.5 1.3-1.6 0-2.7-1-2.7-2.4 0-1.5 1.1-2.4 3.1-2.5l2-.1v-.4c0-.9-.6-1.4-1.6-1.4-.9 0-1.5.4-1.6 1.1h-1.6c.1-1.6 1.5-2.7 3.7-2.7m1.2 4.3-1.8.1c-1 .1-1.5.5-1.5 1.1s.6 1.1 1.4 1.1c1.1 0 1.9-.7 1.9-1.6z"/></svg>',
  bookmark: '<svg viewBox="0 0 24 24"><path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4.5L5 21V4a1 1 0 0 1 1-1m1 2v12.3l5-3.2 5 3.2V5z"/></svg>',
  bookmarkFill: '<svg viewBox="0 0 24 24"><path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4.5L5 21V4a1 1 0 0 1 1-1"/></svg>',
  speaker: '<svg viewBox="0 0 24 24"><path d="M4 9h4l5-4v14l-5-4H4zm12.5-1.8a6 6 0 0 1 0 9.6l-1.2-1.6a4 4 0 0 0 0-6.4zM15 10.2a2 2 0 0 1 0 3.6z"/></svg>',
  sync: '<svg viewBox="0 0 24 24" style="width:16px;height:16px;vertical-align:-3px;margin-right:5px"><path d="M12 4a8 8 0 0 1 7.4 5H17v2h6V5h-2v2.3A10 10 0 0 0 2 12h2a8 8 0 0 1 8-8m8 8a8 8 0 0 1-15.4 3H7v-2H1v6h2v-2.3A10 10 0 0 0 22 12z"/></svg>',
  pin: '<svg viewBox="0 0 24 24"><path d="M5 3h2v18H5zm3 1h10.5l-2.3 4 2.3 4H8zm2 2v4h5.1l-1.1-2 1.1-2z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M7 5h3.5v14H7zm6.5 0H17v14h-3.5z"/></svg>',
  gear: '<svg viewBox="0 0 24 24"><path d="M12 8.5a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7m0 2a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3M10.6 2h2.8l.5 2.6a8 8 0 0 1 1.9 1.1l2.5-.9 1.4 2.4-2 1.7a8 8 0 0 1 0 2.2l2 1.7-1.4 2.4-2.5-.9a8 8 0 0 1-1.9 1.1l-.5 2.6h-2.8l-.5-2.6a8 8 0 0 1-1.9-1.1l-2.5.9-1.4-2.4 2-1.7a8 8 0 0 1 0-2.2l-2-1.7 1.4-2.4 2.5.9a8 8 0 0 1 1.9-1.1z"/></svg>',
};

/* ---------- Avisos ---------- */
export function toast(msg, ms = 2400) {
  document.querySelectorAll('.toast').forEach(x => x.remove());
  const t = h(`<div class="toast">${esc(msg)}</div>`);
  document.body.appendChild(t);
  setTimeout(() => t.remove(), ms);
}

export function busy(msg) {
  const b = h(`<div class="busy"><div><span class="spinner"></span><span class="m">${esc(msg)}</span></div></div>`);
  document.body.appendChild(b);
  return { set(m) { b.querySelector('.m').textContent = m; }, close() { b.remove(); } };
}

/* ---------- Hojas modales ---------- */
const root = () => document.getElementById('overlay-root');
export function sheet(html, { onClose, dismissable = true } = {}) {
  const bd = h('<div class="backdrop"></div>');
  const sh = h(`<div class="sheet"><div class="grabber"></div>${html}</div>`);
  const close = () => { bd.remove(); sh.remove(); onClose && onClose(); };
  if (dismissable) bd.addEventListener('click', close);
  root().append(bd, sh);
  sh.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', close));
  return { el: sh, close };
}

export function confirmSheet(title, text, okLabel = 'Aceptar', danger = false) {
  return new Promise(resolve => {
    let done = false;
    const s = sheet(`<h3>${esc(title)}</h3><div class="sub">${esc(text)}</div>
      <div class="group"><button class="item ${danger ? 'danger' : 'accent'}" data-ok>${esc(okLabel)}</button></div>
      <div class="group"><button class="item" data-close>Cancelar</button></div>`, { onClose: () => { if (!done) resolve(false); } });
    s.el.querySelector('[data-ok]').onclick = () => { done = true; s.close(); resolve(true); };
  });
}

export function promptSheet(title, value = '', { multiline = false, placeholder = '', okLabel = 'Guardar' } = {}) {
  return new Promise(resolve => {
    let done = false;
    const input = multiline
      ? `<textarea class="field" placeholder="${esc(placeholder)}">${esc(value)}</textarea>`
      : `<input class="field" value="${esc(value)}" placeholder="${esc(placeholder)}">`;
    const s = sheet(`<h3>${esc(title)}</h3><div style="margin-top:12px">${input}</div>
      <div class="actions"><button class="btn-secondary" data-close>Cancelar</button><button class="btn-primary" style="margin:0" data-ok>${esc(okLabel)}</button></div>`,
      { onClose: () => { if (!done) resolve(null); } });
    const f = s.el.querySelector('.field');
    setTimeout(() => f.focus(), 250);
    s.el.querySelector('[data-ok]').onclick = () => { done = true; const v = f.value; s.close(); resolve(v); };
  });
}

/* ---------- Portadas ---------- */
const coverUrls = new Map();
export function setCoverUrl(id, blob) {
  if (coverUrls.has(id)) URL.revokeObjectURL(coverUrls.get(id));
  if (blob) coverUrls.set(id, URL.createObjectURL(blob)); else coverUrls.delete(id);
}
export function getCoverUrl(id) { return coverUrls.get(id); }

const PALETTE = [['#2c3e50', '#4b6584'], ['#7b2d26', '#b33939'], ['#1e5245', '#218c74'], ['#5f3c78', '#8854d0'], ['#7a5c12', '#cc8e35'], ['#1b4f72', '#2e86c1'], ['#4a4a4a', '#7f8c8d']];
function hash(s) { let x = 0; for (const c of s) x = (x * 31 + c.charCodeAt(0)) | 0; return Math.abs(x); }

export function coverHTML(book) {
  const url = getCoverUrl(book.id) || book.coverUrl;
  if (url) return `<img class="cover" src="${url}" alt="" loading="lazy" draggable="false">`;
  const [a, b] = PALETTE[hash(book.title || book.id) % PALETTE.length];
  return `<div class="gen-cover" style="background:linear-gradient(160deg,${a},${b})"><div class="t">${esc(book.title || 'Sin título')}</div><div class="a">${esc(book.author || '')}</div></div>`;
}

/* ---------- Formatos ---------- */
export function pct(p) { return `${Math.round((p || 0) * 100)} %`; }
export function fmtDate(ts) { return ts ? new Date(ts).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' }) : ''; }
export function fmtBytes(n) {
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
  return `${(n / 1024 ** 3).toFixed(2).replace('.', ',')} GB`;
}
export function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/* Pulsación larga en táctil, además del botón «…» */
export function onLongPress(elm, fn) {
  let t;
  const start = e => { t = setTimeout(() => { t = null; fn(e); }, 550); };
  const cancel = () => { if (t) clearTimeout(t); };
  elm.addEventListener('touchstart', start, { passive: true });
  elm.addEventListener('touchend', cancel);
  elm.addEventListener('touchmove', cancel, { passive: true });
  elm.addEventListener('contextmenu', e => { e.preventDefault(); fn(e); });
}

/* Color de la barra de estado (hora, batería): igual al fondo visible, para que no haya franja ni difuminado */
export function setBarColor(color) {
  const c = color || (matchMedia('(prefers-color-scheme: dark)').matches ? '#000000' : '#ffffff');
  document.getElementById('theme-color')?.setAttribute('content', c);
  document.documentElement.style.background = c;
  document.body.style.background = c;
}
