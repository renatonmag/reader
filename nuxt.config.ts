// https://nuxt.com/docs/api/configuration/nuxt-config
import tailwindcss from '@tailwindcss/vite'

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
  },
  vite: {
    plugins: [tailwindcss()],
    optimizeDeps: { include: ['pdfjs-dist', 'pdfjs-dist/web/pdf_viewer.mjs', 'ai', '@ai-sdk/vue'] },
  },
})
