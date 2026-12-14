// Recomendaciones de libros con la API de Claude (clave guardada solo en este iPad).
import { db } from './db.js';
import { $, $$, esc, sheet, toast, busy, coverHTML } from './ui.js';
import { state, saveBook, STATUS_LABEL, RATINGS, hooksRender } from './library.js';
import { searchBooks, bookForm } from './paper.js';

export const MODEL = 'claude-sonnet-5-5';
const DAY = 86400000;

export async function getKey() { return db.setting('claudeKey', ''); }

export async function keySheet(onDone) {
  const key = await getKey();
  const s = sheet(`<button class="close-x" data-close>×</button><h3>Recomendaciones</h3>
    <div class="sub">Las recomendaciones las hace Claude a partir de tus libros, valoraciones y ritmo de lectura. Hace falta una clave de la API de Anthropic, que se guarda solo en este iPad.</div>
    <input class="field" data-key placeholder="sk-ant-…" value="${esc(key)}" autocomplete="off" autocapitalize="off" spellcheck="false">
    <p class="subtle" style="font-size:13px">Cada petición envía a Anthropic la lista de títulos, autores, valoraciones y fechas de lectura. No se envía el contenido de los libros ni las notas.</p>
    <div class="actions">${key ? '<button class="btn-secondary" data-del style="color:var(--red)">Borrar clave</button>' : ''}<button class="btn-primary" style="margin:0" data-ok>Guardar</button></div>`, { onClose: onDone });
  $('[data-ok]', s.el).onclick = async () => { await db.setSetting('claudeKey', $('[data-key]', s.el).value.trim()); s.close(); toast('Clave guardada'); };
  const d = $('[data-del]', s.el); if (d) d.onclick = async () => { await db.setSetting('claudeKey', ''); s.close(); toast('Clave borrada'); };
}

function libraryForPrompt() {
  return state.books.map(b => {
    const days = b.startedAt && b.finishedAt && b.status === 'finished' ? Math.max(1, Math.round((b.finishedAt - b.startedAt) / DAY)) : null;
    return { id: b.id, titulo: b.title, autor: b.author || '', estado: STATUS_LABEL[b.status], valoracion: b.rating ? RATINGS[b.rating].label : null,
      terminado: b.finishedAt && b.status === 'finished' ? new Date(b.finishedAt).toISOString().slice(0, 10) : null, dias_en_leerlo: days,
      horas: b.readMs ? +(b.readMs / 3600000).toFixed(1) : null, paginas: b.pages || null, formato: b.type === 'paper' ? 'papel' : b.type };
  });
}

export async function fetchRecommendations() {
  const key = await getKey();
  if (!key) { keySheet(); return null; }
  if (!navigator.onLine) { toast('Sin conexión a internet'); return null; }
  const books = libraryForPrompt();
  if (!books.length) { toast('Añade primero algunos libros a la biblioteca'); return null; }
  const prev = (await db.setting('recs', null))?.items?.map(r => `${r.title} (${r.author})`) || [];
  const prompt = `Eres un librero experto. Esta es la biblioteca de una lectora, con su estado, valoración (Me gustó / Regular / No me gustó) y ritmo de lectura:

${JSON.stringify(books)}

Tareas:
1. Recomiéndale 6 libros nuevos que NO estén en su biblioteca${prev.length ? ` ni en esta lista de recomendaciones anteriores: ${prev.join('; ')}` : ''}. Básate sobre todo en lo que le gustó, evita lo parecido a lo que no le gustó o abandonó, y ten en cuenta su ritmo (si lee despacio, no propongas solo libros muy largos). Que existan de verdad y estén publicados en español.
2. Asigna un género corto en español (por ejemplo «Novela histórica», «Thriller», «Autoayuda», «Cocina») a cada libro de su biblioteca.

Responde SOLO con JSON válido, sin texto adicional, con esta forma:
{"recomendaciones":[{"titulo":"","autor":"","genero":"","motivo":"una o dos frases dirigidas a ella, en español de España, explicando por qué le puede gustar"}],"generos":{"<id del libro>":"<género>"}}`;
  const b = busy('Pensando recomendaciones…');
  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
      body: JSON.stringify({ model: MODEL, max_tokens: 3000, messages: [{ role: 'user', content: prompt }] }),
    });
    if (res.status === 401) throw new Error('La clave de la API no es válida.');
    if (res.status === 429) throw new Error('Demasiadas peticiones seguidas. Prueba en un minuto.');
    if (!res.ok) { const t = await res.text(); throw new Error(/credit|balance/i.test(t) ? 'La cuenta de la API no tiene saldo.' : `Error de la API (${res.status}).`); }
    const j = await res.json();
    const text = (j.content || []).map(c => c.text || '').join('');
    const data = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
    // Géneros de la biblioteca
    for (const [id, g] of Object.entries(data.generos || {})) { const bk = state.books.find(x => x.id === id); if (bk && g && !bk.genre) { bk.genre = g; await saveBook(bk); } }
    // Portadas de las recomendaciones
    b.set('Buscando portadas…');
    const items = [];
    for (const r of (data.recomendaciones || []).slice(0, 8)) {
      let found = null;
      try { found = (await searchBooks(`${r.titulo} ${r.autor}`))[0] || null; } catch {}
      items.push({ title: r.titulo, author: r.autor, genre: r.genero || '', why: r.motivo || '', cover: found?.coverSmall || '', coverBig: found?.cover || '', pages: found?.pages || null, isbn: found?.isbn || '' });
    }
    const recs = { at: Date.now(), items };
    await db.setSetting('recs', recs);
    return recs;
  } catch (e) {
    console.error(e);
    toast(e.message && !e.message.startsWith('Unexpected') ? e.message : 'No se han podido obtener recomendaciones', 4000);
    return null;
  } finally { b.close(); }
}

/* ---------- Bloque «Te puede gustar» en Inicio ---------- */
export async function recsHTML() {
  const recs = await db.setting('recs', null);
  const key = await getKey();
  const head = `<h2 class="section">Te puede gustar${recs ? `<button class="link-btn" data-recs-new>Nuevas</button>` : ''}</h2>`;
  if (!recs?.items?.length) return `${head}<div class="banner"><div class="grow"><b>Recomendaciones personalizadas</b>${key ? 'Según tus gustos y tu ritmo de lectura.' : 'Configura la clave de Claude para recibirlas.'}</div><button data-recs-new>${key ? 'Recomiéndame' : 'Configurar'}</button></div>`;
  return `${head}<div class="row-scroll recs">${recs.items.map((r, i) => `<button class="rec" data-rec="${i}">${r.cover ? `<img class="cover" src="${esc(r.cover)}" alt="" loading="lazy">` : coverHTML({ id: 'rec' + i, title: r.title, author: r.author })}<b>${esc(r.title)}</b><span>${esc(r.author)}</span></button>`).join('')}</div>`;
}

export function bindRecs(root, rerender) {
  $$('[data-recs-new]', root).forEach(b => b.onclick = async () => {
    if (!(await getKey())) { keySheet(rerender); return; }
    if (await fetchRecommendations()) rerender();
  });
  $$('[data-rec]', root).forEach(b => b.onclick = async () => {
    const r = (await db.setting('recs', null)).items[+b.dataset.rec];
    const s = sheet(`<button class="close-x" data-close>×</button>
      <div class="head"><div class="thumb" style="width:80px">${r.cover ? `<img class="cover" src="${esc(r.cover)}">` : coverHTML({ id: 'r', title: r.title, author: r.author })}</div>
      <div><h3>${esc(r.title)}</h3><div class="sub" style="margin:0">${esc(r.author)}${r.genre ? ' · ' + esc(r.genre) : ''}${r.pages ? ' · ' + r.pages + ' págs.' : ''}</div></div></div>
      <p style="font-size:16px;line-height:1.45">${esc(r.why)}</p>
      <div class="group"><button class="item accent" data-add>Añadir a mi biblioteca como «Sin leer»</button></div>`);
    $('[data-add]', s.el).onclick = () => { s.close(); bookForm(null, { title: r.title, author: r.author, pages: r.pages, genre: r.genre, isbn: r.isbn, cover: r.coverBig, coverSmall: r.cover, status: 'unread' }); };
  });
}
