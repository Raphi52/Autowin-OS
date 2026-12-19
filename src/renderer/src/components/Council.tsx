import { useContext, useEffect, useId, useMemo, useState, type RefObject } from 'react'
import { MAX_QUESTION_COUNCIL, type MembreCouncil } from '../../../shared/council'
import { useTextesChatFil } from '../textes-ecrans/chat-fil'
import {
  buildOrchestratorModelGroups,
  type OrchestratorModelGroup,
  type RuntimeModel
} from './chat-view-model'
import { CatalogueModelesContext } from './chat-view-outils'
import './Council.css'

const PREFERENCES = ['claude', 'agy', 'codex']
const cle = ({ provider, model }: MembreCouncil): string => `${provider}/${model}`

type Verification = {
  catalogue: readonly RuntimeModel[]
  connexions: Set<string>
  compatibles?: Set<string>
}

async function verifier(
  catalogue: readonly RuntimeModel[],
  conversationId?: string
): Promise<Verification> {
  // Un ancien préchargement sait afficher le catalogue, mais ne peut pas garantir un avis sans outils.
  const [statuts, membres] = await Promise.all([
    window.api.providerStatus(),
    window.api.modelesCouncil?.(conversationId)
  ])
  return {
    catalogue,
    connexions: new Set(
      statuts
        .filter(({ status }) => status === 'authenticated' || status === 'installed-untested')
        .map(({ provider }) => provider)
    ),
    compatibles: membres && new Set(membres.map(cle))
  }
}

function groupesDisponibles(verification: Verification | undefined): OrchestratorModelGroup[] {
  if (!verification) return []
  const { catalogue, connexions, compatibles } = verification
  const modeles = catalogue.filter(
    (m) =>
      connexions.has(m.provider) &&
      (!compatibles || compatibles.has(cle(m))) &&
      m.model.trim() &&
      m.model !== 'default' &&
      // Les alias Claude suivent la dernière version, déjà proposée sous son nom précis.
      !(m.provider === 'claude' && !m.model.startsWith('claude-'))
  )
  return buildOrchestratorModelGroups(modeles).groups.filter((groupe) => groupe.key !== 'auto')
}

type Props = {
  conversationId?: string
  longueurQuestion: number
  avecPieceJointe: boolean
  occupe: boolean
  bouton: RefObject<HTMLButtonElement | null>
  envoyer: (membres: MembreCouncil[]) => void
}

export function Council({
  conversationId,
  longueurQuestion,
  avecPieceJointe,
  occupe,
  bouton,
  envoyer
}: Props): React.JSX.Element {
  const { t, langue } = useTextesChatFil()
  const explication = useId()
  const catalogue = useContext(CatalogueModelesContext)
  const [controle, setControle] = useState<Verification>()
  const [choix, setChoix] = useState<Record<number, string>>({})
  // Un changement de compte remplace le catalogue. Une vérification tardive ne doit pas
  // réautoriser les modèles du compte précédent, même si les noms se ressemblent.
  useEffect(() => {
    let actuel = true
    void verifier(catalogue, conversationId).then(
      (etat) => {
        if (actuel) setControle(etat)
      },
      () => {
        if (actuel) setControle({ catalogue, connexions: new Set() })
      }
    )
    return () => {
      actuel = false
    }
  }, [catalogue, conversationId])

  const verification = controle?.catalogue === catalogue ? controle : undefined
  const groupes = useMemo(() => groupesDisponibles(verification), [verification])
  const options = groupes.flatMap((groupe) => groupe.options)
  const selection = PREFERENCES.map((pref, index) =>
    options.find((m) =>
      choix[index] === undefined ? m.provider === pref : cle(m) === choix[index]
    )
  )
  const membres = selection.flatMap((option) =>
    option ? [{ provider: option.provider, model: option.model }] : []
  )

  function motif(): string {
    if (avecPieceJointe) return t('council.piecesJointes')
    if (longueurQuestion > MAX_QUESTION_COUNCIL)
      return t('council.tropLongue', { limite: MAX_QUESTION_COUNCIL.toLocaleString(langue) })
    if (occupe) return t('council.attente')
    if (!verification) return t('council.chargement')
    if (!verification.compatibles) return t('council.erreur')
    if (options.length < 3) return t('council.insuffisant')
    if (membres.length < 3) return t('council.manquant')
    if (new Set(membres.map(cle)).size !== 3) return t('council.doublon')
    return longueurQuestion ? '' : t('council.question')
  }
  const refus = motif()

  return (
    <div className="council" role="group" aria-label={t('council.groupe')}>
      <div className="council-membres">
        {selection.map((membre, i) => (
          <label key={i}>
            <span>{i === 0 ? t('council.synthese') : t('council.membre', { numero: i + 1 })}</span>
            <select
              aria-describedby={explication}
              disabled={!options.length}
              value={membre ? cle(membre) : ''}
              title={membre?.label}
              onChange={(event) => {
                const valeur = event.currentTarget.value
                setChoix((avant) => ({ ...avant, [i]: valeur }))
              }}
            >
              <option value="" disabled>
                {t('council.choix')}
              </option>
              {groupes.map((groupe) => (
                <optgroup key={groupe.key} label={groupe.label}>
                  {groupe.options.map((option) => (
                    <option key={cle(option)} value={cle(option)}>
                      {option.label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
        ))}
      </div>
      <div className="council-action">
        <span id={explication} role="status">
          {refus}
        </span>
        <button
          ref={bouton}
          className={`btn council-envoi${refus ? '' : ' btn-accent'}`}
          type="button"
          disabled={!!refus}
          aria-describedby={explication}
          onClick={() => envoyer(membres)}
        >
          {t('council.reunir')}
        </button>
      </div>
    </div>
  )
}
