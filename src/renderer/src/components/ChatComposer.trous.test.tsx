// @vitest-environment happy-dom
import { act, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatComposer, type ChatComposerHandle, type ChatComposerProps } from './ChatComposer'
import { GAIN_MAX, GAIN_MIN, type dependancesDicteeNavigateur } from './composer-dictee'
import { texteFil } from './chat-view-outils'

// Le vrai micro, plus la poignée de ce que la saisie lui confie : texte, aperçu, niveau, volume.
type Confie = Parameters<typeof dependancesDicteeNavigateur>
let confie: Confie
vi.mock('./composer-dictee', async (original) => {
  const vrai = await original<typeof import('./composer-dictee')>()
  return {
    ...vrai,
    dependancesDicteeNavigateur: (...args: Confie) => {
      confie = args
      return vrai.dependancesDicteeNavigateur(...args)
    }
  }
})

// Le conseil a ses propres tests : ici on ne regarde que ce que la saisie lui transmet.
vi.mock('./Council', () => ({
  Council: (p: { avecPieceJointe: boolean }) => (
    <i data-testid="conseil" data-piece={String(p.avecPieceJointe)} />
  ),
  ConseilsEnAttente: (p: { champOccupe: boolean }) => (
    <i data-testid="attente" data-occupe={String(p.champOccupe)} />
  )
}))

const g = globalThis as unknown as Record<string, unknown>
beforeAll(() => {
  g.IS_REACT_ACT_ENVIRONMENT = true
})

const proprietes = (over: Partial<ChatComposerProps> = {}): ChatComposerProps => ({
  busy: false,
  hasActiveConversation: true,
  resumeAvailable: false,
  attachmentCount: 0,
  mentionSources: { runs: [], files: [] } as never,
  skillCommands: [],
  ghostRecommendation: null,
  placeholderPendantTour: false,
  onDraftInput: () => {},
  onDraftPresence: () => {},
  onBtw: () => false,
  onSend: () => {},
  onQueue: () => {},
  onResume: () => {},
  onPaste: () => {},
  ...over
})

let root: Root
let hote: HTMLDivElement
const poignee = createRef<ChatComposerHandle>()
beforeEach(() => {
  hote = document.createElement('div')
  document.body.appendChild(hote)
  root = createRoot(hote)
})
afterEach(async () => {
  await act(async () => root.unmount())
  hote.remove()
  window.localStorage.clear()
  delete (window as unknown as Record<string, unknown>).api
  delete (window as unknown as Record<string, unknown>).AudioContext
})

const monter = (over: Partial<ChatComposerProps> = {}): Promise<void> =>
  act(async () => root.render(<ChatComposer ref={poignee} {...proprietes(over)} />))
const vu = <T extends HTMLElement>(id: string): T | null =>
  hote.querySelector<T>(`[data-testid="${id}"]`)
const champ = (): HTMLTextAreaElement => hote.querySelector('textarea')!
const ecrire = (texte: string): Promise<void> =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      champ(),
      texte
    )
    champ().dispatchEvent(new Event('input', { bubbles: true }))
  })
const cliquerMicro = (): Promise<void> =>
  act(async () => {
    vu('composer-send')!.click()
    await new Promise((r) => setTimeout(r, 0))
  })
const api = (valeur: Record<string, unknown>): void => {
  ;(window as unknown as Record<string, unknown>).api = valeur
}

function brancherMicro(): void {
  ;(navigator as unknown as Record<string, unknown>).mediaDevices = {
    getUserMedia: async () => ({ getTracks: () => [{ stop: () => {} }] })
  }
  ;(window as unknown as Record<string, unknown>).AudioContext = class {
    sampleRate = 16_000
    destination = {}
    createMediaStreamSource(): unknown {
      return { connect: () => {}, disconnect: () => {} }
    }
    createScriptProcessor(): unknown {
      return { connect: () => {}, disconnect: () => {}, onaudioprocess: null }
    }
    close(): Promise<void> {
      return Promise.resolve()
    }
  }
}

describe('volume du micro mémorisé', () => {
  it.each([
    [GAIN_MIN, GAIN_MIN],
    [GAIN_MAX, GAIN_MAX],
    [GAIN_MIN - 0.1, 1],
    [GAIN_MAX + 0.1, 1]
  ])('un volume enregistré de %d s’ouvre à %d', async (enregistre, attendu) => {
    window.localStorage.setItem('autowin.dictee.gain', String(enregistre))
    brancherMicro()
    api({ whisperTranscrire: async () => '' })
    await monter()
    await cliquerMicro()
    expect(Number(vu<HTMLInputElement>('composer-dictee-gain')!.value)).toBe(attendu)
  })
})

describe('dictée qui tourne mal', () => {
  it('un état de Whisper illisible ne bloque pas le micro', async () => {
    brancherMicro()
    api({
      whisperTranscrire: async () => '',
      whisperEtat: async () => {
        throw new Error('pont coupé')
      }
    })
    await monter()
    await cliquerMicro()
    expect(vu('composer-send')!.className).toContain('is-recording')
  })

  it.each([
    [new Error('disque plein'), 'disque plein'],
    ['coupé', 'coupé']
  ])('une installation qui échoue (%s) dit pourquoi et rend le bouton', async (panne, dit) => {
    api({
      whisperTranscrire: async () => '',
      whisperEtat: async () => ({ installe: false }),
      whisperInstaller: async () => {
        throw panne
      }
    })
    await monter()
    await cliquerMicro()
    expect(vu('composer-dictee-message')!.textContent).toContain(dit)
    expect(vu<HTMLButtonElement>('composer-send')!.disabled).toBe(false)
  })

  it('arrêtée sans un son : rien n’est écrit, et c’est dit', async () => {
    brancherMicro()
    const onDraftInput = vi.fn()
    api({ whisperTranscrire: async () => 'jamais appelé' })
    await monter({ onDraftInput })
    await cliquerMicro()
    await cliquerMicro()
    expect(champ().value).toBe('')
    expect(onDraftInput).not.toHaveBeenCalled()
    expect(vu('composer-dictee-message')!.textContent).not.toBe('')
  })
})

describe('ce que la saisie signale et affiche', () => {
  it('annonce la présence d’un brouillon au premier caractère, pas pour des espaces', async () => {
    const onDraftPresence = vi.fn()
    await monter({ onDraftPresence })
    expect(onDraftPresence.mock.calls).toEqual([[false]])
    await ecrire('  ')
    expect(onDraftPresence.mock.calls).toEqual([[false]])
    await ecrire('a')
    expect(onDraftPresence.mock.calls).toEqual([[false], [true]])
  })

  it('« ultrathink » tapé est annoncé, mais pas quand une suite l’écrit', async () => {
    const texte = 'ultrathink relis le module'
    await monter({ propositionsSuite: [{ texte, score: 90 }] as never })
    await act(async () => vu('composer-suite')!.click())
    expect(champ().value).toBe(texte)
    expect(vu('composer-ultrathink')).toBeNull()
    await ecrire('')
    for (const lettre of [...'ultrathink'].map((_, i) => 'ultrathink'.slice(0, i + 1)))
      await ecrire(lettre)
    expect(vu('composer-ultrathink')).not.toBeNull()
  })

  it('place le curseur où on le demande, 0 compris, et à la fin pour une valeur négative', async () => {
    await monter()
    await act(async () => poignee.current!.setInput('bonjour'))
    const curseur = (ou: number): number => {
      poignee.current!.focusAt(ou)
      return champ().selectionStart
    }
    expect([curseur(0), curseur(3), curseur(-1)]).toEqual([0, 3, 7])
  })

  it('aucune palette ne s’ouvre sans candidat', async () => {
    await monter()
    await ecrire('bonjour')
    expect(hote.querySelector('.slash-palette')).toBeNull()
    expect(hote.querySelector('.slash-palette-bloc')).toBeNull()
  })

  it.each([
    ['', 0, 'false'],
    ['a', 0, 'true'],
    ['', 1, 'true']
  ])('champ « %s » et %d pièce : le conseil en attente lit occupé = %s', async (t, n, dit) => {
    await monter({
      brouillonCouncil: null,
      attachmentCount: n,
      brouillonInitial: { input: t } as never
    })
    expect(vu('attente')!.dataset.occupe).toBe(dit)
  })

  it.each([
    [0, 'false'],
    [1, 'true']
  ])('avec %d pièce jointe, le conseil lit pièce = %s', async (attachmentCount, dit) => {
    await monter({
      brouillonCouncil: null,
      attachmentCount,
      brouillonInitial: { input: '/council Quel format ?' } as never
    })
    expect(vu('conseil')!.dataset.piece).toBe(dit)
  })
})

describe('clavier et collage', () => {
  const majTab = async (): Promise<boolean> => {
    const touche = new KeyboardEvent('keydown', {
      key: 'Tab',
      shiftKey: true,
      bubbles: true,
      cancelable: true
    })
    await act(async () => champ().dispatchEvent(touche))
    return touche.defaultPrevented
  }

  it('Maj+Tab coche tout à partir de deux suites, et laisse la touche libre pour une seule', async () => {
    await monter({ propositionsSuite: [{ texte: 'Un', score: 90 }] as never })
    expect(await majTab()).toBe(false)
    expect(champ().value).toBe('')
    await monter({
      propositionsSuite: [
        { texte: 'Un', score: 90 },
        { texte: 'Deux', score: 80 }
      ] as never
    })
    expect(await majTab()).toBe(true)
    expect(champ().value).toContain('Un')
    expect(champ().value).toContain('Deux')
  })

  it('un collage de fichier devient une pièce, un collage de texte reste au navigateur', async () => {
    const onPaste = vi.fn()
    await monter({ onPaste })
    const coller = async (files: unknown[] | undefined): Promise<boolean> => {
      const geste = new Event('paste', { bubbles: true, cancelable: true })
      Object.assign(geste, { clipboardData: files && { files } })
      await act(async () => champ().dispatchEvent(geste))
      return geste.defaultPrevented
    }
    expect(await coller([])).toBe(false)
    expect(await coller(undefined)).toBe(false)
    expect(onPaste).not.toHaveBeenCalled()
    expect(await coller(['image'])).toBe(true)
    expect(onPaste).toHaveBeenCalledWith(['image'])
  })
})

/** Le curseur se pose à l'image suivante : le test décide quand elle vient. */
const images: (() => void)[] = []
beforeEach(() => {
  images.length = 0
  vi.stubGlobal('requestAnimationFrame', (suite: () => void) => images.push(suite))
})
afterEach(() => vi.unstubAllGlobals())
const uneImage = (): Promise<void> => act(async () => images.splice(0).forEach((suite) => suite()))
const touche = async (key: string, plus: KeyboardEventInit = {}): Promise<KeyboardEvent> => {
  const geste = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...plus })
  await act(async () => void champ().dispatchEvent(geste))
  return geste
}

describe('les palettes au clavier et à la souris', () => {
  const skills = ['abc', 'abd', 'abe'].map((name) => ({
    name,
    hint: `dit ${name}`,
    description: name === 'abd' ? 'Une longue description' : undefined,
    insert: `/${name} `
  }))
  const choisie = (): string | undefined =>
    hote.querySelector('.is-selected .slash-name')?.textContent ?? undefined

  it('parcourt les commandes en boucle, puis insère celle choisie', async () => {
    const onDraftInput = vi.fn()
    await monter({ skillCommands: skills, onDraftInput })
    await ecrire('/ab')
    expect(choisie()).toBe('/abc')
    expect((await touche('ArrowUp')).defaultPrevented).toBe(true)
    expect(choisie()).toBe('/abe')
    await touche('ArrowDown')
    await touche('ArrowDown')
    expect(choisie()).toBe('/abd')
    champ().blur()
    expect((await touche('Enter')).defaultPrevented).toBe(true)
    await uneImage()
    expect(champ().value).toBe('/abd ')
    expect(onDraftInput).toHaveBeenLastCalledWith('/abd ')
    expect(document.activeElement).toBe(champ())
  })

  it('repart de la première commande après un choix comme après une frappe', async () => {
    await monter({ skillCommands: skills })
    await ecrire('/ab')
    await touche('ArrowDown')
    await touche('Tab')
    await act(async () => poignee.current!.setInput('/ab'))
    expect(choisie()).toBe('/abc')
    await touche('ArrowDown')
    await ecrire('/a')
    expect(choisie()).toBe('/abc')
  })

  it('Échap la ferme jusqu’à la prochaine frappe', async () => {
    await monter({ skillCommands: skills })
    await ecrire('/ab')
    expect((await touche('Escape')).defaultPrevented).toBe(true)
    expect(hote.querySelector('.slash-palette')).toBeNull()
    await ecrire('/a')
    expect(hote.querySelector('.slash-palette')).not.toBeNull()
  })

  it('un clic choisit sans prendre le focus ; le survol montre la description entière', async () => {
    await monter({ skillCommands: skills })
    await ecrire('/ab')
    const ligne = (i: number): Element => hote.querySelectorAll('.slash-item')[i]!
    const survoler = (i: number): Promise<void> =>
      act(async () => void ligne(i).dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
    await survoler(0)
    expect(vu('slash-detail')).toBeNull()
    await survoler(1)
    expect(vu('slash-detail')!.textContent).toContain('Une longue description')
    const bloc = hote.querySelector('.slash-palette-bloc')!
    await act(
      async () =>
        void bloc.dispatchEvent(
          new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })
        )
    )
    expect(vu('slash-detail')).toBeNull()
    const clic = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    await act(async () => void ligne(2).dispatchEvent(clic))
    expect(clic.defaultPrevented).toBe(true)
    expect(champ().value).toBe('/abe ')
  })

  it('la description tient entre la palette et l’ancêtre qui coupe, 80 px au moins', async () => {
    await monter({ skillCommands: skills })
    await ecrire('/ab')
    const bloc = hote.querySelector('.slash-palette-bloc')!
    const poser = (e: Element, top: number): void => {
      e.getBoundingClientRect = () => ({ top }) as DOMRect
    }
    const hauteur = async (): Promise<string> => {
      const ligne = hote.querySelectorAll('.slash-item')
      for (const l of [ligne[0]!, ligne[1]!])
        await act(async () => void l.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
      return vu('slash-detail')!.style.maxHeight
    }
    poser(bloc, 500)
    poser(hote, 200)
    hote.style.overflowY = 'visible'
    expect(await hauteur()).toBe('490px')
    hote.style.overflowY = 'hidden'
    expect(await hauteur()).toBe('290px')
    poser(bloc, 210)
    expect(await hauteur()).toBe('80px')
  })

  it('une mention se choisit au clavier : référence insérée, curseur juste après, palette fermée', async () => {
    const files = ['un', 'deux'].map((n) => ({
      kind: 'file' as const,
      id: `src/${n}.ts`,
      label: `src/${n}.ts`
    }))
    const onDraftInput = vi.fn()
    await monter({ mentionSources: { runs: [], files }, onDraftInput })
    await ecrire('voir @src')
    champ().setSelectionRange(9, 9)
    expect((await touche('ArrowDown')).defaultPrevented).toBe(true)
    expect(hote.querySelector('.is-selected')!.textContent).toContain('deux')
    await touche('ArrowDown')
    expect(hote.querySelector('.is-selected')!.textContent).toContain('un')
    await touche('ArrowUp')
    champ().blur()
    expect((await touche('Enter')).defaultPrevented).toBe(true)
    const attendu = 'voir @fichier:src/deux.ts '
    expect(champ().value).toBe(attendu)
    expect(onDraftInput).toHaveBeenLastCalledWith(attendu)
    champ().setSelectionRange(0, 0)
    await uneImage()
    expect(document.activeElement).toBe(champ())
    expect(champ().selectionStart).toBe(attendu.length)
    await ecrire('@src')
    expect(hote.querySelector('.is-selected')!.textContent).toContain('un')
    expect((await touche('Escape')).defaultPrevented).toBe(true)
    expect(vu('mention-palette')).toBeNull()
  })
})

describe('envoyer au clavier', () => {
  it.each([
    [false, true, 'onSend'],
    [true, false, 'onSend'],
    [true, true, 'onQueue']
  ] as const)('tour en cours=%s, fil ouvert=%s : Entrée passe par %s', async (busy, fil, geste) => {
    const gestes = { onSend: vi.fn(), onQueue: vi.fn() }
    await monter({ busy, hasActiveConversation: fil, ...gestes })
    await ecrire('bonjour')
    expect((await touche('Enter')).defaultPrevented).toBe(true)
    expect(gestes[geste]).toHaveBeenCalledOnce()
    expect(gestes[geste === 'onSend' ? 'onQueue' : 'onSend']).not.toHaveBeenCalled()
  })

  it('Maj+Entrée va à la ligne, et une question à côté ne part pas deux fois', async () => {
    const onSend = vi.fn()
    await monter({ onSend, onBtw: () => true })
    await ecrire('/btw où en es-tu ?')
    expect((await touche('Enter', { shiftKey: true })).defaultPrevented).toBe(false)
    await touche('Enter')
    expect(onSend).not.toHaveBeenCalled()
  })

  it('« ultrathink » tapé est déclaré AVANT l’envoi, sans son « /btw » ; collé, jamais', async () => {
    const ordre: string[] = []
    api({
      declarerUltrathinkTape: async (texte: string) => {
        ordre.push(texte)
        throw new Error('pont coupé')
      }
    })
    await monter({ onSend: () => ordre.push('envoi') })
    await ecrire('/btw ultrathin')
    await ecrire('/btw ultrathink')
    await touche('Enter')
    expect(ordre).toEqual(['ultrathink', 'envoi'])
    ordre.length = 0
    await act(async () => poignee.current!.setInput(''))
    await act(async () => poignee.current!.setInput('ultrathink'))
    expect(vu('composer-ultrathink')).toBeNull()
    await touche('Enter')
    expect(ordre).toEqual(['envoi'])
  })

  it('un brouillon rendu par l’app efface l’« ultrathink » tapé avant', async () => {
    await monter()
    await ecrire('ultrathin')
    await ecrire('ultrathink')
    expect(vu('composer-ultrathink')).not.toBeNull()
    await act(async () => poignee.current!.setInput('autre chose'))
    expect(vu('composer-ultrathink')).toBeNull()
  })
})

describe('insérer une référence au curseur', () => {
  it('garde la sélection de l’utilisateur, et deux insertions de suite s’enchaînent', async () => {
    const onDraftInput = vi.fn()
    await monter({ onDraftInput })
    await act(async () => poignee.current!.setInput('avant milieu fin'))
    champ().setSelectionRange(6, 12)
    champ().blur()
    await act(async () => {
      poignee.current!.insererAuCurseur('  ')
      poignee.current!.insererAuCurseur('[a]')
      poignee.current!.insererAuCurseur('[b]')
    })
    expect(champ().value).toBe('avant [a] [b] milieu fin')
    expect(onDraftInput).toHaveBeenCalledTimes(2)
    expect(onDraftInput).toHaveBeenLastCalledWith('avant [a] [b] milieu fin')
    const choisi = (): string => champ().value.slice(champ().selectionStart, champ().selectionEnd)
    expect(choisi()).toBe('milieu')
    champ().setSelectionRange(0, 0)
    await uneImage()
    expect(choisi()).toBe('milieu')
    expect(document.activeElement).toBe(champ())
  })
})

describe('le champ suit la place qu’on lui laisse', () => {
  it('se réajuste quand sa colonne change de taille, et cesse d’écouter en partant', async () => {
    const observes: Element[] = []
    const cesser = vi.fn()
    let prevenir = (): void => {}
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(suite: () => void) {
          prevenir = suite
        }
        observe = (e: Element): void => void observes.push(e)
        disconnect = cesser
      }
    )
    await monter()
    expect(observes).toEqual([hote])
    champ().style.height = '999px'
    prevenir()
    expect(champ().style.height).not.toBe('999px')
    await act(async () => root.render(null))
    expect(cesser).toHaveBeenCalledOnce()
  })
})

describe('la dictée en marche', () => {
  const dicter = async (reponse: () => Promise<string> = async () => ''): Promise<void> => {
    brancherMicro()
    api({ whisperTranscrire: reponse })
    await monter()
    await cliquerMicro()
  }

  it('l’aperçu et le niveau s’affichent, la phrase finie s’écrit au curseur et efface l’aperçu', async () => {
    await dicter()
    await act(async () => poignee.current!.setInput('avant fin'))
    champ().setSelectionRange(5, 5)
    champ().blur()
    await act(async () => {
      confie[2]!('je di')
      confie[3]!(0.1)
    })
    expect(vu('composer-dictee-apercu')!.textContent).toBe('avant fin je di')
    expect(vu('composer-dictee-niveau')!.style.getPropertyValue('--niveau')).toBe('0.4')
    await act(async () => confie[1]!('je dis'))
    expect(vu('composer-dictee-apercu')).toBeNull()
    expect(champ().value).toBe('avant je dis fin')
    champ().setSelectionRange(0, 0)
    await uneImage()
    expect(champ().selectionStart).toBe('avant je dis'.length)
    expect(document.activeElement).toBe(champ())
  })

  it('le volume déplacé sert tout de suite au micro, et se retient', async () => {
    await dicter()
    const curseur = vu<HTMLInputElement>('composer-dictee-gain')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(curseur, '2')
      curseur.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(confie[4]!()).toBe(2)
    expect(window.localStorage.getItem('autowin.dictee.gain')).toBe('2')
  })

  it('arrêtée, elle rend le bouton au repos ; ce qui arrive ensuite est ignoré', async () => {
    await dicter()
    await act(async () => {
      confie[2]!('reste')
      confie[3]!(0.2)
    })
    await cliquerMicro()
    expect(vu('composer-send')!.className).not.toContain('is-recording')
    await act(async () => {
      confie[1]!('trop tard')
      confie[2]!('trop tard')
      confie[3]!(0.2)
    })
    expect(champ().value).toBe('')
    await cliquerMicro()
    expect(vu('composer-dictee-apercu')).toBeNull()
    expect(vu('composer-dictee-niveau')!.style.getPropertyValue('--niveau')).toBe('0')
    expect(vu('composer-dictee-message')).toBeNull()
  })

  it('un micro refusé rend le bouton et le dit', async () => {
    brancherMicro()
    ;(navigator as unknown as Record<string, unknown>).mediaDevices = {
      getUserMedia: () => Promise.reject(new Error('refusé'))
    }
    api({ whisperTranscrire: async () => '' })
    await monter()
    await cliquerMicro()
    expect(vu('composer-send')!.className).not.toContain('is-recording')
    expect(vu('composer-dictee-message')!.textContent).toContain(
      texteFil('saisie.dictee.microIndisponible')
    )
  })

  it('quitter la vue ferme le micro', async () => {
    brancherMicro()
    const stop = vi.fn()
    ;(navigator as unknown as Record<string, unknown>).mediaDevices = {
      getUserMedia: async () => ({ getTracks: () => [{ stop }] })
    }
    api({ whisperTranscrire: async () => '' })
    await monter()
    await cliquerMicro()
    expect(stop).not.toHaveBeenCalled()
    await act(async () => root.render(null))
    expect(stop).toHaveBeenCalled()
  })
})

describe('installer la dictée depuis le bouton', () => {
  const installer = async (whisperInstaller?: () => Promise<unknown>): Promise<void> => {
    api({
      whisperTranscrire: async () => '',
      whisperEtat: async () => ({ installe: false }),
      whisperInstaller
    })
    await monter()
    await cliquerMicro()
  }
  const message = (): string | undefined => vu('composer-dictee-message')?.textContent ?? undefined

  it('sans installateur, le dit', async () => {
    await installer()
    expect(message()).toContain(texteFil('saisie.dictee.installationIndisponible'))
  })

  it('une installation incomplète le dit ; la suivante efface le message et ne démarre qu’une fois', async () => {
    let finir = (_: unknown): void => {}
    const appels = vi
      .fn<() => Promise<unknown>>()
      .mockResolvedValueOnce({ installe: false })
      .mockImplementationOnce(() => new Promise((r) => (finir = r)))
    await installer(appels)
    expect(message()).toContain(texteFil('saisie.dictee.installationEchouee'))
    await cliquerMicro()
    expect(message()).toBeUndefined()
    await cliquerMicro()
    expect(appels).toHaveBeenCalledTimes(2)
    await act(async () => finir({ installe: true }))
    expect(message()).toBeUndefined()
  })
})
