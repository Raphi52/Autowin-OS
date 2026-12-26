import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer } from 'vite'
import { afterAll, expect, it, vi } from 'vitest'
import { configuration as config } from './electron.vite.config'

// Sans dossier à lui, ce serveur écrivait son cache dans `node_modules/.vite`, que les copies de travail
// partagent avec l'app ouverte : ses diagrammes ne se chargeaient plus (2026-12-25).
const cacheDuTest = mkdtempSync(join(tmpdir(), 'aos-vite-'))
afterAll(() => rmSync(cacheDuTest, { recursive: true, force: true }))

it('transmet à React la signature des hooks du fil, y compris à travers la liste du chat', async () => {
  const serveur = await createServer({
    root: resolve('src/renderer'),
    configFile: false,
    envFile: false,
    cacheDir: join(cacheDuTest, 'node_modules/.vite'),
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

it('range le cache de Vite dans la copie qui sert la page, jamais dans le node_modules partagé', async () => {
  const cacheDepuis = async (racine: string): Promise<string> => {
    vi.resetModules()
    const dossier = vi.spyOn(process, 'cwd').mockReturnValue(racine)
    try {
      const { configuration } = await import('./electron.vite.config')
      return String(configuration.renderer?.cacheDir).replaceAll('\\', '/')
    } finally {
      dossier.mockRestore()
    }
  }
  const [une, autre] = [resolve('copie-une'), resolve('copie-autre')]
  const caches = [await cacheDepuis(une), await cacheDepuis(autre)]
  expect(caches[0]).not.toBe(caches[1])
  expect(caches[0].startsWith(une.replaceAll('\\', '/') + '/')).toBe(true)
  expect(caches[0].startsWith(une.replaceAll('\\', '/') + '/node_modules/')).toBe(false)
  // Le greffon React reconnaît les dépendances à ce mot dans leur chemin.
  expect(caches[0]).toContain('/node_modules/')
})
