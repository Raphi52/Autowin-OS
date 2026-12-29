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
import { lireFeuille } from '../feuille-resolue.harness'

/**
 * Le fil d'un collègue ouvert dans la colonne principale du chat. Entrées qui doivent faire échouer
 * ce fichier :
 *  - un fil de collègue choisi dans la liste qui ne prend pas la place de ma conversation ;
 *  - un fil de collègue qui n'est pas fait des pièces de mon chat (2026-12-10 : « le chat je veux
 *    exactement le même de partout ») : ses messages hors des lignes de mon fil, une saisie enfermée
 *    ailleurs que dans la colonne, sans la barre de quota ni la rangée d'outils ;
 *  - un envoi parti vers un autre compte ou un autre fil que celui affiché, ou sans son état ; un
 *    texte vide envoyé, ou un champ qui se vide alors que le partage a refusé l'envoi ;
 *  - un fil disparu, mal formé ou un preload d'avant redémarrage rendus comme un écran vide ; une
 *    relecture qui ne revient pas toutes les 10 s, ou qui continue la vue cachée ;
 *  - « Moi » ou un de mes fils ouvert qui ne rend pas ma conversation, ou une conversation démontée
 *    (son brouillon perdu) pendant la lecture du fil du collègue.
 */

/** Ce que le rendu des messages du CHAT a reçu : les réponses d'un fil de collègue y passent. */
const rendusDuChat = vi.hoisted(() => ({ textes: [] as string[] }))
vi.mock('./Markdown', () => ({
  Markdown: ({ text }: { text: string }) => {
    rendusDuChat.textes.push(text)
    return createElement('span', null, text)
  },
  extractRecommendation: (): string | null => null
}))
/**
 * L'ascenseur à crans de mon fil ne se dessine qu'avec une vraie mise en page (happy-dom n'en a pas) :
 * ce témoin dit qu'il est monté, et sur quel fil.
 */
vi.mock('./AscenseurDuFil', () => ({
  AscenseurDuFil: ({ conteneurRef }: { conteneurRef: { current: HTMLElement | null } }) =>
    createElement('i', {
      'data-testid': 'ascenseur-du-fil',
      ref: () => {
        if (conteneurRef.current) conteneurRef.current.dataset.temoinAscenseur = 'oui'
      }
    })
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

/** Un fil dont la réponse de l'agent porte des blocs que mon chat met en forme. */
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

/** Le panneau de MA conversation, montée sous le fil du collègue. */
const MON_FIL = '.fil-colonne:not(.fil-collegue) > .chat'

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
    // Sa ligne est celle de mes fils (`LigneConversation`).
    await cliquer(
      harnais.container.querySelector(
        '[data-testid="chat-fils-collegue"] [data-conversation-id="conv-10"] .conv-pick'
      )
    )
    return harnais
  }

  it('prend la place de ma conversation, avec les pièces de mon chat : en-tête, lignes de message, saisie', async () => {
    const filDUnCollegue = vi.fn(async () => FIL)
    h = await ouvrirLeFilDAlice({ filDUnCollegue, envoyerDemandeAUnPoste: vi.fn() })
    const disposition = h.container.querySelector('.chat-layout') as HTMLElement
    const fil = parId(h.container, 'fil-collegue') as HTMLElement
    const maConversation = h.container.querySelector(MON_FIL) as HTMLElement
    expect(filDUnCollegue).toHaveBeenCalledWith('alice', 'conv-10')
    // Dans la colonne principale, à côté de ma conversation que la feuille du chat masque alors.
    expect(fil.parentElement).toBe(disposition)
    expect(
      lireFeuille('components/ChatView.css').valeur(
        '.chat-layout:has(> .fil-collegue) > .fil-colonne:not(.fil-collegue)',
        'display'
      )
    ).toBe('none')
    // Ma barre du haut, posée au-dessus du panneau : le titre, le collègue, son fil, son projet.
    const barre = fil.querySelector(':scope > header.barre-fil > .barre-fil-capsule') as HTMLElement
    expect(parId(barre, 'fil-collegue-titre')?.textContent).toBe('Refonte de la facturation')
    expect(barre.querySelector('.est-fil .barre-fil-etiquette')?.textContent).toBe('conv-10')
    expect(parId(barre, 'fil-collegue-nom')?.textContent).toBe('Alice Martin')
    expect(parId(barre, 'fil-collegue-projet')?.textContent).toBe('Factures')
    // Une icône par info, et mes trois boutons de panneaux : éteints, l'infobulle dit pourquoi.
    for (const info of barre.querySelectorAll('.barre-fil-info:not(.est-fil)'))
      expect(info.querySelector('.barre-fil-icone')?.textContent, info.className).not.toBe('')
    const mesBoutons = maConversation.parentElement!.querySelectorAll('.barre-fil-bouton')
    const sesBoutons = [...barre.querySelectorAll<HTMLButtonElement>('.barre-fil-bouton')]
    expect(sesBoutons).toHaveLength(mesBoutons.length)
    for (const b of sesBoutons) {
      expect(b.disabled).toBe(true)
      expect(b.title).toMatch(/pas possible dans le fil d’un collègue$/)
    }
    // Mes lignes de message : sa demande en bulle comme les miennes, la réponse par le rendu du chat.
    const messages = parId(fil, 'fil-collegue-messages') as HTMLElement
    const lignes = [...messages.querySelectorAll(':scope > .msg')]
    expect(lignes.map((l) => (l.classList.contains('user') ? 'user' : 'agent'))).toEqual([
      'user',
      'agent'
    ])
    expect(lignes[0].querySelector('.msg-bulle')?.textContent).toBe('Peux-tu **vérifier** la TVA ?')
    expect(rendusDuChat.textes).toContain(FIL.messages[1].texte)
    expect(messages.querySelector('textarea')).toBeNull()
    // En bas, la MÊME saisie que mon chat, posée comme elle directement dans la colonne : même
    // champ, même barre de quota, même rangée d'outils.
    const panneau = fil.querySelector(':scope > .chat') as HTMLElement
    const saSaisie = panneau.querySelector(':scope > .composer') as HTMLElement
    const maSaisie = maConversation.querySelector(':scope > .composer') as HTMLElement
    expect(panneau.lastElementChild).toBe(saSaisie)
    const champ = (saisie: HTMLElement): HTMLTextAreaElement | null =>
      saisie.querySelector('textarea')
    expect(champ(saSaisie)?.placeholder).toBe(champ(maSaisie)?.placeholder)
    expect(saSaisie.querySelector('[data-testid="composer-send"]')).not.toBeNull()
    const outils = (saisie: HTMLElement): string[] =>
      [...saisie.querySelectorAll('.attachment-button, .composer-auto')].map(
        (b) => b.getAttribute('aria-label') ?? ''
      )
    expect(outils(saSaisie)).toEqual(outils(maSaisie).slice(0, 3))
    expect(saSaisie.querySelector('.model-quota')).not.toBeNull()
    expect(maSaisie.querySelector('.model-quota')).not.toBeNull()
    // Joindre, le mode auto et la page React ne valent pas chez lui : présents, éteints, expliqués.
    for (const b of saSaisie.querySelectorAll<HTMLButtonElement>(
      '.attachment-button, .composer-auto'
    )) {
      expect(b.disabled).toBe(true)
      expect(b.title).toMatch(/pas possible dans le fil d’un collègue$/)
    }
  })

  it('l’envoi part chez CE collègue dans CE fil et montre son état', async () => {
    const envoyerDemandeAUnPoste = vi.fn(async () => ({ ok: true as const, id: 'e-9' }))
    h = await ouvrirLeFilDAlice({ envoyerDemandeAUnPoste })
    const pied = parId(h.container, 'fil-collegue') as HTMLElement
    taper(pied.querySelector('.composer textarea'), 'Vérifie aussi la remise')
    await cliquer(pied.querySelector('.composer [data-testid="composer-send"]'))
    const cible: CibleDeLaDemande = { conversationId: 'conv-10' }
    expect(envoyerDemandeAUnPoste).toHaveBeenCalledWith('alice', 'Vérifie aussi la remise', cible)
    // Aucun tour ne part chez moi : ce champ n'est pas celui de ma conversation.
    expect(window.api?.pilotChat).not.toHaveBeenCalled()
    // Ma demande s'affiche dans le fil, en bulle à moi, comme mes messages dans mon chat.
    const bulle = parId(h.container, 'equipe-envoi-e-9') as HTMLElement
    expect(bulle.textContent).toContain('En attente de son Autowin')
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
    expect(
      parId(h.container, 'fil-collegue-messages')?.querySelectorAll(':scope > .msg')
    ).toHaveLength(2)
  })

  it('reste au centre quand mon navigateur ou mes bureaux sont en plein cadre, et masque les panneaux de ma conversation', async () => {
    h = await ouvrirLeFilDAlice()
    // Les vraies feuilles, celle du chat AVANT celles qui masquent le centre en plein cadre : à
    // précision égale la dernière gagnerait, c'est donc la précision des sélecteurs qui doit trancher.
    const feuilles = [
      'ChatView.css',
      'BarreDuFil.css',
      'NavigateurIntegre.css',
      'HdeskGestionView.css'
    ].map((nom) => {
      const style = document.createElement('style')
      style.textContent = readFileSync(join(__dirname, nom), 'utf8')
      document.head.append(style)
      return style
    })
    try {
      const disposition = h.container.querySelector('.chat-layout') as HTMLElement
      const affichage = (el: Element | null | undefined): string =>
        getComputedStyle(el as Element).display
      const fil = parId(h.container, 'fil-collegue')
      const maConversation = disposition.querySelector(MON_FIL)?.parentElement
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

  /**
   * Le fil d'Alice ouvert sous les vraies feuilles, sur un écran de téléphone ou de PC. L'écran est
   * posé AVANT la première mesure : happy-dom garde les styles déjà calculés quand `<html>` change.
   */
  async function surUnEcran(
    ecran: 'telephone' | 'pc',
    verifier: (vue: {
      tiroir: HTMLElement
      affichage: (el: Element) => string
      /** Les boutons qui ouvrent le tiroir, hors du tiroir, réellement affichés. */
      boutons: () => HTMLElement[]
    }) => Promise<void>
  ): Promise<void> {
    h = await ouvrirLeFilDAlice()
    const feuilles = ['ChatView.css', '../assets/affichage-session.css'].map((nom) => {
      const style = document.createElement('style')
      style.textContent = readFileSync(join(__dirname, nom), 'utf8')
      document.head.append(style)
      return style
    })
    if (ecran === 'telephone') document.documentElement.setAttribute('data-ecran', ecran)
    try {
      const disposition = h.container.querySelector('.chat-layout') as HTMLElement
      const tiroir = disposition.querySelector('.conv-colonne') as HTMLElement
      const affichage = (el: Element): string => getComputedStyle(el).display
      const seVoit = (el: Element): boolean => {
        for (let e: Element | null = el; e && e !== disposition; e = e.parentElement)
          if (affichage(e) === 'none') return false
        return true
      }
      const boutons = (): HTMLElement[] =>
        [...disposition.querySelectorAll<HTMLElement>('.chat-liste-tel-btn')].filter(
          (b) => !tiroir.contains(b) && seVoit(b)
        )
      await verifier({ tiroir, affichage, boutons })
    } finally {
      document.documentElement.removeAttribute('data-ecran')
      for (const feuille of feuilles) feuille.remove()
    }
  }

  /*
   * Sur téléphone, la liste des fils est un tiroir que seul le ☰ d'un en-tête ouvre, et ma conversation,
   * qui le porte, est masquée sous le fil du collègue. ENTRÉE QUI DOIT FAIRE ÉCHOUER CE TEST : un tiroir
   * refermé sur le fil d'un collègue sans aucun bouton visible pour le rouvrir.
   */
  it('sur téléphone, le tiroir de mes fils se rouvre depuis le fil du collègue', async () => {
    await surUnEcran('telephone', async ({ tiroir, affichage, boutons }) => {
      expect(affichage(tiroir)).toBe('none')
      expect(boutons()).toHaveLength(1)
      expect(boutons()[0].getAttribute('aria-expanded')).toBe('false')
      await cliquer(boutons()[0])
      expect(affichage(tiroir)).toBe('flex')
      expect(boutons()[0].getAttribute('aria-expanded')).toBe('true')
      // Refermé par son ✕, il se rouvre encore : le fil du collègue n'est jamais une impasse.
      await cliquer(tiroir.querySelector('.conv-pane-fermer-tel'))
      expect(affichage(tiroir)).toBe('none')
      await cliquer(boutons()[0])
      expect(affichage(tiroir)).toBe('flex')
      expect(parId(tiroir.ownerDocument, 'fil-collegue')).not.toBeNull()
    })
  })

  it('sur un écran de PC, la liste reste une colonne : aucun bouton de tiroir', async () => {
    await surUnEcran('pc', async ({ tiroir, affichage, boutons }) => {
      expect(affichage(tiroir)).toBe('flex')
      expect(boutons()).toEqual([])
    })
  })

  it('« Moi » rend ma conversation, jamais démontée pendant la lecture', async () => {
    h = await ouvrirLeFilDAlice()
    // Ma conversation reste montée sous le fil du collègue : son champ garde ce que j'y ai tapé.
    const maSaisie = h.container.querySelector(`${MON_FIL} textarea`)
    expect(maSaisie).not.toBeNull()
    await cliquer(parId(h.container, 'chat-collegues'))
    await cliquer(parId(h.container, 'chat-collegue-moi'))
    expect(parId(h.container, 'fil-collegue')).toBeNull()
    expect(h.container.querySelector(`${MON_FIL} textarea`)).toBe(maSaisie)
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
    listeTelOuverte: false,
    onBasculerListeTel: vi.fn(),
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

/*
 * 2026-12-11 : « pk t'as refait la vue plan de lot au lieu de reprendre ce que j'avais déjà ». Le
 * fil chef d'un collègue montrait sa propre liste, sous l'en-tête. Il prend maintenant la vue du plan
 * de mes fils chefs (`BandeauSuperConv`), au même endroit : sous le fil, au-dessus de la saisie.
 *
 * ENTRÉE QUI DOIT FAIRE ÉCHOUER CE TEST SI LA CORRECTION EST FAUSSE : une liste refaite à côté de
 * ma vue du plan, ou un bloc du plan posé ailleurs que juste au-dessus de la saisie.
 */
describe('le fil d’un collègue : son plan de lots, dans ma vue du plan', () => {
  /** Les fils d'Alice, où conv-10 mène un plan de deux lots. */
  const avecLots = [
    ...INDEX.collegues[0].fils,
    ...[2, 1].map((rang) => ({
      ...INDEX.collegues[0].fils[0],
      conversationId: `conv-lot-${rang}`,
      titre: `Lot ${rang}/2 — facturation`,
      lot: { chef: 'conv-10', rang, total: 2, etat: rang === 1 ? ('fini' as const) : undefined }
    }))
  ]

  it('le chef ouvert montre ma vue du plan, juste au-dessus de la saisie ; une ligne ouvre son lot', async () => {
    poserApi({ filDUnCollegue: vi.fn(async () => FIL), envoyerDemandeAUnPoste: vi.fn() })
    const onOuvrirFil = vi.fn()
    const vue = await monter(filDAlice({ fils: avecLots, onOuvrirFil }))
    const bloc = parId(vue, 'fil-collegue-plan')
    expect(bloc?.querySelector('[data-testid="scm-frise"]')).not.toBeNull()
    expect(bloc?.querySelector('[data-testid="scm-chiffre-faits"]')?.textContent).toContain('1/2')
    // À sa place : après le fil (et son ascenseur), juste avant la saisie, comme dans mon chat.
    const messages = parId(vue, 'fil-collegue-messages')
    expect(
      messages && bloc
        ? messages.compareDocumentPosition(bloc) & Node.DOCUMENT_POSITION_FOLLOWING
        : 0
    ).toBeTruthy()
    expect(bloc?.nextElementSibling?.classList.contains('composer')).toBe(true)
    const lignes = [...(bloc?.querySelectorAll('[role="listitem"] .scm-nom') ?? [])]
    expect(lignes.map((l) => l.textContent)).toEqual(['1 · facturation', '2 · facturation'])
    act(() => (lignes[1] as HTMLElement).click())
    expect(onOuvrirFil).toHaveBeenCalledWith('conv-lot-2')
    expect(parId(vue, 'scm-retour')).toBeNull()
  })

  it('un lot ouvert montre sa ligne et « ← Retour » vers son chef ; un fil seul n’a pas de plan', async () => {
    poserApi({ filDUnCollegue: vi.fn(async () => null) })
    const onOuvrirFil = vi.fn()
    const vue = await monter(
      filDAlice({
        fils: avecLots,
        onOuvrirFil,
        cible: { compte: 'alice', conversationId: 'conv-lot-1', nouveau: false }
      })
    )
    expect(parId(vue, 'scm-piste-reduite')?.textContent).toContain('1 · facturation')
    act(() => parId(vue, 'scm-retour')?.click())
    expect(onOuvrirFil).toHaveBeenCalledWith('conv-10')
    act(() => racine?.unmount())
    const seul = await monter(filDAlice())
    expect(parId(seul, 'fil-collegue-plan')).toBeNull()
  })
})

/*
 * 2026-12-11 : « tout le reste que t'as oublié en oubliant de regarder l'existant ». Son fil
 * n'avait ni la perle d'état de mon en-tête, ni l'ascenseur à crans, ni le bouton qui ramène au
 * dernier message. ENTRÉE QUI DOIT FAIRE ÉCHOUER CE TEST : une de ces pièces
 * absente, ou un bouton « dernier message » montré quand on est déjà en bas.
 */
describe('le fil d’un collègue : les pièces de mon fil autour des messages', () => {
  it('l’en-tête porte ma perle d’état ; le fil a mon ascenseur à crans', async () => {
    poserApi({ filDUnCollegue: vi.fn(async () => FIL) })
    const vue = await monter(filDAlice())
    const barre = parId(vue, 'fil-collegue-barre')
    expect(
      barre?.querySelector('[data-testid="chat-runtime-etat"] .conversation-state')
    ).not.toBeNull()
    expect(parId(vue, 'ascenseur-du-fil')).not.toBeNull()
    expect(parId(vue, 'fil-collegue-messages')?.dataset.temoinAscenseur).toBe('oui')
  })

  it('loin du bas, le bouton de mon fil ramène au dernier message ; en bas, il n’est pas là', async () => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(2000)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400)
    poserApi({ filDUnCollegue: vi.fn(async () => FIL) })
    const vue = await monter(filDAlice())
    const zone = parId(vue, 'fil-collegue-messages') as HTMLElement
    expect(parId(vue, 'fil-collegue-dernier')).toBeNull()
    act(() => {
      zone.scrollTop = 100
      zone.dispatchEvent(new Event('scroll'))
    })
    const bouton = parId(vue, 'fil-collegue-dernier')
    expect(bouton?.classList.contains('chat-jump-latest')).toBe(true)
    act(() => bouton?.click())
    expect(zone.scrollTop).toBe(2000)
    expect(parId(vue, 'fil-collegue-dernier')).toBeNull()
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
    expect(parId(vue, 'fil-collegue-messages')?.querySelectorAll('.msg')).toHaveLength(0)
  })

  it('preload d’avant redémarrage : le fil se dit absent, le champ dit de redémarrer', async () => {
    poserApi({})
    const vue = await monter(filDAlice())
    expect(parId(vue, 'fil-collegue-absent')).not.toBeNull()
    expect(parId(vue, 'equipe-ecrire-indisponible')?.textContent).toContain('Redémarrez Autowin')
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
    expect(parId(vue, 'equipe-envoi-e-1')?.textContent).toContain('En attente de son Autowin')
    expect(parId(vue, 'equipe-envoi-e-2')?.textContent).toContain('Acceptée le')
    expect(parId(vue, 'equipe-envoi-e-3')?.textContent).toContain('Refusée le')
    // Seul l'envoi accepté mène à un fil ; le lien ouvre CE fil.
    expect(parId(vue, 'equipe-envoi-voir-e-1')).toBeNull()
    expect(parId(vue, 'equipe-envoi-voir-e-3')).toBeNull()
    await cliquer(parId(vue, 'equipe-envoi-voir-e-2'))
    expect(onVoirFil).toHaveBeenCalledWith('conv-77')
  })
})

/*
 * 2026-12-11 : « il manque la barre du haut de la conv dans laquelle je peux choisir le modèle et
 * j'aimerais aussi pouvoir switcher de compte chez lui », puis « ils règlent SON fil, chez lui, sans
 * lui demander ». L'en-tête de son fil prend MON sélecteur de modèle, la fenêtre de ma barre de quota
 * MES puces de compte, nourris par son partage ; chaque choix part vers SON fil.
 *
 * ENTRÉES QUI DOIVENT FAIRE ÉCHOUER CE BLOC : un sélecteur refait à côté du mien ; un choix parti vers
 * un autre compte ou un autre fil ; ses comptes absents de la fenêtre de quota ; ma barre qui lit mes
 * quotas avec l'identifiant de SON compte ; un Autowin pas à jour rendu comme un sélecteur vide.
 */
describe('le fil d’un collègue : son modèle et son compte, réglés depuis mon en-tête', () => {
  const OPUS = { provider: 'claude', model: 'claude-opus-5-5', reasoningEffort: 'xhigh' }
  const CATALOGUE = [
    {
      id: 'claude/opus',
      provider: 'claude',
      model: 'claude-opus-5-5',
      label: 'Claude Opus 5.5',
      reasoningEfforts: ['high', 'xhigh']
    },
    { id: 'claude/sonnet', provider: 'claude', model: 'claude-sonnet-5', label: 'Claude Sonnet 5' },
    { id: 'codex/gpt', provider: 'codex', model: 'gpt-5.6', label: 'GPT 5.6' }
  ]
  const REGLAGES = {
    modeleParDefaut: { provider: 'claude', model: 'claude-sonnet-5' },
    comptes: {
      comptes: [
        { id: 'default', nom: 'Compte 1', offre: 'max' },
        { id: 'compte-2', nom: 'Compte 2', offre: 'pro' }
      ],
      actif: 'default'
    },
    fournisseurs: ['claude']
  }
  const filsAvecModele = [{ ...INDEX.collegues[0].fils[0], modele: OPUS, compte: 'compte-2' }]

  function api(surplus: Record<string, unknown> = {}): Record<string, ReturnType<typeof vi.fn>> {
    const a = {
      filDUnCollegue: vi.fn(async () => FIL),
      models: vi.fn(async () => CATALOGUE),
      filDUnCollegueRegler: vi.fn(async () => ({ ok: true })),
      envoyerDemandeAUnPoste: vi.fn(),
      modelQuotas: vi.fn(async () => ({ fetchedAt: '2026-12-11T09:00:00.000Z', providers: [] })),
      ...surplus
    }
    poserApi(a)
    return a as Record<string, ReturnType<typeof vi.fn>>
  }

  async function ouvrirLeSelecteur(vue: HTMLElement): Promise<HTMLDetailsElement> {
    const selecteur = vue.querySelector<HTMLDetailsElement>('[data-testid="fil-collegue-modele"]')
    expect(selecteur).not.toBeNull()
    await act(async () => {
      selecteur!.open = true
      selecteur!.dispatchEvent(new Event('toggle'))
    })
    await attendre()
    return selecteur!
  }

  it('la barre montre le modèle, l’effort et le compte de SON fil', async () => {
    const a = api()
    const vue = await monter(filDAlice({ fils: filsAvecModele, reglages: REGLAGES }))
    expect(parId(vue, 'fil-collegue-nom')?.textContent).toBe('Alice Martin')
    const selecteur = vue.querySelector('[data-testid="fil-collegue-modele"] summary')
    expect(selecteur?.textContent).toBe('Opus 5.5')
    expect(parId(vue, 'fil-collegue-modele-absent')).toBeNull()
    expect(parId(vue, 'fil-collegue-compte')?.textContent).toBe('Compte 2')
    // Son effort a sa place et sa jauge, comme le mien : un clic sur un cran règle SON fil.
    const effort = parId(vue, 'fil-collegue-effort')
    expect(effort?.querySelector('.barre-fil-valeur')?.textContent).toBe('Très élevé')
    await cliquer(effort?.querySelector('.barre-fil-cran[aria-checked="false"]') ?? null)
    expect(a.filDUnCollegueRegler).toHaveBeenCalledWith('alice', 'conv-10', {
      modele: expect.objectContaining({ model: OPUS.model, reasoningEffort: expect.any(String) })
    })
    // Un clic sur sa valeur ouvre le menu de SON modèle, comme dans mon fil.
    expect(document.body.querySelector('.model-select-menu')).toBeNull()
    await cliquer(effort?.querySelector('.barre-fil-valeur') ?? null)
    expect(
      document.body.querySelector('.model-select-menu [data-testid="conv-model-defaut"]')
    ).not.toBeNull()
  })

  it('un fil d’un autre fournisseur ne montre pas un compte Claude', async () => {
    api()
    const gpt = { provider: 'codex', model: 'gpt-5.6' }
    const fils = [{ ...INDEX.collegues[0].fils[0], modele: gpt, compte: 'compte-2' }]
    const vue = await monter(filDAlice({ fils, reglages: REGLAGES }))
    expect(parId(vue, 'fil-collegue-compte')).toBeNull()
  })

  it('choisir le modèle par défaut ou un compte dans mon menu part vers SON fil', async () => {
    const a = api()
    const vue = await monter(filDAlice({ fils: filsAvecModele, reglages: REGLAGES }))
    await ouvrirLeSelecteur(vue)
    // Ses fournisseurs filtrent mon catalogue : un modèle codex serait refusé chez lui.
    expect(document.body.textContent).not.toContain('GPT 5.6')
    const defaut = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="conv-model-defaut"] button'
    )
    expect(defaut?.textContent).toContain('Sonnet 5')
    // Chez lui, seul SON fil change : rien ne dit qu'Agents Studio suit, comme dans mon fil.
    const aide = document.body.querySelector('[data-testid="conv-model-defaut"] .router-hint')
    expect(aide?.textContent).toBe(t('reglage.defautAide', { nom: 'Alice Martin' }))
    await cliquer(defaut)
    expect(a.filDUnCollegueRegler).toHaveBeenCalledWith('alice', 'conv-10', { modele: null })

    await ouvrirLeSelecteur(vue)
    const puce = document.body.querySelector('[data-testid="conv-claude-account-default"]')
    expect(puce?.textContent).toContain('Compte 1')
    await cliquer(puce)
    expect(a.filDUnCollegueRegler).toHaveBeenLastCalledWith('alice', 'conv-10', {
      compte: 'default'
    })
  })

  it('la fenêtre de ma barre de quota porte SES comptes, sans lire mes quotas avec son compte', async () => {
    const a = api()
    const vue = await monter(filDAlice({ fils: filsAvecModele, reglages: REGLAGES }))
    await cliquer(parId(vue, 'model-quota-trigger'))
    const puces = parId(document.body, 'model-quota-accounts')
    expect(puces?.textContent).toContain('Compte 1')
    expect(puces?.textContent).toContain('Compte 2')
    // La puce choisie est celle de SON fil.
    expect(parId(document.body, 'model-quota-account-compte-2')?.getAttribute('aria-pressed')).toBe(
      'true'
    )
    for (const appel of a.modelQuotas.mock.calls) expect(appel[1]).toBeUndefined()
    await cliquer(parId(document.body, 'model-quota-account-default'))
    expect(a.filDUnCollegueRegler).toHaveBeenCalledWith('alice', 'conv-10', {
      compte: 'default'
    })
  })

  it('un Autowin pas à jour ne partage pas son modèle : la place le dit, sans sélecteur', async () => {
    api()
    const vue = await monter(filDAlice())
    expect(vue.querySelector('[data-testid="fil-collegue-modele"]')).toBeNull()
    expect(parId(vue, 'fil-collegue-modele-absent')?.textContent).toBe(t('reglage.nonPartage'))
  })
})
