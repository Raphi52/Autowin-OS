#!/usr/bin/env node
/**
 * TEMPS DES LOTS : combien de lots d'un plan tournent vraiment ensemble, ce qui a fait attendre les autres, et ce que
 * dureraient les mêmes plans avec les règles de départ d'aujourd'hui. À relever avant et après tout changement de
 * ces règles (`lotsAPartir`, `src/shared/plan-de-lots-transitions.ts`).
 *
 * Quatre relevés :
 *  - RÉEL : durée du plan, durée cumulée de ses lots, donc le nombre moyen de lots à la fois ;
 *  - ATTENTES : pour chaque lot, le temps entre la fin de son dernier prérequis et son départ, rangé par cause. Un lot
 *    ajouté en route n'a pas d'heure d'ajout : sans prérequis, son attente est donnée à part, jamais comme un défaut ;
 *  - ÉTAPES : où passe la durée des lots finis, lue dans la trace de leur fil : essais ratés, agent du dernier essai,
 *    attente et contrôle d'entrée, puis temps mis à reconnaître un lot déjà entré ;
 *  - REJEU : le vrai `lotsAPartir` rejoue chaque plan dont tous les lots ont fini, avec la durée réelle de chacun :
 *    comme si les lots écrivaient tous dans le même dossier ; comme si chacun avait sa copie ; et sans les attentes
 *    (« apres ») entre lots aux fichiers communs, que le dépôt refuse désormais sans motif. Le rejeu ignore la charge
 *    du poste, les coupures et les réceptions du chef, et le dernier cas suppose qu'aucune de ces attentes n'était
 *    justifiée : ce sont des planchers, pas des promesses.
 *  - APRÈS LE TRAVAIL : entre la dernière trace du travail d'un lot et son état « fait », selon qui l'a reconnu, le
 *    chef ou les contrôles. Les heures de plusieurs lots s'additionnent : ce n'est pas le retard du plan. Un lot sans
 *    trace n'y est pas.
 *
 * Usage : node scripts/temps-des-lots.mjs [--donnees <dossier autowin-os>] [--depuis AAAA-MM-JJ] [--json]
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dossierDonneesParDefaut } from './autowin-client.mjs'

const HEURE = 3_600_000
/** En dessous, un écart est le temps normal de lancer un fil, pas une attente. */
const ATTENTE_MIN_MS = 2 * 60_000

const chemin = (f) => f.replace(/\\/gu, '/').replace(/\/+$/u, '').toLowerCase()
const commun = (a, b) => {
  const pris = new Set((a.fichiers ?? []).map(chemin))
  return (b.fichiers ?? []).some((f) => pris.has(chemin(f)))
}
const chronometre = (l) => l.debut > 0 && l.fin > l.debut
/**
 * Un lot relancé après coup voit sa fin repoussée alors que la suite était déjà partie. Sa vraie durée s'arrête au
 * départ du premier lot qui l'attendait.
 */
const dureeUtile = (lot, plan) =>
  Math.min(
    lot.fin,
    ...plan.lots
      .filter((l) => (l.apres ?? []).includes(lot.rang) && l.debut > lot.debut)
      .map((l) => l.debut)
  ) - lot.debut
const somme = (valeurs) => valeurs.reduce((total, v) => total + v, 0)

/** Durée du plan, durée cumulée de ses lots, et lots à la fois en moyenne. `undefined` sans lot chronométré. */
export function parallelismeReel(plan) {
  const lots = plan.lots.filter(chronometre)
  if (!lots.length) return undefined
  const duree = Math.max(...lots.map((l) => l.fin)) - Math.min(...lots.map((l) => l.debut))
  const travail = somme(lots.map((l) => dureeUtile(l, plan)))
  return { lots: lots.length, duree, travail, aLaFois: travail / duree }
}

/** Les attentes d'un plan : `{ rang, ms, cause }`, la cause tirée de ce qui tournait pendant l'attente. */
export function attentes(plan) {
  const parRang = new Map(plan.lots.map((l) => [l.rang, l]))
  const relevees = []
  for (const lot of plan.lots) {
    if (!lot.debut) continue
    const prerequis = (lot.apres ?? []).map((r) => parRang.get(r)).filter((l) => l?.fin)
    const dernier = prerequis.toSorted((a, b) => b.fin - a.fin)[0]
    const pret = Math.max(plan.creeLe ?? 0, dernier?.fin ?? 0)
    const ms = lot.debut - pret
    if (ms < ATTENTE_MIN_MS) continue
    const enVol = plan.lots.filter(
      (l) =>
        l !== lot &&
        !prerequis.includes(l) &&
        l.debut &&
        l.debut < lot.debut &&
        (l.fin ?? Infinity) > pret
    )
    const cause = enVol.some((l) => commun(l, lot))
      ? 'un lot en vol annonçait le même fichier'
      : enVol.length >= plan.parallele
        ? 'toutes les places du plan prises'
        : !dernier
          ? 'sans prérequis (lot ajouté en route, ou plan suspendu)'
          : /validé par le chef/u.test(dernier.raison ?? '')
            ? 'réception du prérequis par le chef'
            : 'app fermée, quota, publication ou plan suspendu'
    relevees.push({ rang: lot.rang, ms, cause })
  }
  return relevees
}

/**
 * La dernière trace d'un tour où un agent a travaillé, jusqu'à la fin du lot. Un tour sans réponse de modèle ni outil
 * d'agent ne fait que constater ou remettre en file : il n'est pas du travail.
 */
function finDuTravail(evenements, fin) {
  const tours = new Map()
  for (const trace of evenements) {
    const a = Date.parse(trace.timestamp)
    if (!(a <= fin)) continue
    const tour = tours.get(trace.turnId) ?? { fin: 0, travaille: false }
    tour.fin = Math.max(tour.fin, a)
    tour.travaille ||=
      trace.type === 'model-response' ||
      (trace.type === 'tool-call' && trace.actor?.id !== 'orchestrator')
    tours.set(trace.turnId, tour)
  }
  const fins = [...tours.values()].filter((t) => t.travaille).map((t) => t.fin)
  return fins.length ? Math.max(...fins) : undefined
}

/** Le temps entre le travail fini et le lot noté « fait », par façon de le reconnaître. */
export function attentesApresTravail(plans, lireTrace) {
  const voies = {}
  for (const lot of plans.flatMap((p) => p.lots)) {
    if (lot.etat !== 'fait' || !lot.fil || !chronometre(lot)) continue
    const fini = finDuTravail(lireTrace(lot.fil), lot.fin)
    if (fini === undefined) continue
    const voie = /validé par le chef/u.test(lot.raison ?? '')
      ? 'reconnus par le chef'
      : 'reconnus par les contrôles'
    voies[voie] ??= { lots: 0, ms: 0, duree: 0 }
    voies[voie].lots++
    voies[voie].ms += lot.fin - fini
    voies[voie].duree += lot.fin - lot.debut
  }
  return voies
}

/**
 * Les étapes d'un lot fini, en ms, d'après les événements de la trace causale de son fil ; `undefined` si aucun de
 * ses tours n'a fait travailler un agent. Ce qui suit la fin du lot est un autre travail.
 */
export function etapesDuLot(lot, evenements) {
  const tours = new Map()
  for (const { turnId, timestamp, type, actor } of evenements) {
    const quand = Date.parse(timestamp)
    if (!(quand <= lot.fin)) continue
    const tour = tours.get(turnId) ?? { debut: quand, fin: quand, agent: undefined }
    tour.debut = Math.min(tour.debut, quand)
    tour.fin = Math.max(tour.fin, quand)
    if (type === 'model-response' || (type === 'tool-call' && actor?.id !== 'orchestrator'))
      tour.agent = Math.max(tour.agent ?? 0, quand)
    tours.set(turnId, tour)
  }
  const dernier = [...tours.values()]
    .filter((t) => t.agent !== undefined)
    .toSorted((a, b) => b.debut - a.debut)[0]
  if (!dernier) return undefined
  return {
    'essais ratés avant le bon': Math.max(0, dernier.debut - lot.debut),
    'agent au dernier essai': dernier.agent - dernier.debut,
    'attente et contrôle d’entrée': dernier.fin - dernier.agent,
    'lot entré, pas encore reconnu fini': lot.fin - dernier.fin
  }
}

/** La somme des étapes des lots finis ; `lireTrace` rend les événements d'un fil, vides sans trace. */
export function etapesDesLots(plans, lireTrace) {
  const total = { lots: 0, ms: {} }
  for (const lot of plans.flatMap((p) => p.lots)) {
    if (!lot.fil || !chronometre(lot)) continue
    const etapes = etapesDuLot(lot, lireTrace(lot.fil))
    if (!etapes) continue
    total.lots++
    for (const [nom, ms] of Object.entries(etapes)) total.ms[nom] = (total.ms[nom] ?? 0) + ms
  }
  return total
}

function lecteurDeTraces(donnees) {
  return (fil) => {
    const fichier = join(donnees, 'causal-trace', `${fil}.jsonl`)
    if (!existsSync(fichier)) return []
    return readFileSync(fichier, 'utf8')
      .split('\n')
      .flatMap((ligne) => {
        try {
          return ligne ? [JSON.parse(ligne)] : []
        } catch {
          // Une ligne coupée par un arrêt de l'app : les autres restent lisibles.
          return []
        }
      })
  }
}

/** Le plan sans les attentes entre lots aux fichiers communs. */
export const sansAttenteDeFichier = (plan) => {
  const parRang = new Map(plan.lots.map((l) => [l.rang, l]))
  return {
    ...plan,
    lots: plan.lots.map((lot) => ({
      ...lot,
      apres: (lot.apres ?? []).filter((r) => {
        const attendu = parRang.get(r)
        return attendu && !commun(attendu, lot)
      })
    }))
  }
}

/** Durée du plan si `lotsAPartir` décidait seul des départs, chaque lot gardant sa durée réelle. */
export function rejouer(plan, durees, lotsAPartir) {
  let courant = {
    ...plan,
    statut: 'en-cours',
    lots: plan.lots.map((l) => ({ ...l, etat: 'a-faire', fil: undefined }))
  }
  const fins = new Map()
  const passer = (rangs, etat) => {
    courant = {
      ...courant,
      lots: courant.lots.map((l) => (rangs.includes(l.rang) ? { ...l, etat } : l))
    }
  }
  let maintenant = 0
  for (;;) {
    const partants = lotsAPartir(courant)
    passer(partants, 'en-cours')
    for (const rang of partants) fins.set(rang, maintenant + durees.get(rang))
    if (!fins.size) break
    maintenant = Math.min(...fins.values())
    const finis = [...fins].filter(([, fin]) => fin === maintenant).map(([rang]) => rang)
    for (const rang of finis) fins.delete(rang)
    passer(finis, 'fait')
  }
  return { duree: maintenant, complet: courant.lots.every((l) => l.etat === 'fait') }
}

export function relever(plans, lotsAPartir) {
  const causes = {}
  for (const { ms, cause } of plans.flatMap(attentes)) {
    causes[cause] ??= { lots: 0, ms: 0 }
    causes[cause].lots++
    causes[cause].ms += ms
  }
  const lignes = plans.flatMap((plan) => {
    const reel = parallelismeReel(plan)
    if (!reel || reel.lots < 2 || !plan.lots.every(chronometre)) return []
    const durees = new Map(plan.lots.map((l) => [l.rang, dureeUtile(l, plan)]))
    const aPart = { ...plan, copiesSeparees: true }
    const partage = rejouer({ ...plan, copiesSeparees: false }, durees, lotsAPartir)
    const copies = rejouer(aPart, durees, lotsAPartir)
    const libres = rejouer(sansAttenteDeFichier(aPart), durees, lotsAPartir)
    return [
      {
        plan: plan.id,
        titre: plan.titre,
        ...reel,
        partage: partage.duree,
        copies: copies.duree,
        libres: libres.duree
      }
    ]
  })
  return { causes, lignes }
}

function afficher({ causes, lignes, etapes, apresTravail }) {
  const h = (ms) => (ms / HEURE).toFixed(1).replace('.', ',').padStart(7)
  const total = (cle) => somme(lignes.map((l) => l[cle]))
  console.log('Attentes (heures, lots)')
  for (const [cause, { lots, ms }] of Object.entries(causes).toSorted((a, b) => b[1].ms - a[1].ms))
    console.log(`${h(ms)}  ${String(lots).padStart(3)}  ${cause}`)
  const duree = somme(Object.values(etapes.ms))
  console.log(`\nOù passe la durée de ${etapes.lots} lots finis (heures, part)`)
  for (const [nom, ms] of Object.entries(etapes.ms).toSorted((a, b) => b[1] - a[1]))
    console.log(`${h(ms)}  ${String(Math.round((100 * ms) / duree)).padStart(3)} %  ${nom}`)
  console.log('\nTravail fini, lot pas encore noté « fait » (heures, lots, part de leur durée)')
  for (const [voie, { lots, ms, duree }] of Object.entries(apresTravail))
    console.log(
      `${h(ms)}  ${String(lots).padStart(3)}  ${String(Math.round((100 * ms) / duree)).padStart(3)} %  ${voie}`
    )
  console.log(
    `\nDurée de ${lignes.length} plans finis, ${total('lots')} lots (heures, lots à la fois)`
  )
  for (const [nom, cle] of [
    ['réelle', 'duree'],
    ['rejeu, un seul dossier pour tous', 'partage'],
    ['rejeu, une copie par lot', 'copies'],
    ['rejeu, et sans attente entre lots aux fichiers communs', 'libres']
  ])
    console.log(`${h(total(cle))}  ${(total('travail') / total(cle)).toFixed(1)}  ${nom}`)
  console.log('\nPlans que ces deux règles raccourcissent le plus')
  const gain = (l) => l.partage - l.libres
  for (const l of lignes.toSorted((a, b) => gain(b) - gain(a)).slice(0, 8))
    if (gain(l) > 0) console.log(`${h(l.partage)} →${h(l.libres)}  ${l.plan}  ${l.titre}`)
}

async function principal() {
  const args = process.argv.slice(2)
  const option = (nom) => (args.includes(nom) ? args[args.indexOf(nom) + 1] : undefined)
  const donnees =
    option('--donnees') ?? dossierDonneesParDefaut(dirname(fileURLToPath(import.meta.url)))
  const depuis = Date.parse(option('--depuis') ?? '1970-01-01')
  // Le `require` de tsx, pas son `tsImport` : le dépôt est sans `"type"`, ses .ts se chargent en CommonJS, et sous
  // Node 20 `tsImport` laisse leurs imports sans extension au résolveur de Node (« Cannot find module »).
  const { require: exiger } = await import('tsx/cjs/api')
  const regles = exiger('../src/shared/plan-de-lots.ts', import.meta.url)
  const { plans } = JSON.parse(readFileSync(join(donnees, 'plans-de-lots.json'), 'utf8'))
  const retenus = plans.filter((p) => p.creeLe >= depuis)
  const lireTrace = lecteurDeTraces(donnees)
  const releve = {
    ...relever(retenus, regles.lotsAPartir),
    etapes: etapesDesLots(retenus, lireTrace),
    apresTravail: attentesApresTravail(retenus, lireTrace)
  }
  if (args.includes('--json')) console.log(JSON.stringify(releve))
  else afficher(releve)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  await principal()
