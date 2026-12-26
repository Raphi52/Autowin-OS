// @vitest-environment happy-dom
/**
 * REPRENDRE LES CONVERSATIONS COUPÉES PAR LE QUOTA.
 *
 * Demande du 2026-09-05 : « travaille pour reprendre les convers à pastille rouge qui viennent de
 * perdre leur quota ». Deux comportements se verrouillent ici, parce qu'ils sont exactement ce qui
 * distingue ce bouton d'un bouton « relancer tout » inutilisable :
 *  1. il ne s'affiche PAS quand aucune conversation n'est coupée par le quota ;
 *  2. il ne relance QUE celles-là — une pastille rouge tombée sur une vraie erreur ne bouge pas.
 *
 * Forme choisie sur maquette : une pastille comptée à côté du « + », qui ouvre la liste des fils à cocher.
 */
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chatApi, conversation, installRafShim, mountChat } from './ChatView.harness'

installRafShim()

const coupee = (id: string, erreur?: string): Record<string, unknown> => ({
  ...conversation(id),
  lastMessageRole: 'assistant',
  lastAssistantStatus: 'failed',
  ...(erreur ? { lastAssistantError: erreur } : {})
})

const PASTILLE = '[data-testid="conv-reprise-pastille"]'
const PANNEAU = '[data-testid="conv-reprise-panneau"]'
const BOUTON = '[data-testid="conv-reprise-bouton"]'
const pastille = (c: HTMLElement): HTMLButtonElement | null => c.querySelector(PASTILLE)
const bouton = (c: HTMLElement): HTMLButtonElement | null => c.querySelector(BOUTON)

/** Une ligne du panneau : « [x] titre · à droite », ce que l'utilisateur lit. */
const lignes = (c: HTMLElement): string[] =>
  [...c.querySelectorAll('[data-testid="conv-reprise-fil"]')].map(
    (l) =>
      `[${l.querySelector('input')?.checked ? 'x' : ' '}] ${l.querySelector('.conv-reprise-heure')?.textContent}`
  )
const aides = (c: HTMLElement): string[] =>
  [...c.querySelectorAll<HTMLElement>('[data-testid="conv-reprise-fil"]')].map((l) => l.title)
async function cocher(c: HTMLElement, rang: number): Promise<void> {
  await act(async () =>
    c.querySelectorAll<HTMLInputElement>('[data-testid="conv-reprise-fil"] input')[rang].click()
  )
}

describe('pastille des conversations coupées par le quota', () => {
  it("n'existe pas quand aucune conversation n'est coupée par le quota", async () => {
    const vue = await mountChat(
      chatApi({
        conversations: vi
          .fn()
          .mockResolvedValue([conversation('A'), coupee('B', 'TypeError: boom')])
      })
    )
    expect(pastille(vue.container)).toBeNull()
    await vue.unmount()
  })

  it('compte et relance UNIQUEMENT les fils dont le tour est mort sur le quota', async () => {
    const resumePilotChat = vi.fn().mockResolvedValue({ ok: true, cancelled: false, turnId: 't' })
    const vue = await mountChat(
      chatApi({
        conversations: vi
          .fn()
          .mockResolvedValue([
            conversation('A'),
            coupee('B', 'Claude usage limit reached'),
            coupee('C', 'TypeError: boom'),
            coupee('D', 'insufficient_quota')
          ]),
        resumePilotChat
      })
    )
    expect(pastille(vue.container)?.textContent).toBe('2')

    await vue.click(PASTILLE)
    expect(bouton(vue.container)?.textContent).toBe('Reprendre les 2 cochées')
    await vue.click(BOUTON)
    await vi.waitFor(() => expect(resumePilotChat).toHaveBeenCalledTimes(2))
    expect(resumePilotChat.mock.calls.map(([id]) => id)).toEqual(['B', 'D'])
    await vue.unmount()
  })

  it('un fil décoché ne part pas', async () => {
    const resumePilotChat = vi.fn().mockResolvedValue({ ok: true, cancelled: false, turnId: 't' })
    const vue = await mountChat(
      chatApi({
        conversations: vi
          .fn()
          .mockResolvedValue([
            coupee('B', 'insufficient_quota'),
            coupee('D', 'insufficient_quota')
          ]),
        resumePilotChat
      })
    )
    await vue.click(PASTILLE)
    await cocher(vue.container, 0)
    expect(bouton(vue.container)?.textContent).toBe('Reprendre la conversation cochée')
    await cocher(vue.container, 1)
    expect(bouton(vue.container)?.disabled).toBe(true)
    await cocher(vue.container, 1)
    await vue.click(BOUTON)
    await vi.waitFor(() => expect(resumePilotChat).toHaveBeenCalled())
    expect(resumePilotChat.mock.calls.map(([id]) => id)).toEqual(['D'])
    // Le clic referme le panneau : le compte rendu prend sa place.
    expect(vue.container.querySelector(PANNEAU)).toBeNull()
    await vue.unmount()
  })

  it('fermée au départ ; le chevron et Échap replient le panneau, la pastille reste', async () => {
    const vue = await mountChat(
      chatApi({
        conversations: vi.fn().mockResolvedValue([coupee('B', 'insufficient_quota')])
      })
    )
    expect(vue.container.querySelector(PANNEAU)).toBeNull()
    await vue.click(PASTILLE)
    await vue.click('[data-testid="conv-reprise-fermer"]')
    expect(vue.container.querySelector(PANNEAU)).toBeNull()
    await vue.click(PASTILLE)
    await act(async () => {
      bouton(vue.container)?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      )
    })
    expect(vue.container.querySelector(PANNEAU)).toBeNull()
    expect(pastille(vue.container)).not.toBeNull()
    await vue.unmount()
  })

  /**
   * TOUS LES FILS PARTENT AU CLIC (demande du 2026-11-11 : « ça devrait les relancer tous en même
   * temps, pas les queue »). La reprise attendait la FIN de chaque tour avant de lancer le suivant :
   * six fils coupés, cinq restaient à l'arrêt derrière un tour de plusieurs minutes — et déjà le
   * 2026-09-05, « j'ai cliqué, ça n'en a repris qu'une sur 3 ».
   */
  it('relance tous les fils en même temps, sans attendre la fin du premier', async () => {
    // Le premier tour ne finit jamais : en file, le second fil ne partirait pas.
    const resumePilotChat = vi
      .fn()
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValue({ ok: true, cancelled: false, turnId: 't' })
    const vue = await mountChat(
      chatApi({
        conversations: vi
          .fn()
          .mockResolvedValue([
            coupee('B', 'You’ve hit your session limit · resets 2am'),
            coupee('D', 'insufficient_quota')
          ]),
        resumePilotChat
      })
    )
    await vue.click(PASTILLE)
    await vue.click(BOUTON)
    await vi.waitFor(() => expect(resumePilotChat).toHaveBeenCalledTimes(2))
    expect(resumePilotChat.mock.calls.map(([id]) => id)).toEqual(['B', 'D'])
    // L'accusé de réception n'attend pas non plus la fin des tours : plus rien n'est en file.
    expect(
      vue.container.querySelector('[data-testid="conv-reprise-quota-notice"]')?.textContent
    ).toBe('2 conversations reprises.')
    expect(vue.container.textContent).not.toContain('en attente')
    await vue.unmount()
  })

  /**
   * L'ÉTAT DE CHAQUE FIL. Depuis qu'un fil repart seul, un fil coupé peut attendre son heure, ou ne
   * jamais repartir : à l'écran, les deux se confondaient. L'heure courte est à droite du titre, la
   * phrase entière, avec sa raison, dans l'infobulle.
   */
  describe('l’état de chaque fil coupé', () => {
    const MUR = "You've hit your session limit"
    const HEURE_MS = 3_600_000
    const fil = (id: string, repriseQuota: unknown): Record<string, unknown> => ({
      ...coupee(id, MUR),
      repriseQuota
    })
    const date = (ms: number, options: Intl.DateTimeFormatOptions): string =>
      new Date(ms).toLocaleString('fr-FR', options)
    const heure = (ms: number): string => date(ms, { hour: '2-digit', minute: '2-digit' })
    // Relatifs : une heure passée s'écrit autrement, et une date fixe finit toujours par l'être.
    const DANS_1H = Date.now() + HEURE_MS
    async function ouvrir(fils: unknown[]): Promise<Awaited<ReturnType<typeof mountChat>>> {
      const vue = await mountChat(chatApi({ conversations: vi.fn().mockResolvedValue(fils) }))
      await vue.click(PASTILLE)
      return vue
    }

    it('heure passée : « sous peu », sans heure à contredire', async () => {
      const vue = await ouvrir([fil('B', { etat: 'attente', reprendA: Date.now() - 60_000 })])
      expect(lignes(vue.container)).toEqual(['[x] sous peu'])
      expect(aides(vue.container)[0]).toContain('Repart seule sous peu.')
      await vue.unmount()
    })

    // Sous 24 h, une heure ne désigne qu'un instant ; au-delà, « 02:02 » taisait 44 h d'attente.
    it('sous 24 h l’heure suffit, au-delà le jour s’ajoute', async () => {
      const proche = Date.now() + 24 * HEURE_MS - 60_000
      const loin = Date.now() + 44 * HEURE_MS
      const vue = await ouvrir([
        fil('B', { etat: 'attente', reprendA: proche }),
        fil('D', { etat: 'attente', reprendA: loin })
      ])
      expect(lignes(vue.container)).toEqual([
        `[x] ${heure(proche)}`,
        `[x] ${date(loin, { day: 'numeric', month: 'short' })} ${heure(loin)}`
      ])
      expect(aides(vue.container)[0]).toContain(`Repart seule à ${heure(proche)}.`)
      expect(aides(vue.container)[1]).toContain(
        `Repart seule le ${date(loin, { weekday: 'long', day: 'numeric', month: 'long' })} à ${heure(loin)}.`
      )
      await vue.unmount()
    })

    it.each([
      ['aucune-heure', 'aucune heure de retour annoncée'],
      ['coupure-ancienne', 'coupure trop ancienne'],
      ['run', 'un run attend sa propre reprise'],
      ['plan-de-lots', 'plan de lots, jamais relancé seul'],
      ['inactive', 'conversation marquée inactive'],
      ['hors-du-chat', 'tour lancé hors du chat, ou d’origine inconnue'],
      ['branche', 'branche d’une conversation coupée'],
      ['relais-possible', 'un autre compte peut prendre la suite']
    ])('à la main, avec sa raison : %s', async (raison, texte) => {
      const vue = await ouvrir([fil('B', { etat: 'manuelle', raison })])
      expect(aides(vue.container)[0]).toContain(`À relancer à la main : ${texte}.`)
      await vue.unmount()
    })

    it('coché d’office : ce qui repart seul, pas ce qui attend à la main', async () => {
      const vue = await ouvrir([
        fil('B', { etat: 'manuelle', raison: 'plan-de-lots' }),
        fil('D', { etat: 'essai-rate' }),
        fil('F', { etat: 'attente', reprendA: DANS_1H })
      ])
      expect(lignes(vue.container)).toEqual([
        '[ ] à la main',
        '[ ] à la main',
        `[x] ${heure(DANS_1H)}`
      ])
      expect(aides(vue.container)[1]).toContain('Reprise automatique ratée')
      await vue.unmount()
    })

    it('jumeau : quand il n’y a que des « à la main », tous sont cochés', async () => {
      const vue = await ouvrir([
        fil('B', { etat: 'manuelle', raison: 'run' }),
        fil('D', { etat: 'essai-rate' })
      ])
      expect(lignes(vue.container)).toEqual(['[x] à la main', '[x] à la main'])
      await vue.unmount()
    })

    it('sans état reçu (vieille liste) : le fil est coché, sans heure', async () => {
      const vue = await ouvrir([coupee('B', MUR)])
      expect(lignes(vue.container)).toEqual(['[x] '])
      await vue.unmount()
    })
  })

  /**
   * DEFAUT VECU le 2026-09-09 (capture utilisateur) : « quand ya 0 convers a reprendre faut pas
   * afficher le msg ». Le compte-rendu de reprise gardait le bloc ouvert, et avec lui un bouton
   * « (0) » qui n'offrait plus rien a cliquer.
   */
  it('ne montre plus le bouton « (0) » quand la file est vidée', async () => {
    // La conversation reprise cesse d'etre coupee : c'est l'etat de la capture — file vide, mais
    // compte-rendu encore affiche.
    let reprise = false
    const resumePilotChat = vi.fn().mockImplementation(async () => {
      reprise = true
      return { ok: true, cancelled: false, turnId: 't' }
    })
    let emettre: ((e: Record<string, unknown>) => void) | null = null
    const vue = await mountChat(
      chatApi({
        conversations: vi
          .fn()
          .mockImplementation(async () => [
            reprise ? conversation('B') : coupee('B', 'insufficient_quota')
          ]),
        onAppEvent: vi.fn((cb: (e: Record<string, unknown>) => void) => {
          emettre = cb
          return vi.fn()
        }),
        resumePilotChat
      })
    )
    await vue.click(PASTILLE)
    await vue.click(BOUTON)
    await vi.waitFor(() =>
      expect(
        vue.container.querySelector('[data-testid="conv-reprise-quota-notice"]')?.textContent
      ).toContain('reprise')
    )
    // La liste se rafraichit comme en vrai : B n'est plus coupee.
    await act(async () => emettre?.({ type: 'refresh', scope: 'conversations' }))
    await vi.waitFor(() => expect(pastille(vue.container)).toBeNull())
    await vue.unmount()
  })
})

/**
 * RETIRER DE LA LISTE : un fil coupé qu'on ne veut pas reprendre gardait la pastille allumée pour
 * toujours. Le retrait vaut pour CETTE coupure ; il ne touche ni au fil ni à son départ automatique.
 */
describe('retirer des fils coupés de la liste', () => {
  const MUR = 'insufficient_quota'
  const RETIRER = '[data-testid="conv-reprise-retirer"]'
  const TOUT = '[data-testid="conv-reprise-tout-retirer"]'
  beforeEach(() => window.localStorage.clear())
  afterEach(() => window.localStorage.clear())
  const monter = (conversations: () => unknown[], plus = {}): ReturnType<typeof mountChat> =>
    mountChat(
      chatApi({ conversations: vi.fn().mockImplementation(async () => conversations()), ...plus })
    )

  it('la croix d’une ligne retire ce fil seul, sans le relancer ni cocher les autres', async () => {
    const resumePilotChat = vi.fn()
    const vue = await monter(
      () => [
        { ...coupee('B', MUR), repriseQuota: { etat: 'attente', reprendA: Date.now() - 1 } },
        { ...coupee('D', MUR), repriseQuota: { etat: 'essai-rate' } }
      ],
      { resumePilotChat }
    )
    await vue.click(PASTILLE)
    expect(lignes(vue.container)).toEqual(['[x] sous peu', '[ ] à la main'])
    await vue.click(RETIRER)
    expect(pastille(vue.container)?.textContent).toBe('1')
    // D était décoché : retirer B ne doit pas le cocher dans le dos de l'utilisateur.
    expect(lignes(vue.container)).toEqual(['[ ] à la main'])
    expect(resumePilotChat).not.toHaveBeenCalled()
    await vue.unmount()
  })

  it('« Tout retirer » éteint la pastille, limites de modèle comprises, et tient au remontage', async () => {
    const fils = (): unknown[] => [
      coupee('B', MUR),
      coupee('F', "You've reached your Fable limit. Switch to another model to continue.")
    ]
    const vue = await monter(fils)
    await vue.click(PASTILLE)
    await vue.click(TOUT)
    expect(pastille(vue.container)).toBeNull()
    await vue.unmount()
    const apres = await monter(fils)
    expect(pastille(apres.container)).toBeNull()
    await apres.unmount()
  })

  it('un fil reparti puis coupé de nouveau revient dans la pastille', async () => {
    let coupe = true
    let emettre: ((e: Record<string, unknown>) => void) | null = null
    const vue = await monter(() => [coupe ? coupee('B', MUR) : conversation('B')], {
      onAppEvent: vi.fn((cb: (e: Record<string, unknown>) => void) => {
        emettre = cb
        return vi.fn()
      })
    })
    const relire = (): Promise<void> =>
      act(async () => emettre?.({ type: 'refresh', scope: 'conversations' }))
    await vue.click(PASTILLE)
    await vue.click(TOUT)
    await relire()
    expect(pastille(vue.container)).toBeNull()
    coupe = false
    await relire()
    await vi.waitFor(() =>
      expect(window.localStorage.getItem('autowin:fils-coupes-retires')).toBe('[]')
    )
    coupe = true
    await relire()
    await vi.waitFor(() => expect(pastille(vue.container)?.textContent).toBe('1'))
    await vue.unmount()
  })
})

/**
 * LA LIMITE D'UN SEUL MODÈLE (« You've reached your Fable limit. Switch to another model to
 * continue. », relevé le 2026-11-12). Le compte répond encore sur un autre modèle : le fil ne repart
 * pas seul, et le reprendre sur le même modèle retomberait sur le même refus. Ignorée, la coupure
 * n'était ni listée ni reprise : deux fils ont été relancés à la main. La bascule automatique a lieu
 * pendant le tour ; un fil listé ici n'a trouvé aucun relais, et le choix du modèle revient au clic.
 */
describe('fils coupés par la limite d’un seul modèle', () => {
  const FABLE =
    "Claude a interrompu l'appel : You've reached your Fable limit. Switch to another model to continue."
  const catalogue = [
    { id: 'claude-fable-5', provider: 'claude', model: 'claude-fable-5', label: 'Claude Fable 5' },
    {
      id: 'claude-opus-5',
      provider: 'claude',
      model: 'claude-opus-5',
      label: 'Claude Opus 5',
      reasoningEfforts: ['low', 'high'],
      defaultReasoningEffort: 'high'
    }
  ]
  const choix = (c: HTMLElement): HTMLSelectElement =>
    c.querySelector('[data-testid="conv-reprise-modele-choix"]') as HTMLSelectElement
  async function choisir(c: HTMLElement, valeur: string): Promise<void> {
    await act(async () => {
      const liste = choix(c)
      liste.value = valeur
      liste.dispatchEvent(new Event('change', { bubbles: true }))
    })
  }

  it('les liste à part du quota, sans le modèle bloqué parmi les choix', async () => {
    const vue = await mountChat(
      chatApi({
        conversations: vi
          .fn()
          .mockResolvedValue([
            coupee('F', FABLE),
            coupee('G', FABLE),
            coupee('Q', 'insufficient_quota'),
            coupee('E', 'TypeError: boom')
          ]),
        models: vi.fn().mockResolvedValue(catalogue)
      })
    )
    await vue.click(PASTILLE)
    expect(pastille(vue.container)?.textContent).toBe('3')
    expect(lignes(vue.container)).toEqual(['[x] ', '[ ] Fable', '[ ] Fable'])
    // Seul le vrai mur du compte peut partir tel quel.
    expect(bouton(vue.container)?.textContent).toBe('Reprendre la conversation cochée')
    const valeurs = [...choix(vue.container).options].map((option) => option.value)
    expect(valeurs).toContain('claude:claude-opus-5')
    expect(valeurs).not.toContain('claude:claude-fable-5')
    await vue.unmount()
  })

  /**
   * La bascule automatique passe aussi sur un autre modèle : dire ici que rien ne change de modèle
   * sans un clic ferait croire à l'utilisateur que sa tâche s'arrête à chaque limite.
   */
  it('dit qu’aucun relais n’a pris la suite, et dans quel ordre la bascule automatique cherche', async () => {
    const vue = await mountChat(
      chatApi({
        conversations: vi.fn().mockResolvedValue([coupee('F', FABLE)]),
        models: vi.fn().mockResolvedValue(catalogue)
      })
    )
    await vue.click(PASTILLE)
    expect(aides(vue.container)[0]).toContain('aucun relais n’a pris la suite')
    const aide = choix(vue.container).title
    expect(aide).toContain('autre compte du même modèle, puis Claude, puis ChatGPT')
    expect(aide).not.toContain('sans ce clic')
    await vue.unmount()
  })

  it('ne change rien sans un choix ET un clic, puis pose le modèle AVANT de reprendre', async () => {
    const conversationSetModel = vi
      .fn()
      .mockResolvedValue({ provider: 'claude', model: 'claude-opus-5' })
    const resumePilotChat = vi.fn().mockResolvedValue({ ok: true, cancelled: false, turnId: 't' })
    const vue = await mountChat(
      chatApi({
        conversations: vi
          .fn()
          .mockResolvedValue([
            coupee('F', FABLE),
            coupee('Q', 'insufficient_quota'),
            coupee('G', FABLE)
          ]),
        models: vi.fn().mockResolvedValue(catalogue),
        conversationSetModel,
        resumePilotChat
      })
    )
    await vue.click(PASTILLE)
    // Le fil du quota est décoché ; aucun modèle choisi : rien n'est cliquable, rien n'est parti.
    await cocher(vue.container, 0)
    expect(bouton(vue.container)?.disabled).toBe(true)
    expect(conversationSetModel).not.toHaveBeenCalled()
    expect(resumePilotChat).not.toHaveBeenCalled()

    await choisir(vue.container, 'claude:claude-opus-5')
    // Choisir ne suffit pas : le clic reste le seul départ.
    expect(conversationSetModel).not.toHaveBeenCalled()
    await vue.click(BOUTON)
    await vi.waitFor(() => expect(resumePilotChat).toHaveBeenCalledTimes(2))
    expect(conversationSetModel.mock.calls).toEqual([
      ['F', 'claude', 'claude-opus-5', 'high'],
      ['G', 'claude', 'claude-opus-5', 'high']
    ])
    // Le fil coupé par le quota n'est pas emporté par cette reprise.
    expect(resumePilotChat.mock.calls.map(([id]) => id)).toEqual(['F', 'G'])
    for (const rang of [0, 1])
      expect(conversationSetModel.mock.invocationCallOrder[rang]).toBeLessThan(
        resumePilotChat.mock.invocationCallOrder[rang]
      )
    await vue.unmount()
  })

  it('jumeau : un modèle refusé pour un fil ne le relance pas sur le modèle bloqué', async () => {
    const conversationSetModel = vi.fn().mockResolvedValue(null)
    const resumePilotChat = vi.fn().mockResolvedValue({ ok: true, cancelled: false, turnId: 't' })
    const vue = await mountChat(
      chatApi({
        conversations: vi.fn().mockResolvedValue([coupee('F', FABLE)]),
        models: vi.fn().mockResolvedValue(catalogue),
        conversationSetModel,
        resumePilotChat
      })
    )
    await vue.click(PASTILLE)
    await choisir(vue.container, 'claude:claude-opus-5')
    await vue.click(BOUTON)
    await vi.waitFor(() => expect(conversationSetModel).toHaveBeenCalledTimes(1))
    await act(async () => {
      await Promise.resolve()
    })
    expect(resumePilotChat).not.toHaveBeenCalled()
    expect(
      vue.container.querySelector('[data-testid="conv-reprise-quota-notice"]')?.textContent
    ).toBe('Claude Opus 5 n’a pas été retenu : 1 non reprise(s).')
    await vue.unmount()
  })
})
