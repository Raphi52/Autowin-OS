// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { EnvoiSuivi } from '../../../main/board/demandes-entre-postes'
import type { CibleDeLaDemande, FilPartage, FilsDesCollegues } from '../../../shared/fils-partages'
import { traduireEquipe } from '../textes-ecrans/equipe'
import { RELECTURE_DES_COLLEGUES_MS, reinitialiserCollegueChoisi } from './chat-collegue-choisi'
import type { Traduire } from './equipe-demandes'

/**
 * Le fil d'un collègue ouvert dans la colonne principale du chat. Entrées qui doivent faire échouer
 * ce fichier :
 *  - un fil de collègue choisi dans la liste qui ne prend pas la place de ma conversation ;
 *  - un message du collègue passé au rendu des messages du chat (`Markdown`), ou un bloc
 *    ```html-render```, ```html-interactif``` ou ```aw-…``` dont le HTML devient un élément de la page ;
 *  - un envoi parti vers un autre compte ou un autre fil que celui affiché, ou sans son état ; un
 *    texte vide envoyé, ou un champ qui se vide alors que le partage a refusé l'envoi ;
 *  - un fil disparu, mal formé ou un preload d'avant redémarrage rendus comme un écran vide ; une
 *    relecture qui ne revient pas toutes les 10 s, ou qui continue la vue cachée ;
 *  - « Moi » ou un de mes fils ouvert qui ne rend pas ma conversation, ou une conversation démontée
 *    (son brouillon perdu) pendant la lecture du fil du collègue.
 */

/** Ce que le rendu des messages du CHAT a reçu : un fil de collègue ne doit jamais y passer. */
const rendusDuChat = vi.hoisted(() => ({ textes: [] as string[] }))
vi.mock('./Markdown', () => ({
  Markdown: ({ text }: { text: string }) => {
    rendusDuChat.textes.push(text)
    return createElement('span', null, text)
  },
  extractRecommendation: (): string | null => null
}))

const { chatApi, conversation, installRafShim, mountChat } = await import('./ChatView.harness')
const { EcrireChezUnCollegue, FilDUnCollegue } = await import('./FilDUnCollegue')
type Harnais = Awaited<ReturnType<typeof mountChat>>

const INDEX: FilsDesCollegues = {
  collegues: [
    {
      compte: 'alice',
      nom: 'Alice Martin',
      enregistreA: '2026-12-10T09:00:00.000Z',
      fils: [
        {
          conversationId: 'conv-10',
          titre: 'Refonte de la facturation',
          projet: { cle: 'D:\\Factures', libelle: 'Factures' },
          derniereActivite: '2026-12-10T08:30:00.000Z',
          nbMessages: 2
        },
        {
          conversationId: 'conv-11',
          titre: 'Export comptable',
          projet: { cle: 'D:\\Compta', libelle: 'Compta' },
          derniereActivite: '2026-12-09T16:00:00.000Z',
          nbMessages: 4
        }
      ]
    }
  ],
  partage: { actif: true, dossier: 'D:\\Partage\\moi\\fils' }
}

/** Un fil dont la réponse de l'agent porte chacun des pièges que le chat ne doit jamais exécuter. */
const FIL: FilPartage = {
  format: 'autowin-fils/1',
  conversationId: 'conv-10',
  titre: 'Refonte de la facturation',
  projet: { cle: 'D:\\Factures', libelle: 'Factures' },
  poste: { compte: 'alice', nom: 'Alice Martin' },
  enregistreA: '2026-12-10T09:00:00.000Z',
  messages: [
    {
      id: 'm1',
      role: 'user',
      texte: 'Peux-tu **vérifier** la TVA ?',
      date: '2026-12-10T08:00:00.000Z'
    },
    {
      id: 'm2',
      role: 'assistant',
      texte: [
        'Voici le rendu :',
        '',
        '```html-render',
        '<div id="piege-rendu">exécuté</div>',
        '```',
        '',
        '```html-interactif',
        '<button id="piege-bouton">clic</button>',
        '```',
        '',
        '```aw-quiz',
        '{"question": "piege-aw"}',
        '```',
        '',
        'En ligne : <img id="piege-img" src="x" onerror="alert(1)"> et ![logo](https://exemple.org/logo.png).',
        '',
        '[la doc](https://exemple.org/doc) et [le secret](file:///C:/secret.txt)'
      ].join('\n'),
      date: '2026-12-10T08:30:00.000Z'
    }
  ]
}

async function attendre(): Promise<void> {
  for (let i = 0; i < 8; i++) await act(async () => await Promise.resolve())
}

const parId = (racine: ParentNode, id: string): HTMLElement | null =>
  racine.querySelector(`[data-testid="${id}"]`)

const cliquer = async (el: Element | null): Promise<void> => {
  expect(el).not.toBeNull()
  await act(async () => (el as HTMLElement).click())
  await attendre()
}

/** Tape dans un champ contrôlé par React : la valeur passe par le setter natif, puis `input`. */
function taper(el: Element | null, valeur: string): void {
  expect(el).not.toBeNull()
  const champ = el as HTMLTextAreaElement
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(champ), 'value')?.set
  act(() => {
    setter?.call(champ, valeur)
    champ.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('le fil d’un collègue dans la colonne principale du chat', () => {
  beforeAll(installRafShim)
  let h: Harnais | null = null
  afterEach(async () => {
    await h?.unmount()
    h = null
    reinitialiserCollegueChoisi()
    rendusDuChat.textes.length = 0
    window.localStorage.clear()
    vi.restoreAllMocks()
  })

  /** Le chat monté avec ma conversation A et le partage d'Alice ; son fil conv-10 ouvert. */
  async function ouvrirLeFilDAlice(surplus: Record<string, unknown> = {}): Promise<Harnais> {
    const harnais = await mountChat(
      chatApi({
        conversations: vi.fn().mockResolvedValue([conversation('A')]),
        filsDesCollegues: vi.fn(async () => INDEX),
        filDUnCollegue: vi.fn(async () => FIL),
        mesEnvois: vi.fn(async () => ({ envois: [] })),
        ...surplus
      })
    )
    await attendre()
    // Le choix d'un collègue passe par le menu au-dessus de la recherche : ouvert d'abord.
    await cliquer(parId(harnais.container, 'chat-collegues'))
    await cliquer(parId(harnais.container, 'chat-collegue-alice'))
    await cliquer(
      parId(harnais.container, 'chat-fil-collegue-conv-10')?.querySelector('button') ?? null
    )
    return harnais
  }

  it('prend la place de ma conversation : en-tête, bulles moi/agent, champ « Écrire dans ce fil » en bas', async () => {
    const filDUnCollegue = vi.fn(async () => FIL)
    h = await ouvrirLeFilDAlice({ filDUnCollegue, envoyerDemandeAUnPoste: vi.fn() })
    const disposition = h.container.querySelector('.chat-layout') as HTMLElement
    const fil = parId(h.container, 'fil-collegue')
    expect(filDUnCollegue).toHaveBeenCalledWith('alice', 'conv-10')
    // Dans la colonne principale, à côté de ma conversation que la feuille du chat masque alors.
    expect(fil?.parentElement).toBe(disposition)
    expect(fil?.className).toContain('chat')
    const css = readFileSync(join(__dirname, 'ChatView.css'), 'utf8')
    expect(css).toMatch(
      /\.chat-layout:has\(> \.fil-collegue\) > \.chat:not\(\.fil-collegue\)[^{]*\{\s*display: none;/
    )
    // En-tête : titre, projet, nom du collègue.
    const tete = fil?.querySelector('header')
    expect(tete?.textContent).toContain('Refonte de la facturation')
    expect(tete?.textContent).toContain('Factures')
    expect(tete?.textContent).toContain('Alice Martin')
    // Les bulles du chat : la sienne à droite comme les miennes, celle de l'agent en face.
    const bulles = [...(fil?.querySelectorAll('[data-testid="fil-collegue-message"]') ?? [])]
    expect(bulles.map((b) => b.className.includes('user'))).toEqual([true, false])
    expect(bulles.every((b) => b.classList.contains('msg'))).toBe(true)
    expect(bulles[0].querySelector('.msg-body strong')?.textContent).toBe('vérifier')
    expect(bulles[0].textContent).toContain('Alice Martin')
    expect(bulles[1].textContent).toContain('Agent')
    // En bas, après les messages : la MÊME saisie que mon chat, rien d'éditable dans le fil.
    const pied = parId(fil as HTMLElement, 'fil-collegue-pied')
    expect(fil?.lastElementChild).toBe(pied)
    const saCase = pied?.querySelector('.composer textarea') as HTMLTextAreaElement
    const maCase = h.container.querySelector(
      '.chat:not(.fil-collegue) .composer textarea'
    ) as HTMLTextAreaElement
    expect(saCase).not.toBeNull()
    expect(saCase.placeholder).toBe(maCase.placeholder)
    expect(pied?.querySelector('[data-testid="composer-send"]')).not.toBeNull()
    expect(parId(fil as HTMLElement, 'fil-collegue-messages')?.querySelector('textarea')).toBeNull()
    // Le pied garde le retrait du champ normal de la colonne, sur les côtés et en bas : sans lui, le
    // champ, sa phrase d'aide et « Envoyer » touchaient les bords du cadre (vu sur les captures).
    const regle = (selecteur: string): string =>
      css.match(new RegExp(`\\n${selecteur.replaceAll('.', '\\.')} \\{([^}]*)\\}`))?.[1] ?? ''
    const retraitDuChamp = regle('.chat-layout .composer').match(
      /padding-left: (var\(--s\d\))/
    )?.[1]
    expect(retraitDuChamp).toBe('var(--s3)')
    expect(regle('.fil-collegue-pied')).toContain(
      `padding: var(--s2) ${retraitDuChamp} ${retraitDuChamp};`
    )
  })

  it('un bloc html-interactif ou html-render du collègue reste du code affiché, jamais exécuté', async () => {
    h = await ouvrirLeFilDAlice()
    const fil = parId(h.container, 'fil-collegue') as HTMLElement
    // Le rendu des messages du chat (celui qui exécute ces blocs) n'a jamais reçu son texte.
    expect(rendusDuChat.textes.some((t) => t.includes('piege'))).toBe(false)
    const codes = [...fil.querySelectorAll('pre code')]
    const texteDu = (langage: string): string | undefined =>
      codes.find((c) => c.className.includes(`language-${langage}`))?.textContent ?? undefined
    expect(texteDu('html-interactif')).toContain('<button id="piege-bouton">clic</button>')
    expect(texteDu('html-render')).toContain('<div id="piege-rendu">exécuté</div>')
    expect(texteDu('aw-quiz')).toContain('"question": "piege-aw"')
    // Rien de leur HTML n'est devenu un élément de la page, aucun cadre.
    expect(document.getElementById('piege-bouton')).toBeNull()
    expect(document.getElementById('piege-rendu')).toBeNull()
    expect(document.getElementById('piege-img')).toBeNull()
    expect(fil.querySelector('iframe, img, button#piege-bouton')).toBeNull()
    // Le HTML brut reste du texte, l'image distante n'est pas chargée.
    expect(fil.textContent).toContain('<img id="piege-img"')
    expect(fil.textContent).toContain('[image non chargée : logo]')
    // JUMEAU : le lien http(s) reste un lien, ouvert dehors ; le lien file: n'est que du texte.
    const liens = [...fil.querySelectorAll('[data-testid="fil-collegue-messages"] a')]
    expect(liens.map((a) => a.getAttribute('href'))).toEqual(['https://exemple.org/doc'])
    expect(liens[0].getAttribute('target')).toBe('_blank')
    expect(fil.textContent).toContain('le secret')
  })

  it('l’envoi part chez CE collègue dans CE fil et montre son état', async () => {
    const envoyerDemandeAUnPoste = vi.fn(async () => ({ ok: true as const, id: 'e-9' }))
    h = await ouvrirLeFilDAlice({ envoyerDemandeAUnPoste })
    const pied = parId(h.container, 'fil-collegue-pied') as HTMLElement
    taper(pied.querySelector('.composer textarea'), 'Vérifie aussi la remise')
    await cliquer(pied.querySelector('[data-testid="composer-send"]'))
    const cible: CibleDeLaDemande = { conversationId: 'conv-10' }
    expect(envoyerDemandeAUnPoste).toHaveBeenCalledWith('alice', 'Vérifie aussi la remise', cible)
    // Aucun tour ne part chez moi : ce champ n'est pas celui de ma conversation.
    expect(window.api?.pilotChat).not.toHaveBeenCalled()
    // Ma demande s'affiche dans le fil, en bulle à moi, comme mes messages dans mon chat.
    const bulle = parId(h.container, 'equipe-envoi-e-9') as HTMLElement
    expect(bulle.textContent).toContain('En attente de son accord')
    expect(bulle.classList.contains('user')).toBe(true)
    expect(parId(h.container, 'fil-collegue-messages')?.contains(bulle)).toBe(true)
  })

  it('« Nouveau fil chez … » : SES projets, un envoi accepté mène à son fil ouvert', async () => {
    const accepte: EnvoiSuivi = {
      id: 'e-1',
      a: 'alice',
      texte: 'Ouvre un fil',
      cible: { nouveauFil: { projet: 'D:\\Factures' } },
      creeA: '2026-12-10T08:00:00.000Z',
      statut: 'acceptee',
      conversationId: 'conv-10',
      reponduA: '2026-12-10T08:05:00.000Z'
    }
    const filDUnCollegue = vi.fn(async () => FIL)
    h = await mountChat(
      chatApi({
        filsDesCollegues: vi.fn(async () => INDEX),
        filDUnCollegue,
        envoyerDemandeAUnPoste: vi.fn(),
        mesEnvois: vi.fn(async () => ({ envois: [accepte] }))
      })
    )
    await attendre()
    await cliquer(parId(h.container, 'chat-collegues'))
    await cliquer(parId(h.container, 'chat-collegue-alice'))
    await cliquer(h.container.querySelector('.conv-new-row'))
    const fil = parId(h.container, 'fil-collegue') as HTMLElement
    expect(fil.querySelector('header')?.textContent).toContain('Nouveau fil chez Alice Martin')
    const projets = parId(fil, 'equipe-ecrire-projet') as HTMLSelectElement
    expect([...projets.options].map((o) => o.value)).toEqual(['D:\\Compta', 'D:\\Factures'])
    expect(parId(fil, 'equipe-envoi-e-1')?.textContent).toContain('Acceptée le')
    await cliquer(parId(fil, 'equipe-envoi-voir-e-1'))
    expect(filDUnCollegue).toHaveBeenLastCalledWith('alice', 'conv-10')
    expect(h.container.querySelectorAll('[data-testid="fil-collegue-message"]')).toHaveLength(2)
  })

  it('reste au centre quand mon navigateur ou mes bureaux sont en plein cadre, et masque les panneaux de ma conversation', async () => {
    h = await ouvrirLeFilDAlice()
    // Les vraies feuilles, celle du chat AVANT celles qui masquent le centre en plein cadre : à
    // précision égale la dernière gagnerait, c'est donc la précision des sélecteurs qui doit trancher.
    const feuilles = ['ChatView.css', 'NavigateurIntegre.css', 'HdeskGestionView.css'].map(
      (nom) => {
        const style = document.createElement('style')
        style.textContent = readFileSync(join(__dirname, nom), 'utf8')
        document.head.append(style)
        return style
      }
    )
    try {
      const disposition = h.container.querySelector('.chat-layout') as HTMLElement
      const affichage = (el: Element | null | undefined): string =>
        getComputedStyle(el as Element).display
      const fil = parId(h.container, 'fil-collegue')
      const maConversation = [...disposition.children].find(
        (el) => el.classList.contains('chat') && !el.classList.contains('fil-collegue')
      )
      // Les panneaux de MA conversation, avec les classes que posent NavigateurIntegre.tsx,
      // HdeskGestionView.tsx et WorkflowsPanel.tsx.
      const panneau = (classes: string): HTMLElement => {
        const el = document.createElement('aside')
        el.className = classes
        disposition.append(el)
        return el
      }
      for (const pleinCadre of ['navigateur-panneau', 'hdesk-gestion-view']) {
        const el = panneau(`lisere-dessus ${pleinCadre} is-plein-cadre`)
        expect(affichage(fil), pleinCadre).toBe('flex')
        expect(affichage(el), pleinCadre).toBe('none')
        expect(affichage(maConversation), pleinCadre).toBe('none')
        el.remove()
      }
      const aCote = [
        panneau('navigateur-redimensionneur'),
        panneau('lisere-dessus navigateur-panneau'),
        panneau('lisere-dessus runs-pane fade-in')
      ]
      expect(aCote.map(affichage)).toEqual(['none', 'none', 'none'])
      // Jumeau : « Moi » rend ma conversation avec ses panneaux, et le plein cadre reprend sa place.
      await cliquer(parId(h.container, 'chat-collegues'))
      await cliquer(parId(h.container, 'chat-collegue-moi'))
      expect(aCote.map(affichage)).toEqual(['block', 'flex', 'flex'])
      const pleinCadre = panneau('lisere-dessus navigateur-panneau is-plein-cadre')
      expect(affichage(pleinCadre)).toBe('flex')
      expect(affichage(maConversation)).toBe('none')
    } finally {
      for (const feuille of feuilles) feuille.remove()
    }
  })

  it('« Moi » rend ma conversation, jamais démontée pendant la lecture', async () => {
    h = await ouvrirLeFilDAlice()
    // Ma conversation reste montée sous le fil du collègue : son champ garde ce que j'y ai tapé.
    const maSaisie = h.container.querySelector('.chat:not(.fil-collegue) textarea')
    expect(maSaisie).not.toBeNull()
    await cliquer(parId(h.container, 'chat-collegues'))
    await cliquer(parId(h.container, 'chat-collegue-moi'))
    expect(parId(h.container, 'fil-collegue')).toBeNull()
    expect(h.container.querySelector('.chat:not(.fil-collegue) textarea')).toBe(maSaisie)
  })

  it('un de mes fils ouvert ailleurs (Board, notification) rend ma conversation', async () => {
    h = await ouvrirLeFilDAlice({
      conversations: vi.fn().mockResolvedValue([conversation('A'), conversation('B')])
    })
    expect(parId(h.container, 'fil-collegue')).not.toBeNull()
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent('autowin:open-conversation', { detail: { conversationId: 'B' } })
      )
    })
    await attendre()
    expect(
      h.container.querySelector('.chat-layout')?.getAttribute('data-active-conversation-id')
    ).toBe('B')
    expect(parId(h.container, 'fil-collegue')).toBeNull()
  })
})

// ———————————————————————————————————————————————————— le composant seul, hors du chat

const t: Traduire = (cle, valeurs) => traduireEquipe(cle, 'fr', valeurs)

let racine: Root | null = null
let hote: HTMLElement | null = null

/** Comme le harnais du chat : `window.api` posé par `defineProperty`, retiré après chaque test. */
function poserApi(api: Record<string, unknown>): void {
  Object.defineProperty(window, 'api', { configurable: true, writable: true, value: api })
}

async function monter(element: ReactElement): Promise<HTMLElement> {
  hote = document.createElement('div')
  document.body.appendChild(hote)
  racine = createRoot(hote)
  act(() => racine?.render(element))
  await attendre()
  return hote
}

function choisir(el: Element | null, valeur: string): void {
  expect(el).not.toBeNull()
  const liste = el as HTMLSelectElement
  act(() => {
    liste.value = valeur
    liste.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

/** Le fil conv-10 d'Alice, tel que la colonne du chat le monte. */
const filDAlice = (surplus: Partial<Parameters<typeof FilDUnCollegue>[0]> = {}): ReactElement =>
  createElement(FilDUnCollegue, {
    cible: { compte: 'alice', conversationId: 'conv-10', nouveau: false },
    nom: 'Alice Martin',
    fils: INDEX.collegues[0].fils,
    actif: true,
    onOuvrirFil: vi.fn(),
    ...surplus
  })

afterEach(() => {
  act(() => racine?.unmount())
  hote?.remove()
  racine = null
  hote = null
  delete (window as unknown as { api?: unknown }).api
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('le fil d’un collègue : son plan de lots, rangé comme dans mon chat', () => {
  /** Les fils d'Alice, où conv-10 mène un plan de deux lots. */
  const avecLots = [
    ...INDEX.collegues[0].fils,
    ...[2, 1].map((rang) => ({
      ...INDEX.collegues[0].fils[0],
      conversationId: `conv-lot-${rang}`,
      titre: `Lot ${rang}/2 — facturation`,
      lot: { chef: 'conv-10', rang, total: 2 }
    }))
  ]

  it('le chef ouvert liste ses lots par rang ; un clic ouvre le lot', async () => {
    poserApi({ filDUnCollegue: vi.fn(async () => FIL) })
    const onOuvrirFil = vi.fn()
    const vue = await monter(filDAlice({ fils: avecLots, onOuvrirFil }))
    const lignes = [...vue.querySelectorAll('[data-testid^="fil-collegue-lot-"]')]
    expect(lignes.map((l) => l.textContent)).toEqual(['Lot 1/2facturation', 'Lot 2/2facturation'])
    act(() => (lignes[1] as HTMLElement).click())
    expect(onOuvrirFil).toHaveBeenCalledWith('conv-lot-2')
    expect(parId(vue, 'fil-collegue-retour')).toBeNull()
  })

  it('un lot ouvert ramène à son chef ; un fil seul n’a pas de plan', async () => {
    poserApi({ filDUnCollegue: vi.fn(async () => null) })
    const onOuvrirFil = vi.fn()
    const vue = await monter(
      filDAlice({
        fils: avecLots,
        onOuvrirFil,
        cible: { compte: 'alice', conversationId: 'conv-lot-1', nouveau: false }
      })
    )
    act(() => parId(vue, 'fil-collegue-retour')?.click())
    expect(onOuvrirFil).toHaveBeenCalledWith('conv-10')
    act(() => racine?.unmount())
    const seul = await monter(filDAlice())
    expect(parId(seul, 'fil-collegue-plan')).toBeNull()
  })
})

describe('le fil d’un collègue : lecture', () => {
  it('s’ouvre sur son dernier message', async () => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(900)
    poserApi({ filDUnCollegue: vi.fn(async () => FIL) })
    const vue = await monter(filDAlice())
    expect(parId(vue, 'fil-collegue-messages')?.scrollTop).toBe(900)
  })

  it('un fil disparu du partage le dit, sans écran vide', async () => {
    poserApi({ filDUnCollegue: vi.fn(async () => null) })
    const vue = await monter(filDAlice())
    expect(parId(vue, 'fil-collegue-absent')?.textContent).toContain('n’est plus partagé')
  })

  it('un fil mal formé renvoyé par le partage est refusé par la revalidation', async () => {
    const pieges = { ...FIL, format: 'autre/1' } as unknown as FilPartage
    poserApi({ filDUnCollegue: vi.fn(async () => pieges) })
    const vue = await monter(filDAlice())
    expect(parId(vue, 'fil-collegue-absent')).not.toBeNull()
    expect(vue.querySelectorAll('[data-testid="fil-collegue-message"]')).toHaveLength(0)
  })

  it('preload d’avant redémarrage : le fil se dit absent, le champ dit de redémarrer', async () => {
    poserApi({})
    const vue = await monter(filDAlice())
    expect(parId(vue, 'fil-collegue-absent')).not.toBeNull()
    expect(parId(vue, 'fil-collegue-pied')?.textContent).toContain('Redémarrez Autowin')
  })

  it('relu toutes les 10 s tant qu’il est ouvert, plus une fois la vue cachée', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const filDUnCollegue = vi.fn(async () => FIL)
    poserApi({ filDUnCollegue })
    await monter(filDAlice())
    expect(filDUnCollegue).toHaveBeenCalledTimes(1)
    act(() => vi.advanceTimersByTime(RELECTURE_DES_COLLEGUES_MS))
    await attendre()
    // Un message arrivé chez le collègue apparaît sans rouvrir le fil.
    expect(filDUnCollegue).toHaveBeenCalledTimes(2)
    act(() => racine?.render(filDAlice({ actif: false })))
    act(() => vi.advanceTimersByTime(RELECTURE_DES_COLLEGUES_MS * 3))
    await attendre()
    expect(filDUnCollegue).toHaveBeenCalledTimes(2)
  })
})

describe('écrire chez un collègue', () => {
  const projets = [
    { cle: 'D:\\Compta', libelle: 'Compta' },
    { cle: 'D:\\Factures', libelle: 'Factures' }
  ]

  function ecrire(
    conversationId: string | null,
    surplus: Partial<Parameters<typeof EcrireChezUnCollegue>[0]> = {}
  ): ReactElement {
    return createElement(EcrireChezUnCollegue, {
      compte: 'alice',
      nom: 'Alice Martin',
      conversationId,
      projets: conversationId ? [] : projets,
      erreurDesEnvois: null,
      onEnvoye: vi.fn(),
      t,
      ...surplus
    })
  }
  const caseDe = (vue: HTMLElement): HTMLTextAreaElement =>
    vue.querySelector('.composer textarea') as HTMLTextAreaElement
  const envoiDe = (vue: HTMLElement): HTMLButtonElement =>
    parId(vue, 'composer-send') as HTMLButtonElement

  it('dans le fil ouvert : part vers CE compte et CE fil, puis vide le champ', async () => {
    const envoyerDemandeAUnPoste = vi.fn(async () => ({ ok: true as const, id: 'e-1' }))
    poserApi({ envoyerDemandeAUnPoste })
    const onEnvoye = vi.fn()
    const vue = await monter(ecrire('conv-10', { onEnvoye }))
    // Rien à envoyer : le bouton de la saisie fait ce qu'il fait dans mon chat, il n'envoie rien.
    expect(envoiDe(vue).dataset.mode).not.toBe('envoi')
    taper(caseDe(vue), '  Ajoute un test  ')
    expect(envoiDe(vue).dataset.mode).toBe('envoi')
    await cliquer(envoiDe(vue))
    expect(envoyerDemandeAUnPoste).toHaveBeenCalledWith('alice', 'Ajoute un test', {
      conversationId: 'conv-10'
    })
    expect(caseDe(vue).value).toBe('')
    expect(onEnvoye).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'e-1', a: 'alice', statut: 'envoyee' })
    )
  })

  it('fil neuf : part vers le projet CHOISI parmi ceux du collègue', async () => {
    const envoyerDemandeAUnPoste = vi.fn(async () => ({ ok: true as const, id: 'e-2' }))
    poserApi({ envoyerDemandeAUnPoste })
    const vue = await monter(ecrire(null))
    const liste = parId(vue, 'equipe-ecrire-projet') as HTMLSelectElement
    expect([...liste.options].map((o) => o.textContent)).toEqual(['Compta', 'Factures'])
    choisir(liste, 'D:\\Factures')
    taper(caseDe(vue), 'Prépare la relance')
    await cliquer(envoiDe(vue))
    const cible: CibleDeLaDemande = { nouveauFil: { projet: 'D:\\Factures' } }
    expect(envoyerDemandeAUnPoste).toHaveBeenCalledWith('alice', 'Prépare la relance', cible)
  })

  it('un envoi refusé par le partage le dit et GARDE le texte', async () => {
    poserApi({
      envoyerDemandeAUnPoste: vi.fn(async () => ({ ok: false as const, erreur: 'Trop d’envois' }))
    })
    const onEnvoye = vi.fn()
    const vue = await monter(ecrire('conv-10', { onEnvoye }))
    taper(caseDe(vue), 'Mon message')
    await cliquer(envoiDe(vue))
    expect(parId(vue, 'equipe-ecrire-erreur')?.textContent).toContain('Trop d’envois')
    expect(caseDe(vue).value).toBe('Mon message')
    expect(onEnvoye).not.toHaveBeenCalled()
  })

  it('preload d’avant redémarrage : aucun champ, demande de redémarrer', async () => {
    poserApi({})
    const vue = await monter(ecrire('conv-10'))
    expect(caseDe(vue)).toBeNull()
    expect(parId(vue, 'equipe-ecrire-indisponible')?.textContent).toContain('Redémarrez')
  })

  it('mes demandes en bulles dans le fil : en attente, acceptée avec son fil, refusée', async () => {
    const base = { a: 'alice', cible: { nouveauFil: { projet: 'D:\\Compta' } } }
    const envois: EnvoiSuivi[] = [
      { ...base, id: 'e-1', texte: 'Un', creeA: '2026-12-10T08:00:00.000Z', statut: 'envoyee' },
      {
        ...base,
        id: 'e-2',
        texte: 'Deux',
        creeA: '2026-12-10T08:10:00.000Z',
        statut: 'acceptee',
        conversationId: 'conv-77',
        reponduA: '2026-12-10T08:20:00.000Z'
      },
      {
        ...base,
        id: 'e-3',
        texte: 'Trois',
        creeA: '2026-12-10T08:30:00.000Z',
        statut: 'refusee',
        reponduA: '2026-12-10T08:40:00.000Z'
      }
    ]
    poserApi({ envoyerDemandeAUnPoste: vi.fn(), mesEnvois: vi.fn(async () => ({ envois })) })
    const onVoirFil = vi.fn()
    const vue = await monter(
      filDAlice({
        cible: { compte: 'alice', conversationId: null, nouveau: true },
        onOuvrirFil: onVoirFil
      })
    )
    expect(parId(vue, 'equipe-envoi-e-1')?.textContent).toContain('En attente de son accord')
    expect(parId(vue, 'equipe-envoi-e-2')?.textContent).toContain('Acceptée le')
    expect(parId(vue, 'equipe-envoi-e-3')?.textContent).toContain('Refusée le')
    // Seul l'envoi accepté mène à un fil ; le lien ouvre CE fil.
    expect(parId(vue, 'equipe-envoi-voir-e-1')).toBeNull()
    expect(parId(vue, 'equipe-envoi-voir-e-3')).toBeNull()
    await cliquer(parId(vue, 'equipe-envoi-voir-e-2'))
    expect(onVoirFil).toHaveBeenCalledWith('conv-77')
  })
})
