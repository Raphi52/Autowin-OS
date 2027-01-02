#!/usr/bin/env node
/**
 * TEMPS DANS LES LOTS : ce que fait l'agent d'un lot, minute par minute (modèle, tests, attente, terminal), et ce que pèse son contexte.
 *
 *   node scripts/temps-dans-les-lots.mjs [--depuis AAAA-MM-JJ] [--fil conv-NNN] [--donnees <dossier autowin-os>] [--json]
 *
 * `temps-des-lots.mjs` dit ce qui retient les lots ENTRE eux, `cout-du-fil.mjs` les dollars par étape. Aucun ne
 * lit l'intérieur d'une étape : une construction de 6 h y est une seule ligne.
 *
 * Lecture des chiffres :
 *   - source : la sortie brute de l'agent (`run-stdout/<jeton>.stdout.jsonl`), étapes Claude des lots seulement ;
 *   - des gestes lancés ensemble ne comptent qu'une fois, au poste de celui qui a fini le dernier ;
 *   - « contrôles autour du geste » : les vérifications que l'app et le poste jouent avant et après chaque outil
 *     (hooks) ; l'agent ne les date qu'à partir de 30 s, donc le chiffre est un minimum ;
 *   - « attente » : `sleep`, `attendre-fin`, ou l'agent a rendu la main pendant qu'une commande de fond tourne ;
 *   - « tests » comprend la file des tests du poste.
 */
import {
  closeSync,
  createReadStream,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  statSync
} from 'node:fs'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { posteDuGeste } from './temps-des-tours.mjs'

const RUN = /copies-de-taches[\\/]+(run-[\w-]+)/

const CONTROLES = 'contrôles autour du geste'

/** Le lanceur de tests d'un projet, que la règle générale prend pour du terminal. */
const LANCEUR = /lancer-tests|tests-cibles|godot/i

export function posteDuGesteDeLot(geste) {
  const poste = posteDuGeste(geste)
  return poste === 'terminal' && LANCEUR.test(geste.cible ?? '') ? 'tests' : poste
}

/** La durée couverte par des intervalles qui se chevauchent, rognés à [de, a]. */
export function dureeCouverte(intervalles, de, a) {
  let fin = de
  let total = 0
  for (const i of [...intervalles].sort((x, y) => x.de - y.de)) {
    const debut = Math.max(i.de, fin)
    const arret = Math.min(i.a, a)
    if (arret <= debut) continue
    total += arret - debut
    fin = arret
  }
  return total
}

/** Une étape, lue événement par événement : `lire(e)` pour chacun, puis `fin()`. */
export function lecteurDEtape() {
  const postes = {}
  const gestes = new Map()
  const blocs = []
  const messages = new Map()
  let controles = []
  let run, debut, dernier, demande, enCours
  let compactages = 0
  let compactageMs = 0
  const ajouter = (poste, ms) => {
    if (ms > 0) postes[poste] = (postes[poste] ?? 0) + ms
  }
  const lireAssistant = (m) => {
    if (m.usage) messages.set(m.id, m.usage)
    for (const b of m.content ?? []) {
      if (b.type !== 'tool_use') continue
      const cible = b.input?.command ?? b.input?.file_path ?? b.input?.pattern ?? ''
      const geste = { nom: b.name, cible, taille: 0 }
      gestes.set(b.id, geste)
      enCours ??= { de: dernier, geste }
    }
  }
  const lireResultats = (contenu) => {
    for (const b of Array.isArray(contenu) ? contenu : []) {
      const geste = b.type === 'tool_result' && gestes.get(b.tool_use_id)
      if (!geste) continue
      const texte = typeof b.content === 'string' ? b.content : JSON.stringify(b.content ?? '')
      geste.taille = texte.length
      if (b.is_error) geste.erreur = texte.slice(0, 300)
      if (enCours) enCours.geste = geste
    }
  }
  const fermerLeBloc = (at) => {
    if (enCours) {
      ajouter('modèle', enCours.de - (demande ?? debut))
      const poste = enCours.geste ? posteDuGesteDeLot(enCours.geste) : 'attente'
      const autour = dureeCouverte(controles, enCours.de, at)
      ajouter(CONTROLES, autour)
      ajouter(poste, at - enCours.de - autour)
      blocs.push({
        poste,
        ms: at - enCours.de - autour,
        controlesMs: autour,
        cible: enCours.geste ? enCours.geste.cible : '(main rendue)'
      })
    } else if (demande) ajouter('modèle', at - demande)
    enCours = undefined
    controles = []
  }
  return {
    lire(e) {
      const at = Date.parse(e.written_at ?? '')
      if (at > 0) {
        debut ??= at
        dernier = at
      }
      if (e.type === 'assistant') lireAssistant(e.message)
      else if (e.type === 'user') lireResultats(e.message?.content)
      else if (e.type === 'stream_event') {
        // L'agent a rendu la main : la suite n'est que l'attente d'une commande de fond.
        if (e.event?.delta?.stop_reason === 'end_turn') enCours = { de: dernier }
      } else if (e.subtype === 'init') run = RUN.exec(e.cwd ?? '')?.[1]
      else if (e.type === 'tool_progress' || e.subtype === 'task_started') {
        const autour = /^(Pre|Post)ToolUse/.test(e.tool_name ?? '')
        const de = at - (e.elapsed_time_seconds ?? 0) * 1000
        if (autour) controles.push({ de, a: at })
        // Le modèle écrivait encore entre le dernier événement daté et le début de ce geste.
        if (enCours?.geste && !enCours.vu)
          Object.assign(enCours, { de: Math.max(enCours.de, de), vu: true })
      } else if (e.subtype === 'compact_boundary') {
        compactages++
        compactageMs += e.compact_metadata?.duration_ms ?? 0
      } else if (e.subtype === 'status' && e.status === 'requesting' && at > 0) {
        fermerLeBloc(at)
        demande = at
      }
    },
    fin() {
      if (demande && !enCours) ajouter('modèle', dernier - demande)
      const usages = [...messages.values()]
      const somme = (cle) => usages.reduce((s, u) => s + (u[cle] ?? 0), 0)
      const premier = usages[0]
      return {
        run,
        debut,
        duree: (dernier ?? 0) - (debut ?? 0),
        postes,
        blocs,
        appels: usages.length,
        lus: somme('cache_read_input_tokens'),
        ecritsEnCache: somme('cache_creation_input_tokens'),
        premierEnvoi:
          (premier?.cache_creation_input_tokens ?? 0) + (premier?.cache_read_input_tokens ?? 0),
        compactages,
        compactageMs,
        gestes: [...gestes.values()]
      }
    }
  }
}

/** Les fils qui sont des lots, d'après les plans. */
export function filsDesLots(plans) {
  return new Set(plans.flatMap((p) => p.lots.map((l) => l.fil)).filter(Boolean))
}

function entete(chemin) {
  const fd = openSync(chemin, 'r')
  const tampon = Buffer.alloc(2000)
  const lus = readSync(fd, tampon)
  closeSync(fd)
  return tampon.toString('utf8', 0, lus)
}

export async function lireLesEtapes(donnees, { depuis = 0, fil } = {}) {
  const lire = (nom) => JSON.parse(readFileSync(join(donnees, nom), 'utf8'))
  const lots = filsDesLots(lire('plans-de-lots.json').plans)
  const filDuRun = new Map(lire('fils-des-runs.json'))
  const dossier = join(donnees, 'run-stdout')
  const etapes = []
  for (const nom of existsSync(dossier) ? readdirSync(dossier) : []) {
    if (!nom.endsWith('.stdout.jsonl')) continue
    const chemin = join(dossier, nom)
    if (statSync(chemin).mtimeMs < depuis) continue
    const sien = filDuRun.get(RUN.exec(entete(chemin))?.[1])
    if (!lots.has(sien) || (fil && sien !== fil)) continue
    const lecteur = lecteurDEtape()
    for await (const ligne of createInterface({ input: createReadStream(chemin, 'utf8') })) {
      // Neuf lignes sur dix sont des fragments de texte : les écarter évite de les décoder.
      if (/"content_block_delta"|"subtype":"thinking_tokens"/.test(ligne)) continue
      let evenement
      try {
        evenement = JSON.parse(ligne)
      } catch {
        continue // Dernière ligne coupée d'une étape encore en cours.
      }
      lecteur.lire(evenement)
    }
    etapes.push({ fil: sien, jeton: nom.replace('.stdout.jsonl', ''), ...lecteur.fin() })
  }
  return etapes
}

export function resumer(etapes) {
  const postes = {}
  for (const e of etapes)
    for (const [p, ms] of Object.entries(e.postes)) postes[p] = (postes[p] ?? 0) + ms
  const total = Object.values(postes).reduce((s, v) => s + v, 0)
  const somme = (cle) => etapes.reduce((s, e) => s + e[cle], 0)
  return {
    etapes: etapes.length,
    fils: new Set(etapes.map((e) => e.fil)).size,
    heures: total / 3_600_000,
    postes: Object.entries(postes)
      .sort((a, b) => b[1] - a[1])
      .map(([poste, ms]) => ({ poste, heures: ms / 3_600_000, part: ms / total })),
    appels: somme('appels'),
    lus: somme('lus'),
    ecritsEnCache: somme('ecritsEnCache'),
    compactages: somme('compactages'),
    gestesEnErreur: etapes.reduce((s, e) => s + e.gestes.filter((g) => g.erreur).length, 0)
  }
}

async function principal(argv) {
  const option = (nom) => (argv.includes(nom) ? argv[argv.indexOf(nom) + 1] : undefined)
  const donnees = resolve(
    option('--donnees') ?? join(import.meta.dirname, '../.autowin-data/autowin-os')
  )
  const depuis = option('--depuis') ? Date.parse(option('--depuis')) : 0
  if (Number.isNaN(depuis))
    throw new Error('--depuis attend une date, par exemple --depuis 2026-12-28')
  const etapes = await lireLesEtapes(donnees, { depuis, fil: option('--fil') })
  const r = resumer(etapes)
  if (argv.includes('--json')) return console.log(JSON.stringify({ resume: r, etapes }))
  const heures = (x) => x.toFixed(1).replace('.', ',').padStart(6)
  const millions = (x) => `${(x / 1e6).toFixed(1).replace('.', ',')} M`
  console.log(
    `Dans les lots : ${r.etapes} étapes, ${r.fils} fils, ${heures(r.heures).trim()} h d'agent\n`
  )
  for (const p of r.postes)
    console.log(
      `${heures(p.heures)} h  ${String(Math.round(p.part * 100)).padStart(3)} %  ${p.poste}`
    )
  console.log(
    `\n${r.appels} appels au modèle · ${millions(r.lus)} jetons relus · ${millions(r.ecritsEnCache)} écrits en cache · ${r.compactages} compactages · ${r.gestesEnErreur} gestes en erreur`
  )
  console.log('\nLes étapes les plus longues')
  for (const e of [...etapes].sort((a, b) => b.duree - a.duree).slice(0, 12)) {
    const tete = Object.entries(e.postes)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([p, ms]) => `${p} ${Math.round(ms / 60_000)} min`)
    console.log(
      `${heures(e.duree / 3_600_000)} h  ${e.fil}  ${e.appels} appels · ${tete.join(' · ')}`
    )
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  await principal(process.argv.slice(2))
