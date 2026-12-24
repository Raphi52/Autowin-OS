/**
 * Joue pour Codex et agy les scripts de début et de fin de tour du projet (`.claude/settings.json`).
 *
 * POURQUOI : Claude Code lance lui-même les contrôles `UserPromptSubmit` et `Stop` du projet, qu'Autowin
 * lui recopie. Codex et agy ne lisent pas ce fichier : dans un dépôt qui mesure son temps par ces deux
 * scripts, un tour de ChatGPT ou de Gemini n'était jamais compté.
 *
 * L'entrée et la sortie sont celles de Claude Code (https://code.claude.com/docs/en/hooks), que Codex
 * parle aussi (https://learn.chatgpt.com/docs/hooks) ; `garde-agy-tour.mjs` les traduit pour agy. Les
 * commandes sont figées au lancement par `preparerGardesTour` dans `scripts-de-tour.json`. Une panne
 * d'un script du projet ne bloque jamais le tour : seul le code 2 ou `decision: "block"` le fait.
 *
 * Usage : node scripts/scripts-de-tour-du-projet.mjs [scripts-de-tour.json]   (l'événement sur stdin ;
 * sans argument, le fichier posé à côté du script).
 */
import { spawn, spawnSync } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const FICHIER_SCRIPTS_DE_TOUR = 'scripts-de-tour.json'

/** Délais de Claude Code quand le projet n'en donne pas. */
const DELAI_DEFAUT_S = { UserPromptSubmit: 30, Stop: 600 }

const SANS_REPONSE = { code: null, sortie: '', erreur: '' }

function tuer(enfant) {
  // Un délai dépassé doit emporter aussi ce que le shell a lancé.
  if (process.platform === 'win32' && enfant.pid)
    spawnSync('taskkill', ['/PID', String(enfant.pid), '/T', '/F'], { windowsHide: true })
  else enfant.kill('SIGKILL')
}

/** Le programme et ses arguments, comme Claude Code les choisit : direct, Git Bash ou PowerShell. */
export function commandeDuScript(script, conf) {
  const avecProjet = (texte) => texte.split('${CLAUDE_PROJECT_DIR}').join(conf.projet)
  if (Array.isArray(script.args))
    return [avecProjet(script.command), script.args.map((a) => avecProjet(String(a)))]
  if (script.shell === 'powershell' || !conf.bash)
    return [
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        avecProjet(script.command)
      ]
    ]
  return [conf.bash, ['-c', script.command]]
}

function lancer(script, entree, conf) {
  return new Promise((rendre) => {
    const [programme, args] = commandeDuScript(script, conf)
    const enFond = script.async === true
    const enfant = spawn(programme, args, {
      cwd: typeof entree.cwd === 'string' && entree.cwd ? entree.cwd : conf.projet,
      env: { ...process.env, CLAUDE_PROJECT_DIR: conf.projet },
      stdio: ['pipe', enFond ? 'ignore' : 'pipe', enFond ? 'ignore' : 'pipe'],
      detached: enFond,
      windowsHide: true
    })
    enfant.stdin.on('error', () => {
      /* un script qui ne lit pas son entrée peut l'avoir déjà fermée */
    })
    if (enFond) {
      enfant.on('error', () => rendre(SANS_REPONSE))
      enfant.stdin.end(JSON.stringify(entree), () => rendre(SANS_REPONSE))
      enfant.unref()
      return
    }
    let sortie = ''
    let erreur = ''
    const secondes = script.timeout > 0 ? script.timeout : DELAI_DEFAUT_S[entree.hook_event_name]
    const minuterie = setTimeout(() => {
      tuer(enfant)
      rendre(SANS_REPONSE)
    }, secondes * 1000)
    enfant.stdout.setEncoding('utf8').on('data', (b) => (sortie += b))
    enfant.stderr.setEncoding('utf8').on('data', (b) => (erreur += b))
    enfant.on('error', () => {
      clearTimeout(minuterie)
      rendre(SANS_REPONSE)
    })
    enfant.on('close', (code) => {
      clearTimeout(minuterie)
      rendre({ code, sortie, erreur })
    })
    enfant.stdin.end(JSON.stringify(entree))
  })
}

function lireJson(texte) {
  if (!texte.trim().startsWith('{')) return undefined
  try {
    return JSON.parse(texte)
  } catch {
    return undefined
  }
}

/** Réunit les réponses des scripts en UNE réponse au format Claude Code, ou `undefined`. */
export function reunirReponses(evenement, reponses) {
  const refus = []
  const contextes = []
  let arret
  for (const { code, sortie, erreur } of reponses) {
    if (code === 2) {
      refus.push(erreur.trim() || 'Refusé par un script du projet.')
      continue
    }
    if (code !== 0) continue
    const json = lireJson(sortie)
    if (!json) {
      if (evenement === 'UserPromptSubmit' && sortie.trim()) contextes.push(sortie.trim())
      continue
    }
    if (json.continue === false) arret ??= String(json.stopReason ?? '')
    if (json.decision === 'block')
      refus.push(String(json.reason ?? '').trim() || 'Refusé par un script du projet.')
    const contexte = json.hookSpecificOutput?.additionalContext
    if (typeof contexte === 'string' && contexte.trim()) contextes.push(contexte.trim())
  }
  if (arret !== undefined) return { continue: false, stopReason: arret }
  // En fin de tour, Claude Code reprend aussi le travail sur un simple contexte ; Codex et agy n'ont
  // que le refus de s'arrêter pour le faire.
  if (evenement === 'Stop') refus.push(...contextes)
  if (refus.length) return { decision: 'block', reason: refus.join('\n\n') }
  if (!contextes.length) return undefined
  return {
    hookSpecificOutput: { hookEventName: evenement, additionalContext: contextes.join('\n\n') }
  }
}

/** Les scripts d'un événement partent ensemble, comme chez Claude Code. */
export async function jouerScriptsDeTour(entree, conf) {
  const groupes = conf.evenements?.[entree.hook_event_name]
  if (!Array.isArray(groupes)) return undefined
  const scripts = groupes
    .flatMap((g) => (Array.isArray(g?.hooks) ? g.hooks : []))
    // `if` ne vaut que sur un outil : sur ces deux événements, Claude Code ne lance pas le script.
    .filter((s) => s?.type === 'command' && typeof s.command === 'string' && s.command && !s.if)
  const reponses = await Promise.all(scripts.map((s) => lancer(s, entree, conf)))
  return reunirReponses(entree.hook_event_name, reponses)
}

async function principal() {
  const conf = JSON.parse(
    readFileSync(process.argv[2] ?? join(dirname(process.argv[1]), FICHIER_SCRIPTS_DE_TOUR), 'utf8')
  )
  const reponse = await jouerScriptsDeTour(JSON.parse(readFileSync(0, 'utf8')), conf)
  if (reponse) process.stdout.write(JSON.stringify(reponse))
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href)
  await principal().catch((erreur) => process.stderr.write(String(erreur)))
