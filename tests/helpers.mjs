import { startGateway, newUser, ANON_KEY, SERVICE_KEY } from './local/gateway.mjs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export { ANON_KEY, SERVICE_KEY, newUser };
export const ROOT = fileURLToPath(new URL('../', import.meta.url));

export async function setup() {
  execFileSync('node', ['tools/build-edge.mjs'], { cwd: ROOT });
  const captureModule = await import(new URL('./.build/capture.mjs?' + Date.now(), import.meta.url));
  const users = { a: newUser('a@test.dev'), b: newUser('b@test.dev') };
  const gw = await startGateway({ webRoot: ROOT + 'web', captureModule, users });
  await gw.resetDb();
  const tokens = { a: gw.issue(users.a).access_token, b: gw.issue(users.b).access_token };

  /** PostgREST call as a user ('a' | 'b'), 'anon' or 'service'. */
  async function rest(who, method, path, body, prefer = 'return=representation') {
    const auth = who === 'anon' ? ANON_KEY : who === 'service' ? SERVICE_KEY : tokens[who];
    const res = await fetch(`${gw.base}/rest/v1/${path}`, {
      method,
      headers: { apikey: ANON_KEY, authorization: `Bearer ${auth}`, 'content-type': 'application/json', prefer },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, data: text ? JSON.parse(text) : null };
  }

  async function capture(token, body, contentType = 'application/json') {
    const res = await fetch(`${gw.base}/functions/v1/capture`, {
      method: 'POST',
      headers: { 'x-catat-token': token, 'content-type': contentType },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
    return { status: res.status, text: await res.text() };
  }

  return { gw, users, tokens, rest, capture };
}

export async function sha256Hex(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
