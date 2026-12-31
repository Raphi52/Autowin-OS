import { useCallback, useEffect, useMemo, useState } from 'react'
import { Glyphe } from '../apparence/icones'
import { langueCourante } from '../langue'
import { nomDeDestination } from '../textes'
import {
  traduireBoardEtMaintenance,
  useTextesBoardEtMaintenance
} from '../textes-ecrans/board-et-maintenance'
import { ViewTopBar } from './ViewTopBar'
import { PerfLagPanel } from './PerfLagPanel'
import { MaintenanceSkillsPanel } from './MaintenanceSkillsPanel'
import { VeilleCandidatsSection } from './VeilleCandidatsSection'
import './ViewPage.css'
import './TestsView.css'
import { Spinner } from './Spinner'
import { largeursDeLaBarre } from './tests-barre'
import type { BlocDeTests } from '../../../shared/blocs-de-tests'
import { BlocsDeTests } from './BlocsDeTests'
import { ecrireVerdicts, lireVerdicts, verdictDuBloc } from './verdicts-de-blocs'

/**
 * Vue Maintenance (ex-« Tests », renommée le 2026-10-22) : en tête, les boutons qui
 * lancent les skills d'entretien d'Autowin (MaintenanceSkillsPanel) ; puis les tickets d'Autowin OS
 * (la veille, venue de l'ancien écran Tickets) ; dessous, les suites de tests.
 *
 * Les suites restent MULTI-PROJETS par construction.
 *
 * Un projet y est une racine du registre (`test-projects.json`), jamais le dépôt de l'app : le même
 * écran sert Autowin OS et n'importe quel projet ajouté ensuite. Le verdict affiché vient du rapport
 * JSON du harnais du projet ; une sortie illisible est AVOUÉE (`tests-invalid`) au lieu d'être
 * comptée comme un vert à zéro test.
 */

type Statut = 'passed' | 'failed' | 'skipped'

interface Cas {
  file: string
  name: string
  status: Statut
  durationMs?: number
  error?: string
}

interface Projet {
  id: string
  label: string
  root: string
  runner: string
  runnable: boolean
  reason?: string
}

interface Resultat {
  root: string
  runner: string
  exitCode: number | null
  durationMs: number
  totals: { passed: number; failed: number; skipped: number; total: number }
  report: { cases: Cas[]; invalid?: string }
  /** Ce qui a été joué quand ce n'est pas la suite entière : un bloc, un fichier, un motif. */
  portee?: string
}

type Api = {
  testProjects?: () => Promise<Projet[]>
  revealFile?: (path: string, line?: number) => Promise<{ ok: boolean; reason?: string }>
  saveTestProjects?: (projects: Array<{ root: string; label?: string }>) => Promise<Projet[]>
  pickTestProject?: () => Promise<string | null>
  testBlocs?: (root: string) => Promise<BlocDeTests[]>
  runProjectTests?: (root: string, filter?: string | string[]) => Promise<Resultat>
}

function api(): Api {
  return ((window as unknown as { api?: Api }).api ?? {}) as Api
}

/** La valeur que le compteur qui monte atteint (TestsView.css, `--tests-n`). */
function compteur(valeur: number): React.CSSProperties {
  return { '--tests-n': valeur } as React.CSSProperties
}

/** Cle de la MEMOIRE du dernier run : rouvrir la vue ne doit pas repartir d'un ecran vide. */
const CLE_MEMOIRE = 'autowin.tests.lastRun'

function lireMemoire(): Record<string, Resultat> {
  try {
    const brut = window.localStorage.getItem(CLE_MEMOIRE)
    if (!brut) return {}
    const parsed = JSON.parse(brut) as Record<string, Resultat>
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {} // memoire corrompue : rien, jamais un resultat invente
  }
}

function ecrireMemoire(resultats: Record<string, Resultat>): void {
  try {
    window.localStorage.setItem(CLE_MEMOIRE, JSON.stringify(resultats))
  } catch {
    /* stockage indisponible : la memoire est un confort, jamais un verdict */
  }
}

/** Numero de ligne LU dans la trace (`fichier:42:3`) - jamais devine. */
function ligneDeLErreur(fichier: string, erreur?: string): number | undefined {
  if (!erreur) return undefined
  const echappe = fichier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = new RegExp(echappe + ':(\\d+)').exec(erreur)
  return m ? Number(m[1]) : undefined
}

const LIBELLE_STATUT: Record<Statut, string> = {
  passed: '✓',
  failed: '✕',
  skipped: '•'
}

export function TestsView({ active }: { active: boolean }): React.JSX.Element {
  const { t, langue } = useTextesBoardEtMaintenance()
  const [projets, setProjets] = useState<Projet[]>([])
  const [selection, setSelection] = useState<string>('')
  const [filtre, setFiltre] = useState('')
  // fix-ok: derogations-lint mesurait 3 set-state-in-effect dans ce fichier (restauration memoire,
  // chrono remis a 0, chargement) ; corriges par initialiseurs, reset dans `lancer`, microtache.
  // MEMOIRE : le dernier run connu est restaure au montage et ETIQUETE (`memorises`), jamais
  // presente comme frais.
  const [resultats, setResultats] = useState<Record<string, Resultat>>(lireMemoire)
  const [encours, setEncours] = useState<string>('')
  const [erreur, setErreur] = useState<string>('')
  const [seulsEchecs, setSeulsEchecs] = useState(false)
  const [replies, setReplies] = useState<Record<string, boolean>>({})
  const [memorises, setMemorises] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(Object.keys(lireMemoire()).map((id) => [id, true]))
  )
  const [chrono, setChrono] = useState(0)
  const [blocs, setBlocs] = useState<Record<string, { liste?: BlocDeTests[]; erreur?: string }>>({})
  const [verdicts, setVerdicts] = useState(lireVerdicts)
  const [blocEnCours, setBlocEnCours] = useState('')
  // LE RESULTAT QUI ARRIVE (2026-10-16) : le projet dont le run VIENT de finir. Sa barre se
  // remplit, ses compteurs montent, ses echecs arrivent en cascade — une fois. La marque tombe a la
  // fin du remplissage : une animation CSS repart a chaque retour sur l'onglet (display:none -> flex),
  // et un run memorise rouvert n'a rien a annoncer.
  const [frais, setFrais] = useState('')
  // Onglets : les suites d'un cote, l'outillage de MESURE DES LENTEURS de l'autre. Le panneau de
  // latence ne monte qu'au clic — sa sonde ne doit rien couter tant qu'on ne la demande pas.
  const [onglet, setOnglet] = useState<'suites' | 'latence'>('suites')

  // Progression VIVANTE : sans flux du harnais, le chrono est le signal honnete que le run avance.
  // Il nait et meurt avec le run - aucun bandeau code en dur.
  useEffect(() => {
    if (!encours) return
    const debut = Date.now()
    const t = setInterval(() => setChrono(Date.now() - debut), 200)
    return () => clearInterval(t)
  }, [encours])

  const charger = useCallback(async () => {
    // Un canal ABSENT (moteur non reconstruit, preload périmé) ne doit pas se déguiser en « aucun
    // projet » : c'est le faux-vert exact que la vue est censée rendre impossible.
    if (typeof api().testProjects !== 'function') {
      setErreur(traduireBoardEtMaintenance('maint.canalAbsent', langueCourante()))
      return
    }
    try {
      const liste = (await api().testProjects?.()) ?? []
      setProjets(liste)
      setSelection((courant) => courant || liste[0]?.id || '')
    } catch (e) {
      setErreur(e instanceof Error ? e.message : String(e))
    }
  }, [])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- chargement IPC à l'activation de l'onglet : `charger` pose projets/erreur après l'appel asynchrone, rien à dériver au rendu
    if (active) void charger()
  }, [active, charger])

  const projetActif = useMemo(
    () => projets.find((p) => p.id === selection) ?? projets[0],
    [projets, selection]
  )
  const resultat = projetActif ? resultats[projetActif.id] : undefined

  const lireBlocs = useCallback(async (projet: Projet) => {
    setBlocs((prev) => ({ ...prev, [projet.id]: {} }))
    let lu: { liste?: BlocDeTests[]; erreur?: string }
    try {
      const liste = await api().testBlocs?.(projet.root)
      lu = liste
        ? { liste }
        : { erreur: traduireBoardEtMaintenance('maint.blocs.canalAbsent', langueCourante()) }
    } catch (e) {
      lu = { erreur: e instanceof Error ? e.message : String(e) }
    }
    setBlocs((prev) => ({ ...prev, [projet.id]: lu }))
  }, [])

  // Une seule lecture par projet : le harnais met quelques secondes à lister ses fichiers.
  const aLire = active && onglet === 'suites' && projetActif?.runnable && !blocs[projetActif.id]
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- chargement IPC du découpage à l'ouverture d'un projet, rien à dériver au rendu
    if (aLire && projetActif) void lireBlocs(projetActif)
  }, [aLire, projetActif, lireBlocs])

  const lancer = useCallback(
    async (cible?: string, bloc?: BlocDeTests) => {
      if (!projetActif) return
      setEncours(projetActif.id)
      setBlocEnCours(bloc?.id ?? '')
      setChrono(0)
      setErreur('')
      try {
        // Relance CIBLEE : la cible passee prime ; le filtre global reste INTACT.
        const motif = cible ?? (filtre.trim() || undefined)
        const recu = await api().runProjectTests?.(projetActif.root, bloc?.cibles ?? motif)
        const portee = bloc?.id ?? motif
        const r = recu && portee ? { ...recu, portee } : recu
        if (r) {
          if (bloc) {
            const verdict = verdictDuBloc(r, Date.now())
            setVerdicts((prev) => {
              const suite = {
                ...prev,
                [projetActif.id]: { ...prev[projetActif.id], [bloc.id]: verdict }
              }
              ecrireVerdicts(suite)
              return suite
            })
          }
          setResultats((prev) => {
            const suite = { ...prev, [projetActif.id]: r }
            ecrireMemoire(suite)
            return suite
          })
          setMemorises((prev) => ({ ...prev, [projetActif.id]: false }))
          setFrais(projetActif.id)
        }
      } catch (e) {
        setErreur(e instanceof Error ? e.message : String(e))
      } finally {
        setEncours('')
        setBlocEnCours('')
      }
    },
    [projetActif, filtre]
  )

  const ajouter = useCallback(async () => {
    const racine = await api().pickTestProject?.()
    if (!racine) return
    const liste = await api().saveTestProjects?.([
      ...projets.map((p) => ({ root: p.root, label: p.label })),
      { root: racine }
    ])
    if (liste) setProjets(liste)
  }, [projets])

  const retirer = useCallback(
    async (id: string) => {
      const liste = await api().saveTestProjects?.(
        projets.filter((p) => p.id !== id).map((p) => ({ root: p.root, label: p.label }))
      )
      if (liste) setProjets(liste)
    },
    [projets]
  )

  const cas = (resultat?.report.cases ?? []).filter((c) => !seulsEchecs || c.status === 'failed')
  const groupes = useMemo(() => {
    const map = new Map<string, Cas[]>()
    for (const c of cas) map.set(c.file, [...(map.get(c.file) ?? []), c])
    return [...map.entries()]
  }, [cas])

  const copierErreur = useCallback(async (c: Cas) => {
    try {
      await navigator.clipboard?.writeText(`${c.file} > ${c.name}\n${c.error ?? ''}`)
    } catch (e) {
      setErreur(e instanceof Error ? e.message : String(e))
    }
  }, [])

  const ouvrirErreur = useCallback(
    async (c: Cas) => {
      if (!projetActif) return
      await api().revealFile?.(`${projetActif.root}/${c.file}`, ligneDeLErreur(c.file, c.error))
    },
    [projetActif]
  )

  // Rang de chaque echec AFFICHE, d'un groupe a l'autre : le delai de la cascade (TestsView.css).
  let rangDEchec = 0

  return (
    <section className="view-page tests-view" data-testid="tests-view">
      <ViewTopBar
        eyebrow={t('maint.surtitre')}
        title={nomDeDestination('tests', langue)}
        description={t('maint.description')}
        detail={projetActif?.root}
      />

      <MaintenanceSkillsPanel />

      {/* LES TICKETS D'AUTOWIN OS (2026-10-31 : « garde que la partie ticket de autowin OS
        met-la dans maintenance entre les skills et les tests ») : la veille, qui était l'onglet
        « Autowin OS » de l'ancien écran Tickets. Hauteur bornée : ses colonnes défilent seules, les
        tests gardent leur place dessous. */}
      <section
        className="maint-tickets"
        data-testid="maintenance-tickets"
        aria-label={t('maint.tickets')}
      >
        <span className="maint-tickets-titre">{t('maint.tickets')}</span>
        <VeilleCandidatsSection />
      </section>

      {/* Les commandes des SUITES vivent sur la rangée de leurs onglets, plus dans la barre du titre :
        elles y repoussaient « Maintenance » sous le champ de filtre (capture du 2026-10-22),
        et elles ne commandent que l'onglet Suites. */}
      <div className="tests-rangee-onglets">
        <div className="tests-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            data-testid="tests-tab-suites"
            aria-selected={onglet === 'suites'}
            className={onglet === 'suites' ? 'is-active' : ''}
            onClick={() => setOnglet('suites')}
          >
            {t('maint.onglet.suites')}
          </button>
          <button
            type="button"
            role="tab"
            data-testid="tests-tab-latence"
            aria-selected={onglet === 'latence'}
            className={onglet === 'latence' ? 'is-active' : ''}
            onClick={() => setOnglet('latence')}
          >
            {t('maint.onglet.latence')}
          </button>
        </div>
        {onglet === 'suites' && (
          <div className="tests-actions">
            <input
              className="tests-filter"
              data-testid="tests-filter"
              placeholder={t('maint.filtre')}
              value={filtre}
              onChange={(e) => setFiltre(e.target.value)}
            />
            <label className="tests-toggle">
              <input
                type="checkbox"
                checked={seulsEchecs}
                onChange={(e) => setSeulsEchecs(e.target.checked)}
              />
              {t('maint.echecsSeuls')}
            </label>
            <button type="button" data-testid="tests-add" onClick={() => void ajouter()}>
              <Glyphe>{t('maint.ajouter')}</Glyphe>
            </button>
            <button
              type="button"
              data-testid="tests-run"
              className="tests-run"
              disabled={!projetActif || Boolean(encours)}
              onClick={() => void lancer()}
            >
              {encours ? t('maint.execution') : t('maint.lancer')}
            </button>
          </div>
        )}
      </div>

      {onglet === 'latence' && <PerfLagPanel />}

      {onglet === 'suites' && encours && (
        <p className="tests-progress" data-testid="tests-progress">
          <Spinner />{' '}
          {t('maint.enCours', {
            projet: [projets.find((p) => p.id === encours)?.label ?? encours, blocEnCours]
              .filter(Boolean)
              .join(' · '),
            secondes: (chrono / 1000).toFixed(1)
          })}
        </p>
      )}

      {onglet === 'suites' && (
        <div className="tests-body">
          <aside className="tests-projects">
            {/* Un canal mort ne doit pas coexister avec une invite a ajouter un projet : l'invite
              ne vaut que si le registre a REELLEMENT repondu vide. */}
            {erreur && <p className="tests-error">{erreur}</p>}
            {projets.length === 0 && !erreur && (
              <p className="tests-empty">{t('maint.aucunProjet')}</p>
            )}
            {projets.map((p) => {
              const r = resultats[p.id]
              return (
                <div
                  key={p.id}
                  data-testid="test-project"
                  className={`tests-project${p.id === projetActif?.id ? ' is-active' : ''}`}
                >
                  <button onClick={() => setSelection(p.id)} title={p.root}>
                    <span className="tests-project-label">{p.label}</span>
                    <span className="tests-project-runner">{p.runner}</span>
                    {r && (
                      <span className="tests-project-totals">
                        <Glyphe>
                          {r.totals.failed > 0
                            ? t('maint.echecs', { n: r.totals.failed })
                            : `${r.totals.passed} ✓`}
                        </Glyphe>
                      </span>
                    )}
                    {!p.runnable && <span className="tests-project-reason">{p.reason}</span>}
                  </button>
                  <button
                    className="tests-project-remove"
                    title={t('maint.retirer')}
                    onClick={() => void retirer(p.id)}
                  >
                    <Glyphe>×</Glyphe>
                  </button>
                </div>
              )
            })}
          </aside>

          {projetActif?.runnable && (
            <BlocsDeTests
              key={projetActif.id}
              blocs={blocs[projetActif.id]?.liste}
              erreur={blocs[projetActif.id]?.erreur}
              filtre={filtre}
              verdicts={verdicts[projetActif.id] ?? {}}
              enCours={encours === projetActif.id ? blocEnCours : ''}
              occupe={Boolean(encours)}
              onLancer={(bloc) => void lancer(undefined, bloc)}
              onRelire={() => void lireBlocs(projetActif)}
            />
          )}

          <div
            className={`tests-results${frais && frais === projetActif?.id ? ' is-frais' : ''}`}
            onAnimationEnd={(e) => {
              if (e.animationName === 'tests-remplir') setFrais('')
            }}
          >
            {!resultat && projetActif && (
              <p className="tests-empty">
                {projetActif.runnable
                  ? t('maint.aucuneExecution')
                  : (projetActif.reason ?? t('maint.nonExecutable'))}
              </p>
            )}
            {resultat && (
              <>
                <div className="tests-summary" data-testid="tests-totals">
                  {/* Le VRAI nombre reste le texte (lu par les tests et les lecteurs d'ecran) ; le
                    compteur qui monte n'est qu'une image posee dessus le temps de l'arrivee. */}
                  <span className="ok">
                    <span className="tests-nombre" style={compteur(resultat.totals.passed)}>
                      {resultat.totals.passed}
                    </span>{' '}
                    {t('maint.passes')}
                  </span>
                  <span className="ko">
                    <span className="tests-nombre" style={compteur(resultat.totals.failed)}>
                      {resultat.totals.failed}
                    </span>{' '}
                    {t('maint.echecsTotal')}
                  </span>
                  <span className="sk">{t('maint.ignores', { n: resultat.totals.skipped })}</span>
                  {resultat.portee && (
                    <span className="tests-portee" data-testid="tests-portee">
                      {resultat.portee}
                    </span>
                  )}
                  <span className="meta">
                    {resultat.runner} · {resultat.durationMs} ms · exit {String(resultat.exitCode)}
                  </span>
                </div>
                <div className="tests-barre" data-testid="tests-barre" aria-hidden="true">
                  <span
                    className="tests-barre-ok"
                    style={{ width: `${largeursDeLaBarre(resultat.totals).reussis}%` }}
                  />
                  <span
                    className="tests-barre-ko"
                    style={{ width: `${largeursDeLaBarre(resultat.totals).echecs}%` }}
                  />
                </div>
                {projetActif && memorises[projetActif.id] && (
                  <p className="tests-memo" data-testid="tests-memo">
                    <Glyphe>{t('maint.memorise')}</Glyphe>
                  </p>
                )}
                {resultat.report.invalid && (
                  <p className="tests-invalid" data-testid="tests-invalid">
                    <Glyphe>⚠</Glyphe> {resultat.report.invalid}
                  </p>
                )}
                <ul className="tests-cases">
                  {groupes.map(([fichier, items]) => {
                    const replie = replies[fichier] === true
                    const echecs = items.filter((c) => c.status === 'failed').length
                    return (
                      <li key={fichier} className="tests-file" data-testid="tests-file-group">
                        <div className="tests-file-head">
                          <button
                            data-testid="tests-file-toggle"
                            className="tests-file-toggle"
                            onClick={() => setReplies((p) => ({ ...p, [fichier]: !replie }))}
                          >
                            <Glyphe>{replie ? '▸' : '▾'}</Glyphe> {fichier}
                          </button>
                          <span className="tests-file-count">
                            <Glyphe>
                              {echecs > 0 ? t('maint.echecs', { n: echecs }) : `${items.length} ✓`}
                            </Glyphe>
                          </span>
                          <button
                            data-testid="tests-file-rerun"
                            className="tests-file-rerun"
                            disabled={Boolean(encours)}
                            title={t('maint.rejouer')}
                            onClick={() => void lancer(fichier)}
                          >
                            ⟲
                          </button>
                        </div>
                        {!replie && (
                          <ul className="tests-file-cases">
                            {items.map((c, i) => (
                              <li
                                key={`${c.name}-${i}`}
                                className={`tests-case is-${c.status}`}
                                style={
                                  c.status === 'failed'
                                    ? ({ '--rang': rangDEchec++ } as React.CSSProperties)
                                    : undefined
                                }
                              >
                                <span className="tests-case-status">
                                  <Glyphe>{LIBELLE_STATUT[c.status]}</Glyphe>
                                </span>
                                <span className="tests-case-name">{c.name}</span>
                                {typeof c.durationMs === 'number' && (
                                  <span className="tests-case-duration">
                                    {Math.round(c.durationMs)} ms
                                  </span>
                                )}
                                {c.error && (
                                  <>
                                    <pre className="tests-case-error">{c.error}</pre>
                                    <span className="tests-case-tools">
                                      <button
                                        data-testid="tests-case-copy"
                                        onClick={() => void copierErreur(c)}
                                      >
                                        {t('maint.copier')}
                                      </button>
                                      <button
                                        data-testid="tests-case-open"
                                        onClick={() => void ouvrirErreur(c)}
                                      >
                                        {t('maint.ouvrir')}
                                      </button>
                                    </span>
                                  </>
                                )}
                              </li>
                            ))}
                          </ul>
                        )}
                      </li>
                    )
                  })}
                </ul>
              </>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
