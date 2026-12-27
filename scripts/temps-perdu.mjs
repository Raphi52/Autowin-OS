#!/usr/bin/env node
/**
 * TEMPS PERDU PAR LES AGENTS : ce que chaque cause a coûté sur la période (fois, fils, minutes), de la plus chère à la moins chère.
 *
 * Pourquoi : `kaizen-veille.mjs` dit quels fils ont raté, pas où les heures partent. Cette mesure lit les
 * journaux de tour, sans appel de modèle, et compare la période à la précédente : une cause corrigée doit
 * retomber, une cause neuve doit se voir.
 *
 *   node scripts/temps-perdu.mjs [--jours 7] [--donnees <dossier autowin-os>] [--json]
 *
 * Ce que valent les minutes :
 *   - geste refusé ou en erreur : sa durée, plus le temps jusqu'au geste suivant (5 min au plus) ;
 *   - travail refusé à l'entrée : la durée du travail retenu. Il n'est pas forcément perdu, il attend ;
 *   - pause fixe : sa durée entière. Une part était peut-être utile, on ne sait pas laquelle.
 * Des outils lancés ensemble rendent leur résultat ensemble : la durée d'un raté n'est comptée que s'il
 * tournait seul, sinon une lecture manquée vaudrait la longue commande partie avec elle.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPRISE_MAX_MS = 300_000
const TERMINAL = /^(Bash|PowerShell)$/
const PAUSE_FIXE =
  /(^|[;&|(\s])(sleep|Start-Sleep(\s+-s(econds)?)?)\s+(\d{4,}|[2-9]\d{2}|1[2-9]\d|([2-9]|\d{2,})m)\b/
const EN_BOUCLE = /\b(until|while|for)\b/

/** Les refus reconnus, du plus précis au plus large. Un refus neuf tombe dans « autre garde » avec son début. */
const REFUS = [
  [
    /copie de travail|travaille dans sa copie|ton fil travaille dans/,
    'écriture renvoyée vers la copie du fil'
  ],
  [/Python en mode texte/, 'écriture Python sans newline'],
  [/Cannot find module|failed; blocking because/, 'garde en panne'],
  [/Grow d’abord/, 'grow demandé avant le premier geste']
]

const court = (texte, taille = 70) =>
  texte
    .replace(/^PreToolUse:\w+ hook error: /, '')
    .replace(/[A-Z]:[\\/][^\s'"»]+/g, '<chemin>')
    .replace(/\d+/g, 'N')
    .replace(/\s+/g, ' ')
    .slice(0, taille)

/** La cause d'un geste raté, ou `undefined` : un test rouge ou un grep vide n'est pas du temps perdu. */
export function causeDuRate({ nom, erreur = '' }) {
  if (/PreToolUse/.test(erreur)) {
    const connu = REFUS.find(([motif]) => motif.test(erreur))
    return connu ? connu[1] : `autre garde : ${court(erreur)}`
  }
  if (nom === 'grow_bilan') return 'bilan grow refusé'
  if (nom === 'sql_query')
    return /Msg 20[78]\b/.test(erreur)
      ? 'nom de table ou de colonne SQL deviné'
      : 'autre lecture SQL refusée'
  // Dans le terminal, « No such file » est souvent une ligne parmi vingt, pas l'échec de la commande.
  if (nom === 'Read' && /File does not exist/.test(erreur))
    return 'fichier cherché au mauvais endroit'
  return undefined
}

/** La cause d'un travail lancé par `orchestrate` qui n'a pas abouti, ou `undefined`. */
export function causeDuTravail(raisons) {
  if (/création de la copie de travail|spawnSync git ETIMEDOUT/.test(raisons))
    return 'copie de travail jamais créée'
  if (/issue « conflict »|merge-failed/.test(raisons)) return 'travail fini, refusé pour conflit'
  if (/base-dirty/.test(raisons)) return 'travail fini, retenu par un fichier non commité'
  return undefined
}

/** Les gestes d'un tour, outils de l'app et outils du modèle : `{ nom, cible, de, a, ok, erreur }`, dans l'ordre. */
export function gestesDuTour(evenements) {
  const gestes = []
  const ouverts = new Map()
  const commandes = new Map()
  for (const e of evenements) {
    if (e.kind === 'command') commandes.set(e.actionId, e)
    else if (e.kind === 'result') {
      const debut = commandes.get(e.actionId)?.at ?? e.at
      const brut = typeof e.data === 'string' ? e.data : JSON.stringify(e.data ?? '')
      const nom = commandes.get(e.actionId)?.name ?? e.name
      gestes.push({ nom, de: debut, a: e.at, ok: e.ok !== false, erreur: brut })
    } else if (e.kind === 'provider-status') lireStatut(e, gestes, ouverts)
  }
  return gestes.sort((x, y) => x.de - y.de)
}

/** Un tour, lu dans les événements de son journal : ses pertes `{ cause, ms, a }`. */
export function pertesDuTour(evenements) {
  const pertes = []
  let repris = false
  for (const e of evenements) {
    if (e.kind === 'resumed') repris = true
    else if (e.kind === 'failed' && repris && /Reprise du worktree/.test(e.error ?? ''))
      pertes.push({ cause: 'reprise au démarrage d’un travail déjà fini', ms: 0, a: e.at })
  }
  const gestes = gestesDuTour(evenements)
  for (const g of gestes) {
    if (g.nom === 'orchestrate') {
      const cause = causeDuTravail(g.erreur ?? '')
      if (cause) pertes.push({ cause, ms: g.a - g.de, a: g.a })
    }
    if (TERMINAL.test(g.nom) && PAUSE_FIXE.test(g.cible ?? '') && !EN_BOUCLE.test(g.cible))
      pertes.push({ cause: 'pause fixe de 2 min ou plus', ms: g.a - g.de, a: g.a })
    if (g.ok) continue
    const cause = causeDuRate(g)
    if (!cause) continue
    const suivant = gestes.find((x) => x !== g && x.de >= g.a)
    const reprise = suivant ? Math.min(suivant.de - g.a, REPRISE_MAX_MS) : 0
    const seul = !gestes.some((x) => x !== g && x.de < g.a && x.a > g.de)
    pertes.push({ cause, ms: (seul ? g.a - g.de : 0) + reprise, a: g.a })
  }
  return pertes
}

/** « 1 h 2 min 3 s » en millisecondes, ou `undefined` : une fin immédiate n'écrit pas sa durée. */
function dureeEcrite(texte = '') {
  const [, h, min, s] = /^(?:(\d+) h)? ?(?:(\d+) min)? ?(?:(\d+) s)?/.exec(texte)
  if (!h && !min && !s) return undefined
  return ((Number(h ?? 0) * 60 + Number(min ?? 0)) * 60 + Number(s ?? 0)) * 1_000
}

/** Le geste ouvert qui a commencé au plus près de l'heure attendue : deux commandes simultanées portent le même nom. */
function retirerLePlusProche(ouverts, debutAttendu) {
  if (!ouverts?.length) return undefined
  const ecart = (o) => Math.abs(o.at - debutAttendu)
  const choisi = ouverts.reduce((m, o) => (ecart(o) < ecart(m) ? o : m))
  return ouverts.splice(ouverts.indexOf(choisi), 1)[0]
}

/** Un outil natif n'a que des lignes d'état : « Bash · cible », « Bash échoué - 3 s », « Bash erreur - … ». */
function lireStatut(e, gestes, ouverts) {
  const texte = e.text ?? ''
  const fin = /^(\S+) (terminé|échoué)(?: - (.*))?$/.exec(texte)
  if (fin) {
    const duree = dureeEcrite(fin[3])
    const debut = retirerLePlusProche(ouverts.get(fin[1]), e.at - (duree ?? 0))
    const nom = fin[1].replace(/_\d+$/, '')
    gestes.push({
      nom,
      cible: debut?.cible,
      de: duree === undefined ? (debut?.at ?? e.at) : e.at - duree,
      a: e.at,
      ok: fin[2] === 'terminé'
    })
    return
  }
  const erreur = /^(\S+) erreur - ([\s\S]*)$/.exec(texte)
  if (erreur) {
    const nom = erreur[1].replace(/_\d+$/, '')
    const rate = gestes.findLast((g) => g.nom === nom && !g.ok)
    if (rate) rate.erreur = erreur[2]
    return
  }
  const debut = /^(\S+)(?: · ([\s\S]*))?$/.exec(texte)
  if (debut && !/^(Étape|tache)$/.test(debut[1]))
    ouverts.set(debut[1], [
      ...(ouverts.get(debut[1]) ?? []),
      { at: e.at, cible: e.data?.target ?? debut[2] ?? '' }
    ])
}

/** Le classement d'une période : une ligne par cause, la plus chère d'abord. */
export function classer(pertes) {
  const parCause = new Map()
  for (const { cause, ms, fil } of pertes) {
    const c = parCause.get(cause) ?? { cause, fois: 0, ms: 0, fils: new Set() }
    c.fois += 1
    c.ms += ms
    c.fils.add(fil)
    parCause.set(cause, c)
  }
  return [...parCause.values()]
    .map(({ fils, ms, ...reste }) => ({
      ...reste,
      fils: fils.size,
      minutes: Math.round(ms / 60_000)
    }))
    .sort((a, b) => b.minutes - a.minutes || b.fois - a.fois)
}

/** Les tours dont le journal a été écrit depuis `depuis` : `{ fil, tour, evenements }`, un par un. */
export function* lireLesTours(donnees, depuis) {
  const racine = join(donnees, 'turn-journals')
  if (!existsSync(racine)) return
  for (const fil of readdirSync(racine)) {
    for (const nom of readdirSync(join(racine, fil))) {
      const chemin = join(racine, fil, nom)
      if (!nom.endsWith('.jsonl') || statSync(chemin).mtimeMs < depuis) continue
      const evenements = readFileSync(chemin, 'utf8')
        .split('\n')
        // Neuf lignes sur dix : la progression d'une commande, inutile ici et longue à décoder.
        .filter((l) => l && !l.startsWith('{"kind":"action-progress"'))
        .flatMap((l) => {
          try {
            return [JSON.parse(l)]
          } catch {
            return []
          }
        })
      yield { fil, tour: nom.slice(0, -'.jsonl'.length), evenements }
    }
  }
}

/** Les pertes de tous les journaux écrits depuis `depuis`. */
export function lireLesPertes(donnees, depuis) {
  const pertes = []
  for (const { fil, evenements } of lireLesTours(donnees, depuis))
    for (const p of pertesDuTour(evenements)) if (p.a >= depuis) pertes.push({ ...p, fil })
  return pertes
}

function principal(argv) {
  const option = (nom, defaut) => (argv.includes(nom) ? argv[argv.indexOf(nom) + 1] : defaut)
  const jours = Number(option('--jours', 7))
  if (!(jours > 0)) throw new Error('--jours attend un nombre de jours, par exemple --jours 7')
  const donnees = resolve(
    option('--donnees', join(import.meta.dirname, '../.autowin-data/autowin-os'))
  )
  const periode = jours * 86_400_000
  const maintenant = Date.now()
  const toutes = lireLesPertes(donnees, maintenant - 2 * periode)
  const actuelles = classer(toutes.filter((p) => p.a >= maintenant - periode))
  const avant = new Map(
    classer(toutes.filter((p) => p.a < maintenant - periode)).map((c) => [c.cause, c])
  )
  const lignes = actuelles.map((c) => ({ ...c, foisAvant: avant.get(c.cause)?.fois ?? 0 }))
  if (argv.includes('--json'))
    return console.log(JSON.stringify({ jours, causes: lignes }, null, 2))
  console.log(
    `Temps perdu par les agents, ${jours} jours (entre parenthèses : les ${jours} jours d’avant)\n`
  )
  console.log('minutes   fois  (avant)  fils  cause')
  for (const l of lignes)
    console.log(
      `${String(l.minutes).padStart(7)}  ${String(l.fois).padStart(5)}  ${`(${l.foisAvant})`.padStart(7)}  ${String(l.fils).padStart(4)}  ${l.cause}`
    )
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  principal(process.argv.slice(2))
