import { appendBrainTrace, type BrainTrace } from '../activity/brain-trace-spool'
import { runBrainRead } from '../commands/brain-graph-command'
import { extraireNotesProches, type Condenseur } from './brain-condenseur'
import { brainCorpusForWorkspace } from './brain-corpus-scope'
import {
  cheminSansPrefixePerso,
  envDuBrainPerso,
  estCheminPerso,
  origineBrainPerso
} from './brain-perso'
import { brainServiceToken } from './brain-retrieval'
import type { TitreBrain } from './brain-titres-du-tour'

/**
 * EXTRAITS DES NOTES PROCHES, TRIÉS EN PARALLÈLE DU TOUR (2026-12-12).
 *
 * Le tour part aussitôt avec les CHEMINS des notes proches (`brain-titres-du-tour.ts`). En même
 * temps, ce module lit ces notes, les fait trier sur le message par le modèle des petites tâches
 * (`extraireNotesProches`), et DÉPOSE les extraits utiles : le contrôle lancé avant chaque outil de
 * l'agent les lui remet au premier outil, sous l'étiquette d'une donnée
 * (`shared/orientations-en-cours.ts`, lignes `donnee`). Pourquoi en parallèle : l'appel au petit
 * modèle coûte 11 à 12 s (mesuré le 12/12), le tour ne l'attend pas.
 *
 * Limites voulues : un tour qui n'appelle aucun outil, ou un modèle IA sans ce contrôle avant
 * outil, ne reçoit rien (il garde les chemins) ; un tri plus long que l'appel en cours est perdu.
 * Ne jette jamais : toute panne laisse le tour tel qu'il était.
 */

export const POINT_EXTRAITS_NOTES_PROCHES = 'chat-notes-proches-extraits'

export interface DepsExtraitsNotesProches {
  /** Contenu d'une note (préfixe `perso:` compris), `undefined` si illisible. */
  lire: (path: string, conversationId: string) => Promise<string | undefined>
  /** Relu à chaque tour : le petit modèle se câble après la création de ce module. */
  trieur: () => Condenseur | undefined
  /** Dépose le bloc pour le prochain outil de l'appel en cours du fil. */
  deposer: (conversationId: string, texte: string) => void
  onBrainTrace?: (trace: BrainTrace) => void
}

export function creerExtraitsNotesProches(
  deps: DepsExtraitsNotesProches
): (
  titres: readonly TitreBrain[],
  message: string,
  meta: { conversationId: string; turnId?: string }
) => Promise<void> {
  const emettreTrace = deps.onBrainTrace ?? appendBrainTrace
  return async (titres, message, meta) => {
    const trier = deps.trieur()
    if (!trier || titres.length === 0) return
    const debut = performance.now()
    let bloc = ''
    let panne: string | undefined
    try {
      const lues = await Promise.all(
        titres.map(async (t) => ({
          path: t.path,
          texte: await deps.lire(t.path, meta.conversationId).catch(() => undefined)
        }))
      )
      const notes = lues.filter((n): n is { path: string; texte: string } => Boolean(n.texte))
      bloc = await extraireNotesProches(message, notes, trier, meta.conversationId)
      if (bloc) deps.deposer(meta.conversationId, bloc)
    } catch (error) {
      bloc = ''
      panne = error instanceof Error ? error.message : String(error)
      console.warn('[notes-proches] tri indisponible, chemins seuls —', panne)
    }
    emettreTrace({
      timestamp: new Date().toISOString(),
      conversationId: meta.conversationId,
      ...(meta.turnId ? { turnId: meta.turnId } : {}),
      kind: 'pousse',
      point: POINT_EXTRAITS_NOTES_PROCHES,
      query: message.slice(0, 300),
      found: bloc.length > 0,
      status: panne ? 'unavailable' : bloc ? 'found' : 'empty',
      durationMs: Math.round(performance.now() - debut),
      injectedChars: bloc.length,
      ...(bloc ? { notes: titres.map((t) => t.path).filter((p) => bloc.includes(`- ${p}\n`)) } : {})
    })
  }
}

/**
 * Lit une note servie, avec les mêmes accès que `brain_read` (`commands/outils-metier.ts`) : le
 * Brain perso pour un chemin `perso:`, sinon celui de l'équipe borné au corpus du dossier du fil.
 */
export async function lireNoteProche(
  path: string,
  workspace: string | undefined
): Promise<string | undefined> {
  if (estCheminPerso(path)) {
    const env = envDuBrainPerso()
    if (!env) return undefined
    const lu = await runBrainRead(
      { path: cheminSansPrefixePerso(path) },
      { token: brainServiceToken(env), origin: origineBrainPerso() }
    )
    return lu.status === 'found' ? lu.knowledge : undefined
  }
  const corpus = brainCorpusForWorkspace(workspace)
  if (corpus?.length === 0) return undefined
  const lu = await runBrainRead({ path }, { token: brainServiceToken(), corpus: corpus ?? null })
  return lu.status === 'found' ? lu.knowledge : undefined
}
