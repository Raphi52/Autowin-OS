/**
 * LA VUE « ÉQUIPE » (plan « Vue Équipe », lots 2 et 4) : lire les fils que les collègues partagent
 * dans le dossier du Board, couper ou rétablir le partage des miens, écrire chez un collègue et
 * répondre à ses demandes (`EquipeDemandes.tsx`).
 *
 * En tête, la rangée de noms au feutre de la Rivière du Board (`PucesDePersonnes.tsx`) : « Tous », puis
 * un nom par collègue, son nombre de fils et sa dernière activité en infobulle. Dessous, deux colonnes :
 * les fils (titre, projet, date ; ceux de toute l'équipe sous « Tous », du plus récent au plus ancien,
 * chacun signé), puis le fil ouvert. Le processus principal relit le partage
 * (`window.api.filsDesCollegues` / `filDUnCollegue`, câblés au lot 1) ; la vue le redemande toutes les
 * 10 s tant qu'elle est affichée.
 *
 * TOUT CE QUI VIENT DU PARTAGE EST UNE DONNÉE, écrite par un autre poste : le fil ouvert est revalidé
 * ici (`filLisible`), et ses messages sont rendus en Markdown SANS aucun des blocs que le chat
 * exécute (`html-render`, `html-interactif`, `aw-*`) : ce rendu-ci n'en connaît aucun, ils restent du
 * code affiché. Le HTML brut d'un message reste du texte (react-markdown sans `rehype-raw`), une image
 * n'est pas chargée (elle préviendrait un serveur tiers), et seul un lien http(s) s'ouvre — dehors.
 *
 * Partage injoignable, aucun dossier, aucun collègue, preload d'avant redémarrage : chaque cas a son
 * message, jamais un écran vide. Le bas du fil ouvert porte le champ « Écrire dans ce fil » ; « Nouveau
 * fil chez <nom> », sous le collègue, ouvre le même champ pour un fil neuf d'un de ses projets. Les
 * demandes reçues passent en tête, avant les collègues : elles attendent une réponse.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  filLisible,
  type EtatDuPartageDesFils,
  type FilPartage,
  type FilsDesCollegues,
  type FilsDUnCollegue
} from '../../../shared/fils-partages'
import { formaterDate } from '../langue'
import { useTextesEquipe } from '../textes-ecrans/equipe'
import { couleurDePersonne } from './couleur-de-personne'
import { DemandesRecues, EcrireChezUnCollegue } from './EquipeDemandes'
import {
  commenceParUneVoyelle,
  dateCourte,
  envoisVers,
  messageDErreur,
  projetsDesFils,
  useDemandesRecues,
  useMesEnvois,
  type Traduire
} from './equipe-demandes'
import { PucesDePersonnes } from './PucesDePersonnes'
import { Spinner } from './Spinner'
import './EquipeView.css'

/** Le partage se relit toutes les 10 s tant que la vue est affichée : assez pour suivre un fil. */
export const RELECTURE_EQUIPE_MS = 10_000
/** Sous cette distance du bas, le lecteur suit le fil : un message arrivé le garde en bas. */
const SUIVI_DU_BAS_PX = 80

interface Selection {
  compte: string
  conversationId: string
}

type EtatDuFil = { etat: 'chargement' } | { etat: 'absent' } | { etat: 'lu'; fil: FilPartage }

/** La dernière activité d'un collègue : son fil le plus récent, sinon l'écriture de son index. */
function derniereActivite(collegue: FilsDUnCollegue): string | undefined {
  let plusRecente: string | undefined
  let plusRecenteMs = -Infinity
  for (const fil of collegue.fils) {
    const ms = Date.parse(fil.derniereActivite)
    if (ms > plusRecenteMs) {
      plusRecenteMs = ms
      plusRecente = fil.derniereActivite
    }
  }
  return plusRecente ?? collegue.enregistreA
}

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

/** L'interrupteur « Partager mes fils » et l'état de l'écriture de MES fils. */
function PartageDeMesFils({
  partage,
  disponible,
  enCours,
  onBasculer,
  t
}: {
  partage: EtatDuPartageDesFils | undefined
  disponible: boolean
  enCours: boolean
  onBasculer: (actif: boolean) => void
  t: Traduire
}): React.JSX.Element {
  const actif = partage?.actif ?? false
  let etat: string
  let alerte = false
  // L'état connu se montre même si l'interrupteur manque : seul le geste attend le redémarrage.
  if (!partage) etat = disponible ? '' : t('partage.indisponible')
  // Sans dossier du Board, le bandeau de la vue le dit déjà : pas deux fois le même message.
  else if (partage.dossier === null) etat = ''
  else if (!actif) etat = t('partage.coupe')
  else if (partage.erreur) {
    etat = t('partage.echec', { erreur: partage.erreur })
    alerte = true
  } else if (partage.dernier)
    etat = t('partage.envoye', {
      n: partage.dernier.fils,
      heure: formaterDate(partage.dernier.a, { timeStyle: 'short' })
    })
  else etat = t('partage.attente')
  return (
    <div className="equipe-partage" data-testid="equipe-partage">
      <label className="equipe-partage-interrupteur" title={t('partage.aide')}>
        <input
          type="checkbox"
          data-testid="equipe-partager-mes-fils"
          checked={actif}
          disabled={!disponible || !partage || enCours}
          onChange={(e) => onBasculer(e.currentTarget.checked)}
        />
        <span>{t('partage.libelle')}</span>
      </label>
      {etat && (
        <span
          className={`equipe-partage-etat${alerte ? ' is-alerte' : ''}`}
          data-testid="equipe-partage-etat"
        >
          {etat}
        </span>
      )}
    </div>
  )
}

export function EquipeView({ active }: { active: boolean }): React.JSX.Element {
  const { t } = useTextesEquipe()
  const [donnees, setDonnees] = useState<FilsDesCollegues | null>(null)
  const [echec, setEchec] = useState<string | null>(null)
  const [compteChoisi, setCompteChoisi] = useState<string | null>(null)
  const [selection, setSelection] = useState<Selection | null>(null)
  const [fil, setFil] = useState<EtatDuFil>({ etat: 'chargement' })
  const [basculeEnCours, setBasculeEnCours] = useState(false)
  /** Le compte chez qui le champ « Nouveau fil » est ouvert, à la place du fil lu. */
  const [nouveauChez, setNouveauChez] = useState<string | null>(null)
  const recues = useDemandesRecues()
  const mesEnvois = useMesEnvois(active, RELECTURE_EQUIPE_MS)

  const vivant = useRef(true)
  const lectureEnCours = useRef(false)
  /** La sélection COURANTE : une réponse arrivée pour un fil quitté entre-temps est jetée. */
  const selectionCourante = useRef<Selection | null>(null)
  const zoneDesMessages = useRef<HTMLDivElement>(null)
  const colleAuBas = useRef(true)
  const dernierFilAffiche = useRef<string | null>(null)

  useEffect(() => {
    vivant.current = true
    return () => {
      vivant.current = false
    }
  }, [])

  const relireEquipe = useCallback(async (): Promise<void> => {
    const lire = window.api?.filsDesCollegues
    if (!lire) return
    // Un partage lent ne doit pas empiler les lectures : la suivante attend la fin de celle-ci.
    if (lectureEnCours.current) return
    lectureEnCours.current = true
    try {
      const lu = await lire()
      if (!vivant.current) return
      if (!lu || !Array.isArray(lu.collegues)) throw new Error('réponse illisible')
      setDonnees(lu)
      setEchec(null)
    } catch (e) {
      if (vivant.current) setEchec(messageDErreur(e))
    } finally {
      lectureEnCours.current = false
    }
  }, [])

  const lireLeFil = useCallback(async (cible: Selection, silencieux: boolean): Promise<void> => {
    const lire = window.api?.filDUnCollegue
    if (!lire) {
      setFil({ etat: 'absent' })
      return
    }
    try {
      const brut = await lire(cible.compte, cible.conversationId)
      if (!vivant.current || selectionCourante.current !== cible) return
      // Revalidé ici aussi : ce qui vient d'un autre poste n'est jamais une source sûre.
      const lu = brut ? filLisible(brut) : null
      if (!lu) {
        setFil({ etat: 'absent' })
        return
      }
      setFil((avant) =>
        avant.etat === 'lu' && memeFil(avant.fil, lu) ? avant : { etat: 'lu', fil: lu }
      )
    } catch {
      // Une relecture ratée garde le fil affiché ; une ouverture ratée le dit.
      if (vivant.current && selectionCourante.current === cible && !silencieux)
        setFil({ etat: 'absent' })
    }
  }, [])

  useEffect(() => {
    if (!active) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- relecture IPC à l'activation : ses setState n'arrivent qu'après la réponse du processus principal (après `await`), aucune valeur n'est dérivable au rendu
    void relireEquipe()
    const minuterie = setInterval(() => {
      void relireEquipe()
      const ouvert = selectionCourante.current
      if (ouvert) void lireLeFil(ouvert, true)
    }, RELECTURE_EQUIPE_MS)
    return () => clearInterval(minuterie)
  }, [active, relireEquipe, lireLeFil])

  const collegues = useMemo(() => donnees?.collegues ?? [], [donnees])
  // Le collègue choisi ; aucun (ou parti du partage) = « Tous ».
  const collegue = collegues.find((c) => c.compte === compteChoisi) ?? null
  const couleurs = useMemo(
    () => new Map(collegues.map((c, i) => [c.compte, couleurDePersonne(i)])),
    [collegues]
  )
  const nomDe = (compte: string): string =>
    collegues.find((c) => c.compte === compte)?.nom ?? compte
  // Sous « Tous », les fils lisibles de toute l'équipe, le plus récent d'abord.
  const filsAffiches = useMemo(() => {
    const sources = collegue ? [collegue] : collegues.filter((c) => !c.coupe && !c.erreur)
    const lignes = sources.flatMap((c) =>
      c.fils.map((fil) => ({ compte: c.compte, nom: c.nom, fil }))
    )
    return collegue
      ? lignes
      : lignes.sort(
          (a, b) => Date.parse(b.fil.derniereActivite) - Date.parse(a.fil.derniereActivite)
        )
  }, [collegue, collegues])

  const ouvrir = (cible: Selection): void => {
    setNouveauChez(null)
    selectionCourante.current = cible
    setSelection(cible)
    setFil({ etat: 'chargement' })
    void lireLeFil(cible, false)
  }

  const choisirCollegue = (compte: string | null): void => {
    setCompteChoisi(compte)
    if (nouveauChez !== compte) setNouveauChez(null)
    // « Tous » montre aussi le fil ouvert : il reste ouvert.
    if (compte === null || selectionCourante.current?.compte === compte) return
    selectionCourante.current = null
    setSelection(null)
  }

  const basculerPartage = async (actif: boolean): Promise<void> => {
    const partager = window.api?.partagerMesFils
    if (!partager) return
    setBasculeEnCours(true)
    try {
      await partager(actif)
      setDonnees((avant) => (avant ? { ...avant, partage: { ...avant.partage, actif } } : avant))
    } catch (e) {
      setEchec(messageDErreur(e))
    } finally {
      if (vivant.current) setBasculeEnCours(false)
    }
    void relireEquipe()
  }

  // Le fil ouvert s'affiche par son dernier message ; une relecture qui en ajoute suit le bas.
  useEffect(() => {
    const zone = zoneDesMessages.current
    if (!zone || fil.etat !== 'lu') return
    const nouveau = dernierFilAffiche.current !== fil.fil.conversationId
    dernierFilAffiche.current = fil.fil.conversationId
    if (nouveau || colleAuBas.current) zone.scrollTop = zone.scrollHeight
  }, [fil])

  const composants = useMemo(() => composantsMarkdown(t), [t])
  const projets = useMemo(() => projetsDesFils(collegue?.fils ?? []), [collegue])
  const ouvrirNouveauFil = (compte: string): void => {
    selectionCourante.current = null
    setSelection(null)
    setNouveauChez(compte)
  }
  // Un preload d'avant redémarrage n'a pas ces canaux : la vue le dit au lieu d'attendre en vain.
  const apiAbsente = typeof window.api?.filsDesCollegues !== 'function'

  // L'état général : un message clair à la place des colonnes vides.
  let bandeau: { texte: string; alerte: boolean; attente?: boolean } | null = null
  if (apiAbsente) bandeau = { texte: t('etat.apiAbsente'), alerte: true }
  else if (echec) bandeau = { texte: t('etat.echecLecture', { erreur: echec }), alerte: true }
  else if (!donnees) bandeau = { texte: t('etat.chargement'), alerte: false, attente: true }
  else if (donnees.erreur)
    bandeau = { texte: t('etat.injoignable', { erreur: donnees.erreur }), alerte: true }
  else if (donnees.partage.dossier === null)
    bandeau = { texte: t('partage.sansDossier'), alerte: true }
  else if (collegues.length === 0) bandeau = { texte: t('etat.aucunCollegue'), alerte: false }

  return (
    <section className="view-page equipe-view" data-testid="equipe-view">
      {bandeau && (
        <p
          className={`equipe-bandeau${bandeau.alerte ? ' is-alerte' : ''}`}
          role={bandeau.alerte ? 'alert' : 'status'}
          data-testid="equipe-bandeau"
        >
          {bandeau.attente && <Spinner size={16} />}
          {bandeau.texte}
        </p>
      )}

      <DemandesRecues etat={recues.etat} poser={recues.poser} t={t} />

      {/* Ni titre ni phrase d'aide : l'entrée « Équipe » du menu nomme déjà la vue. La case du partage
          est au bout de la ligne des noms, et y reste sans collègue : c'est elle qui fait apparaître
          mes fils chez eux. */}
      <div className="equipe-barre" data-testid="equipe-barre">
        {collegues.length > 0 && (
          <div className="equipe-personnes">
            <h3 className="equipe-listes-titre">{t('collegues.titre')}</h3>
            <PucesDePersonnes
              aria={t('personnes.aria')}
              libelleTous={t('personnes.tous')}
              testid="equipe-collegues"
              testidTous="equipe-collegue-tous"
              choisie={collegue?.compte ?? null}
              onChoisir={choisirCollegue}
              personnes={collegues.map((c) => {
                const activite = derniereActivite(c)
                const etat = c.erreur
                  ? t('collegue.illisible', { erreur: c.erreur })
                  : c.coupe
                    ? t('collegue.coupe')
                    : t(c.fils.length === 1 ? 'collegue.fil' : 'collegue.fils', {
                        n: c.fils.length
                      })
                return {
                  cle: c.compte,
                  nom: c.nom,
                  couleur: couleurs.get(c.compte),
                  titre:
                    activite && !c.erreur
                      ? `${etat} · ${t('collegue.activite', { date: dateCourte(activite) })}`
                      : etat,
                  testid: `equipe-collegue-${c.compte}`
                }
              })}
            />
          </div>
        )}
        <PartageDeMesFils
          partage={donnees?.partage}
          disponible={!apiAbsente && Boolean(window.api?.partagerMesFils)}
          enCours={basculeEnCours}
          onBasculer={(actif) => void basculerPartage(actif)}
          t={t}
        />
      </div>

      {collegues.length > 0 && (
        <div className="equipe-corps">
          <nav className="equipe-listes" aria-label={t('liste.aria')}>
            <h3 className="equipe-listes-titre">
              {collegue
                ? t(commenceParUneVoyelle(collegue.nom) ? 'fils.titreElide' : 'fils.titre', {
                    nom: collegue.nom
                  })
                : t('fils.titreTous')}
            </h3>
            {collegue && !collegue.coupe && !collegue.erreur && projets.length > 0 && (
              <button
                type="button"
                className={`equipe-fil-ligne equipe-nouveau-fil${nouveauChez === collegue.compte ? ' is-actif' : ''}`}
                data-testid="equipe-nouveau-fil"
                aria-pressed={nouveauChez === collegue.compte}
                onClick={() => ouvrirNouveauFil(collegue.compte)}
              >
                <span className="equipe-fil-titre">
                  ＋ {t('nouveau.bouton', { nom: collegue.nom })}
                </span>
              </button>
            )}
            {collegue && (collegue.coupe || collegue.erreur) ? (
              <p className="equipe-vide" data-testid="equipe-fils-vide">
                {collegue.erreur
                  ? t('collegue.illisible', { erreur: collegue.erreur })
                  : t('fils.coupe', { nom: collegue.nom })}
              </p>
            ) : filsAffiches.length === 0 ? (
              <p className="equipe-vide" data-testid="equipe-fils-vide">
                {t('fils.aucun')}
              </p>
            ) : (
              <ul className="equipe-fils" data-testid="equipe-fils">
                {filsAffiches.map(({ compte, nom, fil: f }) => {
                  const ouvert =
                    selection?.compte === compte && selection.conversationId === f.conversationId
                  return (
                    <li key={`${compte}/${f.conversationId}`}>
                      <button
                        type="button"
                        className={`equipe-fil-ligne${ouvert ? ' is-actif' : ''}`}
                        data-testid={`equipe-fil-${f.conversationId}`}
                        aria-pressed={ouvert}
                        onClick={() => ouvrir({ compte, conversationId: f.conversationId })}
                      >
                        <span className="equipe-fil-titre">{f.titre || f.conversationId}</span>
                        <span className="equipe-fil-meta">
                          {!collegue && (
                            <span
                              className="equipe-fil-auteur"
                              style={
                                { '--equipe-personne': couleurs.get(compte) } as React.CSSProperties
                              }
                            >
                              {nom}
                            </span>
                          )}
                          {f.projet.libelle} · {dateCourte(f.derniereActivite)}
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </nav>

          <article className="equipe-lecture" data-testid="equipe-lecture">
            {collegue && nouveauChez === collegue.compte ? (
              <>
                <header className="equipe-lecture-entete">
                  <h3 className="equipe-lecture-titre">
                    {t('nouveau.bouton', { nom: collegue.nom })}
                  </h3>
                </header>
                <EcrireChezUnCollegue
                  key={`${collegue.compte}/nouveau`}
                  compte={collegue.compte}
                  nom={collegue.nom}
                  conversationId={null}
                  projets={projets}
                  envois={envoisVers(mesEnvois.envois, collegue.compte, null)}
                  erreurDesEnvois={mesEnvois.erreur}
                  onEnvoye={mesEnvois.ajouter}
                  onVoirFil={(id) => ouvrir({ compte: collegue.compte, conversationId: id })}
                  t={t}
                />
              </>
            ) : !selection ? (
              <p className="equipe-vide">{t('fil.choisir')}</p>
            ) : fil.etat === 'chargement' ? (
              <p className="equipe-vide" role="status">
                <Spinner size={16} />
                {t('fil.chargement')}
              </p>
            ) : fil.etat === 'absent' ? (
              <p className="equipe-vide is-alerte" role="alert" data-testid="equipe-fil-absent">
                {t('fil.absent')}
              </p>
            ) : (
              <>
                <header className="equipe-lecture-entete">
                  <h3 className="equipe-lecture-titre">
                    {fil.fil.titre || fil.fil.conversationId}
                  </h3>
                  <span className="equipe-lecture-projet">{fil.fil.projet.libelle}</span>
                  <span className="equipe-lecture-origine">
                    {t('fil.origine', {
                      compte: selection.compte,
                      n: fil.fil.messages.length,
                      date: dateCourte(fil.fil.enregistreA)
                    })}
                  </span>
                </header>
                <div
                  className="equipe-messages"
                  data-testid="equipe-messages"
                  ref={zoneDesMessages}
                  onScroll={(e) => {
                    const z = e.currentTarget
                    colleAuBas.current =
                      z.scrollHeight - z.scrollTop - z.clientHeight < SUIVI_DU_BAS_PX
                  }}
                >
                  {fil.fil.messages.length === 0 && <p className="equipe-vide">{t('fil.vide')}</p>}
                  {fil.fil.messages.map((m) => (
                    <div
                      key={m.id}
                      className={`equipe-message is-${m.role === 'user' ? 'utilisateur' : 'agent'}`}
                      data-testid="equipe-message"
                    >
                      <div className="equipe-message-entete">
                        <span className="equipe-message-auteur">
                          {m.role === 'user' ? nomDe(selection.compte) : t('message.agent')}
                        </span>
                        <time dateTime={m.date}>{dateCourte(m.date)}</time>
                      </div>
                      <div className="equipe-message-corps">
                        <ReactMarkdown remarkPlugins={[remarkGfm]} components={composants}>
                          {m.texte}
                        </ReactMarkdown>
                      </div>
                    </div>
                  ))}
                </div>
                {/* Le fil reste en lecture seule : ce champ dépose une DEMANDE chez le collègue, qui
                    ne part dans son fil qu'une fois acceptée sur son poste. */}
                <footer className="equipe-lecture-pied" data-testid="equipe-lecture-pied">
                  <EcrireChezUnCollegue
                    key={`${selection.compte}/${selection.conversationId}`}
                    compte={selection.compte}
                    nom={nomDe(selection.compte)}
                    conversationId={selection.conversationId}
                    projets={[]}
                    envois={envoisVers(
                      mesEnvois.envois,
                      selection.compte,
                      selection.conversationId
                    )}
                    erreurDesEnvois={mesEnvois.erreur}
                    onEnvoye={mesEnvois.ajouter}
                    onVoirFil={(id) => ouvrir({ compte: selection.compte, conversationId: id })}
                    t={t}
                  />
                </footer>
              </>
            )}
          </article>
        </div>
      )}
    </section>
  )
}
