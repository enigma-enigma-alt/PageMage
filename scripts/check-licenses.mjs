// Fails if a production npm dependency uses a licence that is not
// compatible with closed-source distribution. Rust crates are checked by
// `cargo deny check licenses` (see src-tauri/deny.toml).
import { execSync } from 'node:child_process';

const ALLOWED = new Set([
  'MIT',
  'MIT-0',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  '0BSD',
  'Apache-2.0',
  'MPL-2.0',
  'OFL-1.1',
  'Unicode-3.0',
  'Unicode-DFS-2016',
  'Zlib',
  'CC0-1.0',
  'BlueOak-1.0.0',
  'Python-2.0',
  'CC-BY-4.0',
]);
// Dual licences are fine when at least one option is allowed (e.g. "MIT OR GPL-3.0").
function ok(expr) {
  const clean = String(expr).replace(/[()*]/g, '').trim();
  if (/ OR /i.test(clean)) return clean.split(/ OR /i).some((p) => ok(p));
  if (/ AND /i.test(clean)) return clean.split(/ AND /i).every((p) => ok(p));
  return ALLOWED.has(clean);
}
const json = execSync(
  'npx --no-install license-checker-rseidelsohn --production --json --excludePrivatePackages',
  {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  },
);
const pkgs = JSON.parse(json);
const bad = [];
for (const [name, info] of Object.entries(pkgs)) {
  const lic = Array.isArray(info.licenses) ? info.licenses.join(' OR ') : info.licenses;
  if (!ok(lic)) bad.push(`${name}: ${lic}`);
}
if (bad.length) {
  console.error('Disallowed licences found:\n' + bad.map((b) => '  - ' + b).join('\n'));
  process.exit(1);
}
console.log(`Licence check passed for ${Object.keys(pkgs).length} production npm packages.`);
