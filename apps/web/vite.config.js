import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

export default defineConfig(({ mode }) => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const { PORT = '3000' } = loadEnv(mode, root, 'PORT');
  // Docker Desktop can own the IPv4 loopback port alongside Node's IPv6 listener.
  const host = process.platform === 'win32' ? '[::1]' : '127.0.0.1';
  const target = 'http://' + host + ':' + PORT;
  return {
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
