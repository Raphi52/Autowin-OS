import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bornerResultatDeCommande } from '../chat/resultat-de-commande-borne'
import { resultatEnTexte } from '../skills/skill-node-mcp'
import type { CeQuiAEteFait } from './ce-qui-a-ete-fait'
import { AppCommandBus } from './commands'

/**
 * `conversation_read` rendait ce qui a été DIT, presque pas ce qui a été FAIT. Mesuré le 2026-12-17
 * sur les 150 fils actifs : 13 des 14 commandes d'un tour étaient invisibles, le bilan de fin de la
 * moitié des longues réponses tombait dans la coupe, et une lecture au-delà du plafond de l'app
 * perdait ses messages les plus RÉCENTS avec la note qui dit comment lire la suite.
 */
interface MessageLu {
  position: number
  text: string
  tronque?: boolean
  longueurReelle?: number
  suite?: string
  fait?: CeQuiAEteFait
}
interface Lecture {
  messages: MessageLu[]
  restentAvant: number
  restentApres: number
  note: string
}

function busAvec(messages: Array<Record<string, unknown>>): AppCommandBus {
  const conversation = {
    id: 'conv-1',
    title: 'fil',
    provider: 'claude',
    createdAt: 1,
    updatedAt: 2,
    messages: messages.map((message, ts) => ({ role: 'assistant', content: '', ts, ...message }))
  }
  return new AppCommandBus(
    {
      executionWorkspace: process.cwd(),
      conversations: { get: (id: string) => (id === 'conv-1' ? conversation : undefined) }
    } as never,
    () => undefined
  )
}

async function rendu(bus: AppCommandBus, args: Record<string, unknown>): Promise<unknown> {
  const resultat = await bus.exec('conversation_read', { id: 'conv-1', ...args })
  expect(resultat.error).toBeUndefined()
  return resultat.data
}
const lire = async (bus: AppCommandBus, args = {}): Promise<Lecture> =>
  (await rendu(bus, args)) as Lecture
const lireSeul = async (bus: AppCommandBus, depuis?: number): Promise<MessageLu> =>
  (await rendu(bus, { message: 0, ...(depuis === undefined ? {} : { depuis }) })) as MessageLu

const commande = (name: string, ok?: boolean, autres = {}): Record<string, unknown> => ({
  kind: 'action',
  name,
  ok,
  ...autres
})

describe('conversation_read — ce qui a été FAIT se lit, pas seulement ce qui a été dit', () => {
  let dossier: string
  let image: string
  beforeAll(() => {
    dossier = mkdtempSync(join(tmpdir(), 'lecture-complete-'))
    image = join(dossier, 'ecran.png')
    writeFileSync(image, 'png')
  })
  afterAll(() => rmSync(dossier, { recursive: true, force: true }))

  it('résume les commandes lancées, réussies comprises, avec leurs échecs', async () => {
    const { messages } = await lire(
      busAvec([
        {
          content: 'Tout est vert.',
          parts: [
            commande('sql_query', true),
            commande('sql_query', false),
            commande('sql_query', true),
            commande('remember', true),
            commande('orchestrate', undefined, { interrupted: true })
          ],
          actionsLog: [
            'Bash · npm test',
            'Bash en cours - 30 s - npm test',
            'Bash terminé - 2 min 5 s',
            'PowerShell_1 · dir',
            'PowerShell_2 · dir',
            'PowerShell_2 terminé - 0 s',
            'PowerShell_1 échoué - 1 s'
          ]
        }
      ])
    )
    expect(messages[0].fait?.commandes).toBe(
      'sql_query ×3 (1 échec), remember ×1, orchestrate ×1 (1 interrompu), ' +
        'Bash ×1, PowerShell ×2 (1 échec)'
    )
  })

  it('donne les fichiers écrits, et distingue « aucun » de « inconnu »', async () => {
    const { messages } = await lire(
      busAvec([
        { content: 'a', fichiersEcrits: ['d:/depot/a.ts', 'd:/depot/b.ts'] },
        { content: 'b', fichiersEcrits: [] },
        { content: 'c' }
      ])
    )
    expect(messages[0].fait?.fichiersEcrits).toEqual(['d:/depot/a.ts', 'd:/depot/b.ts'])
    expect(messages[1].fait?.fichiersEcrits).toEqual([])
    expect(messages[2]).not.toHaveProperty('fait')
  })

  it('donne les tests joués et leurs codes, dans l’ordre : le rouge puis le vert', async () => {
    const { messages } = await lire(
      busAvec([
        {
          content: 'a',
          testsDuTerminal: [
            { commande: 'npm test', codeDeSortie: 1 },
            { commande: 'npm run lint', codeDeSortie: 0 },
            { commande: 'npm test', codeDeSortie: 0 },
            { commande: 'npm test', codeDeSortie: 0, changementDeDossier: 'cd ../autre' }
          ]
        }
      ])
    )
    expect(messages[0].fait?.tests).toEqual([
      'npm test → code 1, 0',
      'npm run lint → code 0',
      'cd ../autre && npm test → code 0'
    ])
  })

  it('donne le chemin des images produites, et dit celles qui ont disparu', async () => {
    const artefact = (name: string, path: string): Record<string, unknown> => ({
      kind: 'artifact',
      artifact: { id: name, name, mimeType: 'image/png', kind: 'image', size: 3, path }
    })
    const { messages, note } = await lire(
      busAvec([
        {
          content: 'a',
          parts: [
            artefact('ecran.png', image),
            artefact('perdue.png', join(dossier, 'absente.png'))
          ]
        }
      ])
    )
    expect(messages[0].fait?.artefacts).toEqual([
      { name: 'ecran.png', chemin: image },
      { name: 'perdue.png', indisponible: true }
    ])
    expect(note).toContain('1 image(s) ou fichier(s) produit(s)')
  })

  it('reste COURT sur un tour énorme, dit ce qui manque, et le message seul rend tout', async () => {
    const fichiers = Array.from({ length: 50 }, (_, i) => `d:/depot/dossier/fichier-${i}.ts`)
    const bus = busAvec([{ content: 'a', fichiersEcrits: fichiers }])

    const { messages } = await lire(bus)
    expect(messages[0].fait?.fichiersEcrits).toEqual(fichiers.slice(-12))
    expect(messages[0].fait?.nonMontres).toBe('38 fichier(s) : relance avec message: 0')

    const seul = await lireSeul(bus)
    expect(seul.fait?.fichiersEcrits).toEqual(fichiers)
    expect(seul.fait?.nonMontres).toBeUndefined()
  })
})

describe('conversation_read — un long message garde son début ET son bilan de fin', () => {
  const debut = 'DEBUT du compte rendu. '
  const bilan = '\n\n✅ **Fait**\n1. Tout est vert.\n\n👉 **Recommandé**\nAucune suite.'
  const long = debut + 'x'.repeat(30_000) + bilan

  it('coupe au milieu, et dit où reprendre la partie absente', async () => {
    const bus = busAvec([{ content: long }])
    const { messages, note } = await lire(bus)
    const [message] = messages

    expect(message.text.startsWith(debut)).toBe(true)
    expect(message.text.endsWith(bilan)).toBe(true)
    expect(message.tronque).toBe(true)
    expect(message.longueurReelle).toBe(long.length)
    expect(message.text.length).toBeLessThan(4_100)
    expect(note).toContain('milieu')

    // La suite annoncée commence exactement là où le début gardé s'arrête : aucun trou.
    const depuis = Number(/depuis: (\d+)/.exec(message.suite ?? '')?.[1])
    const tete = message.text.slice(0, depuis)
    expect(long.startsWith(tete)).toBe(true)
    expect(long.startsWith(tete + (await lireSeul(bus, depuis)).text)).toBe(true)
  })

  it('ne touche pas à un message qui tient', async () => {
    const { messages } = await lire(busAvec([{ content: 'y'.repeat(4_000) }]))
    expect(messages[0].text).toBe('y'.repeat(4_000))
    expect(messages[0]).not.toHaveProperty('tronque')
  })
})

describe('conversation_read — une grosse lecture garde les messages RÉCENTS et la note', () => {
  // Des sauts de ligne et des guillemets : échappés, ils pèsent plus que leur longueur.
  const lourd = '"ligne"\n'.repeat(1_000)
  const messages = Array.from({ length: 150 }, (_, i) => ({ content: `message ${i} ${lourd}` }))

  it('tient sous le plafond de l’app, dernier message et note compris', async () => {
    const lecture = await lire(busAvec(messages), { derniers: 150 })
    const texte = resultatEnTexte(lecture)

    // Même borne que celle de l'app : un résultat qui tient la traverse inchangé. Comparé en
    // booléen, sinon un échec imprimerait 600 000 caractères.
    expect(bornerResultatDeCommande('conversation_read', texte) === texte).toBe(true)
    expect(lecture.messages.at(-1)?.position).toBe(149)
    expect(lecture.restentApres).toBe(0)
    expect(lecture.restentAvant).toBe(lecture.messages[0].position)
    expect(lecture.restentAvant).toBeGreaterThan(0)
    expect(lecture.note).toContain(`avant: ${lecture.restentAvant}`)
    expect(lecture.note).toContain('150 demande(s)')
  })

  it('remonter par `avant` rend tout le fil, sans trou ni doublon', async () => {
    const bus = busAvec(messages)
    const lus: number[] = []
    let appels = 0
    let avant: number | undefined
    while (avant !== 0 && appels++ < 20) {
      const lecture = await lire(bus, { derniers: 150, ...(avant === undefined ? {} : { avant }) })
      expect(resultatEnTexte(lecture).length).toBeLessThanOrEqual(120_000)
      lus.unshift(...lecture.messages.map((message) => message.position))
      avant = lecture.restentAvant
    }
    expect(lus).toEqual(messages.map((_, i) => i))
  })
})
