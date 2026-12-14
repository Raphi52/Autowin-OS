import { spawn } from 'node:child_process'

/**
 * Lancement du login OFFICIEL d'un provider depuis l'app (bouton « Se reconnecter » de la page Routeur).
 *
 * SÉCURITÉ : l'app LANCE le flow du CLI/provider (qui gère lui-même la saisie), elle ne capture JAMAIS
 * de credential. Claude et ChatGPT passent par une commande terminal.
 *
 * Commandes (confirmées) :
 *  - claude → `claude auth login` (« Sign in to your Anthropic account »).
 *  - codex  → `codex login` (`codex login status` rend ensuite « Logged in using ChatGPT »).
 *
 * Kimi et Gemini sont retirés (voir `routed-providers.ts`) : leur connexion n'est plus proposée ni
 * planifiable — demander leur login lève, au lieu d'ouvrir une console sur un moteur débranché.
 */
export type LoginPlan = { kind: 'terminal'; command: string }

/**
 * Plan de login par provider (pur, testable). Throw si le provider n'a pas de login connu.
 *
 * `bin` — chemin ABSOLU du binaire à authentifier, quand l'appelant sait lequel le run utilisera.
 * Motif (audit 2026-07-30) : la sonde de session résout son binaire par `resolveClaudeBin` (donc
 * `CLAUDE_BIN`, puis le `claude.exe` natif du préfixe npm) tandis que le login lançait le NOM NU,
 * résolu par le PATH du terminal. Sur un poste à deux installations aux stores d'auth distincts — cas
 * mesuré — l'utilisateur authentifiait l'installation B pendant qu'on sondait l'installation A : login
 * réussi, check qui reste rouge, aucune explication. On authentifie donc le binaire SONDÉ.
 * L'opérateur d'appel `&` et les guillemets sont obligatoires : ces chemins traversent
 * `Program Files` / `AppData`.
 */
export function planProviderLogin(provider: string, bin?: string, configDir?: string): LoginPlan {
  switch (provider) {
    case 'claude': {
      // Multi-comptes : le login doit ecrire dans le dossier du compte VISE, pas dans l'identite
      // courante. Sans ce prefixe, ajouter un second compte ecraserait le premier — le CLI ne sait
      // stocker qu'une session par dossier de configuration.
      // Syntaxe PowerShell (le terminal est lance via `powershell -ExecutionPolicy Bypass`), et le
      // dossier est fixe AVANT l'appel pour que le CLI le voie des son demarrage.
      // Sans dossier vise (bouton « Se reconnecter » du compte par defaut), on RETIRE la
      // variable au lieu de ne rien faire : si le terminal en herite une (app lancee depuis un
      // shell ou elle traine), le login authentifierait le dossier d’un AUTRE compte — c’est
      // exactement le « ca m’a remplace mon compte » du 2026-09-01.
      const prefix = configDir
        ? `$env:CLAUDE_CONFIG_DIR = "${configDir}"; `
        : 'Remove-Item Env:CLAUDE_CONFIG_DIR -ErrorAction SilentlyContinue; '
      return {
        kind: 'terminal',
        command: prefix + (bin ? `& "${bin}" auth login` : 'claude auth login')
      }
    }
    case 'codex': {
      // La session vit dans le dossier du CLI (`~/.codex`), commun à toutes ses installations. Un
      // compte ChatGPT ajouté a le sien (`CODEX_HOME`, `codex-comptes.ts`) : fixé AVANT l'appel, comme
      // `CLAUDE_CONFIG_DIR`. Le compte par défaut garde l'env du terminal. L'app ne voit jamais le jeton.
      const compte = configDir ? `$env:CODEX_HOME = "${configDir}"; ` : ''
      if (bin) return { kind: 'terminal', command: `${compte}& "${bin}" login` }
      // Sans Codex trouvé, un `codex login` nu tombait sur « n'est pas reconnu » et le bouton
      // semblait mort. On l'installe par npm, la voie que `codexLauncher` sait relire (il cherche le
      // paquet @openai/codex sous %APPDATA%\npm puis dans le PATH) ; le script PowerShell d'OpenAI
      // pose son binaire ailleurs, où l'app ne le retrouverait pas. Puis on lance le raccourci posé
      // par npm, à son emplacement : le PATH du terminal, hérité de l'app, peut ne pas le connaître.
      // Texte en ASCII : la commande traverse `cmd /c start`, qui abîme les accents.
      // Source : https://github.com/openai/codex (« npm install -g @openai/codex »).
      return {
        kind: 'terminal',
        command:
          "if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { Write-Host 'Codex a besoin de Node.js (npm) : installe-le depuis https://nodejs.org puis reclique Se reconnecter.'; return }; " +
          "Write-Host 'Codex CLI absent : installation officielle (npm install -g @openai/codex)...'; " +
          'npm install -g --prefix "$env:APPDATA\\npm" @openai/codex; ' +
          "if ($LASTEXITCODE -ne 0) { Write-Host 'Installation de Codex en echec : voir le message de npm ci-dessus.'; return }; " +
          compte +
          '& "$env:APPDATA\\npm\\codex.cmd" login'
      }
    }
    case 'agy':
      // `agy login` (« Sign in to your account », `agy help login`, agy 1.5.30) ouvre directement la
      // connexion Google dans le navigateur, là où agy nu ouvre son interface de discussion. Sa
      // session vit dans son propre dossier, l'app ne voit jamais le jeton.
      if (bin) return { kind: 'terminal', command: `& "${bin}" login` }
      // Sans binaire trouvé, un `agy` nu échouait dans le terminal (« n'est pas reconnu ») et le
      // bouton semblait mort. On passe par l'installeur officiel, qui vérifie l'empreinte SHA-512 du
      // binaire et le pose dans %LOCALAPPDATA%\agy\bin (là où `resolveAgyBin` le cherche), puis on
      // lance agy à cet emplacement : le PATH du terminal, hérité de l'app, ne le connaît pas encore.
      // Source : https://antigravity.google/docs/getting-started?tab=cli (« Windows PowerShell »).
      return {
        kind: 'terminal',
        command:
          "Write-Host 'Antigravity CLI (agy) absent : installation officielle depuis antigravity.google...'; " +
          'irm https://antigravity.google/cli/install.ps1 | iex; ' +
          '& "$env:LOCALAPPDATA\\agy\\bin\\agy.exe" login'
      }
    case 'grok':
      // `grok login` ouvre la connexion SuperGrok dans le navigateur ; la session vit dans
      // ~/.grok/auth.json, l'app ne voit jamais le jeton.
      return { kind: 'terminal', command: bin ? `& "${bin}" login` : 'grok login' }
    default:
      throw new Error(`Aucun login connu pour le provider: ${provider}`)
  }
}

type SpawnLike = typeof spawn

/**
 * Ouvre une NOUVELLE fenêtre console VISIBLE exécutant `command` (le CLI y gère l'auth).
 * Via `cmd /c start` : le pattern `spawn('powershell', …, {detached, stdio:'ignore'})` seul ne crée
 * PAS de fenêtre fiable sur Windows (DETACHED_PROCESS → invisible → « le bouton ne fait rien »).
 * `start` alloue une console visible ; `-ExecutionPolicy Bypass` exécute les shims .ps1 (ex. claude.ps1).
 * Les arguments de la commande passent APRÈS `-Command` (jamais concaténés dans le titre `start`).
 */
export function spawnLoginTerminal(
  command: string,
  opts: { spawnFn?: SpawnLike; cwd?: string } = {}
): void {
  const spawnFn = opts.spawnFn ?? spawn
  const args = [
    '/c',
    'start',
    '""', // titre de fenêtre (requis par `start` avant l'exécutable)
    'powershell',
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-NoExit',
    '-Command',
    command
  ]
  const child = spawnFn('cmd.exe', args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
    ...(opts.cwd ? { cwd: opts.cwd } : {})
  })
  child.unref?.()
}
