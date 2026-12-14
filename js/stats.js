// Retos (diario, mensual, anual, racha) y métricas de lectura.
import { db } from './db.js';
import { $, $$, esc, sheet, coverHTML, today } from './ui.js';
import { state, RATINGS, bookMenu } from './library.js';

const DAY = 86400000;
export const GOAL_DEFAULTS = { daily: { on: false, minutes: 20 }, monthly: { on: false, books: 2 }, yearly: { on: false, books: 24 }, streak: { on: false } };
export async function getGoals() {
  const g = await db.setting('goals', {});
  return { daily: { ...GOAL_DEFAULTS.daily, ...g.daily }, monthly: { ...GOAL_DEFAULTS.monthly, ...g.monthly }, yearly: { ...GOAL_DEFAULTS.yearly, ...g.yearly }, streak: { ...GOAL_DEFAULTS.streak, ...g.streak } };
}

const key = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const fmtMin = m => m >= 60 ? `${Math.floor(m / 60)} h ${Math.round(m % 60)} min` : `${Math.round(m)} min`;

/* ---------- Cálculo ---------- */
export async function compute(year = new Date().getFullYear()) {
  const goals = await getGoals();
  const daily = await db.all('daily');
  const minByDay = {};
  for (const d of daily) minByDay[d.date] = (minByDay[d.date] || 0) + d.ms / 60000;
  const now = new Date();
  const todayMin = minByDay[today()] || 0;

  // Racha: días seguidos que cumplen (reto diario si está activo; si no, al menos 1 minuto)
  const need = goals.daily.on ? goals.daily.minutes : 1;
  let streak = 0; const d = new Date();
  if ((minByDay[key(d)] || 0) < need) d.setDate(d.getDate() - 1); // hoy todavía no cuenta en contra
  while ((minByDay[key(d)] || 0) >= need) { streak++; d.setDate(d.getDate() - 1); }
  let best = 0, run = 0; const dates = Object.keys(minByDay).filter(k => minByDay[k] >= need).sort();
  let prev = null;
  for (const k of dates) { const t = new Date(k + 'T12:00:00').getTime(); run = prev && Math.round((t - prev) / DAY) === 1 ? run + 1 : 1; best = Math.max(best, run); prev = t; }

  const finished = state.books.filter(b => b.status === 'finished' && b.finishedAt);
  const inYear = finished.filter(b => new Date(b.finishedAt).getFullYear() === year);
  const thisMonth = finished.filter(b => { const f = new Date(b.finishedAt); return f.getFullYear() === now.getFullYear() && f.getMonth() === now.getMonth(); });
  const perMonth = Array(12).fill(0); inYear.forEach(b => perMonth[new Date(b.finishedAt).getMonth()]++);

  const start = new Date(year, 0, 1), end = new Date(year + 1, 0, 1);
  const isCurrent = year === now.getFullYear();
  const elapsed = isCurrent ? (now - start) / (end - start) : 1;
  const projection = elapsed > 0.02 ? Math.round(inYear.length / elapsed) : null;
  const expectedNow = goals.yearly.books * elapsed;

  const days = inYear.filter(b => b.startedAt).map(b => Math.max(1, (b.finishedAt - b.startedAt) / DAY));
  const avgDays = days.length ? days.reduce((a, x) => a + x, 0) / days.length : null;
  const yearMin = Object.entries(minByDay).filter(([k]) => k.startsWith(String(year))).reduce((a, [, m]) => a + m, 0);
  const activeDays = Object.entries(minByDay).filter(([k, m]) => k.startsWith(String(year)) && m >= 1).length;
  const pages = inYear.reduce((a, b) => a + (b.pages || 0), 0);
  const ratings = { like: 0, meh: 0, dislike: 0 }; inYear.forEach(b => b.rating && ratings[b.rating]++);
  const abandonedYear = state.books.filter(b => b.status === 'abandoned' && b.abandonedAt && new Date(b.abandonedAt).getFullYear() === year).length;
  const authors = {}; inYear.forEach(b => b.author && (authors[b.author] = (authors[b.author] || 0) + 1));
  const genres = {}; inYear.forEach(b => b.genre && (genres[b.genre] = (genres[b.genre] || 0) + 1));
  const fastest = inYear.filter(b => b.startedAt).sort((a, b) => (a.finishedAt - a.startedAt) - (b.finishedAt - b.startedAt))[0] || null;
  // Velocidad: páginas por hora (solo libros con páginas y tiempo medido)
  const speedBooks = inYear.filter(b => b.pages && b.readMs > 20 * 60000);
  const pph = speedBooks.length ? speedBooks.reduce((a, b) => a + b.pages, 0) / (speedBooks.reduce((a, b) => a + b.readMs, 0) / 3600000) : null;

  const last30 = []; for (let i = 29; i >= 0; i--) { const x = new Date(); x.setDate(x.getDate() - i); last30.push({ k: key(x), d: x.getDate(), m: minByDay[key(x)] || 0 }); }
  const years = [...new Set([...finished.map(b => new Date(b.finishedAt).getFullYear()), now.getFullYear()])].sort((a, b) => b - a);

  return { goals, year, years, isCurrent, todayMin, streak, best, inYear, thisMonth, perMonth, projection, expectedNow, avgDays, yearMin, activeDays, pages, ratings, abandonedYear, authors, genres, fastest, pph, last30 };
}

/* ---------- Tarjetas de retos (Inicio y pestaña Retos) ---------- */
function ring(frac, label, sub) {
  const r = 34, c = 2 * Math.PI * r, f = Math.max(0, Math.min(1, frac));
  return `<div class="ring"><svg viewBox="0 0 80 80"><circle cx="40" cy="40" r="${r}" class="ring-bg"/><circle cx="40" cy="40" r="${r}" class="ring-fg ${f >= 1 ? 'done' : ''}" stroke-dasharray="${c}" stroke-dashoffset="${c * (1 - f)}"/></svg><div class="ring-t"><b>${label}</b><span>${sub}</span></div></div>`;
}

export function goalCards(st, compact = false) {
  const g = st.goals, cards = [];
  const now = new Date();
  if (g.daily.on) cards.push(`<div class="goal">${ring(st.todayMin / g.daily.minutes, Math.round(st.todayMin), `de ${g.daily.minutes} min`)}<div class="g-txt"><b>Hoy</b><span>${st.todayMin >= g.daily.minutes ? '¡Reto diario cumplido!' : `Te quedan ${Math.ceil(g.daily.minutes - st.todayMin)} min`}</span></div></div>`);
  if (g.monthly.on) { const n = st.thisMonth.length; cards.push(`<div class="goal">${ring(n / g.monthly.books, n, `de ${g.monthly.books}`)}<div class="g-txt"><b>${MONTHS[now.getMonth()][0].toUpperCase() + MONTHS[now.getMonth()].slice(1)}.</b><span>${n >= g.monthly.books ? '¡Reto del mes cumplido!' : `Faltan ${g.monthly.books - n} libro${g.monthly.books - n === 1 ? '' : 's'}`}</span></div></div>`); }
  if (g.yearly.on) {
    const n = st.inYear.length, diff = n - st.expectedNow;
    const pace = !st.isCurrent ? '' : diff >= 0.5 ? `Vas ${Math.round(diff)} por delante` : diff <= -0.5 ? `Vas ${Math.round(-diff)} por detrás` : 'Vas al día';
    cards.push(`<div class="goal">${ring(n / g.yearly.books, n, `de ${g.yearly.books}`)}<div class="g-txt"><b>${st.year}</b><span>${n >= g.yearly.books ? '¡Reto anual cumplido!' : pace}</span>${st.projection != null && st.isCurrent && !compact ? `<span>A este ritmo: ~${st.projection} libros</span>` : ''}</div></div>`);
  }
  if (g.streak.on) cards.push(`<div class="goal"><div class="streak">🔥<b>${st.streak}</b></div><div class="g-txt"><b>Racha</b><span>${st.streak === 1 ? '1 día seguido' : `${st.streak} días seguidos`}</span>${!compact ? `<span>Mejor: ${st.best}</span>` : ''}</div></div>`);
  return cards.length ? `<div class="goals">${cards.join('')}</div>` : '';
}

/* ---------- Configurar retos ---------- */
export async function goalsSheet(onDone) {
  const g = await getGoals();
  const row = (k, label, unit, min, max, step) => `<div class="row-opt"><span>${label}</span><button class="switch ${g[k].on ? 'on' : ''}" data-sw="${k}"></button></div>
    ${unit ? `<div class="row-opt" data-row="${k}" ${g[k].on ? '' : 'hidden'}><span class="subtle">Meta</span><span class="stepper2"><button data-dec="${k}">−</button><b data-val="${k}">${g[k][unit]}</b><button data-inc="${k}">+</button><small>${unit === 'minutes' ? 'min/día' : 'libros'}</small></span></div>` : ''}`;
  const s = sheet(`<button class="close-x" data-close>×</button><h3>Retos</h3><div class="sub">Activa solo los que quieras. Puedes cambiarlos cuando quieras.</div>
    <div class="group" style="padding:0 16px">${row('daily', 'Reto diario', 'minutes')}</div>
    <div class="group" style="padding:0 16px">${row('monthly', 'Reto mensual', 'books')}</div>
    <div class="group" style="padding:0 16px">${row('yearly', 'Reto anual', 'books')}</div>
    <div class="group" style="padding:0 16px">${row('streak', 'Racha de días seguidos', null)}</div>
    <div class="actions"><button class="btn-primary" style="margin:0" data-ok>Hecho</button></div>`, { onClose: onDone });
  const steps = { daily: [5, 5, 240], monthly: [1, 1, 30], yearly: [1, 1, 365] };
  const save = () => db.setSetting('goals', g);
  $$('[data-sw]', s.el).forEach(b => b.onclick = () => { const k = b.dataset.sw; g[k].on = !g[k].on; b.classList.toggle('on', g[k].on); const r = $(`[data-row="${k}"]`, s.el); if (r) r.hidden = !g[k].on; save(); });
  const bump = (k, dir) => { const [st, mn, mx] = steps[k]; const u = k === 'daily' ? 'minutes' : 'books'; g[k][u] = Math.max(mn, Math.min(mx, g[k][u] + dir * st)); $(`[data-val="${k}"]`, s.el).textContent = g[k][u]; save(); };
  $$('[data-dec]', s.el).forEach(b => b.onclick = () => bump(b.dataset.dec, -1));
  $$('[data-inc]', s.el).forEach(b => b.onclick = () => bump(b.dataset.inc, 1));
  $('[data-ok]', s.el).onclick = () => s.close();
}

/* ---------- Pestaña Retos ---------- */
let selYear = new Date().getFullYear();
export async function renderStats(el) {
  const st = await compute(selYear);
  const g = st.goals;
  const anyGoal = g.daily.on || g.monthly.on || g.yearly.on || g.streak.on;
  const maxM = Math.max(1, ...st.perMonth), max30 = Math.max(1, ...st.last30.map(x => x.m), g.daily.on ? g.daily.minutes : 0);
  const kpi = (v, l) => `<div class="kpi"><b>${v}</b><span>${l}</span></div>`;
  const top = (o, n = 5) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n);
  const totalR = st.ratings.like + st.ratings.meh + st.ratings.dislike;
  el.innerHTML = `<div class="wrap">
    <div class="topbar"><button class="icon-btn" data-goals aria-label="Configurar retos" style="width:auto;padding:0 14px;font-size:15px;font-weight:600">Configurar</button></div>
    <h1 class="large">Retos</h1>
    ${anyGoal ? goalCards(st) : `<div class="banner"><div class="grow"><b>No tienes retos activos</b>Puedes ponerte un reto diario de minutos, uno mensual o anual de libros, y llevar la racha de días seguidos.</div><button data-goals>Configurar</button></div>`}
    ${g.daily.on || true ? `<h2 class="section">Últimos 30 días</h2>
    <div class="chart30">${st.last30.map(x => `<div class="c" title="${x.k}"><i style="height:${(x.m / max30) * 100}%" class="${g.daily.on && x.m >= g.daily.minutes ? 'ok' : ''}"></i><span>${x.d % 5 === 0 || x.k === today() ? x.d : ''}</span></div>`).join('')}${g.daily.on ? `<div class="goal-line" style="bottom:calc(18px + ${(g.daily.minutes / max30)} * (100% - 18px))"></div>` : ''}</div>` : ''}
    <h2 class="section">Estadísticas <span class="chips" style="display:inline-flex;margin-left:6px">${st.years.map(y => `<button class="chip ${y === selYear ? 'active' : ''}" data-year="${y}">${y}</button>`).join('')}</span></h2>
    <div class="kpis">
      ${kpi(st.inYear.length, 'libros leídos')}
      ${kpi(st.yearMin ? fmtMin(st.yearMin) : '—', 'tiempo de lectura')}
      ${kpi(st.avgDays ? Math.round(st.avgDays) + ' días' : '—', 'media por libro')}
      ${kpi(st.activeDays ? fmtMin(st.yearMin / st.activeDays) : '—', 'media por día leído')}
      ${kpi(st.pages ? st.pages.toLocaleString('es-ES') : '—', 'páginas')}
      ${kpi(st.pph ? Math.round(st.pph) : '—', 'páginas por hora')}
      ${kpi(st.abandonedYear, 'abandonados')}
      ${kpi(st.best, 'mejor racha (días)')}
    </div>
    <h2 class="section">Libros por mes</h2>
    <div class="chart12">${st.perMonth.map((n, i) => `<div class="c"><em>${n || ''}</em><i style="height:${(n / maxM) * 100}%"></i><span>${MONTHS[i]}</span></div>`).join('')}</div>
    ${totalR ? `<h2 class="section">Valoraciones</h2><div class="rbar">${Object.entries(RATINGS).map(([k, r]) => st.ratings[k] ? `<div style="flex:${st.ratings[k]}" class="r-${k}">${r.e} ${st.ratings[k]}</div>` : '').join('')}</div>` : ''}
    ${Object.keys(st.authors).length ? `<h2 class="section">Autores más leídos</h2><div class="list">${top(st.authors).map(([a, n]) => `<div class="list-row"><div class="txt"><b>${esc(a)}</b></div><span class="subtle">${n} libro${n === 1 ? '' : 's'}</span></div>`).join('')}</div>` : ''}
    ${Object.keys(st.genres).length ? `<h2 class="section">Géneros</h2><div class="list">${top(st.genres, 6).map(([a, n]) => `<div class="list-row"><div class="txt"><b>${esc(a)}</b></div><span class="subtle">${n}</span></div>`).join('')}</div>` : ''}
    ${st.fastest ? `<p class="subtle" style="margin-top:16px">Lectura más rápida: <b style="color:var(--text)">${esc(st.fastest.title)}</b>, en ${Math.max(1, Math.round((st.fastest.finishedAt - st.fastest.startedAt) / DAY))} días.</p>` : ''}
    <h2 class="section">Leídos en ${st.year}<span class="count">${st.inYear.length}</span></h2>
    ${st.inYear.length ? `<div class="list">${st.inYear.sort((a, b) => b.finishedAt - a.finishedAt).map(b => {
      const dd = b.startedAt ? Math.max(1, Math.round((b.finishedAt - b.startedAt) / DAY)) : null;
      const m = b.readMs ? Math.round(b.readMs / 60000) : 0;
      return `<button class="list-row" data-book="${b.id}"><div class="thumb">${coverHTML(b)}</div><div class="txt"><b>${esc(b.title)}</b><span>${new Date(b.finishedAt).toLocaleDateString('es-ES', { day: 'numeric', month: 'short' })}${dd ? ` · ${dd} día${dd === 1 ? '' : 's'}` : ''}${m ? ` · ${fmtMin(m)}` : ''}${b.type === 'paper' ? ' · papel' : ''}</span></div>${b.rating ? `<span>${RATINGS[b.rating].e}</span>` : ''}</button>`;
    }).join('')}</div>` : '<p class="subtle">Todavía no hay libros terminados este año.</p>'}
  </div>`;
  $$('[data-goals]', el).forEach(b => b.onclick = () => goalsSheet(() => renderStats(el)));
  $$('[data-year]', el).forEach(b => b.onclick = () => { selYear = +b.dataset.year; renderStats(el); });
  $$('[data-book]', el).forEach(b => b.onclick = () => bookMenu(state.books.find(x => x.id === b.dataset.book)));
}
