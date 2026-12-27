#!/usr/bin/env node
/**
 * TEMPS DES TOURS : où passe la durée réelle des demandes (modèle, tests, terminal, attentes, travail séparé), demandes courtes à part.
 *
 * Pourquoi : `temps-perdu.mjs` ne compte que les ratés. Un tour lent sans aucune erreur n'y apparaît pas.
 *
 *   node scripts/temps-des-tours.mjs [--jours 7] [--fil conv-NNN] [--donnees <dossier autowin-os>] [--json]
 *
 * Lecture des chiffres :
 *   - chaque instant va à UN poste : deux gestes simultanés ne comptent qu'une fois (ordre de PRIORITE) ;
 *   - « modèle » est le reste : réflexion, rédaction et attente du service, que le journal ne sépare pas ;
 *   - la taille se lit au temps passé par le modèle (« courte » : moins de 3 min) : un tour long dont le
 *     modèle a peu travaillé est un tour qui a attendu. Le journal ne liste pas tous les fichiers écrits ;
 *   - un tour fini puis rouvert des heures après (reprise au démarrage) : l'écart n'est ni compté ni une coupure ;
 *   - un contrôle coupé n'a pas de durée utile : sa médiane est séparée de celle des contrôles terminés ;
 *   - les contrôles d'après le tour sont à part : leur journal ne nomme pas le tour.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gestesDuTour, lireLesTours } from './temps-perdu.mjs'

const TESTS =
  /\b(vitest|playwright test|pytest|npm (test|run (test|typecheck|lint|build))|tsc|eslint|ui-capture)\b|test[-_]?\w*\.(gd|ps1|py)\b/
const ATTENTE = /(^|[;&|(\s])(sleep|Start-Sleep)\s|attendre-fin/
// Le tour était fini : ni une attente de l'utilisateur, ni une coupure.
const FIN_DE_TOUR = /^(done|failed|cancelled)$/
const HORS_TOUR = 'hors tour'
const PRIORITE = [
  HORS_TOUR,
  'coupure',
  'travail séparé',
  'tests',
  'attente',
  'terminal',
  'fichiers et recherche',
  'outils de l’app'
]
const TAILLES = ['courte', 'moyenne', 'longue', 'travail séparé']
const COURTE_MS = 180_000
const LONGUE_MS = 600_000

export function posteDuGeste({ nom, cible = '' }) {
  if (nom === 'orchestrate') return 'travail séparé'
  if (/^(Bash|PowerShell)$/.test(nom)) {
    if (TESTS.test(cible)) return 'tests'
    return ATTENTE.test(cible) ? 'attente' : 'terminal'
  }
  if (nom === 'Monitor') return 'attente'
  return /^(Read|Grep|Glob|Edit|Write|Web|ToolSearch)/.test(nom)
    ? 'fichiers et recherche'
    : 'outils de l’app'
}

/** La durée d'un tour, répartie. `demandeLe` : l'heure d'envoi du message, si on la connaît. */
export function repartir(evenements, demandeLe) {
  const dates = evenements.filter((e) => e.at > 0)
  if (!dates.length) return undefined
  const debut = dates[0].at
  const fin = Math.max(...dates.map((e) => e.at))
  const depart = demandeLe > 0 && demandeLe < debut ? demandeLe : debut
  const gestes = gestesDuTour(evenements)
  const plages = gestes.map((g) => ({ poste: posteDuGeste(g), de: g.de, a: g.a }))
  let fini = false
  dates.forEach((e, i) => {
    if (e.kind === 'resumed' && i)
      plages.push({ poste: fini ? HORS_TOUR : 'coupure', de: dates[i - 1].at, a: e.at })
    if (FIN_DE_TOUR.test(e.kind)) fini = true
    else if (e.kind === 'resumed') fini = false
  })
  const postes = {}
  const ajouter = (poste, ms) => {
    if (ms > 0) postes[poste] = (postes[poste] ?? 0) + ms
  }
  ajouter('avant le départ', debut - depart)
  const bornes = [...new Set([debut, fin, ...plages.flatMap((p) => [p.de, p.a])])].sort(
    (x, y) => x - y
  )
  for (let i = 1; i < bornes.length; i++) {
    const [de, a] = [bornes[i - 1], bornes[i]]
    const actifs = new Set(plages.filter((p) => p.de <= de && p.a >= a).map((p) => p.poste))
    ajouter(PRIORITE.find((p) => actifs.has(p)) ?? 'modèle', a - de)
  }
  const horsTour = postes[HORS_TOUR] ?? 0
  delete postes[HORS_TOUR]
  const modele = postes['modèle'] ?? 0
  const taille = gestes.some((g) => g.nom === 'orchestrate')
    ? 'travail séparé'
    : modele < COURTE_MS
      ? 'courte'
      : modele <= LONGUE_MS
        ? 'moyenne'
        : 'longue'
  return { depart, duree: fin - depart - horsTour, gestes: gestes.length, taille, postes }
}

const minutes = (ms) => Math.round(ms / 6_000) / 10
const rang = (valeurs, part) => {
  const tries = [...valeurs].sort((a, b) => a - b)
  return tries[Math.min(tries.length - 1, Math.floor(tries.length * part))]
}
const somme = (valeurs) => valeurs.reduce((s, v) => s + v, 0)

/** Une ligne par taille de demande. */
export function resumer(tours) {
  return TAILLES.flatMap((taille) => {
    const siens = tours.filter((t) => t.taille === taille)
    if (!siens.length) return []
    const durees = siens.map((t) => t.duree)
    const parPoste = {}
    for (const t of siens)
      for (const [p, ms] of Object.entries(t.postes)) parPoste[p] = (parPoste[p] ?? 0) + ms
    return [
      {
        taille,
        tours: siens.length,
        medianeMin: minutes(rang(durees, 0.5)),
        neufSurDixMin: minutes(rang(durees, 0.9)),
        gestesMedian: rang(
          siens.map((t) => t.gestes),
          0.5
        ),
        postes: Object.entries(parPoste)
          .sort((a, b) => b[1] - a[1])
          .map(([poste, ms]) => ({
            poste,
            minutes: Math.round(ms / 60_000),
            part: Math.round((100 * ms) / (somme(durees) || 1))
          }))
      }
    ]
  })
}

/**
 * Les passages notés par l'app, par dépôt puis par nom ; une ligne coupée est ignorée. Un passage arrêté sans
 * résultat va dans `coupes` : mêlé aux autres, il fait dire à la médiane la limite de temps, pas la durée.
 */
export function resumerLesPassages(texte, depuis, fil) {
  const groupes = new Map()
  // L'étape entière est notée juste après ses passages : elle est coupée si l'un d'eux l'a été.
  const coupesDuFil = new Set()
  for (const ligne of texte.split('\n')) {
    let note
    try {
      note = JSON.parse(ligne)
    } catch {
      continue
    }
    if (!(Date.parse(note.ts) >= depuis) || (fil && note.fil !== fil)) continue
    const etape = /^(typage|tests)$/.test(note.passage)
    const coupe =
      note.issue === 'sans code de sortie' ||
      (etape && note.issue !== 'vert' && coupesDuFil.has(note.fil))
    if (etape) coupesDuFil.delete(note.fil)
    else if (coupe) coupesDuFil.add(note.fil)
    const cle = JSON.stringify([note.depot, note.passage])
    const groupe = groupes.get(cle) ?? {
      depot: note.depot,
      passage: note.passage,
      durees: [],
      coupes: [],
      reutilises: 0
    }
    if (note.reutilise) groupe.reutilises++
    else groupe[coupe ? 'coupes' : 'durees'].push(note.dureeMs)
    groupes.set(cle, groupe)
  }
  return [...groupes.values()].sort((a, b) => a.depot.localeCompare(b.depot))
}

/** Une ligne par contrôle, du plus coûteux au moins coûteux. */
export function resumerLesControles(texte, depuis, fil) {
  const mediane = (durees) => (durees.length ? minutes(rang(durees, 0.5)) : null)
  return resumerLesPassages(texte, depuis, fil)
    .map(({ depot, passage, durees, coupes }) => ({
      depot,
      passage,
      termines: durees.length,
      medianeTerminesMin: mediane(durees),
      coupes: coupes.length,
      medianeCoupesMin: mediane(coupes),
      minutes: Math.round(somme([...durees, ...coupes]) / 60_000)
    }))
    .sort((a, b) => b.minutes - a.minutes)
}

function lireJsonl(chemin) {
  if (!existsSync(chemin)) return []
  return readFileSync(chemin, 'utf8')
    .split('\n')
    .flatMap((l) => {
      try {
        return [JSON.parse(l)]
      } catch {
        return []
      }
    })
}

function principal(argv) {
  const option = (nom, defaut) => (argv.includes(nom) ? argv[argv.indexOf(nom) + 1] : defaut)
  const jours = Number(option('--jours', 7))
  if (!(jours > 0)) throw new Error('--jours attend un nombre de jours, par exemple --jours 7')
  const donnees = resolve(
    option('--donnees', join(import.meta.dirname, '../.autowin-data/autowin-os'))
  )
  const depuis = Date.now() - jours * 86_400_000
  const seul = option('--fil')
  const demandes = new Map(
    lireJsonl(join(donnees, 'besoins.jsonl')).map((b) => [b.turnId, b.demandeLe])
  )
  const tours = []
  for (const { fil, tour, evenements } of lireLesTours(donnees, depuis)) {
    if (seul && fil !== seul) continue
    const t = repartir(evenements, demandes.get(tour))
    if (t && t.depart >= depuis) tours.push({ fil, tour, ...t })
  }
  const journal = join(donnees, 'passages-de-controle.jsonl')
  const controles = existsSync(journal)
    ? resumerLesControles(readFileSync(journal, 'utf8'), depuis, seul)
    : []
  const lents = tours
    .filter((t) => t.taille === 'courte')
    .sort((a, b) => b.duree - a.duree)
    .slice(0, 10)
  const resume = resumer(tours)
  if (argv.includes('--json'))
    return console.log(JSON.stringify({ jours, resume, controles, lents }, null, 2))
  console.log(`Temps des tours, ${jours} jours, ${tours.length} tours\n`)
  for (const l of resume) {
    console.log(
      `${l.taille} : ${l.tours} tours · médiane ${l.medianeMin} min · neuf sur dix sous ${l.neufSurDixMin} min · ${l.gestesMedian} gestes (médiane)`
    )
    for (const p of l.postes)
      console.log(
        `  ${String(p.part).padStart(3)} %  ${String(p.minutes).padStart(5)} min  ${p.poste}`
      )
  }
  console.log('\nContrôles joués après les tours (un passage peut en contenir un autre)')
  for (const c of controles)
    console.log(
      `  ${String(c.minutes).padStart(5)} min  ${c.depot} · ${c.passage} : ${c.termines} terminés, médiane ${c.medianeTerminesMin ?? '—'} min · ${c.coupes} coupés, médiane ${c.medianeCoupesMin ?? '—'} min`
    )
  console.log('\nDemandes courtes pour le modèle, les plus longues à l’horloge')
  for (const t of lents) {
    const [poste, ms] = Object.entries(t.postes).sort((a, b) => b[1] - a[1])[0]
    console.log(
      `  ${String(minutes(t.duree)).padStart(6)} min  ${t.fil} ${t.tour} · ${t.gestes} gestes · surtout ${poste} (${minutes(ms)} min)`
    )
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  principal(process.argv.slice(2))
