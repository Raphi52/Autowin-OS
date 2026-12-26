#!/usr/bin/env node
/**
 * PESER LA CONSIGNE DU CHAT : ses paragraphes par poids, ceux qui se répètent, ceux qu'un contrôle du code tient déjà.
 *
 * Pourquoi : la consigne repart à chaque tour et grossit règle par règle, sans que personne ne voie
 * laquelle pèse. Lire la dernière consigne ENVOYÉE ne suffit pas : c'est tantôt un tour de chat, tantôt
 * une étape de travail, et la taille va du simple au décuple. Ici, elle est RECOMPOSÉE depuis les
 * sources, toujours la même, donc comparable d'un jour à l'autre.
 *
 * Le plafond de chaque partie (`consigne-servie.plancher.json`, en octets) baisse et ne monte jamais :
 * une règle neuve se paie en retirant une redite. La liste des outils n'en a pas, un outil neuf y ajoute
 * seulement son nom.
 *
 * Usage :
 *   node --no-warnings scripts/consigne-servie.mjs            le classement (code 1 si un plafond est dépassé)
 *   node --no-warnings scripts/consigne-servie.mjs --json     la même chose en JSON
 *   node --no-warnings scripts/consigne-servie.mjs --baisser  enregistre les baisses, ne monte jamais un plafond
 *   node --no-warnings scripts/consigne-servie.mjs --retraits <commit> [<commit>]
 *                                                             tout texte retiré depuis ce commit (ou entre les deux)
 *
 * Aucun appel de modèle, deux secondes. Ce qui est signalé est à LIRE, pas à retirer d'office : un
 * contrôle ne tient que la part décidable de sa règle, et la redite peut être un rappel voulu.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire, registerHooks, stripTypeScriptTypes } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { depassements, plancherBaisse, total } from './cliquet-par-fichier.mjs'

const ICI = dirname(fileURLToPath(import.meta.url))
const FICHIER_PLANCHER = join(ICI, 'consigne-servie.plancher.json')

/** La partie sans plafond : la liste des commandes, tirée du catalogue. */
const PARTIE_OUTILS = 'outils'
/** Nom d'une partie dans la table des contrôles (`REGLES_TRANSVERSES[].texte`) → son nom ici. */
const PARTIE_DE_LA_TABLE = { constitution: 'constitution', cloture: 'style', ecran: 'ecran' }
/**
 * Une phrase est dite répétée quand 60 % de ses mots PARLANTS sont dans un autre paragraphe. Parlant : au
 * moins cinq lettres, comparé sur six (« demande » et « demandées » se valent), et porté par six
 * paragraphes au plus. Chercher la suite de mots exacte ne trouvait rien : une règle redite l'est
 * presque toujours en d'autres mots.
 */
const PART_COMMUNE = 0.6
const PARAGRAPHES_AU_PLUS = 6
/** Sous quatre mots parlants, deux phrases se ressemblent par hasard. */
const MOTS_PARLANTS_AU_MOINS = 4

const octets = (texte) => Buffer.byteLength(texte, 'utf8')

/**
 * Charge des sources TypeScript sans compilation préalable. `transform` et non le simple retrait des
 * types : le catalogue importe des classes à propriétés déclarées dans le constructeur.
 */
function chargerSources(chemins) {
  const hooks = registerHooks({
    resolve(nom, contexte, suivant) {
      try {
        return suivant(nom, contexte)
      } catch (erreur) {
        if (!/^\.\.?\//u.test(nom)) throw erreur
        return suivant(`${nom}.ts`, contexte)
      }
    },
    load(url, contexte, suivant) {
      if (!url.startsWith('file:') || !url.endsWith('.ts')) return suivant(url, contexte)
      const source = readFileSync(fileURLToPath(url), 'utf8')
      return {
        format: 'module',
        shortCircuit: true,
        source: stripTypeScriptTypes(source, { mode: 'transform' })
      }
    }
  })
  try {
    const charger = createRequire(import.meta.url)
    return chemins.map((chemin) => charger(chemin))
  } finally {
    hooks.deregister()
  }
}

let composee

/** Les parties de la consigne du chat, telles que `systeme-du-tour.ts` les assemble, et les contrôles. */
export function composerLaConsigne() {
  if (composee) return composee
  const [catalogue, pilotage, constitution, style, controles] = chargerSources([
    '../src/main/commands/catalogue.ts',
    '../src/main/consignes/chat-pilotage-prompt.ts',
    '../src/main/consignes/constitution.ts',
    '../src/main/consignes/response-style.ts',
    '../src/main/consignes/reflexes-controles.ts'
  ])
  const texte = pilotage.buildChatPilotagePrompt(catalogue.CATALOG, {
    outilsDirects: catalogue.CATALOG.filter((c) => c.horsCanalNatif === undefined).map(
      (c) => c.name
    )
  })
  const liste = /^Commandes disponibles :\n(?:- .*\n)+/mu.exec(texte)?.[0]
  if (!liste) throw new Error('liste des commandes introuvable dans la consigne')
  composee = {
    parties: {
      constitution: constitution.CONSTITUTION,
      pilotage: texte.replace(liste, () => ''),
      [PARTIE_OUTILS]: liste,
      style: style.CONCISE_STRUCTURED_RESPONSE_INSTRUCTION,
      ecran: pilotage.REGLES_ECRAN_UTILISATEUR
    },
    reflexes: controles.REFLEXES_CONTROLES,
    transverses: controles.REGLES_TRANSVERSES
  }
  return composee
}

/** Octets de chaque partie. */
export function peserParties(parties) {
  return Object.fromEntries(Object.entries(parties).map(([nom, texte]) => [nom, octets(texte)]))
}

/** Parties au-dessus de leur plafond ; la liste des outils n'en a pas. */
export function partiesTropLourdes(parties, plancher) {
  return depassements(peserParties(parties), plancher).filter((p) => p.chemin !== PARTIE_OUTILS)
}

export function lirePlancher() {
  return JSON.parse(readFileSync(FICHIER_PLANCHER, 'utf8'))
}

function racinesDesMots(texte) {
  const mots = texte
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .match(/[\p{L}_]{5,}/gu)
  return new Set((mots ?? []).map((mot) => mot.slice(0, 6)))
}

/** Les phrases d'un paragraphe déjà dites, en gros, par un autre. */
function reditesDuParagraphe(paragraphe, paragraphes, frequence) {
  return paragraphe.texte.split(/(?<=[.;:!?])\s+/u).flatMap((phrase) => {
    const parlants = [...racinesDesMots(phrase)].filter(
      (racine) => frequence.get(racine) <= PARAGRAPHES_AU_PLUS
    )
    if (parlants.length < MOTS_PARLANTS_AU_MOINS) return []
    return paragraphes
      .filter((autre) => autre !== paragraphe)
      .filter(
        (autre) =>
          parlants.filter((racine) => autre.racines.has(racine)).length >=
          PART_COMMUNE * parlants.length
      )
      .map((autre) => ({ phrase, partie: autre.partie, debut: autre.texte.slice(0, 40) }))
  })
}

/** Ce que le code tient d'un paragraphe : ses fonctions, et la part qu'il laisse à juger. */
function controlesDuParagraphe(partie, texte, { reflexes, transverses }) {
  const numero = partie === 'constitution' ? Number(/^(\d+)\. /u.exec(texte)?.[1]) : NaN
  const lignes = [
    ...reflexes.filter((r) => r.numero === numero),
    ...transverses.filter((r) => PARTIE_DE_LA_TABLE[r.texte] === partie && texte.includes(r.ancre))
  ].filter((r) => r.controles.length > 0)
  return {
    controles: [...new Set(lignes.flatMap((r) => r.controles.map((c) => c.symbole)))],
    // Ce que la phrase doit encore dire : le reste, le code le tient déjà.
    resteAJuger: lignes.map((r) => r.jugement).filter(Boolean)
  }
}

/** Les paragraphes de la consigne, le plus lourd d'abord, avec leurs redites et leurs contrôles. */
export function classerParagraphes({ parties, reflexes = [], transverses = [] }) {
  const paragraphes = Object.entries(parties).flatMap(([partie, contenu]) =>
    contenu
      .split('\n')
      .map((texte) => texte.trim())
      .filter(Boolean)
      .map((texte) => ({ partie, texte, racines: racinesDesMots(texte) }))
  )
  const frequence = new Map()
  for (const { racines } of paragraphes)
    for (const racine of racines) frequence.set(racine, (frequence.get(racine) ?? 0) + 1)
  return paragraphes
    .map((p) => ({
      partie: p.partie,
      octets: octets(p.texte),
      debut: p.texte.length > 70 ? `${p.texte.slice(0, 70)}…` : p.texte,
      redites: reditesDuParagraphe(p, paragraphes, frequence),
      ...controlesDuParagraphe(p.partie, p.texte, { reflexes, transverses })
    }))
    .sort((a, b) => b.octets - a.octets)
}

function rendreClassement(parties, paragraphes, plancher) {
  const poids = peserParties(parties)
  const lignes = [`Consigne du chat : ${total(poids)} o`]
  for (const [nom, n] of Object.entries(poids))
    lignes.push(`  ${nom} : ${n} o${nom in plancher ? ` (plafond ${plancher[nom]})` : ''}`)
  lignes.push('', 'Paragraphes, le plus lourd d’abord :')
  for (const p of paragraphes) {
    lignes.push(`${String(p.octets).padStart(6)} o  [${p.partie}] ${p.debut}`)
    for (const r of p.redites)
      lignes.push(`            se répète : « ${r.phrase} » — voir [${r.partie}] ${r.debut}`)
    if (p.controles.length)
      lignes.push(`            part décidable tenue par : ${p.controles.join(', ')}`)
    for (const reste of p.resteAJuger) lignes.push(`            reste à juger : ${reste}`)
  }
  return `${lignes.join('\n')}\n`
}

export function messageDeRefus(fautes) {
  return (
    fautes.map((f) => `${f.chemin} : ${f.compte} o pour un plafond de ${f.plafond}`).join(' · ') +
    ' — retire une redite ou rends un détail chargeable par une skill ; ne relève pas le plafond.'
  )
}

/**
 * Les textes retirés d'après un `git diff --word-diff=plain` : une entrée par retrait, avec ce qui le
 * remplace. Écrit à la main, le tableau des retraits oubliait ceux de la dernière passe. Une ligne
 * seulement recoupée (mêmes mots) n'est pas un retrait, un commentaire du code n'est pas servi.
 */
export function retraitsDuDiff(diff) {
  const mots = (texte) => texte.replace(/[^\p{L}\p{N}]+/gu, '')
  const retraits = []
  let fichier = ''
  for (const ligne of diff.split(/\r?\n/u)) {
    if (ligne.startsWith('+++ ')) fichier = ligne.slice(4).replace(/^b\//u, '')
    if (/^(?:---|\+\+\+) |^\s*(?:\[-|\{\+)?\s*(?:\/\/|\/?\*)/u.test(ligne)) continue
    for (const [, retire, remplace = ''] of ligne.matchAll(/\[-(.*?)-\](?:\{\+(.*?)\+\})?/gu)) {
      if (mots(retire) === mots(remplace)) continue
      retraits.push({ fichier, retire: retire.trim(), remplace: remplace.trim() })
    }
  }
  return retraits
}

/** Les retraits de `depuis` à `jusque` (à défaut : les fichiers tels qu'ils sont sur le disque). */
function retraitsDepuis(depuis, jusque) {
  const git = (...args) =>
    execFileSync('git', args, { cwd: join(ICI, '..'), encoding: 'utf8', maxBuffer: 2 ** 26 })
  // `src/shared` porte surtout du code : seuls ses fichiers qui déclarent une consigne comptent.
  const partages = git('grep', '-l', 'export const CONSIGNE', '--', 'src/shared')
    .split('\n')
    .filter((chemin) => chemin && !chemin.includes('.test.'))
  const bornes = jusque ? [depuis, jusque] : [depuis]
  const cibles = ['src/main/consignes', ...partages, ':(exclude,glob)**/*.test.ts']
  return retraitsDuDiff(
    git('diff', '--no-color', '--word-diff=plain', '--unified=0', ...bornes, '--', ...cibles)
  )
}

function lancer(argv) {
  const rangRetraits = argv.indexOf('--retraits')
  if (rangRetraits >= 0) {
    const bornes = argv.slice(rangRetraits + 1)
    if (!bornes[0] || bornes.some((borne) => borne.startsWith('-'))) {
      process.stderr.write('Usage : --retraits <commit> [<commit>]\n')
      return 2
    }
    const retraits = retraitsDepuis(...bornes)
    for (const { fichier, retire, remplace } of retraits)
      process.stdout.write(`${fichier}\n  - ${retire}\n${remplace ? `  + ${remplace}\n` : ''}`)
    process.stdout.write(`${retraits.length} retrait(s)\n`)
    return 0
  }
  const consigne = composerLaConsigne()
  const plancher = lirePlancher()
  if (argv.includes('--baisser')) {
    const apres = plancherBaisse(peserParties(consigne.parties), plancher, () => true)
    writeFileSync(FICHIER_PLANCHER, `${JSON.stringify(apres, null, 2)}\n`)
    process.stdout.write(`Plafond : ${total(plancher)} → ${total(apres)} o\n`)
    return 0
  }
  const paragraphes = classerParagraphes(consigne)
  process.stdout.write(
    argv.includes('--json')
      ? `${JSON.stringify({ parties: peserParties(consigne.parties), plancher, paragraphes }, null, 2)}\n`
      : rendreClassement(consigne.parties, paragraphes, plancher)
  )
  const fautes = partiesTropLourdes(consigne.parties, plancher)
  if (fautes.length === 0) return 0
  process.stderr.write(`Refusé : ${messageDeRefus(fautes)}\n`)
  return 1
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = lancer(process.argv.slice(2))
}
