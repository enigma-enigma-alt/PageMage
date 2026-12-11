// Fails if application code adds network access. PageMage must stay 100% offline.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const problems = [];

function walk(dir, exts, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, exts, out);
    else if (exts.some((e) => name.endsWith(e))) out.push(p);
  }
  return out;
}

// 1. Frontend source: no network APIs or remote URLs.
const tsBanned = [
  [/\bfetch\s*\(/, 'fetch()'],
  [/\bXMLHttpRequest\b/, 'XMLHttpRequest'],
  [/\bnew\s+WebSocket\b/, 'WebSocket'],
  [/\bEventSource\b/, 'EventSource'],
  [/navigator\.sendBeacon/, 'sendBeacon'],
  [/@tauri-apps\/plugin-(http|updater|websocket|upload)/, 'Tauri network plugin'],
  [/from\s+['"](axios|node-fetch|ky|got|superagent)['"]/, 'HTTP client library'],
  [
    /['"`]https?:\/\/(?!schemas\.openxmlformats\.org|schemas\.microsoft\.com|purl\.org|www\.w3\.org|ns\.adobe\.com|example\.com)/,
    'remote URL',
  ],
];
for (const f of walk(join(root, 'src'), ['.ts', '.tsx'])) {
  if (f.endsWith('.test.ts') || f.endsWith('.test.tsx')) continue;
  const lines = readFileSync(f, 'utf8').split('\n');
  lines.forEach((line, i) => {
    if (/^\s*(\/\/|\*)/.test(line)) return;
    for (const [re, what] of tsBanned) {
      if (re.test(line)) problems.push(`${relative(root, f)}:${i + 1}: ${what}`);
    }
  });
}

// 2. Rust backend: no networking crates.
const cargo = readFileSync(join(root, 'src-tauri', 'Cargo.toml'), 'utf8');
for (const crate of [
  'reqwest',
  'hyper',
  'ureq',
  'surf',
  'isahc',
  'curl',
  'tauri-plugin-http',
  'tauri-plugin-updater',
  'tauri-plugin-websocket',
  'tungstenite',
  'tokio-tungstenite',
]) {
  if (new RegExp(`^\\s*${crate}\\s*=`, 'm').test(cargo))
    problems.push(`src-tauri/Cargo.toml: network crate "${crate}"`);
}
for (const f of walk(join(root, 'src-tauri', 'src'), ['.rs'])) {
  const text = readFileSync(f, 'utf8');
  if (/std::net::|TcpStream|UdpSocket/.test(text))
    problems.push(`${relative(root, f)}: std::net usage`);
}

// 3. Tauri config: strict CSP, no remote connections, no updater.
const conf = JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
const csp = conf.app?.security?.csp;
const connect = typeof csp === 'object' ? (csp['connect-src'] ?? '') : String(csp ?? '');
if (!csp) problems.push('tauri.conf.json: CSP missing');
if (/https?:\/\/(?!ipc\.localhost)/.test(connect))
  problems.push('tauri.conf.json: CSP allows remote connect-src');
if (conf.plugins?.updater) problems.push('tauri.conf.json: updater configured');
const caps = readFileSync(join(root, 'src-tauri', 'capabilities', 'default.json'), 'utf8');
if (/\b(http|updater|websocket|shell):/.test(caps))
  problems.push('capabilities: network/shell permission granted');

if (problems.length) {
  console.error('Offline check failed:\n' + problems.map((p) => '  - ' + p).join('\n'));
  process.exit(1);
}
console.log('Offline check passed: no network APIs, crates, permissions or remote CSP sources.');
