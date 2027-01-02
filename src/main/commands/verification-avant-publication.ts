// Mesures avant publication (suite par lots, rapport vitest, base avant édition) : méthodes de AppCommandBus
// sorties de commands.ts telles quelles (lot 6). À part de verification.ts pour qu'aucun module
// ne dépasse ~800 lignes.
// Les membres du bus lus ici sont publics et marqués @internal : ce module fait partie du bus.
import type { AppCommandBus } from './commands'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { tmpdir } from 'node:os'
import {
  decideRelatedVerify,
  decideVerifyCommand,
  scriptVitestUnique,
  echecsDuRapport,
  lectureBruteDuRapport,
  fusionnerRapportsVitest,
  verifyTimeoutMs
} from './verify-command'
import {
  fichiersEnCours,
  LIGNE_DE_COMMANDE_MAX,
  sourceDuLanceurVitest,
  sourceDuSuiviDesFichiers
} from './lanceur-vitest'
import { refusAvecIssue } from '../chat/issue-de-refus'
import { sansSequencesAnsi } from '../../shared/ansi'
import { readTestsCitant } from '../git/git-read-main'
import type { VerificationAvantPublication } from '../runs/run-autoclose'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { comparerALaBase } from '../git/comparaison-a-la-base'
import { chronometrer } from '../verify/passages-de-controle'
import { testsQuiJugent } from '../verify/documentation-non-testee'
import {
  envoiAllegeDeclare,
  estSensible,
  estUnFichierDeTest,
  testsPropres
} from '../verify/envoi-allege'
import { declareVitest, dossierDeTests, parDossierDeTests } from '../verify/projet-de-tests'
import { contenuTeste, noterSuiteVerte, suiteDejaVerte } from '../verify/suites-deja-vertes'
import { rougesDuLot } from '../verify/rouges-du-lot'
import { testsCiblesDuProjet } from '../verify/tests-cibles-du-projet'
import { verdictDUneCoupure } from '../verify/tests-coupes'
import { controleANoter, vientDeLotsOuverts } from '../orchestration/controle-d-un-lot'
import { restaurer } from './publication'
import type { MesureVerifiee } from './publication'
import type { PlafondParSilence } from './verification'

/**
 * Rejoue, dans le dépôt RÉEL, les tests des fichiers qu'un tour de chat va publier — appelé par le
 * commit automatique AVANT de pousser (`chat-turn-publication.ts`).
 *
 * Mesuré le 2026-10-01 : `b6d2a3fc` a été poussé sans aucun test et a laissé main rouge
 * 20 h. La portée est celle d'`edit_file`, plus les tests qui CITENT un fichier de code
 * (`porteeAvantPublication`) : c'est ce qui rejoue `chat-ipc-contract.test.ts`, qui LIT `index.ts`.
 *
 * JAMAIS de repli sur la suite complète ici : à chaque fin de tour, elle coûterait plusieurs minutes
 * et bloquerait toute publication sur le moindre rouge préexistant du dépôt. Une recherche
 * impossible donne `non-verifie`, distinct de l'absence établie de tests applicables.
 *
 * LE CONTRÔLE APPLICABLE EST CELUI QUE LE PROJET DÉCLARE (2026-12-15). Devenu bloquant le matin même,
 * ce contrôle supposait vitest à la racine : un projet à tests dans `web/`, un jeu Godot et tous les
 * projets C# ne pouvaient plus rien envoyer. Un fichier se juge donc, dans l'ordre, par :
 *   1. les tests vitest du projet le plus proche de lui (`dossierDeTests`) ;
 *   2. sinon, la suite que le dépôt déclare sans vitest (`npm test`), jouée entière : elle est le
 *      seul contrôle de ce dépôt. Le travail d'un LOT DE PLAN joue à la place les tests ciblés que le
 *      projet déclare (`tests-cibles-du-projet.ts`) : la suite entière passe une fois à la fin du plan ;
 *   3. sinon rien ne le juge, et il est NOMMÉ dans `sansTest`.
 * Un projet qui déclare l'envoi allégé ne joue au point 1 que les tests propres à chaque fichier, sauf
 * fichier sensible (`verify/envoi-allege.ts`).
 */
export async function verifierAvantPublication(
  bus: AppCommandBus,
  repo: string,
  fichiers: readonly string[],
  /** Les fils dont le travail entre ; absent, rien ne dit que c'est celui d'un lot. */
  fils?: readonly string[],
  /** Ce contrôle ne sert plus : les tests en cours sont tués, et le verdict ne se lit pas. */
  arret?: AbortSignal
): Promise<VerificationAvantPublication> {
  const plans = bus.plansDeLots
  const duPlan = vientDeLotsOuverts((fil) => plans?.planDuFil?.(fil), fils)
  const verdict = await verifierCeQuiEntre(bus, repo, fichiers, duPlan, arret)
  const controle = duPlan ? controleANoter(verdict) : undefined
  if (duPlan && controle) plans?.noterControleDesLots?.(fils, controle)
  return verdict
}

async function verifierCeQuiEntre(
  bus: AppCommandBus,
  repo: string,
  fichiers: readonly string[],
  duPlan: boolean,
  arret?: AbortSignal
): Promise<VerificationAvantPublication> {
  const tri = await testsDeCeQuiPart(repo, fichiers)
  if (!tri) {
    return {
      statut: 'non-verifie',
      raison: `recherche des tests impossible pour ${fichiers.join(', ')}`
    }
  }
  // Une suite entière ne dit rien d'une documentation que personne ne teste.
  const suite = tri.sansTest.some((f) => !/\.md$/iu.test(f))
    ? await suiteDuProjet(bus, repo, duPlan ? tri.sansTest : undefined, arret)
    : undefined
  if (suite && suite.statut !== 'vert' && suite.statut !== 'sans-objet') return suite
  const sansTest = suite ? (suite.sansTest ?? []) : tri.sansTest
  if (tri.portee.length === 0) {
    return (
      suite ?? {
        statut: 'sans-objet',
        raison: tri.allege
          ? `aucun test propre à ${sansTest.join(', ')} : la suite complète de la nuit en jugera`
          : `aucun test déclaré par le projet ne couvre ${sansTest.join(', ')}`,
        sansTest,
        ...(tri.allege ? { aLaSuiteComplete: sansTest } : {})
      }
    )
  }
  const verdict = await verifierLaPortee(bus, repo, fichiers, tri.portee, arret)
  if (verdict.statut !== 'vert' || !sansTest.length) return verdict
  return {
    ...verdict,
    sansTest,
    ...(suite?.aLaSuiteComplete ? { aLaSuiteComplete: suite.aLaSuiteComplete } : {}),
    ...(tri.allege ? { aLaSuiteComplete: sansTest } : {})
  }
}

/**
 * Ce qu'il faut rejouer pour chaque fichier, et ceux que rien ne rejoue. `undefined` : la recherche
 * elle-même a échoué, ce qui ne se lit jamais comme « personne ne le teste ».
 */
async function testsDeCeQuiPart(
  repo: string,
  fichiers: readonly string[]
): Promise<{ portee: string[]; sansTest: string[]; allege: boolean } | undefined> {
  const allege = envoiAllegeDeclare(repo)
  const portee = new Set<string>()
  const sansTest: string[] = []
  const dejaCherches = new Map<string, Promise<readonly string[] | undefined>>()
  let rechercheImpossible = false
  const citant = async (motif: string): Promise<readonly string[] | undefined> => {
    const recherche = dejaCherches.get(motif) ?? readTestsCitant(repo, motif)
    dejaCherches.set(motif, recherche)
    const trouves = await recherche
    if (!trouves) rechercheImpossible = true
    return trouves
  }
  for (const fichier of fichiers) {
    const propres = allege !== undefined && !estSensible(fichier, allege)
    const trouves = propres
      ? await testsPropres(repo, fichier, citant)
      : await testsQuiJugent(fichier, citant)
    if (rechercheImpossible || (propres && !trouves)) return undefined
    const jouables = (trouves ?? []).filter((chemin) => dossierDeTests(repo, chemin) !== undefined)
    if (jouables.length) jouables.forEach((chemin) => portee.add(chemin))
    else sansTest.push(fichier)
  }
  return { portee: [...portee], sansTest, allege: allege !== undefined }
}

/**
 * Les fichiers de test que la suite d'un projet dit rouges : une ligne « ROUGE », « FAIL » ou « FAILED », puis un
 * fichier qui existe. Rendu en simple code de sortie, un rouge envoyait chaque réparation chercher à l'aveugle.
 */
function rougesDeLaSuite(sortie: string, repo: string): string[] {
  const nommes = [
    ...sansSequencesAnsi(sortie).matchAll(/^\s*(?:ROUGE|FAIL|FAILED)\s+([^\s:]+)/gmu)
  ].map(([, fichier]) => fichier!)
  return [...new Set(nommes)].filter((fichier) => existsSync(join(repo, fichier)))
}

/** La suite déclarée par un dépôt sans vitest ; `undefined` s'il n'en déclare pas. */
async function suiteDuProjet(
  bus: AppCommandBus,
  repo: string,
  /** Les fichiers d'un lot de plan : ses tests ciblés suffisent, si le projet en déclare. */
  duLot?: readonly string[],
  arret?: AbortSignal
): Promise<VerificationAvantPublication | undefined> {
  if (declareVitest(repo) || !decideVerifyCommand(repo).allowed) return undefined
  const cibles =
    duLot &&
    (await testsCiblesDuProjet(
      bus,
      repo,
      duLot,
      undefined,
      (echec, sinon) => rougesDuLot({ bus, repo, fichiers: duLot, echec, sinon, arret }),
      arret
    ))
  if (cibles) return cibles
  const contenu = await contenuTeste(repo)
  const commande = suiteDejaVerte(contenu)
  if (commande) return { statut: 'vert', commande, testsJoues: 0, suiteDuProjet: true }
  const mesure = await chronometrer('suite du projet', () =>
    bus.mesurerAvecRapport(repo, [], join(repo, 'node_modules', '.bin'), arret, undefined, true)
  )
  if (!mesure.allowed)
    return { statut: 'non-verifie', raison: mesure.reason ?? 'suite du projet indisponible' }
  if (mesure.ok) {
    noterSuiteVerte(contenu, await contenuTeste(repo), mesure.command)
    return { statut: 'vert', commande: mesure.command, testsJoues: 0, suiteDuProjet: true }
  }
  if (mesure.exitCode === null) return verdictDUneCoupure(mesure)
  return {
    statut: 'echec',
    commande: mesure.command,
    detail: `code de sortie ${mesure.exitCode}`,
    testsEnEchec: rougesDeLaSuite(mesure.output, repo)
  }
}

/** `mesurerAvecRapport`, projet de tests par projet de tests (`web/`, racine…), puis réuni. */
async function mesurerParProjet(
  bus: AppCommandBus,
  racine: string,
  cible: readonly string[],
  /** Les paquets viennent de là : la copie comparée n'a pas toujours les siens. */
  depotDesPaquets: string,
  arret?: AbortSignal
): Promise<MesureVerifiee> {
  const mesures: MesureVerifiee[] = []
  for (const [dossier, chemins] of parDossierDeTests(racine, cible)) {
    const mesure = await bus.mesurerAvecRapport(
      join(racine, dossier),
      chemins,
      join(depotDesPaquets, dossier, 'node_modules', '.bin'),
      arret,
      undefined,
      true
    )
    mesures.push(
      dossier
        ? {
            ...mesure,
            command: `${mesure.command} (${dossier}/)`,
            ...(mesure.rougesAvantCoupure
              ? { rougesAvantCoupure: mesure.rougesAvantCoupure.map((f) => `${dossier}/${f}`) }
              : {})
          }
        : mesure
    )
  }
  return reunirLesMesures(mesures)
}

async function verifierLaPortee(
  bus: AppCommandBus,
  repo: string,
  fichiers: readonly string[],
  portee: readonly string[],
  arret?: AbortSignal
): Promise<VerificationAvantPublication> {
  const versRelatif = (chemin: string): string =>
    (isAbsolute(chemin) ? relative(repo, chemin) : chemin).split(sep).join('/')
  const fichierExiste = (chemin: string): boolean =>
    existsSync(isAbsolute(chemin) ? chemin : join(repo, chemin))
  const mesure = await chronometrer('tests concernés', () =>
    mesurerParProjet(bus, repo, portee, repo, arret)
  )
  if (!mesure.allowed) {
    return { statut: 'non-verifie', raison: mesure.reason ?? 'vérification indisponible' }
  }
  if (mesure.exitCode === null)
    return verdictDUneCoupure({
      ...mesure,
      // Une suite peut IMPRIMER une ligne de rapport sans échouer : seul un fichier qui existe est un nom.
      rougesAvantCoupure: mesure.rougesAvantCoupure?.map(versRelatif).filter(fichierExiste)
    })
  const rapport = echecsDuRapport(mesure.rapport, fichierExiste)
  if (mesure.ok) {
    // Un exit 0 sans test joué n'est pas un vert : rien n'a été mesuré.
    if (!rapport.concluant || rapport.testsJoues === 0) {
      return {
        statut: 'non-verifie',
        raison: rapport.raison ?? `aucun test joué par ${mesure.command}`
      }
    }
    return { statut: 'vert', commande: mesure.command, testsJoues: rapport.testsJoues }
  }
  // Un runner mort avant d'écrire son rapport (mémoire épuisée, configuration illisible) n'a jugé aucun
  // test : le dire « rouge » enverrait corriger un code que rien n'a testé, et sans reprise possible.
  if (!mesure.rapport) {
    return {
      statut: 'non-verifie',
      raison: `${mesure.command} : code ${mesure.exitCode}, aucun rapport de tests (${causeDeLArret(mesure.output)})`
    }
  }
  /*
   * ROUGE SOUS CHARGE, VERT SEUL — choix de l'utilisateur du 2026-10-01. Mesuré le même jour : dans
   * la portée de `src/main/index.ts` (1 555 tests), `moteur-perime-cablage.test.ts` échouait alors
   * qu'il passe seul, et aurait bloqué toute publication touchant `index.ts`. On rejoue UNE fois les
   * SEULES suites en échec, isolées : toutes vertes → on publie, et le rapport les NOMME ; une seule
   * encore rouge → on bloque en ne nommant que celles qui restent rouges. Ce n'est pas un réessai à
   * l'aveugle : la condition change (isolées), et le résultat est dit dans le panneau.
   */
  const brut = lectureBruteDuRapport(mesure.rapport)
  const suites = [...new Set((brut?.suitesEnEchec ?? []).map(versRelatif))]
  if (suites.length > 0 && suites.every((suite) => dossierDeTests(repo, suite) !== undefined)) {
    const seules = await chronometrer('suites rouges rejouées seules', () =>
      mesurerParProjet(bus, repo, suites, repo, arret)
    )
    if (seules.allowed && seules.exitCode !== null) {
      const rapportSeules = echecsDuRapport(seules.rapport, fichierExiste)
      if (seules.ok && rapportSeules.concluant && rapportSeules.testsJoues > 0) {
        return {
          statut: 'vert',
          commande: mesure.command,
          testsJoues: brut?.testsJoues ?? rapportSeules.testsJoues,
          instablesSousCharge: suites
        }
      }
      const encoreRouges = lectureBruteDuRapport(seules.rapport)?.suitesEnEchec.map(versRelatif)
      if (encoreRouges?.length) {
        const vertes = new Set(suitesVertesDuRapport(seules.rapport).map(versRelatif))
        const redevenuesVertes = suites.filter((suite) => vertes.has(suite))
        const instables = redevenuesVertes.length ? { instablesSousCharge: redevenuesVertes } : {}
        /*
         * UN ROUGE DÉJÀ PRÉSENT NE BLOQUE PLUS (2026-10-11, choix de l'utilisateur) : les
         * suites restées rouges sont rejouées sur le dernier commit, puis avec les fichiers du
         * tour, dans une copie propre. Seul un échec NOUVEAU, ou déjà là pour une AUTRE raison,
         * bloque (voir `comparaison-a-la-base.ts`).
         */
        const restees = [...new Set(encoreRouges)]
        const comparaison = await comparerALaBase({
          repo,
          fichiers,
          suites: restees,
          mesurer: async (racine, cible) => {
            const m = await chronometrer('comparaison à la base', () =>
              mesurerParProjet(bus, racine, cible, repo, arret)
            )
            return {
              lancee: m.allowed,
              ok: m.ok,
              exitCode: m.exitCode,
              rapport: m.rapport,
              ...(m.reason ? { raison: m.reason } : {})
            }
          }
        })
        if (comparaison.issue === 'aucun-rouge-du-tour') {
          return {
            statut: 'vert',
            commande: mesure.command,
            testsJoues: brut?.testsJoues ?? 0,
            ...instables,
            ...(comparaison.dejaRouges.length ? { dejaRouges: comparaison.dejaRouges } : {}),
            ...(comparaison.rougesDAilleurs.length
              ? { rougesDAilleurs: comparaison.rougesDAilleurs }
              : {})
          }
        }
        if (comparaison.issue === 'rouges-du-tour' || comparaison.issue === 'raisons-changees') {
          return {
            statut: 'echec',
            commande: mesure.command,
            detail: comparaison.detail,
            testsEnEchec: comparaison.suites,
            ...instables
          }
        }
        return {
          statut: 'echec',
          commande: mesure.command,
          detail:
            `${restees.length} suite(s) rouge(s), même rejouée(s) seule(s) — ` +
            `impossible de dire si le tour en est la cause : ${comparaison.raison}`,
          testsEnEchec: restees,
          ...instables
        }
      }
    }
  }
  // Identité d'un échec : `<fichier> > <nom> :: <empreinte>` (voir `RapportDeTests`).
  const testsEnEchec = [
    ...new Set([...rapport.echecs].map((echec) => versRelatif(echec.split(' > ')[0])))
  ]
  return {
    statut: 'echec',
    commande: mesure.command,
    // Un rapport non concluant (suite qui ne charge pas…) bloque AUSSI : rien n'a prouvé le vert.
    detail: rapport.concluant
      ? `${rapport.echecs.size} test(s) en échec`
      : `code de sortie ${mesure.exitCode}${rapport.raison ? ` — ${rapport.raison.slice(0, 200)}` : ''}`,
    testsEnEchec
  }
}

/**
 * Les suites dont au moins un test a réussi, sans échec. Le statut de la suite ne suffit pas : vitest dit
 * « passed » d'une suite dont tous les tests sont sautés, et rien n'y a été joué.
 * À n'appeler que sur un rapport déjà lu par `lectureBruteDuRapport`.
 */
function suitesVertesDuRapport(rapport: string | undefined): string[] {
  const { testResults } = JSON.parse(rapport ?? '{"testResults":[]}') as {
    testResults: { name: string; status?: string; assertionResults?: { status?: string }[] }[]
  }
  return testResults
    .filter((s) => s.status === 'passed' && s.assertionResults?.some((a) => a.status === 'passed'))
    .map((s) => s.name)
}

/** La borne totale d'un contrôle qui avance, en silences : 90 min pour 10, contre une suite qui bavarde sans fin. */
const SILENCES_DANS_LE_TOTAL = 9

/** La ligne d'erreur du runner, sinon sa dernière ligne : sans elle, un arrêt ne se diagnostique pas. */
function causeDeLArret(sortie: string): string {
  const lignes = sansSequencesAnsi(sortie)
    .split(/[\r\n]+/)
    .map((ligne) => ligne.trim())
    .filter(Boolean)
  const erreur = lignes.find((ligne) => /error:|out of memory/i.test(ligne))
  return (erreur ?? lignes.at(-1) ?? 'aucune sortie').slice(0, 200)
}

/** Plusieurs lancements en une seule mesure : un refus, un rouge ou une coupure les vaut tous. */
function reunirLesMesures(mesures: readonly MesureVerifiee[]): MesureVerifiee {
  if (mesures.length === 1) return mesures[0]
  const refus = mesures.find((m) => !m.allowed)
  if (refus) return refus
  if (mesures.length === 0) {
    return {
      allowed: false,
      reason: 'aucun projet de tests pour ces fichiers',
      ok: false,
      exitCode: null,
      command: '',
      output: '',
      parPortee: false
    }
  }
  const rapport = fusionnerRapportsVitest(mesures.map((m) => m.rapport))
  const coupee = mesures.some((m) => m.exitCode === null)
  // Un lancement mort sans rapport explique seul l'échec : la sortie des autres le noierait. Après une
  // coupure, elles restent toutes.
  const muettes = coupee ? [] : mesures.filter((m) => !m.ok && !m.rapport)
  // Un lancement coupé n'efface pas le rouge qu'un autre, allé au bout, a déjà établi.
  const rouges = coupee
    ? mesures.flatMap(
        (m) => m.rougesAvantCoupure ?? lectureBruteDuRapport(m.rapport)?.suitesEnEchec ?? []
      )
    : []
  const rougesAvantCoupure =
    rouges.length || mesures.some((m) => m.rougesAvantCoupure) ? rouges : undefined
  const coupure = mesures.find((m) => m.coupure)?.coupure
  return {
    allowed: true,
    // Un lot coupé au plafond rend la mesure entière coupée : aucun artefact n'est complet.
    ok: mesures.every((m) => m.ok),
    exitCode: coupee ? null : (mesures.find((m) => m.exitCode !== 0)?.exitCode ?? 0),
    command: `${mesures[0].command} (${mesures.length} lancements)`,
    output: (muettes.length ? muettes : mesures).map((m) => m.output).join('\n'),
    parPortee: mesures.every((m) => m.parPortee),
    ...(rapport ? { rapport } : {}),
    ...(rougesAvantCoupure ? { rougesAvantCoupure } : {}),
    ...(coupure ? { coupure } : {})
  }
}

/**
 * UNE MESURE QUI PORTE SON ARTEFACT — la sortie pour l'humain, le rapport pour la decision.
 *
 * Deux reporters a la fois (`default` + `json`), verifie hors modele le 2026-08-27 : la sortie
 * lisible survit ET le fichier JSON est ecrit. C'est ce qui permet de garder le message d'echec
 * rendu au modele sans faire dependre la DECISION d'un texte tronque et falsifiable.
 *
 * Le rapport est ecrit HORS du bureau isole : dedans, il deviendrait un fichier a publier.
 *
 * CONTRAINTE HARD INTACTE : le modele ne choisit toujours JAMAIS la commande. `decideRelatedVerify`
 * et `decideVerifyCommand` decident, l'argv est construit ici argument par argument, `shell: false`.
 */
export async function mesurerAvecRapport(
  bus: AppCommandBus,
  workspaceRoot: string,
  cible: readonly string[],
  /** Binaires du dépôt mesuré (voir `spawnVerify`) ; défaut : ceux du dossier du tour. */
  binDir?: string | readonly string[],
  /** Signal d'arrêt du tour : le Stop de l'utilisateur tue la mesure en cours. */
  signal?: AbortSignal,
  /** Bornes propres à l'appelant (suite de fin de plan), prises telles quelles ; défaut : `verifyTimeoutMs`. */
  plafond?: PlafondParSilence,
  /**
   * Contrôle d'arrière-plan, que personne n'attend : tant que la suite écrit, elle continue. Une durée
   * fixe coupait des suites saines dès que le poste était chargé, et l'envoi était refusé sans un rouge.
   */
  tantQuElleAvance = false
): Promise<MesureVerifiee> {
  /*
   * UN DOSSIER A NOM ALEATOIRE, PAS UN NOM DERIVE DU PID.
   *
   * La v2 ecrivait `autowin-verdict-<pid>-<compteur>.json` dans le dossier temporaire : un chemin
   * DEVINABLE, et un panel a prouve par execution qu'un test peut le reecrire pour fabriquer le
   * verdict. `mkdtempSync` ne FERME pas cette voie — le chemin reste publie sur l'argv du process
   * fils, donc lisible par tout descendant — mais il en releve le cout et supprime deux defauts
   * reels : la collision entre deux instances de bus dans le meme process (pid partage, compteur
   * par instance), et la substitution par un lien pose a l'avance sur un chemin previsible.
   */
  const dossierDeRapport = mkdtempSync(join(tmpdir(), 'autowin-verdict-'))
  const rapportVers = join(dossierDeRapport, 'rapport.json')
  /*
   * PAS DE VITEST, PAS DE RAPPORT — et donc pas de differentiel, donc le comportement d'AVANT.
   * Les drapeaux de rapport sont une notion vitest : les ajouter a un `test:unit` qui lance autre
   * chose fabrique un refus sur un projet sain (cinq tests l'ont prouve le 2026-08-27).
   */
  const drapeauxDeRapport = scriptVitestUnique(workspaceRoot)
    ? ['--reporter=default', '--reporter=json', `--outputFile=${rapportVers}`]
    : []
  // Bornes de l'appelant : longue suite que personne ne regarde. Coupée, elle doit nommer ce qui la retenait.
  const suiviVers = join(dossierDeRapport, 'suivi.txt')
  if (plafond && drapeauxDeRapport.length) {
    const suivi = join(dossierDeRapport, 'suivi.mjs')
    writeFileSync(suivi, sourceDuSuiviDesFichiers(suiviVers), 'utf8')
    drapeauxDeRapport.push(`--reporter=${suivi}`)
  }
  let argv: string[]
  let etiquette: string
  let parPortee = false
  let plafondMs = verifyTimeoutMs()
  const parPorteeDecision = cible.length
    ? decideRelatedVerify(workspaceRoot, cible)
    : { allowed: false as const, reason: 'aucune portée dérivable' }
  if (parPorteeDecision.allowed) {
    // Que des tests : `related` parcourrait tout le graphe d'imports pour retrouver ces mêmes fichiers.
    const queDesTests = cible.every(
      (c) => estUnFichierDeTest(c) && existsSync(join(workspaceRoot, c))
    )
    const commande = queDesTests
      ? ['vitest', 'run', ...parPorteeDecision.argv.slice(2, -1)]
      : parPorteeDecision.argv
    argv = [...commande, ...drapeauxDeRapport]
    etiquette = commande.join(' ')
    parPortee = true
    const longueur = argv.join(' ').length
    if (longueur > LIGNE_DE_COMMANDE_MAX) {
      const lanceur = join(dossierDeRapport, 'lanceur.mjs')
      writeFileSync(lanceur, sourceDuLanceurVitest(argv.slice(1)), 'utf8')
      argv = ['node', lanceur]
      etiquette = queDesTests
        ? `vitest run (${cible.length} chemins)`
        : `vitest related (${cible.length} chemins) --run`
      // Le plafond vise une suite qui ne finit jamais, pas une longue liste : il grandit avec elle.
      plafondMs *= Math.ceil(longueur / LIGNE_DE_COMMANDE_MAX)
    }
  } else {
    const globale = decideVerifyCommand(workspaceRoot)
    if (!globale.allowed) {
      return {
        allowed: false,
        reason: globale.reason,
        ok: false,
        exitCode: null,
        command: '',
        output: '',
        parPortee: false
      }
    }
    // `--` fait passer ce qui suit du script npm au runner. La cible n'est jamais interpolee.
    argv = drapeauxDeRapport.length
      ? [...globale.command.split(' '), '--', ...drapeauxDeRapport]
      : globale.command.split(' ')
    etiquette = globale.command
  }
  try {
    const issue = await bus.spawnVerify(
      argv,
      workspaceRoot,
      etiquette,
      undefined,
      signal,
      binDir,
      plafond ??
        (tantQuElleAvance
          ? { silenceMs: plafondMs, totalMs: plafondMs * SILENCES_DANS_LE_TOTAL }
          : plafondMs)
    )
    /*
     * PAS DE FICHIER = PAS DE DIFFERENTIEL. C'est exactement le cas du plafond de temps : le
     * process est tue, aucun rapport complet n'est ecrit. La v1 lisait alors la sortie PARTIELLE,
     * y trouvait des echecs deja emis, et publiait. Ici l'absence est un fait lisible.
     */
    /*
     * UNE EXECUTION COUPEE AU PLAFOND NE LIVRE AUCUN ARTEFACT — `exitCode === null` le dit.
     *
     * La v2 se reposait sur « pas de fichier = pas de differentiel », en supposant que seul vitest
     * pouvait creer ce fichier. Un panel a prouve le contraire par execution : un test peut ecrire
     * le rapport PUIS pendre jusqu'au plafond, et le seul fichier present a ce chemin est alors le
     * sien. Un plafond est deterministe et provocable ; on ne lit donc rien dans ce cas, quelle que
     * soit la presence du fichier.
     */
    const coupeAuPlafond = issue.exitCode === null
    const rapport =
      !coupeAuPlafond && existsSync(rapportVers) ? readFileSync(rapportVers, 'utf8') : undefined
    const enCours =
      coupeAuPlafond && existsSync(suiviVers)
        ? fichiersEnCours(readFileSync(suiviVers, 'utf8')).map((f) =>
            relative(workspaceRoot, f).split(sep).join('/')
          )
        : []
    return {
      ...issue,
      command: etiquette,
      parPortee,
      ...(rapport ? { rapport } : {}),
      ...(enCours.length ? { enCoursALaCoupure: enCours } : {})
    }
  } finally {
    try {
      supprimerArbre(dossierDeRapport)
    } catch {
      /* Un rapport qui traine dans le dossier temporaire ne change aucun verdict. */
    }
  }
}

/**
 * L'ETAT D'AVANT, MESURE — pas suppose.
 *
 * Rejoue la MEME verification sur les octets que le fichier portait AVANT l'edition, pour que le
 * verdict puisse distinguer un rouge IMPUTABLE d'un rouge deja present. Rend `undefined` des que
 * la mesure n'est pas fiable : `verdictDifferentiel` traite alors le cas comme non concluant, donc
 * comme un REFUS. Aucune branche d'ici ne peut ouvrir la publication par defaut.
 *
 * Les octets viennent de `runEditFile`, qui les a lus juste avant d'ecrire — jamais d'un `git show`
 * (qui supposerait un bureau propre, alors qu'ils sont REUTILISES) ni d'une reconstruction par
 * remplacement inverse.
 */
export async function baselineAvantEdition(
  bus: AppCommandBus,
  absolu: string,
  octetsAvant: Buffer,
  rejouer: () => Promise<MesureVerifiee>,
  commandeAttendue: string
): Promise<MesureVerifiee | undefined> {
  let octetsApres: Buffer
  try {
    octetsApres = readFileSync(absolu)
  } catch {
    return undefined
  }
  let mesure: MesureVerifiee | undefined
  try {
    writeFileSync(absolu, octetsAvant)
    const issue = await rejouer()
    // Une commande DIFFERENTE ne mesure pas la meme chose : ce n'est pas une baseline.
    if (issue.allowed && issue.command === commandeAttendue) mesure = issue
  } catch {
    mesure = undefined
  }
  /*
   * LA RESTAURATION NE PEUT PAS ECHOUER EN SILENCE. Un `finally` nu qui jette ecraserait
   * l'exception en cours et laisserait le bureau dans l'etat D'AVANT — donc publierait
   * l'ANNULATION de l'edition. On reessaie une fois, puis on REFUSE en le NOMMANT : un etat
   * incertain n'est jamais publiable.
   */
  if (!restaurer(absolu, octetsApres, bus.ecrireFichier)) {
    throw new Error(
      refusAvecIssue(
        'verification-indisponible',
        'état pré-édition non restauré après la mesure de baseline — rien n’est publié'
      )
    )
  }
  return mesure
}
