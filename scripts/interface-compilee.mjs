/**
 * INTERFACE COMPILÉE DU MODE DEV — ouvre l'app sur une interface déjà construite quand elle correspond aux sources, sinon sur Vite.
 *
 * Usage : greffon chargé par `electron.vite.config.ts`. `npm run dev:interface` démarre sans lui (mode
 *         développement complet) ; `scripts/construire-interface-compilee.mjs` construit la version.
 *
 * Mesuré le 2026-12-25, machine chargée : de la demande à l'affichage, 25 à 31 s quand Vite prépare
 * l'interface à la volée, 0,7 à 4,7 s une fois compilée. La construction, elle, prend 40 s : la faire au
 * lancement coûterait plus qu'elle ne rapporte. Elle se fait donc en arrière-plan, pour la fois d'après.
 *
 * JAMAIS D'INTERFACE PÉRIMÉE. La version compilée porte l'empreinte du CONTENU des sources dont elle
 * vient ; à la moindre différence, la page vient de Vite. Et dès qu'une source change pendant que la page
 * compilée est ouverte, Vite se prépare puis la page se recharge en mode développement : la suite des
 * modifications arrive à chaud, comme avant.
 *
 * MÊME ADRESSE. Les fichiers compilés sont servis par le serveur de développement lui-même : ouverts en
 * `file://`, la page perdrait ses réglages locaux, rangés par origine.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { extname, join, relative, resolve, sep } from 'node:path'

export const MODE_COMPILE = 'interface-compilee'
export const DOSSIER = '.autowin-data/interface-compilee'
export const MANIFESTE = 'manifeste.json'
/** Ce dont la page dépend : tout ce qui est sous ces dossiers, et ces fichiers. */
const DOSSIERS_SOURCES = ['src/renderer', 'src/shared']
const FICHIERS_SOURCES = [
  'electron.vite.config.ts',
  'package-lock.json',
  'package.json',
  'scripts/construire-interface-compilee.mjs',
  'scripts/interface-compilee.mjs',
  'scripts/taille-des-textes.mjs'
]
/** Une version pour la page ouverte, une pour la suivante. */
export const VERSIONS_GARDEES = 2
/**
 * En POST : construire tout de suite la version qui manque, et répondre quand elle est prête. L'app
 * l'appelle avant de se relancer (`demanderInterfaceCompilee`, `src/main/providers/relance-auto-moteur.ts`).
 */
const ADRESSE_PREPARATION = '/__autowin/interface-compilee'
/**
 * Le client de Vite : c'est par lui que la page apprend qu'une source a changé. Chargé APRÈS la page, il
 * ne retient pas son affichage quand Vite se prépare encore (`scripts/dev-rapide.mjs`).
 */
const ADRESSE_CLIENT = '/__autowin/client.js'
const CLIENT = "addEventListener('load', () => void import('/@vite/client'))\n"
/** Des sources qui changent sans arrêt ne doivent pas faire construire sans fin. */
const ESSAIS_DE_PREPARATION = 3
/** Le démarrage et les rafales de fichiers (une mise à jour) passent avant la construction. */
const CALME_AVANT_CONSTRUCTION_MS = 3 * 60_000
const CALME_AVANT_RECHARGEMENT_MS = 1_000
/** 40 s sur un poste libre, 2 min 30 sur un poste saturé : au-delà, elle est bloquée. */
const DELAI_CONSTRUCTION_MS = 15 * 60_000

/**
 * Le numéro de version change à chaque commit, même sans toucher l'interface : gravé dans la version
 * compilée, il la dirait plus vieille qu'elle n'est. Il est donc posé au moment de servir.
 */
export const REPERES = {
  __BUILD_NUMBER__: '@@AUTOWIN_BUILD_NUMBER@@',
  __BUILD_SHA__: '@@AUTOWIN_BUILD_SHA@@'
}

const TYPES = {
  '.avif': 'image/avif',
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.webm': 'video/webm',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2'
}

export const enBarres = (chemin) => chemin.split(sep).join('/')
const estUnTest = (chemin) => /\.test\.[a-z]+$/u.test(chemin)

/** Ce fichier (relatif à la racine) entre-t-il dans l'interface ? */
export function estUneSource(chemin, exterieurs = []) {
  if (estUnTest(chemin)) return false
  return (
    DOSSIERS_SOURCES.some((dossier) => chemin.startsWith(`${dossier}/`)) ||
    FICHIERS_SOURCES.includes(chemin) ||
    exterieurs.includes(chemin)
  )
}

/** L'empreinte du contenu des sources : une date de fichier changerait à chaque bascule de git. */
export async function empreinteDesSources(racine, exterieurs = []) {
  const chemins = new Set([...FICHIERS_SOURCES, ...exterieurs])
  for (const dossier of DOSSIERS_SOURCES) {
    const entrees = await readdir(join(racine, dossier), { recursive: true, withFileTypes: true })
    for (const entree of entrees) {
      if (!entree.isFile()) continue
      const chemin = enBarres(relative(racine, join(entree.parentPath, entree.name)))
      if (estUneSource(chemin)) chemins.add(chemin)
    }
  }
  const tries = [...chemins].sort()
  const condenses = await Promise.all(
    tries.map(async (chemin) => {
      const contenu = await readFile(join(racine, chemin)).catch(() => undefined)
      return contenu ? createHash('sha256').update(contenu).digest('hex') : 'absent'
    })
  )
  const total = createHash('sha256')
  tries.forEach((chemin, i) => total.update(`${chemin}\0${condenses[i]}\n`))
  return total.digest('hex').slice(0, 24)
}

/** Les versions compilées présentes, la plus récente d'abord. */
export async function versions(racine) {
  const base = join(racine, DOSSIER)
  const noms = await readdir(base).catch(() => [])
  const lues = await Promise.all(
    noms.map(async (nom) => {
      try {
        const manifeste = JSON.parse(await readFile(join(base, nom, MANIFESTE), 'utf8'))
        if (!Array.isArray(manifeste.exterieurs)) return undefined
        const { mtimeMs } = await stat(join(base, nom, MANIFESTE))
        return { ...manifeste, nom, dossier: join(base, nom), mtimeMs }
      } catch {
        return undefined
      }
    })
  )
  return lues.filter((version) => version).sort((a, b) => b.mtimeMs - a.mtimeMs)
}

/** La version compilée des sources ACTUELLES, ou `undefined`. */
export async function versionAJour(racine) {
  for (const version of await versions(racine)) {
    if (version.empreinte !== (await empreinteDesSources(racine, version.exterieurs))) continue
    if (existsSync(join(version.dossier, 'index.html'))) return version
  }
  return undefined
}

/** Lance la construction dans un processus à part, qui cède le processeur à l'app. */
function construireAPart(racine) {
  return new Promise((fini) => {
    const enfant = spawn(
      process.execPath,
      [join(racine, 'scripts', 'construire-interface-compilee.mjs')],
      {
        cwd: racine,
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
        timeout: DELAI_CONSTRUCTION_MS
      }
    )
    let erreurs = ''
    enfant.stderr.on('data', (texte) => (erreurs = (erreurs + texte).slice(-2_000)))
    enfant.on('error', (erreur) => fini(erreur.message))
    enfant.on('exit', (code) => fini(code === 0 ? undefined : erreurs || `arrêtée (code ${code})`))
  })
}

/**
 * Fait transformer par Vite tous les modules de la page. `waitForRequestsIdle` ne suffit pas : il rend la
 * main dès le premier module quand aucune page n'a rien demandé, et l'écran d'attente durait alors 37 s.
 */
async function preparerLesModules(serveur) {
  const vus = new Set()
  const file = ['/src/main.tsx']
  const suivre = async () => {
    for (let url = file.pop(); url; url = file.pop()) {
      if (vus.has(url)) continue
      vus.add(url)
      // Un module qui ne compile pas s'affichera en erreur dans la page, comme d'habitude.
      await serveur.transformRequest(url).catch(() => undefined)
      const module = await serveur.moduleGraph.getModuleByUrl(url).catch(() => undefined)
      const importes = [...(module?.importedModules ?? [])].map((importe) => importe.url)
      await Promise.all(
        importes.map((importe) => {
          file.push(importe)
          return suivre()
        })
      )
    }
  }
  await suivre()
}

const cheminDemande = (requete) => decodeURIComponent((requete.url ?? '').split(/[?#]/u)[0])
const estLaPage = (chemin) => chemin === '/' || chemin === '/index.html'

/**
 * Répond avec la version compilée. Rend `false`, sans avoir touché à la réponse, quand la demande n'est pas
 * pour elle. Sans Vite : `scripts/dev-rapide.mjs` s'en sert avant qu'il soit prêt.
 *
 * @param {{ racine: string, identite: { nombre: string, sha: string } }} options
 */
export function servirLaVersion({ racine, identite }) {
  const poserLIdentite = (texte) =>
    texte
      .replaceAll(REPERES.__BUILD_NUMBER__, identite.nombre)
      .replaceAll(REPERES.__BUILD_SHA__, identite.sha)
  return async (requete, reponse, version) => {
    const chemin = cheminDemande(requete)
    if (estLaPage(chemin)) {
      if (!version) return false
      const html = await readFile(join(version.dossier, 'index.html'), 'utf8')
      reponse.setHeader('Content-Type', TYPES['.html'])
      reponse.setHeader('Cache-Control', 'no-store')
      reponse.end(
        html.replace('<head>', `<head><script type="module" src="${ADRESSE_CLIENT}"></script>`)
      )
      return true
    }
    if (chemin === ADRESSE_CLIENT) {
      reponse.setHeader('Content-Type', TYPES['.js'])
      reponse.end(CLIENT)
      return true
    }
    // `/assets/` n'existe que dans une version compilée ; la page ouverte peut encore demander
    // un morceau de la sienne après un changement.
    if (!chemin.startsWith('/assets/')) return false
    const candidates = version ? [version] : await versions(racine)
    const trouve = candidates
      .map(({ dossier }) => resolve(dossier, `.${chemin}`))
      .find((f, i) => f.startsWith(join(candidates[i].dossier, 'assets') + sep) && existsSync(f))
    if (!trouve) return false
    const type = TYPES[extname(trouve).toLowerCase()] ?? 'application/octet-stream'
    reponse.setHeader('Content-Type', type)
    if (extname(trouve) !== '.js') {
      reponse.setHeader('Cache-Control', 'max-age=31536000, immutable')
      envoyer(trouve, requete, reponse)
      return true
    }
    const etag = `"${identite.sha}-${identite.nombre}"`
    reponse.setHeader('Cache-Control', 'no-cache')
    reponse.setHeader('ETag', etag)
    if (requete.headers['if-none-match'] === etag) {
      reponse.statusCode = 304
      reponse.end()
      return true
    }
    reponse.end(poserLIdentite(await readFile(trouve, 'utf8')))
    return true
  }
}

/**
 * Le greffon du serveur de développement. `dejaServie` : l'empreinte de la version que
 * `scripts/dev-rapide.mjs` a ouverte avant que Vite soit prêt.
 *
 * @param {{ racine: string, identite: { nombre: string, sha: string }, active?: boolean, dejaServie?: string,
 *   construireVersion?: (racine: string) => Promise<string | undefined>, calmeMs?: number }} options
 */
export function pluginInterfaceCompilee({
  racine,
  identite,
  active = process.env.AUTOWIN_INTERFACE !== 'dev',
  dejaServie = process.env.AUTOWIN_INTERFACE_SERVIE,
  construireVersion = construireAPart,
  calmeMs = CALME_AVANT_CONSTRUCTION_MS
}) {
  const servir = servirLaVersion({ racine, identite })
  return {
    name: 'autowin:interface-compilee',
    apply: 'serve',
    async configureServer(serveur) {
      if (!active) return
      const dire = (texte) => serveur.config.logger.info(`[interface] ${texte}`)
      // Une erreur de lecture ne doit pas arrêter le serveur, donc l'app : Vite sert alors la page.
      const chercher = () =>
        versionAJour(racine).catch((erreur) =>
          dire(`version compilée illisible : ${erreur.message}`)
        )
      let version = await chercher()
      let exterieurs = version?.exterieurs ?? []
      /** La page ouverte vient de la version compilée : Vite ne la mettra pas à jour lui-même. */
      let pageCompilee = Boolean(dejaServie)
      let changements = 0
      let construction
      let minuterieConstruction
      let minuterieRechargement
      dire(version ? 'version compilée à jour : servie' : 'aucune version compilée à jour : Vite')

      const programmerLaConstruction = () => {
        clearTimeout(minuterieConstruction)
        minuterieConstruction = setTimeout(async () => {
          if (construction || (await construire()) === 'dépassée') programmerLaConstruction()
        }, calmeMs)
        minuterieConstruction.unref?.()
      }

      /** Retient la version des sources actuelles, si elle existe. */
      const adopter = async () => {
        const depart = changements
        const trouvee = await chercher()
        if (depart !== changements || !trouvee) return false
        version = trouvee
        exterieurs = trouvee.exterieurs
        serveur.watcher.add(exterieurs.map((chemin) => join(racine, chemin)))
        return true
      }

      /** Une seule construction à la fois : une demande qui arrive pendant une autre l'attend. */
      const construire = () => {
        construction ??= (async () => {
          // Le contenu décide, pas le signal : un signal en retard peut annoncer une source déjà compilée.
          if (await adopter()) return 'prête'
          const depart = changements
          const erreur = await construireVersion(racine)
          if (erreur) dire(`construction de la version compilée en échec : ${erreur}`)
          if (erreur) return depart === changements ? 'construction en échec' : 'dépassée'
          if (!(await adopter())) return 'dépassée'
          dire('version compilée prête pour la prochaine ouverture')
          return 'prête'
        })().finally(() => (construction = undefined))
        return construction
      }

      const preparer = async () => {
        for (let essai = 0; essai < ESSAIS_DE_PREPARATION; essai += 1) {
          clearTimeout(minuterieConstruction)
          const etat = await construire()
          if (etat !== 'dépassée') return etat
        }
        programmerLaConstruction()
        return 'dépassée'
      }

      const passerEnDeveloppement = async () => {
        pageCompilee = false
        dire('source modifiée : la page passe en mode développement')
        // Préparer AVANT de recharger : la page compilée reste utilisable pendant ce temps.
        await preparerLesModules(serveur)
        serveur.ws.send({ type: 'full-reload', path: '*' })
      }

      const rechargerBientot = () => {
        if (!pageCompilee) return
        clearTimeout(minuterieRechargement)
        minuterieRechargement = setTimeout(passerEnDeveloppement, CALME_AVANT_RECHARGEMENT_MS)
      }

      serveur.watcher.add([
        ...DOSSIERS_SOURCES.map((dossier) => join(racine, dossier)),
        ...exterieurs.map((chemin) => join(racine, chemin))
      ])
      serveur.watcher.on('all', (evenement, fichier) => {
        if (evenement === 'addDir' || evenement === 'unlinkDir') return
        if (!estUneSource(enBarres(relative(racine, resolve(fichier))), exterieurs)) return
        // Le premier parcours du dossier annonce chaque fichier comme ajouté.
        if (evenement === 'add' && !surveillancePrete) return
        changements += 1
        version = undefined
        programmerLaConstruction()
        rechargerBientot()
      })
      // Une source a changé après l'ouverture de la page, avant que Vite ne surveille.
      if (dejaServie && dejaServie !== version?.empreinte) rechargerBientot()
      let surveillancePrete = false
      serveur.watcher.once('ready', () => (surveillancePrete = true))
      serveur.httpServer?.once('close', () => {
        clearTimeout(minuterieConstruction)
        clearTimeout(minuterieRechargement)
      })
      if (!version) programmerLaConstruction()

      serveur.middlewares.use((requete, reponse, suite) => {
        const chemin = cheminDemande(requete)
        if (chemin === ADRESSE_PREPARATION && requete.method === 'POST') {
          return preparer().then((etat) => {
            reponse.setHeader('Content-Type', TYPES['.json'])
            reponse.end(JSON.stringify({ etat }))
          }, suite)
        }
        if (estLaPage(chemin)) pageCompilee = version !== undefined
        servir(requete, reponse, version).then((servi) => (servi ? undefined : suite()), suite)
      })
    }
  }
}

/** Un flux en erreur que personne n'écoute arrêterait le serveur. */
function diffuser(flux, reponse) {
  flux.on('error', () => reponse.destroy())
  flux.pipe(reponse)
}

/** Les vidéos se lisent par morceaux : sans réponse partielle, on ne peut pas s'y déplacer. */
function envoyer(fichier, requete, reponse) {
  const { size } = statSync(fichier)
  const [, debut, fin] = /^bytes=(\d+)-(\d*)$/u.exec(requete.headers.range ?? '') ?? []
  reponse.setHeader('Accept-Ranges', 'bytes')
  if (debut === undefined || Number(debut) >= size) {
    reponse.setHeader('Content-Length', size)
    return diffuser(createReadStream(fichier), reponse)
  }
  const dernier = fin ? Math.min(Number(fin), size - 1) : size - 1
  reponse.statusCode = 206
  reponse.setHeader('Content-Range', `bytes ${debut}-${dernier}/${size}`)
  reponse.setHeader('Content-Length', dernier - Number(debut) + 1)
  return diffuser(createReadStream(fichier, { start: Number(debut), end: dernier }), reponse)
}
