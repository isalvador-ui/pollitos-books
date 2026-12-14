// Biblioteca: importación, estados, valoraciones, colecciones y vistas.
import { db, uid } from './db.js';
import { $, $$, h, esc, icons, sheet, toast, busy, confirmSheet, promptSheet, coverHTML, setCoverUrl, pct, fmtDate, onLongPress } from './ui.js';
import { addPaperBook, bookForm, addMinutes, setCurrentPage } from './paper.js';

export const state = { books: [], collections: [], filter: 'all', query: '' };
let hooks = { open: () => {}, settings: () => {}, render: () => {} };
export function setHooks(h) { hooks = { ...hooks, ...h }; }
export function hooksRender() { hooks.render(); }

/* Menú del botón «+» */
export function addMenu() {
  const s = sheet(`<button class="close-x" data-close>×</button><h3>Añadir</h3>
    <div class="group"><button class="item accent" data-a="folder">Sincronizar mi carpeta de libros…<small>solo añade los nuevos</small></button></div>
    <div class="group"><button class="item" data-a="file">Ebook o PDF del iPad…<small>EPUB · PDF</small></button><button class="item" data-a="multi">Varios ebooks a la vez…</button></div>
    <div class="group"><button class="item" data-a="paper">Libro en papel o sin archivo…<small>con portada</small></button></div>`);
  $$('[data-a]', s.el).forEach(b => b.onclick = () => { s.close(); const a = b.dataset.a;
    if (a === 'folder') document.getElementById('file-folder').click();
    if (a === 'file') document.getElementById('file-import').click();
    if (a === 'multi') document.getElementById('file-import-multi').click();
    if (a === 'paper') addPaperBook(); });
}

const DAY = 86400000;
export function bookStats(b) {
  const parts = [];
  if (b.startedAt) parts.push(`Empezado el ${fmtDate(b.startedAt)}`);
  if (b.finishedAt && b.status === 'finished') parts.push(`terminado el ${fmtDate(b.finishedAt)}`);
  if (b.startedAt && b.finishedAt && b.status === 'finished') { const d = Math.max(1, Math.round((b.finishedAt - b.startedAt) / DAY)); parts.push(`${d} día${d === 1 ? '' : 's'}`); }
  if (b.readMs > 60000) { const m = Math.round(b.readMs / 60000); parts.push(m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min de lectura` : `${m} min de lectura`); }
  return parts.join(' · ');
}

export const RATINGS = {
  like: { e: '❤️', label: 'Me gustó' },
  meh: { e: '😐', label: 'Regular' },
  dislike: { e: '👎', label: 'No me gustó' },
};
export const STATUS_LABEL = { unread: 'Sin leer', reading: 'A medias', finished: 'Leído', abandoned: 'Abandonado' };

/* ---------- Carga ---------- */
export async function loadLibrary() {
  state.books = await db.all('books');
  // Títulos sacados del nombre del archivo: limpiarlos (libros importados con la versión 1.0.0)
  for (const b of state.books) {
    const raw = (b.fileName || '').replace(/\.(epub|pdf)$/i, '');
    if (raw && (b.title === raw || b.title === raw.replace(/[_]+/g, ' '))) { b.title = cleanName(b.fileName); await db.put('books', b); }
  }
  state.collections = (await db.all('collections')).sort((a, b) => a.createdAt - b.createdAt);
  const covers = await db.all('covers');
  for (const c of covers) setCoverUrl(c.id, c.blob);
}

export function getBook(id) { return state.books.find(b => b.id === id); }
export async function saveBook(book) {
  await db.put('books', book);
  const i = state.books.findIndex(b => b.id === book.id);
  if (i >= 0) state.books[i] = book; else state.books.push(book);
}

/* ---------- Orden acordado ---------- */
// 1) libro actual  2) sin leer  3) a medias  4) leídos  5) abandonados
export function sections(books) {
  const reading = books.filter(b => b.status === 'reading').sort((a, b) => (b.lastOpened || 0) - (a.lastOpened || 0));
  const current = reading.shift() || null;
  return {
    current,
    unread: books.filter(b => b.status === 'unread').sort((a, b) => b.addedAt - a.addedAt),
    reading,
    finished: books.filter(b => b.status === 'finished').sort((a, b) => (b.finishedAt || 0) - (a.finishedAt || 0)),
    abandoned: books.filter(b => b.status === 'abandoned').sort((a, b) => (b.abandonedAt || 0) - (a.abandonedAt || 0)),
  };
}

function filtered() {
  const f = state.filter;
  if (f === 'all') return state.books;
  if (f === 'pdf') return state.books.filter(b => b.type === 'pdf');
  if (f === 'paper') return state.books.filter(b => b.type === 'paper');
  return state.books.filter(b => (b.collections || []).includes(f));
}

/* ---------- Importación ---------- */
async function sha1(buf) {
  const d = await crypto.subtle.digest('SHA-1', buf);
  return [...new Uint8Array(d)].map(x => x.toString(16).padStart(2, '0')).join('');
}

async function resizeImage(blob, maxH = 640) {
  try {
    const bmp = await createImageBitmap(blob);
    const scale = Math.min(1, maxH / bmp.height);
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return await new Promise(r => c.toBlob(r, 'image/jpeg', 0.85));
  } catch { return blob; }
}

let pdfjsP;
export function pdfjs() {
  if (!pdfjsP) pdfjsP = import('../vendor/pdf.min.mjs').then(m => { m.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.mjs', import.meta.url).href; return m; });
  return pdfjsP;
}

async function readEpubMeta(buf) {
  const book = ePub(buf);
  await book.opened;
  const md = await book.loaded.metadata;
  let cover = null;
  try {
    const url = await book.coverUrl();
    if (url) cover = await resizeImage(await (await fetch(url)).blob());
  } catch { /* sin portada */ }
  book.destroy();
  return { title: md.title, author: md.creator, language: md.language, cover };
}

async function readPdfMeta(buf) {
  const lib = await pdfjs();
  const doc = await lib.getDocument({ data: buf.slice(0) }).promise;
  let title = '', author = '';
  try { const m = await doc.getMetadata(); title = m.info?.Title || ''; author = m.info?.Author || ''; } catch {}
  let cover = null;
  try {
    const page = await doc.getPage(1);
    const vp0 = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: 600 / vp0.height });
    const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
    await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
    cover = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.85));
  } catch {}
  const pages = doc.numPages;
  doc.destroy();
  return { title, author, cover, pages };
}

// Título a partir del nombre del archivo: quita códigos y guiones
function cleanName(name) {
  let t = name.replace(/\.(epub|pdf)$/i, '').replace(/[_-]+/g, ' ')
    .replace(/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{8,}\b.*$/i, '')
    .replace(/\s+/g, ' ').trim();
  return t ? t[0].toUpperCase() + t.slice(1) : name;
}

export async function importFiles(files, { sync = false } = {}) {
  files = [...files].filter(f => /\.(epub|pdf)$/i.test(f.name) && !f.name.startsWith('.'));
  if (!files.length) { toast(sync ? 'No hay EPUB ni PDF en esa carpeta' : 'No se ha elegido ningún EPUB o PDF'); return; }
  const b = busy('Importando…');
  let ok = 0, dup = 0, fail = 0;
  try { navigator.storage?.persist?.(); } catch {}
  for (const [i, file] of [...files].entries()) {
    b.set(`Importando ${i + 1} de ${files.length}…`);
    try {
      // Sincronización de carpeta: si ya está (mismo nombre, tamaño y fecha) no hace falta leerlo
      if (state.books.some(x => x.fileName === file.name && x.size === file.size && (!x.lastModified || x.lastModified === file.lastModified) && !x.fileMissing)) { dup++; continue; }
      const buf = await file.arrayBuffer();
      const hash = await sha1(buf);
      const existing = state.books.find(x => x.hash === hash);
      const blob = new Blob([buf], { type: file.type || '' });
      if (existing) {
        if (existing.fileMissing) {
          await db.put('files', { id: existing.id, blob });
          existing.fileMissing = false; await saveBook(existing); ok++;
        } else dup++;
        continue;
      }
      const isPdf = /\.pdf$/i.test(file.name) || file.type === 'application/pdf';
      const meta = isPdf ? await readPdfMeta(buf) : await readEpubMeta(buf);
      const id = uid();
      const fallbackTitle = cleanName(file.name);
      const book = {
        id, hash, type: isPdf ? 'pdf' : 'epub', fileName: file.name, size: file.size, lastModified: file.lastModified,
        title: (meta.title || fallbackTitle).trim(), author: (meta.author || '').trim(), language: meta.language || '',
        pages: meta.pages || null, addedAt: Date.now(),
        status: 'unread', rating: null, progress: 0, position: null,
        lastOpened: null, startedAt: null, finishedAt: null, abandonedAt: null, readMs: 0,
        collections: state.filter !== 'all' && state.filter !== 'pdf' ? [state.filter] : [], fileMissing: false,
      };
      await db.put('files', { id, blob });
      if (meta.cover) { await db.put('covers', { id, blob: meta.cover }); setCoverUrl(id, meta.cover); }
      await saveBook(book);
      ok++;
    } catch (e) {
      console.error(e); fail++;
    }
  }
  b.close();
  const parts = [];
  if (ok) parts.push(`${ok} ${ok === 1 ? 'libro añadido' : 'libros añadidos'}`);
  if (dup) parts.push(`${dup} ya estaba${dup === 1 ? '' : 'n'} en la biblioteca`);
  if (sync && !ok && !fail) parts.length = 0, parts.push('Todo al día: no hay libros nuevos en la carpeta');
  if (fail) parts.push(`${fail} no se ha${fail === 1 ? '' : 'n'} podido abrir (¿protegido con DRM?)`);
  toast(parts.join(' · '), 3500);
  hooks.render();
}

/* ---------- Cambios de estado ---------- */
export async function setStatus(book, status) {
  const now = Date.now();
  book.status = status;
  if (status === 'finished') { book.finishedAt = now; book.abandonedAt = null; }
  if (status === 'abandoned') { book.abandonedAt = now; }
  if (status === 'reading') { book.finishedAt = null; book.abandonedAt = null; book.startedAt = book.startedAt || now; book.lastOpened = book.lastOpened || now; }
  if (status === 'unread') { Object.assign(book, { progress: 0, position: null, startedAt: null, finishedAt: null, abandonedAt: null, lastOpened: null }); }
  await saveBook(book);
  hooks.render();
}

export async function setRating(book, rating) {
  book.rating = book.rating === rating ? null : rating;
  await saveBook(book);
  hooks.render();
}

export async function deleteBook(book) {
  for (const s of ['books', 'files', 'covers', 'locations']) await db.del(s, book.id);
  for (const a of await db.byIndex('annotations', 'bookId', book.id)) await db.del('annotations', a.id);
  setCoverUrl(book.id, null);
  state.books = state.books.filter(b => b.id !== book.id);
  hooks.render();
}

/* ---------- Hoja «Has terminado» ---------- */
export function finishedSheet(book) {
  const s = sheet(`<button class="close-x" data-close>×</button>
    <div class="head"><div class="thumb">${coverHTML(book)}</div><div><h3>¡Libro terminado!</h3><div class="sub" style="margin:0">${esc(book.title)}</div></div></div>
    <div class="sub" style="margin-top:12px">¿Qué te ha parecido?</div>
    <div class="seg3">${Object.entries(RATINGS).map(([k, r]) => `<button data-r="${k}" class="${book.rating === k ? 'on' : ''}"><span class="e">${r.e}</span>${r.label}</button>`).join('')}</div>`);
  $$('[data-r]', s.el).forEach(btn => btn.onclick = async () => { book.rating = btn.dataset.r; await saveBook(book); s.close(); hooks.render(); toast('Valoración guardada'); });
}

/* ---------- Menú de libro ---------- */
export function bookMenu(book) {
  const st = book.status;
  const statusItems = [];
  if (st !== 'finished') statusItems.push(`<button class="item" data-a="finished">Marcar como leído</button>`);
  if (st !== 'reading' && st !== 'unread') statusItems.push(`<button class="item" data-a="reading">Volver a «a medias»</button>`);
  if (st !== 'abandoned') statusItems.push(`<button class="item" data-a="abandoned">Marcar como abandonado</button>`);
  if (st !== 'unread') statusItems.push(`<button class="item" data-a="unread">Marcar como sin leer</button>`);
  const info = [STATUS_LABEL[st] + (book.type === 'paper' ? ' · sin archivo' : '')];
  if (st === 'reading' && book.progress) info.push(pct(book.progress));
  const stats = bookStats(book);
  const s = sheet(`<button class="close-x" data-close>×</button>
    <div class="head"><div class="thumb">${coverHTML(book)}</div><div style="min-width:0"><h3>${esc(book.title)}</h3><div class="sub" style="margin:0">${esc(book.author || 'Autor desconocido')}</div><div class="sub" style="margin:4px 0 0">${info.join(' · ')}</div>${stats ? `<div class="sub" style="margin:2px 0 0;font-size:13px">${esc(stats)}</div>` : ''}</div></div>
    <div class="seg3">${Object.entries(RATINGS).map(([k, r]) => `<button data-r="${k}" class="${book.rating === k ? 'on' : ''}"><span class="e">${r.e}</span>${r.label}</button>`).join('')}</div>
    ${book.type === 'paper' ? `<div class="group"><button class="item accent" data-a="minutes">Añadir minutos leídos hoy…</button><button class="item" data-a="page">Actualizar página actual…</button></div>` : ''}
    <div class="group">${book.fileMissing || book.type === 'paper' ? '' : '<button class="item accent" data-a="open">Abrir</button>'}${book.type !== 'paper' && (book.progress > 0 || book.position) ? '<button class="item" data-a="restart">Empezar desde el principio</button>' : ''}${statusItems.join('')}</div>
    <div class="group"><button class="item" data-a="collections">Añadir a colección…</button><button class="item" data-a="edit">Editar datos y fechas…</button></div>
    <div class="group"><button class="item danger" data-a="delete">Eliminar de la biblioteca</button></div>`);
  $$('[data-r]', s.el).forEach(btn => btn.onclick = async () => {
    await setRating(book, btn.dataset.r);
    $$('[data-r]', s.el).forEach(x => x.classList.toggle('on', x.dataset.r === book.rating));
  });
  $$('[data-a]', s.el).forEach(btn => btn.onclick = async () => {
    const a = btn.dataset.a;
    s.close();
    if (a === 'open') hooks.open(book.id);
    else if (['finished', 'reading', 'abandoned', 'unread'].includes(a)) {
      if (a === 'unread' && !(await confirmSheet('Marcar como sin leer', 'Se borrará el progreso de lectura de este libro. Los subrayados y notas se conservan.', 'Marcar como sin leer'))) return;
      await setStatus(book, a);
      if (a === 'finished') finishedSheet(book);
    } else if (a === 'collections') collectionsSheet(book);
    else if (a === 'edit') bookForm(book);
    else if (a === 'restart') {
      if (!(await confirmSheet('Empezar desde el principio', 'El libro se abrirá en la primera página y el progreso volverá a 0 %. Los subrayados y notas se conservan.', 'Empezar de nuevo'))) return;
      book.progress = 0; book.position = null; if (book.status !== 'reading') { book.status = 'reading'; book.finishedAt = null; book.abandonedAt = null; }
      book.startedAt = Date.now(); book.lastOpened = Date.now();
      for (const an of await db.byIndex('annotations', 'bookId', book.id)) if (an.type === 'place') await db.del('annotations', an.id);
      await saveBook(book); hooks.render(); toast('Progreso reiniciado');
    }
    else if (a === 'minutes') addMinutes(book);
    else if (a === 'page') setCurrentPage(book); else if (a === 'delete') {
      if (await confirmSheet('Eliminar libro', `«${book.title}» se eliminará de este iPad junto con sus subrayados y notas.`, 'Eliminar', true)) { await deleteBook(book); toast('Libro eliminado'); }
    }
  });
}

/* ---------- Colecciones ---------- */
export function collectionsSheet(book) {
  const render = () => `<button class="close-x" data-close>×</button><h3>Colecciones</h3><div class="sub">${esc(book.title)}</div>
    <div class="group">${state.collections.map(c => `<button class="item" data-c="${c.id}"><span>${esc(c.name)}</span><span class="check">${(book.collections || []).includes(c.id) ? '✓' : ''}</span></button>`).join('') || '<div class="item"><small>Todavía no hay colecciones</small></div>'}</div>
    <div class="group"><button class="item accent" data-new>Nueva colección…</button></div>`;
  const s = sheet(render());
  const bind = () => {
    $$('[data-c]', s.el).forEach(btn => btn.onclick = async () => {
      const id = btn.dataset.c; book.collections = book.collections || [];
      book.collections = book.collections.includes(id) ? book.collections.filter(x => x !== id) : [...book.collections, id];
      await saveBook(book); btn.querySelector('.check').textContent = book.collections.includes(id) ? '✓' : ''; hooks.render();
    });
    s.el.querySelector('[data-new]').onclick = async () => {
      const name = await promptSheet('Nueva colección', '', { placeholder: 'Nombre', okLabel: 'Crear' });
      if (!name?.trim()) return;
      const c = await createCollection(name.trim());
      book.collections = [...(book.collections || []), c.id]; await saveBook(book); hooks.render();
      collectionsSheet(book); s.close();
    };
  };
  bind();
}

export async function createCollection(name) {
  const c = { id: 'c' + uid(), name, createdAt: Date.now() };
  await db.put('collections', c); state.collections.push(c); return c;
}

function manageCollections() {
  const s = sheet(`<button class="close-x" data-close>×</button><h3>Colecciones</h3>
    <div class="group">${state.collections.map(c => `<div class="item"><span>${esc(c.name)}</span><span><button class="accent" style="color:var(--accent);margin-right:14px" data-ren="${c.id}">Renombrar</button><button style="color:var(--red)" data-del="${c.id}">Eliminar</button></span></div>`).join('') || '<div class="item"><small>Todavía no hay colecciones</small></div>'}</div>
    <div class="group"><button class="item accent" data-new>Nueva colección…</button></div>`);
  s.el.querySelector('[data-new]').onclick = async () => { const n = await promptSheet('Nueva colección', '', { okLabel: 'Crear' }); if (n?.trim()) { await createCollection(n.trim()); s.close(); hooks.render(); manageCollections(); } };
  $$('[data-ren]', s.el).forEach(b => b.onclick = async () => { const c = state.collections.find(x => x.id === b.dataset.ren); const n = await promptSheet('Renombrar colección', c.name); if (n?.trim()) { c.name = n.trim(); await db.put('collections', c); s.close(); hooks.render(); manageCollections(); } });
  $$('[data-del]', s.el).forEach(b => b.onclick = async () => {
    const c = state.collections.find(x => x.id === b.dataset.del);
    if (!(await confirmSheet('Eliminar colección', `Se eliminará «${c.name}». Los libros seguirán en la biblioteca.`, 'Eliminar', true))) return;
    await db.del('collections', c.id); state.collections = state.collections.filter(x => x.id !== c.id);
    for (const bk of state.books.filter(x => (x.collections || []).includes(c.id))) { bk.collections = bk.collections.filter(x => x !== c.id); await saveBook(bk); }
    if (state.filter === c.id) state.filter = 'all';
    s.close(); hooks.render(); manageCollections();
  });
}

/* ---------- Tarjetas ---------- */
function bookCard(b) {
  let info;
  if (b.fileMissing) info = '<span>Falta el archivo</span>';
  else if (b.status === 'unread') info = '<span class="badge-new">NUEVO</span>';
  else if (b.status === 'reading') info = `<span>${b.type === 'paper' && !b.progress ? 'LEYENDO' : pct(b.progress)}</span>`;
  else if (b.status === 'finished') info = '<span class="badge-done">LEÍDO</span>';
  else info = '<span class="badge-done">ABANDONADO</span>';
  const r = b.rating ? `<span class="rating-dot">${RATINGS[b.rating].e}</span>` : '';
  return `<div class="book" data-id="${b.id}">
    <button class="cover-btn" data-open="${b.id}" aria-label="${esc(b.title)}">${coverHTML(b)}${b.fileMissing ? '<div class="missing">Falta el archivo.<br>Vuelve a importarlo.</div>' : ''}</button>
    <div class="meta"><span class="info">${info}${r}</span><button class="more-btn" data-more="${b.id}" aria-label="Más">${icons.more}</button></div>
  </div>`;
}

function bindCards(root) {
  $$('[data-open]', root).forEach(el => {
    el.onclick = () => { const b = getBook(el.dataset.open); if (b.type === 'paper') { bookMenu(b); return; } if (b.fileMissing) { toast('Importa de nuevo este libro para recuperar el archivo'); document.getElementById('file-import').click(); } else hooks.open(b.id); };
    onLongPress(el, () => bookMenu(getBook(el.dataset.open)));
  });
  $$('[data-more]', root).forEach(el => el.onclick = e => { e.stopPropagation(); bookMenu(getBook(el.dataset.more)); });
}

function currentBlock(b, label = 'Leyendo ahora') {
  return `<div class="current">
    <button class="cover-btn" data-open="${b.id}">${coverHTML(b)}</button>
    <div class="details"><div class="label">${label}</div><div class="title">${esc(b.title)}</div><div class="author">${esc(b.author || '')}</div>
      <div class="bar"><i style="width:${Math.round((b.progress || 0) * 100)}%"></i></div>
      <div class="subtle">${b.type === 'paper' ? (b.progress ? pct(b.progress) + ' leído · ' : '') + 'en papel' : pct(b.progress) + ' leído'}${b.rating ? ' · ' + RATINGS[b.rating].e : ''}</div>
      <button class="btn-primary" data-open="${b.id}">${b.type === 'paper' ? 'Anotar lectura' : 'Continuar'}</button>
      <button class="more-btn" data-more="${b.id}" style="margin-left:10px;vertical-align:middle">${icons.more}</button>
    </div></div>`;
}

/* ---------- Vista Biblioteca ---------- */
export function renderLibrary(el) {
  const books = filtered();
  const s = sections(books);
  const hasPdf = state.books.some(b => b.type === 'pdf');
  const hasPaper = state.books.some(b => b.type === 'paper');
  const chips = [['all', 'Todos'], ...(hasPdf ? [['pdf', 'PDF']] : []), ...(hasPaper ? [['paper', 'Papel']] : []), ...state.collections.map(c => [c.id, c.name])];
  const sec = (title, list) => list.length ? `<h2 class="section">${title}<span class="count">${list.length}</span></h2><div class="grid">${list.map(bookCard).join('')}</div>` : '';
  el.innerHTML = `<div class="wrap">
    <div class="topbar"><button class="icon-btn" data-sync aria-label="Sincronizar carpeta" style="width:auto;padding:0 12px;font-size:14px;font-weight:600">${icons.sync} Sincronizar</button><button class="icon-btn" data-import aria-label="Añadir libros">${icons.plus}</button><button class="icon-btn" data-lib-more aria-label="Más">${icons.more}</button></div>
    <h1 class="large">Biblioteca</h1>
    <div class="chips">${chips.map(([k, n]) => `<button class="chip ${state.filter === k ? 'active' : ''}" data-filter="${k}">${esc(n)}</button>`).join('')}</div>
    ${books.length === 0 ? emptyHTML(state.filter === 'all') : ''}
    ${s.current ? `<h2 class="section">Leyendo ahora</h2>${currentBlock(s.current, 'Último abierto')}` : ''}
    ${sec('Sin leer', s.unread)}
    ${sec('A medias', s.reading)}
    ${sec('Leídos', s.finished)}
    ${sec('Abandonados', s.abandoned)}
  </div>`;
  bindCards(el);
  $$('[data-filter]', el).forEach(c => c.onclick = () => { state.filter = c.dataset.filter; renderLibrary(el); });
  $$('[data-import]', el).forEach(b => b.onclick = addMenu);
  $$('[data-sync]', el).forEach(b => b.onclick = () => document.getElementById('file-folder').click());
  el.querySelector('[data-lib-more]').onclick = () => {
    const sh = sheet(`<button class="close-x" data-close>×</button><h3>Biblioteca</h3>
      <div class="group"><button class="item" data-x="import">Añadir un ebook o PDF…</button><button class="item" data-x="multi">Añadir varios a la vez…</button><button class="item" data-x="paper">Añadir libro en papel o sin archivo…</button><button class="item" data-x="coll">Gestionar colecciones…</button></div>
      <div class="group"><button class="item" data-x="settings">Copias de seguridad y ajustes…</button></div>`);
    $$('[data-x]', sh.el).forEach(b => b.onclick = () => { sh.close(); const x = b.dataset.x; if (x === 'import') document.getElementById('file-import').click(); if (x === 'multi') document.getElementById('file-import-multi').click(); if (x === 'paper') addPaperBook(); if (x === 'coll') manageCollections(); if (x === 'settings') hooks.settings(); });
  };
}

function emptyHTML(all) {
  return all
    ? `<div class="empty"><div class="big">🐣</div><h3>Tu biblioteca está vacía</h3><p>Añade libros EPUB o PDF desde Archivos o iCloud Drive, o libros en papel que hayas leído.</p><button class="btn-primary" data-import>Añadir libros</button></div>`
    : `<div class="empty"><p>No hay libros en esta colección.</p></div>`;
}

/* ---------- Vista Inicio ---------- */
export function renderHome(el, extraTop = '', extraBottom = '') {
  const s = sections(state.books);
  const row = (title, list) => list.length ? `<h2 class="section">${title}</h2><div class="row-scroll">${list.slice(0, 20).map(bookCard).join('')}</div>` : '';
  el.innerHTML = `<div class="wrap">
    <div class="topbar"><button class="avatar" data-settings aria-label="Ajustes">P</button></div>
    <h1 class="large">Inicio</h1>
    ${extraTop}
    ${state.books.length === 0 ? emptyHTML(true) : ''}
    ${s.current ? currentBlock(s.current) : (state.books.length ? `<div class="banner"><div class="grow"><b>No estás leyendo nada ahora mismo</b>Elige un libro de «Sin leer» para empezar.</div></div>` : '')}
    ${row('Continuar', s.reading)}
    ${row('Sin leer', s.unread)}
    ${state.books.length ? extraBottom : ''}
    ${row('Leídos recientemente', s.finished.slice(0, 10))}
  </div>`;
  bindCards(el);
  $$('[data-import]', el).forEach(b => b.onclick = addMenu);
  el.querySelector('[data-settings]').onclick = () => hooks.settings();
}

/* ---------- Vista Buscar ---------- */
export function renderSearch(el) {
  el.innerHTML = `<div class="wrap"><h1 class="large">Buscar</h1>
    <div class="searchbox">${icons.search}<input type="search" placeholder="Título o autor" value="${esc(state.query)}" autocomplete="off"></div>
    <div class="results" style="margin-top:16px"></div></div>`;
  const input = el.querySelector('input'), res = el.querySelector('.results');
  const run = () => {
    state.query = input.value;
    const q = input.value.trim().toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');
    if (!q) { res.innerHTML = '<p class="subtle">Busca en tu biblioteca por título o autor.</p>'; return; }
    const norm = s => (s || '').toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');
    const list = state.books.filter(b => norm(b.title).includes(q) || norm(b.author).includes(q));
    res.innerHTML = list.length ? `<div class="list">${list.map(b => `<button class="list-row" data-open="${b.id}"><div class="thumb">${coverHTML(b)}</div><div class="txt"><b>${esc(b.title)}</b><span>${esc(b.author || '')} · ${STATUS_LABEL[b.status]}${b.status === 'reading' ? ' ' + pct(b.progress) : ''}</span></div></button>`).join('')}</div>` : '<p class="subtle">Sin resultados.</p>';
    $$('[data-open]', res).forEach(r => { r.onclick = () => hooks.open(r.dataset.open); onLongPress(r, () => bookMenu(getBook(r.dataset.open))); });
  };
  input.oninput = run; run();
}
