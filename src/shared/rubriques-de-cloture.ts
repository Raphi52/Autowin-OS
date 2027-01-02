/**
 * LES RUBRIQUES DE FIN D'UN TOUR QUI A CHANGÉ QUELQUE CHOSE — une seule définition : leurs intitulés,
 * leur ordre, et le lecteur qui les retrouve dans une réponse.
 *
 * L'affichage (`markdown-cloture.ts`, qui encadre le bloc) et le contrôle de fin de tour
 * (`exigeUneConclusion`) lisent ici. Ils divergeaient : le contrôle acceptait n'importe quel « ✅ »
 * suivi d'un « 👉 », donc un bloc que l'affichage ne reconnaissait pas. Une consigne qui nomme les
 * rubriques les prend ici aussi (`INTITULES_DE_CLOTURE`) au lieu de les recopier.
 */
import { lireBlocs, type Bloc } from './modeles-de-reponse'
import { markdownCodeLineProtection } from './orchestration-outcome'
import { pagesHtmlEnTexte, texteVisibleDUnePage } from './pages-html-pour-le-modele'
import { FORME_PAGE_REACT } from './ui-generative'

/** Les quatre rubriques obligatoires, dans leur ordre. */
const RUBRIQUES_DE_CLOTURE = [
  { emoji: '✅', nom: 'Fait' },
  { emoji: '📍', nom: 'Maintenant' },
  { emoji: '⏳', nom: 'Reste à faire' },
  { emoji: '👉', nom: 'Recommandé' }
] as const

/** Facultative, entre « Reste à faire » et « Recommandé ». */
const RUBRIQUE_A_ECLAIRCIR = { emoji: '❓', nom: 'À éclaircir' } as const

const intitule = (rubrique: { emoji: string; nom: string }): string =>
  `${rubrique.emoji} ${rubrique.nom}`

/** « ✅ Fait », « 📍 Maintenant », « ⏳ Reste à faire », « 👉 Recommandé ». */
export const INTITULES_DE_CLOTURE: readonly string[] = RUBRIQUES_DE_CLOTURE.map(intitule)

/**
 * Le motif d'un intitulé, seul sur sa ligne ou suivi de son contenu (groupe 1). « ⚠️ Fait » est le
 * même bloc : l'app rétrograde ainsi l'étiquette d'un run non validé.
 */
const motifDIntitule = ({ emoji, nom }: { emoji: string; nom: string }): RegExp =>
  new RegExp(
    `^(?:${emoji === '✅' ? '✅|⚠' : emoji})\\uFE0F?\\s*(?:\\*\\*|__)?${nom}(?:\\*\\*|__)?` +
      '(?:\\s*(?:[:：]|[—–-])(.*)|\\s*(?:\\*\\*|__))?$',
    'u'
  )
const MOTIFS = RUBRIQUES_DE_CLOTURE.map(motifDIntitule)
const MOTIF_A_ECLAIRCIR = motifDIntitule(RUBRIQUE_A_ECLAIRCIR)

/**
 * La ligne sans puce, numéro, titre Markdown ni gras d'ouverture. Signalé par l'utilisateur (« des
 * fois il s'affiche pas ») : un bloc de fin écrit en liste n'était pas reconnu.
 */
function sansDecor(ligne: string): string {
  return ligne
    .trim()
    .replace(/^(?:[-*+]|\d+[.)])\s+/u, '')
    .replace(/^#+\s*/u, '')
    .replace(/^(?:\*\*|__)/u, '')
    .trim()
}

/** Ce qui suit l'intitulé « 👉 Recommandé » sur sa propre ligne. */
export function suiteDeLaRecommandation(ligne: string): string | undefined {
  return MOTIFS[3].exec(sansDecor(ligne))?.[1]
}

/**
 * Les rangs des quatre intitulés, dans l'ordre, du DERNIER bloc complet — ou `null`. Un intitulé hors
 * de son tour fait repartir la recherche au « Fait » suivant ; une ligne de code (`codees`, numérotée
 * à partir de 1) ne compte jamais.
 */
export function rangsDeLaCloture(
  lignes: readonly string[],
  codees: ReadonlySet<number>
): number[] | null {
  let complet: number[] | null = null
  let encours: number[] = []
  for (const [rang, ligne] of lignes.entries()) {
    if (codees.has(rang + 1)) continue
    const nue = sansDecor(ligne)
    const rubrique = MOTIFS.findIndex((motif) => motif.test(nue))
    if (rubrique === 0) encours = [rang]
    else if (rubrique > 0) encours = rubrique === encours.length ? [...encours, rang] : []
    if (encours.length === MOTIFS.length) {
      complet = encours
      encours = []
    }
  }
  return complet
}

/** Une page React close : groupe 2 = son code. */
const PAGE_REACT = new RegExp(
  `^(\`{3,}|~{3,})${FORME_PAGE_REACT}\\b[^\\n]*\\n([\\s\\S]*?)^\\1[ \\t]*$`,
  'gmu'
)
/** Le JSON sur une seule ligne produit par pageDesBlocs, sans exécuter le JSX. */
const MODELE =
  /^\s*(?:return\s+)?<autowin\.Modele bloc=\{(\{[^\r\n]*\})\}(?: libres=\{LIBRES\})?(?: premier)?\s*\/>\s*$/u
const TOUT_INTITULE = new RegExp(
  [...INTITULES_DE_CLOTURE, intitule(RUBRIQUE_A_ECLAIRCIR)].join('|'),
  'gu'
)

/** Seules les valeurs affichables comptent. La présence du nom du modèle ne prouve aucun champ. */
function texteDuModele(bloc: Bloc): string {
  const liste = (valeur: unknown): string =>
    Array.isArray(valeur) ? valeur.filter((x) => typeof x === 'string').join(' ') : ''
  return [
    `${INTITULES_DE_CLOTURE[0]} : ${liste(bloc.fait)}`,
    `${INTITULES_DE_CLOTURE[1]} : ${bloc.maintenant}`,
    `${INTITULES_DE_CLOTURE[2]} : ${bloc.reste}`,
    ...(Array.isArray(bloc.eclaircir) && bloc.eclaircir.length
      ? [`${intitule(RUBRIQUE_A_ECLAIRCIR)} : ${liste(bloc.eclaircir)}`]
      : []),
    `${INTITULES_DE_CLOTURE[3]} : ${bloc.recommande}`
  ].join('\n')
}

function sansExemples(code: string): string {
  return code.replace(/<(pre|code)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/giu, ' ')
}

/** Une page composée réutilise le lecteur du catalogue. Sinon, lire les titres du JSX affiché. */
function texteDUnePageReact(code: string): string {
  const texte = sansExemples(code)
    .split('\n')
    .map((ligne) => {
      const json = MODELE.exec(ligne)?.[1]
      if (!json) return ligne
      if (!json.includes('"modele":"cloture"')) return ''
      const lus = lireBlocs(`[${json}]`)
      const bloc = lus.ok && lus.blocs[0]
      return bloc && bloc.modele === 'cloture' ? texteDuModele(bloc) : ''
    })
  return texte
    .join('\n')
    .replace(/\{\s*titre\(\s*['"]([^'"]+)['"]\s*\)\s*\}/gu, '$1')
    .replace(/<[^>]*>/gu, ' ')
    .replace(TOUT_INTITULE, '\n$&\n')
}

/** Ce que l'utilisateur lit d'une réponse : les pages dessinées y deviennent leur texte. */
function texteLu(reponse: string): string {
  return pagesHtmlEnTexte(reponse, (html) => texteVisibleDUnePage(sansExemples(html))).replace(
    PAGE_REACT,
    (_page, _marque, code: string) => texteDUnePageReact(code)
  )
}

/** Ce qui suit une rubrique sans en faire partie : ligne technique, nouveau titre, filet. */
const FIN_DE_RUBRIQUE = /^\s*(?:AUTOWIN_[A-Z]+_V1\b|#{1,6}\s|(?:-{3,}|_{3,}|\*{3,})\s*$)/u

/** La rubrique ouverte à `debut` dit-elle quelque chose avant `fin` ? Une puce ou « … » ne dit rien. */
function aUnContenu(lignes: readonly string[], motif: RegExp, debut: number, fin: number): boolean {
  const dit = (texte = ''): boolean =>
    !/^\s*(?:`{3,}|~{3,})/u.test(texte) &&
    /[\p{L}\p{N}]/u.test(texte.replace(/^\s*\d+[.)](?:\s|$)/u, ''))
  if (dit(motif.exec(sansDecor(lignes[debut]))?.[1])) return true
  for (const ligne of lignes.slice(debut + 1, fin)) {
    if (FIN_DE_RUBRIQUE.test(ligne)) return false
    if (dit(ligne)) return true
  }
  return false
}

/**
 * Ce que la dernière clôture dit fait, où elle en est, ce qu'elle laisse et ce qu'elle demande, ligne par ligne,
 * puces comprises : l'appelant distingue ainsi un point de son détail. `null` sans clôture complète.
 */
export function suitesDeLaCloture(
  reponse: string
): { fait: string[]; maintenant: string[]; reste: string[]; aEclaircir: string[] } | null {
  const lignes = texteLu(reponse).split(/\r?\n/u)
  const rangs = rangsDeLaCloture(lignes, markdownCodeLineProtection([lignes.join('\n')])[0])
  if (!rangs) return null
  const question = lignes.findIndex(
    (ligne, rang) => rang > rangs[2] && rang < rangs[3] && MOTIF_A_ECLAIRCIR.test(sansDecor(ligne))
  )
  const lire = (motif: RegExp, debut: number, fin: number): string[] => [
    motif.exec(sansDecor(lignes[debut]))?.[1] ?? '',
    ...lignes.slice(debut + 1, fin)
  ]
  return {
    fait: lire(MOTIFS[0], rangs[0], rangs[1]),
    maintenant: lire(MOTIFS[1], rangs[1], rangs[2]),
    reste: lire(MOTIFS[2], rangs[2], question < 0 ? rangs[3] : question),
    aEclaircir: question < 0 ? [] : lire(MOTIF_A_ECLAIRCIR, question, rangs[3])
  }
}

/**
 * Pourquoi cette réponse n'a pas de vraie clôture, ou `undefined` si elle en a une : les quatre
 * intitulés dans l'ordre, chacun avec un contenu. « ❓ À éclaircir » est facultative, mais à sa place
 * et jamais vide.
 *
 * Un bloc de code est un EXEMPLE : ses intitulés ne comptent pas (son texte, lui, peut être le contenu
 * d'une rubrique — une commande à lancer). Une page dessinée (`html-render`, page React) est une
 * réponse que l'utilisateur lit : c'est son texte visible qui est jugé.
 */
export function defautDeCloture(reponse: string): string | undefined {
  const lignes = texteLu(reponse).split(/\r?\n/u)
  const codees = markdownCodeLineProtection([lignes.join('\n')])[0]
  const rangs = rangsDeLaCloture(lignes, codees)
  if (!rangs) {
    const manquants = INTITULES_DE_CLOTURE.filter(
      (_, index) =>
        !lignes.some((ligne, rang) => !codees.has(rang + 1) && MOTIFS[index].test(sansDecor(ligne)))
    )
    return manquants.length
      ? `il manque ${manquants.map((nom) => `« ${nom} »`).join(', ')}`
      : 'les rubriques ne sont pas dans l’ordre'
  }
  const aEclaircir = lignes.findIndex(
    (ligne, rang) =>
      rang > rangs[0] && !codees.has(rang + 1) && MOTIF_A_ECLAIRCIR.test(sansDecor(ligne))
  )
  if (aEclaircir >= 0) {
    if (aEclaircir < rangs[2] || aEclaircir > rangs[3])
      return `« ${intitule(RUBRIQUE_A_ECLAIRCIR)} » se place juste avant « ${INTITULES_DE_CLOTURE[3]} »`
    if (!aUnContenu(lignes, MOTIF_A_ECLAIRCIR, aEclaircir, rangs[3]))
      return `« ${intitule(RUBRIQUE_A_ECLAIRCIR)} » est vide`
  }
  for (const [index, rang] of rangs.entries()) {
    const suivant = index === 2 && aEclaircir >= 0 ? aEclaircir : rangs[index + 1]
    if (!aUnContenu(lignes, MOTIFS[index], rang, suivant ?? lignes.length))
      return `« ${INTITULES_DE_CLOTURE[index]} » est vide`
  }
  return undefined
}
