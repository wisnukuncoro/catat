// Starts the local gateway for browser tests: node tests/local/serve.mjs [port]
// Prints one JSON line: { base, anonKey, users } and keeps running. Control via stdin:
//   "offline" / "online"  → simulate network loss for API calls
//   "reset"               → truncate all data
import { startGateway, ANON_KEY, newUser } from './gateway.mjs';
import { execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
execFileSync('node', ['tools/build-edge.mjs'], { cwd: ROOT });
const captureModule = await import(new URL('../.build/capture.mjs', import.meta.url));
const users = {
  a: { ...newUser('wisnu@test.dev', 'rahasia123') },
  b: { ...newUser('lain@test.dev', 'rahasia456') },
  short: { ...newUser('short@test.dev', 'rahasia789'), ttl: 70 }, // token expires 10s after the 60s refresh margin
};
const gw = await startGateway({ port: Number(process.argv[2] || 0), webRoot: ROOT + 'web', captureModule, users });
await gw.resetDb();
console.log(JSON.stringify({ base: gw.base, anonKey: ANON_KEY, users }));

const rl = createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  const cmd = line.trim();
  if (cmd === 'offline') gw.setOffline(true);
  else if (cmd === 'online') gw.setOffline(false);
  else if (cmd === 'reset') await gw.resetDb();
  else if (cmd === 'stats') { console.log(JSON.stringify(gw.stats)); return; }
  console.log('ok ' + cmd);
});
rl.on('close', async () => { await gw.close(); process.exit(0); });
