/**
 * LE FIL D'UN COLLÈGUE, OUVERT DANS LA COLONNE PRINCIPALE DU CHAT. La liste des fils (rangée des
 * collègues, `chat-collegue-choisi.ts`) pose une sélection : un de ses fils, ou « Nouveau fil chez
 * <nom> ». Ce fichier la montre à la place de ma conversation, avec les PIÈCES DE MON CHAT :
 * l'utilisateur veut exactement le même chat partout, pas un chat à part (2026-12-10). Même barre du
 * haut (`BarreDuFil`, avec le nom du collègue), mêmes lignes de message (`ChatMessageRow` : bulles,
 * tableaux, schémas, pages), relues toutes les 10 s, mes demandes à ce fil en bulles à leur suite
 * avec leur état, et en bas la même saisie (`ChatComposer`), avec la barre de quota et la rangée
 * d'outils, qui dépose une DEMANDE chez lui.
 *
 * Le fil vient d'un autre poste : il est revalidé ici (`filLisible`) et n'apporte que du texte. Les
 * gestes qui modifieraient SON fil (modifier, revenir, bifurquer, répondre à une question) n'ont pas
 * de rappel : leurs boutons ne s'affichent pas. Seuls son modèle (sélecteur de l'en-tête) et son
 * compte Claude (puces de la fenêtre de quota) se règlent d'ici, chez lui, sans lui demander
 * (`reglage-du-fil-collegue.ts`).
 *
 * Ma conversation n'est pas démontée sous le fil du collègue : la feuille du chat la masque
 * (`ChatView.css`, `.chat-layout:has(> .fil-collegue)`), comme sous le navigateur en plein cadre, et
 * elle garde son brouillon et sa position.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { EnvoiSuivi } from '../../../main/board/demandes-entre-postes'
import {
  filLisible,
  type CibleDeLaDemande,
  type FilDeLIndex,
  type FilPartage,
  type MessagePartage,
  type ProjetDuFilPartage,
  type ReglagesDuPoste
} from '../../../shared/fils-partages'
import { useTextesEquipe } from '../textes-ecrans/equipe'
import { convDuFilDuCollegue, planDuCollegue } from './lots-chez-le-collegue'
import { BandeauSuperConv } from './SuperConvMosaique'
import { BarriereErreur } from './BarriereErreur'
import { AscenseurDuFil } from './AscenseurDuFil'
import {
  choisirCollegue,
  ouvrirChezLeCollegue,
  RELECTURE_DES_COLLEGUES_MS,
  useCollegueChoisi,
  type SelectionCollegue
} from './chat-collegue-choisi'
import {
  dateCourte,
  envoisVers,
  messageDErreur,
  projetsDesFils,
  useMesEnvois,
  type Traduire
} from './equipe-demandes'
import { Spinner } from './Spinner'
import { ChatComposer, type ChatComposerHandle } from './ChatComposer'
import { ChatMessageRow } from './ChatMessageRow'
import { ModelQuotaIndicator } from './ModelQuotaIndicator'
import { BarreDuFil } from './BarreDuFil'
import { BoutonsHorsCollegue } from './BoutonNavigateur'
import { InfoDuFil } from './InfoDuFil'
import { JaugeEffort } from './JaugeEffort'
import { effortLabel } from './model-effort-labels'
import { dansLeCatalogue, optionDuCatalogue, type OrchestratorModelOption } from './chat-view-model'
import { langueCourante } from '../langue'
import { traduireChatPanneaux } from '../textes-ecrans/chat-panneaux'
import { OrchestratorModelSelector, type OrchestratorAccounts } from './OrchestratorModelSelector'
import { libelleFournisseur } from './provider-labels'
import {
  catalogueDuCollegue,
  comptesDuCollegue,
  libelleDuModele,
  useMonCatalogue,
  useReglageDuFilDuCollegue
} from './reglage-du-fil-collegue'
import {
  IconeInfini,
  IconePageReact,
  IconeTrombone,
  PastilleEnTete,
  texteFil
} from './chat-view-outils'
import type { Msg } from './chat-view-types'
import type { MentionSources } from './chat-mentions'

/** Chez un collègue, ni mes runs ni mes fichiers ne se citent : la saisie n'en propose aucun. */
const SANS_MENTION: MentionSources = { runs: [], files: [] }

/** Sous cette distance du bas, le lecteur suit le fil : un message arrivé le garde en bas. */
const SUIVI_DU_BAS_PX = 80

type LectureDuFil = { etat: 'chargement' } | { etat: 'absent' } | { etat: 'lu'; fil: FilPartage }

/** Même fil, même contenu : la relecture ne redessine pas (ni ne déplace) un fil inchangé. */
function memeFil(a: FilPartage, b: FilPartage): boolean {
  return (
    a.conversationId === b.conversationId &&
    a.enregistreA === b.enregistreA &&
    a.messages.length === b.messages.length &&
    a.messages.at(-1)?.id === b.messages.at(-1)?.id
  )
}

/**
 * Un message partagé, au format des messages de mon chat : sa ligne (`ChatMessageRow`) le montre
 * comme dans mes fils. Le partage n'emporte que le texte : une réponse est une seule part de texte,
 * terminée.
 */
function messageDuChat(m: MessagePartage): Msg {
  const ts = Date.parse(m.date)
  return m.role === 'user'
    ? { role: 'user', content: m.texte, messageId: m.id, ...(ts ? { ts } : {}) }
    : {
        role: 'assistant',
        parts: [{ kind: 'text', text: m.texte }],
        status: 'completed',
        done: true,
        messageId: m.id
      }
}

/**
 * Le fil `conversationId` du collègue, lu à l'ouverture puis relu toutes les 10 s tant que `actif`.
 * `null` pour un fil neuf (rien à lire). Une réponse arrivée pour un fil quitté entre-temps est jetée.
 */
function useFilPartage(
  compte: string,
  conversationId: string | null,
  actif: boolean
): LectureDuFil | null {
  const [lu, setLu] = useState<{ cle: string; lecture: LectureDuFil } | null>(null)
  /** Le fil dont une lecture a déjà réussi : sa relecture ratée le garde affiché. */
  const dejaLu = useRef<string | null>(null)
  const cle = conversationId === null ? null : `${compte}/${conversationId}`

  useEffect(() => {
    const lire = window.api?.filDUnCollegue
    if (conversationId === null || typeof lire !== 'function') return
    const cleLue = `${compte}/${conversationId}`
    let vivant = true
    let enCours = false
    const relire = (): void => {
      // Un partage lent n'empile pas les lectures : la suivante attend la fin de celle-ci.
      if (enCours) return
      enCours = true
      lire(compte, conversationId)
        .then(
          (brut) => {
            if (!vivant) return
            // Revalidé ici aussi : ce qui vient d'un autre poste n'est jamais une source sûre.
            const fil = brut ? filLisible(brut) : null
            if (!fil) {
              setLu({ cle: cleLue, lecture: { etat: 'absent' } })
              return
            }
            dejaLu.current = cleLue
            setLu((avant) =>
              avant?.cle === cleLue &&
              avant.lecture.etat === 'lu' &&
              memeFil(avant.lecture.fil, fil)
                ? avant
                : { cle: cleLue, lecture: { etat: 'lu', fil } }
            )
          },
          () => {
            // Une relecture ratée garde le fil affiché ; une ouverture ratée le dit.
            if (vivant && dejaLu.current !== cleLue)
              setLu({ cle: cleLue, lecture: { etat: 'absent' } })
          }
        )
        .finally(() => {
          enCours = false
        })
    }
    // Lu tout de suite à l'ouverture ; cacher puis remontrer la vue reprend la relecture sans relire.
    if (dejaLu.current !== cleLue) relire()
    if (!actif)
      return () => {
        vivant = false
      }
    const minuterie = setInterval(relire, RELECTURE_DES_COLLEGUES_MS)
    return () => {
      vivant = false
      clearInterval(minuterie)
    }
  }, [compte, conversationId, actif])

  if (cle === null) return null
  // Un preload d'avant redémarrage n'a pas le canal : le fil est dit absent au lieu d'attendre en vain.
  if (typeof window.api?.filDUnCollegue !== 'function') return { etat: 'absent' }
  return lu?.cle === cle ? lu.lecture : { etat: 'chargement' }
}

/**
 * Mes demandes à ce fil, à la suite de ses messages, comme mes messages dans mon chat : ma bulle,
 * puis son état (en attente de son accord, acceptée avec le lien vers le fil, refusée).
 */
function EnvoisDansLeFil({
  envois,
  filOuvert,
  onVoirFil,
  t
}: {
  envois: readonly EnvoiSuivi[]
  filOuvert: string | null
  onVoirFil: (conversationId: string) => void
  t: Traduire
}): React.JSX.Element {
  return (
    <ul className="fil-collegue-envois" data-testid="equipe-envois" aria-label={t('envois.titre')}>
      {envois.map((e) => (
        <li
          key={e.id}
          className={`msg user fil-collegue-envoi is-${e.statut}`}
          data-testid={`equipe-envoi-${e.id}`}
        >
          <div className="msg-meta">
            <time className="fil-collegue-date" dateTime={e.creeA}>
              {t('envoi.date', { date: dateCourte(e.creeA) })}
            </time>
          </div>
          <div className="msg-body msg-bulle" dir="auto">
            {e.texte}
          </div>
          <p className="fil-collegue-envoi-etat">
            <span className="fil-collegue-envoi-statut" data-testid="equipe-envoi-statut">
              {e.statut === 'envoyee'
                ? t('envoi.envoyee')
                : t(e.statut === 'acceptee' ? 'envoi.acceptee' : 'envoi.refusee', {
                    date: e.reponduA ? dateCourte(e.reponduA) : ''
                  })}
            </span>
            {e.statut === 'acceptee' && e.conversationId && e.conversationId !== filOuvert && (
              <button
                type="button"
                className="btn btn-sm"
                data-testid={`equipe-envoi-voir-${e.id}`}
                onClick={() => onVoirFil(e.conversationId as string)}
              >
                {t('envoi.voirFil')}
              </button>
            )}
          </p>
        </li>
      ))}
    </ul>
  )
}

/** Le fil que partagent son sélecteur de modèle et ma barre de quota (`useFournisseurAffiche`). */
function filDuCollegue(compte: string, conversationId: string | null): string {
  return `${compte}/${conversationId ?? 'nouveau'}`
}

/**
 * Écrire chez un collègue : dans son fil ouvert (`conversationId`), ou dans un fil neuf d'un des
 * `projets` (`conversationId` nul). Monté avec une clé par cible : changer de fil vide le champ.
 */
export function EcrireChezUnCollegue({
  compte,
  nom,
  conversationId,
  projets,
  erreurDesEnvois,
  onEnvoye,
  comptes,
  fournisseur,
  t
}: {
  compte: string
  nom: string
  conversationId: string | null
  projets: readonly ProjetDuFilPartage[]
  erreurDesEnvois: string | null
  onEnvoye: (envoi: EnvoiSuivi) => void
  /** Ses comptes Claude, choisis pour SON fil dans la fenêtre de ma barre de quota. */
  comptes?: OrchestratorAccounts
  /** Le fournisseur du modèle de son fil : ma barre de quota s'ouvre dessus, comme son sélecteur. */
  fournisseur?: string
  t: Traduire
}): React.JSX.Element {
  /** Le texte de la saisie, que `ChatComposer` garde ; lu au moment d'envoyer. */
  const texte = useRef('')
  const saisie = useRef<ChatComposerHandle>(null)
  const [projet, setProjet] = useState(projets[0]?.cle ?? '')
  const [enCours, setEnCours] = useState(false)
  const [erreur, setErreur] = useState<string | null>(null)
  const vivant = useRef(true)
  useEffect(() => {
    vivant.current = true
    return () => {
      vivant.current = false
    }
  }, [])

  const disponible = typeof window.api?.envoyerDemandeAUnPoste === 'function'
  const nouveau = conversationId === null

  const envoyer = async (): Promise<void> => {
    const api = window.api?.envoyerDemandeAUnPoste
    const propre = texte.current.trim()
    if (!api || enCours || !propre || (nouveau && projet === '')) return
    const cible: CibleDeLaDemande = nouveau ? { nouveauFil: { projet } } : { conversationId }
    setEnCours(true)
    setErreur(null)
    try {
      const r = await api(compte, propre, cible)
      if (!vivant.current) return
      if (r.ok) {
        texte.current = ''
        saisie.current?.setInput('')
        onEnvoye({
          id: r.id,
          a: compte,
          texte: propre,
          cible,
          creeA: new Date().toISOString(),
          statut: 'envoyee'
        })
      } else setErreur(r.erreur)
    } catch (e) {
      if (vivant.current) setErreur(messageDErreur(e))
    } finally {
      if (vivant.current) setEnCours(false)
    }
  }

  // Sans enveloppe : la saisie est, comme dans mon chat, un enfant direct de la colonne (`.chat >
  // .composer`), d'où son cadre à part que chaque thème habille.
  return (
    <>
      {erreurDesEnvois && (
        <p className="equipe-ecrire-note is-alerte" role="alert">
          {t('envois.echec', { erreur: erreurDesEnvois })}
        </p>
      )}
      {!disponible ? (
        <p className="equipe-ecrire-note" data-testid="equipe-ecrire-indisponible">
          {t('ecrire.indisponible')}
        </p>
      ) : (
        <ChatComposer
          ref={saisie}
          busy={enCours}
          hasActiveConversation
          resumeAvailable={false}
          attachmentCount={0}
          mentionSources={SANS_MENTION}
          skillCommands={[]}
          ghostRecommendation={null}
          placeholderPendantTour={false}
          onDraftInput={(valeur) => {
            texte.current = valeur
          }}
          onDraftPresence={() => {}}
          onBtw={() => false}
          onSend={() => void envoyer()}
          onQueue={() => void envoyer()}
          onResume={() => {}}
          onPaste={() => {}}
          leadingNode={
            <>
              {/* La même rangée que ma saisie (`chat-view-saisie.tsx`) : ma barre de quota, dont
                  la fenêtre porte SES comptes pour son fil, puis ses outils. Joindre, le mode auto et la page React ne valent pas chez lui : ils
                  restent à leur place, éteints, et l'infobulle dit pourquoi. */}
              <ModelQuotaIndicator
                provider={fournisseur}
                fil={filDuCollegue(compte, conversationId)}
                comptes={comptes}
                lireLeCompteChoisi={false}
              />
              <button
                type="button"
                className="btn attachment-button"
                disabled
                data-testid="fil-collegue-joindre"
                aria-label={texteFil('saisie.joindre')}
                title={t('ecrire.horsCollegue', { outil: texteFil('saisie.joindre') })}
              >
                <IconeTrombone />
              </button>
              <button
                type="button"
                className="btn composer-auto"
                disabled
                aria-label={texteFil('saisie.auto')}
                title={t('ecrire.horsCollegue', { outil: texteFil('saisie.auto') })}
              >
                <IconeInfini />
              </button>
              <button
                type="button"
                className="btn composer-auto composer-page-react"
                disabled
                aria-label={texteFil('saisie.pageReact')}
                title={t('ecrire.horsCollegue', { outil: texteFil('saisie.pageReact') })}
              >
                <IconePageReact />
              </button>
              {nouveau && (
                <select
                  className="select fil-collegue-projet-choisi"
                  data-testid="equipe-ecrire-projet"
                  aria-label={t('nouveau.projet')}
                  title={t('nouveau.aide', { nom })}
                  value={projet}
                  onChange={(e) => setProjet(e.currentTarget.value)}
                >
                  {projets.map((p) => (
                    <option key={p.cle} value={p.cle} title={p.cle}>
                      {p.libelle}
                    </option>
                  ))}
                </select>
              )}
            </>
          }
          errorNode={
            erreur ? (
              <p
                className="equipe-ecrire-note is-alerte"
                role="alert"
                data-testid="equipe-ecrire-erreur"
              >
                {t('ecrire.echec', { erreur })}
              </p>
            ) : undefined
          }
        />
      )}
    </>
  )
}

/**
 * Le fil `cible` d'un collègue (ou son fil neuf), en lecture, avec le champ qui écrit chez lui.
 * `fils` : ses fils de l'index, pour le titre avant la lecture et les projets d'un fil neuf.
 */
export function FilDUnCollegue({
  cible,
  nom,
  fils,
  reglages,
  actif,
  listeTelOuverte,
  onBasculerListeTel,
  onOuvrirFil
}: {
  cible: SelectionCollegue
  nom: string
  fils: readonly FilDeLIndex[]
  /** Son modèle par défaut, ses comptes et ses fournisseurs ; absents = son Autowin n'est pas à jour. */
  reglages?: ReglagesDuPoste
  /** Faux : la vue est cachée, ni le fil ni le suivi des envois ne se relisent. */
  actif: boolean
  /** Sur téléphone, la liste des fils est un tiroir : ouvert ou non. */
  listeTelOuverte: boolean
  onBasculerListeTel: () => void
  /** « Voir le fil » d'un envoi accepté : ouvre ce fil du collègue. */
  onOuvrirFil: (conversationId: string) => void
}): React.JSX.Element {
  const { t } = useTextesEquipe()
  const lecture = useFilPartage(cible.compte, cible.conversationId, actif)
  // Son plan dans MA vue du plan (`BandeauSuperConv`) : le chef ouvert mène à chaque lot, un lot
  // ouvert ramène au chef.
  const plan = useMemo(
    () => (cible.nouveau ? null : planDuCollegue(fils, cible.conversationId)),
    [fils, cible.nouveau, cible.conversationId]
  )
  const mesEnvois = useMesEnvois(actif, RELECTURE_DES_COLLEGUES_MS)
  const projets = useMemo(() => projetsDesFils(fils), [fils])
  const zoneDesMessages = useRef<HTMLDivElement>(null)
  const colleAuBas = useRef(true)
  const dernierFilAffiche = useRef<string | null>(null)
  // Le bouton « dernier message » de mon fil : loin du bas, il ramène au bas ; un message arrivé
  // depuis le dernier passage en bas le fait dire « dernière réponse ».
  const [loinDuBas, setLoinDuBas] = useState(false)
  const [vuJusquA, setVuJusquA] = useState<string | null>(null)

  // Le fil s'ouvre sur son dernier message ; une relecture qui en ajoute suit le bas si on y était.
  useEffect(() => {
    const zone = zoneDesMessages.current
    if (!zone || lecture?.etat !== 'lu') return
    if (dernierFilAffiche.current !== lecture.fil.conversationId) colleAuBas.current = true
    dernierFilAffiche.current = lecture.fil.conversationId
    if (colleAuBas.current) zone.scrollTop = zone.scrollHeight
  }, [lecture])

  const fil = lecture?.etat === 'lu' ? lecture.fil : null
  // Converti une fois par lecture : une relecture inchangée garde le même fil (`memeFil`), donc les
  // mêmes messages, et `ChatMessageRow` (mémorisé) ne redessine aucune ligne.
  const messages = useMemo(() => fil?.messages.map(messageDuChat) ?? [], [fil])
  const envois = envoisVers(mesEnvois.envois, cible.compte, cible.conversationId)
  const resume = fils.find((f) => f.conversationId === cible.conversationId)
  const titre = cible.nouveau
    ? t('nouveau.bouton', { nom })
    : fil?.titre || resume?.titre || cible.conversationId
  const projet = fil?.projet.libelle ?? resume?.projet.libelle
  // La perle de mon en-tête, d'après ce que le partage en dit : le dernier message lu, et l'état
  // qu'un lot de plan dépose (`convDuFilDuCollegue`, la règle de sa ligne dans la liste).
  const commeMonFil = resume ? convDuFilDuCollegue(resume) : null
  // Son modèle et son compte, réglés d'ici : mon sélecteur et mes puces, nourris par son partage.
  const reglage = useReglageDuFilDuCollegue(cible.compte, cible.conversationId, resume)
  const catalogue = useMonCatalogue()
  const modeleParDefaut = reglages?.modeleParDefaut
  const reglable = !cible.nouveau && reglage.disponible && modeleParDefaut !== undefined
  const modeleAffiche = reglage.modele ?? modeleParDefaut
  const etatDuReglage = reglage.erreur
    ? t('reglage.echec', { erreur: reglage.erreur })
    : reglage.sansPrise
      ? t('reglage.pasPris', { nom })
      : reglage.attente && !reglage.envoi
        ? t('reglage.enAttente', { nom })
        : null
  const comptes = reglable
    ? comptesDuCollegue(reglages?.comptes, reglage.compte, {
        occupe: reglage.envoi,
        // Sous les puces, seul un échec se dit (« Action impossible : … ») ; l'attente se lit
        // dans l'en-tête, sous le sélecteur.
        erreur: reglage.erreur ?? (reglage.sansPrise ? t('reglage.pasPris', { nom }) : null),
        choisir: (id) => reglage.regler({ compte: id })
      })
    : undefined
  const modelesOfferts = catalogueDuCollegue(catalogue.modeles, reglages?.fournisseurs)
  const modeleDuCatalogue = dansLeCatalogue(modeleAffiche ?? null, modelesOfferts)
  const niveaux = (modeleDuCatalogue?.reasoningEfforts ?? []).filter((niveau) => niveau !== 'none')
  const effort =
    modeleAffiche?.reasoningEffort !== 'none' ? modeleAffiche?.reasoningEffort : undefined
  const reglerLeModele = (option: OrchestratorModelOption): void =>
    reglage.regler({
      modele: {
        provider: option.provider,
        model: option.model,
        ...(option.reasoningEffort ? { reasoningEffort: option.reasoningEffort } : {})
      }
    })
  // Ses comptes partagés sont ceux de Claude : un fil d'un autre fournisseur n'en montre aucun.
  const compteDuFil =
    modeleAffiche?.provider === 'claude'
      ? comptes?.accounts.find(({ id }) => id === (comptes.selectedId ?? comptes.activeId))
          ?.displayName
      : undefined
  const dernierId = fil?.messages.at(-1)?.id ?? null
  const remonter = (): void => {
    const zone = zoneDesMessages.current
    if (!zone) return
    colleAuBas.current = true
    zone.scrollTop = zone.scrollHeight
    setLoinDuBas(false)
    setVuJusquA(dernierId)
  }

  return (
    <div className="fil-colonne fil-collegue" data-testid="fil-collegue">
      {/* La même barre que mon fil (`chat-view-entete.tsx`), avec ce que son poste partage : ni
          vitesse, ni sous-agents, ni branche, ni dépense, ni contexte. */}
      <BarreDuFil
        data-testid="fil-collegue-barre"
        listeTelOuverte={listeTelOuverte}
        onBasculerListeTel={onBasculerListeTel}
        tete={
          <>
            <PastilleEnTete
              occupe={resume?.lot?.etat === 'cours'}
              messageCount={fil?.messages.length ?? resume?.nbMessages ?? 0}
              lastMessageRole={fil?.messages.at(-1)?.role}
              lastAssistantStatus={commeMonFil?.lastAssistantStatus}
              asksUser={commeMonFil?.lastAssistantAsksUser === true}
              tourEnCours={false}
            />
            <InfoDuFil nom="fil" etiquette={cible.conversationId ?? texteFil('entete.aucune')}>
              <b
                className="barre-fil-valeur barre-fil-titre"
                data-testid="fil-collegue-titre"
                title={titre}
              >
                {titre}
              </b>
            </InfoDuFil>
          </>
        }
        boutons={<BoutonsHorsCollegue aide={(outil) => t('ecrire.horsCollegue', { outil })} />}
      >
        {/* Chez qui j'écris : la seule info qui ne passe jamais derrière « +N ». */}
        <InfoDuFil nom="collegue" icone={['collegue', '👥']} etiquette={t('fil.collegue')}>
          <b
            className="barre-fil-valeur"
            data-testid="fil-collegue-nom"
            title={
              fil
                ? t('fil.origine', {
                    compte: cible.compte,
                    n: fil.messages.length,
                    date: dateCourte(fil.enregistreA)
                  })
                : undefined
            }
          >
            {nom}
          </b>
        </InfoDuFil>
        <div className="barre-fil-reste est-cran-7">
          {!cible.nouveau && (
            <InfoDuFil
              nom="modele"
              icone={['modele', '✨']}
              etiquette={texteFil('entete.etiquette.modele')}
              cede={7}
            >
              {/* Mon sélecteur de modèle, avec mes puces de compte : il règle SON fil, chez lui. Un
                  Autowin pas à jour ne partage ni son modèle ni ses comptes : la place le dit. */}
              {reglable && modeleAffiche ? (
                <OrchestratorModelSelector
                  busy={false}
                  catalogLoaded={catalogue.charge}
                  models={modelesOfferts}
                  binding={modeleAffiche}
                  pending={reglage.envoi}
                  error={etatDuReglage}
                  onSelect={reglerLeModele}
                  comptes={comptes}
                  fil={filDuCollegue(cible.compte, cible.conversationId)}
                  ouverture="bas"
                  nomSeul
                  defaut={{
                    label: libelleDuModele(modeleParDefaut, catalogue.modeles),
                    actif: reglage.modele === null,
                    onChoisir: () => reglage.regler({ modele: null }),
                    aide: t('reglage.defautAide', { nom })
                  }}
                  aide={t('reglage.aide', { nom })}
                  idBase="fil-collegue-modele"
                />
              ) : (
                <b
                  className="barre-fil-valeur fil-collegue-modele-absent"
                  data-testid="fil-collegue-modele-absent"
                  title={t('reglage.nonPartageAide', { nom })}
                >
                  {t('reglage.nonPartage')}
                </b>
              )}
            </InfoDuFil>
          )}
          {reglable && modeleAffiche && (effort || niveaux.length > 0) && (
            <InfoDuFil
              nom="effort"
              icone={['effort', '🔥']}
              etiquette={texteFil('entete.etiquette.effort')}
              cede={7}
              data-testid="fil-collegue-effort"
            >
              <b className="barre-fil-valeur">
                {effort ? effortLabel(effort) : texteFil('entete.effortParDefaut')}
              </b>
              {modeleDuCatalogue && (
                <JaugeEffort
                  efforts={niveaux}
                  effort={effort}
                  verrou={
                    reglage.envoi
                      ? traduireChatPanneaux('projet.enregistrement', langueCourante())
                      : undefined
                  }
                  onChoisir={(niveau) =>
                    reglerLeModele({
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
              {compteDuFil && (
                <InfoDuFil
                  nom="compte"
                  icone={['compte', '🧑']}
                  etiquette={texteFil('entete.etiquette.compte', {
                    fournisseur: libelleFournisseur('claude')
                  })}
                  cede={5}
                >
                  <b className="barre-fil-valeur" data-testid="fil-collegue-compte">
                    {compteDuFil}
                  </b>
                </InfoDuFil>
              )}
            </div>
            {projet && (
              <InfoDuFil
                nom="dossier"
                icone={['dossier', '📁']}
                etiquette={texteFil('entete.etiquette.dossier')}
                cede={6}
              >
                <b className="barre-fil-valeur" data-testid="fil-collegue-projet" title={projet}>
                  {projet}
                </b>
              </InfoDuFil>
            )}
          </div>
        </div>
      </BarreDuFil>
      <section className="lisere-dessus chat">
        <div
          className="chat-scroll scroll-y fil-collegue-messages"
          data-testid="fil-collegue-messages"
          ref={zoneDesMessages}
          role="log"
          onScroll={(e) => {
            const z = e.currentTarget
            const enBas = z.scrollHeight - z.scrollTop - z.clientHeight < SUIVI_DU_BAS_PX
            colleAuBas.current = enBas
            setLoinDuBas(!enBas)
            if (enBas) setVuJusquA(dernierId)
          }}
        >
          {lecture === null ? null : lecture.etat === 'chargement' ? (
            <p className="fil-collegue-etat" role="status">
              <Spinner size={16} />
              {t('fil.chargement')}
            </p>
          ) : lecture.etat === 'absent' ? (
            <p
              className="fil-collegue-etat is-alerte"
              role="alert"
              data-testid="fil-collegue-absent"
            >
              {t('fil.absent')}
            </p>
          ) : messages.length === 0 ? (
            envois.length === 0 && <p className="fil-collegue-etat">{t('fil.vide')}</p>
          ) : (
            messages.map((message) => (
              <ChatMessageRow key={message.messageId} message={message} conversationId={null} />
            ))
          )}
          {envois.length > 0 && (
            <EnvoisDansLeFil
              envois={envois}
              filOuvert={cible.conversationId}
              onVoirFil={onOuvrirFil}
              t={t}
            />
          )}
        </div>
        {/* L'ascenseur à crans de mon fil, un cran par message de l'utilisateur. */}
        <AscenseurDuFil
          key={`ascenseur:${cible.compte}/${cible.conversationId ?? 'nouveau'}`}
          conteneurRef={zoneDesMessages}
          numeroDepart={0}
        />
        {loinDuBas && (
          <button
            type="button"
            className="chat-jump-latest"
            data-testid="fil-collegue-dernier"
            onClick={remonter}
          >
            {dernierId !== vuJusquA
              ? texteFil('fil.derniereReponse')
              : texteFil('fil.dernierMessage')}
          </button>
        )}
        {/* Sa vue du plan, celle de mes fils chefs et à la même place, juste au-dessus de la saisie
          (`chat-view-section-fil.tsx`) : même bloc, mêmes lignes, même « ← Retour ». */}
        {plan && cible.conversationId && (
          <BarriereErreur zone="chat-lots" cle={`${cible.compte}/${plan.plan.chef}`}>
            <div className="scm-chat" data-testid="fil-collegue-plan">
              <BandeauSuperConv
                key={plan.plan.id}
                plan={plan.plan}
                onglet={plan.onglet}
                chezUnCollegue
                questions={plan.questions}
                onOuvrirLot={(rang) => {
                  const lot = plan.plan.lots.find((l) => l.rang === rang)?.fil
                  if (lot) onOuvrirFil(lot)
                }}
                onRetour={() => onOuvrirFil(plan.plan.chef)}
              />
            </div>
          </BarriereErreur>
        )}
        {/* Le fil reste en lecture : ce champ dépose une DEMANDE chez le collègue, qui ne part dans son
          fil qu'une fois acceptée sur son poste. */}
        <EcrireChezUnCollegue
          key={`saisie:${cible.compte}/${cible.conversationId ?? 'nouveau'}`}
          compte={cible.compte}
          nom={nom}
          conversationId={cible.conversationId}
          projets={cible.nouveau ? projets : []}
          erreurDesEnvois={mesEnvois.erreur}
          onEnvoye={mesEnvois.ajouter}
          comptes={comptes}
          fournisseur={modeleAffiche?.provider}
          t={t}
        />
      </section>
    </div>
  )
}

/**
 * La colonne principale du chat quand la liste a ouvert un fil d'un collègue : SON fil, posé à côté
 * de ma conversation que `ChatView.css` masque alors. Seul ce composant lit l'état collègue dans la
 * colonne : la relecture du partage, toutes les 10 s, ne redessine pas tout le chat. Un de mes fils
 * ouvert (`activeId` qui change : ma liste, le Board, une notification) rend ma conversation.
 */
export function FilDUnCollegueDansLeChat({
  activeId,
  actif,
  listeTelOuverte,
  onBasculerListeTel
}: {
  activeId: string | null
  actif: boolean
  listeTelOuverte: boolean
  onBasculerListeTel: () => void
}): React.JSX.Element | null {
  const { donnees, selection } = useCollegueChoisi()
  const activeIdVu = useRef(activeId)
  useEffect(() => {
    if (activeIdVu.current === activeId) return
    activeIdVu.current = activeId
    if (selection) choisirCollegue(null)
  }, [activeId, selection])

  // Le collègue de la sélection, s'il partage encore un fil : la liste suit la même règle.
  const collegue = selection
    ? donnees?.collegues.find((c) => c.compte === selection.compte && c.fils.length > 0)
    : undefined
  if (!selection || !collegue) return null
  return (
    <FilDUnCollegue
      cible={selection}
      nom={collegue.nom}
      fils={collegue.fils}
      reglages={collegue}
      actif={actif}
      listeTelOuverte={listeTelOuverte}
      onBasculerListeTel={onBasculerListeTel}
      onOuvrirFil={(conversationId) =>
        ouvrirChezLeCollegue({ compte: collegue.compte, conversationId, nouveau: false })
      }
    />
  )
}
