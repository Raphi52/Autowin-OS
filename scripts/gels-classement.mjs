/**
 * CLASSEMENT DES GELS — la première étape de la skill `/gel` (skills/gel/SKILL.md).
 *
 * Pourquoi ce script (2026-10-21) : 13 fils « /heal j'ai eu un freeze » ont tous refait
 * la même enquête à la main — découvrir `gels.jsonl`, l'agréger avec un `node -e` jetable, puis
 * chercher dans `src/` d'où venait `main/index.js:16278`. Les deux outils existaient déjà sans
 * procédure : le journal (src/main/gel/gel-main.ts) et les cartes `.map` à côté du bundle
 * (electron.vite.config.ts, `sourcemap: true`).
 *
 * TROIS FAMILLES, jamais additionnées entre elles :
 *   - gel de FENÊTRE (processus principal) : le battement a pris du retard, la fenêtre était figée ;
 *   - gel du RENDU (`renderer:*`) : la boucle de l'interface était tenue, autre processus ;
 *   - appel lent UNITAIRE (`io:*`) : un seul appel synchrone au-dessus du seuil. Il est DÉJÀ compté
 *     dans le gel de fenêtre qui le contient (son `accumulation`) : le sommer en plus compterait deux
 *     fois le même temps. Mesuré sur la queue du journal le 2026-10-21 : `io:… git status` 15 025 ms
 *     et le gel de fenêtre de 30 734 ms dont `accumulation` porte ce même `git status`.
 *
 * Le panneau de l'app (`resumerGels`, src/shared/gel-detector.ts) additionne les trois : ses totaux
 * ne sont donc pas ceux-ci. Ce script ne le remplace pas, il ajoute l'appelant et sa source.
 *
 * Usage : node scripts/gels-classement.mjs [--jours 14 | --depuis <ISO>] [--journal <chemin>]
 *                                          [--out <dossier du bundle>] [--cartes <archive>]
 *                                          [--top 10] [--tranches <minutes>] [--json]
 *                                          [--profils <dossier>]
 * `--tranches` : ajoute le découpage par tranches de temps (UTC), pour voir QUAND la fenêtre a figé.
 * `--profils` : les profils CPU des gels longs (défaut : `gels-profils/` à côté du journal, écrits
 * par src/main/gel/profil-pendant-gel.ts). Un gel `inconnu` couvert par un profil prend le nom de la
 * fonction qui tenait la fenêtre (scripts/gels-profils.mjs).
 * Un gel sans opération mesurée qui tombe sur une bascule du Bureau à distance prend ce nom, d'après le
 * journal de Windows (scripts/gels-sessions.mjs) ; `bascules` du `--json` dit s'il a pu être lu.
 * `--cartes` : l'archive des cartes de chaque construction (défaut : `gels-cartes/` à côté du
 * journal, remplie par le build — scripts/gels-cartes-archive.mjs).
 * `--json` : le classement pour une machine (scout, contrôle). Les `--top` premiers appelants et tous
 * les profils y portent `sources` et `carte`, comme le tableau : `src/…:ligne`, une frame restée
 * brute quand sa carte manque (« (carte absente) »), aucune quand la carte est suspecte. Sans eux,
 * il ne restait que des positions du bundle que personne d'autre ne relit.
 * Sortie 0 = classement rendu ; 2 = journal absent ; 3 = ni gel ni démarrage de l'instrument dans la
 * période (un journal muet ne prouve alors rien).
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { SourceMap } from 'node:module'
import { pathToFileURL } from 'node:url'
import { carteArchivee, lireArchive, lireCarteArchivee } from './gels-cartes-archive.mjs'
import { lireProfils, nommerGelsParProfil } from './gels-profils.mjs'
import {
  basculePendant,
  lireBascules as lireBasculesDeWindows,
  NOM_CHANGEMENT_DE_SESSION,
  nommableParUneBascule
} from './gels-sessions.mjs'

/** Une frame qui retombe dans l'instrument lui-même ne nomme pas le coupable : on la saute. */
const SOURCES_DE_L_INSTRUMENT = /(^|\/)gel-(main|detector)\.ts$/

/**
 * État de la carte d'une pile entière : il ne fait que MONTER, frame après frame.
 *
 * Une seule frame remontée par une carte postérieure au gel rend toute la pile suspecte, même si une
 * autre frame n'a pas de carte du tout. Avant (2026-10-21), la frame sans carte écrasait
 * ce constat : un gel du 15/10 sortait vers `conversation-file-trace-spool.ts:68`, une ligne sans
 * aucun rapport, affichée comme une source.
 */
const GRAVITE_DE_LA_CARTE = [
  'sans-objet',
  'en-vigueur',
  // La carte du bundle qui tournait, retrouvée dans l'archive des constructions
  // (scripts/gels-cartes-archive.mjs) : aussi fiable qu'une carte en vigueur.
  'archivee',
  'absente',
  'posterieure-au-demarrage',
  'posterieure-au-gel'
]
const pire = (a, b) => (GRAVITE_DE_LA_CARTE.indexOf(b) > GRAVITE_DE_LA_CARTE.indexOf(a) ? b : a)

/** Une carte écrite après le chargement du code qui a gelé : ses lignes décrivent un autre bundle. */
const CARTES_SUSPECTES = new Set(['posterieure-au-demarrage', 'posterieure-au-gel'])

/** Le dernier démarrage de l'instrument à `ts` ou avant : l'app a chargé son code à ce moment-là. */
export function demarrageAvant(demarragesMs, ts) {
  const gelMs = Date.parse(ts ?? '')
  let dernier
  for (const ms of demarragesMs ?? []) {
    if (ms <= gelMs && (dernier === undefined || ms > dernier)) dernier = ms
  }
  return dernier
}

/** Lit le journal ligne à ligne. Une ligne illisible est COMPTÉE, jamais jetée en silence. */
export function lireJournal(texte) {
  const gels = []
  let illisibles = 0
  for (const brut of texte.split(/\r?\n/)) {
    const ligne = brut.trim()
    if (!ligne) continue
    try {
      gels.push(JSON.parse(ligne))
    } catch {
      illisibles += 1
    }
  }
  return { gels, illisibles }
}

const familleDe = (gel) => {
  const op = typeof gel.operation === 'string' ? gel.operation : ''
  if (op.startsWith('io:')) return 'unitaire'
  if (op.startsWith('renderer:')) return 'rendu'
  return 'fenetre'
}

const nomDeLOperation = (gel) => {
  const op = typeof gel.operation === 'string' && gel.operation ? gel.operation : 'inconnu'
  return op === 'inconnu' && typeof gel.indice === 'string' && gel.indice
    ? `inconnu (piste: ${gel.indice})`
    : op
}

function cumuler(table, cle, ms, extra = {}) {
  const agg = table.get(cle) ?? { gels: 0, cumulMs: 0, pireMs: 0, ...extra }
  agg.gels += 1
  agg.cumulMs += ms
  if (ms > agg.pireMs) agg.pireMs = ms
  table.set(cle, agg)
  return agg
}

const trier = (table, nomCle) =>
  [...table.entries()]
    .map(([cle, agg]) => ({ [nomCle]: cle, ...agg }))
    .sort((a, b) => b.cumulMs - a.cumulMs)

/**
 * Classe les gels d'une période. `depuisMs` absent = tout le journal.
 * Rend des totaux SÉPARÉS par famille, et l'attribution par appelant des seuls gels de fenêtre.
 */
export function classerGels(gels, { depuisMs, trancheMin } = {}) {
  const fenetre = new Map()
  const rendu = new Map()
  const appelants = new Map()
  /*
   * Les gels se lisent par FENÊTRE de temps, pas en cumul (leçon du Brain). 2026-11-05 :
   * 754 s figées sur la matinée, presque toutes après 08:10 UTC — la bascule ne se voyait qu'avec un
   * `node -e` jetable. Mêmes filtres que les totaux, appels unitaires exclus ; tranches vides omises.
   */
  const trancheMs = Number(trancheMin) > 0 ? Number(trancheMin) * 60_000 : 0
  const tranches = new Map()
  const totaux = {
    fenetre: { gels: 0, cumulMs: 0, pireMs: 0 },
    rendu: { gels: 0, cumulMs: 0, pireMs: 0 },
    unitaires: { appels: 0, cumulMs: 0 },
    nonImputables: { gels: 0, cumulMs: 0 },
    sansAppelant: { gels: 0, cumulMs: 0 },
    demarrages: 0,
    horsPeriode: 0,
    sansDuree: 0
  }
  // Tous les démarrages, période ou non : celui qui précède un gel de la période peut être plus ancien.
  const demarragesMs = []
  for (const gel of gels) {
    const instant = Date.parse(gel?.ts ?? '')
    if (gel?.temoin === 'demarrage' && Number.isFinite(instant)) demarragesMs.push(instant)
    if (depuisMs !== undefined && !(instant >= depuisMs)) {
      totaux.horsPeriode += 1
      continue
    }
    if (gel.temoin) {
      if (gel.temoin === 'demarrage') totaux.demarrages += 1
      continue
    }
    const ms =
      typeof gel.blocageMs === 'number' && Number.isFinite(gel.blocageMs) ? gel.blocageMs : 0
    if (ms <= 0) {
      totaux.sansDuree += 1
      continue
    }
    // Réel mais pas de notre fait : l'opération déclarée à cet instant n'est qu'une coïncidence.
    if (gel.cause === 'process-prive-de-cpu') {
      totaux.nonImputables.gels += 1
      totaux.nonImputables.cumulMs += ms
      continue
    }
    const famille = familleDe(gel)
    if (famille === 'unitaire') {
      totaux.unitaires.appels += 1
      totaux.unitaires.cumulMs += ms
      continue
    }
    const total = famille === 'rendu' ? totaux.rendu : totaux.fenetre
    total.gels += 1
    total.cumulMs += ms
    if (ms > total.pireMs) total.pireMs = ms
    if (trancheMs && Number.isFinite(instant)) {
      const debut = Math.floor(instant / trancheMs) * trancheMs
      const t = tranches.get(debut) ?? {
        debut: new Date(debut).toISOString(),
        fenetre: { gels: 0, cumulMs: 0 },
        rendu: { gels: 0, cumulMs: 0 }
      }
      t[famille === 'rendu' ? 'rendu' : 'fenetre'].gels += 1
      t[famille === 'rendu' ? 'rendu' : 'fenetre'].cumulMs += ms
      tranches.set(debut, t)
    }
    const agg = cumuler(famille === 'rendu' ? rendu : fenetre, nomDeLOperation(gel), ms, {
      dernierTs: gel.ts
    })
    if (gel.ts > agg.dernierTs) agg.dernierTs = gel.ts
    if (famille === 'rendu') {
      if (gel.conversationId) {
        agg.conversations = agg.conversations ?? {}
        agg.conversations[gel.conversationId] = (agg.conversations[gel.conversationId] ?? 0) + 1
      }
      continue
    }
    // Attribution : les contributeurs mesurés de la fenêtre, sinon l'appelant porté par le gel.
    const contributeurs = Array.isArray(gel.accumulation)
      ? gel.accumulation.filter((c) => c && typeof c.cumulMs === 'number')
      : []
    if (contributeurs.length) {
      for (const c of contributeurs) {
        const appel = cumuler(appelants, `${c.operation}\u0000${c.appelant ?? ''}`, c.cumulMs, {
          operation: c.operation,
          appelant: c.appelant ?? '',
          appels: 0,
          dernierTs: gel.ts
        })
        appel.appels += typeof c.appels === 'number' ? c.appels : 1
        if (gel.ts > appel.dernierTs) appel.dernierTs = gel.ts
      }
    } else if (gel.appelant) {
      const appel = cumuler(appelants, `${gel.operation}\u0000${gel.appelant}`, ms, {
        operation: gel.operation,
        appelant: gel.appelant,
        appels: 0,
        dernierTs: gel.ts
      })
      appel.appels += 1
      if (gel.ts > appel.dernierTs) appel.dernierTs = gel.ts
    } else {
      totaux.sansAppelant.gels += 1
      totaux.sansAppelant.cumulMs += ms
    }
  }
  return {
    totaux,
    fenetre: trier(fenetre, 'operation'),
    rendu: trier(rendu, 'operation'),
    appelants: [...appelants.values()].sort((a, b) => b.cumulMs - a.cumulMs),
    demarragesMs,
    ...(trancheMs
      ? {
          trancheMin: Number(trancheMin),
          tranches: [...tranches.entries()].sort((a, b) => a[0] - b[0]).map(([, t]) => t)
        }
      : {})
  }
}

/**
 * Où vit le bundle d'une frame condensée (`main/index.js:L:C`, `chunks/x.js:L:C`), relatif à `out/`.
 * Undefined pour une frame qui n'est pas du bundle (dépendance, source déjà en `.ts`).
 */
export function fichierDuBundle(frame, racineOut) {
  const m = /^(main|chunks)\/([^/:]+\.js):(\d+):(\d+)$/.exec(frame.trim())
  if (!m) return undefined
  const fichier =
    m[1] === 'main' ? join(racineOut, 'main', m[2]) : join(racineOut, 'main', 'chunks', m[2])
  return { fichier, cle: `${m[1]}/${m[2]}`, ligne: Number(m[3]), colonne: Number(m[4]) }
}

/**
 * Remonte un appelant du bundle à ses sources `src/…:ligne`, grâce aux `.map`.
 *
 * `carte` dit si la position est FIABLE : une carte réécrite APRÈS le gel (`posterieure-au-gel`), ou
 * après le démarrage `demarrageMs` qui le précède (`posterieure-au-demarrage`),
 * décrit un autre bundle que celui que l'app avait chargé — la ligne obtenue tombe alors à côté.
 *
 * `archive` ({ dossier, entrees }, scripts/gels-cartes-archive.mjs) rend la carte du bundle CHARGÉ :
 * celle de la dernière construction écrite avant le démarrage qui précède le gel. Elle n'est
 * consultée QUE si ce démarrage est connu : sans lui, on garde la carte de `out/` et ses étiquettes
 * de prudence. Sans archive, chaque reconstruction rendait les gels plus anciens illisibles.
 */
export function resoudreAppelant(
  appelant,
  { racineOut, gelTs, demarrageMs, archive, cache = new Map() }
) {
  const frames = String(appelant ?? '')
    .split(' < ')
    .map((f) => f.trim())
    .filter(Boolean)
  const sources = []
  let carte = 'sans-objet'
  for (const frame of frames) {
    if (/\.(ts|tsx|mts|cts):\d+/.test(frame)) {
      if (!SOURCES_DE_L_INSTRUMENT.test(frame.replace(/:\d+(:\d+)?$/, ''))) sources.push(frame)
      continue
    }
    const cible = fichierDuBundle(frame, racineOut)
    if (!cible) {
      sources.push(frame)
      continue
    }
    const chemin = `${cible.fichier}.map`
    let locale = cache.get(chemin)
    if (locale === undefined) {
      locale = existsSync(chemin)
        ? {
            carte: new SourceMap(JSON.parse(readFileSync(chemin, 'utf8'))),
            ecriteMs: statSync(chemin).mtimeMs
          }
        : null
      cache.set(chemin, locale)
    }
    const gelMs = Date.parse(gelTs ?? '')
    // Un démarrage POSTÉRIEUR au gel n'a pas chargé le code qui a gelé : il ne compte pas.
    const chargeMs =
      Number.isFinite(demarrageMs) && (!Number.isFinite(gelMs) || demarrageMs <= gelMs)
        ? demarrageMs
        : undefined
    // L'archive ne sert que si le DÉMARRAGE qui précède le gel est connu : sans lui, la dernière
    // construction avant le gel peut n'avoir jamais tourné. On retombe alors
    // sur la carte de `out/` et ses étiquettes de prudence, comme avant.
    const archivee =
      archive && chargeMs !== undefined
        ? carteArchivee(archive.entrees ?? [], cible.cle, chargeMs)
        : undefined
    // La carte de `out/` reste la bonne si elle était déjà là au chargement ET plus récente que
    // la construction archivée (une construction que l'archive aurait manquée).
    const localeEnVigueur =
      locale && archivee && locale.ecriteMs <= chargeMs && locale.ecriteMs > archivee.construitMs
    let entree = locale
    if (archivee && !localeEnVigueur) {
      const cle = `archive:${archivee.empreinte}`
      entree = cache.get(cle)
      if (entree === undefined) {
        try {
          entree = {
            carte: new SourceMap(lireCarteArchivee(archive.dossier, archivee.empreinte)),
            archivee: true
          }
        } catch {
          // Carte archivée illisible (fichier retiré à la main) : on retombe sur `out/`.
          entree = locale
        }
        cache.set(cle, entree)
      }
    }
    if (!entree) {
      carte = pire(carte, 'absente')
      sources.push(`${frame} (carte absente)`)
      continue
    }
    carte = pire(
      carte,
      entree.archivee
        ? 'archivee'
        : Number.isFinite(gelMs) && entree.ecriteMs > gelMs
          ? 'posterieure-au-gel'
          : chargeMs !== undefined && entree.ecriteMs > chargeMs
            ? 'posterieure-au-demarrage'
            : 'en-vigueur'
    )
    // findEntry compte lignes et colonnes à partir de 0 ; la pile V8, à partir de 1.
    const pos = entree.carte.findEntry(cible.ligne - 1, cible.colonne - 1)
    if (!pos?.originalSource) {
      sources.push(`${frame} (hors carte)`)
      continue
    }
    const source = pos.originalSource.replace(/\\/g, '/').replace(/^(\.\.\/)+/, '')
    if (SOURCES_DE_L_INSTRUMENT.test(source)) continue
    sources.push(`${source}:${pos.originalLine + 1}`)
  }
  return { sources, carte }
}

/**
 * Les sources d'une pile, telles qu'on peut les RENDRE : aucune quand la carte est suspecte.
 *
 * Une carte réécrite après le gel donne des sources FAUSSES, pas approximatives : mesuré le
 * 2026-10-21, un gel du processus principal y remontait vers `ask-choices.ts`, un fichier de
 * l'interface. Même règle pour une carte écrite après le démarrage qui précède le gel. Le tableau
 * et la sortie `--json` passent tous deux par ici : un emplacement faux enverrait corriger
 * ailleurs, quel que soit le lecteur.
 */
export function sourcesFiables(appelant, gelTs, { racineOut, archive, demarragesMs, cache }) {
  if (!appelant) return { sources: [], carte: 'sans-objet' }
  const resolu = resoudreAppelant(appelant, {
    racineOut,
    gelTs,
    demarrageMs: demarrageAvant(demarragesMs, gelTs),
    archive,
    cache
  })
  return CARTES_SUSPECTES.has(resolu.carte) ? { sources: [], carte: resolu.carte } : resolu
}

/** La colonne « Source » du tableau : la frame brute quand la carte est suspecte. */
function celluleSource(appelant, { sources, carte }) {
  if (CARTES_SUSPECTES.has(carte)) return `\`${appelant}\` (non résolu)`
  return sources.length ? sources.map((s) => `\`${s}\``).join(' < ') : '—'
}

const secondes = (ms) => `${(ms / 1000).toFixed(1)} s`
const pourcent = (part) => `${Math.round((part ?? 0) * 100)} %`
const jour = (ts) => (typeof ts === 'string' ? ts.slice(0, 16).replace('T', ' ') : '')

/** Le classement en Markdown, prêt à coller dans le fil. */
export function rendreClassement(
  classement,
  { racineOut, archive, top = 10, periode = '', nommes = [] } = {}
) {
  const { totaux } = classement
  const cache = new Map()
  const l = []
  l.push(`## Gels ${periode}`.trim())
  l.push(
    `Fenêtre figée : **${secondes(totaux.fenetre.cumulMs)}** en ${totaux.fenetre.gels} gels (pire ${secondes(totaux.fenetre.pireMs)}) · ` +
      `rendu : **${secondes(totaux.rendu.cumulMs)}** en ${totaux.rendu.gels} gels · ` +
      `démarrages de l'instrument : ${totaux.demarrages}`
  )
  l.push(
    `Non additionnés : ${totaux.unitaires.appels} appels lents unitaires (déjà inclus dans les gels de fenêtre) · ` +
      `${totaux.nonImputables.gels} gels non imputables (processus privé de CPU, ${secondes(totaux.nonImputables.cumulMs)}) · ` +
      `${totaux.sansAppelant.gels} gels de fenêtre sans appelant (${secondes(totaux.sansAppelant.cumulMs)})`
  )
  l.push(
    '',
    '### Fenêtre figée — par opération',
    '',
    '| Opération | Gels | Cumul | Pire | Dernier |',
    '|---|---|---|---|---|'
  )
  for (const o of classement.fenetre.slice(0, top)) {
    l.push(
      `| \`${o.operation}\` | ${o.gels} | ${secondes(o.cumulMs)} | ${secondes(o.pireMs)} | ${jour(o.dernierTs)} |`
    )
  }
  l.push(
    '',
    '### Qui tient la fenêtre — par appelant, remonté aux sources',
    '',
    '| Appel | Appels | Cumul | Source | Carte |',
    '|---|---|---|---|---|'
  )
  const contexte = { racineOut, archive, demarragesMs: classement.demarragesMs, cache }
  for (const a of classement.appelants.slice(0, top)) {
    const resolu = sourcesFiables(a.appelant, a.dernierTs, contexte)
    const source = celluleSource(a.appelant, resolu)
    l.push(
      `| \`${a.operation}\` | ${a.appels} | ${secondes(a.cumulMs)} | ${source} | ${resolu.carte} |`
    )
  }
  if (nommes.length) {
    l.push(
      '',
      '### Gels longs — la fonction qui tenait la fenêtre (profil CPU)',
      '',
      '| Fin du gel | Durée | Fonction | Part | Source | Temps propre en tête | Ramasse-miettes | Carte |',
      '|---|---|---|---|---|---|---|---|'
    )
    for (const { gel, analyse } of nommes.slice(-top).reverse()) {
      const resolu = sourcesFiables(analyse.appelant, gel.ts, contexte)
      const { carte } = resolu
      const source = celluleSource(analyse.appelant, resolu)
      const tete = (analyse.profil?.tete ?? [])
        .slice(0, 2)
        .map((t) => `\`${t.fonction}\` ${pourcent(t.part)}`)
        .join(', ')
      const par = analyse.source === 'piles' ? ` (${analyse.releves} piles)` : ' (profil)'
      l.push(
        `| ${jour(gel.ts)} | ${secondes(gel.blocageMs)} | \`${analyse.fonction ?? '—'}\` | ${pourcent(analyse.part)}${par} | ${source} | ${tete || '—'} | ${pourcent(analyse.profil?.ramasseMiettes)} | ${carte} |`
      )
    }
  }
  l.push(
    '',
    '### Rendu (interface) — par opération',
    '',
    '| Opération | Gels | Cumul | Pire | Fils les plus touchés |',
    '|---|---|---|---|---|'
  )
  for (const o of classement.rendu.slice(0, top)) {
    const fils = Object.entries(o.conversations ?? {})
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([id, n]) => `${id}×${n}`)
      .join(', ')
    l.push(
      `| \`${o.operation}\` | ${o.gels} | ${secondes(o.cumulMs)} | ${secondes(o.pireMs)} | ${fils || '—'} |`
    )
  }
  if (classement.tranches) {
    l.push(
      '',
      `### Par tranche de ${classement.trancheMin} min (UTC)`,
      '',
      '| Début | Fenêtre : gels | Fenêtre : cumul | Rendu : gels | Rendu : cumul |',
      '|---|---|---|---|---|'
    )
    for (const t of classement.tranches) {
      l.push(
        `| ${jour(t.debut)} | ${t.fenetre.gels} | ${secondes(t.fenetre.cumulMs)} | ${t.rendu.gels} | ${secondes(t.rendu.cumulMs)} |`
      )
    }
  }
  return l.join('\n')
}

function argument(argv, nom) {
  const i = argv.indexOf(nom)
  return i >= 0 ? argv[i + 1] : undefined
}

/**
 * Nomme les gels dus à un changement de session Windows, hors gels couverts par un vrai profil.
 * Rend l'état de la lecture : `sans-objet`, `lues` ou `illisibles`.
 */
function nommerParBascule(gels, nommes, depuisMs, lireBascules) {
  const parProfil = new Set(nommes.map(({ gel }) => gel))
  const candidats = gels.filter(
    (gel) => Date.parse(gel.ts) >= depuisMs && !parProfil.has(gel) && nommableParUneBascule(gel)
  )
  if (!candidats.length) return 'sans-objet'
  // Une minute avant la période : la bascule précède le gel.
  const bascules = lireBascules(depuisMs - 60_000)
  if (!bascules) return 'illisibles'
  for (const gel of candidats) {
    if (basculePendant(gel, bascules)) gel.operation = NOM_CHANGEMENT_DE_SESSION
  }
  return 'lues'
}

export function principal(
  argv = process.argv.slice(2),
  sortie = console.log,
  { lireBascules = lireBasculesDeWindows } = {}
) {
  const journal = resolve(argument(argv, '--journal') ?? '.autowin-data/autowin-os/gels.jsonl')
  const racineOut = resolve(argument(argv, '--out') ?? 'out')
  // L'archive des cartes vit à côté du journal (scripts/gels-cartes-archive.mjs).
  const dossierArchive = resolve(
    argument(argv, '--cartes') ?? join(dirname(journal), 'gels-cartes')
  )
  const top = Number(argument(argv, '--top') ?? 10)
  const depuisIso = argument(argv, '--depuis')
  const jours = Number(argument(argv, '--jours') ?? 14)
  const depuisMs = depuisIso ? Date.parse(depuisIso) : Date.now() - jours * 86_400_000
  if (!existsSync(journal)) {
    sortie(`Journal des gels absent : ${journal}`)
    return 2
  }
  const { gels, illisibles } = lireJournal(readFileSync(journal, 'utf8'))
  const profils = lireProfils(
    resolve(argument(argv, '--profils') ?? join(dirname(journal), 'gels-profils'))
  )
  const nommes = nommerGelsParProfil(gels, profils, { depuisMs })
  /*
   * Un gel `inconnu` couvert par un profil prend le nom de sa fonction : le profil est une MESURE,
   * là où l'indice (`piste:`) n'était qu'une opération ouverte au même moment. Un gel déjà nommé
   * par l'instrumentation garde son nom ; son profil s'affiche à côté, dans sa propre section.
   */
  for (const { gel, analyse } of nommes) {
    if ((gel.operation ?? 'inconnu') === 'inconnu' && analyse.fonction) {
      gel.operation = `profil: ${analyse.fonction}`
    }
  }
  const bascules = nommerParBascule(gels, nommes, depuisMs, lireBascules)
  const classement = classerGels(gels, { depuisMs, trancheMin: argument(argv, '--tranches') })
  const periode = `depuis ${new Date(depuisMs).toISOString().slice(0, 16).replace('T', ' ')} (UTC)`
  const archive = { dossier: dossierArchive, entrees: lireArchive(dossierArchive) }
  if (argv.includes('--json')) {
    const contexte = { racineOut, archive, demarragesMs: classement.demarragesMs, cache: new Map() }
    // Au-delà de --top, comme le tableau : chaque construction différente coûte une carte à lire.
    const appelants = classement.appelants.map((a, rang) =>
      rang < top ? { ...a, ...sourcesFiables(a.appelant, a.dernierTs, contexte) } : a
    )
    const parProfil = nommes.map((n) => ({
      ts: n.gel.ts,
      blocageMs: n.gel.blocageMs,
      ...n.analyse,
      ...sourcesFiables(n.analyse.appelant, n.gel.ts, contexte)
    }))
    sortie(
      JSON.stringify(
        { journal, periode, illisibles, bascules, ...classement, appelants, profils: parProfil },
        null,
        2
      )
    )
  } else {
    sortie(rendreClassement(classement, { racineOut, archive, top, periode, nommes }))
    if (bascules === 'illisibles')
      sortie(
        '\nJournal des sessions Windows illisible : les gels du Bureau à distance restent « inconnu ».'
      )
    if (illisibles) sortie(`\n${illisibles} ligne(s) illisible(s) dans le journal.`)
  }
  const { totaux } = classement
  if (totaux.demarrages === 0 && totaux.fenetre.gels + totaux.rendu.gels === 0) {
    sortie(
      "\nNi gel ni démarrage de l'instrument dans la période : impossible de dire si l'app n'a pas gelé " +
        "ou si l'instrument était éteint (sortie 3). Élargis la période ou vérifie que l'app tourne."
    )
    return 3
  }
  return 0
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exit(principal())
}
