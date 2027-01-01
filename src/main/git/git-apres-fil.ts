import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { formeDuChemin } from '../fichiers/meme-chemin'
import {
  ANCRE_DU_MODE_AUTO,
  estUnEnvoiDuModeAuto,
  type OrigineDeSaisie
} from '../../shared/envoi-du-mode-auto'
import { estComposeSansLUtilisateur } from './depot-cite-dans-le-message'
import { commitInterditDans, envoiInterditDans } from './interdiction-d-envoi'
import { lireSaisies, texteJournalise, type SaisieJournalisee } from '../store/journal-saisie'
import { refusDeclare, repondALaPersonne } from './refus-declare'
import { anciennesReprises, type MessageDuFil } from './reprises-du-fil'
import { deposerFichier, relireFichier } from '../gel/ecriture-hors-fil'
import { laPlusLarge, type InterdictionDeclaree } from '../../shared/ligne-besoin'
import type { StatutDuPlan } from '../../shared/plan-de-lots'
import type { IssueDePasse } from './git-apres-fil-sans-tour'
import type { AutoCloseReport, CommitLocal, GitRunner } from '../runs/run-autoclose'
import {
  COMMIT_INTERDIT as COMMIT_REFUSE,
  DEJA_UNE_PUBLICATION as SECOND_ENVOI,
  DEMANDE_INTROUVABLE,
  PUBLICATION_INTERDITE as PUBLICATION_REFUSEE,
  TOUR_DE_FOND,
  promptPublierLeFil,
  REGLAGE_ETEINT,
  REGLAGE_INCOMPLET
} from '../../shared/echec-publication'
import { destinationDuPush, titreDuBandeau } from './titre-bandeau-git'

/**
 * « PUBLIER SANS TAPER /git » (2026-10-30, piste du scout).
 *
 * L'ACCORD DE PUBLIER EXISTAIT DÉJÀ : « Enchaînement auto », allumé sur ce poste depuis
 * le 23/10, publie chaque tour réussi dont il PROUVE les fichiers. Un second accord « dans le profil »
 * aurait fait deux interrupteurs pour un même consentement. Ce qui manquait est la suite : dans un
 * dossier partagé, un fichier touché par un autre fil reste en attente (`exclus`), et seul un tri par
 * contenu sait le rendre à son fil. Mesuré le 30/10 : 5 `/git` tapés pour finir ces fils-là, et 3
 * surveillances « /git à la fin du tour » posées à la main qui n'ont rien
 * publié, car une surveillance tourne en lecture seule (`chat-dispatch.ts`, `readOnly: true`).
 *
 * Le bouton « Publication auto » représente les deux réglages historiques ensemble.
 * Un état partiel apparaît éteint dans le panneau Git et ne vaut donc pas accord.
 *
 * « FINI » NE SE LIT PLUS DANS `AUTOWIN_FIN_V1` (2026-11-04). Mesuré sur 7 jours :
 * 35 `/git` tapés à la main, dont 3 seulement après un tour qui avait écrit cette ligne, et UNE
 * seule publication par cet interrupteur. Presque aucun fil ne l'écrit : la consigne la réserve au
 * fil sans aucune suite, et chaque tour propose ses suites. Fini = le fil est resté CALME
 * `CALME_AVANT_PUBLICATION_MS` après la fin de son tour (`FileGitApresFil`) : un mode auto qui
 * enchaîne ses tours repousse la passe, et un seul `/git` part par pause au lieu d'un par tour.
 *
 * « VALIDÉ » ne se devine pas, il se lit :
 *   - validé = l'enchaînement n'a rien refusé pour une raison de QUALITÉ (tests, typage, secret).
 *     Il ne reste que le manque de preuve d'appartenance, le seul refus que `/git` sait lever. Ce
 *     n'est pas une preuve de vert : la consigne de `/git` exige donc de rejouer typage et tests.
 *
 * LE PASSAGE D'UN FIL EN COPIE PART AUSSI (2026-11-13). La porte fait entrer le travail d'un fil en
 * copie dans main LOCAL et ne pousse rien (`garder-un-essai.ts`, `estUnPassageDePorte`) : l'envoi
 * devait venir d'ici, mais seuls les fichiers `exclus` déclenchaient la passe. Mesuré sur 7 jours :
 * 14 `/git` tapés seuls ; 6 des 12 qui ont publié quelque chose poussaient des commits déjà sur
 * main local, le reste le plus fréquent. Le soir de la mesure, 7 commits y attendaient, dont 4
 * passages de porte, le plus ancien depuis plus d'une heure. Un rapport `committed` lance
 * donc la passe, qui pousse les commits de la branche absents du distant, après typage et tests
 * (`git-apres-fil-sans-tour.ts`).
 */

/** Fichiers laissés FAUTE DE PREUVE d'appartenance : le seul cas qu'un tri par contenu résout. */
const MOTIFS_DU_DOSSIER_PARTAGE: ReadonlySet<string> = new Set([
  'modifie-avant-le-tour',
  'touche-par-un-autre-fil',
  'autre-fil-en-cours',
  'import-hors-commit'
])

/** Une passe `/git` ou `/salvage` en cours de fin : la relancer ferait une boucle. */
const DEJA_UNE_PUBLICATION = /^\s*\/(?:git|salvage)(?:\s|$)/iu

/**
 * Une demande qui interdit de publier prime sur l'accord permanent. Vécu le 2026-10-01 :
 * « Ne publie rien : aucun commit, aucun push » a été lu comme une demande de publication.
 *
 * Une tournure par ligne. Les exclusions gardent les constats (« rien n'est poussé ») et les rappels
 * (« n'oublie pas de push ») : lus comme des interdictions, ils fermaient le fil pour toute sa vie.
 */
function interdictionDe(racines: string, noms: string): RegExp {
  const geste = String.raw`(?:git\s+)?(?:${racines})`
  // L'infinitif ou le nom, jamais le participe : « ni publié » constate, « ni publier » interdit.
  const nomme = String.raw`(?:git\s+)?(?:${noms})(?!\p{L})`
  const tournures = [
    // « ne pousse pas », « ne surtout rien publier », « ne fais ni commit ni push »
    String.raw`(?:ne\s+|n['’])(?!(?:est|sont|sera|seront|a|ai|as|ont|avait|avaient|était|étaient)\s)(?:(?:(?:surtout|pas|rien|jamais|plus)\s+){1,3}|\p{L}+\s+)?(?:ni\s+)?${geste}`,
    // « je veux pas que tu push », « ne doivent pas être publiés », « faut pas les push »
    String.raw`(?:faut|doi[ts]|doivent|devez|veux|voudrais|voulons)\s+(?:surtout\s+)?(?:pas|jamais|rien)\s+(?:(?:(?:que|tu|on|ils?|elles?|ça|ce|cela|rien|soit|soient|être|les?|la|en|y|faire|fasses?|fassent|de|du|un|une)\s+)|(?:qu|l|d)['’])*${geste}`,
    // « sans rien commiter », « sans faire un commit », « aucun push »
    String.raw`(?:sans(?:\s+(?:rien|faire|jamais|de|un|une|aucune?))*|aucune?)\s+${geste}`,
    String.raw`(?<!(?:oubli|hésit|manqu|interdi|empêch|refus)\p{L}*\s+)pas\s+(?:encore\s+)?(?:de\s+|d['’])${geste}`,
    String.raw`ni\s+(?:de\s+)?${nomme}`,
    String.raw`évite[rsz]?\s+(?:surtout\s+)?(?:de\s+|les?\s+|tout\s+)?${geste}`,
    // « Interdit : modifier un fichier, commiter, pousser » ; « interdit de » se lit dans `refus-par-defaut.ts`
    String.raw`(?<!l['’])(?:interdiction|interdits?)\s*:[^.\n]{0,160}?(?<!\p{L})${nomme}`,
    String.raw`(?:do\s+not|don['’]?t|never|without|no)\s+(?:any\s+)?${geste}`
  ]
  return new RegExp(String.raw`(?<!\p{L})(?:${tournures.join('|')})`, 'iu')
}
const PUBLICATION_INTERDITE = interdictionDe(
  'commit|push|publi|pouss',
  'commit(?:er)?|push(?:er)?|publier|publication|pousser'
)
/** « sans push » laisse entrer le travail dans la branche locale, « sans commit » non. */
const COMMIT_INTERDIT = interdictionDe('commit|publi', 'commit(?:er)?|publier|publication')

export interface TourFini {
  /** L'accord du panneau Git. */
  accord: boolean
  deFond: boolean
  /** Le dernier message de l'utilisateur. */
  demande: string
  /** Les textes qui ont lancé ce tour, écrits ou non par lui. Absent = `demande`. */
  lancePar?: readonly string[]
  /** Tous ses messages du fil : un « ne publie rien » du début vaut encore à la fin du fil. */
  demandesDuFil: readonly string[]
  /** Conservé pour les anciens appelants, jamais source d'autorisation. */
  compteRendu?: string
  /** Rapport de l'enchaînement auto ; absent = interrupteur éteint, ou rien à publier. */
  rapport: AutoCloseReport | undefined
}

export type DecisionGitApresFil =
  | {
      lancer: true
      fichiers: string[]
      /** Le passage du fil est entré dans main local sans partir : la passe pousse la branche. */
      commitsLocaux?: true
    }
  | {
      lancer: false
      raison:
        | 'accord-absent'
        | 'tour-de-fond'
        | 'deja-une-publication'
        | 'publication-interdite'
        | 'rien-a-rattraper'
        | 'pas-valide'
    }

/** Le rapport dit-il que la QUALITÉ a été refusée, plutôt que l'appartenance non prouvée ? */
function refusDeQualite(rapport: AutoCloseReport): boolean {
  const { project, exclus = [] } = rapport
  if (project.status === 'failed') return true
  if (project.status === 'skipped' && project.reason !== 'unattributed') return true
  return exclus.some((exclu) => !MOTIFS_DU_DOSSIER_PARTAGE.has(exclu.motif))
}

/**
 * Le dossier est-il le dépôt d'Autowin ? Lu dans son `package.json` : `executionWorkspace` ne le dit
 * pas, c'est un dossier que l'utilisateur peut choisir. Ne sert plus à la publication : depuis le
 * 2026-11-21, tout dépôt part vers son serveur (choix de l'utilisateur, conv-2108). Reste pour ce qui
 * n'existe que sur ce dépôt-ci (les copies de fil d'avant la racine unique).
 */
export function estDepotAutowin(dossier: string): boolean {
  try {
    const paquet = JSON.parse(readFileSync(join(dossier, 'package.json'), 'utf8')) as {
      name?: unknown
    }
    return paquet.name === 'autowin-os'
  } catch {
    return false
  }
}

/**
 * Le dossier est-il un dépôt git à sa racine ? Un `.git` s'y trouve : un dossier, ou un fichier pour une copie
 * liée (son propre arbre de travail). Un sous-dossier de dépôt n'en est pas un. Ce tri ouvre une copie de travail
 * pour n'importe quel dépôt, et l'envoi vers un serveur vaut lui aussi pour tout dépôt.
 */
// fix-ok: l'ouverture se trie sur ce test et non sur estDepotAutowin, sinon aucun autre dépôt git n'aurait de copie.
export function estUnDepotGit(dossier: string): boolean {
  return existsSync(join(dossier, '.git'))
}

/**
 * Les dépôts à ranger : celui de l'app en tête, s'il est un dépôt git, puis ceux où un fil a sa copie. Une passe du
 * ménage tourne par dépôt, car une copie ne se range que par le dépôt qui l'a ouverte. Chaque dépôt n'est rendu qu'une fois.
 */
export function depotsDesCopiesDeFil(
  fils: ReadonlyArray<{ copieDuFil?: { depot: string } }>,
  depotDeLApp: string
): string[] {
  const vus = new Map<string, string>()
  for (const depot of [depotDeLApp, ...fils.map((fil) => fil.copieDuFil?.depot)]) {
    if (!depot || !estUnDepotGit(depot)) continue
    const cle = formeDuChemin(depot)
    if (!vus.has(cle)) vus.set(cle, depot)
  }
  return [...vus.values()]
}

/** Ce que le coordinateur des plans dit d'un fil (`planDuFil`), réduit à ce qu'il faut ici. */
export interface FilDansUnPlan {
  role: 'chef' | 'enfant'
  plan: { chef: string; statut: StatutDuPlan }
}

/** Un plan dont des lots peuvent encore écrire : la passe de son chef attend sa fin. */
const PLAN_QUI_TOURNE: ReadonlySet<StatutDuPlan> = new Set([
  'attente-accord',
  'en-cours',
  'suspendu-quota'
])

/** Le fil où tourne la passe : le chef du plan pour un lot, le fil lui-même sinon. */
export function filDeLaPasse(fil: string, vu: FilDansUnPlan | undefined): string {
  return vu?.plan.chef ?? fil
}

/** Le fil est-il le chef d'un plan qui tourne encore ? Sa passe attend alors, sans rien perdre. */
export function planTourneEncore(vu: FilDansUnPlan | undefined): boolean {
  return vu?.role === 'chef' && PLAN_QUI_TOURNE.has(vu.plan.statut)
}

/** Un message du fil interdit-il de publier ? Vaut pour toute la vie du fil. */
export function publicationInterditeDans(textes: readonly string[]): boolean {
  return interditDans(textes) !== undefined
}

/** Ce que ces messages interdisent : tout commit, ou seulement l'envoi vers le distant. */
function interditDans(textes: readonly string[]): InterdictionDeclaree | undefined {
  // « sans `git push` » interdit l'envoi. La commande citée seule ne constitue pas une demande.
  const lus = textes.map((texte) =>
    horsCitations(texte.replace(/`((?:git\s+)?(?:commit|push))`/giu, '$1'))
  )
  if (lus.some((texte) => COMMIT_INTERDIT.test(texte) || commitInterditDans(texte))) return 'commit'
  return lus.some((texte) => PUBLICATION_INTERDITE.test(texte) || envoiInterditDans(texte))
    ? 'envoi'
    : undefined
}

/** La signature entière d'un envoi du mode auto (`signerLEnvoi`, chat-auto-mode.ts). La demande qu'elle
 * cite peut contenir des guillemets : sa dernière phrase la ferme mieux que le premier « » ». */
const SIGNATURE_COLLEE = /\(Mode auto — [\s\S]*?arrête la chaîne au lieu de dériver\.\)/gu
const CITATION_DE_SIGNATURE = new RegExp(ANCRE_DU_MODE_AUTO.source, 'gu')

function horsCitations(texte: string): string {
  // Garder les apostrophes de « l'envoi » et « n'oublie » : elles ne délimitent pas une citation.
  return texte
    .replace(SIGNATURE_COLLEE, ' ')
    .replace(CITATION_DE_SIGNATURE, ' ')
    .replace(/^\s*>.*$/gm, '')
    .replace(/```[\s\S]*?```|`[^`\n]*`|«[^»]*»|“[^”]*”|"[^"\n]*"/gu, ' ')
    .replace(/‘[^’\n]*’|(?<!\p{L})'[^'\n]*'(?!\p{L})/gu, ' ')
    .trim()
}

interface SourcePublication {
  autoCloseEnabled(): boolean
  gitApresFilActif(): boolean
  contextePublication?: (fil: string) => { chef?: string; deFond?: boolean }
  conversations: {
    get(fil: string): FilRelu | undefined
  }
  /** Un fil supprimé, encore dans la corbeille. Absent = la corbeille n'est pas consultée. */
  filEnCorbeille?: (fil: string) => FilRelu | undefined
}

interface FilRelu {
  messages: readonly MessageDuFil[]
}

interface ParolesDuFil {
  /** Ce que l'utilisateur a écrit : seul à interdire, et à titrer le commit. */
  humaines: string[]
  /** Tout ce qui a lancé un tour, sauf une suggestion du mode auto. Le dernier est le tour jugé. */
  tours: string[]
  /** Le refus que l'agent a compris dans un message de la personne et déclaré (`refus-declare.ts`). */
  declare?: InterdictionDeclaree
}

/** Le journal note l'origine d'un envoi depuis cette mise à jour, le 12/10/2026. */
const ORIGINES_JOURNALISEES_DEPUIS = Date.parse('2026-10-12T07:00:00Z')

/**
 * Une saisie journalisée sans origine est de la personne, même si elle colle un message du mode auto.
 * Avant `ORIGINES_JOURNALISEES_DEPUIS`, ce silence ne disait rien : la signature y reste la seule preuve
 * (1 407 envois du mode auto sans origine mesurés sur un poste, tous antérieurs).
 */
function origineDe({ texte, origine, ts }: SaisieJournalisee): OrigineDeSaisie | undefined {
  if (origine || !(ts < ORIGINES_JOURNALISEES_DEPUIS)) return origine
  return estUnEnvoiDuModeAuto(texte) ? 'mode-auto' : undefined
}

/** Ce texte dit-il quelque chose, une fois ses citations ôtées ? */
function texteDuTour(texte: string): boolean {
  const demande = horsCitations(texte)
  return (
    /[\p{L}\p{N}]/u.test(demande) && !/^(?:exemples?|ex\.?|citations?)\s*[:.]*$/iu.test(demande)
  )
}

/** `rejouees` : les saisies d'anciennes reprises, journalisées comme des frappes avant leur marquage. */
function originesDuJournal(
  fil: string,
  rejouees: ReadonlySet<SaisieJournalisee>
): {
  origines: Map<string, (OrigineDeSaisie | undefined)[]>
  humaines: string[]
  /** Les consignes envoyées pendant un tour par le mode auto : un clic automatique n'est pas la personne. */
  consignesAutomatiques: Set<string>
} {
  const origines = new Map<string, (OrigineDeSaisie | undefined)[]>()
  const humaines: string[] = []
  const consignesAutomatiques = new Set<string>()
  for (const saisie of lireSaisies(fil, undefined, Infinity)) {
    if (rejouees.has(saisie)) continue
    const { texte, voie } = saisie
    const origine = origineDe(saisie)
    // Une orientation ou une frappe sortie de l'historique reste une décision de la personne.
    if (!origine && texteDuTour(texte)) humaines.push(texte)
    // Masquée comme la clé du fil : une saisie écrite avant le masquage se retrouve aussi.
    const cle = texteJournalise(texte).trim()
    if (voie === 'orientation') {
      if (origine) consignesAutomatiques.add(cle)
      continue
    }
    const suite = origines.get(cle) ?? []
    suite.push(origine)
    origines.set(cle, suite)
  }
  return { origines, humaines, consignesAutomatiques }
}

/**
 * Le rôle `user` ne dit pas QUI a écrit. Une suggestion du mode auto ne vaut ni décision ni levée
 * d'un refus ; un texte composé par l'app ou par un agent lance un tour, mais n'interdit rien.
 */
function auteursDuFil(
  fil: string,
  historique: readonly MessageDuFil[],
  courante?: string
): Pick<ParolesDuFil, 'tours' | 'humaines'> & { humains: Set<MessageDuFil> } {
  const reprises = anciennesReprises(fil, historique)
  const { origines, humaines, consignesAutomatiques } = originesDuJournal(
    fil,
    new Set(reprises.values())
  )
  // chat_send peut envoyer un texte libre sans en-tête. beginTurn conserve l'origine sur
  // la réponse liée, y compris si un avis ou une orientation s'intercale ensuite.
  const horsChat = new Set(
    historique.flatMap((m) =>
      m.role === 'assistant' && m.parentMessageId && m.runtime && !m.runtime.ouvertDepuisLeChat
        ? [m.parentMessageId]
        : []
    )
  )
  const messages: (MessageDuFil & { automatique?: boolean })[] = historique.filter(
    (m) => m.role === 'user'
  )
  if (courante && messages.findLast((m) => !m.orientation)?.content.trim() !== courante.trim())
    messages.push({ role: 'user', content: courante, automatique: true })
  // L'historique peut être tronqué à gauche. Apparier depuis la fin, une occurrence à la fois.
  const tours: string[] = []
  const horsJournal: string[] = []
  const humains = new Set<MessageDuFil>()
  for (const message of messages.reverse()) {
    const { content, automatique, messageId } = message
    // Le journal garde le texte masqué : la clé se lit sous la même forme.
    const cle = texteJournalise(content).trim()
    // Sans saisie pour dire qui a écrit, la signature du mode auto est la seule preuve d'auteur.
    const signe = estUnEnvoiDuModeAuto(content)
    if (automatique || reprises.has(message) || (messageId && horsChat.has(messageId))) {
      if (!signe && texteDuTour(content)) tours.push(content)
      continue
    }
    // Donnée pendant un tour : elle n'en lance aucun, et ne consomme pas la saisie d'un texte identique.
    if (message.orientation) {
      if (signe || estComposeSansLUtilisateur(content)) continue
      if (!consignesAutomatiques.has(cle)) humains.add(message)
      if (texteDuTour(content)) horsJournal.push(content)
      continue
    }
    const suite = origines.get(cle)
    const connue = Boolean(suite?.length)
    const origine = suite?.pop()
    if (connue ? !origine : !signe && !estComposeSansLUtilisateur(content)) humains.add(message)
    if (origine === 'mode-auto' || (signe && !connue) || !texteDuTour(content)) continue
    tours.push(content)
    if (!connue && !estComposeSansLUtilisateur(content)) horsJournal.push(content)
  }
  return { tours: tours.reverse(), humaines: [...horsJournal.reverse(), ...humaines], humains }
}

/** La relance avant le départ et le refus à la publication doivent reconnaître le même auteur. */
export function tourDeLaPersonne(os: SourcePublication, fil: string, tour: string): boolean {
  const historique = os.conversations.get(fil)?.messages
  if (!historique) return false
  const rang = historique.findIndex((m) => m.role === 'assistant' && m.turnId === tour)
  return rang >= 0 && repondALaPersonne(historique, rang, auteursDuFil(fil, historique).humains)
}

function parolesDuFil(
  fil: string,
  historique: readonly MessageDuFil[] | undefined,
  courante?: string
): ParolesDuFil {
  if (!historique) return { humaines: [], tours: [] }
  const { tours, humaines, humains } = auteursDuFil(fil, historique, courante)
  return { tours, humaines, declare: refusDeclare(historique, humains) }
}

type Motif = Exclude<
  Extract<DecisionGitApresFil, { lancer: false }>['raison'],
  'rien-a-rattraper' | 'pas-valide'
>

/**
 * Un texte composé par l'app ou par un agent est écarté ici aussi : la passe de fin de fil appelle
 * cette décision sans passer par `parolesDuFil`, et il n'interdit rien au nom de l'utilisateur.
 */
function motifDeRefus(
  tour: Omit<TourFini, 'rapport'>,
  interdit = publicationInterditeDans(
    [tour.demande, ...tour.demandesDuFil].filter((texte) => !estComposeSansLUtilisateur(texte))
  )
): Motif | undefined {
  if (interdit) return 'publication-interdite'
  if (!tour.accord) return 'accord-absent'
  if (tour.deFond) return 'tour-de-fond'
  const lancePar = tour.lancePar ?? [tour.demande]
  if (lancePar.some((texte) => DEJA_UNE_PUBLICATION.test(horsCitations(texte))))
    return 'deja-une-publication'
  return undefined
}

/** Sans point final : la phrase du fil (`phraseDuRefus`) le pose. */
const explication: Record<Exclude<Motif, 'accord-absent'>, string> = {
  'publication-interdite': PUBLICATION_REFUSEE,
  'tour-de-fond': TOUR_DE_FOND,
  'deja-une-publication': SECOND_ENVOI
}

/** L'accord manque : le réglage d'abord (l'utilisateur peut l'activer), sinon personne n'a rien demandé. */
function accordAbsent(os: SourcePublication): string {
  const [enchainement, apresFil] = [os.autoCloseEnabled(), os.gitApresFilActif()]
  if (enchainement && apresFil) return DEMANDE_INTROUVABLE
  return enchainement || apresFil ? REGLAGE_INCOMPLET : REGLAGE_ETEINT
}

export interface AutorisationDuFil {
  demande: string
  demandesDuFil: string[]
  lancePar: string[]
  /** Pourquoi rien ne part vers le distant. Absent = l'envoi est permis. */
  refus?: string
  /** Pourquoi rien n'entre non plus dans la branche locale. Un « sans push » seul ne le pose pas. */
  refusLocal?: string
  /** L'interdiction de l'utilisateur, lue dans ses mots ou déclarée par l'agent, réglages mis à part. */
  interdit?: InterdictionDeclaree
}

/**
 * Relire au départ, après toute attente et pour chaque origine d'une passe groupée. `demande` est le
 * texte du tour jugé ; sans lui, c'est le travail déjà fait du fil qui est jugé (ses commits, sa copie),
 * et un « /git » passé n'y retient rien.
 */
export function autorisationDuFil(
  os: SourcePublication,
  fil: string,
  options: { demande?: string; deFond?: boolean } = {}
): AutorisationDuFil {
  const contexte = os.contextePublication?.(fil)
  // Supprimer un fil ne retire ni son accord ni ses interdictions : il se relit alors dans la corbeille.
  const messagesDe = (id: string): readonly MessageDuFil[] | undefined =>
    (os.conversations.get(id) ?? os.filEnCorbeille?.(id))?.messages
  const locales = parolesDuFil(fil, messagesDe(fil), options.demande)
  const idChef = contexte?.chef
  // Le texte de mission d'un lot est rédigé par le modèle, la demande vient du chef.
  const chef = idChef && idChef !== fil ? parolesDuFil(idChef, messagesDe(idChef)) : undefined
  const { humaines } = chef ?? locales
  const demandesDuFil = [...(chef?.humaines ?? []), ...locales.humaines]
  const lancePar =
    options.demande === undefined ? [] : [chef?.tours.at(-1) ?? '', locales.tours.at(-1) ?? '']
  const demande = humaines.at(-1) ?? ''
  const tour = {
    accord: os.autoCloseEnabled() && os.gitApresFilActif() && humaines.length > 0,
    deFond: options.deFond === true || contexte?.deFond === true,
    demande,
    demandesDuFil,
    lancePar
  }
  const interdit = laPlusLarge(interditDans(demandesDuFil), locales.declare, chef?.declare)
  const refus = motifDeRefus(tour, interdit !== undefined)
  const refusLocal = motifDeRefus(tour, interdit === 'commit')
  const dire = (motif: Motif): string =>
    motif === 'accord-absent' ? accordAbsent(os) : explication[motif]
  return {
    demande,
    demandesDuFil,
    lancePar,
    ...(refus ? { refus: dire(refus) } : {}),
    ...(refusLocal ? { refusLocal: interdit === 'commit' ? COMMIT_REFUSE : dire(refusLocal) } : {}),
    ...(interdit ? { interdit } : {})
  }
}

/**
 * Les fusions écrites sans main humaine : fin d'un run (`Merge commit '<sha>' into HEAD`, ou sans
 * « into » quand git fusionne sur `main`), avance de la branche (`Merge branch '…'`, `Merge
 * remote-tracking branch 'origin/…'`) et rattachement après un rejeu (`Merge origin/…`, `run-autoclose.ts`).
 */
const FUSION_AUTOMATIQUE =
  /^Merge (?:commit '[0-9a-f]+'(?: into |$)|remote-tracking branch 'origin\/[^']+'(?: into |$)|branch '[^']+'|origin\/)/u

/** Le fil appartient-il à un plan qui tourne encore, comme chef ou comme lot ? */
export function planEnCoursDuFil(vu: FilDansUnPlan | undefined): boolean {
  return vu !== undefined && PLAN_QUI_TOURNE.has(vu.plan.statut)
}

/** Le run dont l'app a posé le commit (`agent <run>` ou `agent <run>: résumé`), sinon rien. */
export const runDuCommit = (sujet: string): string | undefined =>
  /^agent ([^\s:]+)/u.exec(sujet.trim())?.[1]

/**
 * Les fils qu'un commit de la branche locale nomme : la ligne `Porte: conv-N` d'un passage de
 * porte, sinon les `(conv-N)` de son sujet (convention des commits du dépôt), sinon le fil du run
 * qui l'a fait (`agent <run>` ou `agent <run>: résumé`, `worktree-manager-outils.ts`). Vide : un
 * commit que rien ne rattache à un fil — un commit de l'utilisateur, par exemple.
 */
export function filsDuCommit(
  commit: Pick<CommitLocal, 'sujet' | 'porte'>,
  filDuRun: (run: string) => string | undefined
): string[] {
  if (commit.porte)
    return [
      ...new Set(
        commit.porte
          .split(',')
          .map((fil) => fil.trim())
          .filter(Boolean)
      )
    ]
  const nommes = [...commit.sujet.matchAll(/\((conv-\d+)\)/gu)].map((m) => m[1]!)
  if (nommes.length) return [...new Set(nommes)]
  const run = runDuCommit(commit.sujet)
  const fil = run ? filDuRun(run) : undefined
  return fil ? [fil] : []
}

/**
 * CE QUE LA PASSE FAIT D'UN COMMIT RESTÉ SUR LA BRANCHE LOCALE. Pousser la branche emporte tous ses
 * commits, pas seulement ceux du fil de la passe :
 *  - `non` : aucun fil ne le réclame, ou son fil interdit de publier — seul un tri humain tranche,
 *    et rien de la branche ne part ;
 *  - `plus-tard` : son fil est dans un plan qui tourne encore — le plan part en une passe à sa fin
 *    (`filOccupe`), la branche attend cette passe-là ;
 *  - `oui` : il peut partir.
 * Une fusion de la forme que git ou l'app écrivent seuls (`FUSION_AUTOMATIQUE`) n'est pas classée :
 * les commits qu'elle apporte sont dans la plage, et le sont chacun. Toute autre fusion se classe
 * comme un commit : elle a pu être écrite à la main, résolution de conflit comprise.
 */
export function classerCommitLocal(
  commit: CommitLocal,
  deps: {
    filDuRun: (run: string) => string | undefined
    publiable: (fil: string) => boolean
    planEnCours: (fil: string) => boolean
  }
): 'oui' | 'plus-tard' | 'non' {
  if (commit.parents > 1 && FUSION_AUTOMATIQUE.test(commit.sujet)) return 'oui'
  const fils = filsDuCommit(commit, deps.filDuRun)
  if (!fils.length || fils.some((fil) => !deps.publiable(fil))) return 'non'
  return fils.some((fil) => deps.planEnCours(fil)) ? 'plus-tard' : 'oui'
}

/**
 * LE FIL OÙ RELANCER LA PASSE DES COMMITS RESTÉS SUR LA BRANCHE LOCALE, après un redémarrage. La file
 * vit en mémoire : un redémarrage la vide avant le calme de la passe, et seul le passage de porte d'un
 * AUTRE fil poussait ensuite ces commits. Le plus récent d'abord (`git log` les rend ainsi) : la passe
 * s'annonce dans le fil qui vient d'écrire. Un fil que l'app ne connaît plus ne peut ni attendre son
 * calme ni recevoir le bandeau : il est sauté. Aucun fil connu → `undefined`, la passe ne part pas.
 */
export function filDesCommitsLocaux(
  commits: readonly CommitLocal[],
  deps: { filDuRun: (run: string) => string | undefined; connu: (fil: string) => boolean }
): string | undefined {
  for (const commit of commits) {
    if (commit.parents > 1 && FUSION_AUTOMATIQUE.test(commit.sujet)) continue
    const fil = filsDuCommit(commit, deps.filDuRun).find(deps.connu)
    if (fil) return fil
  }
  return undefined
}

/**
 * La condition de déclenchement, entière, sans effet de bord.
 *
 * LES FILS DE PLAN NE SONT PLUS ÉCARTÉS : leur travail est rendu au fil CHEF par
 * l'appelant (`ipc/chat.ts`), et la passe attend que le plan ne tourne plus (`filOccupe`). Un lot
 * n'est donc jamais interrompu, et le plan entier part en une passe, à sa fin.
 */
export function decisionGitApresFil(tour: TourFini): DecisionGitApresFil {
  const raison = motifDeRefus(tour)
  if (raison) return { lancer: false, raison }
  // Le tour est refusé, mais la demande d'avant est entrée : son commit part, les fichiers refusés non.
  if (tour.rapport?.demandeEntree) return { lancer: true, fichiers: [], commitsLocaux: true }
  const fichiers = tour.rapport?.exclus?.map((exclu) => exclu.path) ?? []
  // `committed` n'a qu'une source dans un tour de chat : la porte, qui ne pousse jamais.
  const commitsLocaux = tour.rapport?.project.status === 'committed'
  if (!tour.rapport || (fichiers.length === 0 && !commitsLocaux))
    return { lancer: false, raison: 'rien-a-rattraper' }
  if (refusDeQualite(tour.rapport)) return { lancer: false, raison: 'pas-valide' }
  return { lancer: true, fichiers, ...(commitsLocaux ? { commitsLocaux: true as const } : {}) }
}

/**
 * UN TRAVAIL D'AGENT FINI RESTÉ HORS DE LA BRANCHE : copie de travail isolée ou branche
 * de secours d'un run, celui du bandeau « 1 travail terminé n'a jamais été publié ». Le 04/11, 8 des
 * `/git` tapés à la main visaient ces travaux-là (« trie les 25 copies de travail »).
 */
export interface TravailDAgent {
  agentId: string
  fichiers: string[]
  date?: string
}

/**
 * Les travaux d'agents à publier, rangés par fil qui a lancé le run. Écartés : un travail sans fil
 * connu (aucune passe ne saurait où se dire), un fil où publier seul n'est pas permis, et un travail
 * DÉJÀ TENTÉ — une passe qui n'a pas pu le reprendre (ascendance rompue, tests rouges) ne doit pas
 * coûter un tour du modèle à chaque fin de run. Il reste alors au bandeau, pour l'humain.
 */
export function travauxParFil(entree: {
  travaux: ReadonlyArray<TravailDAgent & { conversationId?: string }>
  dejaTentes: ReadonlySet<string>
  publiable: (fil: string) => boolean
}): Map<string, TravailDAgent[]> {
  const parFil = new Map<string, TravailDAgent[]>()
  for (const { conversationId: fil, ...travail } of entree.travaux) {
    if (!fil || entree.dejaTentes.has(travail.agentId) || !entree.publiable(fil)) continue
    parFil.set(fil, [...(parFil.get(fil) ?? []), travail])
  }
  return parFil
}

const echapper = (texte: string): string =>
  texte.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** Au-delà, la note renvoie au journal au lieu de tout recopier. */
const MOTIFS_CITES = 12

/** Les lignes que la note affiche : les `MOTIFS_CITES` premiers motifs. */
const lignesDeLaNote = (motifs: readonly string[]): string[] =>
  motifs.slice(0, MOTIFS_CITES).map((motif) => `<div>· ${echapper(motif)}</div>`)

/**
 * UNE NOTE DÉJÀ AFFICHÉE NE REVIENT PAS. Une passe repart à chaque fin de tour du fil et à chaque
 * redémarrage de l'app (rattrapage des commits restés sur main local) : tant que personne n'a trié,
 * elle retrouve les mêmes motifs. Relevé du 18/11 : la même note, au caractère près, deux fois de suite
 * dans un fil. La note revient dès qu'une ligne qu'elle afficherait est nouvelle dans CE fil, et dit
 * alors tout ce qui reste à trier. Même règle que le rail publié (`blocDuTour`) : on lit le fil.
 */
export function noteATrierNouvelle(
  conversationId: string,
  motifs: readonly string[],
  contenusDuFil: readonly string[]
): string | undefined {
  const dejaMontree = (ligne: string): boolean =>
    contenusDuFil.some((contenu) => contenu.includes(ligne))
  if (lignesDeLaNote(motifs).every(dejaMontree)) return undefined
  return noteATrier(conversationId, motifs)
}

/**
 * LA NOTE QUAND RIEN NE PEUT PARTIR SEUL : ce qui reste à trier, et un bouton `/git` que
 * l'utilisateur clique LUI-MÊME. Avant, la passe envoyait ce `/git` dans le fil à sa place ; il l'a
 * refusé (« je veux pas que ça envoie un message à ma place »). Le tri part donc d'abord en un tour signé
 * par Autowin (`trierSeul`) : la note ne reste que pour ce que ce tour n'a pas pu régler.
 *
 * ELLE NE PARLE QUE DES CHANGEMENTS QU'ELLE LISTE : un commit du même fil peut partir à côté (la
 * publication du tour, ou le travail d'agent de cette passe). « GIT : rien publié » posé près d'un
 * « 1 commit et push réussi » faisait deux blocs qui se contredisaient.
 */
export function noteATrier(conversationId: string, motifs: readonly string[]): string {
  const lignes = lignesDeLaNote(motifs)
  return [
    '```html-render',
    '<style>.awp-git{display:inline-block;margin-top:6px;color:inherit;font-weight:600;text-decoration:none;cursor:pointer}</style>',
    '<div class="aw-kicker">GIT : reste à trier</div>',
    `<div><b>Pas publiés</b> : ces changements demandent un <b>tri par contenu</b>.</div>`,
    ...lignes,
    ...(motifs.length > MOTIFS_CITES
      ? [`<div class="aw-discret">… et ${motifs.length - MOTIFS_CITES} autres.</div>`]
      : []),
    `<a class="aw-chip awp-git" href="#autowin-prompt">${promptPublierLeFil(conversationId)}</a>`,
    '```'
  ].join('\n')
}

export interface CommitPublie {
  sha: string
  sujet: string
}

/** Au-delà, le libellé dépasserait `LONGUEUR_MAX_PROMPT` (300) et le fil ignorerait le bouton. */
const COMMITS_DANS_LE_BOUTON = 25

/**
 * RAIL COMPACT (/draft « 1 · Compact rail ») : un trait vertical, une LIGNE par étape —
 * Commit, Push, Annuler —, et la ligne elle-même se déplie sur le sujet complet et sa commande.
 * Trait de 3 px et points de 10 px : les réglages choisis par l'utilisateur dans le /draft.
 * Points et trait sont des `background-image` : le thème clair force `background-color` sur toute
 * page du fil (theme-modes.css), pas l'image.
 */
const STYLE_DU_RAIL = [
  '.awp-rail{display:flex;flex-direction:column;margin-top:4px}',
  '.awp-et{display:flex;gap:10px;min-width:0}',
  '.awp-col{display:flex;flex-direction:column;align-items:center;flex:none;width:14px;padding-top:5px}',
  '.awp-pt{flex:none;width:10px;height:10px;border-radius:50%;background-image:linear-gradient(var(--ok),var(--ok))}',
  '.awp-vide{background-image:none;box-shadow:inset 0 0 0 1.5px var(--text-dim)}',
  '.awp-trait{flex:1;width:3px;margin-top:3px;border-radius:2px;background-image:linear-gradient(color-mix(in srgb,var(--gold-doux) 70%,transparent),color-mix(in srgb,var(--gold-doux) 70%,transparent))}',
  '.awp-corps{flex:1;min-width:0;padding-bottom:6px}',
  '.awp-corps>summary,.awp-ligne{display:flex;align-items:baseline;gap:8px;min-width:0}',
  '.awp-corps>summary{list-style:none;cursor:pointer}',
  '.awp-coupe{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
  '.awp-sha{flex:none;white-space:nowrap}',
  '.awp-fl{flex:none;font-family:var(--mono);font-size:11px}',
  '.awp-corps[open]>summary .awp-fl{color:var(--gold-clair)}',
  '.awp-plie{display:flex;flex-direction:column;gap:4px;margin-top:4px}',
  '.awp-shell{margin:0;font-family:var(--mono);font-size:11.5px;line-height:1.45;white-space:pre-wrap;word-break:break-all;color:var(--text-dim)}',
  // Sans `color:inherit`, le lien sort dans le bleu par défaut du navigateur, illisible sur fond sombre.
  '.awp-annuler{display:inline-block;color:inherit;font-weight:600;text-decoration:none;cursor:pointer;border-style:dashed}'
].join('')

const OK = '<span class="aw-ok">ok</span>'
const DETAILS = '<span class="aw-discret awp-fl">détails ▸</span>'
const shaPuce = (sha: string): string => `<span class="aw-chip awp-sha">${echapper(sha)}</span>`

/** Une étape du rail : le point (plein, ou creux pour l'annulation) et la ligne, pliée ou non. */
function etapeDuRail(entete: string, plie: readonly string[], fin = false): string {
  const colonne = `<div class="awp-col"><span class="awp-pt${fin ? ' awp-vide' : ''}"></span>${fin ? '' : '<span class="awp-trait"></span>'}</div>`
  const corps = plie.length
    ? `<details class="awp-corps"><summary>${entete}${DETAILS}</summary><div class="awp-plie">${plie.join('')}</div></details>`
    : `<div class="awp-corps"><div class="awp-ligne">${entete}</div></div>`
  return `<div class="awp-et">${colonne}${corps}</div>`
}

/**
 * La note « publié » posée dans le fil, avec son bouton d'annulation. Le fil envoie le LIBELLÉ du
 * lien (`bouton-prompt-html.ts`) : ce qui sera annulé est écrit sur le bouton, et l'annulation est
 * un tour ordinaire, demandé par un clic. Un `git revert` direct depuis l'app buterait sur un arbre
 * partagé plein du travail des autres fils.
 */
export function bandeauPublie(
  commits: readonly CommitPublie[],
  lignesShell: readonly string[] = [],
  notes: readonly string[] = []
): string {
  const n = commits.length
  const cites = commits.slice(0, COMMITS_DANS_LE_BOUTON)
  // Une ligne qui pousse va sous Push ; tout le reste (lint, add, commit) sous Commit.
  const pousse = (ligne: string): boolean => /\bgit\s+push\b/.test(ligne)
  const shell = (ligne: string): string => `<pre class="awp-shell">${echapper(ligne)}</pre>`
  const destination = destinationDuPush(lignesShell)

  const enteteCommit =
    n === 1
      ? `<b>Commit</b>${shaPuce(cites[0]!.sha)}<span class="aw-discret awp-coupe">${echapper(cites[0]!.sujet)}</span>${OK}`
      : `<b>Commit</b><b class="aw-chiffre">${n} commits</b><span class="aw-discret awp-coupe">${echapper(cites.map((c) => c.sujet).join(' · '))}</span>${OK}`
  const plieCommit = [
    ...cites.map((c) => `<div>${shaPuce(c.sha)} ${echapper(c.sujet)}</div>`),
    ...(lignesShell.length
      ? lignesShell.filter((ligne) => !pousse(ligne)).map(shell)
      : ['<div class="aw-discret">Commande du shell non retrouvée dans le journal du tour.</div>'])
  ]
  // Sans ligne de push lue, les commits sont « en ligne » (lus sur l'amont), sans destination inventée.
  const entetePush = `<b>Push</b><span class="aw-discret awp-coupe">${destination ? `vers ${echapper(destination.replace(' ', '/'))}` : 'en ligne'}</span>${OK}`
  const annuler =
    n <= COMMITS_DANS_LE_BOUTON
      ? `<a class="aw-chip awp-annuler" href="#autowin-prompt">Annuler la publication (git revert ${commits.map((c) => c.sha).join(' ')}, puis push)</a>`
      : `<div class="aw-discret">Commits trop nombreux pour un bouton : demande leur annulation dans le fil.</div>`
  return [
    '```html-render',
    `<style>${STYLE_DU_RAIL}</style>`,
    // Titre = statut, « 1 commit et push origin main réussi ».
    `<div class="aw-kicker">${echapper(titreDuBandeau(n, lignesShell))}</div>`,
    // Ce que la passe sans tour n'a pas pu prouver (tests non joués, message de secours) : dit, pas tu.
    ...notes.map((note) => `<div class="aw-attention">${echapper(note)}</div>`),
    `<div class="awp-rail">${[
      etapeDuRail(enteteCommit, plieCommit),
      etapeDuRail(entetePush, lignesShell.filter(pousse).map(shell)),
      etapeDuRail(annuler, [], true)
    ].join('')}</div>`,
    '```'
  ].join('\n')
}

/**
 * Une commande qui commite ou pousse, pas une qui lit (`git log`, `git show`, `git status`).
 * `publier-isole.ps1` compte LANCÉ par PowerShell : une lecture qui le nomme (
 * `git hash-object scripts/publier-isole.ps1`) n'a rien publié.
 */
const ECRIT_DANS_GIT =
  /\bgit\s+(?:-C\s+\S+\s+)?(?:commit|push)\b|\b(?:powershell|pwsh)(?:\.exe)?\b[^;|&\n]*publier-isole\.ps1/i

/** Les commandes du tour qui commitent ou poussent, lues dans son journal d'actions (`Bash · …`). */
export function lignesGitDuTour(actionsLog: readonly string[]): string[] {
  return actionsLog.flatMap((ligne) => {
    const commande = /^Bash\s*·\s*(.+)$/s.exec(ligne)?.[1]?.trim()
    return commande && ECRIT_DANS_GIT.test(commande) ? [commande] : []
  })
}

/**
 * LE RAIL À CHAQUE PUBLICATION D'UN TOUR (« le style du bloc qu'on a drafté s'applique
 * jamais »). Seules la passe `/git` sans tour et la clôture d'un run posaient le bloc. Mesuré le
 * 05/11 : 136 commits sur main depuis la veille pour une douzaine de blocs, tous à l'ancien affichage.
 * Les autres partaient du fil lui-même (`publier-isole.ps1`, `git push` dans son tour) ou de
 * l'enchaînement auto du chat, sans un mot dans le fil.
 *
 * `commits` : ceux du fil arrivés en amont pendant le tour, enchaînement compris (`commitsPublies`).
 * Un commit déjà montré par un bloc (sa puce sha) ne revient pas ; le citer en prose ne compte pas.
 * La ligne de l'enchaînement auto est celle qu'envoie `run-autoclose.ts` (push direct de son commit,
 * le plus récent du fil puisqu'il part après le tour), comme dans `annonce-commit-local.ts`.
 */
export function blocDuTour(entree: {
  commits: readonly CommitPublie[]
  actionsLog: readonly string[]
  rapport: AutoCloseReport | undefined
  contenusDuFil: readonly string[]
}): string | undefined {
  const montre = (sha: string): boolean =>
    entree.contenusDuFil.some((contenu) => contenu.includes(`awp-sha">${echapper(sha)}</span>`))
  const nouveaux = entree.commits.filter((commit) => !montre(commit.sha))
  if (!nouveaux.length) return undefined
  const lignes = lignesGitDuTour(entree.actionsLog)
  const projet = entree.rapport?.project
  if (projet?.status === 'pushed' && projet.mode === 'direct')
    lignes.push(`ALLOW_MAIN_PUSH=1 git push origin ${nouveaux[0]!.sha}:refs/heads/${projet.branch}`)
  return bandeauPublie(nouveaux, lignes)
}

/** Le SHA de l'amont de la branche courante ; `undefined` sans amont : la passe ne tombe pas. */
export async function lireAmont(runGit: GitRunner, dossier: string): Promise<string | undefined> {
  try {
    return (await runGit(['rev-parse', '@{u}'], dossier)).trim() || undefined
  } catch {
    return undefined
  }
}

/**
 * Les commits de CE fil (ou de ces fils : les lots d'un plan) arrivés en amont depuis `depuis`, du
 * plus récent au plus ancien : l'ordre d'un `git revert`. Lus sur `@{u}` et non sur HEAD : un commit
 * resté local n'est pas « publié ». La parenthèse fermante du motif empêche `conv-9` d'attraper
 * `conv-99` ; plusieurs `--grep` se cumulent en « ou ».
 */
export async function commitsPublies(
  runGit: GitRunner,
  dossier: string,
  depuis: string,
  fils: string | readonly string[]
): Promise<CommitPublie[]> {
  const motifs = (typeof fils === 'string' ? [fils] : fils).map((fil) => `--grep=(${fil})`)
  const sortie = await runGit(
    ['log', '--abbrev=8', '--format=%h%x09%s', '--fixed-strings', ...motifs, `${depuis}..@{u}`],
    dossier
  )
  return sortie
    .split('\n')
    .map((ligne) => ligne.trim())
    .filter(Boolean)
    .map((ligne) => {
      const [sha = '', ...sujet] = ligne.split('\t')
      return { sha, sujet: sujet.join('\t') }
    })
}

/** Ce que la passe confie à l'app (`git-apres-fil-sans-tour.ts`). */
export interface PasseGit {
  fichiers: string[]
  /** Le fil de la passe, plus les lots du plan quand il en est le chef. */
  fils: string[]
  travaux: TravailDAgent[]
  /** Un passage de porte est entré dans main local : pousser les commits absents du distant. */
  commitsLocaux?: true
}

export interface DepsGitApresFil {
  /**
   * Publie SANS tour de modèle ni message dans le fil : seul le message de commit part
   * au petit modèle d'Agent Studio.
   */
  publier(conversationId: string, passe: PasseGit): Promise<IssueDePasse>
  filOccupe(conversationId: string): boolean
  lireAmont(conversationId: string): Promise<string | undefined>
  /** `fils` : le fil de la passe, plus les lots du plan quand il en est le chef. */
  commitsDepuis(
    conversationId: string,
    depuis: string,
    fils: readonly string[]
  ): Promise<CommitPublie[]>
  annoncer(conversationId: string, contenu: string): void
  /** Confie ce qui reste à trier à un tour de l'app ; `false` = rien n'est parti, la note le dit. */
  trierSeul?(conversationId: string, motifs: readonly string[]): boolean
  /** Le texte des messages du fil : une note qu'il affiche déjà n'est pas reposée (`noteATrierNouvelle`). */
  contenusDuFil(conversationId: string): readonly string[]
  /**
   * Les travaux d'agents encore hors de la branche, relus au départ de la passe : la liste s'empile
   * pendant tout un plan, et la plupart y sont entrés entre-temps.
   */
  travauxEncoreDehors?(): Promise<ReadonlySet<string>>
  /** Juste avant la passe : ces travaux d'agents ne seront plus reproposés (voir `travauxParFil`). */
  noterTravauxTentes?(agentIds: readonly string[]): void
  journal?(message: string, detail?: unknown): void
}

/** Ce qui attend la passe d'un fil. */
interface EnAttente {
  fichiers: Set<string>
  fils: Set<string>
  travaux: Map<string, TravailDAgent>
  commitsLocaux: boolean
}

/**
 * Le calme qui vaut « fini ». Un mode auto enchaîne ses tours en quelques secondes ; un
 * humain qui lit la réponse puis répond reste souvent sous trois minutes. Au-delà, le fil est posé.
 */
export const CALME_AVANT_PUBLICATION_MS = 3 * 60_000

/**
 * UNE PASSE À LA FOIS, tous fils confondus : deux `/git` simultanés dans le même dossier se marchent
 * dessus (index, push, réalignement de l'arbre). La file vit en mémoire : un redémarrage la vide sans
 * rien perdre, le travail attend dans l'arbre comme avant, et le tour suivant du fil le reproposera.
 *
 * CHAQUE FIL ATTEND SON CALME : chaque fin de tour relance son minuteur, et un fil occupé
 * quand le minuteur sonne est ATTENDU, pas sauté — avant, ses fichiers sortaient de la file, et seul
 * un `/git` tapé à la main les rattrapait.
 */
export class FileGitApresFil {
  readonly #deps: DepsGitApresFil
  readonly #calmeMs: number
  readonly #attente = new Map<string, EnAttente>()
  readonly #minuteurs = new Map<string, ReturnType<typeof setTimeout>>()
  readonly #prets: string[] = []
  #occupee = false

  constructor(deps: DepsGitApresFil, options: { calmeMs?: number } = {}) {
    this.#deps = deps
    this.#calmeMs = options.calmeMs ?? CALME_AVANT_PUBLICATION_MS
  }

  /**
   * `conversationId` est le fil où la passe tournera ; `origine` celui qui a écrit les fichiers — un
   * lot, quand la passe tourne dans le chef de son plan.
   */
  ajouter(
    conversationId: string,
    fichiers: readonly string[],
    origine = conversationId,
    options: { commitsLocaux?: boolean } = {}
  ): void {
    const entree = this.#entree(conversationId)
    for (const fichier of fichiers) entree.fichiers.add(fichier)
    entree.fils.add(origine)
    if (options.commitsLocaux) entree.commitsLocaux = true
    this.#armer(conversationId)
  }

  /** Les travaux d'agents finis d'un fil, restés hors de la branche. */
  ajouterTravaux(
    conversationId: string,
    travaux: readonly TravailDAgent[],
    origine = conversationId
  ): void {
    if (!travaux.length) return
    const entree = this.#entree(conversationId)
    for (const travail of travaux) entree.travaux.set(travail.agentId, travail)
    entree.fils.add(origine)
    this.#armer(conversationId)
  }

  #entree(fil: string): EnAttente {
    let entree = this.#attente.get(fil)
    if (!entree) {
      entree = {
        fichiers: new Set(),
        fils: new Set([fil]),
        travaux: new Map(),
        commitsLocaux: false
      }
      this.#attente.set(fil, entree)
    }
    return entree
  }

  /** Relance l'attente du calme : le fil vient de bouger, sa passe repart de zéro. */
  #armer(fil: string): void {
    clearTimeout(this.#minuteurs.get(fil))
    const minuteur = setTimeout(() => this.#calme(fil), this.#calmeMs)
    // Une attente de publication ne doit pas retenir la fermeture du processus.
    minuteur.unref?.()
    this.#minuteurs.set(fil, minuteur)
  }

  #calme(fil: string): void {
    this.#minuteurs.delete(fil)
    if (this.#deps.filOccupe(fil)) {
      this.#armer(fil)
      return
    }
    if (!this.#prets.includes(fil)) this.#prets.push(fil)
    void this.#suivant()
  }

  async #suivant(): Promise<void> {
    if (this.#occupee) return
    const fil = this.#prets.shift()
    if (!fil) return
    const entree = this.#attente.get(fil)
    if (!entree) {
      await this.#suivant()
      return
    }
    this.#attente.delete(fil)
    this.#occupee = true
    try {
      await this.#publier(fil, entree)
    } catch (erreur) {
      // Une passe ratée ne perd rien : le travail reste dans l'arbre, et la suivante doit partir.
      this.#deps.journal?.(`passe impossible pour ${fil}`, erreur)
    } finally {
      this.#occupee = false
      void this.#suivant()
    }
  }

  async #travauxARendre(fil: string, entree: EnAttente): Promise<TravailDAgent[]> {
    const travaux = [...entree.travaux.values()]
    if (!travaux.length || !this.#deps.travauxEncoreDehors) return travaux
    try {
      const dehors = await this.#deps.travauxEncoreDehors()
      return travaux.filter((travail) => dehors.has(travail.agentId))
    } catch (erreur) {
      // Sans relecture, mieux vaut un tri de trop qu'un travail oublié.
      this.#deps.journal?.(`travaux d’agents non relus pour ${fil}`, erreur)
      return travaux
    }
  }

  async #publier(fil: string, entree: EnAttente): Promise<void> {
    // Relu avant de regarder si le fil est calme : la lecture git dure, et il peut reprendre pendant.
    const travaux = await this.#travauxARendre(fil, entree)
    // Le fil a repris pendant la passe d'un autre : il n'est plus calme, sa passe attend son calme.
    if (this.#deps.filOccupe(fil)) {
      this.#deps.journal?.(`${fil} a repris : passe remise à son prochain calme`)
      const remise = this.#entree(fil)
      for (const fichier of entree.fichiers) remise.fichiers.add(fichier)
      for (const origine of entree.fils) remise.fils.add(origine)
      for (const [id, travail] of entree.travaux) remise.travaux.set(id, travail)
      if (entree.commitsLocaux) remise.commitsLocaux = true
      this.#armer(fil)
      return
    }
    const fils = [...entree.fils]
    if (entree.travaux.size && !travaux.length && !entree.fichiers.size && !entree.commitsLocaux)
      return
    const avant = await this.#deps.lireAmont(fil)
    if (travaux.length) this.#deps.noterTravauxTentes?.(travaux.map((travail) => travail.agentId))
    const issue = await this.#deps.publier(fil, {
      fichiers: [...entree.fichiers],
      fils,
      travaux,
      ...(entree.commitsLocaux ? { commitsLocaux: true as const } : {})
    })
    // Le seul message de la passe dans le fil : le bloc git, ou la note de ce qui reste à trier.
    const commits = issue.publie && avant ? await this.#deps.commitsDepuis(fil, avant, fils) : []
    if (commits.length)
      this.#deps.annoncer(fil, bandeauPublie(commits, issue.lignesShell, issue.notes))
    if (issue.aTrier.length) {
      this.#deps.journal?.(`passe sans publication complète pour ${fil}`, issue.aTrier)
      // Les travaux d'agents sont nommés : leur seul nombre ne dit ni quoi trier, ni si c'est déjà fait.
      const nommes = travaux.map(
        (travail) =>
          `copie de travail ${travail.agentId} : ${travail.fichiers.slice(0, 8).join(', ')}`
      )
      if (this.#deps.trierSeul?.(fil, [...issue.aTrier, ...nommes])) return
      const note = noteATrierNouvelle(fil, issue.aTrier, this.#deps.contenusDuFil(fil))
      if (note) this.#deps.annoncer(fil, note)
    }
  }
}

/** Au-delà, les plus anciens sortent : un travail si vieux a quitté le bandeau depuis longtemps. */
const TENTES_GARDES = 500

/**
 * LES TRAVAUX D'AGENTS DÉJÀ TENTÉS, sur le disque : la liste survit au redémarrage, sinon
 * chaque relance de l'app repayerait une passe pour une copie qui ne se reprend pas. Une lecture
 * abîmée vaut liste vide : au pire une passe de plus, jamais une perte de travail.
 */
export function travauxTentesSurDisque(chemin: string): {
  lire: () => Set<string>
  noter: (agentIds: readonly string[]) => void
} {
  const lire = (): Set<string> => {
    try {
      const brut = JSON.parse(relireFichier(chemin) ?? '[]') as unknown
      return new Set(Array.isArray(brut) ? brut.filter((id) => typeof id === 'string') : [])
    } catch {
      return new Set()
    }
  }
  return {
    lire,
    noter: (agentIds) => {
      const tous = [...lire(), ...agentIds]
      deposerFichier(chemin, JSON.stringify([...new Set(tous)].slice(-TENTES_GARDES), null, 2))
    }
  }
}
