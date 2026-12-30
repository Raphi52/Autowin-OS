import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { resumeDuFil } from '../store/conversations'
import type { AppCommandBus } from './commands'

/*
 * RACINE APP-DATA PROPRE A CHAQUE FICHIER QUI IMPORTE CETTE AIDE.
 *
 * `exec('orchestrate')` appelle `reuseOrCreateConvRun` AVANT `runTask` : cette fonction LIT tous les
 * `RUN.md` deja presents sous `runs/<convId>`. La racine de test partagee (`%TEMP%/autowin-tests-appdata`,
 * cf. vitest.config.ts) n'est jamais purgee, et chaque passe de la suite y ajoute des workspaces sous
 * `conv-1` — l'identifiant que ces tests utilisent partout. Mesure du 2026-08-26 : 10 037 workspaces,
 * dont AUCUN n'apparie la tache, donc un scan integral a chaque appel : 1,2 s cache chaud, 8,0 s a
 * froid, deux fois par test. Sous la suite complete, l'attente sur `runTask` expirait avant l'appel et
 * le test lisait un compteur encore a 0 (« expected +0 to be 1 »).
 *
 * Le cout croissait a CHAQUE execution de la suite : un plafond plus long n'aurait fait que reculer la
 * date du rouge. La racine isolee remet le scan a O(1) — et ces fichiers cessent d'alimenter le tas.
 *
 * L'isolation passe par `process.env.APPDATA`, PAS par `configureAutowinAppDataBase` : la base
 * configuree l'emporte sur l'environnement, donc elle neutraliserait le `process.env.APPDATA` que
 * plusieurs de ces tests posent deja pour s'isoler (3 d'entre eux virent au rouge, leurs spools de
 * traces fuyant les uns dans les autres). Meme levier que le leur : leur surcharge locale gagne.
 *
 * Les attentes restent des attentes sur CONDITION (`attendreQue`) : la seule horloge est celle du test.
 */
let racineAppData: string
let appDataPrecedent: string | undefined
beforeAll(() => {
  racineAppData = mkdtempSync(join(tmpdir(), 'aos-commands-appdata-'))
  appDataPrecedent = process.env.APPDATA
  process.env.APPDATA = racineAppData
})
afterAll(() => {
  if (appDataPrecedent === undefined) delete process.env.APPDATA
  else process.env.APPDATA = appDataPrecedent
  supprimerArbre(racineAppData)
})

/** Un `AutowinOS` réduit à ce que le bus de commandes appelle ; chaque test remplace ce qu’il observe. */
export function fakeOs(): any {
  const conversations = new Map<
    string,
    {
      id: string
      title: string
      category: string
      provider: string
      messages: Array<{ role: 'user' | 'assistant'; content: string; ts: number }>
      runPaths: string[]
      // Une Conversation reelle porte toujours ces dates : le fake doit avoir la meme forme, sinon
      // il valide un `get_state` qui ne saurait pas dater ses conversations.
      createdAt: number
      updatedAt: number
    }
  >()
  const calls: { setRole: number; attachRun: number; runTask: number; lastTask?: string } = {
    setRole: 0,
    attachRun: 0,
    runTask: 0
  }
  conversations.set('conv-1', {
    id: 'conv-1',
    title: 'A garder',
    category: 'claude',
    provider: 'claude',
    messages: [{ role: 'user', content: 'le worktree est resté ouvert', ts: 1 }],
    runPaths: [],
    createdAt: 1,
    // Posterieur au dernier message utilisateur : c'est exactement le cas qui trompait la lecture
    // de la « derniere conversation » (une touche non-utilisateur remonte la conversation).
    updatedAt: 42
  })
  return {
    executionWorkspace: process.cwd(),
    conversations: {
      get: (id: string) => conversations.get(id),
      remove: (id: string) => conversations.delete(id),
      // fix-ok: cause mesurée — `listAvecMessages is not a function` : le kaizen (orchestration-tache.ts)
      // lit encore les messages ; la fixture doit garder les deux lectures, pas seulement le résumé.
      listAvecMessages: () => [...conversations.values()],
      // Le kaizen et la carte lisent la version texte : la fixture la porte aussi, comme `listAvecMessages`.
      listAvecTexte: () => [...conversations.values()],
      listResumes: () => [...conversations.values()].map(resumeDuFil),
      rangerDansDossier: (id: string, projectPath: string | null) => {
        const conversation = conversations.get(id)
        if (!conversation) return undefined
        return Object.assign(conversation, { projectPath: projectPath ?? undefined })
      },
      attachRun: () => {
        calls.attachRun += 1
        return { id: 'conv-1', runPaths: [] }
      }
    },
    registry: { ids: () => ['claude'] },
    // Conflit résolu : les deux côtés ajoutaient le MÊME `getBinding` au double, avec deux
    // formulations du pourquoi. `getBinding` est appelé par trois chemins d'`orchestrate`
    // (`commands.ts:1304, 1378, 1516`) pour nommer le modèle du run ; le double ne l'exposait pas,
    // donc huit tests recevaient « this.os.roles.getBinding is not a function ». `model` reste absent
    // pour que le repli `?? 'autowin'` soit exercé. Un double qui ne suit pas son original ne teste
    // plus rien.
    roles: { all: () => ({}), getBinding: () => ({ provider: 'claude' }) },
    runsWithGate: () => [],
    budget: () => ({ spent: 0 }),
    setRole: () => {
      calls.setRole += 1
      return {}
    },
    listBrains: () => [],
    loadBrainGraph: () => ({ nodes: [], links: [] }),
    runTask: async (task: string) => {
      calls.runTask += 1
      calls.lastTask = task
      // Conflit résolu en gardant le retour le PLUS COMPLET des deux : `phaseOutputs` est REQUIS
      // par le type de retour (`orchestrator.ts:327`) et `commands.ts:1300` fait
      // `r.phaseOutputs.flatMap(...)` sans garde — à raison. Le double l'omettait, donc
      // l'orchestration mourait sur « Cannot read properties of undefined (reading 'flatMap') ».
      // `task` et `gateReasons` viennent de l'autre côté du conflit : un double plus riche que le
      // contrat ne coûte rien, un double plus pauvre teste une fiction.
      return {
        task,
        gateBlocked: false,
        gateReasons: [],
        valid: true,
        costUsd: 0,
        result: '',
        phaseOutputs: []
      }
    },
    chat: async () => ({ text: '', provider: 'claude', systemInjected: false }),
    calls
  }
}

/**
 * La suite du projet édité, sans `npm` : rouge si `code.ts` ne se lit plus, verte sinon. Démarrer npm prenait
 * plus de 20 s poste chargé. Le vrai lancement a ses tests : `edit-file-portee.test.ts`.
 */
export const suiteSimulee: AppCommandBus['spawnVerify'] = async (_argv, cwd, command) => {
  const code = join(cwd, 'code.ts')
  const casse = existsSync(code) && readFileSync(code, 'utf8').includes('export const =')
  return { allowed: true, ok: !casse, exitCode: casse ? 1 : 0, command, output: '' }
}
