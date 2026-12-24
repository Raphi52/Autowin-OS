import { GENE_MAX, type GeneSignalee } from '../../shared/genes'
import { ensureAutowinAppData } from '../app/app-data'
import { creerIndexStore } from './json-index-store'

/**
 * LES GÊNES SIGNALÉES PAR LES AGENTS (`signaler_gene`), par fil.
 *
 * Rangées à part du registre des murs (`murs-store.ts`) : une phrase d'agent n'est pas une erreur
 * mesurée. Mélangée aux murs, elle passerait pour un échec déjà vu et fausserait leur compte.
 */

type Entree = Omit<GeneSignalee, 'conversationId'>

/** Par fil, les plus récentes restent. */
export const CAP_GENES_PAR_FIL = 20

const estEntree = (valeur: unknown): valeur is Entree => {
  if (!valeur || typeof valeur !== 'object') return false
  const { gene, derniereFois } = valeur as Record<string, unknown>
  return (
    typeof gene === 'string' &&
    !!gene &&
    typeof derniereFois === 'string' &&
    !Number.isNaN(Date.parse(derniereFois))
  )
}

const store = creerIndexStore<Entree[]>(
  'genes-signalees.json',
  (valeur): valeur is Entree[] => Array.isArray(valeur) && valeur.every(estEntree)
)

export function genesStorePath(base = ensureAutowinAppData()): string {
  return store.chemin(base)
}

/**
 * Garde la gêne et rend la phrase gardée. Un refus LÈVE et n'écrit rien. La même phrase dans le même
 * fil reste une seule entrée : sa date avance.
 */
export function signalerGene(
  conversationId: string | undefined,
  brute: unknown,
  base = ensureAutowinAppData()
): string {
  if (!conversationId?.trim())
    throw new Error('signaler_gene : aucun fil pour cet appel, la gêne n’est pas gardée.')
  const gene = typeof brute === 'string' ? brute.replace(/\s+/gu, ' ').trim() : ''
  if (!gene)
    throw new Error(
      'signaler_gene : donne `gene`, une phrase — ex. « Le refus de grow_bilan ne dit pas quoi écrire ». Rien n’est gardé.'
    )
  const longueur = [...gene].length
  if (longueur > GENE_MAX)
    throw new Error(
      `signaler_gene : \`gene\` fait ${longueur} caractères, ${GENE_MAX} au plus. Raccourcis-la en une phrase ; rien n’est gardé.`
    )
  const index = store.lire(base)
  const autres = (index[conversationId] ?? []).filter((e) => e.gene !== gene)
  index[conversationId] = [...autres, { gene, derniereFois: new Date().toISOString() }].slice(
    -CAP_GENES_PAR_FIL
  )
  store.ecrire(index, base)
  return gene
}

/** Les `combien` dernières gênes, tous fils confondus, la plus récente d'abord. */
export function dernieresGenes(combien: number, base = ensureAutowinAppData()): GeneSignalee[] {
  return (
    Object.entries(store.lire(base))
      .flatMap(([conversationId, entrees]) => entrees.map((e) => ({ ...e, conversationId })))
      // Le tri est stable : à la même milliseconde, la dernière écrite passe devant.
      .reverse()
      .sort((a, b) => Date.parse(b.derniereFois) - Date.parse(a.derniereFois))
      .slice(0, combien)
  )
}

/** Oublie les gênes d'un fil supprimé. Sans effet s'il n'en a pas. */
export function oublierGenes(conversationId: string, base = ensureAutowinAppData()): void {
  store.oublier(conversationId, base)
}
