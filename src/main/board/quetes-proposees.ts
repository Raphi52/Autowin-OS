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
 */
import { createHash } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import type { CarteDesBesoins, ProjetDeLaCarte } from '../../shared/carte-des-besoins'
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
import { MESSAGE_DE_MACHINE } from './quetes'
import { decider, recalables, type MessageRecu, type RecalageLu } from './recalage-des-quetes'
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

interface QueteGardee extends Omit<QueteProposee, 'suivi'> {
  proposeeLe: number
  /** `perimee` : une étude suivante l'a trouvée faite ou sans objet. Absent = encore à prendre. */
  choix?: 'prise' | 'ecartee' | 'finie' | 'perimee'
  fil?: string
  /** L'utilisateur s'en est chargé dans un fil à lui : l'app ne le relance jamais. */
  adoptee?: boolean
  etat?: EtatDuSuivi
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
): { ideal: string; quetes: unknown[]; perimees: string[] } | null {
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
            .filter(Boolean)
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
const etapesDe = (valeur: unknown): string[] =>
  (Array.isArray(valeur) ? valeur : [])
    .map((etape) => phrase(etape, 400))
    .filter(Boolean)
    .slice(0, 4)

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
  ): Pick<QueteProposee, 'titre' | 'pourquoi' | 'etapes'> => ({
    titre: ligne(q.titre, 90),
    pourquoi: phrase(q.pourquoi, 600),
    etapes: etapesDe(q.etapes)
  })
  return {
    quetes: liste(lu.quetes).map((q) => {
      const { titre, pourquoi, etapes } = contenu(q)
      return {
        id: ligne(q.id, 40),
        effet: ligne(q.effet, 20),
        extrait: ligne(q.extrait, 300),
        contenu: {
          ...(titre ? { titre } : {}),
          ...(pourquoi ? { pourquoi } : {}),
          ...(etapes.length ? { etapes } : {})
        }
      }
    }),
    neuves: liste(lu.neuves)
      .map((q) => ({
        ...contenu(q),
        moment: momentDe(q.moment),
        effort: effortDe(q.effort),
        extrait: ligne(q.extrait, 300)
      }))
      .filter((q) => q.titre && q.pourquoi && q.etapes.length)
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
}): Promise<{ gardees: QueteProposee[]; jetees: { titre: string; raison: string }[] }> {
  const vues = new Set(entree.dejaVues.map(cleDuTexte))
  const gardees: QueteProposee[] = []
  // Rempli au fil du tri : une quête ne s'appuie que sur une précédente, donc jamais en rond.
  const ids = new Map((entree.connues ?? []).map((q) => [cleDuTexte(q.titre), q.id]))
  const jetees: { titre: string; raison: string }[] = []
  for (const brute of entree.brutes) {
    const lue = objet(brute)
    const titre = ligne(lue.titre, 90)
    const pourquoi = phrase(lue.pourquoi, 600)
    const etapes = etapesDe(lue.etapes)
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
    else if (gardees.length >= QUETES_PAR_ETUDE) jeter('en trop')
    else {
      vues.add(cleDuTexte(titre))
      const apres = (Array.isArray(lue.apres) ? lue.apres : [])
        .map((autre) => ids.get(cleDuTexte(ligne(autre, 90))))
        .filter((id) => id !== undefined)
      ids.set(cleDuTexte(titre), idDe(titre))
      gardees.push({
        id: idDe(titre),
        titre,
        // Un moment illisible la range après ce qui est dû, sans jamais la lancer seule.
        moment: momentDe(lue.moment),
        pourquoi,
        etapes,
        effort: effortDe(lue.effort),
        ...(apres.length ? { apres } : {}),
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

export interface QuetesProposees {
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
  /** Un message a changé le chemin : l'écran le relit. */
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
    suite: (m: MemoireDuProjet) => Partial<MemoireDuProjet>
  ): Promise<void> => {
    const notes = await lireMemoire()
    const m = notes[cle] ?? VIERGE
    notes[cle] = { ...m, ...suite(m) }
    await garder(notes)
  }
  const changerLaQuete = (cle: string, id: string, suite: Partial<QueteGardee>): Promise<void> =>
    changer(cle, (m) => ({ quetes: m.quetes.map((q) => (q.id === id ? { ...q, ...suite } : q)) }))

  const projetsVivants = async (): Promise<Projet[]> => {
    const [{ projets }, notes] = await Promise.all([deps.lireLaCarte(), lireMemoire()])
    const exclus = [homedir(), tmpdir()]
    const candidats: Projet[] = projets.filter(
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

  const montrer = async (projets: readonly Projet[]): Promise<ProjetAQuetes[]> => {
    const notes = await lireMemoire()
    return projets.map(({ cle, libelle }) => {
      const m = notes[cle]
      return {
        cle,
        libelle,
        ...(m?.ideal ? { ideal: m.ideal } : {}),
        quetes: ouvertes(m).map(
          ({
            id,
            titre,
            moment,
            pourquoi,
            etapes,
            effort,
            audacieuse,
            preuve,
            demande,
            fil,
            etat
          }) => ({
            id,
            titre,
            moment,
            pourquoi,
            etapes,
            effort,
            ...(audacieuse ? { audacieuse } : {}),
            ...(preuve ? { preuve } : {}),
            ...(demande ? { demande } : {}),
            ...(fil ? { suivi: { fil, etat: etat ?? 'en-cours' } } : {})
          })
        ),
        finies: finies(m).length,
        enchaine: m?.enchaine === true,
        abouti: m?.abouti === true,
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
      const texte = await deps.demander(
        projet.cle,
        consigneDeLEtude(procedure, {
          nom: projet.libelle,
          demandes: projet.demandes.map((d) => ligne(d.titre, 140)).filter(Boolean),
          prises: titres('prise', 'finie'),
          ecartees: titres('ecartee'),
          ouvertes: titres(undefined)
        })
      )
      const etude = lireLEtude(texte)
      if (!etude) throw new Error('réponse illisible')
      const connues = (await lireMemoire())[projet.cle]?.quetes ?? []
      const { gardees, jetees } = await trierLesQuetes({
        dossier: projet.cle,
        brutes: etude.quetes,
        dejaVues: [...connues, ...projet.demandes].map((q) => q.titre),
        connues
      })
      if (jetees.length) console.warn(`[quêtes] ${projet.libelle}, jetées :`, jetees)
      // Ne rien trouver de neuf est une réponse honnête ; n'avoir que des preuves fausses est un échec.
      if (etude.quetes.length && !gardees.length) throw new Error('aucune quête prouvée')
      const perimees = new Set(etude.perimees)
      await changer(projet.cle, (m) => {
        const quetes = [
          ...m.quetes.map((q) =>
            !q.choix && perimees.has(cleDuTexte(q.titre)) ? { ...q, choix: 'perimee' as const } : q
          ),
          ...gardees.map((q) => ({ ...q, proposeeLe: maintenant() }))
        ]
        return {
          ...(etude.ideal ? { ideal: etude.ideal } : {}),
          essaiLe: maintenant(),
          etudieLe: maintenant(),
          echec: false,
          seule,
          quetes,
          abouti: !ouvertes({ ...m, quetes }).some(seLanceSeule)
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
    file = file.then(async () => {
      enAttente.delete(projet.cle)
      enCours = projet.cle
      try {
        await mener(projet, seule)
      } finally {
        enCours = undefined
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
          // Une quête en route change le projet : l'étudier maintenant décrirait un chantier.
          !m.quetes.some((q) => q.choix === 'prise') &&
          ouvertes(m).length < OUVERTES_SUFFISANTES &&
          maintenant() - m.essaiLe >= repos &&
          (p.derniereActivite ?? 0) > m.essaiLe
        )
      })
  }

  // ———————————————————————————————————————————————————————————————— l'enchaînement

  const partir = async (cle: string, quete: QueteGardee): Promise<void> => {
    // Deux clics, ou un clic pendant un battement : un seul fil.
    if (departs.has(quete.id)) return
    departs.add(quete.id)
    try {
      const fil = deps.fils.ouvrir(quete.titre, cle)
      // Gardée avant l'envoi : un départ raté laisse un fil à reprendre, jamais un second fil.
      await changerLaQuete(cle, quete.id, { choix: 'prise', fil, etat: 'en-cours', reprises: 0 })
      const depart = await deps.fils.lancer(fil, messageDeLaQuete(quete))
      if (!depart.ok) {
        console.warn('[quêtes] départ refusé :', depart.error)
        await changerLaQuete(cle, quete.id, { etat: 'bloquee' })
      }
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

  /** Relit le fil d'une quête lancée ; la relance si son projet s'enchaîne et qu'elle n'est pas finie. */
  const suivre = async (projet: Projet, quete: QueteGardee, enchaine: boolean): Promise<void> => {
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
    const avancement = avancementDuFil(
      quete,
      fil,
      projet.demandes.filter((d) => d.conversationId === quete.fil)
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
      messageDeReprise(avancement === 'sans-preuve')
    )
    if (!reprise.ok) await noter({ etat: 'bloquee', reprises: REPRISES_MAX })
  }

  const avancerLeProjet = async (projet: Projet): Promise<void> => {
    const lire = async (): Promise<MemoireDuProjet> => (await lireMemoire())[projet.cle] ?? VIERGE
    const avant = await lire()
    for (const quete of avant.quetes.filter((q) => q.choix === 'prise'))
      await suivre(projet, quete, avant.enchaine === true)
    const m = await lire()
    if (!m.enchaine || enCours === projet.cle || enAttente.has(projet.cle)) return
    for (const quete of aLancer(ouvertes(m))) {
      if (!(await peutPartir(projet.cle, quete.id))) return
      await partir(projet.cle, quete)
    }
    // Étudier un projet pendant qu'une quête le change décrirait un chantier.
    if (ouvertes(await lire()).some((q) => q.choix === 'prise' || seLanceSeule(q))) return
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
          (m) => m.enchaine || m.quetes.some((q) => q.choix === 'prise')
        )
        // La carte coûte une lecture du poste : rien en route, rien à relire.
        if (!suivis) return
        await deps.fils.prets
        for (const projet of await projetsVivants()) await avancerLeProjet(projet)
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
    if (message.texte.trim().length < MESSAGE_MIN && !(enMain && message.passe === 'fin')) return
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
          prouvee: message.prouvee
        })
      )
      lu = lireLeRecalage(texte)
      if (!lu) throw new Error('réponse illisible')
    } catch (erreur) {
      signalerPanneAppelCourt('recalageDesQuetes', erreur)
    }
    // Relu après l'appel : un clic a pu passer entre-temps.
    const m = await lire()
    const { changements, neuves } = decider(lu ?? { quetes: [], neuves: [] }, message, m.quetes)
    const enAttenteDeLui = (q: QueteGardee): boolean =>
      message.passe === 'fin' &&
      q.choix === 'prise' &&
      q.adoptee === true &&
      q.fil === message.fil &&
      q.etat === 'en-cours'
    if (!changements.length && !neuves.length && !m.quetes.some(enAttenteDeLui)) return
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
      const ajoutees = neuves.map(({ extrait, ...q }) => ({
        ...q,
        id: idDe(q.titre),
        demande: { fil: message.fil, extrait },
        proposeeLe: maintenant()
      }))
      return {
        quetes: [...quetes, ...ajoutees],
        ...(ajoutees.some(seLanceSeule) ? { abouti: false } : {})
      }
    })
    deps.apresChangement?.()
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
      await changer(cle, () => ({ enchaine: oui, ...(oui ? { abouti: false } : {}) }))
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
