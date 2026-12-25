import { useEffect, useRef, useState } from 'react'
import { useTextesChatFil } from '../textes-ecrans/chat-fil'
import {
  refusFauteDHistorique,
  type EtatHistoriqueLocal,
  type ExclusionDeLHistorique,
  type HistoriqueLocalCree
} from '../../../shared/historique-local'

/**
 * « CRÉER L'HISTORIQUE LOCAL ET LANCER L'AGENT » — le geste du refus « Isolation bloquée ».
 *
 * Dans un dossier sans git, « Relancer » échouerait pareil : ce bouton prend sa place tant que
 * l'historique manque. UN clic crée l'historique puis relance la demande refusée, par le même canal
 * que « Relancer ». La création échoue → rien n'est lancé.
 */
type Issue = { ok?: boolean; error?: string } | void

interface ActionRefusee {
  ok?: boolean
  data?: unknown
}

/** Le groupe porte-t-il CE refus ? Seul cas où l'on demande l'état du dossier. */
export function porteUnRefusFauteDHistorique(actions: readonly ActionRefusee[]): boolean {
  return actions.some((action) => action.ok === false && refusFauteDHistorique(action.data))
}

export interface GesteHistoriqueLocal {
  bouton: React.JSX.Element
  /** L'historique manque encore, ou le geste est en cours : « Relancer » laisse sa place. */
  remplaceRelancer: boolean
  compteRendu: React.JSX.Element | null
}

const EXCLUS_AFFICHES = 12

export function useHistoriqueLocal({
  refuse,
  tache,
  conversationId,
  filOccupe,
  lancer
}: {
  refuse: boolean
  tache: string | undefined
  conversationId: string | null | undefined
  filOccupe: boolean
  lancer: ((tache: string) => void | Promise<Issue>) | undefined
}): GesteHistoriqueLocal {
  const { t } = useTextesChatFil()
  const [etat, setEtat] = useState<EtatHistoriqueLocal | null>(null)
  const [phase, setPhase] = useState<'repos' | 'creation' | 'lancement'>('repos')
  const [cree, setCree] = useState<HistoriqueLocalCree | null>(null)
  const [erreur, setErreur] = useState<string | null>(null)
  // Un second clic arrive avant que React ait désactivé le bouton : seul un verrou immédiat l'arrête.
  const verrou = useRef(false)

  useEffect(() => {
    if (!refuse || !tache || !lancer || !conversationId || !window.api?.historiqueLocalEtat) return
    let vivant = true
    window.api.historiqueLocalEtat(conversationId).then(
      (recu) => vivant && setEtat(recu),
      // Dossier disparu, fil inconnu : on ne propose rien, « Relancer » dira la cause.
      () => undefined
    )
    return () => {
      vivant = false
    }
    // `lancer` change à chaque rendu ; seule sa présence compte.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refuse, tache, conversationId, !lancer])

  const cliquer = async (): Promise<void> => {
    if (verrou.current || filOccupe || !tache || !lancer || !conversationId) return
    verrou.current = true
    setErreur(null)
    setPhase('creation')
    try {
      setCree(await window.api.historiqueLocalCreer(conversationId))
      setEtat((avant) => avant && { ...avant, manquant: false })
      setPhase('lancement')
      const issue = await lancer(tache)
      if (issue && issue.ok === false) setErreur(issue.error || t('reprise.refusee'))
    } catch (cause) {
      setErreur(cause instanceof Error ? cause.message : String(cause))
    } finally {
      verrou.current = false
      setPhase('repos')
    }
  }

  const raisonDe = (exclu: ExclusionDeLHistorique): string => t(`historique.raison.${exclu.raison}`)
  const dossier = etat?.dossier ?? ''
  const occupe = phase !== 'repos'
  return {
    remplaceRelancer: occupe || etat?.manquant === true,
    bouton: (
      <button
        type="button"
        className={`activity-resume${erreur ? ' failed' : ''}`}
        data-testid="historique-local-creer"
        disabled={occupe || filOccupe}
        aria-busy={occupe}
        title={
          filOccupe && !occupe ? t('historique.attendre') : t('historique.explication', { dossier })
        }
        onClickCapture={(event) => event.preventDefault()}
        onClick={(event) => {
          event.stopPropagation()
          void cliquer()
        }}
      >
        {phase === 'creation'
          ? t('historique.creation')
          : phase === 'lancement'
            ? t('historique.lancement')
            : t('historique.bouton')}
      </button>
    ),
    compteRendu:
      etat?.manquant || cree || erreur || occupe ? (
        <div className="activity-historique" data-testid="historique-local-compte-rendu">
          {etat?.manquant && (
            <p>{filOccupe ? t('historique.attendre') : t('historique.explication', { dossier })}</p>
          )}
          {cree && (
            <p>
              {cree.dejaLa
                ? t('historique.dejaLa', { dossier: cree.dossier })
                : t('historique.cree', { fichiers: cree.fichiers, dossier: cree.dossier })}
            </p>
          )}
          {cree && cree.exclus.length > 0 && (
            <>
              <p>{t('historique.exclus')}</p>
              <ul>
                {cree.exclus.slice(0, EXCLUS_AFFICHES).map((exclu) => (
                  <li key={exclu.chemin}>
                    <code>{exclu.chemin}</code> · {raisonDe(exclu)}
                  </li>
                ))}
              </ul>
              {cree.exclus.length > EXCLUS_AFFICHES && (
                <details>
                  <summary>
                    {t('historique.exclusDePlus', {
                      nombre: cree.exclus.length - EXCLUS_AFFICHES
                    })}
                  </summary>
                  <ul>
                    {cree.exclus.slice(EXCLUS_AFFICHES).map((exclu) => (
                      <li key={exclu.chemin}>
                        <code>{exclu.chemin}</code> · {raisonDe(exclu)}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </>
          )}
          {erreur && (
            <p role="alert" className="activity-historique-erreur">
              {erreur}
            </p>
          )}
        </div>
      ) : null
  }
}
