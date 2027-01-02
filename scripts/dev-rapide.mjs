/**
 * OUVRE L'APP DE DEV SANS ATTENDRE — lance Electron tout de suite et lui sert l'interface compilée, pendant que Vite se prépare.
 *
 * Usage : node scripts/dev-rapide.mjs [options d'Electron…]      (depuis la racine du dépôt)
 *         Appelé par `scripts/launch_dev.py` quand le moteur déjà compilé est prouvé à jour. Il ne le
 *         contrôle PAS : sans cette preuve, passer par `npm run dev`.
 *
 * `electron-vite dev` enchaîne : npm, la configuration, le serveur, PUIS Electron, qui met lui-même 2 s
 * avant de demander sa page. Ici le port est pris d'abord et Electron part aussitôt. La page compilée à
 * jour est servie sans Vite ; il ne démarre qu'à la première demande qu'elle ne couvre pas (son client,
 * une fois la page chargée), pour ne pas lui disputer le processeur. Sans version à jour, il démarre
 * aussitôt et la page l'attend.
 */
import { execFile, spawn } from 'node:child_process'
import { createServer as creerServeurHttp } from 'node:http'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { servirLaVersion, versionAJour } from './interface-compilee.mjs'

export const PORT_INTERFACE = 5173
const PORTS_ESSAYES = 20

/**
 * Vite range ses dépendances préparées sous une clé qui compte le NOM des greffons. Sans ceux
 * qu'`electron-vite` ajoute, cette commande et `npm run dev` se les referaient préparer à tour de rôle.
 */
const GREFFONS_D_ELECTRON_VITE = [
  { name: 'vite:electron-renderer-config-preset', enforce: 'pre' },
  { name: 'vite:electron-renderer-config-validator', enforce: 'post' }
]

/** Prend `port`, ou le premier libre après lui, comme Vite. */
export async function prendreUnPort(serveur, port = PORT_INTERFACE) {
  for (let candidat = port; candidat < port + PORTS_ESSAYES; candidat += 1) {
    const erreur = await new Promise((fini) => {
      const refuse = (e) => fini(e)
      serveur.once('error', refuse)
      serveur.listen(candidat, 'localhost', () => {
        serveur.off('error', refuse)
        fini(undefined)
      })
    })
    if (!erreur) return candidat
    if (erreur.code !== 'EADDRINUSE') throw erreur
  }
  throw new Error(`aucun port libre de ${port} à ${port + PORTS_ESSAYES - 1}`)
}

/**
 * Répond avec la version compilée tant que Vite n'est pas prêt, puis avec Vite.
 *
 * @param {{ version: Promise<{ empreinte: string } | undefined>,
 *   servir: (requete: object, reponse: object, version?: object) => Promise<boolean>,
 *   lancerVite: (servie?: string) => Promise<Function> }} options
 */
export function repondreSansAttendreVite({ version, servir, lancerVite }) {
  let vite
  let pret
  let servie
  const demarrer = () => (vite ??= lancerVite(servie).then((intergiciels) => (pret = intergiciels)))
  const taire = () => undefined
  version.then((trouvee) => (trouvee ? undefined : demarrer().catch(taire)))
  return async (requete, reponse) => {
    try {
      const trouvee = pret ? undefined : await version
      if (trouvee && !pret && (await servir(requete, reponse, trouvee))) {
        servie = trouvee.empreinte
        return
      }
      const repondre = await demarrer()
      repondre(requete, reponse)
    } catch {
      reponse.destroy()
    }
  }
}

/** Le numéro affiché en bas à gauche, le même que `identiteBuild` d'`electron.vite.config.ts`. */
async function identiteDuBuild(racine) {
  const git = (...args) =>
    promisify(execFile)('git', args, { cwd: racine, windowsHide: true }).then(
      ({ stdout }) => stdout.trim(),
      () => ''
    )
  const [nombre, sha] = await Promise.all([
    git('rev-list', '--count', 'HEAD'),
    git('rev-parse', '--short', 'HEAD')
  ])
  return { nombre: nombre || '0', sha: sha || 'nogit' }
}

async function preparerVite(racine, serveurHttp) {
  const { createServer, loadConfigFromFile } = await import('vite')
  const { config } = await loadConfigFromFile(
    { command: 'serve', mode: 'development' },
    join(racine, 'electron.vite.config.ts'),
    racine
  )
  const { renderer } = config
  const [avant, apres] = GREFFONS_D_ELECTRON_VITE
  return createServer({
    ...renderer,
    configFile: false,
    mode: 'development',
    root: join(racine, 'src/renderer'),
    envDir: racine,
    envPrefix: ['RENDERER_VITE_', 'VITE_'],
    // Comme `electron-vite` : sans quoi Vite ajoute un greffon, et la clé change (voir ci-dessus).
    build: { ...renderer.build, target: 'esnext', modulePreload: { polyfill: false } },
    plugins: [avant, apres, ...renderer.plugins],
    server: { ...renderer.server, middlewareMode: true, hmr: { server: serveurHttp } }
  })
}

function ouvrirElectron(racine, options) {
  const exe = process.env.ELECTRON_EXEC_PATH || createRequire(import.meta.url)('electron')
  const enfant = spawn(exe, ['.', ...options], { cwd: racine, stdio: 'inherit' })
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => enfant.kill(signal))
  return enfant
}

async function principal() {
  const racine = resolve('.')
  // Lus par l'app et par les greffons, comme sous `electron-vite dev`.
  process.env.NODE_ENV = 'development'
  process.env.NODE_ENV_ELECTRON_VITE = 'development'
  // L'app en hériterait, puis chaque `npm run dev` lancé depuis elle.
  delete process.env.AUTOWIN_MOTEUR

  let electron
  const lancerVite = async (servie) => {
    // Le moteur est déjà prouvé : la configuration ne doit pas refaire ce contrôle (`moteurDejaCompile`).
    process.env.AUTOWIN_MOTEUR = 'repris'
    if (servie) process.env.AUTOWIN_INTERFACE_SERVIE = servie
    try {
      const vite = await preparerVite(racine, serveurHttp)
      console.log(`dev server running for the electron renderer process at: ${adresse}`)
      return vite.middlewares
    } catch (erreur) {
      console.error(erreur)
      // Sans interface à lui donner, la fenêtre resterait sur son écran d'attente.
      if (!servie) electron.kill()
      throw erreur
    }
  }
  // `npm run dev:interface` : tout le développement, sans la version compilée.
  const enVite = process.env.AUTOWIN_INTERFACE === 'dev'
  const version = enVite ? Promise.resolve() : versionAJour(racine).catch(() => undefined)
  const identite = identiteDuBuild(racine)
  const serveurHttp = creerServeurHttp()
  const adresse = `http://localhost:${await prendreUnPort(serveurHttp)}`
  process.env.ELECTRON_RENDERER_URL = adresse

  electron = ouvrirElectron(racine, process.argv.slice(2))
  electron.on('error', (erreur) => {
    console.error(`Electron ne s'ouvre pas : ${erreur.message}`)
    process.exit(1)
  })
  electron.on('close', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
  // Le lanceur reconnaît cette ligne (`launch_dev_comptes.py`).
  console.log('\nstarting electron app...\n')
  const servir = async (...demande) =>
    servirLaVersion({ racine, identite: await identite })(...demande)
  serveurHttp.on('request', repondreSansAttendreVite({ version, servir, lancerVite }))
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await principal()
