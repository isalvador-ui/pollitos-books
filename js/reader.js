// Lector de EPUB y PDF con interfaz al estilo de Apple Books.
import { db, uid } from './db.js';
import { $, $$, h, esc, icons, sheet, toast, busy, promptSheet, today, setBarColor } from './ui.js';
import { getBook, saveBook, finishedSheet, pdfjs } from './library.js';

/* ---------- Temas y fuentes ---------- */
export const THEMES = {
  original: { name: 'Original', bg: '#ffffff', fg: '#000000', darkAlt: { bg: '#000000', fg: '#e8e8e8' } },
  quiet:    { name: 'Silencioso', bg: '#4a4a4d', fg: '#d6d6d8', dark: true },
  paper:    { name: 'Papel', bg: '#ececec', fg: '#1c1c1c' },
  bold:     { name: 'Negrita', bg: '#ffffff', fg: '#000000', bold: true, darkAlt: { bg: '#000000', fg: '#ffffff' } },
  calm:     { name: 'Calma', bg: '#efe3cc', fg: '#3b2f21' },
  focus:    { name: 'Enfoque', bg: '#fffaf0', fg: '#1b1a17' },
};
const FONT_URL = f => new URL(`../fonts/${f}`, import.meta.url).href;
export const FONT_FACES = `
  @font-face { font-family: "PB Montserrat"; font-weight: 400; font-style: normal; src: url(${FONT_URL('montserrat-latin-400-normal.woff2')}) format("woff2"); }
  @font-face { font-family: "PB Montserrat"; font-weight: 400; font-style: italic; src: url(${FONT_URL('montserrat-latin-400-italic.woff2')}) format("woff2"); }
  @font-face { font-family: "PB Montserrat"; font-weight: 700; font-style: normal; src: url(${FONT_URL('montserrat-latin-700-normal.woff2')}) format("woff2"); }
  @font-face { font-family: "PB Montserrat"; font-weight: 700; font-style: italic; src: url(${FONT_URL('montserrat-latin-700-italic.woff2')}) format("woff2"); }`;
// Las mismas de Apple Books + Montserrat (alternativa libre a Proxima Nova, que es de pago y no viene en el iPad)
export const FONTS = {
  original: { name: 'Original', css: null },
  athelas: { name: 'Athelas', css: 'Athelas, "Iowan Old Style", Georgia, serif' },
  avenir: { name: 'Avenir Next', css: '"Avenir Next", Avenir, "Helvetica Neue", sans-serif' },
  charter: { name: 'Charter', css: 'Charter, "Bitstream Charter", Georgia, serif' },
  georgia: { name: 'Georgia', css: 'Georgia, serif' },
  iowan: { name: 'Iowan', css: '"Iowan Old Style", "Palatino Linotype", Georgia, serif' },
  montserrat: { name: 'Montserrat (tipo Proxima Nova)', css: '"PB Montserrat", "Proxima Nova", "Avenir Next", sans-serif' },
  newyork: { name: 'New York', css: 'ui-serif, "New York", Georgia, serif' },
  palatino: { name: 'Palatino', css: 'Palatino, "Palatino Linotype", "Book Antiqua", serif' },
  sf: { name: 'San Francisco', css: '-apple-system, system-ui, "Helvetica Neue", sans-serif' },
  seravek: { name: 'Seravek', css: 'Seravek, "Gill Sans", "Trebuchet MS", sans-serif' },
  times: { name: 'Times New Roman', css: '"Times New Roman", Times, serif' },
};
export const HL_COLORS = { yellow: '#ffd60a', green: '#5bd75b', blue: '#64b5ff', pink: '#ff7eb6', purple: '#b38cff' };

const DEFAULTS = { turn: 'slide', theme: 'original', font: 'avenir', size: 100, lh: 1.5, margin: 7, justify: true, hyphens: true, bold: false, letter: 0, word: 0, columns: 'auto', appearance: 'auto', scroll: false, dim: 0, pdfAdapt: true, guide: false };
let S = { ...DEFAULTS };

function themeColors() {
  const t = THEMES[S.theme] || THEMES.original;
  const sysDark = S.appearance === 'dark' || (S.appearance !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
  if (sysDark && t.darkAlt) return { ...t, ...t.darkAlt, dark: true };
  return t;
}

/* ---------- Estado de la sesión ---------- */
let R = null; // lector activo

const IDLE_MS = 5 * 60 * 1000;   // sin interacción durante 5 min deja de contar tiempo
const TICK_MS = 15 * 1000;

export async function openReader(bookId, onClose) {
  const book = getBook(bookId);
  if (!book) return;
  const fileRec = await db.get('files', bookId);
  if (!fileRec) { toast('No se encuentra el archivo de este libro'); return; }
  S = { ...DEFAULTS, ...(await db.setting('reader', {})) };
  // Avenir Next es la letra por defecto (una sola vez para quien ya usaba la app; después manda lo que elija)
  if (!S.v3) { if (S.rate === 0.85) S.rate = 0.75; if (S.rate === 1) S.rate = 0.9; if (S.rate === 1.15) S.rate = 1.05; S.voice = null; S.v3 = true; await db.setSetting('reader', S); }
  if (!S.v2) { S.font = 'avenir'; if (typeof S.margin === 'string') S.margin = { s: 4, m: 7, l: 12 }[S.margin] || 7; S.v2 = true; await db.setSetting('reader', S); }

  // Estado: abrir un libro sin leer lo pasa a «a medias»
  const now = Date.now();
  if (book.status === 'unread') { book.status = 'reading'; book.startedAt = now; }
  book.lastOpened = now;
  await saveBook(book);

  const root = document.getElementById('reader');
  root.hidden = false;
  root.className = '';
  root.innerHTML = `
    <div class="r-top">
      <button class="r-btn" data-x="close" aria-label="Cerrar">${icons.close}</button>
      <button class="r-btn" data-x="toc" aria-label="Contenido">${icons.list}</button>
      <div class="title">${esc(book.title)}</div>
      <button class="r-btn" data-x="place" aria-label="Dónde lo dejé">${icons.pin}</button>
      <button class="r-btn" data-x="tts" aria-label="Leer en voz alta">${icons.speaker}</button>
      <button class="r-btn" data-x="search" aria-label="Buscar">${icons.search}</button>
      <button class="r-btn" data-x="aa" aria-label="Apariencia">${icons.aa}</button>
      <button class="r-btn" data-x="bm" aria-label="Marcador">${icons.bookmark}</button>
    </div>
    <div class="stage"><div id="viewer"></div></div>
    <div class="bm-flag" hidden><svg viewBox="0 0 18 34"><path d="M0 0h18v34l-9-7-9 7z"/></svg></div>
    <div class="r-foot"><span class="fl"></span><span class="fr"></span></div>
    <div class="r-scrub"><input type="range" min="0" max="1000" value="0"><div class="lbl"></div></div>
    <div class="dim"></div>`;

  R = {
    book, root, onClose, engine: null, annos: [], loc: null, chromeHidden: false,
    lastAct: Date.now(), pendingMs: 0, timer: null, tts: false, searchMark: null,
  };
  R.annos = await db.byIndex('annotations', 'bookId', bookId);
  applyChrome();

  $$('[data-x]', root).forEach(b => b.onclick = e => { e.stopPropagation(); act(b.dataset.x); });
  // Toques en los márgenes (fuera del texto) y en PDF
  root.addEventListener('click', e => {
    if (!R || e.target.closest('.r-top, .r-scrub')) return;
    if (Date.now() - (R.lastTouchTap || 0) < 700) return; // ya gestionado por el toque
    if (selMenu) { hideSelMenu(); return; }
    if (R.engine?.onTap?.(e.clientX, e.clientY)) return;
    if (R.placing) { toast('Toca sobre una palabra del texto'); return; }
    handleTapX(e.clientX);
  });
  const scrub = $('.r-scrub input', root);
  scrub.oninput = () => R.engine?.scrubPreview?.(scrub.value / 1000);
  scrub.onchange = () => { touch(); R.engine?.goToFraction(scrub.value / 1000); };

  const b = busy('Abriendo…');
  try {
    R.engine = book.type === 'pdf' ? await pdfEngine(fileRec.blob) : await epubEngine(fileRec.blob);
  } catch (e) {
    console.error(e); b.close(); toast('No se ha podido abrir el libro. Puede estar dañado o protegido con DRM.', 4000); closeReader(); return;
  }
  b.close();
  if (book.type === 'pdf') { $('[data-x="aa"]', root).hidden = false; }
  setChromeHidden(true);
  // Solo puede haber una marca «dónde lo dejé» por libro: si hubiera varias (versiones anteriores), se queda la más reciente
  const places = R.annos.filter(a => a.type === 'place').sort((a, b) => b.createdAt - a.createdAt);
  for (const extra of places.slice(1)) { R.engine.undrawPlace(extra); await db.del('annotations', extra.id); R.annos = R.annos.filter(a => a !== extra); }
  if (places.length > 1) R.engine.refresh?.();
  const place = places[0];
  if (place) { updatePlaceBtn(); if (place.cfi !== R.engine.position().cfi || book.type === 'pdf') { await R.engine.goTo(place.cfi); R.engine.flashPlace?.(place); } }
  R.timer = setInterval(tick, TICK_MS);
  document.addEventListener('visibilitychange', onVis);
  document.addEventListener('keydown', onKey);
}

function onVis() { if (document.visibilityState === 'hidden') { tick(true); persist(); } else touch(); }
function onKey(e) {
  if (!R || document.querySelector('.sheet')) return;
  if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') next();
  if (e.key === 'ArrowLeft' || e.key === 'PageUp') prev();
  if (e.key === 'Escape') closeReader();
}

/* Tiempo real de lectura: solo cuenta con la app visible y con actividad reciente */
function touch() { if (R) R.lastAct = Date.now(); }
function tick(partial = false) {
  if (!R) return;
  const active = document.visibilityState === 'visible' && (Date.now() - R.lastAct < IDLE_MS || R.tts);
  if (active && !partial) R.pendingMs += TICK_MS;
  if (R.pendingMs >= 60000 || partial) flushTime();
}
async function flushTime() {
  if (!R || !R.pendingMs) return;
  const book = R.book;
  const ms = R.pendingMs; R.pendingMs = 0;
  book.readMs = (book.readMs || 0) + ms;
  const key = `${today()}|${book.id}`;
  const rec = (await db.get('daily', key)) || { key, date: today(), bookId: book.id, ms: 0 };
  rec.ms += ms;
  await db.put('daily', rec);
  await saveBook(book);
}

let persistT;
function persistSoon() { clearTimeout(persistT); persistT = setTimeout(persist, 800); }
async function persist() { if (R) await saveBook(R.book); }

export async function closeReader() {
  if (!R) { document.getElementById('reader').hidden = true; return; }
  const r = R;
  stopTts();
  clearInterval(r.timer);
  document.removeEventListener('visibilitychange', onVis);
  document.removeEventListener('keydown', onKey);
  tick(true); await flushTime();
  await saveBook(r.book);
  try { r.engine?.destroy(); } catch {}
  hideSelMenu();
  R = null;
  r.root.hidden = true; r.root.innerHTML = '';
  setBarColor();
  r.onClose && r.onClose();
}

/* ---------- Interfaz ---------- */
function applyChrome() {
  const t = themeColors();
  const root = R.root;
  root.style.setProperty('--r-bg', t.bg);
  root.style.setProperty('--r-fg', t.fg);
  root.style.setProperty('--r-ui', t.dark ? 'rgba(255,255,255,.5)' : 'rgba(0,0,0,.5)');
  root.classList.toggle('theme-dark', !!t.dark);
  root.style.colorScheme = t.dark ? 'dark' : 'light';
  $('.dim', root).style.opacity = S.dim;
  const st = $('.stage', root); st.className = 'stage'; st.style.left = st.style.right = (R.book.type === 'pdf' ? 4 : S.margin) + '%';
  updateGuide();
  setBarColor(t.bg);
}

function setChromeHidden(v) {
  R.chromeHidden = v;
  R.root.classList.toggle('chrome-hidden', v);
  if (v) hideSelMenu();
}

function updateFooter(left, right, frac) {
  if (!R) return;
  $('.fl', R.root).textContent = left || '';
  $('.fr', R.root).textContent = right || '';
  if (frac != null) $('.r-scrub input', R.root).value = Math.round(frac * 1000);
  $('.r-scrub .lbl', R.root).textContent = left ? `${left} · ${right}` : right;
  updateBookmarkFlag();
}

function next() { touch(); hideSelMenu(); if (R?.engine) turn(1, () => R.engine.next()); }
function prev() { touch(); hideSelMenu(); if (R?.engine) turn(-1, () => R.engine.prev()); }

/* Animación al pasar página: deslizar, fundido o ninguna */
let turning = false;
async function turn(dir, fn) {
  const mode = S.turn || 'slide';
  const atEdge = dir > 0 ? R.engine.atEnd() : false;
  if (mode === 'none' || R.tts || (S.scroll && R.book.type !== 'pdf') || atEdge || !document.body.animate) return fn();
  if (turning) return; // no encadenar animaciones si se toca muy rápido
  turning = true;
  const el = $('.stage', R.root);
  try {
    if (mode === 'slide') {
      await el.animate([{ transform: 'translateX(0)', opacity: 1 }, { transform: `translateX(${dir > 0 ? -18 : 18}%)`, opacity: 0 }], { duration: 150, easing: 'cubic-bezier(.4,0,1,1)' }).finished;
      el.style.opacity = '0';
      await fn();
      await new Promise(r => requestAnimationFrame(r));
      el.style.opacity = '';
      await el.animate([{ transform: `translateX(${dir > 0 ? 18 : -18}%)`, opacity: 0 }, { transform: 'translateX(0)', opacity: 1 }], { duration: 220, easing: 'cubic-bezier(0,0,.2,1)' }).finished;
    } else {
      await el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 110 }).finished;
      el.style.opacity = '0';
      await fn();
      await new Promise(r => requestAnimationFrame(r));
      el.style.opacity = '';
      await el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160 }).finished;
    }
  } catch (e) { console.warn(e); el.style.opacity = ''; }
  finally { turning = false; }
}

function handleTapX(x) {
  touch();
  const w = window.innerWidth;
  if (S.scroll && R.book.type !== 'pdf') { setChromeHidden(!R.chromeHidden); return; }
  if (x < w * 0.28) prev();
  else if (x > w * 0.72) next();
  else setChromeHidden(!R.chromeHidden);
}

async function act(x) {
  touch();
  if (x === 'close') return closeReader();
  if (x === 'toc') return panel();
  if (x === 'aa') return appearance();
  if (x === 'search') return searchSheet();
  if (x === 'bm') return toggleBookmark();
  if (x === 'tts') return R.tts ? stopTts() : startTts();
  if (x === 'place') return placeMenu();
}

async function atEndPrompt() {
  if (!R || R.book.status === 'finished') return;
  R.book.status = 'finished'; R.book.finishedAt = Date.now(); R.book.progress = 1;
  await saveBook(R.book);
  finishedSheet(R.book);
}

/* ---------- Marcadores ---------- */
function currentBookmark() {
  if (!R?.engine) return null;
  return R.annos.find(a => a.type === 'bookmark' && R.engine.isOnPage(a.cfi)) || null;
}
function updateBookmarkFlag() {
  if (!R) return;
  const has = !!currentBookmark();
  $('.bm-flag', R.root).hidden = !has;
  const btn = $('[data-x="bm"]', R.root);
  btn.innerHTML = has ? icons.bookmarkFill : icons.bookmark;
  btn.classList.toggle('on', has);
}
async function toggleBookmark() {
  const ex = currentBookmark();
  if (ex) { await db.del('annotations', ex.id); R.annos = R.annos.filter(a => a.id !== ex.id); toast('Marcador eliminado'); }
  else {
    const pos = R.engine.position();
    const a = { id: uid(), bookId: R.book.id, type: 'bookmark', cfi: pos.cfi, label: pos.label, frac: pos.frac, createdAt: Date.now() };
    await db.put('annotations', a); R.annos.push(a); toast('Marcador añadido');
  }
  updateBookmarkFlag();
}

/* ---------- «Dónde lo dejé»: marca de página y palabra ---------- */
function getPlace() { return R?.annos.find(a => a.type === 'place') || null; }
function updatePlaceBtn() { const b = R && $('[data-x="place"]', R.root); if (b) b.classList.toggle('on', !!getPlace() || !!R.placing); }
function startPlacing() {
  R.placing = true; updatePlaceBtn(); setChromeHidden(true);
  toast('Mantén el dedo sobre la palabra donde lo dejas', 3500);
}
let placeQueue = Promise.resolve();
export function setPlace(info) {
  if (!R || !info) return Promise.resolve();
  R.placing = false;
  // en cola: dos toques muy seguidos nunca pueden crear dos marcas
  placeQueue = placeQueue.then(() => doSetPlace(info)).catch(e => console.warn(e));
  return placeQueue;
}
async function doSetPlace(info) {
  if (!R) return;
  for (const old of R.annos.filter(a => a.type === 'place')) { R.engine.undrawPlace(old); await db.del('annotations', old.id); }
  R.annos = R.annos.filter(a => a.type !== 'place');
  R.engine.refresh?.();
  const pos = R.engine.position();
  const a = { id: uid(), bookId: R.book.id, type: 'place', cfi: info.cfi, text: info.text || '', rects: info.rects || null, point: info.point || null, label: pos.label, frac: pos.frac, createdAt: Date.now() };
  await db.put('annotations', a); R.annos.push(a);
  R.engine.drawPlace(a); updatePlaceBtn();
  toast(a.text ? `Marcado: «${a.text}»` : 'Sitio marcado');
}
function placeMenu() {
  if (R.placing) { R.placing = false; updatePlaceBtn(); toast('Cancelado'); return; }
  const p = getPlace();
  if (!p) { startPlacing(); return; }
  const s = sheet(`<button class="close-x" data-close>×</button><h3>Dónde lo dejé</h3>
    <div class="sub">${esc(p.label || '')}${p.text ? ` · «${esc(p.text)}»` : ''} · ${new Date(p.createdAt).toLocaleDateString('es-ES')}</div>
    <div class="group"><button class="item accent" data-p="go">Ir a donde lo dejé</button><button class="item" data-p="new">Marcar otra palabra</button></div>
    <div class="group"><button class="item danger" data-p="del">Quitar la marca</button></div>`);
  $$('[data-p]', s.el).forEach(b => b.onclick = async () => {
    s.close();
    if (b.dataset.p === 'go') { await R.engine.goTo(p.cfi); R.engine.flashPlace?.(p); setChromeHidden(true); }
    if (b.dataset.p === 'new') startPlacing();
    if (b.dataset.p === 'del') { R.engine.undrawPlace(p); await db.del('annotations', p.id); R.annos = R.annos.filter(a => a !== p); R.engine.refresh?.(); updatePlaceBtn(); toast('Marca quitada'); }
  });
}

/* ---------- Panel: contenido, marcadores, notas ---------- */
async function panel(tab = 'toc') {
  const toc = await R.engine.toc();
  const curLabel = R.engine.position().label;
  const bms = R.annos.filter(a => a.type === 'bookmark').sort((a, b) => (a.frac || 0) - (b.frac || 0));
  const hls = R.annos.filter(a => a.type === 'highlight').sort((a, b) => R.engine.compare(a.cfi, b.cfi));
  const flat = []; const walk = (items, lvl) => items.forEach(it => { flat.push({ ...it, lvl }); if (it.sub?.length) walk(it.sub, Math.min(lvl + 1, 2)); }); walk(toc, 0);
  const body = {
    toc: flat.length ? `<div class="toc">${flat.map((t, i) => `<button class="toc-item lvl${t.lvl} ${t.label.trim() === curLabel ? 'current-ch' : ''}" data-toc="${i}"><span>${esc(t.label.trim())}</span></button>`).join('')}</div>` : '<p class="subtle">Este libro no tiene índice.</p>',
    bm: (getPlace() ? `<button class="anno" data-go="${esc(getPlace().cfi)}"><div class="bar" style="background:var(--accent)"></div><div><div class="q"><b>Dónde lo dejé</b>${getPlace().text ? ` · «${esc(getPlace().text)}»` : ''}</div><div class="d">${esc(getPlace().label || '')} · ${new Date(getPlace().createdAt).toLocaleDateString('es-ES')}</div></div></button>` : '') + (bms.length ? bms.map(b => `<button class="anno" data-go="${esc(b.cfi)}"><div class="bar" style="background:var(--red)"></div><div><div class="q">${esc(b.label || 'Marcador')}</div><div class="d">${Math.round((b.frac || 0) * 100)} % · ${new Date(b.createdAt).toLocaleDateString('es-ES')}</div></div></button>`).join('') : '<p class="subtle">Pulsa el icono de marcador para guardar una página.</p>'),
    notes: hls.length ? hls.map(a => `<button class="anno" data-go="${esc(a.cfi)}"><div class="bar" style="background:${HL_COLORS[a.color] || HL_COLORS.yellow}"></div><div><div class="q">${esc(a.text)}</div>${a.note ? `<div class="n">📝 ${esc(a.note)}</div>` : ''}<div class="d">${new Date(a.createdAt).toLocaleDateString('es-ES')}</div></div></button>`).join('') + `<div class="actions"><button class="btn-secondary" data-export>Exportar subrayados y notas</button></div>` : `<p class="subtle">Mantén el dedo sobre el texto para seleccionarlo, subrayarlo o añadir una nota.${R.book.type === 'pdf' ? ' En PDF escaneados (fotos de páginas) no hay texto que seleccionar.' : ''}</p>`,
  };
  const s = sheet(`<button class="close-x" data-close>×</button><h3>${esc(R.book.title)}</h3>
    <div class="panel-tabs"><button data-t="toc">Contenido</button><button data-t="bm">Marcadores</button><button data-t="notes">Notas</button></div><div class="pbody"></div>`);
  const show = t => {
    $$('[data-t]', s.el).forEach(b => b.classList.toggle('on', b.dataset.t === t));
    const pb = $('.pbody', s.el); pb.innerHTML = body[t];
    $$('[data-toc]', pb).forEach(b => b.onclick = () => { s.close(); R.engine.goTo(flat[+b.dataset.toc].href); setChromeHidden(true); });
    $$('[data-go]', pb).forEach(b => b.onclick = () => { s.close(); R.engine.goTo(b.dataset.go); setChromeHidden(true); });
    const ex = $('[data-export]', pb); if (ex) ex.onclick = () => exportNotes(hls);
    if (t === 'toc') $('.current-ch', pb)?.scrollIntoView({ block: 'center' });
  };
  $$('[data-t]', s.el).forEach(b => b.onclick = () => show(b.dataset.t));
  show(tab);
}

async function exportNotes(hls) {
  const b = R.book;
  let md = `# ${b.title}\n${b.author ? `*${b.author}*\n` : ''}\n`;
  for (const a of hls) md += `> ${a.text.replace(/\n+/g, ' ')}\n${a.note ? `\n${a.note}\n` : ''}\n---\n\n`;
  const file = new File([md], `Notas - ${b.title.replace(/[^\p{L}\p{N} _.-]/gu, '')}.txt`, { type: 'text/plain' });
  try {
    if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file], title: `Notas de ${b.title}` }); return; }
  } catch (e) { if (e.name === 'AbortError') return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; a.click();
}

/* ---------- Apariencia ---------- */
function appearance() {
  const isPdf = R.book.type === 'pdf';
  const seg = (k, opts) => `<span class="mini-seg">${opts.map(([n, v]) => `<button data-seg="${k}" data-v="${v}" class="${String(S[k]) === String(v) ? 'on' : ''}">${n}</button>`).join('')}</span>`;
  const slider = (k, min, max, step, l, r) => `<div class="row-opt slider-row"><span class="sl-l">${l}</span><input type="range" min="${min}" max="${max}" step="${step}" value="${S[k]}" data-sl="${k}"><span class="sl-r">${r}</span></div>`;
  const sw = (k, label) => `<div class="row-opt"><span>${label}</span><button class="switch ${S[k] ? 'on' : ''}" data-sw="${k}"></button></div>`;
  const s = sheet(`<button class="close-x" data-close>×</button><h3>Temas y ajustes</h3>
    <div class="row-opt"><span>☀︎</span><input type="range" min="0" max="0.6" step="0.02" value="${S.dim}" data-dim style="flex:1;margin:0 14px"><span style="font-size:20px">☼</span></div>
    ${isPdf ? '' : `<div class="stepper" style="margin:10px 0"><button data-size="-1" style="font-size:15px">A</button><button data-size="1" style="font-size:24px">A</button></div>`}
    <div class="row-opt"><span>Apariencia</span>${seg('appearance', [['Auto', 'auto'], ['Clara', 'light'], ['Oscura', 'dark']])}</div>
    <div class="row-opt"><span>Pasar página</span>${seg('turn', [['Deslizar', 'slide'], ['Fundido', 'fade'], ['Ninguna', 'none']])}</div>
    <div class="row-opt"><span>Voz (leer en voz alta)</span><button data-voice style="color:var(--accent)">Elegir ›</button></div>
    <div class="themes">${Object.entries(THEMES).map(([k, t]) => `<button data-theme="${k}" class="${S.theme === k ? 'on' : ''}" style="background:${t.bg};color:${t.fg}"><span class="aa" style="${t.bold ? 'font-weight:800' : ''}">Aa</span>${t.name}</button>`).join('')}</div>
    ${isPdf ? `<div class="group" style="padding:0 16px"><div class="row-opt"><span>Aplicar el tema al PDF<br><small class="subtle" style="font-size:13px">Las fotos se mantienen con sus colores</small></span><button class="switch ${S.pdfAdapt ? 'on' : ''}" data-sw="pdfAdapt"></button></div>${sw('guide', 'Guía de lectura')}</div>` : `
    <div class="sub" style="margin:14px 0 4px;font-weight:600;color:var(--text)">Personalizar</div>
    <div class="group" style="padding:0 16px">
      <div class="row-opt"><span>Tipo de letra</span><button data-fonts style="color:var(--accent)">${FONTS[S.font]?.name || 'Original'} ›</button></div>
      ${sw('bold', 'Texto en negrita')}
    </div>
    <div class="group" style="padding:0 16px">
      ${slider('lh', 1.1, 2.4, 0.05, 'Interlineado', '')}
      ${slider('letter', 0, 0.15, 0.01, 'Espacio entre letras', '')}
      ${slider('word', 0, 0.6, 0.05, 'Espacio entre palabras', '')}
      ${slider('margin', 2, 20, 1, 'Márgenes', '')}
      <div class="row-opt"><span>Columnas</span>${seg('columns', [['Auto', 'auto'], ['Una', '1'], ['Dos', '2']])}</div>
      ${sw('justify', 'Justificar texto')}
      ${sw('hyphens', 'Separar palabras con guion')}
      ${sw('scroll', 'Desplazamiento continuo')}
      ${sw('guide', 'Guía de lectura')}
    </div>
    <div class="actions"><button class="btn-secondary" data-reset>Restablecer ajustes</button></div>`}`);
  let t;
  const save = async (reflow = true) => { await db.setSetting('reader', S); applyChrome(); if (reflow) await R.engine.applySettings(); };
  const saveSoon = () => { clearTimeout(t); t = setTimeout(() => save(), 250); };
  $('[data-dim]', s.el).oninput = e => { S.dim = +e.target.value; $('.dim', R.root).style.opacity = S.dim; };
  $('[data-dim]', s.el).onchange = () => save(false);
  $$('[data-size]', s.el).forEach(b => b.onclick = () => { S.size = Math.max(70, Math.min(220, S.size + 10 * +b.dataset.size)); save(); });
  $$('[data-theme]', s.el).forEach(b => b.onclick = () => { S.theme = b.dataset.theme; $$('[data-theme]', s.el).forEach(x => x.classList.toggle('on', x === b)); save(); });
  $$('[data-seg]', s.el).forEach(b => b.onclick = async () => {
    const k = b.dataset.seg; S[k] = b.dataset.v; $$(`[data-seg="${k}"]`, s.el).forEach(x => x.classList.toggle('on', x === b));
    if (k === 'columns') { await db.setSetting('reader', S); await R.engine.rebuild(); }
    else if (k === 'turn') await db.setSetting('reader', S);
    else save();
  });
  $$('[data-sl]', s.el).forEach(i => i.oninput = () => { S[i.dataset.sl] = +i.value; if (i.dataset.sl === 'margin') applyChrome(); saveSoon(); });
  $$('[data-sw]', s.el).forEach(b => b.onclick = async () => {
    const k = b.dataset.sw; S[k] = !S[k]; b.classList.toggle('on', S[k]);
    if (k === 'scroll') { await db.setSetting('reader', S); s.close(); await R.engine.rebuild(); }
    else if (k === 'pdfAdapt') { await db.setSetting('reader', S); await R.engine.rebuild(); }
    else if (k === 'guide') { await db.setSetting('reader', S); updateGuide(); }
    else save();
  });
  const rs = $('[data-reset]', s.el);
  if (rs) rs.onclick = async () => { const keep = { dim: S.dim, v2: true }; S = { ...DEFAULTS, ...keep }; s.close(); await db.setSetting('reader', S); applyChrome(); await R.engine.rebuild(); toast('Ajustes restablecidos'); };
  $('[data-voice]', s.el).onclick = () => { s.close(); voiceSheet(); };
  const fb = $('[data-fonts]', s.el);
  if (fb) fb.onclick = () => {
    s.close();
    const f = sheet(`<button class="close-x" data-close>×</button><h3>Tipo de letra</h3><div class="group fonts">${Object.entries(FONTS).map(([k, f]) => `<button class="item" data-f="${k}" style="${f.css ? `font-family:${esc(f.css)}` : ''}"><span>${f.name}</span><span class="check">${S.font === k ? '✓' : ''}</span></button>`).join('')}</div>`);
    $$('[data-f]', f.el).forEach(b => b.onclick = async () => { S.font = b.dataset.f; f.close(); await save(); appearance(); });
  };
}

/* ---------- Guía de lectura (franja que resalta las líneas que estás leyendo) ---------- */
function updateGuide() {
  if (!R) return;
  let g = $('.line-guide', R.root);
  if (!S.guide) { g?.remove(); return; }
  if (g) return;
  g = h(`<div class="line-guide"><div class="lg-top"></div><div class="lg-band"><button class="lg-handle" aria-label="Mover guía">≡</button></div><div class="lg-bot"></div></div>`);
  R.root.appendChild(g);
  let y = Math.round(g.getBoundingClientRect().height * 0.35);
  const top = () => g.getBoundingClientRect().top, maxY = () => g.getBoundingClientRect().height - 92;
  const place = () => { g.style.setProperty('--y', y + 'px'); };
  place();
  const hd = $('.lg-handle', g);
  hd.addEventListener('touchmove', e => { e.preventDefault(); y = Math.max(0, Math.min(maxY(), e.touches[0].clientY - top() - 46)); place(); }, { passive: false });
  hd.addEventListener('pointerdown', e => {
    if (e.pointerType === 'touch') return;
    const mv = ev => { y = Math.max(0, Math.min(maxY(), ev.clientY - top() - 46)); place(); };
    const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); };
    addEventListener('pointermove', mv); addEventListener('pointerup', up);
  });
}

/* ---------- Búsqueda en el libro ---------- */
function searchSheet() {
  const s = sheet(`<button class="close-x" data-close>×</button><h3>Buscar en el libro</h3>
    <form class="searchbox" style="margin-top:12px">${icons.search}<input type="search" placeholder="Palabra o frase" value="${esc(R.lastSearch || '')}" enterkeyhint="search"></form>
    <div class="res" style="margin-top:10px"></div>`);
  const input = $('input', s.el), res = $('.res', s.el);
  setTimeout(() => input.focus(), 250);
  $('form', s.el).onsubmit = async e => {
    e.preventDefault(); input.blur();
    const q = input.value.trim(); if (q.length < 2) return;
    R.lastSearch = q;
    res.innerHTML = '<p class="subtle">Buscando…</p>';
    const results = await R.engine.search(q);
    const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    res.innerHTML = results.length
      ? `<p class="subtle">${results.length}${results.length >= 300 ? '+' : ''} resultado${results.length === 1 ? '' : 's'}</p>` + results.map((r, i) => `<button class="anno search-res" data-i="${i}"><div><div class="d" style="margin:0 0 3px">${esc(r.label || '')}</div><div class="q">${esc(r.excerpt).replace(re, m => `<b>${m}</b>`)}</div></div></button>`).join('')
      : '<p class="subtle">Sin resultados.</p>';
    $$('[data-i]', res).forEach(b => b.onclick = () => { s.close(); R.engine.goTo(results[+b.dataset.i].cfi, true); setChromeHidden(true); });
  };
}

/* ---------- Lectura en voz alta ---------- */
// iPadOS trae voces de broma (Bells, Bubbles, Organ, Grandma…) y voces «compactas» de baja calidad.
// Se descartan las de broma y se elige la mejor voz instalada; ella puede elegir otra en Aa → Voz.
const NOVELTY = /albert|bad news|bahh|bells|boing|bubbles|cellos|deranged|good news|hysterical|jester|organ|superstar|trinoids|whisper|wobble|zarvox|junior|kathy|ralph|fred|eddy|flo\b|grandma|grandpa|abuel|reed|rocko|sandy|shelley/i;
const GOOD = /m[oó]nica|jorge|marisol|paulina|juan|diego|isabela|francisca|angelica|carlos|lucia|luc[ií]a|elvira|alvaro|álvaro/i;
function voicesFor(lang = 'es') {
  return speechSynthesis.getVoices().filter(v => v.lang.replace('_', '-').toLowerCase().startsWith(lang) && !NOVELTY.test(v.name));
}
// En iPad la versión «Mejorada» suele llamarse igual («Mónica»): se distingue por su identificador
const vq = v => /premium|calidad superior/i.test(v.name + ' ' + v.voiceURI) ? 'premium' : /enhanced|mejorad/i.test(v.name + ' ' + v.voiceURI) ? 'mejorada' : /compact/i.test(v.voiceURI) ? 'básica' : '';
function voiceScore(v) {
  let s = 0;
  const q = vq(v);
  if (q === 'premium') s += 40;
  if (q === 'mejorada') s += 30;
  if (q === 'básica') s -= 5;
  if (GOOD.test(v.name)) s += 10;
  if (/es-es/i.test(v.lang.replace('_', '-'))) s += 5;
  if (v.localService) s += 1;
  return s;
}
function pickVoice(lang) {
  const list = voicesFor(lang);
  return list.find(v => v.voiceURI === S.voice) || list.sort((a, b) => voiceScore(b) - voiceScore(a))[0] || null;
}
function waitVoices() {
  return new Promise(res => {
    if (speechSynthesis.getVoices().length) return res();
    speechSynthesis.addEventListener('voiceschanged', () => res(), { once: true });
    setTimeout(res, 1500);
  });
}
// Frases cortas: la entonación y las pausas mejoran mucho frente a leer la página entera de golpe
function sentences(text) {
  return (text.replace(/\s+/g, ' ').trim().match(/[^.!?…;:]+[.!?…;:»”"']*\s*/g) || [text]).map(x => x.trim()).filter(x => /\p{L}/u.test(x))
    .reduce((acc, x) => { if (acc.length && acc[acc.length - 1].length < 60) acc[acc.length - 1] += ' ' + x; else acc.push(x); return acc; }, []);
}

async function startTts() {
  if (!('speechSynthesis' in window)) { toast('Este dispositivo no permite lectura en voz alta'); return; }
  await waitVoices();
  R.tts = true;
  $('[data-x="tts"]', R.root).innerHTML = icons.pause;
  $('[data-x="tts"]', R.root).classList.add('on');
  speakPage();
}
async function speakPage() {
  if (!R?.tts) return;
  const token = (R.ttsToken = (R.ttsToken || 0) + 1);
  const lang = (R.book.language || 'es').slice(0, 2).toLowerCase();
  const voice = pickVoice(lang);
  const parts = sentences(await R.engine.pageText());
  speechSynthesis.cancel();
  const speakOne = i => {
    if (!R?.tts || token !== R.ttsToken) return;
    if (i >= parts.length) { pageDone(); return; }
    const u = new SpeechSynthesisUtterance(parts[i]);
    if (voice) { u.voice = voice; u.lang = voice.lang; } else u.lang = lang === 'es' ? 'es-ES' : lang;
    u.rate = S.rate || 0.9; u.pitch = 1;
    u.onend = () => speakOne(i + 1);
    u.onerror = e => { if (e.error !== 'interrupted' && e.error !== 'canceled') speakOne(i + 1); };
    speechSynthesis.speak(u);
  };
  const pageDone = async () => {
    if (!R?.tts || token !== R.ttsToken) return;
    if (R.engine.atEnd()) { stopTts(); return; }
    R.ttsTurning = true; await R.engine.next(); R.ttsTurning = false;
    setTimeout(speakPage, 300);
  };
  speakOne(0);
}
function stopTts() {
  if (!R) return;
  R.tts = false; R.ttsToken = (R.ttsToken || 0) + 1;
  try { speechSynthesis.cancel(); } catch {}
  const b = $('[data-x="tts"]', R.root); if (b) { b.innerHTML = icons.speaker; b.classList.remove('on'); }
}
function onManualTurn() { if (R?.tts && !R.ttsTurning) setTimeout(speakPage, 200); }

async function voiceSheet() {
  await waitVoices();
  const lang = (R.book.language || 'es').slice(0, 2).toLowerCase();
  const list = voicesFor(lang).sort((a, b) => voiceScore(b) - voiceScore(a));
  const cur = pickVoice(lang);

  const s = sheet(`<button class="close-x" data-close>×</button><h3>Voz para leer en voz alta</h3>
    <div class="sub">Las voces marcadas como «Mejorada» o «Premium» suenan mucho más naturales. Si no aparecen, descárgalas en Ajustes del iPad → Accesibilidad → Contenido leído → Voces → Español.</div>
    <div class="row-opt slider-row"><span class="sl-l">Velocidad <small class="subtle" data-ratelbl>${Math.round((S.rate || 0.9) * 100)} %</small></span><span style="font-size:13px">🐢</span><input type="range" min="0.5" max="1.2" step="0.05" value="${S.rate || 0.9}" data-rate><span style="font-size:13px">🐇</span></div>
    <div class="group fonts" style="max-height:320px">${list.map(v => `<div class="item"><button data-v="${esc(v.voiceURI)}" style="flex:1;text-align:left">${esc(v.name)}${vq(v) ? ` <b style="color:var(--accent);font-size:12px">${vq(v) === 'básica' ? '' : vq(v).toUpperCase()}</b>` : ''} <small>${esc(v.lang)}${vq(v) === 'básica' ? ' · básica' : ''}</small></button><button data-try="${esc(v.voiceURI)}" style="color:var(--accent);margin:0 12px">Probar</button><span class="check">${cur && v.voiceURI === cur.voiceURI ? '✓' : ''}</span></div>`).join('') || '<div class="item"><small>No hay voces en español instaladas</small></div>'}</div>`);
  const find = uri => list.find(v => v.voiceURI === uri);
  $$('[data-try]', s.el).forEach(b => b.onclick = () => {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance('Aquel invierno el viento llegó antes que las cartas. ¿Te gusta cómo suena esta voz?');
    const v = find(b.dataset.try); u.voice = v; u.lang = v.lang; u.rate = S.rate || 0.9; speechSynthesis.speak(u);
  });
  $$('[data-v]', s.el).forEach(b => b.onclick = async () => {
    S.voice = b.dataset.v; await db.setSetting('reader', S);
    $$('.check', s.el).forEach(c => c.textContent = ''); b.parentElement.querySelector('.check').textContent = '✓';
    if (R.tts) speakPage();
  });
  const rt = $('[data-rate]', s.el);
  rt.oninput = () => { $('[data-ratelbl]', s.el).textContent = Math.round(rt.value * 100) + ' %'; };
  rt.onchange = async () => { S.rate = +rt.value; await db.setSetting('reader', S); };
}

/* ---------- Menú de selección y subrayados ---------- */
let selMenu = null;
function hideSelMenu() { selMenu?.remove(); selMenu = null; }
function showMenuAt(rect, html, bind) {
  hideSelMenu();
  selMenu = h(`<div class="sel-menu">${html}</div>`);
  document.body.appendChild(selMenu);
  const mw = selMenu.offsetWidth, mh = selMenu.offsetHeight;
  let top = rect.bottom + 14;
  if (top + mh > window.innerHeight - 40) top = rect.top - mh - 60;
  if (top < 10) top = 10;
  let left = Math.max(10, Math.min(window.innerWidth - mw - 10, rect.left + rect.width / 2 - mw / 2));
  selMenu.style.top = top + 'px'; selMenu.style.left = left + 'px';
  bind(selMenu);
}
const dots = (cur, ul) => Object.entries(HL_COLORS).map(([k, c]) => `<button class="dot ${cur === k && !ul ? 'on' : ''}" data-c="${k}" style="background:${c}"></button>`).join('');

export function selectionMenu(cfi, text, rect, clear, extra = {}) {
  showMenuAt(rect, `${dots()}<button class="u" data-ul>U</button><span class="sep"></span><button class="txt" data-note>Nota</button><button class="txt" data-here>Lo dejo aquí</button><button class="txt" data-copy>Copiar</button><button class="txt" data-share>Compartir</button>`, m => {
    $('[data-copy]', m).onclick = async () => { try { await navigator.clipboard.writeText(text); toast('Copiado'); } catch { toast('No se ha podido copiar'); } clear(); hideSelMenu(); };
    $('[data-share]', m).onclick = async () => { hideSelMenu(); try { await navigator.share({ text: `«${text}»\n— ${R.book.title}${R.book.author ? ', ' + R.book.author : ''}` }); } catch {} clear(); };
    $$('[data-c]', m).forEach(b => b.onclick = () => { addHighlight(cfi, text, b.dataset.c, false, extra); clear(); hideSelMenu(); });
    $('[data-ul]', m).onclick = () => { addHighlight(cfi, text, 'yellow', true, extra); clear(); hideSelMenu(); };
    $('[data-here]', m).onclick = () => {
      // la marca es siempre una sola palabra: la primera de lo seleccionado
      const info = R.engine.placeFromSelection?.(cfi, extra) || { cfi, text: text.split(/\s+/)[0], rects: (extra.rects || []).slice(0, 1) };
      setPlace(info); clear(); hideSelMenu();
    };
    $('[data-note]', m).onclick = async () => {
      hideSelMenu();
      const a = await addHighlight(cfi, text, 'yellow', false, extra); clear();
      const n = await promptSheet('Nota', '', { multiline: true, placeholder: 'Escribe tu nota' });
      if (n !== null) { a.note = n.trim(); await db.put('annotations', a); }
    };
  });
}

export function annoMenu(a, rect) {
  showMenuAt(rect, `${dots(a.color, a.underline)}<button class="u" data-ul style="${a.underline ? 'color:var(--accent)' : ''}">U</button><span class="sep"></span><button class="txt" data-note>${a.note ? 'Ver nota' : 'Nota'}</button><button class="txt danger" data-del>Borrar</button>`, m => {
    $$('[data-c]', m).forEach(b => b.onclick = async () => { R.engine.undraw(a); a.color = b.dataset.c; a.underline = false; await db.put('annotations', a); R.engine.draw(a); hideSelMenu(); });
    $('[data-ul]', m).onclick = async () => { R.engine.undraw(a); a.underline = !a.underline; await db.put('annotations', a); R.engine.draw(a); hideSelMenu(); };
    $('[data-note]', m).onclick = async () => { hideSelMenu(); const n = await promptSheet('Nota', a.note || '', { multiline: true }); if (n !== null) { a.note = n.trim(); await db.put('annotations', a); } };
    $('[data-del]', m).onclick = async () => { R.engine.undraw(a); await db.del('annotations', a.id); R.annos = R.annos.filter(x => x.id !== a.id); R.engine.refresh?.(); hideSelMenu(); };
  });
}

async function addHighlight(cfi, text, color, underline, extra = {}) {
  const a = { id: uid(), bookId: R.book.id, type: 'highlight', cfi, text, color, underline, note: '', createdAt: Date.now(), ...extra };
  await db.put('annotations', a); R.annos.push(a); R.engine.draw(a);
  return a;
}

/* Texto de un rango separando párrafos y títulos (para que la voz haga pausa entre ellos) */
function rangeText(range) {
  const doc = range.startContainer.ownerDocument;
  const root = range.commonAncestorContainer.nodeType === 3 ? range.commonAncestorContainer.parentNode : range.commonAncestorContainer;
  const tw = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let out = '', lastBlock = null;
  while (tw.nextNode()) {
    const n = tw.currentNode;
    if (!range.intersectsNode(n)) continue;
    let t = n.textContent;
    if (n === range.endContainer) t = t.slice(0, range.endOffset);
    if (n === range.startContainer) t = t.slice(range.startOffset);
    const block = n.parentElement?.closest('p,li,h1,h2,h3,h4,h5,h6,blockquote,div');
    if (block !== lastBlock && out) out += /^H\d$/.test(lastBlock?.tagName || '') ? '. ' : ' ';
    out += t; lastBlock = block;
  }
  return out;
}

/* Palabra bajo el dedo */
function wordRangeAt(doc, x, y) {
  // el dedo no es preciso: si cae entre líneas, se prueba un poco más arriba y más abajo
  for (const dy of [0, -8, 8, -16, 16, -24, 24]) { const w = wordRangeAtExact(doc, x, y + dy); if (w) return w; }
  return null;
}
/* Primera palabra de una selección, calculada sobre el propio texto (sin coordenadas: exacto también en iPad) */
function wordFromRange(range) {
  const doc = range.startContainer.ownerDocument || range.startContainer;
  const isW = c => c && /[\p{L}\p{N}'’-]/u.test(c);
  let node = range.startContainer, off = range.startOffset;
  if (node.nodeType !== 3) {
    const root = range.commonAncestorContainer.nodeType === 3 ? range.commonAncestorContainer.parentNode : range.commonAncestorContainer;
    const tw = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    node = null; while (tw.nextNode()) { if (range.intersectsNode(tw.currentNode) && /\S/.test(tw.currentNode.textContent)) { node = tw.currentNode; break; } }
    if (!node) return null; off = node === range.startContainer ? range.startOffset : 0;
  }
  const txt = node.textContent;
  while (off < txt.length && !isW(txt[off])) off++;          // saltar espacios o signos iniciales
  if (off >= txt.length) return null;
  let i = off, j = off;
  while (i > 0 && isW(txt[i - 1])) i--;
  while (j < txt.length && isW(txt[j])) j++;
  const w = doc.createRange(); w.setStart(node, i); w.setEnd(node, j);
  return w;
}

function wordRangeAtExact(doc, x, y) {
  let r = null;
  if (doc.caretRangeFromPoint) r = doc.caretRangeFromPoint(x, y);
  else if (doc.caretPositionFromPoint) { const p = doc.caretPositionFromPoint(x, y); if (p) { r = doc.createRange(); r.setStart(p.offsetNode, p.offset); } }
  if (!r || r.startContainer.nodeType !== 3) return null;
  const node = r.startContainer, txt = node.textContent;
  const isW = c => c && /[\p{L}\p{N}'’-]/u.test(c);
  let i = r.startOffset, j = i;
  if (!isW(txt[i]) && isW(txt[i - 1])) i--, j--;
  while (i > 0 && isW(txt[i - 1])) i--;
  while (j < txt.length && isW(txt[j])) j++;
  if (i === j) return null;
  const w = doc.createRange(); w.setStart(node, i); w.setEnd(node, j);
  return w;
}

/* =====================================================================
   Motor EPUB (epub.js)
   ===================================================================== */
async function epubEngine(blob) {
  const buf = await blob.arrayBuffer();
  const book = ePub(buf);
  await book.ready;
  const navToc = (await book.loaded.navigation).toc || [];
  let rendition, location = null, locationsReady = false;
  const CFI = ePub.CFI;
  const cfiCmp = new CFI();

  // Posiciones (para porcentaje y barra de progreso), con caché
  const cached = await db.get('locations', R.book.id);
  if (cached?.json) { try { book.locations.load(cached.json); locationsReady = true; } catch {} }

  function css() {
    const t = themeColors();
    const f = FONTS[S.font]?.css;
    return `
      html { color-scheme: ${t.dark ? 'dark' : 'light'}; ${S.scroll ? '' : 'touch-action: pan-y pinch-zoom;'} }
      html, body { background: transparent !important; }
      ${FONT_FACES}
      body { color: ${t.fg} !important; ${t.bold || S.bold ? 'font-weight: 600 !important;' : ''} -webkit-text-size-adjust: none; }
      ${t.dark || S.theme !== 'original' ? `body *:not(a) { color: inherit !important; background-color: transparent !important; } a { color: ${t.dark ? '#7ab8ff' : 'inherit'} !important; }` : ''}
      ${t.bold || S.bold ? 'p, span, div, li, em, i, a { font-weight: 600 !important; }' : ''}
      body p, body li, body div, body span { ${S.letter ? `letter-spacing: ${S.letter}em !important;` : ''} ${S.word ? `word-spacing: ${S.word}em !important;` : ''} }
      ${f ? `body, body p, body div, body span, body li, body em, body i, body h1, body h2, body h3, body h4 { font-family: ${f} !important; }` : ''}
      body p, body li, body div { line-height: ${S.lh} !important; }
      body p { text-align: ${S.justify ? 'justify' : 'left'} !important; -webkit-hyphens: ${S.hyphens ? 'auto' : 'manual'}; hyphens: ${S.hyphens ? 'auto' : 'manual'}; }
      img, svg { max-width: 100% !important; ${t.dark ? 'filter: brightness(.85);' : ''} }
      ::selection { background: rgba(255, 196, 0, .4); }
    `;
  }
  function styleContents(contents) {
    const doc = contents.document;
    let st = doc.getElementById('pb-style');
    if (!st) { st = doc.createElement('style'); st.id = 'pb-style'; doc.head.appendChild(st); }
    st.textContent = css();
  }

  function frameX(e) {
    const fe = e.view?.frameElement || e.target?.ownerDocument?.defaultView?.frameElement;
    const r = fe ? fe.getBoundingClientRect() : { left: 0, top: 0 };
    const pt = e.changedTouches ? e.changedTouches[0] : e;
    return { x: pt.clientX + r.left, y: pt.clientY + r.top };
  }

  function build(target) {
    if (rendition) rendition.destroy();
    $('#viewer', R.root).innerHTML = '';
    rendition = book.renderTo($('#viewer', R.root), {
      width: '100%', height: '100%',
      flow: S.scroll ? 'scrolled' : 'paginated',
      manager: S.scroll ? 'continuous' : 'default',
      spread: S.columns === '1' ? 'none' : S.columns === '2' ? 'always' : 'auto', minSpreadWidth: S.columns === '2' ? 0 : 900, allowScriptedContent: true, // necesario en iPad: sin esto Safari no avisa de toques, deslizamientos ni selección
    });
    rendition.hooks.content.register(styleContents);
    rendition.themes.fontSize(S.size + '%');

    rendition.on('relocated', loc => {
      if (!R) return;
      location = loc;
      clearTimeout(R.marksT); R.marksT = setTimeout(redrawMarks, 350);
      const frac = locationsReady ? book.locations.percentageFromCfi(loc.start.cfi) : null;
      R.book.position = loc.start.cfi;
      if (frac != null) R.book.progress = Math.max(0, Math.min(1, frac));
      persistSoon();
      const label = chapterLabel(loc.start.href);
      const d = loc.start.displayed;
      const left = d && d.total > 1 && !S.scroll ? (d.total - d.page > 0 ? `Quedan ${d.total - d.page} pág. en el capítulo` : 'Última página del capítulo') : '';
      const right = frac != null ? `${Math.round(frac * 100)} %` : '';
      updateFooter(label, [left, right].filter(Boolean).join(' · '), frac);
      onManualTurn();
    });
    rendition.on('click', e => {
      if (R?.placing) {
        const doc = e.view.document;
        const w = wordRangeAt(doc, e.clientX, e.clientY);
        const contents = rendition.getContents().find(c => c.document === doc);
        if (!w || !contents) { toast('Toca justo encima de una palabra'); return; }
        setPlace({ cfi: contents.cfiFromRange(w), text: w.toString() });
        return;
      }
      if (e.target?.closest?.('a')) return;
      if (Date.now() - (R?.swiped || 0) < 500) return;
      const sel = e.view?.getSelection?.();
      if (sel && !sel.isCollapsed) return;
      if (selMenu) { hideSelMenu(); return; }
      handleTapX(frameX(e).x);
    });
    let ts = null;
    rendition.on('touchstart', e => { const t = e.changedTouches[0]; ts = { x: t.screenX, y: t.screenY, t: Date.now() }; });
    rendition.on('touchend', e => {
      if (!ts || S.scroll) return;
      const t = e.changedTouches[0]; const dx = t.screenX - ts.x, dy = t.screenY - ts.y;
      const sel = e.view?.getSelection?.();
      if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.5 && Date.now() - ts.t < 900 && (!sel || sel.isCollapsed)) { R.swiped = Date.now(); dx < 0 ? next() : prev(); }
      ts = null;
    });
    rendition.on('selected', (cfiRange, contents) => {
      touch();
      const range = contents.range(cfiRange);
      const text = range.toString().trim();
      if (!text) return;
      if (R.placing) {
        const w = wordFromRange(range);
        try { contents.window.getSelection().removeAllRanges(); } catch {}
        if (w) setPlace({ cfi: contents.cfiFromRange(w), text: w.toString() });
        return;
      }
      const rr = range.getBoundingClientRect();
      const fr = contents.window.frameElement.getBoundingClientRect();
      const rect = { left: rr.left + fr.left, top: rr.top + fr.top, bottom: rr.bottom + fr.top, width: rr.width };
      selectionMenu(cfiRange, text, rect, () => { try { contents.window.getSelection().removeAllRanges(); } catch {} });
    });
    rendition.on('keydown', onKey);
    for (const a of R.annos) if (a.type === 'highlight') draw(a);
    const pl = R.annos.find(a => a.type === 'place'); if (pl) drawPlace(pl);
    return rendition.display(target || undefined).then(async () => {
      if (target) { await new Promise(r => setTimeout(r, 200)); await rendition.display(target); }
    });
  }

  function chapterLabel(href) {
    let best = '';
    const base = s => decodeURIComponent((s || '').split('#')[0]).replace(/^\.?\//, '');
    const hb = base(href);
    const walk = items => items.forEach(it => { const ib = base(it.href); if (ib && (hb.endsWith(ib) || ib.endsWith(hb))) { if (!best) best = it.label.trim(); } if (it.subitems) walk(it.subitems); });
    walk(navToc);
    return best;
  }

  function draw(a) {
    const cb = e => {
      touch();
      const pt = e?.changedTouches ? e.changedTouches[0] : e;
      const x = pt?.clientX ?? window.innerWidth / 2, y = pt?.clientY ?? window.innerHeight / 2;
      annoMenu(a, { left: x, top: y - 10, bottom: y + 10, width: 0 });
    };
    const color = HL_COLORS[a.color] || HL_COLORS.yellow;
    try {
      if (a.underline) rendition.annotations.underline(a.cfi, { id: a.id }, cb, 'pb-ul', { stroke: color, 'stroke-width': 2, 'stroke-opacity': 1 });
      else rendition.annotations.highlight(a.cfi, { id: a.id }, cb, 'pb-hl', { fill: color, 'fill-opacity': themeColors().dark ? 0.35 : 0.4, 'mix-blend-mode': 'multiply' });
    } catch (e) { console.warn('No se pudo dibujar', e); }
  }
  function undraw(a) { try { rendition.annotations.remove(a.cfi, a.underline ? 'underline' : 'highlight'); } catch {} }
  function drawPlace(a) {
    try { rendition.annotations.highlight(a.cfi, { place: 1 }, () => placeMenu(), 'pb-place', { fill: '#ff9500', 'fill-opacity': 0.55, 'mix-blend-mode': 'multiply' }); } catch (e) { console.warn(e); }
  }
  function undrawPlace(a) { try { rendition.annotations.remove(a.cfi, 'highlight'); } catch {} }
  // Recolocar subrayados y marca cuando el texto termina de maquetarse (tipos de letra, estilos)
  function redrawMarks() { try { for (const v of rendition.manager?.views?._views || []) v.pane?.render?.(); } catch {} }
  function placeFromSelection(cfi) {
    try {
      const range = rendition.getRange(cfi); const doc = range.startContainer.ownerDocument;
      const w = wordFromRange(range);
      const contents = rendition.getContents().find(c => c.document === doc);
      if (w && contents) return { cfi: contents.cfiFromRange(w), text: w.toString() };
    } catch (e) { console.warn(e); }
    return null;
  }

  async function genLocations() {
    if (locationsReady || !R) return;
    $('.r-scrub .lbl', R.root).textContent = 'Calculando páginas…';
    try {
      await book.locations.generate(1200);
      if (!R) return;
      locationsReady = true;
      await db.put('locations', { id: R.book.id, json: book.locations.save() });
      if (location) rendition.emit('relocated', rendition.location || location);
      if (rendition.location) {
        const frac = book.locations.percentageFromCfi(rendition.location.start.cfi);
        R.book.progress = frac; persistSoon();
        updateFooter(chapterLabel(rendition.location.start.href), `${Math.round(frac * 100)} %`, frac);
      }
    } catch (e) { console.warn(e); }
  }

  await build(R.book.position);
  setTimeout(genLocations, 400);

  return {
    supportsHighlights: true,
    next: async () => { if (rendition.location?.atEnd) return atEndPrompt(); await rendition.next(); },
    prev: () => rendition.prev(),
    atEnd: () => !!rendition.location?.atEnd,
    goTo: async (target, mark) => {
      let t = target;
      if (typeof t === 'string' && t.startsWith('epubcfi') && t.includes(',')) { try { const c = new CFI(t); c.collapse(true); t = c.toString(); } catch {} }
      await rendition.display(t);
      await new Promise(r => setTimeout(r, 200));
      await rendition.display(t); // segunda vez: tras aplicar estilos el texto puede haberse movido
      if (mark && target.startsWith('epubcfi')) {
        if (R.searchMark) try { rendition.annotations.remove(R.searchMark, 'highlight'); } catch {}
        R.searchMark = target;
        rendition.annotations.highlight(target, {}, null, 'pb-search', { fill: '#ffcc00', 'fill-opacity': 0.5 });
        setTimeout(() => { try { rendition.annotations.remove(target, 'highlight'); } catch {} }, 4000);
      }
    },
    goToFraction: f => { if (locationsReady) rendition.display(book.locations.cfiFromPercentage(f)); },
    scrubPreview: f => { if (locationsReady) $('.r-scrub .lbl', R.root).textContent = `${Math.round(f * 100)} %`; },
    position: () => {
      const loc = rendition.location || location;
      return { cfi: loc?.start.cfi, label: chapterLabel(loc?.start.href) || R.book.title, frac: locationsReady && loc ? book.locations.percentageFromCfi(loc.start.cfi) : R.book.progress };
    },
    isOnPage: cfi => {
      const loc = rendition.location; if (!loc || !cfi) return false;
      try { return cfiCmp.compare(cfi, loc.start.cfi) >= 0 && cfiCmp.compare(cfi, loc.end.cfi) <= 0; } catch { return false; }
    },
    compare: (a, b) => { try { return cfiCmp.compare(a, b); } catch { return 0; } },
    toc: async () => { const map = items => items.map(i => ({ label: i.label, href: i.href, sub: map(i.subitems || []) })); return map(navToc); },
    search: async q => {
      const out = [];
      for (const item of book.spine.spineItems) {
        if (out.length >= 300) break;
        try {
          await item.load(book.load.bind(book));
          const found = item.find(q);
          const label = chapterLabel(item.href);
          for (const r of found) out.push({ cfi: r.cfi, excerpt: r.excerpt, label });
          item.unload();
        } catch {}
      }
      return out;
    },
    pageText: async () => {
      const loc = rendition.location; if (!loc) return '';
      try {
        const s = rendition.getRange(loc.start.cfi), e = rendition.getRange(loc.end.cfi);
        if (s && e && s.startContainer.ownerDocument === e.startContainer.ownerDocument) {
          const r = s.startContainer.ownerDocument.createRange();
          r.setStart(s.startContainer, s.startOffset); r.setEnd(e.endContainer, e.endOffset);
          return rangeText(r);
        }
        if (s) { const r = s.startContainer.ownerDocument.createRange(); r.setStart(s.startContainer, s.startOffset); r.setEndAfter(s.startContainer.ownerDocument.body.lastChild); return rangeText(r).slice(0, 4000); }
      } catch (e) { console.warn(e); }
      return '';
    },
    draw, undraw, drawPlace, undrawPlace, placeFromSelection,
    applySettings: async () => {
      rendition.themes.fontSize(S.size + '%');
      rendition.getContents().forEach(styleContents);
      for (const a of R.annos) if (a.type === 'highlight') { undraw(a); draw(a); }
      const cfi = rendition.location?.start.cfi;
      await new Promise(r => setTimeout(r, 60));
      rendition.resize();
      if (cfi) await rendition.display(cfi);
    },
    rebuild: async () => { const cfi = rendition.location?.start.cfi || R.book.position; await build(cfi); },
    destroy: () => { try { rendition.destroy(); } catch {} try { book.destroy(); } catch {} },
  };
}

/* =====================================================================
   Motor PDF (pdf.js) con capa de texto seleccionable
   ===================================================================== */
async function pdfEngine(blob) {
  const lib = await pdfjs();
  const doc = await lib.getDocument({ data: await blob.arrayBuffer() }).promise;
  const n = doc.numPages;
  let page = Math.min(Math.max(parseInt(String(R.book.position || '').replace('page:', '')) || 1, 1), n);
  const viewer = $('#viewer', R.root);
  viewer.innerHTML = '<div class="pdf-stage"><div class="pdf-page"><canvas></canvas><div class="pdf-hl"></div><div class="textLayer"></div></div></div>';
  const pageDiv = $('.pdf-page', viewer), canvas = $('canvas', viewer), hl = $('.pdf-hl', viewer), tl = $('.textLayer', viewer);
  let renderTask = null, textLayer = null, outline = null, hasText = false, size = { w: 1, h: 1 };

  async function render() {
    const p = await doc.getPage(page);
    const box = viewer.getBoundingClientRect();
    const vp0 = p.getViewport({ scale: 1 });
    const scale = Math.min(box.width / vp0.width, box.height / vp0.height);
    const vp = p.getViewport({ scale });
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    size = { w: vp.width, h: vp.height };
    pageDiv.style.width = vp.width + 'px'; pageDiv.style.height = vp.height + 'px';
    canvas.width = Math.floor(vp.width * dpr); canvas.height = Math.floor(vp.height * dpr);
    canvas.style.width = vp.width + 'px'; canvas.style.height = vp.height + 'px';
    if (renderTask) try { renderTask.cancel(); } catch {}
    renderTask = p.render({ canvasContext: canvas.getContext('2d'), viewport: p.getViewport({ scale: scale * dpr }) });
    try { await renderTask.promise; } catch {}
    try { await recolor(p, p.getViewport({ scale: scale * dpr })); } catch (e) { console.warn(e); }
    // Capa de texto (permite seleccionar y marcar palabras)
    try { textLayer?.cancel(); } catch {}
    tl.innerHTML = ''; tl.style.setProperty('--scale-factor', scale);
    try {
      const tc = await p.getTextContent();
      hasText = tc.items.some(i => i.str && i.str.trim());
      textLayer = new lib.TextLayer({ textContentSource: tc, container: tl, viewport: vp });
      await textLayer.render();
    } catch (e) { console.warn(e); hasText = false; }
    drawPage();
    R.book.position = 'page:' + page;
    R.book.progress = n > 1 ? (page - 1) / (n - 1) : 1;
    R.book.pages = n;
    persistSoon();
    updateFooter('', `Página ${page} de ${n}`, R.book.progress);
    onManualTurn();
  }

  // Adaptar el PDF al tema (fondo oscuro, sepia…) sin tocar las fotos:
  // el texto y el fondo toman los colores del tema; las imágenes se dejan como están.
  async function imageRects(p, vpd) {
    const O = lib.OPS, ops = await p.getOperatorList();
    const mul = (a, b) => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
    let m = [1, 0, 0, 1, 0, 0]; const stack = [], rects = [];
    const imgOps = new Set([O.paintImageXObject, O.paintInlineImageXObject, O.paintJpegXObject].filter(x => x != null));
    for (let i = 0; i < ops.fnArray.length; i++) {
      const fn = ops.fnArray[i], args = ops.argsArray[i];
      if (fn === O.save) stack.push(m);
      else if (fn === O.restore) m = stack.pop() || m;
      else if (fn === O.transform) m = mul(m, args);
      else if (fn === O.paintFormXObjectBegin) { stack.push(m); if (Array.isArray(args?.[0]) && args[0].length === 6) m = mul(m, args[0]); }
      else if (fn === O.paintFormXObjectEnd) m = stack.pop() || m;
      else if (imgOps.has(fn)) {
        const t = mul(vpd.transform, m);
        const pts = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => [t[0] * x + t[2] * y + t[4], t[1] * x + t[3] * y + t[5]]);
        const xs = pts.map(q => q[0]), ys = pts.map(q => q[1]);
        const x0 = Math.max(0, Math.floor(Math.min(...xs))), y0 = Math.max(0, Math.floor(Math.min(...ys)));
        const x1 = Math.min(canvas.width, Math.ceil(Math.max(...xs))), y1 = Math.min(canvas.height, Math.ceil(Math.max(...ys)));
        if (x1 - x0 > 8 && y1 - y0 > 8) rects.push([x0, y0, x1 - x0, y1 - y0]);
      }
    }
    return rects;
  }
  async function recolor(p, vpd) {
    const t = themeColors();
    if (!S.pdfAdapt || (S.theme === 'original' && !t.dark)) return;
    const hex = c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16));
    const [bg, fg] = [hex(t.bg), hex(t.fg)];
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const keep = (await imageRects(p, vpd)).map(([x, y, w, h]) => [x, y, ctx.getImageData(x, y, w, h)]);
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height), d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], g = d[i + 1], b = d[i + 2];
      const mx = r > g ? (r > b ? r : b) : (g > b ? g : b), mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
      if (mx - mn < 40) {               // gris/blanco/negro → colores del tema
        const k = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        d[i] = bg[0] * k + fg[0] * (1 - k); d[i + 1] = bg[1] * k + fg[1] * (1 - k); d[i + 2] = bg[2] * k + fg[2] * (1 - k);
      } else if (t.dark) {              // texto de color: se aclara manteniendo el tono
        const sh = 255 - mx - mn; d[i] = r + sh; d[i + 1] = g + sh; d[i + 2] = b + sh;
      }
    }
    ctx.putImageData(img, 0, 0);
    for (const [x, y, data] of keep) ctx.putImageData(data, x, y);
  }

  // Dibujo de subrayados y de la marca «dónde lo dejé» de la página actual
  function drawPage() {
    hl.innerHTML = '';
    for (const a of R.annos) {
      if (a.cfi !== 'page:' + page) continue;
      if (a.type === 'highlight' && a.rects) for (const r of a.rects) {
        const d = document.createElement('div');
        d.className = a.underline ? 'pdf-ul' : 'pdf-mark';
        d.style.cssText = `left:${r.x * 100}%;top:${r.y * 100}%;width:${r.w * 100}%;height:${r.h * 100}%;--c:${HL_COLORS[a.color] || HL_COLORS.yellow}`;
        hl.appendChild(d);
      }
      if (a.type === 'place') {
        if (a.rects) for (const r of a.rects) {
          const d = document.createElement('div'); d.className = 'pdf-place';
          d.style.cssText = `left:${r.x * 100}%;top:${r.y * 100}%;width:${r.w * 100}%;height:${r.h * 100}%`;
          hl.appendChild(d);
        } else if (a.point) {
          const d = document.createElement('div'); d.className = 'pdf-pin';
          d.style.cssText = `left:${a.point.x * 100}%;top:${a.point.y * 100}%`;
          hl.appendChild(d);
        }
      }
    }
  }
  function rectsOf(range) {
    const pr = pageDiv.getBoundingClientRect();
    return [...range.getClientRects()].filter(r => r.width > 1 && r.height > 1 && r.left >= pr.left - 2 && r.right <= pr.right + 2 && r.top >= pr.top - 2 && r.bottom <= pr.bottom + 2)
      .map(r => ({ x: (r.left - pr.left) / pr.width, y: (r.top - pr.top) / pr.height, w: r.width / pr.width, h: r.height / pr.height }));
  }
  // Para la marca de palabra: un único rectángulo, el de la línea donde está la palabra
  function wordRect(range) {
    const rs = rectsOf(range); if (!rs.length) return null;
    const f = rs[0], same = rs.filter(r => Math.abs((r.y + r.h / 2) - (f.y + f.h / 2)) < f.h * 0.6);
    const x0 = Math.min(...same.map(r => r.x)), x1 = Math.max(...same.map(r => r.x + r.w));
    const y0 = Math.min(...same.map(r => r.y)), y1 = Math.max(...same.map(r => r.y + r.h));
    return [{ x: x0, y: y0, w: x1 - x0, h: y1 - y0 }];
  }
  function placeFromSelection(cfi, extra) {
    const sel = document.getSelection();
    if (sel && sel.rangeCount && !sel.isCollapsed && tl.contains(sel.getRangeAt(0).commonAncestorContainer)) {
      const w = wordFromRange(sel.getRangeAt(0)); const wr = w && wordRect(w);
      if (wr) return { cfi: 'page:' + page, text: w.toString(), rects: wr };
    }
    const r = (extra?.rects || [])[0]; if (!r) return null;
    const pr = pageDiv.getBoundingClientRect();
    const w = wordRangeAtExact(document, pr.left + (r.x * pr.width) + Math.min(4, r.w * pr.width / 2), pr.top + (r.y + r.h / 2) * pr.height);
    if (w && tl.contains(w.startContainer)) { const rr = wordRect(w); if (rr) return { cfi: 'page:' + page, text: w.toString(), rects: rr }; }
    return { cfi: 'page:' + page, text: '', rects: [r] };
  }
  function hitAnno(x, y) {
    const pr = pageDiv.getBoundingClientRect();
    const px = (x - pr.left) / pr.width, py = (y - pr.top) / pr.height;
    return R.annos.find(a => a.type === 'highlight' && a.cfi === 'page:' + page && (a.rects || []).some(r => px >= r.x && px <= r.x + r.w && py >= r.y - 0.005 && py <= r.y + r.h + 0.005));
  }

  // Selección de texto → menú de subrayado
  let selT;
  const onSel = () => {
    clearTimeout(selT);
    selT = setTimeout(() => {
      if (!R) return;
      const sel = document.getSelection();
      if (!sel || sel.isCollapsed || !sel.rangeCount) return;
      const range = sel.getRangeAt(0);
      if (!tl.contains(range.commonAncestorContainer)) return;
      const text = sel.toString().replace(/\s+/g, ' ').trim();
      if (!text) return;
      touch();
      if (R.placing) {
        const w = wordFromRange(range); const wr = w && wordRect(w);
        sel.removeAllRanges();
        if (wr) setPlace({ cfi: 'page:' + page, text: w.toString(), rects: wr }).then(drawPage);
        return;
      }
      const rects = rectsOf(range);
      const rr = range.getBoundingClientRect();
      selectionMenu('page:' + page, text, { left: rr.left, top: rr.top, bottom: rr.bottom, width: rr.width }, () => { sel.removeAllRanges(); drawPage(); }, { rects });
    }, 350);
  };
  document.addEventListener('selectionchange', onSel);

  // Toque: marcar sitio, abrir subrayado o pasar página
  function onTap(x, y) {
    touch();
    if (R.placing) {
      const pr = pageDiv.getBoundingClientRect();
      if (x < pr.left || x > pr.right || y < pr.top || y > pr.bottom) { toast('Toca sobre la página'); return true; }
      const w = hasText ? wordRangeAt(document, x, y) : null;
      const wr = w && tl.contains(w.startContainer) ? wordRect(w) : null;
      if (wr) setPlace({ cfi: 'page:' + page, text: w.toString(), rects: wr }).then(drawPage);
      else setPlace({ cfi: 'page:' + page, point: { x: (x - pr.left) / pr.width, y: (y - pr.top) / pr.height } }).then(drawPage);
      return true;
    }
    const sel = document.getSelection();
    if (sel && !sel.isCollapsed) return true;
    const a = hitAnno(x, y);
    if (a) { annoMenu(a, { left: x, top: y - 10, bottom: y + 10, width: 0 }); return true; }
    return false;
  }

  // Gestos táctiles: deslizar pasa página; toque corto se gestiona aquí; pulsación larga = seleccionar (iOS)
  const stage = $('.pdf-stage', viewer);
  let ts = null;
  stage.addEventListener('touchstart', e => { const t = e.changedTouches[0]; ts = { x: t.clientX, y: t.clientY, t: Date.now() }; }, { passive: true });
  stage.addEventListener('touchcancel', () => { ts = null; });
  stage.addEventListener('touchend', e => {
    if (!ts) return; const t = e.changedTouches[0]; const dx = t.clientX - ts.x, dy = t.clientY - ts.y, dt = Date.now() - ts.t; ts = null;
    const sel = document.getSelection(); if (sel && !sel.isCollapsed) return;
    if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.5 && dt < 900) { e.preventDefault(); R.lastTouchTap = Date.now(); dx < 0 ? next() : prev(); return; }
    if (Math.abs(dx) < 10 && Math.abs(dy) < 10 && dt < 350) {
      e.preventDefault(); R.lastTouchTap = Date.now();
      if (selMenu) { hideSelMenu(); return; }
      if (!onTap(t.clientX, t.clientY)) handleTapX(t.clientX);
    }
  });
  const onResize = () => render();
  window.addEventListener('resize', onResize);

  async function resolveDest(dest) {
    try {
      const d = typeof dest === 'string' ? await doc.getDestination(dest) : dest;
      if (!d) return null;
      return (await doc.getPageIndex(d[0])) + 1;
    } catch { return null; }
  }

  await render();
  return {
    supportsHighlights: true,
    onTap,
    next: async () => { if (page >= n) return atEndPrompt(); page++; await render(); },
    prev: async () => { if (page > 1) { page--; await render(); } },
    atEnd: () => page >= n,
    goTo: async t => { const p = parseInt(String(t).replace('page:', '')); if (p) { page = Math.min(Math.max(p, 1), n); await render(); } },
    goToFraction: async f => { page = Math.round(f * (n - 1)) + 1; await render(); },
    scrubPreview: f => { $('.r-scrub .lbl', R.root).textContent = `Página ${Math.round(f * (n - 1)) + 1} de ${n}`; },
    position: () => ({ cfi: 'page:' + page, label: `Página ${page}`, frac: R.book.progress }),
    isOnPage: c => c === 'page:' + page,
    compare: (a, b) => parseInt(a.slice(5)) - parseInt(b.slice(5)),
    toc: async () => {
      if (!outline) {
        const raw = (await doc.getOutline()) || [];
        const map = async items => Promise.all(items.map(async i => ({ label: i.title, href: 'page:' + ((await resolveDest(i.dest)) || 1), sub: await map(i.items || []) })));
        outline = await map(raw);
      }
      return outline;
    },
    search: async q => {
      const out = []; const ql = q.toLowerCase();
      for (let i = 1; i <= n && out.length < 300; i++) {
        const tc = await (await doc.getPage(i)).getTextContent();
        const txt = tc.items.map(x => x.str).join(' ');
        let idx = txt.toLowerCase().indexOf(ql);
        while (idx >= 0 && out.length < 300) {
          out.push({ cfi: 'page:' + i, label: `Página ${i}`, excerpt: '…' + txt.slice(Math.max(0, idx - 60), idx + q.length + 60) + '…' });
          idx = txt.toLowerCase().indexOf(ql, idx + ql.length);
        }
      }
      return out;
    },
    pageText: async () => (await (await doc.getPage(page)).getTextContent()).items.map(x => x.str).join(' '),
    draw: () => drawPage(), undraw: () => {}, refresh: () => drawPage(),
    drawPlace: () => drawPage(), undrawPlace: () => {}, placeFromSelection,
    flashPlace: () => { const el = $('.pdf-place, .pdf-pin', hl); if (el) { el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); } },
    applySettings: async () => render(),
    rebuild: async () => render(),
    destroy: () => { window.removeEventListener('resize', onResize); document.removeEventListener('selectionchange', onSel); doc.destroy(); },
  };
}
