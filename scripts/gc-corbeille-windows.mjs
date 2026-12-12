#!/usr/bin/env node
/**
 * LA CORBEILLE DE WINDOWS, POUR LE `/gc` (2026-12-10).
 *
 * Mesuré le 10/12/2026 sur le poste de dev : 15,8 Go dans les corbeilles de Windows (6,3 Go sur C:,
 * 9,5 Go sur D:), que le `/gc` ne pesait pas. Ce sont des fichiers que l'utilisateur a jetés : leur
 * suppression ne se rattrape pas. Ce script les PÈSE par âge de suppression et ne vide que sur accord,
 * comme `gc-purger-corbeilles.mjs` :
 *  - l'ACCORD permanent se lit dans `<données>/autowin-os/gc-corbeille-windows-auto.json`, et vaut
 *    seulement pour `{"enabled": true}` ;
 *  - `--cette-fois` porte la réponse « Oui, purge cette fois » du `/gc`, pour cette passe seulement.
 * Seuls partent les éléments jetés depuis plus de `--jours` (30, au moins 7), et seulement ceux de
 * l'utilisateur courant (le dossier de son SID). Chaque suppression a sa ligne dans
 * `<données>/autowin-os/gc-corbeille-windows.jsonl`, écrite AVANT le geste.
 *
 * Format lu (`$I…` de Windows 10 et 11) : version (8 octets), taille d'origine (8), date de suppression
 * en FILETIME (8), puis le chemin d'origine en UTF-16 — fixe sur 520 octets en version 1, précédé de sa
 * longueur en caractères en version 2. Le contenu est le `$R…` de même suffixe, fichier ou dossier.
 *
 * Usage, depuis le dépôt Autowin :
 *   node --no-warnings scripts/gc-corbeille-windows.mjs [--vider [--cette-fois]] [--jours 30]
 *
 * Sortie : JSON. Code 0 = passe faite, 1 = un élément n'a pas pu partir, 2 = commande refusée (dont
 * `--vider` sans accord).
 */
import { spawnSync } from 'node:child_process'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  unlinkSync
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { supprimerArbre } from '../src/main/fichiers/fs-supprimer.ts'
import { depotEtDonnees } from './gc-disque.mjs'

const JOUR_MS = 86_400_000
const JOURS_PAR_DEFAUT = 30
/** Entre le 1er janvier 1601 (origine FILETIME) et le 1er janvier 1970, en millisecondes. */
const ECART_FILETIME_MS = 11_644_473_600_000n

/** Lit un fichier `$I…` : `{ original, taille, supprimeLeMs }`, ou `null` s'il n'a pas la forme connue. */
export function lireFicheDeCorbeille(octets) {
  if (!Buffer.isBuffer(octets) || octets.length < 28) return null
  const version = octets.readBigInt64LE(0)
  const taille = Number(octets.readBigInt64LE(8))
  const supprimeLeMs = Number(octets.readBigInt64LE(16) / 10_000n - ECART_FILETIME_MS)
  let original
  if (version === 2n) {
    const longueur = octets.readInt32LE(24)
    if (longueur <= 0 || 28 + longueur * 2 > octets.length) return null
    original = octets.toString('utf16le', 28, 28 + longueur * 2)
  } else if (version === 1n) {
    original = octets.toString('utf16le', 24, Math.min(octets.length, 24 + 520))
  } else return null
  original = original.split('\0')[0]
  if (!original || !Number.isFinite(supprimeLeMs) || taille < 0) return null
  return { original, taille, supprimeLeMs }
}

/** Le SID de l'utilisateur courant, par le `whoami` de Windows (celui de Git Bash ne le donne pas). */
function sidCourant() {
  const whoami = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'whoami.exe')
  const r = spawnSync(whoami, ['/user', '/fo', 'csv', '/nh'], {
    encoding: 'utf8',
    windowsHide: true
  })
  return /"(S-1-[\d-]+)"/u.exec(r.stdout ?? '')?.[1] ?? null
}

/** Les corbeilles de l'utilisateur, une par lecteur : `<X>:\$Recycle.Bin\<SID>`. */
export function corbeillesDeWindows(sid, lecteurs = 'CDEFGHIJKLMNOPQRSTUVWXY'.split('')) {
  return lecteurs.map((l) => `${l}:\\$Recycle.Bin\\${sid}`).filter((d) => existsSync(d))
}

/** Les éléments d'une corbeille, avec leur fiche ; une fiche illisible est comptée, jamais supprimée. */
export function elementsDe(dossier) {
  const elements = []
  let illisibles = 0
  let noms
  try {
    noms = readdirSync(dossier)
  } catch {
    return { elements, illisibles: 1, erreur: 'corbeille illisible' }
  }
  for (const nom of noms) {
    if (!nom.startsWith('$I')) continue
    let fiche
    try {
      fiche = lireFicheDeCorbeille(readFileSync(join(dossier, nom)))
    } catch {
      fiche = null
    }
    if (!fiche) {
      illisibles += 1
      continue
    }
    const contenu = join(dossier, `$R${nom.slice(2)}`)
    elements.push({
      ...fiche,
      fiche: join(dossier, nom),
      contenu,
      contenuPresent: existsSync(contenu)
    })
  }
  return { elements, illisibles }
}

/** Lit l'accord permanent : seul `{"enabled": true}` vaut accord. */
export function accordDonne(chemin) {
  try {
    return JSON.parse(readFileSync(chemin, 'utf8').replace(/^\uFEFF/u, ''))?.enabled === true
  } catch {
    return false
  }
}

/**
 * La passe : pèse chaque corbeille, et vide ses éléments jetés depuis plus de `jours` si `vider`.
 * `ctx` : `{ dossiers, maintenant, jours, vider, journal, supprimer }`.
 */
export function passe({
  dossiers,
  maintenant,
  jours,
  vider = false,
  journal = () => {},
  supprimer = supprimerArbre
}) {
  const seuilMs = maintenant - jours * JOUR_MS
  const bilan = { jours, corbeilles: [], videes: [], echecs: [] }
  for (const dossier of dossiers) {
    const { elements, illisibles, erreur } = elementsDe(dossier)
    const anciens = elements.filter((e) => e.supprimeLeMs < seuilMs)
    bilan.corbeilles.push({
      dossier,
      elements: elements.length,
      taille: elements.reduce((s, e) => s + e.taille, 0),
      anciens: anciens.length,
      tailleAncienne: anciens.reduce((s, e) => s + e.taille, 0),
      illisibles,
      ...(erreur ? { erreur } : {}),
      plusGros: [...anciens]
        .sort((a, b) => b.taille - a.taille)
        .slice(0, 5)
        .map((e) => ({
          original: e.original,
          taille: e.taille,
          supprimeLe: new Date(e.supprimeLeMs).toISOString().slice(0, 10)
        }))
    })
    if (!vider) continue
    for (const element of anciens) {
      journal({
        geste: 'suppression',
        original: element.original,
        taille: element.taille,
        contenu: element.contenu
      })
      try {
        // Le contenu d'abord : une fiche sans contenu n'est qu'une ligne morte, l'inverse un fichier perdu de vue.
        if (element.contenuPresent) supprimer(element.contenu)
        unlinkSync(element.fiche)
        bilan.videes.push({ original: element.original, taille: element.taille })
      } catch (erreur) {
        bilan.echecs.push({
          original: element.original,
          motif: String(erreur?.code ?? erreur?.message ?? erreur)
        })
      }
    }
  }
  bilan.libere = bilan.videes.reduce((s, e) => s + e.taille, 0)
  return bilan
}

function principal() {
  let options
  try {
    options = parseArgs({
      options: {
        vider: { type: 'boolean', default: false },
        'cette-fois': { type: 'boolean', default: false },
        jours: { type: 'string' },
        donnees: { type: 'string' }
      }
    }).values
  } catch (erreur) {
    console.error(`commande refusée : ${erreur.message}`)
    process.exit(2)
  }
  const jours = options.jours === undefined ? JOURS_PAR_DEFAUT : Number(options.jours)
  if (!Number.isInteger(jours) || jours < 7) {
    console.error('commande refusée : --jours attend un entier d’au moins 7')
    process.exit(2)
  }
  const donnees = resolve(
    options.donnees ?? depotEtDonnees(dirname(fileURLToPath(import.meta.url))).donnees
  )
  const accord = join(donnees, 'autowin-os', 'gc-corbeille-windows-auto.json')
  const autorise = accordDonne(accord) || options['cette-fois']
  if (options.vider && !autorise) {
    console.error(
      `commande refusée : --vider sans accord (${accord}) ni --cette-fois — rien n'a bougé`
    )
    process.exit(2)
  }
  const sid = sidCourant()
  if (!sid) {
    console.error('commande refusée : SID de l’utilisateur illisible (whoami /user)')
    process.exit(2)
  }
  const cheminJournal = join(donnees, 'autowin-os', 'gc-corbeille-windows.jsonl')
  const bilan = passe({
    dossiers: corbeillesDeWindows(sid),
    maintenant: Date.now(),
    jours,
    vider: options.vider,
    journal: (ligne) => {
      mkdirSync(dirname(cheminJournal), { recursive: true })
      appendFileSync(
        cheminJournal,
        `${JSON.stringify({ date: new Date().toISOString(), ...ligne })}\n`
      )
    }
  })
  bilan.accord = { chemin: accord, donne: accordDonne(accord) }
  console.log(JSON.stringify(bilan, null, 2))
  process.exit(bilan.echecs.length ? 1 : 0)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) principal()
