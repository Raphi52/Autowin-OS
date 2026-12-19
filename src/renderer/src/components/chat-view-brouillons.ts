import { createContext, useEffect, useMemo, useState } from 'react'
import { questionCouncil, type EtatTour } from '../../../shared/council'
import {
  lireBrouillonsComplets,
  memoriserBrouillon,
  memoriserRefus,
  oublierBrouillons,
  retirerEnvoiCouncil
} from './brouillons-persistes'
import {
  cleNomTaille,
  NEW_DRAFT_KEY,
  traceSilentFailure,
  MAX_ATTACHMENTS,
  texteFil,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS_BYTES
} from './chat-view-outils'
import { encodeAttachment } from './chat-attachments'
import type {
  ComposerDraft,
  ChatAttachment,
  ConseilEnAttente,
  QueuedDirective
} from './chat-view-types'
import { useRappelStable } from './dernier-rendu'
import type { ChatComposerHandle } from './ChatComposer'

// Fonctions extraites de ChatView.tsx telles quelles : chacune reçoit en premier argument les valeurs
// du rendu qui l'appelle, que lui passe son relais (même nom) dans ChatView.
/** Ce que les brouillons du composer et les pièces jointes lisent de ChatView. */
export type BrouillonsCtx = {
  activeRef: React.RefObject<string | null>
  composerDraftKeyRef: React.RefObject<string>
  composerDraftsRef: React.RefObject<Map<string, ComposerDraft>>
  composerRef: React.RefObject<ChatComposerHandle | null>
  composerSelectionGenerationRef: React.RefObject<number>
  composersMosaiqueRef: React.RefObject<Map<string, ChatComposerHandle>>
  convViewMode: 'list' | 'mosaic'
  getComposerDraft: (key: string) => ComposerDraft
  setAttachmentError: React.Dispatch<React.SetStateAction<string | null>>
  signalerLecture: (fil: string, enCours: boolean) => void
  setAttachments: React.Dispatch<React.SetStateAction<ChatAttachment[]>>
  setDraftAttachments: (
    key: string,
    update: (current: ChatAttachment[]) => ChatAttachment[]
  ) => void
  setDraftError: (key: string, error: string | null) => void
  setDraftsVersion: React.Dispatch<React.SetStateAction<number>>
}

type ConseilsEnAttente = {
  actifs: ReadonlySet<string>
  verifier: (fil: string, tentative: string, filVide?: boolean) => Promise<void>
  signalerConseil: (fil: string, actif: boolean) => void
  apresConseil: ReadonlyMap<string, QueuedDirective[]>
  lectures: ReadonlySet<string>
  signalerLecture: BrouillonsCtx['signalerLecture']
  refus: ConseilEnAttente[]
  conserver: (conseil: ConseilEnAttente) => void
  recuperer: (conseil: ConseilEnAttente) => void
  oublier: (fils: readonly string[]) => void
}

export const ConseilsEnAttenteContext = createContext<ConseilsEnAttente | null>(null)

function useFilsEnCours(
  initiaux?: Iterable<string>
): [ReadonlySet<string>, (fil: string, actif: boolean) => void] {
  const [fils, changer] = useState(() => new Set(initiaux))
  const signaler = useRappelStable((fil: string, actif: boolean) => {
    changer((avant) => {
      if (avant.has(fil) === actif) return avant
      const apres = new Set(avant)
      if (actif) apres.add(fil)
      else apres.delete(fil)
      return apres
    })
  })
  return [fils, signaler]
}

async function verifierInscriptionCouncil(
  fil: string,
  turnId: string,
  filVide: boolean
): Promise<EtatTour | undefined> {
  // Aucun envoi au pilote n'est possible avant l'attribution d'un vrai fil.
  if (fil === NEW_DRAFT_KEY) return { active: false, enregistre: false }
  try {
    // Sans historique ni suite, un fil redevenu libre n'a aucune inscription à rejouer.
    if (filVide && (await window.api.pilotChatActive(fil)).active === false)
      return { active: false }
    return await window.api.pilotChatActive(fil, turnId)
  } catch (erreur) {
    traceSilentFailure('conseil-inscription', erreur)
    // Une lecture impossible ne dit rien sur la fin du conseil.
    return undefined
  }
}

/** Une frappe, un envoi ou un changement de fil peut remplacer le brouillon. Les questions
 * refusées restent à part tant qu'on ne les a pas récupérées dans leur propre champ. */
export function useConseilsEnAttente(
  initiaux: ConseilEnAttente[],
  lire: BrouillonsCtx['getComposerDraft'],
  ecrire: (id: string, texte: string, conseil: ComposerDraft['conseil']) => void,
  apresConseil: ConseilsEnAttente['apresConseil'],
  {
    reprises,
    ouvertures
  }: {
    reprises: ReadonlyMap<string, string>
    ouvertures: ReadonlySet<string>
  },
  retablir: (fil: string, tentative: string, etat: EtatTour | undefined) => boolean,
  vueMonteeRef: React.RefObject<boolean>
): ConseilsEnAttente {
  const [refus, modifier] = useState(() => initiaux.filter((c) => !c.enVerification))
  const [lectures, signalerLecture] = useFilsEnCours()
  const [actifs, signalerConseil] = useFilsEnCours(reprises.keys())
  const conserver = useRappelStable((conseil: ConseilEnAttente) => {
    if (lire(conseil.fil).conseil?.refus?.turnId === conseil.turnId) return
    memoriserRefus(conseil)
    modifier((liste) =>
      liste.some((c) => c.fil === conseil.fil && c.turnId === conseil.turnId)
        ? liste
        : [...liste, conseil]
    )
  })
  const oublier = useRappelStable((fils: readonly string[]) => {
    oublierBrouillons(fils)
    const supprimes = new Set(fils)
    modifier((liste) => liste.filter((c) => !supprimes.has(c.fil)))
  })
  const rendre = useRappelStable((c: ConseilEnAttente, motif?: string) => {
    const { fil, turnId, membres, saisie } = c
    const actuel = lire(fil)
    if (actuel.input || actuel.attachments.length || actuel.lectures)
      conserver({ fil, turnId, membres, saisie, motif })
    else ecrire(fil, saisie, { refus: { turnId, membres, motif } })
  })
  const verifier = useRappelStable(
    async (fil: string, turnId: string, filVide?: boolean, signal?: AbortSignal) => {
      const etat = await verifierInscriptionCouncil(fil, turnId, filVide ?? false)
      if (signal?.aborted || !vueMonteeRef.current) return
      // Conserver la protection provisoire si l'identifiant confirmé n'a pas pu être écrit.
      if (fil !== NEW_DRAFT_KEY && !retablir(fil, turnId, etat)) return
      if (etat?.enregistre === undefined) return
      const restante = lireBrouillonsComplets()
        .get(fil)
        ?.attente?.find((a) => a.enVerification && a.turnId === turnId)
      if (!restante) return
      if (etat.enregistre) retirerEnvoiCouncil(fil, turnId)
      else rendre(restante, etat.motif || texteFil('council.nonEnregistre'))
    }
  )
  useEffect(() => {
    const controle = new AbortController()
    for (const c of initiaux) {
      if (c.enVerification && reprises.get(c.fil) !== c.turnId)
        void verifier(c.fil, c.turnId, false, controle.signal)
    }
    for (const [fil, tentative] of reprises) {
      if (!ouvertures.has(fil)) void verifier(fil, tentative, false, controle.signal)
    }
    return () => controle.abort()
  }, [initiaux, reprises, ouvertures, verifier])
  const recuperer = useRappelStable((conseil: ConseilEnAttente) => {
    const { fil, saisie, turnId, membres, motif } = conseil
    const actuel = lire(fil)
    if (actuel.input || actuel.lectures || actuel.attachments.length || !refus.includes(conseil))
      return
    ecrire(fil, saisie, { refus: { turnId, membres, motif } })
    modifier((liste) => liste.filter((c) => c !== conseil))
  })
  return useMemo(
    () => ({
      verifier,
      refus,
      recuperer,
      conserver,
      oublier,
      lectures,
      signalerLecture,
      apresConseil,
      actifs,
      signalerConseil
    }),
    [
      verifier,
      refus,
      recuperer,
      conserver,
      oublier,
      lectures,
      signalerLecture,
      apresConseil,
      actifs,
      signalerConseil
    ]
  )
}

export function setDraftInput(
  ctx: BrouillonsCtx,
  key: string,
  value: string,
  conseil?: ComposerDraft['conseil']
): void {
  const { composerDraftKeyRef, composerDraftsRef, composerRef, getComposerDraft } = ctx
  const draft = { ...getComposerDraft(key), input: value }
  if (conseil) draft.conseil = conseil
  else if (draft.conseil && questionCouncil(value) === undefined) delete draft.conseil
  memoriserBrouillon(key, draft)
  composerDraftsRef.current.set(key, draft)
  if (composerDraftKeyRef.current === key) composerRef.current?.setInput(value, draft.conseil)
  if (conseil) ctx.composersMosaiqueRef.current.get(key)?.setInput(value, conseil)
}

export function setDraftAttachments(
  ctx: BrouillonsCtx,
  key: string,
  update: (current: ChatAttachment[]) => ChatAttachment[]
): void {
  const {
    composerDraftKeyRef,
    composerDraftsRef,
    getComposerDraft,
    setAttachments,
    setDraftsVersion
  } = ctx
  const draft = getComposerDraft(key)
  const next = update(draft.attachments)
  composerDraftsRef.current.set(key, { ...draft, attachments: next })
  if (composerDraftKeyRef.current === key) setAttachments(next)
  // Les brouillons vivent dans une REF (une frappe ne doit pas re-rendre la vue). La mosaique
  // affiche pourtant les pieces jointes de N brouillons a la fois : ce compteur est le SEUL
  // signal de rendu, et il ne bouge que sur une piece jointe, jamais sur une frappe.
  setDraftsVersion((n) => n + 1)
}

/**
 * Croix d'une pièce jointe du composer plein. La clé du brouillon se lit AU CLIC, comme avant la
 * mise en commun : le brouillon courant peut avoir changé depuis le rendu.
 */
export function retirerPieceJointeDuBrouillonCourant(ctx: BrouillonsCtx, fileIndex: number): void {
  const { composerDraftKeyRef, setDraftAttachments } = ctx
  setDraftAttachments(composerDraftKeyRef.current, (current) =>
    current.filter((_, index) => index !== fileIndex)
  )
}

export function setDraftError(ctx: BrouillonsCtx, key: string, error: string | null): void {
  const {
    composerDraftKeyRef,
    composerDraftsRef,
    getComposerDraft,
    setAttachmentError,
    setDraftsVersion
  } = ctx
  composerDraftsRef.current.set(key, { ...getComposerDraft(key), error })
  if (composerDraftKeyRef.current === key) setAttachmentError(error)
  setDraftsVersion((n) => n + 1)
}

export function switchComposerDraft(ctx: BrouillonsCtx, key: string): void {
  const {
    composerDraftKeyRef,
    composerDraftsRef,
    composerRef,
    composerSelectionGenerationRef,
    getComposerDraft,
    setAttachmentError,
    setAttachments
  } = ctx
  composerSelectionGenerationRef.current += 1
  composerDraftKeyRef.current = key
  const draft = getComposerDraft(key)
  composerDraftsRef.current.set(key, draft)
  composerRef.current?.setInput(draft.input, draft.conseil)
  setAttachments(draft.attachments)
  setAttachmentError(draft.error)
  // La saisie prend le clavier à l'ouverture, sauf si l'utilisateur l'a déjà donné à un autre
  // contrôle entre-temps. Reprendre le focus fermerait le menu qu'il vient d'ouvrir.
  const focusInitial = document.activeElement
  requestAnimationFrame(() => {
    if (composerDraftKeyRef.current !== key) return
    const focus = document.activeElement
    if (focus === focusInitial || focus === document.body) composerRef.current?.focus()
  })
}

export async function addFiles(
  ctx: BrouillonsCtx,
  files: FileList | File[],
  cible?: string,
  cleDeDoublon: (fichier: { name: string; size: number }) => string = cleNomTaille
): Promise<void> {
  const { composerDraftKeyRef, getComposerDraft, setDraftAttachments, setDraftError } = ctx
  /*
   * PLUS DE REFUS SILENCIEUX PENDANT UN TOUR (2026-09-01).
   *
   * Ces deux lignes rendaient tout ajout de fichier inopérant tant qu'un tour tournait —
   * collage, dépôt, bouton fichier — sans un mot à l'écran : « ça la met juste dans la barre
   * comme si je la collais pas pendant un tour ». La pièce jointe s'attache donc maintenant
   * comme hors tour ; elle n'est PAS envoyée à l'agent en vol (le canal d'orientation ne porte
   * que du texte, `injectDirective`), elle attend le prochain message. Les plafonds ci-dessous
   * (nombre, 10 Mo par fichier, 20 Mo au total) restent les seuls refus, et ils PARLENT.
   */
  const originDraftKey = cible ?? composerDraftKeyRef.current
  const originDraft = getComposerDraft(originDraftKey)
  setDraftError(originDraftKey, null)
  const seen = new Set(originDraft.attachments.map(cleDeDoublon))
  const candidates = Array.from(files).filter((file) => {
    const key = cleDeDoublon(file)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  if (originDraft.attachments.length + candidates.length > MAX_ATTACHMENTS) {
    setDraftError(originDraftKey, texteFil('pj.maximum', { max: MAX_ATTACHMENTS }))
    return
  }
  const oversized = candidates.find((file) => file.size > MAX_ATTACHMENT_BYTES)
  if (oversized) {
    setDraftError(originDraftKey, texteFil('pj.tropGros', { nom: oversized.name }))
    return
  }
  /*
   * IMAGE VIDE (2026-10-17). Le presse-papiers peut annoncer une image sans en livrer les
   * octets : Chromium rend alors une `image.png` de 0 octet (`size: 0`, pas
   * de miniature, fichier vide dans chat-artifacts). Attachée, elle partait à l'agent comme une
   * vraie capture — l'utilisateur croyait l'avoir montrée, l'agent ne recevait rien. Ici, au seul
   * moment où l'utilisateur peut encore la recopier, on le lui dit.
   */
  const imageVide = candidates.find((file) => file.size === 0 && file.type.startsWith('image/'))
  if (imageVide) {
    setDraftError(originDraftKey, texteFil('pj.imageVide', { nom: imageVide.name }))
    return
  }
  const totalBytes =
    originDraft.attachments.reduce((sum, file) => sum + file.size, 0) +
    candidates.reduce((sum, file) => sum + file.size, 0)
  if (totalBytes > MAX_ATTACHMENTS_BYTES) {
    setDraftError(originDraftKey, texteFil('pj.totalTropGros'))
    return
  }
  if (!candidates.length) return
  // Le contrôle d'envoi lit cette carte dès le collage, avant même le rendu du bouton.
  function compter(delta: 1 | -1): void {
    const actuel = getComposerDraft(originDraftKey)
    const lectures = (actuel.lectures ?? 0) + delta
    if (lectures < 0) return // Fil supprimé durant la lecture.
    ctx.composerDraftsRef.current.set(originDraftKey, { ...actuel, lectures })
    ctx.signalerLecture(originDraftKey, lectures > 0)
  }
  compter(1)
  const lectures: Promise<ChatAttachment>[] = []
  try {
    for (const fichier of candidates) lectures.push(encodeAttachment(fichier))
    const encoded = await Promise.all(lectures)
    // Dédoublonner AUSSI sur le brouillon ACTUEL : deux ajouts lancés avant la fin du
    // premier encodage se comparaient tous deux au brouillon d'AVANT (`originDraft`), et le même
    // instant vidéo pointé deux fois joignait deux PNG.
    // fix-ok: cause mesurée — le filtre ne comparait qu'à `originDraft`, lu avant l'await de l'encodage : sans ce second filtre, deux clics sans attente joignent 2 PNG et ChatView.pointer-video.test.tsx échoue (code 1) ; avec lui, 1 PNG (code 0).
    setDraftAttachments(originDraftKey, (current) => {
      const presents = new Set(current.map(cleDeDoublon))
      return [...current, ...encoded.filter((piece) => !presents.has(cleDeDoublon(piece)))]
    })
  } catch (error) {
    setDraftError(
      originDraftKey,
      texteFil('pj.lectureImpossible', {
        raison: error instanceof Error ? error.message : String(error)
      })
    )
    // Promise.all rejette dès la première erreur. Les autres fichiers du même collage
    // peuvent encore être en cours de lecture.
    void Promise.allSettled(lectures).then(() => compter(-1))
    return
  }
  compter(-1)
}

/** Le texte en cours de frappe, lu dans la carte des brouillons (le composer y écrit à chaque touche). */
export function texteDuComposer(ctx: BrouillonsCtx): string {
  const { composerDraftKeyRef, getComposerDraft } = ctx
  return getComposerDraft(composerDraftKeyRef.current).input
}

/** La saisie qui reçoit un élément venu d'ailleurs : en mosaïque, une fenêtre à l'écran. */
export function brouillonVisible(ctx: BrouillonsCtx): string {
  const { activeRef, composerDraftKeyRef, composersMosaiqueRef, convViewMode } = ctx
  if (convViewMode !== 'mosaic') return composerDraftKeyRef.current
  const fenetres = [...composersMosaiqueRef.current.keys()]
  const actif = activeRef.current
  return actif && fenetres.includes(actif) ? actif : (fenetres[0] ?? composerDraftKeyRef.current)
}
