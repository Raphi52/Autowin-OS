import { useEffect, useState } from 'react'
import type { AgyAccountsPayload } from '../../../preload/index.d'
import { useTextesChatPanneaux } from '../textes-ecrans/chat-panneaux'
import { Spinner } from './Spinner'
// Mêmes puces que les comptes Claude (.router-account-chip, .router-account-add…) : une seule matière.
import './RouterView.css'

/**
 * Le message rédigé par le processus principal, sans l'enveloppe qu'Electron ajoute à un rejet
 * d'`ipcRenderer.invoke` (« Error invoking remote method '<canal>': Error: … ») : un refus de
 * bascule pendant un tour Gemini doit se lire tel qu'il a été écrit pour l'utilisateur.
 */
function messageDuRefus(erreur: unknown): string {
  const brut = erreur instanceof Error ? erreur.message : String(erreur)
  return brut.replace(/^Error invoking remote method '[^']*': (?:[A-Za-z]*Error: )?/, '')
}

/**
 * LES COMPTES GEMINI (agy), sous l'onglet Gemini du sélecteur de modèle et de la barre de quota.
 *
 * Un bloc à part des comptes Claude parce que la portée diffère : le compte Claude se retient par
 * conversation, alors qu'un seul compte Gemini est actif pour toute l'application (la session d'agy
 * est une entrée unique du coffre Windows, `src/main/providers/agy-comptes.ts`). Le bloc lit et bascule
 * donc lui-même par le preload, et se relit sur l'événement `refresh` de portée `agyAccounts`.
 *
 * `idTest` préfixe les `data-testid` : le sélecteur et la barre de quota portent chacun le leur.
 */
export function ComptesGemini({ idTest }: { idTest: string }): React.JSX.Element | null {
  const { t } = useTextesChatPanneaux()
  const [charge, setCharge] = useState<AgyAccountsPayload | null>(null)
  const [occupe, setOccupe] = useState(false)
  const [erreur, setErreur] = useState<string | null>(null)
  const disponible = typeof window.api?.agyAccounts === 'function'

  useEffect(() => {
    if (!disponible) return
    let vivant = true
    const relire = (): void => {
      window.api
        .agyAccounts()
        .then((lue) => {
          if (vivant) setCharge(lue)
        })
        .catch((echec: unknown) => {
          if (vivant) setErreur(messageDuRefus(echec))
        })
    }
    relire()
    const off = window.api.onAppEvent?.((evenement) => {
      if (evenement.type === 'refresh' && evenement.scope === 'agyAccounts') relire()
    })
    return () => {
      vivant = false
      off?.()
    }
  }, [disponible])

  // Un Autowin plus ancien n'expose pas ces canaux : rien à montrer, rien de cassé.
  if (!disponible) return null

  const agir = async (
    geste: () => Promise<AgyAccountsPayload>,
    basculement: boolean
  ): Promise<void> => {
    setOccupe(true)
    setErreur(null)
    try {
      setCharge(await geste())
      // Le quota affiché appartient au compte : la barre relit celui du compte devenu actif.
      if (basculement) window.dispatchEvent(new CustomEvent('autowin:quotas-stale'))
    } catch (echec) {
      setErreur(messageDuRefus(echec))
    } finally {
      setOccupe(false)
    }
  }

  return (
    <div className="router-accounts" data-testid={`${idTest}-accounts`}>
      <span className="router-accounts-title">{t('comptesGemini.titre')}</span>
      <div className="router-accounts-list">
        {/* La première lecture interroge agy (`agy models`, ~2 s mesurées) : sans ce signe, la
            liste vide laissait croire qu'aucun compte n'existait. */}
        {charge === null && !erreur && (
          <span className="router-hint" role="status" data-testid={`${idTest}-accounts-lecture`}>
            <Spinner /> {t('comptesGemini.lecture')}
          </span>
        )}
        {charge?.accounts.map((account) => (
          <button
            key={account.id}
            type="button"
            className={`router-account-chip${account.active ? ' is-active' : ''}`}
            data-testid={`${idTest}-account-${account.id}`}
            aria-pressed={account.active}
            // Le compte actif reste cliquable pendant un ajout : y revenir abandonne la connexion.
            disabled={occupe || (account.active && !charge.addPending)}
            title={account.email ?? account.displayName}
            onClick={() => void agir(() => window.api.agyAccountSwitch(account.id), true)}
          >
            {account.displayName}
            {account.tier && <em className="router-account-tier">{account.tier}</em>}
          </button>
        ))}
        <button
          type="button"
          className="router-account-add"
          data-testid={`${idTest}-account-add`}
          disabled={occupe}
          // Pendant une connexion, le même bouton rouvre sa fenêtre si elle a été fermée.
          title={charge?.addPending ? t('comptesGemini.rouvrir') : undefined}
          onClick={() => void agir(() => window.api.agyAccountAdd(), false)}
        >
          {charge?.addPending ? t('comptesGemini.connexionEnCours') : t('comptesGemini.ajouter')}
        </button>
      </div>
      {erreur && (
        <p className="router-account-error" role="alert" data-testid={`${idTest}-account-error`}>
          {erreur}
        </p>
      )}
      <p className="router-hint">{t('comptesGemini.aide')}</p>
    </div>
  )
}
