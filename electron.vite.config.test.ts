import { resolve } from 'node:path'
import { createServer } from 'vite'
import { expect, it } from 'vitest'
import config from './electron.vite.config'

it('transmet à React la signature des hooks du fil, y compris à travers la liste du chat', async () => {
  const serveur = await createServer({
    root: resolve('src/renderer'),
    configFile: false,
    envFile: false,
    plugins: config.renderer?.plugins,
    server: { middlewareMode: true, ws: false, watch: null, preTransformRequests: false },
    optimizeDeps: { noDiscovery: true, include: [] }
  })
  try {
    // Une signature appelée sans liaison locale tombe sur la fonction vide du préambule Vite.
    for (const [fichier, hook] of [
      ['fil-progressif.ts', 'useDebutProgressif'],
      ['chat-view-liste.tsx', 'useListeDesConversations']
    ]) {
      const module = await serveur.transformRequest('/src/components/' + fichier)
      expect(module?.code.includes('createSignatureFunctionForTransform'), fichier).toBe(true)
      expect(module?.code.includes('(' + hook + ', "'), fichier).toBe(true)
    }
  } finally {
    await serveur.close()
  }
})
