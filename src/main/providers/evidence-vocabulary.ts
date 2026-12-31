/**
 * Vocabulaire PARTAGÉ du classement des preuves d'exécution — source unique pour tous les providers.
 *
 * POURQUOI UN CLASSEMENT PAR TOKEN, ET NON PAR REGEX FLOTTANTE.
 * Trois cycles d'audit successifs (2026-08-04) ont trouvé trois fois la MÊME classe de défaut dans
 * une implémentation à base de `\b…\b` cherchant le verbe n'importe où dans la commande :
 *   - `echo "git status" > f.txt` valait à la fois mutation ET oracle d'état : il se prouvait tout
 *     seul et fermait le gate sans aucun travail réel ;
 *   - `rg "Restart-Service" src` — une LECTURE — était classé mutation, donc deux lectures
 *     suffisaient à satisfaire un gate de mutation ;
 *   - à l'inverse `  git stash push` simplement INDENTÉ redevenait invisible, comme
 *     `pwsh -c "git stash push"`.
 * La cause commune n'était aucune des valeurs, mais la MÉTHODE : un littéral cité en argument est
 * indiscernable d'un verbe exécuté. On découpe donc la commande en SEGMENTS, on retire les lanceurs,
 * et on ne regarde que le PREMIER TOKEN de chaque segment — ce qui est réellement exécuté.
 *
 * Incident fondateur : `evidenceSatisfiesTask` exigeait une preuve de kind `mutation` alors que seuls
 * Edit/Write en produisaient ; une mutation faite par COMMANDE (git stash, redémarrage de service)
 * ne pouvait donc jamais satisfaire le gate — échec garanti quoi que fasse l'agent.
 */
export type ShellCommandKind = 'mutation' | 'verification' | 'inspection'

/**
 * Lanceurs qui PRÉFIXENT une vraie commande : on les retire pour atteindre le verbe réel.
 * `timeout <durée>` (GNU) en est un : `timeout 1500 <banc>` lance le banc. Le `timeout /t 5` de
 * Windows, une simple attente, n'a pas de durée en tête et reste un verbe.
 */
const LAUNCHER =
  /^(?:sudo|command|time|nice)\s+|^(?:env|set)\s+[\w.]+=\S*\s+|^timeout\s+(?:(?:-[ks]|--kill-after|--signal)\s+\S+\s+|--?[\w-]+(?:=\S+)?\s+)*\d+(?:\.\d+)?[smhd]?\s+/i
/**
 * Affectations d'environnement en tête (`CI=1 A="b c" npx vitest`) : le verbe réel est derrière.
 * Une valeur ouvrant une substitution (`X=$(echo vitest)`) n'est pas retirée : son contenu
 * passerait pour la commande lancée.
 */
const AFFECTATIONS_EN_TETE = /^(?:[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|[^\s"'`(])*\s+)+/
/** Lanceurs qui portent la commande dans un ARGUMENT : `pwsh -c "…"`, `bash -c '…'`, `cmd /c …`. */
const LAUNCHER_WITH_INLINE =
  /^(?:pwsh|powershell|pwsh\.exe|powershell\.exe|bash|sh|zsh|cmd|cmd\.exe)\s+(?:-c|-Command|\/c|\/C)\s+(.+)$/i

type Rule = true | ((args: string[]) => boolean)
const firstIs =
  (...verbs: string[]) =>
  (args: string[]) =>
    verbs.includes((args[0] ?? '').toLowerCase())

const GIT_READ = new Set([
  'status',
  'log',
  'diff',
  'show',
  'rev-parse',
  'ls-files',
  'ls-remote',
  'show-ref',
  'describe',
  'blame',
  'cat-file',
  'rev-list',
  'shortlog'
])
const GIT_WRITE = new Set([
  'commit',
  'checkout',
  'switch',
  'restore',
  'reset',
  'revert',
  'merge',
  'rebase',
  'cherry-pick',
  'apply',
  'am',
  'clean',
  'mv',
  'rm',
  'push',
  'pull',
  'fetch',
  'init',
  'add',
  'gc',
  'prune',
  'update-ref',
  'symbolic-ref',
  'submodule',
  'filter-branch'
])

/** Les arguments de `git` une fois retirés les drapeaux globaux (`-C <dir>`, `-c k=v`, `--no-pager`). */
function gitArgs(args: string[]): string[] {
  const rest = [...args]
  while (rest.length) {
    const head = rest[0]
    if (head === '-C' || head === '-c' || head === '--git-dir' || head === '--work-tree') {
      rest.splice(0, 2)
    } else if (head.startsWith('--')) {
      rest.shift()
    } else break
  }
  return rest
}

function isMutatingGit(args: string[]): boolean {
  const rest = gitArgs(args)
  const verb = (rest[0] ?? '').toLowerCase()
  const sub = (rest[1] ?? '').toLowerCase()
  if (verb === 'stash') return !['list', 'show'].includes(sub)
  if (verb === 'tag') return rest.length > 1 && !['-l', '--list', '-n'].includes(sub)
  if (verb === 'branch') return rest.slice(1).some((a) => /^-[dDmM]$/.test(a))
  if (verb === 'worktree') return ['add', 'remove', 'prune', 'move', 'repair'].includes(sub)
  if (verb === 'remote') return ['add', 'remove', 'rm', 'set-url', 'rename'].includes(sub)
  return GIT_WRITE.has(verb)
}

function isReadingGit(args: string[]): boolean {
  const rest = gitArgs(args)
  const verb = (rest[0] ?? '').toLowerCase()
  const sub = (rest[1] ?? '').toLowerCase()
  if (verb === 'stash') return ['list', 'show'].includes(sub)
  if (verb === 'worktree') return sub === 'list'
  if (verb === 'remote') return rest.length === 1 || sub === '-v' || sub === 'show'
  if (verb === 'tag') return rest.length === 1 || ['-l', '--list', '-n'].includes(sub)
  return GIT_READ.has(verb)
}

function isMutatingContainer(args: string[]): boolean {
  const flat = args.map((a) => a.toLowerCase())
  const verb = flat[0] === 'compose' ? (flat[1] ?? '') : (flat[0] ?? '')
  return [
    'run',
    'up',
    'start',
    'stop',
    'restart',
    'rm',
    'rmi',
    'kill',
    'push',
    'create',
    'exec',
    'cp'
  ].includes(verb)
}

function isMutatingDotnet(args: string[]): boolean {
  const verb = (args[0] ?? '').toLowerCase()
  if (verb === 'ef') return args.slice(1, 3).join(' ').toLowerCase() === 'database update'
  return ['publish', 'pack', 'new', 'add', 'remove'].includes(verb)
}

function isVerifyingScript(args: string[]): boolean {
  const verb = (args[0] ?? '').toLowerCase()
  if (verb === 'test' || verb === 't' || verb.startsWith('test:')) return true
  if (verb !== 'run' && verb !== 'run-script') return false
  const script = (args[1] ?? '').toLowerCase()
  return (
    ['test', 'typecheck', 'build', 'lint', 'check'].includes(script) || script.startsWith('test:')
  )
}

/** `playwright` sert aussi à installer des navigateurs ou à enregistrer : seul `test` vérifie. */
const isPlaywrightTest = firstIs('test')

function isVerifyingNpx(args: string[]): boolean {
  if ((args[0] ?? '').toLowerCase() === 'playwright') return isPlaywrightTest(args.slice(1))
  return firstIs('vitest', 'jest', 'tsc', 'eslint', 'pytest')(args)
}

/** `cargo +stable test` : la chaîne d'outils choisie par rustup précède le sous-verbe. */
function isCargoTest(args: string[]): boolean {
  return firstIs('test')(args[0]?.startsWith('+') ? args.slice(1) : args)
}

/**
 * Un interpréteur Python ne VÉRIFIE que s'il lance un oracle de test : `-m pytest|unittest`, ou un
 * script dont le NOM dit test (`tests.py`, `test_x.py`, `x_test.py`, `run_tests.py`). Sans cette
 * règle, un dépôt dont l'oracle est `python tools/tests.py` ne pouvait jamais cocher la case
 * « tests » du contrôle final (5 refus). Un script quelconque (`build.py`, `-c`) reste
 * hors de la table : il peut écrire sans rien prouver.
 */
function isPythonTest(args: string[]): boolean {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '-m') return ['pytest', 'unittest'].includes((args[i + 1] ?? '').toLowerCase())
    if (arg === '-c') return false
    if (arg === '-X' || arg === '-W') {
      i += 1
      continue
    }
    if (arg.startsWith('-')) continue
    const nom = arg.replace(/^.*[\\/]/, '').toLowerCase()
    return /^(?:.*[_-])?tests?(?:[_-].*)?\.py$/.test(nom)
  }
  return false
}

/** Options de `powershell`/`pwsh` qui consomment l'argument suivant. */
const POWERSHELL_OPTION_A_VALEUR = new Set([
  '-executionpolicy',
  '-ep',
  '-windowstyle',
  '-version',
  '-inputformat',
  '-outputformat',
  '-configurationname',
  '-workingdirectory',
  '-wd'
])

/**
 * Un script PowerShell lancé par fichier n'est un TEST que si son nom le dit : `*.test.ps1` (la
 * convention de `scripts/`) ou `*.Tests.ps1` (Pester). Sans cette règle, un oracle comme
 * `powershell -File scripts/hdesk-act.wpf.test.ps1` ne pouvait jamais cocher la case « tests » du
 * contrôle final (3 refus). Un script quelconque (`hdesk-lancer.ps1`) reste hors de la
 * table : il peut écrire sans rien prouver.
 */
function isPowerShellTest(args: string[]): boolean {
  for (let i = 0; i < args.length; i += 1) {
    const option = args[i].toLowerCase()
    if (option === '-file' || option === '-f') return estScriptDeTestPs1(args[i + 1] ?? '')
    if (['-command', '-c', '-encodedcommand', '-e', '-ec'].includes(option)) return false
    if (POWERSHELL_OPTION_A_VALEUR.has(option)) {
      i += 1
      continue
    }
    if (option.startsWith('-')) continue
    return estScriptDeTestPs1(args[i])
  }
  return false
}

function estScriptDeTestPs1(chemin: string): boolean {
  const nom = chemin.replace(/^.*[\\/]/, '').toLowerCase()
  return /(?:^|[._-])tests?(?:[._-][^\\/]*)?\.ps1$/.test(nom)
}

/**
 * Lune (le lanceur Luau des jeux Roblox) ne VÉRIFIE que s'il lance un banc ou un test :
 * `lune run <script>` dont le script est rangé dans un dossier `bancs/` ou `tests/`, ou dont le nom
 * le dit (`roblox-bancs`, `x.test.luau`). Sans cette règle, un lot Roblox prouvé par ses bancs
 * (code 0) n'avait aucune preuve de vérification : contrôle final rouge sans appel au juge. Un
 * script quelconque (`roblox-nouveau-jeu`, qui crée des fichiers) reste hors de la table.
 */
function isLuneTest(args: string[]): boolean {
  if ((args[0] ?? '').toLowerCase() !== 'run') return false
  const script = args.slice(1).find((arg) => !arg.startsWith('-'))
  if (!script) return false
  const dossiers = script.toLowerCase().split(/[\\/]/)
  const nom = (dossiers.pop() ?? '').replace(/\.luau?$/, '')
  if (dossiers.some((dossier) => ['bancs', 'banc', 'tests', 'test'].includes(dossier))) return true
  return /(?:^|[._-])(?:bancs?|tests?)$/.test(nom)
}

/** Options de `node` qui consomment l'argument suivant (forme séparée par une espace). */
const NODE_OPTION_A_VALEUR = new Set([
  '-r',
  '--require',
  '--import',
  '--loader',
  '--experimental-loader',
  '-C',
  '--conditions',
  '--input-type',
  '--test-reporter',
  '--test-reporter-destination',
  '--test-name-pattern',
  '--test-skip-pattern',
  '--test-concurrency',
  '--test-timeout'
])

/**
 * Node ne VÉRIFIE que s'il lance un oracle : son lanceur de tests intégré (`--test`), un fichier
 * dont le NOM dit test (`x.test.mjs`, `a.spec.ts`), le fichier de vitest (`vitest.mjs`), ou `-e`
 * (règle d'origine). L'Electron de l'app suit la même règle : il sert de Node. Sans elle,
 * un lot prouvé par `node --test` (code 0) n'avait aucune preuve de vérification : contrôle final
 * rouge (« Échec déjà déclaré »). Un script quelconque (`relais.mjs`) reste hors de la table : il
 * peut écrire sans rien prouver.
 */
function isNodeTest(args: string[]): boolean {
  if (args.includes('-e') || args.includes('--test')) return true
  for (let i = 0; i < args.length; i += 1) {
    // Casse exacte : `-C` (conditions) prend une valeur, `-c` (vérifier la syntaxe) non.
    if (NODE_OPTION_A_VALEUR.has(args[i])) {
      i += 1
      continue
    }
    if (args[i].startsWith('-')) continue
    const nom = args[i].replace(/^.*[\\/]/, '').toLowerCase()
    return nom === 'vitest.mjs' || /[._-](?:test|spec)\.[cm]?[jt]sx?$/.test(nom)
  }
  return false
}

/**
 * Un banc COMPILÉ (programme console .NET qui rend 0 s'il est vert) n'a pas de verbe commun : c'est
 * son NOM qui dit qu'il vérifie — `FacturesCheck.exe`, `MonApp.Tests.exe`, `Mon_Banc.exe`. Le mot
 * doit commencer un segment (séparateur ou majuscule d'un nom en casse chameau) : `latest.exe` ou
 * `contest.exe` ne sont pas des tests. Sans cette règle, un lot .NET prouvé par ses bancs (code 0)
 * n'avait aucune preuve de vérification : contrôle final rouge (« Échec déjà déclaré »).
 */
function estBancExecutable(tokens: string[]): boolean {
  const verbe = tokens[0] ?? ''
  if (!/\.exe$/i.test(verbe)) return false
  const nom = verbe.replace(/^.*[\\/]/, '').replace(/\.exe$/i, '')
  return (
    /(?:^|[._-])(?:checks?|tests?|bancs?)$/i.test(nom) ||
    /[a-z0-9](?:Checks?|Tests?|Bancs?)$/.test(nom)
  )
}

/** Verbes qui CHANGENT un état. `true` = toujours ; sinon un prédicat sur les arguments. */
const MUTATING: Record<string, Rule> = {
  git: isMutatingGit,
  mv: true,
  rm: true,
  cp: true,
  mkdir: true,
  rmdir: true,
  ren: true,
  move: true,
  del: true,
  rd: true,
  touch: true,
  erase: true,
  copy: true,
  xcopy: true,
  robocopy: true,
  tee: true,
  'rename-item': true,
  'remove-item': true,
  'new-item': true,
  'copy-item': true,
  'move-item': true,
  'set-content': true,
  'add-content': true,
  'clear-content': true,
  'out-file': true,
  'expand-archive': true,
  'compress-archive': true,
  'new-itemproperty': true,
  'set-itemproperty': true,
  sed: (args) => args.some((a) => a === '-i' || a.startsWith('-i')),
  perl: (args) => args.some((a) => a.startsWith('-pi') || a === '-i'),
  apply_patch: true,
  patch: true,
  'restart-service': true,
  'stop-service': true,
  'start-service': true,
  'set-service': true,
  'stop-process': true,
  'stop-computer': true,
  taskkill: true,
  kill: true,
  pkill: true,
  sc: firstIs('start', 'stop', 'config', 'delete', 'create'),
  'sc.exe': firstIs('start', 'stop', 'config', 'delete', 'create'),
  systemctl: firstIs('start', 'stop', 'restart', 'reload', 'enable', 'disable'),
  docker: isMutatingContainer,
  podman: isMutatingContainer,
  npm: firstIs('install', 'i', 'ci', 'uninstall', 'remove', 'rm', 'link'),
  'npm.cmd': firstIs('install', 'i', 'ci', 'uninstall', 'remove', 'rm', 'link'),
  yarn: firstIs('add', 'remove', 'install'),
  pnpm: firstIs('add', 'remove', 'install', 'i'),
  pip: firstIs('install', 'uninstall'),
  pip3: firstIs('install', 'uninstall'),
  uv: firstIs('add', 'remove'),
  dotnet: isMutatingDotnet,
  reg: firstIs('add', 'delete', 'import', 'copy'),
  curl: (args) => args.some((a) => a === '-o' || a === '-O' || a === '--output'),
  wget: true,
  'invoke-webrequest': (args) => args.some((a) => /^-OutFile$/i.test(a)),
  'invoke-restmethod': (args) => args.some((a) => /^-(?:OutFile|Method)$/i.test(a))
}

/** Verbes de VÉRIFICATION : un oracle qui échoue si le code est cassé. */
const VERIFYING: Record<string, Rule> = {
  vitest: true,
  jest: true,
  pytest: true,
  tsc: true,
  eslint: true,
  ctest: true,
  npm: isVerifyingScript,
  'npm.cmd': isVerifyingScript,
  pnpm: isVerifyingScript,
  yarn: isVerifyingScript,
  npx: isVerifyingNpx,
  playwright: isPlaywrightTest,
  cargo: isCargoTest,
  go: firstIs('test'),
  dotnet: firstIs('test'),
  node: isNodeTest,
  'node.exe': isNodeTest,
  electron: isNodeTest,
  'electron.exe': isNodeTest,
  python: isPythonTest,
  python3: isPythonTest,
  'python.exe': isPythonTest,
  py: isPythonTest,
  powershell: isPowerShellTest,
  'powershell.exe': isPowerShellTest,
  pwsh: isPowerShellTest,
  'pwsh.exe': isPowerShellTest,
  lune: isLuneTest,
  'lune.exe': isLuneTest
}

/**
 * Oracles d'ÉTAT : falsifiables, mais qui n'attestent QUE d'un état (dépôt, service, conteneur).
 * Volontairement PAS des `verification` : sinon une édition de code se « vérifierait » par un
 * `git status`. C'est `evidenceSatisfiesTask` qui les promeut en preuve, et seulement quand la
 * mutation est elle-même un état.
 */
const STATE_ORACLE: Record<string, Rule> = {
  git: isReadingGit,
  'get-service': true,
  'get-process': true,
  'get-item': true,
  'get-childitem': true,
  'get-content': true,
  'test-path': true,
  'get-itemproperty': true,
  sc: firstIs('query'),
  'sc.exe': firstIs('query'),
  systemctl: firstIs('status', 'is-active', 'is-enabled'),
  docker: firstIs('ps', 'inspect', 'images', 'logs'),
  podman: firstIs('ps', 'inspect', 'images', 'logs'),
  dotnet: (args) => args.slice(0, 3).join(' ').toLowerCase() === 'ef migrations list'
}

function hasOption(args: string[], ...names: string[]): boolean {
  return args.some((arg) =>
    names.some((name) => arg === name || arg.toLowerCase().startsWith(`${name.toLowerCase()}=`))
  )
}

function isStrictlyReadingRipgrep(args: string[]): boolean {
  return !hasOption(args, '--pre', '--pre-glob', '--generate')
}

/**
 * Lectures locales admises pendant une séquence d'attestation. Cette liste est volontairement
 * fermée : une commande inconnue (`python -c`, `node -e`, script maison…) peut écrire même si son
 * nom ne ressemble pas à un mutateur. Les redirections sont rejetées par `tokensOf`.
 */
const STRICTLY_READ_ONLY: Record<string, Rule> = {
  rg: isStrictlyReadingRipgrep,
  grep: true,
  findstr: true,
  'select-string': true,
  cat: true,
  type: true,
  head: true,
  tail: true,
  wc: true,
  ls: true,
  dir: true,
  pwd: true,
  'get-content': true,
  'get-childitem': true,
  'get-item': true,
  'get-location': true,
  'get-filehash': true,
  'test-path': true,
  'measure-object': true
}

/** Découpe une commande composée en segments réellement exécutés. */
function segmentsOf(command: string): string[] {
  return command
    .split(/\r?\n|&&|\|\||[;&|]/)
    .map((part) => part.trim())
    .filter(Boolean)
}

/** Retire les lanceurs, puis rend `[verbe, ...arguments]` du segment. */
function tokensOf(segment: string): string[] {
  // Un sous-shell `( … )` ouvre son premier segment par `(` : le verbe réel est derrière.
  let current = segment.trim().replace(/^\(\s*/, '')
  for (let i = 0; i < 3; i += 1) {
    const inline = current.match(LAUNCHER_WITH_INLINE)
    if (inline) {
      current = inline[1]
        .trim()
        .replace(/^["'](.*)["']$/s, '$1')
        .trim()
      continue
    }
    const stripped = current.replace(AFFECTATIONS_EN_TETE, '').replace(LAUNCHER, '')
    if (stripped === current) break
    current = stripped.trim()
  }
  // Une redirection vers un FICHIER est une écriture, quel que soit le verbe qui la précède.
  if (/>>?\s*[^\s&]/.test(current)) return ['__redirection__', ...splitTokens(current)]
  return splitTokens(current)
}

/**
 * Découpe en tokens en RESPECTANT les guillemets : `-C "C:/Travail/Autowin OS"` est UN argument.
 * Sans cela, un chemin contenant un espace décalait tous les tokens suivants et le verbe réel
 * (`stash`) devenait invisible — la commande EXACTE de l'incident fondateur retombait en
 * `inspection`, ce que le premier jeu de tests a immédiatement révélé.
 */
function splitTokens(value: string): string[] {
  const tokens: string[] = []
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(value)) !== null) {
    tokens.push(match[1] ?? match[2] ?? match[3] ?? '')
  }
  return tokens.filter((token) => token.length > 0)
}

function matches(table: Record<string, Rule>, tokens: string[]): boolean {
  const verb = (tokens[0] ?? '').toLowerCase().replace(/^.*[\\/]/, '')
  const rule = table[verb]
  if (rule === undefined) return false
  return rule === true ? true : rule(tokens.slice(1))
}

/**
 * LE classement, appelé par TOUS les providers — c'est ce qui garantit qu'ils ne divergent plus.
 *
 * Précédence `verification` > `mutation` > `inspection` : une commande composée qui lance un test
 * PROUVE quelque chose, et c'est cette preuve que le gate cherche. Conséquence assumée : pour une
 * mutation d'ÉTAT, l'agent doit produire son oracle dans un appel SÉPARÉ — ce que le gate exige
 * déjà par ailleurs, l'oracle devant être une preuve distincte de la mutation.
 */
function classifyShellCommand(command: string | undefined): ShellCommandKind {
  if (!command) return 'inspection'
  const segments = segmentsOf(command).map(tokensOf)
  // Le marqueur de redirection occupe la place du VERBE. `matches` s'indexant sur `tokens[0]`, la
  // table `VERIFYING` ne voyait donc JAMAIS `vitest`/`npx`/`pytest` dès qu'une sortie était
  // redirigée : la précédence annoncée juste au-dessus était inatteignable, et un test dont la
  // sortie part dans un fichier — la consigne donnée aux agents pour les sorties longues —
  // ressortait en `mutation`. Le gate ne cochant sa case « tests » que sur un `verification`,
  // l'exigence devenait insatisfaisable et le run bouclait jusqu'à épuisement du budget d'agents
  // (mesuré le 2026-09-03, `run-004c4179e077-1` : 5 refus, 6ᵉ agent refusé, run rouge).
  // Le marqueur RESTE en place pour les deux lignes suivantes : une redirection sans verbe de test
  // demeure une écriture.
  const verbeReel = (tokens: string[]): string[] =>
    tokens[0] === '__redirection__' ? tokens.slice(1) : tokens
  if (
    segments.some(
      (tokens) => matches(VERIFYING, verbeReel(tokens)) || estBancExecutable(verbeReel(tokens))
    )
  ) {
    return 'verification'
  }
  if (segments.some((tokens) => tokens[0] === '__redirection__')) return 'mutation'
  if (segments.some((tokens) => matches(MUTATING, tokens))) return 'mutation'
  return 'inspection'
}

export function isShellMutation(command: string | undefined): boolean {
  return classifyShellCommand(command) === 'mutation'
}

export function isVerificationCommand(command: string | undefined): boolean {
  return classifyShellCommand(command) === 'verification'
}

/** Vrai seulement si CHAQUE segment est une lecture explicitement connue et sans redirection. */
export function isStrictlyReadOnlyCommand(command: string | undefined): boolean {
  if (!command) return false
  // Une lecture n'est fiable que sous forme d'une commande simple. Ces caractères ouvrent une
  // seconde évaluation dans PowerShell/cmd/POSIX (substitution, pipeline, bloc ou redirection).
  if (/[\r\n`$%(){}<>;&|^!]/u.test(command)) return false
  // Le mode strict ne dépile AUCUN lanceur : chacun ajoute une seconde sémantique d'évaluation et
  // peut cacher un environnement ou une commande inline. Seule une lecture directe est admissible.
  if (
    /^\s*(?:sudo|command|time|nice|env|set|pwsh|powershell|pwsh\.exe|powershell\.exe|bash|sh|zsh|cmd|cmd\.exe)(?:\s|$)/iu.test(
      command
    )
  )
    return false
  if (/^\s*[\w.]+\s*=/u.test(command)) return false
  const segments = segmentsOf(command).map(tokensOf)
  return segments.length > 0 && segments.every((tokens) => matches(STRICTLY_READ_ONLY, tokens))
}

/** Un oracle d'ÉTAT : vrai si un segment constate un état, et qu'aucun ne mute. */
export function isStateOracle(command: string | undefined): boolean {
  if (!command) return false
  if (classifyShellCommand(command) === 'mutation') return false
  return segmentsOf(command)
    .map(tokensOf)
    .some((tokens) => matches(STATE_ORACLE, tokens))
}
