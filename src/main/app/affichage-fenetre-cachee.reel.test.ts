import { writeFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'vite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  dossierDeSonde,
  jouerSonde,
  optionsDeLApp,
  optionsSansPriorite,
  rangerLesSondes
} from './sonde-electron.test-helpers'

/**
 * LE CHAT S'AFFICHE SANS ATTENDRE, FENÊTRE CACHÉE ET PROCESSEUR PRIS — le vrai `ChatMessageRow`
 * dans un vrai Electron jamais montré.
 *
 * Reléguée en priorité « inactive », la page n'obtient plus rien d'un cœur saturé : un message qui
 * demande une fraction de seconde de calcul s'affiche quand la charge s'arrête. On joue donc deux
 * fois la même scène en même temps, chacune sur SON cœur partagé avec trois processus de calcul :
 * options de l'app d'un côté, les mêmes sans l'option de priorité de l'autre. Les deux durées se
 * comparent entre elles, car le poste est souvent chargé ; cantonner la charge à deux cœurs lui
 * évite aussi d'en souffrir.
 */
const COMPOSANTS = resolve('src/renderer/src/components')
const CHARGE_MS = 15_000
/** Un tableau par étape ; 18 demandent quelques dixièmes de seconde de calcul, comme les vrais gels. */
const ETAPES = 18

/** Message inventé : titres, listes, tableaux et code, de quoi demander un vrai calcul. */
const MESSAGE = Array.from({ length: ETAPES }, (_, n) =>
  [
    `## Étape ${n + 1} — contrôle du relevé`,
    `Le **relevé ${n}** compare \`mesure_${n}\` à la valeur *attendue*, voir \`src/exemple/fichier-${n}.ts:${n + 1}\`.`,
    ...Array.from(
      { length: 8 },
      (_, i) => `- Point **${i}** : \`cle_${i}\` vaut ${n * i}, *vérifié*`
    ),
    '',
    '| Nom | Avant | Après | Écart |',
    '|---|---|---|---|',
    ...Array.from(
      { length: 15 },
      (_, i) => `| \`ligne_${i}\` | **${i * n}** | ${i + n} | *${i}* % |`
    ),
    '',
    '```ts',
    ...Array.from({ length: 12 }, (_, i) => `const valeur${i} = calculer(${i}, 'texte ${n}')`),
    '```',
    ''
  ].join('\n')
).join('\n')

const ENTREE = `import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { ChatMessageRow } from './ChatMessageRow'
// Le pont de l'app n'existe pas ici : tout appel rend une promesse vide.
const pont = new Proxy(function () {}, {
  get: (_cible, cle) => (cle === 'then' ? undefined : pont),
  apply: () => Promise.resolve(undefined)
})
window.api = pont
const message = {
  role: 'assistant',
  status: 'completed',
  done: true,
  parts: [{ kind: 'text', text: ${JSON.stringify(MESSAGE)} }]
}
// Durée vécue : de la demande, datée par l'appelant, au message posé et mis en page.
window.afficher = (demandeA) => {
  const hote = document.body.appendChild(document.createElement('div'))
  const debut = performance.now()
  flushSync(() =>
    createRoot(hote).render(createElement(ChatMessageRow, { message, conversationId: 'sonde' }))
  )
  const hauteur = hote.offsetHeight
  return {
    affichageMs: Date.now() - demandeA,
    rendreMs: Math.round(performance.now() - debut),
    hauteur,
    tableaux: hote.querySelectorAll('table').length,
    visibilite: document.visibilityState
  }
}`

/** Construit la page avec le vrai composant ; `ENTREE` est servie comme un fichier voisin de lui. */
async function construirePage(): Promise<string> {
  const dossier = dossierDeSonde()
  const entree = join(COMPOSANTS, 'entree-de-la-sonde.js')
  await build({
    configFile: false,
    root: resolve('.'),
    publicDir: false,
    logLevel: 'error',
    resolve: { alias: { '@renderer': resolve('src/renderer/src') } },
    // Vitest pose NODE_ENV=test : sans ces deux lignes, la page embarquerait le React de mise au point.
    define: { 'process.env.NODE_ENV': '"production"' },
    esbuild: { jsx: 'automatic', jsxDev: false },
    build: {
      outDir: dossier,
      minify: false,
      reportCompressedSize: false,
      rollupOptions: {
        input: entree,
        // Un seul script classique : Chromium refuse les modules d'une page ouverte depuis le disque.
        output: { format: 'iife', inlineDynamicImports: true, entryFileNames: 'page.js' }
      }
    },
    plugins: [
      {
        name: 'entree-de-la-sonde',
        enforce: 'pre',
        resolveId: (id) => (id === entree ? entree : null),
        load: (id) => (id === entree ? ENTREE : null)
      }
    ]
  })
  const page = join(dossier, 'page.html')
  writeFileSync(
    page,
    '<!doctype html><meta charset="utf-8"><body><script src="page.js"></script></body>'
  )
  return page
}

/** Par tranches : si la sonde meurt, son entrée se ferme et le calcul s'arrête avec elle. */
const CALCUL = `process.stdin.on('end', () => process.exit()).once('data', () => {
  const fin = Date.now() + ${CHARGE_MS}
  const tranche = () => {
    const pause = Date.now() + 100
    while (Date.now() < pause) {}
    if (Date.now() < fin) setImmediate(tranche)
    else process.exit()
  }
  tranche()
})`

const sonde = (page: string, coeur: number): string => `
const { getPriority, setPriority } = require('node:os')
const { execFile, spawn } = require('node:child_process')
const attendre = (ms) => new Promise((suite) => setTimeout(suite, ms))
// Un agent peut lancer la suite en priorité réduite, dont tout hériterait.
setPriority(process.pid, 0)
app.whenReady().then(async () => {
  const calculs = []
  let releve
  try {
    const fenetre = new BrowserWindow({ show: false, skipTaskbar: true, width: 1200, height: 900 })
    await fenetre.loadFile(${JSON.stringify(page)})
    const pid = fenetre.webContents.getOSProcessId()
    fenetre.hide()
    // Chromium change la priorité après coup : la page est cachée depuis assez longtemps ensuite.
    await attendre(4000)
    const priorite = getPriority(pid)
    for (let i = 0; i < 3; i++) {
      const calcul = spawn(${JSON.stringify(process.execPath)}, ['-e', ${JSON.stringify(CALCUL)}], {
        // Quand l'app joue la suite, ce programme est Electron : sans cette variable, il ouvrirait une
        // application au lieu de calculer, et le cœur resterait libre.
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        windowsHide: true,
        stdio: ['pipe', 'ignore', 'ignore']
      })
      calculs.push(calcul)
      calcul.stdin.on('error', () => {})
      setPriority(calcul.pid, 0)
    }
    // Les calculs attendent le départ : la charge ne s'use pas pendant que PowerShell démarre.
    const pids = [pid, ...calculs.map((calcul) => calcul.pid)].join(',')
    const commande =
      "$ErrorActionPreference='Stop';foreach($p in " + pids + '){(Get-Process -Id $p).ProcessorAffinity=${2 ** coeur}}'
    await new Promise((suite, echec) =>
      execFile('powershell', ['-NoProfile', '-Command', commande], { windowsHide: true }, (erreur) =>
        erreur ? echec(erreur) : suite()
      )
    )
    for (const calcul of calculs) calcul.stdin.write('depart')
    await attendre(1000)
    const calculMs = () =>
      1000 * app.getAppMetrics().find((processus) => processus.pid === pid).cpu.cumulativeCPUUsage
    const avant = calculMs()
    const affichage = await fenetre.webContents.executeJavaScript('afficher(' + Date.now() + ')')
    releve = { priorite, calculMs: Math.round(calculMs() - avant), ...affichage }
  } catch (erreur) {
    releve = { erreur: String(erreur) }
  }
  for (const calcul of calculs) calcul.kill()
  rendreReleve(releve)
})`

interface Releve {
  affichageMs: number
  tableaux: number
  hauteur: number
  visibilite: string
  erreur?: string
}

// La priorité abaissée d'une page cachée est un comportement de Chromium sous Windows, la cible de l'app.
describe.runIf(process.platform === 'win32')('affichage du chat, fenêtre cachée', () => {
  let app: Releve
  let sansOption: Releve
  beforeAll(async () => {
    const page = await construirePage()
    // Deux cœurs physiques distincts ; 31 au plus, limite du masque que PowerShell lit sans conversion.
    const dernier = Math.min(availableParallelism(), 31) - 1
    ;[app, sansOption] = await Promise.all([
      jouerSonde<Releve>(sonde(page, dernier), optionsDeLApp),
      jouerSonde<Releve>(sonde(page, Math.max(0, dernier - 2)), optionsSansPriorite)
    ])
    console.info('[affichage fenêtre cachée]', JSON.stringify({ app, sansOption }))
  }, 180_000)
  afterAll(rangerLesSondes, 30_000)

  it('les deux pages, jamais montrées, ont affiché le message entier', () => {
    for (const releve of [app, sansOption]) {
      expect(releve.erreur).toBeUndefined()
      expect(releve).toMatchObject({ visibilite: 'hidden', tableaux: ETAPES })
      expect(releve.hauteur).toBeGreaterThan(0)
    }
  })

  it('sans l’option, il se fait attendre plusieurs secondes : la sonde voit le défaut', () => {
    expect(sansOption.affichageMs).toBeGreaterThan(3_000)
  })

  it('avec les options de l’app, il prend au plus le quart de ce temps', () => {
    expect(app.affichageMs).toBeLessThanOrEqual(sansOption.affichageMs / 4)
  })
})
