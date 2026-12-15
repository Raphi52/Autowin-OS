/**
 * LA RÉPONSE POSE-T-ELLE UNE QUESTION À L'ÉCRAN ?
 *
 * Une question lue par la personne suspend le mode auto, où qu'elle soit affichée : dans le texte, dans
 * une page, un tableau de données ou un schéma. Ce module ne rend qu'un oui ou un non. Rien de ce
 * qu'il lit ne devient une suite, une cible ou un signal de fin : ces commandes ne se cherchent que
 * hors des blocs (`texteDeDecision`, chat-auto-mode.ts). Le code cité ne pose aucune question.
 */
import { suivreBlocsDeCode } from '../../../shared/bloc-de-code'
import { estFormeDonnees } from '../../../shared/blocs-donnees'
import { FORME_FILS } from '../../../shared/lancer-en-fils'
import { texteVisibleDUnePage } from '../../../shared/pages-html-pour-le-modele'
import { FORME_PAGE_INTERACTIVE } from '../../../shared/scene-3d'
import { FORME_PAGE_REACT } from '../../../shared/ui-generative'

/** Un point d'interrogation qui clôt une phrase, et non celui d'une adresse ou d'un calcul. */
const POSE_UNE_QUESTION = /(?:\?|&quest;)(?=[\s*_)!»"”’'<|\]\\]|$)/u
const ATTEND_UNE_REPONSE =
  /\b(?:j['’]attends|en attente de) (?:ton accord|ta (?:validation|confirmation|décision|réponse)|ton choix)\b/iu
/** Dans un schéma, « Tests verts ? » est une étape. Seule une question adressée à quelqu'un compte. */
const S_ADRESSE_A_LA_PERSONNE = /(?:\b(?:tu|te|ton|ta|tes|vous|votre|vos)\b|\bt['’])[^\n]*\?/iu

const demande = (ligne: string): boolean =>
  POSE_UNE_QUESTION.test(ligne) || ATTEND_UNE_REPONSE.test(ligne)

/** Les phrases entre guillemets d'une page : étiquettes, champs, textes que ses scripts affichent. */
const PHRASE_CITEE = /(["'`])((?:(?!\1)[^\\\n]|\\.)*)\1/gu
const EXEMPLES_DE_PAGE =
  /<!--[\s\S]*?(?:-->|$)|<(code|pre|samp|kbd)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/giu

function pageDemande(source: string, react: boolean): boolean {
  // Seul le texte décodé réunit une demande coupée par des balises ou écrite avec des entités.
  const page = source.replace(EXEMPLES_DE_PAGE, ' ')
  // Hors de ses balises, une page React est un programme : seul le texte entre deux balises se voit.
  const texte = react
    ? [...page.matchAll(/>([^<>{}]*)(?=[<{])/gu)].map((m) => m[1]).join('\n')
    : texteVisibleDUnePage(page)
  return (
    texte.split('\n').some(demande) ||
    [...page.matchAll(PHRASE_CITEE)].some((m) => /\p{L}\s/u.test(m[2]) && demande(m[2]))
  )
}

function blocDemande(langue: string, source: string): boolean {
  // Cette carte est elle-même un choix : ses boutons attendent un clic.
  if (langue === FORME_FILS) return true
  if (langue === 'html-render' || langue === FORME_PAGE_INTERACTIVE)
    return pageDemande(source, false)
  if (langue === FORME_PAGE_REACT) return pageDemande(source, true)
  if (estFormeDonnees(langue)) return source.split('\n').some(demande)
  return langue === 'mermaid' && S_ADRESSE_A_LA_PERSONNE.test(source)
}

/**
 * `questionDeclaree` est celle d'un `ask` du même tour : la réponse peut la répéter mot pour mot sans
 * en poser une seconde.
 */
export function questionVisible(reponse: string, questionDeclaree?: string): boolean {
  const suivi = suivreBlocsDeCode()
  let bloc: { langue: string; lignes: string[] } | null = null
  for (const ligne of reponse.split('\n')) {
    if (suivi.delimiteur(ligne)) {
      if (bloc && blocDemande(bloc.langue, bloc.lignes.join('\n'))) return true
      const langue = ligne
        .replace(/^[\s`~]+/u, '')
        .split(/\s/u)[0]
        .toLowerCase()
      bloc = suivi.dansUnBloc ? { langue, lignes: [] } : null
    } else if (bloc) bloc.lignes.push(ligne)
    else if (!/^\s*AUTOWIN_PROMPT_V1:/u.test(ligne) && ligne.trim() !== questionDeclaree) {
      // Une suite écrite au bout d'une phrase se lit à part : seule la phrase est affichée.
      if (demande(ligne.split('AUTOWIN_PROMPT_V1:')[0])) return true
    }
  }
  // Une page coupée avant sa fermeture s'affiche aussi.
  return bloc !== null && blocDemande(bloc.langue, bloc.lignes.join('\n'))
}
