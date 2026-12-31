// The online page saves itself in the browser on the first visit. The work is done in sw.js.
// Only over https: on a local test server it would keep answering for whatever runs there next.
import { toast } from '../web/ui.js'

if (globalThis.location?.protocol === 'https:' && navigator.serviceWorker) {
  addEventListener('load', async () => {
    try {
      const saved = await navigator.serviceWorker.register('sw.js')
      if (saved.active) return
      await navigator.serviceWorker.ready
      toast('KDTeX is saved in this browser. It now opens without internet too.', 7000)
    } catch { /* No room, or a private window. The page still works online. */ }
  })
}
