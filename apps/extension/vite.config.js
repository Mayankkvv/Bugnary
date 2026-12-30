import { defineConfig, loadEnv } from 'vite';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import manifest from './manifest.json' with { type: 'json' };

export default defineConfig(({ mode }) => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const port = Number(loadEnv(mode, root, 'PORT').PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid API port');
  const config = loadEnv(mode, root, 'EXTENSION_');
  function origin(value) {
    const url = new URL(value);
    if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost','127.0.0.1'].includes(url.hostname))) ||
        url.username || url.password || url.pathname !== '/' || url.search || url.hash || url.hostname.includes('*'))
      throw new Error('Expected an HTTPS origin or local development origin');
    return url.origin;
  }
  const api = origin(config.EXTENSION_API_URL || 'http://localhost:' + port);
  const web = origin(config.EXTENSION_WEB_URL || 'http://127.0.0.1:5173');
  return {
    define: { __API__: JSON.stringify(api), __WEB__: JSON.stringify(web) },
    plugins: [react(), {
      name: 'bugnary-manifest',
      generateBundle() {
        const url = new URL(api);
        const source = JSON.stringify({ ...manifest,
          host_permissions: [url.protocol + '//' + url.hostname + '/*'],
          content_security_policy: {
            extension_pages: "script-src 'self'; object-src 'none'; connect-src " + api + ' ' + api.replace(/^http/, 'ws'),
          },
        }, null, 2);
        this.emitFile({ type: 'asset', fileName: 'manifest.json', source });
      },
    }],
    test: { environment: 'jsdom' },
  };
});
