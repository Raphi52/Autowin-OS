/**
 * LES QUÊTES — la projection des fils en checklists, pour l'onglet « Quêtes » de la liste.
 *
 * Aucune règle neuve sur l'état d'une demande : c'est celui de la carte des besoins. Ce module ajoute
 * le regroupement par fiche et la lecture de la dernière clôture (reste à faire, questions, idées).
 * Aucun appel de modèle, aucune écriture.
 */
import type { CarteDesBesoins, DemandeDeLaCarte } from '../../shared/carte-des-besoins'
import { FLUX_LECTURE_RETENUE, texteDeLaLectureRetenue } from '../../shared/lecture-retenue'
import type { PlanDeLots } from '../../shared/plan-de-lots-contrats'
import type {
  EtapeDeQuete,
  EtatDEtape,
  IdeeDeQuete,
  NatureDePreuve,
  Quete
} from '../../shared/quetes'
import { cleDuTexte, demandeAVerifier } from '../../shared/quetes'
import {
  lireRecommandation,
  recommandationDitRien,
  sansMiseEnForme,
  texteDesParties
} from '../../shared/recommandation'
import { suitesDeLaCloture } from '../../shared/rubriques-de-cloture'
import { redigerTexte } from '../../shared/trace-redact'
import type { ConversationPourLaCarte, MessageStockePourLaCarte } from './carte-des-besoins'
import { travailDejaConfie } from './travail-deja-confie'

const JOUR_MS = 24 * 60 * 60 * 1000
/** Au-delà, une quête sans signe de vie n'aide plus à savoir où on en est. */
export const FENETRE_DES_QUETES_MS = 30 * JOUR_MS
/** Un titre de cette longueur tient sur deux lignes du panneau. */
const TITRE_VISE = 64
/** Jusqu'où aller pour finir l'idée : au-delà, mieux vaut une coupe annoncée par « … ». */
const TITRE_MAX = 90
const TRANCHE_MS = 12

export type ConversationPourLesQuetes = ConversationPourLaCarte & {
  origineTitre?: string
  enCoulisses?: boolean
}

/** Écrits par l'app ou par un autre agent : leur réponse compte, mais ce ne sont pas des étapes de l'utilisateur. */
export const MESSAGE_DE_MACHINE =
  /^\s*(?:\[Reprise automatique\]|RÉVEIL DU PLAN DE LOTS\b|Ordre de conv-\d+ \(message )/u
/** Le message qui lance un lot est une consigne d'agent : le nom du lot dit mieux ce qu'il fait. */
const TITRE_DE_LOT = /^Lot \d+(?:\/\d+)? — (.+)$/u

const ETATS: Record<DemandeDeLaCarte['statut'], EtatDEtape> = {
  prouve: 'faite',
  'sans-preuve': 'sans-preuve',
  'en-cours': 'en-cours',
  refuse: 'refusee'
}

/** Ce qu'une demande a laissé derrière elle, lu une fois dans ses réponses. */
export interface LectureDeLaDemande {
  /** La phrase que l'app a comprise de la demande : un titre bien plus lisible que le message. */
  compris?: string
  /** `null` : aucune clôture dans ce tour, donc rien de neuf sur ce qui reste. */
  suites: { reste: string[]; aToi: string[] } | null
  /** Ce que la clôture dit fait, et où elle en est. */
  fait: string[]
  situation: string
  idees: string[]
}

/** « conv-474 », « package-lock.json » : un nom propre à l'app ou à un fichier s'écrit tel quel. */
const majuscule = (texte: string): string =>
  /^[^\s'’]*(?:\d|\.\p{L})/u.test(texte)
    ? texte
    : texte.charAt(0).toLocaleUpperCase('fr') + texte.slice(1)

/** Une coupe laisse parfois un mot de liaison, une parenthèse ou un guillemet jamais refermé. */
function finPropre(titre: string): string {
  return titre
    .replace(/\s*\([^)]*$/u, '')
    .replace(/\s*«[^»]*$/u, '')
    .replace(
      /(?:\s+(?:et|ou|de|du|des|la|le|les|à|au|aux|pour|sur|dans|par|un|une|en|avec|sans|que|qui|ce|cet|cette|ces|ne|puis|\p{L}{1,2}['’]))+$/iu,
      ''
    )
    .replace(/[\s.,;:·«…]+$/u, '')
}

/** « C:\…\js\page.js » : le nom du fichier suffit à le reconnaître. Un dossier peut porter une espace. */
const CHEMIN_WINDOWS = /\b\p{Lu}:\\(?:[^\\:*?"<>|\n]+\\)*([^\\:*?"<>|\s,;()]+)/gu
const CHEMIN_DU_DEPOT = /(?<![\w./:-])(?:[\w.-]+\/){2,}([\w.-]*\w)/gu
/** Les commandes en tête, seules ou liées : « /frame et /scout pour … », « /git : … ». */
const COMMANDES_EN_TETE =
  /^(?:\/\p{L}[\p{L}\d-]*(?:\s+(?:et|puis)(?=\s+\/))?\s+)+(?:(?:pour(?=\s+\p{L}+(?:er|ir|re)\b)|:)\s*)?/u
/** Ajoutés par le panneau des candidats au nom du lot : sa voie, son geste, le compte des autres pistes. */
const VOIE_DU_LOT = /^(?:À cadrer|Direct) — (?:\p{Lu}{4,} · )?/u
const AUTRES_PISTES = /\s*\(\+\d+\)$/u

/** Le texte débarrassé de ce qui ne dit rien du sujet : commande, balise, puce, dossiers d'un chemin. */
function texteDuTitre(texte: string): string {
  return sansMiseEnForme(texte)
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
    .replace(/<\/?\p{L}[^<>]*>/gu, ' ')
    .trim()
    .replace(/^(?:[\p{Extended_Pictographic}\uFE0F\s]|\d+[.)]\s)+/u, '')
    .replace(COMMANDES_EN_TETE, '')
    .replace(VOIE_DU_LOT, '')
    .replace(AUTRES_PISTES, '')
    .replace(CHEMIN_WINDOWS, '$1')
    .replace(CHEMIN_DU_DEPOT, '$1')
    .replace(/([.:;!?])?\s*\n\s*\n\s*/gu, (_, signe?: string) => `${signe ?? '.'} `)
    .replace(/\s+/gu, ' ')
    .trim()
}

/**
 * Le nom d'un lot, lu sur le titre de son fil. Des fils déjà ouverts l'ont coupé au milieu d'un mot : le
 * message qui a lancé le lot le porte en entier, la fin de sa ligne le complète.
 */
function nomDuLot(demande: DemandeDeLaCarte): string | undefined {
  const nom = TITRE_DE_LOT.exec(demande.conversationTitre)?.[1]
    ?.replace(AUTRES_PISTES, '')
    .replace(/^(?:À cadrer|Direct) — /u, '')
  if (!nom) return undefined
  const debut = nom.replace(/…$/u, '')
  const ligne = sansMiseEnForme(demande.texte ?? '')
    .split('\n')
    .find((l) => l.includes(debut))
  return ligne ? ligne.slice(ligne.indexOf(debut)) : nom
}

/** « Quand je fais un lot, … » : coupée à cette première virgule, la phrase perd ce qu'elle demande. */
const DEBUT_EN_SUSPENS =
  /^(?:quand|lorsque|si|après|avant|pour|une fois|dans|au|aux|avec|sans|depuis|comme|ici|d['’]abord)(?![\p{L}-])/iu
/** Devant ces mots, la phrase qui précède se tient seule. */
const LIAISON =
  /\s(?=(?:pour|afin|avant|avec|sans|dont|parce|car|puis|et(?!\s\d)|mais|plutôt|(?<!\b(?:ce|ceux|celui|celle|celles)\s)qui|au lieu|en\s\p{L}+ant)(?!\p{L}))/giu

/**
 * Un titre court : entier s'il tient, sinon coupé là où la phrase s'articule. Une fin de phrase d'abord,
 * puis une virgule, puis une liaison ; « … » seulement quand aucune ne se présente. Une annonce trop
 * brève avant deux-points (« Corriger Rendements : … ») garde ce qu'elle annonce.
 */
export function titreCourt(texte: string): string {
  const net = texteDuTitre(texte)
  return majuscule(raccourcir(net).replace(/(?<!…)[\s.,;:]+$/u, ''))
}

function raccourcir(net: string): string {
  if (net.length <= TITRE_VISE) return net
  // Ni dans une citation ni dans une parenthèse : ce qui précède y resterait ouvert.
  const plan = net.replace(
    /«[^»]*»|\([^)]*\)|"[^"]*"|“[^”]*”/gu,
    (groupe) => groupe[0] + '_'.repeat(groupe.length - 1)
  )
  const places = (motif: RegExp): number[] => [...plan.matchAll(motif)].map((m) => m.index)
  const finDePhrase = [
    ...places(/\s*;\s|\.(?=\s)|(?<=[!?])\s/gu).filter((i) => i >= 18),
    ...places(/\s*:\s/gu).filter((i) => i >= 40)
  ].sort((a, b) => a - b)
  const enSuspens = DEBUT_EN_SUSPENS.test(net)
  const virgules = places(/(?<!\d),\s|,\s(?!\d)/gu).slice(enSuspens ? 1 : 0)
  const parentheses = enSuspens ? [] : places(/\s\(/gu)
  const pauses = [...virgules, ...parentheses].filter((i) => i >= 28).sort((a, b) => a - b)
  const liaisons = places(LIAISON).filter((i) => i >= 30)
  const fin =
    finDePhrase.find((i) => i <= TITRE_VISE) ??
    pauses.findLast((i) => i <= TITRE_VISE) ??
    [...finDePhrase, ...pauses].sort((a, b) => a - b).find((i) => i <= TITRE_MAX) ??
    (net.length <= TITRE_MAX ? net.length : liaisons.findLast((i) => i <= TITRE_MAX))
  if (fin === net.length) return net
  if (fin !== undefined) return finPropre(net.slice(0, fin))
  return `${finPropre(net.slice(0, TITRE_MAX).replace(/\s+\S*$/u, ''))}…`
}

/** « /git », « Finis tout », « Affiner le 4 » : hors de son fil, ce titre ne dit pas de quoi il s'agit. */
const tropVague = (titre: string): boolean => (titre.match(/\p{L}{2,}/gu) ?? []).length < 3

/** La phrase comprise, sans ses guillemets ; ceux qu'elle contient sont gardés. */
function phraseComprise(annonce: string): string {
  const texte = texteDeLaLectureRetenue(annonce)
  if (!texte.startsWith('«')) return texte
  let niveau = 0
  for (const [i, signe] of [...texte].entries()) {
    if (signe === '«') niveau += 1
    if (signe === '»' && --niveau === 0) return [...texte].slice(1, i).join('').trim()
  }
  return texte.slice(1).trim()
}

const DIT_RIEN =
  /^(?:(?:plus\s+)?rien\b|[^:]*:\s*rien\.?$|aucune?\b(?!.*\bsauf\b)|tout\s+(?:ce\s+que|est)\b|néant\b|—\s*$)/iu
/**
 * Ce que le constat de la carte prouve, en une nature que l'écran sait dire : une ligne de commande ou un
 * coût n'apprennent rien à qui relit son travail. Le constat entier reste joint.
 */
function natureDeLaPreuve(statut: DemandeDeLaCarte['statut'], constat: string): NatureDePreuve {
  if (statut === 'en-cours') return 'en-cours'
  if (statut === 'sans-preuve') return 'aucune'
  if (statut === 'refuse')
    return /^(?:tour arrêté|tour en échec|interrompu)/iu.test(constat) ? 'interrompue' : 'rouge'
  if (/aucun fichier écrit/iu.test(constat)) return 'reponse'
  return /\b(?:vitest|--test|npm (?:run )?test|pytest)\b/u.test(constat) ? 'tests' : 'controle'
}

/** Ajoutées par l'app à « ✅ Fait » : elles parlent de son entretien, pas du travail. */
const LIGNE_DE_L_APP = /^(?:Grow|Rendement)\s*(?:—|:)/u
/** Le panneau relit toutes les quêtes souvent : le détail entier d'un mois de fils y pèserait trop. */
const DETAIL_MAX = 280
const POINTS_FAITS_MAX = 5
const extrait = (texte: string): string => {
  const net = redigerTexte(sansMiseEnForme(texte).replace(/\s+/gu, ' ').trim())
  return net.length <= DETAIL_MAX ? net : `${net.slice(0, DETAIL_MAX).replace(/\s+\S*$/u, '')}…`
}

/** La demande telle que l'écran la cite, et telle que « Vérifier » la renvoie dans son fil. */
const demandeCitee = (d: DemandeDeLaCarte): string => extrait(d.texte ?? d.titre)

/** Un `/check` qui n'a rien rejoué, ou coupé avant la fin, n'apprend rien sur la demande qu'il vise. */
function conclut({ statut, constat }: DemandeDeLaCarte): boolean {
  const nature = natureDeLaPreuve(statut, constat)
  return nature !== 'aucune' && nature !== 'reponse' && nature !== 'interrompue'
}

const S_ADRESSE_A_TOI = /(?<![\p{L}-])(?:tu|toi|ton|ta|tes|t['’]\p{L}+)(?![\p{L}])/iu

/** Les points d'une rubrique : une puce en retrait, un titre ou un extrait de code n'en sont pas. */
function pointsDeLaRubrique(lignes: readonly string[]): string[] {
  const points: string[] = []
  let code = false
  for (const ligne of lignes) {
    if (/^\s*(?:`{3,}|~{3,})/u.test(ligne)) {
      code = !code
      continue
    }
    if (code || /^\s{2,}/u.test(ligne) || /^\s*[#>|]/u.test(ligne)) continue
    const point = sansMiseEnForme(ligne.replace(/^\s*(?:[-*+•]|\d+[.)])\s+/u, '')).trim()
    if (!/\p{L}/u.test(point) || DIT_RIEN.test(point) || recommandationDitRien(point)) continue
    points.push(point)
  }
  return points
}

/** « [80] [cumulable] Corrige… » : le message seul. `/grow` est l'entretien de l'app, pas une idée. */
function texteDeLIdee(ligne: string): string {
  const texte = ligne.replace(/^(?:\[[^\]]*\]\s*)+/u, '').trim()
  return /^\/grow\b/u.test(texte) ? '' : texte
}

const texteDuMessage = (m: MessageStockePourLaCarte): string =>
  (m.parts?.length ? texteDesParties(m.parts) : '') || (m.content ?? '')

function phraseDuTour(reponses: readonly MessageStockePourLaCarte[]): string | undefined {
  for (const reponse of reponses)
    for (const part of reponse.parts ?? [])
      if (part.kind === 'text' && part.streamId === FLUX_LECTURE_RETENUE)
        return phraseComprise(part.text)
  return undefined
}

/** Lit les réponses à la demande posée au `rang`, jusqu'au message suivant de l'utilisateur. */
export function lireLaDemande(
  messages: readonly MessageStockePourLaCarte[],
  rang: number
): LectureDeLaDemande {
  const reponses: MessageStockePourLaCarte[] = []
  for (const message of messages.slice(rang + 1)) {
    if (message.role === 'user' && !message.orientation) break
    if (message.role === 'assistant') reponses.push(message)
  }
  const compris = phraseDuTour(reponses)
  const lecture: LectureDeLaDemande = {
    ...(compris ? { compris } : {}),
    suites: null,
    fait: [],
    situation: '',
    idees: []
  }
  for (const reponse of [...reponses].reverse()) {
    const texte = texteDuMessage(reponse)
    const suites = texte ? suitesDeLaCloture(texte) : null
    if (!suites) continue
    lecture.suites = {
      reste: pointsDeLaRubrique(suites.reste),
      aToi: pointsDeLaRubrique(suites.aEclaircir)
    }
    lecture.fait = pointsDeLaRubrique(suites.fait).filter((point) => !LIGNE_DE_L_APP.test(point))
    lecture.situation = pointsDeLaRubrique(suites.maintenant).join(' ')
    lecture.idees = lireRecommandation(texte).lignesPrompt.map(texteDeLIdee).filter(Boolean)
    break
  }
  return lecture
}

interface Vecue {
  demande: DemandeDeLaCarte
  lecture: LectureDeLaDemande
  quand: number
  machine: boolean
}

const motsPorteurs = (texte: string): string[] =>
  cleDuTexte(texte)
    .split(' ')
    .filter((mot) => mot.length > 3)

/** L'étape à venir est-elle celle que la demande en cours traite ? Presque tous ses mots s'y retrouvent. */
function dejaEnCours(aVenir: string, enCours: string): boolean {
  const mots = motsPorteurs(aVenir)
  const dits = new Set(motsPorteurs(enCours))
  return mots.length > 1 && mots.filter((mot) => dits.has(mot)).length / mots.length >= 0.7
}

const texteDe = ({ demande, lecture }: Vecue): string =>
  redigerTexte(lecture.compris ?? nomDuLot(demande) ?? demande.texte ?? demande.titre)
const titreDe = (v: Vecue): string => titreCourt(texteDe(v))

/** Ce qui reste d'après la dernière clôture, daté de la réponse où chaque point est apparu. */
function etapesAVenir(vecues: readonly Vecue[]): EtapeDeQuete[] {
  let avenir = new Map<string, EtapeDeQuete>()
  let humaine: Vecue | undefined
  for (const vecue of vecues) {
    const { lecture, quand, demande } = vecue
    if (!vecue.machine) humaine = vecue
    if (!lecture.suites) continue
    const { reste, aToi } = lecture.suites
    const neuves = new Map<string, EtapeDeQuete>()
    const poser = (point: string, etat: EtatDEtape): void => {
      const cle = cleDuTexte(point)
      const texte = redigerTexte(point)
      const titre = titreCourt(texte)
      neuves.set(cle, {
        cle,
        titre,
        ...(titre === texte ? {} : { texte }),
        etat,
        quand: avenir.get(cle)?.quand ?? quand,
        conversationId: demande.conversationId,
        detail: avenir.get(cle)?.detail ?? {
          // Un message de l'app n'est pas une demande : la suite vient de celle qu'il poursuit.
          origine: titreDe(humaine ?? vecue),
          ...(lecture.situation ? { situation: extrait(lecture.situation) } : {})
        }
      })
    }
    for (const point of reste) poser(point, S_ADRESSE_A_TOI.test(point) ? 'a-toi' : 'a-faire')
    for (const point of aToi) poser(point, 'a-toi')
    avenir = neuves
  }
  return [...avenir.values()]
}

function assembler(
  cle: string,
  projet: string,
  vecues: Vecue[],
  conversation: ConversationPourLesQuetes
): Quete | null {
  vecues.sort((a, b) => (a.demande.debut ?? a.quand) - (b.demande.debut ?? b.quand))
  const humaines = vecues.filter((v) => !v.machine)
  if (!humaines.length) return null
  const derniere = vecues[vecues.length - 1]
  // Un échec que la demande suivante a repris n'est plus à reprendre : il bloquerait la quête à jamais.
  const derniereHumaine = humaines[humaines.length - 1]
  const titres = humaines.map(titreDe)
  // Un tour qui travaille encore n'a rien conclu : les idées sont celles de la dernière conclusion.
  const conclue = vecues.findLast((v) => v.lecture.suites)
  const enCours = vecues.filter((v) => v.demande.statut === 'en-cours').map(texteDe)
  const idees: IdeeDeQuete[] = (conclue?.lecture.idees ?? []).map((texte) => ({
    cle: cleDuTexte(texte),
    texte: redigerTexte(texte),
    conversationId: (conclue ?? derniere).demande.conversationId
  }))
  return {
    cle,
    titre:
      conversation.origineTitre === 'utilisateur'
        ? redigerTexte(conversation.title)
        : (titres.find((titre) => !tropVague(titre)) ?? titres[0]),
    projet,
    conversationId: derniere.demande.conversationId,
    etapes: [
      ...humaines.map((v): EtapeDeQuete => {
        const titre = titreDe(v)
        const texte = texteDe(v)
        return {
          cle: `${v.demande.conversationId}:${v.demande.messageId ?? v.demande.rang}`,
          titre,
          ...(titre === texte ? {} : { texte }),
          ...(v.demande.statut === 'refuse' && v !== derniereHumaine
            ? { etat: 'sans-preuve' as const, preuve: 'reprise' as const }
            : {
                etat: ETATS[v.demande.statut],
                preuve: natureDeLaPreuve(v.demande.statut, v.demande.constat)
              }),
          constat: v.demande.constat,
          message: cleDuTexte(v.demande.texte ?? v.demande.titre),
          quand: v.quand,
          conversationId: v.demande.conversationId,
          detail: {
            demande: demandeCitee(v.demande),
            ...(v.lecture.fait.length
              ? { fait: v.lecture.fait.slice(0, POINTS_FAITS_MAX).map(extrait) }
              : {})
          }
        }
      }),
      ...etapesAVenir(vecues).filter(
        (e) => !enCours.some((t) => dejaEnCours(e.texte ?? e.titre, t))
      )
    ],
    idees,
    derniere: Math.max(...vecues.map((v) => v.quand))
  }
}

/** Les quêtes des trente derniers jours, la plus récemment touchée d'abord. */
export async function quetesDeLaCarte(entree: {
  carte: Pick<CarteDesBesoins, 'projets'>
  conversations: readonly ConversationPourLesQuetes[]
  maintenant: number
  lire?: (conversation: ConversationPourLesQuetes, rang: number) => LectureDeLaDemande
  /** Les plans de lots du poste, du plus ancien au plus récent. */
  plans?: readonly PlanDeLots[]
}): Promise<Quete[]> {
  const { carte, conversations, maintenant, plans = [] } = entree
  const lire = entree.lire ?? ((c, rang) => lireLaDemande(c.messages, rang))
  const fils = new Map(conversations.map((c) => [c.id, c]))
  const groupes = new Map<string, { projet: string; fil: string; demandes: DemandeDeLaCarte[] }>()
  for (const projet of carte.projets) {
    if (projet.nature === 'kaizen') continue
    const ficheDuFil = new Map<string, string>()
    const posees = new Map<string, DemandeDeLaCarte[]>()
    const parHeure = [...projet.demandes].sort(
      (a, b) => (a.debut ?? 0) - (b.debut ?? 0) || a.rang - b.rang
    )
    for (const lue of parHeure) {
      // Copie : un `/check` posé plus loin y écrira son verdict, sans toucher à la carte.
      const demande = { ...lue }
      const conversation = fils.get(demande.conversationId)
      if (!conversation || conversation.enCoulisses || conversation.autoKaizen) continue
      const visee = demandeAVerifier(conversation.messages[demande.rang]?.content ?? '')
      const duFil = posees.get(conversation.id) ?? []
      if (visee !== null) {
        const cible = duFil.findLast(
          (d) => !visee || cleDuTexte(demandeCitee(d)) === cleDuTexte(visee)
        )
        if (cible && conclut(demande))
          Object.assign(cible, { statut: demande.statut, constat: demande.constat })
        continue
      }
      // La fiche s'écrit en fin de tour : d'ici là, la demande en cours poursuit la quête de son fil.
      const cle =
        demande.fiche ??
        (demande.statut === 'en-cours'
          ? (ficheDuFil.get(conversation.id) ?? conversation.id)
          : undefined)
      if (!cle) continue
      if (demande.fiche) ficheDuFil.set(conversation.id, demande.fiche)
      posees.set(conversation.id, [...duFil, demande])
      const groupe = groupes.get(cle)
      if (groupe) groupe.demandes.push(demande)
      else groupes.set(cle, { projet: projet.libelle, fil: conversation.id, demandes: [demande] })
    }
  }
  const quandDe = (d: DemandeDeLaCarte): number => d.dernierSigne ?? d.debut ?? 0
  const filsAuTravail = new Set(
    carte.projets
      .flatMap((p) => p.demandes)
      .filter((d) => d.statut === 'en-cours')
      .map((d) => d.conversationId)
  )
  const quetes: Quete[] = []
  let tranche = performance.now()
  for (const [cle, { projet, fil, demandes }] of groupes) {
    if (!demandes.some((d) => maintenant - quandDe(d) < FENETRE_DES_QUETES_MS)) continue
    // Relire un mois de réponses d'un bloc figerait la fenêtre : la main est rendue régulièrement.
    if (performance.now() - tranche > TRANCHE_MS) {
      await new Promise((reprendre) => setImmediate(reprendre))
      tranche = performance.now()
    }
    const conversation = fils.get(fil)
    if (!conversation) continue
    const vecues = demandes.map((demande): Vecue => {
      const sonFil = fils.get(demande.conversationId) ?? conversation
      return {
        demande,
        lecture: lire(sonFil, demande.rang),
        quand: quandDe(demande),
        machine: MESSAGE_DE_MACHINE.test(sonFil.messages[demande.rang]?.content ?? '')
      }
    })
    const quete = assembler(cle, projet, vecues, conversation)
    if (!quete) continue
    for (const etape of quete.etapes) {
      const suivi =
        etape.etat === 'a-faire' ? travailDejaConfie(etape, plans, filsAuTravail) : undefined
      if (suivi) etape.suivi = suivi
    }
    quetes.push(quete)
  }
  return quetes.sort((a, b) => b.derniere - a.derniere)
}

/** Le lecteur de l'app : seuls les fils qui ont bougé sont relus. */
export function creerLecteurDeDemandes(): (
  conversation: ConversationPourLesQuetes,
  rang: number
) => LectureDeLaDemande {
  const memoire = new Map<string, { signature: string; lues: Map<number, LectureDeLaDemande> }>()
  return (conversation, rang) => {
    const { messages, updatedAt } = conversation
    const signature = `${updatedAt ?? ''}:${messages.length}:${messages.at(-1)?.status ?? ''}`
    let fil = memoire.get(conversation.id)
    if (fil?.signature !== signature)
      memoire.set(conversation.id, (fil = { signature, lues: new Map() }))
    let lecture = fil.lues.get(rang)
    if (!lecture) fil.lues.set(rang, (lecture = lireLaDemande(messages, rang)))
    return lecture
  }
}
