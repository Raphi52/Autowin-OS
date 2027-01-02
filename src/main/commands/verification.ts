// Commande `verify` : choix de la copie, lancement du script et portée du vert — méthodes de AppCommandBus
// sorties de commands.ts telles quelles (lot 6).
// Les membres du bus lus ici sont publics et marqués @internal : ce module fait partie du bus.
import type { AppCommandBus } from './commands'
import { existsSync } from 'node:fs'
import { constants, setPriority } from 'node:os'
import { delimiter, join } from 'node:path'
import { spawn } from 'node:child_process'
import type { Socket } from 'node:net'
import { sousPlafond } from '../runs/survivable-spawn'
import { suivreArbre, tuerArbreSansAttendre } from '../verify/verify-extinction'
import { decoderSortieConsole, pageDeCodeConsole } from '../app/console-encoding'
import {
  capVerifyOutput,
  decideRelatedVerify,
  cibleDeVerification,
  decideVerifyCommand,
  decideVerifyScript,
  dossierDuVerify,
  libelleDuVerifyCible,
  TYPES_DE_VERIFICATION,
  porteeDuVert,
  VERIFY_RELATED_ANGLE_MORT,
  porteeDerivableDesChangements,
  resteAvantPlafond,
  verifyTimeoutMs,
  verifyTimeoutOutcome,
  type VerifyOutcome
} from './verify-command'
import { battementDeVerification, VERIFY_BATTEMENT_MS } from '../verify/verify-battement'
import {
  bureauUtilisable,
  cleDuBureauDeVerification,
  copieCouvreLeDossier,
  fichiersCommitesHorsDeLaCopie,
  fichiersRestesDansLaCopie,
  synchroniserBureauDeVerification,
  VERIFY_SANS_ISOLATION
} from '../verify/verification-isolee'
import { readLastCommitFiles } from '../git/git-read-main'
import { depotPrincipalSurDisque } from '../git/depot-git'
import { lierLesProjetsImbriques } from '../store/dependances-copie-agent'
import { dossierDeVerification } from '../verify/projet-de-tests'
import { readGitState } from '../git/git-read-main'
import { SAUT_PORTEE, archiverSortie } from './publication'

/**
 * VERIFICATION — le seul point d'execution ouvert a la demande d'un modele.
 *
 * Le modele ne transmet AUCUN argument : il demande « verifie », et `decideVerifyCommand` choisit
 * (ou refuse) a partir du script `test` declare par le projet. La voie alternative — donner Bash au
 * CLI avec `--allowedTools "Bash(npm test)"` — a ete testee sur le vrai binaire et INVALIDEE : le
 * pattern ne restreint rien (`echo BONJOUR` passait, avec et sans bypassPermissions). C'est donc
 * ici, et seulement ici, que la frontiere est tenue.
 *
 * `shell: false` + argv separes : aucune interpolation, donc aucune injection possible meme si la
 * liste blanche evoluait.
 */
/**
 * `verify` SE JOUE DANS UNE COPIE ISOLEE, PAS DANS LE DOSSIER PARTAGE.
 *
 * DEFAUT MESURE le 2026-09-02 : la suite tournait dans l'espace de travail partage.
 * Un autre agent y a reecrit `src/main/runs/conv-runs.ts` PENDANT le lot, et la suite a echoue au
 * chargement sur un fichier sain — un faux rouge, donc un verdict sans valeur. La meme fenetre
 * rend un faux VERT possible : un fichier remis a l'identique apres coup efface la trace.
 *
 * Meme geste que `edit_file` (`withIsolatedMutation`), aux deux differences pres qui comptent :
 * la copie n'est jamais publiee (on ne fait que LIRE un verdict), et l'etat COURANT y est reporte
 * avant de lancer — sinon on verifierait le dernier commit, ce que personne ne demande.
 *
 * Copie indisponible = comportement d'AVANT, mais DIT : le verdict part avec
 * `VERIFY_SANS_ISOLATION`. Se rabattre en silence sur le dossier partage rendrait de nouveau des
 * verdicts que rien ne distingue d'un vrai.
 */
export async function runVerify(
  bus: AppCommandBus,
  onProgress?: (text: string) => void,
  cible?: string,
  conversationId?: string,
  type?: string
): Promise<VerifyOutcome & { allowed: boolean; reason?: string }> {
  /*
   * LE STOP DOIT ATTEINDRE `verify`, comme il atteint deja `run`.
   *
   * DEFAUT VECU (2026-10-15) : Stop clique pendant un `verify type:typecheck`. Le tour
   * etait clos, mais `tsc` a tourne encore 15 s et ses battements (15 s, 20 s, 25 s) sont arrives
   * a l'ecran APRES la fin du tour — l'utilisateur a vu son tour « relance 3x ». `spawnVerify`
   * savait deja tuer l'arbre sur signal ; seul `run` le lui passait.
   */
  const signal = conversationId ? bus.signalDuTour?.(conversationId) : undefined
  /*
   * TROIS PREUVES, UN SEUL POINT D'ENTREE. `lint` et `typecheck` ne passent PAS par la machinerie
   * de portee : `vitest related` n'a aucun sens pour eux, et un lint restreint ne prouve rien de
   * plus vite. On rejoue le script DECLARE par le projet, dans la meme copie isolee, et on rend
   * son code de sortie.
   *
   * PROVENANCE : recupere le 2026-09-09 d'une copie de travail isolee jamais publiee
   * (`agent__run-7ea9ff7647f9-1`).
   */
  if (type !== undefined && type !== '' && type !== 'test') {
    if (type !== 'lint' && type !== 'typecheck') {
      return {
        allowed: false,
        reason: `type de vérification inconnu : ${type} — valeurs acceptées : ${TYPES_DE_VERIFICATION.join(', ')}`,
        ok: false,
        exitCode: null,
        command: '',
        output: ''
      }
    }
    const bureauScript = await bus.bureauDeVerification(conversationId, onProgress)
    const racine = bureauScript ?? bus.workspaceDuTour
    const cwd =
      racine &&
      join(
        racine,
        dossierDeVerification(racine, (dossier) => decideVerifyScript(type, dossier).allowed)
      )
    const decision = decideVerifyScript(type, cwd)
    if (!decision.allowed) {
      return {
        allowed: false,
        ...(decision.sansObjet ? { sansObjet: true } : {}),
        reason: decision.reason,
        ok: false,
        exitCode: null,
        command: '',
        output: ''
      }
    }
    const resultatScript = await bus.spawnVerify(
      decision.command.split(' '),
      decision.cwd,
      decision.command,
      onProgress,
      signal
    )
    return bureauScript
      ? resultatScript
      : {
          ...resultatScript,
          output: `${VERIFY_SANS_ISOLATION}${SAUT_PORTEE}${resultatScript.output}`
        }
  }
  const bureau = await bus.bureauDeVerification(conversationId, onProgress)
  if (bureau) return bus.runVerifyAt(bureau, onProgress, cible, signal)
  const resultat = await bus.runVerifyAt(bus.workspaceDuTour, onProgress, cible, signal)
  return { ...resultat, output: `${VERIFY_SANS_ISOLATION}${SAUT_PORTEE}${resultat.output}` }
}

/**
 * Obtient (ou reprend) la copie de verification de cette conversation et y reporte l'etat
 * courant. Rend `undefined` — jamais une exception — quand l'isolation n'est pas disponible :
 * une verification impossible a isoler doit encore pouvoir conclure, en le disant.
 */
export async function bureauDeVerification(
  bus: AppCommandBus,
  conversationId?: string,
  onProgress?: (text: string) => void
): Promise<string | undefined> {
  const workspace = bus.workspaceDuTour
  // La copie naît du dépôt du FIL (`coordinateurDuDepot`), comme celle d'un run. Un objet `os` monté
  // sans elle (tests) garde le gestionnaire unique d'avant.
  // fix-ok: `bus.os.worktrees` était toujours celui du dossier principal (Autowin) — mesuré conv-2299
  // (2026-12-02) : fil sur SaisieAudienceWeb, ses fichiers recopiés dans une copie d'Autowin, puis
  // `npm run test:unit` d'Autowin 22 min (26 570 tests, 8 rouges sans rapport) au lieu de refuser.
  const worktrees =
    typeof bus.os.coordinateurDuDepot === 'function'
      ? bus.os.coordinateurDuDepot(workspace)
      : bus.os.worktrees
  if (!workspace || !worktrees) return undefined
  // Fil range sur un autre depot : mieux vaut sa vraie suite, annoncee sans isolation, qu'un verdict
  // sur le depot de l'app.
  if (!copieCouvreLeDossier(bus.os.executionWorkspace, workspace)) return undefined
  const runId = cleDuBureauDeVerification(conversationId)
  const beginOptions = {
    task: 'verify',
    role: 'command',
    ...(conversationId ? { conversationId } : {})
  }
  try {
    const bureau = worktrees.beginAsync
      ? await worktrees.beginAsync(runId, 'Commande verify', true, beginOptions)
      : worktrees.begin(runId, 'Commande verify', true, beginOptions)
    if (!bureauUtilisable(bureau)) return undefined
    // L'etat courant = le commit LOCAL + le travail non commite. La copie nait sur `origin` :
    // sans les fichiers commites localement depuis, elle melangeait vieux et neuf.
    const commites = await fichiersCommitesHorsDeLaCopie(workspace, bureau)
    // Les ecarts de la copie elle-meme passent EN DERNIER : ce qu'une verification d'avant y a
    // laisse, et que le depot ne nomme plus, revient a l'etat du depot.
    const rapport = await synchroniserBureauDeVerification(workspace, bureau, [
      ...(commites ?? []),
      ...(await bus.fichiersNonCommites(workspace)),
      ...((await fichiersRestesDansLaCopie(bureau)) ?? [])
    ])
    // Les paquets de `web/` : ceux du fil s'il les a installés, sinon ceux du dépôt.
    const principal = depotPrincipalSurDisque(workspace)
    const nonRelies = lierLesProjetsImbriques(
      [workspace, ...(principal ? [principal] : [])],
      bureau
    )
    if (nonRelies.length) onProgress?.(`paquets non reliés — ${nonRelies.join(' ; ')}`)
    // Le premier `verify` d'une conversation paie la creation de la copie : le dire evite de
    // lire cette attente comme un blocage.
    onProgress?.(
      `copie isolée prête — ${rapport.copies.length} fichier(s) à jour reporté(s)` +
        (rapport.supprimes.length ? `, ${rapport.supprimes.length} retiré(s)` : '') +
        (commites === null
          ? ' — ⚠ commits locaux non lus : la copie peut garder des fichiers anciens'
          : '')
    )
    return bureau
  } catch {
    return undefined
  }
}

export async function runVerifyAt(
  bus: AppCommandBus,
  workspaceRoot: string | undefined,
  onProgress?: (text: string) => void,
  cible?: string,
  /** Signal d'arret du tour : le Stop de l'utilisateur tue la verification en cours. */
  signal?: AbortSignal
): Promise<VerifyOutcome & { allowed: boolean; reason?: string; sansObjet?: true }> {
  /*
   * LE PROJET D'ABORD. La cible se donne depuis la racine du depot, meme quand ses tests vivent dans
   * `web/` : elle y est validee, puis jouee dans son projet. Vecu le 2026-12-15 :
   * une cible `web/src/…/ecran.test.tsx` etait refusee faute de `package.json` a la racine.
   */
  const projet = workspaceRoot ? dossierDuVerify(workspaceRoot, cible) : ''
  const decision = decideVerifyCommand(workspaceRoot && join(workspaceRoot, projet))
  if (!decision.allowed) {
    return {
      allowed: false,
      ...(decision.sansObjet ? { sansObjet: true } : {}),
      reason: decision.reason,
      ok: false,
      exitCode: null,
      command: '',
      output: ''
    }
  }
  const dansLeProjet = (chemin: string): string =>
    projet ? chemin.slice(projet.length + 1) : chemin
  /*
   * LA CIBLE, validee ici et nulle part ailleurs. Un refus est RENDU avec son motif plutot
   * qu'ignore en silence : un refus muet renverrait le modele a la devinette, et c'est exactement
   * ce qui a produit le diagnostic statique errone du 2026-08-25.
   *
   * `-- <fichier>` : npm transmet ce qui suit `--` au script, donc a vitest. L'argv reste construit
   * ICI, argument par argument, `shell: false` -- le chemin valide n'est jamais interpole.
   */
  let argv = decision.command.split(' ')
  let etiquette = decision.command
  if (cible !== undefined && cible.trim() !== '') {
    const verdict = cibleDeVerification(cible, workspaceRoot ?? decision.cwd)
    if (!verdict.ok) {
      return {
        allowed: false,
        reason: `cible refusée : ${verdict.raison}`,
        ok: false,
        exitCode: null,
        command: '',
        output: ''
      }
    }
    /*
     * UNE SOURCE PASSE PAR LA PORTEE, un test se joue directement.
     *
     * Corrige le 2026-08-25 : ce point refusait une cible source, alors qu'un agent
     * qui vient d'editer un fichier demande naturellement a le verifier. `runRelatedVerifyAt` joue
     * `vitest related <fichier> --run` -- les tests qui IMPORTENT le fichier -- et il existait deja.
     * On ROUTE donc, au lieu de refuser.
     */
    if (verdict.parPortee) {
      const parPortee = await bus.runRelatedVerifyAt(
        decision.cwd,
        [dansLeProjet(verdict.chemin)],
        signal
      )
      // Portee indeterminable (projet sans vitest, chemin non exploitable) : on retombe sur la
      // suite complete plutot que de rendre un refus. Un vert plus large n'est jamais un faux vert.
      if (parPortee.allowed) return parPortee
    } else {
      argv = [...argv, '--', dansLeProjet(verdict.chemin)]
      etiquette = libelleDuVerifyCible(decision.command, verdict.chemin)
    }
  }
  /*
   * SANS CIBLE, LA PORTEE VIENT DE CE QUI A CHANGE.
   *
   * DEFAUT VECU le 2026-08-25 : `verify` nu a rendu « verification arretee apres 600 s
   * (plafond) — rien n'est prouve ». Ce n'est pas un rouge, c'est une ABSENCE de verdict : dix
   * minutes d'attente pour apprendre qu'on ne sait rien. Et c'est le repli d'`edit_file` quand la
   * portee n'est pas derivable, donc une edition saine peut se faire refuser par un chronometre.
   *
   * La question que l'agent pose en pratique n'est pas « le depot entier est-il vert ? » mais
   * « est-ce que ce que je viens de changer casse quelque chose ? ». Cette portee-la existait deja
   * pour `edit_file` (2026-08-22) et pour une cible SOURCE (2026-08-25, plus haut dans cette
   * fonction) : elle manquait au seul cas sans cible. Les deux precedents mesurent 20 a 70 s la ou
   * la suite entiere depasse le plafond.
   *
   * ARBRE PROPRE : rien a cibler, donc la suite complete reste la reponse. C'est deliberate — sur
   * un arbre propre, « rien n'est casse » n'est PAS une reponse a « le depot est-il vert ? », et la
   * confondre fabriquerait exactement le faux vert que `porteeDuVert` sert a empecher.
   *
   * Et l'angle mort reste NOMME par la voie de portee elle-meme : un vert dont on ignore l'etendue
   * se lit plus large qu'il n'est.
   */
  /*
   * ARBRE PROPRE : LA PORTEE VIENT DU DERNIER COMMIT.
   *
   * DEFAUT VECU le 2026-08-25, APRES le correctif ci-dessus : plus rien de sale a
   * cibler, donc suite entiere, donc plafond — « rien n'est prouve » une fois de plus. Le menage
   * du depot avait rendu ce chemin actif. Mesure du meme jour : la suite entiere tourne PLUS DE
   * 40 MINUTES sans finir, sous un plafond de 600 s. Lancer une action dont l'echec est CERTAIN
   * n'est pas une verification.
   *
   * Sur un arbre propre la question naturelle n'est pas « le depot entier est-il vert ? » mais
   * « ce que je viens de COMMITTER casse-t-il quelque chose ? ». La portee est NOMMEE au verdict :
   * un vert plus etroit qui s'annonce vaut mieux qu'un plafond muet.
   *
   * Meme regle stricte : un commit qui touche autre chose que du code n'a pas de portee derivable,
   * et la suite entiere reprend la main.
   */
  // Dans un projet imbrique, git nomme ses fichiers depuis la racine : sa suite entiere est jouee,
  // plutot qu'une portee aux chemins faux qui sortirait verte sans rien mesurer.
  const derivee = projet
    ? undefined
    : (porteeDerivableDesChangements(await bus.fichiersNonCommites(decision.cwd)) ??
      porteeDerivableDesChangements(await readLastCommitFiles(decision.cwd)))
  if (etiquette === decision.command && derivee) {
    const parPortee = await bus.runRelatedVerifyAt(decision.cwd, derivee, signal)
    // Portee indeterminable (projet sans vitest, chemin non exploitable) : on retombe sur la suite
    // complete plutot que de rendre un refus. Un vert plus large n'est jamais un faux vert.
    if (parPortee.allowed) {
      return {
        ...parPortee,
        output: `${VERIFY_RELATED_ANGLE_MORT}${SAUT_PORTEE}${parPortee.output}`
      }
    }
  }
  const resultat = await bus.spawnVerify(argv, decision.cwd, etiquette, onProgress, signal)
  // Le verdict NOMME sa portee. Sans cela, un vert obtenu dans un arbre sale se lit comme un
  // vert du depot : mesure du 2026-08-22, « exit 0, 713 fichiers » a ete conclu
  // « pret pour la fusion » alors qu'`origin/main` portait 3 rouges au meme instant.
  // Le dossier MESURÉ est celui du fil : la copie de vérification naît sur la dernière base, et son
  // `git status` montre aussi les commits que le fil n'a pas (23 fichiers annoncés pour 0, le
  // 2026-11-08). Les deux appels de `runVerifyAt` partent de `workspaceDuTour`.
  const portee = porteeDuVert(await bus.fichiersNonCommites(bus.workspaceDuTour || decision.cwd))
  return portee ? { ...resultat, output: `${portee}${SAUT_PORTEE}${resultat.output}` } : resultat
}

/** Fichiers non commites de la base, lus par le lecteur git DEJA en place (aucun doublon). */
export async function fichiersNonCommites(cwd: string): Promise<string[]> {
  try {
    const etat = await readGitState(cwd, 1)
    return (etat.state?.changes ?? []).map((c) => c.path)
  } catch {
    // Pas de git, pas de depot : on ne bloque pas la verification pour autant.
    return []
  }
}

/**
 * VERIFICATION DE PORTEE — ce que l'edition a REELLEMENT pu casser.
 *
 * Voie SEPAREE de `runVerifyAt`, et c'est deliberate : la commande `verify` nue, exposee au
 * modele, doit garder son verdict GLOBAL (elle repond « le depot est-il vert ? », une question
 * legitime et differente). Les fusionner aurait couple les deux sens du mot « verifier ».
 */
export async function runRelatedVerifyAt(
  bus: AppCommandBus,
  workspaceRoot: string | undefined,
  paths: readonly string[],
  signal?: AbortSignal
): Promise<VerifyOutcome & { allowed: boolean; reason?: string }> {
  const decision = decideRelatedVerify(workspaceRoot, paths)
  if (!decision.allowed) {
    return {
      allowed: false,
      reason: decision.reason,
      ok: false,
      exitCode: null,
      command: '',
      output: ''
    }
  }
  return await bus.spawnVerify(decision.argv, decision.cwd, decision.command, undefined, signal)
}

/**
 * Une suite de tests occupe tous les coeurs : a priorite egale, la fenetre attendrait son tour derriere
 * elle. Windows transmet cette priorite reduite a tout ce que la commande lance.
 */
function passerDerriereLaFenetre(pid: number | undefined): void {
  if (pid === undefined) return
  try {
    setPriority(pid, constants.priority.PRIORITY_BELOW_NORMAL)
  } catch {
    // Commande deja finie : elle n'occupe plus rien.
  }
}

/** Coupe une suite qui n'ecrit plus rien pendant `silenceMs`, et de toute facon apres `totalMs`. */
export interface PlafondParSilence {
  silenceMs: number
  totalMs: number
}

const dureeLisible = (ms: number): string =>
  ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`

/**
 * LA FIN D'UNE COMMANDE EST LA SORTIE DE SON PROCESSUS, pas la fermeture de ses tuyaux.
 *
 * Sous Windows, un processus que la commande a lancé et laissé vivre garde une copie de ces tuyaux,
 * même en `stdio: 'ignore'` : `close` n'arrive alors qu'à SA fin. Une suite verte, sortie avec son code,
 * était ainsi attendue jusqu'au plafond de silence puis rendue sans verdict. Même règle que
 * `gel/execution-hors-fil.ts` : après la sortie, on lit tant que des octets arrivent, puis on rend le
 * code connu. La seconde borne vaut pour un survivant qui écrit sans fin.
 */
const CALME_APRES_SORTIE_MS = 1_500
const LECTURE_MAX_APRES_SORTIE_MS = 6_000
const SORTIE_GARDEE_OUVERTE =
  '[autowin] Commande terminée, mais un processus qu’elle a lancé vit encore et garde sa sortie ouverte : son code a été rendu sans l’attendre.'

/**
 * ANNULATION -- `signal` est le SECOND declencheur de mise a mort, a cote de l'horloge.
 *
 * Defaut mesure le 2026-09-09 : un `dotnet run` sur une application a fenetre ne rend
 * JAMAIS la main. Le tour restait bloque ici jusqu'au plafond, et le bouton Stop -- qui passe par
 * `abortOrchestration` ou `activeChatTurns` -- n'avait AUCUNE prise sur l'enfant lance par `run`.
 * L'utilisateur voyait un bouton sans effet, et le message qu'il envoyait ensuite n'etait pas lu.
 *
 * La mecanique de mise a mort existait deja (`tuerArbreSansAttendre`, utilisee par l'horloge plus bas) : il
 * manquait un declencheur autre que l'expiration du delai.
 */
export async function spawnVerify(
  bus: AppCommandBus,
  argv: string[],
  cwd: string,
  label: string,
  onProgress?: (text: string) => void,
  signal?: AbortSignal,
  /**
   * Dossiers des binaires à mettre en tête du PATH, dans l'ordre (le `node` de l'app avant ceux du dépôt,
   * `node-de-l-app.ts`) ; défaut : celui de `cwd`, sinon du dossier du tour.
   */
  binDir?: string | readonly string[],
  /** Une durée fixe, ou un silence maximal borné par une durée totale. */
  plafond: number | PlafondParSilence = verifyTimeoutMs()
): Promise<VerifyOutcome & { allowed: boolean; reason?: string }> {
  const [file, ...rest] = argv
  const duProjet = join(cwd, 'node_modules', '.bin')
  const sharedBin =
    binDir ??
    (existsSync(duProjet)
      ? duProjet
      : bus.workspaceDuTour
        ? join(bus.workspaceDuTour, 'node_modules', '.bin')
        : undefined)
  const enTete = (typeof sharedBin === 'string' ? [sharedBin] : (sharedBin ?? [])).filter(
    (dossier) => existsSync(dossier)
  )
  const env = enTete.length
    ? {
        ...process.env,
        PATH: [...enTete, process.env.PATH ?? ''].join(delimiter)
      }
    : process.env
  // Lue une fois par session (`chcp`, meme invocation `cmd.exe /c` que ci-dessous) ; hors Windows : UTF-8.
  const pageOem = await pageDeCodeConsole()
  return await new Promise((resolve) => {
    // Windows : depuis le correctif CVE-2024-27980, Node REFUSE de spawner un `.cmd` sans shell
    // (`spawn EINVAL`) — constate en essai reel, l'agent recevait un echec d'environnement alors
    // que sa correction etait bonne. On passe donc par `cmd.exe /c` avec des ARGV SEPARES : pas de
    // chaine interpolee, donc aucune surface d'injection. ATTENTION : depuis l'ouverture de `run`
    // (2026-08-26) la commande PEUT venir du modele. Ce qui la borne n'est plus « le modele ne
    // choisit jamais » mais `decisionDeCommande` : refus par defaut, autorisation par binaire
    // ecrite par l'UTILISATEUR, et aucun enchainement shell. Le commentaire d'avant est conserve
    // ici sous sa forme corrigee plutot que supprime : il disait vrai, et ce n'est plus le cas.
    const sousWindows = sousPlafond('cmd.exe', ['/c', file, ...rest])
    const child =
      process.platform === 'win32'
        ? spawn(sousWindows.bin, sousWindows.args, {
            shell: false,
            windowsHide: true,
            cwd,
            env
          })
        : spawn(file, rest, { shell: false, cwd, env })
    passerDerriereLaFenetre(child.pid)
    /*
     * L'arbre est SUIVI tant qu'il vit : si ce process s'arrete avant que l'horloge ci-dessous
     * ne tire, c'est la seule chose qui l'eteindra (defaut mesure le 2026-08-26 : trois chaines
     * `npm -> cmd -> node` survivantes depuis la veille, ~267 Mo, Autowin meme pas lance).
     */
    const oublierLArbre = suivreArbre(child.pid)
    // L'arbre reste suivi jusqu'a la fin du `taskkill` : si l'app sort entre-temps, la garde de
    // sortie l'eteint a sa place.
    const couperLArbre = (): void => {
      if (child.pid) void tuerArbreSansAttendre(child.pid).finally(oublierLArbre)
      else child.kill('SIGKILL')
    }
    /*
     * OCTETS BRUTS, decodes une seule fois (voir `console-encoding.ts`). Decoder chaque morceau en
     * UTF-8 rendait « ex�cutable » et « re�us » : `cmd.exe` ecrit en
     * page OEM (850 sur un poste francais), et un caractere pouvait etre coupe entre deux morceaux.
     */
    const morceaux: Buffer[] = []
    let derniereSortie = Date.now()
    const collect = (chunk: Buffer): void => {
      morceaux.push(chunk)
      derniereSortie = Date.now()
    }
    const sortie = (): string => decoderSortieConsole(Buffer.concat(morceaux), pageOem)
    child.stdout?.on('data', collect)
    child.stderr?.on('data', collect)
    /*
     * HORLOGE. Sans elle, une suite lente bloque le pilote DANS la commande : il ne draine plus
     * ses directives, le chat n'a plus aucune prise (defaut vecu le 22/08). L'arbre
     * entier est tue — sous Windows le `cmd.exe /c` n'est qu'un parent, tuer le seul pid laissait
     * le runner vivant et le `close` ne venait jamais.
     */
    /*
     * BATTEMENT — la seule chose qui distingue, A L'ECRAN, une suite qui travaille d'une suite
     * bloquee. Mesure le 2026-08-25 : dix minutes de « 1 action en cours » sans une
     * ligne de plus, puis un plafond. Le tampon est deja collecte ci-dessus ; on n'ajoute donc
     * aucune lecture, juste une projection periodique de son etat vers le fil.
     */
    const debut = Date.now()
    const battement = onProgress
      ? setInterval(
          () => onProgress(battementDeVerification(sortie(), Date.now() - debut)),
          VERIFY_BATTEMENT_MS
        )
      : undefined
    // Ne PAS retenir la boucle d'evenements en vie pour un simple signe de vie.
    battement?.unref?.()
    let expire = false
    const { silenceMs, totalMs } =
      typeof plafond === 'number' ? { silenceMs: plafond, totalMs: plafond } : plafond
    const auPlafond = (): void => {
      const ecrit = sortie()
      // Une suite de deux heures peut attendre son tour bien plus de 10 min, derrière d'autres aussi longues
      // qu'elle : cette attente n'use pas son temps de test.
      const resteEnTout = resteAvantPlafond(
        totalMs,
        Date.now() - debut,
        ecrit,
        typeof plafond === 'number' ? undefined : totalMs
      )
      const reste = Math.min(
        resteAvantPlafond(silenceMs, Date.now() - derniereSortie, ecrit),
        resteEnTout
      )
      if (reste > 0) {
        horloge = setTimeout(auPlafond, reste)
        horloge.unref?.()
        return
      }
      expire = true
      const coupeApres = typeof plafond === 'number' ? plafond : Date.now() - debut
      clearInterval(battement)
      couperLArbre()
      // La sortie deja collectee part AVEC le verdict : le plafond borne l'attente, il n'efface
      // pas ce que la suite avait prouve avant d'etre coupee (2026-08-25).
      resolve({
        allowed: true,
        ...verifyTimeoutOutcome(label, coupeApres, ecrit),
        ...(typeof plafond === 'number'
          ? {}
          : {
              coupure:
                resteEnTout > 0
                  ? `coupée après un silence de ${dureeLisible(silenceMs)}, sans une ligne écrite`
                  : `coupée à la borne totale de ${dureeLisible(totalMs)}, sans avoir fini`
            })
      })
    }
    let horloge = setTimeout(auPlafond, Math.min(silenceMs, totalMs))
    horloge.unref?.()
    /*
     * STOP -- le meme geste que l'horloge, declenche par l'utilisateur au lieu du temps.
     *
     * `expire` est REUTILISE comme drapeau « verdict deja rendu » : les handlers `error` et
     * `close` le testent en premier, donc l'enfant qui meurt sous nos pieds ne resout pas une
     * seconde fois. Le drapeau est pose AVANT de tuer, sans quoi `close` gagnerait la course.
     */
    const surAnnulation = (): void => {
      if (expire) return
      expire = true
      clearTimeout(horloge)
      clearInterval(battement)
      couperLArbre()
      // La sortie deja collectee part AVEC le verdict : l'arret borne l'attente, il n'efface pas
      // ce que la commande avait produit avant d'etre coupee.
      resolve({
        allowed: true,
        ok: false,
        exitCode: null,
        command: label,
        output: capVerifyOutput(
          `${sortie()}
[arret demande] ${label} — interrompu par l'utilisateur (Stop).`,
          undefined,
          archiverSortie
        )
      })
    }
    if (signal?.aborted) surAnnulation()
    else signal?.addEventListener('abort', surAnnulation, { once: true })
    child.on(
      'error',
      (error) =>
        expire ||
        (oublierLArbre(),
        clearTimeout(horloge),
        clearInterval(battement),
        resolve({
          allowed: true,
          ok: false,
          exitCode: null,
          command: label,
          output: capVerifyOutput(`lancement impossible : ${String(error)}`)
        }))
    )
    const rendre = (code: number | null, texte: string): void => {
      if (expire) return
      expire = true
      oublierLArbre()
      clearTimeout(horloge)
      clearInterval(battement)
      resolve({
        allowed: true,
        ok: code === 0,
        exitCode: code,
        command: label,
        output: capVerifyOutput(texte, undefined, archiverSortie)
      })
    }
    child.on('close', (code) => rendre(code, sortie()))
    child.on('exit', (code) => {
      if (expire) return
      // Le code est connu : ni le plafond ni Stop ne peuvent plus le remplacer par « sans verdict », et
      // ce numéro de processus, libre, ne doit plus être visé par une mise à mort.
      oublierLArbre()
      clearTimeout(horloge)
      signal?.removeEventListener('abort', surAnnulation)
      const sortiA = Date.now()
      const attendre = (ms: number): void => {
        // L'immédiat passe APRÈS la lecture des octets en attente, même si le fil principal était figé.
        const minuteur = setTimeout(() => setImmediate(verifierLeCalme), ms)
        child.once('close', () => clearTimeout(minuteur))
      }
      const verifierLeCalme = (): void => {
        if (expire) return
        const calme = Date.now() - Math.max(derniereSortie, sortiA)
        if (calme < CALME_APRES_SORTIE_MS && Date.now() - sortiA < LECTURE_MAX_APRES_SORTIE_MS)
          return attendre(CALME_APRES_SORTIE_MS - calme)
        rendre(code, `${sortie()}\n${SORTIE_GARDEE_OUVERTE}`)
        // Les tuyaux restent lus sans être gardés : les fermer casserait l'écriture du survivant.
        for (const flux of [child.stdout, child.stderr]) {
          flux?.off('data', collect)
          flux?.resume()
          ;(flux as Socket | null)?.unref()
        }
      }
      attendre(CALME_APRES_SORTIE_MS)
    })
  })
}
