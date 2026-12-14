// Arranque de la aplicación y navegación entre pestañas.
import { $, $$, toast, setBarColor } from './ui.js';
import { loadLibrary, setHooks, renderHome, renderLibrary, renderSearch, importFiles } from './library.js';
import { openReader } from './reader.js';
import { settingsSheet, restoreBackup, backupDue, createBackup, setBackupHook } from './backup.js';
import { compute, goalCards, renderStats } from './stats.js';
import { recsHTML, bindRecs } from './recommend.js';
import { getBook, bookMenu } from './library.js';

let tab = 'home';
const views = { home: $('#view-home'), library: $('#view-library'), stats: $('#view-stats'), search: $('#view-search') };

async function render() {
  const due = await backupDue();
  const banner = due ? `<div class="banner"><div class="grow"><b>Haz una copia de seguridad</b>Guarda tus libros y notas en iCloud Drive.</div><button data-backup>Hacer copia</button></div>` : '';
  const st = await compute();
  const goals = goalCards(st, true);
  renderHome(views.home, banner + goals, await recsHTML());
  $('[data-backup]', views.home)?.addEventListener('click', () => createBackup(true));
  $('.goals', views.home)?.addEventListener('click', () => showTab('stats'));
  bindRecs(views.home, render);
  if (tab === 'stats') renderStats(views.stats);
  renderLibrary(views.library);
  if (tab === 'search') renderSearch(views.search);
}

function showTab(t) {
  tab = t;
  for (const [k, v] of Object.entries(views)) v.hidden = k !== t;
  $$('#tabbar button').forEach(b => b.classList.toggle('active', b.dataset.tab === t));
  if (t === 'search') { renderSearch(views.search); }
  if (t === 'stats') { renderStats(views.stats); }
}

function open(id) {
  const b = getBook(id);
  if (b?.type === 'paper') { bookMenu(b); return; }
  openReader(id, () => render());
}

async function init() {
  setHooks({ open, settings: settingsSheet, render });
  setBackupHook(render);
  await loadLibrary();
  await render();
  $$('#tabbar button').forEach(b => b.onclick = () => { if (tab === b.dataset.tab) views[tab].scrollTo({ top: 0, behavior: 'smooth' }); showTab(b.dataset.tab); });
  for (const id of ['#file-import', '#file-import-multi']) $(id).onchange = async e => { const f = [...e.target.files]; e.target.value = ''; await importFiles(f); };
  $('#file-folder').onchange = async e => { const f = [...e.target.files]; e.target.value = ''; await importFiles(f, { sync: true }); };
  $('#file-restore').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (f) await restoreBackup(f); };
  setBarColor();
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (document.getElementById('reader').hidden) setBarColor(); render(); });

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').then(reg => {
      reg.addEventListener('updatefound', () => {
        const nw = reg.installing;
        nw?.addEventListener('statechange', () => { if (nw.state === 'installed' && navigator.serviceWorker.controller) location.reload(); });
      });
    }).catch(() => {});
  }
  const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  if (!standalone && /iPad|Macintosh/.test(navigator.userAgent) && 'ontouchend' in document && !sessionStorage.getItem('hint')) {
    sessionStorage.setItem('hint', '1');
    toast('Para instalarla: botón Compartir → «Añadir a pantalla de inicio»', 5000);
  }
}

init().catch(e => { console.error(e); toast('Error al iniciar la app'); });
