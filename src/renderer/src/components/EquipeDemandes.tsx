/**
 * LES DEMANDES ENTRE POSTES DANS LA VUE « ÉQUIPE » (plan « Vue Équipe », lot 4).
 *
 * Les deux sens d'une demande, par le partage du Board (`window.api`, câblé au lot 3) :
 *  - ÉCRIRE CHEZ UN COLLÈGUE : dans son fil ouvert (`{ conversationId }`) ou dans un fil neuf d'un de
 *    ses projets (`{ nouveauFil: { projet } }`), puis suivre chaque envoi : en attente, accepté (avec le
 *    lien vers le fil, relu toutes les 10 s comme les autres) ou refusé ;
 *  - RÉPONDRE AUX DEMANDES REÇUES : Accepter, Refuser, « Toujours accepter de … » (liste LOCALE du
 *    poste, jamais lue sur le partage).
 * Et la pastille de l'entrée Équipe dans la navigation : le nombre de demandes en attente, tenu à
 * jour par l'événement du processus principal, pour que le destinataire la voie sans ouvrir la vue.
 *
 * Rien ne part sans l'accord du destinataire : la vue n'envoie que des gestes (accepter, refuser) sur
 * des demandes déjà relues et validées par le processus principal, jamais leur texte. L'expéditeur
 * n'est connu que par le sous-dossier où sa demande a été lue : l'interface dit « de la part du
 * dossier <compte> », le nom qu'il s'est choisi n'est qu'un libellé. Le texte d'une demande reçue
 * est une DONNÉE d'un autre poste : affiché en texte brut, jamais interprété.
 *
 * Preload d'avant redémarrage (canaux absents) : la pastille et la section se taisent, le champ
 * d'écriture dit de redémarrer.
 */
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type {
  DemandeRecue,
  EnvoiSuivi,
  EtatDesDemandesRecues
} from '../../../main/board/demandes-entre-postes'
import type { CibleDeLaDemande, ProjetDuFilPartage } from '../../../shared/fils-partages'
import { useTextesEquipe } from '../textes-ecrans/equipe'
import {
  commenceParUneVoyelle,
  dateCourte,
  memeCompte,
  messageDErreur,
  useDemandesRecues,
  type Traduire
} from './equipe-demandes'
import './EquipeView.css'

// ———————————————————————————————————————————————————————————————— demandes reçues

/** La pastille de l'entrée Équipe : le nombre de demandes en attente, rien quand il n'y en a pas. */
export function PastilleDemandesEquipe(): React.JSX.Element | null {
  const { t } = useTextesEquipe()
  const { etat } = useDemandesRecues()
  const n = etat?.demandes.length ?? 0
  if (n === 0) return null
  const aide = t(n === 1 ? 'pastille.une' : 'pastille.plusieurs', { n })
  return (
    <span
      className="equipe-pastille nav-alert-badge"
      data-testid="nav-equipe-demandes"
      title={aide}
      aria-label={aide}
    >
      {n > 99 ? '99+' : n}
    </span>
  )
}

type Retour = { texte: string; alerte: boolean }

/** La section « Demandes reçues » : chaque demande avec Accepter, Refuser et « Toujours accepter ». */
export function DemandesRecues({
  etat,
  poser,
  t
}: {
  etat: EtatDesDemandesRecues | null
  poser: Dispatch<SetStateAction<EtatDesDemandesRecues | null>>
  t: Traduire
}): React.JSX.Element | null {
  /** La demande dont un geste attend sa réponse : ses boutons sont grisés, pas de double clic. */
  const [enCours, setEnCours] = useState<string | null>(null)
  const [retour, setRetour] = useState<Retour | null>(null)
  const vivant = useRef(true)
  useEffect(() => {
    vivant.current = true
    return () => {
      vivant.current = false
    }
  }, [])

  if (!etat) return null
  const { demandes, autorises, erreur } = etat
  if (demandes.length === 0 && autorises.length === 0 && !erreur && !retour) return null

  /** Retire la demande traitée tout de suite ; l'événement du processus principal confirmera. */
  const retirer = (d: DemandeRecue): void =>
    poser((avant) =>
      avant
        ? {
            ...avant,
            demandes: avant.demandes.filter(
              (x) => !(memeCompte(x.compte, d.compte) && x.id === d.id)
            )
          }
        : avant
    )

  const geste = async (
    d: DemandeRecue,
    faire: () => Promise<{ ok: true; conversationId?: string } | { ok: false; erreur: string }>,
    reussi: (conversationId?: string) => string
  ): Promise<void> => {
    setEnCours(`${d.compte}/${d.id}`)
    try {
      const r = await faire()
      if (!vivant.current) return
      if (r.ok) {
        retirer(d)
        setRetour({ texte: reussi(r.conversationId), alerte: false })
      } else setRetour({ texte: t('recues.echecGeste', { erreur: r.erreur }), alerte: true })
    } catch (e) {
      if (vivant.current)
        setRetour({ texte: t('recues.echecGeste', { erreur: messageDErreur(e) }), alerte: true })
    } finally {
      if (vivant.current) setEnCours(null)
    }
  }

  const accepter = (d: DemandeRecue): void => {
    const api = window.api?.accepterDemande
    if (!api) return
    void geste(
      d,
      () => api(d.compte, d.id),
      (fil) =>
        t(commenceParUneVoyelle(d.nom) ? 'recues.accepteeElide' : 'recues.acceptee', {
          nom: d.nom,
          fil: fil ?? ''
        })
    )
  }

  const refuser = (d: DemandeRecue): void => {
    const api = window.api?.refuserDemande
    if (!api) return
    void geste(
      d,
      () => api(d.compte, d.id),
      () =>
        t(commenceParUneVoyelle(d.nom) ? 'recues.refuseeElide' : 'recues.refusee', { nom: d.nom })
    )
  }

  const autoriser = async (compte: string, actif: boolean): Promise<void> => {
    const api = window.api?.autoriserSansDemander
    if (!api) return
    try {
      const r = await api(compte, actif)
      if (!vivant.current) return
      if (r.ok) poser((avant) => (avant ? { ...avant, autorises: r.autorises } : avant))
      else setRetour({ texte: t('recues.echecGeste', { erreur: r.erreur }), alerte: true })
    } catch (e) {
      if (vivant.current)
        setRetour({ texte: t('recues.echecGeste', { erreur: messageDErreur(e) }), alerte: true })
    }
  }

  return (
    <section
      className="equipe-demandes"
      data-testid="equipe-demandes"
      aria-label={t('recues.titre')}
    >
      <h3 className="equipe-listes-titre">
        {t('recues.titre')}
        {demandes.length > 0 && <span className="equipe-demandes-nombre">{demandes.length}</span>}
      </h3>
      {erreur && (
        <p className="equipe-demandes-retour is-alerte" role="alert">
          {t('recues.echecReleve', { erreur })}
        </p>
      )}
      {retour && (
        <p
          className={`equipe-demandes-retour${retour.alerte ? ' is-alerte' : ''}`}
          role={retour.alerte ? 'alert' : 'status'}
          data-testid="equipe-demandes-retour"
        >
          {retour.texte}
        </p>
      )}
      {demandes.length > 0 && (
        <ul className="equipe-demandes-liste">
          {demandes.map((d) => {
            const occupe = enCours === `${d.compte}/${d.id}`
            const autorise = autorises.some((c) => memeCompte(c, d.compte))
            return (
              <li
                key={`${d.compte}/${d.id}`}
                className="equipe-demande"
                data-testid={`equipe-demande-${d.id}`}
              >
                <div className="equipe-demande-entete">
                  <span className="equipe-demande-origine">
                    {t('recues.origine', { nom: d.nom, compte: d.compte })}
                  </span>
                  <time dateTime={d.creeA}>{t('recues.date', { date: dateCourte(d.creeA) })}</time>
                </div>
                <p className="equipe-demande-texte">{d.texte}</p>
                <p className="equipe-demande-cible">
                  {'conversationId' in d.cible
                    ? t('recues.cibleFil', { fil: d.cible.conversationId })
                    : t('recues.cibleProjet', { projet: d.cible.nouveauFil.projet })}
                </p>
                {d.erreur && (
                  <p className="equipe-demande-erreur" role="alert">
                    {t('recues.erreurLancement', { erreur: d.erreur })}
                  </p>
                )}
                <div className="equipe-demande-actions">
                  <button
                    type="button"
                    className="btn btn-sm btn-accent"
                    data-testid={`equipe-demande-accepter-${d.id}`}
                    disabled={occupe || !window.api?.accepterDemande}
                    onClick={() => accepter(d)}
                  >
                    {t('recues.accepter')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    data-testid={`equipe-demande-refuser-${d.id}`}
                    disabled={occupe || !window.api?.refuserDemande}
                    onClick={() => refuser(d)}
                  >
                    {t('recues.refuser')}
                  </button>
                  <label
                    className="equipe-demande-toujours"
                    title={t('recues.toujoursAide', { compte: d.compte })}
                  >
                    <input
                      type="checkbox"
                      data-testid={`equipe-demande-toujours-${d.id}`}
                      checked={autorise}
                      disabled={!window.api?.autoriserSansDemander}
                      onChange={(e) => void autoriser(d.compte, e.currentTarget.checked)}
                    />
                    <span>
                      {t(
                        commenceParUneVoyelle(d.nom) ? 'recues.toujoursElide' : 'recues.toujours',
                        {
                          nom: d.nom
                        }
                      )}
                    </span>
                  </label>
                </div>
              </li>
            )
          })}
        </ul>
      )}
      {/* La liste « autoriser sans demander » se retire d'ici même quand aucune demande n'attend :
          sinon une autorisation donnée une fois ne se reprendrait plus. */}
      {autorises.length > 0 && (
        <div className="equipe-autorises" data-testid="equipe-autorises">
          <span>{t('recues.autorises')}</span>
          {autorises.map((c) => (
            <button
              key={c}
              type="button"
              className="btn btn-sm"
              data-testid={`equipe-autorise-retirer-${c}`}
              title={t('recues.retirer', { compte: c })}
              aria-label={t('recues.retirer', { compte: c })}
              onClick={() => void autoriser(c, false)}
            >
              {c} ✕
            </button>
          ))}
        </div>
      )}
    </section>
  )
}

// ———————————————————————————————————————————————————————————————— écrire chez un collègue

/** L'état de chaque envoi, sous le champ : en attente, accepté (lien vers le fil) ou refusé. */
function SuiviDesEnvois({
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
    <ul className="equipe-envois" data-testid="equipe-envois" aria-label={t('envois.titre')}>
      {envois.map((e) => (
        <li
          key={e.id}
          className={`equipe-envoi is-${e.statut}`}
          data-testid={`equipe-envoi-${e.id}`}
        >
          <p className="equipe-envoi-texte">{e.texte}</p>
          <p className="equipe-envoi-etat">
            <span>{t('envoi.date', { date: dateCourte(e.creeA) })}</span>
            <span className="equipe-envoi-statut" data-testid="equipe-envoi-statut">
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
  envois,
  erreurDesEnvois,
  onEnvoye,
  onVoirFil,
  t
}: {
  compte: string
  nom: string
  conversationId: string | null
  projets: readonly ProjetDuFilPartage[]
  /** Déjà filtrés sur cette cible (`envoisVers`). */
  envois: readonly EnvoiSuivi[]
  erreurDesEnvois: string | null
  onEnvoye: (envoi: EnvoiSuivi) => void
  onVoirFil: (conversationId: string) => void
  t: Traduire
}): React.JSX.Element {
  const [texte, setTexte] = useState('')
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
  const pret = disponible && !enCours && texte.trim() !== '' && (!nouveau || projet !== '')

  const envoyer = async (): Promise<void> => {
    const api = window.api?.envoyerDemandeAUnPoste
    if (!api || !pret) return
    const propre = texte.trim()
    const cible: CibleDeLaDemande = nouveau ? { nouveauFil: { projet } } : { conversationId }
    setEnCours(true)
    setErreur(null)
    try {
      const r = await api(compte, propre, cible)
      if (!vivant.current) return
      if (r.ok) {
        setTexte('')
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
      {envois.length > 0 && (
        <SuiviDesEnvois envois={envois} filOuvert={conversationId} onVoirFil={onVoirFil} t={t} />
      )}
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
        <form
          className="equipe-ecrire-formulaire"
          onSubmit={(e) => {
            e.preventDefault()
            void envoyer()
          }}
        >
          {nouveau && (
            <label className="equipe-ecrire-projet">
              <span>{t('nouveau.projet')}</span>
              <select
                className="select"
                data-testid="equipe-ecrire-projet"
                value={projet}
                onChange={(e) => setProjet(e.currentTarget.value)}
              >
                {projets.map((p) => (
                  <option key={p.cle} value={p.cle} title={p.cle}>
                    {p.libelle}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="equipe-ecrire-ligne">
            <textarea
              className="input"
              data-testid="equipe-ecrire-texte"
              rows={2}
              value={texte}
              placeholder={t('ecrire.libelle')}
              aria-label={t('ecrire.libelle')}
              onChange={(e) => setTexte(e.currentTarget.value)}
              onKeyDown={(e) => {
                // Ctrl+Entrée envoie ; Entrée seule passe à la ligne, comme dans un long message.
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault()
                  void envoyer()
                }
              }}
            />
            <button
              type="submit"
              className="btn btn-accent"
              data-testid="equipe-ecrire-envoyer"
              disabled={!pret}
            >
              {enCours ? t('ecrire.envoi') : t('ecrire.envoyer')}
            </button>
          </div>
          {erreur && (
            <p
              className="equipe-ecrire-note is-alerte"
              role="alert"
              data-testid="equipe-ecrire-erreur"
            >
              {t('ecrire.echec', { erreur })}
            </p>
          )}
          <p className="equipe-ecrire-note">
            {nouveau
              ? t('nouveau.aide', { nom })
              : t(commenceParUneVoyelle(nom) ? 'ecrire.aideElide' : 'ecrire.aide', { nom })}
          </p>
        </form>
      )}
    </div>
  )
}
