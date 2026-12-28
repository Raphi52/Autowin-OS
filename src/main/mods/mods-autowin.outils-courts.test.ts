import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { CATALOG } from '../commands/commands'

/** Ordre rendu par le mod 5 (`mods/autowin/hooks/outils-courts.js`). Le vrai CLI : `appels-voisins.vrai-cli.test.ts`. */
type Morceau = { kind: string; index?: number; name?: string; n?: number }
interface Regle {
  OUTILS_COURTS: readonly string[]
  RETENUE_MAX_MS: number
  outilsCourtsDAbord(
    flux: AsyncGenerator<Morceau, string>,
    maintenant: () => number | Promise<number>
  ): AsyncGenerator<Morceau, string>
}
const charger = async (): Promise<Regle> =>
  (await import(
    pathToFileURL(join(__dirname, '../../../mods/autowin/hooks/outils-courts.js')).href
  )) as Regle

const LONG = 'Bash'
const COURT = 'mcp__autowin__remember'

/** Les morceaux d'un appel : son début, ses arguments, la fin de son bloc. */
const appel = (index: number, name: string): Morceau[] => [
  { kind: 'tool', index, name },
  { kind: 'input', index },
  { kind: 'engine', n: index }
]
const STOP: Morceau = { kind: 'stop' }

async function passer(
  morceaux: Morceau[],
  horloge: () => number = () => 0
): Promise<{ rendus: Morceau[]; fin: string }> {
  const { outilsCourtsDAbord } = await charger()
  const source = (async function* (): AsyncGenerator<Morceau, string> {
    yield* morceaux
    return 'réponse'
  })()
  const flux = outilsCourtsDAbord(source, horloge)
  const rendus: Morceau[] = []
  for (;;) {
    const x = await flux.next()
    if (x.done) return { rendus, fin: x.value }
    rendus.push(x.value)
  }
}

describe('mod 5 — un outil rapide de l’app passe avant la commande du même message', () => {
  it('le bloc entier passe devant, chacun garde ses morceaux, la réponse est rendue telle quelle', async () => {
    const [a, b, c] = [appel(1, LONG), appel(2, 'PowerShell'), appel(3, COURT)]
    const texte = { kind: 'text', index: 0 }
    const { rendus, fin } = await passer([texte, ...a, ...b, ...c, STOP])
    expect(rendus).toEqual([texte, ...c, ...a, ...b, STOP])
    expect(fin).toBe('réponse')
  })

  it('un outil qui dépend du terminal, un autre serveur ou une édition gardent leur place', async () => {
    for (const nom of [
      'mcp__autowin__proprietaire_fichier',
      'mcp__autowin__plan_de_lots',
      'mcp__autre__remember',
      'Edit',
      'Read'
    ]) {
      const recu = [...appel(0, LONG), ...appel(1, nom), STOP]
      expect((await passer(recu)).rendus).toEqual(recu)
    }
  })

  it('sans commande, rien n’est retenu : chaque morceau part dès son arrivée', async () => {
    const { outilsCourtsDAbord } = await charger()
    const source = (async function* (): AsyncGenerator<Morceau, string> {
      yield { kind: 'text', index: 0 }
      throw new Error('le morceau suivant ne devait pas être lu')
    })()
    expect((await outilsCourtsDAbord(source, () => 0).next()).value).toEqual({
      kind: 'text',
      index: 0
    })
  })

  it('une réponse coupée ou recommencée repart dans l’ordre reçu, sans rien perdre', async () => {
    const coupee = [...appel(0, LONG), ...appel(1, COURT)]
    expect((await passer(coupee)).rendus).toEqual(coupee)
    const reprise = [
      ...coupee,
      { kind: 'engine', n: 99 },
      ...appel(0, LONG),
      ...appel(1, COURT),
      STOP
    ]
    expect((await passer(reprise)).rendus).toEqual(reprise)
  })

  it('une commande n’est retenue que jusqu’à la limite', async () => {
    const { RETENUE_MAX_MS } = await charger()
    const recu = [...appel(0, LONG), ...appel(1, COURT), STOP]
    // L'horloge saute après la première lecture, celle du début de la retenue.
    const saut = (ms: number) => {
      let lu = 0
      return () => (lu++ === 0 ? 0 : ms)
    }
    expect((await passer(recu, saut(RETENUE_MAX_MS + 1))).rendus).toEqual(recu)
    expect((await passer(recu, saut(RETENUE_MAX_MS))).rendus[0].name).toBe(COURT)
  })

  it('chaque nom de la liste est un vrai outil de l’app, servi en direct', async () => {
    const servis = CATALOG.filter((c) => c.horsCanalNatif === undefined).map(
      (c) => `mcp__autowin__${c.name}`
    )
    for (const nom of (await charger()).OUTILS_COURTS) expect(servis).toContain(nom)
  })
})
