import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  empreinteDesSources,
  estUneSource,
  pluginInterfaceCompilee
} from './interface-compilee.mjs'

let racine
const fermetures = []
const ecrire = (chemin, contenu) => {
  mkdirSync(dirname(join(racine, chemin)), { recursive: true })
  writeFileSync(join(racine, chemin), contenu)
}

/** Une version compilée des sources actuelles, telle que `construire` la publie. */
async function publier(texte = 'compilée') {
  const empreinte = await empreinteDesSources(racine)
  const dossier = `.autowin-data/interface-compilee/${empreinte}`
  ecrire(`${dossier}/index.html`, `<html><head></head><body>${texte}</body></html>`)
  ecrire(`${dossier}/assets/index-abc.js`, 'const n = "@@AUTOWIN_BUILD_NUMBER@@"')
  ecrire(`${dossier}/assets/film.mp4`, '0123456789')
  ecrire(`${dossier}/manifeste.json`, JSON.stringify({ empreinte, exterieurs: [] }))
}

/** Le serveur de développement, réduit à ce que le greffon en utilise ; Vite répond « vite ». */
async function demarrer(options = {}) {
  const intergiciels = []
  const watcher = Object.assign(new EventEmitter(), { add: vi.fn() })
  const serveur = {
    config: { logger: { info: vi.fn() } },
    watcher,
    httpServer: new EventEmitter(),
    ws: { send: vi.fn() },
    transformRequest: vi.fn(async () => null),
    moduleGraph: {
      getModuleByUrl: async (url) => ({
        importedModules: new Set(url === '/src/main.tsx' ? [{ url: '/src/App.tsx' }] : [])
      })
    },
    middlewares: { use: (i) => intergiciels.push(i) }
  }
  await pluginInterfaceCompilee({
    racine,
    identite: { nombre: '42', sha: 'abc123' },
    active: true,
    construireVersion: async () => undefined,
    ...options
  }).configureServer(serveur)
  watcher.emit('ready')
  const http = createServer((q, r) => {
    const suivant = (i) =>
      intergiciels[i] ? intergiciels[i](q, r, () => suivant(i + 1)) : r.end('vite')
    suivant(0)
  })
  await new Promise((ok) => http.listen(0, '127.0.0.1', ok))
  fermetures.push(() => {
    serveur.httpServer.emit('close')
    http.close()
  })
  const lire = (chemin, headers) =>
    fetch(`http://127.0.0.1:${http.address().port}${chemin}`, { headers })
  return { serveur, lire, texte: async (chemin) => (await lire(chemin)).text() }
}

beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), 'interface-compilee-'))
  ecrire('src/renderer/src/main.tsx', 'un')
  ecrire('src/shared/partage.ts', 'un')
})
afterEach(() => {
  for (const fermer of fermetures.splice(0)) fermer()
  rmSync(racine, { recursive: true, force: true, maxRetries: 5 })
})

describe('interface compilée du mode dev', () => {
  it('la configuration du serveur de développement se charge avec le greffon', async () => {
    const { loadConfigFromFile } = await import('vite')
    const charge = await loadConfigFromFile(
      { command: 'serve', mode: 'development' },
      'electron.vite.config.ts'
    )
    const noms = charge.config.renderer.plugins.flat().map((greffon) => greffon.name)
    expect(noms).toContain('autowin:interface-compilee')
  }, 60_000)

  it('ouvre la version compilée quand elle correspond aux sources, au numéro de version actuel', async () => {
    await publier()
    const { texte } = await demarrer()
    const page = await texte('/?instance=test')
    expect(page).toContain('compilée')
    expect(page).toContain('/@vite/client')
    expect(await texte('/assets/index-abc.js')).toBe('const n = "42"')
    expect(await texte('/src/main.tsx')).toBe('vite')
  })

  it('n’ouvre jamais une version périmée : Vite sert la page', async () => {
    await publier()
    ecrire('src/shared/partage.ts', 'deux')
    expect(await (await demarrer()).texte('/')).toBe('vite')
  })

  it('le mode développement demandé écarte la version compilée', async () => {
    await publier()
    expect(await (await demarrer({ active: false })).texte('/')).toBe('vite')
  })

  it('une source modifiée recharge la page ouverte, une fois Vite prêt', async () => {
    await publier()
    const { serveur, texte } = await demarrer()
    await texte('/')
    ecrire('src/renderer/src/main.tsx', 'deux')
    serveur.watcher.emit('all', 'change', join(racine, 'src/renderer/src/main.tsx'))
    await vi.waitFor(() => expect(serveur.ws.send).toHaveBeenCalledOnce(), { timeout: 5_000 })
    expect(serveur.ws.send).toHaveBeenCalledWith({ type: 'full-reload', path: '*' })
    // Tous les modules, pas seulement le premier : sinon la page rechargée attend qu'ils se préparent.
    expect(serveur.transformRequest.mock.calls.flat()).toEqual(['/src/main.tsx', '/src/App.tsx'])
    expect(await texte('/')).toBe('vite')
  })

  it('un test modifié ne touche ni la page ni l’empreinte', async () => {
    await publier()
    const { serveur, texte } = await demarrer()
    ecrire('src/shared/partage.test.ts', 'x')
    serveur.watcher.emit('all', 'add', join(racine, 'src/shared/partage.test.ts'))
    expect(await texte('/')).toContain('compilée')
    expect(estUneSource('src/shared/partage.test.ts')).toBe(false)
  })

  it('construit en arrière-plan la version qui manque, puis la sert', async () => {
    const construireVersion = vi.fn(() => publier('neuve'))
    const { texte } = await demarrer({ construireVersion, calmeMs: 10 })
    await vi.waitFor(async () => expect(await texte('/')).toContain('neuve'), { timeout: 5_000 })
    expect(construireVersion).toHaveBeenCalledOnce()
  })

  it('une construction en échec est dite et ne tourne pas en boucle', async () => {
    const construireVersion = vi.fn(async () => 'cassé')
    const { serveur, texte } = await demarrer({ construireVersion, calmeMs: 5 })
    await vi.waitFor(() =>
      expect(serveur.config.logger.info).toHaveBeenCalledWith(expect.stringContaining('cassé'))
    )
    await new Promise((ok) => setTimeout(ok, 60))
    expect(construireVersion).toHaveBeenCalledOnce()
    expect(await texte('/')).toBe('vite')
  })

  it('des sources illisibles laissent Vite servir la page, sans arrêter le serveur', async () => {
    await publier()
    rmSync(join(racine, 'src/shared'), { recursive: true })
    expect(await (await demarrer()).texte('/')).toBe('vite')
  })

  it('sert une vidéo par morceaux et ne sort pas du dossier compilé', async () => {
    await publier()
    const { lire, texte } = await demarrer()
    const morceau = await lire('/assets/film.mp4', { range: 'bytes=2-4' })
    expect(morceau.status).toBe(206)
    expect(await morceau.text()).toBe('234')
    expect(await texte('/assets/%2e%2e%2fmanifeste.json')).toBe('vite')
  })
})
