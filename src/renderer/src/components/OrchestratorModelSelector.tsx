import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Glyphe, IconeGeste } from '../apparence/icones'
import {
  buildOrchestratorModelGroups,
  menuDuModeleFerme,
  type OrchestratorModelOption,
  type RuntimeModel
} from './chat-view-model'
import { ModelEffortMatrix, ongletDeLaMatrice, type ModelEffortRow } from './ModelEffortMatrix'
import { ComptesChatgpt } from './ComptesChatgpt'
import { ComptesGemini } from './ComptesGemini'
import { useFournisseurAffiche } from './fournisseur-affiche'
import { effortLabel } from './model-effort-labels'
import { useTextesChatPanneaux } from '../textes-ecrans/chat-panneaux'
import { shortModelLabel } from './model-display-label'
import { CLE_DU_STATUT, STATUTS_BLOQUANTS } from './statuts-fournisseur'
import './ChatView.css'
// Les puces de compte (.router-account-chip, .is-active = compte retenu encadré) sont stylées ici.
import './RouterView.css'
import { Spinner } from './Spinner'
import { useClampDansFenetre } from './useClampDansFenetre'
import { ancreSousLaBarre } from './barre-sur-une-ligne'

/**
 * L'état d'authentification d'un provider, tel que Routage le charge déjà (`providerStatus()`).
 *
 * Il manquait ici : choisir un modèle par défaut sur un provider expiré, absent ou en standby
 * produisait un échec au PREMIER prompt, sans aucun signal au moment du choix.
 */
export interface OrchestratorProviderStatus {
  provider: string
  status: string
}

/**
 * Le choix de COMPTE Claude, a l'echelle de la conversation ouverte.
 *
 * Meme matiere que le bloc « Comptes » de Routage (memes classes, memes puces), mais le clic ne
 * pilote plus seulement le compte de l'application : il est MEMORISE sur la conversation, qui
 * repartira dessus a chaque tour. Bloc OPTIONNEL : sans cette prop, la pop-up est celle d'avant —
 * c'est ce qui laisse Routage inchange.
 */
export interface OrchestratorAccounts {
  accounts: Array<{ id: string; displayName: string; tier?: string; email?: string }>
  /** Le compte retenu POUR CETTE CONVERSATION, ou undefined = celui de l'application. */
  selectedId?: string
  /** Le compte actif de l'application — sert de repli visuel quand la conversation n'en fixe aucun. */
  activeId?: string
  busy: boolean
  error: string | null
  onSelect: (accountId: string) => void
}

/**
 * LE MODÈLE PAR DÉFAUT, quand le sélecteur pilote UNE conversation (2026-10-11).
 *
 * Une conversation qui a choisi son modèle doit pouvoir revenir au défaut de l'application (le
 * rôle orchestrateur, réglé dans Routage) : sans ce retour, un choix fait une fois la détachait
 * pour toujours. Absent = sélecteur de l'application (Routage) : rien ne change pour lui.
 */
export interface OrchestratorModelDefaut {
  /** Libellé court du modèle par défaut de l'application (ex. « Opus 5.5 »). */
  label: string
  /** Vrai quand la conversation suit déjà le défaut (aucun choix propre). */
  actif: boolean
  onChoisir: () => void
  /**
   * L'aide sous ce choix. Absente = celle de mon fil, où le choix préremplit aussi
   * les nouvelles conversations ; le fil d'un collègue dit que seul SON fil change.
   */
  aide?: string
}

/** Cible active dans le menu du sélecteur de conversation (Option C). */
export type CibleModele = 'chat' | 'sous-agents'

/** Pilote impératif minimal pour ouvrir directement le menu sur une cible (ex. rappel en-tête). */
export interface OrchestratorModelSelectorHandle {
  ouvrir: (cible?: CibleModele) => void
  /** Le geste du bouton lui-même : ouvre le menu, ou le referme s'il est ouvert. */
  basculer: () => void
}

/**
 * MODÈLE DES SOUS-AGENTS, propre à une conversation (Option C).
 * Absent = sélecteur sans onglet Sous-agents (Routage, fil d'un collègue) : rétrocompatible.
 */
export interface OrchestratorSubagentModel {
  /** Modèle propre aux sous-agents de cette conversation, ou null = « Identique au chat ». */
  binding: { provider: string; model?: string; reasoningEffort?: string } | null
  /** Libellé court du modèle Chat courant (affiché dans l'aide « Identique au chat »). */
  chatLabel?: string
  /** `null` = revenir à l'héritage (« Identique au chat »). */
  onSelect: (option: OrchestratorModelOption | null) => void
}

/**
 * Services directs (`api-xai`, `api-mistral`…) : sans niveau de réflexion, ils prennent un onglet de la
 * matrice avec un cran unique « Standard », au lieu d'une liste sous elle (onglet Grok).
 */
// agy (Gemini par abonnement) a son onglet comme les services directs, à l'image de la barre de
// quota : il tombait sinon dans « Autres ».
const enOngletSansCran = (provider: string): boolean =>
  provider.startsWith('api-') || provider === 'agy' || provider === 'grok'

export function OrchestratorModelSelector({
  busy,
  catalogLoaded,
  models,
  statuses,
  binding,
  pending,
  error,
  onSelect,
  comptes,
  comptesGemini = false,
  comptesChatgpt = comptesGemini,
  ouverture = 'haut',
  defaut,
  sousAgents,
  controlRef,
  declencheurRef,
  libelle,
  aide,
  idBase = 'chat-orchestrator-model',
  fil,
  nomSeul = false
}: {
  busy: boolean
  catalogLoaded: boolean
  models: RuntimeModel[]
  /** Absent = aucun statut connu : aucune option n'est alors bloquée (comportement d'avant). */
  statuses?: OrchestratorProviderStatus[]
  binding: { provider: string; model?: string; reasoningEffort?: string } | null
  pending: boolean
  error: string | null
  onSelect: (option: OrchestratorModelOption) => void
  /** Absent = aucun bloc « Compte » (cas de Routage : rien ne change pour lui). */
  comptes?: OrchestratorAccounts
  /**
   * Vrai = sous l'onglet Gemini, les comptes Gemini de CE poste (`ComptesGemini`). Faux (défaut) :
   * le fil d'un collègue tourne sur son poste, et Routage a ses propres cartes.
   */
  comptesGemini?: boolean
  /**
   * Vrai = sous l'onglet ChatGPT, les comptes ChatGPT de CE poste (`ComptesChatgpt`). Par défaut
   * identique à `comptesGemini`, qui dit déjà que ce sont les comptes de ce poste.
   */
  comptesChatgpt?: boolean
  /**
   * Sens d'ouverture du menu flottant. `haut` (défaut) : posé AU-DESSUS du bouton, comme dans la
   * barre de saisie d'avant. `bas` : sous le bouton — obligatoire en tête de conversation, où un
   * menu ouvert vers le haut sortirait de la fenêtre.
   */
  ouverture?: 'haut' | 'bas'
  /** Présent = le sélecteur pilote UNE conversation, qui peut revenir au défaut de l'app. */
  defaut?: OrchestratorModelDefaut
  /** Présent (chat) = onglets « Chat » / « Sous-agents » en tête du menu déroulant. */
  sousAgents?: OrchestratorSubagentModel
  /** Permet à l'en-tête d'ouvrir directement le menu sur « Sous-agents » depuis le rappel. */
  controlRef?: React.RefObject<OrchestratorModelSelectorHandle | null>
  /** Un autre bouton qui bascule ce menu (l'effort) : y cliquer n'est pas cliquer dehors. */
  declencheurRef?: React.RefObject<HTMLElement | null>
  /**
   * Réglage autre que le modèle du chat (« modèle des petites tâches »). Sans ces trois
   * champs, le sélecteur disait « Orchestrateur » et « La conversation Autowin et son historique
   * sont conservés » sous un réglage qui ne touche aucune conversation, et ses `id` fixes
   * apparaissaient en double sur la page. Absents = libellés et identifiants d'avant.
   */
  libelle?: string
  aide?: string
  idBase?: string
  /**
   * Présent = l'onglet ouvert est celui de la barre de quota du même fil (`useFournisseurAffiche`) :
   * changer l'un change l'autre. `null` = le fil neuf. Absent (Routage, petites tâches) = onglet
   * propre à ce sélecteur.
   */
  fil?: string | null
  /** Vrai = le bouton n'écrit que le modèle : l'effort a sa propre place à côté (barre du haut du fil). */
  nomSeul?: boolean
}): React.JSX.Element {
  const { t } = useTextesChatPanneaux()
  const statutDe = (provider: string): string | undefined =>
    statuses?.find((s) => s.provider === provider)?.status
  const dropdownRef = useRef<HTMLDetailsElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  /*
   * LE MENU EST PEINT AU-DESSUS DE TOUTE L'APP, PAS DANS LE COMPOSER.
   *
   * Defaut vecu le 2026-09-12 : rendu dans `.chat` (qui est `position: relative` SANS z-index,
   * donc ne cree aucun contexte d'empilement propre), la matrice de 600px se faisait rogner et
   * recouvrir par le panneau des runs des que la fenetre etait etroite — la colonne HIGH et le
   * bloc « compte » devenaient invisibles. Un `z-index` local n'y pouvait rien : il faut sortir
   * du conteneur. On le rend donc dans `document.body`, en `position: fixed`, ancre sur le
   * bouton — plus aucun parent ne peut le couper.
   */
  const [ancre, setAncre] = useState<
    | { left: number; bottom: number; top?: undefined }
    | { left: number; top: number; bottom?: undefined }
    | null
  >(null)
  useClampDansFenetre(menuRef, ancre !== null)
  const mesurerAncre = useCallback((): void => {
    const resume = dropdownRef.current?.querySelector('summary')
    if (!resume) return
    if (ouverture === 'bas') return setAncre(ancreSousLaBarre(resume))
    const rect = resume.getBoundingClientRect()
    setAncre({ left: rect.left, bottom: window.innerHeight - rect.top + 7 })
  }, [ouverture])
  useEffect(() => {
    if (!ancre) return
    window.addEventListener('resize', mesurerAncre)
    return () => window.removeEventListener('resize', mesurerAncre)
  }, [ancre, mesurerAncre])
  const [expandedModel, setExpandedModel] = useState<string | null>(null)
  const [cible, setCible] = useState<CibleModele>('chat')
  const [ongletSousAgents, setOngletSousAgents] = useState<string | undefined>(undefined)
  /*
   * L'ONGLET DE LA MATRICE EST TENU ICI : la pop-up montre sous la matrice les comptes du fournisseur
   * de l'onglet ouvert (ceux de Claude sous Claude, ceux de Gemini sous Gemini), elle doit donc le
   * connaître. Sans `fil`, remis à zéro à la fermeture : la pop-up se rouvre sur l'onglet du modèle
   * en cours. Avec `fil`, il reste celui de la barre de quota.
   */
  const [ongletPropre, setOngletPropre] = useState<string | undefined>(undefined)
  const partage = useFournisseurAffiche(fil, binding?.provider)
  const ongletMatrice = fil === undefined ? ongletPropre : partage.fournisseur
  const fermerMenu = useCallback((): void => {
    dropdownRef.current?.removeAttribute('open')
    setAncre(null)
    setOngletPropre(undefined)
    setOngletSousAgents(undefined)
    setCible('chat')
    setExpandedModel(null)
  }, [])
  useEffect(() => {
    const closeOnOutsideClick = (event: MouseEvent): void => {
      const dropdown = dropdownRef.current
      if (
        dropdown?.open &&
        event.target instanceof Node &&
        !dropdown.contains(event.target) &&
        !declencheurRef?.current?.contains(event.target) &&
        !menuRef.current?.contains(event.target)
      ) {
        fermerMenu()
      }
    }
    document.addEventListener('click', closeOnOutsideClick)
    return () => document.removeEventListener('click', closeOnOutsideClick)
  }, [declencheurRef, fermerMenu])
  // Après les hooks du menu : plus haut, le compilateur React ne garde plus la mémoïsation de
  // `mesurerAncre` (react-hooks/preserve-manual-memoization, mesuré le 2026-10-27).
  const estConversation = Boolean(defaut || sousAgents)
  const enSousAgents = Boolean(sousAgents) && cible === 'sous-agents'
  const MODELE_VERROUILLE = t('selecteur.verrouille')
  const libelleStatut = (statut: string): string => {
    const cle = CLE_DU_STATUT[statut]
    return cle ? t(cle) : statut
  }
  const grouped = useMemo(
    () => buildOrchestratorModelGroups(models, binding ?? undefined),
    [models, binding]
  )
  const groupedSousAgents = useMemo(
    () => buildOrchestratorModelGroups(models, sousAgents?.binding ?? undefined),
    [models, sousAgents?.binding]
  )
  const currentCatalogModel = binding?.model
    ? models.find(
        (item) =>
          item.provider === binding.provider &&
          (item.model === binding.model || item.id === binding.model)
      )?.model
    : undefined
  const currentOption = grouped.groups
    .flatMap((group) => group.options)
    .find(
      (option) =>
        option.provider === binding?.provider &&
        option.model === (currentCatalogModel ?? binding?.model)
    )
  const bindingMenu = enSousAgents ? (sousAgents?.binding ?? null) : binding
  const groupedMenu = enSousAgents ? groupedSousAgents : grouped
  const currentCatalogModelMenu = bindingMenu?.model
    ? models.find(
        (item) =>
          item.provider === bindingMenu.provider &&
          (item.model === bindingMenu.model || item.id === bindingMenu.model)
      )?.model
    : undefined
  /**
   * Lignes de la matrice MODEL × EFFORT : mêmes options que le menu, mêmes efforts issus du
   * catalogue, même refus des providers injoignables. Aucune liste d'efforts en dur.
   */
  const matrixRows: ModelEffortRow[] = groupedMenu.groups.flatMap((group) =>
    group.options
      .map((option) => {
        const statut = statutDe(option.provider)
        const injoignable = statut !== undefined && STATUTS_BLOQUANTS.has(statut)
        return {
          key: `${option.provider}:${option.model}`,
          label: option.label,
          model: option.model,
          option,
          // Un service direct sans niveau de réflexion (Grok…) garde un cran unique
          // « none » : sans lui, la ligne était filtrée et son onglet n'existait pas.
          efforts: option.reasoningEfforts.some((effort) => effort !== 'none')
            ? option.reasoningEfforts.filter((effort) => effort !== 'none')
            : enOngletSansCran(option.provider)
              ? ['none']
              : [],
          blocked: injoignable || busy,
          blockedReason: injoignable
            ? t('selecteur.injoignable', {
                provider: option.provider,
                statut: libelleStatut(statut as string)
              })
            : busy
              ? MODELE_VERROUILLE
              : undefined
        }
      })
      .filter((row) => row.efforts.length > 0)
  )
  const activeMatrixKey =
    bindingMenu?.provider && (currentCatalogModelMenu ?? bindingMenu?.model)
      ? `${bindingMenu.provider}:${currentCatalogModelMenu ?? bindingMenu.model}`
      : null
  const ongletMatriceMenu = enSousAgents
    ? (ongletSousAgents ?? (sousAgents?.binding ? undefined : binding?.provider))
    : ongletMatrice
  const onOngletMenu = enSousAgents
    ? setOngletSousAgents
    : fil === undefined
      ? setOngletPropre
      : partage.ouvrir
  const onSelectMenu = (option: OrchestratorModelOption): void => {
    if (enSousAgents && sousAgents) sousAgents.onSelect(option)
    else onSelect(option)
  }
  // Sans matrice, aucun onglet : le bloc des comptes Claude reste montré, comme avant.
  const fournisseurDesComptes =
    matrixRows.length > 0
      ? ongletDeLaMatrice(matrixRows, activeMatrixKey, ongletMatriceMenu)
      : undefined
  const comptesClaudeVisibles =
    !enSousAgents &&
    comptes !== undefined &&
    comptes.accounts.length > 0 &&
    (fournisseurDesComptes === undefined || fournisseurDesComptes === 'claude')

  /*
   * PENDANT UN TOUR, LE MODÈLE EST VERROUILLÉ, PAS LE COMPTE (2026-10-21). La pop-up reste donc
   * ouvrable quand elle porte le bloc « Compte » : c'est le seul chemin vers lui depuis la tête de
   * conversation. Le modèle, lui, reste refusé ligne par ligne (`blocked`) tant que le tour tourne.
   */
  const porteDesComptes = Boolean(comptes && comptes.accounts.length > 0)
  const disabled = menuDuModeleFerme({ busy, pending, models, comptes })
  const currentLabel = !catalogLoaded ? (
    <>
      <Spinner /> {t('selecteur.chargement')}
    </>
  ) : models.length === 0 ? (
    t('selecteur.aucunModele')
  ) : (
    shortModelLabel(
      grouped.currentMissing?.label ?? currentOption?.label ?? t('selecteur.choisirCible'),
      grouped.currentMissing?.provider ?? currentOption?.provider
    )
  )

  useEffect(() => {
    const closeOnOutsidePointer = (event: PointerEvent): void => {
      const dropdown = dropdownRef.current
      if (
        !dropdown?.open ||
        !(event.target instanceof Node) ||
        dropdown.contains(event.target) ||
        declencheurRef?.current?.contains(event.target) ||
        menuRef.current?.contains(event.target)
      ) {
        return
      }
      fermerMenu()
    }
    document.addEventListener('pointerdown', closeOnOutsidePointer)
    return () => document.removeEventListener('pointerdown', closeOnOutsidePointer)
  }, [declencheurRef, fermerMenu])

  const hasSousAgents = Boolean(sousAgents)
  useImperativeHandle(controlRef, () => {
    const ouvrir = (cibleInitiale: CibleModele = 'chat'): void => {
      if (disabled) return
      const dropdown = dropdownRef.current
      if (!dropdown) return
      setCible(hasSousAgents ? cibleInitiale : 'chat')
      setOngletSousAgents(undefined)
      setExpandedModel(null)
      dropdown.open = true
      mesurerAncre()
    }
    return {
      ouvrir,
      basculer: () => (dropdownRef.current?.open ? fermerMenu() : ouvrir())
    }
  }, [disabled, fermerMenu, hasSousAgents, mesurerAncre])

  return (
    <div className={`model-select-shell${ouverture === 'bas' ? ' is-ouverture-bas' : ''}`}>
      <span className="model-select-label">
        {libelle ??
          (estConversation
            ? t('selecteur.libelle.conversation')
            : t('selecteur.libelle.orchestrateur'))}
      </span>
      <details
        ref={dropdownRef}
        id={idBase}
        data-testid={idBase}
        className="model-select"
        aria-describedby={`${idBase}-help ${idBase}-status`}
        data-disabled={disabled || undefined}
        onClick={(event) => {
          if (disabled) event.preventDefault()
        }}
        onToggle={(event) => {
          if ((event.currentTarget as HTMLDetailsElement).open) mesurerAncre()
          else {
            setAncre(null)
            setOngletPropre(undefined)
            setOngletSousAgents(undefined)
            setCible('chat')
            setExpandedModel(null)
          }
        }}
      >
        <summary aria-disabled={disabled}>
          <strong>{currentLabel}</strong>
          {!nomSeul && binding?.reasoningEffort && binding.reasoningEffort !== 'none' && (
            <em>{effortLabel(binding.reasoningEffort)}</em>
          )}
          {pending ? (
            <Spinner />
          ) : (
            !nomSeul && (
              <i className="model-select-chevron">
                <IconeGeste nom="deplier" taille={12} />
              </i>
            )
          )}
        </summary>
        {ancre &&
          createPortal(
            <div
              ref={menuRef}
              className={`model-select-menu is-flottant${ouverture === 'bas' ? ' is-ouverture-bas' : ''}`}
              role="listbox"
              aria-label={
                estConversation
                  ? t('selecteur.libelle.conversation')
                  : t('selecteur.menu.orchestrateur')
              }
              style={
                ancre.top !== undefined
                  ? // `bottom: auto` : la règle de base pose `bottom: calc(100% + 7px)`, qui, avec un
                    // `top` en ligne, écraserait la hauteur du menu à zéro.
                    { left: ancre.left, top: ancre.top, bottom: 'auto' }
                  : { left: ancre.left, bottom: ancre.bottom }
              }
            >
              {sousAgents && (
                <div
                  className="model-select-cibles"
                  role="tablist"
                  aria-label={t('selecteur.cibles.aria')}
                  data-testid="model-select-cibles"
                >
                  <button
                    type="button"
                    role="tab"
                    className={`model-select-cible${!enSousAgents ? ' is-active' : ''}`}
                    aria-selected={!enSousAgents}
                    data-testid="model-select-cible-chat"
                    onClick={() => {
                      setCible('chat')
                      setExpandedModel(null)
                    }}
                  >
                    {t('selecteur.cible.chat')}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    className={`model-select-cible${enSousAgents ? ' is-active' : ''}`}
                    aria-selected={enSousAgents}
                    data-testid="model-select-cible-sous-agents"
                    onClick={() => {
                      setCible('sous-agents')
                      setExpandedModel(null)
                    }}
                  >
                    {t('selecteur.cible.sousAgents')}
                    {sousAgents.binding !== null && (
                      <i className="model-select-cible-point" aria-hidden="true" />
                    )}
                  </button>
                </div>
              )}
              {!enSousAgents && defaut && (
                <div className="model-select-defaut" data-testid="conv-model-defaut">
                  <button
                    type="button"
                    className={`router-account-chip${defaut.actif ? ' is-active' : ''}`}
                    aria-pressed={defaut.actif}
                    disabled={defaut.actif || busy}
                    title={busy && !defaut.actif ? MODELE_VERROUILLE : undefined}
                    onClick={() => {
                      fermerMenu()
                      partage.ouvrir(undefined)
                      defaut.onChoisir()
                    }}
                  >
                    {t(defaut.actif ? 'selecteur.defaut.suit' : 'selecteur.defaut.revenir', {
                      modele: defaut.label
                    })}
                  </button>
                  <p className="router-hint">{defaut.aide ?? t('selecteur.defaut.aide')}</p>
                </div>
              )}
              {enSousAgents && sousAgents && (
                <div className="model-select-defaut" data-testid="conv-subagent-model-identique">
                  <button
                    type="button"
                    className={`router-account-chip${sousAgents.binding === null ? ' is-active' : ''}`}
                    data-testid="conv-subagent-identique-btn"
                    aria-pressed={sousAgents.binding === null}
                    disabled={sousAgents.binding === null || busy}
                    title={busy && sousAgents.binding !== null ? MODELE_VERROUILLE : undefined}
                    onClick={() => {
                      fermerMenu()
                      sousAgents.onSelect(null)
                    }}
                  >
                    {t('selecteur.sousAgents.identique')}
                  </button>
                  <p className="router-hint">
                    {sousAgents.chatLabel
                      ? t(
                          sousAgents.binding === null
                            ? 'selecteur.sousAgents.aideIdentique'
                            : 'selecteur.sousAgents.aideEpingle',
                          { modele: sousAgents.chatLabel }
                        )
                      : t('selecteur.sousAgents.aideDefaut')}
                  </p>
                </div>
              )}
              {matrixRows.length > 0 && (
                <ModelEffortMatrix
                  variant="inline"
                  // Déjà en anglais, identique dans les deux langues.
                  title="MODEL × EFFORT"
                  rows={matrixRows}
                  activeKey={activeMatrixKey}
                  activeEffort={
                    bindingMenu?.reasoningEffort && bindingMenu.reasoningEffort !== 'none'
                      ? bindingMenu.reasoningEffort
                      : undefined
                  }
                  onglet={ongletMatriceMenu}
                  onOnglet={onOngletMenu}
                  onSelect={onSelectMenu}
                  onClose={fermerMenu}
                />
              )}
              {groupedMenu.groups.map((group) => {
                // Les modèles À EFFORTS vivent dans la matrice ci-dessus : ne rester ici que ceux
                // qui n'exposent aucun cran (sinon le même choix existerait deux fois).
                const sansEffort = group.options.filter(
                  (option) =>
                    option.reasoningEfforts.filter((effort) => effort !== 'none').length === 0
                )
                // Les services directs ont leur onglet dans la matrice : ils sortent de
                // cette liste, qui les doublait.
                const restants = sansEffort.filter(
                  (option) => !(matrixRows.length > 0 && enOngletSansCran(option.provider))
                )
                if (restants.length === 0) return null
                return (
                  <section key={group.key} className="model-select-group">
                    <span>{group.label}</span>
                    {restants.map((option) => {
                      const optionKey = `${option.provider}:${option.model}`
                      const selectableEfforts = option.reasoningEfforts.filter(
                        (effort) => effort !== 'none'
                      )
                      const active =
                        option.provider === bindingMenu?.provider &&
                        option.model === (currentCatalogModelMenu ?? bindingMenu?.model)
                      const statut = statutDe(option.provider)
                      const injoignable = statut !== undefined && STATUTS_BLOQUANTS.has(statut)
                      return (
                        <div key={optionKey} className="model-select-option">
                          <button
                            type="button"
                            role="option"
                            aria-selected={active}
                            data-provider-status={statut}
                            aria-disabled={injoignable || busy || undefined}
                            title={
                              injoignable
                                ? t('selecteur.injoignable.defaut', {
                                    provider: option.provider,
                                    statut: libelleStatut(statut)
                                  })
                                : busy
                                  ? MODELE_VERROUILLE
                                  : undefined
                            }
                            aria-expanded={
                              selectableEfforts.length > 0 ? expandedModel === optionKey : undefined
                            }
                            onClick={() => {
                              // Un provider expiré, absent ou en standby échouerait au premier prompt :
                              // le choix est REFUSÉ au moment où il se fait, pas découvert à l'envoi.
                              if (injoignable || busy) return
                              if (selectableEfforts.length === 0) {
                                fermerMenu()
                                onSelectMenu({ ...option, reasoningEffort: 'none' })
                                return
                              }
                              setExpandedModel((current) =>
                                current === optionKey ? null : optionKey
                              )
                            }}
                          >
                            <span>
                              <strong>{shortModelLabel(option.label, option.provider)}</strong>
                              <small>{option.model}</small>
                              {statut && statut !== 'authenticated' && (
                                <small className={`model-option-status is-${statut}`}>
                                  {libelleStatut(statut)}
                                </small>
                              )}
                            </span>
                            {selectableEfforts.length > 0 && (
                              <i className="model-option-chevron">
                                <Glyphe>›</Glyphe>
                              </i>
                            )}
                          </button>
                          {selectableEfforts.length > 0 && expandedModel === optionKey && (
                            <div
                              className="model-effort-menu"
                              aria-label={t('matrice.effortPour', { modele: option.label })}
                            >
                              {selectableEfforts.map((effort) => {
                                const effortActive =
                                  active && effort === bindingMenu?.reasoningEffort
                                return (
                                  <button
                                    key={effort}
                                    type="button"
                                    className={effortActive ? 'is-active' : ''}
                                    onClick={() => {
                                      fermerMenu()
                                      onSelectMenu({ ...option, reasoningEffort: effort })
                                    }}
                                  >
                                    <span>{effort}</span>
                                    {effortActive && (
                                      <i>
                                        <Glyphe>✓</Glyphe>
                                      </i>
                                    )}
                                  </button>
                                )
                              })}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </section>
                )
              })}
              {comptesClaudeVisibles && (
                <div className="router-accounts" data-testid="conv-claude-accounts">
                  <span className="router-accounts-title">{t('quota.compte')}</span>
                  <div className="router-accounts-list">
                    {comptes.accounts.map((account) => {
                      const choisi =
                        comptes.selectedId === undefined
                          ? account.id === comptes.activeId
                          : comptes.selectedId === account.id
                      return (
                        <button
                          key={account.id}
                          type="button"
                          className={`router-account-chip${choisi ? ' is-active' : ''}`}
                          data-testid={`conv-claude-account-${account.id}`}
                          aria-pressed={choisi}
                          disabled={comptes.busy}
                          title={account.email ?? account.displayName}
                          onClick={() => comptes.onSelect(account.id)}
                        >
                          {account.displayName}
                          {account.tier && <em className="router-account-tier">{account.tier}</em>}
                        </button>
                      )
                    })}
                  </div>
                  {comptes.error && (
                    <p
                      className="router-account-error"
                      role="alert"
                      data-testid="conv-claude-account-error"
                    >
                      {t('quota.actionImpossible', { erreur: comptes.error })}
                    </p>
                  )}
                  <p className="router-hint">{t('selecteur.compte.aide')}</p>
                </div>
              )}
              {!enSousAgents && comptesChatgpt && fournisseurDesComptes === 'codex' && (
                <ComptesChatgpt idTest="conv-chatgpt" />
              )}
              {!enSousAgents && comptesGemini && fournisseurDesComptes === 'agy' && (
                <ComptesGemini idTest="conv-gemini" />
              )}
            </div>,
            document.body
          )}
      </details>
      <span id={`${idBase}-help`} className="model-select-help">
        {busy
          ? porteDesComptes
            ? t('selecteur.aide.verrouilleCompte')
            : t('selecteur.aide.verrouille')
          : (aide ??
            (estConversation ? t('selecteur.aide.conversation') : t('selecteur.aide.application')))}
      </span>
      <span
        id={`${idBase}-status`}
        className="model-select-status"
        role="status"
        aria-live="polite"
      >
        {pending
          ? t('projet.enregistrement')
          : (error ??
            // Catalogue pas encore lu : le modèle du fil n'y manque pas, il n'y est pas encore.
            (!catalogLoaded
              ? ''
              : models.length === 0
                ? t('selecteur.catalogueVide')
                : (grouped.currentMissing?.label ?? '')))}
      </span>
    </div>
  )
}
