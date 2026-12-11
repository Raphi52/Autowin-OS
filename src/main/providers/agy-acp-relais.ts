/**
 * Point d'entrée autonome du relais ACP `agy` (compilé en `out/main/agy-acp-relais.js`).
 *
 * Lit UNE ligne JSON (`AgyAcpEntree`) sur stdin, pilote `agy acp --stdio` et réémet le flux
 * traduit (dont le raisonnement en direct `thinking_delta`) sur stdout au format `stream-json`.
 */
import { executerRelaisAcp, type AgyAcpEntree } from './agy-acp'

function lireStdin(): Promise<string> {
  return new Promise((resoudre, rejeter) => {
    const morceaux: string[] = []
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', (m: string) => morceaux.push(m))
    process.stdin.on('end', () => resoudre(morceaux.join('')))
    process.stdin.on('error', rejeter)
  })
}

async function main(): Promise<void> {
  const brut = (await lireStdin()).trim()
  if (!brut) {
    process.stdout.write(
      JSON.stringify({
        event: 'result',
        result: { status: 'ERROR', error: 'entrée ACP vide' }
      }) + '\n'
    )
    process.exit(1)
  }

  let entree: AgyAcpEntree
  try {
    entree = JSON.parse(brut) as AgyAcpEntree
  } catch {
    process.stdout.write(
      JSON.stringify({
        event: 'result',
        result: { status: 'ERROR', error: 'entrée ACP JSON invalide' }
      }) + '\n'
    )
    process.exit(1)
  }

  const controleur = new AbortController()
  const couper = (): void => controleur.abort()
  process.on('SIGTERM', couper)
  process.on('SIGINT', couper)

  const code = await executerRelaisAcp(entree, {
    ecrireLigne: (ligne) => {
      process.stdout.write(ligne + '\n')
    },
    signal: controleur.signal
  })
  process.exit(code)
}

void main()
