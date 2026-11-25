// https://nuxt.com/docs/api/configuration/nuxt-config
import tailwindcss from '@tailwindcss/vite'

export default defineNuxtConfig({
  compatibilityDate: '2026-11-01',
  devtools: { enabled: false },
  // The reader is fully client-side (pdf.js, IndexedDB, localStorage);
  // only /api/chat runs on the server.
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
    head: { title: 'PDF Reader' },
  },
  runtimeConfig: {
    // 'stub' (default) never calls a real LLM. See server/utils/llm.ts.
    llmMode: 'stub',
  },
  vite: {
    plugins: [tailwindcss()],
    optimizeDeps: { include: ['pdfjs-dist', 'pdfjs-dist/web/pdf_viewer.mjs', 'ai', '@ai-sdk/vue'] },
  },
})
