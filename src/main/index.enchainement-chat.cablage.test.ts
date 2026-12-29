import { describe, expect, it } from 'vitest'
import { sourceProcessPrincipal } from './app/source-process-principal.test-helpers'

/**
 * CÂBLAGE de l'enchaînement auto du CHAT dans `runPilotChat` (closure locale de index.ts, que
 * l'exécution ne peut pas atteindre). Le comportement lui-même — quels fichiers partent, lesquels
 * restent — est joué sur de vrais dépôts git dans chat-turn-publication.test.ts.
 *
 * (2026-09-26), l'interrupteur « Enchaînement auto » ne publiait QUE les tâches
 * d'agent : 1 commit sur 64 poussé tout seul en deux jours, tout le travail du chat attendait un clic.
 */
const source = sourceProcessPrincipal()
const pilote = source.slice(source.indexOf('const tourCompteDesReception: typeof lancerTour'))
const corps = pilote.slice(0, pilote.indexOf('startupRecoverableChatCalls'))

describe('enchaînement auto du chat — câblage de fin de tour', () => {
  it('photographie l arbre AVANT le tour, seulement quand l interrupteur est actif', () => {
    expect(corps).toMatch(
      /os\.autoCloseEnabled\(\)\s*\?\s*await photographierDebutDeTour\(dossierDuTour\(conversationId\)\)/
    )
    expect(corps.indexOf('photographierDebutDeTour(')).toBeLessThan(
      corps.indexOf('await lancerTour(...args)')
    )
  })

  it('publie seulement un tour réussi et non arrêté, sans faire attendre la réponse', () => {
    const apres = corps.slice(corps.indexOf('await lancerTour(...args)'))
    expect(apres).toMatch(/if \(debutPublication && resultat\.ok && !resultat\.cancelled\)/)
    // La promesse est gardée pour le bloc git de fin de tour, puis consommée par `void` : la
    // réponse n'attend ni la publication, ni ce bloc.
    expect(apres).toMatch(/const rapportDuTour = os\s*\.publishChatTurn\(/)
    expect(apres).toMatch(/void rapportDuTour\b/)
    expect(apres).toMatch(/void Promise\.all\(\[amontAuDebut, publicationDuTour\]\)/)
    expect(apres).not.toMatch(
      /await os\s*\.publishChatTurn\(|await (rapportDuTour|publicationDuTour)\b/
    )
    expect(apres).toContain('turnId: resultat.turnId')
  })

  // La condition elle-même est jouée dans git-apres-fil.test.ts ; ici, qu'elle reçoive
  // le VRAI rapport de la publication, et qu'aucun tour ne parte hors de sa décision.
  it('passe le rapport de publication à la décision /git, sans lancer de tour hors d elle', () => {
    const apres = corps.slice(corps.indexOf('.publishChatTurn('))
    // L'accord est relu APRÈS la publication (plusieurs minutes) : une interdiction de publier écrite
    // entre-temps par l'utilisateur retient aussi la passe.
    expect(apres).toMatch(
      /\.then\(\(rapport\) => \{\s*const \{[^}]*\brefus: retrait \} = autoriser\(\)\s*const decision = decisionGitApresFil\(\{/
    )
    expect(apres).toContain('accord: os.gitApresFilActif() && !retrait')
    expect(apres).toContain('rapport\n')
    // Un lot de plan est rendu au chef (`filDeLaPasse`), le fil d'origine suit, et un passage de
    // porte resté sur main local voyage avec la passe.
    expect(apres).toMatch(
      /if \(decision\.lancer\)\s*suiviGitApresFil\.file\?\.ajouter\(\s*filDeLaPasse\(\s*conversationId,[^;]*decision\.fichiers,\s*conversationId,\s*\{ commitsLocaux: decision\.commitsLocaux === true \}\s*\)/
    )
  })

  it('la passe pousse les commits restés sur main local, jugés au niveau du distant', () => {
    const debut = source.indexOf('suiviGitApresFil.file = new FileGitApresFil({')
    const bloc = source.slice(debut, source.indexOf('noterTravauxTentes', debut))
    // Le dossier d'un fil en copie est sa copie, à tête détachée : la branche, son amont et ses
    // commits publiés (le bandeau) vivent dans le dépôt de la copie.
    expect(source).toContain('os.conversations.get(fil)?.copieDuFil?.depot ?? dossierDuTour(fil)')
    expect(bloc).toContain('const depotDuFil = depotDeLaPasse(fil)')
    expect(bloc).toContain('lireAmont(await defaultGitRunner(), depotDeLaPasse(fil))')
    expect(bloc).toContain(
      'commitsPublies(await defaultGitRunner(), depotDeLaPasse(fil), depuis, fils)'
    )
    expect(bloc).toContain('lire: () => plageDesCommitsLocaux(depotDuFil, runGit)')
    // Pousser la branche emporte tous ses commits : chacun est rattaché à un fil qui peut publier.
    expect(bloc).toMatch(/classer: \(commit\) =>\s*classerCommitLocal\(commit, \{/)
    expect(bloc).toContain('planEnCoursDuFil(suiviDesPlans.coordinateur?.planDuFil(autre))')
    expect(bloc.match(/ouvrirCopieDesCommitsLocaux\(depot, plage\)/g)).toHaveLength(2)
    // Le dernier mot avant le push : une interdiction tombée pendant les contrôles retient l'envoi.
    expect(bloc).toMatch(
      /publierLesCommitsLocaux\(\{\s*repo: depotDuFil,\s*plage,\s*runGit: runGitTrace,\s*refusDePublication: \(\) => refusDePublication\(\) \?\? os\.envoiRetenu\(plage\.commits\)\s*\}\)/
    )
    expect(bloc).toContain('commitsLocaux: passe.commitsLocaux === true')
  })

  it('relit les travaux d’agents à chaque fin de run, sous le même accord (conv-1544)', () => {
    expect(source).toMatch(
      /os\.onFinDeRun\(\(runId\) => \{\s+balayerSansBruit\(\)\s+void renvoyerLeRun\(runId\)/u
    )
    // Renvoyer l'envoi raté d'un run publie aussi : mêmes accords que le balayage, avant toute lecture.
    expect(source).toMatch(
      /const renvoyerLeRun = async \(runId: string\): Promise<void> => \{\s+if \(!os\.autoCloseEnabled\(\) \|\| !os\.gitApresFilActif\(\)\) return\s+const fil = [^\n]+\s+if \(!fil \|\| !peutPorterLaPasse\(fil\)\) return/u
    )
    expect(source).toMatch(
      /const peutPorterLaPasse = \(fil: string\): boolean =>\s+!refusDuFil\(fil\) &&\s/u
    )
    const balayage = source.slice(source.indexOf('const balayerLesTravauxDAgents'))
    expect(balayage).toContain('if (!os.autoCloseEnabled() || !os.gitApresFilActif()) return')
    expect(balayage).toContain('dejaTentes: travauxTentes.lire()')
    expect(balayage).toMatch(/suiviGitApresFil\.file\?\.ajouterTravaux\(/)
  })

  it('remet en file, après le démarrage, les commits restés sur main local', () => {
    const debut = source.indexOf('const rattraperLesCommitsLocaux')
    expect(debut).toBeGreaterThan(-1)
    const bloc = source.slice(debut, source.indexOf('setTimeout(', debut))
    expect(bloc).toContain('if (!os.autoCloseEnabled() || !os.gitApresFilActif()) return')
    expect(bloc).toContain('plageDesCommitsLocaux(os.executionWorkspace, await defaultGitRunner())')
    expect(bloc).toMatch(/filDesCommitsLocaux\(plage\.commits, \{/)
    expect(bloc).toMatch(
      /suiviGitApresFil\.file\?\.ajouter\(\s*filDeLaPasse\(fil, suiviDesPlans\.coordinateur\?\.planDuFil\(fil\)\),\s*\[\],\s*fil,\s*\{ commitsLocaux: true \}\s*\)/
    )
    expect(source).toMatch(/setTimeout\(rattraperSansBruit, 60_000\)/)
  })

  it('range la passe /git dans la file, qui en lance une seule à la fois', () => {
    expect(source).toContain('suiviGitApresFil.file = new FileGitApresFil({')
    expect(source.match(/new FileGitApresFil\(/g)).toHaveLength(1)
    expect(source).not.toMatch(/runPrompt\([^)]*promptGitDuFil/)
  })

  // « je veux pas que ça envoie un message à ma place » — aucun tour dans la passe.
  it('la passe publie par l’app et le petit modèle, sans ouvrir de tour dans le fil', () => {
    const debut = source.indexOf('suiviGitApresFil.file = new FileGitApresFil({')
    const bloc = source.slice(debut, source.indexOf('noterTravauxTentes', debut))
    expect(bloc).toContain('publierSansTour(')
    expect(bloc).toContain('redigerUnCommit(charge, fil)')
    expect(bloc).not.toContain('runPrompt')
    expect(source).toContain('const redigerUnCommit = redacteurDeCommit(os)')
  })
})
