#!/usr/bin/env node
/**
 * ALERTES DES TESTS : quels fichiers de test rougissent les contrôles d'avant envoi, combien de fois, et pour quelle
 * cause (instable, déjà rouge, venu d'un autre fil, dû au changement), sur N jours.
 *
 * Lit `passages-de-controle.jsonl`, écrit par `src/main/verify/passages-de-controle.ts`. L'étape « tests » y nomme
 * les suites en alerte (`alertes`). Les lignes d'avant ce champ n'ont pas de nom : leur cause se déduit des passages
 * du même contrôle, et elles sont comptées à part (`sansNom`).
 *
 * Usage : node scripts/alertes-des-tests.mjs [--jours 7] [--depot AutoWinOS] [--donnees <dossier autowin-os>] [--json]
 */
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const LIBELLES = {
  instable: 'instable (vert rejoué seul)',
  dejaRouge: 'déjà rouge à la base',
  dAilleurs: 'rouge venu d’un autre fil',
  duChangement: 'dû au changement',
  sansConclusion: 'cause non établie'
}
const CAUSE_DE_LA_LISTE = {
  instablesSousCharge: 'instable',
  dejaRouges: 'dejaRouge',
  rougesDAilleurs: 'dAilleurs'
}
const COUPE = 'sans code de sortie'
const estRouge = (passage) => /^code [^0]/.test(passage.issue)

/** Un rouge n'est imputé au changement que si la comparaison à la base est allée au bout. */
function causeDeLEchec(passages) {
  const base = passages.filter((p) => p.passage === 'comparaison à la base')
  return base.length && base.every((p) => p.issue !== COUPE) ? 'duChangement' : 'sansConclusion'
}

/** `[cause, fichiers]` d'un contrôle en alerte, `fichiers` vide sur une ligne d'avant les noms. */
function causesDuControle(tests, passages) {
  if (tests.alertes)
    return Object.entries(tests.alertes).map(([liste, fichiers]) => [
      CAUSE_DE_LA_LISTE[liste] ?? causeDeLEchec(passages),
      fichiers
    ])
  if (tests.issue === 'echec') return [[causeDeLEchec(passages), []]]
  if (tests.issue !== 'vert') return [['sansConclusion', []]]
  // Publié malgré un rouge : la première mesure de comparaison est celle du dernier commit, sans le changement.
  const base = passages.find((p) => p.passage === 'comparaison à la base')
  if (base) return [[estRouge(base) ? 'dejaRouge' : 'dAilleurs', []]]
  const seules = passages.find((p) => p.passage === 'suites rouges rejouées seules')
  return [[seules?.issue === 'code 0' ? 'instable' : 'sansConclusion', []]]
}

function lireLesNotes(texte) {
  return texte.split('\n').flatMap((ligne) => {
    try {
      const note = JSON.parse(ligne)
      return note?.passage ? [note] : []
    } catch {
      // Ligne coupée par un arrêt de l'app, ou vide.
      return []
    }
  })
}

/** Un relevé par dépôt, le plus contrôlé d'abord ; `depuis` en ms. */
export function releverLesAlertes(texte, depuis) {
  const enAttente = new Map()
  const releves = new Map()
  for (const note of lireLesNotes(texte)) {
    if (note.passage.startsWith('typage')) continue
    const cle = JSON.stringify([note.depot, note.fil])
    if (note.passage !== 'tests') {
      enAttente.set(cle, [...(enAttente.get(cle) ?? []), note])
      continue
    }
    const fin = Date.parse(note.ts)
    // Un contrôle coupé par un arrêt de l'app laisse des passages orphelins : ils précèdent celui-ci.
    const passages = (enAttente.get(cle) ?? []).filter(
      (p) => Date.parse(p.ts) >= fin - note.dureeMs
    )
    enAttente.delete(cle)
    if (!(fin >= depuis) || note.reutilise || note.issue === 'sans-objet') continue

    const releve = releves.get(note.depot) ?? {
      depot: note.depot,
      controles: 0,
      avecRouge: 0,
      coupes: 0,
      causes: Object.fromEntries(Object.keys(LIBELLES).map((cause) => [cause, 0])),
      sansNom: 0,
      fichiers: new Map()
    }
    releves.set(note.depot, releve)
    releve.controles++
    if (!note.alertes && !passages.some(estRouge)) {
      if (passages.some((p) => p.issue === COUPE)) releve.coupes++
      continue
    }
    releve.avecRouge++
    if (!note.alertes) releve.sansNom++
    for (const [cause, fichiers] of causesDuControle(note, passages)) {
      releve.causes[cause]++
      for (const fichier of fichiers) {
        const compte = releve.fichiers.get(fichier) ?? { fichier, alertes: 0, causes: {} }
        compte.alertes++
        compte.causes[cause] = (compte.causes[cause] ?? 0) + 1
        releve.fichiers.set(fichier, compte)
      }
    }
  }
  return [...releves.values()]
    .sort((a, b) => b.controles - a.controles)
    .map((releve) => ({
      ...releve,
      fichiers: [...releve.fichiers.values()].sort(
        (a, b) => b.alertes - a.alertes || a.fichier.localeCompare(b.fichier)
      )
    }))
}

function afficher(releve) {
  const { depot, controles, avecRouge, coupes, causes, sansNom, fichiers } = releve
  console.log(`\n${depot} : ${controles} contrôles, ${avecRouge} avec un rouge, ${coupes} coupé(s)`)
  // Un même contrôle peut avoir plusieurs causes : la part se rapporte aux causes, pour totaliser 100 %.
  const total = Object.values(causes).reduce((somme, n) => somme + n, 0)
  for (const [cause, n] of Object.entries(causes).sort((a, b) => b[1] - a[1]))
    if (n) console.log(`  ${LIBELLES[cause]} : ${n} (${Math.round((100 * n) / total)} %)`)
  if (sansNom) console.log(`  ${sansNom} contrôle(s) sans nom de fichier : cause déduite`)
  for (const { fichier, alertes, causes: siennes } of fichiers)
    console.log(
      `  ${String(alertes).padStart(4)}  ${fichier} — ` +
        Object.entries(siennes)
          .map(([cause, n]) => `${LIBELLES[cause]} ${n}`)
          .join(', ')
    )
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const option = (nom, defaut) => {
    const rang = process.argv.indexOf(`--${nom}`)
    return rang > 0 ? process.argv[rang + 1] : defaut
  }
  const jours = Number(option('jours', '7'))
  const journal = join(
    resolve(option('donnees', join(import.meta.dirname, '..', '.autowin-data', 'autowin-os'))),
    'passages-de-controle.jsonl'
  )
  if (!(jours > 0) || !existsSync(journal)) {
    console.error(
      'Usage : node scripts/alertes-des-tests.mjs [--jours 7] [--depot AutoWinOS] [--donnees <dossier autowin-os>] [--json]'
    )
    process.exit(2)
  }
  const depot = option('depot')
  const releves = releverLesAlertes(
    readFileSync(journal, 'utf8'),
    Date.now() - jours * 86_400_000
  ).filter((releve) => !depot || releve.depot === depot)
  if (process.argv.includes('--json')) console.log(JSON.stringify(releves))
  else if (releves.length) releves.forEach(afficher)
  else console.log(`Aucun contrôle noté en ${jours} jours.`)
}
