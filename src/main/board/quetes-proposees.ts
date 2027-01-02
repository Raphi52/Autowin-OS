/**
 * LE CHEMIN DES PROJETS — l'étude d'un projet par un modèle, le tri de ce qu'il rend, la mémoire de ses
 * quêtes, leur mise à jour d'après les messages de l'utilisateur, et leur enchaînement quand il l'a demandé.
 *
 * L'étude ne peut rien modifier : elle part sur `watchdog-read-only`, qui ne charge que la lecture et le
 * web. Seuls Claude et Gemini (`agy`) font respecter ce profil : sur un autre modèle, elle n'a pas lieu.
 *
 * Elle se paie. Elle part donc d'elle-même seulement quand le panneau est ouvert, pour un projet qui a
 * bougé, une à la fois, avec un plafond par jour. Au-delà, c'est l'utilisateur qui la demande : par le bouton, ou
 * en allumant l'enchaînement d'un projet, qui réétudie une fois son chemin parcouru.
 *
 * La mise à jour par les messages est un petit appel sans outil, au plus deux par demande : au départ si des
 * quêtes attendent, puis à la réponse. Elle suit les fils sans que personne n'ouvre le panneau.
 *
 * Un projet dont l'app sait lire la fiche suit le parcours entier : éclaircir, allure, étude, construction,
 * recette, remise. Chaque étape se garde avant d'être envoyée, et se déduit de la fiche et de la mémoire : un
 * redémarrage la reprend là où elle en était.
 */
import { createHash } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'
import type { CarteDesBesoins, ProjetDeLaCarte } from '../../shared/carte-des-besoins'
import {
  ajouterUneDecision,
  ajouterUnePromesse,
  changerUnePromesse,
  FICHIER_DU_PROJET
} from '../../shared/fiche-projet'
import { canonicalProjectPath } from '../../shared/project-path'
import { cleDuTexte } from '../../shared/quetes'
import {
  EFFORTS,
  MOMENTS,
  seLanceSeule,
  type EffortDeQuete,
  type EtatDuSuivi,
  type MomentDuProjet,
  type ProjetAQuetes,
  type QueteProposee
} from '../../shared/quetes-proposees'
import { texteDesParties } from '../../shared/recommandation'
import { redigerTexte } from '../../shared/trace-redact'
import {
  consigneDeLEtude,
  consigneDuRecalage,
  SYSTEME_DE_L_ETUDE,
  SYSTEME_DU_RECALAGE
} from '../consignes/etude-de-projet'
import type { CostSink } from '../dashboards/cost'
import { noterAppelCourt, signalerPanneAppelCourt } from '../orchestration/petites-taches-trace'
import type { RoleBinding } from '../profil/roles'
import type { ProviderRegistry } from '../providers/registry'
import { skillInstruction } from '../skills/skill-pipeline'
import { ecrireEntier } from './board-dossier'
import type { MessageStockePourLaCarte } from './carte-des-besoins'
import {
  lireLeProjet,
  methodeDesQuetes,
  QUETE_ALLURE,
  QUETE_ECLAIRCIR,
  queteDeLaPromesse,
  queteDeRecette,
  type LectureDuProjet
} from './parcours-d-une-idee'
import { MESSAGE_DE_MACHINE } from './quetes'
import { decider, recalables, type MessageRecu, type RecalageLu } from './recalage-des-quetes'
import {
  etatDuProjet,
  lireLaRecette,
  messageDeLaRecette,
  noterLEssaiDeLUtilisateur,
  recevoirLaRecette,
  recetteDue,
  remiseFinale,
  SUIVI_VIERGE,
  type EtatDuProjet,
  type RecetteRecue,
  type SuiviDeLaRecette
} from './recette-du-projet'
import {
  avancementDuFil,
  messageDeLaQuete,
  messageDeReprise,
  vientDuChemin,
  type FilDeQuete
} from './suite-des-quetes'

const JOUR_MS = 24 * 60 * 60 * 1000
export const FICHIER_DES_PROPOSITIONS = 'quetes-proposees.json'
/** Un projet resté plus longtemps sans demande n'est plus proposé. */
const PROJET_VIVANT_MS = 30 * JOUR_MS
/** Une étude ne se refait pas seule avant : le projet n'a pas assez changé pour en valoir une autre. */
const REPOS_MS = 7 * JOUR_MS
const REPOS_APRES_ECHEC_MS = JOUR_MS
const ETUDES_SEULES_PAR_JOUR = 1
/** En dessous, il ne reste plus assez de choix : une étude neuve devient utile. */
const OUVERTES_SUFFISANTES = 2
const DELAI_MS = 10 * 60_000
const FICHIER_MAX = 4_000_000
const QUETES_PAR_ETUDE = 6
/** Une étude qui doit couvrir toutes les promesses d'une fiche trace le chemin entier. */
const QUETES_POUR_LES_PROMESSES = 10
/** L'enchaînement ne réétudie pas plus souvent, même si ses quêtes sont allées vite. */
const REPOS_DU_CHEMIN_MS = 4 * 60 * 60 * 1000
/** Au-delà, insister répète la même impasse : la quête attend l'utilisateur. */
const REPRISES_MAX = 3
const BATTEMENT_MS = 60_000
/** Un message se voit dans le chemin peu après son envoi ; regarder les fils ne lit que la mémoire. */
const GUET_MS = 10_000
const DELAI_DU_RECALAGE_MS = 90_000
/** La carte range un tour peu après sa fin ; au-delà, la demande est jugée sans ce constat. */
const ATTENTE_DU_RANGEMENT_MS = 2 * 60_000
const MESSAGE_MAX = 6_000
const REPONSE_MAX = 3_000
/** « go », « continue » : rien à y lire, sauf dans un fil qui mène déjà une quête. */
const MESSAGE_MIN = 15
/** Par projet, les derniers fils dont le message lu est retenu d'un démarrage à l'autre. */
const FILS_LUS_GARDES = 30

interface QueteGardee extends Omit<QueteProposee, 'suivi'> {
  proposeeLe: number
  /** `perimee` : une étude suivante l'a trouvée faite ou sans objet. Absent = encore à prendre. */
  choix?: 'prise' | 'ecartee' | 'finie' | 'perimee'
  fil?: string
  /** L'utilisateur s'en est chargé dans un fil à lui : l'app ne le relance jamais. */
  adoptee?: boolean
  etat?: EtatDuSuivi
  /** Gardée, mais pas encore partie : l'app s'est peut-être fermée entre les deux. */
  aEnvoyer?: boolean
  reprises?: number
  finieLe?: number
}
interface MemoireDuProjet {
  ideal?: string
  enchaine?: boolean
  abouti?: boolean
  /** La dernière étude lancée, réussie ou non ; 0 = aucune. */
  essaiLe: number
  etudieLe?: number
  echec?: boolean
  /** L'étude est partie sans clic : elle compte dans le plafond du jour. */
  seule?: boolean
  quetes: QueteGardee[]
  /** Né d'une idée écrite dans ce fil : la remise finale s'y écrit. */
  ne?: { fil: string; libelle: string; le: number }
  /** Ce que les recettes ont montré : lui seul dit « fini ». */
  recette?: SuiviDeLaRecette
  /** L'état déjà annoncé à l'utilisateur. */
  remise?: EtatDuProjet['etat']
  /** Par fil, l'heure du dernier message lu jusqu'à sa réponse. */
  lus?: Record<string, number>
}
type Memoire = Record<string, MemoireDuProjet>

/** Ce que le chemin lit d'un projet de la carte. */
type Projet = Pick<ProjetDeLaCarte, 'cle' | 'libelle' | 'demandes' | 'derniereActivite'>

const VIERGE: MemoireDuProjet = { essaiLe: 0, quetes: [] }
const idDe = (titre: string): string =>
  createHash('sha256').update(cleDuTexte(titre)).digest('hex').slice(0, 12)
const memeDossier = (a: string, b: string): boolean =>
  resolve(a).toLowerCase() === resolve(b).toLowerCase()

const objet = (valeur: unknown): Record<string, unknown> =>
  valeur && typeof valeur === 'object' && !Array.isArray(valeur)
    ? (valeur as Record<string, unknown>)
    : {}
const ligne = (valeur: unknown, max: number): string =>
  typeof valeur === 'string' ? redigerTexte(valeur.replace(/\s+/gu, ' ').trim()).slice(0, max) : ''
/** Une étape coupée en plein mot devient une consigne fausse pour l'agent qui la suit. */
const phrase = (valeur: unknown, max: number): string => {
  const entiere = ligne(valeur, max + 1)
  return entiere.length <= max ? entiere : `${entiere.slice(0, max).replace(/\s+\S*$/u, '')}…`
}

/** La réponse de l'étude : le dernier bloc JSON lisible. `null` = rien d'exploitable, jamais réparé. */
export function lireLEtude(
  texte: string
): { ideal: string; quetes: unknown[]; perimees: string[]; precisees: unknown[] } | null {
  const blocs = [...texte.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/gu)].map((m) => m[1]).reverse()
  const nu = texte.slice(texte.indexOf('{'), texte.lastIndexOf('}') + 1)
  for (const bloc of [...blocs, nu]) {
    try {
      const lu = objet(JSON.parse(bloc))
      if (Array.isArray(lu.quetes))
        return {
          ideal: ligne(lu.ideal, 300),
          quetes: lu.quetes,
          perimees: (Array.isArray(lu.perimees) ? lu.perimees : [])
            .map((titre) => cleDuTexte(ligne(titre, 90)))
            .filter(Boolean),
          precisees: Array.isArray(lu.precisees) ? lu.precisees : []
        }
    } catch {
      // Bloc illisible : le précédent, puis le texte nu.
    }
  }
  return null
}

const momentDe = (valeur: unknown): MomentDuProjet =>
  MOMENTS.includes(valeur as MomentDuProjet) ? (valeur as MomentDuProjet) : 'depassement'
const effortDe = (valeur: unknown): EffortDeQuete =>
  EFFORTS.includes(valeur as EffortDeQuete) ? (valeur as EffortDeQuete) : 'moyen'
/** Une étape rendue nue reste lisible : elle n'a seulement pas de détail. */
const etapesDe = (valeur: unknown): Pick<QueteProposee, 'etapes' | 'details'> => {
  const lues = (Array.isArray(valeur) ? valeur : [])
    .map((etape) => {
      const { quoi, pourquoi, comment } = objet(etape)
      return {
        quoi: phrase(typeof etape === 'string' ? etape : quoi, 400),
        pourquoi: phrase(pourquoi, 300),
        comment: phrase(comment, 400)
      }
    })
    .filter((etape) => etape.quoi)
    .slice(0, 4)
  return {
    etapes: lues.map((etape) => etape.quoi),
    // Posé même vide : des étapes changées ne gardent pas le détail des anciennes.
    details: lues.some((etape) => etape.pourquoi || etape.comment)
      ? lues.map(({ pourquoi, comment }) => ({ pourquoi, comment }))
      : undefined
  }
}

/**
 * Le détail rendu pour une quête déjà au chemin. Ses étapes restent celles que l'utilisateur a lues : chacune
 * ne reçoit que le détail qui la nomme.
 */
const detailsPour = (
  quete: Pick<QueteProposee, 'titre' | 'etapes'>,
  precisees: readonly unknown[]
): QueteProposee['details'] => {
  const lue = precisees
    .map(objet)
    .find((p) => cleDuTexte(ligne(p.titre, 90)) === cleDuTexte(quete.titre))
  const { etapes, details } = etapesDe(lue?.etapes)
  const parEtape = new Map(details?.map((detail, i) => [cleDuTexte(etapes[i]), detail]))
  const trouves = quete.etapes.map((etape) => parEtape.get(cleDuTexte(etape)))
  return trouves.some(Boolean)
    ? trouves.map((detail) => detail ?? { pourquoi: '', comment: '' })
    : undefined
}

/** La réponse du recalage ; `null` = rien d'exploitable, et le chemin ne bouge pas. */
export function lireLeRecalage(texte: string): RecalageLu | null {
  let lu: Record<string, unknown>
  try {
    lu = objet(JSON.parse(texte.slice(texte.indexOf('{'), texte.lastIndexOf('}') + 1)))
  } catch {
    return null
  }
  if (!Array.isArray(lu.quetes) && !Array.isArray(lu.neuves)) return null
  const liste = (valeur: unknown): Record<string, unknown>[] =>
    (Array.isArray(valeur) ? valeur : []).map(objet)
  const contenu = (
    q: Record<string, unknown>
  ): Pick<QueteProposee, 'titre' | 'pourquoi' | 'etapes' | 'details'> => ({
    titre: ligne(q.titre, 90),
    pourquoi: phrase(q.pourquoi, 600),
    ...etapesDe(q.etapes)
  })
  return {
    quetes: liste(lu.quetes).map((q) => {
      const { titre, pourquoi, etapes, details } = contenu(q)
      return {
        id: ligne(q.id, 40),
        effet: ligne(q.effet, 20),
        extrait: ligne(q.extrait, 300),
        contenu: {
          ...(titre ? { titre } : {}),
          ...(pourquoi ? { pourquoi } : {}),
          ...(etapes.length ? { etapes, details } : {})
        }
      }
    }),
    neuves: liste(lu.neuves)
      .map((q) => ({
        ...contenu(q),
        moment: momentDe(q.moment),
        effort: effortDe(q.effort),
        extrait: ligne(q.extrait, 300),
        ...(ligne(q.promesse, 300) ? { promesse: ligne(q.promesse, 300) } : {})
      }))
      .filter((q) => q.titre && q.pourquoi && q.etapes.length),
    promesses: liste(lu.promesses).map((p) => ({
      id: ligne(p.id, 10).toUpperCase(),
      ...(ligne(p.texte, 300) ? { texte: ligne(p.texte, 300) } : {}),
      extrait: ligne(p.extrait, 300)
    })),
    essais: liste(lu.essais)
      .filter((e) => typeof e.marche === 'boolean')
      .map((e) => ({
        id: ligne(e.id, 10).toUpperCase(),
        marche: e.marche === true,
        vu: ligne(e.vu, 300),
        extrait: ligne(e.extrait, 300)
      }))
  }
}

/** L'extrait cité est-il vraiment dans ce fichier du projet ? Hors du dossier, c'est non. */
export async function preuveTient(
  dossier: string,
  preuve: { fichier: string; citation: string }
): Promise<boolean> {
  const serre = (texte: string): string => texte.replace(/\s+/gu, ' ').trim()
  const citation = serre(preuve.citation)
  if (!preuve.fichier || citation.length < 4) return false
  try {
    const racine = await realpath(dossier)
    const chemin = await realpath(resolve(racine, preuve.fichier))
    const depuis = relative(racine, chemin)
    if (!depuis || depuis.startsWith('..') || isAbsolute(depuis)) return false
    if ((await stat(chemin)).size > FICHIER_MAX) return false
    return serre(await readFile(chemin, 'utf8')).includes(citation)
  } catch {
    return false
  }
}

/** Garde ce qui est complet, neuf et prouvé ; dit pourquoi le reste est jeté. */
export async function trierLesQuetes(entree: {
  dossier: string
  brutes: readonly unknown[]
  dejaVues: readonly string[]
  /** Les quêtes déjà au chemin : une neuve peut s'appuyer sur elles. */
  connues?: readonly Pick<QueteProposee, 'id' | 'titre'>[]
  /** Les promesses à couvrir. Présent, le projet est éclairci : on n'y revient pas. */
  promesses?: readonly string[]
}): Promise<{ gardees: QueteProposee[]; jetees: { titre: string; raison: string }[] }> {
  const vues = new Set(entree.dejaVues.map(cleDuTexte))
  const gardees: QueteProposee[] = []
  // Rempli au fil du tri : une quête ne s'appuie que sur une précédente, donc jamais en rond.
  const ids = new Map((entree.connues ?? []).map((q) => [cleDuTexte(q.titre), q.id]))
  const jetees: { titre: string; raison: string }[] = []
  const maximum = entree.promesses ? QUETES_POUR_LES_PROMESSES : QUETES_PAR_ETUDE
  for (const brute of entree.brutes) {
    const lue = objet(brute)
    const titre = ligne(lue.titre, 90)
    const pourquoi = phrase(lue.pourquoi, 600)
    const { etapes, details } = etapesDe(lue.etapes)
    const preuve = objet(lue.preuve)
    // Non rédigé ici : la citation doit se retrouver mot pour mot. Elle l'est juste après.
    const brut = {
      fichier: typeof preuve.fichier === 'string' ? preuve.fichier.trim() : '',
      citation: typeof preuve.citation === 'string' ? preuve.citation.trim() : ''
    }
    const jeter = (raison: string): void => void jetees.push({ titre: titre || '?', raison })
    if (!titre || !pourquoi || !etapes.length) jeter('incomplète')
    else if (vues.has(cleDuTexte(titre))) jeter('déjà vue')
    else if (!(await preuveTient(entree.dossier, brut))) jeter('preuve introuvable')
    else if (entree.promesses && lue.moment === 'eclaircir') jeter('déjà éclairci')
    else if (gardees.length >= maximum) jeter('en trop')
    else {
      vues.add(cleDuTexte(titre))
      const apres = (Array.isArray(lue.apres) ? lue.apres : [])
        .map((autre) => ids.get(cleDuTexte(ligne(autre, 90))))
        .filter((id) => id !== undefined)
      const promesses = (Array.isArray(lue.promesses) ? lue.promesses : [])
        .map((id) => ligne(id, 10).toUpperCase())
        .filter((id) => entree.promesses?.includes(id))
      ids.set(cleDuTexte(titre), idDe(titre))
      gardees.push({
        id: idDe(titre),
        titre,
        // Un moment illisible la range après ce qui est dû, sans jamais la lancer seule.
        moment: momentDe(lue.moment),
        pourquoi,
        etapes,
        ...(details ? { details } : {}),
        effort: effortDe(lue.effort),
        ...(apres.length ? { apres } : {}),
        ...(promesses.length ? { promesses } : {}),
        ...(lue.audacieuse === true ? { audacieuse: true as const } : {}),
        preuve: { fichier: ligne(brut.fichier, 300), citation: ligne(brut.citation, 300) }
      })
    }
  }
  return { gardees, jetees }
}

const LECTURE_SEULE_TENUE: readonly string[] = ['claude', 'agy']

/** Le modèle de l'étude : celui du scout, sinon le premier rôle que la lecture seule retient vraiment. */
export function modeleDeLEtude(
  roles: Readonly<Partial<Record<string, RoleBinding>>>
): RoleBinding | undefined {
  return [roles.scout, roles.subagent, roles.orchestrator].find(
    (role) => role && LECTURE_SEULE_TENUE.includes(role.provider)
  )
}

/** Un appel au modèle, compté dans `cost.jsonl`. */
export function creerAppelDeLEtude(deps: {
  registry: Pick<ProviderRegistry, 'send'>
  cost: CostSink
  roles: () => Readonly<Partial<Record<string, RoleBinding>>>
}): (dossier: string, consigne: string) => Promise<string> {
  return async (dossier, consigne) => {
    const binding = modeleDeLEtude(deps.roles())
    if (!binding) throw new Error('aucun modèle réglé ne sait étudier un projet en lecture seule')
    const res = await deps.registry.send(binding.provider, [{ role: 'user', content: consigne }], {
      model: binding.model,
      reasoningEffort: binding.reasoningEffort,
      system: SYSTEME_DE_L_ETUDE,
      systemBlocks: [{ name: 'etudeDeProjet', chars: SYSTEME_DE_L_ETUDE.length }],
      toolProfile: 'watchdog-read-only',
      workspaceCwd: dossier,
      signal: AbortSignal.timeout(DELAI_MS)
    })
    noterAppelCourt(deps.cost, {
      appel: 'etudeDeProjet',
      role: 'scout',
      binding,
      res,
      issue: res.text ?? ''
    })
    return res.text ?? ''
  }
}

/** Le petit appel du recalage, sans outil, compté avec les petites tâches. */
export function creerAppelDuRecalage(deps: {
  registry: Pick<ProviderRegistry, 'send'>
  cost: CostSink
  modele: (fil: string) => RoleBinding
}): (fil: string, consigne: string) => Promise<string> {
  return async (fil, consigne) => {
    const binding = deps.modele(fil)
    const res = await deps.registry.send(binding.provider, [{ role: 'user', content: consigne }], {
      model: binding.model,
      reasoningEffort: binding.reasoningEffort,
      system: SYSTEME_DU_RECALAGE,
      systemBlocks: [{ name: 'recalageDesQuetes', chars: SYSTEME_DU_RECALAGE.length }],
      toolProfile: 'sans-outil',
      signal: AbortSignal.timeout(DELAI_DU_RECALAGE_MS)
    })
    noterAppelCourt(deps.cost, {
      appel: 'recalageDesQuetes',
      binding,
      res,
      issue: res.text ?? '',
      conversationId: fil
    })
    return res.text ?? ''
  }
}

const estLisible = (valeur: unknown): valeur is MemoireDuProjet => {
  const lu = objet(valeur)
  return (
    typeof lu.essaiLe === 'number' &&
    Array.isArray(lu.quetes) &&
    lu.quetes.every((q) => MOMENTS.includes(objet(q).moment as MomentDuProjet))
  )
}

/** L'ordre à suivre : les quêtes lancées, puis les autres, moment par moment. */
const ouvertes = (m: MemoireDuProjet | undefined): QueteGardee[] =>
  (m?.quetes ?? [])
    .filter((q) => !q.choix || q.choix === 'prise')
    .map((q, rang) => ({ q, rang }))
    .sort(
      (a, b) =>
        Number(!a.q.choix) - Number(!b.q.choix) ||
        MOMENTS.indexOf(a.q.moment) - MOMENTS.indexOf(b.q.moment) ||
        a.rang - b.rang
    )
    .map(({ q }) => q)
/**
 * Ce qui peut partir maintenant. Une décision sur le projet (`eclaircir`) retient tout le reste, sauf celle
 * qui ne porte que sur un souhait né d'un message ; une quête attend celles sur lesquelles elle s'appuie ; une quête en panne ou à l'arrêt ne retient que celles-là.
 */
const aLancer = (quetes: readonly QueteGardee[]): QueteGardee[] => {
  const aPrendre = quetes.filter((q) => !q.choix && seLanceSeule(q))
  const decision = quetes.find((q) => q.moment === 'eclaircir' && !q.demande)
  if (decision) return decision.choix ? [] : [decision]
  const ouverte = new Set(quetes.map((q) => q.id))
  return aPrendre.filter((q) => !q.apres?.some((id) => ouverte.has(id)))
}
const finies = (m: MemoireDuProjet | undefined): QueteGardee[] =>
  (m?.quetes ?? []).filter((q) => q.choix === 'finie')

/** La quête qui tranche les points flous du projet, et non d'un seul souhait. */
const eclaircitLeProjet = (q: QueteGardee): boolean =>
  q.moment === 'eclaircir' && !q.demande && !q.sorte
/** Ce qui reste à construire : une idée en plus que l'utilisateur a lancée en fait partie. */
const resteAFaire = (quetes: readonly QueteGardee[]): boolean =>
  quetes.some((q) => q.choix === 'prise' || seLanceSeule(q))
/** Une étude d'avant les réponses ne connaissait pas les promesses. */
const etudeDue = (m: MemoireDuProjet): boolean =>
  !m.etudieLe ||
  m.etudieLe <
    Math.max(
      0,
      ...finies(m)
        .filter(eclaircitLeProjet)
        .map((q) => q.finieLe ?? 0)
    )
/** Sa fiche dit quand il est réussi : sa recette décide de la fin. */
const aDesPromesses = (lu: LectureDuProjet): boolean => lu.guide && lu.fiche.promesses.length > 0
const nAttendPlusQueToi = (lu: LectureDuProjet, suivi: SuiviDeLaRecette | undefined): boolean =>
  ['fini', 'a-toi'].includes(etatDuProjet(lu.fiche, suivi ?? SUIVI_VIERGE).etat)
/** Le jour de l'utilisateur, tel que la fiche l'écrit. */
const jourDe = (instant: number): string => {
  const d = new Date(instant)
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()]
    .map((n) => String(n).padStart(2, '0'))
    .join('-')
}

export interface QuetesProposees {
  /** Un projet vient de naître d'une idée : il entre dans le chemin, sa première quête est ce fil. */
  naitre: (projet: { conversationId: string; nom: string; dossier: string }) => Promise<void>
  /** Le chemin d'un projet tel qu'il est, pour le guide : ni étude, ni envoi. */
  chemin: (cle: string) => Promise<ProjetAQuetes | null>
  /** Les projets vivants du poste et leurs quêtes ; lance au besoin l'étude de l'un d'eux. */
  ouvrir: () => Promise<ProjetAQuetes[]>
  /** L'étude demandée par l'utilisateur ; rend la main sans l'attendre. */
  etudier: (cle: string) => Promise<ProjetAQuetes[]>
  /** L'utilisateur n'en veut pas. Rien ne la déclare finie à la main : seule la preuve de son fil le peut. */
  ecarter: (cle: string, id: string) => Promise<ProjetAQuetes[]>
  /** Ouvre un fil dans le projet et y fait partir la quête. */
  lancer: (cle: string, id: string) => Promise<ProjetAQuetes[]>
  enchainer: (cle: string, oui: boolean) => Promise<ProjetAQuetes[]>
  /** Un pas : relit les fils des quêtes lancées, et fait avancer les projets enchaînés. */
  avancer: () => Promise<void>
  /** Relit les fils qui ont bougé : ce que l'utilisateur y a écrit met leurs quêtes à jour. */
  observer: () => Promise<void>
  /** Bat la mesure du guet et de l'enchaînement, panneau fermé compris. Rend de quoi l'arrêter. */
  demarrer: () => () => void
  /** Les études lancées sont finies (essais). */
  auRepos: () => Promise<void>
}

export interface FilsDesQuetes {
  /** Les fils archivés sont chargés : avant, un fil absent n'est pas forcément supprimé. */
  prets: Promise<unknown>
  ouvrir: (titre: string, dossier: string) => string
  /** Rend la main au départ du tour. */
  lancer: (fil: string, message: string) => Promise<{ ok: boolean; error?: string }>
  lire: (fil: string) => FilDeQuete | undefined
  /** Ses messages, avec les contrôles qu'ils portent : la recette s'y vérifie. */
  messages: (fil: string) => readonly MessageStockePourLaCarte[]
  /** Écrit dans le fil au nom de l'app, sans lancer de tour. Le même texte n'y entre pas deux fois. */
  dire: (fil: string, texte: string) => void
  /** Les fils de l'utilisateur touchés depuis cet instant. */
  bouges: (depuis: number) => string[]
}

export function creerQuetesProposees(deps: {
  racine: string
  lireLaCarte: () => Promise<Pick<CarteDesBesoins, 'projets'>>
  demander: (dossier: string, consigne: string) => Promise<string>
  /** Ce qu'un message change aux quêtes, dit par un petit modèle. */
  situer: (fil: string, consigne: string) => Promise<string>
  fils: FilsDesQuetes
  /** La limite du poste : un agent de plus tient-il ? Oui le compte, il part aussitôt. */
  prendrePlace: () => boolean
  /** Le chemin a changé : l'onglet et le guide le relisent. */
  apresChangement?: () => void
  /** `false` : rien ne part sans clic (instance d'essai). */
  seule: boolean
  /** La méthode, relue à chaque étude : la skill `quetes`. */
  procedure?: () => string
  maintenant?: () => number
}): QuetesProposees {
  const maintenant = deps.maintenant ?? Date.now
  const fichier = join(deps.racine, FICHIER_DES_PROPOSITIONS)
  let memoire: Promise<Memoire> | undefined
  let ecriture = Promise.resolve()
  let file = Promise.resolve()
  let fiches = Promise.resolve()
  let pas: Promise<void> | undefined
  let enCours: string | undefined
  const enAttente = new Set<string>()
  const departs = new Set<string>()
  /** Les fils à relire, et depuis quand leur réponse est rendue. */
  const aRelire = new Map<string, number | undefined>()
  /** Par fil, le message et la passe déjà situés : un message ne se paie pas deux fois. */
  const situes = new Map<string, string>()
  let vuJusqua = maintenant()
  let guet: Promise<void> | undefined

  const lireMemoire = (): Promise<Memoire> =>
    (memoire ??= readFile(fichier, 'utf8').then(
      (brut) => {
        try {
          return Object.fromEntries(
            Object.entries(objet(JSON.parse(brut))).filter((e): e is [string, MemoireDuProjet] =>
              estLisible(e[1])
            )
          )
        } catch {
          return {}
        }
      },
      () => ({})
    ))
  const garder = (contenu: Memoire): Promise<void> =>
    (ecriture = ecriture.then(() =>
      ecrireEntier(fichier, JSON.stringify(contenu, null, 1)).catch((erreur: unknown) =>
        console.warn('[quêtes] propositions non gardées :', erreur)
      )
    ))
  /** Toujours relu au moment d'écrire : une étude et un geste peuvent se croiser. */
  const changer = async (
    cle: string,
    suite: (m: MemoireDuProjet) => Partial<MemoireDuProjet>,
    /** Ce changement ne se voit pas à l'écran. */
    muet = false
  ): Promise<void> => {
    const notes = await lireMemoire()
    const m = notes[cle] ?? VIERGE
    notes[cle] = { ...m, ...suite(m) }
    await garder(notes)
    if (!muet) deps.apresChangement?.()
  }
  const relireLeProjet = async (cle: string): Promise<LectureDuProjet> =>
    lireLeProjet(cle, (await lireMemoire())[cle]?.ne !== undefined)
  /** Lit puis écrit la fiche sans qu'une autre écriture de l'app passe entre les deux. */
  const surLaFiche = (cle: string, suite: (texte: string) => string): Promise<void> => {
    const tour = fiches.then(async () => {
      const chemin = join(cle, FICHIER_DU_PROJET)
      const texte = await readFile(chemin, 'utf8')
      const neuf = suite(texte)
      if (neuf !== texte) await ecrireEntier(chemin, neuf)
    })
    fiches = tour.catch(() => undefined)
    return tour
  }
  const changerLaQuete = (cle: string, id: string, suite: Partial<QueteGardee>): Promise<void> =>
    changer(cle, (m) => ({ quetes: m.quetes.map((q) => (q.id === id ? { ...q, ...suite } : q)) }))

  const projetsVivants = async (): Promise<Projet[]> => {
    const [{ projets }, notes] = await Promise.all([deps.lireLaCarte(), lireMemoire()])
    const exclus = [homedir(), tmpdir()]
    // La carte ne connaît un projet qu'à partir d'une demande rangée : celui qui vient de naître n'en a pas.
    const nes = Object.entries(notes)
      .filter(([cle, m]) => m.ne && !projets.some((p) => p.cle === cle))
      .map(([cle, { ne }]) => ({
        cle,
        libelle: ne!.libelle,
        nature: 'dossier' as const,
        demandes: [],
        derniereActivite: ne!.le
      }))
    const candidats: Projet[] = [...nes, ...projets].filter(
      (p) =>
        p.nature === 'dossier' &&
        isAbsolute(p.cle) &&
        !exclus.some((d) => memeDossier(d, p.cle)) &&
        // Un projet enchaîné reste là : son interrupteur aussi doit pouvoir s'éteindre.
        (notes[p.cle]?.enchaine || maintenant() - (p.derniereActivite ?? 0) < PROJET_VIVANT_MS)
    )
    const existe = await Promise.all(
      candidats.map((p) =>
        stat(p.cle).then(
          (s) => s.isDirectory(),
          () => false
        )
      )
    )
    return candidats.filter((_, i) => existe[i])
  }

  const montrer = async (
    projets: readonly Pick<Projet, 'cle' | 'libelle'>[]
  ): Promise<ProjetAQuetes[]> => {
    const notes = await lireMemoire()
    return projets.map(({ cle, libelle }) => {
      const m = notes[cle]
      const aEssayer = Object.values(m?.recette?.promesses ?? {}).filter((p) =>
        ['a-essayer', 'remise'].includes(p.etat)
      ).length
      return {
        cle,
        // La carte ne connaît que le nom du dossier, réduit à ce qu'un chemin accepte.
        libelle: m?.ne?.libelle ?? libelle,
        ...(m?.ideal ? { ideal: m.ideal } : {}),
        quetes: ouvertes(m).map(
          ({
            id,
            titre,
            moment,
            pourquoi,
            etapes,
            details,
            effort,
            audacieuse,
            preuve,
            demande,
            sorte,
            fil,
            etat
          }) => ({
            id,
            titre,
            moment,
            pourquoi,
            etapes,
            effort,
            ...(details ? { details } : {}),
            ...(audacieuse ? { audacieuse } : {}),
            ...(preuve ? { preuve } : {}),
            ...(demande ? { demande } : {}),
            ...(sorte ? { sorte } : {}),
            ...(fil ? { suivi: { fil, etat: etat ?? 'en-cours' } } : {})
          })
        ),
        finies: finies(m).length,
        enchaine: m?.enchaine === true,
        abouti: m?.abouti === true,
        ...(aEssayer ? { aEssayer } : {}),
        etude:
          enCours === cle
            ? 'en-cours'
            : enAttente.has(cle)
              ? 'attente'
              : !m?.essaiLe
                ? 'jamais'
                : m.echec
                  ? 'echec'
                  : 'faite',
        ...(m?.etudieLe ? { etudieLe: m.etudieLe } : {})
      }
    })
  }

  // ———————————————————————————————————————————————————————————————— l'étude

  const mener = async (projet: Projet, seule: boolean): Promise<void> => {
    const avant = (await lireMemoire())[projet.cle] ?? VIERGE
    const titres = (...choix: QueteGardee['choix'][]): string[] =>
      avant.quetes.filter((q) => choix.includes(q.choix)).map((q) => q.titre)
    try {
      const procedure = (deps.procedure ?? (() => skillInstruction('quetes')))()
      if (!procedure) throw new Error('la skill « quetes » est introuvable')
      const lu = await relireLeProjet(projet.cle)
      const aCouvrir =
        aDesPromesses(lu) && lu.eclairci.pret
          ? etatDuProjet(lu.fiche, avant.recette ?? SUIVI_VIERGE).aEssayer
          : undefined
      const texte = await deps.demander(
        projet.cle,
        consigneDeLEtude(procedure, {
          nom: projet.libelle,
          demandes: projet.demandes.map((d) => ligne(d.titre, 140)).filter(Boolean),
          prises: titres('prise', 'finie'),
          ecartees: titres('ecartee'),
          ouvertes: titres(undefined),
          sansDetail: ouvertes(avant).filter((q) => !q.details),
          ...(aCouvrir ? { promesses: aCouvrir.map((p) => `${p.id} : ${p.texte}`) } : {})
        })
      )
      const etude = lireLEtude(texte)
      if (!etude) throw new Error('réponse illisible')
      const connues = (await lireMemoire())[projet.cle]?.quetes ?? []
      const { gardees, jetees } = await trierLesQuetes({
        dossier: projet.cle,
        brutes: etude.quetes,
        dejaVues: [...connues, ...projet.demandes].map((q) => q.titre),
        connues,
        ...(aCouvrir ? { promesses: aCouvrir.map((p) => p.id) } : {})
      })
      if (jetees.length) console.warn(`[quêtes] ${projet.libelle}, jetées :`, jetees)
      // Ne rien trouver de neuf est une réponse honnête ; n'avoir que des preuves fausses est un échec.
      if (etude.quetes.length && !gardees.length) throw new Error('aucune quête prouvée')
      const perimees = new Set(etude.perimees)
      await changer(projet.cle, (m) => {
        const quetes = [
          ...m.quetes.map((q) => {
            if (!q.choix && perimees.has(cleDuTexte(q.titre)))
              return { ...q, choix: 'perimee' as const }
            const details = q.details ?? detailsPour(q, etude.precisees)
            return details ? { ...q, details } : q
          }),
          ...gardees.map((q) => ({ ...q, proposeeLe: maintenant() }))
        ]
        // Parti d'une page blanche, ce qu'aucune quête ne sert ne serait construit par personne.
        const servies = new Set(quetes.flatMap((q) => q.promesses ?? []))
        const socle = gardees.filter(seLanceSeule).map((q) => q.id)
        for (const promesse of m.ne ? (aCouvrir ?? []) : [])
          if (!servies.has(promesse.id))
            quetes.push({ ...queteDeLaPromesse(promesse, socle), proposeeLe: maintenant() })
        return {
          ...(etude.ideal ? { ideal: etude.ideal } : {}),
          essaiLe: maintenant(),
          etudieLe: maintenant(),
          echec: false,
          seule,
          quetes,
          abouti:
            !ouvertes({ ...m, quetes }).some(seLanceSeule) &&
            (!aDesPromesses(lu) || nAttendPlusQueToi(lu, m.recette))
        }
      })
    } catch (erreur) {
      signalerPanneAppelCourt('etudeDeProjet', erreur)
      await changer(projet.cle, () => ({ essaiLe: maintenant(), echec: true, seule }))
    }
  }

  const lancerLEtude = (projet: Projet, seule: boolean): void => {
    if (enCours === projet.cle || enAttente.has(projet.cle)) return
    enAttente.add(projet.cle)
    deps.apresChangement?.()
    file = file.then(async () => {
      enAttente.delete(projet.cle)
      enCours = projet.cle
      try {
        await mener(projet, seule)
      } finally {
        enCours = undefined
        deps.apresChangement?.()
      }
    })
  }

  /** Le projet touché le plus récemment dont les quêtes manquent ; `undefined` si rien ne presse. */
  const aEtudierSeul = async (projets: readonly Projet[]): Promise<Projet | undefined> => {
    if (!deps.seule || enCours || enAttente.size) return undefined
    const notes = await lireMemoire()
    const duJour = Object.values(notes).filter((m) => m.seule && maintenant() - m.essaiLe < JOUR_MS)
    if (duJour.length >= ETUDES_SEULES_PAR_JOUR) return undefined
    return [...projets]
      .sort((a, b) => (b.derniereActivite ?? 0) - (a.derniereActivite ?? 0))
      .find((p) => {
        const m = notes[p.cle]
        if (!m) return true
        const repos = m.echec ? REPOS_APRES_ECHEC_MS : REPOS_MS
        return (
          // Une idée qui s'enchaîne reçoit son étude à son tour : avant ses réponses, elle serait à refaire.
          !(m.ne && m.enchaine) &&
          // Une quête en route change le projet : l'étudier maintenant décrirait un chantier.
          !m.quetes.some((q) => q.choix === 'prise') &&
          ouvertes(m).length < OUVERTES_SUFFISANTES &&
          maintenant() - m.essaiLe >= repos &&
          (p.derniereActivite ?? 0) > m.essaiLe
        )
      })
  }

  // ———————————————————————————————————————————————————————————————— l'enchaînement

  const messageDe = async (cle: string, quete: QueteGardee): Promise<string> => {
    const lu = await relireLeProjet(cle)
    return quete.sorte === 'recette'
      ? messageDeLaRecette(
          lu.fiche,
          (await lireMemoire())[cle]?.recette ?? SUIVI_VIERGE,
          methodeDesQuetes('recette')
        )
      : messageDeLaQuete(quete, lu)
  }

  const envoyer = async (cle: string, id: string, fil: string, message: string): Promise<void> => {
    const depart = await deps.fils.lancer(fil, message)
    if (!depart.ok) console.warn('[quêtes] départ refusé :', depart.error)
    await changerLaQuete(cle, id, {
      aEnvoyer: undefined,
      ...(depart.ok ? {} : { etat: 'bloquee' as const })
    })
  }

  const partir = async (cle: string, quete: QueteGardee): Promise<void> => {
    // Deux clics, ou un clic pendant un battement : un seul fil.
    if (departs.has(quete.id)) return
    departs.add(quete.id)
    try {
      const message = await messageDe(cle, quete)
      const origine = (await lireMemoire())[cle]?.ne?.fil
      // L'allure continue la conversation de l'idée : ce sont encore des choix de la même personne.
      const memeFil = quete.sorte === 'allure' && origine && deps.fils.lire(origine)
      const fil = memeFil ? origine : deps.fils.ouvrir(quete.titre, cle)
      // Gardée avant l'envoi : un départ raté laisse un fil à reprendre, jamais un second fil.
      await changerLaQuete(cle, quete.id, {
        choix: 'prise',
        fil,
        etat: 'en-cours',
        reprises: 0,
        aEnvoyer: true
      })
      await envoyer(cle, quete.id, fil, message)
    } finally {
      departs.delete(quete.id)
    }
  }

  /** Poste plein, un projet où rien ne tourne avance quand même : sinon rien ne le ferait repartir. */
  const peutPartir = async (cle: string, id: string): Promise<boolean> => {
    if (deps.prendrePlace()) return true
    const quetes = (await lireMemoire())[cle]?.quetes ?? []
    return !quetes.some((q) => q.id !== id && q.choix === 'prise' && q.etat === 'en-cours')
  }

  /** L'app s'est fermée au moment du départ : le message part dans le même fil, sauf s'il y est déjà. */
  const reprendreLeDepart = async (
    cle: string,
    quete: QueteGardee,
    fil: FilDeQuete
  ): Promise<void> => {
    if (fil.occupe) return
    const message = await messageDe(cle, quete)
    if (fil.demande?.texte.split('\n')[0] === message.split('\n')[0])
      return changerLaQuete(cle, quete.id, { aEnvoyer: undefined })
    departs.add(quete.id)
    try {
      await envoyer(cle, quete.id, quete.fil!, message)
    } finally {
      departs.delete(quete.id)
    }
  }

  /** Le rapport de la recette est là : la fiche dit ce qu'il a montré, et ses écarts deviennent des quêtes. */
  const recevoir = async (projet: Projet, quete: QueteGardee): Promise<void> => {
    const m = (await lireMemoire())[projet.cle] ?? VIERGE
    let recue: RecetteRecue | undefined
    // La fiche avant la mémoire : fermée entre les deux, l'app relit le même rapport et réécrit la même chose.
    await surLaFiche(projet.cle, (texte) => {
      recue = recevoirLaRecette({
        texte,
        suivi: m.recette ?? SUIVI_VIERGE,
        fil: quete.fil!,
        messages: deps.fils.messages(quete.fil!),
        constructeurs: m.quetes.flatMap((q) => (q.fil && q.sorte !== 'recette' ? [q.fil] : [])),
        le: jourDe(maintenant())
      })
      return recue.fiche
    })
    const { suivi, quetes, refusees } = recue!
    if (refusees.length) console.warn(`[quêtes] ${projet.libelle}, non montrées :`, refusees)
    await changer(projet.cle, (courant) => ({
      recette: suivi,
      remise: undefined,
      abouti: false,
      quetes: [
        ...courant.quetes.map((q) =>
          q.id === quete.id ? { ...q, choix: 'finie' as const, finieLe: maintenant() } : q
        ),
        ...quetes.map((q) => ({ ...q, proposeeLe: maintenant() }))
      ]
    }))
  }

  const rapportRendu = (fil: string): boolean =>
    deps.fils
      .messages(fil)
      .some(
        (m) =>
          m.role === 'assistant' &&
          [m.content ?? '', texteDesParties(m.parts ?? [])].some((t) => lireLaRecette(t) !== null)
      )

  /** Relit le fil d'une quête lancée ; la relance si son projet s'enchaîne et qu'elle n'est pas finie. */
  const suivre = async (
    projet: Projet,
    quete: QueteGardee,
    enchaine: boolean,
    lu: LectureDuProjet
  ): Promise<void> => {
    if (!quete.fil || departs.has(quete.id)) return
    const noter = async (suite: Partial<QueteGardee>): Promise<void> => {
      if ('choix' in suite || suite.etat !== quete.etat || suite.reprises !== undefined)
        await changerLaQuete(projet.cle, quete.id, suite)
    }
    const fil = deps.fils.lire(quete.fil)
    if (quete.adoptee) {
      // Ce fil n'était pas le sien : lui parti, la quête redevient à prendre.
      if (!fil)
        return noter({ choix: undefined, fil: undefined, adoptee: undefined, etat: undefined })
      // L'app s'est fermée avant sa réponse : elle reste à lire.
      if (!fil.occupe && quete.etat === 'en-cours' && !aRelire.has(quete.fil))
        aRelire.set(quete.fil, undefined)
      return
    }
    // Son fil supprimé, l'utilisateur n'en veut plus.
    if (!fil) return noter({ choix: 'ecartee' })
    if (quete.aEnvoyer) return reprendreLeDepart(projet.cle, quete, fil)
    // Une recette est finie quand son rapport est rendu, même s'il ne dit que des écarts.
    if (quete.sorte === 'recette' && !fil.occupe && rapportRendu(quete.fil))
      // Sans sa fiche, le rapport ne dit plus quelles promesses il juge : il attend qu'elle revienne.
      return lu.texte === undefined ? noter({ etat: 'bloquee' }) : recevoir(projet, quete)
    const avancement = avancementDuFil(
      quete,
      fil,
      projet.demandes.filter((d) => d.conversationId === quete.fil),
      lu
    )
    if (avancement === 'finie') return noter({ choix: 'finie', finieLe: maintenant() })
    if (avancement === 'en-cours' || avancement === 'a-toi') return noter({ etat: avancement })
    if (!enchaine) return noter({ etat: 'a-toi' })
    const reprises = quete.reprises ?? 0
    if (reprises >= REPRISES_MAX) return noter({ etat: 'bloquee' })
    if (!(await peutPartir(projet.cle, quete.id))) return
    await noter({ etat: 'en-cours', reprises: reprises + 1 })
    const reprise = await deps.fils.lancer(
      quete.fil,
      messageDeReprise(quete, avancement === 'sans-preuve', lu)
    )
    if (!reprise.ok) await noter({ etat: 'bloquee', reprises: REPRISES_MAX })
  }

  /** Ajoute au chemin l'étape que la fiche réclame : l'allure avant de construire, la recette à la fin. */
  const poserLEtape = async (cle: string, lu: LectureDuProjet): Promise<void> => {
    const m = (await lireMemoire())[cle] ?? VIERGE
    const restantes = ouvertes(m)
    if (!lu.guide || m.abouti || restantes.some(eclaircitLeProjet)) return
    const allure = m.quetes.find((q) => q.sorte === 'allure')
    if (m.ne && lu.eclairci.pret && lu.allure.etat === 'due') {
      if (!allure)
        await changer(cle, ({ quetes }) => ({
          quetes: [...quetes, { ...QUETE_ALLURE, proposeeLe: maintenant() }]
        }))
      // La maquette a disparu : les quêtes suivantes n'auraient plus de modèle.
      else if (allure.choix === 'finie' || allure.choix === 'perimee')
        await changerLaQuete(cle, allure.id, { choix: undefined, etat: undefined, reprises: 0 })
      if (allure?.choix !== 'ecartee') return
    } else if (allure && !allure.choix) await changerLaQuete(cle, allure.id, { choix: 'perimee' })
    const suivi = m.recette ?? SUIVI_VIERGE
    if (!aDesPromesses(lu) || etudeDue(m) || !recetteDue(lu.fiche, suivi, resteAFaire(restantes)))
      return
    const recette = queteDeRecette(suivi.passe + 1)
    if (!m.quetes.some((q) => q.id === recette.id))
      await changer(cle, ({ quetes }) => ({
        quetes: [...quetes, { ...recette, proposeeLe: maintenant() }]
      }))
  }

  /** Plus rien pour l'agent : l'utilisateur reçoit son projet là où il a écrit son idée. */
  const remettre = async (cle: string, lu: LectureDuProjet): Promise<void> => {
    const m = (await lireMemoire())[cle] ?? VIERGE
    if (m.abouti || !aDesPromesses(lu) || etudeDue(m) || resteAFaire(ouvertes(m))) return
    const suivi = m.recette ?? SUIVI_VIERGE
    const { etat } = etatDuProjet(lu.fiche, suivi)
    const texte = remiseFinale(lu.fiche, suivi)
    if (!texte) return
    if (m.remise !== etat) {
      const recettes = m.quetes.filter((q) => q.sorte === 'recette').map((q) => q.fil)
      const fil = [m.ne?.fil, recettes.at(-1)].find((f) => f && deps.fils.lire(f))
      // Au milieu d'une réponse, elle se perdrait.
      if (fil && deps.fils.lire(fil)?.occupe) return
      if (fil)
        deps.fils.dire(
          fil,
          etat === 'a-toi'
            ? `${texte}\n\nEssaie, et écris ici ce qui marche ou non : je m’occupe de la suite.`
            : texte
        )
    }
    // Une idée née ici reste allumée : ce que l'utilisateur écrira ensuite avance seul aussi.
    await changer(cle, () => ({
      remise: etat,
      abouti: true,
      ...(etat === 'fini' && !m.ne ? { enchaine: false } : {})
    }))
  }

  const avancerLeProjet = async (projet: Projet): Promise<void> => {
    const lire = async (): Promise<MemoireDuProjet> => (await lireMemoire())[projet.cle] ?? VIERGE
    const avant = await lire()
    for (const quete of avant.quetes.filter((q) => q.choix === 'prise'))
      await suivre(projet, quete, avant.enchaine === true, await relireLeProjet(projet.cle))
    const lu = await relireLeProjet(projet.cle)
    await poserLEtape(projet.cle, lu)
    await remettre(projet.cle, lu)
    const m = await lire()
    if (!m.enchaine || enCours === projet.cle || enAttente.has(projet.cle)) return
    for (const quete of aLancer(ouvertes(m))) {
      if (!(await peutPartir(projet.cle, quete.id))) return
      await partir(projet.cle, quete)
    }
    // Étudier un projet pendant qu'une quête le change décrirait un chantier.
    if (resteAFaire(ouvertes(await lire()))) return
    if (aDesPromesses(lu)) {
      // Le chemin couvre déjà les promesses : c'est la recette, pas une autre étude, qui dit ce qui manque.
      if (etudeDue(m) && (!m.echec || maintenant() - m.essaiLe >= REPOS_DU_CHEMIN_MS))
        lancerLEtude(projet, false)
      return
    }
    const derniere = Math.max(0, ...finies(m).map((q) => q.finieLe ?? 0))
    if (m.etudieLe && m.etudieLe >= derniere) {
      if (m.abouti) await changer(projet.cle, () => ({ enchaine: false }))
      return
    }
    const repos = m.echec || m.etudieLe ? REPOS_DU_CHEMIN_MS : 0
    if (maintenant() - m.essaiLe >= repos) lancerLEtude(projet, false)
  }

  const avancer = (): Promise<void> =>
    (pas ??= (async () => {
      try {
        const notes = await lireMemoire()
        const suivis = Object.values(notes).some(
          (m) =>
            (m.enchaine && !(m.ne && m.abouti)) ||
            (m.recette && !m.abouti) ||
            m.quetes.some((q) => q.choix === 'prise')
        )
        // La carte coûte une lecture du poste : rien en route, rien à relire.
        if (!suivis) return
        await deps.fils.prets
        for (const projet of await projetsVivants())
          await avancerLeProjet(projet).catch((erreur: unknown) =>
            // Un projet illisible ne retient pas les autres.
            console.warn(`[quêtes] ${projet.libelle}, pas manqué, retenté au suivant :`, erreur)
          )
      } catch (erreur) {
        console.warn('[quêtes] pas manqué, retenté au suivant :', erreur)
      } finally {
        pas = undefined
      }
    })())

  // ———————————————————————————————————————————————————————————————— les messages de l'utilisateur

  /** Situe un message dans le chemin. Une panne ne change rien, et ne se repaie pas. */
  const situer = async (projet: Projet, message: MessageRecu, reponse?: string): Promise<void> => {
    const lire = async (): Promise<MemoireDuProjet> => (await lireMemoire())[projet.cle] ?? VIERGE
    const avant = await lire()
    const siennes = recalables(avant.quetes, message.fil)
    const enMain = siennes.some((q) => q.adoptee)
    if (message.passe === 'debut' && !siennes.length) return
    const projetLu = await relireLeProjet(projet.cle)
    // Les réponses données à l'entretien vont dans la fiche par son agent : en tirer aussi des quêtes ferait
    // construire en double ce qu'il est en train de préciser.
    if (
      projetLu.guide &&
      avant.quetes.some(
        (q) =>
          q.moment === 'eclaircir' &&
          !q.adoptee &&
          q.fil === message.fil &&
          (q.choix === 'prise' || (q.choix === 'finie' && (q.finieLe ?? 0) >= message.ts))
      )
    )
      return
    const suivi = avant.recette ?? SUIVI_VIERGE
    const aEssayer = aDesPromesses(projetLu)
      ? etatDuProjet(projetLu.fiche, suivi).aToi.map((p) => p.id)
      : []
    // « ça marche » suffit là où la remise vient de demander un essai.
    const attendSonEssai = aEssayer.length > 0 && avant.ne?.fil === message.fil
    const courtMaisUtile = message.passe === 'fin' && (enMain || attendSonEssai)
    if (message.texte.trim().length < MESSAGE_MIN && !courtMaisUtile) return
    if (message.passe === 'fin') {
      // Relu après un redémarrage, le même message ajouterait deux fois ses souhaits.
      if ((avant.lus?.[message.fil] ?? 0) >= message.ts) return
      await changer(
        projet.cle,
        ({ lus }) => ({
          lus: Object.fromEntries([
            ...Object.entries(lus ?? {})
              .filter(([fil]) => fil !== message.fil)
              .slice(1 - FILS_LUS_GARDES),
            [message.fil, message.ts]
          ])
        }),
        true
      )
    }
    let lu: RecalageLu | null = null
    try {
      const texte = await deps.situer(
        message.fil,
        consigneDuRecalage({
          nom: projet.libelle,
          ideal: avant.ideal,
          quetes: siennes.map(({ id, titre, etapes, adoptee }) => ({
            id,
            titre,
            etapes,
            commencee: adoptee === true
          })),
          autres: avant.quetes
            .filter((q) => !siennes.includes(q) && q.choix !== 'perimee')
            .map((q) => q.titre)
            .slice(-40),
          message: message.texte,
          reponse,
          prouvee: message.prouvee,
          ...(projetLu.guide
            ? {
                promesses: projetLu.fiche.promesses.map(({ id, texte }) => ({
                  id,
                  texte,
                  aEssayer: aEssayer.includes(id)
                }))
              }
            : {})
        })
      )
      lu = lireLeRecalage(texte)
      if (!lu) throw new Error('réponse illisible')
    } catch (erreur) {
      signalerPanneAppelCourt('recalageDesQuetes', erreur)
    }
    // Relu après l'appel : un clic a pu passer entre-temps.
    const m = await lire()
    const { changements, neuves, promesses, essais } = decider(
      lu ?? { quetes: [], neuves: [] },
      { ...message, ...(projetLu.guide ? { eclairci: projetLu.eclairci.pret, aEssayer } : {}) },
      m.quetes
    )
    const fiche = projetLu.guide && projetLu.texte !== undefined
    const noteesPar = new Map<string, string>()
    let recette = m.recette
    const reparations: RecetteRecue['quetes'] = []
    if (fiche && (neuves.length || promesses.length || essais.length))
      await surLaFiche(projet.cle, (avantLui) => {
        const le = jourDe(maintenant())
        let texte = avantLui
        for (const { id, texte: neuve, extrait } of promesses) {
          const changee = changerUnePromesse(texte, id, neuve)
          if (changee === undefined) continue
          texte = ajouterUneDecision(
            changee,
            le,
            `${id} ${neuve ? 'changée' : 'retirée'} : « ${extrait} »`
          )
        }
        for (const { titre, promesse, extrait } of neuves) {
          const ajoutee = promesse ? ajouterUnePromesse(texte, promesse) : undefined
          if (ajoutee) noteesPar.set(titre, ajoutee.id)
          texte = ajouterUneDecision(ajoutee?.texte ?? texte, le, `En plus : « ${extrait} »`)
        }
        for (const { id, marche, vu } of essais) {
          const note = noterLEssaiDeLUtilisateur({
            texte,
            suivi: recette ?? SUIVI_VIERGE,
            id,
            marche,
            vu,
            le
          })
          if (!note) continue
          texte = note.fiche
          recette = note.suivi
          // Déjà réparé et contrôlé dans ce tour : il ne reste qu'à le réessayer.
          if (!message.prouvee) reparations.push(...note.quetes)
        }
        return texte
      })
    const enAttenteDeLui = (q: QueteGardee): boolean =>
      message.passe === 'fin' &&
      q.choix === 'prise' &&
      q.adoptee === true &&
      q.fil === message.fil &&
      q.etat === 'en-cours'
    if (
      !changements.length &&
      !neuves.length &&
      !promesses.length &&
      !essais.length &&
      !m.quetes.some(enAttenteDeLui)
    )
      return
    await changer(projet.cle, (courant) => {
      const quetes = courant.quetes.map((q): QueteGardee => {
        const c = changements.find((autre) => autre.id === q.id)
        if (c?.effet === 'finie') return { ...q, choix: 'finie', finieLe: maintenant() }
        if (c?.effet === 'inutile') return { ...q, choix: 'perimee' }
        if (c?.effet === 'changee') return { ...q, ...c.contenu }
        if (c?.effet === 'rattachee')
          return {
            ...q,
            choix: 'prise',
            adoptee: true,
            fil: message.fil,
            etat: message.passe === 'debut' ? 'en-cours' : 'a-toi'
          }
        return enAttenteDeLui(q) ? { ...q, etat: 'a-toi' } : q
      })
      const ajoutees: QueteGardee[] = [
        ...neuves.map(({ extrait, titre, moment, pourquoi, etapes, details, effort }) => {
          const promesse = noteesPar.get(titre)
          return {
            id: idDe(titre),
            titre,
            moment,
            pourquoi,
            etapes,
            effort,
            ...(details ? { details } : {}),
            demande: { fil: message.fil, extrait },
            ...(promesse ? { promesses: [promesse] } : {}),
            proposeeLe: maintenant()
          }
        }),
        ...reparations.map((q) => ({ ...q, proposeeLe: maintenant() }))
      ]
      // Une promesse neuve, changée ou essayée remet la fin en question, même sans quête de plus.
      const ficheChangee =
        fiche && (promesses.length > 0 || essais.length > 0 || noteesPar.size > 0)
      return {
        quetes: [...quetes, ...ajoutees],
        ...(recette === m.recette ? {} : { recette }),
        ...(ajoutees.some(seLanceSeule) || ficheChangee ? { abouti: false } : {}),
        ...(ajoutees.some(seLanceSeule) ? { remise: undefined } : {})
      }
    })
  }

  const relireLesFils = async (): Promise<void> => {
    try {
      const depuis = vuJusqua
      vuJusqua = maintenant()
      for (const fil of deps.fils.bouges(depuis)) if (!aRelire.has(fil)) aRelire.set(fil, undefined)
      const prets: { fil: string; lu: FilDeQuete; passe: MessageRecu['passe'] }[] = []
      for (const fil of aRelire.keys()) {
        const lu = deps.fils.lire(fil)
        const texte = lu?.demande?.texte ?? ''
        // L'app et les autres agents écrivent aussi dans les fils : ce ne sont pas ses demandes.
        if (!lu?.demande || MESSAGE_DE_MACHINE.test(texte) || vientDuChemin(texte)) {
          aRelire.delete(fil)
          continue
        }
        const passe = lu.occupe ? 'debut' : 'fin'
        const dejaFin = situes.get(fil) === `${lu.demande.ts}:fin`
        if (passe === 'fin' && dejaFin) aRelire.delete(fil)
        else if (situes.get(fil) !== `${lu.demande.ts}:${passe}`) prets.push({ fil, lu, passe })
      }
      // La carte coûte une lecture du poste : aucun message neuf, rien à relire.
      if (!prets.length) return
      const projets = await projetsVivants()
      for (const { fil, lu, passe } of prets) {
        const projet = projets.find((p) => p.demandes.some((d) => d.conversationId === fil))
        const rangee = (projet?.demandes ?? [])
          .filter((d) => d.conversationId === fil)
          .sort((a, b) => b.rang - a.rang)[0]
        if (passe === 'fin' && (!rangee || rangee.statut === 'en-cours')) {
          const rendue = aRelire.get(fil) ?? maintenant()
          aRelire.set(fil, rendue)
          if (maintenant() - rendue < ATTENTE_DU_RANGEMENT_MS) continue
        }
        situes.set(fil, `${lu.demande!.ts}:${passe}`)
        if (passe === 'fin') aRelire.delete(fil)
        if (!projet) continue
        await situer(
          projet,
          {
            fil,
            texte: redigerTexte(lu.demande!.texte).slice(0, MESSAGE_MAX),
            ts: lu.demande!.ts,
            passe,
            prouvee: rangee?.statut === 'prouve',
            refusee: rangee?.statut === 'refuse'
          },
          passe === 'fin' && lu.dernier?.role === 'assistant'
            ? redigerTexte(lu.dernier.content).slice(-REPONSE_MAX)
            : passe === 'fin'
              ? '(aucune réponse)'
              : undefined
        )
      }
    } catch (erreur) {
      console.warn('[quêtes] messages non relus, retenté au prochain :', erreur)
    }
  }
  // `finally` sur la promesse, pas dans la fonction : sans rien à lire, celle-ci finit avant d'être retenue,
  // et le guet resterait pris.
  const observer = (): Promise<void> =>
    (guet ??= relireLesFils().finally(() => {
      guet = undefined
    }))

  const connu = async (cle: string): Promise<Projet> => {
    const projet = (await projetsVivants()).find((p) => p.cle === cle)
    if (!projet) throw new Error('projet inconnu de ce poste')
    return projet
  }
  const queteDe = async (cle: string, id: string): Promise<QueteGardee> => {
    const quete = (await lireMemoire())[cle]?.quetes.find((q) => q.id === id)
    if (!quete) throw new Error('quête inconnue')
    return quete
  }
  const relire = async (): Promise<ProjetAQuetes[]> => montrer(await projetsVivants())

  return {
    naitre: async ({ conversationId, nom, dossier }) => {
      const cle = canonicalProjectPath(dossier) ?? dossier
      if ((await lireMemoire())[cle]?.ne) return
      const le = maintenant()
      await changer(cle, ({ quetes }) => ({
        ne: { fil: conversationId, libelle: nom, le },
        enchaine: true,
        quetes: [
          ...quetes,
          {
            ...QUETE_ECLAIRCIR,
            proposeeLe: le,
            choix: 'prise',
            fil: conversationId,
            etat: 'en-cours',
            reprises: 0
          }
        ]
      }))
    },
    chemin: async (cle) => {
      const m = (await lireMemoire())[cle]
      return m ? (await montrer([{ cle, libelle: basename(cle) }]))[0] : null
    },
    ouvrir: async () => {
      await avancer()
      const projets = await projetsVivants()
      const projet = await aEtudierSeul(projets)
      if (projet) lancerLEtude(projet, true)
      return montrer(projets)
    },
    etudier: async (cle) => {
      lancerLEtude(await connu(cle), false)
      return relire()
    },
    ecarter: async (cle, id) => {
      await queteDe(cle, id)
      await changerLaQuete(cle, id, { choix: 'ecartee' })
      await avancer()
      return relire()
    },
    lancer: async (cle, id) => {
      await connu(cle)
      const quete = await queteDe(cle, id)
      if (!quete.choix) await partir(cle, quete)
      return relire()
    },
    enchainer: async (cle, oui) => {
      await connu(cle)
      await changer(cle, ({ quetes }) => ({
        enchaine: oui,
        // Rallumer, c'est vouloir aller au bout : une recette écartée redevient due.
        ...(oui
          ? {
              abouti: false,
              quetes: quetes.filter((q) => !(q.sorte === 'recette' && q.choix === 'ecartee'))
            }
          : {})
      }))
      if (oui) await avancer()
      return relire()
    },
    avancer,
    observer,
    demarrer: () => {
      const minuteurs = [
        setInterval(() => void avancer(), BATTEMENT_MS),
        setInterval(() => void observer(), GUET_MS)
      ]
      for (const minuteur of minuteurs) minuteur.unref?.()
      return () => minuteurs.forEach(clearInterval)
    },
    auRepos: () => file
  }
}
