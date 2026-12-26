import { useCallback, useEffect, useRef, useState } from 'react'
import type { VersionDeFil } from '../../../shared/timeline-multi-fils'
import {
  fusionnerPage,
  type ConversationDeTimeline,
  type FilsLus
} from './toutes-conversations-modele'

/** Regroupe les écritures d'un tour actif, qui arrivent plusieurs fois par seconde. */
const DELAI_DU_DIRECT_MS = 700
/** La liste des fils pèse plus que les actions : titres et « en cours » suivent plus lentement. */
const DELAI_DES_FILS_MS = 4_000
const BATTEMENT_MS = 5_000

const message = (erreur: unknown): string =>
  erreur instanceof Error ? erreur.message : String(erreur)

/**
 * Lit les actions de tous les fils depuis `debut`, page après page, puis suit les ajouts. Vue masquée :
 * aucune lecture ; un changement survenu entre-temps se rattrape au retour.
 */
export function useToutesConversations({
  visible,
  debut,
  cleDeLecture
}: {
  visible: boolean
  debut: number
  cleDeLecture: number
}): {
  fils: FilsLus
  conversations: readonly ConversationDeTimeline[]
  maintenant: number
  /** Une passe entière a réussi : une liste vide veut alors dire « aucune action ». */
  complete: boolean
  erreur: string | undefined
  relire: () => void
} {
  const [fils, setFils] = useState<FilsLus>(new Map())
  const [conversations, setConversations] = useState<readonly ConversationDeTimeline[]>([])
  const [maintenant, setMaintenant] = useState(() => Date.now())
  const [complete, setComplete] = useState(false)
  const [erreur, setErreur] = useState<string>()
  const connus = useRef<Record<string, VersionDeFil>>({})
  const debutLu = useRef(Infinity)
  const passe = useRef(0)
  const enVol = useRef(false)
  const aRelire = useRef(false)
  const filsLusA = useRef(0)
  const debutVoulu = useRef(debut)
  useEffect(() => {
    debutVoulu.current = debut
  }, [debut])

  const lire = useCallback(async (): Promise<void> => {
    if (enVol.current) {
      aRelire.current = true
      return
    }
    enVol.current = true
    const numero = ++passe.current
    const perime = (): boolean => numero !== passe.current
    try {
      do {
        aRelire.current = false
        // Une période déjà couverte ne se relit pas ; une plus longue repart de zéro, l'écran restant plein.
        if (debutVoulu.current < debutLu.current) {
          connus.current = {}
          debutLu.current = debutVoulu.current
          setComplete(false)
        }
        const debutDePasse = debutLu.current
        const erreurs: string[] = []
        if (Date.now() - filsLusA.current >= DELAI_DES_FILS_MS) {
          filsLusA.current = Date.now()
          const liste = await window.api.conversations()
          if (perime()) return
          setConversations(liste)
        }
        let reste: string[] | undefined
        do {
          const page = await window.api.timelineDesFils({
            debut: debutDePasse,
            fin: Infinity,
            connus: connus.current,
            ...(reste ? { reste } : {})
          })
          if (perime()) return
          for (const fil of page.fils) connus.current[fil.id] = fil.version
          if (page.presents) {
            const presents = new Set(page.presents)
            for (const id of Object.keys(connus.current))
              if (!presents.has(id)) delete connus.current[id]
          }
          erreurs.push(...page.erreurs.map(({ id, message: raison }) => `${id} : ${raison}`))
          setFils((avant) => fusionnerPage(avant, page))
          reste = page.reste
        } while (reste.length && debutVoulu.current >= debutLu.current)
        if (debutVoulu.current < debutLu.current) aRelire.current = true
        else setComplete(true)
        setMaintenant(Date.now())
        setErreur(erreurs.length ? erreurs.join(' · ') : undefined)
      } while (aRelire.current)
    } catch (cause) {
      if (!perime()) {
        filsLusA.current = 0
        setErreur(message(cause))
      }
    } finally {
      if (!perime()) enVol.current = false
    }
  }, [])

  const relire = useCallback((): void => {
    filsLusA.current = 0
    void lire()
  }, [lire])

  // Ouverture, retour sur la vue, bouton « Actualiser ».
  useEffect(() => {
    if (!visible) return
    // Différé d'un battement : la passe pose des états, l'effet ne fait que la lancer.
    const depart = window.setTimeout(relire, 0)
    return () => {
      window.clearTimeout(depart)
      passe.current += 1
      enVol.current = false
    }
  }, [visible, cleDeLecture, relire])

  // Une période plus longue que ce qui est lu ; à l'ouverture, l'effet précédent s'en charge déjà.
  useEffect(() => {
    if (!visible || debutLu.current === Infinity || debut >= debutLu.current) return
    const depart = window.setTimeout(() => void lire(), 0)
    return () => window.clearTimeout(depart)
  }, [visible, debut, lire])

  useEffect(() => {
    if (!visible) return
    let attente: number | undefined
    const desabonner = window.api.onAppEvent?.((evenement) => {
      if (evenement.type !== 'causal-trace-updated' || attente !== undefined) return
      attente = window.setTimeout(() => {
        attente = undefined
        void lire()
      }, DELAI_DU_DIRECT_MS)
    })
    // Fait avancer l'axe et les barres ouvertes, et relit titres et « en cours » d'un fil devenu muet.
    const battement = window.setInterval(() => void lire(), BATTEMENT_MS)
    return () => {
      desabonner?.()
      window.clearTimeout(attente)
      window.clearInterval(battement)
    }
  }, [visible, lire])

  return { fils, conversations, maintenant, complete, erreur, relire }
}
