import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import packageManifest from '../../../package.json'
import { messageMoteurPerime } from '../../shared/moteur-perime'
import { basculerVue } from './transition-de-vue'
import { jouerEntreeCadre, jouerEntreeCascade } from './entree-cascade'

// Gravés au build par `electron.vite.config.ts` (remplacement littéral Vite). Hors build (tests
// unitaires happy-dom, où `define` ne s'applique pas), ils sont indéfinis → repli lisible.
declare const __BUILD_NUMBER__: string
declare const __BUILD_SHA__: string
const buildNumber = typeof __BUILD_NUMBER__ === 'string' ? __BUILD_NUMBER__ : 'dev'
const buildSha = typeof __BUILD_SHA__ === 'string' ? __BUILD_SHA__ : 'local'
// Le logo anneau de l'en-tete, EN RELIEF comme dans le film de l'ecran « nouveau fil » :
// image animee generee par `scripts/logo_anneau_relief.py`, couleurs de `scripts/logo_anneau.py`.
import logoAnneau from './assets/autowin-logo-anneau-relief.webp'
import { ChatView } from './components/ChatView'
import { AgentsDistantsView } from './components/AgentsDistantsView'
import { VueMesuree } from './components/VueMesuree'
import { HomeView } from './components/HomeView'
import { BarriereErreur } from './components/BarriereErreur'
import { DecorDeFond } from './components/DecorDeFond'
import { FondTableau } from './apparence/FondTableau'
import { BoutonApparence, PanneauApparence } from './apparence/PanneauApparence'
import { peintureAffichee, useApparence } from './apparence/apparence'
import { Icone } from './apparence/icones'
import { useDecorEnVeille } from './components/decor-veille'
import { installerLumiereDesPanneaux } from './panneaux-lumiere'
import { ObservatoryView } from './components/ObservatoryView'
// L'onglet Worktrees porte la vue à FRISE D'HISTORIQUE GIT (`WorktreeView`), restaurée sur demande de
// l'utilisateur. Elle avait été supprimée en deux commits — la vue elle-même, puis son socle
// `git-graph` — et remplacée par un plan de métro des copies (`WorktreeMapView`). L'utilisateur ne
// retrouvait plus l'historique, qui était précisément ce qu'il utilisait.
//
// Le plan de métro (`WorktreeMapView`) a ensuite été SUPPRIMÉ, avec tout son membre : canal IPC
// `git:worktreeMap`, `worktree-map-main.ts`, `worktree-doctor.ts` et `shared/worktree-map.ts`. Il
// n'avait aucun consommateur, deux garde-fous le surveillaient pour rien, et du travail y a été
// dépensé sans jamais atteindre l'écran. Les chiffres qui manquaient à la frise (branche,
// changements locaux, travaux actifs, alertes) vivent dans sa barre d'état. Récupérable tel quel :
// `git checkout  -- src/renderer/src/components/WorktreeMapView.tsx` (et ses voisins).
import { WorktreeView } from './components/WorktreeView'
import { UpdateBanner } from './components/UpdateBanner'
import { pickTurnToResume } from './components/resume-unfinished'
import { CarteDesBesoinsView } from './components/CarteDesBesoinsView'
import { PastilleDemandesEquipe } from './components/EquipeDemandes'
import { TestsView } from './components/TestsView'
import { TaskManagerView } from './components/TaskManagerView'
import { WorkflowProfilesView } from './components/WorkflowProfilesView'
import { ViewTopBar } from './components/ViewTopBar'
import './components/ViewPage.css'
import './components/DomainShell.css'
import { KnowledgeView } from './components/KnowledgeView'
import { SettingsView } from './components/SettingsView'
import {
  APP_DESTINATIONS,
  resolveAppLocation,
  type BoardSection,
  type SettingsSection,
  type Tab,
  type TaskManagerSection
} from './tabs'
import './assets/app-shell.css'
import './assets/cosmic-outline.css'
// AVANT la base claire (theme-modes.css) : la couche generee d'Holographique blanc ne traduit que
// ce que la base claire et la feuille du theme ne repeignent pas. Placee apres, elle les ecrasait a
// specificite egale (decor etoile revenu, menu actif efface -- captures du 2026-10-11).
import './assets/theme-holographique-clair.genere.css'
import './assets/theme-modes.css'
import '@fontsource/atkinson-hyperlegible/400.css'
import '@fontsource/atkinson-hyperlegible/700.css'
import './assets/theme-malvoyant-planchers.css'
import './assets/theme-clair-gris.css'
import './assets/ui-system.css'
import './assets/theme-nebuleuse-verre.genere.css'
import './assets/theme-nebuleuse-verre.css'
import './assets/theme-holographique-clair.css'
// fix-ok: imports ajoutes apres le rouge de theme-ninja-claude.test.ts (« import absent ») ; ordre genere puis main.
// Ninja Claude : la couche generee AVANT la feuille ecrite a la main, comme Holographique.
import './assets/theme-ninja-claude.genere.css'
import './assets/theme-ninja-claude.css'
// Vanilla Claude : la version claire de Ninja Claude. APRES la base claire, a l'inverse
// d'Holographique blanc : sa couche generee ne traduit pas les feuilles de nuit, elle RECOLORE les
// regles de la base claire elles-memes (un attribut de plus, elle gagne sur elles).
import './assets/theme-vanilla-claude.genere.css'
import './assets/theme-vanilla-claude.css'
// NieR:Automata : meme mecanique que Vanilla Claude, genere puis feuille a la main.
import './assets/theme-nier-automata.genere.css'
import './assets/theme-nier-automata.css'
// Enseignes : feuille ecrite a la main, sans couche generee — la base claire est deja
// gris bleu, la teinte du ciel de ce theme ; elle n'a rien a transposer.
import './assets/theme-enseignes.css'
// Tableaux vivants : les couleurs des fonds, les deux couches generees, puis la feuille a la main.
import './assets/theme-tableaux.palettes.css'
import './assets/theme-tableaux-clair.genere.css'
import './assets/theme-tableaux-sombre.genere.css'
import './assets/theme-tableaux.css'
import { importMigratedStorage, migrateAutowinStorage } from './storage-keys'
import { nomDeDestination, useTextes } from './textes'
import { useTextesAgentStudio } from './textes-ecrans/agent-studio'
import type { InspectTurnTarget, ObservatoryFocus } from './observatory-focus'
import { deposerOuvertureConversation } from './components/pending-conversation-open'
import { installerRelaisPrefill } from './components/relais-prefill'
import { installerAltClic } from './components/alt-clic'
import { lireBrouillons, memoriserBrouillon } from './components/brouillons-persistes'
import { ajouterAuBrouillon } from './components/passage-selectionne'
import { useAffichageSession } from './affichage-session'

const NAV = APP_DESTINATIONS

/**
 * Délai, depuis le lancement, avant que le « ! » de Settings n'annonce un prérequis en échec — la
 * valeur demandée par l'utilisateur (« juste 30 secondes après »). Exporté pour les tests.
 */
export const DELAI_ALERTE_DEMARRAGE_MS = 30_000

function WorktreeIcon(): React.JSX.Element {
  return (
    <svg
      data-icon="git-branch"
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="6" cy="3" r="2" />
      <circle cx="18" cy="6" r="2" />
      <circle cx="6" cy="21" r="2" />
      <path d="M6 5v14M18 8a9 9 0 0 1-9 9H6" />
    </svg>
  )
}

function TaskManagerIcon(): React.JSX.Element {
  return (
    <svg
      data-icon="task-manager"
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="task-manager-calendar-gradient" x1="3" y1="5" x2="21" y2="21">
          <stop stopColor="#36e6ff" />
          <stop offset="1" stopColor="#a855f7" />
        </linearGradient>
      </defs>
      <rect
        x="2.75"
        y="4.75"
        width="18.5"
        height="16.5"
        rx="3"
        fill="rgba(54, 230, 255, 0.1)"
        stroke="url(#task-manager-calendar-gradient)"
        strokeWidth="1.5"
      />
      <path d="M7.5 3v4M16.5 3v4M3 9.75h18" stroke="#fb7185" strokeWidth="1.7" />
      <circle
        cx="14.5"
        cy="15.25"
        r="3.75"
        fill="#f59e0b"
        fillOpacity="0.18"
        stroke="#fbbf24"
        strokeWidth="1.4"
      />
      <path d="M14.5 13.25v2.25l1.7 1" stroke="#fde68a" strokeWidth="1.35" />
      <circle cx="7.5" cy="14" r="1.15" fill="#34d399" />
    </svg>
  )
}

export function MainApp(): React.JSX.Element {
  const testInstance = new URLSearchParams(window.location.search).get('instance') === 'test'
  // L'accueil est la vue d'ouverture : c'est l'endroit ou l'on lit l'etat de sa journee d'un coup
  // d'oeil. Le repli d'une destination INCONNUE reste `chat` (voir `normalizeDestination`) : un agent
  // qui se trompe de nom doit atterrir la ou il peut parler, pas sur un tableau de bord.
  const [tab, setTab] = useState<Tab>('accueil')
  // La barre de navigation suit la langue de Settings · Interface, sans redémarrage.
  const { langue, t } = useTextes()
  const { t: tWorkflows } = useTextesAgentStudio()
  // Le fond 3D reste en veille (caché, sans dessiner) quelques minutes hors de l'Accueil : un retour
  // ne le reconstruit plus (decor-veille.ts).
  const decorMonte = useDecorEnVeille(tab === 'accueil')
  // Une peinture choisie dans les réglages d'apparence s'affiche derrière les autres vues : l'Accueil
  // garde le Quartier et ses tanukis sous tous les thèmes (demande de l'utilisateur du 2026-12-23).
  const peinture = peintureAffichee(useApparence())
  // Sur un écran de téléphone, menu replié d'office et gros boutons (
  // affichage-session.css). Connecté par Windows App sur un écran de PC, l'interface reste ENTIÈRE,
  // animations comprises : la version allégée a été retirée (2026-11-04).
  const affichage = useAffichageSession()
  const [driven, setDriven] = useState(false) // un agent pilote → halo sur la vue
  // #11 — l'état replié/déplié de la rail est PERSISTÉ (comme le zoom), pour ne pas re-replier à
  // chaque lancement.
  const [railCollapsed, setRailCollapsed] = useState<boolean>(
    () => localStorage.getItem('autowin:rail-collapsed') === '1'
  )
  /**
   * L'AVERTISSEMENT « moteur perime », ou `null` quand tout est sain.
   *
   * Interroge UNE FOIS a l'ouverture : la reponse compare l'instant de demarrage du processus aux
   * dates des sources, et ni l'un ni les autres ne bougent tant que l'app tourne. Repeter la
   * question ne changerait rien -- sauf a payer un balayage disque pour le meme resultat.
   */
  const [moteurPerime, setMoteurPerime] = useState<string | null>(null)
  const [visitedTabs, setVisitedTabs] = useState<Set<Tab>>(() => new Set(['accueil']))
  /**
   * « Va sur les bureaux cachés » : un panneau du chat. Un compteur et pas un booléen :
   * redemander rouvre un panneau refermé. Une prop et pas un événement de fenêtre : chat jamais monté,
   * l'événement n'aurait aucun auditeur.
   */
  const [demandeBureaux, setDemandeBureaux] = useState(0)
  /** Lu par l'écouteur d'événements (monté une fois) : le chat est-il déjà monté ? */
  const chatMonteRef = useRef(false)
  useEffect(() => {
    chatMonteRef.current = visitedTabs.has('chat')
  }, [visitedTabs])
  // Un bouton qui lance une skill dans une conversation (Maintenance, /curate, mise à jour…) émet
  // son message juste après avoir ouvert le chat : chat jamais affiché, il était PERDU (mesuré).
  // Le relais le garde jusqu'à ce que le chat l'écoute.
  useEffect(() => installerRelaisPrefill(), [])
  useEffect(() => {
    // Un pied de page ne fait jamais tomber l'interface : toute panne laisse l'avertissement absent
    // plutot que de propager une erreur. Silence = rien a signaler, jamais « on ne sait pas ».
    void window.api
      .etatDuMoteur?.()
      .then((etat) => setMoteurPerime(messageMoteurPerime(etat) ?? null))
      .catch(() => setMoteurPerime(null))
  }, [])
  const [observatoryFocus, setObservatoryFocus] = useState<ObservatoryFocus | null>(null)
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('capabilities')
  // L'alerte preflight vit dans la NAV principale : un prérequis KO ne doit pas rester caché
  // derrière deux clics dans l'onglet Diagnostic.
  const [preflightAlert, setPreflightAlert] = useState(false)
  /**
   * Le « ! » de Settings ne parle qu'APRÈS le délai de démarrage (2026-10-15 : « je veux
   * plus l'avoir cette popup, juste 30 secondes après si y a une étape qui a foiré tu mets un point
   * d'exclamation à côté de l'icône Settings »). La popup de démarrage est retirée ; pendant les
   * premières secondes, un service qui chauffe encore (brain_server, ~30-40 s) n'est pas une panne.
   */
  const [alerteDemarrageArmee, setAlerteDemarrageArmee] = useState(false)
  // Une section choisie par l'humain (ou par une navigation ciblée) fait autorité : le défaut
  // « Diagnostic » ne s'applique que tant que personne n'a tranché.
  const settingsSectionPinned = useRef(false)
  // Planification par défaut : c'est le contenu historique de Task Manager. Le Watchdog est le second
  // écran, atteignable par le sélecteur ou par un deep-link d'agent (« va sur le watchdog »).
  const [taskManagerSection, setTaskManagerSection] = useState<TaskManagerSection>('planification')
  // Onglet du Board : « tickets » y mène depuis que l'écran Tickets en est un onglet.
  const [boardSection, setBoardSection] = useState<BoardSection>('demandes')
  const [navigationOrigin] = useState(() => `renderer-${globalThis.crypto.randomUUID()}`)
  const navigationGeneration = useRef(0)

  useEffect(() => {
    document.title = testInstance ? 'Autowin OS Test' : 'Autowin OS'
  }, [testInstance])

  // La souris éclaire les panneaux : le script ne pose que sa position, le thème
  // Nébuleuse de verre peint la lumière ; les autres thèmes ne la lisent pas.
  useEffect(() => installerLumiereDesPanneaux(window), [])

  useEffect(() => {
    migrateAutowinStorage(localStorage)
    void (async () => {
      try {
        const legacyStorageValues = await window.api.storageMigration()
        importMigratedStorage(localStorage, legacyStorageValues)
        const acknowledged = await window.api.completeStorageMigration()
        if (!acknowledged) {
          console.warn(
            '[Autowin migration] LocalStorage import not acknowledged; will retry on next application launch'
          )
        }
      } catch {
        console.warn(
          '[Autowin migration] LocalStorage import failed; will retry on next application launch'
        )
      }
    })()
  }, [])

  // Zoom app-wide (accessibilité malvoyant) : Ctrl + molette agrandit/réduit TOUT le rendu,
  // Ctrl+0 réinitialise, Ctrl+±/= ajustent au clavier. Persisté entre lancements. Borné 0.5–3.
  useEffect(() => {
    const api = window.api
    if (!api?.setZoomFactor || !api?.getZoomFactor) return
    const KEY = 'autowin:zoom-factor'
    const MIN = 0.5
    const MAX = 3
    const STEP = 0.1
    const clamp = (f: number): number => Math.min(MAX, Math.max(MIN, Math.round(f * 100) / 100))
    const apply = (f: number): void => {
      const z = clamp(f)
      api.setZoomFactor(z)
      localStorage.setItem(KEY, String(z))
    }
    const saved = Number(localStorage.getItem(KEY))
    if (saved && saved > 0) api.setZoomFactor(clamp(saved))
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey) return
      e.preventDefault()
      apply(api.getZoomFactor() + (e.deltaY < 0 ? STEP : -STEP))
    }
    const onKey = (e: KeyboardEvent): void => {
      if (!e.ctrlKey) return
      if (e.key === '0') {
        e.preventDefault()
        apply(1)
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault()
        apply(api.getZoomFactor() + STEP)
      } else if (e.key === '-') {
        e.preventDefault()
        apply(api.getZoomFactor() - STEP)
      }
    }
    window.addEventListener('wheel', onWheel, { passive: false })
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('wheel', onWheel)
      window.removeEventListener('keydown', onKey)
    }
  }, [])

  // #11 — persiste l'état de la rail.
  useEffect(() => {
    localStorage.setItem('autowin:rail-collapsed', railCollapsed ? '1' : '0')
  }, [railCollapsed])
  // LE MENU QUI SE REDUIT OU SE DEPLIE DESSINE SES BORDS (2026-10-16 : « et quand je
  // reduis deploi la left bar aussi ») : la meme entree que le panneau Details (entree-cascade.ts).
  // Rien a l'ouverture de l'app, seulement au clic : on compare a l'etat precedent, ce qui tient
  // aussi sous le double appel des effets du mode strict. Le nettoyage coupe l'entree d'un clic
  // precedent encore en vol, avant que la suivante reparte.
  const rail = useRef<HTMLElement>(null)
  const railAvant = useRef(railCollapsed)
  useLayoutEffect(() => {
    if (railAvant.current === railCollapsed || !rail.current) return
    railAvant.current = railCollapsed
    return jouerEntreeCadre(rail.current)
  }, [railCollapsed])

  // L'onglet AFFICHE, lu par la bascule animee : vers l'onglet deja actif, aucune transition.
  const tabAffiche = useRef(tab)
  useEffect(() => {
    tabAffiche.current = tab
  }, [tab])
  // LA CASCADE D'ENTREE (2026-10-16) : a chaque changement de vue, ses blocs entrent l'un
  // apres l'autre (entree-cascade.ts). Effet de MISE EN PAGE : il s'execute dans le `flushSync` de la
  // bascule, donc avant que la transition prenne l'image de la nouvelle vue — aucun bloc ne s'y montre
  // a sa place finale. Rien a l'ouverture de l'app : l'entree est demandee « quand je change de vue ».
  // Comparer a l'onglet precedent (et non un drapeau « premier rendu ») tient aussi sous le double
  // appel des effets du mode strict.
  const tabEntre = useRef(tab)
  useLayoutEffect(() => {
    if (tabEntre.current === tab) return
    tabEntre.current = tab
    const vue = document.querySelector('.main > .view-slot.is-active > *')
    if (vue) jouerEntreeCascade(vue)
  }, [tab])
  const activateTab = useCallback((nextTab: Tab): void => {
    // Surlignage du menu qui glisse ; bascule directe sans l'API. L'entree des blocs de
    // la vue est jouee par l'effet de mise en page ci-dessus.
    basculerVue(document, nextTab === tabAffiche.current, () => {
      setVisitedTabs((visited) => {
        if (visited.has(nextTab)) return visited
        const next = new Set(visited)
        next.add(nextTab)
        return next
      })
      setTab(nextTab)
    })
  }, [])

  const applyLocation = useCallback(
    (requestedTab: string): void => {
      const location = resolveAppLocation(requestedTab)
      if (location.destination === 'settings' && location.section) {
        settingsSectionPinned.current = true
        setSettingsSection(location.section as SettingsSection)
      }
      if (location.destination === 'task-manager' && location.section) {
        setTaskManagerSection(location.section as TaskManagerSection)
      }
      if (location.destination === 'besoins' && location.section) {
        setBoardSection(location.section as BoardSection)
      }
      if (location.panneau === 'bureaux-caches') setDemandeBureaux((n) => n + 1)
      activateTab(location.destination)
    },
    [activateTab]
  )

  useEffect(() => {
    let alive = true
    const apply = (result: { ok?: boolean; checks?: Array<{ ok: boolean }> } | null): void => {
      if (!alive || !result) return
      const ko = result.ok === false || (result.checks ?? []).some((check) => !check.ok)
      setPreflightAlert(ko)
      // Point d'entrée honnête : Settings s'ouvre sur le Diagnostic tant que quelque chose cloche.
      if (!settingsSectionPinned.current) setSettingsSection(ko ? 'preflight' : 'capabilities')
    }
    const lire = async (): Promise<void> => {
      try {
        apply((await window.api?.getPreflight?.()) as never)
      } catch {
        // UN DIAGNOSTIC QUI ECHOUE N'EST PAS UN DIAGNOSTIC VERT. Ce `catch` etait vide : quand
        // `getPreflight()` jetait, aucune alerte n'etait posee et la navigation avait l'air saine
        // precisement parce que le controle de sante etait casse. Candidat du scout interne du
        // 2026-08-19 (score 82), confirme par son juge (« erreur preflight avalee »).
        //
        // L'absence d'API reste silencieuse — `window.api?.getPreflight?.()` rend alors `undefined`
        // et `apply` sort tot, sans alerte : un shell plus ancien n'est pas une panne. Seule une
        // EXCEPTION leve l'alerte, et elle ne casse toujours pas le shell.
        if (alive) {
          setPreflightAlert(true)
          if (!settingsSectionPinned.current) setSettingsSection('preflight')
        }
      }
    }
    void lire()
    // Au terme du délai, on RELIT l'état : le « ! » porte sur ce qui a échoué à ce moment-là, pas
    // sur le premier diagnostic du lancement (un brain encore en préchauffage y était rouge).
    const delai = window.setTimeout(() => {
      if (!alive) return
      setAlerteDemarrageArmee(true)
      void lire()
    }, DELAI_ALERTE_DEMARRAGE_MS)
    const off = window.api?.onPreflight?.((result) => apply(result as never))
    return () => {
      alive = false
      window.clearTimeout(delai)
      off?.()
    }
  }, [])

  const navigate = useCallback(
    (nextTab: Tab): void => {
      const command = window.api?.appCommand
      if (!command) return
      const generation = ++navigationGeneration.current
      void command('navigate', { tab: nextTab, origin: navigationOrigin }).then(
        (result) => {
          if (result.ok && generation === navigationGeneration.current) activateTab(nextTab)
        },
        () => {
          // Le main reste l'autorité : sans accusé IPC, la vue locale ne diverge pas de appState().
        }
      )
    },
    [activateTab, navigationOrigin]
  )

  // Alt+clic sur n'importe quel élément : le chat s'ouvre une fois la capture prise.
  useEffect(
    () =>
      installerAltClic(() => {
        if (tabAffiche.current !== 'chat') navigate('chat')
      }),
    [navigate]
  )

  // #11 — raccourcis clavier : Ctrl/Cmd+1..N changent d'onglet, Ctrl/Cmd+K focalise la recherche de
  // conversation (best-effort : ne fait rien si le champ n'est pas monté). N'interfère pas avec le
  // zoom (Ctrl+0/±) ni la saisie (on ignore Alt).
  // Ctrl+K part aussi d'un champ de saisie : le chat y remet sans cesse le curseur. Sauf dans le
  // terminal intégré, où il efface la fin de la ligne.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((!e.ctrlKey && !e.metaKey) || e.altKey) return
      const t = e.target as HTMLElement | null
      if (e.key.toLowerCase() === 'k' && !e.shiftKey && !t?.closest?.('.xterm')) {
        const el = document.querySelector<HTMLInputElement>('input.conv-search, .conv-search input')
        if (el) {
          e.preventDefault()
          el.focus()
        }
        return
      }
      // Les autres raccourcis ne se volent pas à un champ de saisie actif.
      const tag = t?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || t?.isContentEditable) return
      const n = Number(e.key)
      if (Number.isInteger(n) && n >= 1 && n <= NAV.length) {
        e.preventDefault()
        const id = NAV[n - 1].id
        navigate(id)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [navigate])

  /**
   * Survie niveau 2 — REPRISE AUTOMATIQUE, sans popup : au démarrage, si un tour a été interrompu
   * par la fermeture de l'app, on rouvre DIRECTEMENT sa conversation (la plus récemment active) pour
   * y retrouver ce que le CLI a produit. Rien à reprendre → démarrage normal, inchangé.
   */
  useEffect(() => {
    let alive = true
    void window.api
      .unfinishedTurns?.()
      .then((turns) => {
        if (!alive) return
        // Seule responsabilité d'App : AMENER l'utilisateur sur le Chat. L'ouverture de la
        // conversation + le rejeu du journal sont faits par ChatView, qui sait quand ses
        // conversations sont chargées (un dispatch temporisé ratait la reprise — vu en essai réel).
        if (pickTurnToResume(turns)) navigate('chat')
      })
      .catch(() => {
        /* pas de journal / IPC indisponible → démarrage normal */
      })
    return () => {
      alive = false
    }
  }, [navigate])

  function openBrainwashConversation(brainLabel: string): void {
    navigate('chat')
    window.setTimeout(() => {
      window.dispatchEvent(
        new CustomEvent('autowin:brainwash', {
          detail: {
            prompt: `$brainwash\n\nAudite l’intégrité du brain « ${brainLabel} ». Vérifie les fichiers source, liens cassés, doublons, métadonnées incohérentes et index obsolètes. N’efface ni ne réécris rien sans me proposer un plan, puis rends un rapport d’intégrité priorisé.`
          }
        })
      )
    }, 0)
  }

  /** Preuve d'une occurrence : on ouvre la conversation réelle, le tour n'est transmis que s'il existe. */
  // fix-ok: exhaustive-deps mesuré par derogations-lint — `navigate` est stable (useCallback sur
  // activateTab + origine fixe), donc l'ajouter aux dépendances ne relance aucun effet de plus.
  const openTaskConversation = useCallback(
    (target: { conversationId: string; turnId?: string }): void => {
      navigate('chat')
      window.setTimeout(() => {
        window.dispatchEvent(new CustomEvent('autowin:open-conversation', { detail: target }))
      }, 0)
    },
    [navigate]
  )

  function inspectTurn(target: InspectTurnTarget): void {
    setObservatoryFocus({ ...target, requestId: Date.now() })
    navigate('observatory')
  }

  useEffect(() => {
    // Un agent pilote l'app → l'UI suit EN DIRECT (navigate change la vue active).
    // Les refresh de données sont gérés PAR les vues (pas de remount : il tuerait
    // le fil de chat en plein tour d'agent).
    let disposed = false
    const off = window.api.onAppEvent((e) => {
      /*
       * CLIC SUR LA NOTIFICATION DE FIN DE TOUR : ouvrir le fil du tour. Chat jamais
       * monté → la demande est DÉPOSÉE, il la réclamera à son montage (l'événement n'aurait aucun
       * auditeur). Chat déjà monté → l'événement seul : un dépôt resterait en attente et volerait
       * la sélection au prochain montage.
       */
      if (e.type === 'open-conversation' && e.convId) {
        if (!chatMonteRef.current) deposerOuvertureConversation(e.convId)
        openTaskConversation({ conversationId: e.convId })
        return
      }
      /*
       * BOUTON DE SUITE DE LA NOTIFICATION : le chat monté l'envoie lui-même
       * (`ChatView`). Chat jamais monté, personne ne peut l'envoyer : la suite attend dans le
       * brouillon de CE fil, après ce qui y était écrit, et le fil s'ouvre au montage du chat.
       */
      if (e.type === 'suite-depuis-notification' && e.convId && e.texte?.trim()) {
        if (chatMonteRef.current) return
        const avant = lireBrouillons()[e.convId] ?? ''
        memoriserBrouillon(e.convId, ajouterAuBrouillon(avant, e.texte.trim()))
        deposerOuvertureConversation(e.convId)
        openTaskConversation({ conversationId: e.convId })
        return
      }
      if (e.type === 'navigate' && e.tab) {
        navigationGeneration.current += 1
        applyLocation(e.tab)
        if (e.origin !== navigationOrigin) {
          setDriven(true)
          setTimeout(() => setDriven(false), 900)
        }
      }
    })
    const readAppState = window.api?.appState
    if (typeof readAppState === 'function') {
      const hydrationGeneration = navigationGeneration.current
      void readAppState().then(
        (state) => {
          const stateTab =
            state && typeof state === 'object' && 'tab' in state
              ? (state as { tab?: unknown }).tab
              : undefined
          if (
            !disposed &&
            hydrationGeneration === navigationGeneration.current &&
            typeof stateTab === 'string'
          ) {
            applyLocation(stateTab)
          }
        },
        () => {
          // L'événementiel reste l'autorité si le snapshot initial est indisponible.
        }
      )
    }
    return () => {
      disposed = true
      off()
    }
  }, [applyLocation, navigationOrigin, openTaskConversation])

  return (
    <div
      className="shell cosmic-outline theme-serious"
      // L'ecran affiche, pour les themes qui teintent la zone ouverte (Enseignes).
      data-zone={tab}
      data-automation-instance={testInstance ? 'test' : 'user'}
    >
      {testInstance && (
        <div className="test-instance-banner" role="status">
          INSTANCE DE TEST — AUTOMATISATION EN COURS
        </div>
      )}
      {/*
       * Le fond 3D n'est DESSINE que sur l'Accueil (demande utilisateur du 2026-08-31 :
       * « enleve le fond 3d partout laisse le que sur accueil comme avant »). Ailleurs, le fond
       * est celui du `body` (theme.css) : une scene WebGL derriere le Chat coutait deux contextes
       * et une boucle rAF permanente pour un decor que les panneaux recouvrent.
       */}
      {/*
       * Il reste MONTE en veille quelques minutes apres qu'on a quitte l'Accueil :
       * cache, boucle arretee, il ne dessine rien ailleurs, mais un retour ne paie plus sa
       * reconstruction (2,2 a 3,7 s sans rue, mesure du banc). Voir `decor-veille.ts`.
       */}
      {/* La peinture attend la première vue qui la montre : l'app s'ouvre sur l'Accueil. */}
      {peinture && visitedTabs.size > 1 && (
        <BarriereErreur zone="decor">
          <FondTableau code={peinture} visible={tab !== 'accueil'} />
        </BarriereErreur>
      )}
      {decorMonte && (
        <BarriereErreur zone="decor">
          <DecorDeFond actif={tab === 'accueil'} />
        </BarriereErreur>
      )}
      {/*
       * La POPUP de démarrage (« Bienvenue dans Autowin OS », connexion au Brain et aux modèles)
       * n'existe plus : retirée à la demande de l'utilisateur le 2026-10-15. Un prérequis
       * en échec s'annonce désormais par le « ! » de Settings, 30 s après le lancement, et se répare
       * depuis Settings > Diagnostic.
       */}
      {/*
       * L'écran d'autorisation de production n'est PLUS monté ici. Il vivait à la racine de
       * l'application, en fenêtre flottante par-dessus tout le reste ; il vit désormais DANS LE FIL
       * de la conversation (`ChatView`, juste au-dessus de la zone de saisie), à la demande de
       * l'utilisateur le 2026-09-16 : « ça doit pas être une popup, ça doit être dans le
       * fil de la conv ». Le voile plein écran qu'il posait rendait le fil et la question illisibles
       * l'un à travers l'autre.
       */}
      <aside
        ref={rail}
        className={`rail${railCollapsed || affichage.telephone ? ' is-collapsed' : ''}`}
      >
        <div className="brand">
          {/* LE LOGO, plus le spinner (2026-10-11) : « je garde mon spinner je veux juste
              changer le logo ici ». L'atome reste l'indicateur de chargement partout ailleurs. */}
          <img className="brand-logo" src={logoAnneau} alt="" draggable={false} />
          <span className="brand-name">Autowin OS</span>
          <button
            type="button"
            className="rail-toggle"
            aria-label={railCollapsed ? t('rail.deployer') : t('rail.reduire')}
            aria-expanded={!railCollapsed}
            title={railCollapsed ? t('rail.deployer') : t('rail.reduire')}
            onClick={() => setRailCollapsed((collapsed) => !collapsed)}
          >
            {/* CHEVRON PEINT PAR MASQUE, PAS UN <svg> ENFANT (2026-10-10, « cette flèche aussi
                devrait être un chouya à gauche »). Un <svg> de 15 px est arrondi au pixel à part
                du rond : jusqu'à 1,1 px de décalage selon le zoom Ctrl+molette (526/1040 positions
                mesurées). Ce <span> remplit le bouton, donc il est arrondi comme lui ; le tracé,
                recentré dans sa viewBox, vit dans app-shell.css (`.rail-toggle-trait`) :
                0/1040. Le sens suit `.rail.is-collapsed`. */}
            <span className="rail-toggle-trait" aria-hidden="true" />
          </button>
        </div>
        <nav className="nav">
          <div className="nav-group">
            {NAV.map((it) => (
              <button
                key={it.id}
                data-testid={`nav-${it.id}`}
                className={`nav-item${tab === it.id ? ' active' : ''}`}
                onClick={() => navigate(it.id)}
              >
                <span className="space-toy-icon" aria-hidden="true">
                  <Icone
                    nom={it.id}
                    defaut={
                      it.id === 'worktree' ? (
                        <WorktreeIcon />
                      ) : it.id === 'task-manager' ? (
                        <TaskManagerIcon />
                      ) : (
                        it.icon
                      )
                    }
                  />
                </span>
                <span>{nomDeDestination(it.id, langue)}</span>
                {/* Les demandes des collègues en attente d'accord : elles se traitent en haut de la
                    liste des fils du chat, la pastille est donc sur l'entrée Chat. */}
                {it.id === 'chat' && <PastilleDemandesEquipe />}
                {it.id === 'settings' && preflightAlert && alerteDemarrageArmee && (
                  <span
                    className="domain-badge-alert nav-alert-badge"
                    data-testid="nav-settings-alert"
                    title={t('alerte.prerequis')}
                    aria-label={t('alerte.prerequis')}
                  >
                    !
                  </span>
                )}
              </button>
            ))}
          </div>
        </nav>
        <BoutonApparence />
        <BarriereErreur zone="mise-a-jour">
          <UpdateBanner collapsed={railCollapsed} />
        </BarriereErreur>
        {/* Le NUMÉRO DE BUILD (nombre de commits) incrémente à chaque commit → l'utilisateur voit d'un
            coup s'il lance une version plus récente. Le SHA court lève l'ambiguïté. `__BUILD_*__` sont
            gravés au build par `electron.vite.config.ts` ; en test (non défini) on retombe proprement. */}
        <div className="rail-foot c-faint" title={`commit ${buildSha}`}>
          {`v${packageManifest.version} · build ${buildNumber} · ${buildSha}`}
        </div>
        {/* MOTEUR PÉRIMÉ — mesuré le 25/08 : `electron-vite dev` ne reconstruit PAS le processus
            principal, donc un correctif reste invisible jusqu'à un redémarrage manuel. Le renderer,
            lui, est bien rechargé à chaud : l'interface bouge, le moteur non, et rien ne le disait.
            On MONTRE au lieu de redémarrer — `--watch` tuait l'app pendant le travail
            (`dev-sans-watch.test.ts`). Rien n'est rendu quand l'état est sain. */}
        {moteurPerime && (
          <div className="rail-foot rail-foot--perime" role="status" title={moteurPerime}>
            ⚠ {moteurPerime}
          </div>
        )}
      </aside>
      <main className={`main${driven ? ' driven' : ''}`} data-driven={driven}>
        {visitedTabs.has('accueil') && (
          <div className={`view-slot${tab === 'accueil' ? ' is-active' : ''}`}>
            <VueMesuree id="accueil">
              <HomeView active={tab === 'accueil'} onNavigate={applyLocation} />
            </VueMesuree>
          </div>
        )}
        {visitedTabs.has('chat') && (
          <div className={`view-slot${tab === 'chat' ? ' is-active' : ''}`}>
            <VueMesuree id="chat">
              <ChatView
                isActive={tab === 'chat'}
                onInspectTurn={inspectTurn}
                demandeBureaux={demandeBureaux}
              />
            </VueMesuree>
          </div>
        )}
        {visitedTabs.has('workflows') && (
          <div className={`view-slot${tab === 'workflows' ? ' is-active' : ''}`}>
            <VueMesuree id="workflows">
              <section className="view-page domain-shell" data-testid="workflows-view">
                <ViewTopBar
                  eyebrow="ORCHESTRATION"
                  title="Workflows"
                  description={tWorkflows('studio.description')}
                />
                <div className="domain-content">
                  <WorkflowProfilesView active={tab === 'workflows'} />
                </div>
              </section>
            </VueMesuree>
          </div>
        )}
        {visitedTabs.has('knowledge') && (
          <div className={`view-slot${tab === 'knowledge' ? ' is-active' : ''}`}>
            <VueMesuree id="knowledge">
              <KnowledgeView
                active={tab === 'knowledge'}
                onCleanMemory={openBrainwashConversation}
              />
            </VueMesuree>
          </div>
        )}
        {visitedTabs.has('observatory') && (
          <div className={`view-slot${tab === 'observatory' ? ' is-active' : ''}`}>
            <VueMesuree id="observatory">
              <ObservatoryView
                active={tab === 'observatory'}
                focus={observatoryFocus}
                onDismissFocus={() => setObservatoryFocus(null)}
                onOpenCapabilities={() => {
                  setSettingsSection('capabilities')
                  navigate('settings')
                }}
              />
            </VueMesuree>
          </div>
        )}
        {visitedTabs.has('worktree') && (
          <div className={`view-slot${tab === 'worktree' ? ' is-active' : ''}`}>
            <VueMesuree id="worktree">
              <WorktreeView active={tab === 'worktree'} />
            </VueMesuree>
          </div>
        )}
        {visitedTabs.has('agents-distants') && (
          <div className={`view-slot${tab === 'agents-distants' ? ' is-active' : ''}`}>
            <VueMesuree id="agents-distants">
              <AgentsDistantsView active={tab === 'agents-distants'} />
            </VueMesuree>
          </div>
        )}
        {visitedTabs.has('task-manager') && (
          <div className={`view-slot${tab === 'task-manager' ? ' is-active' : ''}`}>
            <VueMesuree id="task-manager">
              <TaskManagerView
                active={tab === 'task-manager'}
                onOpenConversation={openTaskConversation}
                section={taskManagerSection}
                onSectionChange={setTaskManagerSection}
              />
            </VueMesuree>
          </div>
        )}
        {visitedTabs.has('besoins') && (
          <div className={`view-slot${tab === 'besoins' ? ' is-active' : ''}`}>
            <VueMesuree id="besoins">
              <CarteDesBesoinsView
                active={tab === 'besoins'}
                onOpenConversation={openTaskConversation}
                section={boardSection}
                onSectionChange={setBoardSection}
              />
            </VueMesuree>
          </div>
        )}
        {visitedTabs.has('tests') && (
          <div className={`view-slot${tab === 'tests' ? ' is-active' : ''}`}>
            <VueMesuree id="tests">
              <TestsView active={tab === 'tests'} />
            </VueMesuree>
          </div>
        )}
        {visitedTabs.has('settings') && (
          <div className={`view-slot${tab === 'settings' ? ' is-active' : ''}`}>
            <VueMesuree id="settings">
              <SettingsView
                active={tab === 'settings'}
                section={settingsSection}
                onSectionChange={(next) => {
                  settingsSectionPinned.current = true
                  setSettingsSection(next)
                }}
              />
            </VueMesuree>
          </div>
        )}
      </main>
      <PanneauApparence />
    </div>
  )
}

function App(): React.JSX.Element {
  if (window.location.hash === '#storage-migration') return <></>
  return <MainApp />
}

export default App
