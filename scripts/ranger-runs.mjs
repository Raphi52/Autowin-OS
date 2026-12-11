#!/usr/bin/env node
/**
 * RANGER LES RUNS QUI ATTENDENT UN REGARD : les lister avec leur raison, puis poser sur une liste d'ids
 * la ligne de journal « [AAAA-MM-JJ] Rangé : <motif> » qui les sort du compte du chat.
 *
 * Le compte `runsNonExamines` de `get_state` suit `raisonDuRegard` (`src/main/dashboards/runs-scan.ts`).
 * Avant ce script, seuls le statut, une coupure, un abandon ou l'âge en sortaient un run : un rouge lu
 * et repris ailleurs restait compté 30 jours, un run resté ouvert pour toujours, et la seule issue
 * était de maquiller son statut.
 *
 * LISTER : `listerHorsFenetreARegarder` du même module, sur les racines de l'app (`runsWithGate`,
 * `src/main/app/os.ts`) : `<données>/autowin-os/runs` et `runsRoot()` (`~/.claude/runs`). La liste
 * EST le compte, pas une copie de sa règle.
 *
 * RANGER : une ligne en tête du Journal, là où l'app écrit ses clôtures. Rien d'autre ne bouge : ni le
 * statut, ni le reste du fichier, ni sa date. Garder la date garde le run à sa place : sans elle, les
 * runs rangés rempliraient la fenêtre des 24 plus récents lue à chaque tour. Le compte voit le
 * changement par la taille du fichier. Une ligne datée d'un jour plus tard périme le rangement
 * (`rangementDans`) : un run qui bouge après coup redemande un regard.
 * Refus, rien d'écrit (code 2) : motif vide ou sur plusieurs lignes, id introuvable, ambigu, ou absent
 * de la liste à regarder (déjà rangé, vert, dans la fenêtre des plus récents).
 *
 * Usage, depuis le dépôt Autowin (`npx tsx` : `runs-scan.ts` importe sans extension, `node` seul
 * s'arrête sur ERR_MODULE_NOT_FOUND) :
 *   npx tsx scripts/ranger-runs.mjs --lister [--json] [--donnees <dossier .autowin-data>]
 *   npx tsx scripts/ranger-runs.mjs --ranger --motif "<motif>" <id> [<id>…] [--simuler]
 *   npx tsx scripts/ranger-runs.mjs --ranger --fichier <liste.json> [--simuler]
 *     liste.json : [{ "id": "<id>", "motif": "<motif>" }, …]
 * Un id : le sujet du run (son dossier sans « -workspace »), `<session>/<sujet>`, ou le chemin du RUN.md.
 * Codes : 0 fait · 1 une écriture a échoué (dite dans le bilan) · 2 commande refusée, rien d'écrit.
 */
import { readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { depotEtDonnees } from './gc-disque.mjs'

const DATE_ISO = /^\d{4}-\d{2}-\d{2}$/

/** Le jour LOCAL, comme les lignes de journal de l'app (`jourLocal`, `conv-runs.ts`). */
export function jourLocal(date = new Date()) {
  const deux = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${deux(date.getMonth() + 1)}-${deux(date.getDate())}`
}

/** Le motif tel qu'il sera écrit, ou une erreur qui dit pourquoi il est refusé. */
export function motifValide(motif) {
  const texte = String(motif ?? '').trim()
  if (!texte) throw new Error('motif vide : un rangement dit pourquoi le run ne demande plus rien')
  if (/[\r\n]/u.test(texte))
    throw new Error('motif sur plusieurs lignes : une ligne de journal seule')
  return texte
}

/**
 * Le RUN.md avec la ligne de rangement en tête de son Journal ; le reste du texte, octet pour octet.
 * Sans section Journal, elle est ajoutée en fin de fichier avec la ligne.
 */
export function poserRangement(md, { date, motif }) {
  if (!DATE_ISO.test(String(date))) throw new Error(`date invalide : ${date} (AAAA-MM-JJ attendu)`)
  const fin = md.includes('\r\n') ? '\r\n' : '\n'
  const ligne = `[${date}] Rangé : ${motifValide(motif)}`
  const titre = /^## Journal[ \t]*(\r?\n|$)/mu.exec(md)
  if (titre) {
    const apres = titre.index + titre[0].length
    const saut = titre[1] ? '' : fin
    return `${md.slice(0, apres)}${saut}${ligne}${fin}${md.slice(apres)}`
  }
  const separation = md.length === 0 || md.endsWith('\n') ? '' : fin
  return `${md}${separation}${fin}## Journal${fin}${ligne}${fin}`
}

/** Pose la ligne dans le fichier, en gardant ses dates d'accès et de modification. */
export function rangerFichier(chemin, { date, motif }) {
  const avant = statSync(chemin)
  const md = readFileSync(chemin, 'utf8')
  writeFileSync(chemin, poserRangement(md, { date, motif }), 'utf8')
  utimesSync(chemin, avant.atimeMs / 1000, avant.mtimeMs / 1000)
}

const normaliser = (texte) =>
  String(texte)
    .replace(/\\/gu, '/')
    .replace(/\/RUN\.md$/iu, '')
    .replace(/-workspace$/iu, '')
    .toLowerCase()

/**
 * Les runs de la liste à regarder que désigne `id` : par chemin, par `<session>/<sujet>` ou par sujet.
 * Plusieurs résultats = id ambigu ; aucun = absent de la liste.
 */
export function runsDeLId(id, liste) {
  const cle = normaliser(id)
  return liste.filter(
    (run) =>
      normaliser(run.path) === cle ||
      `${run.session}/${run.subject}`.toLowerCase() === cle ||
      run.subject.toLowerCase() === cle
  )
}

/**
 * Le plan de rangement, ou les refus : TOUT est vérifié avant la première écriture, pour qu'un id
 * faux au milieu de la liste ne laisse pas un rangement à moitié fait.
 */
export function planDeRangement(demandes, liste) {
  const refus = []
  const plan = []
  const deja = new Set()
  for (const { id, motif } of demandes) {
    let texte
    try {
      texte = motifValide(motif)
    } catch (erreur) {
      refus.push({ id, raison: erreur.message })
      continue
    }
    const runs = runsDeLId(id, liste)
    if (runs.length === 0) {
      refus.push({
        id,
        raison: 'absent de la liste à regarder (introuvable, déjà rangé ou non compté)'
      })
    } else if (runs.length > 1) {
      refus.push({
        id,
        raison: `ambigu : ${runs.map((r) => `${r.session}/${r.subject}`).join(', ')}`
      })
    } else if (deja.has(runs[0].path)) {
      refus.push({ id, raison: 'cité deux fois' })
    } else {
      deja.add(runs[0].path)
      plan.push({ id, path: runs[0].path, raison: runs[0].raison, motif: texte })
    }
  }
  return { plan, refus }
}

/** Les racines lues par l'app pour ce compte (`runsWithGate`). */
function racinesDeLApp(donnees, runsRoot) {
  return [join(donnees, 'autowin-os', 'runs'), runsRoot()]
}

async function chargerRunsScan() {
  const ici = dirname(fileURLToPath(import.meta.url))
  return import(pathToFileURL(join(ici, '..', 'src', 'main', 'dashboards', 'runs-scan.ts')).href)
}

function lireDemandes(valeurs) {
  if (valeurs.fichier) {
    const brut = JSON.parse(readFileSync(valeurs.fichier, 'utf8').replace(/^\uFEFF/u, ''))
    if (!Array.isArray(brut)) throw new Error('--fichier : une liste [{ "id", "motif" }] attendue')
    return brut.map((e) => ({ id: String(e?.id ?? ''), motif: e?.motif }))
  }
  return valeurs.ids.map((id) => ({ id, motif: valeurs.motif }))
}

async function main() {
  let valeurs
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        lister: { type: 'boolean' },
        json: { type: 'boolean' },
        ranger: { type: 'boolean' },
        motif: { type: 'string' },
        fichier: { type: 'string' },
        simuler: { type: 'boolean' },
        date: { type: 'string' },
        donnees: { type: 'string' }
      }
    })
    valeurs = { ...values, ids: positionals }
    if (Boolean(values.lister) === Boolean(values.ranger)) {
      throw new Error('une action : --lister ou --ranger')
    }
    if (values.ranger && !values.fichier && positionals.length === 0) {
      throw new Error('--ranger : au moins un id, ou --fichier')
    }
    if (values.ranger && values.fichier && positionals.length > 0) {
      throw new Error('--ranger : des ids OU --fichier, pas les deux')
    }
    if (values.date !== undefined && !DATE_ISO.test(values.date)) {
      throw new Error(`--date invalide : ${values.date}`)
    }
  } catch (erreur) {
    console.error(`refusé : ${erreur.message}`)
    process.exit(2)
  }

  const donnees = valeurs.donnees ?? depotEtDonnees(dirname(fileURLToPath(import.meta.url))).donnees
  const { listerHorsFenetreARegarder, rangementDans, runsRoot } = await chargerRunsScan()
  const liste = await listerHorsFenetreARegarder(racinesDeLApp(donnees, runsRoot))

  if (valeurs.lister) {
    if (valeurs.json) {
      console.log(JSON.stringify(liste, null, 1))
    } else {
      const parRaison = {}
      for (const run of liste) parRaison[run.raison] = (parRaison[run.raison] ?? 0) + 1
      for (const run of liste) {
        console.log(
          `${run.raison}\t${Math.floor(run.ageJours)} j\t${run.status}\t${run.session}/${run.subject}`
        )
      }
      console.log(`\n${liste.length} run(s) à regarder : ${JSON.stringify(parRaison)}`)
    }
    process.exit(0)
  }

  let demandes
  try {
    demandes = lireDemandes(valeurs)
  } catch (erreur) {
    console.error(`refusé : ${erreur.message}`)
    process.exit(2)
  }
  const { plan, refus } = planDeRangement(demandes, liste)
  if (refus.length > 0) {
    console.log(JSON.stringify({ ecrit: 0, refus }, null, 1))
    process.exit(2)
  }
  const date = valeurs.date ?? jourLocal()
  const ranges = []
  const echecs = []
  for (const etape of plan) {
    if (valeurs.simuler) {
      ranges.push({ ...etape, simule: true })
      continue
    }
    try {
      rangerFichier(etape.path, { date, motif: etape.motif })
      // Relu par la règle du compte elle-même : une ligne que le compte ne lit pas est un échec.
      if (!rangementDans(readFileSync(etape.path, 'utf8'))) {
        throw new Error('ligne écrite mais non lue par rangementDans')
      }
      ranges.push(etape)
    } catch (erreur) {
      echecs.push({ ...etape, erreur: String(erreur?.message ?? erreur) })
    }
  }
  const restants = valeurs.simuler
    ? liste.length
    : (await listerHorsFenetreARegarder(racinesDeLApp(donnees, runsRoot))).length
  console.log(
    JSON.stringify(
      { date, avant: liste.length, ranges: ranges.length, restants, echecs, detail: ranges },
      null,
      1
    )
  )
  process.exit(echecs.length > 0 ? 1 : 0)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
