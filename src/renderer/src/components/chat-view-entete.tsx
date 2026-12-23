import { useEffect, useRef, useState } from 'react'
import {
  texteFil,
  PastilleEnTete,
  modelesDuFilDifferents,
  type ModeleDuFil
} from './chat-view-outils'
import {
  OrchestratorModelSelector,
  type OrchestratorAccounts,
  type OrchestratorModelSelectorHandle
} from './OrchestratorModelSelector'
import type { ProviderStatus } from './vitesse-fournisseur'
import { libelleFournisseur } from './provider-labels'
import { CompteDuFil } from './CompteDuFil'
import { ModeFastDuFil } from './ModeFastFournisseur'
import { shortModelLabel } from './model-display-label'
import { effortLabel } from './model-effort-labels'
import { nomDeDossier } from './conversation-groups'
import { ConversationCostIndicator } from './ConversationCostIndicator'
import { BoutonNavigateur, BoutonBureauxCaches, BoutonDetails } from './BoutonNavigateur'
import { basculerBureauxDans, type OutilDuPanneau } from './panneau-outil'
import { ContexteDuFil } from './ContexteDuFil'
import { InfoDuFil, TexteAmple } from './InfoDuFil'
import { JaugeEffort } from './JaugeEffort'
import { ancreSousLaBarre, useBarreSurUneLigne } from './barre-sur-une-ligne'
import { formaterNombre, langueCourante } from '../langue'
import { traduireChatPanneaux } from '../textes-ecrans/chat-panneaux'
import { ContextGaugeDetail } from './ContextGaugeIndicator'
import { composerContexte, type ContexteStatique } from '../../../shared/contexte-detaille'
import { COMPACT_REQUEST, type ContextGauge } from '../../../shared/context-gauge'
import type { Conv, SendOptions } from './chat-view-types'
import {
  optionDuCatalogue,
  type OrchestratorModelOption,
  type RuntimeModel
} from './chat-view-model'
import type { CopieAffichee } from './copie-du-fil-entete'
import './BarreDuFil.css'

function dansLeCatalogue(
  modele: ModeleDuFil | null,
  catalog: readonly RuntimeModel[]
): RuntimeModel | undefined {
  if (!modele?.model) return undefined
  return catalog.find(
    (item) =>
      item.provider === modele.provider && (item.model === modele.model || item.id === modele.model)
  )
}

function libelleModeleDuFil(
  modele: ModeleDuFil | null | undefined,
  catalog: readonly RuntimeModel[]
): string | undefined {
  if (!modele) return undefined
  const entree = dansLeCatalogue(modele, catalog)
  const brut = entree?.label?.trim() || modele.model || libelleFournisseur(modele.provider)
  return shortModelLabel(brut, modele.provider)
}

/**
 * LA BARRE DU HAUT DU FIL : une capsule posée au-dessus du panneau de la conversation, où chaque info
 * porte son étiquette. Tout s'y lit sans cliquer ; le clic ne sert qu'à changer une valeur. Elle tient
 * toujours sur une ligne (`barre-sur-une-ligne.ts`). Le fil d'un collègue garde un en-tête simple, dans
 * son panneau (`FilDUnCollegue.tsx`).
 */
export function EnTeteDuFil({
  active,
  activeId,
  isActive,
  basculerNavigateur,
  bindingEffectif,
  bureauxNonVus,
  bureauxOuverts,
  busy,
  changerModeleDuFil,
  changerModeleSousAgentsDuFil,
  comptesDeConversation,
  contextesStatiques,
  copieAffichee,
  defaultWorkspace,
  dossierProjetAffiche,
  estDossierPersonnel,
  gitBranch,
  gitCwd,
  identifiantCopie,
  jaugeCourante,
  listeTelOuverte,
  modelCatalog,
  modelCatalogLoaded,
  modelChangeError,
  modelChangePending,
  modeleSousAgentsDuFil,
  navigateurOuvert,
  openRunsCount,
  pagesNonVues,
  placePanneau,
  providerStatuses,
  send,
  setBrancheMenu,
  setConvFolderMenu,
  setIdentifiantCopie,
  setListeTelOuverte,
  setPanneaux,
  setShowRuns,
  showRuns
}: {
  active: Conv | undefined
  activeId: string | null
  isActive: boolean
  basculerNavigateur: () => void
  bindingEffectif: ModeleDuFil | null
  bureauxNonVus: number
  bureauxOuverts: boolean
  busy: boolean
  changerModeleDuFil: (option: OrchestratorModelOption) => Promise<void>
  changerModeleSousAgentsDuFil: (option: OrchestratorModelOption | null) => Promise<void>
  comptesDeConversation: OrchestratorAccounts | undefined
  contextesStatiques: Record<string, ContexteStatique>
  copieAffichee: CopieAffichee | null
  defaultWorkspace: string | undefined
  dossierProjetAffiche: string | undefined
  estDossierPersonnel: (chemin: string | null | undefined) => boolean
  gitBranch: string | null
  gitCwd: string | undefined
  identifiantCopie: string | null
  jaugeCourante: ContextGauge | undefined
  listeTelOuverte: boolean
  modelCatalog: RuntimeModel[]
  modelCatalogLoaded: boolean
  modelChangeError: string | null
  modelChangePending: boolean
  modeleSousAgentsDuFil: ModeleDuFil | null
  navigateurOuvert: boolean
  openRunsCount: number
  pagesNonVues: number
  placePanneau: string
  providerStatuses?: ProviderStatus[]
  send: (text?: string | undefined, options?: SendOptions | undefined) => Promise<void>
  setBrancheMenu: React.Dispatch<
    React.SetStateAction<{
      top: number
      left: number
      branches: string[] | null
      refus?: string | undefined
    } | null>
  >
  setConvFolderMenu: React.Dispatch<
    React.SetStateAction<{
      conv: Conv | null
      ids?: string[] | undefined
      top: number
      left: number
      mode: 'dossier' | 'categorie'
    } | null>
  >
  setIdentifiantCopie: React.Dispatch<React.SetStateAction<string | null>>
  setListeTelOuverte: React.Dispatch<React.SetStateAction<boolean>>
  setPanneaux: (
    changer: (
      ouverts: Readonly<Record<string, OutilDuPanneau>>
    ) => Readonly<Record<string, OutilDuPanneau>>
  ) => void
  setShowRuns: React.Dispatch<React.SetStateAction<boolean>>
  showRuns: boolean
}): React.JSX.Element {
  const selecteurModeleRef = useRef<OrchestratorModelSelectorHandle | null>(null)
  const libelleChat = libelleModeleDuFil(bindingEffectif, modelCatalog)
  const sousAgentsDifferents =
    modeleSousAgentsDuFil !== null &&
    modelesDuFilDifferents(modeleSousAgentsDuFil, bindingEffectif, modelCatalog)
  const rappelSousAgents = sousAgentsDifferents
    ? (() => {
        const nom = libelleModeleDuFil(modeleSousAgentsDuFil, modelCatalog) ?? ''
        const memeModele =
          bindingEffectif !== null &&
          modeleSousAgentsDuFil.provider === bindingEffectif.provider &&
          !modelesDuFilDifferents(
            { provider: modeleSousAgentsDuFil.provider, model: modeleSousAgentsDuFil.model },
            { provider: bindingEffectif.provider, model: bindingEffectif.model },
            modelCatalog
          )
        const effort =
          modeleSousAgentsDuFil.reasoningEffort && modeleSousAgentsDuFil.reasoningEffort !== 'none'
            ? effortLabel(modeleSousAgentsDuFil.reasoningEffort)
            : undefined
        const court = memeModele && effort ? `${nom} · ${effort}` : nom
        const complet = effort ? `${nom} (${effort})` : nom
        return {
          texte: court,
          serre: memeModele && effort ? effort : nom,
          titre: texteFil('entete.sousAgents.titre', { modele: complet })
        }
      })()
    : null
  const titreDeLaJauge =
    jaugeCourante &&
    texteFil('contexte.jauge', {
      utilises: formaterNombre(jaugeCourante.used),
      limite: formaterNombre(jaugeCourante.limit),
      pourcent: Math.round(jaugeCourante.ratio * 100),
      cache: formaterNombre(jaugeCourante.cacheRead)
    })
  const [resteOuvert, setResteOuvert] = useState(false)
  const barreRef = useRef<HTMLElement>(null)
  const capsuleRef = useRef<HTMLDivElement>(null)
  const infosCachees = useBarreSurUneLigne(capsuleRef)
  useEffect(() => {
    if (!resteOuvert) return
    // Les menus du modèle et de la vitesse sont peints dans <body> : y cliquer n'est pas sortir.
    const dehors = (event: PointerEvent): void => {
      const cible = event.target
      if (!(cible instanceof Element) || barreRef.current?.contains(cible)) return
      if (!cible.closest('.model-select-menu, .chat-vitesse-menu')) setResteOuvert(false)
    }
    const echap = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setResteOuvert(false)
    }
    document.addEventListener('pointerdown', dehors)
    document.addEventListener('keydown', echap)
    return () => {
      document.removeEventListener('pointerdown', dehors)
      document.removeEventListener('keydown', echap)
    }
  }, [resteOuvert])

  const modeleDuCatalogue = dansLeCatalogue(bindingEffectif, modelCatalog)
  const niveaux = (modeleDuCatalogue?.reasoningEfforts ?? []).filter((niveau) => niveau !== 'none')
  const effort =
    bindingEffectif?.reasoningEffort !== 'none' ? bindingEffectif?.reasoningEffort : undefined
  const titre = active ? active.title : texteFil('entete.nouvelle')

  // SANS conversation ouverte, le dossier est celui du PROCHAIN fil : il se choisit avant le premier
  // tour, sinon ce tour partirait dans le dépôt de repli.
  const cheminEffectif = dossierProjetAffiche || defaultWorkspace
  const surLePoste = !copieAffichee && estDossierPersonnel(cheminEffectif)
  // Un fil dans sa copie : la barre nomme le projet, la copie passe dans l'infobulle.
  const nomDuDossier = copieAffichee
    ? nomDeDossier(copieAffichee.projet)
    : surLePoste
      ? 'This computer'
      : cheminEffectif
        ? nomDeDossier(cheminEffectif)
        : 'Autowin OS'
  const titreDossier = copieAffichee
    ? texteFil('entete.dossierCopie', { ...copieAffichee })
    : dossierProjetAffiche
      ? texteFil(active ? 'entete.dossierAssigne' : 'entete.dossierProchainFil', {
          chemin: dossierProjetAffiche
        })
      : texteFil('entete.dossierRacine', {
          chemin: cheminEffectif ?? texteFil('entete.racineDepot')
        })

  return (
    <header className="barre-fil" ref={barreRef}>
      <button
        type="button"
        className="chat-liste-tel-btn"
        aria-label="Conversations"
        aria-expanded={listeTelOuverte}
        onClick={() => setListeTelOuverte((o) => !o)}
      >
        ☰
      </button>
      <div
        className="barre-fil-capsule"
        data-testid="chat-runtime-identity"
        data-reste={resteOuvert || undefined}
        ref={capsuleRef}
      >
        <div className="barre-fil-tete">
          <PastilleEnTete
            occupe={busy}
            messageCount={active ? (active.messageCount ?? active.messages?.length ?? 0) : 0}
            lastMessageRole={
              active
                ? (active.lastMessageRole ??
                  [...(active.messages ?? [])].reverse().find((m) => m.orientation !== true)?.role)
                : undefined
            }
            lastAssistantStatus={active?.lastAssistantStatus}
            asksUser={active?.lastAssistantAsksUser === true}
            tourEnCours={active?.hasStreamingTurn === true}
          />
          <InfoDuFil
            nom="fil"
            etiquette={
              // L'identifiant relie ce que l'agent écrit (« conv-12 ») au fil affiché. Un clic le copie ;
              // le retour passe par la couleur et l'infobulle, le texte ne bouge pas.
              <span
                className={`barre-fil-identifiant${
                  activeId && identifiantCopie === activeId ? ' is-copie' : ''
                }`}
                data-testid="chat-runtime-conv"
                role={activeId ? 'button' : undefined}
                tabIndex={activeId ? 0 : undefined}
                title={
                  activeId
                    ? texteFil(
                        identifiantCopie === activeId
                          ? 'entete.identifiantCopie'
                          : 'entete.identifiant',
                        { id: activeId }
                      )
                    : texteFil('entete.aucuneOuverte')
                }
                onClick={() => {
                  if (!activeId) return
                  const id = activeId
                  void navigator.clipboard
                    ?.writeText(id)
                    .then(() => setIdentifiantCopie(id))
                    .catch(() => undefined)
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' && event.key !== ' ') return
                  event.preventDefault()
                  event.currentTarget.click()
                }}
              >
                {activeId ?? texteFil('entete.aucune')}
              </span>
            }
          >
            <b className="barre-fil-valeur barre-fil-titre" data-testid="chat-titre" title={titre}>
              {titre}
            </b>
          </InfoDuFil>
        </div>

        {/* TROIS GROUPES EMBOÎTÉS, un par cran où « +N » les reprend (BarreDuFil.css). Place suffisante :
            ils n'ont pas de boîte à eux, leurs infos sont posées dans la capsule. */}
        <div className="barre-fil-reste est-cran-7">
          <InfoDuFil
            nom="modele"
            icone={['modele', '✨']}
            etiquette={texteFil('entete.etiquette.modele')}
            cede={7}
          >
            {/* Le choix ne vaut QUE pour cette conversation. Menu ouvert VERS LE BAS : vers le haut, il
                sortirait de la fenêtre. */}
            <OrchestratorModelSelector
              controlRef={selecteurModeleRef}
              busy={busy}
              catalogLoaded={modelCatalogLoaded}
              models={modelCatalog}
              statuses={providerStatuses}
              binding={bindingEffectif}
              pending={modelChangePending}
              error={modelChangeError}
              onSelect={(option) => void changerModeleDuFil(option)}
              sousAgents={{
                binding: modeleSousAgentsDuFil,
                chatLabel: libelleChat,
                onSelect: (option) => void changerModeleSousAgentsDuFil(option)
              }}
              comptes={comptesDeConversation}
              comptesGemini
              fil={activeId}
              ouverture="bas"
              nomSeul
            />
          </InfoDuFil>
          {(effort || niveaux.length > 0) && (
            <InfoDuFil
              nom="effort"
              icone={['effort', '🔥']}
              etiquette={texteFil('entete.etiquette.effort')}
              cede={7}
              data-testid="chat-effort"
            >
              <b className="barre-fil-valeur">
                {effort ? effortLabel(effort) : texteFil('entete.effortParDefaut')}
              </b>
              {modeleDuCatalogue && (
                <JaugeEffort
                  efforts={niveaux}
                  effort={effort}
                  verrou={
                    busy || modelChangePending
                      ? traduireChatPanneaux('selecteur.verrouille', langueCourante())
                      : undefined
                  }
                  onChoisir={(niveau) =>
                    void changerModeleDuFil({
                      ...optionDuCatalogue(modeleDuCatalogue),
                      reasoningEffort: niveau
                    })
                  }
                />
              )}
            </InfoDuFil>
          )}
          <div className="barre-fil-reste est-cran-6">
            <div className="barre-fil-reste est-cran-5">
              {isActive && bindingEffectif && (
                <InfoDuFil
                  nom="vitesse"
                  icone={['vitesse', '🚀']}
                  etiquette={texteFil('entete.etiquette.vitesse')}
                  cede={5}
                >
                  <ModeFastDuFil
                    key={JSON.stringify([
                      activeId,
                      bindingEffectif.provider,
                      bindingEffectif.model,
                      comptesDeConversation?.selectedId,
                      comptesDeConversation?.activeId
                    ])}
                    binding={bindingEffectif}
                    models={modelCatalog}
                    statuses={providerStatuses}
                    comptes={comptesDeConversation}
                    compteEpingle={active?.claudeAccountId}
                    changement={!modelCatalogLoaded || modelChangePending}
                  />
                </InfoDuFil>
              )}
              {rappelSousAgents && (
                <InfoDuFil
                  nom="sous-agents"
                  icone={['jarvis', '🤖']}
                  etiquette={
                    <TexteAmple
                      ample={texteFil('entete.etiquette.sousAgents')}
                      serre={texteFil('entete.etiquette.sousAgents.serre')}
                    />
                  }
                  cede={5}
                >
                  <button
                    type="button"
                    className="barre-fil-valeur"
                    data-testid="chat-runtime-sous-agents"
                    title={rappelSousAgents.titre}
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.stopPropagation()
                      selecteurModeleRef.current?.ouvrir('sous-agents')
                    }}
                  >
                    <TexteAmple ample={rappelSousAgents.texte} serre={rappelSousAgents.serre} />
                  </button>
                </InfoDuFil>
              )}
              {bindingEffectif && (
                <CompteDuFil
                  fil={activeId}
                  fournisseur={bindingEffectif.provider}
                  choisi={comptesDeConversation?.selectedId}
                  comptes={comptesDeConversation?.accounts}
                  cede={5}
                />
              )}
            </div>
            <div className={`barre-fil-duo est-lieu${gitBranch ? ' est-double' : ''}`}>
              <InfoDuFil
                nom="dossier"
                icone={surLePoste ? ['ordinateur', '💻'] : ['dossier', '📁']}
                etiquette={texteFil('entete.etiquette.dossier')}
                cede={6}
              >
                <button
                  type="button"
                  title={texteFil('entete.dossier.titre', { titre: titreDossier })}
                  aria-label={titreDossier}
                  className="barre-fil-valeur"
                  data-testid="chat-project-dot"
                  onClick={(event) => {
                    setConvFolderMenu({
                      conv: active ?? null,
                      ...ancreSousLaBarre(event.currentTarget),
                      // La barre du haut PARLE du répertoire de travail : elle n'ouvre donc que
                      // celui-là, jamais le classement.
                      mode: 'dossier'
                    })
                  }}
                >
                  {nomDuDossier}
                </button>
              </InfoDuFil>
              {gitBranch && (
                <InfoDuFil
                  nom="branche"
                  icone={['branche', '🌿']}
                  etiquette={texteFil('entete.etiquette.branche')}
                  cede={6}
                >
                  {copieAffichee ? (
                    // La branche se change dans le dossier principal, pas depuis la copie : sans menu.
                    <b
                      className="barre-fil-valeur"
                      data-testid="chat-git-branch"
                      title={texteFil('entete.copieDuFil.titre', {
                        projet: copieAffichee.projet,
                        branche: gitBranch
                      })}
                    >
                      {gitBranch}
                    </b>
                  ) : (
                    <button
                      type="button"
                      className="barre-fil-valeur"
                      data-testid="chat-git-branch"
                      title={texteFil('entete.branche.titre', { branche: gitBranch })}
                      onClick={(event) => {
                        setBrancheMenu({
                          ...ancreSousLaBarre(event.currentTarget),
                          branches: null
                        })
                        void window.api
                          .getGitBranches?.(gitCwd)
                          .then((liste) =>
                            setBrancheMenu((m) => (m ? { ...m, branches: liste ?? [] } : m))
                          )
                          .catch(() => setBrancheMenu((m) => (m ? { ...m, branches: [] } : m)))
                      }}
                    >
                      {gitBranch}
                    </button>
                  )}
                </InfoDuFil>
              )}
            </div>
          </div>
        </div>

        <div className={`barre-fil-duo est-consommation${jaugeCourante ? ' est-double' : ''}`}>
          <ConversationCostIndicator conversationId={activeId ?? undefined} busy={busy} />
          <ContexteDuFil
            ratio={jaugeCourante?.ratio}
            title={titreDeLaJauge}
            panelNode={(() => {
              const j = jaugeCourante
              if (!j) return undefined
              const statique = activeId != null ? contextesStatiques[activeId] : undefined
              return (
                <ContextGaugeDetail
                  gauge={j}
                  contexte={
                    statique ? composerContexte(statique, j.used, j.limit, j.mesureLe) : undefined
                  }
                  busy={busy}
                  onCompact={activeId != null ? () => void send(COMPACT_REQUEST) : undefined}
                />
              )
            })()}
          />
        </div>

        <button
          type="button"
          className="barre-fil-plus"
          data-testid="chat-infos-cachees"
          aria-expanded={resteOuvert}
          aria-label={texteFil('entete.reste', { n: infosCachees })}
          title={texteFil('entete.reste', { n: infosCachees })}
          onClick={() => setResteOuvert((o) => !o)}
        >
          +{infosCachees}
        </button>
        <div className="barre-fil-boutons">
          <BoutonNavigateur
            conversationId={activeId}
            ouvert={navigateurOuvert}
            nonVus={pagesNonVues}
            onBasculer={basculerNavigateur}
          />
          <BoutonBureauxCaches
            ouvert={bureauxOuverts}
            nonVus={bureauxNonVus}
            onBasculer={() => setPanneaux((ouverts) => basculerBureauxDans(ouverts, placePanneau))}
          />
          <BoutonDetails
            ouvert={showRuns}
            libelle={texteFil('entete.details')}
            titre={texteFil('entete.details.titre')}
            runsOuverts={openRunsCount}
            onBasculer={() => setShowRuns((v) => !v)}
          />
        </div>
      </div>
    </header>
  )
}
