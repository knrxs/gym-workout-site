/* Gym Workout API: a Cloudflare Worker backed by a D1 database.
   The static pages in /public are served by Cloudflare; only /api/* runs this code. */

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const SESSION_MS = 7 * 24 * 60 * 60 * 1000;   // login lasts 7 days
const MAX_PLAN_ITEMS = 200, MAX_LOGS = 5000;  // per-user caps so nobody can fill the database
const enc = new TextEncoder();

/* ---------- small helpers ---------- */
const SEC = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'Cache-Control': 'no-store' };
const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...SEC, ...extra } });

const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const fromHex = h => Uint8Array.from(h.match(/../g) || [], b => parseInt(b, 16));
const randomHex = n => hex(crypto.getRandomValues(new Uint8Array(n)));
const sha256 = async s => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const num = (v, min, max) => (typeof v === 'number' && v >= min && v <= max ? v : null);

async function readJson(req) {
  if (!(req.headers.get('Content-Type') || '').startsWith('application/json')) return null;
  const text = await req.text();
  if (text.length > 20000) return null;
  try { return JSON.parse(text); } catch { return null; }
}

function cleanItem(o) {
  const name = typeof o?.name === 'string' ? o.name.trim() : '';
  const sets = num(o?.sets, 1, 100), reps = num(o?.reps, 1, 1000), weight = num(o?.weight ?? 0, 0, 2000);
  if (!name || name.length > 60 || sets === null || reps === null || weight === null) return null;
  return { name, sets: Math.round(sets), reps: Math.round(reps), weight };
}

/* ---------- passwords: salted PBKDF2-SHA256 (WebCrypto) ---------- */
// 100,000 is the maximum Cloudflare allows. The count is stored inside each hash,
// so you can change PBKDF2_ITERATIONS later without breaking existing accounts.
const iterationsFor = env => Math.min(100000, Math.max(10000, parseInt(env.PBKDF2_ITERATIONS) || 100000));

async function derive(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256));
}
async function hashPassword(password, env) {
  const iter = iterationsFor(env), salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${iter}$${hex(salt)}$${hex(await derive(password, salt, iter))}`;
}
function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}
async function verifyPassword(password, stored, env) {
  const [alg, iter, salt, hash] = String(stored || '').split('$');
  if (alg !== 'pbkdf2') { await derive(password, new Uint8Array(16), iterationsFor(env)); return false; } // same work for unknown emails
  return timingSafeEqual(await derive(password, fromHex(salt), +iter), fromHex(hash));
}

/* ---------- sessions: random token in an HttpOnly cookie; only its SHA-256 is stored ---------- */
const sessionCookie = (value, seconds) => `gym_session=${value}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${seconds}`;
const getCookie = (req, name) => (req.headers.get('Cookie') || '').split(/;\s*/).map(c => c.split('=')).find(([k]) => k === name)?.[1];

async function startSession(env, user, status = 200) {
  const token = randomHex(32);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(Date.now()),
    env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?,?,?)').bind(await sha256(token), user.id, Date.now() + SESSION_MS)
  ]);
  return json({ user }, status, { 'Set-Cookie': sessionCookie(token, SESSION_MS / 1000) });
}
async function getUser(req, env) {
  const token = getCookie(req, 'gym_session');
  if (!token) return null;
  return env.DB.prepare('SELECT u.id, u.name, u.email FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?')
    .bind(await sha256(token), Date.now()).first();
}

/* ---------- brute-force protection (15-minute windows, stored in D1) ---------- */
async function throttled(env, key, max) {
  const now = Date.now(), WINDOW = 15 * 60 * 1000;
  const r = await env.DB.prepare('SELECT count, window_start FROM attempts WHERE key = ?').bind(key).first();
  if (!r || now - r.window_start > WINDOW) {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM attempts WHERE window_start < ?').bind(now - WINDOW),
      env.DB.prepare('INSERT OR REPLACE INTO attempts (key, count, window_start) VALUES (?,?,?)').bind(key, 1, now)
    ]);
    return false;
  }
  await env.DB.prepare('UPDATE attempts SET count = count + 1 WHERE key = ?').bind(key).run();
  return r.count + 1 > max;
}
const TOO_MANY = () => json({ error: 'Too many attempts. Try again in 15 minutes.' }, 429);

/* ---------- auth routes ---------- */
async function register(req, env) {
  const ip = req.headers.get('CF-Connecting-IP') || 'local';
  if (await throttled(env, `reg:${ip}`, 10) || await throttled(env, `ip:${ip}`, 60)) return TOO_MANY();
  const b = await readJson(req);
  const name = typeof b?.name === 'string' ? b.name.trim() : '';
  const email = typeof b?.email === 'string' ? b.email.trim().toLowerCase() : '';
  const password = typeof b?.password === 'string' ? b.password : '';
  if (!name || name.length > 40) return json({ error: 'Enter a name (max 40 characters).' }, 400);
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: 'Enter a valid email.' }, 400);
  if (password.length < 8 || password.length > 128) return json({ error: 'Password must be 8 to 128 characters.' }, 400);
  const hash = await hashPassword(password, env);
  try {
    const r = await env.DB.prepare('INSERT INTO users (name, email, password_hash, created_at) VALUES (?,?,?,?)').bind(name, email, hash, Date.now()).run();
    return startSession(env, { id: r.meta.last_row_id, name, email }, 201);
  } catch (e) {
    if (String(e).includes('UNIQUE')) return json({ error: 'That email is already registered.' }, 409);
    throw e;
  }
}

async function login(req, env) {
  const ip = req.headers.get('CF-Connecting-IP') || 'local';
  const b = await readJson(req);
  const email = typeof b?.email === 'string' ? b.email.trim().toLowerCase().slice(0, 254) : '';
  const password = typeof b?.password === 'string' ? b.password.slice(0, 128) : '';
  const key = `login:${ip}:${email}`;
  if (await throttled(env, key, 8) || await throttled(env, `ip:${ip}`, 60)) return TOO_MANY();
  const row = await env.DB.prepare('SELECT id, name, email, password_hash FROM users WHERE email = ?').bind(email).first();
  const ok = await verifyPassword(password, row?.password_hash, env);
  if (!row || !ok) return json({ error: 'Incorrect email or password.' }, 401);
  await env.DB.prepare('DELETE FROM attempts WHERE key = ?').bind(key).run();
  return startSession(env, { id: row.id, name: row.name, email: row.email });
}

async function logout(req, env) {
  const token = getCookie(req, 'gym_session');
  if (token) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256(token)).run();
  return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie('', 0) });
}

/* ---------- router ---------- */
async function route(req, env) {
  const url = new URL(req.url), path = url.pathname, m = req.method;
  if (!path.startsWith('/api/')) return env.ASSETS.fetch(req);

  // CSRF defence (on top of SameSite=Strict cookies): writes must come from our own origin
  if (m !== 'GET' && m !== 'HEAD') {
    const origin = req.headers.get('Origin');
    if (origin && origin !== url.origin) return json({ error: 'Forbidden' }, 403);
  }

  if (path === '/api/register' && m === 'POST') return register(req, env);
  if (path === '/api/login' && m === 'POST') return login(req, env);
  if (path === '/api/logout' && m === 'POST') return logout(req, env);

  const user = await getUser(req, env);
  if (!user) return json({ error: 'Not logged in' }, 401);
  if (path === '/api/me' && m === 'GET') return json({ user });

  // Every query below is parameterised and filtered by user_id, so users only ever see their own rows.
  if (path === '/api/plan' && m === 'GET') {
    const { results } = await env.DB.prepare('SELECT id, day, name, sets, reps, weight FROM plan_items WHERE user_id = ? ORDER BY id').bind(user.id).all();
    const plan = {};
    for (const r of results) (plan[r.day] ||= []).push({ id: r.id, name: r.name, sets: r.sets, reps: r.reps, weight: r.weight });
    return json({ plan });
  }
  if (path === '/api/plan' && m === 'POST') {
    const b = await readJson(req);
    const items = Array.isArray(b?.items) ? b.items.slice(0, 21).map(cleanItem) : [];
    if (!DAYS.includes(b?.day) || !items.length || items.length > 20 || items.includes(null)) return json({ error: 'Invalid exercise.' }, 400);
    const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM plan_items WHERE user_id = ?').bind(user.id).first();
    if (n + items.length > MAX_PLAN_ITEMS) return json({ error: 'Your plan is full.' }, 400);
    await env.DB.batch(items.map(i => env.DB.prepare('INSERT INTO plan_items (user_id, day, name, sets, reps, weight) VALUES (?,?,?,?,?,?)').bind(user.id, b.day, i.name, i.sets, i.reps, i.weight)));
    return json({ ok: true }, 201);
  }

  if (path === '/api/logs' && m === 'GET') {
    const { results } = await env.DB.prepare('SELECT id, date, name, sets, reps, weight FROM logs WHERE user_id = ? ORDER BY date DESC, id DESC LIMIT 1000').bind(user.id).all();
    return json({ logs: results });
  }
  if (path === '/api/logs' && m === 'POST') {
    const b = await readJson(req);
    const it = cleanItem(b);
    const date = typeof b?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.date) && b.date >= '2000-01-01' && b.date <= '2100-12-31' && !isNaN(Date.parse(b.date)) ? b.date : null;
    if (!it || !date) return json({ error: 'Invalid workout entry.' }, 400);
    const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM logs WHERE user_id = ?').bind(user.id).first();
    if (n >= MAX_LOGS) return json({ error: 'Log limit reached.' }, 400);
    const r = await env.DB.prepare('INSERT INTO logs (user_id, date, name, sets, reps, weight) VALUES (?,?,?,?,?,?)').bind(user.id, date, it.name, it.sets, it.reps, it.weight).run();
    return json({ log: { id: r.meta.last_row_id, date, ...it } }, 201);
  }

  const idm = path.match(/^\/api\/(plan|logs)\/(\d{1,15})$/);
  if (idm) {
    const table = idm[1] === 'plan' ? 'plan_items' : 'logs', id = +idm[2];
    if (m === 'DELETE') {
      await env.DB.prepare(`DELETE FROM ${table} WHERE id = ? AND user_id = ?`).bind(id, user.id).run();
      return json({ ok: true });
    }
    if (m === 'PATCH' && table === 'plan_items') {
      const w = num((await readJson(req))?.weight, 0, 2000);
      if (w === null) return json({ error: 'Invalid weight.' }, 400);
      await env.DB.prepare('UPDATE plan_items SET weight = ? WHERE id = ? AND user_id = ?').bind(w, id, user.id).run();
      return json({ ok: true });
    }
  }
  return json({ error: 'Not found' }, 404);
}

export default {
  async fetch(req, env) {
    try { return await route(req, env); }
    catch (e) { console.error(e); return json({ error: 'Server error' }, 500); }
  }
};
