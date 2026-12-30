import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

export default defineConfig(({ mode }) => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const PORT = loadEnv(mode, root, 'PORT').PORT || '3000';
  const api = loadEnv(mode, root, 'VITE_API_URL').VITE_API_URL;
  const url = api && new URL(api);
  if (url && (url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))))
    throw new Error('Invalid web API origin');
  // Docker Desktop can own the IPv4 loopback port alongside Node's IPv6 listener.
  const host = process.platform === 'win32' ? '[::1]' : '127.0.0.1';
  const target = 'http://' + host + ':' + PORT;
  return {
    define: { 'import.meta.env.VITE_API_URL': JSON.stringify(url?.origin || '') },
    plugins: [react()],
    server: {
      host: '127.0.0.1',
      strictPort: true,
      cors: false,
      proxy: { '/api': target, '/socket.io': { target, ws: true } },
    },
    test: { environment: 'jsdom' },
  };
});
