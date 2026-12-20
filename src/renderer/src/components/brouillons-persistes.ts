import { estTentativeCouncil, MIN_MEMBRES_COUNCIL, questionCouncil } from '../../../shared/council'
import type {
  ChatAttachment,
  ChoixCouncil,
  ComposerDraft,
  ConseilEnAttente,
  QueuedDirective,
  RefusCouncil
} from './chat-view-types'

/** Chaque fil occupe une entrée. Le texte seul garde son ancien format. Un conseil peut
 * coexister avec plusieurs refus antérieurs, même quand son champ est vide. */
export const CLE_BROUILLONS = 'autowin.chat.brouillons'

// Une attente appartient à la fenêtre qui a reçu Entrée. Elle doit survivre à son
// rechargement sans partager les originaux avec les autres fenêtres ou sessions.
const PREFIXE_SUITES = 'autowin.chat.apres-conseil.'
const PREFIXE_ACTIFS = 'autowin.chat.conseil-actif.'

const TAILLE_MAX = 200_000
const MAX_REFUS = 32
const MAX_IDENTIFIANT = 512

type BrouillonLocal = Pick<ComposerDraft, 'input' | 'conseil'> & {
  attente?: ConseilEnAttente[]
}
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

function pieceEnAttente(p: unknown): ChatAttachment | undefined {
  if (!objet(p)) return
  const { name, mimeType, size, kind, content, thumbnail } = p
  if (
    !identifiant(name) ||
    !identifiant(mimeType) ||
    typeof size !== 'number' ||
    !Number.isSafeInteger(size) ||
    size < 0 ||
    typeof content !== 'string' ||
    (kind !== 'text' && kind !== 'file' && kind !== 'image')
  )
    return
  return {
    name,
    mimeType,
    size,
    kind,
    content,
    ...(kind === 'image' &&
      typeof thumbnail === 'string' &&
      thumbnail.startsWith('data:image/') && { thumbnail })
  }
}

function lireSuite(fil: string, valeur: unknown): QueuedDirective[] | undefined {
  if (!objet(valeur) || valeur.fil !== fil || !identifiant(fil)) return
  const { tentative, messages } = valeur
  if (!estTentativeCouncil(tentative) || !Array.isArray(messages) || !messages.length) return
  const file: QueuedDirective[] = []
  for (const m of messages) {
    if (!objet(m) || typeof m.text !== 'string' || questionCouncil(m.text) !== undefined) return
    const jointes: unknown = m.attachments === undefined ? [] : m.attachments
    if (!Array.isArray(jointes)) return
    const pieces: ChatAttachment[] = []
    for (const p of jointes) {
      const piece = pieceEnAttente(p)
      if (!piece) return
      pieces.push(piece)
    }
    if (!m.text.trim() && !pieces.length) return
    file.push({
      id: file.length,
      text: m.text,
      apresConseil: true,
      tentativeCouncil: tentative,
      ...(m.mode === 'btw' && { mode: 'btw' }),
      ...(pieces.length && { attachments: pieces })
    })
  }
  return file
}

function lireParFil<T>(
  prefixe: string,
  lire: (fil: string, brut: string) => T | undefined
): Map<string, T> {
  const files = new Map<string, T>()
  try {
    for (let i = 0; i < sessionStorage.length; i++) {
      const cle = sessionStorage.key(i)
      if (!cle?.startsWith(prefixe)) continue
      const fil = cle.slice(prefixe.length)
      if (!identifiant(fil)) continue
      try {
        const valeur = lire(fil, sessionStorage.getItem(cle) ?? '')
        if (valeur !== undefined) files.set(fil, valeur)
      } catch {
        // Une entrée illisible ne doit ni déclencher d'envoi ni masquer un autre fil.
        continue
      }
    }
  } catch {
    // Stockage inaccessible. Toute nouvelle tentative d'écriture sera signalée au champ.
    return files
  }
  return files
}

export function lireSuitesCouncil(): Map<string, QueuedDirective[]> {
  return lireParFil(PREFIXE_SUITES, (fil, brut) => lireSuite(fil, JSON.parse(brut)))
}

// L'inscription efface la demande provisoire. Seule l'identité du conseil doit encore
// survivre au rechargement, même si personne n'a saisi de suite dans cette fenêtre.
export function lireConseilsActifs(): Map<string, string> {
  return lireParFil(PREFIXE_ACTIFS, (_, id) => (estTentativeCouncil(id) ? id : undefined))
}

export function memoriserConseilActif(fil: string, tentative: string, actif: boolean): boolean {
  if (!identifiant(fil) || !estTentativeCouncil(tentative)) return false
  const cle = PREFIXE_ACTIFS + fil
  try {
    if (actif) {
      sessionStorage.setItem(cle, tentative)
      return sessionStorage.getItem(cle) === tentative
    }
    if (sessionStorage.getItem(cle) === tentative) sessionStorage.removeItem(cle)
    return true
  } catch {
    return false
  }
}

export function memoriserSuitesCouncil(fil: string, file: QueuedDirective[]): boolean {
  try {
    const cle = PREFIXE_SUITES + fil
    if (!file.length) {
      sessionStorage.removeItem(cle)
      return true
    }
    const tentative = file[0].tentativeCouncil
    if (file.some((m) => !m.apresConseil || m.tentativeCouncil !== tentative)) return false
    const valides = lireSuite(fil, { fil, tentative, messages: file })
    if (!valides) return false
    const messages = valides.map(({ text, mode, attachments }) => ({ text, mode, attachments }))
    const contenu = JSON.stringify({ fil, tentative, messages })
    sessionStorage.setItem(cle, contenu)
    return sessionStorage.getItem(cle) === contenu
  } catch {
    return false
  }
}

// Reconstruire uniquement les champs attendus : ni pièce jointe ni propriété inconnue ne
// doit survivre à une réécriture du stockage. Le catalogue sera revérifié par Council.
function lireRefus(valeur: unknown): RefusCouncil | undefined {
  if (!objet(valeur)) return
  const { turnId, membres, motif } = valeur
  if (!identifiant(turnId) || !Array.isArray(membres) || membres.length < MIN_MEMBRES_COUNCIL)
    return
  const selection: RefusCouncil['membres'] = []
  for (const membre of membres) {
    if (!objet(membre) || !identifiant(membre.provider) || !identifiant(membre.model)) return
    const { provider, model, reasoningEffort } = membre
    if (reasoningEffort !== undefined && !identifiant(reasoningEffort)) return
    selection.push({ provider, model, ...(reasoningEffort && { reasoningEffort }) })
  }
  if (new Set(selection.map((m) => m.provider + '/' + m.model)).size !== membres.length) return
  return {
    turnId,
    membres: selection,
    ...(typeof motif === 'string' && { motif: motif.slice(0, 8000) })
  }
}

function lireConseil(valeur: unknown): ComposerDraft['conseil'] {
  if (!objet(valeur)) return
  const refus = lireRefus(valeur.refus)
  const { choix } = valeur
  // Une chaîne vide représente un siège à compléter, jamais une invitation à le remplacer.
  if (Array.isArray(choix) && choix.length >= MIN_MEMBRES_COUNCIL) {
    const selection: ChoixCouncil[] = []
    for (const item of choix) {
      const id = objet(item) ? item.id : item
      if (
        typeof id !== 'string' ||
        id.length > 2 * MAX_IDENTIFIANT + 1 ||
        (id && !/^[^/]+\/.+$/u.test(id))
      )
        break
      if (typeof item === 'string') selection.push(item)
      else if (id && identifiant(item.reasoningEffort))
        selection.push({ id, reasoningEffort: item.reasoningEffort })
      else break
    }
    if (selection.length === choix.length) return { choix: selection, ...(refus && { refus }) }
  }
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
      if (item.enVerification && !estTentativeCouncil(refus.turnId)) continue
      attente.push({
        fil,
        saisie,
        ...refus,
        ...(item.enVerification === true && { enVerification: true })
      })
    }
  }
  if (input || attente.length)
    return {
      input,
      ...(conseil && { conseil }),
      ...(attente.length && { attente })
    }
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

function ecrire(store: StockageLocal, carte: Map<string, BrouillonLocal>): boolean {
  const entrees = [...carte].map(([fil, b]) => [fil, b.conseil || b.attente ? b : b.input])
  try {
    store.setItem(CLE_BROUILLONS, JSON.stringify(Object.fromEntries(entrees)))
    return true
  } catch {
    // Quota atteint ou stockage indisponible : la saisie reste utilisable en mémoire.
    return false
  }
}

function retirerTentative(carte: Map<string, BrouillonLocal>, fil: string, id: string): boolean {
  const avant = carte.get(fil)
  if (!avant?.attente?.some((c) => c.enVerification && c.turnId === id)) return false
  const attente = avant.attente.filter((c) => c.turnId !== id)
  const suite = lireEntree(fil, { ...avant, attente })
  if (suite) carte.set(fil, suite)
  else carte.delete(fil)
  return true
}

/** Une écriture transfère le champ à la tentative ou déplace celle-ci vers le fil créé.
 * Les frappes suivantes n'écrivent que le champ. En cas de quota, l'envoi ne part pas. */
export function protegerEnvoiCouncil(
  envoi: ConseilEnAttente,
  origine?: string,
  explicite?: StockageLocal
): boolean {
  const store = stockage(explicite)
  const { fil, turnId } = envoi
  if (!store || !identifiant(fil) || !estTentativeCouncil(turnId)) return false
  const carte = lireBrouillonsComplets(store)
  if (origine && !retirerTentative(carte, origine, turnId)) return false
  const avant = carte.get(fil)
  const attente = [...(avant?.attente ?? []), { ...envoi, enVerification: true }]
  const suite = lireEntree(fil, { ...(origine && avant), attente })
  if (!suite?.attente?.some((c) => c.enVerification && c.turnId === turnId)) return false
  carte.set(fil, suite)
  return ecrire(store, carte)
}

export function retirerEnvoiCouncil(fil: string, id: string, explicite?: StockageLocal): void {
  const store = stockage(explicite)
  if (!store) return
  const carte = lireBrouillonsComplets(store)
  if (retirerTentative(carte, fil, id)) ecrire(store, carte)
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

export function memoriserRefus(
  refus: ConseilEnAttente,
  explicite?: StockageLocal,
  tentative = refus.turnId
): void {
  const store = stockage(explicite)
  if (!store || !identifiant(refus.fil)) return
  const carte = lireBrouillonsComplets(store)
  const avant = carte.get(refus.fil)
  if (avant?.attente?.some((c) => !c.enVerification && c.turnId === refus.turnId)) return
  const restants = avant?.attente?.filter((c) => !c.enVerification || c.turnId !== tentative) ?? []
  const suivant = lireEntree(refus.fil, { ...avant, attente: [...restants, refus] })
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
