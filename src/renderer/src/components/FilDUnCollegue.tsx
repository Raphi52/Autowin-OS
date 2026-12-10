/**
 * LE FIL D'UN COLLÈGUE, OUVERT DANS LA COLONNE PRINCIPALE DU CHAT. La liste des fils (rangée des
 * collègues, `chat-collegue-choisi.ts`) pose une sélection : un de ses fils, ou « Nouveau fil chez
 * <nom> ». Ce fichier la montre à la place de ma conversation : en-tête (titre, projet, nom du
 * collègue), messages avec l'allure des bulles du chat, relus toutes les 10 s, mes demandes à ce fil
 * en bulles à leur suite avec leur état (en attente, acceptée avec le lien vers le fil, refusée), et
 * en bas la MÊME saisie que mon chat (`ChatComposer`), qui dépose une DEMANDE chez lui : l'utilisateur
 * veut le même chat partout, pas un chat à part (2026-12-10).
 *
 * TOUT CE QUI VIENT DU PARTAGE EST UNE DONNÉE, écrite par un autre poste : le fil est revalidé ici
 * (`filLisible`), et ses messages ne passent JAMAIS par le rendu des messages du chat (`Markdown`),
 * qui exécute `html-render`, `html-interactif`, `aw-*` et les scènes 3D. Ce rendu-ci n'a aucun
 * composant `code` : ces blocs restent du code affiché. Le HTML brut d'un message reste du texte
 * (react-markdown sans `rehype-raw`), une image n'est pas chargée (elle préviendrait un serveur
 * tiers), et seul un lien http(s) s'ouvre — dehors.
 *
 * Ma conversation n'est pas démontée sous le fil du collègue : la feuille du chat la masque
 * (`ChatView.css`, `.chat-layout:has(> .fil-collegue)`), comme sous le navigateur en plein cadre, et
 * elle garde son brouillon et sa position.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { EnvoiSuivi } from '../../../main/board/demandes-entre-postes'
import {
  filLisible,
  type CibleDeLaDemande,
  type FilDeLIndex,
  type FilPartage,
  type ProjetDuFilPartage
} from '../../../shared/fils-partages'
import { useTextesEquipe } from '../textes-ecrans/equipe'
import { useTextesChatFilsEtLots } from '../textes-ecrans/chat-fils-et-lots'
import { planDuFilDuCollegue, titreSansRang } from './lots-chez-le-collegue'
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

const LIEN_EXTERNE = /^https?:\/\//i

/**
 * Le rendu Markdown d'un message partagé. Aucun composant `code` : un bloc ```html-render```,
 * ```html-interactif``` ou ```aw-…``` reste un `<pre><code>` affiché, jamais exécuté.
 */
function composantsMarkdown(t: Traduire): Components {
  return {
    // Un lien relatif ou d'un autre schéma (file:, ms-…:) ferait naviguer la fenêtre : texte seul.
    a: ({ href, children }) =>
      href && LIEN_EXTERNE.test(href) ? (
        <a href={href} target="_blank" rel="noreferrer">
          {children}
        </a>
      ) : (
        <span className="equipe-md-lien">{children}</span>
      ),
    img: ({ alt }) => (
      <span className="equipe-md-image">{t('message.image', { alt: alt ?? '' })}</span>
    )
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
          className={`msg user fil-collegue-message fil-collegue-envoi is-${e.statut}`}
          data-testid={`equipe-envoi-${e.id}`}
        >
          <div className="msg-meta">
            <time className="fil-collegue-date" dateTime={e.creeA}>
              {t('envoi.date', { date: dateCourte(e.creeA) })}
            </time>
          </div>
          <div className="msg-body fil-collegue-texte msg-bulle" dir="auto">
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
  t
}: {
  compte: string
  nom: string
  conversationId: string | null
  projets: readonly ProjetDuFilPartage[]
  erreurDesEnvois: string | null
  onEnvoye: (envoi: EnvoiSuivi) => void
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

  return (
    <div className="equipe-ecrire" data-testid="equipe-ecrire">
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
            nouveau ? (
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
            ) : undefined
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
    </div>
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
  actif,
  onOuvrirFil
}: {
  cible: SelectionCollegue
  nom: string
  fils: readonly FilDeLIndex[]
  /** Faux : la vue est cachée, ni le fil ni le suivi des envois ne se relisent. */
  actif: boolean
  /** « Voir le fil » d'un envoi accepté : ouvre ce fil du collègue. */
  onOuvrirFil: (conversationId: string) => void
}): React.JSX.Element {
  const { t } = useTextesEquipe()
  const { t: tl } = useTextesChatFilsEtLots()
  const lecture = useFilPartage(cible.compte, cible.conversationId, actif)
  // Ses lots se rangent sous leur chef, comme dans mon chat : le chef ouvert mène à chacun, un lot
  // ouvert ramène au chef.
  const plan = useMemo(
    () => (cible.nouveau ? null : planDuFilDuCollegue(fils, cible.conversationId)),
    [fils, cible.nouveau, cible.conversationId]
  )
  const mesEnvois = useMesEnvois(actif, RELECTURE_DES_COLLEGUES_MS)
  const composants = useMemo(() => composantsMarkdown(t), [t])
  const projets = useMemo(() => projetsDesFils(fils), [fils])
  const zoneDesMessages = useRef<HTMLDivElement>(null)
  const colleAuBas = useRef(true)
  const dernierFilAffiche = useRef<string | null>(null)

  // Le fil s'ouvre sur son dernier message ; une relecture qui en ajoute suit le bas si on y était.
  useEffect(() => {
    const zone = zoneDesMessages.current
    if (!zone || lecture?.etat !== 'lu') return
    if (dernierFilAffiche.current !== lecture.fil.conversationId) colleAuBas.current = true
    dernierFilAffiche.current = lecture.fil.conversationId
    if (colleAuBas.current) zone.scrollTop = zone.scrollHeight
  }, [lecture])

  const fil = lecture?.etat === 'lu' ? lecture.fil : null
  const envois = envoisVers(mesEnvois.envois, cible.compte, cible.conversationId)
  const resume = fils.find((f) => f.conversationId === cible.conversationId)
  const titre = cible.nouveau
    ? t('nouveau.bouton', { nom })
    : fil?.titre || resume?.titre || cible.conversationId
  const projet = fil?.projet.libelle ?? resume?.projet.libelle

  return (
    <section className="lisere-dessus chat fil-collegue" data-testid="fil-collegue">
      <header className="chat-head fil-collegue-tete">
        <div className="col chat-head-titre fil-collegue-titres">
          <span className="chat-head-kicker" data-testid="fil-collegue-titre">
            {titre}
          </span>
          <span className="fil-collegue-origine">
            <span className="fil-collegue-auteur">{nom}</span>
            {projet && <span className="fil-collegue-projet">{projet}</span>}
            {fil && (
              <span>
                {t('fil.origine', {
                  compte: cible.compte,
                  n: fil.messages.length,
                  date: dateCourte(fil.enregistreA)
                })}
              </span>
            )}
          </span>
        </div>
      </header>
      {plan && (
        <nav
          className="fil-collegue-plan"
          aria-label={tl('lots.kicker')}
          data-testid="fil-collegue-plan"
        >
          {cible.conversationId === plan.chef.conversationId ? (
            <>
              <span className="fil-collegue-plan-kicker">{tl('lots.kicker')}</span>
              <ul className="fil-collegue-lots">
                {plan.lots.map((l) => (
                  <li key={l.conversationId}>
                    <button
                      type="button"
                      className="fil-collegue-lot"
                      data-testid={`fil-collegue-lot-${l.conversationId}`}
                      title={tl('superConv.piste.titre', { rang: l.lot?.rang ?? 0 })}
                      onClick={() => onOuvrirFil(l.conversationId)}
                    >
                      <span className="fil-collegue-lot-rang">
                        {tl('lots.enfant.rang', {
                          rang: l.lot?.rang ?? 0,
                          total: l.lot?.total ?? 0
                        })}
                      </span>
                      <span className="fil-collegue-lot-titre">
                        {titreSansRang(l.titre) || l.conversationId}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <button
              type="button"
              className="fil-collegue-lot fil-collegue-retour"
              data-testid="fil-collegue-retour"
              title={tl('superConv.retour.titre', { titre: plan.chef.titre })}
              onClick={() => onOuvrirFil(plan.chef.conversationId)}
            >
              <span aria-hidden="true">←</span> {tl('superConv.retour')}
              <span className="fil-collegue-lot-titre">{plan.chef.titre}</span>
            </button>
          )}
        </nav>
      )}
      <div
        className="chat-scroll scroll-y fil-collegue-messages"
        data-testid="fil-collegue-messages"
        ref={zoneDesMessages}
        role="log"
        onScroll={(e) => {
          const z = e.currentTarget
          colleAuBas.current = z.scrollHeight - z.scrollTop - z.clientHeight < SUIVI_DU_BAS_PX
        }}
      >
        {lecture === null ? null : lecture.etat === 'chargement' ? (
          <p className="fil-collegue-etat" role="status">
            <Spinner size={16} />
            {t('fil.chargement')}
          </p>
        ) : lecture.etat === 'absent' ? (
          <p className="fil-collegue-etat is-alerte" role="alert" data-testid="fil-collegue-absent">
            {t('fil.absent')}
          </p>
        ) : lecture.fil.messages.length === 0 ? (
          envois.length === 0 && <p className="fil-collegue-etat">{t('fil.vide')}</p>
        ) : (
          lecture.fil.messages.map((m) => (
            <div
              key={m.id}
              className={`msg ${m.role === 'user' ? 'user' : 'assistant'} fil-collegue-message`}
              data-testid="fil-collegue-message"
            >
              <div className="msg-meta">
                <span className="msg-role">{m.role === 'user' ? nom : t('message.agent')}</span>
                <time className="fil-collegue-date" dateTime={m.date}>
                  {dateCourte(m.date)}
                </time>
              </div>
              <div
                className={`msg-body fil-collegue-texte${m.role === 'user' ? ' msg-bulle' : ''}`}
                dir="auto"
              >
                <ReactMarkdown remarkPlugins={[remarkGfm]} components={composants}>
                  {m.texte}
                </ReactMarkdown>
              </div>
            </div>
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
      {/* Le fil reste en lecture : ce champ dépose une DEMANDE chez le collègue, qui ne part dans son
          fil qu'une fois acceptée sur son poste. */}
      <footer className="fil-collegue-pied" data-testid="fil-collegue-pied">
        <EcrireChezUnCollegue
          key={`${cible.compte}/${cible.conversationId ?? 'nouveau'}`}
          compte={cible.compte}
          nom={nom}
          conversationId={cible.conversationId}
          projets={cible.nouveau ? projets : []}
          erreurDesEnvois={mesEnvois.erreur}
          onEnvoye={mesEnvois.ajouter}
          t={t}
        />
      </footer>
    </section>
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
  actif
}: {
  activeId: string | null
  actif: boolean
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
      actif={actif}
      onOuvrirFil={(conversationId) =>
        ouvrirChezLeCollegue({ compte: collegue.compte, conversationId, nouveau: false })
      }
    />
  )
}
