// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./Markdown', () => ({
  Markdown: ({ text }: { text: string }) => createElement('span', null, text),
  extractRecommendation: (): string | null => null
}))

const { chatApi, installRafShim, mountChat } = await import('./ChatView.harness')
const { lireLaFiche } = await import('../../../shared/fiche-projet')
type Harness = Awaited<ReturnType<typeof mountChat>>

/**
 * « MA VUE » (maquette choisie le 2026-12-17) : la liste se classe par état, par projet ou par jour,
 * d'un clic, et l'app s'en souvient. ENTRÉES QUI DOIVENT FAIRE ÉCHOUER CES TESTS : une position du
 * sélecteur sans effet sur la liste, un choix perdu au lancement suivant, un fil présent deux fois,
 * une ligne sans date, un fil lu resté sous « Terminé, non lu ».
 */
describe('ChatView — « Ma vue »', () => {
  beforeAll(installRafShim)
  let h: Harness | null = null
  const MAINTENANT = new Date(2026, 11, 17, 10, 0).getTime()
  const MIN = 60_000
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: MAINTENANT })
    // Un fil est « non lu » s'il a bougé depuis sa dernière visite.
    window.localStorage.setItem(
      'autowin.conversations.vues',
      JSON.stringify({ lu: MAINTENANT, rate: MAINTENANT })
    )
  })
  afterEach(async () => {
    await h?.unmount()
    h = null
    window.localStorage.clear()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  const fil = (id: string, ilYA: number, projectPath: string, surplus = {}): object => ({
    id,
    title: `Fil ${id}`,
    provider: 'codex',
    messages: [],
    messageCount: 2,
    lastMessageRole: 'assistant',
    lastAssistantStatus: 'completed',
    updatedAt: MAINTENANT - ilYA,
    lastUserMessageAt: MAINTENANT - ilYA,
    projectPath,
    ...surplus
  })
  const FILS = [
    fil('demande', 12 * MIN, 'D:\\Jeu', { lastAssistantAsksUser: true }),
    fil('fini', 30 * MIN, 'D:\\Autowin'),
    fil('lu', 26 * 60 * MIN, 'D:\\Autowin'),
    fil('rate', 49 * 60 * MIN, 'D:\\Jeu', { lastAssistantStatus: 'failed' })
  ]
  const monter = async (surplus = {}): Promise<void> => {
    h = await mountChat(
      chatApi({
        ...surplus,
        conversations: vi.fn().mockResolvedValue(FILS),
        conversation: vi.fn(async (id: string) => FILS.find((f) => (f as { id: string }).id === id))
      })
    )
  }
  const choix = (vue: string): HTMLButtonElement =>
    h!.container.querySelector(`.conv-vues [data-vue="${vue}"]`) as HTMLButtonElement
  const rechercher = async (texte: string): Promise<void> => {
    const champ = h!.container.querySelector('.conv-search input') as HTMLInputElement
    const poser = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    await act(async () => {
      poser?.call(champ, texte)
      champ.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  /** La liste telle qu'affichée : chaque groupe, son compte, ses fils et leur date. */
  const liste = (): Array<[string, string, string[]]> => {
    const groupes: Array<[string, string, string[]]> = []
    for (const el of h!.container.querySelector('.conv-list')!.children) {
      if (el.classList.contains('conv-group'))
        groupes.push([
          el.querySelector('.conv-group-label')?.textContent ?? '',
          el.querySelector('.conv-group-count')?.textContent ?? '',
          []
        ])
      else if (el.classList.contains('conv-item'))
        groupes
          .at(-1)?.[2]
          .push(
            `${el.getAttribute('data-conversation-id')} ${el.querySelector('.conv-age')?.textContent}`
          )
    }
    return groupes
  }

  const PAR_ETAT = [
    ['Ta réponse attendue', '1', ['demande 12 min']],
    ['Terminé, non lu', '1', ['fini 30 min']],
    ['À reprendre', '1', ['rate 2 j']],
    ['À jour', '1', ['lu 1 j']]
  ]

  it('classe par état d’office, puis par projet ou par jour d’un clic, sans jamais doubler un fil', async () => {
    await monter()
    expect(choix('etat').getAttribute('aria-checked')).toBe('true')
    expect(liste()).toEqual(PAR_ETAT)

    await act(async () => choix('projet').click())
    expect(choix('etat').getAttribute('aria-checked')).toBe('false')
    expect(liste()).toEqual([
      ['Jeu', '2', ['demande 12 min', 'rate 2 j']],
      ['Autowin', '2', ['fini 30 min', 'lu 1 j']]
    ])

    await act(async () => choix('jour').click())
    expect(liste()).toEqual([
      ['Aujourd’hui', '2', ['demande 09:48', 'fini 09:30']],
      ['Hier', '1', ['lu 08:00']],
      ['Mardi', '1', ['rate 09:00']]
    ])
  })

  it('un fil passé dans sa copie de travail reste sous son projet, sans groupe à son nom', async () => {
    const copie = 'D:\\Autowin\\copies-de-taches\\conv-9'
    FILS.push(
      fil('copie', 5 * MIN, copie, { copieDuFil: { chemin: copie, dossierAvant: 'D:\\Autowin' } })
    )
    await monter()
    FILS.pop()
    await act(async () => choix('projet').click())
    expect(liste().map(([nom]) => nom)).toEqual(['Autowin', 'Jeu'])
    expect(liste()[0][2][0]).toBe('copie 5 min')
  })

  it('retrouve la vue choisie au lancement suivant', async () => {
    await monter()
    await act(async () => choix('jour').click())
    await h!.unmount()
    await monter()
    expect(choix('jour').getAttribute('aria-checked')).toBe('true')
    expect(liste()[0][0]).toBe('Aujourd’hui')
  })

  it('se change au clavier : une étape de tabulation, puis les flèches, en boucle', async () => {
    await monter()
    expect([...h!.container.querySelectorAll('.conv-vues [tabindex="0"]')]).toEqual([choix('etat')])
    const fleche = async (key: string): Promise<void> =>
      act(async () => {
        document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
      })
    choix('etat').focus()
    await fleche('ArrowRight')
    expect(document.activeElement).toBe(choix('projet'))
    expect(choix('projet').getAttribute('aria-checked')).toBe('true')
    await fleche('ArrowLeft')
    await fleche('ArrowLeft')
    expect(choix('jour').getAttribute('aria-checked')).toBe('true')
  })

  it('ouvrir un fil non lu le passe sous « À jour »', async () => {
    await monter()
    await act(async () =>
      (
        h!.container.querySelector('[data-conversation-id="fini"] .conv-pick') as HTMLElement
      ).click()
    )
    expect(liste().map(([nom]) => nom)).not.toContain('Terminé, non lu')
    expect(liste().at(-1)).toEqual(['À jour', '2', ['fini 30 min', 'lu 1 j']])
  })

  it('« Quêtes » est un onglet au-dessus du classement, qui reste choisi et s’y change', async () => {
    const onglet = (nom: string): HTMLButtonElement =>
      h!.container.querySelector(`[data-testid="conv-onglets"] [data-onglet="${nom}"]`)!
    const quetes = (): Element | null => h!.container.querySelector('[data-testid="conv-quetes"]')
    await monter()
    await act(async () => choix('projet').click())
    await act(async () => onglet('quetes').click())
    expect(quetes()).not.toBeNull()
    expect(h!.container.querySelector('.conv-list')).toBeNull()
    expect(choix('projet').getAttribute('aria-checked')).toBe('true')
    await act(async () => choix('jour').click())
    expect(quetes()).not.toBeNull()

    await h!.unmount()
    await monter()
    expect(onglet('quetes').getAttribute('aria-selected')).toBe('true')

    // Une recherche vise les fils ; revenir aux quêtes l'efface.
    await rechercher('Fil lu')
    expect(quetes()).toBeNull()
    expect(onglet('fils').getAttribute('aria-selected')).toBe('true')
    expect(liste().flatMap(([, , fils]) => fils)).toHaveLength(1)
    await act(async () => onglet('quetes').click())
    expect(quetes()).not.toBeNull()

    await act(async () => onglet('fils').click())
    expect(liste()[0][0]).toBe('Aujourd’hui')
  })

  it('le guide d’un fil ouvre l’onglet « Quêtes », sans changer le classement', async () => {
    const quete = {
      titre: 'La page d’accueil',
      moment: 'bases',
      suivi: { fil: 'lu', etat: 'en-cours' }
    }
    await monter({
      guideLire: async () => ({
        fiche: lireLaFiche('# Recettes\n\n## Réussi quand\n\n- R1 : Je cherche → je trouve\n'),
        chemin: {
          cle: 'D:\\Autowin',
          quetes: [quete],
          finies: 0,
          enchaine: true,
          abouti: false,
          etude: 'faite'
        },
        essai: { statut: 'arrete', tourne: false, lignes: [] }
      })
    })
    await act(async () => choix('jour').click())
    await h!.click('[data-conversation-id="lu"] .conv-pick')
    await act(async () => h!.container.querySelector<HTMLElement>('.guide-ouvrir')!.click())
    await act(async () => h!.container.querySelector<HTMLElement>('.guide-lien')!.click())
    expect(h!.container.querySelector('[data-testid="conv-quetes"]')).not.toBeNull()
    expect(choix('jour').getAttribute('aria-checked')).toBe('true')
  })

  it('un groupe se replie, garde son compte, et une recherche montre quand même ses fils', async () => {
    await monter()
    await h!.click('[data-testid="conv-group-etat-a-jour"] .conv-group-head')
    expect(liste().at(-1)).toEqual(['À jour', '1', []])
    await rechercher('Fil lu')
    expect(liste()).toEqual([['À jour', '1', ['lu 1 j']]])
  })
})
