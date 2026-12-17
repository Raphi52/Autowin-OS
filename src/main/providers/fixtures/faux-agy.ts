import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'

/**
 * Fin réelle d'un tour Gemini dont le quota s'est vidé : deux gestes, puis le refus que le CLI déclare
 * pourtant « SUCCESS ». Le refus et le résultat sont mot pour mot ceux du CLI ; seules les sorties des
 * commandes ont été raccourcies.
 */
export const SORTIE_QUOTA_EPUISE = readFileSync(join(__dirname, 'agy-quota-epuise.jsonl'), 'utf8')

/** Un CLI `agy` qui écrit cette sortie puis se ferme ; `args` reçoit les arguments de chaque lancement. */
export function fauxSpawn(sortie: string, args: string[][] = []): never {
  return ((_bin: string, a: string[]) => {
    args.push(a)
    const enfant = new EventEmitter() as EventEmitter & {
      stdout: PassThrough
      stderr: PassThrough
      kill: () => void
    }
    enfant.stdout = new PassThrough()
    enfant.stderr = new PassThrough()
    enfant.kill = () => undefined
    setImmediate(() => {
      enfant.stdout.end(sortie)
      setImmediate(() => enfant.emit('close', 0))
    })
    return enfant
  }) as never
}
