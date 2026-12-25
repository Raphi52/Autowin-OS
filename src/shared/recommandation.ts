import type { PersistedChatPart } from './chat-turn'
import { suivreBlocsDeCode } from './bloc-de-code'
import { estLigneBesoinAMasquer } from './ligne-besoin'
import { RECOMMANDATION_FIN_DE_CHAINE } from './orchestration-outcome'

/** Les résultats d'outils ne font jamais partie des suggestions du modèle, même
 * lorsque l'historique qu'on lui redonne les développe au milieu du texte. */
export function texteDesParties(parts: readonly PersistedChatPart[]): string {
  return parts
    .filter((p) => p.kind === 'text')
    .map((p) => p.text)
    .join('\n')
}

const PROMPT = 'AUTOWIN_PROMPT_V1:'
const FIN = 'AUTOWIN_FIN_V1'
/** Écrites par une étape pour l'app (mesure du pari, leçon proposée) : jamais pour la personne. */
const LIGNES_D_ETAPE = ['AUTOWIN_PARI_V1:', 'AUTOWIN_LESSON_V1:']
const LIGNE_FIN = /^AUTOWIN_FIN_V1\s*(?::.*)?$/u
const CODE_INDENTE = /^(?: {4}| *\t)/u
const FERMETURES = new Map([
  ['«', '»'],
  ['“', '”'],
  ['‘', '’'],
  ['"', '"'],
  ["'", "'"]
])
const TITRE =
  /^(?:#{1,6}\s+)?[*_]*👉\s*[*_]*\s*Recommand[ée](?![\p{L}\p{N}])[*_]*\s*[:：—–-]?[*_]*\s*/iu
const BORNE =
  /^(?:AUTOWIN_\w+|#{1,6}\s|[*_]*(?:✅|⚠|📍|⏳|❓|👉)|\[phase\s|(?:---|___|\*\*\*)\s*$|\*\*[^*]+[:：]\*\*$)/u

type Ligne = { brute: string; nu: string; nature: Nature }
type Nature = 'exemple' | 'texte' | 'prompt' | 'fin' | 'technique' | 'partiel'

function estLigneDEtape(nu: string): boolean {
  return LIGNES_D_ETAPE.some((marqueur) => nu.startsWith(marqueur))
}

function natureDeLigne(nu: string): Nature {
  if (nu.startsWith(PROMPT)) return 'prompt'
  if (LIGNE_FIN.test(nu)) return 'fin'
  if (nu && (PROMPT.startsWith(nu) || FIN.startsWith(nu))) return 'partiel'
  if (estLigneBesoinAMasquer(nu) || estLigneDEtape(nu)) return 'technique'
  // En cours d'écriture : un début de marqueur suffit à la masquer.
  if (nu && LIGNES_D_ETAPE.some((marqueur) => marqueur.startsWith(nu))) return 'technique'
  return 'texte'
}

/** L'apostrophe de « l'arrêt » ne délimite rien. Dans du code en ligne,
 * seule une série d'accents graves de même longueur ferme le passage. */
const DELIMITEURS =
  /\\.|`+|(?<!\p{L})['’]|['’](?!\p{L})|[«»“”‘"]|<!--|-->|<(\/?)(blockquote|pre|code|q|samp|kbd|script|style|textarea|template|details|div|table)(?=[\s/>]|$)(?:[^>"']|"[^"]*"|'[^']*')*>?/giu

function dansHtml(fin: string | undefined): boolean {
  return fin === '-->' || !!fin?.startsWith('</')
}

/** Une balise ou un guillemet intérieur ne ferme jamais le niveau qui le contient.
 * Les commentaires et le code en ligne sont opaques, même aux balises. */
function lireDelimiteur(pile: string[], marque: RegExpMatchArray): void {
  const [signe, fermeture, balise] = marque
  const fin = pile.at(-1)
  if (signe === fin) {
    pile.pop()
    return
  }
  if (fin === '-->' || fin?.startsWith('`') || signe.startsWith('\\')) return
  if (signe === '<!--') pile.push('-->')
  else if (balise) {
    const attendu = '</' + balise.toLowerCase()
    if (!fermeture) pile.push(attendu)
    else if (attendu === fin) pile.pop()
  } else if (!dansHtml(fin)) {
    const attendu = signe.startsWith('`') ? signe : FERMETURES.get(signe)
    if (attendu) pile.push(attendu)
  }
}

function lireCitations(ligne: string, pile: string[], fermer?: (signe: string) => void): number {
  let debut = 0
  for (const marque of ligne.matchAll(DELIMITEURS)) {
    const libre = !pile.length
    lireDelimiteur(pile, marque)
    if (!libre) continue
    if (pile.length) debut = marque.index
    else fermer?.(marque[0])
  }
  return debut
}

/** En milieu de phrase, chercher la fermeture avant de prolonger un libellé
 * tronqué sur toutes les rubriques suivantes.
 * Une paire fermée sur place ne peut pas clore une citation plus haut. */
function finsDeCitation(lignes: readonly string[]): Map<string, number> {
  const fins = new Map<string, number>()
  for (const [i, ligne] of lignes.entries()) {
    const pile: string[] = []
    const debut = lireCitations(ligne, pile, (signe) => fins.set(signe, i))
    const fin = pile[0]
    // Seuls les délimiteurs symétriques ont le même signe aux deux extrémités.
    if (
      fin &&
      ligne.startsWith(fin, debut) &&
      /^[\s.,;:!?…]*$/u.test(ligne.slice(debut + fin.length))
    )
      fins.set(fin, i)
  }
  return fins
}

/** Un paragraphe cité peut continuer sans « > » jusqu'à une ligne vide.
 * Un guillemet en tête protège aussi une citation encore inachevée. */
function suivreCitations(
  lignes: readonly string[]
): (ligne: string, index: number) => Nature | null {
  const fins = finsDeCitation(lignes)
  const bloc = suivreBlocsDeCode()
  const pile: string[] = []
  let paragraphe = false
  return (ligne, index) => {
    // Dans un <pre>, même une ouverture Markdown inachevée n'a pas d'effet après </pre>.
    if (!dansHtml(pile.at(-1)) && (bloc.delimiteur(ligne) || bloc.dansUnBloc)) return 'exemple'
    if (!ligne) {
      paragraphe = false
      if (pile.at(-1)?.startsWith('`')) pile.pop()
    }
    if (!pile.length && ligne.startsWith('>')) paragraphe = true
    if (paragraphe) return 'exemple'
    const suite = pile.length > 0
    // Son JSON n'est pas de la prose : un guillemet non refermé n'y ouvre aucune citation.
    if (!suite && estLigneDEtape(ligne)) return null
    const debut = lireCitations(ligne, pile)
    const fin = pile[0]
    const introduite =
      /[:：]\s*[«“‘"']$/u.test(ligne) ||
      /^(?:[*_\s-]*|.*\b(?:exemple|citation|message|dit|écrit)\s*[:：]?\s*)$/iu.test(
        ligne.slice(0, debut)
      )
    if (debut && fin && !dansHtml(fin) && !introduite && (fins.get(fin) ?? -1) <= index)
      pile.length = 0
    if (suite || /^`+[^`]*`+$/u.test(ligne)) return 'exemple'
    if (!pile.length) return null
    // La ligne qui ouvre la citation peut elle-même porter une note refusée.
    return ligne.startsWith(PROMPT) ? 'partiel' : 'exemple'
  }
}

/** Une citation reste visible, mais borne la rubrique. Ne jamais recoller les deux
 * moitiés d'une phrase de part et d'autre d'un bloc rendu ou d'un exemple. */
function* lignesDeReponse(texte: string): Generator<Ligne> {
  const lignes = texte.split('\n')
  const citee = suivreCitations(lignes)
  for (const [index, brute] of lignes.entries()) {
    const nu = brute.trim()
    const citation = citee(nu, index)
    const nature = citation ?? (CODE_INDENTE.test(brute) ? 'exemple' : natureDeLigne(nu))
    yield { brute, nu, nature }
  }
}

/** Le rendu conserve exactement les séparateurs, y compris les CRLF, du texte restant. */
export function retirerLignePromptSuivant(texte: string): string {
  const gardees: string[] = []
  let retrait = false
  for (const { brute, nature } of lignesDeReponse(texte)) {
    if (nature === 'texte' || nature === 'exemple') {
      gardees.push(brute)
      if (brute) retrait = false
    } else retrait = true
  }
  // Seul le saut final du marqueur disparaît. La ligne vide qui le précède peut clore une citation.
  if (retrait && texte.endsWith('\n')) gardees.pop()
  const visible = gardees.join('\n')
  return retrait ? visible.replace(/\r$/u, '') : visible
}

export function sansMiseEnForme(texte: string): string {
  return texte
    .replace(/\*\*|`/gu, '')
    .replace(/(?:^|\s)__(.+?)__(?=\s|[.,]|$)/gu, ' $1')
    .trim()
}

/** Une citation seule ou un exemple de code ne sont pas un ordre. Les noms de
 * fichiers dans une phrase (« Relis `a.ts` ») restent lisibles. */
export function estSuiteCitee(texte: string): boolean {
  return /^[*_]*[«“”"‘’'<>`]/u.test(texte)
}

function contenu(ligne: string): string {
  const texte = ligne.replace(/^(?:[*•+–—-]|\d+[.)])\s+/u, '')
  return estSuiteCitee(texte) ? '' : sansMiseEnForme(texte)
}

/** Un titre vide, une citation ou un marqueur partiel ne peuvent fournir de cible. */
function derniereRubrique(lignes: readonly Ligne[]): { contenu: string[]; debut: number } {
  let derniere = { contenu: [] as string[], debut: 0 }
  let enCours: typeof derniere | null = null
  for (const [index, { nature, nu }] of lignes.entries()) {
    if (nature !== 'texte' || nu.includes(PROMPT)) {
      enCours = null
      continue
    }
    const titre = TITRE.exec(nu)
    if (titre) enCours = { contenu: [], debut: index }
    else if (BORNE.test(nu) || (!nu && enCours?.contenu.length)) enCours = null
    if (!enCours) continue
    const suite = contenu(nu.slice(titre?.[0].length ?? 0))
    if (suite) enCours.contenu.push(suite)
    if (/[\p{L}\p{N}]/u.test(suite)) derniere = enCours
  }
  return derniere
}

export interface LectureRecommandation {
  recommandation: string | null
  finRecommandee: boolean
  finDeChaine: boolean
  finExplicite: boolean
  lignesPrompt: string[]
  formatHistorique: boolean
  texteDeDecision: string
}

export function lireRecommandation(texte: string): LectureRecommandation {
  const lignes = [...lignesDeReponse(texte)]
  const rubrique = derniereRubrique(lignes)
  const recommandation = rubrique.contenu.join(' ') || null
  const lignesPrompt: string[] = []
  for (const { nature, nu } of lignes.slice(rubrique.debut)) {
    if (nature === 'prompt') lignesPrompt.push(nu.slice(PROMPT.length).trim())
    // Un marqueur interrompu n'est pas une absence de proposition.
    if (nature === 'partiel' && nu.startsWith('AUTOWIN_PROMPT')) lignesPrompt.push('')
  }
  return {
    recommandation,
    finRecommandee: recommandationDitRien(rubrique.contenu.join('\n')),
    finDeChaine: recommandationFinDeChaine(recommandation),
    finExplicite: lignes.some((l) => l.nature === 'fin'),
    lignesPrompt,
    // La présence d'un champ, même refusé avant le titre, exclut le repli sans note.
    formatHistorique: !lignes.some((l) => l.nature === 'prompt' || l.nature === 'partiel'),
    texteDeDecision: lignes
      .filter((l) => l.nature !== 'exemple')
      .map((l) => l.brute)
      .join('\n')
  }
}

export function signalFinExplicite(texte: string): boolean {
  return lireRecommandation(texte).finExplicite
}

export function recommandationDitRien(recommandation: string | null): boolean {
  if (!recommandation) return false
  const lignes = recommandation.split('\n')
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
export function estUneFinRedigee(ligne: string): boolean {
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

export function ligneNueDitRien(lignes: readonly string[]): boolean {
  return lignes.some((ligne) => LIGNES_DE_FIN.has(replierLigne(ligne)))
}
