/**
 * MANIFESTE DU MOTEUR COMPILÉ — dit de quelles sources viennent `out/main` et `out/preload`, pour qu'un
 * lancement puisse les reprendre au lieu de recompiler (12,9 à 15,3 s à chaque fois en décembre 2026).
 *
 * Usage : un MÊME greffon posé sur les cibles `main` et `preload` de `electron.vite.config.ts`. Il écrit
 *         `moteur-compile.json` à côté d'elles. Lu par `scripts/launch_dev_moteur.py`, qui décide ;
 *         `moteurDejaCompile` lui pose la question pour un `npm run dev` tapé à la main.
 *
 * JAMAIS DE MOTEUR PÉRIMÉ. La liste des sources vient de la compilation elle-même : le moteur embarque
 * aussi des fichiers de `src/renderer`, de `scripts/` et de `resources/`, qu'une liste écrite à la main
 * oublierait. Le manifeste est effacé au début et écrit en dernier : une compilation interrompue, en
 * échec, ou pendant laquelle une source a changé n'en laisse aucun, et le lancement suivant compile.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { archiverCartes, DOSSIER_ARCHIVE_PAR_DEFAUT } from './gels-cartes-archive.mjs'

export const MANIFESTE_MOTEUR = 'moteur-compile.json'
/** À changer quand le format change : un manifeste d'un autre format est ignoré. */
export const FORMAT_MANIFESTE = 1

/**
 * Ce qui change le résultat sans être un module compilé : la configuration, ce qu'elle importe pour ces
 * deux cibles, et les outils. Un fichier absent est noté absent : son apparition fait recompiler.
 */
const FICHIERS_DE_CONFIGURATION = [
  'electron.vite.config.ts',
  'electron.vite.config.moteur.ts',
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'tsconfig.node.json',
  'tsconfig.web.json',
  'scripts/gels-cartes-archive.mjs',
  'scripts/moteur-compile.mjs',
  'node_modules/electron/package.json',
  'node_modules/electron-vite/package.json',
  'node_modules/rolldown/package.json',
  'node_modules/rollup/package.json',
  'node_modules/vite/node_modules/rolldown/package.json',
  'node_modules/vite/package.json'
]

const enBarres = (chemin) => chemin.split(sep).join('/')
const condense = (contenu) => createHash('sha256').update(contenu).digest('hex')

async function decrire(chemin) {
  try {
    const [contenu, etat] = [await readFile(chemin), await stat(chemin)]
    return { taille: etat.size, modifieMs: Math.floor(etat.mtimeMs), sha256: condense(contenu) }
  } catch {
    return null
  }
}

async function decrireTous(racine, chemins) {
  const tries = [...new Set(chemins)].sort()
  const etats = await Promise.all(tries.map((chemin) => decrire(join(racine, chemin))))
  return Object.fromEntries(tries.map((chemin, i) => [chemin, etats[i]]))
}

async function fichiersProduits(base) {
  const produits = []
  for (const cible of ['main', 'preload']) {
    const entrees = await readdir(join(base, cible), { recursive: true, withFileTypes: true })
    for (const entree of entrees)
      if (entree.isFile())
        produits.push(enBarres(relative(base, join(entree.parentPath, entree.name))))
  }
  return produits
}

/**
 * @param {{ racine: string, depuisMs?: number }} options `depuisMs` : une source modifiée après cet
 *   instant a pu changer pendant la compilation. Par défaut le début du processus, donc avant la
 *   lecture de la configuration elle-même.
 */
export function pluginManifesteMoteur({ racine, depuisMs = Date.now() - process.uptime() * 1000 }) {
  /** Les sources lues pour chaque cible ; le manifeste attend les deux. */
  const sourcesParCible = new Map()
  let cible = ''
  let manifeste = ''
  return {
    name: 'autowin:manifeste-moteur',
    apply: 'build',
    configResolved(config) {
      const sortie = resolve(config.root, config.build.outDir)
      cible = enBarres(relative(dirname(sortie), sortie))
      manifeste = join(dirname(sortie), MANIFESTE_MOTEUR)
    },
    async buildStart() {
      sourcesParCible.delete(cible)
      await rm(manifeste, { force: true })
    },
    async writeBundle() {
      const sources = new Set()
      for (const id of [...this.getModuleIds(), ...this.getWatchFiles()]) {
        const chemin = id.replace(/^\0+/u, '').split('?')[0]
        if (isAbsolute(chemin)) sources.add(enBarres(relative(racine, chemin)))
      }
      sourcesParCible.set(cible, sources)
      if (!sourcesParCible.has('main') || !sourcesParCible.has('preload')) return
      const lues = await decrireTous(
        racine,
        [...sourcesParCible.values()].flatMap((s) => [...s])
      )
      const instable = Object.entries(lues).find(([, etat]) => !etat || etat.modifieMs >= depuisMs)
      const configuration = await decrireTous(racine, FICHIERS_DE_CONFIGURATION)
      const changee = Object.entries(configuration).find(([, e]) => e && e.modifieMs >= depuisMs)
      if (instable || changee) {
        this.warn(
          `moteur non réutilisable : ${(instable ?? changee)[0]} a changé en cours de route`
        )
        return
      }
      const base = dirname(manifeste)
      const contenu = {
        format: FORMAT_MANIFESTE,
        sources: { ...lues, ...configuration },
        fichiers: await decrireTous(base, await fichiersProduits(base))
      }
      await writeFile(manifeste, JSON.stringify(contenu))
    }
  }
}

/** Au-delà, compiler coûte moins cher que d'attendre la réponse. */
const CONTROLE_MAX_MS = 20_000

/**
 * Ce lancement peut-il sauter la compilation du moteur ET de la liaison ? Vrai seulement si
 * `launch_dev_moteur.py` le prouve ; toute panne fait compiler. Le lanceur a déjà posé la question : il
 * passe `--rendererOnly`, ou `AUTOWIN_MOTEUR` quand il faut compiler.
 *
 * @param {{ racine: string, argv?: string[], env?: Record<string, string | undefined>,
 *   executer?: typeof spawnSync, dire?: (message: string) => void }} options
 */
export function moteurDejaCompile({
  racine,
  argv = process.argv.slice(2),
  env = process.env,
  executer = spawnSync,
  dire = console.log
}) {
  const decide = env.AUTOWIN_MOTEUR
  // Lue une fois : l'app en hériterait, puis chaque `npm run dev` lancé depuis elle.
  delete env.AUTOWIN_MOTEUR
  // Une option (`--watch`, `--outDir`, `--mode`…) peut changer ce qui est compilé, ou où.
  const fin = argv.indexOf('--')
  const demande = (fin < 0 ? argv : argv.slice(0, fin)).join(' ')
  if (decide || !['', 'dev', 'serve'].includes(demande)) return false
  let raison
  try {
    const { status, stdout, error } = executer(
      'py',
      ['-3', join(racine, 'scripts', 'launch_dev_moteur.py'), racine],
      { encoding: 'utf8', timeout: CONTROLE_MAX_MS, windowsHide: true }
    )
    if (error) throw error
    if (status !== 0) throw new Error(`contrôle arrêté (code ${status})`)
    const [issue, detail] = JSON.parse(stdout)
    if (issue === 'en-place' || issue === 'repris') {
      dire(`moteur : ${issue} (${detail}), rien à compiler`)
      if (issue === 'repris') archiverLesCartes(racine, dire)
      return true
    }
    raison = detail
  } catch (erreur) {
    raison = erreur.message
  }
  dire(`moteur : à compiler (${raison})`)
  return false
}

/** Ce qu'une compilation fait d'elle-même : sans carte archivée, le journal des gels ne nomme rien. */
function archiverLesCartes(racine, dire) {
  try {
    archiverCartes({
      dossierMain: join(racine, 'out', 'main'),
      dossierArchive: resolve(racine, DOSSIER_ARCHIVE_PAR_DEFAUT)
    })
  } catch (erreur) {
    dire(`cartes du moteur non archivées : ${erreur.message}`)
  }
}
