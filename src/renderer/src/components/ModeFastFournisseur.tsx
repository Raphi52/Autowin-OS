import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useChoixVitesse, type ProviderStatus } from './vitesse-fournisseur'
import { useTextesSettings } from '../textes-ecrans/settings'
import { useTextesChatFil } from '../textes-ecrans/chat-fil'
import { libelleFournisseur } from './provider-labels'
import { shortModelLabel } from './model-display-label'
import { useCollegueChoisi } from './chat-collegue-choisi'
import type { RuntimeModel } from './chat-view-model'
import type { ModeleDuFil } from './chat-view-outils'
import type { OrchestratorAccounts } from './OrchestratorModelSelector'
import { STATUTS_BLOQUANTS } from './statuts-fournisseur'
import { useClampDansFenetre } from './useClampDansFenetre'
import { ancreSousLaBarre } from './barre-sur-une-ligne'

function autorise(modele: RuntimeModel, statut: ProviderStatus): boolean {
  // Le catalogue vérifie ensemble le compte actif, le modèle et la voie d'appel.
  // fastCompatible (y compris depuis le cache) ne prouve aucun droit.
  return (
    modele.provider === statut.provider &&
    modele.supportsFast === true &&
    !statut.vitesseEnAttente &&
    // Routage permet de préparer une préférence en veille sans réveiller le fournisseur.
    (statut.status === 'standby' || !STATUTS_BLOQUANTS.has(statut.status))
  )
}

export function ModeFastFournisseur({
  status,
  models,
  apresChoix
}: {
  status: ProviderStatus
  models: RuntimeModel[]
  apresChoix?: () => void
}): React.JSX.Element | null {
  const { t } = useTextesSettings()
  const description = useId()
  const { provider, fastMode = false } = status
  const fournisseur = libelleFournisseur(provider)
  // Les alias masqués dans la bibliothèque ne doivent pas doubler les noms dans Routage.
  const compatibles = new Set(
    models
      .filter((m) => autorise(m, status))
      .map((m) => shortModelLabel(m.label || m.model, provider))
  )
  const { pending, erreur, choisir } = useChoixVitesse(
    provider,
    fastMode,
    compatibles.size > 0,
    apresChoix
  )
  if (!compatibles.size && !fastMode) return null

  // La préférence de service (service_tier) ne garantit pas la vitesse de la réponse.
  // https://learn.chatgpt.com/docs/config-file/config-reference
  // https://developers.openai.com/api/docs/guides/fast-mode
  const cout =
    provider === 'codex' || provider === 'claude' ? t(`routeur.vitesse.${provider}`) : null
  return (
    <div
      className="router-speed"
      role="group"
      aria-label={t('routeur.vitesse.groupe', { fournisseur })}
      aria-busy={pending}
    >
      <div className="router-speed-choice">
        <strong>
          {apresChoix ? t('routeur.vitesse.groupe', { fournisseur }) : t('routeur.vitesse.titre')}
        </strong>
        <span className="router-speed-options">
          {[false, true].map((fast) => (
            <button
              key={String(fast)}
              type="button"
              aria-pressed={fast === (fastMode && compatibles.size > 0)}
              aria-describedby={description}
              aria-disabled={pending || undefined}
              disabled={fast && !compatibles.size}
              onClick={() => void choisir(fast)}
            >
              {fast ? 'Fast' : 'Standard'}
            </button>
          ))}
        </span>
        {pending && <span role="status">{t('routeur.enregistrement')}</span>}
      </div>
      <div id={description} className="router-speed-info">
        {compatibles.size ? (
          <>
            {cout && <strong>{cout}</strong>}
            <span>{t('routeur.vitesse.portee', { fournisseur })}</span>
            {!apresChoix && (
              <span>
                <b>{t('routeur.vitesse.modeles')}</b> · {[...compatibles].join(' · ')}
              </span>
            )}
          </>
        ) : (
          <strong>{t('routeur.vitesse.indisponible')}</strong>
        )}
      </div>
      {erreur !== null && (
        <p className="router-account-error" role="alert">
          {t('routeur.vitesse.nonConfirmee')} {erreur}
        </p>
      )}
    </div>
  )
}

export function ModeFastDuFil({
  binding,
  models,
  statuses,
  comptes,
  compteEpingle,
  changement
}: {
  binding: ModeleDuFil
  models: RuntimeModel[]
  statuses?: ProviderStatus[]
  comptes?: OrchestratorAccounts
  compteEpingle?: string
  changement: boolean
}): React.JSX.Element | null {
  const { selection } = useCollegueChoisi()
  const { t } = useTextesChatFil()
  const { provider, model } = binding
  const statut = statuses?.find((s) => s.provider === provider)
  const cible =
    model && models.find((m) => m.provider === provider && (m.id === model || m.model === model))
  // Le catalogue porte le droit du compte de l'application. Un fil peut en retenir un autre,
  // même avant que la liste des comptes ait répondu.
  const compte = comptes?.selectedId ?? compteEpingle
  const autreCompte =
    provider === 'claude' && (comptes?.busy || (compte && compte !== comptes?.activeId))
  if (selection) return null
  if (
    !statut ||
    statut.status === 'standby' ||
    !cible ||
    !autorise(cible, statut) ||
    autreCompte ||
    changement
  ) {
    return (
      <button
        type="button"
        className="barre-fil-valeur chat-vitesse"
        disabled
        title={t('entete.vitesseIndisponible')}
      >
        Standard
      </button>
    )
  }
  return <VitesseDuFil status={statut} modele={cible} />
}

function VitesseDuFil({
  status,
  modele
}: {
  status: ProviderStatus
  modele: RuntimeModel
}): React.JSX.Element {
  const { t } = useTextesSettings()
  const titre = t('routeur.vitesse.groupe', { fournisseur: libelleFournisseur(status.provider) })
  const vitesse = status.fastMode === true ? 'Fast' : 'Standard'
  const id = useId()
  const bouton = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const [ancre, setAncre] = useState<{ top: number; left: number } | null>(null)
  useClampDansFenetre(menu, !!ancre)
  useEffect(() => {
    if (!ancre) return
    menu.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus()
    const dehors = (e: Event): void => {
      if (
        e.target instanceof Node &&
        !menu.current?.contains(e.target) &&
        !bouton.current?.contains(e.target)
      ) {
        setAncre(null)
      }
    }
    document.addEventListener('pointerdown', dehors)
    document.addEventListener('focusin', dehors)
    return () => {
      document.removeEventListener('pointerdown', dehors)
      document.removeEventListener('focusin', dehors)
    }
  }, [ancre])
  function fermer(): void {
    setAncre(null)
    bouton.current?.focus()
  }
  return (
    <>
      <button
        ref={bouton}
        type="button"
        className="barre-fil-valeur chat-vitesse"
        data-fast={status.fastMode === true}
        title={titre}
        aria-label={titre + ' · ' + vitesse}
        aria-expanded={!!ancre}
        aria-haspopup="dialog"
        aria-controls={ancre ? id : undefined}
        onClick={(event) => {
          setAncre(ancre ? null : ancreSousLaBarre(event.currentTarget))
        }}
      >
        {vitesse}
      </button>
      {ancre &&
        createPortal(
          <div
            ref={menu}
            className="chat-vitesse-menu"
            id={id}
            role="dialog"
            aria-label={titre}
            style={ancre}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation()
                fermer()
              }
            }}
          >
            <ModeFastFournisseur status={status} models={[modele]} apresChoix={fermer} />
          </div>,
          document.body
        )}
    </>
  )
}
