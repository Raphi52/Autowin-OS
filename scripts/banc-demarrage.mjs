/**
 * BANC DE DÉMARRAGE — chronomètre un lancement complet de l'app de dev, de la commande à l'interface affichée, dans un bureau caché.
 *
 * Usage : node scripts/banc-demarrage.mjs [--essais 5] [--voie rapide|npm]
 *   rapide : `scripts/dev-rapide.mjs`, la commande du lanceur quand le moteur est déjà compilé
 *   npm    : `npm run dev -- --rendererOnly`, la commande d'avant, qui enchaîne tout
 *
 * `demarrages.jsonl` ne compte qu'à partir du moteur : npm et le serveur d'interface, qui le précèdent, n'y
 * sont pas. Chaque essai a un profil neuf et jetable ; l'app ouverte n'est pas touchée. Le moteur lancé est
 * celui de `out/`, à construire avant si les sources ont changé. Sans interface compilée à jour, le banc refuse :
 * Vite la préparerait pendant l'essai, et les deux voies paraîtraient aussi lentes l'une que l'autre.
 *
 * Bureau caché : le banc se relance lui-même par `hdesk-lancer.ps1`, et ses enfants héritent du bureau.
 */
import { spawn, spawnSync } from 'node:child_process'
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { versionAJour } from './interface-compilee.mjs'

const RACINE = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const ESSAI_MAX_MS = 90_000
const PREMIER_PORT = 9460
const pause = (ms) => new Promise((fini) => setTimeout(fini, ms))

export function mediane(valeurs) {
  const tries = [...valeurs].sort((a, b) => a - b)
  const milieu = tries.length >> 1
  return tries.length % 2 ? tries[milieu] : Math.round((tries[milieu - 1] + tries[milieu]) / 2)
}

/** `isolement` : les options qui séparent l'essai de l'app ouverte. Sans elles, il la viserait. */
export function commandeDeLaVoie(voie, isolement) {
  if (voie === 'npm')
    return [
      'cmd.exe',
      ['/d', '/c', 'npm', 'run', 'dev', '--', '--rendererOnly', '--', ...isolement]
    ]
  if (voie === 'rapide')
    return [process.execPath, [join(RACINE, 'scripts', 'dev-rapide.mjs'), ...isolement]]
  throw new Error(`voie inconnue : ${voie}`)
}

/** Une connexion au protocole de Chromium : `appeler(methode, parametres)`. */
async function connecter(adresse) {
  const prise = new WebSocket(adresse)
  await new Promise((ouverte, refusee) => {
    prise.onopen = ouverte
    prise.onerror = () => refusee(new Error('connexion refusée'))
    setTimeout(() => refusee(new Error('connexion sans réponse')), 3_000)
  })
  const attentes = new Map()
  let numero = 0
  prise.onmessage = ({ data }) => {
    const { id, result } = JSON.parse(data)
    attentes.get(id)?.(result)
    attentes.delete(id)
  }
  prise.onclose = () => attentes.forEach((repondre) => repondre(undefined))
  return (method, params = {}) =>
    new Promise((repondre) => {
      attentes.set(++numero, repondre)
      prise.send(JSON.stringify({ id: numero, method, params }))
    })
}

// Rendue par React : l'écran d'attente d'`index.html`, dans `#root`, a été remplacé.
const INTERFACE_AFFICHEE = `(() => {
  const racine = document.getElementById('root')
  if (!location.protocol.startsWith('http') || !racine?.children.length) return null
  if (document.getElementById('autowin-boot')) return null
  const t = performance.timeOrigin
  const page = performance.getEntriesByType('navigation')[0]
  const code = performance.getEntriesByType('resource').find((r) => /index-[^/]*\\.js/.test(r.name))
  return { demandee: t, recue: t + page.responseEnd, code: t + (code?.responseEnd ?? 0), executee: t + page.domContentLoadedEventEnd }
})()`

const lireJson = (adresse) =>
  fetch(adresse).then(
    (reponse) => reponse.json(),
    () => undefined
  )

async function unEssai(voie, port) {
  const profil = mkdtempSync(join(tmpdir(), 'autowin-banc-'))
  const [programme, args] = commandeDeLaVoie(voie, [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${join(profil, 'user-data')}`,
    '--isolated-test-instance',
    '--headless-test-instance'
  ])
  const env = {
    ...process.env,
    AUTOWIN_MOTEUR: 'repris',
    APPDATA: join(profil, 'appdata')
  }
  // Hérités de l'app ouverte, ils viseraient SON interface et SES journaux.
  for (const nom of ['ELECTRON_RENDERER_URL', 'ELECTRON_RUN_AS_NODE', 'AUTOWIN_RUN_JOURNAL_ROOT'])
    delete env[nom]
  const depart = Date.now()
  const depuis = (instant) => Math.round(instant - depart)
  const sortieDeLApp = join(profil, 'sortie.log')
  const journal = openSync(sortieDeLApp, 'a')
  const stdio = ['ignore', journal, journal]
  const enfant = spawn(programme, args, { cwd: RACINE, env, stdio, windowsHide: true })
  closeSync(journal)
  const fin = new Promise((fini) => enfant.once('exit', fini))
  try {
    let electron
    let appeler
    while (Date.now() - depart < ESSAI_MAX_MS) {
      await pause(15)
      if (!appeler) {
        const pages = (await lireJson(`http://127.0.0.1:${port}/json`)) ?? []
        if (pages.length) electron ??= Date.now()
        const page = pages.find(({ type, url }) => type === 'page' && url.startsWith('http'))
        if (!page) continue
        appeler = await connecter(page.webSocketDebuggerUrl).catch(() => undefined)
        if (!appeler) continue
      }
      const expression = { expression: INTERFACE_AFFICHEE, returnByValue: true }
      // Une page remplacée pendant la question n'y répond jamais : on se rebranche sur la suivante.
      const reponse = await Promise.race([appeler('Runtime.evaluate', expression), pause(3_000)])
      if (!reponse) appeler = undefined
      const vu = reponse?.result?.value
      if (!vu) continue
      return {
        electron: depuis(electron),
        demandee: depuis(vu.demandee),
        recue: depuis(vu.recue),
        code: depuis(vu.code),
        executee: depuis(vu.executee),
        affichee: depuis(Date.now())
      }
    }
    throw new Error(
      `interface absente après ${ESSAI_MAX_MS / 1000} s\n${readFileSync(sortieDeLApp, 'utf8').slice(-3_000)}`
    )
  } finally {
    const version = await lireJson(`http://127.0.0.1:${port}/json/version`)
    if (version)
      await connecter(version.webSocketDebuggerUrl).then(
        (appeler) => void appeler('Browser.close'),
        () => undefined
      )
    // Une app qui ne se ferme pas seule : l'arbre de NOTRE enfant, par son numéro.
    if ((await Promise.race([fin, pause(8_000).then(() => 'bloquée')])) === 'bloquée')
      spawnSync('taskkill', ['/pid', String(enfant.pid), '/t', '/f'], { windowsHide: true })
    rmSync(profil, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 })
  }
}

function option(nom, defaut) {
  const i = process.argv.indexOf(nom)
  return i < 0 ? defaut : process.argv[i + 1]
}

async function dansLeBureauCache(sortie, voie, essais) {
  const dire = (objet) => appendFileSync(sortie, `${JSON.stringify(objet)}\n`)
  try {
    for (let i = 0; i < essais; i += 1) dire(await unEssai(voie, PREMIER_PORT + i))
    dire({ fini: true })
  } catch (erreur) {
    dire({ erreur: erreur.message })
  }
}

async function principal() {
  const voie = option('--voie', 'rapide')
  const essais = Number(option('--essais', '5'))
  const sortie = option('--sortie-interne')
  if (sortie) return dansLeBureauCache(sortie, voie, essais)
  commandeDeLaVoie(voie, [])
  if (!(await versionAJour(RACINE)))
    throw new Error(
      'interface compilée absente ou périmée : node scripts/construire-interface-compilee.mjs'
    )
  const dossier = mkdtempSync(join(tmpdir(), 'autowin-banc-sortie-'))
  const releve = join(dossier, 'releve.jsonl')
  const interne = [fileURLToPath(import.meta.url), '--sortie-interne', releve]
  interne.push('--essais', String(essais), '--voie', voie)
  const lanceur = ['-NoProfile', '-File', join(RACINE, 'scripts', 'hdesk-lancer.ps1')]
  lanceur.push('-Id', `banc-demarrage-${process.pid}`, '-Executable', process.execPath)
  lanceur.push(
    '-Arguments',
    interne.map((a) => `"${a}"`).join(' '),
    '-Travail',
    'Banc de demarrage'
  )
  spawn('powershell', lanceur, { stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true })
  const mesures = []
  const limite = Date.now() + essais * (ESSAI_MAX_MS + 15_000)
  try {
    while (Date.now() < limite) {
      await pause(200)
      if (!existsSync(releve)) continue
      const lignes = readFileSync(releve, 'utf8').split('\n').slice(0, -1)
      for (const ligne of lignes.slice(mesures.length).map((texte) => JSON.parse(texte))) {
        if (ligne.erreur) throw new Error(ligne.erreur)
        if (ligne.fini) {
          const resume = Object.keys(mesures[0]).map(
            (cle) => `${cle} ${mediane(mesures.map((mesure) => mesure[cle]))} ms`
          )
          return console.log(`médiane (${voie}, ${essais} essais) : ${resume.join(' · ')}`)
        }
        mesures.push(ligne)
        console.log(JSON.stringify(ligne))
      }
    }
    throw new Error('le banc n’a pas rendu ses mesures')
  } finally {
    rmSync(dossier, { recursive: true, force: true })
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  principal().catch((erreur) => {
    console.error(erreur.message)
    process.exitCode = 1
  })
