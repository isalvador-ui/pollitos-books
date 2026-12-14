// Copias de seguridad: exportar y restaurar toda la biblioteca en un único ZIP.
import { db } from './db.js';
import { $, $$, sheet, toast, busy, confirmSheet, fmtBytes, fmtDate, esc } from './ui.js';
import { state, loadLibrary } from './library.js';
import { keySheet } from './recommend.js';
import { goalsSheet } from './stats.js';

export const APP_VERSION = '1.2.3';
let onChange = () => {};
export function setBackupHook(fn) { onChange = fn; }

function stamp() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export async function backupDue() {
  const every = await db.setting('backupEvery', 15);
  if (!every || !state.books.length) return false;
  const last = await db.setting('lastBackupAt', 0);
  const ref = last || Math.min(...state.books.map(b => b.addedAt));
  return Date.now() - ref > every * 86400000;
}

export async function createBackup(full) {
  const b = busy('Preparando la copia…');
  try {
    const zip = new JSZip();
    const data = {
      app: 'pollitos-books', format: 1, appVersion: APP_VERSION, createdAt: Date.now(), kind: full ? 'full' : 'light',
      books: await db.all('books'), annotations: await db.all('annotations'), collections: await db.all('collections'),
      daily: await db.all('daily'), settings: (await db.all('settings')).filter(s => s.key !== 'lastBackupAt' && s.key !== 'claudeKey'),
    };
    zip.file('data.json', JSON.stringify(data));
    for (const c of await db.all('covers')) zip.file(`covers/${c.id}.jpg`, c.blob, { compression: 'STORE' });
    if (full) {
      const files = await db.all('files');
      for (const [i, f] of files.entries()) {
        const bk = data.books.find(x => x.id === f.id);
        b.set(`Añadiendo libros ${i + 1} de ${files.length}…`);
        zip.file(`books/${f.id}.${bk?.type === 'pdf' ? 'pdf' : 'epub'}`, f.blob, { compression: 'STORE' });
      }
    }
    b.set('Comprimiendo…');
    const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
    const name = `PollitosBooks-${full ? 'copia-completa' : 'copia-ligera'}-${stamp()}.zip`;
    const file = new File([blob], name, { type: 'application/zip' });
    b.close();
    // iOS exige que «compartir» se lance con un toque reciente: pedimos confirmación.
    const s = sheet(`<button class="close-x" data-close>×</button><h3>Copia preparada</h3>
      <div class="sub">${esc(name)} · ${fmtBytes(blob.size)}</div>
      <p style="font-size:15px">En la siguiente pantalla elige <b>«Guardar en Archivos»</b> y después la carpeta de <b>iCloud Drive</b> donde quieras guardarla.</p>
      <div class="group"><button class="item accent" data-save>Guardar en Archivos…</button></div>`);
    $('[data-save]', s.el).onclick = async () => {
      try {
        if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file] });
        else { const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; a.click(); }
        await db.setSetting('lastBackupAt', Date.now());
        s.close(); toast('Copia guardada'); onChange();
      } catch (e) {
        if (e.name !== 'AbortError') toast('No se ha podido guardar la copia');
      }
    };
  } catch (e) {
    console.error(e); b.close(); toast('Error al crear la copia');
  }
}

export async function restoreBackup(file) {
  let zip, data;
  try {
    zip = await JSZip.loadAsync(file);
    data = JSON.parse(await zip.file('data.json').async('string'));
    if (data.app !== 'pollitos-books') throw new Error('formato');
  } catch { toast('Este archivo no es una copia de Pollito\'s Books', 3500); return; }
  const ok = await confirmSheet('Restaurar copia',
    `Copia ${data.kind === 'full' ? 'completa' : 'ligera'} del ${fmtDate(data.createdAt)} con ${data.books.length} libros. Se combinará con lo que ya hay en este iPad; si un libro existe en ambos, prevalece la versión de la copia.`,
    'Restaurar');
  if (!ok) return;
  const b = busy('Restaurando…');
  try {
    for (const c of data.collections || []) await db.put('collections', c);
    for (const a of data.annotations || []) await db.put('annotations', a);
    for (const d of data.daily || []) await db.put('daily', d);
    for (const s of data.settings || []) await db.put('settings', s);
    for (const [i, bk] of data.books.entries()) {
      b.set(`Restaurando libro ${i + 1} de ${data.books.length}…`);
      const cover = zip.file(`covers/${bk.id}.jpg`);
      if (cover) await db.put('covers', { id: bk.id, blob: new Blob([await cover.async('arraybuffer')], { type: 'image/jpeg' }) });
      const f = zip.file(`books/${bk.id}.epub`) || zip.file(`books/${bk.id}.pdf`);
      if (f) {
        await db.put('files', { id: bk.id, blob: new Blob([await f.async('arraybuffer')], { type: bk.type === 'pdf' ? 'application/pdf' : 'application/epub+zip' }) });
        bk.fileMissing = false;
      } else {
        bk.fileMissing = bk.type === 'paper' ? false : !(await db.get('files', bk.id));
      }
      await db.put('books', bk);
    }
    await loadLibrary();
    b.close();
    const missing = state.books.filter(x => x.fileMissing).length;
    toast(missing ? `Copia restaurada. Faltan ${missing} archivos de libros: impórtalos de nuevo y se recuperarán sus notas.` : 'Copia restaurada', 5000);
    onChange();
  } catch (e) {
    console.error(e); b.close(); toast('Error al restaurar la copia');
  }
}

/* ---------- Pantalla de ajustes ---------- */
export async function settingsSheet() {
  const every = await db.setting('backupEvery', 15);
  const last = await db.setting('lastBackupAt', 0);
  let used = '', persisted = null;
  try { const est = await navigator.storage.estimate(); used = fmtBytes(est.usage || 0); } catch {}
  try { persisted = await navigator.storage.persisted(); } catch {}
  const s = sheet(`<button class="close-x" data-close>×</button><h3>Ajustes</h3><div class="sub">Pollito's Books ${APP_VERSION}</div>
    <div class="sub" style="margin:16px 0 4px;font-weight:600;color:var(--text)">Copia de seguridad</div>
    <div class="sub" style="margin:0">Última copia: ${last ? fmtDate(last) : 'nunca'}</div>
    <div class="group">
      <button class="item accent" data-b="full">Crear copia completa<small>libros + notas</small></button>
      <button class="item accent" data-b="light">Crear copia ligera<small>notas, progreso y valoraciones</small></button>
      <button class="item" data-b="restore">Restaurar desde una copia…</button>
    </div>
    <div class="group" style="padding:0 16px"><div class="row-opt"><span>Recordarme hacer copia</span><span class="mini-seg">${[[0, 'No'], [7, '7 días'], [15, '15 días'], [30, '30 días']].map(([v, n]) => `<button data-every="${v}" class="${every === v ? 'on' : ''}">${n}</button>`).join('')}</span></div></div>
    <div class="sub" style="margin:16px 0 4px;font-weight:600;color:var(--text)">Lectura</div>
    <div class="group"><button class="item" data-b="goals">Retos…</button><button class="item" data-b="key">Recomendaciones (clave de Claude)…</button></div>
    <div class="sub" style="margin:16px 0 4px;font-weight:600;color:var(--text)">Almacenamiento</div>
    <div class="group" style="padding:0 16px">
      <div class="row-opt"><span>Espacio usado</span><span class="subtle">${used || '—'}</span></div>
      <div class="row-opt"><span>Protegido frente a borrado automático</span><span class="subtle">${persisted === null ? '—' : persisted ? 'Sí' : 'No'}</span></div>
    </div>
    <p class="subtle" style="font-size:13px">Los libros y las notas se guardan solo en este iPad. Haz copias periódicas en iCloud Drive para no perderlos si cambias de iPad o borras los datos de Safari.</p>`);
  $$('[data-b]', s.el).forEach(btn => btn.onclick = () => {
    const x = btn.dataset.b; s.close();
    if (x === 'restore') document.getElementById('file-restore').click();
    else if (x === 'goals') goalsSheet(onChange);
    else if (x === 'key') keySheet();
    else createBackup(x === 'full');
  });
  $$('[data-every]', s.el).forEach(btn => btn.onclick = async () => {
    await db.setSetting('backupEvery', +btn.dataset.every);
    $$('[data-every]', s.el).forEach(x => x.classList.toggle('on', x === btn)); onChange();
  });
}
