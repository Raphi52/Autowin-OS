/**
 * TEXTES COUPÉS PAR UN CHANGEMENT DE STYLE : ouvre chaque vue d'Autowin et compare les libellés coupés ou passés à la ligne, avant et après.
 *
 * Pourquoi il existe : une police, une taille ou une langue change la largeur de TOUS les libellés
 * d'un coup. Une capture par vue se lit à l'œil et laisse passer la fin de mot qui manque dans un
 * bouton. Ici la mesure est faite par la page elle-même : les bords du texte contre ceux du premier
 * parent qui coupe ce qui dépasse.
 *
 * Usage : node scripts/textes-coupes.mjs --avant <feuille.css> [--theme <id>[,<id>]] [--vues chat,settings]
 *           [--conversation <id> --donnees <racine>] [--largeur 1500] [--hauteur 900]
 *           [--instance-id <id>] [--tout]
 *   `--avant` : la feuille qui REMET l'ancien style (ex. `:root{--font:'Segoe UI'}`). Elle est posée
 *   puis retirée sur la même page : seul le style diffère entre les deux mesures.
 *   `--theme` : thèmes du registre (défaut : celui de l'instance). `--tout` : liste aussi les textes
 *   raccourcis par « … » et ceux déjà coupés avant, sinon seulement comptés.
 *   L'app tourne dans une instance cachée, sur le code en cours (scripts/avec-instance-headless.mjs).
 *
 * Codes : 0 = aucun texte nouvellement coupé net ; 1 = au moins un, listé dans `nouveaux` ; 2 = usage ;
 *         3 = app injoignable ou vue absente. Sans faire échouer, car la mise en page l'a prévu : un
 *         texte qui finit par « … » (`raccourcis`) et un libellé qui passe à la ligne (`aLaLigne`).
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bailDeviceMetricsOverride } from './cdp-device-metrics.mjs'
import { racineDepot } from './racine-depot.mjs'
import {
  estIdDeConversation,
  racineDonneesInstance,
  retirerSemence,
  semerConversation
} from './semer-conversation.mjs'
import { VUES_CONNUES, baseDuThemeDemande, resoudreVue } from './ui-capture.mjs'

/** Les options, ou `{ erreur }`. Pure. */
export function lireOptions(argv) {
  const valeur = (nom, defaut) => {
    const i = argv.indexOf(nom)
    return i >= 0 ? argv[i + 1] : defaut
  }
  const avant = valeur('--avant')
  if (!avant || avant.startsWith('--')) return { erreur: '--avant <feuille.css> est obligatoire' }
  const demandees = valeur('--vues')?.split(',')
  const vues = demandees ? demandees.map(resoudreVue) : VUES_CONNUES
  const inconnue = vues.findIndex((v) => !v)
  if (inconnue >= 0) return { erreur: `vue inconnue : ${demandees[inconnue]}` }
  const conversation = valeur('--conversation')
  if (conversation !== undefined && !estIdDeConversation(conversation))
    return { erreur: `conversation invalide : ${conversation}` }
  return {
    avant,
    vues,
    themes: valeur('--theme')?.split(',') ?? [undefined],
    conversation,
    donnees: valeur('--donnees'),
    port: valeur('--port'),
    instanceId: valeur('--instance-id', `textes-coupes-${process.pid}`),
    largeur: Number(valeur('--largeur', 1500)),
    hauteur: Number(valeur('--hauteur', 900)),
    tout: argv.includes('--tout')
  }
}

/**
 * Ce que le changement a coupé, réparé, ou fait passer à la ligne. `avant` et `apres` sont les
 * relevés de la même page : `{ cle, texte, coupe, points, lignes, libelle }`, `coupe` en pixels perdus,
 * `points` vrai quand la coupe s'affiche « … ». Un texte déjà coupé n'est nouveau que s'il perd au
 * moins 4 px de plus. Pure.
 */
export function comparer(avant, apres) {
  const parCle = new Map(avant.map((t) => [t.cle, t]))
  const nouveaux = []
  const raccourcis = []
  const repares = []
  const aLaLigne = []
  const deja = []
  for (const t of apres) {
    const a = parCle.get(t.cle)
    if (!a) continue
    if (t.coupe > 0 && t.coupe >= a.coupe + (a.coupe > 0 ? 4 : 1))
      (t.points ? raccourcis : nouveaux).push({ ...t, avant: a.coupe })
    else if (t.coupe > 0) deja.push(t)
    else if (a.coupe > 0) repares.push({ ...t, avant: a.coupe })
    if (t.libelle && t.lignes > a.lignes) aLaLigne.push({ ...t, avant: a.lignes })
  }
  return { nouveaux, raccourcis, repares, aLaLigne, deja }
}

/** Exécutée DANS la page : chaque texte visible, ce qu'il perd, et sur combien de lignes il tient. */
function releverDansLaPage() {
  const chemin = (el) => {
    const bouts = []
    for (let e = el; e && e !== document.body && bouts.length < 6; e = e.parentElement) {
      const test = e.getAttribute('data-testid')
      const rang = [...(e.parentElement?.children ?? [])].indexOf(e)
      const classe = typeof e.className === 'string' ? e.className.trim().split(/\s+/)[0] : ''
      bouts.unshift(
        test ? `[${test}]` : `${e.tagName.toLowerCase()}${classe ? '.' + classe : ''}:${rang}`
      )
      if (test) break
    }
    return bouts.join(' > ')
  }
  const releve = []
  const marcheur = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let n = marcheur.nextNode(); n; n = marcheur.nextNode()) {
    const texte = n.data.trim().replace(/\s+/g, ' ')
    const el = n.parentElement
    if (!texte || !el || /^(SCRIPT|STYLE|NOSCRIPT|OPTION|TEXTAREA)$/.test(el.tagName)) continue
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue
    const plage = document.createRange()
    plage.selectNodeContents(n)
    const rects = [...plage.getClientRects()].filter((r) => r.width > 0 && r.height > 0)
    if (!rects.length) continue
    const gauche = Math.min(...rects.map((r) => r.left))
    const droite = Math.max(...rects.map((r) => r.right))
    let coupe = 0
    let points = false
    for (let p = el; p && p !== document.body; p = p.parentElement) {
      const s = getComputedStyle(p)
      // Une zone qui défile ne coupe rien : le texte reste atteignable.
      if (/auto|scroll/.test(s.overflowX)) break
      if (!/hidden|clip/.test(s.overflowX)) continue
      const b = p.getBoundingClientRect()
      // Texte caché exprès pour les lecteurs d'écran (boîte d'un pixel), ou panneau replié.
      if (b.width > 2 && b.height > 2) {
        coupe = Math.max(0, droite - b.right, b.left - gauche)
        points = s.textOverflow === 'ellipsis' || s.webkitLineClamp !== 'none'
      }
      break
    }
    releve.push({
      cle: `${chemin(el)}|${texte.slice(0, 80)}`,
      texte: texte.slice(0, 80),
      ou: chemin(el),
      coupe: coupe > 1 ? Math.round(coupe) : 0,
      points,
      lignes: new Set(rects.map((r) => Math.round(r.top / 4))).size,
      libelle: Boolean(
        el.closest('button,a,summary,th,label,h1,h2,h3,h4,[role=tab],[role=menuitem]')
      )
    })
  }
  return releve
}

const dormir = (ms) => new Promise((r) => setTimeout(r, ms))

async function ouvrirPage(port) {
  for (let essai = 0; ; essai++) {
    try {
      const cibles = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
      const page = cibles.find((c) => c.type === 'page')
      if (page) return page.webSocketDebuggerUrl
    } catch (erreur) {
      if (essai >= 40) throw erreur
    }
    if (essai >= 40) throw new Error(`aucune page Autowin sur le port ${port}`)
    await dormir(500)
  }
}

/** La vue est active et son texte ne bouge plus : une vue qui charge ses données se mesurerait vide. */
async function attendreLaVue(evaluer, vue) {
  let precedent = -1
  for (let i = 0; i < 24; i++) {
    await dormir(400)
    const taille = await evaluer(`(() => {
      const b = document.querySelector('[data-testid="nav-${vue}"]')
      const active = b?.className.includes('active') || b?.getAttribute('aria-current')
      return active && !document.documentElement.classList.contains('vue-en-transition') ? document.body.innerText.length : -1
    })()`)
    if (i > 1 && taille >= 0 && taille === precedent) return
    precedent = taille
  }
}

async function relever(options) {
  const socket = new WebSocket(await ouvrirPage(options.port))
  await new Promise((ok, ko) => ((socket.onopen = ok), (socket.onerror = ko)))
  let id = 0
  const attente = new Map()
  socket.onmessage = ({ data }) => {
    const m = JSON.parse(data)
    const suite = attente.get(m.id)
    if (!suite) return
    attente.delete(m.id)
    if (m.error) suite.ko(new Error(m.error.message))
    else suite.ok(m.result)
  }
  const envoyer = (method, params = {}) =>
    new Promise((ok, ko) => {
      attente.set(++id, { ok, ko })
      socket.send(JSON.stringify({ id, method, params }))
    })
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
  const liberer = await bailDeviceMetricsOverride(envoyer, {
    width: options.largeur,
    height: options.hauteur,
    deviceScaleFactor: 1,
    mobile: false
  })
  const registre = readFileSync(
    new URL('../src/renderer/src/theme-mode.ts', import.meta.url),
    'utf8'
  )
  const feuille = JSON.stringify(readFileSync(resolve(options.avant), 'utf8'))
  const mesurer = `document.fonts.ready.then(() => (${releverDansLaPage})())`
  const resultats = []
  try {
    for (let i = 0; i < 60; i++) {
      if (await evaluer(`Boolean(document.querySelector('[data-testid^="nav-"]'))`)) break
      await dormir(500)
    }
    if (options.conversation)
      await evaluer(
        `localStorage.setItem('autowin.chat.derniereConversation', ${JSON.stringify(options.conversation)})`
      )
    for (const theme of options.themes) {
      if (theme !== undefined) {
        const base = baseDuThemeDemande(theme, registre)
        if (!base) throw new Error(`thème inconnu : ${theme}`)
        await evaluer(`(() => {
          const r = document.documentElement
          ${theme === 'sombre' ? "r.removeAttribute('data-theme')" : `r.setAttribute('data-theme', '${theme}')`}
          ${base === 'clair' ? "r.setAttribute('data-base', 'clair')" : "r.removeAttribute('data-base')"}
        })()`)
      }
      for (const vue of options.vues) {
        const presente = await evaluer(
          `(() => { const b = document.querySelector('[data-testid="nav-${vue}"]'); b?.click(); return Boolean(b) })()`
        )
        if (!presente) {
          resultats.push({ theme, vue, absente: true })
          continue
        }
        await attendreLaVue(evaluer, vue)
        const apres = await evaluer(mesurer)
        await evaluer(
          `(() => { const s = document.createElement('style'); s.id = 'aw-avant'; s.textContent = ${feuille}; document.head.append(s) })()`
        )
        await dormir(250)
        const avant = await evaluer(mesurer)
        await evaluer(`document.getElementById('aw-avant').remove()`)
        resultats.push({ theme, vue, textes: apres.length, ...comparer(avant, apres) })
      }
    }
  } finally {
    await liberer().catch(() => {})
    socket.close()
  }
  return resultats
}

function relancerDansUneInstanceCachee(argv, options) {
  const dossier = dirname(fileURLToPath(import.meta.url))
  let semence
  let destination
  if (options.conversation) {
    const racine = racineDepot()
    destination = racineDonneesInstance(racine, options.instanceId)
    const source = resolve(options.donnees ?? resolve(racine, '.autowin-data', 'autowin-os'))
    semence = semerConversation({ source, destination, id: options.conversation })
    if (!semence.ok) return { code: 3, erreur: `${semence.echec} (${source})` }
  }
  const { status } = spawnSync(
    process.execPath,
    [
      resolve(dossier, 'avec-instance-headless.mjs'),
      '--instance-id',
      options.instanceId,
      '--code-dev',
      '--',
      'node',
      fileURLToPath(import.meta.url),
      ...argv
    ],
    { stdio: 'inherit', windowsHide: true }
  )
  if (semence) retirerSemence(destination, semence)
  return { code: status ?? 3 }
}

async function principal() {
  const argv = process.argv.slice(2)
  const options = lireOptions(argv)
  const rendre = (charge, code) => {
    console.log(JSON.stringify(charge, null, 1))
    process.exitCode = code
  }
  if (options.erreur) return rendre({ ok: false, erreur: options.erreur }, 2)
  if (!existsSync(resolve(options.avant)))
    return rendre({ ok: false, erreur: `feuille introuvable : ${options.avant}` }, 2)
  if (options.port === undefined) {
    const { code, erreur } = relancerDansUneInstanceCachee(argv, options)
    if (erreur) rendre({ ok: false, erreur }, code)
    process.exitCode = code
    return
  }
  try {
    const vues = await relever(options)
    const court = vues.map(({ deja, raccourcis, ...v }) => ({
      ...v,
      ...(deja && { raccourcis: options.tout ? raccourcis : raccourcis.length }),
      ...(deja && { dejaCoupes: options.tout ? deja : deja.length })
    }))
    const nouveaux = vues.reduce((n, v) => n + (v.nouveaux?.length ?? 0), 0)
    const absentes = vues.filter((v) => v.absente).length
    rendre({ ok: !nouveaux && !absentes, nouveaux, vues: court }, absentes ? 3 : nouveaux ? 1 : 0)
  } catch (erreur) {
    rendre({ ok: false, erreur: String(erreur?.message ?? erreur) }, 3)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await principal()
