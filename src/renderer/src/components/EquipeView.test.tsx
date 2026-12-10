// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FilPartage, FilsDesCollegues } from '../../../shared/fils-partages'
import { EquipeView, RELECTURE_EQUIPE_MS } from './EquipeView'

/**
 * La vue « Équipe » (plan « Vue Équipe », lot 2). Entrées qui doivent faire échouer ce fichier :
 *  - un bloc ```html-render```, ```html-interactif``` ou ```aw-…``` d'un fil partagé RENDU (un élément
 *    de son HTML présent dans la page, un cadre) au lieu d'être montré comme code ;
 *  - du HTML brut d'un message, une image distante ou un lien non http(s) devenus des éléments actifs ;
 *  - un partage injoignable, une lecture qui lève, aucun collègue ou un preload d'avant redémarrage
 *    rendus comme un écran vide ;
 *  - une relecture qui ne revient pas toutes les 10 s, ou qui continue la vue cachée.
 */

const PROJET = { cle: 'D:\\Factures', libelle: 'Factures' }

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
          projet: PROJET,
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
    },
    {
      compte: 'bruno',
      nom: 'Bruno',
      enregistreA: '2026-12-08T10:00:00.000Z',
      fils: [
        {
          conversationId: 'conv-20',
          titre: 'Site vitrine',
          projet: { cle: 'D:\\Site', libelle: 'Site' },
          derniereActivite: '2026-12-08T09:00:00.000Z',
          nbMessages: 1
        }
      ]
    },
    {
      compte: 'carole',
      nom: 'Carole',
      enregistreA: '2026-12-07T10:00:00.000Z',
      coupe: true,
      fils: []
    }
  ],
  partage: {
    actif: true,
    dossier: 'D:\\Partage\\moi\\fils',
    dernier: { a: Date.parse('2026-12-10T09:05:00.000Z'), fils: 4 }
  }
}

/** Un fil dont la réponse de l'agent porte chacun des pièges que la vue ne doit jamais exécuter. */
const FIL: FilPartage = {
  format: 'autowin-fils/1',
  conversationId: 'conv-10',
  titre: 'Refonte de la facturation',
  projet: PROJET,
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

type Api = {
  filsDesCollegues?: () => Promise<FilsDesCollegues>
  filDUnCollegue?: (compte: string, id: string) => Promise<FilPartage | null>
  partagerMesFils?: (actif: boolean) => Promise<unknown>
}

let racine: Root | null = null
let hote: HTMLElement | null = null

function poserApi(api: Api): void {
  ;(window as unknown as { api: Api }).api = api
}

/** Laisse les promesses de la vue se résoudre (lecture du partage, ouverture d'un fil). */
async function attendre(): Promise<void> {
  for (let i = 0; i < 5; i++) await act(async () => await Promise.resolve())
}

async function monter(active = true): Promise<HTMLElement> {
  hote = document.createElement('div')
  document.body.appendChild(hote)
  racine = createRoot(hote)
  act(() => racine?.render(createElement(EquipeView, { active })))
  await attendre()
  return hote
}

const cliquer = async (el: Element | null): Promise<void> => {
  expect(el).not.toBeNull()
  act(() => (el as HTMLElement).click())
  await attendre()
}

const parId = (vue: HTMLElement, id: string): HTMLElement | null =>
  vue.querySelector(`[data-testid="${id}"]`)

afterEach(() => {
  act(() => racine?.unmount())
  hote?.remove()
  racine = null
  hote = null
  delete (window as unknown as { api?: Api }).api
  vi.useRealTimers()
})

describe('vue Équipe : collègues → fils → fil', () => {
  it('liste les collègues avec leur nombre de fils et leur dernière activité', async () => {
    poserApi({ filsDesCollegues: vi.fn(async () => INDEX), filDUnCollegue: vi.fn() })
    const vue = await monter()
    const collegues = parId(vue, 'equipe-collegues')
    expect(collegues?.textContent).toContain('Alice Martin')
    expect(parId(vue, 'equipe-collegue-alice')?.textContent).toContain('2 fils')
    expect(parId(vue, 'equipe-collegue-alice')?.textContent).toContain('Actif le')
    // Le singulier : « 1 fil », pas « 1 fils ».
    expect(parId(vue, 'equipe-collegue-bruno')?.textContent).toContain('1 fil')
    expect(parId(vue, 'equipe-collegue-bruno')?.textContent).not.toContain('1 fils')
    expect(parId(vue, 'equipe-collegue-carole')?.textContent).toContain('Partage coupé')
    // Le premier collègue est choisi d'office : ses fils sont listés, titre et projet.
    const fils = parId(vue, 'equipe-fils')
    expect(fils?.textContent).toContain('Refonte de la facturation')
    expect(fils?.textContent).toContain('Factures')
    expect(fils?.textContent).toContain('Export comptable')
    expect(parId(vue, 'equipe-bandeau')).toBeNull()
  })

  it('choisir un autre collègue montre SES fils ; un partage coupé le dit', async () => {
    poserApi({ filsDesCollegues: vi.fn(async () => INDEX), filDUnCollegue: vi.fn() })
    const vue = await monter()
    await cliquer(parId(vue, 'equipe-collegue-bruno'))
    expect(parId(vue, 'equipe-fils')?.textContent).toContain('Site vitrine')
    expect(parId(vue, 'equipe-fils')?.textContent).not.toContain('Refonte de la facturation')
    await cliquer(parId(vue, 'equipe-collegue-carole'))
    expect(parId(vue, 'equipe-fils-vide')?.textContent).toContain('Carole a coupé le partage')
  })

  it('ouvre un fil en lecture seule : messages en Markdown, auteur, place du champ en bas', async () => {
    const filDUnCollegue = vi.fn(async () => FIL)
    poserApi({ filsDesCollegues: vi.fn(async () => INDEX), filDUnCollegue })
    const vue = await monter()
    await cliquer(parId(vue, 'equipe-fil-conv-10'))
    expect(filDUnCollegue).toHaveBeenCalledWith('alice', 'conv-10')
    const messages = vue.querySelectorAll('[data-testid="equipe-message"]')
    expect(messages).toHaveLength(2)
    expect(messages[0].textContent).toContain('Alice Martin')
    expect(messages[0].querySelector('strong')?.textContent).toBe('vérifier')
    expect(messages[1].textContent).toContain('Agent')
    expect(parId(vue, 'equipe-lecture')?.textContent).toContain('Partagé par le dossier alice')
    expect(parId(vue, 'equipe-lecture-pied')?.textContent).toContain('Lecture seule')
    // Lecture seule : aucun champ de saisie dans le fil.
    expect(parId(vue, 'equipe-lecture')?.querySelector('textarea, input')).toBeNull()
  })

  it('montre comme CODE les blocs html-render, html-interactif et aw-*, sans rien en exécuter', async () => {
    poserApi({ filsDesCollegues: vi.fn(async () => INDEX), filDUnCollegue: vi.fn(async () => FIL) })
    const vue = await monter()
    await cliquer(parId(vue, 'equipe-fil-conv-10'))
    const codes = [...vue.querySelectorAll('[data-testid="equipe-messages"] pre code')]
    const texteDu = (langage: string): string | undefined =>
      codes.find((c) => c.className.includes(`language-${langage}`))?.textContent ?? undefined
    expect(texteDu('html-render')).toContain('<div id="piege-rendu">exécuté</div>')
    expect(texteDu('html-interactif')).toContain('<button id="piege-bouton">clic</button>')
    expect(texteDu('aw-quiz')).toContain('"question": "piege-aw"')
    // Rien de leur HTML n'est devenu un élément de la page.
    expect(document.getElementById('piege-rendu')).toBeNull()
    expect(document.getElementById('piege-bouton')).toBeNull()
    expect(vue.querySelector('iframe')).toBeNull()
    // Le HTML brut reste du texte, l'image distante n'est pas chargée.
    expect(document.getElementById('piege-img')).toBeNull()
    expect(vue.querySelector('img')).toBeNull()
    expect(parId(vue, 'equipe-messages')?.textContent).toContain('<img id="piege-img"')
    expect(parId(vue, 'equipe-messages')?.textContent).toContain('[image non chargée : logo]')
    // JUMEAU : le lien http(s) reste un lien, ouvert dehors ; le lien file: n'est que du texte.
    const liens = [...vue.querySelectorAll('[data-testid="equipe-messages"] a')]
    expect(liens.map((a) => a.getAttribute('href'))).toEqual(['https://exemple.org/doc'])
    expect(liens[0].getAttribute('target')).toBe('_blank')
    expect(parId(vue, 'equipe-messages')?.textContent).toContain('le secret')
  })

  it('un fil disparu du partage le dit, sans écran vide', async () => {
    poserApi({
      filsDesCollegues: vi.fn(async () => INDEX),
      filDUnCollegue: vi.fn(async () => null)
    })
    const vue = await monter()
    await cliquer(parId(vue, 'equipe-fil-conv-11'))
    expect(parId(vue, 'equipe-fil-absent')?.textContent).toContain('n’est plus partagé')
  })

  it('un fil mal formé renvoyé par le partage est refusé par la revalidation', async () => {
    const pieges = { ...FIL, format: 'autre/1' } as unknown as FilPartage
    poserApi({
      filsDesCollegues: vi.fn(async () => INDEX),
      filDUnCollegue: vi.fn(async () => pieges)
    })
    const vue = await monter()
    await cliquer(parId(vue, 'equipe-fil-conv-10'))
    expect(parId(vue, 'equipe-fil-absent')).not.toBeNull()
    expect(vue.querySelectorAll('[data-testid="equipe-message"]')).toHaveLength(0)
  })
})

describe('vue Équipe : jamais un écran vide', () => {
  it('partage injoignable : le dit, avec la cause', async () => {
    poserApi({
      filsDesCollegues: vi.fn(async () => ({
        collegues: [],
        erreur: 'Dossier du Board injoignable : EACCES',
        partage: INDEX.partage
      }))
    })
    const vue = await monter()
    const bandeau = parId(vue, 'equipe-bandeau')
    expect(bandeau?.textContent).toContain('Dossier partagé injoignable')
    expect(bandeau?.textContent).toContain('EACCES')
    expect(bandeau?.getAttribute('role')).toBe('alert')
  })

  it('une lecture qui lève : le dit, et retente au tour suivant', async () => {
    poserApi({ filsDesCollegues: vi.fn(async () => Promise.reject(new Error('canal fermé'))) })
    const vue = await monter()
    expect(parId(vue, 'equipe-bandeau')?.textContent).toContain('Lecture des fils impossible')
    expect(parId(vue, 'equipe-bandeau')?.textContent).toContain('canal fermé')
  })

  it('aucun collègue : le dit', async () => {
    poserApi({ filsDesCollegues: vi.fn(async () => ({ collegues: [], partage: INDEX.partage })) })
    const vue = await monter()
    expect(parId(vue, 'equipe-bandeau')?.textContent).toContain('Aucun collègue ne partage')
    expect(parId(vue, 'equipe-collegues')).toBeNull()
  })

  it('aucun dossier du Board : le dit une fois, dans le bandeau', async () => {
    poserApi({
      filsDesCollegues: vi.fn(async () => ({
        collegues: [],
        partage: { actif: true, dossier: null }
      }))
    })
    const vue = await monter()
    expect(parId(vue, 'equipe-bandeau')?.textContent).toContain('Aucun dossier du Board choisi')
    expect(parId(vue, 'equipe-partage-etat')).toBeNull()
  })

  it('preload d’avant redémarrage : demande de redémarrer', async () => {
    poserApi({})
    const vue = await monter()
    expect(parId(vue, 'equipe-bandeau')?.textContent).toContain('redémarrez Autowin')
    const interrupteur = parId(vue, 'equipe-partager-mes-fils') as HTMLInputElement
    expect(interrupteur.disabled).toBe(true)
  })
})

describe('vue Équipe : relecture et partage de mes fils', () => {
  it('relit toutes les 10 s tant que la vue est affichée, plus une fois cachée', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const filsDesCollegues = vi.fn(async () => INDEX)
    const filDUnCollegue = vi.fn(async () => FIL)
    poserApi({ filsDesCollegues, filDUnCollegue })
    const vue = await monter()
    expect(filsDesCollegues).toHaveBeenCalledTimes(1)
    await cliquer(parId(vue, 'equipe-fil-conv-10'))
    expect(filDUnCollegue).toHaveBeenCalledTimes(1)
    act(() => vi.advanceTimersByTime(RELECTURE_EQUIPE_MS))
    await attendre()
    expect(filsDesCollegues).toHaveBeenCalledTimes(2)
    // Le fil ouvert est relu avec la liste : un message arrivé chez le collègue apparaît.
    expect(filDUnCollegue).toHaveBeenCalledTimes(2)
    act(() => racine?.render(createElement(EquipeView, { active: false })))
    act(() => vi.advanceTimersByTime(RELECTURE_EQUIPE_MS * 3))
    await attendre()
    expect(filsDesCollegues).toHaveBeenCalledTimes(2)
  })

  it('l’interrupteur « Partager mes fils » montre l’état et le coupe', async () => {
    const partagerMesFils = vi.fn(async () => ({}))
    poserApi({ filsDesCollegues: vi.fn(async () => INDEX), partagerMesFils })
    const vue = await monter()
    const interrupteur = parId(vue, 'equipe-partager-mes-fils') as HTMLInputElement
    expect(interrupteur.checked).toBe(true)
    expect(parId(vue, 'equipe-partage-etat')?.textContent).toContain('Vos fils partagés : 4')
    await cliquer(interrupteur)
    expect(partagerMesFils).toHaveBeenCalledWith(false)
  })

  it('un envoi de mes fils en échec est signalé', async () => {
    poserApi({
      filsDesCollegues: vi.fn(async () => ({
        ...INDEX,
        partage: { ...INDEX.partage, erreur: 'EPERM' }
      }))
    })
    const vue = await monter()
    expect(parId(vue, 'equipe-partage-etat')?.textContent).toContain('a échoué : EPERM')
  })
})
