import assert from 'node:assert/strict';
import { build } from 'vite';

// Build in memory with reserved example origins. No calls to these hosts.
process.env.EXTENSION_API_URL = 'https://api.example.org:8443';
process.env.EXTENSION_WEB_URL = 'https://web.example.org';
const compile = () => build({ root: 'apps/extension', logLevel: 'silent', build: { write: false } });
const { output } = await compile();
const manifest = JSON.parse(output.find(file => file.fileName === 'manifest.json').source);
assert.deepEqual(manifest.host_permissions, ['https://api.example.org/*']);
assert.deepEqual(manifest.permissions, ['sidePanel', 'storage']);
assert.equal(manifest.content_scripts, undefined);
assert.match(manifest.content_security_policy.extension_pages,
  /connect-src https:\/\/api\.example\.org:8443 wss:\/\/api\.example\.org:8443$/);
const bundle = output.map(file => file.code).join('');
assert.ok(bundle.includes(process.env.EXTENSION_WEB_URL) && bundle.includes(process.env.EXTENSION_API_URL));
console.log('PASS extension origin, permissions, CSP and bundle');
for (const value of ['http://api.example.org', 'https://*.example.org', 'https://api.example.org/path']) {
  process.env.EXTENSION_API_URL = value;
  await assert.rejects(compile, /Expected an HTTPS origin/);
}
console.log('PASS reject insecure, wildcard and path-based extension origins');
