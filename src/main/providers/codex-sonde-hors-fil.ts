import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import { Worker } from 'node:worker_threads'
import { CODE_VERROU_DE_LANCEMENT } from '../gel/verrou-de-lancement'

// La création de codex.exe seule a pris 15 s dans Windows. La sonde dialogue avec le CLI
// sur plusieurs lignes, donc execFileHorsFil (une sortie à la fin) ne suffit pas.
// Un seul canal conserve l'ordre des diagnostics, des réponses et de la fermeture.
const CODE_SONDE = `
const { parentPort: port, workerData } = require('node:worker_threads')
const { spawn } = require('node:child_process')
const { commande, args, env } = workerData
${CODE_VERROU_DE_LANCEMENT}
const enfant = lancerSousVerrou(() => spawn(commande, args, { windowsHide: true, stdio: 'pipe', env }))
const erreur = e => port.postMessage({ type: 'erreur', message: e.message, code: e.code })
enfant.once('spawn', () => port.postMessage({ type: 'pid', pid: enfant.pid }))
enfant.once('error', erreur)
enfant.stdin.on('error', erreur)
for (const type of ['stdout', 'stderr']) {
  enfant[type].on('data', octets => port.postMessage({ type, octets }))
  enfant[type].on('error', erreur)
}
port.on('message', message => {
  if (message.signal) enfant.kill(message.signal)
  else if (message.fin) enfant.stdin.end()
  else enfant.stdin.write(message.octets)
})
enfant.once('close', (code, signal) => {
  port.postMessage({ type: 'fin', code, signal })
  port.close()
})
`

type Retour =
  | { type: 'pid'; pid: number }
  | { type: 'erreur'; message: string; code?: string }
  | { type: 'stdout' | 'stderr'; octets: Uint8Array }
  | { type: 'fin'; code: number | null; signal: NodeJS.Signals | null }

interface SondeCodex extends EventEmitter {
  stdin: Writable
  stdout: PassThrough
  stderr: PassThrough
  pid: number | undefined
  exitCode: number | null
  signalCode: NodeJS.Signals | null
  kill(signal?: NodeJS.Signals): boolean
}

export function lancerSondeCodex(
  commande: string,
  args: string[],
  env: NodeJS.ProcessEnv
): SondeCodex {
  const fil = new Worker(CODE_SONDE, {
    eval: true,
    workerData: { commande, args, env: { ...env } }
  })
  let termine = false
  let echec = false
  const sonde: SondeCodex = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    stdin: new Writable({
      write(octets, _encodage, fin) {
        fil.postMessage({ octets })
        fin()
      },
      final(fin) {
        fil.postMessage({ fin: true })
        fin()
      }
    }),
    pid: undefined,
    exitCode: null,
    signalCode: null,
    kill(signal: NodeJS.Signals = 'SIGTERM') {
      if (termine) return false
      fil.postMessage({ signal })
      return true
    }
  })
  const echouer = (erreur: Error): void => {
    if (echec || termine) return
    echec = true
    sonde.emit('error', erreur)
  }
  fil.on('message', (message: Retour) => {
    switch (message.type) {
      case 'pid':
        sonde.pid = message.pid
        break
      case 'stdout':
      case 'stderr':
        sonde[message.type].write(message.octets)
        break
      case 'erreur':
        echouer(Object.assign(new Error(message.message), { code: message.code }))
        break
      case 'fin':
        termine = true
        sonde.exitCode = message.code
        sonde.signalCode = message.signal
        sonde.stdout.end()
        sonde.stderr.end()
        sonde.emit('close', message.code)
    }
  })
  fil.once('error', echouer)
  fil.once('exit', (code) => {
    if (!termine) echouer(new Error(`La sonde Codex s’est arrêtée avant sa réponse (${code})`))
  })
  return sonde
}
