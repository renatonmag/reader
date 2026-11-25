import { readAuthEnv } from '../utils/env'

// Fail at boot, not on the first request, when F1's env vars are missing.
export default defineNitroPlugin(() => {
  readAuthEnv()
})
