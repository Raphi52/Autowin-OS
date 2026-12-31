import { describe, expect, it } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'
import {
  affectations,
  analyser,
  appels,
  appelUnique,
  evaluer,
  lireLeCode,
  nomDe,
  option
} from '../app/structure-du-code.test-helpers'
import {
  NON_INTERACTIVE_ENV,
  claudeToolEvidenceKind,
  environnementAgent
} from '../providers/claude'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { backgroundSurvivalInvocationAsync } from '../runs/survivable-spawn'
import { evidenceSatisfiesTask } from '../orchestration/orchestrator'
import type { ExecutionEvidence } from '../providers/types'

/**
 * Régression du 2026-08-04, incident réel : « met toi à jour » (git stash avant self-update).
 *
 * L'agent a FAIT le travail — le stash existe dans le vrai dépôt, base 8aaa46d, contenant les
 * 7 fichiers de l'utilisateur — et le run est quand même revenu `failed`, avec un rapport disant
 * à l'utilisateur que rien n'avait probablement eu lieu.
 *
 * Cause : `evidenceSatisfiesTask` exige, pour toute tâche classée mutation, une preuve de kind
 * `mutation` ET une de kind `verification`. Or `claudeToolEvidenceKind` n'émettait `mutation` que
 * pour Edit/Write/MultiEdit/NotebookEdit. Une mutation faite par une COMMANDE (git stash, git
 * commit, un déplacement de fichier, un redémarrage de service) ne pouvait donc produire aucune
 * preuve de kind `mutation` : le gate était INSATISFIABLE par construction pour cette classe
 * entière de tâches. Échec garanti quoi que fasse l'agent.
 *
 * Ces tests fixent les deux moitiés du contrat : la classification d'une mutation d'état, et le
 * fait qu'un oracle d'état suffit à la vérifier QUAND la mutation est elle-même un état (pas une
 * édition de code — là un vrai test reste exigé).
 */

const ev = (
  kind: ExecutionEvidence['kind'],
  command: string,
  extra: Partial<ExecutionEvidence> = {}
): ExecutionEvidence =>
  ({
    type: 'Bash',
    kind,
    status: 'completed',
    ok: true,
    summary: command,
    command,
    ...extra
  }) as ExecutionEvidence

describe('classification des mutations faites par commande', () => {
  it('classe git stash comme une mutation, pas comme une inspection', () => {
    expect(
      claudeToolEvidenceKind('Bash', 'git -C "C:/Travail/Autowin OS" stash push -u -m wip')
    ).toBe('mutation')
  })

  it.each([
    'git commit -m "wip"',
    'git checkout -- .',
    'git reset --hard origin/main',
    'git stash pop',
    'git worktree add ../wt HEAD',
    'mv src/a.ts src/b.ts',
    'rm -rf out'
  ])('classe %s comme une mutation', (command) => {
    expect(claudeToolEvidenceKind('Bash', command)).toBe('mutation')
  })

  it.each([
    'git status --porcelain',
    'git stash list',
    'git diff --exit-code',
    'git rev-parse HEAD'
  ])(
    'laisse %s en inspection — un oracle d’état n’est PAS une vérification universelle',
    (command) => {
      // Choix de conception : si `git status` valait `verification` partout, une édition de code
      // pourrait se « vérifier » par un git status. La promotion en preuve est décidée par
      // evidenceSatisfiesTask, qui sait si la mutation est un ÉTAT ou des FICHIERS.
      expect(claudeToolEvidenceKind('Bash', command)).toBe('inspection')
    }
  )

  it('ne promeut PAS une lecture de fichier en preuve', () => {
    expect(claudeToolEvidenceKind('Bash', 'rg "TODO" src')).toBe('inspection')
    expect(claudeToolEvidenceKind('Bash', 'cat package.json')).toBe('inspection')
  })

  it('garde git stash list distinct de git stash (le sous-verbe compte)', () => {
    expect(claudeToolEvidenceKind('Bash', 'git stash')).toBe('mutation')
    expect(claudeToolEvidenceKind('Bash', 'git stash list')).toBe('inspection')
    expect(claudeToolEvidenceKind('Bash', 'git stash show --stat')).toBe('inspection')
  })

  it('laisse Edit rester une mutation et un test rester une vérification', () => {
    expect(claudeToolEvidenceKind('Edit', 'src/a.ts')).toBe('mutation')
    expect(claudeToolEvidenceKind('Bash', 'npm run test')).toBe('verification')
  })
})

describe('un gate satisfiable pour une mutation d’état', () => {
  const task = 'mets le dépôt de côté en stash avant la mise à jour'

  it('accepte un oracle d’état quand la mutation EST un état — le cas de l’incident', () => {
    const evidence = [
      ev('mutation', 'git -C "C:/Travail/Autowin OS" stash push -u -m autowin-pre-update'),
      ev('inspection', 'git -C "C:/Travail/Autowin OS" status --porcelain')
    ]
    expect(evidenceSatisfiesTask(task, evidence)).toBe(true)
  })

  it('refuse toujours une mutation sans aucune vérification', () => {
    const evidence = [ev('mutation', 'git stash push -u')]
    expect(evidenceSatisfiesTask(task, evidence)).toBe(false)
  })

  it('refuse une inspection déguisée en preuve', () => {
    const evidence = [ev('mutation', 'git stash push -u'), ev('inspection', 'cat README.md')]
    expect(evidenceSatisfiesTask(task, evidence)).toBe(false)
  })

  it('EXIGE encore un vrai test quand la mutation touche des FICHIERS', () => {
    const fileEdit = ev('mutation', '', { type: 'Edit', path: 'src/a.ts', command: undefined })
    const gitOracle = ev('inspection', 'git status --porcelain')
    // Un git status n'atteste pas qu'une édition de code est correcte : la strictesse reste.
    expect(evidenceSatisfiesTask('corrige le bug dans src/a.ts', [fileEdit, gitOracle])).toBe(false)
    const realTest = ev('verification', 'npm run test')
    expect(evidenceSatisfiesTask('corrige le bug dans src/a.ts', [fileEdit, realTest])).toBe(true)
  })

  it('ne demande aucune preuve à une tâche de lecture seule', () => {
    expect(evidenceSatisfiesTask('analyse le dépôt', [])).toBe(true)
  })
})

/**
 * Exploits TROUVÉS PAR L'AUDIT du 2026-08-04 sur ce même correctif, et refermés.
 * Chacun est ici pour ne pas revenir : ils sont passés une fois.
 */
describe('le gate ne peut pas se prouver tout seul', () => {
  const task = 'mets le dépôt de côté en stash'

  it('une commande unique ne vaut PAS à la fois mutation et oracle', () => {
    // `echo "git status" > f` matchait les DEUX motifs : redirection (mutation) et littéral
    // « git status » cité en argument (oracle). Un echo bidon fermait donc le gate.
    const auto = ev('mutation', 'echo "git status" > f.txt')
    expect(evidenceSatisfiesTask(task, [auto])).toBe(false)
  })

  it('exige un oracle DISTINCT de la mutation, pas la même preuve comptée deux fois', () => {
    const mutation = ev('mutation', 'git stash push -u')
    expect(evidenceSatisfiesTask(task, [mutation])).toBe(false)
    expect(evidenceSatisfiesTask(task, [mutation, ev('inspection', 'git status')])).toBe(true)
  })

  it('ne prend plus un nom de commande CITÉ pour un constat', () => {
    expect(claudeToolEvidenceKind('Bash', 'printf "git log"')).toBe('inspection')
    expect(claudeToolEvidenceKind('Bash', 'echo "git status" > f.txt')).toBe('mutation')
  })

  it('ne classe plus une LISTE en mutation (git tag nu ne mute rien)', () => {
    expect(claudeToolEvidenceKind('Bash', 'git tag')).toBe('inspection')
    expect(claudeToolEvidenceKind('Bash', 'git tag --list')).toBe('inspection')
    // Créer un tag reste bien une mutation.
    expect(claudeToolEvidenceKind('Bash', 'git tag v1.2.3')).toBe('mutation')
  })
})

/**
 * Le besoin d'origine — et le commentaire d'`evidence-vocabulary.ts` — nommaient « un redémarrage
 * de service » parmi les mutations débloquées. C'était FAUX : le vocabulaire était purement git,
 * donc `Restart-Service` restait `inspection` et le gate restait insatisfiable pour cette famille.
 * L'audit du 2026-08-04 l'a relevé comme une sur-revendication. Les deux côtés sont désormais
 * symétriques : une mutation d'état non-git a un oracle d'état non-git.
 */
describe('les mutations d’état NON-git satisfont aussi le gate', () => {
  it.each([
    ['Restart-Service ContosoSvc', 'Get-Service ContosoSvc'],
    ['systemctl restart nginx', 'systemctl status nginx'],
    ['docker compose up -d', 'docker ps -a'],
    ['dotnet publish -o out', 'Test-Path out'],
    ['dotnet ef database update', 'dotnet ef migrations list'],
    ['Rename-Item a.txt b.txt', 'Test-Path b.txt'],
    ['pip install foo', 'Get-Item foo']
  ])('« %s » se prouve par « %s »', (mutation, oracle) => {
    expect(claudeToolEvidenceKind('Bash', mutation)).toBe('mutation')
    expect(claudeToolEvidenceKind('Bash', oracle)).toBe('inspection')
    expect(
      evidenceSatisfiesTask('redémarre le service et prouve qu’il tourne', [
        ev('mutation', mutation),
        ev('inspection', oracle)
      ])
    ).toBe(true)
  })

  it('ne prend PAS une lecture de conteneur ou de service pour une mutation', () => {
    for (const lecture of ['docker ps', 'docker inspect x', 'Get-Service', 'sc query ContosoSvc']) {
      expect(claudeToolEvidenceKind('Bash', lecture)).toBe('inspection')
    }
  })

  it('une mutation non-git SEULE ne suffit toujours pas', () => {
    expect(
      evidenceSatisfiesTask('redémarre le service', [ev('mutation', 'Restart-Service ContosoSvc')])
    ).toBe(false)
  })
})

/**
 * TROISIÈME cycle d'audit. Les deux premiers avaient corrigé des VALEURS ; celui-ci a montré que la
 * MÉTHODE était en cause — une regex qui cherche le verbe n'importe où dans la chaîne ne distingue
 * pas un littéral cité d'une commande exécutée. Le classement se fait désormais par SEGMENT et par
 * PREMIER TOKEN. Ces cas figent les quatre familles trouvées.
 */
describe('un littéral cité n’est pas une commande exécutée', () => {
  it.each([
    'rg "Restart-Service" src',
    'grep -rn "Remove-Item" .',
    'rg "npm install" README.md',
    'cat notes.md',
    'printf "git log"',
    'echo "Restart-Service ContosoSvc"'
  ])('« %s » est une LECTURE, pas une mutation', (command) => {
    expect(claudeToolEvidenceKind('Bash', command)).toBe('inspection')
  })

  it('deux lectures ne peuvent PAS fermer un gate de mutation', () => {
    // Le bypass exact du 3e audit : `rg "Restart-Service" src` était classé mutation, donc un agent
    // en lecture seule satisfaisait un gate de mutation avec deux commandes qui ne changent rien.
    expect(
      evidenceSatisfiesTask('redémarre le service', [
        ev('mutation', 'rg "Restart-Service" src'),
        ev('inspection', 'git status --porcelain')
      ])
    ).toBe(false)
  })
})

describe('la commande est reconnue quelle que soit sa forme d’appel', () => {
  it.each([
    'git stash push -u',
    '  git stash push -u',
    '\tgit stash push -u',
    'sudo git stash push -u',
    'env FOO=1 git stash push -u',
    'pwsh -c "git stash push -u"',
    "bash -c 'git stash push -u'",
    'git -C "C:/Travail/Autowin OS" stash push -u -m wip'
  ])('« %s » reste une mutation', (command) => {
    expect(claudeToolEvidenceKind('Bash', command)).toBe('mutation')
  })
})

describe('les mutations voisines ne sont plus invisibles', () => {
  it.each([
    ['Stop-Process -Name node -Force', 'Get-Process node'],
    ['taskkill /F /IM node.exe', 'Get-Process node'],
    ['curl -o a.zip http://x', 'Test-Path a.zip'],
    ['yarn add lodash', 'Test-Path node_modules'],
    ['docker rmi img', 'docker images'],
    ['cat a >> b', 'Get-Content b'],
    ['del f.txt', 'Test-Path f.txt'],
    ['reg add HKCU\\X /v Y /d 1 /f', 'Get-ItemProperty HKCU:\\X']
  ])('« %s » est une mutation, prouvable par « %s »', (mutation, oracle) => {
    expect(claudeToolEvidenceKind('Bash', mutation)).toBe('mutation')
    expect(
      evidenceSatisfiesTask('change l’état et prouve-le', [
        ev('mutation', mutation),
        ev('inspection', oracle)
      ])
    ).toBe(true)
  })

  it('une lecture d’état correspondante ne devient pas une mutation', () => {
    for (const read of ['Get-Process', 'docker images', 'Test-Path f.txt', 'curl http://x']) {
      expect(claudeToolEvidenceKind('Bash', read)).toBe('inspection')
    }
  })
})

describe('le shell du chat — connaissance conservée après l’ouverture du 2026-08-26', () => {
  /**
   * Les trois tests qui gardaient `CHAT_READ_ONLY_SHELL` (périmètres sans `--output`, sans réseau,
   * `git status` conservé) sont RETIRÉS avec la constante : leur prémisse — le chat n'a qu'un shell
   * borné par préfixes — a été abrogée par décision utilisateur ("Tout ouvrir : Bash + Write +
   * Edit"). Les garder verts sur une constante que plus aucune branche n'utilise aurait été un
   * faux-vert : « ça a l'air branché, ça ne l'est pas ».
   *
   * Ce qui SURVIT ici est ce qui protège encore un processus réel : l'environnement non interactif,
   * appliqué au fils, indépendant de l'interprétation des règles par le CLI.
   */
  it('neutralise pager, visualiseur d’aide et invites au niveau du processus fils', () => {
    // `git status --help` respecte le périmètre autorisé et pourtant LANCE un visualiseur. Cette
    // défense agit sur l'environnement du fils, donc elle tient quelle que soit la façon dont le
    // CLI interprète ses règles — propriété que je n'ai PAS pu établir.
    expect(NON_INTERACTIVE_ENV.GIT_PAGER).toBe('cat')
    expect(NON_INTERACTIVE_ENV.PAGER).toBe('cat')
    expect(NON_INTERACTIVE_ENV.GIT_TERMINAL_PROMPT).toBe('0')
    expect(NON_INTERACTIVE_ENV.GIT_ASKPASS).toBeTruthy()
    // Git Credential Manager est un processus SEPARE a fenetre GUI : il ignore les deux variables
    // ci-dessus. Sans ces deux reglages, un `git push` d'un run attend une fenetre que personne ne
    // relie au fil (2026-09-01 : trois invites, run bloque, zero log).
    expect(NON_INTERACTIVE_ENV.GCM_INTERACTIVE).toBe('never')
    expect(NON_INTERACTIVE_ENV.GIT_CONFIG_COUNT).toBe('2')
    expect(NON_INTERACTIVE_ENV.GIT_CONFIG_KEY_1).toBe('credential.interactive')
    expect(NON_INTERACTIVE_ENV.GIT_CONFIG_VALUE_1).toBe('false')
    // `--help` retombe sur `man`, absent sous Windows : échec propre au lieu d'un navigateur.
    expect(NON_INTERACTIVE_ENV.GIT_CONFIG_VALUE_0).toBe('man')
  })

  /** Le premier élément de l'environnement EST l'hérité, nu ou réglé pour le compte ; rien d'autre. */
  const partDeLEnvHerite = (code: ts.Node): boolean => {
    const base = appelUnique(code, 'environnementAgent').arguments![0]!
    const premier = ts.isObjectLiteralExpression(base) ? base.properties[0] : undefined
    if (!premier || !ts.isSpreadAssignment(premier)) return false
    const { expression } = premier
    const depart =
      ts.isCallExpression(expression) && nomDe(expression.expression) === 'withClaudeAccountEnv'
        ? expression.arguments[0]!
        : expression
    return nomDe(depart) === 'process.env'
  }

  it.each([
    ['nu', '...process.env,'],
    ['normalisé par le compte', '...withClaudeAccountEnv(process.env),'],
    ['normalisé, appel coupé', '...withClaudeAccountEnv(\n  process.env,\n  compte()\n),'],
    ['après un commentaire', '// le compte\n...withClaudeAccountEnv(\n  process.env\n),']
  ])('accepte l’environnement hérité comme départ : %s', (_cas, depart) => {
    expect(partDeLEnvHerite(analyser(`envDuTour = environnementAgent(\n{\n${depart}\n})`))).toBe(
      true
    )
  })

  it.each([
    ['vide', '...{},'],
    ['un autre objet', '...autreEnv,'],
    ['une seule variable de l’environnement', '...process.env.CLAUDE,'],
    ['le compte sur un autre objet', '...withClaudeAccountEnv(\n  autreEnv,\n  process.env\n),'],
    ['le compte sur une seule variable', '...withClaudeAccountEnv(\n  process.env.CLAUDE\n),'],
    ['une autre fonction', '...sansChemin(\n  process.env\n),'],
    ['l’hérité après autre chose', '...autreEnv,\n...process.env,']
  ])('refuse tout autre départ : %s', (_cas, depart) => {
    expect(partDeLEnvHerite(analyser(`envDuTour = environnementAgent(\n{\n${depart}\n})`))).toBe(
      false
    )
  })

  it('applique réellement cet environnement au spawn (pas une constante morte)', () => {
    const claude = lireLeCode('src/main/providers/claude.ts')
    // (a) l'env hérité est la BASE — sinon le fils perd PATH et consorts.
    expect(partDeLEnvHerite(claude)).toBe(true)
    // (b) le lancement reçoit cet environnement, ou celui du relais, qui en dérive.
    const calcule = affectations(claude, 'envDuTour')
    expect(calcule.map((a) => a.right)).toEqual([appelUnique(claude, 'environnementAgent')])
    const remis = appels(claude, 'spawn')
      .filter((lancement) => nomDe(lancement.arguments![0]!) === 'invocation.bin')
      .map((lancement) => option(lancement, 'env'))
    expect(remis.length).toBeGreaterThan(0)
    for (const env of remis) {
      const recu = (invocation: object): unknown =>
        evaluer(env as ts.Expression, { invocation, envDuTour: 'du tour' })
      expect(recu({})).toBe('du tour')
      expect(recu({ env: 'du relais' })).toBe('du relais')
    }
  })

  it('ni l’environnement hérité ni celui du run ne rouvrent un pager ou une invite', () => {
    const rouvert = Object.fromEntries(Object.keys(NON_INTERACTIVE_ENV).map((nom) => [nom, 'less']))
    const env = environnementAgent({ PATH: 'x', ...rouvert }, { DU_RUN: '1', ...rouvert })
    expect(env).toMatchObject({ PATH: 'x', DU_RUN: '1', ...NON_INTERACTIVE_ENV })
  })

  it('le relais Windows garde cet environnement, plus son seul drapeau de lancement', async () => {
    const racine = mkdtempSync(join(tmpdir(), 'relais-env-'))
    try {
      const { env } = await backgroundSurvivalInvocationAsync(
        'claude.exe',
        [],
        racine,
        join(racine, 'agent.jsonl'),
        '',
        'win32',
        undefined,
        { ...NON_INTERACTIVE_ENV }
      )
      expect(env).toEqual({ ...NON_INTERACTIVE_ENV, ELECTRON_RUN_AS_NODE: '1' })
    } finally {
      supprimerArbre(racine)
    }
  })
})

/**
 * BOUCLE MESURÉE le 2026-09-03 (`run-004c4179e077-1`) — un run tué par sa propre preuve.
 *
 * Déroulé lu dans `.autowin-data/autowin-os/causal-trace/conv-15.jsonl` : la phase `build` a fait le
 * travail et lancé ses tests avec succès (`EXIT_CODE=0`, séquences 189, 191, 203). Le contrôle final
 * a pourtant bloqué CINQ fois d'affilée sur le même reproche — « Promis mais pas fait : "Tests
 * demandes executes avec un code de sortie 0" » — et relancé `build` 4 à 20 ms après chaque refus,
 * jusqu'à ce que le plafond d'agents du régime (5) refuse le 6ᵉ lancement. Run rouge, budget brûlé,
 * travail pourtant fait.
 *
 * CAUSE : `tokensOf` préfixe tout segment redirigé par `__redirection__`. Ce marqueur prend la place
 * du VERBE, donc la table `VERIFYING` — indexée sur `tokens[0]` — ne voit plus jamais `vitest` ni
 * `npx`. La précédence « verification > mutation » que `classifyShellCommand` documente était donc
 * inatteignable dès qu'une sortie était redirigée. La preuve était classée `mutation`, et
 * `rootRequirementChecks` ne coche sa case QUE sur un `kind === 'verification'` : case
 * insatisfaisable par construction, exactement la pathologie déjà refermée ici pour les mutations
 * par commande le 2026-08-04.
 *
 * Ce qui rend le défaut systémique : rediriger une sortie longue vers un fichier est la consigne
 * donnée aux agents. Suivre la consigne rendait sa propre preuve invisible au gate.
 */
describe('une preuve de test redirigée vers un fichier reste une VÉRIFICATION', () => {
  // La commande EXACTE de l'incident, recopiée depuis la trace (séquence 189).
  const commandeIncident =
    'cd /e/GIT/Autowin-OS && npx vitest run src/main/task-manager/watchdog-suppression.test.ts ' +
    '--reporter=basic > "/e/AutoWin Temp/preuve-abort-2026-09-03/01-depot-reel-baseline.log" 2>&1; ' +
    'echo "EXIT_CODE=$?"'

  it('classe en verification la commande qui a tué le run', () => {
    expect(claudeToolEvidenceKind('Bash', commandeIncident)).toBe('verification')
  })

  it.each([
    'npx vitest run a.test.ts > out.log',
    'npm test >> journal.txt 2>&1',
    'pytest -q > /tmp/p.log',
    'dotnet test > out.txt'
  ])('reconnaît le verbe de test derrière la redirection : %s', (commande) => {
    expect(claudeToolEvidenceKind('Bash', commande)).toBe('verification')
  })

  /**
   * LA FRONTIÈRE — sans elle, la correction serait un trou : une écriture qui ne lance aucun test
   * doit rester une mutation, redirection ou pas. Ces trois cas passaient AVANT le correctif et
   * doivent continuer à passer, sinon `evidenceSatisfiesTask` accepterait un `echo` pour un oracle.
   */
  it.each([
    'echo "git status" > f.txt',
    'git stash push -u > sortie.txt',
    'cat src/a.ts > copie.ts'
  ])('laisse en mutation une écriture sans verbe de test : %s', (commande) => {
    expect(claudeToolEvidenceKind('Bash', commande)).toBe('mutation')
  })
})

/**
 * BOUCLE MESURÉE le 2026-10-30 (`run-acf5f351f041-1`) — même pathologie que,
 * autre langage. Le lot d'un dépôt Python exigeait « tests verts » ; ses tests se lancent par
 * `python tools/tests.py` (code 0, 898 OK, relancés à chaque passage). Le contrôle final a
 * pourtant refusé CINQ fois « Promis mais pas fait : "Tests demandes executes avec un code de
 * sortie 0" ».
 *
 * CAUSE : la table `VERIFYING` ne connaissait aucun interpréteur Python. `python` n'y figurant
 * pas, `python tools/tests.py` — et même `python -m pytest` — ressortait en `inspection`, et
 * `rootRequirementChecks` ne coche la case « tests » que sur un `verification` : case
 * insatisfaisable pour tout dépôt dont l'oracle est un script Python.
 */
describe('un test lancé par l’interpréteur Python est une VÉRIFICATION', () => {
  it.each([
    'python tools/tests.py',
    'cd "/d/Sources/MonProjet" && python tools/tests.py > /tmp/t.log 2>&1; echo "EXIT_TESTS=$?"',
    'python3 tests/test_peche.py',
    'py -3 tools/tests.py',
    'python -I tools/run_tests.py',
    'python -m pytest -q',
    'python -m unittest discover'
  ])('reconnaît le test : %s', (commande) => {
    expect(claudeToolEvidenceKind('Bash', commande)).toBe('verification')
  })

  /** LA FRONTIÈRE : un script Python quelconque n'est pas un oracle de test. */
  it.each([
    'python tools/build.py',
    `python -c "print('tests ok')"`,
    'python -m pip install lupa',
    'python scripts/latest.py'
  ])('ne prend pas pour un test : %s', (commande) => {
    expect(claudeToolEvidenceKind('Bash', commande)).not.toBe('verification')
  })
})

/**
 * BOUCLE MESURÉE le 2026-11-02 (`run-28ab6e5034bd-1`) — même pathologie, troisième
 * langage. Le lot « clics du bureau caché » prouvait son correctif par
 * `powershell -NoProfile -File scripts/hdesk-act.wpf.test.ps1` (code 0, et code 1 sans le
 * correctif). Le contrôle final a pourtant refusé TROIS fois « Promis mais pas fait : "Tests
 * demandes executes avec un code de sortie 0" ».
 *
 * CAUSE : `VERIFYING` ne connaissait aucun lanceur PowerShell. Le verbe `powershell` n'y figurant
 * pas, un script `*.test.ps1` — la convention des tests de `scripts/` — ressortait en `inspection`.
 */
describe('un test PowerShell lancé par fichier est une VÉRIFICATION', () => {
  it.each([
    'powershell -NoProfile -File scripts/hdesk-act.wpf.test.ps1',
    'powershell -NoProfile -ExecutionPolicy Bypass -File scripts/hdesk-act.echelle.test.ps1 > /tmp/t.log 2>&1; echo "EXIT=$?"',
    'pwsh -File scripts\\hdesk-act.wpf.test.ps1 -Dossier D:\\Temp\\reinj',
    'powershell.exe -File "D:/Sources/AutoWinOS/scripts/hdesk-act.wpf.test.ps1"',
    'pwsh -NoLogo scripts/a.Tests.ps1'
  ])('reconnaît le test : %s', (commande) => {
    expect(claudeToolEvidenceKind('Bash', commande)).toBe('verification')
  })

  /** LA FRONTIÈRE : un script PowerShell quelconque n'est pas un oracle de test. */
  it.each([
    'powershell -NoProfile -File scripts/hdesk-lancer.ps1 -Id x',
    'powershell -NoProfile -File scripts/hdesk-act.ps1 -Travail test',
    'pwsh -File scripts/latest.ps1',
    'powershell -NoProfile -File scripts/test-data.ps1.bak'
  ])('ne prend pas pour un test : %s', (commande) => {
    expect(claudeToolEvidenceKind('Bash', commande)).not.toBe('verification')
  })
})

/**
 * RUN ROUGE MESURÉ le 2026-11-13 (`run-911bf4e53e97-1`) — même pathologie, quatrième lanceur. Un
 * lot Roblox prouvait son travail par `lune run scripts/roblox-bancs` (55 bancs, code 0, et code 1
 * sur le défaut réinjecté). Le contrôle final a pourtant refusé « Échec déjà déclaré », sans même
 * appeler le juge : sur 136 preuves du passage, AUCUNE n'était une `verification`.
 *
 * CAUSE : `VERIFYING` ne connaissait pas Lune, le lanceur Luau des bancs Roblox. Le verbe `lune`
 * n'y figurant pas, un banc ressortait en `inspection` (ou en `mutation` si sa sortie était
 * redirigée), et `evidenceSatisfiesTask` rendait faux pour tout lot dont l'oracle est un banc Lune.
 */
describe('un banc lancé par Lune est une VÉRIFICATION', () => {
  it.each([
    'lune run scripts/roblox-bancs',
    'cd /d/MesJeux && lune run scripts/roblox-bancs > /tmp/bancs4.txt 2>&1; echo "code=$?"',
    'lune run jeux/MonJeu/bancs/accueil jeux/MonJeu --detail',
    'lune.exe run scripts\\roblox-bancs.luau',
    'lune run src/partage/Carte.test.luau'
  ])('reconnaît le banc : %s', (commande) => {
    expect(claudeToolEvidenceKind('Bash', commande)).toBe('verification')
  })

  /** LA FRONTIÈRE : un script Lune quelconque peut écrire sans rien prouver. */
  it.each([
    'lune run scripts/roblox-nouveau-jeu MonJeu',
    'lune run .tmp-lot1/t_player.luau',
    'lune run scripts/latest.luau',
    'lune setup'
  ])('ne prend pas pour un banc : %s', (commande) => {
    expect(claudeToolEvidenceKind('Bash', commande)).not.toBe('verification')
  })

  it('un lot qui édite du Luau et passe ses bancs Lune satisfait le contrôle final', () => {
    const tache = 'refais l’accueil dans src/client/Menus/Accueil.luau'
    const edition = ev('mutation', '', {
      type: 'Write',
      path: 'src/client/Menus/Accueil.luau',
      command: undefined
    })
    const bancs = 'lune run scripts/roblox-bancs > /tmp/bancs4.txt 2>&1; echo "code=$?"'
    const preuve = ev(claudeToolEvidenceKind('Bash', bancs), bancs)
    expect(evidenceSatisfiesTask(tache, [edition, preuve])).toBe(true)
  })
})

/**
 * RUN ROUGE MESURÉ le 2026-12-18 (conv-2751) — même pathologie, cinquième lanceur. Un lot d'un
 * dépôt .NET de l'utilisateur prouvait son correctif par ses bancs, programmes console lancés
 * directement (`tests/FacturesCheck/bin/Debug/net10.0-windows/FacturesCheck.exe volume`, code 0),
 * précédés de `timeout 1500`. Le contrôle final a pourtant refusé « Échec déjà déclaré ; Promis
 * mais pas fait : "Tests demandes executes avec un code de sortie 0" » : sur 123 preuves, AUCUNE
 * n'était une `verification`.
 *
 * CAUSE : `VERIFYING` n'indexe que des verbes connus ; un banc compilé n'a pas de verbe commun, son
 * NOM le dit (`…Check.exe`, `….Tests.exe`). Et `timeout <durée>` n'était pas retiré comme lanceur.
 */
describe('un banc .NET lancé en exe est une VÉRIFICATION', () => {
  it.each([
    // Forme exacte des commandes du run, noms remplacés.
    'cd "D:/Sources/copies/run-1" && timeout 1500 tests/FacturesCheck/bin/Debug/net10.0-windows/FacturesCheck.exe comparer > "$TEMP/lot10-avant.txt" 2>&1; echo "comparer exit=$?"',
    'cd "D:/Sources/copies/run-1" && timeout 5400 tests/FacturesCheck/bin/Debug/net10.0-windows/FacturesCheck.exe volume > "$TEMP/lot10-complet.txt" 2>&1; echo "exit=$?" >> "$TEMP/lot10-complet.txt"',
    // Le même banc dans un sous-shell.
    'cd "D:/x" && (timeout 1500 tests/FacturesCheck/bin/Debug/net10.0-windows/FacturesCheck.exe comparer > "$TEMP/k.txt" 2>&1; echo "exit=$?" >> "$TEMP/k.txt")',
    'tests/DossierCheck/bin/Debug/net10.0-windows/DossierCheck.exe',
    '.\\tests\\DossierCheck\\bin\\Debug\\net10.0-windows\\DossierCheck.exe',
    'timeout -k 10 600 ./bin/MonApp.Tests.exe --filtre Factures',
    '"C:/Sources/Projet/tests/Mon_Banc/bin/Mon_Banc.exe"'
  ])('reconnaît le banc : %s', (commande) => {
    expect(claudeToolEvidenceKind('Bash', commande)).toBe('verification')
  })

  /** LA FRONTIÈRE : un exécutable quelconque peut écrire sans rien prouver. */
  it.each([
    'bin/Debug/net10.0-windows/MonApp.exe',
    'timeout 300 "$TEMP/lot10-outil/bin/Debug/net10.0/Chrono.exe" 42 A001',
    'tools/latest.exe --version',
    'contest.exe',
    'timeout /t 5',
    'cat tests/FacturesCheck/Program.cs'
  ])('ne prend pas pour un banc : %s', (commande) => {
    expect(claudeToolEvidenceKind('Bash', commande)).not.toBe('verification')
  })

  it('un lot qui édite du C# et passe son banc exe satisfait le contrôle final', () => {
    const tache = 'rends rapide Serveur/Lectures/LectureFactures.cs et rejoue le banc volume'
    const edition = ev('mutation', '', {
      type: 'Edit',
      path: 'Serveur/Lectures/LectureFactures.cs',
      command: undefined
    })
    const banc =
      'timeout 5400 tests/FacturesCheck/bin/Debug/net10.0-windows/FacturesCheck.exe volume > "$TEMP/v.txt" 2>&1; echo "exit=$?"'
    const preuve = ev(claudeToolEvidenceKind('Bash', banc), banc)
    expect(evidenceSatisfiesTask(tache, [edition, preuve])).toBe(true)
  })
})

/**
 * RUN ROUGE MESURÉ le 2026-12-19 (conv-2848) — même pathologie, sixième lanceur. Un lot d'un
 * dépôt de l'utilisateur prouvait son script par le lanceur de tests intégré de Node
 * (`node --test Outils/relais/relais.test.mjs`, 7 tests, code 0, 5 passes, rouge sur le défaut
 * réinjecté). Le contrôle final a pourtant refusé « Échec déjà déclaré ; Promis mais pas fait :
 * "Tests demandes executes avec un code de sortie 0" » : sur 48 preuves, AUCUNE `verification`.
 *
 * CAUSE : la règle `node` de `VERIFYING` ne connaissait que `-e`. `node --test` — et un fichier
 * `*.test.mjs` lancé directement — ressortait en `inspection`, ou en `mutation` sortie redirigée.
 */
describe('un test lancé par le lanceur de tests de Node est une VÉRIFICATION', () => {
  it.each([
    // Forme exacte de la commande du run, chemins remplacés.
    'cd "D:/copies/run-1" && node --test Outils/relais/relais.test.mjs > "$TEMP/relais-final.log" 2>&1; echo "exit=$?"',
    'node --test',
    'node --test --test-reporter=spec tests/',
    'node --test-reporter spec --test a.test.mjs',
    'node.exe --test scripts/x.test.mjs',
    'node scripts/client.test.mjs',
    'node --experimental-strip-types src/a.spec.ts'
  ])('reconnaît le test : %s', (commande) => {
    expect(claudeToolEvidenceKind('Bash', commande)).toBe('verification')
  })

  /** LA FRONTIÈRE : un script Node quelconque peut écrire sans rien prouver. */
  it.each([
    'node Outils/relais/relais.mjs',
    'node scripts/client.mjs --conversation conv-1',
    'node scripts/latest.mjs',
    'node --test-reporter=spec scripts/build.mjs',
    'node scripts/test-data.mjs',
    'node'
  ])('ne prend pas pour un test : %s', (commande) => {
    expect(claudeToolEvidenceKind('Bash', commande)).not.toBe('verification')
  })

  it('un lot qui écrit un script Node et passe son banc node --test satisfait le contrôle final', () => {
    const tache = 'crée Outils/relais/relais.mjs et son banc node --test'
    const edition = ev('mutation', '', {
      type: 'Write',
      path: 'Outils/relais/relais.mjs',
      command: undefined
    })
    const banc = 'node --test Outils/relais/relais.test.mjs > "$TEMP/r.log" 2>&1; echo "exit=$?"'
    const preuve = ev(claudeToolEvidenceKind('Bash', banc), banc)
    expect(evidenceSatisfiesTask(tache, [edition, preuve])).toBe(true)
  })
})

/**
 * Un lot prouvait ses 27 tests par `electron.exe node_modules/vitest/vitest.mjs run …`, le moteur de
 * l'app : 9 lancements verts, tous classés `inspection`, et le contrôle final refusé deux fois.
 */
describe('vitest lancé par son fichier, sous Node ou sous l’Electron de l’app, est une VÉRIFICATION', () => {
  it.each([
    'export NO_COLOR=1\nELECTRON_RUN_AS_NODE=1 ELECTRON_NO_ASAR=1 ./node_modules/electron/dist/electron.exe node_modules/vitest/vitest.mjs run src/a.test.ts 2>&1 | tail -12; echo code ${PIPESTATUS[0]}',
    'ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/electron.exe node_modules/vitest/vitest.mjs run src/a.test.ts',
    'node node_modules/vitest/vitest.mjs run src/a.test.ts',
    'node --max-old-space-size=4096 .\\node_modules\\vitest\\vitest.mjs run'
  ])('reconnaît le test : %s', (commande) => {
    expect(claudeToolEvidenceKind('Bash', commande)).toBe('verification')
  })

  it.each([
    'ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/electron.exe scripts/relais.mjs',
    './node_modules/electron/dist/electron.exe .',
    'node scripts/relais.mjs node_modules/vitest/vitest.mjs',
    'node scripts/mon-vitest.mjs',
    'ls node_modules/vitest/vitest.mjs'
  ])('ne prend pas pour un test : %s', (commande) => {
    expect(claudeToolEvidenceKind('Bash', commande)).not.toBe('verification')
  })
})
