#!/usr/bin/env node
/**
 * COÛT D'UNE PAGE DU FIL (brouillon /draft, ```html-interactif) — processeur pris au repos et au défilement, page montrée puis retirée.
 *
 * Pourquoi : `html-interactif-apercu.mjs` dit si une page marche, jamais ce qu'elle coûte. Un
 * brouillon qui repeint sans arrêt fait ramer tout le chat sans lever la moindre erreur. Cette sonde
 * ouvre une VRAIE conversation dans une instance cachée de l'app et compare, page par page :
 *   - `avec` : la page au milieu du fil, sans aucun geste ;
 *   - `sans` : la même place, cadre retiré. L'écart est ce que la page coûte.
 * Le processeur est lu par processus (affichage de l'app, page isolée, carte graphique) : un temps de
 * calcul, pas un temps d'attente, donc comparable même quand le poste est chargé.
 *
 * Usage : node scripts/cout-page-interactive.mjs --conversation <id> [--secondes 6] [--max <n>]
 * Sortie : JSON { pages: [{ rang, hauteur, avec, sans, ecart }] } en millisecondes de processeur par
 * seconde ; `trous` = attentes de plus de 50 ms entre deux images de l'app. Code 2 = usage ou aucune
 * page trouvée, 3 = instance injoignable.
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { racineDepot } from './racine-depot.mjs'
import {
  estIdDeConversation,
  racineDonneesInstance,
  retirerSemence,
  semerConversation
} from './semer-conversation.mjs'

const pause = (ms) => new Promise((ok) => setTimeout(ok, ms))
const arrondi = (v) => Math.round(v * 10) / 10

/**
 * Processeur consommé entre deux relevés `SystemInfo.getProcessInfo`, en ms par seconde. Pure. Les
 * cadres isolés ont leur propre processus d'affichage : tout ce qui n'est pas celui de l'app est à
 * la page. Un processus né entre les deux relevés compte depuis zéro.
 */
export function coutParProcessus(avant, apres, dureeMs, idApp) {
  const depart = new Map(avant.map((p) => [p.id, p.cpuTime]))
  const cout = { app: 0, page: 0, graphique: 0 }
  for (const p of apres) {
    const ms = (Math.max(0, p.cpuTime - (depart.get(p.id) ?? 0)) * 1000 * 1000) / dureeMs
    if (p.type === 'GPU') cout.graphique += ms
    else if (p.type === 'renderer') cout[p.id === idApp ? 'app' : 'page'] += ms
  }
  cout.total = cout.app + cout.page + cout.graphique
  return Object.fromEntries(Object.entries(cout).map(([nom, v]) => [nom, arrondi(v)]))
}

function argument(nom, defaut) {
  const i = process.argv.indexOf(nom)
  return i > 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : defaut
}

async function connecter(url) {
  const ws = new WebSocket(url)
  await new Promise((ok, ko) => {
    ws.onopen = ok
    ws.onerror = () => ko(new Error(`connexion refusée : ${url}`))
  })
  let id = 0
  const attente = new Map()
  const envoyer = (method, params = {}) =>
    new Promise((ok, ko) => {
      const n = ++id
      attente.set(n, (m) =>
        m.error ? ko(new Error(`${method} : ${m.error.message}`)) : ok(m.result)
      )
      ws.send(JSON.stringify({ id: n, method, params }))
    })
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data)
    if (m.id) {
      attente.get(m.id)?.(m)
      attente.delete(m.id)
    } else if (m.method === 'Page.screencastFrame')
      void envoyer('Page.screencastFrameAck', { sessionId: m.params.sessionId }).catch(() => {})
  }
  const evaluer = async (expression) => {
    const r = await envoyer('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true
    })
    if (r.exceptionDetails)
      throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
    return r.result?.value
  }
  return { ws, envoyer, evaluer }
}

/** Images de l'app pendant `ms` : combien, et combien d'attentes de plus de 50 ms. */
const RELEVER_LES_IMAGES = `(ms, defiler) => new Promise((ok) => {
  const fil = document.querySelector('.chat-scroll')
  const debut = performance.now()
  let avant = debut, images = 0, trous = 0, pire = 0, sens = 1
  const pas = (t) => {
    const ecart = t - avant
    if (images > 0 && ecart > 50) trous += 1
    if (images > 0) pire = Math.max(pire, ecart)
    avant = t
    images += 1
    if (defiler && fil) {
      const y = fil.scrollTop
      fil.scrollTop = y + 24 * sens
      if (fil.scrollTop === y) sens = -sens
    }
    if (t - debut < ms) requestAnimationFrame(pas)
    else ok({ images: Math.round((images * 1000) / (t - debut)), trous, pire: Math.round(pire) })
  }
  requestAnimationFrame(pas)
})`

async function sonder(port, conversation, secondes, max) {
  const base = `http://127.0.0.1:${port}`
  const version = await (await fetch(`${base}/json/version`)).json()
  const cible = (await (await fetch(`${base}/json/list`)).json()).find((t) => t.type === 'page')
  if (!cible) return { code: 3, rapport: { erreur: `aucune fenêtre sur le port ${port}` } }
  const navigateur = await connecter(version.webSocketDebuggerUrl)
  const app = await connecter(cible.webSocketDebuggerUrl)
  await app.envoyer('Page.enable')
  // Une instance cachée n'a ni écran ni focus : sans cela elle ne dessine presque rien.
  await app.envoyer('Page.startScreencast', { format: 'jpeg', quality: 10, maxWidth: 320 })
  await app.envoyer('Emulation.setFocusEmulationEnabled', { enabled: true })
  await app.evaluer(
    `localStorage.setItem('autowin.chat.derniereConversation', ${JSON.stringify(conversation)})`
  )
  const ouverte = `document.querySelector('[data-active-conversation-id]')?.getAttribute('data-active-conversation-id') === ${JSON.stringify(conversation)}`
  const limite = Date.now() + 120_000
  while (!(await app.evaluer(ouverte).catch(() => false))) {
    if (Date.now() > limite) return { code: 2, rapport: { erreur: 'conversation non ouverte' } }
    await app.evaluer(`document.querySelector('[data-testid="nav-chat"]')?.click()`).catch(() => 0)
    await pause(1000)
  }
  await pause(4000)

  const processus = async () => (await navigateur.envoyer('SystemInfo.getProcessInfo')).processInfo
  const idApp = (await processus())
    .filter((p) => p.type === 'renderer')
    .sort((a, b) => b.cpuTime - a.cpuTime)[0]?.id
  const mesurer = async (defiler) => {
    const avant = await processus()
    const debut = performance.now()
    const images = await app.evaluer(`(${RELEVER_LES_IMAGES})(${secondes * 1000}, ${defiler})`)
    return {
      ...coutParProcessus(avant, await processus(), performance.now() - debut, idApp),
      ...images
    }
  }
  const PAGES = `[...document.querySelectorAll('[data-testid="chat-inline-html-interactif"]')]`
  // Le fil ne monte que les messages proches de l'écran : on remonte jusqu'à la première page.
  const enHaut = `(() => { const f = document.querySelector('.chat-scroll'); const y = f.scrollTop; f.scrollTop = y - 900; return f.scrollTop === y })()`
  for (let pas = 0; pas < 200; pas += 1) {
    if ((await app.evaluer(`${PAGES}.length`)) > 0) break
    if ((await app.evaluer(enHaut)) && pas > 20) break
    await pause(400)
  }
  const nombre = Math.min(max, await app.evaluer(`${PAGES}.length`))
  const pages = []
  for (let rang = nombre - 1; rang >= 0; rang -= 1) {
    const centrer = `${PAGES}[${rang}].scrollIntoView({ block: 'center' })`
    await app.evaluer(centrer)
    await pause(6000)
    await app.evaluer(centrer)
    const hauteur = await app.evaluer(`${PAGES}[${rang}].getBoundingClientRect().height`)
    await pause(2000)
    const avec = { repos: await mesurer(false), defilement: await mesurer(true) }
    await app.evaluer(centrer)
    await app.evaluer(
      `${PAGES}.forEach((p) => { const c = p.querySelector('iframe'); if (c) c.src = 'about:blank' })`
    )
    await pause(2500)
    const sans = { repos: await mesurer(false), defilement: await mesurer(true) }
    pages.push({
      rang,
      hauteur,
      avec,
      sans,
      ecart: {
        repos: arrondi(avec.repos.total - sans.repos.total),
        defilement: arrondi(avec.defilement.total - sans.defilement.total)
      }
    })
  }
  navigateur.ws.close()
  app.ws.close()
  return nombre > 0
    ? { code: 0, rapport: { conversation, secondes, pages } }
    : { code: 2, rapport: { erreur: 'aucune page interactive dans cette conversation' } }
}

async function main() {
  const conversation = argument('--conversation')
  const secondes = Number(argument('--secondes', '6'))
  const max = Number(argument('--max', '3'))
  if (!estIdDeConversation(conversation) || !(secondes > 0) || !(max > 0)) {
    console.error('usage : node scripts/cout-page-interactive.mjs --conversation <id>')
    return 2
  }
  const port = Number(argument('--port'))
  if (Number.isInteger(port)) {
    const { code, rapport } = await sonder(port, conversation, secondes, max)
    console.log(JSON.stringify(rapport, null, 2))
    return code
  }
  // Lancé à la main : la conversation est copiée dans une instance cachée, et la copie retirée après.
  const racine = racineDepot()
  const instance = argument('--instance-id', `cout-page-${process.pid}`)
  const destination = racineDonneesInstance(racine, instance)
  if (existsSync(resolve(destination, 'conversations.json'))) {
    console.error(`instance déjà peuplée : ${instance}`)
    return 2
  }
  const semence = semerConversation({
    source: resolve(racine, '.autowin-data', 'autowin-os'),
    destination,
    id: conversation
  })
  if (!semence.ok) {
    console.error(`conversation non copiée : ${semence.echec}`)
    return 2
  }
  const ici = fileURLToPath(import.meta.url)
  const { status } = spawnSync(
    process.execPath,
    [
      resolve(dirname(ici), 'avec-instance-headless.mjs'),
      '--code-dev',
      '--instance-id',
      instance,
      '--attendre',
      argument('--attendre', '240'),
      '--',
      process.execPath,
      ici,
      ...process.argv.slice(2)
    ],
    { stdio: 'inherit', windowsHide: true }
  )
  retirerSemence(destination, semence)
  return status ?? 3
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().then(
    (code) => process.exit(code),
    (erreur) => {
      console.error(String(erreur?.stack ?? erreur))
      process.exit(3)
    }
  )
}
