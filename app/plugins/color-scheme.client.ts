// The app's own styles follow prefers-color-scheme; shadcn-vue components
// switch on a `.dark` class instead. Keep the class in sync with the OS.
export default defineNuxtPlugin(() => {
  const media = window.matchMedia('(prefers-color-scheme: dark)')
  const apply = () => document.documentElement.classList.toggle('dark', media.matches)
  apply()
  media.addEventListener('change', apply)
})
