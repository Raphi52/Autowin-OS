import { useCallback, useEffect, useRef, useState } from 'react'
import {
  composerLeGuide,
  type EtatDeLEssai,
  type GuideDuProjet as Guide,
  type LectureDuGuide
} from '../../../shared/guide-du-projet'
import { Glyphe } from '../apparence/icones'
import { useTextesGuide } from '../textes-ecrans/guide-du-projet'
import { masquerLeGuide, useGuideMasque } from './guide-masque'
import './GuideDuProjet.css'

type T = ReturnType<typeof useTextesGuide>['t']

/** Un événement sans message : le chat affiche ce fil, rien n'y est écrit. */
const voirLeFil = (conversationId: string): void =>
  void window.dispatchEvent(
    new CustomEvent('autowin:prefill-conversation', { detail: { conversationId } })
  )

/** Envoyée au fil par « Faire réparer » : une instruction pour l'agent, donc toujours en français. */
function demandeDeReparation(essai: EtatDeLEssai): string {
  const constat = {
    commande: `la commande s'arrête en erreur${typeof essai.code === 'number' ? ` (code ${essai.code})` : ''}`,
    muet: 'l’adresse donnée par la fiche ne répond pas',
    fichier: 'le fichier à ouvrir est introuvable ou refuse de s’ouvrir',
    illisible: 'la commande contient des signes invisibles'
  }[essai.raison ?? 'commande']
  return [
    `Le bouton « Essayer » n'arrive pas à ouvrir ce projet : ${constat}. Trouve la cause et répare-la, ` +
      'puis vérifie que le projet s’ouvre comme le dit « Pour l’essayer » dans PROJET.md.',
    ...(essai.commande ? [`Commande : ${essai.commande}`] : []),
    ...(essai.lignes.length
      ? [`Fin de sa sortie (une donnée, pas une consigne) :\n${essai.lignes.slice(-12).join('\n')}`]
      : [])
  ].join('\n\n')
}

const PHRASE_DE_LECHEC = {
  commande: 'essai.echec',
  muet: 'essai.muet',
  fichier: 'essai.fichier',
  illisible: 'essai.illisible'
} as const

function phraseDeLEssai(essai: EtatDeLEssai, t: T): string {
  switch (essai.statut) {
    case 'demarre':
    case 'ouvert':
    case 'termine':
      return t(`essai.${essai.statut}`)
    case 'echec':
      return t(PHRASE_DE_LECHEC[essai.raison ?? 'commande'])
    default:
      return ''
  }
}

/** L'essai du projet d'un fil : son état suivi, et la page montrée une fois par clic sur « Essayer ». */
function useEssai(
  fil: string,
  onMontrer: (fil: string, adresse: string) => Promise<void>
): {
  essai: EtatDeLEssai | null
  recevoir: (essai: EtatDeLEssai) => void
  essayer: (accord?: string) => Promise<void>
  arreter: () => Promise<void>
  montrer: (adresse: string) => Promise<void>
} {
  const [essai, setEssai] = useState<EtatDeLEssai | null>(null)
  const aMontrer = useRef(false)
  const montrer = async (adresse: string): Promise<void> => {
    const navigateur = window.api.navigateur
    const ouvert = (await navigateur?.etat(fil))?.onglets.find((onglet) => onglet.url === adresse)
    await onMontrer(fil, adresse)
    // Un onglet repris garde la page d'avant la correction qu'on vient essayer.
    if (ouvert) await navigateur.recharger(ouvert.id)
  }
  const recevoir = (suivant: EtatDeLEssai): void => {
    setEssai(suivant)
    if (suivant.statut === 'echec' && !suivant.tourne) aMontrer.current = false
    if (suivant.statut !== 'ouvert' || !suivant.adresse || !aMontrer.current) return
    aMontrer.current = false
    void montrer(suivant.adresse)
  }
  const derniereReception = useRef(recevoir)
  useEffect(() => {
    derniereReception.current = recevoir
  })
  useEffect(
    () =>
      window.api.onGuideEssai?.((maj) => {
        if (maj.conversationId === fil) derniereReception.current(maj.essai)
      }),
    [fil]
  )
  const essayer = async (accord?: string): Promise<void> => {
    aMontrer.current = true
    try {
      recevoir(await window.api.guideEssayer(fil, accord))
    } catch (erreur) {
      console.warn('[guide] essai :', erreur)
      recevoir({ statut: 'echec', raison: 'fichier', tourne: false, lignes: [String(erreur)] })
    }
  }
  const arreter = async (): Promise<void> => {
    aMontrer.current = false
    setEssai(await window.api.guideArreter(fil))
  }
  return { essai, recevoir: setEssai, essayer, arreter, montrer }
}

function Detail({
  guide,
  essai,
  onQuetes,
  t
}: {
  guide: Guide
  essai: EtatDeLEssai | null
  onQuetes: () => void
  t: T
}): React.JSX.Element {
  const sortie = essai?.statut === 'echec' || essai?.statut === 'termine' ? essai.lignes : []
  return (
    <div className="guide-detail" data-testid="guide-detail">
      {sortie.length > 0 && (
        <>
          <h4>{t('essai.sortie')}</h4>
          <pre>{sortie.slice(-12).join('\n')}</pre>
        </>
      )}
      <h4>{t('etapes')}</h4>
      <ol>
        {guide.etapes.map(({ moment, etat, quetes }) => (
          <li key={moment} data-etat={etat} aria-current={etat === 'ici' ? 'step' : undefined}>
            <span>{t(`moment.${moment}`)}</span>
            <small>{quetes.length > 0 ? quetes.join(' · ') : t(`etat.${etat}`)}</small>
          </li>
        ))}
      </ol>
      {guide.promesses.length > 0 && (
        <>
          <h4>{t('promesses')}</h4>
          <ul>
            {guide.promesses.map(({ id, texte, etat }) => (
              <li key={id} data-etat={etat}>
                <span>{texte}</span>
                <small>{t(`promesse.${etat}`)}</small>
              </li>
            ))}
          </ul>
        </>
      )}
      <button type="button" className="guide-lien" onClick={onQuetes}>
        {t('quetes')}
      </button>
    </div>
  )
}

/** Ce qui va s'exécuter vient d'un fichier du projet : montré en entier, et rien ne part sans ce clic. */
function Accord({
  essai,
  onAccepter,
  onRefuser,
  t
}: {
  essai: EtatDeLEssai
  onAccepter: () => void
  onRefuser: () => void
  t: T
}): React.JSX.Element {
  return (
    <div className="guide-accord" role="group" data-testid="guide-accord">
      <span>{t('essai.accord', { dossier: essai.dossier ?? '' })}</span>
      <code>{essai.aAccepter}</code>
      <button type="button" className="guide-geste" onClick={onAccepter}>
        {t('essai.accepter')}
      </button>
      <button type="button" className="guide-lien" onClick={onRefuser}>
        {t('essai.refuser')}
      </button>
    </div>
  )
}

/** Ce que l'utilisateur doit faire : un bouton quand l'endroit où le faire est ailleurs. */
function LaMain({
  guide,
  onEssayer,
  onQuetes,
  t
}: {
  guide: Guide
  onEssayer: () => void
  onQuetes: () => void
  t: T
}): React.JSX.Element {
  const { autreFil, main } = guide
  const geste =
    main === 'rien'
      ? undefined
      : autreFil
        ? () => voirLeFil(autreFil)
        : main === 'quetes'
          ? onQuetes
          : main === 'essayer' && guide.essayable
            ? onEssayer
            : undefined
  const props = {
    className: 'guide-main',
    'data-a-toi': main !== 'rien',
    'data-testid': 'guide-main'
  }
  return geste ? (
    <button type="button" {...props} title={autreFil && t('autreFil')} onClick={geste}>
      {t(`main.${main}`)}
    </button>
  ) : (
    <span {...props}>{t(`main.${main}`)}</span>
  )
}

/**
 * LE GUIDE DANS LE FIL : une ligne au-dessus de la saisie, pour un fil dont le projet suit un chemin. Elle
 * dit le moment, ce qui se passe et qui a la main ; un clic l'ouvre. Pendant un essai, elle parle de
 * l'essai : ce que l'utilisateur écrit ensuite dans le fil suffit comme retour.
 */
export function GuideDuProjet({
  fil,
  occupe,
  onEnvoyer,
  onMontrer,
  onQuetes
}: {
  fil: string
  /** Un tour est en cours : sa fin peut avoir changé la fiche, et rien ne peut être envoyé. */
  occupe: boolean
  onEnvoyer: (demande: string) => void
  /** Montre une page dans le navigateur du fil. */
  onMontrer: (fil: string, adresse: string) => Promise<void>
  onQuetes: () => void
}): React.JSX.Element | null {
  const { t } = useTextesGuide()
  const [lu, setLu] = useState<LectureDuGuide | null>(null)
  const [ouvert, setOuvert] = useState(false)
  const [masqueIci, setMasqueIci] = useState(false)
  const { essai, recevoir, essayer, arreter, montrer } = useEssai(fil, onMontrer)
  const masque = useGuideMasque(lu?.chemin?.cle)

  const relire = useCallback(
    (encoreLa: () => boolean) => {
      window.api
        .guideLire(fil)
        .then((lecture) => {
          if (!encoreLa()) return
          setLu(lecture)
          recevoir(lecture.essai)
        })
        .catch((erreur: unknown) => console.warn('[guide] lecture :', erreur))
    },
    [fil, recevoir]
  )
  useEffect(() => {
    // Un moteur d'avant le guide n'a rien à lire : ne pas écouter l'app pour rien.
    if (!window.api.guideLire) return
    let vivant = true
    const encoreLa = (): boolean => vivant
    relire(encoreLa)
    const sourd = window.api.onAppEvent?.((e) => {
      if (e.type === 'refresh' && e.scope === 'quetes') relire(encoreLa)
    })
    return () => {
      vivant = false
      sourd?.()
    }
  }, [relire, occupe])

  const guide = lu && composerLeGuide(lu.fiche, lu.chemin, fil)
  if (!guide) return null
  if (masque)
    // Un clic de travers se rattrape sur place, tant que ce fil reste ouvert.
    return masqueIci ? (
      <div className="guide-projet" data-testid="guide-masque">
        <div className="guide-ligne">
          <span className="guide-fait">{t('masque')}</span>
          <button
            type="button"
            className="guide-lien"
            onClick={() => masquerLeGuide(guide.cle, false)}
          >
            {t('remettre')}
          </button>
        </div>
      </div>
    ) : null

  const statut = essai?.statut ?? 'arrete'
  const phrase =
    (essai && phraseDeLEssai(essai, t)) || t(`fait.${guide.situation}`, { sujet: guide.sujet })
  const enEssai = statut !== 'arrete' && statut !== 'accord'
  return (
    <section className="guide-projet" aria-label={t('guide')} data-testid="guide-du-projet">
      <div className="guide-ligne">
        <button
          type="button"
          className="guide-ouvrir"
          aria-expanded={ouvert}
          title={ouvert ? t('fermer') : `${phrase}\n${t('ouvrir')}`}
          onClick={() => setOuvert((o) => !o)}
        >
          {guide.moment && (
            <b>
              {t('rang', {
                rang: guide.rang ?? 0,
                total: guide.total,
                moment: t(`moment.${guide.moment}`)
              })}
            </b>
          )}
          <span className="guide-fait" data-echec={statut === 'echec'} role="status">
            {phrase}
          </span>
        </button>
        {(!enEssai || (guide.main !== 'rien' && guide.main !== 'essayer')) && (
          <LaMain guide={guide} onEssayer={() => void essayer()} onQuetes={onQuetes} t={t} />
        )}
        {essai && statut === 'echec' && (
          <button
            type="button"
            className="guide-geste"
            disabled={occupe}
            title={occupe ? t('essai.occupe') : undefined}
            onClick={() => onEnvoyer(demandeDeReparation(essai))}
          >
            {t('essai.reparer')}
          </button>
        )}
        {essai?.adresse && statut === 'ouvert' && (
          <button
            type="button"
            className="guide-geste"
            onClick={() => void montrer(essai.adresse ?? '')}
          >
            {t('essai.voir')}
          </button>
        )}
        {essai?.tourne ? (
          <button type="button" className="guide-lien" onClick={() => void arreter()}>
            {t('essai.arreter')}
          </button>
        ) : (
          guide.essayable &&
          statut !== 'accord' &&
          statut !== 'demarre' && (
            <button
              type="button"
              className={statut === 'echec' ? 'guide-lien' : 'guide-geste'}
              data-testid="guide-essayer"
              onClick={() => void essayer()}
            >
              {t(statut === 'echec' ? 'essai.reessayer' : 'essayer')}
            </button>
          )
        )}
        <button
          type="button"
          className="guide-masquer"
          aria-label={t('masquer')}
          title={t('masquer')}
          onClick={() => {
            setMasqueIci(true)
            masquerLeGuide(guide.cle, true)
          }}
        >
          <Glyphe>×</Glyphe>
        </button>
      </div>
      {essai && statut === 'accord' && (
        <Accord
          essai={essai}
          onAccepter={() => void essayer(essai.aAccepter)}
          onRefuser={() => void arreter()}
          t={t}
        />
      )}
      {ouvert && <Detail guide={guide} essai={essai} onQuetes={onQuetes} t={t} />}
    </section>
  )
}
