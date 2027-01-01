import { useContext, useEffect, useId, useMemo, useState, type RefObject } from 'react'
import { Glyphe } from '../apparence/icones'
import {
  MAX_QUESTION_COUNCIL,
  MIN_MEMBRES_COUNCIL,
  type MembreCouncil
} from '../../../shared/council'
import { useTextesChatFil } from '../textes-ecrans/chat-fil'
import {
  buildOrchestratorModelGroups,
  type OrchestratorModelGroup,
  type RuntimeModel
} from './chat-view-model'
import { CatalogueModelesContext, NEW_DRAFT_KEY } from './chat-view-outils'
import { ConseilsEnAttenteContext } from './chat-view-brouillons'
import type { ChoixCouncil, ComposerDraft } from './chat-view-types'
import { effortLabel, sortEfforts } from './model-effort-labels'
import './Council.css'

const PREFERENCES = ['claude', 'agy', 'codex']
const cle = ({ provider, model }: MembreCouncil): string => `${provider}/${model}`
const choisirEffort = (id: string, reasoningEffort?: string): ChoixCouncil =>
  reasoningEffort ? { id, reasoningEffort } : id

export function ConseilsEnAttente({
  fil,
  champOccupe: texteOuPiece
}: {
  fil: string
  champOccupe: boolean
}): React.JSX.Element | null {
  const attente = useContext(ConseilsEnAttenteContext)
  const catalogue = useContext(CatalogueModelesContext)
  const { t } = useTextesChatFil()
  const aide = useId()
  const refus = attente?.refus.filter((c) => c.fil === fil)
  const messages = attente?.apresConseil.get(fil)
  if (!attente || !refus || (!refus.length && !messages?.length)) return null
  const champOccupe = texteOuPiece || attente.lectures.has(fil)
  return (
    <div className="council-attente">
      {messages?.map((message) => (
        <div key={message.id} role="status">
          <strong>{t('council.differe')}</strong>
          <div style={{ whiteSpace: 'pre-wrap' }}>{message.text}</div>
          {message.attachments?.map((piece, i) => (
            <div key={i}>{piece.name}</div>
          ))}
        </div>
      ))}
      {refus.map((conseil) => (
        <div className="council-action" key={conseil.turnId}>
          <div role="status">
            <strong>{conseil.motif || t('council.nonEnregistre')}</strong>
            <details>
              <summary>{t('council.consulter')}</summary>
              <div>{conseil.saisie}</div>
              <ol>
                {conseil.membres.map((m) => (
                  <li key={cle(m)} title={cle(m)}>
                    {catalogue.find((option) => cle(option) === cle(m))?.label ?? cle(m)}
                    {m.reasoningEffort && ' · ' + effortLabel(m.reasoningEffort)}
                  </li>
                ))}
              </ol>
            </details>
          </div>
          <button
            type="button"
            className="btn council-recuperer"
            disabled={champOccupe}
            aria-describedby={champOccupe ? aide : undefined}
            onClick={() => attente.recuperer(conseil)}
          >
            {t('council.recuperer')}
          </button>
        </div>
      ))}
      {refus.length > 0 && champOccupe && <span id={aide}>{t('council.champOccupe')}</span>}
    </div>
  )
}

type Verification = {
  source: readonly RuntimeModel[]
  catalogue: readonly RuntimeModel[]
  connexions: Set<string>
  compatibles?: Map<string, readonly string[] | undefined>
}

async function verifier(
  catalogue: readonly RuntimeModel[],
  conversationId: string | undefined,
  actualiser: boolean
): Promise<Verification> {
  // Un ancien préchargement sait afficher le catalogue, mais ne peut pas garantir un avis sans outils.
  const [statuts, membres, modeles] = await Promise.all([
    window.api.providerStatus(),
    window.api.modelesCouncil?.(conversationId),
    actualiser ? window.api.models() : catalogue
  ])
  return {
    source: catalogue,
    catalogue: modeles,
    connexions: new Set(
      statuts
        .filter(({ status }) => status === 'authenticated' || status === 'installed-untested')
        .map(({ provider }) => provider)
    ),
    compatibles: membres && new Map(membres.map((m) => [cle(m), m.reasoningEfforts]))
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
  conseil?: ComposerDraft['conseil']
  choisir: (choix: ChoixCouncil[]) => void
  longueurQuestion: number
  avecPieceJointe: boolean
  occupe: boolean
  bouton: RefObject<HTMLButtonElement | null>
  envoyer: (membres: MembreCouncil[]) => void
}

export function Council({
  conversationId,
  conseil,
  choisir,
  longueurQuestion,
  avecPieceJointe,
  occupe,
  bouton,
  envoyer
}: Props): React.JSX.Element {
  const { t, langue } = useTextesChatFil()
  const explication = useId()
  const lectureEnCours = useContext(ConseilsEnAttenteContext)?.lectures.has(
    conversationId ?? NEW_DRAFT_KEY
  )
  const catalogue = useContext(CatalogueModelesContext)
  const [controle, setControle] = useState<Verification>()
  const { choix, refus: refusPrecedent } = conseil ?? {}
  // Un changement de compte remplace le catalogue. Une vérification tardive ne doit pas
  // réautoriser les modèles du compte précédent, même si les noms se ressemblent.
  useEffect(() => {
    let actuel = true
    void verifier(catalogue, conversationId, !!refusPrecedent).then(
      (etat) => {
        if (actuel) setControle(etat)
      },
      () => {
        if (actuel) setControle({ source: catalogue, catalogue: [], connexions: new Set() })
      }
    )
    return () => {
      actuel = false
    }
  }, [catalogue, conversationId, refusPrecedent])

  const verification = controle?.source === catalogue ? controle : undefined
  const groupes = useMemo(() => groupesDisponibles(verification), [verification])
  const options = groupes.flatMap((groupe) => groupe.options)
  // Après un choix ou un refus, même les valeurs proposées par défaut sont précises. Un modèle
  // absent laisse son rang vide, y compris si un autre du même fournisseur est disponible.
  const demandes =
    choix ?? refusPrecedent?.membres.map((m) => choisirEffort(cle(m), m.reasoningEffort))
  const sieges =
    demandes ??
    PREFERENCES.map((pref) => {
      const option = options.find((m) => m.provider === pref)
      return option ? cle(option) : ''
    })
  const selection = sieges.map((siege) => {
    const { id, reasoningEffort } =
      typeof siege === 'string' ? { id: siege, reasoningEffort: '' } : siege
    const modele = options.find((m) => cle(m) === id)
    const disponibles = verification?.compatibles?.get(id) ?? modele?.reasoningEfforts ?? []
    const efforts = sortEfforts(disponibles.filter((e) => e !== 'none'))
    return { id, modele, efforts, reasoningEffort }
  })
  const membres = selection.flatMap(({ modele, reasoningEffort }) =>
    modele
      ? [
          {
            provider: modele.provider,
            model: modele.model,
            ...(reasoningEffort && { reasoningEffort })
          }
        ]
      : []
  )
  const inscrits = new Set(membres.map(cle))
  const suivant = options.find((m) => !inscrits.has(cle(m)))
  function modifier(i: number, valeur: ChoixCouncil): void {
    choisir(sieges.map((siege, rang) => (rang === i ? valeur : siege)))
  }

  function motif(): string {
    if (lectureEnCours) return t('council.lecture')
    if (avecPieceJointe) return t('council.piecesJointes')
    if (longueurQuestion > MAX_QUESTION_COUNCIL)
      return t('council.tropLongue', { limite: MAX_QUESTION_COUNCIL.toLocaleString(langue) })
    if (occupe) return t('council.attente')
    if (!verification) return t('council.chargement')
    if (!verification.compatibles) return t('council.erreur')
    if (demandes && membres.length < sieges.length) {
      const rang = selection.findIndex((m) => !m.modele)
      const remplacement = t('council.remplacer', { numero: rang + 1 })
      return options.length < MIN_MEMBRES_COUNCIL
        ? remplacement + ' ' + t('council.insuffisant')
        : remplacement
    }
    if (options.length < MIN_MEMBRES_COUNCIL) return t('council.insuffisant')
    if (membres.length < sieges.length) return t('council.manquant')
    if (inscrits.size !== membres.length) return t('council.doublon')
    const absent = selection.findIndex(
      ({ reasoningEffort, efforts }) => reasoningEffort && !efforts.includes(reasoningEffort)
    )
    if (absent >= 0) return t('council.effortAbsent', { numero: absent + 1 })
    return longueurQuestion ? '' : t('council.question')
  }
  const refus = motif()

  return (
    <div className="council" role="group" aria-label={t('council.groupe')}>
      <div className="council-membres">
        {selection.map(({ id, modele, efforts, reasoningEffort }, i) => (
          <div className="council-membre" key={i}>
            <div className="council-rang">
              <label htmlFor={explication + '-modele-' + i}>
                {i === 0 ? t('council.synthese') : t('council.membre', { numero: i + 1 })}
              </label>
              {i >= MIN_MEMBRES_COUNCIL && (
                <button
                  className="council-retirer"
                  type="button"
                  aria-label={t('council.retirer', { numero: i + 1 })}
                  title={t('council.retirer', { numero: i + 1 })}
                  onClick={() => choisir(sieges.filter((_, rang) => rang !== i))}
                >
                  <Glyphe>×</Glyphe>
                </button>
              )}
            </div>
            <select
              className="council-modele"
              id={explication + '-modele-' + i}
              aria-describedby={explication}
              disabled={!options.length}
              value={modele ? id : ''}
              title={modele?.label}
              onChange={(event) => modifier(i, event.currentTarget.value)}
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
            <div className="council-effort-ligne">
              <span>{t('council.effort')}</span>
              {efforts.length || reasoningEffort ? (
                <select
                  className="council-effort"
                  aria-label={t('council.effortMembre', { numero: i + 1 })}
                  aria-describedby={explication}
                  disabled={!modele}
                  value={reasoningEffort}
                  onChange={(event) => modifier(i, choisirEffort(id, event.currentTarget.value))}
                >
                  <option value="">{t('council.defaut')}</option>
                  {reasoningEffort && !efforts.includes(reasoningEffort) && (
                    <option disabled value={reasoningEffort}>
                      {effortLabel(reasoningEffort)}
                    </option>
                  )}
                  {efforts.map((effort) => (
                    <option key={effort} value={effort}>
                      {effortLabel(effort)}
                    </option>
                  ))}
                </select>
              ) : (
                <span>{t('council.defaut')}</span>
              )}
            </div>
          </div>
        ))}
      </div>
      <div className="council-action">
        <button
          type="button"
          className="btn council-ajouter"
          disabled={!suivant || sieges.length >= options.length}
          onClick={() => suivant && choisir([...sieges, cle(suivant)])}
        >
          <Glyphe>{t('council.ajouter')}</Glyphe>
        </button>
        <span id={explication} role="status">
          {refusPrecedent?.motif && !choix && <strong>{refusPrecedent.motif} </strong>}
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
