// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UpdateBanner } from './UpdateBanner'
import { depuis } from './depuis'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

function api(overrides: Record<string, unknown> = {}): void {
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      checkUpdate: vi.fn().mockResolvedValue({ available: true, behind: 5, branch: 'main' }),
      applyUpdate: vi.fn().mockResolvedValue({ ok: true }),
      ...overrides
    }
  })
}

async function render(collapsed = false): Promise<void> {
  await act(async () => {
    root.render(createElement(UpdateBanner, { collapsed }))
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('les boutons ont la forme de la capsule « Détails »', () => {
  it('icône dessinée, libellé, et compte des commits dans la pastille', async () => {
    api({ applyUpdate: vi.fn().mockRejectedValue(new Error('conflit')) })
    await render()
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-testid="update-apply"]')!.click()
    )
    for (const bouton of ['update-apply', 'update-repair']) {
      const capsule = container.querySelector(
        `[data-testid="${bouton}"].capsule-bouton > .thinking-capsule`
      )!
      expect(capsule.querySelector('.thinking-capsule-icone svg'), bouton).not.toBeNull()
      expect(capsule.querySelector('.thinking-label')?.textContent?.trim(), bouton).toBeTruthy()
      // L'emoji en couleur jurait dans le rond dégradé, et le glyphe texte était trop fin.
      expect(capsule.textContent, bouton).not.toMatch(/🔧|⟳/u)
    }
    expect(container.querySelector('.rail-update-btn .thinking-duree')?.textContent).toBe('+5')
    // Deux arcs et deux pointes séparés : d'un seul tenant, l'icône se lisait comme un rond.
    expect(container.querySelectorAll('.rail-update-icon path')).toHaveLength(4)
  })
})

describe('rejets IPC de mise a jour', () => {
  it('dit un rejet de applyUpdate et permet de reessayer', async () => {
    api({ applyUpdate: vi.fn().mockRejectedValue(new Error('bridge coupe')) })
    await render()

    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-testid="update-apply"]')!.click()
    )

    expect(container.querySelector('[data-testid="update-error"]')?.textContent).toContain(
      'bridge coupe'
    )
    expect(
      container.querySelector<HTMLButtonElement>('[data-testid="update-apply"]')!.disabled
    ).toBe(false)
  })

  it('rend un rejet de checkUpdate visible et relancable', async () => {
    const checkUpdate = vi.fn().mockRejectedValue(new Error('origin inaccessible'))
    api({ checkUpdate })
    await render()

    expect(container.querySelector('[data-testid="update-error"]')?.textContent).toContain(
      'origin inaccessible'
    )
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-testid="update-retry"]')!.click()
    )
    expect(checkUpdate).toHaveBeenCalledTimes(2)
  })

  it('rend un echec resolu par le main visible et relancable', async () => {
    const checkUpdate = vi.fn().mockResolvedValue({
      available: false,
      behind: 0,
      error: 'fetch refuse'
    })
    api({ checkUpdate })
    await render()

    expect(container.querySelector('[data-testid="update-error"]')?.textContent).toContain(
      'fetch refuse'
    )
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-testid="update-retry"]')!.click()
    )
    expect(checkUpdate).toHaveBeenCalledTimes(2)
  })

  it('ignore une reponse obsolete quand deux checks se terminent dans le desordre', async () => {
    let resolveFirst: (value: { available: boolean; behind: number }) => void = () => undefined
    let resolveSecond: (value: { available: boolean; behind: number }) => void = () => undefined
    const checkUpdate = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<{ available: boolean; behind: number }>((resolve) => {
            resolveFirst = resolve
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise<{ available: boolean; behind: number }>((resolve) => {
            resolveSecond = resolve
          })
      )
    api({ checkUpdate })
    await act(async () => root.render(createElement(UpdateBanner, {})))
    await act(async () => window.dispatchEvent(new Event('focus')))

    await act(async () => resolveSecond({ available: true, behind: 2 }))
    expect(container.querySelector('[data-testid="update-apply"]')?.textContent).toContain('2')
    await act(async () => resolveFirst({ available: true, behind: 1 }))

    expect(container.querySelector('[data-testid="update-apply"]')?.textContent).toContain('2')
  })

  it('refait le check apres son rejet meme si une ancienne mise a jour reste connue', async () => {
    const checkUpdate = vi
      .fn()
      .mockResolvedValueOnce({ available: true, behind: 5, branch: 'main' })
      .mockRejectedValueOnce(new Error('origin temporairement inaccessible'))
      .mockResolvedValueOnce({ available: true, behind: 6, branch: 'main' })
    const applyUpdate = vi.fn().mockResolvedValue({ ok: true })
    api({ checkUpdate, applyUpdate })
    await render()

    await act(async () => window.dispatchEvent(new Event('focus')))
    expect(container.querySelector('[data-testid="update-retry"]')).not.toBeNull()
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-testid="update-retry"]')!.click()
    )

    expect(checkUpdate).toHaveBeenCalledTimes(3)
    expect(applyUpdate).not.toHaveBeenCalled()
    expect(container.querySelector('[data-testid="update-apply"]')?.textContent).toContain('6')
  })

  it("ne masque pas un rejet d'application quand un check deja en vol reussit ensuite", async () => {
    let resolveCheck: (value: {
      available: boolean
      behind: number
      branch: string
    }) => void = () => undefined
    const checkUpdate = vi
      .fn()
      .mockResolvedValueOnce({ available: true, behind: 5, branch: 'main' })
      .mockImplementationOnce(
        () =>
          new Promise<{ available: boolean; behind: number; branch: string }>((resolve) => {
            resolveCheck = resolve
          })
      )
    api({ checkUpdate, applyUpdate: vi.fn().mockRejectedValue(new Error('pull refuse')) })
    await render()

    act(() => window.dispatchEvent(new Event('focus')))
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-testid="update-apply"]')!.click()
    )
    expect(container.querySelector('[data-testid="update-error"]')?.textContent).toContain(
      'pull refuse'
    )

    await act(async () => resolveCheck({ available: true, behind: 6, branch: 'main' }))
    expect(container.querySelector('[data-testid="update-error"]')?.textContent).toContain(
      'pull refuse'
    )
  })

  it("ne retire pas l'erreur d'application si un check en vol annonce aucune mise a jour", async () => {
    let resolveCheck: (value: { available: boolean; behind: number }) => void = () => undefined
    let rejectApply: (reason: Error) => void = () => undefined
    const checkUpdate = vi
      .fn()
      .mockResolvedValueOnce({ available: true, behind: 5, branch: 'main' })
      .mockImplementationOnce(
        () =>
          new Promise<{ available: boolean; behind: number }>((resolve) => {
            resolveCheck = resolve
          })
      )
    const applyUpdate = vi.fn(
      () =>
        new Promise<never>((_resolve, reject) => {
          rejectApply = reject
        })
    )
    api({ checkUpdate, applyUpdate })
    await render()

    act(() => window.dispatchEvent(new Event('focus')))
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-testid="update-apply"]')!.click()
    )
    await act(async () => resolveCheck({ available: false, behind: 0 }))
    await act(async () => rejectApply(new Error('pull refuse')))

    expect(container.querySelector('[data-testid="update-error"]')?.textContent).toContain(
      'pull refuse'
    )
    expect(container.querySelector('[data-testid="update-apply"]')).not.toBeNull()
  })
})

describe('mise à jour disponible — un bouton, pas une bannière', () => {
  it('n’affiche RIEN quand l’app est à jour', async () => {
    api({ checkUpdate: vi.fn().mockResolvedValue({ available: false, behind: 0 }) })
    await render()
    expect(container.querySelector('[data-testid="update-banner"]')).toBeNull()
  })

  it('propose un bouton compact portant le nombre de commits en retard', async () => {
    api()
    await render()
    const button = container.querySelector('[data-testid="update-apply"]')
    expect(button).not.toBeNull()
    expect(button!.textContent).toContain('Mettre à jour')
    expect(button!.textContent).toContain('5')
    // L'ancienne bannière pleine largeur ne doit plus exister.
    expect(container.querySelector('.update-banner')).toBeNull()
  })

  it('cliquer applique la mise à jour et neutralise le bouton pendant l’opération', async () => {
    let resolveApply: (value: { ok: boolean }) => void = () => undefined
    const applyUpdate = vi.fn(
      () =>
        new Promise<{ ok: boolean }>((resolve) => {
          resolveApply = resolve
        })
    )
    api({ applyUpdate })
    await render()

    const button = container.querySelector<HTMLButtonElement>('[data-testid="update-apply"]')!
    await act(async () => button.click())
    expect(applyUpdate).toHaveBeenCalledOnce()
    // Pas de second clic possible pendant l'application (l'app redémarre au succès).
    expect(button.disabled).toBe(true)
    expect(button.textContent).toContain('Mise à jour…')
    await act(async () => resolveApply({ ok: true }))
  })

  it('libere le bouton et revalide apres un succes sans effet', async () => {
    const checkUpdate = vi
      .fn()
      .mockResolvedValueOnce({ available: true, behind: 1, branch: 'main' })
      .mockResolvedValue({ available: true, behind: 2, branch: 'main' })
    const applyUpdate = vi.fn().mockResolvedValue({
      ok: true,
      effect: 'none',
      reload: false,
      relaunch: false
    })
    api({ checkUpdate, applyUpdate })
    await render()

    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-testid="update-apply"]')!.click()
    )

    // Trois sondes, et chacune a sa raison : au montage, AVANT d'appliquer (le choix affiché peut
    // avoir vieilli), puis après un succès sans effet pour revalider ce qui reste à récupérer.
    expect(checkUpdate).toHaveBeenCalledTimes(3)
    const button = container.querySelector<HTMLButtonElement>('[data-testid="update-apply"]')!
    expect(button.disabled).toBe(false)
    expect(button.textContent).toContain('2')
  })

  it('un échec est DIT, et le bouton redevient cliquable', async () => {
    api({ applyUpdate: vi.fn().mockResolvedValue({ ok: false, error: 'pull refusé' }) })
    await render()
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-testid="update-apply"]')!.click()
    )
    expect(container.querySelector('[data-testid="update-error"]')?.textContent).toContain(
      'pull refusé'
    )
    expect(
      container.querySelector<HTMLButtonElement>('[data-testid="update-apply"]')!.disabled
    ).toBe(false)
  })

  it('rail replié : l’icône seule, sans texte qui déborde', async () => {
    api()
    await render(true)
    const button = container.querySelector<HTMLButtonElement>('[data-testid="update-apply"]')!
    expect(button.textContent).not.toContain('Mettre à jour')
    // L'information reste accessible, dans l'infobulle.
    expect(button.getAttribute('title')).toContain('5 commit(s)')
  })

  it('rail replié : un échec reste perceptible et permet de réessayer', async () => {
    api({ applyUpdate: vi.fn().mockResolvedValue({ ok: false, error: 'pull refusé' }) })
    await render(true)
    const button = container.querySelector<HTMLButtonElement>('[data-testid="update-apply"]')!

    await act(async () => button.click())

    expect(button.disabled).toBe(false)
    expect(button.classList.contains('is-error')).toBe(true)
    expect(button.getAttribute('title')).toContain('pull refusé')
    expect(button.getAttribute('aria-label')).toContain('pull refusé')
  })
})

describe('sonde RÉGULIÈRE — une seule fois au montage ne suffisait pas', () => {
  afterEach(() => vi.useRealTimers())

  it('re-sonde périodiquement : un collègue qui laisse l’app ouverte voit arriver les commits', async () => {
    // Comportement d'origine : UNE sonde au montage. Un nouveau commit n'apparaissait qu'au
    // redémarrage suivant — c'est-à-dire jamais, pour qui garde l'app ouverte toute la journée.
    vi.useFakeTimers()
    const checkUpdate = vi.fn().mockResolvedValue({ available: true, behind: 1, branch: 'main' })
    api({ checkUpdate })
    await act(async () => {
      root.render(createElement(UpdateBanner, {}))
    })
    expect(checkUpdate).toHaveBeenCalledTimes(1)
    await act(async () => {
      vi.advanceTimersByTime(180_000)
    })
    expect(checkUpdate).toHaveBeenCalledTimes(2)
    await act(async () => {
      vi.advanceTimersByTime(360_000)
    })
    expect(checkUpdate).toHaveBeenCalledTimes(4)
  })

  it('re-sonde quand on REVIENT sur l’app, sans attendre le tour d’horloge', async () => {
    const checkUpdate = vi.fn().mockResolvedValue({ available: true, behind: 1, branch: 'main' })
    api({ checkUpdate })
    await render()
    expect(checkUpdate).toHaveBeenCalledTimes(1)
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      await Promise.resolve()
    })
    expect(checkUpdate).toHaveBeenCalledTimes(2)
  })

  it('arrête de sonder après démontage — pas de fetch fantôme', async () => {
    vi.useFakeTimers()
    const checkUpdate = vi.fn().mockResolvedValue({ available: true, behind: 1, branch: 'main' })
    api({ checkUpdate })
    await act(async () => {
      root.render(createElement(UpdateBanner, {}))
    })
    await act(async () => root.unmount())
    const after = checkUpdate.mock.calls.length
    await act(async () => {
      vi.advanceTimersByTime(600_000)
    })
    expect(checkUpdate).toHaveBeenCalledTimes(after)
    root = createRoot(container) // le afterEach global démonte
  })
})

describe('SOUPLESSE hors de main — proposer, jamais choisir à sa place', () => {
  const onFeature = {
    available: true,
    behind: 3,
    branch: 'feat/x',
    reference: 'origin/main',
    strategies: ['merge', 'rebase', 'switch-main']
  }

  it('le bouton principal DIT ce qu’il fait, au lieu d’annoncer un « mettre à jour » qui refusera', async () => {
    api({ checkUpdate: vi.fn().mockResolvedValue(onFeature) })
    await render()
    const button = container.querySelector('[data-testid="update-apply"]')!
    expect(button.textContent).toContain('Fusionner origin/main')
    expect(button.getAttribute('title')).toContain('tu es sur feat/x')
  })

  it('expose les AUTRES voies, et applique celle qu’on clique', async () => {
    const applyUpdate = vi.fn().mockResolvedValue({ ok: true })
    api({ checkUpdate: vi.fn().mockResolvedValue(onFeature), applyUpdate })
    await render()
    expect(container.querySelector('[data-testid="update-choices"]')).toBeNull()
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="update-more"]')!.click()
    })
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="update-choice-rebase"]')!.click()
      await Promise.resolve()
    })
    // La stratégie part au main : c'est le CLIC qui porte l'intention, pas un défaut caché.
    expect(applyUpdate).toHaveBeenCalledWith('rebase')
  })

  it('sur main : aucune alternative proposée, le geste est sans ambiguïté', async () => {
    api({
      checkUpdate: vi.fn().mockResolvedValue({
        available: true,
        behind: 2,
        branch: 'main',
        strategies: ['fast-forward']
      })
    })
    await render()
    expect(container.querySelector('[data-testid="update-more"]')).toBeNull()
    expect(container.querySelector('[data-testid="update-apply"]')!.textContent).toContain(
      'Mettre à jour'
    )
  })

  // `main` porteuse de commits pas encore poussés (23 en avance, 1 en retard) recevait la
  // voie `merge`, et le bouton affichait « Fusionner origin/main … dans ta branche courante » — la
  // gueule d'une branche de feature. Sur main, le bouton reste « Mettre à jour » et l'aide dit
  // pourquoi ce n'est pas une simple avance.
  it('sur main en avance d’origin/main : reste « Mettre à jour », jamais la gueule d’une branche', async () => {
    api({
      checkUpdate: vi.fn().mockResolvedValue({
        available: true,
        behind: 1,
        branch: 'main',
        reference: 'origin/main',
        dirty: true,
        strategies: ['merge']
      })
    })
    await render()
    const button = container.querySelector('[data-testid="update-apply"]')!
    expect(button.textContent).toContain('Mettre à jour')
    expect(button.textContent).not.toContain('Fusionner')
    const title = button.getAttribute('title')!
    expect(title).toContain('main porte des commits pas encore poussés')
    expect(title).not.toContain('branche courante')
    expect(title).not.toContain('tu es sur')
  })

  it('sur main en avance, arbre propre : « Mettre à jour » rebase, la fusion reste dans les autres voies', async () => {
    const applyUpdate = vi.fn().mockResolvedValue({ ok: true })
    const enAvance = {
      available: true,
      behind: 1,
      branch: 'main',
      reference: 'origin/main',
      strategies: ['rebase', 'merge']
    }
    api({ checkUpdate: vi.fn().mockResolvedValue(enAvance), applyUpdate })
    await render()
    const button = container.querySelector<HTMLButtonElement>('[data-testid="update-apply"]')!
    expect(button.textContent).toContain('Mettre à jour')
    expect(button.getAttribute('title')).toContain('main porte des commits pas encore poussés')
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="update-more"]')!.click()
    })
    const fusion = container.querySelector('[data-testid="update-choice-merge"]')!
    expect(fusion.textContent).toContain('Fusionner origin/main')
    expect(fusion.getAttribute('title')).toContain('dans main')
    await act(async () => {
      button.click()
      await Promise.resolve()
    })
    // Seul le LIBELLÉ change : la voie envoyée au main reste celle que la sonde a choisie.
    expect(applyUpdate).toHaveBeenCalledWith('rebase')
  })

  it('annonce que le travail en cours RESTE en place (aucun stash), refus si conflit', async () => {
    api({
      checkUpdate: vi
        .fn()
        .mockResolvedValue({ available: true, behind: 1, branch: 'main', dirty: true })
    })
    await render()
    expect(
      container.querySelector('[data-testid="update-apply"]')!.getAttribute('title')
    ).toContain('reste en place')
  })

  it('bloqué → « Faire réparer » ouvre une conversation et ENVOIE le prompt de fix', async () => {
    const conversationsCreate = vi.fn().mockResolvedValue({ id: 'conv-fix' })
    const events: CustomEvent[] = []
    const listener = (e: Event): void => void events.push(e as CustomEvent)
    window.addEventListener('autowin:prefill-conversation', listener)
    try {
      api({
        applyUpdate: vi
          .fn()
          .mockResolvedValue({ ok: false, error: 'ton travail non committé bloque' }),
        roles: vi.fn().mockResolvedValue({ orchestrator: { provider: 'claude' } }),
        conversationsCreate,
        appCommand: vi.fn().mockResolvedValue({ ok: true })
      })
      await render()
      await act(async () =>
        container.querySelector<HTMLButtonElement>('[data-testid="update-apply"]')!.click()
      )
      const repair = container.querySelector<HTMLButtonElement>('[data-testid="update-repair"]')
      expect(repair).not.toBeNull()
      await act(async () => {
        repair!.click()
        await Promise.resolve()
        await Promise.resolve()
      })
      // Conversation ouverte sur le provider des RÔLES, pas un défaut inventé.
      expect(conversationsCreate).toHaveBeenCalledWith(
        expect.objectContaining({ provider: 'claude', title: 'Réparer la mise à jour' })
      )
      // Prompt ENVOYÉ directement (send:true) : le clic vaut validation, pas de 2e Entrée.
      expect(events).toHaveLength(1)
      expect(events[0].detail).toMatchObject({ conversationId: 'conv-fix', send: true })
      const prompt = (events[0].detail as { prompt: string }).prompt
      // La procédure est la skill `maj` : le message COMMENCE par elle, donc son corps est chargé.
      expect(prompt.startsWith('/maj ')).toBe(true)
      expect(prompt).toContain('bloquée')
      expect(prompt).toContain('ton travail non committé bloque')
      // Le bouton ne prescrit plus `git stash`, que le garde-fou refuse aux agents.
      expect(prompt).not.toContain('stash')
    } finally {
      window.removeEventListener('autowin:prefill-conversation', listener)
    }
  })

  /*
   * UN CLIC = UN FIL PAR BLOCAGE. Vécu le 2026-12-24 : deux fils de réparation créés à 0,3 s
   * d'intervalle, partis tous deux sur Codex, dont le quota était épuisé jusqu'au 27/12. Entrée qui
   * ferait échouer ce test : deux clics pendant l'envoi → deux `conversationsCreate`.
   */
  it('double clic sur « Faire réparer » = un seul fil ; un clic de plus rouvre ce fil', async () => {
    const conversationsCreate = vi.fn().mockResolvedValue({ id: 'conv-fix' })
    const prefill: CustomEvent[] = []
    const ouverts: CustomEvent[] = []
    const surPrefill = (e: Event): void => void prefill.push(e as CustomEvent)
    const surOuvert = (e: Event): void => void ouverts.push(e as CustomEvent)
    window.addEventListener('autowin:prefill-conversation', surPrefill)
    window.addEventListener('autowin:open-conversation', surOuvert)
    try {
      api({
        applyUpdate: vi.fn().mockResolvedValue({ ok: false, error: 'travail non committé' }),
        roles: vi.fn().mockResolvedValue({ orchestrator: { provider: 'claude' } }),
        conversationsCreate,
        appCommand: vi.fn().mockResolvedValue({ ok: true })
      })
      await render()
      await act(async () =>
        container.querySelector<HTMLButtonElement>('[data-testid="update-apply"]')!.click()
      )
      const repair = (): HTMLButtonElement =>
        container.querySelector<HTMLButtonElement>('[data-testid="update-repair"]')!
      await act(async () => {
        repair().click()
        repair().click()
        await new Promise((r) => setTimeout(r, 0))
      })
      expect(conversationsCreate).toHaveBeenCalledTimes(1)
      expect(prefill).toHaveLength(1)
      expect(repair().disabled).toBe(false)

      await act(async () => {
        repair().click()
        await new Promise((r) => setTimeout(r, 0))
      })
      expect(conversationsCreate).toHaveBeenCalledTimes(1)
      expect(ouverts.map((e) => e.detail)).toEqual(['conv-fix'])
    } finally {
      window.removeEventListener('autowin:prefill-conversation', surPrefill)
      window.removeEventListener('autowin:open-conversation', surOuvert)
    }
  })

  it('pendant l’envoi, « Faire réparer » est désactivé', async () => {
    let creer: (v: { id: string }) => void = () => {}
    api({
      applyUpdate: vi.fn().mockResolvedValue({ ok: false, error: 'travail non committé' }),
      roles: vi.fn().mockResolvedValue({ orchestrator: { provider: 'claude' } }),
      conversationsCreate: vi.fn(() => new Promise((r) => (creer = r))),
      appCommand: vi.fn().mockResolvedValue({ ok: true })
    })
    await render()
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-testid="update-apply"]')!.click()
    )
    const repair = (): HTMLButtonElement =>
      container.querySelector<HTMLButtonElement>('[data-testid="update-repair"]')!
    await act(async () => {
      repair().click()
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(repair().disabled).toBe(true)
    await act(async () => {
      creer({ id: 'conv-fix' })
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(repair().disabled).toBe(false)
  })

  /*
   * LE FIL PART SUR UN MODÈLE QUI PEUT RÉPONDRE. Entrée qui ferait échouer ce test : le rôle principal
   * sur Codex, son seul compte vide (mur de quota) → le fil part quand même sur Codex. Jumeaux : un
   * compte seulement « presque » vide reste choisi ; tout vide → le rôle principal, comme avant.
   */
  it.each([
    ['codex vide → le rôle suivant, sur claude', { presque: false }, 'claude', false],
    ['codex presque vide → il reste choisi', { presque: true }, 'codex', false],
    ['tout vide → le rôle principal, comme avant', { presque: false }, 'codex', true]
  ] as const)('« Faire réparer » et le quota : %s', async (_cas, vide, attendu, toutVide) => {
    const conversationsCreate = vi.fn().mockResolvedValue({ id: 'conv-fix' })
    api({
      applyUpdate: vi.fn().mockResolvedValue({ ok: false, error: 'travail non committé' }),
      roles: vi.fn().mockResolvedValue({
        orchestrator: { provider: 'codex' },
        subagent: { provider: 'claude' }
      }),
      margesDesComptes: vi.fn().mockResolvedValue([
        { fournisseur: 'codex', compte: 'c1', vide },
        { fournisseur: 'claude', compte: 'a1', ...(toutVide ? { vide: { presque: false } } : {}) }
      ]),
      conversationsCreate,
      appCommand: vi.fn().mockResolvedValue({ ok: true })
    })
    await render()
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-testid="update-apply"]')!.click()
    )
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="update-repair"]')!.click()
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(conversationsCreate).toHaveBeenCalledWith(
      expect.objectContaining({ provider: attendu, category: attendu })
    )
  })

  it('la skill invoquée par « Faire réparer » existe et porte la voie sûre', () => {
    const corps = readFileSync(join(process.cwd(), 'skills', 'maj', 'SKILL.md'), 'utf8')
    // Incident du 2026-09-21 : un vieux travail local re-poussé a ressuscité des onglets retirés sur main.
    expect(corps).toContain('ne réintroduis jamais')
    expect(corps).toContain('git diff HEAD origin/main')
    expect(corps).toContain('merge-tree')
    // Une branche `autowin/recovery/…` a été publiée et poussée toute seule par l'app.
    expect(corps).toContain('refs/heads/sauvegarde/')
    expect(corps).toMatch(/jamais `git stash`/)
  })

  it('rail REPLIÉ + blocage → « Faire réparer » reste CLIQUABLE (icône seule, pas masqué)', async () => {
    api({
      applyUpdate: vi.fn().mockResolvedValue({ ok: false, error: 'rebase impossible' })
    })
    await render(true)
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-testid="update-apply"]')!.click()
    )
    const repair = container.querySelector<HTMLButtonElement>('[data-testid="update-repair"]')
    expect(repair).not.toBeNull()
    // Masqué = aucun geste possible alors que la mise à jour est bloquée : c'était le défaut.
    expect(repair!.className).not.toContain('is-visually-hidden')
    expect(repair!.className).toContain('is-glyph')
    expect(repair!.getAttribute('aria-label')).toContain('Faire réparer')
  })

  // Vécu le 2026-11-12 : la sonde savait que le rebase buterait sur skills/gc/SKILL.md, mais le
  // bouton affichait « Mettre à jour ». Chaque clic échouait ; un redémarrage effaçait l'erreur et
  // remettait le même bouton. 8 essais. Un conflit PRÉVU se dit avant le clic, et survit au redémarrage.
  it('conflit PRÉVU par la sonde → pas de « Mettre à jour » voué à l’échec, « Faire réparer » d’emblée', async () => {
    const applyUpdate = vi.fn()
    api({
      checkUpdate: vi.fn().mockResolvedValue({
        available: true,
        behind: 233,
        branch: 'main',
        strategies: ['rebase', 'merge'],
        conflitsPrevus: ['skills/gc/SKILL.md']
      }),
      applyUpdate
    })
    await render()
    expect(container.querySelector('[data-testid="update-apply"]')).toBeNull()
    expect(container.querySelector('[data-testid="update-more"]')).toBeNull()
    const statut = container.querySelector('[data-testid="update-error"]')
    expect(statut?.textContent).toContain('skills/gc/SKILL.md')
    expect(statut?.textContent).toContain('233')
    expect(container.querySelector('[data-testid="update-repair"]')).not.toBeNull()
    expect(applyUpdate).not.toHaveBeenCalled()
  })

  it('aucun bouton « Faire réparer » sans blocage', async () => {
    api()
    await render()
    expect(container.querySelector('[data-testid="update-repair"]')).toBeNull()
  })
})

describe('choix PÉRIMÉ : re-sonder avant d’appliquer, jamais refuser', () => {
  it('une seule voie reste → on la prend, au lieu d’envoyer la voie périmée et de se faire refuser', async () => {
    // Affiché quand `main` portait des commits en plus, puis `main` est alignée entre-temps :
    // `rebase` n'existe plus, seule l'avance simple s'applique.
    const applyUpdate = vi.fn().mockResolvedValue({ ok: true })
    const checkUpdate = vi
      .fn()
      .mockResolvedValueOnce({
        available: true,
        behind: 2,
        branch: 'main',
        strategies: ['rebase', 'merge']
      })
      .mockResolvedValue({
        available: true,
        behind: 2,
        branch: 'main',
        strategies: ['fast-forward']
      })
    api({ checkUpdate, applyUpdate })
    await render()
    // Sur main le bouton dit « Mettre à jour » ; c'est l'aide qui annonce le rebase.
    expect(
      container.querySelector('[data-testid="update-apply"]')!.getAttribute('title')
    ).toContain('les rejoue par-dessus origin/main')

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="update-apply"]')!.click()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(applyUpdate).toHaveBeenCalledWith('fast-forward')
    expect(applyUpdate).not.toHaveBeenCalledWith('rebase')
    expect(container.querySelector('[data-testid="update-error"]')).toBeNull()
  })

  it('plusieurs voies restent → la question est REPOSÉE à jour, aucune fusion choisie à sa place', async () => {
    const applyUpdate = vi.fn().mockResolvedValue({ ok: true })
    const checkUpdate = vi
      .fn()
      .mockResolvedValueOnce({
        available: true,
        behind: 3,
        branch: 'feat/x',
        strategies: ['merge', 'rebase', 'switch-main']
      })
      .mockResolvedValue({
        available: true,
        behind: 3,
        branch: 'main',
        strategies: ['rebase', 'merge']
      })
    api({ checkUpdate, applyUpdate })
    await render()
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="update-more"]')!.click()
    })
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="update-choice-switch-main"]')!
        .click()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(applyUpdate).not.toHaveBeenCalled()
    expect(container.querySelector('[data-testid="update-error"]')?.textContent).toContain(
      'ne s’applique plus'
    )
    // Les voies encore possibles sont offertes, à jour.
    expect(container.querySelector('[data-testid="update-choices"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="update-choice-merge"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="update-choice-switch-main"]')).toBeNull()
  })

  it('plus rien à intégrer → le bouton disparaît, sans message d’échec', async () => {
    const applyUpdate = vi.fn().mockResolvedValue({ ok: true })
    const checkUpdate = vi
      .fn()
      .mockResolvedValueOnce({
        available: true,
        behind: 2,
        branch: 'main',
        strategies: ['rebase', 'merge']
      })
      .mockResolvedValue({ available: false, behind: 0, branch: 'main' })
    api({ checkUpdate, applyUpdate })
    await render()

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="update-apply"]')!.click()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(applyUpdate).not.toHaveBeenCalled()
    expect(container.querySelector('[data-testid="update-banner"]')).toBeNull()
  })

  it('sonde en échec → le choix cliqué part quand même (la garde du main reste le rempart)', async () => {
    const applyUpdate = vi.fn().mockResolvedValue({ ok: true })
    const checkUpdate = vi
      .fn()
      .mockResolvedValueOnce({
        available: true,
        behind: 2,
        branch: 'main',
        strategies: ['rebase', 'merge']
      })
      .mockRejectedValue(new Error('origin inaccessible'))
    api({ checkUpdate, applyUpdate })
    await render()

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="update-apply"]')!.click()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(applyUpdate).toHaveBeenCalledWith('rebase')
  })
})

describe('rail replié : les alternatives tiennent dans la largeur d’une icône', () => {
  const onFeature = {
    available: true,
    behind: 3,
    branch: 'feat/x',
    reference: 'origin/main',
    strategies: ['merge', 'rebase', 'switch-main']
  }

  it('les boutons d’alternative n’affichent PLUS leur libellé plein, mais restent nommés', async () => {
    api({ checkUpdate: vi.fn().mockResolvedValue(onFeature) })
    await render(true)
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="update-more"]')!.click()
    })
    for (const [strategy, label] of [
      ['rebase', 'Rebaser sur origin/main'],
      ['switch-main', 'Basculer sur main']
    ] as const) {
      const bouton = container.querySelector<HTMLButtonElement>(
        `[data-testid="update-choice-${strategy}"]`
      )!
      expect(bouton.textContent).not.toContain(label)
      expect(bouton.textContent!.trim().length).toBeLessThanOrEqual(2)
      expect(bouton.getAttribute('aria-label')).toContain(label)
    }
  })

  it('rail DÉPLIÉ : le libellé plein reste affiché (entrée qui casse un fix trop large)', async () => {
    api({ checkUpdate: vi.fn().mockResolvedValue(onFeature) })
    await render(false)
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="update-more"]')!.click()
    })
    expect(container.querySelector('[data-testid="update-choice-rebase"]')!.textContent).toContain(
      'Rebaser sur origin/main'
    )
  })
})

describe('apres un echec, le bouton se rafraichit encore', () => {
  it('reprend le compte des sondes suivantes apres un echec de applyUpdate', async () => {
    const checkUpdate = vi
      .fn()
      .mockResolvedValueOnce({ available: true, behind: 5, branch: 'main' })
      .mockResolvedValueOnce({ available: true, behind: 5, branch: 'main' })
      .mockResolvedValue({ available: true, behind: 9, branch: 'main' })
    api({
      checkUpdate,
      applyUpdate: vi.fn().mockResolvedValue({ ok: false, error: 'pull refusé' })
    })
    await render()

    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-testid="update-apply"]')!.click()
    )
    expect(container.querySelector('[data-testid="update-error"]')?.textContent).toContain(
      'pull refusé'
    )

    // Le retour de focus doit re-sonder ET etre pris en compte : sinon le bouton fige +5 a vie.
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(container.querySelector('[data-testid="update-apply"]')!.textContent).toContain('+9')
  })

  it('reprend le compte apres un rejet de applyUpdate', async () => {
    const checkUpdate = vi
      .fn()
      .mockResolvedValueOnce({ available: true, behind: 5, branch: 'main' })
      .mockResolvedValueOnce({ available: true, behind: 5, branch: 'main' })
      .mockResolvedValue({ available: true, behind: 12, branch: 'main' })
    api({ checkUpdate, applyUpdate: vi.fn().mockRejectedValue(new Error('bridge coupe')) })
    await render()

    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-testid="update-apply"]')!.click()
    )

    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(container.querySelector('[data-testid="update-apply"]')!.textContent).toContain('+12')
  })
})

describe('mise à jour posée, redémarrage en attente', () => {
  const attente = (): HTMLElement | null =>
    container.querySelector('[data-testid="update-attente"]')

  it('après « Laisser finir » : l’attente se dit, sans bouton qui relancerait la mise à jour', async () => {
    api({
      applyUpdate: vi
        .fn()
        .mockResolvedValue({ ok: true, relaunch: true, attenteRedemarrage: 'file' })
    })
    await render()
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-testid="update-apply"]')!.click()
    )
    expect(attente()?.textContent).toBe('Mise à jour prête, redémarrage après l’envoi en cours')
    expect(container.querySelector('button')).toBeNull()
  })

  it('page rechargée : l’état est relu, même quand il n’y a plus rien à récupérer', async () => {
    api({
      checkUpdate: vi
        .fn()
        .mockResolvedValue({ available: false, behind: 0, attenteRedemarrage: 'file' })
    })
    await render()
    expect(attente()?.textContent).toContain('redémarrage après l’envoi en cours')
  })

  it('sans file de redémarrage : aucun redémarrage n’est promis', async () => {
    api({
      checkUpdate: vi.fn().mockResolvedValue({
        available: false,
        behind: 0,
        attenteRedemarrage: 'prochaine-ouverture'
      })
    })
    await render()
    expect(attente()?.textContent).toBe('Mise à jour prête, elle servira à la prochaine ouverture')
    expect(attente()?.title).not.toContain('tout seul')
  })

  it('rail replié : l’icône seule, le texte reste lisible au survol et au lecteur d’écran', async () => {
    api({
      checkUpdate: vi
        .fn()
        .mockResolvedValue({ available: false, behind: 0, attenteRedemarrage: 'file' })
    })
    await render(true)
    expect(attente()?.querySelector('svg')).not.toBeNull()
    expect(attente()?.querySelector('.rail-update-attente-texte.is-visually-hidden')).not.toBeNull()
    expect(attente()?.title).toContain('Mise à jour prête')
  })

  it('état passé en attente juste avant le clic : aucune seconde mise à jour', async () => {
    const applyUpdate = vi.fn()
    api({
      checkUpdate: vi
        .fn()
        .mockResolvedValueOnce({ available: true, behind: 5, branch: 'main' })
        .mockResolvedValue({ available: true, behind: 0, attenteRedemarrage: 'file' }),
      applyUpdate
    })
    await render()
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-testid="update-apply"]')!.click()
    )
    expect(applyUpdate).not.toHaveBeenCalled()
    expect(attente()).not.toBeNull()
  })
})

describe('qui a poussé quoi — décider AVANT de fusionner', () => {
  const incoming = [
    {
      hash: '3646cf37aaaa',
      author: 'prenom.collegue',
      date: '2026-09-25T08:00:00Z',
      subject: 'autowin: travail préservé de la copie run-36461be778d0-1',
      files: ['src/main/a.ts', 'src/renderer/src/components/B.tsx', 'docs/c.md', 'd.json'],
      fileCount: 11
    }
  ]

  it('l’œil à gauche du bouton déroule auteur, sujet et fichiers des commits entrants', async () => {
    api({
      checkUpdate: vi.fn().mockResolvedValue({
        available: true,
        behind: 3,
        branch: 'main',
        strategies: ['merge'],
        incoming
      })
    })
    await render()

    const toggle = container.querySelector<HTMLButtonElement>(
      '[data-testid="update-incoming-toggle"]'
    )!
    // Un ŒIL sans texte, juste À GAUCHE du bouton de mise à jour, dans la même rangée.
    expect(toggle.textContent).toBe('')
    expect(toggle.getAttribute('aria-label')).toContain('Qui a poussé quoi ?')
    expect(toggle.nextElementSibling?.getAttribute('data-testid')).toBe('update-apply')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('[data-testid="update-incoming"]')).toBeNull()

    await act(async () => toggle.click())

    const list = container.querySelector('[data-testid="update-incoming"]')!
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(list.textContent).toContain('prenom.collegue')
    expect(list.textContent).toContain('travail préservé de la copie run-36461be778d0-1')
    // Les NOMS des fichiers (le chemin entier reste dans l'infobulle), puis le reste compté.
    expect(list.textContent).toContain('a.ts, B.tsx, c.md')
    expect(list.textContent).toContain('+8')
    expect(
      list.querySelector('[data-testid="update-incoming-commit"]')!.getAttribute('title')
    ).toContain('src/renderer/src/components/B.tsx')
    // 3 commits en retard, 1 seul lu : le manque est DIT, jamais tu.
    expect(list.textContent).toContain('2 commit(s) plus ancien(s)')

    await act(async () => toggle.click())
    expect(container.querySelector('[data-testid="update-incoming"]')).toBeNull()
  })

  it('le préfixe auto(conv-NNN): n’est pas une note de version — retiré de la liste, gardé dans l’infobulle (conv-1020)', async () => {
    api({
      checkUpdate: vi.fn().mockResolvedValue({
        available: true,
        behind: 2,
        branch: 'main',
        incoming: [
          { ...incoming[0], hash: 'a1', subject: 'auto(conv-348): répare les scouts' },
          { ...incoming[0], hash: 'b2', subject: 'auto(run-36461be778d0-1): corrige le juge' }
        ]
      })
    })
    await render()
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-testid="update-incoming-toggle"]')!.click()
    )
    const sujets = [...container.querySelectorAll('.rail-update-commit-subject')].map(
      (el) => el.textContent
    )
    expect(sujets).toEqual(['répare les scouts', 'corrige le juge'])
    expect(
      container.querySelector('[data-testid="update-incoming-commit"]')!.getAttribute('title')
    ).toContain('auto(conv-348): répare les scouts')
  })

  /*
   * Les commits automatiques prennent le format du dépôt `type(zone): phrase (conv-N)` (titre-de-commit.ts).
   * Sans ce test, la règle ne retirait plus rien : la note de version
   * aurait affiché « feat(chat): … (conv-1069) », le préfixe et le numéro de fil qu'elle cachait.
   */
  it('le format type(zone): … (conv-N) n’est pas une note de version non plus — gardé dans l’infobulle (conv-1069)', async () => {
    api({
      checkUpdate: vi.fn().mockResolvedValue({
        available: true,
        behind: 2,
        branch: 'main',
        incoming: [
          {
            ...incoming[0],
            hash: 'c3',
            subject: 'fix(run-blocked): un run coupé par le Stop n’est plus bloqué (conv-1069)'
          },
          {
            ...incoming[0],
            hash: 'd4',
            subject: 'feat(agent): relance après le quota (run-36461be778d0-1)'
          }
        ]
      })
    })
    await render()
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[data-testid="update-incoming-toggle"]')!.click()
    )
    const sujets = [...container.querySelectorAll('.rail-update-commit-subject')].map(
      (el) => el.textContent
    )
    expect(sujets).toEqual(['un run coupé par le Stop n’est plus bloqué', 'relance après le quota'])
    expect(
      container.querySelector('[data-testid="update-incoming-commit"]')!.getAttribute('title')
    ).toContain('fix(run-blocked): un run coupé par le Stop n’est plus bloqué (conv-1069)')
  })

  it('l’œil est FERMÉ tant que la liste est repliée et s’OUVRE avec elle (A5, conv-182)', async () => {
    api({
      checkUpdate: vi
        .fn()
        .mockResolvedValue({ available: true, behind: 1, branch: 'main', incoming })
    })
    await render()
    const toggle = container.querySelector<HTMLButtonElement>(
      '[data-testid="update-incoming-toggle"]'
    )!
    const oeil = (): string | null => toggle.querySelector('svg')?.getAttribute('data-oeil') ?? null
    expect(oeil()).toBe('ferme')
    await act(async () => toggle.click())
    expect(oeil()).toBe('ouvert')
    await act(async () => toggle.click())
    expect(oeil()).toBe('ferme')
  })

  it('sans liste lue (ancien processus principal, git en échec) → aucun bouton vide', async () => {
    api({
      checkUpdate: vi.fn().mockResolvedValue({ available: true, behind: 2, branch: 'main' })
    })
    await render()
    expect(container.querySelector('[data-testid="update-apply"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="update-incoming-toggle"]')).toBeNull()
  })

  it('rail replié → icône seule, la liste s’ouvre À CÔTÉ du rail', async () => {
    api({
      checkUpdate: vi
        .fn()
        .mockResolvedValue({ available: true, behind: 1, branch: 'main', incoming })
    })
    await render(true)
    const toggle = container.querySelector<HTMLButtonElement>(
      '[data-testid="update-incoming-toggle"]'
    )!
    expect(toggle.textContent).toBe('')
    expect(toggle.getAttribute('aria-label')).toContain('Qui a poussé quoi ?')
    await act(async () => toggle.click())
    expect(
      container.querySelector('[data-testid="update-incoming"]')!.classList.contains('is-floating')
    ).toBe(true)
  })

  it('date relative en français', () => {
    const maintenant = Date.parse('2026-09-25T10:00:00Z')
    // Intl sépare « 2 » et « h » par une espace fine insécable (U+202F), pas une espace simple.
    expect(depuis('2026-09-25T08:00:00Z', maintenant)).toMatch(/^il y a 2.h$/)
    expect(depuis('2026-09-25T09:59:40Z', maintenant)).toBe('à l’instant')
    expect(depuis('pas une date', maintenant)).toBe('pas une date')
  })
})

/**
 * VÉCU LE 2026-10-25 (conv-178) : pendant `git merge`, le serveur de développement a rechargé la
 * page 27 à 40 fois. La page qui avait cliqué n'existait plus quand l'échec est arrivé ; la page
 * neuve remontrait « Fusionner », sans l'erreur ni « Faire réparer ». Le processus principal garde
 * désormais « en cours » et le dernier échec, et une page NEUVE les relit à sa première sonde.
 */
describe('page RECHARGÉE pendant ou après la mise à jour', () => {
  afterEach(() => vi.useRealTimers())

  const ETAT = { available: true, behind: 318, branch: 'main', strategies: ['merge'] }
  const ECHEC = {
    error: 'La mise à jour entrerait en conflit avec ton travail sur 1 fichier(s) : a.ts.',
    strategy: 'merge',
    conflits: ['a.ts'],
    at: 42
  }

  it('après l’échec : la page neuve montre l’erreur ET « Faire réparer », sans nouveau clic', async () => {
    api({ checkUpdate: vi.fn().mockResolvedValue({ ...ETAT, lastFailure: ECHEC }) })
    await render()

    expect(container.querySelector('[data-testid="update-error"]')?.textContent).toContain('a.ts')
    expect(container.querySelector('[data-testid="update-repair"]')).not.toBeNull()
  })

  it('pendant : « en cours » et boutons bloqués, puis l’échec dès que le moteur l’a', async () => {
    vi.useFakeTimers()
    const checkUpdate = vi
      .fn()
      .mockResolvedValueOnce({ ...ETAT, applying: 'merge' })
      .mockResolvedValue({ ...ETAT, lastFailure: ECHEC })
    api({ checkUpdate })
    await render()

    const bouton = container.querySelector<HTMLButtonElement>('[data-testid="update-apply"]')!
    // Recliquer ici lançait une seconde fusion par-dessus la première.
    expect(bouton.disabled).toBe(true)
    expect(bouton.getAttribute('aria-label')).toContain('en cours')

    // La page revient demander bien avant les 3 minutes de la sonde régulière.
    await act(async () => {
      vi.advanceTimersByTime(3_000)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(checkUpdate).toHaveBeenCalledTimes(2)
    expect(container.querySelector('[data-testid="update-repair"]')).not.toBeNull()
    expect(
      container.querySelector<HTMLButtonElement>('[data-testid="update-apply"]')!.disabled
    ).toBe(false)
  })

  it('l’échec que le moteur ne rend plus (dépôt changé depuis) disparaît de la page', async () => {
    vi.useFakeTimers()
    const checkUpdate = vi
      .fn()
      .mockResolvedValueOnce({ ...ETAT, lastFailure: ECHEC })
      .mockResolvedValue(ETAT)
    api({ checkUpdate })
    await render()
    expect(container.querySelector('[data-testid="update-repair"]')).not.toBeNull()

    await act(async () => {
      vi.advanceTimersByTime(180_000)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(container.querySelector('[data-testid="update-repair"]')).toBeNull()
    expect(container.querySelector('[data-testid="update-error"]')).toBeNull()
  })
})
