// Local stand-in for the Supabase API gateway, used only by the tests.
//   /auth/v1/*        tiny GoTrue (password + refresh_token grants, JWT HS256)
//   /rest/v1/*        subset of PostgREST that Catat uses, executed on real Postgres with RLS
//                     (SET LOCAL ROLE + request.jwt.claims, responses built with json_agg like PostgREST)
//   /functions/v1/capture   the bundled Edge Function
//   everything else   static files from web/
import http from 'node:http';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize as normPath } from 'node:path';
import pg from 'pg';

export const JWT_SECRET = 'test-secret-test-secret-test-secret-1234';
const b64url = (buf) => Buffer.from(buf).toString('base64url');

export function signJwt(payload, secret = JWT_SECRET) {
  const head = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify(payload));
  const sig = createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}

function verifyJwt(token, secret = JWT_SECRET) {
  const parts = String(token).split('.');
  if (parts.length !== 3) return null;
  const sig = createHmac('sha256', secret).update(`${parts[0]}.${parts[1]}`).digest('base64url');
  if (sig !== parts[2]) return null;
  const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
  if (payload.exp && payload.exp < Date.now() / 1000) return 'expired';
  return payload;
}

export const ANON_KEY = signJwt({ role: 'anon', iss: 'test' });
export const SERVICE_KEY = signJwt({ role: 'service_role', iss: 'test' });

const IDENT = /^[a-z_][a-z0-9_]*$/;
const TABLES = new Set(['accounts', 'transactions', 'inbox', 'merchant_categories', 'capture_tokens']);
const RPCS = new Set(['account_balances']);
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };

function pgStatus(code) {
  if (code === '23505' || code === '23503') return 409;
  if (code === '42501') return 403;
  if (/^(23|22|P0)/.test(code)) return 400;
  if (code === '42883' || code === '42P01') return 404;
  return 500;
}

function parseFilters(params) {
  const where = [];
  const values = [];
  const add = (v) => { values.push(v); return `$${values.length}`; };
  for (const [col, raw] of params) {
    if (['select', 'order', 'limit', 'offset', 'on_conflict', 'columns'].includes(col)) continue;
    if (!IDENT.test(col)) throw Object.assign(new Error('bad column ' + col), { status: 400 });
    const dot = raw.indexOf('.');
    const op = raw.slice(0, dot);
    const val = raw.slice(dot + 1);
    const ops = { eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' };
    if (ops[op]) where.push(`${col} ${ops[op]} ${add(val)}`);
    else if (op === 'is' && val === 'null') where.push(`${col} is null`);
    else if (op === 'not.is' || raw.startsWith('not.is.null')) where.push(`${col} is not null`);
    else if (op === 'in') {
      const items = val.replace(/^\(|\)$/g, '').split(',').filter(Boolean).map((s) => s.replace(/^"|"$/g, ''));
      where.push(items.length ? `${col} in (${items.map(add).join(',')})` : 'false');
    } else throw Object.assign(new Error('unsupported op ' + raw), { status: 400 });
  }
  return { where: where.length ? 'where ' + where.join(' and ') : '', values, add };
}

function selectList(sel) {
  if (!sel || sel === '*') return '*';
  const cols = sel.split(',');
  for (const c of cols) if (!IDENT.test(c)) throw Object.assign(new Error('bad select'), { status: 400 });
  return cols.join(',');
}

function orderBy(order) {
  if (!order) return '';
  const parts = order.split(',').map((p) => {
    const [col, dir = 'asc', nulls] = p.split('.');
    if (!IDENT.test(col) || !['asc', 'desc'].includes(dir)) throw Object.assign(new Error('bad order'), { status: 400 });
    return `${col} ${dir}${nulls ? ' ' + nulls.replace('nulls', 'nulls ') : ''}`;
  });
  return 'order by ' + parts.join(', ');
}

export async function startGateway({ port = 0, database = 'catat', webRoot, captureModule, users = {} } = {}) {
  const pool = new pg.Pool({ host: '127.0.0.1', user: 'tester', password: 'tester', database, max: 8 });
  const refreshTokens = new Map(); // refresh → user
  const stats = { rest: 0, auth: 0, capture: 0, fail: false };
  let offline = false;

  function issue(user) {
    const now = Math.floor(Date.now() / 1000);
    const expiresIn = user.ttl ?? 3600;
    const access = signJwt({ sub: user.id, role: 'authenticated', email: user.email, exp: now + expiresIn, iat: now });
    const refresh = randomBytes(16).toString('hex');
    refreshTokens.set(refresh, user);
    return { access_token: access, token_type: 'bearer', expires_in: expiresIn, expires_at: now + expiresIn,
      refresh_token: refresh, user: { id: user.id, email: user.email, aud: 'authenticated', role: 'authenticated' } };
  }

  async function runAs(claims, sql, values) {
    const client = await pool.connect();
    try {
      await client.query('begin');
      await client.query(`set local role ${claims.role === 'service_role' ? 'service_role' : claims.role === 'authenticated' ? 'authenticated' : 'anon'}`);
      await client.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
      const res = await client.query(sql, values);
      await client.query('commit');
      return res;
    } catch (e) {
      await client.query('rollback').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }

  async function handleRest(req, res, url, body) {
    stats.rest += 1;
    const apikey = req.headers.apikey;
    if (!apikey) return send(res, 401, { message: 'No API key found in request' });
    const bearer = (req.headers.authorization || '').replace(/^Bearer /i, '') || apikey;
    const claims = verifyJwt(bearer);
    if (claims === 'expired') return send(res, 401, { code: 'PGRST301', message: 'JWT expired' });
    if (!claims) return send(res, 401, { code: 'PGRST301', message: 'Invalid JWT' });

    const path = url.pathname.replace(/^\/rest\/v1\//, '');
    const params = [...url.searchParams.entries()];
    const prefer = String(req.headers.prefer || '');
    const wantRows = prefer.includes('return=representation');
    try {
      if (path.startsWith('rpc/')) {
        const fn = path.slice(4);
        if (!RPCS.has(fn)) return send(res, 404, { message: 'no function' });
        const r = await runAs(claims, `select coalesce(json_agg(t), '[]'::json) as j from public.${fn}() t`, []);
        return send(res, 200, r.rows[0].j);
      }
      if (!TABLES.has(path)) return send(res, 404, { message: 'no table ' + path });
      const table = `public.${path}`;
      const q = new URLSearchParams(url.search);
      if (req.method === 'GET') {
        const f = parseFilters(params);
        const limit = q.get('limit') ? `limit ${Number(q.get('limit'))}` : '';
        const offset = q.get('offset') ? `offset ${Number(q.get('offset'))}` : '';
        const sql = `select coalesce(json_agg(t), '[]'::json) as j from (select ${selectList(q.get('select'))} from ${table} ${f.where} ${orderBy(q.get('order'))} ${limit} ${offset}) t`;
        const r = await runAs(claims, sql, f.values);
        return send(res, 200, r.rows[0].j);
      }
      if (req.method === 'POST') {
        const rows = Array.isArray(body) ? body : [body];
        if (!rows.length) return send(res, 201, []);
        const cols = Object.keys(rows[0]);
        const keyset = cols.slice().sort().join(',');
        if (rows.some((r) => Object.keys(r).sort().join(',') !== keyset)) {
          return send(res, 400, { code: 'PGRST102', message: 'All object keys must match' });
        }
        for (const c of cols) if (!IDENT.test(c)) throw Object.assign(new Error('bad column'), { status: 400 });
        const values = [];
        const tuples = rows.map((row) => '(' + cols.map((c) => {
          const v = row[c];
          values.push(v !== null && typeof v === 'object' ? JSON.stringify(v) : v);
          return `$${values.length}`;
        }).join(',') + ')');
        let conflict = '';
        if (prefer.includes('resolution=merge-duplicates')) {
          const target = (q.get('on_conflict') || 'id').split(',');
          const updates = cols.filter((c) => !target.includes(c)).map((c) => `${c} = excluded.${c}`);
          conflict = `on conflict (${target.join(',')}) do ${updates.length ? 'update set ' + updates.join(', ') : 'nothing'}`;
        } else if (prefer.includes('resolution=ignore-duplicates')) {
          const target = q.get('on_conflict');
          conflict = target ? `on conflict (${target.split(',').join(',')}) do nothing` : 'on conflict do nothing';
        }
        const sql = `with ins as (insert into ${table} (${cols.join(',')}) values ${tuples.join(',')} ${conflict} returning *)
                     select coalesce(json_agg(ins), '[]'::json) as j from ins`;
        const r = await runAs(claims, sql, values);
        return send(res, 201, wantRows ? r.rows[0].j : null);
      }
      if (req.method === 'PATCH') {
        const f = parseFilters(params);
        const sets = Object.entries(body || {}).map(([c, v]) => {
          if (!IDENT.test(c)) throw Object.assign(new Error('bad column'), { status: 400 });
          return `${c} = ${f.add(v !== null && typeof v === 'object' ? JSON.stringify(v) : v)}`;
        });
        if (!sets.length) return send(res, 400, { message: 'empty patch' });
        const sql = `with up as (update ${table} set ${sets.join(', ')} ${f.where} returning *)
                     select coalesce(json_agg(up), '[]'::json) as j from up`;
        const r = await runAs(claims, sql, f.values);
        return send(res, 200, wantRows ? r.rows[0].j : null);
      }
      if (req.method === 'DELETE') {
        const f = parseFilters(params);
        const sql = `with del as (delete from ${table} ${f.where} returning *)
                     select coalesce(json_agg(del), '[]'::json) as j from del`;
        const r = await runAs(claims, sql, f.values);
        return send(res, 200, wantRows ? r.rows[0].j : null);
      }
      return send(res, 405, { message: 'method' });
    } catch (e) {
      if (e.status) return send(res, e.status, { message: e.message });
      return send(res, pgStatus(e.code || ''), { code: e.code, message: e.message, details: e.detail || null, hint: e.hint || null });
    }
  }

  function handleAuth(req, res, url, body) {
    stats.auth += 1;
    if (!req.headers.apikey) return send(res, 401, { message: 'No API key' });
    const path = url.pathname.replace(/^\/auth\/v1\//, '');
    if (path === 'token' && url.searchParams.get('grant_type') === 'password') {
      const user = Object.values(users).find((u) => u.email === body.email && u.password === body.password);
      if (!user) return send(res, 400, { error: 'invalid_grant', error_description: 'Invalid login credentials', msg: 'Invalid login credentials' });
      return send(res, 200, issue(user));
    }
    if (path === 'token' && url.searchParams.get('grant_type') === 'refresh_token') {
      const user = refreshTokens.get(body.refresh_token);
      if (!user) return send(res, 400, { error: 'invalid_grant', error_description: 'Invalid Refresh Token' });
      refreshTokens.delete(body.refresh_token);
      return send(res, 200, issue(user));
    }
    if (path === 'settings') return send(res, 200, { external: { email: true }, disable_signup: true });
    if (path === 'logout') return send(res, 204, null);
    if (path === 'user') {
      const claims = verifyJwt((req.headers.authorization || '').replace(/^Bearer /i, ''));
      if (!claims || claims === 'expired') return send(res, 401, { message: 'invalid' });
      return send(res, 200, { id: claims.sub, email: claims.email });
    }
    return send(res, 404, { message: 'not found' });
  }

  function send(res, status, data) {
    const headers = { 'access-control-allow-origin': '*' };
    if (data === null || status === 204) { res.writeHead(status, headers); return res.end(); }
    headers['content-type'] = 'application/json';
    res.writeHead(status, headers);
    res.end(JSON.stringify(data));
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' });
      return res.end();
    }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString();
    const isApi = /^\/(rest|auth|functions)\/v1\//.test(url.pathname);
    if (isApi && offline) { res.destroy(); return undefined; }
    let body = null;
    try { body = raw && (req.headers['content-type'] || '').includes('json') ? JSON.parse(raw) : raw; } catch { body = raw; }
    try {
      if (url.pathname.startsWith('/rest/v1/')) return await handleRest(req, res, url, body);
      if (url.pathname.startsWith('/auth/v1/')) return handleAuth(req, res, url, body);
      if (url.pathname === '/functions/v1/capture') {
        stats.capture += 1;
        const request = new Request(`http://localhost${req.url}`, { method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : raw });
        const response = await captureModule.handleCapture(request, { SUPABASE_URL: base, SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY });
        res.writeHead(response.status, Object.fromEntries(response.headers));
        return res.end(await response.text());
      }
      if (!webRoot) return send(res, 404, { message: 'no web root' });
      let p = normPath(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
      if (p.endsWith('/')) p += 'index.html';
      const file = join(webRoot, p);
      const data = await readFile(file);
      res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
      return res.end(data);
    } catch (e) {
      if (e.code === 'ENOENT') return send(res, 404, { message: 'not found' });
      stats.fail = true;
      console.error('gateway error', e);
      return send(res, 500, { message: String(e) });
    }
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;

  async function resetDb() {
    const admin = new pg.Client({ host: '127.0.0.1', user: 'tester', password: 'tester', database });
    await admin.connect();
    await admin.query('truncate public.transactions, public.inbox, public.merchant_categories, public.capture_tokens, public.accounts cascade');
    await admin.query('delete from auth.users');
    for (const u of Object.values(users)) await admin.query('insert into auth.users (id, email) values ($1, $2)', [u.id, u.email]);
    await admin.end();
  }

  return {
    base, pool, stats, resetDb, issue,
    setOffline: (v) => { offline = v; },
    close: async () => { await new Promise((r) => server.close(r)); await pool.end(); },
  };
}

export const newUser = (email, password = 'rahasia123') => ({ id: randomUUID(), email, password });
