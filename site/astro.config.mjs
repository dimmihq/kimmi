/*
 * trykimmi.com: the landing page. Astro, fully static, no JavaScript beyond
 * the few lines that start an animation when its block scrolls in. The
 * design tokens are the dashboard's own (web/src/styles.css), so the site
 * and the product look the same.
 */
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://trykimmi.com',
  server: { host: 'localhost', port: 5230 },
  vite: { plugins: [tailwindcss()] },
});
