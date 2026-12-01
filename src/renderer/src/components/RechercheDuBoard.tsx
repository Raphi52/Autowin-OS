/**
 * L'ONGLET RECHERCHE DU BOARD (2026-12-01) : « un onglet recherche pour pouvoir chercher des
 * demandes sur un sujet ». Un champ, puis les post-it qui en parlent, du plus récent au plus ancien,
 * chacun avec le passage de ses demandes où le sujet apparaît. Le calcul est dans
 * `board-recherche.ts` ; il porte sur la carte AFFICHÉE (projets masqués exclus, collègues compris).
 */
import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { formaterDate } from '../langue'
import { useTextesBoardEtMaintenance } from '../textes-ecrans/board-et-maintenance'
import type { CarteDesBesoins } from '../../../shared/carte-des-besoins'
import {
  motsDeLaRecherche,
  rechercherDansLeBoard,
  segmentsSurlignes,
  type ResultatDeRecherche
} from './board-recherche'
import { ETAGES } from './carte-riviere'
import { lireEtatsManuels } from './etats-manuels-carte'
import './RechercheDuBoard.css'

/** Au-delà, la liste ne se lit plus : on montre les plus récents et on invite à préciser. */
const PLAFOND = 150
/** Les demandes d'un post-it montrées sous lui ; les autres sont comptées. */
const DEMANDES_MONTREES = 3

function Surligne({ texte, mots }: { texte: string; mots: readonly string[] }): React.JSX.Element {
  return (
    <>
      {segmentsSurlignes(texte, mots).map((s, i) =>
        s.trouve ? (
          <mark key={i}>{s.texte}</mark>
        ) : (
          <React.Fragment key={i}>{s.texte}</React.Fragment>
        )
      )}
    </>
  )
}

function Resultat({
  resultat,
  mots,
  ouvrir
}: {
  resultat: ResultatDeRecherche
  mots: readonly string[]
  ouvrir: (conversationId: string) => void
}): React.JSX.Element {
  const { t } = useTextesBoardEtMaintenance()
  const { tache, etage, demandes } = resultat
  const collegue = tache.derniere.collegue
  const demandeur = tache.derniere.demandeur ?? tache.demandes.find((d) => d.demandeur)?.demandeur
  const nomEtage = ETAGES.find((e) => e.cle === etage)?.nom ?? etage
  const montrees = demandes.slice(0, DEMANDES_MONTREES)
  return (
    <li className="recherche-resultat" data-testid="recherche-resultat" data-etage={etage}>
      <div className="recherche-resultat-tete">
        <span className="recherche-etage" data-etage={etage}>
          {nomEtage}
        </span>
        <button
          type="button"
          className="recherche-titre"
          disabled={Boolean(collegue)}
          title={collegue ? t('recherche.lectureSeule') : t('recherche.ouvrir')}
          onClick={() => ouvrir(tache.conversationId)}
        >
          <Surligne texte={tache.titre} mots={mots} />
        </button>
      </div>
      <div className="recherche-meta">
        <span>
          <Surligne texte={tache.projet.libelle} mots={mots} />
        </span>
        {collegue ? (
          <span>{t('recherche.collegue', { nom: collegue.nom })}</span>
        ) : (
          demandeur && (
            <span>
              <Surligne texte={demandeur.nom} mots={mots} />
            </span>
          )
        )}
        {tache.derniereActivite !== undefined && (
          <span>
            {formaterDate(tache.derniereActivite, { dateStyle: 'medium', timeStyle: 'short' })}
          </span>
        )}
      </div>
      {montrees.length > 0 && (
        <ul className="recherche-demandes">
          {montrees.map(({ demande, extrait }) => (
            <li key={`${demande.conversationId}:${demande.messageId ?? demande.rang}`}>
              <button
                type="button"
                className="recherche-extrait"
                disabled={Boolean(demande.collegue)}
                title={demande.collegue ? t('recherche.lectureSeule') : t('recherche.ouvrir')}
                onClick={() => ouvrir(demande.conversationId)}
              >
                <Surligne texte={extrait} mots={mots} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {demandes.length > montrees.length && (
        <p className="recherche-autres">
          {t('recherche.autres', { n: demandes.length - montrees.length })}
        </p>
      )}
    </li>
  )
}

export function RechercheDuBoard({
  actif,
  carte,
  ouvrir
}: {
  /** L'onglet est à l'écran : le champ reprend le focus à chaque retour, on tape aussitôt. */
  actif: boolean
  /** La carte affichée par le Board, `null` tant qu'elle se calcule. */
  carte: CarteDesBesoins | null
  ouvrir: (conversationId: string) => void
}): React.JSX.Element {
  const { t } = useTextesBoardEtMaintenance()
  const [saisie, setSaisie] = useState('')
  // Des milliers de demandes à relire à chaque touche : la frappe reste fluide, la liste suit.
  const saisieDifferee = useDeferredValue(saisie)
  const champ = useRef<HTMLInputElement>(null)
  const mots = useMemo(() => motsDeLaRecherche(saisieDifferee), [saisieDifferee])
  // Les états posés à la main sont relus à chaque retour sur l'onglet : un post-it glissé dans la
  // rivière juste avant garde ici le même étage. Masqué, l'onglet ne calcule rien.
  const resultats = useMemo(
    () =>
      carte && actif
        ? rechercherDansLeBoard(
            carte.projets,
            saisieDifferee,
            lireEtatsManuels(window.localStorage)
          )
        : [],
    [actif, carte, saisieDifferee]
  )
  const montres = resultats.slice(0, PLAFOND)
  useEffect(() => {
    if (actif) champ.current?.focus()
  }, [actif])

  return (
    <div className="recherche-board" data-testid="recherche-board">
      <div className="recherche-barre">
        <input
          ref={champ}
          type="search"
          className="input recherche-champ"
          data-testid="recherche-champ"
          placeholder={t('recherche.champ')}
          aria-label={t('recherche.champ')}
          title={t('recherche.aide')}
          value={saisie}
          onChange={(e) => setSaisie(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && saisie) {
              e.preventDefault()
              setSaisie('')
            }
          }}
        />
        {mots.length > 0 && (
          <span className="recherche-compte" data-testid="recherche-compte">
            {resultats.length === 1
              ? t('recherche.un')
              : t('recherche.plusieurs', { n: resultats.length })}
            {resultats.length > PLAFOND && <> · {t('recherche.plafond', { n: PLAFOND })}</>}
          </span>
        )}
      </div>
      <p className="recherche-aide">{t('recherche.aide')}</p>

      <div className="recherche-liste-cadre">
        {!carte ? (
          <p className="recherche-vide">{t('vue.chargement')}</p>
        ) : mots.length === 0 ? (
          <p className="recherche-vide">{t('recherche.invite')}</p>
        ) : resultats.length === 0 ? (
          <p className="recherche-vide" data-testid="recherche-aucun">
            {t('recherche.aucun', { saisie: saisieDifferee.trim() })}
          </p>
        ) : (
          <ul className="recherche-liste">
            {montres.map((r) => (
              <Resultat key={r.tache.cle} resultat={r} mots={mots} ouvrir={ouvrir} />
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
