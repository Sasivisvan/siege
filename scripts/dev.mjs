#!/usr/bin/env node
// One-command start: Express API + Next.js client.
//
//   npm run dev            API on :5000, app on :3000 (uses server/.env if present)
//   npm run demo           same, but in-memory MongoDB + seeded demo data
//
// Ports: SERVER_PORT, CLIENT_PORT. Everything else is passed through.
import { spawn } from 'node:child_process';

const demo = process.argv.includes('--demo');
const prod = process.argv.includes('--prod');
const serverPort = process.env.SERVER_PORT || '5000';
const clientPort = process.env.CLIENT_PORT || '3000';
const publicBase = process.env.PUBLIC_BASE_URL || `http://localhost:${clientPort}`;

const shared = { ...process.env, NEXT_TELEMETRY_DISABLED: '1' };
const serverEnv = {
  ...shared,
  PORT: serverPort,
  PUBLIC_BASE_URL: publicBase,
  CORS_ORIGIN: process.env.CORS_ORIGIN || publicBase,
  ...(demo && { MONGODB_URI: 'memory', SEED_ON_START: 'true' }),
};
const clientEnv = { ...shared, API_PROXY_TARGET: `http://localhost:${serverPort}`, NEXT_PUBLIC_API_URL: '' };

const procs = [
  // demo uses 'start' (no file watching): a restart would wipe the in-memory database
  ['api', 'npm', ['run', prod || demo ? 'start' : 'dev', '-w', 'server'], serverEnv],
  ['web', 'npx', ['next', prod ? 'start' : 'dev', '-p', clientPort], { ...clientEnv, PWD: undefined }, 'client'],
].map(([name, cmd, args, env, cwd]) => {
  const p = spawn(cmd, args, { env, cwd: cwd ?? process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] });
  const tag = name === 'api' ? '\x1b[36m[api]\x1b[0m' : '\x1b[35m[web]\x1b[0m';
  const out = (chunk) => chunk.toString().split('\n').filter(Boolean).forEach((l) => console.log(`${tag} ${l}`));
  p.stdout.on('data', out);
  p.stderr.on('data', out);
  p.on('exit', (code) => {
    console.log(`${tag} exited (${code})`);
    shutdown();
  });
  return p;
});

console.log(`SIEGE ${demo ? 'demo' : 'dev'}: app http://localhost:${clientPort}  api http://localhost:${serverPort}/api/health`);

let stopping = false;
function shutdown() {
  if (stopping) return;
  stopping = true;
  for (const p of procs) if (p.exitCode === null) p.kill('SIGTERM');
  setTimeout(() => process.exit(0), 1500);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
