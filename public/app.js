/* Front end. Talks to the Worker API (/api/...). Your data lives in the D1 database, not in the browser. */
const $ = s => document.querySelector(s);
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const todayStr = () => ymd(new Date());
const todayName = () => DAYS[(new Date().getDay() + 6) % 7];
const weekStart = () => { const d = new Date(); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return ymd(d); };
const volume = l => l.sets * l.reps * l.weight;
const fmt = e => `${e.sets} × ${e.reps}${e.weight ? ` · ${e.weight} kg` : ''}`;

// Starter routines (match the three profile cards on the dashboard)
const TEMPLATES = {
  strength: { label: 'Strength & Conditioning', items: [
    { name: 'Back Squat', sets: 4, reps: 6, weight: 0 },
    { name: 'Bench Press', sets: 4, reps: 6, weight: 0 },
    { name: 'Barbell Row', sets: 4, reps: 8, weight: 0 },
    { name: 'Overhead Press', sets: 3, reps: 8, weight: 0 },
    { name: 'Deadlift', sets: 3, reps: 5, weight: 0 }] },
  cardio: { label: 'Endurance & Cardio', items: [
    { name: 'Burpees', sets: 4, reps: 12, weight: 0 },
    { name: 'Mountain Climbers', sets: 4, reps: 30, weight: 0 },
    { name: 'Jumping Jacks', sets: 4, reps: 40, weight: 0 },
    { name: 'High Knees', sets: 4, reps: 30, weight: 0 },
    { name: 'Jump Squats', sets: 3, reps: 15, weight: 0 }] },
  mobility: { label: 'Mobility & Recovery', items: [
    { name: 'Cat-Cow', sets: 3, reps: 10, weight: 0 },
    { name: "World's Greatest Stretch", sets: 3, reps: 6, weight: 0 },
    { name: 'Hip Bridges', sets: 3, reps: 12, weight: 0 },
    { name: "Child's Pose", sets: 3, reps: 5, weight: 0 },
    { name: 'Foam Roll Quads', sets: 2, reps: 10, weight: 0 }] }
};

/* ---------- API + small UI helpers ---------- */
async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch('/api' + path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && document.body.dataset.page !== 'login') { location.href = 'LogIn.html'; throw new Error('auth'); }
  if (!res.ok) throw new Error(data.error || 'Something went wrong.');
  return data;
}
const toast = msg => {
  const t = document.createElement('div');
  t.className = 'toast'; t.setAttribute('role', 'alert'); t.textContent = msg;
  document.body.append(t); setTimeout(() => t.remove(), 4000);
};
const fail = e => { if (e.message !== 'auth') toast(e.message); };
const on = (el, ev, fn) => el.addEventListener(ev, e => Promise.resolve(fn(e)).catch(fail));

/* ---------- Dashboard ---------- */
async function initDashboard() {
  const day = todayName(), today = todayStr();
  const [{ plan }, first] = await Promise.all([api('/plan'), api('/logs')]);
  let logs = first.logs;
  const items = plan[day] || [];
  $('#today-title').textContent = `Today · ${day}`;

  const render = () => {
    $('#today-list').innerHTML = items.length ? items.map((e, i) => {
      const done = logs.some(l => l.date === today && l.name === e.name);
      return `<li><span class="grow">${esc(e.name)}</span><span class="muted-inline">${fmt(e)}</span>` +
             `<button type="button" class="mini" data-i="${i}" ${done ? 'disabled' : ''}>${done ? 'Done ✓' : 'Log'}</button></li>`;
    }).join('') : `<li class="empty">Nothing planned for ${day}. <a href="WorkoutPlan.html">Plan your workout</a></li>`;

    const week = logs.filter(l => l.date >= weekStart());
    $('#stats').innerHTML = [
      [new Set(week.map(l => l.date)).size, 'Days trained'],
      [week.length, 'Exercises logged'],
      [week.reduce((s, l) => s + volume(l), 0).toLocaleString(), 'Volume (kg)'],
      [logs.length, 'Total logs']
    ].map(([v, t]) => `<div class="stat"><b>${v}</b><span>${t}</span></div>`).join('');

    const recent = [...logs].sort((a, b) => b.id - a.id).slice(0, 5);
    $('#recent').innerHTML = recent.length
      ? recent.map(l => `<li><span class="grow">${esc(l.name)}</span><span class="muted-inline">${l.date.slice(5)}</span></li>`).join('')
      : '<li class="empty">No workouts logged yet.</li>';
  };

  on($('#today-list'), 'click', async ev => {
    const b = ev.target.closest('button[data-i]');
    if (!b) return;
    const e = items[b.dataset.i];
    b.disabled = true;
    try {
      const { log } = await api('/logs', { method: 'POST', body: { date: today, name: e.name, sets: e.sets, reps: e.reps, weight: e.weight } });
      logs = [log, ...logs]; render();
    } catch (err) { b.disabled = false; throw err; }
  });
  render();
}

/* ---------- Plan Workout ---------- */
async function initPlan() {
  let day = todayName(), plan = (await api('/plan')).plan;
  const tabs = $('#day-tabs'), list = $('#plan-list'), msg = $('#plan-msg'), form = $('#plan-form');

  const render = () => {
    const items = plan[day] || [];
    tabs.innerHTML = DAYS.map(d => `<button type="button" data-day="${d}" class="${d === day ? 'active' : ''}">${d.slice(0, 3)}${(plan[d] || []).length ? ` (${plan[d].length})` : ''}</button>`).join('');
    $('#plan-day-title').textContent = `${day} plan`;
    list.innerHTML = items.length ? items.map(e =>
      `<li><span class="grow">${esc(e.name)}</span><span class="muted-inline">${e.sets} × ${e.reps}</span>` +
      `<input type="number" class="w" min="0" step="0.5" value="${e.weight}" data-id="${e.id}" aria-label="Weight in kg"><span class="muted-inline">kg</span>` +
      `<button type="button" class="mini del" data-del="${e.id}">Remove</button></li>`).join('')
      : '<li class="empty">No exercises for this day yet. Add one below or use a quick template.</li>';
  };
  const reload = async () => { plan = (await api('/plan')).plan; render(); };
  const add = async items => { await api('/plan', { method: 'POST', body: { day, items } }); await reload(); };
  const addTemplate = async k => { await add(TEMPLATES[k].items.map(x => ({ ...x }))); msg.textContent = `Added ${TEMPLATES[k].label} to ${day}.`; };

  on(tabs, 'click', e => { const b = e.target.closest('[data-day]'); if (b) { day = b.dataset.day; render(); } });
  on(list, 'click', async e => {
    const b = e.target.closest('[data-del]'); if (!b) return;
    await api('/plan/' + b.dataset.del, { method: 'DELETE' }); await reload();
  });
  on(list, 'change', async e => {   // edit the weight inline
    if (!e.target.matches('input.w')) return;
    const weight = Math.max(0, +e.target.value || 0);
    await api('/plan/' + e.target.dataset.id, { method: 'PATCH', body: { weight } });
    const item = (plan[day] || []).find(x => String(x.id) === e.target.dataset.id);
    if (item) item.weight = weight;
  });
  on(form, 'submit', async e => {
    e.preventDefault();
    const f = new FormData(form), name = f.get('exercise').trim();
    if (!name) return;
    await add([{ name, sets: +f.get('sets'), reps: +f.get('reps'), weight: +f.get('weight') || 0 }]);
    form.reset(); form.exercise.focus();
  });
  $('#templates').innerHTML = Object.entries(TEMPLATES).map(([k, t]) => `<button type="button" class="mini" data-t="${k}">+ ${t.label}</button>`).join('');
  on($('#templates'), 'click', e => { const b = e.target.closest('[data-t]'); if (b) return addTemplate(b.dataset.t); });

  render();
  // Dashboard profile cards link here with ?template=...  -> add it to today, then clean the URL
  const t = new URLSearchParams(location.search).get('template');
  if (t && Object.hasOwn(TEMPLATES, t)) { history.replaceState(null, '', location.pathname); await addTemplate(t); }
}

/* ---------- Track ---------- */
async function initTrack() {
  const form = $('#log-form');
  form.date.value = todayStr();
  const [{ plan }, first] = await Promise.all([api('/plan'), api('/logs')]);
  let logs = first.logs;
  $('#ex-names').innerHTML = [...new Set(Object.values(plan).flat().map(e => e.name))].map(n => `<option value="${esc(n)}">`).join('');

  const render = () => {
    $('#track-summary').textContent = logs.length ? `${logs.length} logs · ${logs.reduce((s, l) => s + volume(l), 0).toLocaleString()} kg total volume.` : '';
    $('#log-body').innerHTML = logs.length ? logs.map(l =>
      `<tr><td>${l.date}</td><td>${esc(l.name)}</td><td>${l.sets} × ${l.reps}</td><td>${l.weight} kg</td><td>${volume(l).toLocaleString()}</td>` +
      `<td><button type="button" class="mini del" data-del="${l.id}">Delete</button></td></tr>`).join('')
      : '<tr><td colspan="6" class="empty">Nothing logged yet. Add your first workout above.</td></tr>';
  };

  on(form, 'submit', async e => {
    e.preventDefault();
    const f = new FormData(form), name = f.get('exercise').trim();
    if (!name) return;
    const { log } = await api('/logs', { method: 'POST', body: { date: f.get('date'), name, sets: +f.get('sets'), reps: +f.get('reps'), weight: +f.get('weight') || 0 } });
    logs = [log, ...logs].sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
    form.reset(); form.date.value = todayStr(); render();
  });
  on($('#log-body'), 'click', async e => {
    const b = e.target.closest('[data-del]'); if (!b) return;
    await api('/logs/' + b.dataset.del, { method: 'DELETE' });
    logs = logs.filter(l => String(l.id) !== b.dataset.del); render();
  });
  render();
}

/* ---------- Login / Register ---------- */
async function initLogin() {
  const form = $('#login-form'); let mode = 'login';
  fetch('/api/me').then(r => { if (r.ok) location.href = 'index.html'; }).catch(() => {});

  const setMode = m => {
    mode = m;
    $('#name-field').hidden = m === 'login';
    form.username.required = m === 'register';
    form.password.autocomplete = m === 'login' ? 'current-password' : 'new-password';
    $('#login-title').textContent = m === 'login' ? 'Welcome back' : 'Create account';
    $('#submit-btn').textContent = m === 'login' ? 'Log in' : 'Register';
    $('#toggle').textContent = m === 'login' ? 'New here? Create an account' : 'Have an account? Log in';
    $('#auth-error').textContent = '';
  };
  $('#toggle').addEventListener('click', () => setMode(mode === 'login' ? 'register' : 'login'));

  form.addEventListener('submit', async e => {
    e.preventDefault();
    const btn = $('#submit-btn'); btn.disabled = true; $('#auth-error').textContent = '';
    try {
      await api(mode === 'login' ? '/login' : '/register', { method: 'POST', body: { name: form.username.value, email: form.email.value, password: form.password.value } });
      location.href = 'index.html';
    } catch (err) { $('#auth-error').textContent = err.message; }
    finally { btn.disabled = false; }
  });
}

/* ---------- Start: every page except login requires a logged-in user ---------- */
async function boot() {
  const page = document.body.dataset.page;
  if (page === 'login') return initLogin();
  const { user } = await api('/me');
  $('.sidebar-title').textContent = `Hi, ${user.name}`;
  const nav = $('#nav-login');
  nav.textContent = 'Logout'; nav.href = '#';
  on(nav, 'click', async e => { e.preventDefault(); await api('/logout', { method: 'POST' }); location.href = 'LogIn.html'; });
  await ({ dashboard: initDashboard, plan: initPlan, track: initTrack })[page]?.();
}
boot().catch(fail);
