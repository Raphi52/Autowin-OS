import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { appels, appelUnique, lireLeCode } from '../app/structure-du-code.test-helpers'
import { resoudreBash } from '../chat/relance-taches-de-fond'
import { DELAI_COMMANDE_MAX_MS, envDelaisCommandes } from './claude'

describe('délais d’une commande du terminal des agents Claude', () => {
  it('rend la main après 5 min par défaut, et laisse l’agent demander jusqu’à 2 h', () => {
    expect(envDelaisCommandes({})).toEqual({
      BASH_DEFAULT_TIMEOUT_MS: '300000',
      BASH_MAX_TIMEOUT_MS: '7200000'
    })
  })

  it('laisse le dernier mot à une valeur déjà posée, variable par variable', () => {
    expect(envDelaisCommandes({ BASH_DEFAULT_TIMEOUT_MS: '5000' })).toEqual({
      BASH_MAX_TIMEOUT_MS: String(DELAI_COMMANDE_MAX_MS)
    })
    expect(
      envDelaisCommandes({ BASH_DEFAULT_TIMEOUT_MS: '5000', BASH_MAX_TIMEOUT_MS: '9000' })
    ).toEqual({})
  })

  it('est câblé dans l’environnement du CLI lancé, sans condition d’outil direct', () => {
    const claude = lireLeCode('src/main/providers/claude.ts')
    const [ajout] = appels(claude, 'envDelaisCommandes')
    // Étalé tel quel, au premier niveau : une condition le laisserait absent d'une partie des lancements.
    expect(ts.isSpreadAssignment(ajout!.parent)).toBe(true)
    expect(ajout!.parent.parent.parent).toBe(appelUnique(claude, 'environnementAgent'))
  })
})

/**
 * Une commande qui attend une saisie ne doit pas tenir jusqu'à son délai : c'est le
 * mod chargé par le CLI (`mods/autowin/hooks/regles.js`) qui ferme l'entrée. Ici, l'autre côté de la
 * borne : ce qui reçoit VRAIMENT un texte continue de le lire.
 */
describe('l’entrée fermée d’une commande Bash', () => {
  const racine = join(__dirname, '..', '..', '..')

  async function jouer(commande: string): Promise<string> {
    const regles = (await import(
      pathToFileURL(join(racine, 'mods', 'autowin', 'hooks', 'regles.js')).href
    )) as { fermerLaSaisie: (c: string) => string }
    return new Promise((resolve) => {
      // Un tube ouvert que personne n'écrit ni ne ferme, comme dans le CLI.
      const p = spawn(resoudreBash(), ['-c', regles.fermerLaSaisie(commande)], {
        cwd: racine,
        stdio: ['pipe', 'pipe', 'ignore']
      })
      let sortie = ''
      const garde = setTimeout(() => {
        sortie += 'FIGÉE'
        p.stdin.end()
      }, 10_000)
      p.stdout.on('data', (d) => (sortie += String(d)))
      p.on('close', () => {
        clearTimeout(garde)
        resolve(sortie.trim())
      })
    })
  }

  it.each([
    ['`cat` seul rend la main', "cat; echo 'a < b'", 'a < b'],
    ['un heredoc est lu', "cat <<'E'\ntexte\nE", 'texte'],
    ['un tube est lu', "echo 'a < b' | cat", 'a < b'],
    ['un fichier redirigé est lu', 'head -c 1 < package.json', '{']
  ])(
    '%s',
    async (_cas, commande, attendu) => {
      expect(await jouer(commande)).toBe(attendu)
    },
    30_000
  )
})
