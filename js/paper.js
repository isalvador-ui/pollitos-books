// Libros sin archivo (papel, prestados, otra app): búsqueda de portada, fechas, páginas y minutos.
import { db, uid } from './db.js';
import { $, $$, esc, icons, sheet, toast, busy, promptSheet, coverHTML, setCoverUrl, today } from './ui.js';
import { state, saveBook, RATINGS, hooksRender } from './library.js';

/* ---------- Búsqueda de libros (Google Books y, si falla, Open Library) ---------- */
export async function searchBooks(q) {
  q = q.trim();
  const isbn = q.replace(/[-\s]/g, '');
  const query = /^\d{9}[\dXx]$|^\d{13}$/.test(isbn) ? `isbn:${isbn}` : q;
  const out = [];
  const gb = async extra => {
    const r = await fetch(`https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(query)}&maxResults=12&printType=books${extra}`);
    if (!r.ok) throw new Error('gb');
    const j = await r.json();
    return (j.items || []).map(it => {
      const v = it.volumeInfo || {};
      const img = v.imageLinks?.thumbnail || v.imageLinks?.smallThumbnail || '';
      return {
        title: v.title + (v.subtitle ? `: ${v.subtitle}` : ''), author: (v.authors || []).join(', '), year: (v.publishedDate || '').slice(0, 4),
        pages: v.pageCount || null, cover: img ? img.replace('http://', 'https://').replace('&edge=curl', '').replace('zoom=1', 'zoom=2') : '',
        coverSmall: img ? img.replace('http://', 'https://') : '', genre: '', isbn: (v.industryIdentifiers || []).find(x => x.type === 'ISBN_13')?.identifier || '',
      };
    });
  };
  try {
    out.push(...await gb('&langRestrict=es'));
    if (out.length < 4) for (const x of await gb('')) if (!out.some(o => o.title === x.title && o.author === x.author)) out.push(x);
  } catch {}
  if (!out.length) {
    try {
      const r = await fetch(`https://openlibrary.org/search.json?q=${encodeURIComponent(q)}&limit=12`);
      const j = await r.json();
      for (const d of j.docs || []) out.push({
        title: d.title, author: (d.author_name || []).join(', '), year: d.first_publish_year || '', pages: d.number_of_pages_median || null,
        cover: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-L.jpg` : '', coverSmall: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : '', genre: '', isbn: (d.isbn || [])[0] || '',
      });
    } catch {}
  }
  return out;
}

async function blobFromUrl(url) {
  try { const r = await fetch(url); if (!r.ok) return null; const b = await r.blob(); return b.type.startsWith('image') && b.size > 1500 ? b : null; } catch { return null; }
}
async function resize(blob, maxH = 640) {
  try {
    const bmp = await createImageBitmap(blob);
    const sc = Math.min(1, maxH / bmp.height);
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * sc); c.height = Math.round(bmp.height * sc);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return await new Promise(r => c.toBlob(r, 'image/jpeg', 0.85));
  } catch { return blob; }
}
function pickPhoto() {
  return new Promise(resolve => {
    const i = document.createElement('input'); i.type = 'file'; i.accept = 'image/*';
    i.onchange = () => resolve(i.files[0] || null); i.click();
  });
}

/* ---------- Paso 1: buscar ---------- */
export function addPaperBook() {
  const s = sheet(`<button class="close-x" data-close>×</button><h3>Añadir libro sin archivo</h3>
    <div class="sub">Libros en papel, prestados o leídos en otra app. Busca por título, autor o ISBN.</div>
    <form class="searchbox">${icons.search}<input type="search" placeholder="Título, autor o ISBN" enterkeyhint="search"></form>
    <div class="res" style="margin-top:12px"></div>
    <div class="group"><button class="item accent" data-manual>Añadirlo a mano, sin buscar</button></div>`);
  const input = $('input', s.el), res = $('.res', s.el);
  setTimeout(() => input.focus(), 250);
  $('[data-manual]', s.el).onclick = () => { s.close(); bookForm(null, { title: input.value.trim() }); };
  $('form', s.el).onsubmit = async e => {
    e.preventDefault(); input.blur();
    if (input.value.trim().length < 2) return;
    res.innerHTML = '<p class="subtle">Buscando…</p>';
    const list = await searchBooks(input.value);
    if (!navigator.onLine) { res.innerHTML = '<p class="subtle">Sin conexión. Puedes añadirlo a mano.</p>'; return; }
    res.innerHTML = list.length ? `<div class="list">${list.map((b, i) => `<button class="list-row" data-i="${i}"><div class="thumb">${b.coverSmall ? `<img class="cover" src="${esc(b.coverSmall)}" alt="">` : coverHTML({ id: 'x' + i, title: b.title, author: b.author })}</div><div class="txt"><b>${esc(b.title)}</b><span>${esc(b.author)}${b.year ? ' · ' + esc(b.year) : ''}${b.pages ? ' · ' + b.pages + ' págs.' : ''}</span></div></button>`).join('')}</div>`
      : '<p class="subtle">No he encontrado nada. Prueba con otras palabras o añádelo a mano.</p>';
    $$('[data-i]', res).forEach(btn => btn.onclick = () => { s.close(); bookForm(null, list[+btn.dataset.i]); });
  };
}

const toInput = ts => ts ? new Date(ts - new Date(ts).getTimezoneOffset() * 60000).toISOString().slice(0, 10) : '';
const fromInput = v => v ? new Date(v + 'T12:00:00').getTime() : null;

/* ---------- Paso 2: ficha (nuevo o edición; vale también para EPUB/PDF) ---------- */
export function bookForm(book, found = {}) {
  const isNew = !book;
  const b = book || { id: uid(), type: 'paper', title: found.title || '', author: found.author || '', pages: found.pages || null, genre: found.genre || '', isbn: found.isbn || '',
    addedAt: Date.now(), status: found.status || 'finished', rating: null, progress: 0, position: null, lastOpened: null, startedAt: null, finishedAt: (found.status || 'finished') === 'finished' ? Date.now() : null, abandonedAt: null, readMs: 0, collections: [], fileMissing: false };
  let newCover = null;
  const st = [['unread', 'Sin leer'], ['reading', 'Leyendo'], ['finished', 'Leído'], ['abandoned', 'Abandonado']];
  const s = sheet(`<button class="close-x" data-close>×</button><h3>${isNew ? 'Nuevo libro' : 'Editar datos'}</h3>
    <div class="head" style="margin-top:10px"><div class="thumb cover-prev" style="width:70px">${found.coverSmall ? `<img class="cover" src="${esc(found.coverSmall)}">` : coverHTML(b)}</div>
      <div><button class="btn-secondary" data-photo style="padding:8px 14px;font-size:15px">Hacer foto a la portada</button></div></div>
    <div style="display:grid;gap:10px;margin-top:12px">
      <input class="field" data-f="title" placeholder="Título" value="${esc(b.title)}">
      <input class="field" data-f="author" placeholder="Autor" value="${esc(b.author || '')}">
      <input class="field" data-f="pages" type="number" inputmode="numeric" placeholder="Número de páginas" value="${b.pages || ''}">
    </div>
    <div class="sub" style="margin:14px 0 6px">Estado</div>
    <span class="mini-seg" style="display:flex">${st.map(([k, n]) => `<button style="flex:1" data-st="${k}" class="${b.status === k ? 'on' : ''}">${n}</button>`).join('')}</span>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:12px">
      <label class="sub" style="margin:0">Empezado<input class="field" type="date" data-f="startedAt" value="${toInput(b.startedAt)}"></label>
      <label class="sub" style="margin:0">Terminado<input class="field" type="date" data-f="finishedAt" value="${toInput(b.finishedAt)}"></label>
    </div>
    <div class="sub" style="margin:14px 0 0">Valoración</div>
    <div class="seg3">${Object.entries(RATINGS).map(([k, r]) => `<button data-r="${k}" class="${b.rating === k ? 'on' : ''}"><span class="e">${r.e}</span>${r.label}</button>`).join('')}</div>
    <div class="actions"><button class="btn-secondary" data-close>Cancelar</button><button class="btn-primary" style="margin:0" data-save>Guardar</button></div>`);
  let status = b.status, rating = b.rating;
  $$('[data-st]', s.el).forEach(x => x.onclick = () => { status = x.dataset.st; $$('[data-st]', s.el).forEach(y => y.classList.toggle('on', y === x)); });
  $$('[data-r]', s.el).forEach(x => x.onclick = () => { rating = rating === x.dataset.r ? null : x.dataset.r; $$('[data-r]', s.el).forEach(y => y.classList.toggle('on', y.dataset.r === rating)); });
  $('[data-photo]', s.el).onclick = async () => {
    const f = await pickPhoto(); if (!f) return;
    newCover = await resize(f);
    $('.cover-prev', s.el).innerHTML = `<img class="cover" src="${URL.createObjectURL(newCover)}">`;
  };
  $('[data-save]', s.el).onclick = async () => {
    const v = k => $(`[data-f="${k}"]`, s.el).value.trim();
    if (!v('title')) { toast('Falta el título'); return; }
    b.title = v('title'); b.author = v('author'); b.pages = parseInt(v('pages')) || null;
    b.startedAt = fromInput(v('startedAt')); b.finishedAt = fromInput(v('finishedAt'));
    b.status = status; b.rating = rating;
    if (status === 'finished' && !b.finishedAt) b.finishedAt = Date.now();
    if (status !== 'finished') b.finishedAt = status === 'abandoned' ? b.finishedAt : null;
    if (status === 'abandoned') b.abandonedAt = b.abandonedAt || Date.now();
    if (status === 'reading') { b.startedAt = b.startedAt || Date.now(); b.lastOpened = Date.now(); }
    if (status === 'finished' && b.type === 'paper') b.progress = 1;
    if (status === 'unread') { b.progress = 0; b.startedAt = null; }
    const bz = busy('Guardando…');
    try {
      let cover = newCover;
      if (!cover && isNew && found.cover) cover = (await blobFromUrl(found.cover)) || (await blobFromUrl(found.coverSmall));
      if (cover) { cover = await resize(cover); await db.put('covers', { id: b.id, blob: cover }); setCoverUrl(b.id, cover); b.coverUrl = null; }
      else if (isNew && found.coverSmall) b.coverUrl = found.coverSmall; // sin permiso para descargarla: se muestra desde internet
      await saveBook(b);
    } finally { bz.close(); }
    s.close(); toast(isNew ? 'Libro añadido' : 'Datos guardados'); hooksRender();
  };
}

/* ---------- Minutos y página actual (libros sin archivo) ---------- */
export async function addMinutes(book) {
  const v = await promptSheet('Minutos leídos hoy', '', { placeholder: 'Por ejemplo, 30', okLabel: 'Añadir' });
  const min = parseInt(v); if (!min || min <= 0) return;
  const key = `${today()}|${book.id}`;
  const rec = (await db.get('daily', key)) || { key, date: today(), bookId: book.id, ms: 0 };
  rec.ms += min * 60000; await db.put('daily', rec);
  book.readMs = (book.readMs || 0) + min * 60000;
  if (book.status === 'unread') { book.status = 'reading'; book.startedAt = Date.now(); }
  book.lastOpened = Date.now();
  await saveBook(book); toast(`${min} min añadidos`); hooksRender();
}
export async function setCurrentPage(book) {
  const v = await promptSheet(`Página actual${book.pages ? ` (de ${book.pages})` : ''}`, '', { okLabel: 'Guardar' });
  const p = parseInt(v); if (!p || p < 0) return;
  if (!book.pages) { const t = parseInt(await promptSheet('¿Cuántas páginas tiene el libro?', '')); if (t > 0) book.pages = t; }
  if (book.pages) book.progress = Math.min(1, p / book.pages);
  if (book.status === 'unread') { book.status = 'reading'; book.startedAt = Date.now(); }
  book.lastOpened = Date.now();
  await saveBook(book); hooksRender();
}
