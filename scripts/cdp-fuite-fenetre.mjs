/**
 * CE QUE LA FENÊTRE NE LIBÈRE PAS — rejoue un geste en boucle dans une instance cachée et rend la mémoire et les éléments retenus après ramassage.
 *
 * Un relevé de mémoire totale (`memoire.jsonl`) dit QUE la fenêtre grossit, jamais quel geste la fait
 * grossir. Ici chaque geste part du même état et y revient (premier fil ouvert), et on ne mesure
 * qu'après un ramassage forcé : ce qui monte encore de tour en tour est retenu, pas en attente.
 * Le geste `temoin` ne fait rien pendant le même temps : sa pente est le bruit à retrancher.
 * Le tas JavaScript n'est qu'une part de la fenêtre : `priveeMo` et `toilesMo` (surfaces de dessin)
 * viennent d'un relevé natif, pris AVANT le ramassage (`…Avant`) puis après. Un écart durable entre les
 * deux = de la mémoire rendue seulement quand le ramasse-miettes veut bien passer.
 * Le geste `veille` quitte l'Accueil assez longtemps pour que son décor soit libéré, puis y revient :
 * les 5 min de `DECOR_VEILLE_MS` y sont ramenées à une seconde.
 *
 * Usage : node scripts/cdp-fuite-fenetre.mjs --conversations <id,id,…> [--gestes temoin,fil,knowledge,accueil,veille]
 *              [--tours 8] [--pause 2500] [--out <rapport.json>] [--instantane <dossier>]
 *              [--donnees <racine de données à copier>]
 * `--instantane` écrit un instantané du tas (ouvrable dans les outils de Chrome) avant et après chaque
 * geste. Sans `--port`, la sonde copie les conversations dans une instance neuve, s'y relance, puis
 * efface l'instance. Jamais dans l'app ouverte de l'utilisateur.
 * Sortie 0 = mesures rendues ; 2 = arguments ou copie refusés ; 3 = page introuvable ; 4 = geste non constaté.
 */
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'
import { racineDepot } from './racine-depot.mjs'
import { racineDonneesInstance, semerConversation } from './semer-conversation.mjs'

const argument = (nom, defaut) => {
  const i = process.argv.indexOf(nom)
  return i >= 0 ? process.argv[i + 1] : defaut
}
const attendre = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * Pente (par tour) de chaque compteur, sur la seconde moitié des relevés : les premiers tours
 * remplissent des caches bornés, ce n'est pas une fuite. Moindres carrés. Pure.
 */
export function pentes(releves) {
  const utiles = releves.slice(Math.floor(releves.length / 2))
  if (utiles.length < 2) return {}
  const milieu = (utiles.length - 1) / 2
  const variance = utiles.reduce((s, _r, i) => s + (i - milieu) ** 2, 0)
  return Object.fromEntries(
    Object.keys(utiles[0])
      .filter((cle) => utiles.every((r) => typeof r[cle] === 'number'))
      .map((cle) => {
        const moyenne = utiles.reduce((s, r) => s + r[cle], 0) / utiles.length
        const covariance = utiles.reduce((s, r, i) => s + (i - milieu) * (r[cle] - moyenne), 0)
        return [cle, Math.round((covariance / variance) * 100) / 100]
      })
  )
}

/** Copie plusieurs conversations : `semerConversation` réécrit le stockage à chaque appel. */
function semerPlusieurs({ source, destination, ids }) {
  const stockage = join(destination, 'conversations.json')
  const journal = `${stockage}.journal.jsonl`
  const entrees = []
  const lignes = []
  for (const id of ids) {
    rmSync(journal, { force: true })
    const semence = semerConversation({ source, destination, id })
    if (!semence.ok) return semence
    entrees.push(...JSON.parse(readFileSync(stockage, 'utf8')))
    if (existsSync(journal)) lignes.push(readFileSync(journal, 'utf8'))
  }
  writeFileSync(stockage, JSON.stringify(entrees), 'utf8')
  rmSync(journal, { force: true })
  if (lignes.length > 0) appendFileSync(journal, lignes.join(''), 'utf8')
  return { ok: true }
}

function lancerDansUneInstanceCachee(ids) {
  const racine = racineDepot()
  const instanceId = `fuite-${process.pid}`
  const destination = racineDonneesInstance(racine, instanceId)
  const ici = fileURLToPath(import.meta.url)
  try {
    const semence = semerPlusieurs({
      source: resolve(argument('--donnees', join(racine, '.autowin-data', 'autowin-os'))),
      destination,
      ids
    })
    if (!semence.ok) {
      console.error(`copie impossible : ${semence.echec}`)
      return 2
    }
    const r = spawnSync(
      process.execPath,
      [
        join(racine, 'scripts', 'avec-instance-headless.mjs'),
        '--instance-id',
        instanceId,
        '--code-dev',
        '--',
        process.execPath,
        ici,
        ...process.argv.slice(2)
      ],
      { stdio: 'inherit', windowsHide: true }
    )
    return r.status ?? 1
  } finally {
    // `<instance>/user-data/app-data/autowin-os` → on efface `<instance>` : profil ET copies.
    rmSync(resolve(destination, '..', '..', '..'), {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 500
    })
  }
}

/** Une connexion CDP ; `surEvenement` reçoit les messages qui ne répondent à aucun appel. */
async function connecter(adresse, surEvenement) {
  const ws = new WebSocket(adresse, { maxPayload: 0 })
  let id = 0
  const attentes = new Map()
  ws.on('message', (d) => {
    const m = JSON.parse(d.toString())
    if (m.method) surEvenement(m)
    attentes.get(m.id)?.(m)
    attentes.delete(m.id)
  })
  await new Promise((res, rej) => {
    ws.on('open', res)
    ws.on('error', rej)
  })
  const cdp = (method, params = {}) =>
    new Promise((res, rej) => {
      const n = ++id
      attentes.set(n, (m) =>
        m.error ? rej(new Error(`${method} : ${m.error.message}`)) : res(m.result)
      )
      ws.send(JSON.stringify({ id: n, method, params }))
    })
  return { cdp, fermer: () => ws.close() }
}

/**
 * Mémoire privée et surfaces de dessin de la fenêtre, en Mo, lues dans les événements d'un relevé
 * natif de Chromium. La fenêtre est le processus d'affichage qui pèse le plus lourd. Pure.
 */
export function memoireDeLaFenetre(evenements) {
  const parProcessus = new Map()
  const noms = new Map()
  for (const e of evenements) {
    if (e.name === 'process_name') noms.set(e.pid, e.args.name)
    if (e.ph !== 'v') continue
    const vu = parProcessus.get(e.pid) ?? { priveeMo: 0, toilesMo: 0 }
    const { process_totals: totaux, allocators } = e.args.dumps ?? {}
    const mo = (hexa) => Math.round(Number.parseInt(hexa ?? '0', 16) / 104857.6) / 10
    if (totaux) vu.priveeMo = mo(totaux.private_footprint_bytes)
    const toiles = allocators?.canvas?.attrs
    if (toiles) vu.toilesMo = mo((toiles.effective_size ?? toiles.size)?.value)
    parProcessus.set(e.pid, vu)
  }
  return [...parProcessus]
    .filter(([pid]) => noms.get(pid) === 'Renderer')
    .map(([, vu]) => vu)
    .sort((a, b) => b.priveeMo - a.priveeMo)[0]
}

async function releverNatif(port) {
  const { webSocketDebuggerUrl } = await (
    await fetch(`http://127.0.0.1:${port}/json/version`)
  ).json()
  const evenements = []
  let fini
  const termine = new Promise((r) => (fini = r))
  const { cdp, fermer } = await connecter(webSocketDebuggerUrl, (m) => {
    if (m.method === 'Tracing.dataCollected') evenements.push(...m.params.value)
    if (m.method === 'Tracing.tracingComplete') fini()
  })
  try {
    await cdp('Tracing.start', {
      transferMode: 'ReportEvents',
      traceConfig: {
        includedCategories: ['disabled-by-default-memory-infra'],
        excludedCategories: ['*'],
        memoryDumpConfig: {}
      }
    })
    await cdp('Tracing.requestMemoryDump', { levelOfDetail: 'detailed' })
    await cdp('Tracing.end')
    await termine
  } finally {
    fermer()
  }
  const vu = memoireDeLaFenetre(evenements)
  if (!vu) throw new Error('relevé natif sans processus d’affichage')
  return vu
}

async function ouvrirPage(port) {
  const liste = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
  const page = liste.find((t) => t.type === 'page' && !t.url.startsWith('devtools://'))
  if (!page) return undefined
  let morceaux
  const { cdp, fermer } = await connecter(page.webSocketDebuggerUrl, (m) => {
    if (m.method === 'HeapProfiler.addHeapSnapshotChunk') morceaux?.push(m.params.chunk)
  })
  const evaluer = async (expression) =>
    (await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result
      ?.value
  const instantane = async (fichier) => {
    morceaux = []
    await cdp('HeapProfiler.takeHeapSnapshot', { reportProgress: false })
    mkdirSync(dirname(fichier), { recursive: true })
    writeFileSync(fichier, morceaux.join(''))
    morceaux = undefined
  }
  return { cdp, evaluer, instantane, fermer }
}

/** Éléments sortis de la page mais encore tenus par du code, rangés par balise et classe. */
async function detaches({ cdp }) {
  const groupe = 'fuite'
  const proto = await cdp('Runtime.evaluate', {
    expression: 'Element.prototype',
    objectGroup: groupe
  })
  const { objects } = await cdp('Runtime.queryObjects', {
    prototypeObjectId: proto.result.objectId,
    objectGroup: groupe
  })
  const { result, exceptionDetails } = await cdp('Runtime.callFunctionOn', {
    objectId: objects.objectId,
    returnByValue: true,
    functionDeclaration: `function () {
      const parNom = {}
      let total = 0
      for (const e of this) {
        // La requête rend aussi les prototypes (HTMLDivElement.prototype…), illisibles comme éléments.
        if (Object.hasOwn(e, 'constructor') || e.isConnected) continue
        total += 1
        let r = e
        while (r.parentNode) r = r.parentNode
        const nom = (r.localName ?? r.nodeName) + '.' + String(r.getAttribute?.('class') ?? '').slice(0, 50)
        parNom[nom] = (parNom[nom] ?? 0) + 1
      }
      return { total, racines: Object.entries(parNom).sort((a, b) => b[1] - a[1]).slice(0, 12) }
    }`
  })
  await cdp('Runtime.releaseObjectGroup', { objectGroup: groupe })
  if (exceptionDetails)
    throw new Error(`éléments hors page illisibles : ${exceptionDetails.exception?.description}`)
  return result.value
}

async function relever(page, port) {
  const avant = await releverNatif(port)
  // Deux ramassages : les finaliseurs du premier libèrent des objets que seul le second reprend.
  await page.cdp('HeapProfiler.collectGarbage')
  await attendre(300)
  await page.cdp('HeapProfiler.collectGarbage')
  const dom = await page.cdp('Memory.getDOMCounters')
  const tas = await page.cdp('Runtime.getHeapUsage')
  const horsPage = await detaches(page)
  const apres = await releverNatif(port)
  return {
    priveeMoAvant: avant.priveeMo,
    toilesMoAvant: avant.toilesMo,
    ...apres,
    tasKo: Math.round(tas.usedSize / 1024),
    tamponsKo: Math.round((tas.backingStorageSize ?? 0) / 1024),
    noeuds: dom.nodes,
    ecouteurs: dom.jsEventListeners,
    documents: dom.documents,
    detaches: horsPage.total,
    racines: horsPage.racines
  }
}

async function principal() {
  const ids = String(argument('--conversations', '')).split(',').filter(Boolean)
  const gestes = String(argument('--gestes', 'temoin,fil,knowledge,accueil,veille')).split(',')
  const tours = Number(argument('--tours', 8))
  const pause = Number(argument('--pause', 2500))
  const port = argument('--port')
  const dossierInstantanes = argument('--instantane')
  const sortie = resolve(argument('--out', 'Audit/cdp/fuite-fenetre.json'))
  if (ids.length === 0 || (gestes.includes('fil') && ids.length < 2)) {
    console.error('Usage : --conversations <id,id,…> (deux au moins pour le geste « fil »)')
    return 2
  }
  if (!port) return lancerDansUneInstanceCachee(ids)
  const page = await ouvrirPage(port)
  if (!page) return 3
  const { evaluer } = page

  const aller = async (vue) => {
    await evaluer(`document.querySelector('[data-testid="nav-${vue}"]')?.click()`)
    const active = () =>
      evaluer(
        `document.querySelector('[data-testid="nav-${vue}"]')?.classList.contains('active') ?? false`
      )
    if (!(await jusqua(active))) throw new Error(`vue ${vue} non ouverte`)
    await attendre(pause)
  }
  const filAffiche = () =>
    evaluer(
      `document.querySelector('[data-active-conversation-id]')?.getAttribute('data-active-conversation-id') ?? null`
    )
  /** Attend qu'une condition tienne, 30 s au plus : un fil lourd s'ouvre bien après le clic. */
  const jusqua = async (condition) => {
    for (let i = 0; i < 120; i += 1) {
      if (await condition()) return true
      await attendre(250)
    }
    return false
  }
  const ligne = (id) => `.conv-item[data-conversation-id="${id}"] .conv-pick`
  const ouvrirFil = async (id) => {
    await evaluer(`document.querySelector(${JSON.stringify(ligne(id))})?.click()`)
    if (!(await jusqua(async () => (await filAffiche()) === id)))
      throw new Error(`fil ${id} non ouvert`)
    await attendre(pause)
  }
  const absents = () =>
    evaluer(`(() => {
      const nav = document.querySelector('[data-testid="nav-chat"]')
      if (nav && !document.querySelector('.conv-item')) nav.click()
      return ${JSON.stringify(ids)}.filter(
        (id) => !document.querySelector('.conv-item[data-conversation-id="' + id + '"]')
      )
    })()`)
  if (!(await jusqua(async () => (await absents())?.length === 0))) {
    console.error(`fils introuvables dans la liste : ${(await absents())?.join(', ')}`)
    return 4
  }

  await evaluer(`(() => {
    const d = window.setTimeout
    window.__veilleCourte = false
    window.setTimeout = (f, ms, ...a) => d(f, window.__veilleCourte && ms === 300000 ? 1000 : ms, ...a)
  })()`)

  const actions = {
    temoin: () => attendre(pause * 2),
    fil: async () => {
      for (const id of [...ids.slice(1), ids[0]]) await ouvrirFil(id)
    },
    knowledge: async () => {
      await aller('knowledge')
      await aller('chat')
    },
    accueil: async () => {
      await aller('accueil')
      await aller('chat')
    },
    veille: async () => {
      await aller('accueil')
      await aller('chat')
      await attendre(1_500)
    }
  }
  const rapport = {}
  for (const geste of gestes) {
    if (!actions[geste]) throw new Error(`geste inconnu : ${geste}`)
    await ouvrirFil(ids[0])
    await evaluer(`window.__veilleCourte = ${geste === 'veille'}`)
    // Premier passage hors mesure : il monte la vue, qui reste montée ensuite.
    await actions[geste]()
    if (dossierInstantanes)
      await page.instantane(join(dossierInstantanes, `${geste}-avant.heapsnapshot`))
    const releves = [await relever(page, port)]
    for (let tour = 1; tour <= tours; tour += 1) {
      await actions[geste]()
      // Rechargée par une modification des sources, la page repart de zéro : la pente mentirait.
      if ((await evaluer('typeof window.__veilleCourte')) !== 'boolean')
        throw new Error(`page rechargée pendant « ${geste} » : mesure à refaire`)
      releves.push(await relever(page, port))
      const { racines: _racines, ...vus } = releves.at(-1)
      console.log(`${geste} ${tour}/${tours} ${JSON.stringify(vus)}`)
    }
    if (dossierInstantanes)
      await page.instantane(join(dossierInstantanes, `${geste}-apres.heapsnapshot`))
    rapport[geste] = { pentes: pentes(releves), racines: releves.at(-1).racines, releves }
    console.log(`== ${geste} par tour : ${JSON.stringify(rapport[geste].pentes)}`)
    console.log(`   hors page : ${JSON.stringify(rapport[geste].racines)}`)
  }
  mkdirSync(dirname(sortie), { recursive: true })
  writeFileSync(sortie, JSON.stringify({ ids, tours, pause, rapport }, null, 2))
  console.log(`rapport : ${sortie}`)
  page.fermer()
  return 0
}

if (process.argv[1]?.endsWith('cdp-fuite-fenetre.mjs')) {
  principal().then(
    (code) => process.exit(code),
    (erreur) => {
      console.error(erreur)
      process.exit(4)
    }
  )
}
