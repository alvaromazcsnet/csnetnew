import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// In development the web app runs on Vite (port 5173) and passes everything the server handles through to it.
// Start the server with PUBLIC_BASE_URL=http://localhost:5173 so sign-in returns here (see README).
const server = 'http://localhost:3000';
const passThrough = ['/api', '/signin', '/mcp', '/.well-known', '/authorize', '/token', '/register', '/revoke', '/health'];

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: Object.fromEntries(passThrough.map((path) => [path, { target: server, changeOrigin: false }])),
  },
  build: { sourcemap: true },
});
