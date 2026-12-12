#!/usr/bin/env node
/**
 * RESTAURE UN ÉLÉMENT MIS EN CORBEILLE PAR LE `/gc`, À SA PLACE D'ORIGINE (2026-12-10).
 *
 * Chaque bilan du `/gc` promet « restaurable jusqu'à la purge », mais rien ne restaurait : le
 * 10/12/2026, `D:\PortailNouvelArrivant`, retiré comme « se re-clone », portait un `.env` et une base
 * locale que git ignore, et il a fallu le sortir de la corbeille à la main. Ce script fait ce geste.
 *
 * Il cherche le chemin d'origine dans les `MANIFEST.txt` des corbeilles connues (`corbeillesConnues`
 * de `gc-disque.mjs` : à côté des données d'Autowin et dans LOCALAPPDATA), prend la mise en corbeille la
 * plus récente encore présente, refuse si la place d'origine est occupée, puis renomme l'élément à sa
 * place (même disque : simple renommage). La restauration s'ajoute ensuite au manifeste du jour en
 * ligne `# restauré le <date>\t<chemin>\t<relatif>`, au format des lignes `# échec` de `balayer` : la
 * purge ne lit que la présence du manifeste, et cette ligne empêche de restaurer deux fois le même élément.
 *
 * Usage, depuis le dépôt Autowin :
 *   node --no-warnings scripts/gc-restaurer.mjs <chemin d'origine> [--donnees <chemin>]
 *   node --no-warnings scripts/gc-restaurer.mjs --liste [--donnees <chemin>]   (lecture seule)
 *
 * Sortie : JSON. Code 0 = restauré (ou liste rendue), 1 = refusé (motif dans `motif`), 2 = commande refusée.
 */
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { corbeillesConnues, depotEtDonnees } from './gc-disque.mjs'

const JOUR = /^\d{4}-\d{2}-\d{2}$/u
const MARQUE_RESTAURE = '# restauré le '

/** Windows ne distingue pas la casse des chemins : `D:\Portail` et `d:\portail` sont le même dossier. */
const cle = (chemin) => {
  const absolu = resolve(chemin)
  return process.platform === 'win32' ? absolu.toLowerCase() : absolu
}

const occupe = (chemin) => {
  try {
    lstatSync(chemin)
    return true
  } catch {
    return false
  }
}

/** Chaque ligne de chaque manifeste, avec son état : encore en corbeille, déjà restaurée, ou partie. */
function lireLesManifestes(ctx) {
  const lignes = []
  for (const { racine } of corbeillesConnues(ctx)) {
    let jours = []
    try {
      jours = readdirSync(racine)
        .filter((nom) => JOUR.test(nom))
        .sort()
    } catch {
      continue
    }
    for (const jour of jours) {
      const dossierDuJour = join(racine, jour)
      const manifeste = join(dossierDuJour, 'MANIFEST.txt')
      let texte
      try {
        texte = readFileSync(manifeste, 'utf8')
      } catch {
        continue
      }
      const restaures = new Set()
      const entrees = []
      texte.split(/\r?\n/u).forEach((ligne, rang) => {
        if (ligne.startsWith(MARQUE_RESTAURE)) {
          const [, , relatif] = ligne.split('\t')
          if (relatif) restaures.add(relatif)
          return
        }
        if (!ligne || ligne.startsWith('#')) return
        const [chemin, relatif, taille, motif] = ligne.split('\t')
        if (!chemin || !relatif) return
        entrees.push({
          chemin,
          relatif,
          taille: Number(taille) || 0,
          motif: motif ?? '',
          jour,
          rang,
          dossierDuJour,
          manifeste
        })
      })
      for (const e of entrees) {
        const depuis = join(e.dossierDuJour, e.relatif)
        lignes.push({
          ...e,
          depuis,
          etat: restaures.has(e.relatif)
            ? 'restaure'
            : existsSync(depuis)
              ? 'en-corbeille'
              : 'parti'
        })
      }
    }
  }
  return lignes
}

/**
 * Crée le dossier parent de `chemin` s'il manque. Seulement s'il manque : sous Windows,
 * `mkdirSync(<racine du disque>, { recursive: true })` lève EPERM alors que la racine existe
 * (Node 24, vu le 10/12/2026 en restaurant `D:\PortailNouvelArrivant`).
 */
export function creerLeParent(chemin) {
  const parent = dirname(resolve(chemin))
  if (!existsSync(parent)) mkdirSync(parent, { recursive: true })
}

/** Ce qui se restaure encore, du plus ancien au plus récent. Lecture seule. */
export function entreesRestaurables(ctx) {
  return lireLesManifestes(ctx)
    .filter((e) => e.etat === 'en-corbeille')
    .map(({ chemin, depuis, taille, motif, jour }) => ({ chemin, depuis, taille, motif, jour }))
}

/** Remet `chemin` à sa place depuis sa mise en corbeille la plus récente. Ne supprime rien. */
export function restaurer(chemin, ctx) {
  const absolu = resolve(chemin)
  const memes = lireLesManifestes(ctx).filter((e) => cle(e.chemin) === cle(absolu))
  const presentes = memes.filter((e) => e.etat === 'en-corbeille')
  if (!presentes.length) {
    const motif = !memes.length
      ? `${absolu} n'est dans aucune corbeille du /gc`
      : memes.some((e) => e.etat === 'restaure')
        ? `${absolu} est déjà restauré : plus rien en corbeille pour ce chemin`
        : `${absolu} n'est plus dans la corbeille (purgée ?)`
    return { ok: false, chemin: absolu, motif }
  }
  const choisie = presentes.sort((a, b) => a.jour.localeCompare(b.jour) || a.rang - b.rang).at(-1)
  if (occupe(absolu))
    return {
      ok: false,
      chemin: absolu,
      depuis: choisie.depuis,
      motif: `la place d'origine est occupée : ${absolu}`
    }
  try {
    creerLeParent(absolu)
    renameSync(choisie.depuis, absolu)
  } catch (erreur) {
    return {
      ok: false,
      chemin: absolu,
      depuis: choisie.depuis,
      motif: `déplacement refusé : ${erreur?.code ?? erreur}`
    }
  }
  const date = new Date(ctx.maintenant ?? Date.now()).toISOString()
  const note = []
  try {
    appendFileSync(choisie.manifeste, `${MARQUE_RESTAURE}${date}\t${absolu}\t${choisie.relatif}\n`)
  } catch (erreur) {
    // L'élément est à sa place : seule la trace manque, le bilan le dit.
    note.push(`restauré, mais MANIFEST.txt n'a pas pu le noter : ${erreur?.code ?? erreur}`)
  }
  return {
    ok: true,
    chemin: absolu,
    depuis: choisie.depuis,
    taille: choisie.taille,
    jour: choisie.jour,
    notes: note
  }
}

function principal() {
  let parsed
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: { liste: { type: 'boolean', default: false }, donnees: { type: 'string' } }
    })
  } catch (erreur) {
    console.error(`commande refusée : ${erreur.message}`)
    process.exit(2)
  }
  const { values, positionals } = parsed
  if (!values.liste && positionals.length !== 1) {
    console.error('commande refusée : un chemin d’origine attendu (ou --liste)')
    process.exit(2)
  }
  const donnees = resolve(
    values.donnees ?? depotEtDonnees(dirname(fileURLToPath(import.meta.url))).donnees
  )
  const ctx = { donnees, localAppData: process.env.LOCALAPPDATA, maintenant: Date.now() }
  if (values.liste) {
    console.log(JSON.stringify({ entrees: entreesRestaurables(ctx) }, null, 2))
    return
  }
  const resultat = restaurer(positionals[0], ctx)
  console.log(JSON.stringify(resultat, null, 2))
  // exitCode plutôt que exit() : une longue sortie vers un tube n'est pas coupée.
  process.exitCode = resultat.ok ? 0 : 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) principal()
