import { questionCouncil } from '../../../shared/council'
import type { ComposerDraft, ConseilEnAttente, RefusCouncil } from './chat-view-types'

/** Chaque fil occupe une entrée. Le texte seul garde son ancien format. Un conseil peut
 * coexister avec plusieurs refus antérieurs, même quand son champ est vide. */
export const CLE_BROUILLONS = 'autowin.chat.brouillons'

const TAILLE_MAX = 200_000
const MAX_REFUS = 32
const MAX_IDENTIFIANT = 512

type BrouillonLocal = Pick<ComposerDraft, 'input' | 'conseil'> & { attente?: ConseilEnAttente[] }
type StockageLocal = Pick<Storage, 'getItem' | 'setItem'>

function stockage(explicite?: StockageLocal): StockageLocal | undefined {
  try {
    return explicite ?? (typeof localStorage === 'undefined' ? undefined : localStorage)
  } catch {
    return undefined
  }
}

function objet(valeur: unknown): valeur is Record<string, unknown> {
  return !!valeur && typeof valeur === 'object' && !Array.isArray(valeur)
}

function identifiant(valeur: unknown): valeur is string {
  return typeof valeur === 'string' && valeur.length <= MAX_IDENTIFIANT && !!valeur.trim()
}

// Reconstruire uniquement les champs attendus : ni pièce jointe ni propriété inconnue ne
// doit survivre à une réécriture du stockage. Le catalogue sera revérifié par Council.
function lireRefus(valeur: unknown): RefusCouncil | undefined {
  if (!objet(valeur)) return
  const { turnId, membres, motif } = valeur
  if (!identifiant(turnId) || !Array.isArray(membres) || membres.length !== 3) return
  const trio: RefusCouncil['membres'] = []
  for (const membre of membres) {
    if (!objet(membre) || !identifiant(membre.provider) || !identifiant(membre.model)) return
    trio.push({ provider: membre.provider, model: membre.model })
  }
  if (new Set(trio.map((m) => m.provider + '/' + m.model)).size !== 3) return
  return {
    turnId,
    membres: trio,
    ...(typeof motif === 'string' && { motif: motif.slice(0, 8000) })
  }
}

function lireConseil(valeur: unknown): ComposerDraft['conseil'] {
  if (!objet(valeur)) return
  const refus = lireRefus(valeur.refus)
  const { choix } = valeur
  // Une chaîne vide représente un siège à compléter, jamais une invitation à le remplacer.
  if (
    Array.isArray(choix) &&
    choix.length === 3 &&
    choix.every(
      (id: unknown) =>
        typeof id === 'string' &&
        id.length <= 2 * MAX_IDENTIFIANT + 1 &&
        (id === '' || /^[^/]+\/.+$/u.test(id))
    )
  )
    return { choix, ...(refus && { refus }) }
  if (refus) return { refus }
  return undefined
}

function lireEntree(fil: string, valeur: unknown): BrouillonLocal | undefined {
  if (typeof valeur === 'string') return valeur ? { input: valeur.slice(0, TAILLE_MAX) } : undefined
  if (!objet(valeur)) return
  const input = typeof valeur.input === 'string' ? valeur.input.slice(0, TAILLE_MAX) : ''
  const conseil = questionCouncil(input) !== undefined ? lireConseil(valeur.conseil) : undefined
  const attente: ConseilEnAttente[] = []
  if (Array.isArray(valeur.attente)) {
    const vus = new Set([conseil?.refus?.turnId])
    for (const item of valeur.attente.slice(0, MAX_REFUS)) {
      if (!objet(item) || item.fil !== fil) continue
      const { saisie } = item
      if (typeof saisie !== 'string' || saisie.length > TAILLE_MAX || !questionCouncil(saisie))
        continue
      const refus = lireRefus(item)
      if (!refus || vus.has(refus.turnId)) continue
      vus.add(refus.turnId)
      attente.push({ fil, saisie, ...refus })
    }
  }
  if (input || attente.length)
    return { input, ...(conseil && { conseil }), ...(attente.length && { attente }) }
  return undefined
}

export function lireBrouillonsComplets(explicite?: StockageLocal): Map<string, BrouillonLocal> {
  const resultat = new Map<string, BrouillonLocal>()
  try {
    const brut = stockage(explicite)?.getItem(CLE_BROUILLONS)
    if (!brut) return resultat
    const lu: unknown = JSON.parse(brut)
    if (objet(lu)) {
      for (const [fil, valeur] of Object.entries(lu)) {
        const entree = lireEntree(fil, valeur)
        if (entree && identifiant(fil)) resultat.set(fil, entree)
      }
    }
  } catch {
    // Stockage inaccessible ou JSON illisible : ne pas bloquer le chat.
  }
  return resultat
}

/** Les lecteurs de texte seuls (dont l'ajout d'une référence hors du chat) gardent leur contrat. */
export function lireBrouillons(explicite?: StockageLocal): Record<string, string> {
  return Object.fromEntries(
    [...lireBrouillonsComplets(explicite)]
      .filter(([, b]) => b.input)
      .map(([fil, b]) => [fil, b.input])
  )
}

function ecrire(store: StockageLocal, carte: Map<string, BrouillonLocal>): void {
  const entrees = [...carte].map(([fil, b]) => [fil, b.conseil || b.attente ? b : b.input])
  try {
    store.setItem(CLE_BROUILLONS, JSON.stringify(Object.fromEntries(entrees)))
  } catch {
    // Quota atteint ou stockage indisponible : la saisie reste utilisable en mémoire.
  }
}

/** Le transfert d'un refus dans le champ et son retrait de la file sont une seule écriture. */
export function memoriserBrouillon(
  cle: string,
  brouillon: string | Pick<ComposerDraft, 'input' | 'conseil'>,
  explicite?: StockageLocal
): void {
  const store = stockage(explicite)
  if (!store || !identifiant(cle)) return
  const carte = lireBrouillonsComplets(store)
  const avant = carte.get(cle)
  // Hors du chat, l'app sait seulement ajouter une référence au texte déjà présent.
  const texte = typeof brouillon === 'string' ? brouillon : brouillon.input
  const conseil = typeof brouillon === 'string' ? avant?.conseil : brouillon.conseil
  const input = texte.trim() ? texte.slice(0, TAILLE_MAX) : ''
  if (input === (avant?.input ?? '') && conseil === avant?.conseil) return
  const suivant = lireEntree(cle, { input, conseil, attente: avant?.attente })
  if (suivant) carte.set(cle, suivant)
  else carte.delete(cle)
  ecrire(store, carte)
}

export function memoriserRefus(refus: ConseilEnAttente, explicite?: StockageLocal): void {
  const store = stockage(explicite)
  if (!store || !identifiant(refus.fil)) return
  const carte = lireBrouillonsComplets(store)
  const avant = carte.get(refus.fil)
  const suivant = lireEntree(refus.fil, { ...avant, attente: [...(avant?.attente ?? []), refus] })
  if (!suivant) return
  carte.set(refus.fil, suivant)
  ecrire(store, carte)
}

export function oublierBrouillons(cles: readonly string[], explicite?: StockageLocal): void {
  const store = stockage(explicite)
  if (!store || !cles.length) return
  const carte = lireBrouillonsComplets(store)
  const taille = carte.size
  for (const cle of cles) carte.delete(cle)
  if (carte.size !== taille) ecrire(store, carte)
}

/** L'ouverture automatique doit laisser sa place au texte en cours de frappe. */
export function brouillonEnAttente(cle: string | undefined, explicite?: StockageLocal): boolean {
  return !!cle && !!lireBrouillonsComplets(explicite).get(cle)?.input.trim()
}
