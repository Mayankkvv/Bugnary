import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

export default defineConfig(({ mode }) => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const { PORT = '3000' } = loadEnv(mode, root, 'PORT');
  const target = 'http://127.0.0.1:' + PORT;
  return {
    plugins: [react()],
    server: {
      host: '127.0.0.1',
      proxy: { '/api': target, '/socket.io': { target, ws: true } },
    },
    test: { environment: 'jsdom' },
  };
});
