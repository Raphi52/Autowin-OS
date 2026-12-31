/**
 * LES DEMANDES ENTRE POSTES DANS LA VUE « ÉQUIPE » (plan « Vue Équipe », lot 4).
 *
 * RÉPONDRE AUX DEMANDES REÇUES par le partage du Board (`window.api`, câblé au lot 3). Par défaut,
 * elles partent sans rien demander ; la case du menu ⚙ du Board (`AccordDesDemandesDuBoard`) le
 * règle pour ce poste. Décochée, chaque demande attend ici : Accepter, Refuser, « Toujours accepter
 * de … » (liste LOCALE du poste, jamais lue sur le partage). Cochée, n'attend ici qu'une demande dont
 * le départ a échoué (fil occupé, projet absent). Écrire chez un collègue, l'autre sens, vit avec son
 * fil ouvert dans `FilDUnCollegue.tsx`.
 * Et la pastille de l'entrée Équipe dans la navigation : le nombre de demandes en attente, tenu à
 * jour par l'événement du processus principal, pour que le destinataire la voie sans ouvrir la vue.
 *
 * La vue n'envoie que des gestes (accepter, refuser, régler) sur des demandes déjà relues et
 * validées par le processus principal, jamais leur texte. L'expéditeur
 * n'est connu que par le sous-dossier où sa demande a été lue : l'interface dit « de la part du
 * dossier <compte> », le nom qu'il s'est choisi n'est qu'un libellé. Le texte d'une demande reçue
 * est une DONNÉE d'un autre poste : affiché en texte brut, jamais interprété.
 *
 * Preload d'avant redémarrage (canaux absents) : la pastille et la section se taisent.
 */
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { Glyphe } from '../apparence/icones'
import type { DemandeRecue, EtatDesDemandesRecues } from '../../../main/board/demandes-entre-postes'
import { useTextesEquipe } from '../textes-ecrans/equipe'
import {
  commenceParUneVoyelle,
  dateCourte,
  memeCompte,
  messageDErreur,
  useDemandesRecues,
  type Traduire
} from './equipe-demandes'
import './EquipeDemandes.css'
import './PartageDeMesFils.css'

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
  t,
  onOuvrirFil
}: {
  etat: EtatDesDemandesRecues | null
  poser: Dispatch<SetStateAction<EtatDesDemandesRecues | null>>
  t: Traduire
  /** Ouvre le fil visé par une demande. Sans ce geste, « Dans votre fil … » reste du texte. */
  onOuvrirFil?: (conversationId: string) => void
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
  // Tout accepter rend la liste par collègue sans effet : ni sa case, ni ses comptes ne se montrent.
  const parCollegue = etat.toutAccepter !== true
  const listeVisible = parCollegue && autorises.length > 0
  if (demandes.length === 0 && !listeVisible && !erreur && !retour) return null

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

  /**
   * Où la demande ira. L'identifiant d'un fil vient d'un autre poste : il n'est que passé au chat,
   * qui n'ouvre le fil que s'il est à moi. Un fil neuf n'existe pas encore : rien à ouvrir.
   */
  const cible = (d: DemandeRecue): React.ReactNode => {
    if (!('conversationId' in d.cible))
      return t('recues.cibleProjet', { projet: d.cible.nouveauFil.projet })
    const { conversationId } = d.cible
    const texte = t('recues.cibleFil', { fil: conversationId })
    if (!onOuvrirFil) return texte
    return (
      <button
        type="button"
        className="equipe-demande-ouvrir"
        onClick={() => onOuvrirFil(conversationId)}
      >
        {texte}
      </button>
    )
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
                <p className="equipe-demande-cible">{cible(d)}</p>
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
                  {parCollegue && (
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
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
      {/* La liste « autoriser sans demander » se retire d'ici même quand aucune demande n'attend :
          sinon une autorisation donnée une fois ne se reprendrait plus. */}
      {listeVisible && (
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
              {c} <Glyphe>✕</Glyphe>
            </button>
          ))}
        </div>
      )}
    </section>
  )
}

/**
 * « Lancer les demandes des collègues sans me demander », dans le menu ⚙ du Board sous « Partager mes
 * fils » : cochée par défaut. Décochée, chaque demande attend l'accord de ce poste dans la section
 * « Demandes reçues ». L'état suit l'événement du processus principal, comme cette section. Preload
 * ou processus principal d'avant ce réglage (canal ou champ absent) : la case grisée le dit.
 */
export function AccordDesDemandesDuBoard(): React.JSX.Element {
  const { t } = useTextesEquipe()
  const { etat, poser } = useDemandesRecues()
  const [enCours, setEnCours] = useState(false)
  const [echec, setEchec] = useState<string | null>(null)
  const vivant = useRef(true)
  useEffect(() => {
    vivant.current = true
    return () => {
      vivant.current = false
    }
  }, [])

  const regler = window.api?.accepterToutSansDemander
  const connu = typeof etat?.toutAccepter === 'boolean'
  const disponible = typeof regler === 'function' && connu

  const basculer = async (actif: boolean): Promise<void> => {
    if (!regler) return
    setEnCours(true)
    try {
      const r = await regler(actif)
      if (!vivant.current) return
      if (r.ok) {
        poser((avant) => (avant ? { ...avant, toutAccepter: r.toutAccepter } : avant))
        setEchec(null)
      } else setEchec(r.erreur)
    } catch (e) {
      if (vivant.current) setEchec(messageDErreur(e))
    } finally {
      if (vivant.current) setEnCours(false)
    }
  }

  return (
    <div className="besoins-rouage-partage" data-testid="besoins-rouage-accord">
      <div className="equipe-partage">
        <label className="equipe-partage-interrupteur" title={t('accord.aide')}>
          <input
            type="checkbox"
            data-testid="equipe-tout-accepter"
            checked={etat?.toutAccepter ?? true}
            disabled={!disponible || enCours}
            onChange={(e) => void basculer(e.currentTarget.checked)}
          />
          <span>{t('accord.libelle')}</span>
        </label>
        {etat && !disponible && (
          <span className="equipe-partage-etat">{t('accord.indisponible')}</span>
        )}
      </div>
      {echec && (
        <p className="besoins-rouage-partage-echec" role="alert">
          {t('recues.echecGeste', { erreur: echec })}
        </p>
      )}
    </div>
  )
}
