import { createHash } from 'node:crypto'
import type { FSWatcher } from 'node:fs'
import { mkdtemp, readdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { execFileHorsFil, type ErreurHorsFil } from '../gel/execution-hors-fil'
import { surveillerDossier } from '../fichiers/surveiller-dossier'

/**
 * RELANCE AUTOMATIQUE DU MOTEUR EN DÉVELOPPEMENT — compiler en coulisse, relancer au repos.
 *
 * L'interface se recharge à chaud (serveur Vite). Le MOTEUR (processus principal + preload), lui,
 * n'est compilé qu'au démarrage : `--watch` a été retiré du script `dev` au commit 447b85d4 parce
 * qu'il relançait Electron à chaque modification, en pleine orchestration (deux runs de
 * l'utilisateur perdus). Depuis, chaque modification du moteur attendait un
 * redémarrage à la main — et l'agent finissait ses tours par « redémarre l'app ».
 *
 * Ce module garde ce qui était bon dans `--watch` et retire ce qui tuait :
 * 1. il SURVEILLE `src/main`, `src/preload` et `src/shared` (les fichiers de test sont ignorés) ;
 * 2. il RECOMPILE le moteur seul dans un dossier à part (~3 s, `electron.vite.config.moteur.ts`)
 *    — `out/` n'est jamais touché, le processus en service le lit encore ;
 * 3. il compare l'EMPREINTE du résultat à celle du moteur chargé : une retouche de commentaire ou
 *    un retour arrière ne change pas le code compilé, donc ne relance rien ;
 * 4. un code qui NE COMPILE PAS ne relance jamais : la relance reconstruirait ce code cassé et
 *    l'app ne reviendrait pas. Le motif est affiché ;
 * 5. il ne relance que quand AUCUN agent ne tourne (aucun tour de chat, aucune orchestration),
 *    après un repos continu, et PRÉVIENT d'abord : un agent qui démarre pendant le préavis annule
 *    la relance, qui attend le repos suivant ;
 * 6. avant le préavis, il fait construire l'interface compilée si elle n'est plus à jour : sans elle,
 *    l'app relancée s'ouvre par Vite, 25 s plus lentement. L'attente est bornée, la fenêtre reste
 *    utilisable, et une interface qui ne se construit pas n'empêche pas la relance.
 * 7. des agents qui se relaient sans pause ne repoussent pas la relance sans fin : passé
 *    `attenteMaximaleMs`, les nouveaux départs sont retenus, ceux en cours finissent, et l'app
 *    redémarre sans couper personne.
 *
 * Toutes les dépendances sont injectées : la machine à états se teste sans Electron, sans
 * compilation réelle et sans fichier.
 */

export type ResultatCompilation = { ok: true; empreinte: string } | { ok: false; erreur: string }

/**
 * La relance automatique ne vaut que pour l'instance de DÉVELOPPEMENT principale :
 * - jamais en version installée (pas de sources à surveiller) ;
 * - jamais dans une instance de test isolée ou une exécution de tâche programmée : leur relance
 *   passerait par le lanceur du dépôt et ouvrirait une seconde app complète ;
 * - seulement sous le serveur de développement (`ELECTRON_RENDERER_URL`, posé par `electron-vite
 *   dev`) : c'est lui que le lanceur recrée, et lui qui recompile le moteur au démarrage ;
 * - désactivable par `AUTOWIN_RELANCE_AUTO_MOTEUR=0`.
 */
export function relanceAutoMoteurPermise(contexte: {
  isPackaged: boolean
  instanceIsolee: boolean
  executionDeTache: boolean
  env: Readonly<Record<string, string | undefined>>
}): boolean {
  return (
    !contexte.isPackaged &&
    !contexte.instanceIsolee &&
    !contexte.executionDeTache &&
    Boolean(contexte.env['ELECTRON_RENDERER_URL']) &&
    contexte.env['AUTOWIN_RELANCE_AUTO_MOTEUR'] !== '0'
  )
}

export interface DependancesRelanceMoteur {
  /** Arme la surveillance des sources ; rend la fonction qui la coupe. */
  surveiller(surChangement: (chemin: string) => void): () => void
  /** Compile le moteur à part et rend l'empreinte de son code, ou l'erreur de compilation. */
  compiler(): Promise<ResultatCompilation>
  /** Vrai quand aucun agent ne tourne : ni tour de chat, ni orchestration. */
  auRepos(): boolean
  /** La suite finale d'un plan tourne (jusqu'à 2 h) : on l'attend sans retenir les messages. */
  controleFinalEnCours?(): boolean
  /** Message visible dans l'app (toast). */
  annoncer(texte: string): void
  /** Relance réelle de l'application. Appelée au plus une fois. */
  relancer(cause: string): void
  /**
   * Retient (`true`) ou relâche (`false`) les nouveaux départs d'agents. Après la relance, rien ne
   * les relâche : les messages retenus repartent dans l'app rouverte (`retenue-des-departs.ts`).
   */
  retenirDeparts?(retenir: boolean): void
  /**
   * Des sources ont-elles été modifiées APRÈS la compilation du moteur en service, mais avant que la
   * surveillance soit armée ? Si oui, l'empreinte de départ ne décrit pas le code chargé.
   */
  sourcesModifieesDepuisLeDemarrage?(): Promise<boolean>
  /** Met à jour l'interface compilée que l'app relancée ouvrira ; rend l'état obtenu, pour le journal. */
  preparerInterface?(): Promise<string>
  journaliser?(ligne: string): void
}

export interface ReglagesRelanceMoteur {
  /** Attente au bout de laquelle les nouveaux départs sont retenus pour laisser venir le repos. */
  attenteMaximaleMs: number
  /** Calme demandé après la dernière modification avant de compiler (rafales d'édition). */
  attenteApresModificationMs: number
  /** Fréquence de la vérification du repos. */
  intervalleVerificationMs: number
  /** Repos continu exigé avant d'annoncer la relance (un tour de reprise peut suivre de près). */
  reposMinimalMs: number
  /** Délai entre l'annonce et la relance : le temps de voir le message. */
  preavisMs: number
  /** Attente maximale de l'interface compilée : passé ce délai, la relance part sans elle. */
  attenteInterfaceMaxMs: number
}

export const REGLAGES_RELANCE_MOTEUR: ReglagesRelanceMoteur = {
  // Mesuré le 2026-12-25 : plus un seul creux de 30 s entre 10 h 25 et 21 h 44.
  attenteMaximaleMs: 60 * 60_000,
  attenteApresModificationMs: 3_000,
  intervalleVerificationMs: 5_000,
  reposMinimalMs: 15_000,
  preavisMs: 30_000,
  // Une construction prend 40 s sur un poste libre, 2 min 30 sur un poste saturé.
  attenteInterfaceMaxMs: 180_000
}

/** Un fichier de test n'entre pas dans le moteur compilé : sa modification ne mérite pas une compilation. */
const FICHIER_SANS_EFFET =
  /(^|[\\/])(__tests__|__snapshots__)([\\/]|$)|\.(test|spec)\.[cm]?[jt]sx?$/

export function changementSansEffetSurLeMoteur(chemin: string): boolean {
  return FICHIER_SANS_EFFET.test(chemin)
}

/**
 * Lignes d'une sortie de compilation qui ne disent PAS ce qui casse. Vite écrit « ✗ Build failed in
 * 72ms » puis « error during build: » AVANT le motif : prises pour le résumé, elles donnaient un
 * bandeau qui annonçait l'échec sans jamais dire lequel. Les cadres de pile non plus.
 */
const LIGNE_SANS_MOTIF = [
  /^✗?\s*build failed (?:in\b|with \d+ errors?:?$)/i,
  /^error during build:?$/i,
  /^\[[\w:-]+\] transform failed with \d+ errors?:?$/i,
  /^at\s/
]

/** Le motif précis d'abord (esbuild, TypeScript, résolution Rollup), le vocabulaire générique ensuite. */
const MOTIF_PRECIS =
  /\bERROR:|\berror TS\d*|SyntaxError|is not exported by|could not resolve|failed to resolve|cannot find module/i
const MOTIF_GENERIQUE = /error|erreur|failed|cannot|could not|expected|unexpected/i

/** Vite 8 met l'emplacement sous le motif : « ╭─[ src/main/index.ts:1:11 ] ». */
const EMPLACEMENT = /^╭─\[ (.+:\d+:\d+) \]$/

/** Ligne qui dit ce qui casse dans une sortie de compilation, pour un bandeau lisible. */
export function resumerErreurDeCompilation(erreur: string): string {
  // Sous Windows, picocolors (Vite) colore même une sortie redirigée : sans ce nettoyage, le
  // bandeau montrait « □[31m□□[39m ». `compilerLeMoteur` pose aussi NO_COLOR à la source.
  const lignes = stripVTControlCharacters(erreur)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !LIGNE_SANS_MOTIF.some((motif) => motif.test(l)))
  const motif =
    lignes.find((l) => MOTIF_PRECIS.test(l)) ??
    lignes.find((l) => MOTIF_GENERIQUE.test(l)) ??
    lignes[0] ??
    ''
  const lieu = EMPLACEMENT.exec(lignes[lignes.indexOf(motif) + 1] ?? '')?.[1]
  const ligne = lieu ? `${motif} (${lieu})` : motif
  return ligne.length > 220 ? `${ligne.slice(0, 220)}…` : ligne || 'motif non rapporté'
}

/**
 * Redémarrage DEMANDÉ (par `restart_app`) alors que d'autres agents tournent : il entre dans la MÊME
 * file que la relance du moteur — même repos exigé, même préavis, même report si un agent démarre.
 * Conv-304 (2026-10-17, tour 48eb0f5b-a0df-4028-876a-557d9c7e88eb) : faute de cette entrée, le seul
 * redémarrage offert à l'agent coupait ; il a renvoyé le choix à l'utilisateur par un `ask`.
 */
export interface DemandeDeRedemarrage {
  /** Écrite dans le journal des arrêts à la relance. */
  cause: string
  /** Appelé juste avant la relance : repose la consigne de reprise avec un horodatage frais. */
  avantRelance?: () => void
}

export interface RelanceMoteurArmee {
  arreter(): void
  /**
   * Met un redémarrage en file : il partira au prochain repos, après le préavis. Rend `false` si la
   * file est déjà arrêtée (relance partie, surveillance coupée) — rien n'est alors promis.
   */
  mettreEnFile(demande: DemandeDeRedemarrage): boolean
  /**
   * Retient les nouveaux départs sans attendre le délai. Rend `false` si aucun redémarrage ne peut
   * suivre : file arrêtée, ou moteur qui ne compile pas.
   */
  presser(cause: string): boolean
  /** Laisse repartir les agents retenus ; le redémarrage reste en file, avec un délai neuf. */
  laisserRepartir(): void
  /** Pour le diagnostic et les tests. */
  etat(): {
    empreinteChargee: string | null | undefined
    relanceEnAttente: boolean
    preavisEnCours: boolean
    demandeEnFile: string | null
    departsRetenus: boolean
  }
}

/**
 * Deux demandes en une : les deux consignes sont reposées, chacune isolément — une pose qui échoue
 * n'empêche pas celle de l'autre fil ; la première erreur remonte ensuite au journal de la relance.
 */
function cumulerDemandes(
  premiere: DemandeDeRedemarrage,
  seconde: DemandeDeRedemarrage
): DemandeDeRedemarrage {
  return {
    cause: `${premiere.cause} · ${seconde.cause}`,
    avantRelance: () => {
      let erreur: unknown = null
      for (const poser of [premiere.avantRelance, seconde.avantRelance]) {
        try {
          poser?.()
        } catch (e) {
          erreur ??= e
        }
      }
      if (erreur !== null) throw erreur
    }
  }
}

export function armerRelanceAutoMoteur(
  deps: DependancesRelanceMoteur,
  reglages: ReglagesRelanceMoteur = REGLAGES_RELANCE_MOTEUR
): RelanceMoteurArmee {
  const journal = (ligne: string): void => deps.journaliser?.(ligne)
  /**
   * Empreinte du moteur EN SERVICE. `undefined` : pas encore mesurée. `null` : inconnue (des
   * sources ont bougé pendant la mesure) — toute compilation réussie vaut alors changement.
   */
  let empreinteChargee: string | null | undefined
  let mesureInitialeEnCours = true
  let modifieePendantMesure = false
  /** Un signal a voulu compiler avant la fin de la mesure : sa décision attend l'empreinte chargée. */
  let deciderApresMesure = false
  let compilationEnCours = false
  let recompilerEnsuite = false
  let relanceEnAttente = false
  let reposDepuis: number | null = null
  let finPreavis: number | null = null
  /** Interface demandée pendant CE repos : un travail repris depuis a pu la changer. */
  let interfaceDemandee: { depuis: number; finie: boolean } | null = null
  let derniereErreurAnnoncee = ''
  let arrete = false
  let relancee = false
  /** Début de l'attente du repos. Une compilation en échec ne le remet pas à zéro. */
  let attenteDepuis: number | null = null
  let departsRetenus = false
  /** Redémarrage demandé explicitement : il survit à une compilation « sans effet ». */
  let demande: DemandeDeRedemarrage | null = null
  let attente: ReturnType<typeof setTimeout> | null = null
  let verification: ReturnType<typeof setInterval> | null = null

  const romprLeRepos = (): void => {
    reposDepuis = null
    interfaceDemandee = null
  }

  /** Vrai quand la relance n'a plus à attendre l'interface : prête, impossible, ou délai écoulé. */
  const interfaceTraitee = (maintenant: number): boolean => {
    if (!deps.preparerInterface) return true
    if (interfaceDemandee) {
      if (interfaceDemandee.finie) return true
      if (maintenant - interfaceDemandee.depuis < reglages.attenteInterfaceMaxMs) return false
      journal('interface compilée toujours pas prête : relance sans elle')
      return true
    }
    const demandee = { depuis: maintenant, finie: false }
    interfaceDemandee = demandee
    deps
      .preparerInterface()
      .then(
        (etat) => journal(`interface compilée : ${etat}`),
        (e) =>
          journal(`interface compilée non préparée : ${e instanceof Error ? e.message : String(e)}`)
      )
      .finally(() => (demandee.finie = true))
    return false
  }

  const couperVerification = (): void => {
    if (verification) clearInterval(verification)
    verification = null
    romprLeRepos()
  }

  const retenirDeparts = (retenir: boolean): void => {
    if (departsRetenus === retenir || !deps.retenirDeparts) return
    departsRetenus = retenir
    deps.retenirDeparts(retenir)
    journal(retenir ? 'nouveaux départs retenus' : 'départs relâchés')
  }

  const annulerRelance = (): void => {
    retenirDeparts(false)
    relanceEnAttente = false
    finPreavis = null
    couperVerification()
  }

  const verifierRepos = (): void => {
    if (arrete || relancee || !relanceEnAttente) return couperVerification()
    // Une modification est en cours de prise en compte : sa compilation décidera.
    if (compilationEnCours || attente) {
      romprLeRepos()
      return
    }
    if (!deps.auRepos()) {
      if (
        deps.retenirDeparts &&
        !departsRetenus &&
        !deps.controleFinalEnCours?.() &&
        attenteDepuis !== null &&
        Date.now() - attenteDepuis >= reglages.attenteMaximaleMs
      ) {
        retenirDeparts(true)
        deps.annoncer(
          'Autowin attend de redémarrer depuis trop longtemps : les agents en cours finissent, les nouveaux messages partiront après le redémarrage.'
        )
      }
      if (finPreavis !== null) {
        finPreavis = null
        deps.annoncer(
          'Redémarrage reporté : un agent vient de démarrer. Autowin redémarrera quand plus rien ne tournera.'
        )
        journal('préavis annulé : un agent a démarré')
      }
      romprLeRepos()
      return
    }
    const maintenant = Date.now()
    reposDepuis ??= maintenant
    if (finPreavis === null) {
      if (maintenant - reposDepuis < reglages.reposMinimalMs) return
      if (!interfaceTraitee(maintenant)) return
      finPreavis = maintenant + reglages.preavisMs
      const secondes = Math.round(reglages.preavisMs / 1000)
      const suite = departsRetenus
        ? 'Un message envoyé d’ici là partira après le redémarrage.'
        : "Un message envoyé d'ici là reporte le redémarrage."
      deps.annoncer(
        demande
          ? `Redémarrage demandé (${demande.cause}) : Autowin redémarre dans ${secondes} s (aucun agent ne tourne). ${suite}`
          : `Moteur modifié : Autowin redémarre dans ${secondes} s pour le charger (aucun agent ne tourne). ${suite}`
      )
      journal(`préavis de ${secondes} s`)
      return
    }
    if (maintenant < finPreavis) return
    relancee = true
    arreterTout()
    if (demande) {
      journal(`relance demandée : ${demande.cause}`)
      try {
        demande.avantRelance?.()
      } catch (e) {
        // La consigne n'a pas pu être reposée : on relance quand même (l'utilisateur a été prévenu
        // par le préavis), mais la perte se lit dans le journal au lieu de disparaître.
        journal(`consigne de reprise non reposée : ${e instanceof Error ? e.message : String(e)}`)
      }
      deps.relancer(`${demande.cause} — redémarrage en file, parti au repos (aucun agent en cours)`)
      return
    }
    journal('relance : moteur modifié, aucun agent en cours')
    deps.relancer('moteur modifie — relance automatique au repos (aucun agent en cours)')
  }

  const attendreLeRepos = (): void => {
    relanceEnAttente = true
    attenteDepuis ??= Date.now()
    if (!verification) {
      reposDepuis = null
      verification = setInterval(verifierRepos, reglages.intervalleVerificationMs)
      verification.unref?.()
    }
  }

  const compilerEtDecider = async (): Promise<void> => {
    if (arrete || relancee) return
    // Sans l'empreinte du moteur chargé, toute compilation passerait pour un changement.
    if (empreinteChargee === undefined) {
      deciderApresMesure = true
      return
    }
    if (compilationEnCours) {
      recompilerEnsuite = true
      return
    }
    compilationEnCours = true
    let resultat: ResultatCompilation
    try {
      resultat = await deps.compiler()
    } catch (e) {
      resultat = { ok: false, erreur: e instanceof Error ? e.message : String(e) }
    } finally {
      compilationEnCours = false
    }
    if (arrete || relancee) return
    // Des sources ont bougé PENDANT la compilation : son résultat est déjà périmé.
    if (recompilerEnsuite) {
      recompilerEnsuite = false
      return compilerEtDecider()
    }
    if (!resultat.ok) {
      // Relancer reconstruirait ce code cassé : l'app ne reviendrait pas. On attend la correction.
      annulerRelance()
      const resume = resumerErreurDeCompilation(resultat.erreur)
      journal(`compilation en échec : ${resume}`)
      if (resume !== derniereErreurAnnoncee) {
        derniereErreurAnnoncee = resume
        deps.annoncer(`Le moteur modifié ne compile pas : Autowin ne redémarre pas. ${resume}`)
      }
      return
    }
    derniereErreurAnnoncee = ''
    if (empreinteChargee && resultat.empreinte === empreinteChargee) {
      // Commentaire, test, retour arrière : le code compilé est celui qui tourne déjà.
      if (demande) {
        // Le moteur n'a pas changé, mais un redémarrage a été DEMANDÉ : il reste en file.
        journal('modification sans effet, redémarrage demandé maintenu')
        return attendreLeRepos()
      }
      annulerRelance()
      attenteDepuis = null
      journal('modification sans effet sur le code compilé : pas de relance')
      return
    }
    journal(`moteur changé (${resultat.empreinte.slice(0, 12)}) : relance au prochain repos`)
    attendreLeRepos()
  }

  const surChangement = (chemin: string): void => {
    if (arrete || relancee || changementSansEffetSurLeMoteur(chemin)) return
    if (mesureInitialeEnCours) modifieePendantMesure = true
    if (attente) clearTimeout(attente)
    attente = setTimeout(() => {
      attente = null
      void compilerEtDecider()
    }, reglages.attenteApresModificationMs)
    attente.unref?.()
  }

  let couperSurveillance: () => void = () => {}
  const arreterTout = (): void => {
    arrete = true
    if (attente) clearTimeout(attente)
    attente = null
    couperVerification()
    couperSurveillance()
  }

  // La surveillance AVANT la mesure : une modification pendant la mesure n'est pas perdue.
  couperSurveillance = deps.surveiller(surChangement)
  void (async () => {
    let initiale: ResultatCompilation
    let modifieesAvant = false
    try {
      ;[initiale, modifieesAvant] = await Promise.all([
        deps.compiler(),
        deps.sourcesModifieesDepuisLeDemarrage?.() ?? Promise.resolve(false)
      ])
    } catch (e) {
      initiale = { ok: false, erreur: e instanceof Error ? e.message : String(e) }
    }
    mesureInitialeEnCours = false
    if (arrete) return
    // Un signal pendant la mesure ne prouve pas une écriture : sous Windows, une simple LECTURE
    // (la compilation de la mesure elle-même, le grep d'un agent) remet à jour la date d'accès, que
    // la surveillance signale aussi. Seule une date de MODIFICATION postérieure au démarrage le
    // prouve : relue APRÈS la mesure, elle couvre aussi une écriture faite pendant la compilation.
    if (modifieePendantMesure && !modifieesAvant) {
      modifieesAvant = deps.sourcesModifieesDepuisLeDemarrage
        ? await deps.sourcesModifieesDepuisLeDemarrage().catch(() => true)
        : true
      if (arrete) return
    }
    // Le moteur en service a compilé au démarrage : une mesure en échec, ou des sources plus
    // récentes que lui, veulent dire que le code chargé n'est plus celui du disque.
    empreinteChargee = initiale.ok && !modifieesAvant ? initiale.empreinte : null
    journal(
      empreinteChargee
        ? `surveillance armée (moteur ${empreinteChargee.slice(0, 12)})`
        : 'surveillance armée (sources modifiées depuis le démarrage : la prochaine compilation réussie relancera)'
    )
    if ((empreinteChargee === null || deciderApresMesure) && !attente && !compilationEnCours) {
      // Rien d'autre ne déclencherait la vérification : le changement a eu lieu avant la surveillance,
      // ou son signal est arrivé pendant la mesure et attendait l'empreinte chargée.
      deciderApresMesure = false
      void compilerEtDecider()
    }
  })()

  const mettreEnFile = (nouvelle: DemandeDeRedemarrage): boolean => {
    if (arrete || relancee) return false
    // Une seconde demande S'AJOUTE à la première : une seule relance, et la consigne de CHAQUE fil
    // reposée avant elle. La remplacer perdait la reprise du premier fil (2026-10-30 :
    // un fil en file à 15:50 effaçait la demande de 15:31).
    demande = demande ? cumulerDemandes(demande, nouvelle) : nouvelle
    journal(`redémarrage mis en file : ${nouvelle.cause}`)
    // Un moteur qui ne compile pas garde la relance bloquée (`annulerRelance`) : la demande reste
    // mémorisée et repart à la prochaine compilation réussie, jamais vers un code cassé.
    if (derniereErreurAnnoncee) return true
    attendreLeRepos()
    return true
  }

  return {
    arreter: arreterTout,
    mettreEnFile,
    presser: (cause) => {
      if (arrete || relancee || !deps.retenirDeparts || derniereErreurAnnoncee) return false
      if (!demande && !mettreEnFile({ cause })) return false
      attendreLeRepos()
      retenirDeparts(true)
      return true
    },
    laisserRepartir: () => {
      if (relancee || !departsRetenus) return
      if (relanceEnAttente) attenteDepuis = Date.now()
      if (finPreavis !== null) {
        finPreavis = null
        deps.annoncer('Redémarrage reporté : les agents retenus repartent.')
      }
      romprLeRepos()
      retenirDeparts(false)
    },
    etat: () => ({
      empreinteChargee,
      relanceEnAttente,
      preavisEnCours: finPreavis !== null,
      demandeEnFile: demande?.cause ?? null,
      departsRetenus
    })
  }
}

// ── Implémentations réelles ──────────────────────────────────────────────────────────────────────

/** Dossiers dont une modification peut changer le moteur. `src/shared` est importé des deux côtés. */
export const DOSSIERS_DU_MOTEUR = ['src/main', 'src/preload', 'src/shared'] as const

export function surveillerSourcesDuMoteur(
  racine: string,
  surChangement: (chemin: string) => void,
  journaliser: (ligne: string) => void = () => {}
): () => void {
  const veilleurs: FSWatcher[] = []
  for (const dossier of DOSSIERS_DU_MOTEUR) {
    try {
      // Nom court 8.3 dans `racine` = abort de libuv (code 127) : on passe par la seule porte qui
      // canonicalise (`surveiller-dossier.ts`).
      const veilleur = surveillerDossier(
        join(racine, dossier),
        { recursive: true },
        (_evenement, fichier) => {
          surChangement(join(dossier, fichier ? fichier.toString() : ''))
        }
      )
      veilleur.on('error', (e) => journaliser(`surveillance ${dossier} : ${e}`))
      veilleurs.push(veilleur)
    } catch (e) {
      journaliser(`surveillance impossible sur ${dossier} : ${e}`)
    }
  }
  return () => {
    for (const veilleur of veilleurs) veilleur.close()
  }
}

/**
 * Demande au serveur de développement de construire l'interface compilée si elle n'est plus à jour, et
 * attend sa réponse. L'adresse est celle du greffon `scripts/interface-compilee.mjs`, absent quand l'app
 * est lancée en mode développement complet : il n'y a alors rien à attendre.
 */
export async function demanderInterfaceCompilee(urlDuServeur: string): Promise<string> {
  const reponse = await fetch(new URL('/__autowin/interface-compilee', urlDuServeur), {
    method: 'POST'
  })
  if (!reponse.headers.get('content-type')?.includes('application/json')) {
    return 'sans version compilée'
  }
  return ((await reponse.json()) as { etat: string }).etat
}

/**
 * Empreinte du code compilé : les `.js` seulement (les `.map` portent les commentaires d'origine).
 * Lecture ASYNCHRONE depuis le 2026-10-22 : appelée dans le `close` de la compilation,
 * donc sur le processus principal, la version synchrone figeait la fenêtre le temps de relire tout
 * le code compilé (22 lectures lentes, 56,6 s du 15 au 22/10 dans gels.jsonl). La valeur ne change
 * pas — même ordre, mêmes séparateurs —, sinon la première compilation après la mise à jour
 * annoncerait un « moteur changé » fictif.
 */
export async function empreinteDuCodeCompile(dossier: string): Promise<string> {
  const fichiers: string[] = []
  const parcourir = async (courant: string): Promise<void> => {
    for (const entree of await readdir(courant, { withFileTypes: true })) {
      const chemin = join(courant, entree.name)
      if (entree.isDirectory()) await parcourir(chemin)
      else if (entree.name.endsWith('.js')) fichiers.push(chemin)
    }
  }
  await parcourir(dossier)
  const hash = createHash('sha1')
  for (const chemin of fichiers
    .map((f) => ({ f, rel: relative(dossier, f).split(sep).join('/') }))
    .sort((a, b) => a.rel.localeCompare(b.rel))) {
    hash
      .update(chemin.rel)
      .update('\0')
      .update(await readFile(chemin.f))
      .update('\0')
  }
  return hash.digest('hex')
}

const COMPILATION_MAX_MS = 120_000
const SORTIE_MAX = 4_000

/**
 * Le moteur compilé gardé pour le prochain lancement : `scripts/launch_dev_moteur.py` le met en place s'il
 * vient des sources du moment. DIRECTEMENT sous la racine : les cartes de sources portent des chemins
 * relatifs, justes seulement à la même profondeur que `out/`.
 */
export const DOSSIER_MOTEUR_GARDE = '.autowin-moteur'
/** Une app tuée pendant une compilation laisse son dossier : au-delà de cet âge, il est abandonné. */
const CHANTIER_ABANDONNE_MS = 60 * 60_000

async function retirerLesChantiersAbandonnes(racine: string): Promise<void> {
  for (const nom of await readdir(racine)) {
    if (!nom.startsWith(`${DOSSIER_MOTEUR_GARDE}-`)) continue
    const chemin = join(racine, nom)
    const etat = await stat(chemin).catch(() => null)
    if (etat && Date.now() - etat.mtimeMs > CHANTIER_ABANDONNE_MS) {
      await rm(chemin, { recursive: true, force: true })
    }
  }
}

/** Sans manifeste (`scripts/moteur-compile.mjs`), rien ne dit de quelles sources il vient : non gardé. */
async function garderLeMoteur(racine: string, dossier: string): Promise<void> {
  if (!(await stat(join(dossier, 'moteur-compile.json')).catch(() => null))) return
  const garde = join(racine, DOSSIER_MOTEUR_GARDE)
  const ancien = `${dossier}-ancien`
  await rename(garde, ancien).catch(() => {
    /* premier moteur gardé */
  })
  try {
    await rename(dossier, garde)
  } finally {
    await rm(ancien, { recursive: true, force: true })
  }
}

/**
 * Compile le moteur seul avec le MÊME outil que `npm run dev` (electron-vite), dans un dossier à part.
 * Réussie, la compilation est gardée pour le prochain lancement ; en échec, elle est supprimée. Lancé
 * avec l'exécutable de l'app en mode Node (`ELECTRON_RUN_AS_NODE`) : aucune dépendance à un `node`
 * présent sur le PATH.
 */
export async function compilerLeMoteur(
  racine: string,
  executable: string
): Promise<ResultatCompilation> {
  let dossier = ''
  try {
    await retirerLesChantiersAbandonnes(racine).catch(() => {
      /* repris à la compilation suivante */
    })
    dossier = await mkdtemp(join(racine, `${DOSSIER_MOTEUR_GARDE}-`))
  } catch (e) {
    return { ok: false, erreur: `dossier de compilation impossible : ${e}` }
  }
  // Suppression ASYNCHRONE : `rmSync` récursif a tenu la fenêtre 9,6 s (`gels.jsonl`, 2026-10-31 ).
  const nettoyer = (): Promise<void> =>
    rm(dossier, { recursive: true, force: true }).catch(() => {
      /* repris par `retirerLesChantiersAbandonnes` */
    })
  // Hors du fil principal : la CRÉATION de ce processus a tenu la fenêtre 68,8 s d'un seul coup
  // (`gels.jsonl`, 2026-10-31, 94,5 s cumulées). La compilation se relance dès qu'un fil
  // modifie le moteur.
  try {
    await execFileHorsFil(
      executable,
      [
        join(racine, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js'),
        'build',
        '-c',
        join(racine, 'electron.vite.config.moteur.ts'),
        '--outDir',
        dossier,
        '--logLevel',
        'error'
      ],
      {
        cwd: racine,
        // NO_COLOR : picocolors colore sous Windows même vers un tube ; la sortie finit dans un bandeau.
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NO_COLOR: '1' },
        windowsHide: true,
        timeout: COMPILATION_MAX_MS,
        maxBuffer: 64 * 1024 * 1024
      }
    )
  } catch (erreur) {
    await nettoyer()
    const e = erreur as ErreurHorsFil
    // Un code TEXTE (ENOENT, EACCES…) = le processus n'a jamais démarré.
    if (typeof e.code === 'string' && e.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      return { ok: false, erreur: `compilation impossible à lancer : ${e.message}` }
    }
    const sortie = `${e.stdout ?? ''}${e.stderr ?? ''}`.slice(-SORTIE_MAX).trim()
    const code = typeof e.code === 'number' ? e.code : '?'
    return {
      ok: false,
      erreur: sortie || `compilation arrêtée (code ${code}, signal ${e.signal ?? 'aucun'})`
    }
  }
  // Le dossier part APRÈS la lecture : l'empreinte est asynchrone.
  try {
    const empreinte = await empreinteDuCodeCompile(dossier)
    await garderLeMoteur(racine, dossier).catch((e) => {
      console.warn(`[relance-moteur] moteur compilé non gardé pour le prochain lancement : ${e}`)
    })
    return { ok: true, empreinte }
  } catch (e) {
    return { ok: false, erreur: `empreinte illisible : ${e}` }
  } finally {
    await nettoyer()
  }
}

/**
 * Une source du moteur est-elle plus récente que `depuisMs` ? Sert à détecter une modification faite
 * entre la compilation du démarrage et l'armement de la surveillance.
 */
export async function sourcesDuMoteurPlusRecentesQue(
  racine: string,
  depuisMs: number
): Promise<boolean> {
  const parcourir = async (dossier: string): Promise<boolean> => {
    let entrees
    try {
      entrees = await readdir(dossier, { withFileTypes: true })
    } catch {
      return false
    }
    for (const entree of entrees) {
      const chemin = join(dossier, entree.name)
      if (entree.isDirectory()) {
        if (await parcourir(chemin)) return true
      } else if (!changementSansEffetSurLeMoteur(chemin)) {
        try {
          if ((await stat(chemin)).mtimeMs > depuisMs) return true
        } catch {
          /* fichier disparu entre-temps */
        }
      }
    }
    return false
  }
  for (const dossier of DOSSIERS_DU_MOTEUR) {
    if (await parcourir(join(racine, dossier))) return true
  }
  return false
}
