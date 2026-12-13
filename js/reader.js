// Lector de EPUB y PDF con interfaz al estilo de Apple Books.
import { db, uid } from './db.js';
import { $, $$, h, esc, icons, sheet, toast, busy, promptSheet, today } from './ui.js';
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
export const FONTS = {
  original: { name: 'Original', css: null },
  athelas: { name: 'Athelas', css: 'Athelas, "Iowan Old Style", Georgia, serif' },
  charter: { name: 'Charter', css: 'Charter, "Bitstream Charter", Georgia, serif' },
  georgia: { name: 'Georgia', css: 'Georgia, serif' },
  iowan: { name: 'Iowan', css: '"Iowan Old Style", "Palatino Linotype", Georgia, serif' },
  newyork: { name: 'New York', css: 'ui-serif, "New York", Georgia, serif' },
  palatino: { name: 'Palatino', css: 'Palatino, "Palatino Linotype", "Book Antiqua", serif' },
  sf: { name: 'San Francisco', css: '-apple-system, system-ui, "Helvetica Neue", sans-serif' },
  seravek: { name: 'Seravek', css: 'Seravek, "Gill Sans", "Trebuchet MS", sans-serif' },
};
export const HL_COLORS = { yellow: '#ffd60a', green: '#5bd75b', blue: '#64b5ff', pink: '#ff7eb6', purple: '#b38cff' };

const DEFAULTS = { theme: 'original', font: 'original', size: 100, lh: 1.5, margin: 'm', justify: true, scroll: false, dim: 0 };
let S = { ...DEFAULTS };

function themeColors() {
  const t = THEMES[S.theme] || THEMES.original;
  const sysDark = matchMedia('(prefers-color-scheme: dark)').matches;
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
      <button class="r-btn" data-x="tts" aria-label="Leer en voz alta">${icons.speaker}</button>
      <button class="r-btn" data-x="search" aria-label="Buscar">${icons.search}</button>
      <button class="r-btn" data-x="aa" aria-label="Apariencia">${icons.aa}</button>
      <button class="r-btn" data-x="bm" aria-label="Marcador">${icons.bookmark}</button>
    </div>
    <div class="stage pad-${S.margin}"><div id="viewer"></div></div>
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
    if (selMenu) { hideSelMenu(); return; }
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
  const st = $('.stage', root); st.className = `stage pad-${S.margin}`;
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', t.bg);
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

function next() { touch(); hideSelMenu(); R?.engine?.next(); }
function prev() { touch(); hideSelMenu(); R?.engine?.prev(); }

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

/* ---------- Panel: contenido, marcadores, notas ---------- */
async function panel(tab = 'toc') {
  const toc = await R.engine.toc();
  const curLabel = R.engine.position().label;
  const bms = R.annos.filter(a => a.type === 'bookmark').sort((a, b) => (a.frac || 0) - (b.frac || 0));
  const hls = R.annos.filter(a => a.type === 'highlight').sort((a, b) => R.engine.compare(a.cfi, b.cfi));
  const flat = []; const walk = (items, lvl) => items.forEach(it => { flat.push({ ...it, lvl }); if (it.sub?.length) walk(it.sub, Math.min(lvl + 1, 2)); }); walk(toc, 0);
  const body = {
    toc: flat.length ? `<div class="toc">${flat.map((t, i) => `<button class="toc-item lvl${t.lvl} ${t.label.trim() === curLabel ? 'current-ch' : ''}" data-toc="${i}"><span>${esc(t.label.trim())}</span></button>`).join('')}</div>` : '<p class="subtle">Este libro no tiene índice.</p>',
    bm: bms.length ? bms.map(b => `<button class="anno" data-go="${esc(b.cfi)}"><div class="bar" style="background:var(--red)"></div><div><div class="q">${esc(b.label || 'Marcador')}</div><div class="d">${Math.round((b.frac || 0) * 100)} % · ${new Date(b.createdAt).toLocaleDateString('es-ES')}</div></div></button>`).join('') : '<p class="subtle">Pulsa el icono de marcador para guardar una página.</p>',
    notes: hls.length ? hls.map(a => `<button class="anno" data-go="${esc(a.cfi)}"><div class="bar" style="background:${HL_COLORS[a.color] || HL_COLORS.yellow}"></div><div><div class="q">${esc(a.text)}</div>${a.note ? `<div class="n">📝 ${esc(a.note)}</div>` : ''}<div class="d">${new Date(a.createdAt).toLocaleDateString('es-ES')}</div></div></button>`).join('') + `<div class="actions"><button class="btn-secondary" data-export>Exportar subrayados y notas</button></div>` : `<p class="subtle">${R.engine.supportsHighlights ? 'Selecciona texto para subrayarlo o añadir una nota.' : 'Los subrayados no están disponibles en PDF.'}</p>`,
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
  const lh = [['Compacto', 1.3], ['Normal', 1.5], ['Amplio', 1.8]];
  const mg = [['Estrecho', 's'], ['Normal', 'm'], ['Ancho', 'l']];
  const s = sheet(`<button class="close-x" data-close>×</button><h3>Temas y ajustes</h3>
    <div class="row-opt"><span>☀︎</span><input type="range" min="0" max="0.6" step="0.02" value="${S.dim}" data-dim style="flex:1;margin:0 14px"><span style="font-size:20px">☼</span></div>
    ${isPdf ? '' : `<div class="stepper" style="margin:10px 0"><button data-size="-1" style="font-size:15px">A</button><button data-size="1" style="font-size:24px">A</button></div>`}
    <div class="themes">${Object.entries(THEMES).map(([k, t]) => `<button data-theme="${k}" class="${S.theme === k ? 'on' : ''}" style="background:${t.bg};color:${t.fg}"><span class="aa" style="${t.bold ? 'font-weight:800' : ''}">Aa</span>${t.name}</button>`).join('')}</div>
    ${isPdf ? '' : `
    <div class="group" style="padding:0 16px">
      <div class="row-opt"><span>Fuente</span><button data-fonts style="color:var(--accent)">${FONTS[S.font].name} ›</button></div>
      <div class="row-opt"><span>Interlineado</span><span class="mini-seg">${lh.map(([n, v]) => `<button data-lh="${v}" class="${S.lh === v ? 'on' : ''}">${n}</button>`).join('')}</span></div>
      <div class="row-opt"><span>Márgenes</span><span class="mini-seg">${mg.map(([n, v]) => `<button data-mg="${v}" class="${S.margin === v ? 'on' : ''}">${n}</button>`).join('')}</span></div>
      <div class="row-opt"><span>Justificar texto</span><button class="switch ${S.justify ? 'on' : ''}" data-sw="justify"></button></div>
      <div class="row-opt"><span>Desplazamiento continuo</span><button class="switch ${S.scroll ? 'on' : ''}" data-sw="scroll"></button></div>
    </div>`}`);
  const save = async (reflow = true) => { await db.setSetting('reader', S); applyChrome(); if (reflow) await R.engine.applySettings(); };
  $('[data-dim]', s.el).oninput = e => { S.dim = +e.target.value; $('.dim', R.root).style.opacity = S.dim; };
  $('[data-dim]', s.el).onchange = () => save(false);
  $$('[data-size]', s.el).forEach(b => b.onclick = () => { S.size = Math.max(70, Math.min(220, S.size + 10 * +b.dataset.size)); save(); });
  $$('[data-theme]', s.el).forEach(b => b.onclick = () => { S.theme = b.dataset.theme; $$('[data-theme]', s.el).forEach(x => x.classList.toggle('on', x === b)); save(); });
  $$('[data-lh]', s.el).forEach(b => b.onclick = () => { S.lh = +b.dataset.lh; $$('[data-lh]', s.el).forEach(x => x.classList.toggle('on', x === b)); save(); });
  $$('[data-mg]', s.el).forEach(b => b.onclick = () => { S.margin = b.dataset.mg; $$('[data-mg]', s.el).forEach(x => x.classList.toggle('on', x === b)); save(); });
  $$('[data-sw]', s.el).forEach(b => b.onclick = async () => {
    const k = b.dataset.sw; S[k] = !S[k]; b.classList.toggle('on', S[k]);
    if (k === 'scroll') { await db.setSetting('reader', S); s.close(); await R.engine.rebuild(); } else save();
  });
  const fb = $('[data-fonts]', s.el);
  if (fb) fb.onclick = () => {
    s.close();
    const f = sheet(`<button class="close-x" data-close>×</button><h3>Fuente</h3><div class="group fonts">${Object.entries(FONTS).map(([k, f]) => `<button class="item" data-f="${k}" style="${f.css ? `font-family:${esc(f.css)}` : ''}"><span>${f.name}</span><span class="check">${S.font === k ? '✓' : ''}</span></button>`).join('')}</div>`);
    $$('[data-f]', f.el).forEach(b => b.onclick = async () => { S.font = b.dataset.f; f.close(); await save(); appearance(); });
  };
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
async function startTts() {
  if (!('speechSynthesis' in window)) { toast('Este dispositivo no permite lectura en voz alta'); return; }
  R.tts = true;
  $('[data-x="tts"]', R.root).innerHTML = icons.pause;
  $('[data-x="tts"]', R.root).classList.add('on');
  speakPage();
}
async function speakPage() {
  if (!R?.tts) return;
  const text = (await R.engine.pageText()).replace(/\s+/g, ' ').trim();
  const lang = (R.book.language || 'es').slice(0, 2);
  const u = new SpeechSynthesisUtterance(text || ' ');
  u.lang = lang === 'es' ? 'es-ES' : R.book.language || 'es-ES';
  const voice = speechSynthesis.getVoices().find(v => v.lang.replace('_', '-').startsWith(u.lang.slice(0, 2)) && /premium|enhanced|mejorad/i.test(v.name))
    || speechSynthesis.getVoices().find(v => v.lang.replace('_', '-') === u.lang);
  if (voice) u.voice = voice;
  u.rate = 1;
  u.onend = async () => {
    if (!R?.tts) return;
    if (R.engine.atEnd()) { stopTts(); return; }
    R.ttsTurning = true; await R.engine.next(); R.ttsTurning = false;
    setTimeout(speakPage, 250);
  };
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
}
function stopTts() {
  if (!R) return;
  R.tts = false;
  try { speechSynthesis.cancel(); } catch {}
  const b = $('[data-x="tts"]', R.root); if (b) { b.innerHTML = icons.speaker; b.classList.remove('on'); }
}
function onManualTurn() { if (R?.tts && !R.ttsTurning) setTimeout(speakPage, 200); }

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

function selectionMenu(cfi, text, rect, clear) {
  showMenuAt(rect, `${dots()}<button class="u" data-ul>U</button><span class="sep"></span><button class="txt" data-note>Nota</button>`, m => {
    $$('[data-c]', m).forEach(b => b.onclick = () => { addHighlight(cfi, text, b.dataset.c, false); clear(); hideSelMenu(); });
    $('[data-ul]', m).onclick = () => { addHighlight(cfi, text, 'yellow', true); clear(); hideSelMenu(); };
    $('[data-note]', m).onclick = async () => {
      hideSelMenu();
      const a = await addHighlight(cfi, text, 'yellow', false); clear();
      const n = await promptSheet('Nota', '', { multiline: true, placeholder: 'Escribe tu nota' });
      if (n !== null) { a.note = n.trim(); await db.put('annotations', a); }
    };
  });
}

function annoMenu(a, rect) {
  showMenuAt(rect, `${dots(a.color, a.underline)}<button class="u" data-ul style="${a.underline ? 'color:var(--accent)' : ''}">U</button><span class="sep"></span><button class="txt" data-note>${a.note ? 'Ver nota' : 'Nota'}</button><button class="txt danger" data-del>Borrar</button>`, m => {
    $$('[data-c]', m).forEach(b => b.onclick = async () => { R.engine.undraw(a); a.color = b.dataset.c; a.underline = false; await db.put('annotations', a); R.engine.draw(a); hideSelMenu(); });
    $('[data-ul]', m).onclick = async () => { R.engine.undraw(a); a.underline = !a.underline; await db.put('annotations', a); R.engine.draw(a); hideSelMenu(); };
    $('[data-note]', m).onclick = async () => { hideSelMenu(); const n = await promptSheet('Nota', a.note || '', { multiline: true }); if (n !== null) { a.note = n.trim(); await db.put('annotations', a); } };
    $('[data-del]', m).onclick = async () => { R.engine.undraw(a); await db.del('annotations', a.id); R.annos = R.annos.filter(x => x.id !== a.id); hideSelMenu(); };
  });
}

async function addHighlight(cfi, text, color, underline) {
  const a = { id: uid(), bookId: R.book.id, type: 'highlight', cfi, text, color, underline, note: '', createdAt: Date.now() };
  await db.put('annotations', a); R.annos.push(a); R.engine.draw(a);
  return a;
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
      html { color-scheme: ${t.dark ? 'dark' : 'light'}; }
      html, body { background: transparent !important; }
      body { color: ${t.fg} !important; ${t.bold ? 'font-weight: 600 !important;' : ''} -webkit-text-size-adjust: none; }
      ${t.dark || S.theme !== 'original' ? `body *:not(a) { color: inherit !important; background-color: transparent !important; } a { color: ${t.dark ? '#7ab8ff' : 'inherit'} !important; }` : ''}
      ${t.bold ? 'p, span, div, li, em, i { font-weight: 600 !important; }' : ''}
      ${f ? `body, body p, body div, body span, body li, body em, body i, body h1, body h2, body h3, body h4 { font-family: ${f} !important; }` : ''}
      body p, body li, body div { line-height: ${S.lh} !important; }
      body p { text-align: ${S.justify ? 'justify' : 'left'} !important; -webkit-hyphens: auto; hyphens: auto; }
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
      spread: 'auto', minSpreadWidth: 900, allowScriptedContent: false,
    });
    rendition.hooks.content.register(styleContents);
    rendition.themes.fontSize(S.size + '%');

    rendition.on('relocated', loc => {
      if (!R) return;
      location = loc;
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
      if (e.target?.closest?.('a')) return;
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
      if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.5 && Date.now() - ts.t < 700 && (!sel || sel.isCollapsed)) { dx < 0 ? next() : prev(); }
      ts = null;
    });
    rendition.on('selected', (cfiRange, contents) => {
      touch();
      const range = contents.range(cfiRange);
      const text = range.toString().trim();
      if (!text) return;
      const rr = range.getBoundingClientRect();
      const fr = contents.window.frameElement.getBoundingClientRect();
      const rect = { left: rr.left + fr.left, top: rr.top + fr.top, bottom: rr.bottom + fr.top, width: rr.width };
      selectionMenu(cfiRange, text, rect, () => { try { contents.window.getSelection().removeAllRanges(); } catch {} });
    });
    rendition.on('keydown', onKey);
    for (const a of R.annos) if (a.type === 'highlight') draw(a);
    return rendition.display(target || undefined);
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
      await rendition.display(target);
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
          return r.toString();
        }
        if (s) { const r = s.startContainer.ownerDocument.createRange(); r.setStart(s.startContainer, s.startOffset); r.setEndAfter(s.startContainer.ownerDocument.body.lastChild); return r.toString().slice(0, 4000); }
      } catch (e) { console.warn(e); }
      return '';
    },
    draw, undraw,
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
   Motor PDF (pdf.js)
   ===================================================================== */
async function pdfEngine(blob) {
  const lib = await pdfjs();
  const doc = await lib.getDocument({ data: await blob.arrayBuffer() }).promise;
  const n = doc.numPages;
  let page = Math.min(Math.max(parseInt(String(R.book.position || '').replace('page:', '')) || 1, 1), n);
  const viewer = $('#viewer', R.root);
  viewer.innerHTML = '<div class="pdf-stage"><canvas></canvas></div>';
  const canvas = $('canvas', viewer);
  let renderTask = null, outline = null;

  async function render() {
    const p = await doc.getPage(page);
    const box = viewer.getBoundingClientRect();
    const vp0 = p.getViewport({ scale: 1 });
    const scale = Math.min(box.width / vp0.width, box.height / vp0.height);
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const vp = p.getViewport({ scale: scale * dpr });
    canvas.width = vp.width; canvas.height = vp.height;
    canvas.style.width = vp.width / dpr + 'px'; canvas.style.height = vp.height / dpr + 'px';
    if (renderTask) try { renderTask.cancel(); } catch {}
    renderTask = p.render({ canvasContext: canvas.getContext('2d'), viewport: vp });
    try { await renderTask.promise; } catch {}
    R.book.position = 'page:' + page;
    R.book.progress = n > 1 ? (page - 1) / (n - 1) : 1;
    R.book.pages = n;
    persistSoon();
    updateFooter('', `Página ${page} de ${n}`, R.book.progress);
    onManualTurn();
  }

  // Toques y gestos
  const stage = $('.pdf-stage', viewer);
  let ts = null;
  stage.addEventListener('touchstart', e => { const t = e.changedTouches[0]; ts = { x: t.clientX, y: t.clientY, t: Date.now() }; }, { passive: true });
  stage.addEventListener('touchend', e => {
    if (!ts) return; const t = e.changedTouches[0]; const dx = t.clientX - ts.x, dy = t.clientY - ts.y;
    if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.5) { e.preventDefault(); dx < 0 ? next() : prev(); }
    else if (Math.abs(dx) < 10 && Math.abs(dy) < 10) { e.preventDefault(); handleTapX(t.clientX); }
    ts = null;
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
    supportsHighlights: false,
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
    draw: () => {}, undraw: () => {},
    applySettings: async () => {},
    rebuild: async () => render(),
    destroy: () => { window.removeEventListener('resize', onResize); doc.destroy(); },
  };
}
