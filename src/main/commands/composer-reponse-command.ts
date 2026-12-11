import { parse, parseExpression } from '@babel/parser'
import {
  lireBlocs,
  MODELES_DE_REPONSE,
  NOMS_RESERVES,
  pageDesBlocs,
  parcourirBlocs,
  resumeDesModeles,
  type Bloc
} from '../../shared/modeles-de-reponse'
import { FORME_PAGE_REACT } from '../../shared/ui-generative'
import { OCTETS_MAX_BLOC } from './montrer-bloc-command'

/**
 * `composer_reponse` — L'APPARENCE D'UNE RÉPONSE, ASSEMBLÉE À PARTIR DE MODÈLES.
 *
 * Le modèle IA donne une liste de blocs `{ modele, …champs }` (src/shared/modeles-de-reponse.ts) ;
 * cette commande les vérifie, écrit la page React correspondante et la pose dans le fil, à la place
 * de l'appel, comme `montrer_bloc` (le bloc part par `blocs`, jamais vers le modèle IA). Ce qu'aucun
 * modèle ne fait passe par un bloc `libre`, dont le JSX est analysé ICI : une faute de syntaxe revient
 * au modèle, nommée, au lieu d'une page cassée sous les yeux de l'utilisateur.
 */

/**
 * Sous le plafond des descriptions du catalogue (commands.catalogue-sans-doublon.test.ts) : le
 * détail des champs n'y tient pas. Il part dans la consigne des pages React, et dans le refus d'un
 * appel sans blocs, qui sert donc d'aide.
 */
export const DESCRIPTION_COMPOSER_REPONSE =
  'Composer l’apparence de ta réponse en assemblant des modèles tout faits, au lieu d’écrire la page à la main : tu ne donnes que le contenu. ' +
  '`blocs` = la liste ordonnée des { modele, …champs }. Modèles : ' +
  Object.keys(MODELES_DE_REPONSE).join(', ') +
  '. Ce qu’aucun modèle ne fait : { modele: "libre", jsx: "<svg>…</svg>" } ou { modele: "libre", code: "function Carte() {…}" } (hooks et autowin.* disponibles), même dans un onglet ou une colonne. ' +
  'Textes : **gras** et `puce`. Les champs de chaque modèle : appelle avec blocs: []. ' +
  'La page est posée dans le fil à la place de l’appel : ne la recopie pas.'

const AIDE_DES_MODELES = `Modèles et champs (* = obligatoire) :\n${resumeDesModeles()}`

export type ReponseComposee =
  { ok: true; bloc: string; resume: Record<string, unknown> } | { ok: false; raison: string }

/** Une ligne qui ouvrirait ou fermerait une clôture Markdown : elle couperait le bloc du fil. */
const LIGNE_DE_CLOTURE = /^ {0,3}(`{3,}|~{3,})/mu

function messageDErreur(erreur: unknown): string {
  return erreur instanceof Error ? erreur.message : String(erreur)
}

/** Les noms déclarés au premier niveau d'un bloc `code`, dans l'ordre ; lève sur une faute. */
function nomsDeclares(code: string): { noms: string[]; composants: string[] } {
  const arbre = parse(code, { sourceType: 'module', plugins: ['jsx'] })
  const noms: string[] = []
  const composants: string[] = []
  for (const instruction of arbre.program.body) {
    if (instruction.type === 'ImportDeclaration' || instruction.type.startsWith('Export'))
      throw new Error('ni import ni export : React, ses hooks et autowin.* sont déjà là')
    if (instruction.type === 'FunctionDeclaration' && instruction.id) {
      noms.push(instruction.id.name)
      if (/^[A-Z]/u.test(instruction.id.name)) composants.push(instruction.id.name)
    } else if (instruction.type === 'ClassDeclaration' && instruction.id) {
      noms.push(instruction.id.name)
    } else if (instruction.type === 'VariableDeclaration') {
      for (const d of instruction.declarations) if (d.id.type === 'Identifier') noms.push(d.id.name)
    }
  }
  return { noms, composants }
}

/**
 * Vérifie les blocs libres : JSX lisible, noms sans collision, composant à afficher connu.
 * Rend, pour chaque bloc `code`, le composant qu'il faut afficher.
 */
function verifierLibres(blocs: Bloc[], erreurs: string[]): Map<Bloc, string> {
  const composants = new Map<Bloc, string>()
  const dejaDeclares = new Set<string>()
  let rang = 0
  parcourirBlocs(blocs, (bloc) => {
    if (bloc.modele !== 'libre') return
    rang += 1
    const ici = `bloc libre n° ${rang}`
    const source = String(bloc.jsx ?? bloc.code ?? '')
    if (LIGNE_DE_CLOTURE.test(source)) {
      erreurs.push(
        `${ici} : une ligne commence par \`\`\` ou ~~~, elle couperait la page dans le fil`
      )
      return
    }
    if (typeof bloc.jsx === 'string') {
      try {
        parseExpression(`<>\n${bloc.jsx}\n</>`, { plugins: ['jsx'] })
      } catch (e) {
        erreurs.push(`${ici} : JSX illisible — ${messageDErreur(e)}`)
      }
      return
    }
    let lus: ReturnType<typeof nomsDeclares>
    try {
      lus = nomsDeclares(String(bloc.code))
    } catch (e) {
      erreurs.push(`${ici} : code illisible — ${messageDErreur(e)}`)
      return
    }
    for (const nom of lus.noms) {
      if (NOMS_RESERVES.test(nom))
        erreurs.push(`${ici} : « ${nom} » est un nom de la page, choisis-en un autre`)
      else if (dejaDeclares.has(nom))
        erreurs.push(`${ici} : « ${nom} » est déjà déclaré par un autre bloc libre`)
      dejaDeclares.add(nom)
    }
    const voulu = typeof bloc.composant === 'string' ? bloc.composant : lus.composants.at(-1)
    if (!voulu)
      erreurs.push(
        `${ici} : aucun composant à afficher (une function dont le nom commence par une majuscule)`
      )
    else if (!lus.composants.includes(voulu))
      erreurs.push(`${ici} : « ${voulu} » n’est pas un composant déclaré dans « code »`)
    else composants.set(bloc, voulu)
  })
  return composants
}

function compterModeles(blocs: Bloc[]): Record<string, number> {
  const compte: Record<string, number> = {}
  parcourirBlocs(blocs, (b) => {
    compte[b.modele] = (compte[b.modele] ?? 0) + 1
  })
  return compte
}

export function preparerReponseComposee(
  args: Record<string, unknown>,
  maxOctets = OCTETS_MAX_BLOC
): ReponseComposee {
  const lus = lireBlocs(args.blocs)
  if (!lus.ok) {
    // Une liste vide ou illisible, c'est le modèle qui cherche la forme attendue : on la lui donne.
    const sansBloc = !Array.isArray(args.blocs) || args.blocs.length === 0
    return {
      ok: false,
      raison: lus.erreurs.join(' · ') + (sansBloc ? `\n${AIDE_DES_MODELES}` : '')
    }
  }
  const erreurs: string[] = []
  const composants = verifierLibres(lus.blocs, erreurs)
  if (erreurs.length > 0) return { ok: false, raison: erreurs.join(' · ') }
  const source = pageDesBlocs(lus.blocs, (bloc) => composants.get(bloc) ?? '')
  try {
    // La page entière, analysée comme la page du fil l'analysera : un bloc libre peut être lisible
    // seul et casser la page une fois posé (une déclaration non fermée avale la suite).
    parse(source, { sourceType: 'module', plugins: ['jsx'] })
  } catch (e) {
    return { ok: false, raison: `la page assemblée ne s’analyse pas — ${messageDErreur(e)}` }
  }
  const bloc = '```' + FORME_PAGE_REACT + '\n' + source + '\n```'
  const octets = Buffer.byteLength(bloc)
  if (octets > maxOctets)
    return {
      ok: false,
      raison: `la page pèse ${Math.round(octets / 1024)} ko : au-delà de ${Math.round(maxOctets / 1024)} ko, livre un artefact .html`
    }
  const modeles = compterModeles(lus.blocs)
  return {
    ok: true,
    bloc,
    resume: {
      pose: true,
      langage: FORME_PAGE_REACT,
      blocs: lus.blocs.length,
      modeles,
      caracteres: source.length,
      note: 'La page est posée dans le fil à la place de cet appel. Ne la recopie pas, et n’écris pas d’autre bloc page-react dans ta réponse.'
    }
  }
}
