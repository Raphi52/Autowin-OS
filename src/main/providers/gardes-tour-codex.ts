import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { surveillerDossier } from '../fichiers/surveiller-dossier'
import { COMMANDE_VERIFICATION, FICHIER_D_ETAT, memoriserEchecVerification } from './cause-en-cours'
import {
  copierGardeDateeDuJour,
  etatDeCauseDuRun,
  SCRIPT_TESTS_NON_COMPTES,
  signalDeCauseDuLancement
} from './claude'
import { preparerGardesTour } from './gardes-tour'
import {
  commandeCodexGardeNpm,
  SCRIPT_GARDE_ECRITURE,
  SCRIPT_SCRIPTS_DE_TOUR
} from './hooks-des-cli'
import { scriptHookTestsNonComptes, testsDuTerminal, type TestLu } from './tests-du-terminal'
import type { SendOptions } from './types'

/**
 * https://learn.chatgpt.com/docs/hooks — Bash et apply_patch portent tous deux tool_input.command.
 * Garder la commande brute comme clé de boucle, mais ne jamais juger le texte du correctif comme
 * une commande. Les scripts importés sont les copies du lancement, à côté de la réservation.
 */
const relais = (
  chat: boolean,
  lectureSeule: boolean
): string => `import { existsSync, readFileSync, unwatchFile, watchFile, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { controlerAppel, sortieDuRefus } from './garde-git-destructeur.mjs'

const j = JSON.parse(readFileSync(0, 'utf8'))
const avant = j.hook_event_name === 'PreToolUse'
const correctif = j.tool_name === 'apply_patch'
const dossier = import.meta.dirname
// Les outils du chat ont besoin de l'identifiant du fil. Seule la garde doit le distinguer d'un run.
if (${chat}) delete process.env.AUTOWIN_CONVERSATION_ID

async function controler() {
  if (correctif && ${lectureSeule}) return sortieDuRefus('Modification interdite en lecture seule.')
  const commande = j.tool_input?.command
  if ((correctif || j.tool_name === 'Bash') && (typeof commande !== 'string' || !commande.trim())) {
    if (!avant) return
    return sortieDuRefus(correctif ? 'Correctif absent ou vide.' : 'Commande Bash absente ou vide.')
  }
  const fichiers = new Map()
  if (correctif && j.cwd) {
    const { editionsDuCorrectif } = await import('./garde-ecriture-hors-copie.mjs')
    // fix-ok: supprimer puis recréer le même fichier comptait deux tentatives dans un seul appel.
    for (const e of editionsDuCorrectif(commande)) {
      const chemin = resolve(j.cwd, e.chemin)
      const cle = process.platform === 'win32' ? chemin.toLowerCase() : chemin
      const fichier = fichiers.get(cle)
      if (fichier) {
        fichier.avant += e.avant
        fichier.apres += e.apres
      } else fichiers.set(cle, { ...e, chemin })
    }
  }
  if (correctif && !fichiers.size)
    return avant ? sortieDuRefus('Correctif sans cible identifiable.') : undefined
  const chemins = correctif ? Array.from(fichiers.values(), e => e.chemin) : undefined
  const confirme = correctif && j.hook_event_name === 'PostToolUse' && /^Exit code: 0\\b/.test(j.tool_response)
  const resultat = avant || (correctif && j.hook_event_name === 'PostToolUse')
    ? controlerAppel(j, chemins, confirme) : undefined
  if (resultat?.continue === false) {
    // PreToolUse ignore continue:false et exécuterait quand même l'outil.
    const signal = join(dossier, 'coupe')
    writeFileSync(signal, '')
    if (${chat}) {
      // Rendre le refus tout de suite laissait Codex rappeler le modèle avant son arrêt.
      // Le contrôle reste en attente avec l'outil jusqu'à l'arrêt du processus. Si seul
      // le contrôle survit, le nettoyage du tour le libère. Le délai bloquant du CLI reste actif.
      await new Promise((fin) => {
        watchFile(signal, (etat) => {
          if (etat.nlink !== 0) return
          unwatchFile(signal)
          fin()
        })
      })
    }
    return sortieDuRefus(resultat.stopReason)
  }
  if (resultat?.hookSpecificOutput?.permissionDecision === 'deny' || !correctif ||
      !existsSync(join(dossier, 'cause-en-cours.mjs'))) return resultat

  const { signalerCause } = await import('./cause-en-cours.mjs')
  const messages = [resultat?.hookSpecificOutput?.additionalContext]
  for (const e of fichiers.values()) {
    const sortie = signalerCause(JSON.stringify({
      session_id: j.session_id, tool_name: 'Edit',
      etapeCodex: avant ? 'tentative' : 'confirmation',
      hook_event_name: confirme ? 'PostToolUse' : 'PostToolUseFailure',
      tool_input: { file_path: e.chemin, old_string: e.avant, new_string: e.apres }
    }))
    if (sortie) messages.push(JSON.parse(sortie).hookSpecificOutput.additionalContext)
  }
  const additionalContext = messages.filter(Boolean).join('\\n\\n')
  if (additionalContext) return { hookSpecificOutput: { hookEventName: j.hook_event_name, additionalContext } }
}

const sortie = await controler()
if (sortie) process.stdout.write(JSON.stringify(sortie))
`

/** Le résultat Bash du contrôle est du texte seul sur 0.177.4. Le code est dans item.completed.
 * fix-ok: le préfixe PowerShell de la commande empêche de reconnaître « npm test » et donc de compter les retouches après son échec. */
function commandeDuTerminal(texte: string): string {
  const commande =
    /^(?:"[^"]+"|\S+)\s+(?:-\w+\s+)*-(?:Command|lc|c)\s+([\s\S]+)$/i.exec(texte)?.[1] ?? texte
  return commande.replace(/^(['"])([\s\S]*)\1$/, '$2')
}

// Chaque groupe est ajouté à ceux du compte par -c, uniquement après vérification de leur confiance.
// https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/core/config.schema.json (HookHandlerConfig)
// Au bout des 10 s, Codex tue le contrôle et JETTE ce qu'il avait déjà écrit, sortie et erreurs (essayé sur
// 0.177.4). Avant l'outil, l'appel est bloqué avec un message propre à Codex ; après, le modèle ne reçoit
// rien. Écrire le message plus tôt dans le relais ne le sauverait donc pas.
function controles(
  evenement: 'PreToolUse' | 'PostToolUse',
  ...groupes: [string, string][]
): string[] {
  const panne = evenement === 'PreToolUse' ? ',onFailure="block"' : ''
  const liste = groupes.map(([matcher, script]) => {
    const commande = JSON.stringify(commandeCodexGardeNpm(script))
    return `{matcher="${matcher}",hooks=[{type="command",command=${commande},timeout=10${panne}}]}`
  })
  return ['-c', `hooks.${evenement}=[${liste.join(',')}]`]
}

/**
 * Les scripts de début et de fin de tour du projet. Codex annonce ces deux événements au même format
 * que Claude Code. Les délais du projet sont tenus par le relais, d'où l'absence de `timeout` ici : le
 * défaut de Codex (600 s) ne fait que le couvrir.
 */
async function controlesDeTour(
  evenements: string[],
  dossier: string,
  scripts: string
): Promise<string[]> {
  if (evenements.length === 0) return []
  const relaisDeTour = join(dossier, SCRIPT_SCRIPTS_DE_TOUR)
  await copierGardeDateeDuJour(join(scripts, SCRIPT_SCRIPTS_DE_TOUR), relaisDeTour)
  const commande = JSON.stringify(commandeCodexGardeNpm(relaisDeTour))
  return evenements.flatMap((evenement) => [
    '-c',
    `hooks.${evenement}=[{hooks=[{type="command",command=${commande}}]}]`
  ])
}

interface GardesCodex {
  config: string[]
  dossier: string
  nettoyer(): Promise<void>
  surveillerCoupe(couper: (erreur?: Error) => void): (() => void) | undefined
  terminal(commande: string, code: number, sortie: string): TestLu[]
}

export async function armerGardesCodex(opts: SendOptions, npm: string): Promise<GardesCodex> {
  const execution = opts.execution
  if (!execution) throw new Error('Contrat d’exécution Codex absent')
  const { dossier, scriptsDeTour, nettoyer } = await preparerGardesTour(
    opts,
    'codex',
    execution.cwd
  )
  const chat = Boolean(opts.conversationId?.trim())
  const lectureSeule = execution.sandbox === 'read-only'
  try {
    if (!lectureSeule)
      await copierGardeDateeDuJour(
        join(dirname(npm), SCRIPT_GARDE_ECRITURE),
        join(dossier, SCRIPT_GARDE_ECRITURE)
      )
    const script = join(dossier, 'garde-codex-tour.mjs')
    await writeFile(script, relais(chat, lectureSeule), 'utf8')
    const config = controles('PreToolUse', ['.*', script])
    const apres: [string, string][] = []
    if (chat) {
      const tests = join(dossier, SCRIPT_TESTS_NON_COMPTES)
      await writeFile(tests, scriptHookTestsNonComptes(), 'utf8')
      apres.push(['^Bash$', tests])
    } else if (!lectureSeule) {
      if (!(await signalDeCauseDuLancement(dossier, execution)))
        throw new Error('Impossible de préparer le suivi des modifications de Codex.')
    }
    if (!lectureSeule) apres.push(['^apply_patch$', script])
    if (apres.length) config.push(...controles('PostToolUse', ...apres))
    config.push(...(await controlesDeTour(Object.keys(scriptsDeTour), dossier, dirname(npm))))
    // fix-ok: le témoin temporaire disparaissait au nettoyage si aucun correctif ne suivait l’échec.
    const etat = etatDeCauseDuRun(execution) ?? join(dossier, FICHIER_D_ETAT)
    return {
      config,
      dossier,
      nettoyer,
      surveillerCoupe: (couper) => {
        if (!chat) return
        try {
          const veille = surveillerDossier(dossier, {}, (_, nom) => {
            if (nom === 'coupe' && existsSync(join(dossier, 'coupe'))) {
              veille.close()
              couper()
            }
          })
          veille.once('error', couper)
          return () => veille.close()
        } catch (erreur) {
          couper(erreur instanceof Error ? erreur : new Error(String(erreur)))
          return
        }
      },
      terminal: (commande, code, sortie) => {
        const ligne = commandeDuTerminal(commande)
        if (chat) return testsDuTerminal(ligne, { codeDeSortie: code, sortie }, execution.cwd)
        if (code !== 0 && !lectureSeule && COMMANDE_VERIFICATION.test(ligne)) {
          memoriserEchecVerification({
            etat,
            existe: existsSync,
            lire: (chemin) => readFileSync(chemin, 'utf8'),
            ecrire: writeFileSync
          })
        }
        return []
      }
    }
  } catch (erreur) {
    await nettoyer()
    throw erreur
  }
}
