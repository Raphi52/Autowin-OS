import { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { localeDeLangue } from '../../../shared/langue'
import { estProuvee, estVecue, messageDeVerification, type Quete } from '../../../shared/quetes'
import type { ObjetIcone } from '../apparence/dessins-icones'
import { Glyphe } from '../apparence/icones'
import { langueCourante, useLangue } from '../langue'
import { useTextesQuetes } from '../textes-ecrans/quetes'
import { useAfficheALEcran } from './chat-collegue-choisi'
import type { LienDeLot } from './chat-view-outils'
import type { Conv } from './chat-view-types'
import { messageDErreur } from './equipe-demandes'
import { lancerDansUnFilNeuf } from './lancer-une-quete'
import { EtapeDetaillee } from './EtapeDetaillee'
import { QuetesProposees } from './QuetesProposees'
import { COMMANDE_DE_VERIFICATION } from './verification-du-board'
import {
  appliquerLeGeste,
  CLE_CHOIX_DES_QUETES,
  etapeAVerifier,
  etapesALancer,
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
import { RubriqueDeQuetes } from './RubriqueDeQuetes'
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
/** D'ici, on lance le travail ou on l'organise : on ne le déclare jamais fait. */
type Gestes = {
  agir: Agir
  /** Ouvre un fil neuf qui fait ces étapes. */
  lancer: (quete: QueteAffichee, etapes: readonly EtapeAffichee[]) => void
  /** Envoie `/check` dans le fil de l'étape, en nommant la demande : ce fil a pu passer à une autre. */
  verifier: (etape: EtapeAffichee) => void
  /** Un fil s'ouvre : un second clic en ouvrirait un autre pour le même travail. */
  occupe: boolean
}

const ouvrirLeFil = (conversationId: string): void => {
  window.dispatchEvent(new CustomEvent('autowin:open-conversation', { detail: conversationId }))
}

const lireLeChoixGarde = (): ChoixDesQuetes =>
  lireChoixDesQuetes(window.localStorage.getItem(CLE_CHOIX_DES_QUETES))

/** Part du choix gardé, pas de celui à l'écran : un autre geste a pu passer pendant qu'un fil s'ouvrait. */
function enregistrerLeGeste(geste: GesteSurLesQuetes): ChoixDesQuetes {
  const neuf = appliquerLeGeste(lireLeChoixGarde(), geste, Date.now())
  window.localStorage.setItem(CLE_CHOIX_DES_QUETES, JSON.stringify(neuf))
  return neuf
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
      {etat === 'faite' ? <Glyphe>✓</Glyphe> : null}
    </span>
  )
}

/** Les mots de l'utilisateur pour ce qui est vécu ; pour la suite, la demande qui l'a laissée. */
function pourquoiDeLEtape({ detail, parToi }: EtapeAffichee, t: Textes): string {
  if (detail?.demande) return t('detail.demande', { demande: detail.demande })
  if (detail?.origine) {
    const laissee = t('detail.origine', { origine: detail.origine })
    return detail.situation ? `${laissee} ${detail.situation}` : laissee
  }
  return t(parToi === 'question' ? 'detail.question' : 'detail.gardee')
}

/** Ce qui a été fait, et le motif d'un échec ; pour la suite, le geste qui la fera avancer. */
function commentDeLEtape(etape: EtapeAffichee, t: Textes): React.ReactNode {
  if (etape.etat === 'a-toi') return t('detail.aToi')
  if (etape.etat === 'a-faire') return t(etape.lancee ? 'detail.lancee' : 'detail.aFaire')
  if (etape.etat === 'en-cours')
    return t(etape.preuve === 'plan' ? 'detail.plan' : 'detail.enCours')
  const fait = etape.detail?.fait
  return (
    <>
      {fait ? (
        <ul>
          {fait.map((point, i) => (
            <li key={i}>{point}</li>
          ))}
        </ul>
      ) : (
        t('detail.sansRecit')
      )}
      {etape.etat === 'refusee' && etape.constat && (
        <div className="quete-dit">{t('detail.constat', { constat: etape.constat })}</div>
      )}
    </>
  )
}

function Etape({
  etape,
  quete,
  ensuite,
  maintenant,
  gestes,
  t
}: {
  etape: EtapeAffichee
  quete: QueteAffichee
  ensuite: boolean
  maintenant: number
  gestes: Gestes
  t: Textes
}): React.JSX.Element {
  const vecue = estVecue(etape)
  const recente =
    etape.quand !== undefined &&
    maintenant - etape.quand < A_L_INSTANT_MS &&
    !etape.parToi &&
    etape.etat !== 'en-cours' &&
    etape.etat !== 'refusee'
  const dits: React.ReactNode[] = []
  if (recente && (!vecue || estProuvee(etape)))
    dits.push(<b key="neuf">{t(vecue ? 'cocheeALInstant' : 'ajouteeALInstant')}</b>)
  if (etape.preuve) dits.push(t(`preuve.${etape.preuve}`))
  else if (etape.etat === 'a-toi') dits.push(t('aToi'))
  else if (ensuite && !recente) dits.push(t('ensuite'))
  if (etape.preuve === 'aucune')
    dits.push(
      <button
        key="verifier"
        type="button"
        disabled={gestes.occupe}
        aria-label={t('verifierLEtape', { titre: etape.titre })}
        title={t('verifierAide', { titre: etape.titre })}
        onClick={() => gestes.verifier(etape)}
      >
        {t('verifier')}
      </button>
    )
  if (etape.etat === 'a-faire' && !etape.lancee)
    dits.push(
      <button
        key="lancer"
        type="button"
        disabled={gestes.occupe}
        aria-label={t('lancerLEtape', { titre: etape.titre })}
        title={t('lancerLEtape', { titre: etape.titre })}
        onClick={() => gestes.lancer(quete, [etape])}
      >
        {t('lancer')}
      </button>
    )
  if (vecue || etape.lancee || etape.etat === 'a-toi')
    dits.push(
      <button key="fil" type="button" onClick={() => ouvrirLeFil(etape.conversationId)}>
        {t('voirLeFil')}
      </button>
    )
  else if (recente || etape.parToi === 'gardee')
    dits.push(
      <button
        key="ecarter"
        type="button"
        onClick={() => gestes.agir({ geste: 'ecarter', quete: quete.cle, etape: etape.cle })}
      >
        {t('annuler')}
      </button>
    )
  return (
    <li className="quete-etape" data-etat={etape.etat} data-neuf={recente || undefined}>
      <time>{vecue || recente ? heureOuJour(etape.quand, maintenant) : ''}</time>
      <Marque etat={etape.etat} />
      <div>
        <EtapeDetaillee
          titre={etape.titre}
          quoi={etape.texte}
          pourquoi={pourquoiDeLEtape(etape, t)}
          comment={commentDeLEtape(etape, t)}
        />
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
  gestes,
  t
}: {
  quete: QueteAffichee
  maintenant: number
  gestes: Gestes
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
      quete={quete}
      ensuite={etape === premiere}
      maintenant={maintenant}
      gestes={gestes}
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

/** LE geste de la quête, en un clic : lancer ce qui reste, ou rejouer la preuve qui manque. */
function BoutonDeLaQuete({
  quete,
  gestes,
  t
}: {
  quete: QueteAffichee
  gestes: Gestes
  t: Textes
}): React.JSX.Element | null {
  const etapes = etapesALancer(quete)
  const aVerifier = etapeAVerifier(quete)
  if (!etapes.length && !aVerifier) return null
  return (
    <button
      type="button"
      className="quete-lancer"
      disabled={gestes.occupe}
      title={t(aVerifier ? 'verifierAide' : 'lancerLaQueteAide', { titre: quete.titre })}
      onClick={(e) => {
        // Posé sur la ligne repliable d'une quête secondaire : le clic ne doit pas aussi la déplier.
        e.preventDefault()
        if (aVerifier) gestes.verifier(aVerifier)
        else gestes.lancer(quete, etapes)
      }}
    >
      {t(aVerifier ? 'verifier' : 'lancerLaQuete')}
    </button>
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
  gestes,
  t
}: {
  vue: VueDesFils
  groupe: GroupeDeQuetes
  maintenant: number
  gestes: Gestes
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
    <RubriqueDeQuetes
      id={`${vue}-${groupe.cle}`}
      niveau="h4"
      className="quete-groupe"
      icone={icone}
      ton={ton}
      nom={groupe.nom}
      compte={quetes.length}
    >
      {(toutes ? quetes : quetes.slice(0, SECONDAIRES_MONTREES)).map((q) => (
        <details key={q.cle} className="quete-secondaire">
          <summary>
            <span>{q.titre}</span>
            <em>
              {q.faites} / {q.etapes.length}
            </em>
            <BoutonDeLaQuete quete={q} gestes={gestes} t={t} />
          </summary>
          <div className="quete-dit">
            {q.projet}
            {sommeil(q)}
          </div>
          <Frise quete={q} maintenant={maintenant} gestes={gestes} t={t} />
          <div className="quete-gestes">
            <button
              type="button"
              onClick={() => gestes.agir({ geste: 'principale', quete: q.cle })}
            >
              {t('enFaireLaPrincipale')}
            </button>
            <button type="button" onClick={() => gestes.agir({ geste: 'ranger', quete: q.cle })}>
              {t('ranger')}
            </button>
          </div>
        </details>
      ))}
      {enPlus > 0 && !toutes && (
        <button type="button" className="quete-plus" onClick={() => setToutes(true)}>
          {enPlus === 1 ? t('autres.un') : t('autres.plusieurs', { n: enPlus })}
        </button>
      )}
    </RubriqueDeQuetes>
  )
}

/** Les quêtes sorties du chemin, sous un repli, avec un seul geste chacune. */
function ListeRepliee({
  quetes,
  etat,
  bouton,
  agir
}: {
  quetes: readonly QueteAffichee[]
  etat: EtapeAffichee['etat']
  bouton: string
  agir: (quete: QueteAffichee) => void
}): React.JSX.Element {
  return (
    <ul>
      {quetes.map((q) => (
        <li key={q.cle} className="quete-idee">
          <Marque etat={etat} />
          <div>
            <div className="quete-nom">{q.titre}</div>
            <div className="quete-dit">
              <span>{q.projet}</span>
              <span>
                <button type="button" onClick={() => agir(q)}>
                  {bouton}
                </button>
              </span>
            </div>
          </div>
        </li>
      ))}
    </ul>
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
  const [choix, setChoix] = useState<ChoixDesQuetes>(() => lireLeChoixGarde())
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
    setChoix(enregistrerLeGeste(geste))
  }
  const [occupe, setOccupe] = useState(false)
  const verrou = useRef(false)
  const [refus, setRefus] = useState('')
  const unSeul = async (travail: () => Promise<void>): Promise<void> => {
    if (verrou.current) return
    verrou.current = true
    setOccupe(true)
    setRefus('')
    try {
      await travail()
    } catch (erreur) {
      setRefus(messageDErreur(erreur))
    } finally {
      verrou.current = false
      setOccupe(false)
    }
  }
  const gestes: Gestes = {
    agir,
    occupe,
    lancer: (quete, etapes) =>
      void unSeul(async () => {
        const fil = await lancerDansUnFilNeuf(quete, etapes, fils)
        agir({ geste: 'lancer', quete: quete.cle, etapes: etapes.map((e) => e.cle), fil })
      }),
    verifier: ({ conversationId, lancee, detail, texte, titre }) =>
      void unSeul(async () => {
        // Une étape lancée d'ici porte les mots de son fil d'origine : le fil neuf ne les connaît pas.
        const message = lancee
          ? COMMANDE_DE_VERIFICATION
          : messageDeVerification(detail?.demande ?? texte ?? titre)
        const envoi = await window.api.appCommand('chat_send', { conversationId, message })
        if (!envoi.ok) throw new Error(envoi.error ?? t('envoiRefuse'))
      })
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
  const { rangees } = tableau
  /** Une idée lancée est gardée : elle devient l'étape que le fil neuf fait avancer. */
  const lancerLIdee = (idee: (typeof tableau.idees)[number]): void =>
    void unSeul(async () => {
      const { cle, texte, conversationId, quete } = idee
      const fil = await lancerDansUnFilNeuf(
        { titre: idee.titreDeLaQuete, conversationId },
        [{ titre: texte }],
        fils
      )
      agir({ geste: 'garder', quete, idee })
      agir({ geste: 'lancer', quete, etapes: [cle], fil })
    })
  const compte = (q: QueteAffichee): Record<string, string | number> => ({
    faites: q.faites,
    total: q.etapes.length,
    projet: q.projet
  })
  const sousTitre = (q: QueteAffichee): string =>
    q.etapes.length === 1 ? t('etapes.un', compte(q)) : t('etapes.plusieurs', compte(q))
  return (
    <div ref={boite} className="quetes" data-testid="conv-quetes">
      {occupe && (
        <p className="quete-vide" role="status">
          {t('lancement')}
        </p>
      )}
      {refus && (
        <p className="quete-vide" role="alert">
          {t('geste', { raison: refus })}
        </p>
      )}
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
        <RubriqueDeQuetes
          id="principale"
          testId="quete-principale"
          icone="favori"
          ton="gold"
          nom={t('principale')}
          resume={principale.titre}
        >
          <div className="quete-titre">{principale.titre}</div>
          <Barre quete={principale} t={t} />
          <div className="quete-dit">{sousTitre(principale)}</div>
          <Frise quete={principale} maintenant={maintenant} gestes={gestes} t={t} />
          <div className="quete-gestes">
            <BoutonDeLaQuete quete={principale} gestes={gestes} t={t} />
            <button type="button" onClick={() => agir({ geste: 'ranger', quete: principale.cle })}>
              {t('ranger')}
            </button>
          </div>
        </RubriqueDeQuetes>
      )}
      <QuetesProposees visible={visible} />
      {secondaires.length > 0 && (
        <RubriqueDeQuetes
          id="secondaires"
          testId="quetes-secondaires"
          cadre={classees}
          icone="carte"
          ton="violet"
          nom={t('secondaires')}
          compte={secondaires.length}
        >
          {grouperLesQuetes(secondaires, vue, maintenant, langue).map((groupe) => (
            <Groupe
              key={`${vue}-${groupe.cle}`}
              vue={vue}
              groupe={groupe}
              maintenant={maintenant}
              gestes={gestes}
              t={t}
            />
          ))}
        </RubriqueDeQuetes>
      )}
      {idees.length > 0 && (
        <RubriqueDeQuetes
          id="idees"
          testId="quetes-idees"
          icone="modele"
          ton="rose"
          nom={t('idees')}
          compte={idees.length}
        >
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
                      <button type="button" disabled={occupe} onClick={() => lancerLIdee(idee)}>
                        {t('lancer')}
                      </button>
                    </span>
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
        </RubriqueDeQuetes>
      )}
      {finies.length > 0 && (
        <details className="quete-finies" data-testid="quetes-finies">
          <summary className="quete-entete" data-ton="ok">
            <IconeDeRubrique nom="valider" ton="ok" />
            {finies.length === 1 ? t('finies.un') : t('finies.plusieurs', { n: finies.length })}
          </summary>
          <ListeRepliee
            quetes={finies}
            etat="faite"
            bouton={t('voirLeFil')}
            agir={(q) => ouvrirLeFil(q.conversationId)}
          />
        </details>
      )}
      {rangees.length > 0 && (
        <details className="quete-finies" data-testid="quetes-rangees">
          <summary className="quete-entete">
            {rangees.length === 1 ? t('rangees.un') : t('rangees.plusieurs', { n: rangees.length })}
          </summary>
          <ListeRepliee
            quetes={rangees}
            etat="a-faire"
            bouton={t('rouvrir')}
            agir={(q) => agir({ geste: 'rouvrir', quete: q.cle })}
          />
        </details>
      )}
    </div>
  )
}
