import { useEffect, useRef, useState } from 'react'
import { FilsDuVolet, RailDesConversations, type Volet } from './VoletConversations'
import type { CibleVolet } from './volet-conversations'
import { VueMesuree } from './VueMesuree'
import { texteFil, texteDeLaSituation, LIBELLE_FILTRE_STATUT } from './chat-view-outils'
import { LigneLimiteDeModele } from './LigneLimiteDeModele'
import { traduireChatFilsEtLots } from '../textes-ecrans/chat-fils-et-lots'
import { langueCourante } from '../langue'
import { ConvListeProgressive } from './ConvListeProgressive'
import {
  libelleDensite,
  densiteSuivante,
  traitsDensite,
  type RuntimeModel,
  type OrchestratorModelOption
} from './chat-view-model'
import type { ConversationSearchHit } from './conversation-search'
import {
  choisirCollegue,
  ouvrirChezLeCollegue,
  useAfficheALEcran,
  useCollegueChoisi,
  useRelectureDesCollegues
} from './chat-collegue-choisi'
import { couleurDePersonne } from './couleur-de-personne'
import { DemandesRecues } from './EquipeDemandes'
import { dateCourte, useDemandesRecues } from './equipe-demandes'
import { ChoixDuCollegue, type PersonneAChoisir } from './ChoixDuCollegue'
import { ListeDUnCollegue } from './ListeDUnCollegue'
import { useTextesEquipe } from '../textes-ecrans/equipe'
import type { Conv } from './chat-view-types'
import type { CoupureParLimiteDeModele, SituationDeReprise } from '../../../shared/reprise-quota'
import type { FilsDesCollegues, QuotaDuPoste } from '../../../shared/fils-partages'
import './chat-demandes-recues.css'

/** « quota 5 h : 62 % restant, recharge à 15:40 », ou rien sans quota. */
function texteDuQuota(quota: QuotaDuPoste | undefined): string | null {
  if (!quota) return null
  const valeurs = { fenetre: quota.fenetre, n: quota.restant }
  if (!quota.recharge) return texteFil('collegues.quota', valeurs)
  const heure = new Date(quota.recharge).toLocaleTimeString(langueCourante(), {
    hour: '2-digit',
    minute: '2-digit'
  })
  return texteFil('collegues.quota.recharge', { ...valeurs, heure })
}

/**
 * « Moi », puis une ligne par collègue qui partage au moins un fil, avec son quota. Sa
 * couleur suit son rang dans le partage, AVANT ce tri : un collègue qui coupe le sien ne fait pas
 * changer de couleur ceux qui suivent.
 */
function personnesDuPartage(donnees: FilsDesCollegues | null): PersonneAChoisir[] {
  const collegues = (donnees?.collegues ?? []).flatMap((c, rang): PersonneAChoisir[] => {
    if (c.fils.length === 0) return []
    const plusRecente = c.fils.reduce((a, b) =>
      Date.parse(b.derniereActivite) > Date.parse(a.derniereActivite) ? b : a
    )
    const nombre = texteFil(c.fils.length === 1 ? 'collegues.fil' : 'collegues.fils', {
      n: c.fils.length
    })
    const activite = texteFil('collegues.activite', {
      date: dateCourte(plusRecente.derniereActivite)
    })
    return [
      {
        cle: c.compte,
        nom: c.nom,
        couleur: couleurDePersonne(rang),
        titre: [nombre, activite, texteDuQuota(c.quota)].filter(Boolean).join(' · '),
        ...(c.quota ? { quota: c.quota } : {}),
        testid: `chat-collegue-${c.compte}`
      }
    ]
  })
  if (collegues.length === 0) return []
  const moi = texteFil('collegues.moi')
  return [
    {
      cle: null,
      nom: moi,
      couleur: 'var(--accent)',
      titre: texteDuQuota(donnees?.quota) ?? moi,
      ...(donnees?.quota ? { quota: donnees.quota } : {}),
      testid: 'chat-collegue-moi'
    },
    ...collegues
  ]
}

/**
 * Les demandes des collègues en attente de mon accord, en tête de la liste (la section de
 * `EquipeDemandes.tsx`, telle quelle : rien quand il n'y a rien à traiter). Ouvrir le fil visé par
 * une demande ramène la liste sur « Moi », où il est.
 */
function DemandesRecuesEnTete(): React.JSX.Element {
  const { t } = useTextesEquipe()
  const recues = useDemandesRecues()
  const ouvrirLeFilVise = (conversationId: string): void => {
    choisirCollegue(null)
    window.dispatchEvent(new CustomEvent('autowin:open-conversation', { detail: conversationId }))
  }
  return (
    <div className="chat-demandes-recues">
      <DemandesRecues etat={recues.etat} poser={recues.poser} t={t} onOuvrirFil={ouvrirLeFilVise} />
    </div>
  )
}

/** Le panneau gauche : recherche, nouveau fil, liste des conversations (ou sélection groupée) et pied de liste. */
export function PanneauDesConversations({
  volet,
  activeId,
  cleRepriseQuota,
  convDensity,
  conversationHits,
  conversationsPaneWidth,
  convQuery,
  convs,
  convsCoupeesParQuota,
  convSelectionMode,
  convStatusFilter,
  convViewMode,
  coupuresParModele,
  fermerToutesFenetresMosaique,
  importerFil,
  envoyerFilAUnCollegue,
  importerChezMoi,
  lignesAffichables,
  marquerInactive,
  modelCatalog,
  mosaicIds,
  mosaicIdsRef,
  newConv,
  nouvelleFenetreMosaique,
  ouvrirDansMosaique,
  quitterModeSelection,
  rendreLignesListe,
  reprendreConversationsCoupeesParQuota,
  reprendreSurUnAutreModele,
  repriseQuotaMasqueePour,
  repriseQuotaNotice,
  selectedConvIds,
  setBulkDeleteAsking,
  setConvDensity,
  setConvFolderMenu,
  setConvQuery,
  setConvStatusFilter,
  setConvViewMode,
  setListeTelOuverte,
  setRepriseQuotaMasqueePour,
  setSaisieCategorie,
  signalerFils,
  situationsDeLaReprise
}: {
  volet?: Volet
  activeId: string | null
  cleRepriseQuota: string
  convDensity: 'compact' | 'normal' | 'detail'
  conversationHits: ConversationSearchHit<Conv>[]
  conversationsPaneWidth: number
  convQuery: string
  convs: Conv[]
  convsCoupeesParQuota: Conv[]
  convSelectionMode: boolean
  convStatusFilter: 'toutes' | 'actives' | 'inactives'
  convViewMode: 'list' | 'mosaic'
  coupuresParModele: CoupureParLimiteDeModele[]
  fermerToutesFenetresMosaique: () => void
  /** Absent : pas de bouton d'import dans le pied de liste. */
  importerFil?: () => Promise<void>
  /** Un collègue choisi : le bouton d'import dépose le fil exporté dans SA liste, sans son accord. */
  envoyerFilAUnCollegue?: (compte: string, nom: string) => Promise<void>
  /** « Importer chez moi » au menu ⋮ du fil d'un collègue : son fil copié dans MA liste. */
  importerChezMoi?: (compte: string, conversationId: string, nom: string) => Promise<void>
  lignesAffichables: number
  marquerInactive: (conversationId: string, on: boolean) => Promise<void>
  modelCatalog: RuntimeModel[]
  mosaicIds: string[]
  mosaicIdsRef: React.RefObject<string[]>
  newConv: () => void
  nouvelleFenetreMosaique: (brouillon?: string | undefined) => Promise<void>
  ouvrirDansMosaique: (id: string) => Promise<void>
  quitterModeSelection: () => void
  rendreLignesListe: (dessinees: number) => React.JSX.Element[]
  reprendreConversationsCoupeesParQuota: () => void
  reprendreSurUnAutreModele: (
    ids: readonly string[],
    option: OrchestratorModelOption
  ) => Promise<void>
  repriseQuotaMasqueePour: string | null
  repriseQuotaNotice: string | null
  selectedConvIds: ReadonlySet<string>
  setBulkDeleteAsking: React.Dispatch<React.SetStateAction<boolean>>
  setConvDensity: React.Dispatch<React.SetStateAction<'compact' | 'normal' | 'detail'>>
  setConvFolderMenu: React.Dispatch<
    React.SetStateAction<{
      conv: Conv | null
      ids?: string[] | undefined
      top: number
      left: number
      mode: 'dossier' | 'categorie'
    } | null>
  >
  setConvQuery: React.Dispatch<React.SetStateAction<string>>
  setConvStatusFilter: React.Dispatch<React.SetStateAction<'toutes' | 'actives' | 'inactives'>>
  setConvViewMode: React.Dispatch<React.SetStateAction<'list' | 'mosaic'>>
  setListeTelOuverte: React.Dispatch<React.SetStateAction<boolean>>
  setRepriseQuotaMasqueePour: React.Dispatch<React.SetStateAction<string | null>>
  setSaisieCategorie: React.Dispatch<React.SetStateAction<string | null>>
  signalerFils: (ids: readonly string[]) => void
  situationsDeLaReprise: SituationDeReprise[]
}): React.JSX.Element {
  // Le partage se relit tant que la liste est à l'écran : la vue du chat cachée la sort de l'écran.
  const refPanneau = useRef<HTMLElement>(null)
  useRelectureDesCollegues(useAfficheALEcran(refPanneau))
  const { donnees, luA, compte, selection } = useCollegueChoisi()
  const personnes = personnesDuPartage(donnees)
  // Le collègue choisi, s'il partage encore un fil ; sinon « Moi ».
  const collegue = donnees?.collegues.find((c) => c.compte === compte && c.fils.length > 0) ?? null
  const nouveauChezLui = Boolean(
    collegue && selection?.nouveau && selection.compte === collegue.compte
  )
  const [cible, setCible] = useState<CibleVolet>('classement')
  const declencheur = useRef<HTMLButtonElement | null>(null)
  const champ = useRef<HTMLInputElement>(null)
  const ouvert = volet?.ouvert ?? false
  const projet = typeof cible === 'object' && !collegue ? cible : null
  const parEtat = volet && !collegue && cible !== 'classement'
  const titre =
    collegue?.nom ??
    projet?.label ??
    texteFil(
      cible === 'classement'
        ? 'volet.classement'
        : cible === 'en-cours'
          ? 'etat.enCours'
          : 'volet.tous'
    )
  const nombre =
    collegue?.fils.length ??
    (projet
      ? (volet?.index.projets.find((p) => p.key === projet.key)?.total ?? 0)
      : cible === 'en-cours'
        ? volet?.index.enCours
        : volet?.index.visibles.length)

  function fermer(): void {
    setListeTelOuverte(false)
    declencheur.current?.focus()
  }
  function choisir(vue: CibleVolet, bouton: HTMLButtonElement): void {
    if (ouvert && bouton === declencheur.current) {
      fermer()
      return
    }
    if (vue !== 'classement' && compte) choisirCollegue(null)
    declencheur.current = bouton
    setCible(vue)
    setConvQuery('')
    setListeTelOuverte(true)
  }
  function nouveau(dansProjet: boolean): void {
    setListeTelOuverte(false)
    if (dansProjet && collegue) {
      ouvrirChezLeCollegue({ compte: collegue.compte, conversationId: null, nouveau: true })
      return
    }
    if (compte) choisirCollegue(null)
    // Une catégorie est un libellé de classement, jamais un chemin de travail.
    if (dansProjet && projet?.kind === 'dossier') volet?.choisirDossier(projet.key)
    if (convViewMode === 'mosaic') void nouvelleFenetreMosaique()
    else newConv()
  }
  useEffect(() => {
    if (!ouvert || !declencheur.current) return
    champ.current?.focus()
  }, [ouvert, cible])
  useEffect(() => {
    if (!ouvert) return
    const echap = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      if (event.target instanceof Element && event.target.closest('[role="dialog"], [role="menu"]'))
        return
      if (document.querySelector('.conv-menu-pop')) return
      setListeTelOuverte(false)
      declencheur.current?.focus()
    }
    window.addEventListener('keydown', echap)
    return () => window.removeEventListener('keydown', echap)
  }, [ouvert, setListeTelOuverte])
  return (
    <VueMesuree id="chat-liste">
      {volet && (
        <RailDesConversations
          index={volet.index}
          cible={ouvert ? cible : null}
          choisir={choisir}
          nouveau={() => nouveau(false)}
        />
      )}
      {ouvert && (
        <button
          type="button"
          className="volet-voile"
          tabIndex={-1}
          aria-label={texteFil('volet.fermer')}
          onClick={fermer}
        />
      )}
      <aside
        ref={refPanneau}
        id="volet-conversations"
        data-ouvert={ouvert}
        onClick={(event) => {
          if (
            (collegue || convViewMode === 'mosaic') &&
            (event.target as Element).closest('.conv-pick')
          )
            setListeTelOuverte(false)
        }}
        className="lisere-dessus conv-pane"
        aria-label="Conversations"
        data-view-mode={convViewMode}
        data-density={convDensity}
        // Une RECHERCHE en cours re-montre la ligne d'identifiant meme en cran serre : taper « 171 »
        // doit continuer de prouver qu'on a trouve la bonne conversation (lecon du 2026-09-03).
        data-recherche={convQuery.trim() ? 'oui' : undefined}
        style={{ width: `${conversationsPaneWidth}px` }}
      >
        <div className="volet-entete">
          <strong title={titre}>{titre}</strong>
          {nombre !== undefined && (
            <span>{texteFil(nombre === 1 ? 'volet.fil' : 'volet.fils', { n: nombre })}</span>
          )}
          {projet?.kind === 'dossier' && (
            <button
              type="button"
              className="volet-creer"
              onClick={() => nouveau(true)}
              title={texteFil('liste.nouveau.titre')}
              aria-label={texteFil('liste.nouveau')}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 5v14M5 12h14" />
              </svg>
              {texteFil('volet.creer')}
            </button>
          )}
          <button
            type="button"
            className="conv-pane-fermer-tel"
            aria-label={texteFil('volet.fermer')}
            onClick={fermer}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="m6 6 12 12M6 18 18 6" />
            </svg>
          </button>
        </div>
        {convViewMode === 'mosaic' && mosaicIds.length > 0 && (
          <div className="conv-head">
            <button
              type="button"
              className="conv-mosaic-close-all"
              data-testid="conv-mosaic-close-all"
              title={texteFil('mosaique.fermerTout.titre')}
              aria-label={texteFil('mosaique.fermerTout.titre')}
              onClick={fermerToutesFenetresMosaique}
            >
              {texteFil('mosaique.fermerTout')}
            </button>
          </div>
        )}
        {/* Les demandes reçues passent avant tout : elles attendent une réponse. */}
        <DemandesRecuesEnTete />
        {/* LES COLLÈGUES, JUSTE AU-DESSUS DE LA RECHERCHE : un menu, « Moi » d'office, puis chaque
            collègue qui partage un fil, avec la jauge de son quota. Un collègue choisi, la
            liste montre SES fils et la recherche filtre dedans. Aucun collègue, ou preload sans le
            canal : rien. */}
        {personnes.length > 0 && (
          <div className="chat-collegues">
            <ChoixDuCollegue
              aria={texteFil('collegues.aria')}
              ariaBarre={texteFil('collegues.choix', {
                nom: collegue?.nom ?? texteFil('collegues.moi')
              })}
              testid="chat-collegues"
              maintenant={luA ?? 0}
              choisie={collegue?.compte ?? null}
              onChoisir={choisirCollegue}
              personnes={personnes}
            />
          </div>
        )}
        <div className="conv-search">
          <span aria-hidden="true">⌕</span>
          <input
            ref={champ}
            value={convQuery}
            onChange={(event) => setConvQuery(event.target.value)}
            placeholder={
              projet
                ? texteFil('volet.filtrer', { projet: projet.label })
                : texteFil('liste.recherche')
            }
            aria-label={texteFil('liste.recherche.aria')}
          />
          {convQuery && (
            <button onClick={() => setConvQuery('')} title={texteFil('liste.recherche.effacer')}>
              ×
            </button>
          )}
        </div>
        {/* En classement et chez un collègue, la création reste hors de la liste qui défile. */}
        {!parEtat && (
          <button
            className={`conv-new-row${collegue ? ' chez-collegue' : ''}${
              (collegue ? nouveauChezLui : convViewMode !== 'mosaic' && activeId === null)
                ? ' active'
                : ''
            }`}
            onClick={() => nouveau(true)}
            title={
              collegue
                ? texteFil('collegues.nouveau.titre', { nom: collegue.nom })
                : texteFil('liste.nouveau.titre')
            }
            aria-current={(collegue ? nouveauChezLui : activeId === null) ? 'page' : undefined}
          >
            <span className="conv-new-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" focusable="false">
                <path d="M12 5v14M5 12h14" />
              </svg>
            </span>
            <span className="conv-new-title">
              {collegue
                ? texteFil('collegues.nouveau', { nom: collegue.nom })
                : texteFil('liste.nouveau')}
            </span>
          </button>
        )}
        {/*
          La barre n'existe QUE pendant une sélection en cours : hors de ce moment elle n'offrait
          qu'un bouton « Sélectionner » vu toute la journée pour un geste rare. L'entrée est
          désormais dans le menu contextuel d'une conversation, au-dessus de « Supprimer ».
        */}
        {convSelectionMode && convViewMode !== 'mosaic' && (
          <div className="conv-bulk-bar">
            <button type="button" className="conv-date-sort" onClick={() => quitterModeSelection()}>
              {texteFil('selection.annuler')}
            </button>
            {(() => {
              // Si TOUT le lot est déjà inactif, le geste utile est l'inverse.
              const lot = convs.filter((c) => selectedConvIds.has(c.id))
              const toutInactif = lot.length > 0 && lot.every((c) => c.inactive)
              return (
                <button
                  type="button"
                  className="conv-date-sort"
                  data-testid="conv-bulk-inactive"
                  disabled={selectedConvIds.size === 0}
                  onClick={() => {
                    const ids = [...selectedConvIds]
                    quitterModeSelection()
                    void (async () => {
                      for (const id of ids) await marquerInactive(id, !toutInactif)
                    })()
                  }}
                >
                  {toutInactif ? texteFil('liste.desarchiver') : texteFil('liste.archiver')}
                </button>
              )
            })()}
            <button
              type="button"
              className="conv-date-sort"
              data-testid="conv-bulk-category"
              disabled={selectedConvIds.size === 0}
              onClick={(event) => {
                const r = event.currentTarget.getBoundingClientRect()
                setSaisieCategorie(null)
                setConvFolderMenu({
                  conv: null,
                  ids: [...selectedConvIds],
                  top: r.bottom + 4,
                  left: r.left,
                  mode: 'categorie'
                })
              }}
            >
              {texteFil('liste.rangerCategorie')}
            </button>
            <button
              type="button"
              className="conv-date-sort"
              data-testid="conv-bulk-signaler"
              disabled={selectedConvIds.size === 0}
              title={texteFil('selection.signaler.titre')}
              onClick={() => {
                const ids = [...selectedConvIds]
                quitterModeSelection()
                signalerFils(ids)
              }}
            >
              {texteFil('selection.signaler', { n: selectedConvIds.size })}
            </button>
            <button
              type="button"
              className="conv-date-sort conv-bulk-del"
              disabled={selectedConvIds.size === 0}
              onClick={() => setBulkDeleteAsking(true)}
            >
              {texteFil('selection.supprimer', { n: selectedConvIds.size })}
            </button>
          </div>
        )}
        {/* MASQUE quand rien n'est coupe : un bouton « 0 » vu toute la journee devient du decor.
            La notice garde le bloc ouvert quelques secondes apres le clic : tous les fils repris
            passent occupes d'un coup et sortent de la liste des coupes, le clic resterait sinon
            sans accuse de reception. */}
        {(convsCoupeesParQuota.length > 0 || coupuresParModele.length > 0 || repriseQuotaNotice) &&
          repriseQuotaMasqueePour !== cleRepriseQuota && (
            <div className="conv-reprise-quota" data-testid="conv-reprise-quota">
              <button
                type="button"
                className="conv-reprise-quota-fermer"
                data-testid="conv-reprise-quota-fermer"
                aria-label={texteFil('quota.masquer')}
                title={texteFil('quota.masquer.titre')}
                onClick={() => setRepriseQuotaMasqueePour(cleRepriseQuota)}
              >
                ×
              </button>
              {/* Le BOUTON lui-meme ne s'affiche que s'il a quelque chose a reprendre : apres une
                reprise, la notice reste seule quelques secondes, sans un « (0) » qui n'offre
                rien a cliquer. */}
              {convsCoupeesParQuota.length > 0 ? (
                <button
                  type="button"
                  className="conv-date-sort"
                  data-testid="conv-reprise-quota-bouton"
                  onClick={reprendreConversationsCoupeesParQuota}
                  title={texteFil('quota.reprendre.titre')}
                >
                  {texteFil('quota.reprendre', { n: convsCoupeesParQuota.length })}
                </button>
              ) : null}
              {situationsDeLaReprise.map((situation) => (
                <span
                  key={`${situation.etat}:${situation.etat === 'manuelle' ? situation.raison : ''}`}
                  className="conv-auto-notice"
                  data-testid="conv-reprise-quota-etat"
                >
                  {texteDeLaSituation(situation)}
                </span>
              ))}
              {/* La limite d'UN modèle : le bouton du dessus la reprendrait sur le même modèle, qui
                refuserait encore. Sa ligne propose un autre modèle, au clic seulement. */}
              {coupuresParModele.map((coupure) => (
                <LigneLimiteDeModele
                  key={coupure.modele}
                  coupure={coupure}
                  models={modelCatalog}
                  onReprendre={(ids, option) => void reprendreSurUnAutreModele(ids, option)}
                />
              ))}
              {repriseQuotaNotice ? (
                <span className="conv-auto-notice" data-testid="conv-reprise-quota-notice">
                  {repriseQuotaNotice}
                </span>
              ) : null}
            </div>
          )}
        {/* fix-ok: cause mesurée — chaque tranche relançait tout ChatView, un rendu du chat par tranche pendant le
              déroulé (ChatView.gel-liste-detail.test.tsx). L'état du déroulé vit dans ConvListeProgressive,
              qui porte aussi la zone `.conv-list`. */}
        {collegue ? (
          // SES fils, à la place des miens, dans mes groupes et mes lignes. Un clic pose la
          // sélection que la colonne principale lit.
          <ListeDUnCollegue
            collegue={collegue}
            convQuery={convQuery}
            selection={selection}
            {...(importerChezMoi ? { importerChezMoi } : {})}
          />
        ) : parEtat ? (
          <FilsDuVolet
            key={JSON.stringify([
              typeof cible === 'object' ? cible.key : cible,
              !!convQuery.trim()
            ])}
            cible={cible}
            volet={volet}
            recherche={convQuery.trim() ? conversationHits : null}
          />
        ) : (
          <ConvListeProgressive total={lignesAffichables} rendre={rendreLignesListe}>
            {convs.length === 0 && (
              <div className="c-faint" style={{ fontSize: 12, padding: 'var(--s2)' }}>
                {texteFil('liste.vide')}
              </div>
            )}
            {convs.length > 0 && conversationHits.length === 0 && (
              <div className="conv-search-empty">{texteFil('liste.aucunResultat')}</div>
            )}
          </ConvListeProgressive>
        )}
        {/* PIED DE LISTE (demande du 2026-09-23) : filtre de statut, densite et mosaique
            vivent ici, plus dans l'en-tete. */}
        <div className="conv-foot" data-testid="conv-foot">
          <button
            type="button"
            className="conv-status-filter"
            data-testid="conv-status-filter"
            data-filter={convStatusFilter}
            title={texteFil('liste.filtre.titre', {
              statut: texteFil(LIBELLE_FILTRE_STATUT[convStatusFilter])
            })}
            aria-label={texteFil('liste.filtre.aria', {
              statut: texteFil(LIBELLE_FILTRE_STATUT[convStatusFilter])
            })}
            onClick={() =>
              setConvStatusFilter((f) =>
                f === 'toutes' ? 'actives' : f === 'actives' ? 'inactives' : 'toutes'
              )
            }
          >
            {/* Icone et libelles du pied : MASQUES par defaut (ChatView.css), montres par le
                theme qui les dessine (Nebuleuse de verre, capsule D2-6 choisie). */}
            {convStatusFilter === 'toutes' && (
              <svg
                className="conv-foot-icone"
                viewBox="0 0 24 24"
                aria-hidden="true"
                focusable="false"
              >
                <path d="M4 5h16l-6 7v6l-4 2v-8z" />
              </svg>
            )}
            {convStatusFilter === 'toutes'
              ? texteFil('liste.filtre.toutes')
              : convStatusFilter === 'actives'
                ? texteFil('liste.filtre.activesPied')
                : texteFil('liste.filtre.archiveesPied')}
          </button>
          <span className="conv-foot-spacer" />
          {/* Le fil (et son plan de lots) qu'un collègue a exporté : il s'ouvre ici, prêt à reprendre.
              Un collègue choisi : le fil exporté part dans SA liste, importé chez lui sans son accord. */}
          {(collegue ? envoyerFilAUnCollegue : importerFil) && (
            <button
              type="button"
              className="conv-density-toggle"
              data-testid="conv-importer-fil"
              data-chez={collegue?.compte}
              title={
                collegue
                  ? traduireChatFilsEtLots('envoi.bouton.titre', langueCourante(), {
                      nom: collegue.nom
                    })
                  : traduireChatFilsEtLots('import.bouton.titre', langueCourante())
              }
              aria-label={
                collegue
                  ? traduireChatFilsEtLots('envoi.bouton.aria', langueCourante(), {
                      nom: collegue.nom
                    })
                  : traduireChatFilsEtLots('import.bouton.aria', langueCourante())
              }
              onClick={() =>
                void (collegue
                  ? envoyerFilAUnCollegue?.(collegue.compte, collegue.nom)
                  : importerFil?.())
              }
            >
              <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                <path
                  d="M8 2v8M4.5 6.5 8 10l3.5-3.5M3 13h10"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                />
              </svg>
            </button>
          )}
          <button
            type="button"
            className="conv-density-toggle"
            data-testid="conv-density-toggle"
            data-density={convDensity}
            title={texteFil('densite.titre', {
              densite: libelleDensite(convDensity),
              suivante: libelleDensite(densiteSuivante(convDensity))
            })}
            aria-label={texteFil('densite.aria', { densite: libelleDensite(convDensity) })}
            onClick={() => setConvDensity(densiteSuivante(convDensity))}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
              {traitsDensite(convDensity).map((y) => (
                <rect key={y} x="2" y={y} width="12" height="1.5" rx="0.75" />
              ))}
            </svg>
            <span className="conv-foot-libelle">{libelleDensite(convDensity)}</span>
          </button>
          <button
            type="button"
            className="conv-view-toggle"
            data-testid="conv-view-toggle"
            role="switch"
            aria-checked={convViewMode === 'mosaic'}
            aria-label={texteFil('vue.mosaique.aria')}
            title={
              convViewMode === 'mosaic'
                ? texteFil('vue.revenirListe')
                : texteFil('vue.passerMosaique')
            }
            onClick={() => {
              if (convViewMode === 'mosaic') {
                setConvViewMode('list')
                return
              }
              setConvViewMode('mosaic')
              // La mosaique s'ouvre SUR ce qu'on regardait. Sans cette reprise, la bascule
              // laissait la moitie droite VIDE alors qu'une conversation etait ouverte juste
              // avant le clic (demande du 2026-09-17). On ne sert QUE la mosaique vide : si
              // des fenetres sont deja ouvertes, l'utilisateur a deja choisi son plan de
              // travail, et « Tout fermer » doit rester une mosaique vide.
              if (mosaicIdsRef.current.length === 0 && activeId) void ouvrirDansMosaique(activeId)
            }}
          >
            <svg
              className="conv-foot-icone"
              viewBox="0 0 16 16"
              aria-hidden="true"
              focusable="false"
            >
              <rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1" />
              <rect x="9" y="2.5" width="4.5" height="4.5" rx="1" />
              <rect x="2.5" y="9" width="4.5" height="4.5" rx="1" />
              <rect x="9" y="9" width="4.5" height="4.5" rx="1" />
            </svg>
            {/* « Chat » s'écrit pareil en anglais. */}
            <span className="conv-foot-libelle">
              {convViewMode === 'mosaic' ? texteFil('vue.mosaique') : 'Chat'}
            </span>
            <span className="conv-view-toggle-knob" aria-hidden="true" />
          </button>
        </div>
      </aside>
    </VueMesuree>
  )
}
