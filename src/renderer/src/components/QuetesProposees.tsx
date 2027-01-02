import { useEffect, useRef, useState } from 'react'
import { localeDeLangue } from '../../../shared/langue'
import { MOMENTS, type ProjetAQuetes, type QueteProposee } from '../../../shared/quetes-proposees'
import { Glyphe } from '../apparence/icones'
import { langueCourante } from '../langue'
import { useTextesQuetesProposees } from '../textes-ecrans/quetes-proposees'
import { EtapeDetaillee } from './EtapeDetaillee'
import { masquerLeGuide, useGuideMasque } from './guide-masque'
import { RubriqueDeQuetes } from './RubriqueDeQuetes'
import './QuetesProposees.css'

/** Une étude ou une quête dure des minutes : leur avancée se guette à ce rythme, et seulement pendant elles. */
const GUET_MS = 5_000

type T = ReturnType<typeof useTextesQuetesProposees>['t']
type Gestes = {
  lancer: (quete: QueteProposee) => void
  ecarter: (quete: QueteProposee) => void
}

/** Un événement sans message : le chat affiche ce fil, rien n'y est écrit. */
const voirLeFil = (conversationId: string): void =>
  void window.dispatchEvent(
    new CustomEvent('autowin:prefill-conversation', { detail: { conversationId } })
  )

function Detail({ quete, t }: { quete: QueteProposee; t: T }): React.JSX.Element {
  return (
    <>
      <ol>
        {quete.etapes.map((etape, i) => (
          <li key={etape}>
            <EtapeDetaillee
              titre={etape}
              pourquoi={quete.details?.[i]?.pourquoi || quete.pourquoi}
              comment={quete.details?.[i]?.comment || t('proposees.sansComment')}
            />
          </li>
        ))}
      </ol>
      {quete.preuve && (
        <div className="quete-dit" title={quete.preuve.citation}>
          {t('proposees.vuDans', { fichier: quete.preuve.fichier })}
        </div>
      )}
    </>
  )
}

/** Pourquoi elle est là : ce que le projet en montre, et les mots qui l'ont fait naître. */
function Raison({ quete, t }: { quete: QueteProposee; t: T }): React.JSX.Element {
  return (
    <>
      <p>{quete.pourquoi}</p>
      {quete.demande && (
        <div className="quete-dit">
          {t('proposees.demandee', { extrait: quete.demande.extrait })}
        </div>
      )}
    </>
  )
}

function GestesDeLaQuete({
  quete,
  gestes,
  t
}: {
  quete: QueteProposee
  gestes: Gestes
  t: T
}): React.JSX.Element {
  const { suivi } = quete
  return (
    <div className="quete-gestes">
      {suivi ? (
        <>
          <button type="button" onClick={() => voirLeFil(suivi.fil)}>
            {t('proposees.voir')}
          </button>
        </>
      ) : (
        <>
          <button type="button" className="chemin-lancer" onClick={() => gestes.lancer(quete)}>
            {t('proposees.lancer')}
          </button>
        </>
      )}
      {suivi?.etat !== 'en-cours' && (
        <button type="button" onClick={() => gestes.ecarter(quete)}>
          {t('ecarter')}
        </button>
      )}
    </div>
  )
}

/** La quête du moment, seule en clair : c'est elle qu'il faut faire, le reste attend son tour. */
function QueteDuMoment({
  quete,
  gestes,
  t
}: {
  quete: QueteProposee
  gestes: Gestes
  t: T
}): React.JSX.Element {
  const rang = MOMENTS.indexOf(quete.moment)
  const moment = t(`moment.${quete.moment}`)
  return (
    <div className="chemin-moment" data-testid="quete-du-moment">
      <div
        className="chemin-pas"
        role="img"
        aria-label={t('proposees.rang', { moment, rang: rang + 1, total: MOMENTS.length })}
      >
        {MOMENTS.map((m, i) => (
          <i key={m} data-pas={i < rang ? 'fait' : i === rang ? 'ici' : 'apres'} />
        ))}
      </div>
      <div className="quete-dit">
        {moment}
        {quete.suivi && <b data-etat={quete.suivi.etat}> · {t(`suivi.${quete.suivi.etat}`)}</b>}
      </div>
      <div className="chemin-titre">{quete.titre}</div>
      <Raison quete={quete} t={t} />
      <GestesDeLaQuete quete={quete} gestes={gestes} t={t} />
      <details>
        <summary>{t('proposees.etapes', { n: quete.etapes.length })}</summary>
        <Detail quete={quete} t={t} />
      </details>
    </div>
  )
}

/**
 * LE CHEMIN D'UN PROJET : la quête à faire maintenant, puis les suivantes, repliées. Rien ne s'y écrit : les
 * messages des fils le mettent à jour, et l'écran le relit quand l'app le dit. Un projet à la fois,
 * pour que le bouton dise exactement ce qu'il étudie, donc ce qu'il coûte.
 */
export function QuetesProposees({ visible }: { visible: boolean }): React.JSX.Element | null {
  const { t } = useTextesQuetesProposees()
  const [projets, setProjets] = useState<ProjetAQuetes[] | null>(null)
  const [choisi, setChoisi] = useState<string>()
  const [panne, setPanne] = useState(false)
  const numero = useRef(0)
  const suivre = async (
    demande: Promise<ProjetAQuetes[] | null> | undefined
  ): Promise<ProjetAQuetes[] | null> => {
    if (!demande) return null
    const moi = ++numero.current
    try {
      const lus = await demande
      // Une réponse partie avant un geste plus récent le déferait à l'écran.
      if (lus && moi === numero.current) {
        setProjets(lus)
        setPanne(false)
      }
      return lus
    } catch (erreur) {
      console.warn('[quêtes] chemin :', erreur)
      if (moi === numero.current) setPanne(true)
      return null
    }
  }
  const occupe =
    projets?.some(
      (p) =>
        p.enchaine ||
        p.etude === 'en-cours' ||
        p.etude === 'attente' ||
        p.quetes.some((q) => q.suivi)
    ) ?? false
  useEffect(() => {
    if (!visible) return
    // Différé : la lecture ne se fait pas pendant le rendu, et un aller-retour rapide n'en lance pas deux.
    const premiere = setTimeout(() => void suivre(window.api?.quetesProposees?.()), 0)
    const guet = occupe
      ? setInterval(() => void suivre(window.api?.quetesProposees?.()), GUET_MS)
      : undefined
    const sourd = window.api?.onAppEvent?.((e) => {
      if (e.type === 'refresh' && e.scope === 'quetes') void suivre(window.api?.quetesProposees?.())
    })
    return () => {
      sourd?.()
      clearTimeout(premiere)
      clearInterval(guet)
    }
  }, [visible, occupe])

  const projet = projets?.find((p) => p.cle === choisi) ?? projets?.[0]
  const guideMasque = useGuideMasque(projet?.cle)
  if (!projets) return null
  if (!projet) return null
  const enEtude = projet.etude === 'en-cours' || projet.etude === 'attente'
  const gestes: Gestes = {
    lancer: (quete) =>
      void suivre(window.api.quetesProposeesLancer(projet.cle, quete.id)).then((lus) => {
        const fil = lus?.find((p) => p.cle === projet.cle)?.quetes.find((q) => q.id === quete.id)
          ?.suivi?.fil
        if (fil) voirLeFil(fil)
      }),
    ecarter: (quete) => void suivre(window.api.quetesProposeesEcarter(projet.cle, quete.id))
  }
  const [premiere, ...suivantes] = projet.quetes
  const etat = enEtude
    ? t(projet.etude === 'attente' ? 'proposees.attente' : 'proposees.enCours')
    : projet.abouti
      ? projet.aEssayer
        ? t('proposees.aEssayer', { n: projet.aEssayer })
        : t('proposees.abouti')
      : premiere
        ? ''
        : projet.etude === 'faite'
          ? t('proposees.aucune')
          : t(projet.etude === 'echec' ? 'proposees.echec' : 'proposees.jamais')
  const date = projet.etudieLe
    ? new Intl.DateTimeFormat(localeDeLangue(langueCourante()), {
        day: 'numeric',
        month: 'long'
      }).format(projet.etudieLe)
    : ''
  return (
    <RubriqueDeQuetes
      id="chemin"
      className="proposees"
      testId="quetes-proposees"
      icone="boussole"
      ton="ok"
      nom={t('proposees')}
      resume={projet.libelle}
      cote={
        <button
          type="button"
          className="proposees-actualiser"
          disabled={enEtude}
          title={t('proposees.actualiserAide', { projet: projet.libelle })}
          onClick={() => void suivre(window.api.quetesProposeesEtudier(projet.cle))}
        >
          <Glyphe>↻</Glyphe>
          <span>{t('proposees.actualiser')}</span>
        </button>
      }
    >
      {projets.length > 1 ? (
        <select
          aria-label={t('proposees.projet')}
          value={projet.cle}
          onChange={(e) => setChoisi(e.target.value)}
        >
          {projets.map((p) => (
            <option key={p.cle} value={p.cle}>
              {p.libelle}
            </option>
          ))}
        </select>
      ) : (
        <div className="quete-dit">{projet.libelle}</div>
      )}
      {projet.ideal && (
        <p className="proposees-ideal" title={date && t('proposees.etudieLe', { date })}>
          {projet.ideal}
        </p>
      )}
      {(etat || panne) && (
        <p className="proposees-etat" role={panne ? 'alert' : 'status'}>
          {enEtude && <span className="quete-marque" data-etat="en-cours" aria-hidden="true" />}
          {panne ? t('proposees.panne') : etat}
        </p>
      )}
      {premiere && <QueteDuMoment key={premiere.id} quete={premiere} gestes={gestes} t={t} />}
      <label className="chemin-enchainer" title={t('proposees.enchainerAide')}>
        <input
          type="checkbox"
          checked={projet.enchaine}
          onChange={(e) =>
            void suivre(window.api.quetesProposeesEnchainer(projet.cle, e.target.checked))
          }
        />
        {t('proposees.enchainer')}
      </label>
      {guideMasque && (
        <div className="quete-gestes">
          <button type="button" onClick={() => masquerLeGuide(projet.cle, false)}>
            {t('proposees.guide')}
          </button>
        </div>
      )}
      {suivantes.length > 0 && (
        <details className="chemin-ensuite">
          <summary>{t('proposees.ensuite', { n: suivantes.length })}</summary>
          <ul>
            {suivantes.map((quete) => (
              <li key={quete.id}>
                <details>
                  <summary>
                    <span>{quete.titre}</span>
                    <small>
                      {t(`moment.${quete.moment}`)} · {t(`effort.${quete.effort}`)}
                      {quete.audacieuse && <b> · {t('proposees.audacieuse')}</b>}
                    </small>
                  </summary>
                  <Raison quete={quete} t={t} />
                  <Detail quete={quete} t={t} />
                  <GestesDeLaQuete quete={quete} gestes={gestes} t={t} />
                </details>
              </li>
            ))}
          </ul>
        </details>
      )}
    </RubriqueDeQuetes>
  )
}
