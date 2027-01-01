/**
 * LE MODE VILLE DE L'ACCUEIL — un projet est une ville que les demandes bâtissent.
 *
 * La scène (`ville-scene.ts`) dessine ; ce composant choisit le projet, la personne, le jour et la
 * demande regardés. Un animal est une demande du jour choisi,
 * aujourd'hui pour commencer ; un plan de lots, un gros panda qui réunit tous ses lots. La liste des demandes dit la même chose que la 3D : elle sert de légende,
 * et de chemin au clavier.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type PointerEvent
} from 'react'
import { IconeGeste } from '../apparence/icones'
import type { DemandeDeVille, ProjetDeVille, VilleDuPoste } from '../../../shared/ville'
import {
  compteQuiPartageLeFil,
  lireCollegueChoisi,
  lireLesFilsDesCollegues,
  ouvrirChezLeCollegue
} from '../components/chat-collegue-choisi'
import { useDecorEnVeille } from '../components/decor-veille'
import type { HomeWidgetId } from '../components/home-layout'
import { formaterDate } from '../langue'
import {
  abonnerAgentsCollegues,
  lireAgentsCollegues,
  suivreAgentsCollegues
} from '../quartier/agents-collegues'
import { abonnerAgentsQuartier, lireAgentsQuartier } from '../quartier/agents-quartier'
import { useMonAnimal } from '../quartier/mon-animal'
import { brancherTours } from '../quartier/quartier-pont'
import { abonnerTuilesSorties, lireTuilesSorties } from '../quartier/quartier-tuiles'
import { autowinStorageKey } from '../storage-keys'
import { useTextesAccueil } from '../textes-ecrans/accueil'
import { useTextesVille, type CleVille } from '../textes-ecrans/ville'
import { signalerSceneSousLaBarre } from '../theme-mode'
import { dernierSigneDe, friseDesHeures } from './heures-de-ville'
import { cleDuJour, joursDesDemandes, joursDeVille } from './jours-de-ville'
import { plansEnVille, usePlansDeLots, type PlanEnVille } from './lots-de-ville'
import { couleurDeLaDemande, partEcrite, pourcent, quartiersDeVille } from './plan-de-ville'
import {
  abonnerAuDirect,
  auxFinsDeTour,
  clesDEtage,
  demandesAvecLeDirect,
  lireLeDirect,
  oublierLesEcritures
} from './ville-en-direct'
import {
  creerSceneDeVille,
  type CibleDeVille,
  type DemandeEnScene,
  type SceneDeVille
} from './ville-scene'
import './VilleAccueil.css'

const CLE_PROJET = autowinStorageKey('home.ville.projet.v1')
/** Le journal des écritures s'écrit juste après la fin du tour ; les collègues publient à leur rythme. */
const APRES_UN_TOUR_MS = 2_500
const RELECTURE_MS = 60_000
/** En lecture, chaque demande du jour se montre ce temps-là. */
const PAS_DE_LECTURE_MS = 2_600
const ILES_MAX = 8
const FICHIERS_MONTRES = 12
/** Tant que la frise n'est pas mesurée (un test, un écran caché), elle s'étale sur cette largeur. */
const LARGEUR_SANS_MESURE = 1_000
const VIDE: ProjetDeVille = { cle: '', nom: '', demandes: [] }

interface LigneDeListe {
  d: DemandeDeVille
  cle: string
  couleur: string
  genre?: 'plan' | 'lot'
  plan?: PlanEnVille
}

const pourCent = (part: number): string => `${(part * 100).toFixed(2)}%`

function projetRetenu(): string | null {
  try {
    return window.localStorage.getItem(CLE_PROJET)
  } catch {
    return null
  }
}

function filsAuTravail(): Set<string> {
  return new Set(
    lireAgentsQuartier().flatMap((a) =>
      a.phase === 'travail' || a.phase === 'reflexion' ? [a.id] : []
    )
  )
}

/** Lit la ville, puis la relit après chaque tour et à intervalle, tant qu'elle est à l'écran. */
function useVille(actif: boolean): {
  ville: VilleDuPoste | null
  /** Quand elle a été lue : c'est ce qui dit quel jour on est. */
  lueLe: number
  erreur: string | null
} {
  const [{ ville, lueLe }, setVille] = useState<{ ville: VilleDuPoste | null; lueLe: number }>({
    ville: null,
    lueLe: 0
  })
  const [erreur, setErreur] = useState<string | null>(null)
  useEffect(() => {
    if (!actif) return
    const lire = window.api?.ville
    let vivant = true
    let enCours = false
    let encore = false
    let attente: ReturnType<typeof setTimeout> | undefined
    const relire = async (): Promise<void> => {
      if (typeof lire !== 'function') return setErreur('')
      if (enCours) {
        encore = true
        return
      }
      enCours = true
      const auTravail = filsAuTravail()
      try {
        const lue = await lire()
        if (!vivant) return
        setVille({ ville: lue, lueLe: Date.now() })
        setErreur(null)
        oublierLesEcritures(auTravail)
      } catch (e) {
        if (vivant) setErreur(e instanceof Error ? e.message : String(e))
      } finally {
        enCours = false
        if (encore && vivant) {
          encore = false
          void relire()
        }
      }
    }
    void relire()
    // Mesurer la ville prend des secondes après un démarrage : la dernière connue s'affiche d'ici là.
    // Elle ne remplace jamais une ville lue, et n'efface aucun geste en direct (elle les précède).
    void window.api?.villeGardee?.().then(
      (gardee) => {
        if (vivant && gardee)
          setVille((deja) => (deja.ville ? deja : { ville: gardee, lueLe: Date.now() }))
      },
      () => undefined
    )
    const bientot = (): void => {
      clearTimeout(attente)
      attente = setTimeout(() => void relire(), APRES_UN_TOUR_MS)
    }
    const finir = auxFinsDeTour(bientot)
    // Une demande qui commence amène son tanuki sans attendre la prochaine relecture.
    let connus = filsAuTravail()
    const partir = abonnerAgentsQuartier(() => {
      const maintenant = filsAuTravail()
      if ([...maintenant].some((id) => !connus.has(id))) bientot()
      connus = maintenant
    })
    const minuterie = setInterval(() => void relire(), RELECTURE_MS)
    return () => {
      vivant = false
      finir()
      partir()
      clearTimeout(attente)
      clearInterval(minuterie)
    }
  }, [actif])
  return { ville, lueLe, erreur }
}

export default function VilleAccueil({
  actif,
  ouvrirConversation,
  onNavigate,
  titreWidget,
  basculerTuile
}: {
  actif: boolean
  ouvrirConversation: (id: string) => void
  onNavigate?: (vue: string) => void
  titreWidget: (id: HomeWidgetId) => string
  basculerTuile: (id: HomeWidgetId) => void
}): React.JSX.Element {
  const { t } = useTextesVille()
  const { t: tAccueil } = useTextesAccueil()
  const sorties = useSyncExternalStore(abonnerTuilesSorties, lireTuilesSorties, lireTuilesSorties)
  const { ville, lueLe, erreur } = useVille(actif)
  const direct = useSyncExternalStore(abonnerAuDirect, lireLeDirect, lireLeDirect)
  const collegues = useSyncExternalStore(
    abonnerAgentsCollegues,
    lireAgentsCollegues,
    lireAgentsCollegues
  )
  const animal = useMonAnimal()

  const [choixProjet, setChoixProjet] = useState<string | null>(projetRetenu)
  const [personne, setPersonne] = useState('')
  const [choisie, setChoisie] = useState<string | null>(null)
  /** `null` = aujourd'hui, et la ville suit le direct. */
  const [jourChoisi, setJourChoisi] = useState<string | null>(null)
  const [joue, setJoue] = useState(false)
  const [avis, setAvis] = useState<string | null>(null)
  const [sans3d, setSans3d] = useState(false)
  const [survol, setSurvol] = useState<CibleDeVille | null>(null)
  /** La demande que la souris montre dans la liste. */
  const [designee, setDesignee] = useState<string | null>(null)

  const projet = ville?.projets.find((p) => p.cle === choixProjet) ?? ville?.projets[0] ?? VIDE
  const demandes = useMemo(
    () => (ville ? demandesAvecLeDirect(projet, ville, direct) : []),
    [projet, ville, direct]
  )
  const cles = useMemo(() => clesDEtage(demandes), [demandes])
  const personnes = useMemo(
    () => [...new Map(demandes.map((d) => [d.personne.cle, d.personne])).values()],
    [demandes]
  )
  // Une personne choisie dans un autre projet n'est pas forcément dans celui-ci.
  const personneLue = personnes.some((p) => p.cle === personne) ? personne : ''

  const aujourdhui = lueLe ? cleDuJour(lueLe) : ''
  const jour = jourChoisi ?? aujourdhui
  // Les jours comptent ce que la ville montre : les demandes de la personne choisie.
  const jours = useMemo(
    () =>
      lueLe
        ? joursDeVille(demandes, lueLe, (d) => !personneLue || d.personne.cle === personneLue)
        : [],
    [demandes, personneLue, lueLe]
  )
  /** Les demandes du jour, une par tanuki : la couleur tient au rang, pas à la personne filtrée. */
  const duJour = useMemo(() => {
    const leurJour = joursDesDemandes(demandes)
    return demandes
      .map((d, i) => ({ d, cle: cles[i], jour: leurJour[i] }))
      .filter((x) => x.jour === jour)
      .map((x, rang) => ({ d: x.d, cle: x.cle, couleur: couleurDeLaDemande(rang) }))
      .filter((x) => !personneLue || x.d.personne.cle === personneLue)
  }, [demandes, cles, jour, personneLue])
  const plansDeLots = usePlansDeLots(actif)
  /** Les plans dont un lot est du jour, à la couleur de leur premier lot montré. */
  const plans = useMemo(
    () =>
      plansEnVille(plansDeLots, demandes, cles, new Set(duJour.map((x) => x.cle))).map((plan) => ({
        plan,
        d: plan.d,
        cle: plan.cle,
        couleur: duJour.find((x) => plan.membres.has(x.cle))?.couleur ?? ''
      })),
    [plansDeLots, demandes, cles, duJour]
  )
  const montrables = useMemo(
    (): { d: DemandeDeVille; cle: string; couleur: string; plan?: PlanEnVille }[] => [
      ...duJour,
      ...plans
    ],
    [duJour, plans]
  )
  const choisieLue = montrables.some((x) => x.cle === choisie) ? choisie : null
  const survolee = survol && 'demande' in survol ? survol.demande : designee
  const montree = montrables.some((x) => x.cle === survolee) ? survolee : choisieLue

  const enScene = useMemo(
    (): DemandeEnScene[] =>
      montrables.map(({ d, cle, couleur, plan }) => {
        const auteur = d.collegue
          ? collegues.find((a) => a.collegue.poste.toLowerCase() === d.collegue?.toLowerCase())
              ?.collegue
          : { animal }
        return {
          cle,
          titre: d.titre,
          couleur,
          enCours: d.statut === 'en-cours',
          animal: plan ? 'panda' : (auteur?.animal ?? 'tanuki'),
          ...(plan ? { membres: plan.membres } : {}),
          fichiers: new Map(
            d.fichiers.map((f) => [f.toLowerCase(), d.ecrites?.[f.toLowerCase()] ?? null])
          )
        }
      }),
    [montrables, collegues, animal]
  )
  const quartiers = useMemo(
    () =>
      quartiersDeVille(
        projet,
        montrables.map((x) => x.d),
        { racine: t('ville.racine'), autres: t('ville.autres') }
      ),
    [projet, montrables, t]
  )
  const voisines = useMemo(
    () =>
      (ville?.projets ?? [])
        .filter((p) => p.cle !== projet.cle)
        .slice(0, ILES_MAX)
        .map((p) => {
          const n = joursDesDemandes(p.demandes).filter((j) => j === jour).length
          return {
            cle: p.cle,
            fichiers: Object.keys(p.batiments ?? {}).length,
            libelle: n ? `${p.nom} · ${n}` : p.nom
          }
        }),
    [ville, projet.cle, jour]
  )

  /* ---- La frise des heures : chaque demande à l'heure de son dernier signe de vie ---- */
  const heuresRef = useRef<HTMLDivElement | null>(null)
  const [largeurDesHeures, setLargeurDesHeures] = useState(0)
  const aDesDemandes = demandes.length > 0
  useEffect(() => {
    const frise = heuresRef.current
    if (!frise) return
    const mesurer = (): void => setLargeurDesHeures(frise.clientWidth || LARGEUR_SANS_MESURE)
    mesurer()
    if (typeof ResizeObserver !== 'function') return
    const observateur = new ResizeObserver(mesurer)
    observateur.observe(frise)
    return () => observateur.disconnect()
  }, [aDesDemandes])
  const frise = useMemo(() => {
    const signes = duJour.flatMap(({ d, cle }) => {
      const moment = dernierSigneDe(d, lueLe)
      return moment === undefined ? [] : [{ cle, moment }]
    })
    const duJourChoisi = jours.find((j) => j.cle === jour)?.moment ?? lueLe
    return friseDesHeures(signes, duJourChoisi, largeurDesHeures)
  }, [duJour, jours, jour, lueLe, largeurDesHeures])

  /* ---- La scène : montée une fois, puis tenue à jour ---- */
  // Loin de l'Accueil assez longtemps, elle rend sa mémoire à la carte graphique ; les choix faits
  // (projet, jour, personne) restent, et y revenir la rebâtit.
  const montee = useDecorEnVeille(actif)
  const toileRef = useRef<HTMLDivElement | null>(null)
  const reperesRef = useRef<HTMLDivElement | null>(null)
  const sceneRef = useRef<SceneDeVille | null>(null)

  useEffect(() => {
    const cadre = toileRef.current
    if (!montee || !cadre || !reperesRef.current) return
    // Une toile neuve à chaque montage : libérer la scène détruit pour de bon le contexte WebGL de la
    // sienne, et `<StrictMode>` (main.tsx) remonte aussitôt cet effet.
    const toile = document.createElement('canvas')
    toile.style.cssText = 'display: block; width: 100%; height: 100%'
    cadre.replaceChildren(toile)
    try {
      sceneRef.current = creerSceneDeVille(toile, reperesRef.current)
    } catch (e) {
      console.warn('[ville] vue 3D indisponible :', e)
      queueMicrotask(() => setSans3d(true))
    }
    return () => {
      sceneRef.current?.liberer()
      sceneRef.current = null
      toile.remove()
    }
  }, [montee])

  // La place du volet et de la barre des jours, mesurée : la ville se centre dans ce qu'ils laissent.
  const voletRef = useRef<HTMLElement | null>(null)
  const tempsRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const toile = toileRef.current
    const volet = voletRef.current
    if (!toile || !volet || typeof ResizeObserver !== 'function') return
    const observateur = new ResizeObserver(() => {
      if (!toile.clientWidth) return
      sceneRef.current?.marges({
        haut: 70,
        droite: volet.offsetWidth + 18,
        bas: tempsRef.current ? tempsRef.current.offsetHeight + 27 : 0,
        volet: volet.offsetTop + volet.offsetHeight
      })
    })
    observateur.observe(volet)
    if (tempsRef.current) observateur.observe(tempsRef.current)
    return () => observateur.disconnect()
  }, [aDesDemandes, montee])
  useEffect(() => sceneRef.current?.activer(actif), [actif, montee])
  useEffect(() => {
    if (!actif) return
    signalerSceneSousLaBarre(true)
    return () => signalerSceneSousLaBarre(false)
  }, [actif])
  useEffect(() => (actif ? suivreAgentsCollegues() : undefined), [actif])

  useEffect(() => sceneRef.current?.poser(quartiers, voisines), [quartiers, voisines, montee])
  useEffect(() => sceneRef.current?.allumerTours(sorties), [sorties, montee])
  useEffect(
    () => brancherTours({ rectDeLaTour: (id) => sceneRef.current?.rectDeLaTour(id) ?? null }),
    []
  )
  useEffect(() => sceneRef.current?.demandes(enScene, montree), [enScene, montree, montee])

  /* ---- Revoir le jour, une demande après l'autre ---- */
  useEffect(() => {
    if (!joue || !actif) return
    const minuterie = setTimeout(() => {
      const suivante = duJour[duJour.findIndex((x) => x.cle === choisieLue) + 1]
      setChoisie(suivante?.cle ?? null)
      if (!suivante) setJoue(false)
    }, PAS_DE_LECTURE_MS)
    return () => clearTimeout(minuterie)
  }, [joue, actif, duJour, choisieLue])
  const jouer = (): void => {
    if (!joue && !choisieLue) setChoisie(duJour[0]?.cle ?? null)
    setJoue(!joue)
  }

  const changerDeProjet = (cle: string): void => {
    setChoixProjet(cle)
    setChoisie(null)
    setJoue(false)
    setSurvol(null)
    setAvis(null)
    try {
      window.localStorage.setItem(CLE_PROJET, cle)
    } catch {
      // Pas d'écriture possible : le choix vaut pour la session.
    }
  }
  const changerDeJour = (cle: string): void => {
    setJourChoisi(cle === aujourdhui ? null : cle)
    setChoisie(null)
    setJoue(false)
    setAvis(null)
  }
  const choisir = (cle: string): void => {
    setAvis(null)
    setJoue(false)
    sceneRef.current?.approcher(null)
    setChoisie((avant) => (avant === cle ? null : cle))
  }

  const ouvrirLeFil = useCallback(
    async (d: DemandeDeVille): Promise<void> => {
      if (!d.collegue) return ouvrirConversation(d.conversationId)
      const donnees = lireCollegueChoisi().donnees ?? (await lireLesFilsDesCollegues())
      const compte = compteQuiPartageLeFil(donnees, d.collegue, d.conversationId)
      if (!compte) return setAvis(t('ville.filNonPartage', { nom: d.personne.nom }))
      ouvrirChezLeCollegue({ compte, conversationId: d.conversationId, nouveau: false })
      onNavigate?.('chat')
    },
    [onNavigate, ouvrirConversation, t]
  )

  /* ---- Le pointeur : un clic n'est pas la fin d'un tour de caméra ---- */
  const appui = useRef<{ x: number; y: number } | null>(null)
  const bulleRef = useRef<HTMLDivElement | null>(null)
  const auSurvol = (e: PointerEvent<HTMLDivElement>): void => {
    if (e.buttons) return
    const cible = sceneRef.current?.cibleSous(e.clientX, e.clientY) ?? null
    const bulle = bulleRef.current
    if (bulle) {
      const r = e.currentTarget.getBoundingClientRect()
      const x = Math.min(e.clientX - r.left + 14, r.width - 270)
      bulle.style.transform = `translate(${x}px, ${e.clientY - r.top + 16}px)`
    }
    setSurvol((avant) => (JSON.stringify(avant) === JSON.stringify(cible) ? avant : cible))
  }
  const auRelache = (e: PointerEvent<HTMLDivElement>): void => {
    const debut = appui.current
    appui.current = null
    if (!debut || Math.hypot(e.clientX - debut.x, e.clientY - debut.y) > 5) return
    const cible = sceneRef.current?.cibleSous(e.clientX, e.clientY)
    if (!cible) {
      setJoue(false)
      sceneRef.current?.approcher(null)
      return setChoisie(null)
    }
    if ('lieu' in cible) {
      setJoue(false)
      setChoisie(null)
      return sceneRef.current?.approcher(cible)
    }
    if ('widget' in cible) return basculerTuile(cible.widget)
    if ('projet' in cible) return changerDeProjet(cible.projet)
    if ('demande' in cible) return choisir(cible.demande)
    const [auteur] = auteursDe(cible.fichier)
    if (auteur) choisir(auteur.cle)
  }
  /** Les demandes du jour qui ont touché ce fichier, celle qui y a mis le plus de lignes d'abord. */
  const auteursDe = (
    fichier: string
  ): { cle: string; titre: string; couleur: string; part: number | null }[] => {
    const total = projet.batiments?.[fichier]?.lignes
    const touche = ({ d }: { d: DemandeDeVille }): boolean =>
      d.fichiers.some((f) => f.toLowerCase() === fichier)
    const lesSiennes = duJour.filter(touche)
    // Écrit un autre jour par un lot du plan : seul le gros panda peut en répondre.
    return (lesSiennes.length ? lesSiennes : plans.filter(touche))
      .map(({ d, cle, couleur }) => {
        const lignes = d.ecrites?.[fichier]?.reduce((s, n) => s + n, 0)
        const part = total && lignes !== undefined ? lignes / total : null
        return { cle, titre: d.titre, couleur, part }
      })
      .sort((a, b) => (b.part ?? -1) - (a.part ?? -1))
  }

  const choisieRef = useRef<HTMLLIElement | null>(null)
  useEffect(() => {
    choisieRef.current?.scrollIntoView({ block: 'nearest' })
  }, [choisie])
  const jourRef = useRef<HTMLButtonElement | null>(null)
  const nombreDeJours = jours.length
  useEffect(() => {
    jourRef.current?.scrollIntoView({ block: 'nearest', inline: 'center' })
  }, [jour, nombreDeJours])

  const nomDe = (d: DemandeDeVille): string => d.personne.nom || t('ville.moi')
  /** « 26 % du code touché · 765 lignes sur 2 997 », ou pourquoi on ne peut pas le dire. */
  const bilanDe = (d: DemandeDeVille): string => {
    if (!d.fichiers.length) return t('ville.sansFichier')
    const part = partEcrite(d, projet.batiments)
    if (!part) return t('ville.partInconnue')
    const { lignes, total } = part
    return t('ville.part', { part: pourcent(lignes / total), lignes, total })
  }
  /** « 01:12 », et le jour avec quand ce n'est plus celui qu'on regarde. */
  const heureDe = (moment: number): string =>
    formaterDate(
      moment,
      cleDuJour(moment) === jour
        ? { timeStyle: 'short' }
        : { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }
    )
  /** Un repère de la frise montre son tanuki, et sa bulle se pose au-dessus de lui. */
  const montrerLeRepere = (cle: string, repere: HTMLElement): void => {
    const bulle = bulleRef.current
    const ville = bulle?.offsetParent?.getBoundingClientRect()
    if (bulle && ville) {
      const r = repere.getBoundingClientRect()
      const x = Math.max(8, Math.min(r.left - ville.left - 20, ville.width - 270))
      bulle.style.transform = `translate(${x}px, ${r.top - ville.top - 8}px) translateY(-100%)`
    }
    setSurvol({ demande: cle })
  }
  /** Ce que la souris montre, en mots. */
  const bulle = ((): {
    titre: string
    note?: string
    auteurs: ReturnType<typeof auteursDe>
  } | null => {
    if (!survol || 'projet' in survol || 'lieu' in survol) return null
    if ('widget' in survol) {
      const dehors = sorties.has(survol.widget)
      return {
        titre: titreWidget(survol.widget),
        note: tAccueil(dehors ? 'quartier.rentrer' : 'quartier.sortir'),
        auteurs: []
      }
    }
    if ('fichier' in survol) {
      const batiment = projet.batiments?.[survol.fichier]
      const auteurs = auteursDe(survol.fichier)
      const chemin = quartiers
        .flatMap((q) => q.fichiers)
        .find((f) => f.cle === survol.fichier)?.chemin
      return {
        titre: chemin ?? survol.fichier,
        note: batiment ? t('ville.lignes', { n: batiment.lignes }) : t('ville.tailleInconnue'),
        auteurs: auteurs.slice(0, 3)
      }
    }
    const x = montrables.find((y) => y.cle === survol.demande)
    if (!x) return null
    const signe = dernierSigneDe(x.d, lueLe)
    const vu = signe === undefined ? '' : t('ville.dernierSigne', { heure: heureDe(signe) })
    return { titre: x.d.titre, note: [vu, bilanDe(x.d)].filter(Boolean).join(' · '), auteurs: [] }
  })()
  /** La plus récente d'abord ; les lots d'un plan se suivent sous lui, à la place du dernier d'entre eux. */
  const enListe = ((): LigneDeListe[] => {
    const recentes = [...duJour].reverse()
    const places = new Set<string>()
    return recentes.flatMap((x): LigneDeListe[] => {
      const groupe = plans.find((p) => p.plan.membres.has(x.cle))
      if (!groupe) return [x]
      if (places.has(groupe.cle)) return []
      places.add(groupe.cle)
      const siens = recentes.filter((y) => groupe.plan.membres.has(y.cle))
      return [
        { ...groupe, genre: 'plan' },
        ...siens.map((y): LigneDeListe => ({ ...y, genre: 'lot' }))
      ]
    })
  })()
  const auTravail = duJour.filter(({ d }) => d.statut === 'en-cours').length
  const ecrits = new Set(duJour.flatMap(({ d }) => d.fichiers.map((f) => f.toLowerCase()))).size
  const dernierJour = jours.findLast((j) => j.demandes > 0)
  const dire = (moment: number, options: Intl.DateTimeFormatOptions): string =>
    formaterDate(moment, options)

  /** Une demande de la liste, un plan de lots, ou l'un de ses lots, rangé sous lui. */
  const ligne = ({ d, cle, couleur, genre, plan }: LigneDeListe): React.JSX.Element => {
    // Un plan se regarde pour tout ce qu'il a touché : sa liste n'est pas coupée.
    const montres = plan ? Infinity : FICHIERS_MONTRES
    const ouverte = cle === choisieLue
    return (
      <li
        key={cle}
        ref={ouverte ? choisieRef : undefined}
        data-ouverte={ouverte || undefined}
        data-genre={genre}
        onPointerEnter={() => setDesignee(cle)}
        onPointerLeave={() => setDesignee(null)}
      >
        <button type="button" aria-expanded={ouverte} onClick={() => choisir(cle)}>
          <i style={{ background: couleur }} data-statut={d.statut} />
          <span className="ville__titre">{genre === 'lot' ? d.titreDuFil : d.titre}</span>
          <span className="ville__detail">
            {personnes.length > 1 ? `${nomDe(d)} · ` : ''}
            {plan ? `${t('ville.lots', { n: plan.lots, total: plan.total })} · ` : ''}
            {d.statut === 'refuse' ? (
              <b>{t('statut.refuse')}</b>
            ) : (
              t(`statut.${d.statut}` as CleVille)
            )}{' '}
            ·{' '}
            {d.fichiers.length > 1
              ? t('ville.fichiers', { n: d.fichiers.length })
              : t(d.fichiers.length ? 'ville.fichier' : 'ville.sansFichier')}
          </span>
        </button>
        {ouverte ? (
          <div className="ville__fiche">
            <p>
              {[
                plan ? '' : d.titreDuFil,
                d.debut ? formaterDate(d.debut, { dateStyle: 'medium', timeStyle: 'short' }) : ''
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
            {d.fichiers.length ? <p>{bilanDe(d)}</p> : null}
            <ul>
              {d.fichiers.slice(0, montres).map((f) => {
                const part = partEcrite(
                  {
                    ...d,
                    ecrites: Object.fromEntries(
                      Object.entries(d.ecrites ?? {}).filter(([c]) => c === f.toLowerCase())
                    )
                  },
                  projet.batiments
                )
                return (
                  <li key={f}>
                    <b>{part ? pourcent(part.lignes / part.total) : '?'}</b> {f}
                  </li>
                )
              })}
              {d.fichiers.length > montres ? (
                <li>{t('ville.reste', { n: d.fichiers.length - montres })}</li>
              ) : null}
            </ul>
            <button
              type="button"
              data-testid="ville-ouvrir-fil"
              onClick={() => void ouvrirLeFil(d)}
            >
              {t('ville.ouvrirFil')}
            </button>
            <button type="button" onClick={() => setChoisie(null)}>
              {t('ville.toutMontrer')}
            </button>
          </div>
        ) : null}
      </li>
    )
  }

  return (
    <div
      className="ville"
      data-testid="ville"
      role="region"
      aria-label={t('ville.aria', { projet: projet.nom })}
    >
      <div
        ref={toileRef}
        className="ville__toile"
        data-testid="ville-toile"
        data-cible={survol ? 'true' : undefined}
        hidden={sans3d}
        onPointerDown={(e) => {
          appui.current = { x: e.clientX, y: e.clientY }
        }}
        onPointerMove={auSurvol}
        onPointerUp={auRelache}
        onPointerLeave={() => setSurvol(null)}
      />
      <div className="ville__reperes" ref={reperesRef} aria-hidden="true" />
      <div
        className="ville__bulle"
        ref={bulleRef}
        data-visible={bulle ? 'true' : undefined}
        aria-hidden="true"
      >
        {bulle ? (
          <>
            <b>{bulle.titre}</b>
            {bulle.note ? <small>{bulle.note}</small> : null}
            {bulle.auteurs.map((a) => (
              <span key={a.cle}>
                <i style={{ background: a.couleur }} />
                {a.part === null ? '?' : pourcent(a.part)} · {a.titre}
              </span>
            ))}
          </>
        ) : null}
      </div>

      <aside className="ville__volet" ref={voletRef}>
        <div className="ville__choix">
          <select
            value={projet.cle}
            aria-label={t('ville.projet')}
            title={t('ville.projet')}
            data-testid="ville-projet"
            disabled={!ville?.projets.length}
            onChange={(e) => changerDeProjet(e.target.value)}
          >
            {ville?.projets.map((p) => (
              <option key={p.cle} value={p.cle}>
                {p.nom}
              </option>
            ))}
          </select>
          <select
            value={personneLue}
            aria-label={t('ville.personne')}
            title={t('ville.personne')}
            data-testid="ville-personne"
            onChange={(e) => {
              setPersonne(e.target.value)
              setChoisie(null)
            }}
          >
            <option value="">{t('ville.tous')}</option>
            {personnes.map((p) => (
              <option key={p.cle} value={p.cle}>
                {p.nom || t('ville.moi')}
              </option>
            ))}
          </select>
        </div>
        {erreur !== null ? (
          <p className="ville__note" role="status">
            {erreur ? t('ville.erreur', { raison: erreur }) : t('ville.redemarrer')}
          </p>
        ) : null}
        {sans3d ? (
          <p className="ville__note" role="status">
            {t('ville.sans3d')}
          </p>
        ) : null}
        {!ville ? (
          erreur === null ? (
            <p className="ville__note">{t('ville.lecture')}</p>
          ) : null
        ) : !demandes.length ? (
          <p className="ville__note">{t('ville.vide')}</p>
        ) : (
          <>
            <p className="ville__bilan">
              {duJour.length
                ? t('ville.bilan', { demandes: duJour.length, fichiers: ecrits })
                : t(jour === aujourdhui ? 'ville.rienAujourdhui' : 'ville.rienCeJour')}
              {auTravail ? <b>{t('ville.auTravail', { n: auTravail })}</b> : null}
            </p>
            {!duJour.length && dernierJour ? (
              <button
                type="button"
                className="ville__dernier"
                onClick={() => changerDeJour(dernierJour.cle)}
              >
                {t('ville.dernierJour', {
                  jour: dire(dernierJour.moment, { weekday: 'long', day: 'numeric', month: 'long' })
                })}
              </button>
            ) : null}
            {avis ? (
              <p className="ville__note" role="status">
                {avis}
              </p>
            ) : null}
            <ul className="ville__demandes" data-testid="ville-demandes">
              {enListe.map(ligne)}
            </ul>
          </>
        )}
      </aside>

      {demandes.length ? (
        <div className="ville__temps" ref={tempsRef}>
          <button type="button" onClick={jouer} disabled={!duJour.length} data-testid="ville-lire">
            {t(joue ? 'ville.pause' : 'ville.lire')}
          </button>
          <div className="ville__frises">
            <span aria-hidden="true">{t('ville.jour')}</span>
            <div className="ville__jours" role="group" aria-label={t('ville.jours')}>
              {jours.map((j) => (
                <button
                  key={j.cle}
                  ref={j.cle === jour ? jourRef : undefined}
                  type="button"
                  aria-pressed={j.cle === jour}
                  data-jour={j.cle}
                  title={dire(j.moment, { dateStyle: 'full' })}
                  onClick={() => changerDeJour(j.cle)}
                >
                  {j.cle === aujourdhui
                    ? t('ville.aujourdhui')
                    : dire(j.moment, { weekday: 'short', day: 'numeric', month: 'short' })}
                  <small>{j.demandes}</small>
                </button>
              ))}
            </div>
            <span aria-hidden="true">{t('ville.heure')}</span>
            <div className="ville__heures" role="group" aria-label={t('ville.heures')}>
              <div ref={heuresRef} data-testid="ville-heures">
                {frise.graduations.map((g) => (
                  <time key={g.moment} style={{ left: pourCent(g.part) }}>
                    {dire(g.moment, { timeStyle: 'short' })}
                  </time>
                ))}
                {frise.reperes.map((r) => {
                  const x = duJour.find((y) => y.cle === r.cle)
                  if (!x) return null
                  // La liste des demandes est le chemin au clavier : ici, un arrêt par repère serait sans fin.
                  return (
                    <button
                      key={r.cle}
                      type="button"
                      tabIndex={-1}
                      aria-pressed={r.cle === choisieLue}
                      aria-label={`${heureDe(r.moment)} · ${x.d.titre}`}
                      data-statut={x.d.statut}
                      data-montree={r.cle === montree || undefined}
                      style={
                        {
                          left: pourCent(r.part),
                          '--etage': r.etage,
                          '--teinte': x.couleur
                        } as CSSProperties
                      }
                      onPointerEnter={(e) => montrerLeRepere(r.cle, e.currentTarget)}
                      onPointerLeave={() => setSurvol(null)}
                      onClick={() => choisir(r.cle)}
                    />
                  )
                })}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => sceneRef.current?.recadrer()}
            title={t('ville.recadrer')}
            aria-label={t('ville.recadrer')}
          >
            <IconeGeste nom="agrandir" taille={15}>
              <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                <path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4" />
              </svg>
            </IconeGeste>
          </button>
        </div>
      ) : null}
    </div>
  )
}
