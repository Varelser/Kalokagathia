// U3-1 gate G1 only: the project config with the dependency cache
// kept inside this isolated copy (node_modules is a shared link) and
// a dedicated loopback port.
import { defineConfig, mergeConfig } from 'vite';
import base from './vite.config';

export default defineConfig((env) => {
  const resolved = typeof base === 'function' ? base(env) : base;
  return mergeConfig(resolved, {
    cacheDir: '.vite-g1-cache',
    server: { port: 3131, host: '127.0.0.1', strictPort: true },
  });
});
