import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { index: 'src/index.tsx' },
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  clean: true,
  target: 'es2020',
  external: ['react', '@dimmi/kimmi-browser'],
  // Everything here runs in the browser: the directive lets a Next.js server component import it as is.
  banner: { js: "'use client';" },
});
