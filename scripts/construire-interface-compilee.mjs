/**
 * CONSTRUIT L'INTERFACE COMPILÉE que le mode dev ouvre au démarrage (`interface-compilee.mjs`), à partir des sources actuelles.
 *
 * Usage : node scripts/construire-interface-compilee.mjs      (depuis la racine du dépôt)
 *
 * Fichier SÉPARÉ du greffon : `electron.vite.config.ts` embarque le greffon et ce script charge cette
 * configuration. Réunis, le point d'entrée se rejouait à chaque chargement et la construction se
 * relançait sans fin.
 */
import { existsSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { constants, setPriority } from 'node:os'
import { join, relative } from 'node:path'
import {
  DOSSIER,
  MANIFESTE,
  MODE_COMPILE,
  REPERES,
  VERSIONS_GARDEES,
  empreinteDesSources,
  enBarres,
  estUneSource,
  versions
} from './interface-compilee.mjs'

/**
 * Construit la version compilée. Rien n'est publié si une source a changé en cours de route : la version
 * porterait l'empreinte d'un contenu qu'elle n'a pas.
 */
async function construire(racine) {
  process.env.NODE_ENV = 'production'
  const { build, loadConfigFromFile } = await import('vite')
  const charge = await loadConfigFromFile(
    { command: 'build', mode: MODE_COMPILE },
    join(racine, 'electron.vite.config.ts'),
    racine
  )
  const { renderer } = charge.config
  const base = join(racine, DOSSIER)
  const chantier = join(base, `chantier-${process.pid}`)
  const avant = await empreinteDesSources(racine)
  const exterieurs = new Set()
  try {
    await build({
      ...renderer,
      configFile: false,
      root: join(racine, 'src/renderer'),
      base: './',
      mode: MODE_COMPILE,
      logLevel: 'warn',
      envPrefix: ['RENDERER_VITE_', 'VITE_'],
      define: {
        ...renderer.define,
        ...Object.fromEntries(Object.entries(REPERES).map(([nom, v]) => [nom, JSON.stringify(v)]))
      },
      build: {
        outDir: chantier,
        emptyOutDir: true,
        target: 'esnext',
        minify: false,
        modulePreload: { polyfill: false },
        reportCompressedSize: false
      },
      plugins: [
        ...renderer.plugins,
        {
          name: 'autowin:sources-exterieures',
          generateBundle() {
            for (const id of [...this.getModuleIds(), ...this.getWatchFiles()]) {
              const chemin = enBarres(relative(racine, id.split('?')[0]))
              if (/^\.\.|^[a-z]:|\0|(^|\/)node_modules\//iu.test(chemin)) continue
              if (!estUneSource(chemin) && existsSync(join(racine, chemin))) exterieurs.add(chemin)
            }
          }
        }
      ]
    })
    if (avant !== (await empreinteDesSources(racine))) return { publiee: false }
    const liste = [...exterieurs].sort()
    const empreinte = await empreinteDesSources(racine, liste)
    await writeFile(
      join(chantier, MANIFESTE),
      JSON.stringify({ empreinte, exterieurs: liste }, null, 1)
    )
    const cible = join(base, empreinte)
    // Déjà publiée par une construction simultanée : même empreinte, même contenu.
    if (!existsSync(join(cible, MANIFESTE))) await rename(chantier, cible)
    for (const ancienne of (await versions(racine)).slice(VERSIONS_GARDEES))
      await rm(ancienne.dossier, { recursive: true, force: true })
    return { publiee: true, empreinte, exterieurs: liste }
  } finally {
    await rm(chantier, { recursive: true, force: true })
  }
}

// L'app passe d'abord : la construction ne prend que le processeur libre.
setPriority(constants.priority.PRIORITY_BELOW_NORMAL)
await mkdir(join(process.cwd(), DOSSIER), { recursive: true })
const { publiee, empreinte } = await construire(process.cwd())
console.log(
  publiee ? `version compilée ${empreinte}` : 'une source a changé pendant la construction : rien'
)
