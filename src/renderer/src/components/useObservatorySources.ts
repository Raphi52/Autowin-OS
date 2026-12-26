import { useEffect, useRef, useState } from 'react'
import type { SemanticTemporalProjectionV1 } from '../../../main/knowledge/semantic-temporal-projection'

/**
 * Chargement des sources INDEPENDANTES d'Observatory : sessions d'activite, activite de la
 * conversation, traces natives.
 *
 * Extrait d'`ObservatoryView.tsx` le 2026-08-07. Ces trois recuperations n'ont aucun lien entre
 * elles ni avec le rendu : elles vivaient dans le composant uniquement parce que leur etat y etait
 * declare. Les sortir rend visible ce que la vue va CHERCHER, et separement de ce qu'elle AFFICHE.
 *
 * Chaque effet porte son propre garde `disposed` : sans lui, une reponse arrivant apres un changement
 * de conversation ecraserait l'etat de la conversation SUIVANTE — la donnee affichee ne
 * correspondrait plus a la conversation selectionnee.
 */

export interface ConversationActivity {
  ts: string
  kind: string
  label: string
  text?: string
}

/** Ce qu'Observatory affiche d'un RUN.md : sa forme complète vit dans `chat-view-types`. */
export interface ObservatoryRunEntry {
  subject: string
  session: string
  path: string
  mtime: number
  /** Conversation d'origine quand elle est connue (rattachement fait côté main). */
  conversationId?: string
  /**
   * État de publication du travail (`held`/`blocked`), calculé côté main et attaché seulement
   * quand il est sans ambiguïté. Absent = on ne sait pas, et on n'affiche rien.
   */
  publication?: string
  /** Le même état en clair, fourni par le main (vocabulaire unique de `run-interruption`). */
  publicationLabel?: string
  summary: { status: string; dodTotal: number; dodChecked: number; defauts: number }
}

export interface ActivitySessionMeta {
  id: string
  project: string
  path: string
  sizeMb: number
  mtime: number
}

export function useObservatorySources<TNativeTrace>({
  active,
  conversationId,
  refreshKey,
  semanticRetryKey,
  onSourceError
}: {
  active: boolean
  conversationId: string
  refreshKey: number
  semanticRetryKey: number
  /** Signale l'echec d'une source SANS la confondre avec un resultat vide. */
  onSourceError: (source: string, message?: string) => void
}): {
  activitySessions: ActivitySessionMeta[]
  conversationActivity: ConversationActivity[]
  nativeTraces: TNativeTrace[]
  semanticTimeline: SemanticTemporalProjectionV1 | null
  /**
   * Chargement PAR SOURCE, et non un drapeau global : le rail affiche trois listes independantes.
   * Sans ce detail, une section encore en vol est indistinguable d'une section vraiment vide.
   */
  loadingActivitySessions: boolean
  loadingConversationActivity: boolean
  /** RUN.md de TOUT le dépôt — la vue transversale que la barre du Chat ne porte plus. */
  runs: ObservatoryRunEntry[]
  loadingRuns: boolean
} {
  const [runs, setRuns] = useState<ObservatoryRunEntry[]>([])
  // Le « en cours » se DEDUIT de la derniere cle reglee : une requete est en vol tant que la cle
  // courante n'a pas ete reglee (Plus de setState synchrone dans l'effet).
  const [runsSettledKey, setRunsSettledKey] = useState<number | null>(null)
  const [activitySessions, setActivitySessions] = useState<ActivitySessionMeta[]>([])
  const [conversationActivity, setConversationActivity] = useState<ConversationActivity[]>([])
  const [nativeTraces, setNativeTraces] = useState<TNativeTrace[]>([])
  const [semanticTimeline, setSemanticTimeline] = useState<SemanticTemporalProjectionV1 | null>(
    null
  )
  const [sessionsSettledKey, setSessionsSettledKey] = useState<number | null>(null)
  const [activitySettledKey, setActivitySettledKey] = useState<string | null>(null)
  /** Conversation dont l'activité est affichée : la relire ne vide pas la liste, en changer si. */
  const activiteAffichee = useRef('')
  const loadingActivitySessions = active && sessionsSettledKey !== refreshKey
  const loadingRuns = active && runsSettledKey !== refreshKey
  const loadingConversationActivity =
    active && !!conversationId && activitySettledKey !== `${conversationId}|${refreshKey}`

  useEffect(() => {
    if (!active) return
    let disposed = false
    void (window.api.activitySessions?.() ?? Promise.resolve([]))
      .then((sessions) => {
        if (!disposed) {
          setActivitySessions((sessions ?? []) as ActivitySessionMeta[])
          onSourceError('activitySessions')
        }
      })
      .catch((error: unknown) => {
        if (!disposed) {
          setActivitySessions([])
          onSourceError('activitySessions', error instanceof Error ? error.message : String(error))
        }
      })
      .finally(() => {
        if (!disposed) setSessionsSettledKey(refreshKey)
      })
    return () => {
      disposed = true
    }
  }, [active, refreshKey, onSourceError])

  // RUNS GLOBAUX. Le panneau Workflows du Chat est volontairement borne a la conversation courante :
  // ses compteurs y melangeaient 271 RUN.md de tout le depot avec les deux d'une conversation, sans
  // dire lequel on lisait. Le global n'a pas disparu pour autant, il a sa place ICI — Observatory est
  // la vue transversale, la barre du Chat est la vue de contexte.
  useEffect(() => {
    if (!active) return
    let disposed = false
    void (window.api.listRuns?.() ?? Promise.resolve([]))
      .then((entries) => {
        if (!disposed) {
          setRuns((entries ?? []) as ObservatoryRunEntry[])
          onSourceError('listRuns')
        }
      })
      .catch((error: unknown) => {
        if (!disposed) {
          setRuns([])
          onSourceError('listRuns', error instanceof Error ? error.message : String(error))
        }
      })
      .finally(() => {
        if (!disposed) setRunsSettledKey(refreshKey)
      })
    return () => {
      disposed = true
    }
  }, [active, refreshKey, onSourceError])

  useEffect(() => {
    if (!active) return
    let disposed = false
    if (activiteAffichee.current !== conversationId) {
      activiteAffichee.current = conversationId
      queueMicrotask(() => {
        if (!disposed) setConversationActivity([])
      })
    }
    if (!conversationId) {
      queueMicrotask(() => {
        if (disposed) return
        setConversationActivity([])
        onSourceError('conversationActivity')
      })
      return () => {
        disposed = true
      }
    }
    void (window.api.conversationActivity?.(conversationId) ?? Promise.resolve([]))
      .then((entries) => {
        if (!disposed) {
          setConversationActivity(entries as ConversationActivity[])
          onSourceError('conversationActivity')
        }
      })
      .catch((error: unknown) => {
        if (!disposed) {
          setConversationActivity([])
          onSourceError(
            'conversationActivity',
            error instanceof Error ? error.message : String(error)
          )
        }
      })
      .finally(() => {
        if (!disposed) setActivitySettledKey(`${conversationId}|${refreshKey}`)
      })
    return () => {
      disposed = true
    }
  }, [active, conversationId, refreshKey, onSourceError])

  useEffect(() => {
    if (!active) return
    let disposed = false
    queueMicrotask(() => {
      if (!disposed) setSemanticTimeline(null)
    })
    if (!conversationId) {
      queueMicrotask(() => {
        if (!disposed) onSourceError('semanticTimeline')
      })
      return () => {
        disposed = true
      }
    }
    void (window.api.semanticTimeline?.(conversationId) ?? Promise.resolve(null))
      .then((projection) => {
        if (!disposed) {
          setSemanticTimeline(projection)
          onSourceError('semanticTimeline')
        }
      })
      .catch((error: unknown) => {
        if (!disposed) {
          setSemanticTimeline(null)
          onSourceError('semanticTimeline', error instanceof Error ? error.message : String(error))
        }
      })
    return () => {
      disposed = true
    }
  }, [active, conversationId, semanticRetryKey, onSourceError])

  useEffect(() => {
    if (!active) return
    let disposed = false
    void window.api
      .authorizeDiagnostics()
      .then((capability) =>
        capability ? window.api.promptTracesGlobal(capability) : Promise.resolve([])
      )
      .then((traces) => {
        if (!disposed) {
          setNativeTraces(traces as TNativeTrace[])
          onSourceError('nativeDetails')
        }
      })
      .catch((error: unknown) => {
        if (!disposed) {
          setNativeTraces([])
          onSourceError('nativeDetails', error instanceof Error ? error.message : String(error))
        }
      })
    return () => {
      disposed = true
    }
  }, [active, refreshKey, onSourceError])

  return {
    activitySessions,
    conversationActivity,
    nativeTraces,
    semanticTimeline,
    loadingActivitySessions,
    loadingConversationActivity,
    runs,
    loadingRuns
  }
}
