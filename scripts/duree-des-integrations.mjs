#!/usr/bin/env node
/**
 * DURÉE DES INTÉGRATIONS : pour chaque travail que l'app fait entrer dans son projet après un tour, combien de temps
 * il a attendu son rang, puis combien ont duré ses contrôles (typage, tests, fusion). À relever avant et après tout
 * changement de cette chaîne : rien d'autre ne la chronomètre.
 *
 * L'app ne note ni le début ni la fin d'une intégration. Ils se reconstituent :
 *  - fin du tour : l'événement `done` de `turn-journals/<fil>/<tour>.jsonl` ;
 *  - issue : le commit que l'app pose (auteur « Autowin », `src/main/copies/copie-de-tache.ts`) dans le dépôt du fil,
 *    ou son refus écrit dans le fil (« ⛔ Envoi refusé ») ;
 *  - rang : l'app intègre UN travail à la fois par projet, dans l'ordre des fins de tour (`chatTurnPublications`,
 *    `src/main/app/os.ts`). Un travail commence donc à sa fin de tour, ou à l'issue du précédent du même projet si
 *    elle est plus tardive. Jusqu'à la première ouverture de l'app qui suit l'arrivée de `file-par-projet.ts` dans
 *    main, la file était unique pour tous les projets : les relevés plus anciens sont lus avec cette règle-là.
 * Les commits posés par un agent pendant son tour ne sont pas des intégrations : les compter avec elles a donné un
 * premier chiffre faux. Deux familles sont comptées à part : un travail dont l'app a redémarré entre la fin du tour
 * et l'issue, et une issue rendue en moins d'une minute, qui n'a joué aucun contrôle (envoi interdit, conflit, ou
 * projet sans test).
 *
 * Depuis `src/main/verify/passages-de-controle.ts`, l'app note la durée de chaque passage (typage, tests, rejeux) dans
 * `passages-de-controle.jsonl` : ils sont résumés à la suite, avec les verts réutilisés sans être rejoués.
 *
 * Usage : node scripts/duree-des-integrations.mjs [--jours 7] [--donnees <dossier autowin-os>] [--json]
 */
import { execFileSync } from 'node:child_process'
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  statSync
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { texteDuMessage } from './conversations-sur-disque.mjs'

const REFUS = /^⛔ Envoi refusé/u
const racine = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * Attente et contrôles de chaque issue. `fins` : fins de tour par fil (ms, triées) ; `issues` : `{ fil, a, sorte }` ;
 * `demarrages` : ouvertures de l'app (ms) ; `parProjetDepuis` : quand la file est devenue une par projet (ms).
 * Une issue sans fin de tour avant elle est ignorée.
 */
export function reconstituer({ fins, issues, demarrages, parProjetDepuis = Infinity }) {
  const triees = [...issues].sort((x, y) => x.a - y.a)
  const dejaLiees = new Set()
  const liees = []
  for (const issue of triees) {
    const fin = (fins.get(issue.fil) ?? []).findLast((f) => f <= issue.a)
    if (fin === undefined) continue
    // Un second résultat pour la même fin de tour est une reprise : elle n'a pas suivi la file.
    const cle = `${issue.fil}:${fin}`
    const reprise = dejaLiees.has(cle) || demarrages.some((d) => d > fin && d < issue.a)
    dejaLiees.add(cle)
    liees.push({ ...issue, fin, reprise })
  }
  const libres = new Map()
  return liees.map((issue) => {
    const file = issue.fin >= parProjetDepuis ? `projet:${issue.depot}` : 'unique'
    const debut = Math.max(issue.fin, libres.get(file) ?? 0)
    libres.set(file, issue.a)
    return { ...issue, attente: debut - issue.fin, controles: issue.a - debut }
  })
}

/** Les passages notés par l'app, par dépôt puis par nom ; une ligne coupée est ignorée. */
export function resumerLesPassages(texte, depuis) {
  const groupes = new Map()
  for (const ligne of texte.split('\n')) {
    let note
    try {
      note = JSON.parse(ligne)
    } catch {
      continue
    }
    if (!(Date.parse(note.ts) >= depuis)) continue
    const cle = JSON.stringify([note.depot, note.passage])
    const groupe = groupes.get(cle) ?? {
      depot: note.depot,
      passage: note.passage,
      durees: [],
      reutilises: 0
    }
    if (note.reutilise) groupe.reutilises++
    else groupe.durees.push(note.dureeMs)
    groupes.set(cle, groupe)
  }
  return [...groupes.values()].sort((a, b) => a.depot.localeCompare(b.depot))
}

const SANS_CONTROLE_MS = 60_000

/** Celles qui ont joué leurs contrôles et suivi la file : les seules dont la durée dit quelque chose. */
export const controlees = (lignes) =>
  lignes.filter((l) => !l.reprise && l.controles >= SANS_CONTROLE_MS)

/** Valeur sous laquelle tombe la part `part` (0 à 1) des valeurs. */
export function quantile(valeurs, part) {
  const tri = [...valeurs].sort((a, b) => a - b)
  return tri.length ? tri[Math.min(tri.length - 1, Math.floor(part * tri.length))] : 0
}

/** Le dernier événement d'un journal, sans lire tout le fichier. */
function derniereLigne(chemin, taille) {
  const longueur = Math.min(taille, 4096)
  const tampon = Buffer.alloc(longueur)
  const fd = openSync(chemin, 'r')
  try {
    readSync(fd, tampon, 0, longueur, taille - longueur)
  } finally {
    closeSync(fd)
  }
  return tampon.toString('utf8').trimEnd().split('\n').pop() ?? ''
}

function finsDeTour(racine, depuis) {
  const fins = new Map()
  for (const fil of readdirSync(racine)) {
    const dossier = join(racine, fil)
    const siennes = []
    for (const nom of readdirSync(dossier)) {
      if (!nom.endsWith('.jsonl')) continue
      const chemin = join(dossier, nom)
      const { size, mtimeMs } = statSync(chemin)
      if (mtimeMs < depuis || size === 0) continue
      try {
        const evenement = JSON.parse(derniereLigne(chemin, size))
        if (evenement.kind === 'done' && evenement.at) siennes.push(evenement.at)
      } catch {
        // Dernier événement plus long que la lecture ou coupé : ce n'est pas une fin de tour.
      }
    }
    if (siennes.length)
      fins.set(
        fil,
        siennes.sort((a, b) => a - b)
      )
  }
  return fins
}

function commitsDeLApp(depot, depuis) {
  try {
    return execFileSync(
      'git',
      [
        'log',
        '--author=Autowin',
        '--branches',
        `--since=${new Date(depuis).toISOString()}`,
        '--format=%cI%x09%h%x09%s'
      ],
      { cwd: depot, encoding: 'utf8', windowsHide: true }
    )
      .split('\n')
      .flatMap((ligne) => {
        const [date, sha, titre] = ligne.split('\t')
        const fil = titre?.match(/\((conv-\d+)\)$/u)?.[1]
        return fil ? [{ fil, a: Date.parse(date), sorte: 'entre', sha }] : []
      })
  } catch {
    return []
  }
}

/** La première ouverture de l'app après l'arrivée de la file par projet dans main ; jamais = Infinity. */
function debutDesFilesParProjet(depotDeLApp, demarrages) {
  let arrivee = NaN
  try {
    arrivee = Date.parse(
      execFileSync(
        'git',
        ['log', '--diff-filter=A', '--format=%cI', 'main', '--', 'src/main/git/file-par-projet.ts'],
        { cwd: depotDeLApp, encoding: 'utf8', windowsHide: true }
      )
    )
  } catch {
    // Pas de dépôt lisible : la file est lue comme unique.
  }
  return Math.min(Infinity, ...demarrages.filter((d) => d > arrivee))
}

function relever(donnees, depuis) {
  const fils = JSON.parse(readFileSync(join(donnees, 'conversations.json'), 'utf8'))
  const depotDuFil = new Map(fils.map((fil) => [fil.id, fil.copieDuFil?.depot ?? fil.projectPath]))
  const refus = fils.flatMap((fil) =>
    (fil.messages ?? [])
      .filter((m) => m.role === 'assistant' && m.ts >= depuis && REFUS.test(texteDuMessage(m)))
      .map((m) => ({ fil: fil.id, a: m.ts, sorte: 'refuse' }))
  )
  const depots = new Set(
    fils.map((fil) => fil.copieDuFil?.depot ?? fil.projectPath).filter(existeEnGit)
  )
  const commits = new Map(
    [...depots].flatMap((depot) => commitsDeLApp(depot, depuis)).map((c) => [c.sha, c])
  )
  const demarrages = readFileSync(join(donnees, 'demarrages.jsonl'), 'utf8')
    .split('\n')
    .flatMap((ligne) => (ligne ? [Date.parse(JSON.parse(ligne).ts)] : []))
  return {
    fins: finsDeTour(join(donnees, 'turn-journals'), depuis),
    issues: [...commits.values(), ...refus].map((issue) => ({
      ...issue,
      depot: basename(depotDuFil.get(issue.fil) ?? '') || 'inconnu'
    })),
    demarrages,
    parProjetDepuis: debutDesFilesParProjet(racine, demarrages)
  }
}

const existeEnGit = (dossier) => Boolean(dossier) && existsSync(join(dossier, '.git'))

const minutes = (ms) => (ms / 60_000).toFixed(1).replace('.', ',')

function afficher(lignes, jours) {
  const suivies = controlees(lignes)
  console.log(
    `${suivies.length} intégrations contrôlées en ${jours} jours ; à part : ` +
      `${lignes.filter((l) => l.reprise).length} reprises, ` +
      `${lignes.filter((l) => !l.reprise && l.controles < SANS_CONTROLE_MS).length} sans contrôle`
  )
  for (const depot of [...new Set(suivies.map((l) => l.depot))].sort()) {
    const siennes = suivies.filter((l) => l.depot === depot)
    const refusees = siennes.filter((l) => l.sorte === 'refuse').length
    console.log(`\n${depot} : ${siennes.length}, dont ${refusees} refusée(s)`)
    console.log('minutes      médiane   9 sur 10   maximum')
    for (const [nom, valeur] of [
      ['total    ', (l) => l.attente + l.controles],
      ['attente  ', (l) => l.attente],
      ['contrôles', (l) => l.controles]
    ])
      console.log(
        nom,
        ...[0.5, 0.9, 1].map((part) => minutes(quantile(siennes.map(valeur), part)).padStart(9))
      )
  }
}

function afficherLesPassages(passages) {
  if (!passages.length) {
    console.log('\nPassages : aucun noté sur la période.')
    return
  }
  console.log('\nPassages (joués, médiane, 9 sur 10 en minutes, verts réutilisés)')
  for (const { depot, passage, durees, reutilises } of passages)
    console.log(
      `${depot} · ${passage} : ${durees.length}, ${minutes(quantile(durees, 0.5))}, ` +
        `${minutes(quantile(durees, 0.9))}, ${reutilises}`
    )
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const option = (nom, defaut) => {
    const rang = process.argv.indexOf(`--${nom}`)
    return rang > 0 ? process.argv[rang + 1] : defaut
  }
  const jours = Number(option('jours', '7'))
  const donnees = option('donnees', join(racine, '.autowin-data', 'autowin-os'))
  if (!(jours > 0) || !existsSync(join(donnees, 'conversations.json'))) {
    console.error(
      'Usage : node scripts/duree-des-integrations.mjs [--jours 7] [--donnees <dossier autowin-os>] [--json]'
    )
    process.exit(2)
  }
  const depuis = Date.now() - jours * 86_400_000
  const lignes = reconstituer(relever(donnees, depuis))
  if (process.argv.includes('--json')) console.log(JSON.stringify(lignes))
  else {
    afficher(lignes, jours)
    const journal = join(donnees, 'passages-de-controle.jsonl')
    afficherLesPassages(
      existsSync(journal) ? resumerLesPassages(readFileSync(journal, 'utf8'), depuis) : []
    )
  }
}
