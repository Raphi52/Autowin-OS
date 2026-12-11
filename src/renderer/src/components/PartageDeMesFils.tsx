/**
 * « PARTAGER MES FILS » : la case qui coupe ou rétablit la recopie de MES fils dans le dossier du
 * Board, et l'état de leur dernier envoi. Elle vit dans le menu ⚙ du Board (`RouageDuBoard.tsx`, par
 * `PartageDeMesFilsDuBoard`), sous « Ton nom sur le Board » : c'est un réglage du partage, comme le
 * nom. `PartageDeMesFils` seul ne lit rien : il rend l'état qu'on lui donne.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { EtatDuPartageDesFils } from '../../../shared/fils-partages'
import { formaterDate } from '../langue'
import { useTextesEquipe } from '../textes-ecrans/equipe'
import { messageDErreur, type Traduire } from './equipe-demandes'
import './PartageDeMesFils.css'

/** L'interrupteur « Partager mes fils » et l'état de l'écriture de MES fils. */
export function PartageDeMesFils({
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

/**
 * La case dans le menu ⚙ du Board : son état se relit à chaque OUVERTURE du menu, jamais menu fermé
 * (`filsDesCollegues` relit aussi l'index de chaque collègue sur le partage). Preload d'avant
 * redémarrage (canaux absents) : la case grisée le dit.
 */
export function PartageDeMesFilsDuBoard({ ouvert }: { ouvert: boolean }): React.JSX.Element {
  const { t } = useTextesEquipe()
  const [partage, setPartage] = useState<EtatDuPartageDesFils | undefined>(undefined)
  const [enCours, setEnCours] = useState(false)
  const [echec, setEchec] = useState<string | null>(null)
  const vivant = useRef(true)
  useEffect(() => {
    vivant.current = true
    return () => {
      vivant.current = false
    }
  }, [])

  const relire = useCallback(async (): Promise<void> => {
    const lire = window.api?.filsDesCollegues
    if (!lire) return
    try {
      const lu = await lire()
      if (!vivant.current) return
      if (!lu?.partage) throw new Error('réponse illisible')
      setPartage(lu.partage)
      setEchec(null)
    } catch (e) {
      if (vivant.current) setEchec(messageDErreur(e))
    }
  }, [])

  useEffect(() => {
    if (!ouvert) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- relecture IPC à l'ouverture du menu : ses setState n'arrivent qu'après la réponse du processus principal (après `await`), aucune valeur n'est dérivable au rendu
    void relire()
  }, [ouvert, relire])

  const basculer = async (actif: boolean): Promise<void> => {
    const partager = window.api?.partagerMesFils
    if (!partager) return
    setEnCours(true)
    try {
      await partager(actif)
      if (vivant.current) setPartage((avant) => (avant ? { ...avant, actif } : avant))
    } catch (e) {
      if (vivant.current) setEchec(messageDErreur(e))
    } finally {
      if (vivant.current) setEnCours(false)
    }
    void relire()
  }

  return (
    <div className="besoins-rouage-partage" data-testid="besoins-rouage-partage">
      <PartageDeMesFils
        partage={partage}
        disponible={
          typeof window.api?.filsDesCollegues === 'function' &&
          typeof window.api?.partagerMesFils === 'function'
        }
        enCours={enCours}
        onBasculer={(actif) => void basculer(actif)}
        t={t}
      />
      {echec && (
        <p className="besoins-rouage-partage-echec" role="alert">
          {t('recues.echecGeste', { erreur: echec })}
        </p>
      )}
    </div>
  )
}
