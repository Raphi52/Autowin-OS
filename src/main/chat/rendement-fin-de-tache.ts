import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isRecord } from '../../shared/is-record'
import { ENTETE_REPRISE_AUTOMATIQUE, estUneRepriseAutomatique } from './relance-taches-de-fond'

/**
 * RENDEMENT EN FIN DE TÂCHE : le pendant de grow. grow fait pousser un membre AVANT le travail ; ici, APRÈS,
 * on mesure ce que la tâche a coûté et on ne garde que les membres qui rapportent.
 *
 * Trois étages, du gratuit au payant :
 *  1. chaque tour fini laisse un relevé (coût, durée, causes reconnues), sans appel au modèle ;
 *  2. un levier posé est jugé sur les tours qui le suivent, à modèle et réflexion égaux, sans appel non plus ;
 *  3. un passage du modèle (`skills/rendement`) ne part que si une cause se RÉPÈTE ou qu'un levier a échoué.
 *
 * Les bornes viennent d'un précédent : l'ancien auto-kaizen réagissait à chaque incident et en a ouvert
 * 2 924 pour une seule cause (commit 5b687359). D'où un passage par jour au plus, jamais sur lui-même, et
 * une cause laissée tranquille tant que son levier est à l'essai.
 */

export type CauseDeCout =
  'fil-trop-long' | 'reprise-a-froid' | 'tour-sans-fin' | 'repris-par-kaizen' | 'tour-echoue'

export const LIBELLE_DES_CAUSES: Record<CauseDeCout, string> = {
  'fil-trop-long': 'le fil relu dépasse 300 000 jetons',
  'reprise-a-froid': 'un long fil repris après plus d’une heure : tout est réécrit en mémoire',
  'tour-sans-fin': 'un tour de plus de 30 minutes',
  'repris-par-kaizen': 'l’utilisateur a dû corriger le comportement (/kaizen, /heal)',
  'tour-echoue': 'un tour payé qui finit en échec'
}

export const CONTEXTE_LONG = 300_000
const CONTEXTE_CHER_A_REECRIRE = 200_000
/** La mémoire de relecture du fournisseur expire au bout d'une heure. */
const PAUSE_FROIDE_MIN = 60
export const TOUR_LONG_MIN = 30

const JOUR = 86_400_000
export const FENETRE_MS = 7 * JOUR
export const ENTRE_DEUX_PASSAGES_MS = JOUR
/** En dessous, une cause est un accident ; au-dessus, une habitude qui vaut le prix d'un passage. */
export const REPETITIONS_MIN = 5
export const ENJEU_MIN_USD = 20
/** Tours comparables exigés de chaque côté d'un levier : la dépense d'un tour varie trop pour moins. */
export const TOURS_POUR_JUGER = 30
/** Un écart plus petit se confond avec la différence entre deux tâches. */
const ECART_NET = 0.1

export interface ReleveDuTour {
  ts: number
  fil: string
  tour: string
  usd: number
  minutes: number
  modele: string
  reflexion: string
  contexte: number
  causes: CauseDeCout[]
}

export interface LigneDActivite {
  ts?: string
  kind?: string
  turnId?: string
  costUsd?: number
  durationMs?: number
  model?: string
  reasoningEffort?: string
  derniereEntree?: number
  /** Jetons réécrits en mémoire ; absent d'un appel récupéré après un redémarrage. */
  cacheCreationTokens?: number
}

export type VerdictDuLevier = 'a-l-essai' | 'gagne' | 'sans-effet' | 'pire'

export interface Levier {
  id: string
  depuis: number
  cause: CauseDeCout
  /** « pousse » : un membre ajouté ; « coupe » : un membre retiré. */
  geste: 'pousse' | 'coupe'
  membre: string
  /** Comment défaire : un levier sans retour arrière ne se pose pas. */
  annuler: string
  verdict?: Exclude<VerdictDuLevier, 'a-l-essai'>
  /** Ce qui a été fait d'un levier qui n'a pas gagné. */
  clos?: string
}

const nombre = (valeur: unknown): number =>
  typeof valeur === 'number' && Number.isFinite(valeur) ? valeur : 0

/**
 * Les relevés de tous les tours d'un fil. Une ligne `chat-usage` porte un ÉCART de coût mais un temps
 * ÉCOULÉ depuis le début du tour : les coûts s'additionnent, la durée est le maximum.
 */
export function relevesDuFil(
  fil: string,
  lignes: readonly LigneDActivite[],
  demandes: ReadonlyMap<string, string> = new Map(),
  echoues: ReadonlySet<string> = new Set()
): ReleveDuTour[] {
  const tours = new Map<string, ReleveDuTour>()
  const reecrits = new Map<string, number>()
  for (const ligne of lignes) {
    const ts = Date.parse(ligne.ts ?? '')
    if (!ligne.turnId || !Number.isFinite(ts)) continue
    const releve = tours.get(ligne.turnId) ?? {
      ts,
      fil,
      tour: ligne.turnId,
      usd: 0,
      minutes: 0,
      modele: '',
      reflexion: '',
      contexte: 0,
      causes: []
    }
    releve.usd += nombre(ligne.costUsd)
    if (ligne.kind === 'chat-usage') {
      releve.ts = Math.max(releve.ts, ts)
      releve.minutes = Math.max(releve.minutes, nombre(ligne.durationMs) / 60_000)
      releve.modele = ligne.model ?? releve.modele
      releve.reflexion = ligne.reasoningEffort ?? releve.reflexion
      releve.contexte = Math.max(releve.contexte, nombre(ligne.derniereEntree))
      reecrits.set(
        ligne.turnId,
        (reecrits.get(ligne.turnId) ?? 0) + nombre(ligne.cacheCreationTokens)
      )
    }
    tours.set(ligne.turnId, releve)
  }
  // Un tour sans coût n'est pas gratuit, il n'a pas été mesuré : il fausserait toutes les médianes.
  const mesures = [...tours.values()].filter((r) => r.usd > 0).sort((a, b) => a.ts - b.ts)
  return mesures.map((releve, rang) => {
    const avant = mesures[rang - 1]
    const pause = avant ? (releve.ts - avant.ts) / 60_000 - releve.minutes : 0
    const causes: CauseDeCout[] = []
    if (releve.contexte >= CONTEXTE_LONG) causes.push('fil-trop-long')
    // La pause ne suffit pas : une reprise automatique repart d'une session neuve et ne réécrit presque rien.
    const reecrit = reecrits.get(releve.tour) ?? 0
    if (
      avant &&
      pause > PAUSE_FROIDE_MIN &&
      avant.contexte >= CONTEXTE_CHER_A_REECRIRE &&
      reecrit >= CONTEXTE_CHER_A_REECRIRE
    )
      causes.push('reprise-a-froid')
    if (releve.minutes > TOUR_LONG_MIN) causes.push('tour-sans-fin')
    if (/^\s*\/(?:kaizen|heal)\b/iu.test(demandes.get(releve.tour) ?? ''))
      causes.push('repris-par-kaizen')
    if (echoues.has(releve.tour)) causes.push('tour-echoue')
    return { ...releve, causes }
  })
}

const mediane = (valeurs: number[]): number => {
  const tri = [...valeurs].sort((a, b) => a - b)
  const milieu = Math.floor(tri.length / 2)
  if (!tri.length) return 0
  return tri.length % 2 ? tri[milieu] : (tri[milieu - 1] + tri[milieu]) / 2
}

export interface EffetDuLevier {
  verdict: VerdictDuLevier
  reglage: string
  avant: MesureDeTours
  apres: MesureDeTours
}

interface MesureDeTours {
  tours: number
  usd: number
  minutes: number
  /** Part des tours où l'utilisateur a dû corriger : le garde-fou de qualité. */
  corriges: number
}

const mesurer = (tours: readonly ReleveDuTour[]): MesureDeTours => ({
  tours: tours.length,
  usd: mediane(tours.map((t) => t.usd)),
  minutes: mediane(tours.map((t) => t.minutes)),
  corriges: tours.length
    ? tours.filter((t) => t.causes.includes('repris-par-kaizen')).length / tours.length
    : 0
})

/**
 * L'effet d'un levier, au seul réglage (modèle + réflexion) le plus joué depuis sa pose : un changement de
 * modèle fait varier le coût bien plus qu'un levier, et passerait pour son effet.
 */
export function effetDuLevier(levier: Levier, releves: readonly ReleveDuTour[]): EffetDuLevier {
  const reglage = (r: ReleveDuTour): string => `${r.modele} ${r.reflexion}`.trim()
  const suivants = releves.filter((r) => r.ts > levier.depuis)
  const parReglage = new Map<string, number>()
  for (const r of suivants) parReglage.set(reglage(r), (parReglage.get(reglage(r)) ?? 0) + 1)
  const dominant = [...parReglage].sort((a, b) => b[1] - a[1])[0]?.[0] ?? ''
  const memes = releves.filter((r) => reglage(r) === dominant)
  const avant = mesurer(
    memes.filter((r) => r.ts <= levier.depuis && r.ts > levier.depuis - 30 * JOUR)
  )
  const apres = mesurer(memes.filter((r) => r.ts > levier.depuis))
  const rendre = (verdict: VerdictDuLevier): EffetDuLevier => ({
    verdict,
    reglage: dominant,
    avant,
    apres
  })
  if (avant.tours < TOURS_POUR_JUGER || apres.tours < TOURS_POUR_JUGER) return rendre('a-l-essai')
  const ecart = (a: number, b: number): number => (a > 0 ? (b - a) / a : 0)
  const usd = ecart(avant.usd, apres.usd)
  const minutes = ecart(avant.minutes, apres.minutes)
  // La qualité passe d'abord : moins cher mais plus souvent corrigé n'est pas un gain.
  if (apres.corriges > avant.corriges + 0.05) return rendre('pire')
  if (usd > ECART_NET || minutes > ECART_NET)
    return rendre(usd < -ECART_NET || minutes < -ECART_NET ? 'sans-effet' : 'pire')
  return rendre(usd < -ECART_NET || minutes < -ECART_NET ? 'gagne' : 'sans-effet')
}

export interface PassageDeRendement {
  ts: number
  motif: CauseDeCout | `levier:${string}`
  fil?: string
  /** Leviers notés avant le départ : ceux d'après sont l'œuvre du passage. */
  leviersAvant?: number
  /** Ce que le passage a fait, écrit à la fin de son tour. */
  issue?: string
  /** L'utilisateur l'a vue dans la ligne « Rendement » d'une de ses tâches. */
  dite?: true
}

/** Annonce, dans la ligne « Rendement », le résultat du dernier passage. */
export const EN_COULISSES = 'en coulisses : '
const EN_COULISSES_AFFICHE = new RegExp(`Rendement — .* · ${EN_COULISSES}`, 'u')

/** Une ligne de fin de tâche reste une « petite ligne ». */
export function couperAuMot(texte: string, max = 160): string {
  const ligne = texte.replace(/\s+/gu, ' ').trim()
  return ligne.length <= max ? ligne : `${ligne.slice(0, max).replace(/\s+\S*$/u, '')}…`
}

/** Lue dans les leviers notés et non dans le compte rendu du modèle : elle dit ce qui a été posé. */
function issueDuPassage(
  passage: PassageDeRendement,
  leviers: readonly Levier[],
  fini: { ok: boolean; travailRetenu: boolean }
): string {
  const juge = leviers.find((l) => `levier:${l.id}` === passage.motif)
  const poses = leviers.slice(passage.leviersAvant ?? leviers.length)
  const sujet = juge?.membre ?? LIBELLE_DES_CAUSES[passage.motif as CauseDeCout] ?? passage.motif
  const issue = !fini.ok
    ? `analyse interrompue : ${sujet}`
    : juge?.clos
      ? `${juge.clos} (${juge.membre})`
      : poses.length
        ? `levier ${fini.travailRetenu ? 'prêt' : 'posé'} : ${poses.map((l) => l.membre).join(', ')}`
        : `${juge ? 'levier laissé en place' : 'aucun levier posé'} : ${sujet}`
  return `${couperAuMot(issue)}${fini.travailRetenu ? ` · code à valider dans ${passage.fil}` : ''}`
}

export type DecisionDePassage =
  | { type: 'couper'; levier: Levier; effet: EffetDuLevier }
  | { type: 'pousser'; cause: CauseDeCout; tours: ReleveDuTour[]; usd: number }

/** Faut-il payer un passage maintenant ? Un membre qui n'a rien rapporté passe avant une cause neuve. */
export function decisionDePassage(
  releves: readonly ReleveDuTour[],
  leviers: readonly Levier[],
  passages: readonly PassageDeRendement[],
  maintenant: number
): DecisionDePassage | undefined {
  if (passages.some((p) => maintenant - p.ts < ENTRE_DEUX_PASSAGES_MS)) return undefined
  const dejaVu = (motif: PassageDeRendement['motif']): boolean =>
    passages.some((p) => p.motif === motif && maintenant - p.ts < FENETRE_MS)
  const ouverts = leviers.filter((l) => !l.clos)
  for (const levier of ouverts) {
    const effet = effetDuLevier(levier, releves)
    if (
      (effet.verdict === 'pire' || effet.verdict === 'sans-effet') &&
      !dejaVu(`levier:${levier.id}`)
    )
      return { type: 'couper', levier, effet }
  }
  const recents = releves.filter((r) => maintenant - r.ts < FENETRE_MS)
  const candidates = (Object.keys(LIBELLE_DES_CAUSES) as CauseDeCout[])
    .filter(
      (cause) =>
        !dejaVu(cause) &&
        !ouverts.some((l) => l.cause === cause && effetDuLevier(l, releves).verdict === 'a-l-essai')
    )
    .map((cause) => {
      // Les tours d'avant un levier gagnant sont déjà réglés par lui : les recompter paierait un passage pour rien.
      const regleDepuis = Math.max(
        0,
        ...leviers.filter((l) => l.cause === cause && l.verdict === 'gagne').map((l) => l.depuis)
      )
      const tours = recents.filter((r) => r.causes.includes(cause) && r.ts > regleDepuis)
      return { cause, tours, usd: tours.reduce((somme, t) => somme + t.usd, 0) }
    })
    .filter(({ tours, usd }) => tours.length >= REPETITIONS_MIN && usd >= ENJEU_MIN_USD)
    .sort((a, b) => b.usd - a.usd)
  return candidates[0] ? { type: 'pousser', ...candidates[0] } : undefined
}

const dollars = (n: number): string => `${n.toFixed(2).replace('.', ',')} $`

/** Écrit par l'app : l'en-tête le dit, et empêche ce message de valoir accord de l'utilisateur. */
export function promptDePassage(decision: DecisionDePassage): string {
  const faits =
    decision.type === 'couper'
      ? [
          `Levier à juger : ${decision.levier.id} (${decision.levier.geste} « ${decision.levier.membre} »), verdict « ${decision.effet.verdict} » au réglage ${decision.effet.reglage}.`,
          `Par tour, avant → après : ${dollars(decision.effet.avant.usd)} → ${dollars(decision.effet.apres.usd)} ; ${decision.effet.avant.minutes.toFixed(1)} → ${decision.effet.apres.minutes.toFixed(1)} min.`,
          `Retour arrière noté à la pose : ${decision.levier.annuler}`
        ]
      : [
          `Cause qui se répète : ${decision.cause} (${LIBELLE_DES_CAUSES[decision.cause]}).`,
          `${decision.tours.length} tours en 7 jours, qui ont coûté ${dollars(decision.usd)} en tout (la dépense de ces tours, pas le gain possible).`,
          `Les plus chers : ${[...decision.tours]
            .sort((a, b) => b.usd - a.usd)
            .slice(0, 5)
            .map((t) => `${t.fil} tour ${t.tour} (${dollars(t.usd)}, ${t.minutes.toFixed(0)} min)`)
            .join(' ; ')}.`
        ]
  return [
    `${ENTETE_REPRISE_AUTOMATIQUE} Passage de rendement lancé par Autowin en fin de tâche.`,
    `Charge la procédure \`rendement\` (skill_charger) et applique sa section « ${decision.type === 'couper' ? 'Couper' : 'Pousser'} » à ce seul sujet.`,
    ...faits,
    'Ce fil est hors de la liste de l’utilisateur : il n’en verra qu’une ligne, tirée du levier noté. Finis par trois phrases au plus, sans question.',
    'Un seul levier, réversible, noté avec `npm run rendement -- noter`. Aucun commit ni envoi : personne ne l’a demandé.'
  ].join('\n')
}

const DOSSIER = 'rendement'
export const fichiersDeRendement = (
  donnees: string
): { releves: string; leviers: string; passages: string } => ({
  releves: join(donnees, DOSSIER, 'releves.jsonl'),
  leviers: join(donnees, DOSSIER, 'leviers.json'),
  passages: join(donnees, DOSSIER, 'passages.json')
})

const lireTexte = async (fichier: string): Promise<string> => {
  try {
    return await readFile(fichier, 'utf8')
  } catch (error) {
    // Absent = rien encore noté. Illisible = on s'arrête : le lire vide relancerait un passage de trop.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw error
  }
}

export async function lireReleves(donnees: string): Promise<ReleveDuTour[]> {
  const parTour = new Map<string, ReleveDuTour>()
  for (const ligne of (await lireTexte(fichiersDeRendement(donnees).releves)).split('\n')) {
    if (!ligne.trim()) continue
    try {
      const lu: unknown = JSON.parse(ligne)
      // Le dernier relevé d'un tour remplace les précédents : l'amorçage peut être rejoué sans doubler.
      if (isRecord(lu) && typeof lu.tour === 'string' && Array.isArray(lu.causes))
        parTour.set(lu.tour, lu as unknown as ReleveDuTour)
    } catch {
      // Une ligne coupée par un arrêt de l'app ne prive pas des autres.
    }
  }
  return [...parTour.values()].sort((a, b) => a.ts - b.ts)
}

async function lireListe<T>(fichier: string): Promise<T[]> {
  const texte = await lireTexte(fichier)
  const lu: unknown = texte.trim() ? JSON.parse(texte) : []
  if (!Array.isArray(lu)) throw new Error(`liste attendue dans ${fichier}`)
  return lu as T[]
}

export const lireLeviers = (donnees: string): Promise<Levier[]> =>
  lireListe<Levier>(fichiersDeRendement(donnees).leviers)
export const lirePassages = (donnees: string): Promise<PassageDeRendement[]> =>
  lireListe<PassageDeRendement>(fichiersDeRendement(donnees).passages)

/** Ce que la prochaine réponse doit dire du dernier passage ; rien dans le fil d'un passage, que personne ne lit. */
export async function annonceDuPassage(
  donnees: string,
  fil: string | undefined
): Promise<string | undefined> {
  const passages = await lirePassages(donnees)
  if (passages.some((p) => p.fil === fil)) return undefined
  return passages.findLast((p) => p.issue && !p.dite)?.issue
}

export async function ajouterReleves(donnees: string, releves: ReleveDuTour[]): Promise<void> {
  if (!releves.length) return
  const { releves: fichier } = fichiersDeRendement(donnees)
  await mkdir(dirname(fichier), { recursive: true })
  await appendFile(fichier, releves.map((r) => `${JSON.stringify(r)}\n`).join(''), 'utf8')
}

async function ecrireListe(fichier: string, liste: unknown[]): Promise<void> {
  await mkdir(dirname(fichier), { recursive: true })
  await writeFile(fichier, `${JSON.stringify(liste, null, 2)}\n`, 'utf8')
}

export const ecrireLeviers = (donnees: string, leviers: Levier[]): Promise<void> =>
  ecrireListe(fichiersDeRendement(donnees).leviers, leviers)

export interface TacheFinie {
  conversationId: string
  turnId: string
  ok: boolean
  annule: boolean
  /** Un lot de plan porte un chantier entier : sa durée est voulue, pas une cause de gaspillage. */
  lotDePlan?: boolean
  demande: string | undefined
  /** La réponse affichée : dit si l'annonce d'un passage a été montrée. */
  reponse?: string
  /** Ce tour laisse-t-il du code que l'app n'enverra pas sans accord ? */
  travailRetenu?: () => Promise<boolean>
}

export interface DependancesDuRendement {
  donnees: string
  /** L'interrupteur : la skill `rendement`, dans Réglages › Skills. */
  actif: () => boolean
  activite: (fil: string) => Promise<readonly LigneDActivite[]>
  /** Ouvre un fil en coulisses, rangé dans le dépôt d'Autowin, et rend son identifiant. */
  ouvrirUnFil: (titre: string) => string | undefined
  envoyerTour: ((fil: string, prompt: string) => Promise<unknown>) | undefined
  maintenant?: () => number
}

/** Deux tours qui finissent ensemble liraient tous deux « aucun passage aujourd'hui ». */
let file: Promise<unknown> = Promise.resolve()

/** Mesure la tâche finie, puis lance au plus un passage. Rend le fil du passage s'il est parti. */
export function rendementEnFinDeTache(
  deps: DependancesDuRendement,
  tache: TacheFinie
): Promise<string | undefined> {
  const passe = file.then(() => mesurerPuisDecider(deps, tache))
  file = passe.catch(() => undefined)
  return passe
}

async function mesurerPuisDecider(
  deps: DependancesDuRendement,
  tache: TacheFinie
): Promise<string | undefined> {
  if (!deps.actif() || tache.annule) return undefined
  const { donnees } = deps
  let passages = await lirePassages(donnees)
  const sien = passages.find((p) => p.fil === tache.conversationId)
  if (sien) {
    // Son propre travail ne se mesure pas : il deviendrait la cause du passage suivant.
    if (sien.dite) return undefined
    const fini = { ok: tache.ok, travailRetenu: (await tache.travailRetenu?.()) ?? false }
    const issue = issueDuPassage(sien, await lireLeviers(donnees), fini)
    await ecrireListe(
      fichiersDeRendement(donnees).passages,
      passages.map((p) => (p === sien ? { ...p, issue } : p))
    )
    return undefined
  }
  if (EN_COULISSES_AFFICHE.test(tache.reponse ?? '')) {
    passages = passages.map((p) => (p.issue ? { ...p, dite: true as const } : p))
    await ecrireListe(fichiersDeRendement(donnees).passages, passages)
  }
  const releve = relevesDuFil(
    tache.conversationId,
    await deps.activite(tache.conversationId),
    new Map([[tache.turnId, tache.demande ?? '']]),
    new Set(tache.ok ? [] : [tache.turnId])
  ).find((r) => r.tour === tache.turnId)
  if (!releve) return undefined
  if (tache.lotDePlan) releve.causes = releve.causes.filter((cause) => cause !== 'tour-sans-fin')
  await ajouterReleves(donnees, [releve])

  const maintenant = (deps.maintenant ?? Date.now)()
  const [releves, leviers] = [await lireReleves(donnees), await lireLeviers(donnees)]
  const juges = leviers.map((levier) => {
    if (levier.clos) return levier
    const { verdict } = effetDuLevier(levier, releves)
    // Un levier qui gagne est gardé et sort du suivi : ses dollars ne se rejugent pas indéfiniment.
    return verdict === 'gagne' ? { ...levier, verdict, clos: 'gardé : gain mesuré' } : levier
  })
  if (juges.some((levier, rang) => levier !== leviers[rang])) await ecrireLeviers(donnees, juges)

  // Une reprise écrite par l'app est mesurée comme les autres, mais ne lance pas un second travail.
  if (!deps.envoyerTour || estUneRepriseAutomatique(tache.demande)) return undefined
  const decision = decisionDePassage(releves, juges, passages, maintenant)
  if (!decision) return undefined
  const sujet = decision.type === 'couper' ? decision.levier.membre : decision.cause
  const fil = deps.ouvrirUnFil(`Rendement — ${sujet}`)
  if (!fil) return undefined
  // Noté AVANT l'envoi : un arrêt de l'app entre les deux perd un passage, l'inverse en paierait deux.
  await ecrireListe(fichiersDeRendement(donnees).passages, [
    ...passages,
    {
      ts: maintenant,
      motif: decision.type === 'couper' ? `levier:${decision.levier.id}` : decision.cause,
      fil,
      leviersAvant: juges.length
    } satisfies PassageDeRendement
  ])
  // Pas attendu : la file resterait prise tout le passage, et son propre tour s'y mesure à la fin.
  void deps
    .envoyerTour(fil, promptDePassage(decision))
    .catch((error) => console.warn('[rendement] passage non lancé :', error))
  return fil
}
