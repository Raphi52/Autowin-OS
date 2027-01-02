import { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { localeDeLangue } from '../../../shared/langue'
import { estVecue, type Quete } from '../../../shared/quetes'
import type { ObjetIcone } from '../apparence/dessins-icones'
import { Glyphe } from '../apparence/icones'
import { langueCourante, useLangue } from '../langue'
import { useTextesQuetes } from '../textes-ecrans/quetes'
import { useAfficheALEcran } from './chat-collegue-choisi'
import type { LienDeLot } from './chat-view-outils'
import type { Conv } from './chat-view-types'
import {
  appliquerLeGeste,
  CLE_CHOIX_DES_QUETES,
  grouperLesQuetes,
  lireChoixDesQuetes,
  tableauDesQuetes,
  type ChoixDesQuetes,
  type EtapeAffichee,
  type GesteSurLesQuetes,
  type GroupeDeQuetes,
  type QueteAffichee
} from './quetes-du-poste'
import { IconeDeRubrique, type TonDeRubrique } from './IconeDeRubrique'
import { debutDuJour, type VueDesFils } from './vue-des-fils'
import './PanneauQuetes.css'

const MIN_MS = 60_000
/** Le temps de voir passer ce qui vient de bouger, puis la ligne redevient une ligne comme les autres. */
const A_L_INSTANT_MS = 5 * MIN_MS
/** Un fil qui s'écrit bouge plusieurs fois par seconde : ses quêtes se relisent au plus à ce rythme. */
const RELECTURE_MS = 4_000
const VECUES_MONTREES = 3
const SECONDAIRES_MONTREES = 8
const IDEES_MONTREES = 3
const DORT_APRES_JOURS = 3

type Textes = ReturnType<typeof useTextesQuetes>['t']
type Agir = (geste: GesteSurLesQuetes) => void

const ouvrirLeFil = (conversationId: string): void => {
  window.dispatchEvent(new CustomEvent('autowin:open-conversation', { detail: conversationId }))
}

/** L'heure d'une étape du jour, la date d'une plus ancienne. */
function heureOuJour(quand: number | undefined, maintenant: number): string {
  if (!quand) return ''
  const options: Intl.DateTimeFormatOptions =
    quand >= debutDuJour(maintenant)
      ? { hour: '2-digit', minute: '2-digit' }
      : { day: '2-digit', month: '2-digit' }
  return new Intl.DateTimeFormat(localeDeLangue(langueCourante()), options).format(quand)
}

function Marque({ etat }: { etat: EtapeAffichee['etat'] | 'idee' }): React.JSX.Element {
  return (
    <span className="quete-marque" data-etat={etat} aria-hidden="true">
      {etat === 'faite' || etat === 'sans-preuve' ? <Glyphe>✓</Glyphe> : null}
    </span>
  )
}

function Etape({
  etape,
  quete,
  ensuite,
  maintenant,
  agir,
  t
}: {
  etape: EtapeAffichee
  quete: string
  ensuite: boolean
  maintenant: number
  agir: Agir
  t: Textes
}): React.JSX.Element {
  const vecue = estVecue(etape)
  const recente =
    etape.quand !== undefined &&
    maintenant - etape.quand < A_L_INSTANT_MS &&
    !etape.parToi &&
    etape.etat !== 'en-cours' &&
    etape.etat !== 'refusee'
  const geste = (nom: 'cocher' | 'decocher' | 'ecarter'): void =>
    agir({ geste: nom, quete, etape: etape.cle })
  const dits: React.ReactNode[] = []
  if (recente) dits.push(<b key="neuf">{t(vecue ? 'cocheeALInstant' : 'ajouteeALInstant')}</b>)
  if (etape.parToi === 'cochee') dits.push(t('preuve.toi'))
  else if (etape.preuve) dits.push(t(`preuve.${etape.preuve}`))
  else if (etape.etat === 'a-toi') dits.push(t('aToi'))
  else if (ensuite && !recente) dits.push(t('ensuite'))
  if (etape.parToi === 'cochee')
    dits.push(
      <button key="annuler" type="button" onClick={() => geste('decocher')}>
        {t('annuler')}
      </button>
    )
  else if (vecue || etape.etat === 'a-toi')
    dits.push(
      <button key="fil" type="button" onClick={() => ouvrirLeFil(etape.conversationId)}>
        {t('voirLeFil')}
      </button>
    )
  else if (recente || etape.parToi === 'gardee')
    dits.push(
      <button key="ecarter" type="button" onClick={() => geste('ecarter')}>
        {t('annuler')}
      </button>
    )
  return (
    <li className="quete-etape" data-etat={etape.etat} data-neuf={recente || undefined}>
      <time>{vecue || recente ? heureOuJour(etape.quand, maintenant) : ''}</time>
      {vecue || etape.parToi === 'question' ? (
        <Marque etat={etape.etat} />
      ) : (
        <button
          type="button"
          className="quete-cocher"
          aria-label={t('cocher', { titre: etape.titre })}
          title={t('cocher', { titre: etape.titre })}
          onClick={() => geste('cocher')}
        >
          <Marque etat={etape.etat} />
        </button>
      )}
      <div>
        <div className="quete-nom" title={etape.texte}>
          {etape.titre}
        </div>
        {dits.length > 0 && (
          <div className="quete-dit" title={etape.constat}>
            {dits.map((dit, i) => (
              <span key={i}>{dit}</span>
            ))}
          </div>
        )}
      </div>
    </li>
  )
}

/** Le passé au-dessus du trait, l'avenir dessous. Un long passé se replie : on revient pour la suite. */
function Frise({
  quete,
  maintenant,
  agir,
  t
}: {
  quete: QueteAffichee
  maintenant: number
  agir: Agir
  t: Textes
}): React.JSX.Element {
  const passees = quete.etapes.filter(estVecue)
  const avenir = quete.etapes.filter((e) => !estVecue(e))
  const ancien = passees.slice(0, -VECUES_MONTREES)
  const premiere = avenir.find((e) => e.etat === 'a-faire')
  const ligne = (etape: EtapeAffichee): React.JSX.Element => (
    <Etape
      key={etape.cle}
      etape={etape}
      quete={quete.cle}
      ensuite={etape === premiere}
      maintenant={maintenant}
      agir={agir}
      t={t}
    />
  )
  return (
    <div className="quete-frise">
      {ancien.length > 0 && (
        <details className="quete-repli">
          <summary>
            {ancien.length === 1 ? t('plusTot.un') : t('plusTot.plusieurs', { n: ancien.length })}
          </summary>
          <ol>{ancien.map(ligne)}</ol>
        </details>
      )}
      <ol>{passees.slice(-VECUES_MONTREES).map(ligne)}</ol>
      {avenir.length > 0 && (
        <>
          <div className="quete-maintenant">{t('maintenant')}</div>
          <ol>{avenir.map(ligne)}</ol>
        </>
      )}
    </div>
  )
}

function Barre({ quete, t }: { quete: QueteAffichee; t: Textes }): React.JSX.Element {
  const { faites } = quete
  const total = quete.etapes.length
  return (
    <div
      className="quete-barre"
      role="progressbar"
      aria-label={t('avancement', { faites, total })}
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={faites}
    >
      <i style={{ width: `${(faites / total) * 100}%` }} />
    </div>
  )
}

const ICONE_DES_ETATS: Readonly<Record<string, readonly [ObjetIcone, TonDeRubrique]>> = {
  'a-toi': ['notifications', 'rose'],
  'en-cours': ['vitesse', 'violet'],
  'a-reprendre': ['relancer', 'err'],
  'a-poursuivre': ['boussole', 'ok']
}
const iconeDuGroupe = (vue: VueDesFils, cle: string): readonly [ObjetIcone, TonDeRubrique] => {
  if (vue === 'projet') return ['dossier', 'gold']
  return (vue === 'etat' && ICONE_DES_ETATS[cle]) || ['task-manager', 'violet']
}

/** Un groupe du classement choisi : son nom, son compte, une ligne par quête. Un long groupe se replie. */
function Groupe({
  vue,
  groupe,
  maintenant,
  agir,
  t
}: {
  vue: VueDesFils
  groupe: GroupeDeQuetes
  maintenant: number
  agir: Agir
  t: Textes
}): React.JSX.Element {
  const [toutes, setToutes] = useState(false)
  const { quetes } = groupe
  const [icone, ton] = iconeDuGroupe(vue, groupe.cle)
  const enPlus = quetes.length - SECONDAIRES_MONTREES
  const sommeil = (q: QueteAffichee): string => {
    const n = Math.floor((maintenant - q.derniere) / (24 * 60 * MIN_MS))
    return n < DORT_APRES_JOURS ? '' : ` · ${t('dort', { n })}`
  }
  return (
    <div className="quete-groupe">
      <h4>
        <IconeDeRubrique nom={icone} ton={ton} />
        <span>{groupe.nom}</span>
        <em>{quetes.length}</em>
      </h4>
      {(toutes ? quetes : quetes.slice(0, SECONDAIRES_MONTREES)).map((q) => (
        <details key={q.cle} className="quete-secondaire">
          <summary>
            <span>{q.titre}</span>
            <em>
              {q.faites} / {q.etapes.length}
            </em>
          </summary>
          <div className="quete-dit">
            {q.projet}
            {sommeil(q)}
          </div>
          <Frise quete={q} maintenant={maintenant} agir={agir} t={t} />
          <div className="quete-gestes">
            <button type="button" onClick={() => agir({ geste: 'principale', quete: q.cle })}>
              {t('enFaireLaPrincipale')}
            </button>
            <button type="button" onClick={() => agir({ geste: 'terminer', quete: q.cle })}>
              {t('terminer')}
            </button>
          </div>
        </details>
      ))}
      {enPlus > 0 && !toutes && (
        <button type="button" className="quete-plus" onClick={() => setToutes(true)}>
          {enPlus === 1 ? t('autres.un') : t('autres.plusieurs', { n: enPlus })}
        </button>
      )}
    </div>
  )
}

/** Les quêtes du poste, relues quand un fil bouge et seulement si le panneau est à l'écran. */
function useQuetes(
  fils: readonly Conv[],
  visible: boolean
): { quetes: Quete[] | null; luesA: number; echec: boolean; relire: () => void } {
  const [{ quetes, luesA }, setLecture] = useState<{ quetes: Quete[] | null; luesA: number }>({
    quetes: null,
    luesA: 0
  })
  const [echec, setEchec] = useState(false)
  const [demande, relire] = useReducer((n: number) => n + 1, 0)
  const derniere = useRef(0)
  const numero = useRef(0)
  const signature = useMemo(
    () => fils.map((f) => `${f.id}:${f.updatedAt}:${f.lastAssistantStatus ?? ''}`).join('|'),
    [fils]
  )
  useEffect(() => {
    if (!visible) return
    const attente = Math.max(0, derniere.current + RELECTURE_MS - Date.now())
    const minuteur = setTimeout(() => {
      derniere.current = Date.now()
      const moi = ++numero.current
      const lecture = window.api?.quetes?.() ?? Promise.reject(new Error('canal des quêtes absent'))
      lecture.then(
        (lues) => {
          // Un fil qui bouge pendant la lecture ne la jette pas : seule une plus récente la remplace.
          if (moi !== numero.current) return
          setLecture({ quetes: lues, luesA: Date.now() })
          setEchec(false)
        },
        (erreur: unknown) => {
          console.warn('[quêtes] lecture impossible :', erreur)
          if (moi === numero.current) setEchec(true)
        }
      )
    }, attente)
    return () => clearTimeout(minuteur)
  }, [signature, visible, demande])
  return { quetes, luesA, echec, relire }
}

/**
 * L'ONGLET « QUÊTES » : une quête principale en grand, ses étapes en frise autour de « maintenant », les
 * autres en lignes fines sous le classement de la liste, puis les idées d'Autowin. Tout se remplit et se
 * coche d'après le travail des fils ; les gestes d'ici ne font que l'organiser.
 */
export function PanneauQuetes({
  fils,
  liensDeLots,
  vue
}: {
  fils: readonly Conv[]
  liensDeLots: ReadonlyMap<string, LienDeLot>
  /** Le classement de la liste : il range aussi les quêtes secondaires. */
  vue: VueDesFils
}): React.JSX.Element {
  const { t } = useTextesQuetes()
  const langue = useLangue()
  const boite = useRef<HTMLDivElement>(null)
  const visible = useAfficheALEcran(boite)
  const { quetes, luesA, echec, relire } = useQuetes(fils, visible)
  const [choix, setChoix] = useState<ChoixDesQuetes>(() =>
    lireChoixDesQuetes(window.localStorage.getItem(CLE_CHOIX_DES_QUETES))
  )
  const [toutesIdees, setToutesIdees] = useState(false)
  const [battue, setBattue] = useState(() => Date.now())
  // Une lecture neuve peut porter une étape plus récente que le dernier battement.
  const maintenant = Math.max(battue, luesA)
  useEffect(() => {
    if (!visible) return
    const battement = setInterval(() => setBattue(Date.now()), MIN_MS)
    return () => clearInterval(battement)
  }, [visible])
  const agir: Agir = (geste) => {
    const neuf = appliquerLeGeste(choix, geste, Date.now())
    window.localStorage.setItem(CLE_CHOIX_DES_QUETES, JSON.stringify(neuf))
    setChoix(neuf)
  }
  const tableau = useMemo(() => {
    const questions = new Set(fils.filter((f) => f.lastAssistantAsksUser).map((f) => f.id))
    return tableauDesQuetes({
      quetes: quetes ?? [],
      choix,
      estUnLot: (id) => liensDeLots.has(id),
      questionEnAttente: (id) => questions.has(id),
      texteDeLaQuestion: t('repondre'),
      maintenant
    })
  }, [quetes, choix, fils, liensDeLots, maintenant, t])

  // La principale remplit souvent la hauteur : sans ce défilement, changer de classement ne montrerait rien.
  const classees = useRef<HTMLElement>(null)
  const vueMontree = useRef(vue)
  useEffect(() => {
    if (vueMontree.current === vue) return
    vueMontree.current = vue
    const [cadre, section] = [boite.current, classees.current]
    if (cadre && section)
      cadre.scrollTop += section.getBoundingClientRect().top - cadre.getBoundingClientRect().top
  }, [vue])

  const { principale, secondaires, idees, finies } = tableau
  const ideesEnPlus = idees.length - IDEES_MONTREES
  const compte = (q: QueteAffichee): Record<string, string | number> => ({
    faites: q.faites,
    total: q.etapes.length,
    projet: q.projet
  })
  const sousTitre = (q: QueteAffichee): string =>
    q.etapes.length === 1 ? t('etapes.un', compte(q)) : t('etapes.plusieurs', compte(q))
  return (
    <div ref={boite} className="quetes" data-testid="conv-quetes">
      {echec && !quetes ? (
        <p className="quete-vide" role="alert">
          {t('illisible')}{' '}
          <button type="button" onClick={relire}>
            {t('reessayer')}
          </button>
        </p>
      ) : !quetes ? (
        <p className="quete-vide" role="status">
          {t('chargement')}
        </p>
      ) : !principale ? (
        <p className="quete-vide">{t('vide')}</p>
      ) : (
        <section className="quete-principale" data-testid="quete-principale">
          <h3>
            <IconeDeRubrique nom="favori" ton="gold" />
            {t('principale')}
          </h3>
          <div className="quete-titre">{principale.titre}</div>
          <Barre quete={principale} t={t} />
          <div className="quete-dit">{sousTitre(principale)}</div>
          <Frise quete={principale} maintenant={maintenant} agir={agir} t={t} />
          <div className="quete-gestes">
            <button
              type="button"
              onClick={() => agir({ geste: 'terminer', quete: principale.cle })}
            >
              {t('terminer')}
            </button>
          </div>
        </section>
      )}
      {secondaires.length > 0 && (
        <section ref={classees} data-testid="quetes-secondaires">
          <h3>
            <IconeDeRubrique nom="carte" ton="violet" />
            {t('secondaires')}
          </h3>
          {grouperLesQuetes(secondaires, vue, maintenant, langue).map((groupe) => (
            <Groupe
              key={`${vue}-${groupe.cle}`}
              vue={vue}
              groupe={groupe}
              maintenant={maintenant}
              agir={agir}
              t={t}
            />
          ))}
        </section>
      )}
      {idees.length > 0 && (
        <section data-testid="quetes-idees">
          <h3>
            <IconeDeRubrique nom="modele" ton="rose" />
            {t('idees')}
          </h3>
          <ul>
            {(toutesIdees ? idees : idees.slice(0, IDEES_MONTREES)).map((idee) => (
              <li key={idee.cle} className="quete-idee">
                <Marque etat="idee" />
                <div>
                  <div className="quete-nom" title={idee.texte}>
                    {idee.texte}
                  </div>
                  <div className="quete-dit" title={idee.titreDeLaQuete}>
                    <span>
                      <button
                        type="button"
                        onClick={() => agir({ geste: 'garder', quete: idee.quete, idee })}
                      >
                        {t('garder')}
                      </button>
                    </span>
                    <span>
                      <button
                        type="button"
                        onClick={() =>
                          agir({ geste: 'ecarter', quete: idee.quete, etape: idee.cle })
                        }
                      >
                        {t('ecarter')}
                      </button>
                    </span>
                  </div>
                </div>
              </li>
            ))}
          </ul>
          {ideesEnPlus > 0 && !toutesIdees && (
            <button type="button" className="quete-plus" onClick={() => setToutesIdees(true)}>
              {ideesEnPlus === 1
                ? t('autresIdees.un')
                : t('autresIdees.plusieurs', { n: ideesEnPlus })}
            </button>
          )}
        </section>
      )}
      {finies.length > 0 && (
        <details className="quete-finies" data-testid="quetes-finies">
          <summary>
            <IconeDeRubrique nom="valider" ton="ok" />
            {finies.length === 1 ? t('finies.un') : t('finies.plusieurs', { n: finies.length })}
          </summary>
          <ul>
            {finies.map((q) => (
              <li key={q.cle} className="quete-idee">
                <Marque etat="faite" />
                <div>
                  <div className="quete-nom">{q.titre}</div>
                  <div className="quete-dit">
                    <span>{q.projet}</span>
                    <span>
                      <button
                        type="button"
                        onClick={() =>
                          q.finieParToi
                            ? agir({ geste: 'rouvrir', quete: q.cle })
                            : ouvrirLeFil(q.conversationId)
                        }
                      >
                        {t(q.finieParToi ? 'rouvrir' : 'voirLeFil')}
                      </button>
                    </span>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}
