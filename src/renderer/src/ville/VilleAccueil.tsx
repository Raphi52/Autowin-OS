/**
 * LE MODE VILLE DE L'ACCUEIL — un projet est une ville que les demandes bâtissent.
 *
 * La scène (`ville-scene.ts`) dessine ; ce composant choisit le projet, la personne, le moment et la
 * demande regardés. La liste des demandes dit la même chose que la 3D : elle sert de légende, et de
 * chemin au clavier.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent
} from 'react'
import type { DemandeDeVille, ProjetDeVille, VilleDuPoste } from '../../../shared/ville'
import { cheminDuGeste } from '../../../shared/ville'
import {
  compteQuiPartageLeFil,
  lireCollegueChoisi,
  lireLesFilsDesCollegues,
  ouvrirChezLeCollegue
} from '../components/chat-collegue-choisi'
import { formaterDate } from '../langue'
import {
  abonnerAgentsCollegues,
  lireAgentsCollegues,
  suivreAgentsCollegues
} from '../quartier/agents-collegues'
import { abonnerAgentsQuartier, lireAgentsQuartier } from '../quartier/agents-quartier'
import { useMaTenue, useMonAnimal } from '../quartier/mon-animal'
import { autowinStorageKey } from '../storage-keys'
import { useTextesVille, type CleVille } from '../textes-ecrans/ville'
import { signalerSceneSousLaBarre } from '../theme-mode'
import { nomsDesQuartiers, planDeVille, teinteDeLaDemande } from './plan-de-ville'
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
  type AgentEnVille,
  type CibleDeVille,
  type SceneDeVille
} from './ville-scene'
import './VilleAccueil.css'

const CLE_PROJET = autowinStorageKey('home.ville.projet.v1')
/** Le journal des écritures s'écrit juste après la fin du tour ; les collègues publient à leur rythme. */
const APRES_UN_TOUR_MS = 2_500
const RELECTURE_MS = 60_000
/** Revoir toute la construction tient dans ce temps, quel que soit l'âge du projet. */
const FILM_MS = 26_000
const LIGNES_MAX = 120
const FICHIERS_MONTRES = 12
const VIDE: ProjetDeVille = { cle: '', nom: '', demandes: [] }

const couleurDe = (rang: number): string =>
  `hsl(${Math.round(teinteDeLaDemande(rang) * 360)} 62% 62%)`

function projetRetenu(): string | null {
  try {
    return window.localStorage.getItem(CLE_PROJET)
  } catch {
    return null
  }
}

/** Lit la ville, puis la relit après chaque tour et à intervalle, tant qu'elle est à l'écran. */
function useVille(actif: boolean): { ville: VilleDuPoste | null; erreur: string | null } {
  const [ville, setVille] = useState<VilleDuPoste | null>(null)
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
      const auTravail = new Set(
        lireAgentsQuartier().flatMap((a) =>
          a.phase === 'travail' || a.phase === 'reflexion' ? [a.id] : []
        )
      )
      try {
        const lue = await lire()
        if (!vivant) return
        setVille(lue)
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
    const finir = auxFinsDeTour(() => {
      clearTimeout(attente)
      attente = setTimeout(() => void relire(), APRES_UN_TOUR_MS)
    })
    const minuterie = setInterval(() => void relire(), RELECTURE_MS)
    return () => {
      vivant = false
      finir()
      clearTimeout(attente)
      clearInterval(minuterie)
    }
  }, [actif])
  return { ville, erreur }
}

export default function VilleAccueil({
  actif,
  ouvrirConversation,
  onNavigate
}: {
  actif: boolean
  ouvrirConversation: (id: string) => void
  onNavigate?: (vue: string) => void
}): React.JSX.Element {
  const { t } = useTextesVille()
  const { ville, erreur } = useVille(actif)
  const direct = useSyncExternalStore(abonnerAuDirect, lireLeDirect, lireLeDirect)
  const miens = useSyncExternalStore(abonnerAgentsQuartier, lireAgentsQuartier, lireAgentsQuartier)
  const collegues = useSyncExternalStore(
    abonnerAgentsCollegues,
    lireAgentsCollegues,
    lireAgentsCollegues
  )
  const animal = useMonAnimal()
  const tenue = useMaTenue()

  const [choixProjet, setChoixProjet] = useState<string | null>(projetRetenu)
  const [personne, setPersonne] = useState('')
  const [choisie, setChoisie] = useState<string | null>(null)
  /** Combien de demandes sont bâties ; `null` = toutes, et la ville suit le direct. */
  const [moment, setMoment] = useState<number | null>(null)
  const [joue, setJoue] = useState(false)
  const [avis, setAvis] = useState<string | null>(null)
  const [sans3d, setSans3d] = useState(false)
  const [survol, setSurvol] = useState<CibleDeVille | null>(null)

  const projet = ville?.projets.find((p) => p.cle === choixProjet) ?? ville?.projets[0] ?? VIDE
  const demandes = useMemo(
    () => (ville ? demandesAvecLeDirect(projet, ville, direct) : []),
    [projet, ville, direct]
  )
  const plan = useMemo(() => planDeVille(demandes), [demandes])
  const cles = useMemo(() => clesDEtage(demandes), [demandes])
  const noms = useMemo(
    () =>
      nomsDesQuartiers(plan.quartiers, { racine: t('ville.racine'), autres: t('ville.autres') }),
    [plan, t]
  )
  const personnes = useMemo(
    () => [...new Map(demandes.map((d) => [d.personne.cle, d.personne])).values()],
    [demandes]
  )
  // Une personne choisie dans un autre projet n'est pas forcément dans celui-ci.
  const personneLue = personnes.some((p) => p.cle === personne) ? personne : ''
  const bati = Math.min(moment ?? demandes.length, demandes.length)
  const rangChoisi = choisie === null ? -1 : cles.indexOf(choisie)

  const isoles = useMemo(() => {
    if (rangChoisi >= 0) return new Set([rangChoisi])
    if (!personneLue) return null
    return new Set(demandes.flatMap((d, i) => (d.personne.cle === personneLue ? [i] : [])))
  }, [rangChoisi, personneLue, demandes])

  const agents = useMemo((): (AgentEnVille & { titre: string })[] => {
    if (!ville) return []
    const dernierFichier = (id: string, poste?: string): string | null =>
      demandes
        .findLast((d) => d.conversationId === id && d.collegue?.toLowerCase() === poste)
        ?.fichiers.at(-1) ?? null
    const presents = miens.flatMap((a) => {
      const fil = ville.fils[a.id]
      if (fil?.projet !== projet.cle || a.phase === 'fini' || a.phase === 'plante') return []
      const geste = direct.get(a.id)?.dernier
      const ici = geste ? cheminDuGeste(geste.chemin, fil.dossier) : null
      return [
        {
          id: a.id,
          titre: a.titre,
          chemin: ici ?? dernierFichier(a.id),
          geste:
            ici && geste?.ecrit && a.phase !== 'attente' ? ('ecrit' as const) : ('lit' as const),
          animal,
          tenue
        }
      ]
    })
    // L'agent d'un collègue ne dit pas son projet : son fil, déjà dans cette ville, le dit pour lui.
    const autres = collegues.flatMap((a) => {
      const chemin = dernierFichier(a.collegue.idFil, a.collegue.poste.toLowerCase())
      if (!chemin || a.phase === 'fini' || a.phase === 'plante') return []
      return [
        {
          id: a.id,
          titre: `${a.collegue.prenom} · ${a.titre}`,
          chemin,
          geste: a.phase === 'travail' ? ('ecrit' as const) : ('lit' as const),
          animal: a.collegue.animal,
          tenue: a.collegue.tenue
        }
      ]
    })
    return [...presents, ...autres]
  }, [ville, demandes, miens, collegues, direct, projet, animal, tenue])

  /* ---- La scène : montée une fois, puis tenue à jour ---- */
  const toileRef = useRef<HTMLDivElement | null>(null)
  const quartiersRef = useRef<HTMLDivElement | null>(null)
  const agentsRef = useRef<HTMLDivElement | null>(null)
  const sceneRef = useRef<SceneDeVille | null>(null)
  /** Le projet déjà montré : le premier dessin d'une ville la pose entière, sans pluie d'étages. */
  const dejaMontre = useRef<string | null>(null)

  useEffect(() => {
    const cadre = toileRef.current
    if (!cadre || !quartiersRef.current || !agentsRef.current) return
    // Une toile neuve à chaque montage : libérer la scène détruit pour de bon le contexte WebGL de la
    // sienne, et `<StrictMode>` (main.tsx) remonte aussitôt cet effet.
    const toile = document.createElement('canvas')
    toile.style.cssText = 'display: block; width: 100%; height: 100%'
    cadre.replaceChildren(toile)
    try {
      sceneRef.current = creerSceneDeVille(toile, {
        quartiers: quartiersRef.current,
        agents: agentsRef.current
      })
    } catch (e) {
      console.warn('[ville] vue 3D indisponible :', e)
      queueMicrotask(() => setSans3d(true))
    }
    return () => {
      sceneRef.current?.liberer()
      sceneRef.current = null
      dejaMontre.current = null
      toile.remove()
    }
  }, [])

  // La place du volet et de la barre du temps, mesurée : la ville se centre dans ce qu'ils laissent.
  const voletRef = useRef<HTMLElement | null>(null)
  const aDesDemandes = demandes.length > 0
  useEffect(() => {
    const toile = toileRef.current
    const volet = voletRef.current
    if (!toile || !volet || typeof ResizeObserver !== 'function') return
    const observateur = new ResizeObserver(() => {
      if (!toile.clientWidth) return
      sceneRef.current?.marges({
        haut: 70,
        droite: volet.offsetWidth + 18,
        bas: aDesDemandes ? 70 : 0
      })
    })
    observateur.observe(volet)
    return () => observateur.disconnect()
  }, [aDesDemandes])
  useEffect(() => sceneRef.current?.activer(actif), [actif])
  useEffect(() => {
    if (!actif) return
    signalerSceneSousLaBarre(true)
    return () => signalerSceneSousLaBarre(false)
  }, [actif])
  useEffect(() => (actif ? suivreAgentsCollegues() : undefined), [actif])

  useEffect(() => {
    sceneRef.current?.poser(
      plan,
      demandes.map((d, i) => ({ cle: cles[i], statut: d.statut }))
    )
  }, [plan, demandes, cles])
  useEffect(() => {
    sceneRef.current?.montrer(bati, dejaMontre.current === projet.cle)
    if (ville) dejaMontre.current = projet.cle
  }, [bati, plan, demandes, projet.cle, ville])
  useEffect(() => sceneRef.current?.isoler(isoles), [isoles, plan])
  useEffect(() => sceneRef.current?.agents(agents), [agents, plan])
  useEffect(() => sceneRef.current?.survoler(survol), [survol, plan])

  /* ---- Revoir la construction ---- */
  const total = demandes.length
  useEffect(() => {
    if (!joue || !actif) return
    const pas = Math.min(900, Math.max(90, FILM_MS / Math.max(1, total)))
    const minuterie = setInterval(() => setMoment((m) => (m ?? 0) + 1), pas)
    return () => clearInterval(minuterie)
  }, [joue, actif, total])
  // Arrivé au bout, le film s'arrête et la ville reprend le direct.
  if (joue && moment !== null && moment >= total) {
    setJoue(false)
    setMoment(null)
  }

  const jouer = (): void => {
    setChoisie(null)
    if (!joue && moment === null) {
      dejaMontre.current = projet.cle
      setMoment(0)
    }
    setJoue(!joue)
  }
  const changerDeProjet = (cle: string): void => {
    setChoixProjet(cle)
    setChoisie(null)
    setMoment(null)
    setJoue(false)
    setSurvol(null)
    setAvis(null)
    try {
      window.localStorage.setItem(CLE_PROJET, cle)
    } catch {
      // Pas d'écriture possible : le choix vaut pour la session.
    }
  }
  const choisir = (rang: number): void => {
    setAvis(null)
    setChoisie((avant) => (avant === cles[rang] ? null : cles[rang]))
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
    if (!cible) return setChoisie(null)
    if ('rang' in cible) return choisir(cible.rang)
    if (!collegues.some((a) => a.id === cible.agent)) ouvrirConversation(cible.agent)
  }

  const visibles = useMemo(
    () =>
      demandes
        .map((d, rang) => ({ d, rang }))
        .slice(0, bati)
        .filter(
          ({ d, rang }) => !personneLue || d.personne.cle === personneLue || rang === rangChoisi
        )
        .reverse(),
    [demandes, bati, personneLue, rangChoisi]
  )
  const choisieRef = useRef<HTMLLIElement | null>(null)
  useEffect(() => {
    choisieRef.current?.scrollIntoView({ block: 'nearest' })
  }, [choisie])

  const nomDe = (d: DemandeDeVille): string => d.personne.nom || t('ville.moi')
  const enTete = moment === null ? null : demandes[bati - 1]
  const fichiersBatis = useMemo(
    () => plan.immeubles.filter((i) => i.etages.some((rang) => rang < bati)).length,
    [plan, bati]
  )
  const survolee = survol && 'rang' in survol ? demandes[survol.rang] : null
  const lignes = visibles.slice(0, LIGNES_MAX)
  if (rangChoisi >= 0 && !lignes.some((l) => l.rang === rangChoisi) && rangChoisi < bati)
    lignes.push({ d: demandes[rangChoisi], rang: rangChoisi })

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
      <div className="ville__reperes" ref={quartiersRef} aria-hidden="true">
        {plan.quartiers.map((q, i) => (
          <span key={q.dossier ?? '\0'} className="ville__quartier">
            {noms[i]}
          </span>
        ))}
      </div>
      <div className="ville__reperes" ref={agentsRef} aria-hidden="true">
        {agents.map((a) => (
          <span key={a.id} data-agent={a.id} className="ville__agent">
            {a.titre}
          </span>
        ))}
      </div>
      <div
        className="ville__bulle"
        ref={bulleRef}
        data-visible={survolee ? 'true' : undefined}
        aria-hidden="true"
      >
        {survolee && survol && 'rang' in survol ? (
          <>
            <b>{plan.immeubles[survol.immeuble]?.chemin}</b>
            <span>
              <i style={{ background: couleurDe(survol.rang) }} />
              {survolee.titre}
            </span>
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
        ) : !total ? (
          <p className="ville__note">{t('ville.vide')}</p>
        ) : (
          <>
            <p className="ville__bilan">
              {t('ville.bilan', { demandes: bati, fichiers: fichiersBatis })}
              {agents.length ? <b>{t('ville.auTravail', { n: agents.length })}</b> : null}
            </p>
            {avis ? (
              <p className="ville__note" role="status">
                {avis}
              </p>
            ) : null}
            <ul className="ville__demandes" data-testid="ville-demandes">
              {lignes.map(({ d, rang }) => {
                const ouverte = rang === rangChoisi
                return (
                  <li
                    key={cles[rang]}
                    ref={ouverte ? choisieRef : undefined}
                    data-ouverte={ouverte || undefined}
                  >
                    <button type="button" aria-expanded={ouverte} onClick={() => choisir(rang)}>
                      <i style={{ background: couleurDe(rang) }} data-statut={d.statut} />
                      <span className="ville__titre">{d.titre}</span>
                      <span className="ville__detail">
                        {personnes.length > 1 ? `${nomDe(d)} · ` : ''}
                        {d.statut === 'refuse' ? (
                          <b>{t('statut.refuse')}</b>
                        ) : (
                          t(`statut.${d.statut}` as CleVille)
                        )}{' '}
                        ·{' '}
                        {d.fichiers.length > 1
                          ? t('ville.fichiers', { n: d.fichiers.length })
                          : t('ville.fichier')}
                      </span>
                    </button>
                    {ouverte ? (
                      <div className="ville__fiche">
                        <p>
                          {d.titreDuFil}
                          {d.debut
                            ? ` · ${formaterDate(d.debut, { dateStyle: 'medium', timeStyle: 'short' })}`
                            : ''}
                        </p>
                        <ul>
                          {d.fichiers.slice(0, FICHIERS_MONTRES).map((f) => (
                            <li key={f}>{f}</li>
                          ))}
                          {d.fichiers.length > FICHIERS_MONTRES ? (
                            <li>{t('ville.reste', { n: d.fichiers.length - FICHIERS_MONTRES })}</li>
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
              })}
              {visibles.length > LIGNES_MAX ? (
                <li className="ville__note">
                  {t('ville.autresDemandes', { n: visibles.length - LIGNES_MAX })}
                </li>
              ) : null}
            </ul>
          </>
        )}
      </aside>

      {total ? (
        <div className="ville__temps">
          <button type="button" onClick={jouer} data-testid="ville-lire">
            {t(joue ? 'ville.pause' : 'ville.lire')}
          </button>
          <input
            type="range"
            min={0}
            max={total}
            value={bati}
            aria-label={t('ville.temps')}
            data-testid="ville-temps"
            onChange={(e) => {
              const n = Number(e.target.value)
              setJoue(false)
              setMoment(n >= total ? null : n)
            }}
          />
          <span className="ville__moment">
            {enTete ? enTete.titre : t(moment === null ? 'ville.maintenant' : 'ville.debut')}
            {enTete?.debut ? (
              <small>{formaterDate(enTete.debut, { dateStyle: 'medium' })}</small>
            ) : null}
          </span>
          <button
            type="button"
            onClick={() => sceneRef.current?.recadrer()}
            title={t('ville.recadrer')}
            aria-label={t('ville.recadrer')}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
              <path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4" />
            </svg>
          </button>
        </div>
      ) : null}
    </div>
  )
}
