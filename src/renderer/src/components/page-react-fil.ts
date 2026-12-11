/**
 * LES PAGES REACT D'UN FIL, VUES ENSEMBLE — ce que chaque bloc ```page-react (BlocPageReact.tsx) sait
 * des autres pages du même fil. Fichier sans composant (react-refresh).
 *
 * Trois usages :
 *   - REVENIR EN ARRIÈRE SANS IA : un clic de lien fait écrire une nouvelle page par un tour complet.
 *     Les pages déjà écrites sont dans le fil : le bloc peut les réafficher dans son cadre, sans
 *     appel au modèle ;
 *   - NE RÉÉCRIRE QUE CE QUI CHANGE : un bloc ```page-react suite ne porte que les sections
 *     modifiées. Il se lit par-dessus la page précédente du fil (`fusionnerPages`) ;
 *   - LA MÉMOIRE DE LA PAGE : ce que la page garde par `autowin.useMemoire` (composants-page.mjs) est
 *     gardé par le FIL, pas par la page : la page suivante le retrouve, et le message d'un clic le
 *     joint pour que l'agent écrive la suite d'après.
 *
 * Le découpage en déclarations suit la règle que la consigne impose au modèle
 * (consigne-ui-generative.ts) et sur laquelle l'affichage en direct repose déjà (compiler-jsx.mjs) :
 * chaque déclaration de premier niveau commence en colonne 0. Pas d'analyseur JavaScript dans l'app
 * pour ça : il vit dans la page isolée. Une fusion fausse se voit à l'écran, avec son erreur et le
 * bouton « Corriger », comme toute page qui casse.
 */
import { createContext } from 'react'
import { FORME_PAGE_REACT, MOT_SUITE, PREFIXE_MEMOIRE } from '../../../shared/ui-generative'

/** Une page React écrite dans le fil, fence close. */
export interface PageReactDuFil {
  code: string
  /** ```page-react suite : seules les sections changées, à lire par-dessus la page précédente. */
  suite: boolean
}

export interface PagesDuFil {
  /** Le fil qui affiche les pages : la mémoire des pages est la sienne. */
  fil: string | null
  pages: readonly PageReactDuFil[]
}

/** Posé par la vue du fil (chat-view-fil-messages.tsx) ; null hors d'un fil (aperçu, test). */
export const PagesReactDuFil = createContext<PagesDuFil | null>(null)

const FENCE_PAGE = new RegExp(
  '^```' + FORME_PAGE_REACT + '(?:[ \\t]+(\\S+))?[ \\t]*\\r?\\n([\\s\\S]*?)\\r?\\n```[ \\t]*$',
  'gmu'
)

/** Les pages closes d'un texte de réponse, dans l'ordre. Une page encore ouverte n'y est pas. */
export function pagesReactDuTexte(texte: string): PageReactDuFil[] {
  const pages: PageReactDuFil[] = []
  for (const m of texte.matchAll(FENCE_PAGE)) {
    const code = m[2] ?? ''
    if (code.trim()) pages.push({ code, suite: m[1] === MOT_SUITE })
  }
  return pages
}

/** Une réponse du fil : ses parties de texte portent les pages ; les autres (actions) n'en ont pas. */
export interface MessageAvecParties {
  role: string
  parts?: ReadonlyArray<object>
}

const texteDeLaPartie = (partie: object): string =>
  'text' in partie && typeof partie.text === 'string' ? partie.text : ''

/** Une réponse déjà lue n'est pas relue : seule celle qui s'écrit change d'un rendu à l'autre. */
const PAGES_PAR_MESSAGE = new WeakMap<MessageAvecParties, PageReactDuFil[]>()

function pagesDuMessage(m: MessageAvecParties): PageReactDuFil[] {
  const connues = PAGES_PAR_MESSAGE.get(m)
  if (connues) return connues
  const texte = m.role === 'assistant' && m.parts ? m.parts.map(texteDeLaPartie).join('') : ''
  const pages = texte.includes('```' + FORME_PAGE_REACT) ? pagesReactDuTexte(texte) : []
  PAGES_PAR_MESSAGE.set(m, pages)
  return pages
}

export function pagesReactDesMessages(messages: readonly MessageAvecParties[]): PageReactDuFil[] {
  return messages.flatMap(pagesDuMessage)
}

/** Mêmes pages, dans le même ordre : le fil garde l'ancienne liste, les pages ne se redessinent pas. */
export function memesPages(a: readonly PageReactDuFil[], b: readonly PageReactDuFil[]): boolean {
  return (
    a.length === b.length && a.every((p, i) => p.code === b[i]?.code && p.suite === b[i]?.suite)
  )
}

interface Declaration {
  nom: string | null
  texte: string
}

const NOM_DECLARE =
  /^(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function\*?\s+|class\s+|(?:const|let|var)\s+)([A-Za-z_$][\w$]*)/u

/**
 * Les déclarations de premier niveau, dans l'ordre : une nouvelle commence à chaque ligne en colonne
 * 0 qui n'est ni une fermeture (`}`, `)`, `]`) ni la suite d'un commentaire. Un commentaire posé juste
 * au-dessus d'une déclaration lui reste attaché.
 */
function declarations(source: string): Declaration[] {
  const blocs: string[][] = [[]]
  let enCommentaire = false
  // Un bloc qui n'a encore que des commentaires attend sa déclaration : elle le rejoint.
  let codeDansLeBloc = false
  for (const ligne of source.split('\n')) {
    const commentaireOuVide = enCommentaire || /^\s*(\/\/|\/\*|$)/u.test(ligne)
    if (!enCommentaire && codeDansLeBloc && /^[^\s})\]]/u.test(ligne)) {
      blocs.push([ligne])
      codeDansLeBloc = false
    } else {
      ;(blocs[blocs.length - 1] as string[]).push(ligne)
    }
    if (!commentaireOuVide) codeDansLeBloc = true
    if (/\/\*/u.test(ligne) && !/\*\//u.test(ligne)) enCommentaire = true
    else if (/\*\//u.test(ligne)) enCommentaire = false
  }
  return blocs
    .map((bloc) => bloc.join('\n'))
    .filter((texte) => texte.trim())
    .map((texte) => {
      const premiere = texte.split('\n').find((l) => /^[^\s/*]/u.test(l)) ?? ''
      return { nom: NOM_DECLARE.exec(premiere)?.[1] ?? null, texte: texte.replace(/\s+$/u, '') }
    })
}

/**
 * La page précédente, avec les déclarations de la suite par-dessus : même nom = remplacée à sa
 * place ; nom nouveau = ajoutée avant `App` (une nouvelle section s'affiche en dernier, sauf si la
 * suite réécrit `App` pour la placer ailleurs).
 */
export function fusionnerPages(base: string, suite: string): string {
  const anciennes = declarations(base)
  const nouvelles = declarations(suite)
  const parNom = new Map(nouvelles.filter((d) => d.nom).map((d) => [d.nom as string, d]))
  const resultat: string[] = []
  const ajoutees = nouvelles.filter((d) => !d.nom || !anciennes.some((a) => a.nom === d.nom))
  let ajouteesPosees = false
  for (const ancienne of anciennes) {
    if (ancienne.nom === 'App' && !ajouteesPosees) {
      resultat.push(...ajoutees.map((d) => d.texte))
      ajouteesPosees = true
    }
    const remplacante = ancienne.nom ? parNom.get(ancienne.nom) : undefined
    resultat.push((remplacante ?? ancienne).texte)
  }
  if (!ajouteesPosees) resultat.push(...ajoutees.map((d) => d.texte))
  return `${resultat.join('\n\n')}\n`
}

/**
 * Une page de suite en cours d'écriture : sa dernière déclaration est peut-être coupée. Fusionnée
 * telle quelle, elle remplacerait une section entière de la page précédente par un morceau.
 */
export function sansDerniereDeclaration(source: string): string {
  return declarations(source)
    .slice(0, -1)
    .map((d) => d.texte)
    .join('\n\n')
}

/** Le code complet de chaque page du fil : une suite est lue par-dessus la page qui la précède. */
export function sourcesResolues(pages: readonly PageReactDuFil[]): string[] {
  const resolues: string[] = []
  for (const page of pages) {
    const precedente = resolues[resolues.length - 1]
    resolues.push(
      page.suite && precedente !== undefined ? fusionnerPages(precedente, page.code) : page.code
    )
  }
  return resolues
}

/**
 * La place d'un bloc parmi les pages du fil. Une page close s'y retrouve par son code (la dernière
 * de ce code). Une page encore en cours d'écriture n'y est pas encore : elle vient après toutes les
 * autres.
 */
export function placeDansLeFil(pages: readonly PageReactDuFil[], code: string): number {
  for (let i = pages.length - 1; i >= 0; i--) if (pages[i]?.code === code) return i
  return pages.length
}

/** Ce que le message d'un clic emporte de la mémoire, au plus. */
const MAX_MEMOIRE_DANS_LE_MESSAGE = 1500

/** La clé sous laquelle le fil garde la mémoire de ses pages React. */
export function cleMemoireDuFil(fil: string | null): string | null {
  return fil ? `page-react:${fil}` : null
}

/**
 * La mémoire de la page, lisible par l'agent : « cle = valeur » séparés par « ; », bornée. Vide si
 * la page n'a rien gardé.
 */
export function memoireLisible(donnees: Readonly<Record<string, string>>): string {
  const morceaux: string[] = []
  let taille = 0
  for (const [cle, valeur] of Object.entries(donnees)) {
    if (!cle.startsWith(PREFIXE_MEMOIRE)) continue
    const morceau = `${cle.slice(PREFIXE_MEMOIRE.length)} = ${valeur}`
    if (taille + morceau.length > MAX_MEMOIRE_DANS_LE_MESSAGE) break
    morceaux.push(morceau)
    taille += morceau.length + 3
  }
  return morceaux.join(' ; ')
}
