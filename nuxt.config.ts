// https://nuxt.com/docs/api/configuration/nuxt-config
import { readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'

// The PDF worker (server/utils/ingest/pdf-reader.ts) imports pdf.js by path
// at runtime, and pdf.js reads its CMaps and standard fonts from disk, so
// none of it is seen by the build's file tracing. List them explicitly.
const pdfjsRoot = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))
const pdfjsRuntimeFiles = [
  'legacy/build/pdf.mjs',
  'legacy/build/pdf.worker.mjs',
  ...['cmaps', 'standard_fonts'].flatMap((dir) => readdirSync(path.join(pdfjsRoot, dir)).map((f) => `${dir}/${f}`)),
].map((f) => path.join(pdfjsRoot, f))

export default defineNuxtConfig({
  compatibilityDate: '2026-11-01',
  devtools: { enabled: false },
  // A client-side SPA: the server serves the shell and /api only.
  ssr: false,
  modules: ['shadcn-nuxt'],
  // Only .vue files are components: the ai-elements folders also hold index.ts barrels.
  components: [{ path: '~/components', extensions: ['vue'] }],
  shadcn: {
    // Components are used as <Button>, not <UiButton>.
    prefix: '',
    componentDir: '@/components/ui',
  },
  // Tailwind first, so the app's own styles in main.css win over its resets.
  css: ['~/assets/css/tailwind.css', '~/assets/main.css'],
  app: {
    head: { title: 'LLM Wiki' },
  },
  runtimeConfig: {
    // 'stub' (default) never calls a real LLM. See server/utils/llm.ts.
    llmMode: 'stub',
  },
  nitro: {
    // Wiki templates (server/templates/<id>/…), read with useStorage('assets:templates').
    serverAssets: [{ baseName: 'templates', dir: './templates' }],
    externals: { traceInclude: pdfjsRuntimeFiles },
  },
  vite: {
    plugins: [tailwindcss()],
    optimizeDeps: { include: ['pdfjs-dist', 'pdfjs-dist/web/pdf_viewer.mjs', 'ai', '@ai-sdk/vue'] },
  },
})
