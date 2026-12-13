#!/usr/bin/env node
/**
 * Banc de test d'une extension de navigateur NON empaquetée, sur un vrai site, sans toucher
 * l'écran de l'utilisateur.
 *
 * Pourquoi : tester une extension demandait à chaque fois de réécrire le même client de
 * débogage (charger l'extension, ouvrir la page, compter les onglets ouverts, lire la console).
 * Chrome ignore `--load-extension` depuis ses versions récentes : la seule voie est
 * `Extensions.loadUnpacked`, sur un Chrome lancé avec `--enable-unsafe-extension-debugging`.
 *
 * Prérequis : un Chrome lancé dans le bureau caché, par exemple
 *   bureau_cache_lancer chrome.exe "--remote-debugging-port=9377 --enable-unsafe-extension-debugging
 *     --no-first-run --no-default-browser-check --window-size=1400,900 about:blank"
 *
 * Usage :
 *   node scripts/extension-chrome.mjs --port 9377 [--extension <dossier>] --url <adresse>
 *     [--cliquer "<début du texte d'un lien ou bouton>"] [--console "<texte à relever>"]
 *     [--present "<sélecteur CSS>"]... [--attente <secondes, défaut 10>]
 *
 * Sortie : un JSON (onglets ouverts pendant le scénario, lignes de console relevées, éléments
 * présents à la fin). `--extension` peut s'omettre quand l'extension est déjà chargée.
 * Le clic est un VRAI clic souris (Input.dispatchMouseEvent), pas un element.click() : un site
 * peut distinguer les deux, et l'extension doit réagir au geste de l'utilisateur.
 */
import WebSocket from 'ws'
import { pathToFileURL } from 'node:url'

export function analyserArguments(argv) {
  const opts = {
    port: null,
    extension: null,
    url: null,
    cliquer: null,
    console: null,
    present: [],
    attente: 10
  }
  for (let i = 0; i < argv.length; i++) {
    const cle = argv[i]
    const valeur = argv[i + 1]
    if (!cle.startsWith('--')) throw new Error(`argument inattendu : ${cle}`)
    if (valeur === undefined || valeur.startsWith('--'))
      throw new Error(`valeur manquante après ${cle}`)
    i++
    switch (cle) {
      case '--port':
        opts.port = Number(valeur)
        break
      case '--extension':
        opts.extension = valeur
        break
      case '--url':
        opts.url = valeur
        break
      case '--cliquer':
        opts.cliquer = valeur
        break
      case '--console':
        opts.console = valeur
        break
      case '--present':
        opts.present.push(valeur)
        break
      case '--attente':
        opts.attente = Number(valeur)
        break
      default:
        throw new Error(`option inconnue : ${cle}`)
    }
  }
  if (!Number.isInteger(opts.port) || opts.port <= 0)
    throw new Error('--port <n> est obligatoire (port de débogage du Chrome de test)')
  if (!opts.url) throw new Error('--url <adresse> est obligatoire')
  if (!(opts.attente >= 0)) throw new Error('--attente doit être un nombre de secondes')
  return opts
}

/**
 * Les onglets ouverts PENDANT le scénario, d'après les événements Target reçus : chaque onglet
 * créé, avec la dernière adresse qu'il a portée (un onglet de pub naît souvent sur about:blank
 * puis change d'adresse) et s'il a été refermé ensuite.
 */
export function bilanOnglets(evenements) {
  const onglets = new Map()
  for (const e of evenements) {
    const info = e.params?.targetInfo
    if (e.method === 'Target.targetCreated' && info?.type === 'page') {
      onglets.set(info.targetId, { adresses: [info.url || ''], ferme: false, t: e.t })
    } else if (e.method === 'Target.targetInfoChanged' && onglets.has(info?.targetId)) {
      const o = onglets.get(info.targetId)
      if (info.url && o.adresses.at(-1) !== info.url) o.adresses.push(info.url)
    } else if (e.method === 'Target.targetDestroyed' && onglets.has(e.params?.targetId)) {
      onglets.get(e.params.targetId).ferme = true
    }
  }
  return [...onglets.values()].map((o) => ({
    adresse: o.adresses.filter((a) => a && a !== 'about:blank').at(-1) || o.adresses.at(-1),
    adresses: o.adresses,
    ouvertA: o.t,
    ferme: o.ferme
  }))
}

function connecter(url) {
  return new Promise((resoudre, rejeter) => {
    const ws = new WebSocket(url, { perMessageDeflate: false })
    let id = 0
    const attente = new Map()
    const ecouteurs = []
    ws.on('message', (brut) => {
      const d = JSON.parse(brut.toString())
      if (d.id && attente.has(d.id)) {
        attente.get(d.id)(d)
        attente.delete(d.id)
      } else ecouteurs.forEach((f) => f(d))
    })
    ws.on('error', rejeter)
    ws.on('open', () =>
      resoudre({
        envoyer: (method, params = {}) =>
          new Promise((r) => {
            const i = ++id
            attente.set(i, r)
            ws.send(JSON.stringify({ id: i, method, params }))
          }),
        ecouter: (f) => ecouteurs.push(f),
        fermer: () => ws.close()
      })
    )
  })
}

async function evaluer(c, expression) {
  const r = await c.envoyer('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true
  })
  if (r.error) throw new Error(r.error.message)
  if (r.result?.exceptionDetails)
    throw new Error(
      r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text
    )
  return r.result?.result?.value
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms))

// Repère un lien ou un bouton VISIBLE dont le texte commence par `texte` et rend le centre de sa
// boîte, une fois immobile : deux lectures identiques de suite, sinon un clic sur une position
// périmée tombe à côté. Hors de la vue, on y descend à la MOLETTE : un site à défilement animé
// (Lenis, par exemple) ramène la page à sa propre position après un scrollIntoView.
async function positionStable(c, texte) {
  const cherche = `(()=>{const t=${JSON.stringify(texte.toLowerCase())};
    const x=[...document.querySelectorAll('a,button,[role=button]')].find(e=>(e.innerText||'').trim().toLowerCase().startsWith(t)&&e.offsetParent);
    if(!x)return null;const r=x.getBoundingClientRect();
    return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2),texte:x.innerText.trim().slice(0,60),
      ecart:r.top<0||r.bottom>innerHeight?Math.round(r.top+r.height/2-innerHeight/2):0,milieu:{x:Math.round(innerWidth/2),y:Math.round(innerHeight/2)}}})()`
  let precedente = ''
  for (let i = 0; i < 30; i++) {
    const pos = await evaluer(c, cherche)
    if (pos?.ecart) {
      await c.envoyer('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: pos.milieu.x,
        y: pos.milieu.y,
        deltaX: 0,
        deltaY: pos.ecart
      })
      precedente = ''
      await pause(1200)
      continue
    }
    const cle = JSON.stringify(pos)
    if (pos && cle === precedente) return { x: pos.x, y: pos.y, texte: pos.texte }
    precedente = cle
    await pause(400)
  }
  return null
}

export async function jouer(opts) {
  const base = `http://127.0.0.1:${opts.port}`
  const t0 = Date.now()
  const seconde = () => Math.round((Date.now() - t0) / 10) / 100
  const resultat = {
    url: opts.url,
    extension: null,
    clic: null,
    console: [],
    onglets: [],
    present: {}
  }

  const navigateur = await connecter(
    (await (await fetch(`${base}/json/version`)).json()).webSocketDebuggerUrl
  )
  if (opts.extension) {
    const r = await navigateur.envoyer('Extensions.loadUnpacked', { path: opts.extension })
    if (r.error)
      throw new Error(
        `chargement de l'extension refusé : ${r.error.message} (Chrome lancé sans --enable-unsafe-extension-debugging ?)`
      )
    resultat.extension = r.result.id
  }
  const page = (await (await fetch(`${base}/json/list`)).json()).find(
    (x) => x.type === 'page' && !x.url.startsWith('chrome-extension://')
  )
  if (!page) throw new Error('aucun onglet de page dans le Chrome de test')

  const evenements = []
  navigateur.ecouter((d) => {
    if (!d.method?.startsWith('Target.')) return
    if (d.params?.targetInfo?.targetId === page.id || d.params?.targetId === page.id) return
    evenements.push({ ...d, t: seconde() })
  })
  await navigateur.envoyer('Target.setDiscoverTargets', { discover: true })
  // setDiscoverTargets rejoue un targetCreated pour chaque cible DÉJÀ ouverte : on les oublie,
  // seuls comptent les onglets nés pendant le scénario.
  await pause(300)
  evenements.length = 0

  const c = await connecter(page.webSocketDebuggerUrl)
  c.ecouter((d) => {
    if (d.method !== 'Runtime.consoleAPICalled' || !opts.console) return
    const ligne = d.params.args.map((a) => a.value ?? a.description ?? '').join(' ')
    if (ligne.includes(opts.console))
      resultat.console.push({ t: seconde(), ligne: ligne.slice(0, 200) })
  })
  await c.envoyer('Runtime.enable')
  await c.envoyer('Page.enable')
  await c.envoyer('Page.navigate', { url: opts.url })

  if (opts.cliquer) {
    await pause(4000)
    const pos = await positionStable(c, opts.cliquer)
    if (!pos) throw new Error(`aucun lien ni bouton visible ne commence par « ${opts.cliquer} »`)
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await c.envoyer('Input.dispatchMouseEvent', {
        type,
        x: pos.x,
        y: pos.y,
        button: 'left',
        clickCount: type === 'mouseMoved' ? 0 : 1
      })
    }
    resultat.clic = { ...pos, t: seconde() }
  }
  await pause(opts.attente * 1000)

  resultat.adresseFinale = await evaluer(c, 'location.href')
  for (const selecteur of opts.present) {
    resultat.present[selecteur] = await evaluer(
      c,
      `document.querySelectorAll(${JSON.stringify(selecteur)}).length`
    )
  }
  resultat.onglets = bilanOnglets(evenements)
  resultat.ongletsOuvertsALaFin = (await (await fetch(`${base}/json/list`)).json())
    .filter((x) => x.type === 'page')
    .map((x) => x.url)
  c.fermer()
  navigateur.fermer()
  return resultat
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  try {
    const resultat = await jouer(analyserArguments(process.argv.slice(2)))
    console.log(JSON.stringify(resultat, null, 1))
    process.exit(0)
  } catch (e) {
    console.error(`extension-chrome : ${e.message}`)
    process.exit(1)
  }
}
