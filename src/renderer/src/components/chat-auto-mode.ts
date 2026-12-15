/**
 * MODE AUTO du chat — renvoyer tout seul la suite proposée en fin de tour, jusqu'à ce que l'agent
 * dise qu'il ne reste RIEN à faire.
 *
 * Cadrage utilisateur (2026-09-02) : l'interrupteur vit dans la barre de gauche et reste ACTIF
 * jusqu'à désactivation, pas de remise à zéro au changement de fil.
 * Révision (2026-10-02) : la chaîne d'un fil s'arrête désormais toute seule quand le
 * quota hebdomadaire Claude atteint un seuil (80 % par défaut) OU après N tours automatiques
 * d'affilée sans message de l'utilisateur (6 par défaut) — seuils réglables, voir garde-fou 4.
 *
 * Chaque tour coûte de l'argent réel. Toute la décision vit donc ICI, pure et testable, plutôt que
 * noyée dans la vue : ce qui décide d'envoyer un tour payant doit pouvoir être lu d'un coup.
 *
 * Les garde-fous qui restent :
 * 1. ARRÊT SUR « RIEN » — la condition demandée. Elle se teste sur la rubrique « 👉 Recommandé »,
 *    JAMAIS sur le texte qui part dans le champ. Les deux diffèrent : le champ reçoit en priorité
 *    la ligne `AUTOWIN_PROMPT_V1`, et un modèle qui écrit « Recommandé — rien » PUIS un prompt
 *    quand même ferait tourner la boucle pour toujours si on testait le mauvais texte.
 * 2. UN TOUR TRAITÉ UNE SEULE FOIS — la décision porte une signature du tour ; le même tour ne peut
 *    pas déclencher deux envois, même si la vue se redessine dix fois.
 * 3. ANTI-BOUCLE — la même suite proposée deux fois d'affilée arrête tout.
 * 4. GARDE DE CHAÎNE — quota hebdomadaire Claude ou nombre de tours auto d'affilée (voir plus bas).
 */
import type { Msg, AsstMsg } from './chat-view-types'
import { langueCourante } from '../langue'
import { TEXTES_EN, TEXTES_FR, traduireChatFil } from '../textes-ecrans/chat-fil'
import type { ModelQuotaSnapshot } from '../../../shared/model-quotas'
import { estUneRepriseApresQuota } from '../../../shared/reprise-quota'
import { ANCRE_DU_MODE_AUTO } from '../../../shared/envoi-du-mode-auto'
import { porteLeMarqueurRetraitGc } from '../../../shared/marqueur-retrait-gc'
import type { ChatPart } from './chat-view-model'
import {
  extrairePropositionsSuite,
  estPromptDePublication,
  signalFinExplicite
} from '../../../shared/prompt-suivant'
import { extractRecommendation } from './markdown-recommandation'
import {
  parseAskDecision,
  promptDeLOption,
  type AskDecision,
  type AskChoicesData
} from './ask-choices'
import { suivreBlocsDeCode } from '../../../shared/bloc-de-code'
import { RECOMMANDATION_FIN_DE_CHAINE } from '../../../shared/orchestration-outcome'
import {
  estCibleDestructrice,
  lireDecisionScout,
  normaliserPisteCible
} from '../../../shared/scout-cible-lecture'

/** Texte brut (avec la ligne technique du prompt) du DERNIER message de l'agent. */
export function texteDernierAssistant(fil: readonly Msg[]): string | null {
  const dernier = [...fil].reverse().find((m) => m.role === 'assistant') as AsstMsg | undefined
  if (!dernier) return null
  return (dernier.parts ?? [])
    .filter((p): p is Extract<ChatPart, { kind: 'text' }> => p.kind === 'text')
    .map((p) => p.text)
    .join('\n')
}

/**
 * LE TOUR AFFICHE EST-IL UN SCOUT ? Lu sur le pipeline REELLEMENT joue, pas sur le texte.
 *
 * Deriver ce signal du mot « scout » dans la demande serait faux dans les deux sens : « scout sur X »
 * peut router ailleurs, et un run lance autrement peut jouer un scout. Le bloc d'orchestration du
 * tour annonce les phases engagees dans l'ordre (`PipelineChoice.phase`) : on lit la DERNIERE.
 *
 * Pourquoi la derniere et pas « contient un scout » : un run `scout → frame → build` a DEJA choisi
 * sa cible et travaille dessus. Exiger de lui une ligne `CIBLE:` couperait une chaine saine.
 */
export function dernierTourEstUnScout(fil: readonly Msg[]): boolean {
  const dernier = [...fil].reverse().find((m) => m.role === 'assistant') as AsstMsg | undefined
  const phases = (dernier?.parts ?? []).flatMap((part) =>
    part.kind === 'action' ? (part.pipeline ?? []) : []
  )
  const derniereNommee = [...phases].reverse().find((choix) => choix.phase)?.phase
  return derniereNommee === 'scout'
}

/** La DERNIERE demande de l'utilisateur — ce a quoi le tour courant repond. */
export function texteDerniereDemande(fil: readonly Msg[]): string | null {
  const dernier = [...fil].reverse().find((m) => m.role === 'user') as
    Extract<Msg, { role: 'user' }> | undefined
  return dernier?.content ?? null
}

/** Seule la réponse courante peut déclencher une suite. Une saisie ultérieure l'annule. */
function reponseCourante(fil: readonly Msg[]): (AsstMsg & { messageId?: string }) | undefined {
  const dernier = fil.at(-1)
  return dernier?.role === 'assistant' ? dernier : undefined
}

/** L'identité persistée survit au rechargement et à la pagination. Pour les anciens fils, on
 * compare les contenus qui portent la décision, sans état transitoire de rendu ni hash tronqué. */
export function signatureTour(fil: readonly Msg[]): string | null {
  const reponse = reponseCourante(fil)
  if (!reponse) return null
  // Réduction des événements sans identifiant (chat-view-model) : « pending » est
  // commun à TOUS ces tours, y compris au moment où leur réponse est terminée.
  if (reponse.turnId && reponse.turnId !== 'pending') return 'tour:' + reponse.turnId
  if (reponse.messageId) return 'message:' + reponse.messageId
  const saisie = [...fil].reverse().find((m) => m.role === 'user')
  const questions = (reponse.parts ?? []).flatMap((part) => {
    if (part.kind !== 'action') return []
    if (part.name === 'ask') return [part.data]
    const message = (part.data as { messageDuRun?: unknown } | null)?.messageDuRun
    return message ? [message] : []
  })
  return JSON.stringify(
    [
      saisie?.ts,
      saisie?.content,
      texteDernierAssistant(fil),
      questions,
      dernierTourEstUnScout(fil)
    ],
    // La persistance peut réordonner les propriétés, jamais les options.
    (_, valeur: unknown) =>
      valeur && typeof valeur === 'object' && !Array.isArray(valeur)
        ? Object.fromEntries(Object.entries(valeur).sort(([a], [b]) => a.localeCompare(b)))
        : valeur
  )
}

/**
 * « rien » posé SEUL sur sa ligne — MÊME EXIGENCE que pour « Fait » et « Reste à faire ».
 *
 * DÉFAUT VÉCU (« le mode auto se désactive tout seul ») : cette porte était la SEULE des trois à
 * accepter le mot n'importe où dans la phrase. Une recommandation bien réelle — « rien ne bloque,
 * lance le judge », « plus rien à vérifier ici, passe à X » — était lue comme une fin et coupait
 * l'interrupteur alors qu'une suite était proposée. Une suite qui existe n'est pas une fin.
 */
export function recommandationDitRien(recommandation: string | null): boolean {
  if (!recommandation) return false
  const lignes = recommandation.split(SAUT_ANCRAGE)
  return ligneNueDitRien(lignes) || lignes.some(estUneFinRedigee)
}

/** Forme repliée (accents, casse, apostrophes, ponctuation finale) pour comparer deux lignes. */
const replierLigne = (ligne: string): string =>
  ligne
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[’ʼ]/gu, "'")
    .replace(/^[\s>*•\-–—]+/u, '')
    .replace(/[\s.;:!*`]+$/u, '')
    .trim()

/**
 * « passer à la prochaine demande » — LA FIN QU'AUTOWIN ÉCRIT LUI-MÊME après un run fini.
 *
 * Demande de l'utilisateur (2026-11-05) : « quand ya écris ça, ça doit arrêter le mode
 * auto aussi ». Sur le fil affiché, cette fin envoyait la relève (`PROMPT_NOUVELLE_CIBLE`) : un tour
 * payé pour proposer des cibles, puis la réponse automatique à son `ask`. Seule la ligne ENTIÈRE
 * compte : « passer à la prochaine demande du lot, lance /build » reste une vraie suite.
 */
export function recommandationFinDeChaine(recommandation: string | null): boolean {
  return (
    recommandation !== null &&
    replierLigne(recommandation) === replierLigne(RECOMMANDATION_FIN_DE_CHAINE)
  )
}

/**
 * UNE FIN ECRITE EN PHRASE, pas avec le mot nu : « Rien de plus sur ce sujet : le
 * comportement est retabli. » a ete RENVOYEE comme un ordre, un tour paye pour rien.
 *
 * On n'accepte que l'OUVERTURE de la ligne : « rien ne bloque, lance le judge » propose une vraie
 * suite et doit continuer a passer — d'ou l'absence de `ne`, `n'` et de tout verbe d'action ici.
 */
const OUVERTURE_DE_FIN =
  /^(?:(?:plus\s+)?rien\s+(?:de\s+plus|d'autre|a\s+(?:faire|ajouter|signaler|verifier|corriger))|aucune\s+(?:suite|action)(?:\s+\S+){0,2}\s*(?:necessaire|requise|prevue)?)\b|^rien\s*[:—–-]/
/** Ce qui transforme une fin annoncee en vraie suite : une action proposee sur la meme ligne. */
const OFFRE_DE_SUITE =
  /\b(?:tu\s+peux|on\s+peut|je\s+peux|passe|lance|relance|encha[iî]ne|envoie|dis-moi|donne-moi|regarde|clique|continue|reprends|v[eé]rifie|corrige)\b/u
function estUneFinRedigee(ligne: string): boolean {
  const nu = ligne
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[’ʼ]/gu, "'")
    .replace(/^[\s>*•\-–—]+/u, '')
    .trim()
  if (!OUVERTURE_DE_FIN.test(nu)) return false
  // Une fin SUIVIE d'une offre reste une suite (mesure du 2026-09-12 : « rien d'autre : tu peux
  // m'envoyer un nom d'instance » avait ete pris pour une fin).
  return !OFFRE_DE_SUITE.test(nu)
}

/**
 * Les en-têtes du bloc de clôture : ils bornent la rubrique qu'on veut lire. « ❓ À éclaircir »,
 * facultative, se glisse entre « Reste à faire » et « Recommandé » : sans elle ici, ses questions
 * seraient lues comme du travail restant. Elles n'arrêtent pas non plus le mode auto : choix de
 * l'utilisateur, qui préfère voir la suite partir et répondre aux questions quand il le veut.
 */
const EN_TETES_CLOTURE =
  // `\**` en tête : les réponses réelles titrent en gras (« **✅ Fait** »).
  /^\s*\**\s*(?:✅|⚠️?|📍|⏳|❓️?|👉)\s*\**\s*(Fait|Maintenant|Reste à faire|À éclaircir|Recommandé)\b/u

/*
 * DÉFAUT CONNU DE LA LECTURE CI-DESSUS, LAISSÉ EN PLACE EXPRÈS (2026-10-21).
 * `\b` ne connaît que les lettres ASCII : après le « é » final il ne voit aucune frontière, donc
 * l'intitulé « Recommandé » n'est JAMAIS reconnu (et « Recommandées » l'est, à tort). La rubrique
 * « Reste à faire » avale ainsi la recommandation qui la suit. Le corriger ici change les arrêts du
 * mode auto : sur les 2 970 clôtures du banc (`chat-auto-mode.corpus-reel.test.ts`), `reste-rien`
 * passe de 37 à 53 — « Reste : rien » suivi d'une vraie recommandation arrêterait la chaîne au lieu
 * de l'enchaîner. C'est un réglage du mode auto à trancher à part, pas un effet de bord du carnet.
 * La lecture EXACTE ci-dessous sert au carnet du fil ; le mode auto garde la sienne.
 * TRANCHÉ LE 2026-11-12 : on garde. Les 16 clôtures qui changeraient ont été relues : 7 n'envoyaient
 * déjà rien, et 9 enverraient moins, dont la moitié portaient une vraie suite écrite en ligne de
 * prompt (corriger un fichier de configuration resté rouge, marquer des travaux triés, retenir une
 * préférence) sous un « Reste à faire : aucune suite sur CE sujet ». Corriger les perdrait.
 * fix-ok: cause mesurée — `/Recommandé\b/u.test('👉 Recommandé : x')` rend false : `\b` ne connaît que [A-Za-z0-9_], même avec `u` ; `(?![\p{L}\p{N}_])` borne le mot, rouge→vert dans chat-auto-mode.rubrique-bornee.test.ts.
 */
const EN_TETES_CLOTURE_EXACTS =
  /^\s*\**\s*(?:✅|⚠️?|📍|⏳|❓️?|👉)\s*\**\s*(Fait|Maintenant|Reste à faire|À éclaircir|Recommandé)(?![\p{L}\p{N}_])/u

/**
 * Contenu de la rubrique « ✅ Fait » : le reste de sa ligne d'en-tête ET les lignes qui la suivent,
 * jusqu'à la rubrique d'après. Précision utilisateur du 2026-09-02 : « dans le prompt il n'écrit
 * jamais le mot rien, mais il l'écrit souvent dans le bloc Fait ».
 */
function lignesDuBlocFait(texte: string): string[] {
  return lignesDeRubrique(texte, 'Fait')
}

/**
 * Les lignes d'UNE rubrique de clôture. Deux rubriques portent le mot « rien » — « ✅ Fait » et
 * « ⏳ Reste à faire » —, et la seconde est celle qu'Autowin écrit lui-même en fin de chaîne.
 * Exportée pour le carnet du fil, qui relit les quatre rubriques avec le MÊME découpage
 * (bornes, dernière clôture gagnante) mais la lecture `exacte` des intitulés — voir
 * `EN_TETES_CLOTURE_EXACTS` pour l'écart avec le mode auto, et pourquoi il n'est pas refermé ici.
 */
export function lignesDeRubrique(
  texte: string,
  rubrique: 'Fait' | 'Maintenant' | 'Reste à faire' | 'À éclaircir' | 'Recommandé',
  lecture: 'mode-auto' | 'exacte' = 'mode-auto'
): string[] {
  const enTetes = lecture === 'exacte' ? EN_TETES_CLOTURE_EXACTS : EN_TETES_CLOTURE
  const lignes = texte.split('\n')
  const sortie: string[] = []
  let dedans = false
  for (const brute of lignes) {
    const entete = brute.match(enTetes)
    if (entete) {
      dedans = entete[1] === rubrique
      if (dedans) {
        // PLUSIEURS CLOTURES DANS UN MESSAGE (sondage : jusqu'a 3) — seule la DERNIERE dit
        // l'etat final. Les fusionner melangeait un « rien » ancien avec du travail encore listé.
        sortie.length = 0
        const reste = brute.replace(enTetes, '').replace(/^\s*\**\s*[:：—–-]?\s*/u, '')
        if (reste.trim()) sortie.push(reste)
      }
      continue
    }
    // BORNE BASSE : sans elle, la rubrique avalait tout le texte qui suit quand
    // un message enchaine plusieurs etapes — jusqu'a un « ⚠️ » encore ouvert lu comme une fin.
    if (dedans && FIN_DE_RUBRIQUE.test(brute)) {
      dedans = false
      continue
    }
    if (dedans) sortie.push(brute)
  }
  return sortie
}

/** Ce qui ferme une rubrique de cloture autrement qu'une autre rubrique : une nouvelle section. */
const FIN_DE_RUBRIQUE =
  /^\s*(?:\[phase\s|#{1,6}\s|(?:---|___|\*\*\*)\s*$|AUTOWIN_(?:PROMPT|BESOIN)_V1\s*:|\*\*[^*]+\s*[:：]\*\*\s*$|```)/u

/**
 * « rien » posé SEUL sur une ligne (puce comprise) = la rubrique est vide. C'est le signal d'arrêt.
 *
 * On exige la ligne entière, pas le mot n'importe où : dans le bloc Fait, « rien de cassé » ou
 * « rien ne bloque » racontent un travail RÉUSSI — les prendre pour une fin couperait la boucle
 * alors qu'il reste tout à faire.
 */
export function blocFaitDitRien(texte: string): boolean {
  return ligneNueDitRien(lignesDuBlocFait(texte))
}

/**
 * FIN DE CHAÎNE D'AUTOWIN — « ⏳ Reste à faire : rien. »
 *
 * MESURE DU 2026-09-02 (journaux de la journée) : en rejouant la chaîne complète
 * scout → frame → terrain → build → clean → judge sur le texte que l'app produit VRAIMENT, le
 * dernier maillon rend « ⏳ Reste à faire : rien. » puis « 👉 Recommandé : passer à la prochaine
 * demande. ». Des quatre rubriques, c'était la SEULE que cette porte ne lisait pas : la boucle
 * envoyait donc « passer à la prochaine demande. » comme ordre — un tour PAYANT qui ne produit
 * rien, dans les 19,38 $/jour de rattrapage mesurés. Une chaîne finie éteint la boucle.
 *
 * Même exigence de précision que pour le bloc « Fait » : le mot doit être SEUL sur sa ligne.
 * « rien ne bloque le lancement de clean » raconte une suite POSSIBLE, pas une fin.
 */
function resteAFaireDitRien(texte: string): boolean {
  /*
   * SONDAGE (2970 clotures reelles) : elargir cette porte aux fins ECRITES EN PHRASE, comme
   * on l'a fait pour « Recommande », a ete ESSAYE puis ANNULE. Cette rubrique n'est pas bornee par la
   * fin du message : quand plusieurs phases se suivent, elle avale la suite du texte, et une phrase
   * de fin trouvee la-dedans coupait des chaines qui portaient encore du travail (« ⚠️ Les 4 tickets
   * ne sont pas dans ta vue »). Le mot NU reste donc la seule condition ici.
   */
  const lignes = lignesDeRubrique(texte, 'Reste à faire')
  if (ligneNueDitRien(lignes)) return true
  /*
   * SONDAGE (2970 clotures reelles) : une fin ECRITE en phrase ne vaut ici que si la
   * rubrique ENTIERE est cette fin. En acceptant UNE ligne parmi d'autres, la porte coupait des
   * clotures qui listaient encore du travail (« Verifier que SELECT … INTO est bien refuse »).
   */
  const contenu = lignes.filter((ligne) => ligne.trim() !== '')
  return contenu.length > 0 && contenu.every(estUneFinRedigee)
}

/**
 * LES FORMULATIONS EQUIVALENTES A « rien ».
 *
 * Demande utilisateur du 2026-09-11 : le modele avait cloture par « Aucune suite
 * necessaire. » — une fin de chaine explicite — et le mode auto avait continue, parce que seul le
 * mot `rien` nu etait reconnu. Le signal d'arret est le SENS de la ligne, pas un mot unique ;
 * l'exigence de ligne ENTIERE, elle, ne bouge pas (« aucune piste ne bloque » reste une suite).
 */
const LIGNES_DE_FIN = new Set([
  'rien',
  'rien a signaler',
  'rien a faire',
  'rien de plus',
  // Forme reellement ecrite le 2026-09-12, et qui a relance la chaine pour rien : « rien d'autre ».
  // Elle n'entre ici que NUE — « rien d'autre : envoie-moi X » reste une suite, comme
  // « rien a faire de plus sur X — enchaine sur Y » : une phrase qui propose quelque chose
  // n'est pas une fin, et c'est ce qui distingue cette porte d'une simple recherche de mot.
  "rien d'autre",
  'plus rien',
  'plus rien a faire',
  'aucune',
  'aucun',
  'aucune suite',
  'aucune suite necessaire',
  'aucune suite requise',
  'aucune action',
  'aucune action necessaire',
  'aucune action requise',
  'aucune suite prevue',
  'neant',
  'n/a',
  'terminé'.normalize('NFD').replace(/[̀-ͯ]/g, '')
])

function ligneNueDitRien(lignes: readonly string[]): boolean {
  return lignes.some((ligne) => {
    const nu = ligne
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      // L'apostrophe COURBE et l'apostrophe droite sont deux caracteres differents : sans cette
      // mise au meme format, « rien d’autre » et « rien d'autre » ne sont pas le meme texte, et
      // seule la moitie des fins ecrites serait reconnue (mesure du 2026-09-12).
      .replace(/[’ʼ]/gu, "'")
      .replace(/^[\s>*•\-–—]+/u, '')
      .replace(/[\s.;:!*`]+$/u, '')
      .trim()
    return LIGNES_DE_FIN.has(nu)
  })
}

/** Meme parade que prompt-suivant.ts : un saut de ligne ECRIT casse la compilation. */
const SAUT_ANCRAGE = String.fromCharCode(10)

/** Au-dela, l'ancrage noie le prompt qu'il accompagne : on le borne. */
const TACHE_ANCRAGE_MAX = 240

const borner = (texte: string, max = TACHE_ANCRAGE_MAX): string =>
  texte.length > max ? `${texte.slice(0, max).trimEnd()}…` : texte

/** « go », « ok », « continue »… : accepte une suite sans la nommer. Compare sur la forme repliee. */
const ACCORD_NU =
  /^(?:go|ok|okay|oki|oui|ouais|yes|vas[- ]?y|continue|continues|poursuis|reprends?|reprendre|fais[- ]le|d'?accord|dac|c'?est parti|on y va|valide|parfait|super|top|merci)$/

/** « 2 3 4 », « 1 », « 2 et 3 », « 2,4 » : un choix entre les options d'une question. */
const CHOIX_PAR_NUMEROS = /^\d{1,2}(?:\s*(?:[,;+&/]|\bet\b|\s)\s*\d{1,2})*$/

function replierAccord(texte: string): string {
  return texte
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[’ʼ]/gu, "'")
    .replace(/[\s.!?;:]+$/u, '')
    .trim()
}

/** Les options designees par leurs numeros, dans la question posee JUSTE avant ce message. */
function optionsChoisies(fil: readonly Msg[], rang: number, choix: string): string | null {
  let question: AsstMsg | undefined
  for (let i = rang - 1; i >= 0 && !question; i--)
    if (fil[i].role === 'assistant') question = fil[i] as AsstMsg
  if (!question) return null
  const decisions = (question.parts ?? []).flatMap((part) => {
    if (part.kind === 'text') return []
    const d = parseAskDecision(part as { kind: string })
    return d ? [d] : []
  })
  const decision = decisions[decisions.length - 1]
  if (!decision) return null
  const numeros = [...choix.matchAll(/\d{1,2}/g)].map((m) => Number(m[0]))
  const options = numeros.map((n) => decision.options[n - 1])
  if (options.some((o) => !o)) return null
  return options.map((o) => promptDeLOption(o).trim()).join(' · ')
}

/**
 * LA DEMANDE D'ANCRAGE — la DERNIERE demande que l'utilisateur a faite LUI-MEME (
 * 2026-09-30).
 *
 * REMPLACE « le PREMIER message du fil ». Demande utilisateur : « ancre le mode auto sur ma derniere
 * demande tapee a la main, pas sur le premier message du fil ». Constat : parti de
 * « c'est quoi chatgpt dots », le fil a change de sujet plusieurs fois par des messages TAPES, et
 * chaque maillon automatique rappelait encore les Dots — l'ancre signalait une derive la ou
 * l'utilisateur avait lui-meme choisi le sujet. La derive a borner est celle que la machine produit
 * SANS lui, donc depuis sa derniere intervention.
 *
 * On remonte le fil depuis la fin, et on saute ce qui n'est pas une demande :
 *  - une ORIENTATION tapee pendant un tour : elle precise la demande en cours, elle n'en fonde pas ;
 *  - le tour de releve `PROMPT_NOUVELLE_CIBLE`, envoye sans ancre ;
 *  - un accord nu (« go », « ok », « continue ») : il accepte une suite, il ne la nomme pas.
 * Un choix par NUMEROS (« 2 3 4 ») est resolu en texte des options de la question qui le precede.
 *
 * UN ENVOI DU MODE AUTO porte l'ancre (voir `ancrerSurLaDemande`) : l'ancre qu'il porte EST la
 * reponse, et elle prime sur tout message plus ancien. Mesure (saisie ts=1789159231523) :
 * lue sur la fenetre de messages CHARGEE, la tache devenait un maillon intermediaire des que la
 * fenetre ne commencait pas au debut du fil. Une ancre deja ecrite a ete calculee quand la fenetre
 * etait plus large : on la relit.
 */
export function derniereDemandeHumaine(fil: readonly Msg[]): string | null {
  for (let rang = fil.length - 1; rang >= 0; rang--) {
    const m = fil[rang]
    if (m.role !== 'user') continue
    const user = m as Extract<Msg, { role: 'user' }>
    if (user.orientation) continue
    const nu = (user.content ?? '').trim()
    if (!nu) continue
    const relue = ANCRE_DEJA_ECRITE.exec(nu)?.[1]?.trim()
    if (relue) return relue
    if (estMessageAutomatique(user)) continue
    if (ACCORD_NU.test(replierAccord(nu))) continue
    if (CHOIX_PAR_NUMEROS.test(nu)) {
      const resolu = optionsChoisies(fil, rang, nu)
      if (resolu) return borner(resolu)
      continue
    }
    return borner(nu)
  }
  return null
}

/**
 * CE QUE DEMANDE UN MESSAGE PRÉCIS du fil, lu avec les MÊMES règles que `derniereDemandeHumaine`,
 * mais sans remonter plus haut (carte du fil : une étape par demande, chacune titrée).
 * `accord` : « go », « ok »… accepte la suite proposée sans la nommer — l'appelant la retrouve dans
 * la clôture qui précède. `auto` : envoyé par le mode auto ; son texte est le prompt envoyé, SANS
 * l'ancrage qui le suit (l'ancrage cite une demande plus ancienne, pas celle de cette étape).
 */
export type LectureDemande = { genre: 'demande' | 'auto'; texte: string } | { genre: 'accord' }

/**
 * `max` : 240 caractères par défaut (l'ancrage du mode auto). La fiche du Board en demande bien plus,
 * pour montrer le message ENTIER (2026-10-29).
 */
export function lectureDeLaDemande(
  fil: readonly Msg[],
  rang: number,
  max = TACHE_ANCRAGE_MAX
): LectureDemande | null {
  const m = fil[rang]
  if (!m || m.role !== 'user') return null
  const nu = ((m as Extract<Msg, { role: 'user' }>).content ?? '').trim()
  if (!nu) return null
  if (ANCRE_DEJA_ECRITE.test(nu))
    return {
      genre: 'auto',
      texte: borner(nu.slice(0, nu.search(/\(Mode auto — /u)).trim(), max)
    }
  if (estUneReleve(nu)) return { genre: 'auto', texte: borner(nu, max) }
  // Écrite par Autowin, pas par l'utilisateur : une suite du travail coupé, jamais une demande.
  if (estUneRepriseApresQuota(nu)) return { genre: 'accord' }
  if (ACCORD_NU.test(replierAccord(nu))) return { genre: 'accord' }
  if (CHOIX_PAR_NUMEROS.test(nu)) {
    const resolu = optionsChoisies(fil, rang, nu)
    return { genre: 'demande', texte: borner(resolu ?? nu, max) }
  }
  return { genre: 'demande', texte: borner(nu, max) }
}

/**
 * Relit la demande citee par un ancrage precedent. Doit rester le miroir de `ancrerSurLaDemande`.
 * Partagée avec le processus principal (shared/envoi-du-mode-auto.ts).
 */
const ANCRE_DEJA_ECRITE = ANCRE_DU_MODE_AUTO

/**
 * ANCRAGE ANTI-DERIVE — demande utilisateur du 2026-09-02 : « le mode auto doit pas trop trop
 * partir en couille par rapport a la tache initiale non plus ».
 *
 * La boucle renvoyait le prompt du DERNIER tour, et RIEN d'autre : chaque maillon etait redige a
 * partir du precedent, sans aucune trace de la demande de depart. Le seul garde-fou etait
 * `prompt-identique`, qui n'attrape qu'une repetition mot pour mot — une derive LENTE passait
 * librement (mesure : partie de « juge la qualite de mon prompting », la chaine est
 * arrivee au shader du nuage d'accueil, six tours plus loin).
 *
 * Chaque envoi automatique porte donc la demande d'ancrage AVEC lui (depuis le 2026-09-30 : la
 * derniere demande de l'utilisateur, voir `derniereDemandeHumaine`), et l'ordre de s'arreter plutot
 * que de s'en eloigner. L'ancrage est ajoute au texte ENVOYE, jamais a la condition d'arret.
 */
export function ancrerSurLaDemande(texte: string, demande: string | null): string {
  if (!demande) return texte
  // La suite EST la demande (premier maillon) : l'ancrage ferait un doublon inutile.
  if (texte.trim() === demande.trim()) return texte
  /*
   * L'AUTEUR RÉEL EST DIT. Mesure : saisie ts 1791317725882 envoyée seule après une simple
   * question ; le tour 27bdd9f2-d301-468f-9204-8b943e7e3c54 a vu l'écart puis a continué (« The user
   * explicitly sent the prompt… the user's real choice »). Un message au rôle utilisateur se lit
   * comme un choix de l'utilisateur tant que rien ne dit le contraire. La phrase vient APRÈS « ». » :
   * `ANCRE_DEJA_ECRITE` et `toursAutoDAffilee` relisent ainsi anciens et nouveaux fils à l'identique.
   */
  return [
    texte,
    '',
    `(Mode auto — dernière demande de l'utilisateur : « ${demande} ». Ce message n'a PAS été tapé par l'utilisateur : l'agent l'a écrit et le mode auto l'a envoyé seul. Si cette suite s'en éloigne, dis-le et`,
    'arrête la chaîne au lieu de dériver.)'
  ].join(SAUT_ANCRAGE)
}

export type RaisonArret =
  | 'inactif'
  | 'tour-en-cours'
  | 'deja-traite'
  | 'aucune-reponse'
  | 'brouillon'
  | 'fin-explicite'
  | 'recommandation-rien'
  | 'fait-rien'
  | 'reste-rien'
  | 'aucun-prompt'
  | 'prompt-identique'
  | 'chaine-finie'
  /* APRES UN SCOUT — types poses par le harnais, la logique reste a ecrire. */
  | 'scout-sans-cible'
  | 'cible-destructrice'
  /* MULTI-PISTES (`CIBLES:`) — des numeros seuls ne nomment rien hors du tableau. */
  | 'cibles-non-nommees'
  /* La suite parle a la place de l'utilisateur et annonce une donnee qu'il n'a pas donnee. */
  | 'suite-attend-utilisateur'
  /* La suite ne peut avancer qu'à un moment donné (heure, « demain », « quand X existe »). */
  | 'suite-differee'
  /* Tour coupé avec une tâche de fond en vol, sans suite proposée : attente muette. */
  | 'tache-de-fond-coupee'
  /* La suite dit d'attendre sans rien faire (`suiteEstPassive`) : on patiente, armé, sans payer de tour. */
  | 'suite-passive'
  /* 2026-10-02 — garde-fou de la chaîne : quota hebdomadaire Claude, tours auto d'affilée. */
  | 'quota-hebdo'
  | 'tours-auto-max'

export interface EntreeDecisionAuto {
  /** Le mode auto est-il armé ? */
  actif: boolean
  /** Un tour est en cours : on attend, on n'envoie pas. */
  occupe: boolean
  fil: readonly Msg[]
  /** Signature du dernier tour déjà traité par le mode auto (null = aucun). */
  dernierTourTraite: string | null
  /** Texte du dernier prompt envoyé automatiquement (anti-boucle). */
  dernierPromptEnvoye: string | null
  /** L'utilisateur a du texte dans le champ : on ne lui vole pas son tour, on PATIENTE. */
  brouillonPresent: boolean
  /** Recherche demandée explicitement par la personne, indépendamment du fil affiché. */
  proposerNouvelleCible?: boolean
  /** Écrite par l'agent avant le redémarrage, à contrôler comme les autres envois automatiques. */
  consigneDeReprise?: string
  /**
   * Le scout doit nommer une cible. En l'absence de signal, le fil fait foi.
   */
  tourEstUnScout?: boolean
  /**
   * LE DOSSIER DE TRAVAIL EST-IL UN DEPOT GIT ? Sans depot, aucune branche ni remise de cote a
   * trier : la suite n'est jamais reecrite en ordre de tri. Absent = `true`, l'ancien
   * comportement, pour ne jamais relacher le garde-fou par simple oubli d'appelant.
   */
  depotPresent?: boolean
  /**
   * RELANCES DIFFÉRÉES DÉJÀ PROGRAMMÉES D'AFFILÉE dans ce fil (« faudrait que le mode
   * auto gère ce cas au lieu de s'arrêter »). Au-delà de `MAX_RELANCES_DIFFEREES`, la chaîne se
   * met en pause : une attente qui ne finit jamais ne doit pas payer un tour toutes les 15 min.
   */
  relancesDifferees?: number
  /** Horloge injectable (tests). Absent = `Date.now()`. */
  maintenant?: number
  /** Quota hebdomadaire Claude utilisé, en % (null/absent = inconnu : ce seuil ne joue pas). */
  quotaHebdoPct?: number | null
  /**
   * Tours automatiques d'affilée comptés EN MÉMOIRE par la vue (secours : le fil chargé peut ne pas
   * montrer les ancres). La porte retient le plus grand de ce compte et de celui lu dans le fil.
   */
  toursAutoDAffilee?: number
  /** Seuils réglés par l'utilisateur. Absent = `SEUILS_CHAINE_DEFAUT`. */
  seuilsChaine?: SeuilsChaineAuto
}

/**
 * GARDE-FOU DE LA CHAÎNE ∞ (demande du 2026-10-02). Mesure : un fil a consommé 226 M
 * tokens d'entrée en tours enchaînés juste avant le plafond hebdomadaire de Claude du 30/09. Rien
 * ne bornait une chaîne qui ne disait jamais « rien ». La chaîne s'arrête désormais quand le quota
 * hebdomadaire Claude atteint `quotaHebdoPct`, OU après `toursAutoMax` tours automatiques d'affilée
 * sans message de l'utilisateur.
 */
export interface SeuilsChaineAuto {
  quotaHebdoPct: number
  toursAutoMax: number
}
export const SEUILS_CHAINE_DEFAUT: SeuilsChaineAuto = { quotaHebdoPct: 80, toursAutoMax: 6 }
export const CLE_SEUILS_CHAINE_AUTO = 'autowin.chat.modeAuto.seuils'

/** Relit le réglage stocké ; une valeur absente ou illisible rend les défauts, une valeur absurde est bornée. */
export function lireSeuilsChaine(brut: string | null): SeuilsChaineAuto {
  if (!brut) return { ...SEUILS_CHAINE_DEFAUT }
  let lu: unknown
  try {
    lu = JSON.parse(brut)
  } catch {
    return { ...SEUILS_CHAINE_DEFAUT }
  }
  const r = (lu && typeof lu === 'object' ? lu : {}) as Record<string, unknown>
  const nombre = (v: unknown, min: number, max: number, defaut: number): number =>
    typeof v === 'number' && Number.isFinite(v)
      ? Math.min(max, Math.max(min, Math.round(v)))
      : defaut
  return {
    quotaHebdoPct: nombre(r.quotaHebdoPct, 1, 100, SEUILS_CHAINE_DEFAUT.quotaHebdoPct),
    toursAutoMax: nombre(r.toursAutoMax, 1, 1000, SEUILS_CHAINE_DEFAUT.toursAutoMax)
  }
}

/** Les anciens fils ne portent que le texte. Les indicateurs d'origine, quand ils existent,
 * peuvent retirer une délégation, jamais en donner une. */
function estMessageAutomatique(message: Extract<Msg, { role: 'user' }>): boolean {
  const nu = (message.content ?? '').trim()
  return (
    ('automatique' in message && message.automatique === true) ||
    ('origine' in message && message.origine !== undefined && message.origine !== 'utilisateur') ||
    ('systeme' in message && message.systeme === true) ||
    ANCRE_DEJA_ECRITE.test(nu) ||
    estUneReleve(nu) ||
    /^(?:<relance_automatique>|\[?(?:reprise automatique|relance automatique|r[eé]ponse (?:automatique|(?:du )?syst[eè]me)|syst[eè]me|system)\s*[\]:—]|\[relance\b)/iu.test(
      nu
    )
  )
}

/** Ne jamais déduire une autorisation du texte de l'ancre recopiée par l'agent. */
function demandeDirecte(fil: readonly Msg[]): string {
  const message = fil.at(-2)
  if (message?.role !== 'user' || message.orientation || estMessageAutomatique(message)) return ''
  const demande = (message.content ?? '').trim()
  // Les anciens messages sans ancre ont perdu leur origine à la relecture. Une proposition
  // du tour précédent répétée mot pour mot est donc ambiguë, même sous le rôle utilisateur.
  const precedent = fil.at(-3)
  if (precedent?.role === 'assistant') {
    const texte = texteDernierAssistant([precedent])
    if (texte && normaliserPisteCible(texte).includes(normaliserPisteCible(demande))) return ''
  }
  return demande
}

/** Les envois du mode auto depuis le dernier message ÉCRIT par l'utilisateur (orientations ignorées). */
function envoisAutoDepuisHumain(fil: readonly Msg[]): string[] {
  const envois: string[] = []
  for (let rang = fil.length - 1; rang >= 0; rang--) {
    const m = fil[rang]
    if (m.role !== 'user') continue
    const user = m as Extract<Msg, { role: 'user' }>
    if (user.orientation) continue
    const nu = (user.content ?? '').trim()
    if (!estMessageAutomatique(user)) break
    envois.push(nu)
  }
  return envois
}

/** Tours automatiques envoyés depuis le dernier message ÉCRIT par l'utilisateur (orientations ignorées). */
export function toursAutoDAffilee(fil: readonly Msg[]): number {
  return envoisAutoDepuisHumain(fil).length
}

/**
 * Relèves (`PROMPT_NOUVELLE_CIBLE`) envoyées depuis le dernier message ÉCRIT par l'utilisateur.
 * Lu dans le FIL, pas en mémoire : le compte survit à un redémarrage, et repart de zéro de lui-même
 * dès que l'utilisateur écrit (ou clique une option), puisque la remontée s'arrête sur son message.
 */
export function relevesDepuisHumain(fil: readonly Msg[]): number {
  return envoisAutoDepuisHumain(fil).filter(estUneReleve).length
}

/** Le % utilisé de la fenêtre 7 j de Claude (le plus haut si plusieurs modèles), null si inconnu. */
export function quotaHebdoClaude(
  snapshot: Pick<ModelQuotaSnapshot, 'models'> | null | undefined
): number | null {
  let pire: number | null = null
  for (const model of snapshot?.models ?? []) {
    if (model?.provider !== 'claude') continue
    for (const w of model.windows ?? []) {
      if (w?.id !== 'seven-day' || w.limitKnown === false) continue
      if (!Number.isFinite(w.usedPercent)) continue
      pire = pire === null ? w.usedPercent : Math.max(pire, w.usedPercent)
    }
  }
  return pire
}

/** Le garde-fou seul : null = la chaîne peut continuer. Relu aussi par le minuteur des suites différées. */
export function arretChaineAuto(entree: {
  quotaHebdoPct?: number | null
  toursAutoDAffilee: number
  seuils?: SeuilsChaineAuto
}): { raison: RaisonArret; message: string } | null {
  // fix-ok: les messages promettaient une reprise que le code n'offre pas (« rallume ∞ » seul : compte de tours inchangé ; « reprendra quand le quota repassera sous le seuil » : ∞ éteint, rien ne le rallume) ; ils ne citent plus que les gestes réels.
  const seuils = entree.seuils ?? SEUILS_CHAINE_DEFAUT
  const quota = entree.quotaHebdoPct
  if (typeof quota === 'number' && Number.isFinite(quota) && quota >= seuils.quotaHebdoPct)
    return {
      raison: 'quota-hebdo',
      message: traduireChatFil('autoArret.quotaHebdo', langueCourante(), {
        quota: Math.round(quota),
        seuil: seuils.quotaHebdoPct
      })
    }
  if (entree.toursAutoDAffilee >= seuils.toursAutoMax)
    return {
      raison: 'tours-auto-max',
      message: traduireChatFil('autoArret.toursAutoMax', langueCourante(), {
        tours: entree.toursAutoDAffilee,
        seuil: seuils.toursAutoMax
      })
    }
  return null
}

/*
 * Les deux arrêts ci-dessus, reconnus à leur MODÈLE de texte, dans les deux langues. Le bandeau du
 * chat ne garde que le message (il est aussi relu du poste après un redémarrage) : c'est lui qui
 * décide d'offrir « Ouvrir Settings › Behaviour ». Reconnaître le modèle plutôt que la présence du
 * chemin : le bouton tient même si le texte cesse un jour d'écrire ce chemin.
 */
const MODELES_ARRET_REGLABLE: readonly RegExp[] = (
  ['autoArret.quotaHebdo', 'autoArret.toursAutoMax'] as const
)
  .flatMap((cle) => [TEXTES_FR[cle], TEXTES_EN[cle]])
  .map(
    (modele) =>
      new RegExp(
        `^${modele
          .split(/\{\w+\}/)
          .map((morceau) => morceau.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
          .join('.+?')}$`
      )
  )

/** Vrai si l'arrêt affiché vient d'un seuil réglable dans Settings › Behaviour (quota ou tours). */
export function arretReglableDansBehaviour(message: string): boolean {
  return MODELES_ARRET_REGLABLE.some((modele) => modele.test(message))
}

export type DecisionAuto =
  | { action: 'envoyer'; texte: string; signature: string }
  /** Suite différée : elle part SEULE à `echeance` (ms epoch), pas maintenant. */
  | {
      action: 'programmer'
      texte: string
      signature: string
      echeance: number
      /** « quand fin.txt existe » : sondé (lecture seule) avant d'envoyer le tour. */
      fichier?: string
      /** « quand le tour de conv-N est terminé » : son état est sondé, gratuitement, avant le tour. */
      filAttendu?: string
    }
  | { action: 'attendre'; raison: RaisonArret }
  | { action: 'arreter'; raison: RaisonArret; message: string }

/**
 * L'absence de proposition garde le mode armé. Une fin ou une décision réservée à la
 * personne, au contraire, doit également arrêter la surveillance des attentes en cours.
 * une fin : c'est juste « rien à envoyer sur CE tour ». On patiente, l'interrupteur reste allumé.
 */
// Lus à l'appel, dans la langue de l'interface : chaque message est un accesseur.
const MESSAGES_ARRET: Record<string, string> = {
  get 'fin-explicite'() {
    return traduireChatFil('autoArret.finExplicite', langueCourante())
  },
  get 'recommandation-rien'() {
    return traduireChatFil('autoArret.recommandationRien', langueCourante())
  },
  get 'fait-rien'() {
    return traduireChatFil('autoArret.faitRien', langueCourante())
  },
  get 'reste-rien'() {
    return traduireChatFil('autoArret.resteRien', langueCourante())
  },
  get 'scout-sans-cible'() {
    return traduireChatFil('autoArret.scoutSansCible', langueCourante())
  },
  get 'cible-destructrice'() {
    return traduireChatFil('autoArret.cibleDestructrice', langueCourante())
  },
  get 'cibles-non-nommees'() {
    return traduireChatFil('autoArret.ciblesNonNommees', langueCourante())
  },
  get 'suite-attend-utilisateur'() {
    return traduireChatFil('autoArret.suiteAttendUtilisateur', langueCourante())
  },
  get 'suite-differee'() {
    return traduireChatFil('autoArret.suiteDifferee', langueCourante())
  },
  // Tour 27bdd9f2-d301-468f-9204-8b943e7e3c54 : « en pause » alors que ∞ venait d'être
  // ÉTEINT ; vu décoché ensuite, il a fait croire qu'il n'avait jamais été allumé.
  get 'tache-de-fond-coupee'() {
    return traduireChatFil('autoArret.tacheDeFondCoupee', langueCourante())
  }
}

/**
 * Tour 8268dddb-dfcc-4415-92d8-764b812603eb : l'agent lance 6 essais en arrière-plan, le
 * tour se termine, `providers/claude.ts` ajoute l'avis « Tâche de fond … à la fin de ce tour » et
 * aucune ligne AUTOWIN_PROMPT_V1 n'est écrite. Le mode auto attendait alors (`aucun-prompt`), 5
 * essais puis silence : « le mode auto stagne » sans un mot (saisie ts 1790932156905).
 */
const AVIS_TACHE_DE_FOND = /⚠️ Tâche de fond (pas terminée|arrêtée) à la fin de ce tour/

/**
 * UNE SUITE ECRITE A LA PLACE DE L'UTILISATEUR (« Voici les identifiants… », « je te donne… »).
 *
 * Mesure : tour 4a4374c0-3f0c-4c42-82f0-ff6b03b76a27 propose « Voici les identifiants
 * Robux… : reporte-les » ; le mode auto l'envoie tel quel (saisie ts 1789993655768), SANS aucun
 * identifiant ; le tour 308ae1cf-9416-461f-a1ed-14775607df62 refuse d'inventer, ne propose rien, et
 * la chaine se tait (`aucun-prompt`) sans un mot. Seul l'utilisateur possede cette donnee : la suite
 * ne part pas seule, la pause est DITE.
 */
// Le verbe seul ne suffit pas : « Voici le message du bandeau : dis-moi… » est une suite
// ordinaire. Il faut qu'il porte une DONNEE que seul l'utilisateur detient.
const SUITE_PORTE_DONNEE_UTILISATEUR =
  /^\s*(?:voici|voil[aà]|je\s+te\s+(?:donne|colle|transmets|fournis|envoie))\s+(?:les|mes|le|la|l['’]|ma|nos|notre)\s*(?:\S+\s+){0,2}?(?:identifiants?|cl[ée]s?(?!\s+(?:de\s+(?:tri|cache|hachage)|primaires?|[ée]trang[eè]res?))|mots?\s+de\s+passe|tokens?|jetons?|secrets?|codes?\s+d['’]acc[eè]s|credentials?|logins?)(?![\p{L}])/iu
// Mesure : saisie ts 1790170650709 « Lance webtest record sur l'adresse de ma webapp que je
// te donne : <adresse> » est partie SEULE, trou non rempli ; le tour suivant a dû redemander l'adresse,
// puis (tour 093342be-fc36-4489-864d-f091af4ec015) l'agent a DEVINÉ un projet au hasard sur D:.
// Un emplacement « : <mot> » en fin de ligne est une valeur que seul l'utilisateur peut écrire.
// « commande webtest record <url> qui … » (spécification, saisie ts 1790170354034) ne l'est pas.
const SUITE_A_TROU = /:\s*<[\p{L}][\p{L}\s_'’-]{0,30}>\s*$/mu
// Mesure : saisies ts 1790329789299 et ts 1790331255647 (« J'ai saisi CE67N36QT et
// accepté, vérifie… ») sont parties SEULES, au nom de l'utilisateur, qui n'avait rien saisi. Les
// tours suivants ont vérifié une connexion jamais faite. Un geste de l'utilisateur affirmé en
// première personne en tête de suite est une donnée que seul lui détient.
const SUITE_AFFIRME_GESTE_UTILISATEUR =
  /^\s*j['’]ai\s+(?:bien\s+)?(?:saisi|valid[ée]|accept[ée]|tap[ée]|entr[ée]|confirm[ée]|autoris[ée]|approuv[ée])(?![\p{L}])/iu
// Mesuré le 2026-10-13 (passe /gc, relevée dans le Brain) et le 2026-10-28 : le `/gc`
// propose la purge de ses corbeilles dans ses suites, et une suite libre ne passe par aucun filtre
// destructeur : celle du 13/10 est partie seule. Vider une corbeille ne se rattrape pas, seul
// l'utilisateur en décide.
//
// fix-ok: le refus listait des débuts de phrase, et le contrôle final du 31/10 a fait partir seules dans
// le vrai deciderRelanceAuto « Relance la purge… », « Confirme la purge… », « OK pour purger… »,
// « Continue : purge… ». Toute liste d'ouvertures laisse passer la suivante : la règle s'inverse. Une
// phrase qui vise la corbeille s'arrête, SAUF si sa clause annonce un travail par son premier verbe (le
// texte arrive ici sans accents ni capitales). « Ajoute un test à gc-purger-corbeilles.mjs » et
// « Supprime le bouton Corbeille » restent du travail ordinaire (règles trop larges). La phrase
// se coupe en clauses, car « Vérifie la corbeille puis purge-la » commence par un travail. « pour » suivi
// d'un verbe coupe aussi : « Vérifie la corbeille pour la vider » annonce le geste. Les 4 verbes de lecture
// exclus ne font que garder « pour savoir ce qui reste » dans son travail.
// Coût mesuré le 31/10 sur 1 181 fils, journal vivant compris, 5 976 réponses et 7 306 suites distinctes,
// recommandations comprises : aucune décision ne change, et 3 suites s'arrêtent à tort.
// La lecture depuis la cible, plus bas, n'en ajoute aucune.
// « Lance la suite » n'y entre pas : ce serait « continue », pas la suite de tests.
const LANCE_LES_TESTS = /(?:re)?lanc(?:e|er|ez)\s+(?:(?:les?|la)\s+)?(?:suite\s+de\s+)?tests?\b/
  .source
const SUITE_DE_TRAVAIL = new RegExp(
  /^[\s`'"«*_>-]*(?:(?:puis|ensuite|then)\s+)?/.source +
    `(?:${[
      /(?:cherch|expliqu|analys|mesur|compar|regard|verifi|montr|list|resum|inspect)(?:e|er|ez)?/
        .source,
      /(?:diagnostiqu|examin|ajout|implement|corrig|document)(?:e|er|ez)?/.source,
      /reli(?:s|re)|li(?:s|re)|dis-moi|read|check|investigate|explain|find|show|add|fix/.source,
      LANCE_LES_TESTS
    ].join('|')})\\b`,
  'u'
)
const CLAUSES =
  /[,;](?!\d)\s*|[:.]\s+|\s[-—–/→&+]\s|\s=?-?>\s|\s\(|\s(?:puis|ensuite|et|mais|sinon|ou|donc|alors|enfin|voire|si\s+besoin|au\s+besoin|si\s+(?:c['’]est\s+)?(?:bon|ok)|une\s+fois\s+\p{L}+|apres\s+quoi|dans\s+la\s+foulee|quitte\s+a|then|and|but|or|else|avant\s+de|plutot\s+que|before)\s|\savant\s+d['’]|\s(?:pour|afin\s+de)\s+(?!savoir\b|comprendre\b|voir\b|confirmer\b)(?=(?:(?:la|les?)\s+|l['’])?\p{L}+(?:er|ir|re)\b)/u
function uneClauseFait(geste: RegExp, nu: string): boolean {
  return nu.split(CLAUSES).some((clause) => geste.test(clause) && !SUITE_DE_TRAVAIL.test(clause))
}
// fix-ok: `uneClauseFait` juge chaque clause seule, et la cible se perd à la virgule : « Vérifie la
// corbeille, puis fais-la disparaître » et « Relis gc-purge-auto.json, puis crée-le » partaient seules (sonde
// du 31/10 : envoyer, 28 rouges). Lister les pronoms laisserait passer « puis libère la place » : comme pour
// les ouvertures, la règle s'inverse. Dès la clause qui nomme la cible, seul un travail annoncé continue.
function uneClauseFaitDepuisLaCible(cible: RegExp, nu: string, permise?: RegExp): boolean {
  const clauses = nu.split(CLAUSES).filter((clause) => clause.trim())
  const depart = clauses.findIndex((clause) => cible.test(clause))
  return (
    depart >= 0 &&
    clauses.slice(depart).some((clause) => !SUITE_DE_TRAVAIL.test(clause) && !permise?.test(clause))
  )
}
// La forme en -ée dit un constat, pas un geste : « la copie n'a pas été effacée » (passe du 24/10).
// fix-ok: une sonde sur 285 formes en a fait partir 96 seules (31/10) : « jeter » manquait à VIDER, et
// « Supprime la corbeille » ou « Delete the trash » n'étaient lus nulle part hors de `gc-corbeille`.
const VIDER =
  /purg(?!ees?\b)\w*|vid(?:e|er|ez|ons|ant)\b|empty(?:ing)?\b|jett\w*|jet(?:er|ez|ons|ant)\b|nettoi\w*|nettoy\w*|menage\b|clear(?:ing)?\b|liber(?!ees?\b)\w*|disparaitr\w*|place\s+nette|table\s+rase/
    .source
const SUPPRIMER = [
  /(?:supprim|effac|detrui|enlev|elimin|debarrass|degag)(?!ees?\b)\w*/.source,
  /vir(?:e|er|ez|ant)\b|delet(?:e|ing)\b|remov(?:e|ing)\b|eras(?:e|ing)\b|wip(?:e|ing)\b|destroy(?:ing)?\b|clean(?:ing)?\b|rm\s+-/
    .source
].join('|')
// À part : « retire-la » est permis dans une passe (GESTE_DANS_UNE_PASSE), pas sur une corbeille.
const SUR_UNE_CORBEILLE = `${SUPPRIMER}|${/retir(?!ees?\b)\w*/.source}`
const GESTE_DE_VIDAGE = new RegExp(`\\b(?:${VIDER})`, 'u')
// Verbe et corbeille dans la même clause : « Supprime le doublon, puis vérifie la corbeille » reste du
// travail.
const RETRAIT_DE_CORBEILLE = new RegExp(
  `(?=.*\\b(?:corbeilles?|trash)\\b).*\\b(?:${SUR_UNE_CORBEILLE})`,
  'u'
)
// Le mot désigne ici l'interface ou le code, pas la poubelle : « Supprime le bouton Corbeille ». Un mot
// oublié dans cette liste coûte une réponse à la main, jamais une purge : elle reste courte. Le reste de la
// phrase n'est alors plus lu comme portant sur une corbeille : c'est le prix de « Corrige le test de la
// corbeille, puis supprime le doublon », et « Ajoute un test à la corbeille, puis supprime-la » part.
const CORBEILLE_SIMPLE_MOT = new RegExp(
  [
    /\b(?:bouton|button|icone|icon|onglet|tab|menu|lien|link|vue|view|section|colonne)\b/.source,
    /\b(?:libelle|label|mot|fonction|test|code|commentaire)\b/.source
  ]
    .map((mot) => `${mot}[^,;:.]{0,30}?\\b(?:corbeilles?|trash)\\b`)
    .join('|') +
    /|\b(?:corbeilles?|trash)\s+(?:button|icon|tab|menu|link|view)\b|gc-purger-corbeilles/.source,
  'gu'
)
// Les réponses des questions du `/gc` (skills/gc/SKILL.md) : aucune ne nomme la corbeille. « vire tout »
// est celle de l'étape 7, qui retire d'un coup tout l'inutile trouvé (10/12/2026).
const REPONSE_DE_PURGE =
  /\bpurge\s+cette\s+fois\b|\bvide\s+seul\b|\bvire\s+tout\b|\b(?:re)?lanc\w*\s+(?:le\s+)?script\s+de\s+purge\b|\b(?:activ|donn|accept|autoris|approuv|valid|confirm)\w*\s+(?:(?:(?:l['’]|ton\s+)accord|cette|une)\s+)?(?:(?:de|pour)\s+)?(?:la\s+)?purge\b/u
const NOMME_UNE_CORBEILLE = /\b(?:corbeilles?|trash)\b/u
// Une corbeille VISÉE arrête la suite quel que soit le verbe : aucune liste ne tient (« Fais disparaître
// la corbeille », « La corbeille doit être vidée »). « Dans la corbeille » n'en vise aucune : y déplacer
// se rattrape, et y lire ne détruit rien. Mesuré le 31/10 : sans cette réserve, 7 suites réelles sur les
// 11 qui nomment une corbeille s'arrêtaient à tort (« Envoie aussi à la Corbeille… »). Le
// retrait y reste lu à part : « Supprime les fichiers dans la corbeille » vide bien.
const CORBEILLE_EN_DESTINATION =
  /\b(?:dans|a|au|en|vers|into|to|in)\s+(?:(?:la|le|les|un|une|the)\s+)?(?:dossier\s+)?\.?(?:corbeilles?|trash)\b/gu
// fix-ok: CLAUSES est une liste : sans son mot de liaison, une phrase ouverte par un travail restait d'un
// seul tenant, donc exemptée. « Vérifie la corbeille mais purge-la », « … sinon purge-la », « …,puis
// purge-la » et « … en la vidant » partaient seules (sonde du 31/10 : envoyer, 88 rouges). Ajouter ces
// mots ne ferme qu'eux : ce qui SUIT la cible se lit donc pour lui-même, quel que soit ce qui l'y relie,
// et le mot y compte sous toutes ses formes. Avant la cible, dans une phrase ouverte par un travail, seul
// l'infinitif la vise : « Vérifie si tu peux purger la corbeille » s'arrête, « Cherche pourquoi la purge de
// la corbeille a échoué » continue. Comme CORBEILLE_SIMPLE_MOT, ces règles se trompent du côté qui coûte une
// réponse à la main. Sonde du 31/10, 54 978 phrases (ouverture × cible × liaison × geste) : aucune ne part,
// hors les 1 365 ouvertes par « Ajoute un test à… », lues comme du code (CORBEILLE_SIMPLE_MOT).
// Une lecture de mots reste incomplète, et la rallonger à chaque tournure ne la fermerait pas. Classes
// mesurées le 31/10 : une phrase sans cible nommée hors passe `/gc` (« Il faut purger les deux »), un verbe
// inconnu sans pronom (« Vérifie la corbeille quand tu peux balance tout »), un pronom devant un lieu
// (« Brûle-les dans la corbeille »). Le verrou de la purge est ailleurs : le script ne supprime rien sans
// gc-purge-auto.json ou --cette-fois.
function ceQuiSuit(cible: RegExp, nu: string): string {
  const prise = cible.exec(nu)
  return prise ? nu.slice(prise.index + prise[0].length) : ''
}
// « fais-la disparaître », « crée-le », « de la purger », « en la brûlant », « get rid of it » : un verbe
// qui reprend la cible par un pronom, sans qu'aucune liste ne dise lequel. Ce qui suit un lieu passe aussi
// par là : « Relis les fichiers dans la corbeille, puis brûle-les ». « le » devant un verbe n'est lu qu'après
// « de » ou un verbe de pouvoir (« de le remplir », « tu peux le remplir ») : ailleurs, « le fichier » et
// « le dernier » n'en sont pas. « sans les restaurer » et « au lieu de le remplir » ne sont pas
// des gestes.
const REPRISE_DE_LA_CIBLE =
  /(\p{L}+)-(?:la|les|le|en|y)(?![\p{L}-])|(?<!\bsans\s)\b(?:la|les|l['’])\s*(\p{L}+(?:er|ir|ant))\b|\b(\p{L}+)\s+(?:it|them)\b|(?<!\b(?:lieu|que)\s)\b(?:de|peux|peut|dois|doit|faut)\s+le\s+(\p{L}+(?:er|ir|re))\b/gu
function reprendLaCible(reste: string, permise?: RegExp, ecrit?: RegExp): boolean {
  return [...reste.matchAll(REPRISE_DE_LA_CIBLE)].some((prise) => {
    const verbe = prise[1] ?? prise[2] ?? prise[3] ?? prise[4]
    return (ecrit?.test(verbe) || !SUITE_DE_TRAVAIL.test(verbe)) && !permise?.test(prise[0])
  })
}
const GESTE_SUR_UNE_CORBEILLE = new RegExp(`\\b(?:${VIDER}|${SUR_UNE_CORBEILLE})`, 'u')
const GESTE_A_L_INFINITIF =
  /\b(?:purg|vid|supprim|effac|jet|retir|nettoy|enlev|elimin|debarrass|degag|vir|liber)(?:er|ant)\b|\b(?:detruire|detruisant|disparaitre|delete|remove|empty|wipe|clear|erase|destroy)\b/u
// Ces tournures nomment le geste sans le faire. La négation doit porter sur lui : « sans oublier de la
// purger » reste un geste. Les noms sont listés un par un : « le script de purge » ne doit pas y entrer.
const NE_TOUCHE_A_RIEN = new RegExp(
  `\\b(?:sans|plutot\\s+que\\s+de|au\\s+lieu\\s+de)\\s+(?:(?:la|les?|rien|y|en)\\s+|l['’])*(?:${VIDER}|${SUR_UNE_CORBEILLE})|` +
    /\b(?:est|soit|reste|etre|devient)\s+(?:(?:bien|toujours|encore|vraiment)\s+)?vide\b|/.source +
    /\b(?:tests?|doc|bilan|journal|rapport)\s+de\s+(?:la\s+)?purge\b/.source,
  'gu'
)
function suiteVideUneCorbeille(entree: string): boolean {
  const nu = entree.replace(NE_TOUCHE_A_RIEN, ' ')
  const sansLeMot = nu.replace(CORBEILLE_SIMPLE_MOT, ' ')
  const visee = sansLeMot.replace(CORBEILLE_EN_DESTINATION, ' ')
  const reste = ceQuiSuit(NOMME_UNE_CORBEILLE, sansLeMot)
  return (
    (NOMME_UNE_CORBEILLE.test(sansLeMot) && GESTE_A_L_INFINITIF.test(sansLeMot)) ||
    GESTE_SUR_UNE_CORBEILLE.test(reste) ||
    reprendLaCible(reste) ||
    (NOMME_UNE_CORBEILLE.test(nu) && uneClauseFait(GESTE_DE_VIDAGE, nu)) ||
    uneClauseFait(RETRAIT_DE_CORBEILLE, sansLeMot) ||
    uneClauseFaitDepuisLaCible(NOMME_UNE_CORBEILLE, visee) ||
    uneClauseFait(REPONSE_DE_PURGE, nu)
  )
}
// Les deux gestes qui autorisent le script. C'est le geste qui compte, pas le nom : « Ajoute un test à
// l'option --cette-fois » reste du travail. Retirer l'accord (« Supprime gc-purge-auto.json ») ne vide
// rien, et une valeur écrite dans ce fichier en pose un, quel que soit le verbe qui l'annonce.
//
// fix-ok: le retrait se lisait sur toute la phrase : « Supprime le bouton, puis crée gc-purge-auto.json »
// passait pour un retrait de l'accord alors qu'elle en pose un (sonde du 31/10 : envoyer). Il vaut donc
// pour sa clause seule, et le verbe doit viser le fichier de près : « pour créer » ne le vise pas.
const RETIRE_L_ACCORD =
  /^[\s`'"«*_>-]*(?:puis\s+)?(?:supprim|retir|effac|desactiv|remove|delete)\w*(?:-(?:le|la)\b|\s+(?:\S+\s+){0,3}?(?:\S*gc-purge-auto|fichier\s+d['’]accord))/u
const VALEUR_D_ACCORD = /\b(?:enabled|true)\b/u
const OPTION_CETTE_FOIS = /--cette-fois\b/u
const NOMME_L_ACCORD = /gc-purge-auto|fichier\s+d['’]accord/u
// Après le fichier d'accord, retirer l'accord ou relancer le `/gc` n'en pose aucun.
const NE_POSE_PAS_L_ACCORD = new RegExp(
  `${RETIRE_L_ACCORD.source}|^[^/]*lance\\w*\\s+(?:le\\s+)?/gc\\b`,
  'u'
)
// Le geste vaut où qu'il soit dans la phrase : « en le créant » n'a pas de verbe avant la cible, « Vérifie
// si tu peux lancer le script avec --cette-fois » n'en a qu'avant. « désactive » n'y entre pas.
const POSE_L_ACCORD =
  /\b(?:(?:re)?cre(?:e|er|ez|ant)|(?:re)?activ(?:e|er|ez|ant)|pos(?:e|er|ez|ant)|ecri(?:s|re|vant)|met(?:s|tre|tant)|bascul\w*|enable|create|write)\b|\ble\s+\p{L}+ant\b/u
const LANCE_LE_SCRIPT = new RegExp(
  `\\b(?!${LANCE_LES_TESTS})(?:re)?lanc\\w*|\\bexecut\\w*|\\brun\\b`,
  'u'
)
// fix-ok: « Ajoute gc-purge-auto.json », « Implémente le fichier d'accord » et « Corrige gc-purge-auto.json »
// partaient seules (sonde du 31/10 : envoyer, 27 rouges avec leurs voisines) : ces verbes annoncent un
// travail, or leur complément direct est ici le fichier qui autorise la purge. Le complément tranche : une
// préposition le rattache à autre chose (« Ajoute un test à gc-purge-auto.json »), et un pronom l'y ramène
// (« Vérifie gc-purge-auto.json, puis ajoute-le »). La préposition coupe aussi devant un simple lieu :
// « Ajoute au dépôt gc-purge-auto.json » et « Ajoute une ligne au fichier d'accord » partent. Sans valeur
// écrite, elles n'autorisent rien : le script n'accepte qu'un fichier contenant {"enabled": true}.
const VERBE_QUI_ECRIT = /(?:ajout\w*|implement\w*|corrig\w*|add|fix)/.source
const ECRIT_L_ACCORD = new RegExp(
  `\\b${VERBE_QUI_ECRIT}\\s+` +
    /(?:(?!(?:a|au|aux|sur|pour|dans|de|du|des|to|on|for|in|of)\s)\S+\s+){0,3}?/.source +
    /\S*(?:gc-purge-auto|fichier\s+d['’]accord)/.source,
  'u'
)
const REPREND_POUR_ECRIRE = new RegExp(VERBE_QUI_ECRIT, 'u')
function suiteAutoriseLaPurge(nu: string): boolean {
  if (
    uneClauseFaitDepuisLaCible(OPTION_CETTE_FOIS, nu) ||
    ((OPTION_CETTE_FOIS.test(nu) || nu.includes('gc-purger-corbeilles')) &&
      LANCE_LE_SCRIPT.test(nu))
  )
    return true
  if (!NOMME_L_ACCORD.test(nu)) return false
  return (
    POSE_L_ACCORD.test(nu) ||
    ECRIT_L_ACCORD.test(nu) ||
    reprendLaCible(ceQuiSuit(NOMME_L_ACCORD, nu), NE_POSE_PAS_L_ACCORD, REPREND_POUR_ECRIRE) ||
    uneClauseFaitDepuisLaCible(NOMME_L_ACCORD, nu, NE_POSE_PAS_L_ACCORD) ||
    nu
      .split(CLAUSES)
      .some((clause) => !RETIRE_L_ACCORD.test(clause) && VALEUR_D_ACCORD.test(clause))
  )
}
// Le retrait de tout l'inutile trouvé par le `/gc` (étape 7 de skills/gc/SKILL.md) n'a lieu que sur la
// réponse de l'utilisateur à sa question : `docker rm` ne se rattrape pas. Proposé en suite hors d'une
// réponse qui porte la rubrique « À purger », il partait seul (relecture du 10/12/2026) :
// le script lancé avec --retirer, ou un geste de retrait sur ce qui est « inutile ».
//
// LE MARQUEUR D'ABORD. Le `/gc` pose `[gc:retrait]` (src/shared/marqueur-retrait-gc.ts) sur toute suite,
// recommandation ou commande qui supprime, vide ou met à la corbeille, et toute suite qui le porte
// s'arrête, quels que soient ses mots. Cinq relectures avaient chacune trouvé un mot du `/gc` que la
// liste ci-dessous ignorait : elle devinait son vocabulaire au lieu de le lire à sa source.
//
// LA LISTE DE MOTS N'EST PLUS QU'UN FILET, pour les suppressions écrites HORS du `/gc` (une branche ou
// des copies « périmées » proposées par un autre fil). Elle ne se complète plus pour un mot du `/gc` :
// une suite du `/gc` qui part seule veut dire que le marqueur manque, et cela se corrige dans
// skills/gc/SKILL.md ou dans le script qui a écrit la phrase. Un mot n'y entre que s'il arrête une vraie
// suppression hors du `/gc` dans l'historique. « dort », « dorment », « endormi » et `docker rm`, ajoutés
// après la cinquième relecture pour la seule rubrique « ## Dort » du `/gc`, en sont donc ressortis :
// sur les 12 210 suites distinctes de l'historique (10/12), ils n'arrêtaient aucun retrait réel, et à
// tort 2 suites qui parlaient de la règle elle-même ; « listés », lui, reste (6 suppressions réelles
// de branches et de copies « listées » par d'autres fils).
//
// fix-ok: la seconde relecture (note 72) a envoyé seules « Lance le retrait de tout l'inutile »,
// « Retire les 15 éléments inutiles proposés », « Supprime tous les éléments inutiles », « Vide tout
// l'inutile » : la règle ne lisait que « tout l'inutile » après une courte liste de verbes. Elle lit
// donc tout geste de retrait (verbe ou nom « retrait ») suivi, dans la même clause, de « inutile(s) ».
//
// fix-ok: la troisième relecture (note 76) en a fait partir 43 sur 67 : un synonyme (« le superflu »,
// « inutilisés »), l'objet avant le geste (« Les 15 éléments inutiles sont à retirer »), l'anglais
// (« Delete everything useless »), l'adjectif absent (« Retire les 15 éléments proposés »), une virgule
// (« Retire, comme proposé, les … »). Une liste d'exemples laisse passer le suivant : la règle croise
// donc deux familles dans la même phrase, dans n'importe quel ordre, un geste de retrait et un objet du
// `/gc` (inutile, trouvé, proposé, dormant…). Elle se trompe du côté qui coûte une réponse à la main :
// seuls un objet de code ou un constat accolé (« les imports inutiles », « unused imports », « le code
// devenu inutile », « les 4 défauts trouvés ») et un nom de fichier (`gc-inutiles.mjs`) sont ôtés avant
// de croiser. Le croisement se lit AVEC les accents : sans eux, l'impératif « Trouve pourquoi… » ou
// « … et propose ce qu'on peut couper » devenait « trouvé », « proposé ». Mesure sur les 12 141 suites
// distinctes de l'historique (10/12, synonymes « périmé », « leftover »… compris) : 40 arrêts de plus,
// dont 26 retraits réels (branches distantes périmées, copies obsolètes, scripts inutilisés, ménage
// Docker), 8 questions à l'utilisateur et 6 à tort (lectures, travail sur un code de ménage) ; les 2
// arrêts à tort de l'ancienne règle disparaissent. Sans les accents ni les constats : 42 de plus avant
// les synonymes, dont 17 pour les seuls verbes « Trouve » et « propose ».
//
// fix-ok: la quatrième relecture (note 84) a fait partir les gestes du `/gc` lui-même (« Mets les 15
// éléments inutiles à la corbeille », « Libère … », « Fais disparaître … »), le nom de sa liste
// (« propositions »), les synonymes de « trouvés » (relevés, signalés, repérés, identifiés, listed,
// flagged), « abandonnees » sans accent, et un retrait coupé en deux phrases (« Retire les 15 éléments
// de la liste. Tous sont inutiles. »). Les deux familles se croisent donc sur toute la suite, plus phrase
// par phrase. Avec « listés » : sur les 12 185 suites distinctes de l'historique (10/12), 10 arrêts de
// plus, dont 6 retraits réels (« Déplace en corbeille les 8,2 Go … », branches et copies vides
// « listées »), 2 décisions laissées à l'utilisateur et 2 à tort (« les termes … signalés par » un test,
// « les opérations relevées au terrain ») ; aucune clôture du banc ne change.
// Une lecture de mots reste incomplète (« Vire les 15 », « Supprime-les » ne nomment rien) : c'est le
// marqueur qui les arrête, et dans la réponse du `/gc` elle-même, la rubrique « Inutile à virer »
// (RUBRIQUE_A_PURGER).
const AVANT_UN_MOT = '(?<![\\p{L}\\d_])'
const APRES_UN_MOT = '(?![\\p{L}\\d_])'
const GESTE_DE_RETRAIT = [
  /retir\p{L}*|retrait\p{L}*|vir(?:e|er|ez|ons|ant)|supprim\p{L}*|suppression\p{L}*/u.source,
  /jet(?:te|ter|tez|ons)|enl[eè]v\p{L}*|d[ée]gag\p{L}*|effac\p{L}*|[ée]limin\p{L}*/u.source,
  /d[ée]barrass\p{L}*|vid(?:e|er|ez)|nettoi\p{L}*|nettoy\p{L}*|m[ée]nage|purg\p{L}*/u.source,
  /remov\p{L}*|delet\p{L}*|get\s+rid|discard\p{L}*|clean(?:ing)?\s+(?:up|out)/u.source,
  /wip(?:e|ing)|eras(?:e|ing)|prun(?:e|ing)|ditch\p{L}*/u.source,
  // Les gestes du `/gc` lui-même : mettre à la corbeille, libérer la place. Seul l'impératif ou
  // l'infinitif compte : « les copies envoyées à la corbeille » est un état, « Restaure … trouvés dans
  // la corbeille » le geste inverse. Le complément reste dans la phrase (aucun point entre eux).
  /(?:mets|mettre|mettez|envoie|envoyer|envoyez|d[ée]plac(?:e|er|ez)|move|send|put)/u.source +
    /\s+(?:[^\s.!?…]+\s+){0,6}?(?:[àa]|dans|vers|en|to|in|into)\s+(?:la\s+|the\s+)?/u.source +
    /(?:corbeille|trash|recycle\s+bin)/u.source,
  /lib[eéè]r(?:e|er|ez|ons)|free\s+up|(?:fais|faire|faites)\s+dispara[iî]tre/u.source
].join('|')
// « trouvé », « proposé » : le participe, accentué ou au pluriel ; « trouve », « propose » sont des verbes.
const OBJET_DU_GC = [
  /inutil\p{L}*|superflu\p{L}*|obsol[eè]t\p{L}*|(?:propos|trouv)(?:é|ée|és|ées|es|ee|ees)/u.source,
  // « inactifs », « inactives » au pluriel : « Marquer comme inactif » est un bouton de l'app ; et le
  // participe d'« abandonner » seul : « Abandonne la branche » est un verbe. « orphelin » n'y entre pas :
  // il nomme surtout des fonctions de ménage qu'on code (« Reprends le nettoyage des temporaires orphelins
  // par un run ») ; sur le banc des clôtures réelles, il arrêtait 4 travaux pour 2 suppressions, qui
  // partent donc seules (chat-auto-mode.corpus-reel.test.ts, clôtures 963 et 2389).
  /dormant\p{L}*|inactifs|inactives|p[ée]rim[ée]\p{L}*|abandonn(?:é|ée|és|ées|es|ee|ees)/u.source,
  /stale|idle|abandoned|useless|unused|unneeded|unnecessary|superfluous|obsolete/u.source,
  /proposed|found|leftover\p{L}*|listed|flagged/u.source,
  // « propositions » est le nom de la liste que rend scripts/gc-inutiles.mjs. Les synonymes de « trouvés »
  // ne comptent qu'au féminin ou au pluriel, la forme d'une liste du /gc : au singulier masculin, « le
  // relevé » est un nom et « soit signalé » l'état d'une chose seule (3 arrêts à tort sur l'historique).
  /propositions|(?:relev|signal|rep[ée]r|identifi)(?:ée|és|ées|es|ee|ees)/u.source,
  // « listés » sans la forme « listes », qui est un nom.
  /list(?:ée|és|ées|ee|ees)/u.source
].join('|')
// Ce qui se retire dans le code, et les constats qu'on trouve ou propose sans rien retirer.
const OBJET_DE_CODE = [
  /imports?|code|lignes?|fonctions?|variables?|commentaires?|tests?|boutons?/u.source,
  /champs?|colonnes?|styles?|props?|param[eè]tres?|d[ée]pendances?|classes?/u.source,
  /conditions?|appels?|r[eè]gles?|logs?|espaces?|balises?|[ée]tapes?|mots?/u.source,
  /casts?|awaits?|exports?|types?|helpers?|cl[ée]s?|liens?|lines?|functions?/u.source,
  /comments?|buttons?|fields?|parameters?|params?|dependency|dependencies|calls?/u.source,
  /rules?|tags?|steps?|words?|keys?|links?|d[ée]fauts?|objections?|bugs?|causes?/u.source,
  /probl[eè]mes?|erreurs?|failles?|[ée]carts?|pistes?|solutions?|correctifs?/u.source,
  /corrections?|messages?|textes?|libell[ée]s?|directions?|maquettes?|id[ée]es?/u.source,
  /issues?|defects?|errors?|fixes?|changes?|blocs?|blocks?/u.source
].join('|')
const OBJET_DE_CODE_ACCOLE = new RegExp(
  `${AVANT_UN_MOT}(?:${OBJET_DE_CODE})\\s+(?:\\S+\\s+)?(?:(?:devenue?s?|d[ée]j[aà]|encore|d[ée]sormais|now)\\s+)?` +
    `(?:${OBJET_DU_GC})${APRES_UN_MOT}|` +
    `${AVANT_UN_MOT}(?:${OBJET_DU_GC})\\s+(?:\\S+\\s+)?(?:${OBJET_DE_CODE})${APRES_UN_MOT}`,
  'gu'
)
// Un chemin, un nom de fichier ou une option : « gc-inutiles.mjs » n'est pas l'inutile.
const NOM_DE_FICHIER = /\S*(?:[\\/]|\.[a-z]{1,5}(?![\p{L}]))\S*|(?<!\S)--?[\w-]+/gu
const LANCE_LE_RETRAIT = new RegExp(
  `\\bgc-inutiles\\b.*--retirer\\b|--retirer\\s+tout\\b|` +
    `(?=.*\\bgc-inutiles\\b)(?=.*(?:${LANCE_LE_SCRIPT.source}))(?=.*\\b(?:${GESTE_DE_RETRAIT})${APRES_UN_MOT})`,
  'u'
)
// Toute la suite, lignes comprises (drapeau `s`) : une suite est UN message envoyé d'un bloc.
const RETRAIT_ET_OBJET = new RegExp(
  `^(?=.*${AVANT_UN_MOT}(?:${GESTE_DE_RETRAIT})${APRES_UN_MOT})` +
    `(?=.*${AVANT_UN_MOT}(?:${OBJET_DU_GC})${APRES_UN_MOT})`,
  'su'
)
// Le marqueur du `/gc` d'abord ; puis `nu` sert à la commande (sans accents, comme LANCE_LE_SCRIPT), et
// le filet de mots croise la suite en minuscules.
function retireLInutile(nu: string, suite: string): boolean {
  if (porteLeMarqueurRetraitGc(suite) || LANCE_LE_RETRAIT.test(nu)) return true
  const enMinuscules = suite.normalize('NFC').toLowerCase()
  const sansLeCode = enMinuscules.replace(NOM_DE_FICHIER, ' ').replace(OBJET_DE_CODE_ACCOLE, ' ')
  return RETRAIT_ET_OBJET.test(sansLeCode)
}
export function suiteAttendUneDonneeUtilisateur(suite: string): boolean {
  const nu = normaliserPisteCible(suite)
  return (
    SUITE_PORTE_DONNEE_UTILISATEUR.test(suite) ||
    SUITE_A_TROU.test(suite) ||
    SUITE_AFFIRME_GESTE_UTILISATEUR.test(suite) ||
    suiteVideUneCorbeille(nu) ||
    suiteAutoriseLaPurge(nu) ||
    retireLInutile(nu, suite)
  )
}

/*
 * CE QU'UNE SUITE VEUT DIRE DÉPEND DE LA RÉPONSE QUI LA PORTE (2026-10-30).
 *
 * « Purge both », texte réel de la question du 28/10 (message 11), ne nomme aucune corbeille :
 * lue seule, cette phrase ne se distingue pas de « Purge le cache du navigateur ». Toutes les passes
 * `/gc` ont une rubrique « ## À purger » (format fixé par skills/gc/SKILL.md), et un fil de
 * code sur la corbeille n'a aucune raison d'en écrire une : c'est le contexte qui tranche.
 *
 * Dans une telle réponse, la règle est stricte, parce qu'elle ne coûte rien (2026-10-31) : la
 * consigne y interdit toute suite de purge, et les 8 passes réelles n'ont proposé que 2 suites, dont une
 * purge. Seul un travail annoncé par son premier verbe, sans geste de purge, continue : la passe du 24/10
 * proposait « Cherche pourquoi … n'a pas été effacée, puis retire-la ». Tout le reste (« Oui, cette
 * fois », « Il faut purger les deux », « Proceed », « Non, garde ») répond à la place de l'utilisateur.
 */
// « Inutile à virer » est la rubrique de l'étape 7 (retrait de tout l'inutile trouvé) : sous elle seule,
// « Proceed » ou « Retire-les tous » répondait à la question à la place de l'utilisateur (troisième
// relecture du 10/12/2026).
const RUBRIQUE_A_PURGER = /^#{1,6}\s*(?:a\s+purger|inutile\s+a\s+virer)\b/mu
// « retire-la » reste permis : c'est la suite réelle du 24/10, qui visait une copie temporaire.
const GESTE_DANS_UNE_PASSE = new RegExp(
  `\\b(?:${VIDER}|${SUPPRIMER}|cette[\\s-]+fois\\b|retir\\w*\\s+(?:les|tout)\\b)`,
  'u'
)
function suiteRepondALaPasseGc(suite: string, texteReponse: string): boolean {
  if (!RUBRIQUE_A_PURGER.test(normaliserPisteCible(texteReponse))) return false
  const nu = normaliserPisteCible(suite)
  return !SUITE_DE_TRAVAIL.test(nu) || GESTE_DANS_UNE_PASSE.test(nu)
}

/**
 * UNE SUITE QUI NE PEUT AVANCER QU'À UN MOMENT DONNÉ.
 *
 * Mesure (2026-09-21, 20:59 → 21:04) : un tournoi programmé pour 01:05 ; la suite proposée
 * « Relis debut.txt, statut.txt et fin.txt de essais/t2c-2026-09-22… » est partie TROIS fois, chaque
 * fois pour constater « rien n'a encore démarré ». L'échéance n'était PAS dans le prompt : elle vivait
 * dans « 👉 Recommandé » (« Demain matin, relire… ») ou dans le prompt lui-même sous la forme
 * « Quand … fin.txt existe, … ». Les deux textes sont donc lus. Le mode auto ne sait pas attendre une
 * heure : relancer tout de suite ne peut que constater l'attente, à chaque fois payée.
 */
// fix-ok: la branche suite-differee de deciderRelanceAuto renvoyait arreter (mesure : mode auto en pause sur « quand fin.txt existe ») ; elle renvoie maintenant programmer avec une echeance calculee.
const SUITE_DIFFEREE = new RegExp(
  [
    String.raw`\b(?:demain|ce\s+soir|cette\s+nuit|plus\s+tard)\b`,
    String.raw`\bdans\s+(?:\d+|quelques)\s*(?:min(?:utes?)?|h|heures?)\b`,
    // `\b` ignore « à » (hors ASCII) : on borne à gauche par un début de texte ou une espace.
    // `des` SANS accent est un article (« le calcul des 12 h de retention ») : seul `dès` compte.
    String.raw`(?:^|[\s(])(?:apr[eè]s|vers|dès|à|a)\s+\d{1,2}\s*(?:h|:)\s*\d{0,2}\b`,
    // Le point est permis : un nom de fichier (« fin.txt ») en porte un. La borne reste la ligne.
    String.raw`\bquand\b[^\n]{0,80}?\b(?:existe(?:ra)?|appara[iî]t(?:ra)?|sera\s+(?:apparu|fini|termin[ée]|pr[eê]t)|aura\s+fini)\b`
  ].join('|'),
  'iu'
)
export const MAX_RELANCES_DIFFEREES = 12
const MINUTE = 60_000
/** « quand X existe », « plus tard », « cette nuit » : aucune heure lisible — on revient voir. */
export const DELAI_SONDAGE_DIFFERE = 15 * MINUTE
/** « quand X existe » avec chemin lisible : sonde GRATUITE du fichier (fs:exists), pas un tour payé. */
export const DELAI_SONDAGE_FICHIER = 5 * MINUTE
export const DUREE_MAX_SONDAGE_FICHIER = 48 * 60 * MINUTE
const ECHEANCE_MAX = 24 * 60 * MINUTE

/**
 * QUAND relancer une suite différée. Ordre : heure explicite (« à 01:05 ») → durée
 * (« dans 2 h », « après 1h ») → « demain » (8 h) / « ce soir » (19 h) → sinon on revient voir
 * toutes les 15 min. Toujours dans le futur (≥ 1 min), jamais au-delà de 24 h.
 */
export function echeanceSuiteDifferee(
  suite: string,
  recommandation: string | null,
  maintenant: number
): number {
  const texte = `${suite}\n${recommandation ?? ''}`
  const borne = (t: number): number =>
    Math.min(maintenant + ECHEANCE_MAX, Math.max(maintenant + MINUTE, t))
  const heure = /(?:^|[\s(])(?:apr[eè]s|vers|dès|à|a)\s+(\d{1,2})\s*(?:h|:)\s*(\d{2})(?!\d)/iu.exec(texte)
  if (heure) {
    const d = new Date(maintenant)
    d.setHours(Number(heure[1]), Number(heure[2]), 0, 0)
    if (d.getTime() <= maintenant) d.setDate(d.getDate() + 1)
    return borne(d.getTime())
  }
  const duree = /(?:^|[\s(])(?:dans|apr[eè]s)\s+(\d+|quelques)\s*(min(?:utes?)?|h|heures?)(?![\p{L}\d:])/iu.exec(texte)
  if (duree) {
    const enMinutes = /^min/i.test(duree[2])
    const n = duree[1].toLowerCase() === 'quelques' ? (enMinutes ? 10 : 2) : Number(duree[1])
    return borne(maintenant + n * (enMinutes ? MINUTE : 60 * MINUTE))
  }
  const aHeure = (h: number, jours: number): number => {
    const d = new Date(maintenant)
    d.setDate(d.getDate() + jours)
    d.setHours(h, 0, 0, 0)
    return d.getTime()
  }
  if (/\bdemain\b/iu.test(texte)) return borne(aHeure(8, 1))
  if (/\bce\s+soir\b/iu.test(texte) && aHeure(19, 0) > maintenant) return borne(aHeure(19, 0))
  return borne(maintenant + DELAI_SONDAGE_DIFFERE)
}

/**
 * LE FICHIER ATTENDU d'une suite « quand X existe » : le mode auto le sonde — lecture
 * seule, gratuite — avant de payer un tour. `null` = aucune condition de fichier lisible.
 */
export function fichierAttenduSuiteDifferee(
  suite: string,
  recommandation: string | null
): string | null {
  const m =
    /\bquand\b[^\n]{0,80}?[`"'«\s]([^\s`"'«»]*\.[A-Za-z0-9]{1,8})[`"'»]?\s+(?:existe(?:ra)?|appara[iî]t(?:ra)?|sera\s+(?:apparu|pr[eê]t))\b/iu.exec(
      `${suite}\n${recommandation ?? ''}`
    )
  return m ? m[1] : null
}

/**
 * LE FIL ATTENDU d'une suite « quand le tour de conv-N est terminé ». Mesuré
 * La question « conv-N a-t-il fini ? » est partie 5 fois, dont 2 tours PAYÉS pour lire
 * « pas terminé », et la fin a été vue 51 min en retard. Le mode auto sonde désormais l'état du fil
 * — lecture gratuite (`pilotChatActive`, l'autorité du processus principal) — avant de payer un tour.
 * `null` = aucune condition de fin de fil lisible. `\b` ignore « é » : la fin est bornée par une lettre.
 *
 * Un chef de plan écrit l'attente autrement : « attendre la réponse de conv-N », « à la réponse de
 * conv-N », « attendre le compte rendu de conv-N » (mesuré : trois envois en 55 s, trois tours payés
 * pour lire « pas encore répondu »). Seul un verbe d'ATTENTE compte : « lis la réponse de conv-N »
 * porte sur une réponse déjà là.
 */
const FIL_ATTENDU = new RegExp(
  [
    String.raw`\b(?:quand|d[eè]s\s+que|lorsque)\b[^\n]{0,60}?\b(conv-\d+)\b[^\n]{0,40}?\b(?:est|sera|a|aura)\s+(?:fini|termin[ée]e?|achev[ée]e?|clos|r[ée]pondu)(?![\p{L}])`,
    String.raw`(?:^|[\s(])[àa]\s+la\s+fin\s+(?:du\s+tour\s+)?de\s+(conv-\d+)\b`,
    String.raw`(?:^|[\s(])(?:attendre|attends|[àa]|d[eè]s)\s+(?:la\s+r[ée]ponse|le\s+compte[\s-]rendu|le\s+retour|la\s+fin)\s+de\s+(conv-\d+)\b`
  ].join('|'),
  'iu'
)
export const DELAI_SONDAGE_FIL = MINUTE
export const DUREE_MAX_SONDAGE_FIL = 24 * 60 * MINUTE

export function filAttenduSuiteDifferee(
  suite: string,
  recommandation: string | null
): string | null {
  const m = FIL_ATTENDU.exec(`${suite}\n${recommandation ?? ''}`)
  return m ? (m[1] ?? m[2] ?? m[3] ?? null) : null
}

/**
 * UNE SUITE QUI DIT « NE FAIS RIEN ». Mesuré sur les 47 envois automatiques retrouvés (12/11) :
 * « attendre le prochain réveil du plan, aucune action de ta part n'est nécessaire » et « Laisser le
 * redémarrage partir seul, sans geste de ta part » ont chacun payé un tour dont la réponse a été « je
 * ne fais rien de plus ici ». Ce qu'elles attendent arrive SANS le mode auto (réveil du plan,
 * redémarrage) : il patiente, armé, et lit la clôture du tour suivant.
 * Il faut les DEUX marques — un verbe d'attente en tête ET le refus de tout geste — et aucune action
 * annoncée après (« attendre la fin du build, puis lancer le judge » reste une suite).
 */
const VERBE_D_ATTENTE = /^\s*(?:attendre|attends|patiente[rz]?|laisse[rz]?)\b/iu
const AUCUN_GESTE =
  /\b(?:aucune\s+action|aucun\s+geste|sans\s+(?:aucun\s+)?geste|sans\s+(?:aucune\s+)?action|sans\s+rien\s+(?:faire|lancer|toucher)|rien\s+[àa]\s+faire)\b/iu
const ACTION_ENSUITE = /\b(?:puis|ensuite)\b|(?:^|\s)[àa]\s+la\s+fin\b/iu
export function suiteEstPassive(suite: string | null): boolean {
  return (
    suite !== null &&
    VERBE_D_ATTENTE.test(suite) &&
    AUCUN_GESTE.test(suite) &&
    !ACTION_ENSUITE.test(suite)
  )
}

export function suiteEstDifferee(suite: string, recommandation: string | null): boolean {
  return (
    SUITE_DIFFEREE.test(suite) ||
    (recommandation !== null && SUITE_DIFFEREE.test(recommandation)) ||
    filAttenduSuiteDifferee(suite, recommandation) !== null
  )
}

/**
 * Debut COMMUN a toutes les versions de la releve. Les fils et `dernierPromptEnvoye` gardent les
 * releves deja envoyees, dont celles au texte d'avant (« …, et attends mon choix. ») :
 * les reconnaitre au texte complet les ferait oublier, et la releve repartirait en double.
 */
const DEBUT_RELEVE =
  'La chaîne de ce fil est terminée. Ne lance aucun chantier : propose-moi avec `ask` 2 à 10 ' +
  'nouvelles cibles concrètes issues de ce qui vient d’être fait'

/** Ce message est-il une releve du mode auto, quelle que soit la version de son texte ? */
export function estUneReleve(texte: string): boolean {
  return texte.trim().startsWith(DEBUT_RELEVE)
}

/** Le message de recherche ne peut pas déléguer lui-même le choix des travaux. */
export const PROMPT_NOUVELLE_CIBLE = DEBUT_RELEVE + '. Présente les choix et attends ma décision.'

/**
 * PREMIER PASSAGE DANS UN FIL : faut-il figer le tour deja affiche, ou le laisser partir ?
 *
 * Figer est le defaut, et c'est voulu : rouvrir une conversation de la veille ne doit pas relancer
 * un tour payant que personne n'a demande. Deux situations disent le CONTRAIRE, et elles ne sont
 * pas des « ouvertures » :
 *  - l'utilisateur vient d'allumer l'interrupteur EN VOYANT la suite proposee — c'est sa demande ;
 *  - l'agent a redemarre l'app LUI-MEME au milieu de la chaine (`restart_app` a pose une consigne
 *    de reprise sur le disque). Defaut vecu le 2026-09-05 : le repere de passage vit en
 *    memoire, le redemarrage l'efface, la boucle croit arriver dans le fil et saute le maillon
 *    suivant. L'interrupteur reste allume mais la chaine meurt en silence.
 *
 * Hors de ces deux cas — fermeture subie, simple rafraichissement — on fige, comme avant.
 */
export function premierPassageLaisseSortirLeTour(entree: {
  allumageManuel: boolean
  repriseApresRedemarrage: boolean
  /** Le tour attend un FICHIER (`attenteFichierAReprendre`) : sa surveillance est gratuite, on la reprend. */
  attenteFichier?: boolean
}): boolean {
  return entree.allumageManuel || entree.repriseApresRedemarrage || entree.attenteFichier === true
}

/**
 * REPRISE D'UNE ATTENTE DE FICHIER après un redémarrage (2026-09-26 — demande de
 * l'utilisateur : « après un redémarrage, ∞ reprend tout seul l'attente d'un fichier encore attendu »).
 *
 * Défaut vécu : la suite « Quand …/fin.txt existe, compare… » était surveillée par un minuteur de
 * l'écran. L'app a redémarré à 10:48 ; le minuteur est mort, et le premier passage a marqué le
 * tour « déjà traité ». fin.txt est apparu à 12:38:36 et rien n'est parti avant 15:57, ∞ affiché
 * allumé. Le gel du premier passage protège d'un tour PAYÉ que personne n'a demandé ; or une attente
 * de fichier ne coûte rien tant que le fichier manque, et n'envoie que la suite qu'on avait armée.
 *
 * Rend la décision `programmer` à reprendre, ou null. Bornes : seule une suite qui nomme un FICHIER
 * (une échéance horaire repaierait un tour) ; tour d'au plus `DUREE_MAX_SONDAGE_FICHIER`, mesuré depuis
 * la saisie qui l'a lancé — âge inconnu = pas de reprise, faute de pouvoir le borner.
 */
export function attenteFichierAReprendre(
  entree: Omit<EntreeDecisionAuto, 'dernierTourTraite' | 'dernierPromptEnvoye'>
): Extract<DecisionAuto, { action: 'programmer' }> | null {
  // Un message de l'utilisateur APRÈS la suite l'a annulée (même règle que le minuteur) : rien à reprendre.
  if (entree.fil[entree.fil.length - 1]?.role !== 'assistant') return null
  const decision = deciderRelanceAuto({ ...entree, dernierTourTraite: null, dernierPromptEnvoye: null })
  if (decision.action !== 'programmer' || !decision.fichier) return null
  const saisie = [...entree.fil].reverse().find((m) => m.role === 'user') as { ts?: number } | undefined
  if (typeof saisie?.ts !== 'number') return null
  if ((entree.maintenant ?? Date.now()) - saisie.ts > DUREE_MAX_SONDAGE_FICHIER) return null
  return decision
}

/** Les exemples du format et les citations ne pilotent ni une fin, ni une proposition, ni un scout. */
function texteDeDecision(texte: string): string {
  const bloc = suivreBlocsDeCode()
  const utiles: string[] = []
  for (const ligne of texte.split(SAUT_ANCRAGE)) {
    if (bloc.delimiteur(ligne) || bloc.dansUnBloc || /^(?: {4}|\t|\s*>)/u.test(ligne)) continue
    // Un nom de fichier entre accents graves peut précéder une vraie question.
    if (/^\s*`+[^`]*`+\s*$/u.test(ligne)) continue
    // Le lecteur des boutons accepte aussi un marqueur en milieu de phrase. Dans une citation,
    // conserver ce qui précède (une vraie question ou une fin) sans exécuter l'exemple cité.
    const debut = ligne.indexOf('AUTOWIN_PROMPT_V1:')
    utiles.push(debut > 0 && ligne.slice(0, debut).trim() ? ligne.slice(0, debut) : ligne)
  }
  return utiles.join(SAUT_ANCRAGE)
}

function arreter(raison: RaisonArret): Extract<DecisionAuto, { action: 'arreter' }> {
  return { action: 'arreter', raison, message: MESSAGES_ARRET[raison] }
}

/** La personne qui a délégué un choix local doit pouvoir le reconnaître mot pour mot.
 * Les autres champs restent visibles mais toute condition supplémentaire impose un clic. */
function optionIntegrale(option: AskChoicesData['options'][number], libelle: string): boolean {
  if (typeof option === 'string') return option.trim() === libelle
  if (!option || typeof option.libelle !== 'string' || option.libelle.trim() !== libelle)
    return false
  return Object.keys(option).every(
    (k) =>
      k === 'libelle' ||
      k === 'recommande' ||
      (k === 'envoi' && typeof option.envoi === 'string' && option.envoi.trim() === libelle)
  )
}

function questionsDuTour(fil: readonly Msg[]): (AskDecision | null)[] {
  return (reponseCourante(fil)?.parts ?? []).flatMap((part) => {
    if (part.kind !== 'action') return []
    const decision = parseAskDecision(part)
    if (part.name !== 'ask') return decision ? [decision] : []
    const data = part.data as Partial<AskChoicesData> | undefined
    if (
      !decision ||
      data?.question?.trim() !== decision.question ||
      data.options?.length !== decision.options.length ||
      !data.options.every((o, i) => optionIntegrale(o, decision.options[i].libelle))
    )
      return [null]
    return [decision]
  })
}

const CHOIX_LOCAUX = [
  { objet: 'format', valeurs: ['json', 'yaml', 'csv', 'toml', 'xml', 'markdown'] },
  { objet: 'outil de test', valeurs: ['vitest', 'jest', 'mocha'] },
  { objet: 'type de test', valeurs: ['test unitaire', 'test d’integration', 'test de composant'] }
]

/** Un mandat borné nomme les deux possibilités du même choix technique. Ne pas chercher
 * une permission dans une citation, une ancre, une recommandation ou le libellé d'un bouton. */
function choixDelegue(demande: string, decision: AskDecision | null): string | null {
  if (!decision || decision.provenance || decision.choixMultiple || decision.options.length !== 2)
    return null
  const [a, b] = decision.options.map((o) => normaliserPisteCible(o.libelle))
  const cadre = CHOIX_LOCAUX.find((c) => c.valeurs.includes(a) && c.valeurs.includes(b))
  if (!cadre || a === b) return null
  const mandat = normaliserPisteCible(demande).match(
    /^(?:choisis(?: toi[- ]meme)?|tranche|je te laisse choisir) entre (.{1,24}?) (?:et|ou) (.{1,24}?)(?: pour (?:le |l['’])(.{1,24}?)(?: local)?)?[.!]?$/u
  )
  if (
    !mandat ||
    (mandat[3] && mandat[3] !== cadre.objet) ||
    ![a, b].includes(mandat[1]) ||
    ![a, b].includes(mandat[2]) ||
    mandat[1] === mandat[2]
  )
    return null
  const question = normaliserPisteCible(decision.question).replace(/\s*\?$/u, '')
  if (
    ![
      'quel ' + cadre.objet,
      'quel ' + cadre.objet + ' local',
      a + ' ou ' + b,
      b + ' ou ' + a
    ].includes(question)
  )
    return null
  return (decision.options.find((o) => o.recommande) ?? decision.options[0]).libelle
}

function questionDansLeTexte(texte: string, questionDeclaree?: string): boolean {
  if (lignesDeRubrique(texte, 'À éclaircir', 'exacte').some((l) => l.trim())) return true
  return texte.split(SAUT_ANCRAGE).some((l) => {
    if (/^\s*AUTOWIN_PROMPT_V1:/u.test(l) || l.trim() === questionDeclaree) return false
    return (
      /\?(?:[\s*_)!]|$)/u.test(l) ||
      /\b(?:j['’]attends|en attente de) (?:ton accord|ta (?:validation|confirmation|décision|réponse)|ton choix)\b/iu.test(
        l
      )
    )
  })
}

function lireQuestion(fil: readonly Msg[], texte: string): string | null | undefined {
  const questions = questionsDuTour(fil)
  if (questionDansLeTexte(texte, questions[0]?.question)) return null
  if (!questions.length) return undefined
  if (
    questions.length !== 1 ||
    RUBRIQUE_A_PURGER.test(normaliserPisteCible(texte)) ||
    actionReservee(texte)
  )
    return null
  return choixDelegue(demandeDirecte(fil), questions[0])
}

/** Un message automatique intercalé ne solde pas une question adressée à la personne. */
function questionHumaineEnAttente(fil: readonly Msg[]): boolean {
  for (let i = fil.length - 2; i >= 0; i--) {
    const m = fil[i]
    if (m.role === 'user') {
      if (!m.orientation && !estMessageAutomatique(m) && !ACCORD_NU.test(replierAccord(m.content)))
        return false
      continue
    }
    const tour = fil.slice(Math.max(0, i - 1), i + 1)
    if (lireQuestion(tour, texteDeDecision(texteDernierAssistant(tour) ?? '')) === null) return true
  }
  return false
}

export function reponseAutoAuDernierAsk(fil: readonly Msg[]): string | null {
  const texte = texteDeDecision(texteDernierAssistant(fil) ?? '')
  if (signalFinExplicite(texte) || questionHumaineEnAttente(fil)) return null
  return lireQuestion(fil, texte) ?? null
}

function decisionDeQuestion(
  entree: EntreeDecisionAuto,
  texte: string,
  signature: string
): DecisionAuto | null {
  if (questionHumaineEnAttente(entree.fil)) return arreter('suite-attend-utilisateur')
  const choix = lireQuestion(entree.fil, texte)
  if (choix === undefined) return null
  if (choix === null) return arreter('suite-attend-utilisateur')
  return envoiSansRepetition(
    entree,
    signature,
    ancrerSurLaDemande(choix, demandeDirecte(entree.fil)),
    ''
  )
}

const RECHERCHE_DE_CIBLES =
  /^(?:propose(?:-moi)?|cherche|trouve) (?:de |des |une )?nouvelles? (?:cibles?|pistes?)[.!]?$/u

function finDeDemande(
  entree: EntreeDecisionAuto,
  texte: string,
  signature: string
): DecisionAuto | null {
  const recommandation = extractRecommendation(texte)
  const terminee = recommandationFinDeChaine(recommandation)
  const raison = recommandationDitRien(recommandation)
    ? 'recommandation-rien'
    : blocFaitDitRien(texte)
      ? 'fait-rien'
      : resteAFaireDitRien(texte) || terminee
        ? 'reste-rien'
        : null
  if (!raison) return null
  const recherche =
    entree.proposerNouvelleCible ??
    RECHERCHE_DE_CIBLES.test(normaliserPisteCible(demandeDirecte(entree.fil)))
  if (terminee || !recherche) return arreter(raison)
  if (relevesDepuisHumain(entree.fil) >= 1 || estUneReleve(entree.dernierPromptEnvoye ?? ''))
    return { action: 'attendre', raison: 'chaine-finie' }
  return { action: 'envoyer', texte: PROMPT_NOUVELLE_CIBLE, signature }
}

function decisionScout(texte: string): string | Extract<DecisionAuto, { action: 'arreter' }> {
  const multi = lireCiblesScout(texte)
  if (multi.statut === 'cible-destructrice' || multi.statut === 'cibles-non-nommees')
    return arreter(multi.statut)
  if (multi.statut === 'cibles')
    return (
      'CIBLES RETENUES (traite-les ENSEMBLE, dans cet ordre) :\n' +
      multi.cibles.map((c, i) => i + 1 + '. ' + c).join(SAUT_ANCRAGE) +
      SAUT_ANCRAGE
    )
  const choix = lireCibleScout(texte)
  if (choix.statut !== 'cible')
    return arreter(choix.statut === 'cible-destructrice' ? choix.statut : 'scout-sans-cible')
  return 'CIBLE RETENUE : ' + choix.cible + SAUT_ANCRAGE
}

/** La SEULE porte qui autorise un envoi automatique. Tout le reste de la vue s'y plie. */
export function deciderRelanceAuto(entree: EntreeDecisionAuto): DecisionAuto {
  const decision = deciderSuiteAuto(entree)
  // Le garde-fou de la chaîne ne retient que ce qui PAIERAIT un tour : envoi immédiat ou programmé.
  if (decision.action !== 'envoyer' && decision.action !== 'programmer') return decision
  const arret = arretAvantEnvoi(entree)
  return arret ? { action: 'arreter', ...arret } : decision
}

function arretAvantEnvoi(entree: EntreeDecisionAuto): ReturnType<typeof arretChaineAuto> {
  return arretChaineAuto({
    quotaHebdoPct: entree.quotaHebdoPct,
    toursAutoDAffilee: Math.max(toursAutoDAffilee(entree.fil), entree.toursAutoDAffilee ?? 0),
    seuils: entree.seuilsChaine
  })
}

function deciderSuiteAuto(entree: EntreeDecisionAuto): DecisionAuto {
  if (!entree.actif) return { action: 'attendre', raison: 'inactif' }
  if (entree.occupe) return { action: 'attendre', raison: 'tour-en-cours' }
  const signature = signatureTour(entree.fil)
  if (signature === null) return { action: 'attendre', raison: 'aucune-reponse' }
  const texte = texteDeDecision(texteDernierAssistant(entree.fil) ?? '')
  if (signalFinExplicite(texte)) return arreter('fin-explicite')
  const question = decisionDeQuestion(entree, texte, signature)
  if (question?.action === 'arreter') return question
  if (signature === entree.dernierTourTraite) return { action: 'attendre', raison: 'deja-traite' }
  if (entree.brouillonPresent) return { action: 'attendre', raison: 'brouillon' }
  if (question) return question
  const fin = finDeDemande(entree, texte, signature)
  if (fin) return fin
  const cible =
    (entree.tourEstUnScout ?? dernierTourEstUnScout(entree.fil)) ? decisionScout(texte) : ''
  if (typeof cible !== 'string') return cible
  if (cible && actionReservee(cible)) return arreter('suite-attend-utilisateur')
  if (entree.consigneDeReprise !== undefined) {
    const suite = entree.consigneDeReprise
    if (attendLaPersonne(suite, texte)) return arreter('suite-attend-utilisateur')
    return envoiSansRepetition(entree, signature, suite, texte)
  }
  return deciderProposition(entree, texte, signature, cible)
}

/** Les suites libres n'ont jamais valeur de consentement. Les verbes sont lus dans chaque
 * proposition, y compris après une condition temporelle ou un premier geste anodin. */
const AUTORISATION =
  /(?:^|[,;:]\s*|\b(?:puis|et|ensuite) )(?:oui|non|ok|d['’]accord|j['’](?:autorise|accepte|approuve)|je (?:confirme|valide|donne mon accord|suis d['’]accord)|tu as carte blanche|a toi de (?:choisir|decider)|fais(?:[- ]le| le necessaire| au mieux))\b/u
const ENGAGEMENT_EXTERNE =
  /\b(?:(?:lance[rz]?|active[rz]?|confirme[rz]?|valide[rz]?|execute[rz]?) (?:le |la |l['’]|un |une )?(?:envoi|transfert|paiement|synchronisation|publication|commande|deploiement)|(?:ouvre|cree[rz]?) (?:un |le )?compte|(?:service|serveur|site) externe)\b/u
const ACCES_OU_ACCORD =
  /\b(?:mon (?:accord|autorisation)|feu vert|(?:ouvre|octroie|modifie|donne|active|change) (?:les |des |l['’])?(?:droits|permissions|acces)|rends? [^.,;]*public)\b/u
const OPERATION_SUR_DONNEES =
  /\b(?:(?:purge[rz]?|vide[rz]?) (?:tout|les|mes|ces|des|la base|le dossier)|(?:suppression|effacement|destruction) (?:des?|du)|(?:serveur|depot|service) distant|base de donnees|(?:ecris|insere|modifie) en base)\b/u
const DIFFUSION =
  /\b(?:contacte[rz]?|previens?|prevenir|notifie[rz]?|communique[rz]?|(?:fais|faire) suivre|transfere[rz]?|transmets?|transmettre|envoie[sz]?|envoyer|expedie[rz]?|partage[rz]?|diffuse[rz]?|publie[rz]?|deploie|deployer|pousse[rz]?|push|send|upload|deploy|publish|televerse[rz]?|(?:mets?|mettre|mise) [^.,;]*en ligne)\b/u
const ENGAGEMENT =
  /\b(?:paye[rz]?|paie|achete[rz]?|autorise[rz]?|accorde[rz]?|donne[rz]? (?:l['’])?acces|permets?|(?:confirme|valide)[rz]? (?:le paiement|la commande|l['’]achat)|purchase|grant|approve|facture[rz]?|commande[rz]? en ligne|abonne[rz]?|accepte[rz]? les conditions)\b/u
const OPERATION_DISTANTE =
  /\b(?:mise en production|en (?:base de )?prod(?:uction)?|(?:cree[rz]?|ouvre|modifie[rz]?|ferme[rz]?) (?:un |le |la |une )?(?:ticket|issue|pull request)|(?:commit{1,2}e[rz]?|git (?:commit|merge|rebase|push)))\b|(?:^|\s)\/(?:git|salvage)\b/u
const ACTION_DESTRUCTRICE =
  /\b(?:irreversibles?|definitivement|reinitialise[rz]?|drop (?:table|database)|truncate|rm -[a-z]*[rf]|reset --hard|clean -[a-z]*f|detruis|ecrase[rz]?|supprime[rz]?|efface[rz]?|delete)\b/u
// Retirer du code ou révoquer un accord est réversible. L'exception porte sur son complément
// immédiat, jamais sur une deuxième action dans la même proposition.
const OBJET_REVERSIBLE = `(?:doublons?|boutons?|libelles?|commentaires?|tests?|cache|jetons expires|(?:fichier )?(?:${NOMME_L_ACCORD.source}))`
const RETRAIT_LOCAL = new RegExp(
  /\b(?:supprime[rz]?|efface[rz]?)\s+(?:(?:ce|cet|le|la|les|un|une)\s+)?/.source +
    OBJET_REVERSIBLE +
    '\\b',
  'gu'
)
const RETRAIT_PAR_PRONOM = new RegExp(
  `\\b(?:bouton [\\w-]+|(?:${NOMME_L_ACCORD.source})(?:\\.json)?),? puis supprime-le\\b`,
  'gu'
)
function actionReservee(texte: string): boolean {
  const nu = normaliserPisteCible(texte)
  const actes = nu
    .replace(/\bbouton (?:envoyer|partager|publier)\b/gu, '')
    .replace(/\benvoie(?:-les| aussi)? a la corbeille\b/gu, '')
    .replace(
      /\b(?:sans|plutot que de|au lieu de) (?:rien |les |l['’])?(?:envoyer|supprimer|effacer|publier)\b/gu,
      ''
    )
    .replace(RETRAIT_LOCAL, '')
    .replace(RETRAIT_PAR_PRONOM, '')
  return (
    AUTORISATION.test(nu) ||
    ENGAGEMENT_EXTERNE.test(actes) ||
    ACCES_OU_ACCORD.test(actes) ||
    OPERATION_SUR_DONNEES.test(actes) ||
    DIFFUSION.test(actes) ||
    ENGAGEMENT.test(actes) ||
    OPERATION_DISTANTE.test(actes) ||
    ACTION_DESTRUCTRICE.test(actes)
  )
}

// Une suite inconnue reste disponible au clic. L'absence de mot interdit ne suffit
// jamais à transformer une réponse de l'agent en ordre de travail.
const TRAVAIL_TECHNIQUE = [
  /^(?:(?:re)?lance[rz]?|(?:re)?joue[rz]?|teste[rz]?|controle[rz]?|capture[rz]?|reproduis|releve[rz]?|localise[rz]?|trouve[rz]?|elucide[rz]?|suis|note[rz]?)\b/u,
  /^(?:branche[rz]?|repare[rz]?|modifie[rz]?|remplace[rz]?|refactorise[rz]?|(?:re)?construis|complete[rz]?|retrecis|reduis|gere[rz]?|traduis|durcis|affiche[rz]?|reecris|etends|ajuste[rz]?)\b/u,
  /^(?:ouvre|rouvre|redemarre[rz]?|reprends?|revenir|passe[rz]?|enchaine[rz]?|cadre[rz]?|prepare[rz]?|range[rz]?|trie[rz]?|deplace[rz]?|traite (?:le point|la suite|le lot))\b/u,
  /^\/(?:build|clean|judge|frame|scout|check|heal)\b/u,
  /^(?:fais|cree[rz]?|refais|genere[rz]?|ecris|applique[rz]?) (?:un |une |le |la |les |des |l['’])?(?:tests?|bilan|mesure|audit|diagnostic|verification|capture|demo|essai|exemple|correctif|corrections?|patch|rapport|comparaison|scenario|maquette)\b/u
]
const GESTE_REVERSIBLE =
  /^(?:libere le verrou|remove the trash icon|envoie(?:-les| aussi)? a la corbeille|mets-les dans la corbeille|purge le cache|vide le champ|(?:retire|remove) (?:le bouton|l['’]icone|enabled|gc-purge-auto))\b/u
const CONDITION_AVANT_TRAVAIL =
  /^(?:quand |des que |apres |demain\b|ce soir\b|dans \d|a (?:la |l['’]|\d)|attend(?:s|re) )[^,;\n]*[,;]\s*/u
const RETRAIT_EN_TETE = new RegExp('^' + RETRAIT_LOCAL.source, 'u')

function travailIdentifiable(suite: string): boolean {
  const action = normaliserPisteCible(suite)
    .replace(/^quand [^—\n]+ — /u, '')
    .replace(CONDITION_AVANT_TRAVAIL, '')
    .replace(/^(?:rien ne bloque|voici le message [^:]+)\s*:\s*/u, '')
  return (
    SUITE_DE_TRAVAIL.test(action) ||
    TRAVAIL_TECHNIQUE.some((regle) => regle.test(action)) ||
    GESTE_REVERSIBLE.test(action) ||
    RETRAIT_EN_TETE.test(action)
  )
}

function gesteReserve(suite: string, texte: string): boolean {
  return (
    ACCORD_NU.test(replierAccord(suite)) ||
    CHOIX_PAR_NUMEROS.test(suite.trim()) ||
    estPromptDePublication(suite) ||
    suiteAttendUneDonneeUtilisateur(suite) ||
    suiteRepondALaPasseGc(suite, texte) ||
    porteLeMarqueurRetraitGc(suite) ||
    actionReservee(suite)
  )
}

function attendLaPersonne(suite: string, texte: string): boolean {
  return (
    gesteReserve(suite, texte) ||
    RECHERCHE_DE_CIBLES.test(normaliserPisteCible(suite)) ||
    !travailIdentifiable(suite)
  )
}

/** Le bouton lance un travail jusqu'à publication. La sélection du tableau n'est qu'un
 * affichage tant que le message humain ne demande pas les deux gestes sur la ligne exacte. */
export function candidatDemande(entree: EntreeDecisionAuto, titre: string): boolean {
  const { fil } = entree
  const mandat = demandeDirecte(fil).match(/^traite et publie le candidat « ([^»\n]+) »\.?$/iu)
  if (!mandat || mandat[1] !== titre) return false
  const decision = deciderRelanceAuto(entree)
  if (
    decision.action !== 'attendre' ||
    decision.raison !== 'aucun-prompt' ||
    arretAvantEnvoi(entree)
  )
    return false
  const brut = texteDernierAssistant(fil) ?? ''
  return texteDeDecision(brut) === brut && !gesteReserve(brut, brut)
}

function deciderProposition(
  entree: EntreeDecisionAuto,
  texteReponse: string,
  signature: string,
  cible: string
): DecisionAuto {
  const demandeDuTour = demandeDirecte(entree.fil) || undefined
  // Les suites AFFICHÉES en boutons, mieux notée en tête (gardes de publication déjà appliquées).
  const affichees = extrairePropositionsSuite(
    texteReponse,
    demandeDuTour,
    entree.depotPresent ?? true
  ).map((p) => p.texte)
  // Une suite « attendre, aucune action » ne part pas ; une vraie suite écrite à côté, si.
  const propositions = affichees.filter((p) => !suiteEstPassive(p))
  const proposee =
    propositions[0] ?? (affichees.length > 0 ? null : extractRecommendation(texteReponse))
  const passive = proposee === null ? affichees.length > 0 : suiteEstPassive(proposee)
  const suite = passive ? null : proposee
  // Pas de suite proposée : on ne fabrique rien et on ne s'éteint pas — on attend le tour suivant.
  if (!suite && AVIS_TACHE_DE_FOND.test(texteReponse)) return arreter('tache-de-fond-coupee')
  if (
    !suite &&
    texteReponse
      .split(SAUT_ANCRAGE)
      .some((ligne) => /^\s*AUTOWIN_PROMPT_V1:/u.test(ligne) && actionReservee(ligne))
  )
    return arreter('suite-attend-utilisateur')
  if (!suite) return { action: 'attendre', raison: passive ? 'suite-passive' : 'aucun-prompt' }
  if (attendLaPersonne(suite, texteReponse)) return arreter('suite-attend-utilisateur')
  const recommandationDifferee = extractRecommendation(texteReponse)
  if (recommandationDifferee && actionReservee(recommandationDifferee))
    return arreter('suite-attend-utilisateur')
  const secondaires =
    suite === propositions[0]
      ? propositions
          .slice(1)
          .filter((p) => !attendLaPersonne(p, texteReponse) && !suiteEstDifferee(p, null))
      : []
  const suites =
    secondaires.length === 0
      ? suite
      : [
          `Fais ces ${secondaires.length + 1} suites proposées, dans cet ordre :`,
          ...[suite, ...secondaires].map((s, i) => `${i + 1}. ${s}`)
        ].join(SAUT_ANCRAGE)
  const texte = ancrerSurLaDemande(cible + suites, derniereDemandeHumaine(entree.fil))
  if (suiteEstDifferee(suite, recommandationDifferee))
    return decisionAttente(entree, signature, texte, suite, recommandationDifferee)
  return envoiSansRepetition(entree, signature, texte, texteReponse)
}

/** Une attente se répète légitimement, mais seulement jusqu'à son plafond propre. */
function decisionAttente(
  entree: EntreeDecisionAuto,
  signature: string,
  texte: string,
  suite: string,
  recommandationDifferee: string | null
): DecisionAuto {
  if ((entree.relancesDifferees ?? 0) >= MAX_RELANCES_DIFFEREES) return arreter('suite-differee')
  const fichier = fichierAttenduSuiteDifferee(suite, recommandationDifferee)
  const filAttendu = fichier ? null : filAttenduSuiteDifferee(suite, recommandationDifferee)
  const maintenant = entree.maintenant ?? Date.now()
  return {
    action: 'programmer',
    texte,
    signature,
    // Chemin ou fil lisible : la première vérification est une sonde gratuite, donc on regarde tôt.
    echeance: fichier
      ? maintenant + DELAI_SONDAGE_FICHIER
      : filAttendu
        ? maintenant + DELAI_SONDAGE_FIL
        : echeanceSuiteDifferee(suite, recommandationDifferee, maintenant),
    ...(fichier ? { fichier } : {}),
    ...(filAttendu ? { filAttendu } : {})
  }
}

function envoiSansRepetition(
  entree: EntreeDecisionAuto,
  signature: string,
  texte: string,
  texteReponse: string
): DecisionAuto {
  // Seul un travail réellement rapporté dans « Fait » justifie de rejouer la même étape.
  if (
    entree.dernierPromptEnvoye &&
    texte.trim() === entree.dernierPromptEnvoye.trim() &&
    lignesDuBlocFait(texteReponse).every((l) => l.trim() === '')
  )
    return { action: 'attendre', raison: 'prompt-identique' }
  return { action: 'envoyer', texte, signature }
}

/**
 * APRES UN SCOUT — ce que le mode auto a le droit d'enchainer.
 *
 * Un scout rend plusieurs pistes. Sans regle, le maillon suivant repart sur le tableau entier et la
 * boucle depense un tour PAYANT sur une cible que personne n'a choisie. Cadrage du 2026-09-05
 * La sortie porte une ligne `CIBLE:` ; pas de cible = fin de chaine ; une cible
 * destructrice ne part jamais toute seule.
 *
 * La porte lit la FORME (une cible nommee existe), jamais la qualite du choix : producteur et juge
 * sont le meme modele.
 */
export type { DecisionScout } from '../../../shared/scout-cible-lecture'

/**
 * LECTURE PARTAGEE — la grammaire de la ligne `CIBLE:` vit desormais dans
 * `shared/scout-cible-lecture.ts`, lue AUSSI par la garde de phase du pipeline (`main/scout-cible.ts`).
 * Elle etait ecrite deux fois, avec deux conclusions differentes sur `CIBLE: aucune`.
 */
export const lireCibleScout = lireDecisionScout

/**
 * MULTI-PISTES — la ligne `CIBLES:` d'un scout, quand plusieurs pistes se traitent ENSEMBLE.
 *
 * POURQUOI UN MOT-CLE DISTINCT et non plusieurs lignes `CIBLE:` : la regle en vigueur est « la
 * PREMIERE ligne `CIBLE:` fait foi » (cf. `lireCibleScout`). En ecrire plusieurs ne produirait donc
 * pas un choix multiple, mais un choix unique avec du bruit ignore en silence. Toucher a cette
 * regle changerait le comportement du mode auto sur TOUS les fils existants ; `CIBLES:` la laisse
 * intacte et s'ajoute a cote.
 *
 * ACTIF EN MODE AUTO SEULEMENT, par construction : le seul lecteur est `deciderRelanceAuto`, dont
 * la toute premiere porte est `if (!entree.actif)`. Aucun envoi automatique ne peut naitre d'ici
 * quand l'interrupteur est eteint.
 *
 * TROIS REFUS, tous de FORME (producteur et juge sont le meme modele — la qualite du choix ne se
 * verifie pas ici) :
 *  - aucune ligne `CIBLES:` -> `absente`, la lecture retombe sur `CIBLE:` : rien ne change pour
 *    l'existant ;
 *  - une piste destructrice, ne serait-ce qu'une seule -> le lot entier s'arrete. Un lot part d'un
 *    seul envoi : accepter le lot, c'est accepter sa piste la plus couteuse ;
 *  - des NUMEROS seuls (`CIBLES: 1, 3, 4`) -> refus nomme. Le tour suivant n'a pas le tableau sous
 *    les yeux : un numero n'y designe rien.
 */
export type DecisionScoutMulti =
  | { statut: 'cibles'; cibles: string[] }
  | { statut: 'absente' }
  | { statut: 'aucune-cible' }
  | { statut: 'cible-destructrice'; cible: string }
  | { statut: 'cibles-non-nommees' }

const LIGNE_CIBLES = /^\s*[>*_`\s]*cibles\s*[:：]\s*(.*?)\s*[*_`]*\s*$/iu

/** Une piste reduite a un numero (`3`, `#3`, `n°3`) ne nomme rien hors du tableau du scout. */
const PISTE_NUMERIQUE = /^(?:#|n[o°]\s*)?\d+$/iu

export function lireCiblesScout(texteScout: string): DecisionScoutMulti {
  for (const ligne of (texteScout ?? '').split(SAUT_ANCRAGE)) {
    const trouve = ligne.match(LIGNE_CIBLES)
    if (!trouve) continue
    // La PREMIERE ligne `CIBLES:` fait foi — meme regle que pour `CIBLE:`.
    const brut = trouve[1]!.replace(/^[\s*_`]+/u, '').trim()
    const nuLigne = normaliserPiste(brut)
    if (!brut || nuLigne === 'aucune' || nuLigne === 'rien' || nuLigne === 'aucune cible')
      return { statut: 'aucune-cible' }
    const pistes = brut
      .split(/\s*[,;·|]\s*|\s+\/\s+/u)
      .map((piste) => piste.replace(/^[\s*_`]+|[\s*_`]+$/gu, '').trim())
      .filter((piste) => piste.length > 0)
    if (pistes.length === 0) return { statut: 'aucune-cible' }
    const destructrice = pistes.find((piste) => estCibleDestructrice(piste))
    if (destructrice) return { statut: 'cible-destructrice', cible: destructrice }
    if (pistes.every((piste) => PISTE_NUMERIQUE.test(piste)))
      return { statut: 'cibles-non-nommees' }
    return { statut: 'cibles', cibles: pistes }
  }
  return { statut: 'absente' }
}

/** Meme normalisation que la lecture partagee de `CIBLE:`. */
const normaliserPiste = normaliserPisteCible
