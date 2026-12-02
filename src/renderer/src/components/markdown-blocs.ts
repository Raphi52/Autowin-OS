/*
 * DECOUPAGE du Markdown en blocs (texte / code / html-render), avec reprise de streaming.
 *
 * Sorti de Markdown.tsx le 2026-09-07 : un fichier qui exporte a la fois un composant et des
 * fonctions casse le rechargement a chaud de React (regle react-refresh/only-export-components).
 * Le decoupage est du calcul pur — il n'a jamais eu besoin d'etre dans le fichier du composant.
 */
import { fromMarkdown } from 'mdast-util-from-markdown'
import { authoritativeOrchestrationClosureSpan } from '../../../shared/orchestration-outcome'
import { createBoundedCache } from './bounded-cache'
import {
  FORME_PAGE_INTERACTIVE,
  MAX_PAGE_INTERACTIVE_CHARS,
  MAX_SCENE_3D_CHARS
} from '../../../shared/scene-3d'
import { estFormeDonnees, lireBlocDonnees, type BlocDonnees } from '../../../shared/blocs-donnees'
import { FORME_FILS, lireBlocFils, type TacheDeFil } from '../../../shared/lancer-en-fils'
import { FORME_PAGE_REACT, MOT_SUITE } from '../../../shared/ui-generative'

export type MarkdownBlock = {
  kind:
    | 'text'
    | 'code'
    | 'html-render'
    | 'html-interactif'
    | 'html-interactif-en-cours'
    | 'mermaid'
    | 'scene-3d'
    | 'donnees'
    | 'fils'
    | 'page-react'
  content: string
  /** Bloc `page-react` seulement : la fence est close, la page est entière. */
  fin?: boolean
  /** Bloc `page-react` seulement : ```page-react suite, à lire par-dessus la page précédente. */
  suite?: boolean
  /** Bloc `donnees` seulement : la source deja LUE. Le decoupage est cache par contenu. */
  donnees?: BlocDonnees
  /** Bloc `fils` seulement : les taches deja LUES de la proposition « Lancer en N fils ». */
  taches?: TacheDeFil[]
}

/**
 * Borne du diagramme rendu : au-dela, `mermaid` refuse lui-meme la source (`maxTextSize: 80_000`).
 * On retombe alors sur le bloc de code, qui reste lisible et copiable.
 */
export const MAX_MERMAID_CHARS = 80_000

type MarkdownAstNode = {
  type?: string
  lang?: string | null
  meta?: string | null
  value?: string
  position?: { start?: { offset?: number }; end?: { offset?: number } }
  children?: MarkdownAstNode[]
}

type MarkdownCodeSpan = {
  start: number
  end: number
  language: string | null
  /** Ce qui suit le langage sur la ligne d'ouverture (`suite` d'une page React). */
  meta: string | null
  content: string
  source: string
}

function hasClosingFence(source: string, content: string): boolean {
  const opening = /^(`{3,}|~{3,})[^\r\n]*(?:\r?\n|$)/u.exec(source)
  if (!opening) return false
  const marker = opening[1][0]
  const length = opening[1].length
  const markerOnly = (line: string): boolean => {
    let candidate = line.trimStart()
    while (candidate.startsWith('>')) candidate = candidate.slice(1).trimStart()
    return new RegExp(`^${marker}{${length},}[ \\t]*$`, 'u').test(candidate)
  }
  // Le parseur exclut la vraie fermeture de `value`. Une pseudo-fermeture trop indentée reste au
  // contraire dans `value`. Comparer les comptes revient à demander au parseur — pas à une seconde
  // regex permissive — s'il a réellement consommé un délimiteur de fermeture.
  const sourceMarkers = source.split(/\r?\n/u).slice(1).filter(markerOnly).length
  const contentMarkers = content.split('\n').filter(markerOnly).length
  return sourceMarkers > contentMarkers
}

/**
 * Tokenisation CACHÉE par contenu : c'est elle qui appelle `fromMarkdown`. Deux rendus du MÊME
 * texte (re-rendu du fil, remontage, bulle figée) partagent donc le même découpage. Cache borné
 * (`createBoundedCache`) : le streaming crée une clé par lot de deltas, un cache infini fuirait.
 */
const tokenCache = createBoundedCache<MarkdownBlock[]>(120)

/**
 * REPRISE INCREMENTALE PENDANT LE STREAMING — le cache par contenu ne peut RIEN pour lui.
 *
 * Mesure du 2026-09-05 sur le plus long message reel du depot (76 ko) : analyse une
 * seule fois, il coute 14 ms ; analyse a chaque lot de texte recu, il en coute 1500 en 195
 * analyses, soit 107 fois plus. Le cache existant ne sert jamais ici puisque le texte GRANDIT :
 * chaque lot fabrique une cle neuve. Cote journal, 115 s de fenetre morte en « renderer:chat » et
 * « renderer:vue-chat » pour la seule journee du 04/09.
 *
 * CE QUI REND LA REPRISE SURE : un bloc de code deja FERME ne peut plus changer, quoi qu'on ajoute
 * apres lui — ajouter du texte a la fin n'a aucun moyen de rouvrir une cloture passee. La fin du
 * dernier bloc de code ferme est donc un point de reprise exact, et non une approximation. Tout ce
 * qui suit (prose en cours, fence encore ouverte) est reanalyse a chaque fois, comme avant.
 *
 * On ne garde qu'UN seul point de reprise, celui du dernier texte vu : le streaming n'ecrit qu'un
 * message a la fois, et memoriser plus ferait grossir la memoire sans rien servir.
 */
let repriseCourante: { prefixe: string; blocs: MarkdownBlock[] } | null = null

/** Efface le point de reprise — les tests s'en servent pour repartir d'un etat propre. */
export function oublierRepriseMarkdown(): void {
  repriseCourante = null
}

export function tokenizeMarkdownCodeBlocks(text: string): MarkdownBlock[] {
  return tokenCache.get(text, calculerBlocsAvecReprise)
}

/**
 * Analyse en repartant du dernier point sur, quand le texte ne fait que s'allonger.
 *
 * Le resultat est IDENTIQUE a une analyse complete : c'est l'invariant que tient le test dedie,
 * en comparant les deux sorties sur des textes qui grandissent lot par lot.
 */
export function calculerBlocsAvecReprise(text: string): MarkdownBlock[] {
  const reprise = repriseCourante
  if (reprise && reprise.prefixe.length > 0 && text.startsWith(reprise.prefixe)) {
    const queue = decouper(text.slice(reprise.prefixe.length))
    const blocs = [...reprise.blocs, ...queue.blocs]
    memoriserReprise(
      reprise.prefixe + text.slice(reprise.prefixe.length, reprise.prefixe.length + queue.sur),
      blocs,
      queue.blocsSurs + reprise.blocs.length
    )
    return blocs
  }
  const complet = decouper(text)
  memoriserReprise(text.slice(0, complet.sur), complet.blocs, complet.blocsSurs)
  return complet.blocs
}

function memoriserReprise(prefixe: string, blocs: MarkdownBlock[], blocsSurs: number): void {
  repriseCourante =
    prefixe.length > 0 ? { prefixe, blocs: blocs.slice(0, blocsSurs) } : repriseCourante
}

/**
 * L'ANALYSE COMPLETE, sans aucune reprise — la reference contre laquelle la version incrementale
 * doit rendre EXACTEMENT le meme decoupage. C'est l'invariant que verifie le test dedie.
 */
export function decouperMarkdownSansReprise(text: string): MarkdownBlock[] {
  return decouper(text).blocs
}

/**
 * Le decoupage brut, plus le point de reprise sur qu'il a rencontre.
 *
 * `sur` est la fin du dernier bloc de code FERME ; `blocsSurs` est le nombre de blocs qui tiennent
 * entierement avant ce point. Zero quand rien n'est encore clos.
 */
function decouper(text: string): { blocs: MarkdownBlock[]; sur: number; blocsSurs: number } {
  const blocks: MarkdownBlock[] = []
  const spans: MarkdownCodeSpan[] = []
  let tree: MarkdownAstNode
  try {
    tree = fromMarkdown(text) as MarkdownAstNode
  } catch {
    // Une source que CommonMark ne peut pas projeter reste inerte plutôt que d'être interprétée
    // comme prose lifecycle ou comme HTML rendu.
    return { blocs: [{ kind: 'code', content: text }], sur: 0, blocsSurs: 0 }
  }

  const visit = (node: MarkdownAstNode): void => {
    if (node.type === 'code') {
      const start = node.position?.start?.offset
      const end = node.position?.end?.offset
      if (start !== undefined && end !== undefined && end >= start) {
        spans.push({
          start,
          end,
          language: node.lang ?? null,
          meta: node.meta ?? null,
          content: node.value ?? '',
          source: text.slice(start, end)
        })
      }
    }
    node.children?.forEach(visit)
  }
  visit(tree)
  spans.sort((left, right) => left.start - right.start)

  let cursor = 0
  let sur = 0
  let blocsSurs = 0
  for (const span of spans) {
    if (span.start < cursor) continue
    if (span.start > cursor) blocks.push({ kind: 'text', content: text.slice(cursor, span.start) })
    const ferme = hasClosingFence(span.source, span.content)
    // Un diagramme ne devient un RENDU que si sa fence est close (pendant le streaming il reste du
    // code), s'il porte vraiment quelque chose a dessiner, et s'il tient sous la borne de mermaid.
    const mermaidRendu =
      span.language === 'mermaid' &&
      ferme &&
      span.content.trim().length > 0 &&
      span.content.length <= MAX_MERMAID_CHARS
    // Meme regle pour une scene three.js (Bloc3D.tsx) : elle ne s'execute qu'une fois sa fence
    // close — une scene a moitie ecrite planterait a chaque lot de texte recu.
    const scene3dRendue =
      span.language === 'threejs' &&
      ferme &&
      span.content.trim().length > 0 &&
      span.content.length <= MAX_SCENE_3D_CHARS
    // Page interactive (BlocHtmlInteractif.tsx) : meme regle — ses scripts ne tournent
    // qu'une fois la fence close, jamais sur une page a moitie ecrite.
    const pageInteractive =
      span.language === FORME_PAGE_INTERACTIVE &&
      ferme &&
      span.content.trim().length > 0 &&
      span.content.length <= MAX_PAGE_INTERACTIVE_CHARS &&
      !authoritativeOrchestrationClosureSpan(span.content)
    // Bloc de DONNEES (src/shared/blocs-donnees.ts) : fence close ET JSON lisible, sinon
    // du code — un JSON a moitie ecrit pendant le streaming ne doit jamais devenir un tableau faux.
    const donnees =
      ferme && estFormeDonnees(span.language)
        ? lireBlocDonnees(span.language, span.content)
        : undefined
    if (donnees && !('erreur' in donnees)) {
      blocks.push({ kind: 'donnees', content: span.content, donnees })
      cursor = span.end
      sur = span.end
      blocsSurs = blocks.length
      continue
    }
    // Proposition « Lancer en N fils » (shared/lancer-en-fils.ts) : meme regle, fence
    // close ET JSON lisible. Une carte a boutons sur un JSON a moitie ecrit lancerait des tours faux.
    const fils = ferme && span.language === FORME_FILS ? lireBlocFils(span.content) : undefined
    if (fils && !('erreur' in fils)) {
      blocks.push({ kind: 'fils', content: span.content, taches: fils.taches })
      cursor = span.end
      sur = span.end
      blocsSurs = blocks.length
      continue
    }
    // Page React (BlocPageReact.tsx) : rendue PENDANT qu'elle s'écrit — c'est son but. La page
    // isolée n'affiche que les sections complètes (compiler-jsx.mjs), jamais du code à moitié écrit.
    if (
      span.language === FORME_PAGE_REACT &&
      span.content.trim().length > 0 &&
      span.content.length <= MAX_PAGE_INTERACTIVE_CHARS &&
      !authoritativeOrchestrationClosureSpan(span.content)
    ) {
      blocks.push({
        kind: 'page-react',
        content: span.content,
        fin: ferme,
        suite: span.meta?.trim() === MOT_SUITE
      })
      cursor = span.end
      if (ferme) {
        sur = span.end
        blocsSurs = blocks.length
      }
      continue
    }
    blocks.push({
      kind: mermaidRendu
        ? 'mermaid'
        : scene3dRendue
          ? 'scene-3d'
          : pageInteractive
            ? 'html-interactif'
            : span.language === 'html-render' &&
                ferme &&
                !authoritativeOrchestrationClosureSpan(span.content)
              ? 'html-render'
              : // Page interactive que le modele ECRIT encore : une ligne d'attente
                // au lieu d'un mur de code qui grandit puis disparait d'un coup.
                span.language === FORME_PAGE_INTERACTIVE && !ferme
                ? 'html-interactif-en-cours'
                : 'code',
      content: span.content
    })
    cursor = span.end
    // Seule une cloture DEJA ecrite fige ce qui precede : une fence encore ouverte peut tout changer.
    if (ferme) {
      sur = span.end
      blocsSurs = blocks.length
    }
  }

  if (cursor < text.length) blocks.push({ kind: 'text', content: text.slice(cursor) })
  const blocs = blocks.length ? blocks : [{ kind: 'text' as const, content: text }]
  return { blocs, sur, blocsSurs }
}
