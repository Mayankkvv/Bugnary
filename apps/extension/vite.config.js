import { defineConfig, loadEnv } from 'vite';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import manifest from './manifest.json' with { type: 'json' };

export default defineConfig(({ mode }) => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const port = Number(loadEnv(mode, root, 'PORT').PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid API port');
  const api = 'http://localhost:' + port;
  return {
    define: { __API__: JSON.stringify(api), __WEB__: JSON.stringify('http://127.0.0.1:5173') },
    plugins: [react(), {
      name: 'bugnary-manifest',
      generateBundle() {
        const source = JSON.stringify(manifest, null, 2).replaceAll('localhost:3000', 'localhost:' + port);
        this.emitFile({ type: 'asset', fileName: 'manifest.json', source });
      },
    }],
    test: { environment: 'jsdom' },
  };
});
