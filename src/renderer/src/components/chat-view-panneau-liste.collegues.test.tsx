// @vitest-environment happy-dom
import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DemandeRecue } from '../../../main/board/demandes-entre-postes'
import type { FilsDesCollegues } from '../../../shared/fils-partages'
import { PanneauDesConversations } from './chat-view-panneau-liste'
import type { OngletDeLaListe, VueDesFils } from './vue-des-fils'
import {
  choisirCollegue,
  RELECTURE_DES_COLLEGUES_MS,
  reinitialiserCollegueChoisi,
  useCollegueChoisi
} from './chat-collegue-choisi'
import type { Conv } from './chat-view-types'
import { lireFeuille } from '../feuille-resolue.harness'

/**
 * Le menu des collègues au-dessus de la recherche de la liste des fils. Entrées qui doivent faire
 * échouer ce fichier :
 *  - un menu ailleurs que juste au-dessus de la recherche, ou présent sans `filsDesCollegues` ;
 *  - un classement (`.conv-vues`) hors du panneau de la liste, la mienne comme celle d'un collègue ;
 *  - un autre choix que « Moi » au départ, un collègue sans fil partagé dans le menu ;
 *  - une jauge de quota absente pour un quota encore vrai, ou montrée pour un quota périmé ;
 *  - un menu qui ne s'ouvre pas à la flèche bas, ne se parcourt pas aux flèches ou ne se referme
 *    pas sur Échap ;
 *  - un collègue choisi dont la liste montre encore MES fils, ou les siens dans le désordre ;
 *  - une recherche qui ne filtre pas ses fils sur le titre et le projet ;
 *  - « Moi » qui ne rend pas mes fils ;
 *  - un clic sur un de ses fils, ou sur « Nouveau fil chez … », qui ne pose pas la sélection lue
 *    par la colonne principale ;
 *  - une relecture qui ne revient pas toutes les 10 s, ou qui continue le chat caché.
 */

/** Une date ISO d'il y a `ms` : les quotas se jugent sur l'heure réelle. */
const ilYA = (ms: number): string => new Date(Date.now() - ms).toISOString()

const INDEX: FilsDesCollegues = {
  collegues: [
    {
      compte: 'alice',
      nom: 'Alice Martin',
      enregistreA: '2026-12-10T09:00:00.000Z',
      quota: { restant: 62, fenetre: '5 h', mesureA: ilYA(60_000) },
      // Rangés dans le désordre : la liste les remet du plus récent au plus ancien.
      fils: [
        {
          conversationId: 'conv-11',
          titre: 'Export comptable',
          projet: { cle: 'D:\\Compta', libelle: 'Compta' },
          derniereActivite: '2026-12-09T16:00:00.000Z',
          nbMessages: 4
        },
        {
          conversationId: 'conv-10',
          titre: 'Refonte de la facturation',
          projet: { cle: 'D:\\Factures', libelle: 'Factures' },
          derniereActivite: '2026-12-10T08:30:00.000Z',
          nbMessages: 2
        },
        {
          conversationId: 'conv-12',
          titre: 'Relances clients',
          projet: { cle: 'D:\\Factures', libelle: 'Factures' },
          derniereActivite: '2026-12-08T10:00:00.000Z',
          nbMessages: 1
        }
      ]
    },
    {
      compte: 'bruno',
      nom: 'Bruno',
      enregistreA: '2026-12-08T10:00:00.000Z',
      // Mesuré il y a 6 h : périmé, aucune jauge.
      quota: { restant: 90, fenetre: '5 h', mesureA: ilYA(6 * 3_600_000) },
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
    // Partage coupé : aucun fil, donc pas de nom dans la rangée.
    {
      compte: 'carole',
      nom: 'Carole',
      enregistreA: '2026-12-07T10:00:00.000Z',
      coupe: true,
      fils: []
    }
  ],
  partage: { actif: true, dossier: 'D:\\Partage\\moi\\fils' },
  quota: { restant: 37, fenetre: '5 h', mesureA: ilYA(30_000) }
}

/** Le même partage, où « Refonte de la facturation » mène un plan de deux lots. */
const AVEC_LOTS: FilsDesCollegues = {
  ...INDEX,
  collegues: INDEX.collegues.map((c) =>
    c.compte !== 'alice'
      ? c
      : {
          ...c,
          fils: [
            ...c.fils,
            // Un plan de 3 lots : le 1 fini, le 2 attend sa réponse, le 3 n'a pas encore de fil.
            ...([1, 2] as const).map((rang) => ({
              conversationId: `conv-lot-${rang}`,
              titre: `Lot ${rang}/3 — facturation`,
              projet: { cle: 'D:\\Factures', libelle: 'Factures' },
              derniereActivite: '2026-12-10T08:4' + rang + ':00.000Z',
              nbMessages: 3,
              lot: {
                chef: 'conv-10',
                rang,
                total: 3,
                etat: rang === 1 ? ('fini' as const) : ('question' as const)
              }
            }))
          ]
        }
  )
}

const MES_FILS = [
  { id: 'conv-1', title: 'Mon fil à moi', provider: 'claude' },
  { id: 'conv-2', title: 'Mon autre fil', provider: 'claude' }
] as Conv[]

type Api = Pick<
  NonNullable<Window['api']>,
  | 'filsDesCollegues'
  | 'demandesRecues'
  | 'onDemandesRecues'
  | 'accepterDemande'
  | 'refuserDemande'
  | 'autoriserSansDemander'
>

let racine: Root | null = null
let hote: HTMLElement | null = null

function poserApi(api: Api): void {
  ;(window as unknown as { api: Api }).api = api
}

/** Un autre lecteur de l'état partagé, comme la colonne principale du chat le lira. */
function Lecteur(): React.JSX.Element {
  const { compte, selection } = useCollegueChoisi()
  return createElement('pre', { 'data-testid': 'etat-lu' }, JSON.stringify({ compte, selection }))
}

/** Ce que le lecteur voit : le collègue choisi et la sélection. */
const etatLu = (vue: HTMLElement): { compte: string | null; selection: unknown } =>
  JSON.parse(vue.querySelector('[data-testid="etat-lu"]')?.textContent ?? '{}')

/** Les deux gestes du bouton Importer du pied de liste : ici, ou chez le collègue choisi. */
const importerFil = vi.fn(async () => undefined)
const envoyerFilAUnCollegue = vi.fn(async (_compte: string, _nom: string) => undefined)
const importerChezMoi = vi.fn(async (_compte: string, _id: string, _nom: string) => undefined)

/** Le panneau tel que ChatView le monte, avec SA recherche (un état) et mes fils en lignes simples. */
function Banc({ newConv }: { newConv: () => void }): React.JSX.Element {
  const [convQuery, setConvQuery] = useState('')
  const [vueDesFils, setVueDesFils] = useState<VueDesFils>('etat')
  const [ongletDeLaListe, choisirOnglet] = useState<OngletDeLaListe>('fils')
  const rien = (): void => undefined
  const panneau = createElement(PanneauDesConversations, {
    activeId: 'conv-1',
    liensDeLots: new Map(),
    convDensity: 'normal',
    conversationHits: MES_FILS.map((conversation) => ({ conversation, score: 1 })) as never,
    conversationsPaneWidth: 300,
    convQuery,
    convs: MES_FILS,
    convsCoupeesParQuota: [],
    convSelectionMode: false,
    convStatusFilter: 'toutes',
    convViewMode: 'list',
    coupuresParModele: [],
    fermerToutesFenetresMosaique: rien,
    importerFil,
    envoyerFilAUnCollegue,
    importerChezMoi,
    lignesAffichables: MES_FILS.length,
    marquerInactive: async () => undefined,
    modelCatalog: [],
    mosaicIds: [],
    mosaicIdsRef: { current: [] },
    newConv,
    nouvelleFenetreMosaique: async () => undefined,
    ouvrirCorbeille: () => undefined,
    ouvrirDansMosaique: async () => undefined,
    quitterModeSelection: rien,
    rendreLignesListe: () =>
      MES_FILS.map((c) =>
        createElement('div', { key: c.id, 'data-testid': `mon-fil-${c.id}` }, c.title)
      ),
    reprendreLesFilsCoupes: async () => {},
    repriseQuotaNotice: null,
    retirerLesFilsCoupes: rien,
    selectedConvIds: new Set<string>(),
    setBulkDeleteAsking: rien,
    setConvDensity: rien,
    setConvFolderMenu: rien,
    setConvQuery,
    setConvStatusFilter: rien,
    setConvViewMode: rien,
    setListeTelOuverte: rien,
    setSaisieCategorie: rien,
    setVueDesFils,
    ongletDeLaListe,
    choisirOnglet,
    signalerFils: rien,
    vueDesFils
  })
  return createElement('div', null, panneau, createElement(Lecteur))
}

async function attendre(): Promise<void> {
  for (let i = 0; i < 5; i++) await act(async () => await Promise.resolve())
}

async function monter(newConv: () => void = () => undefined): Promise<HTMLElement> {
  hote = document.createElement('div')
  document.body.appendChild(hote)
  racine = createRoot(hote)
  act(() => racine?.render(createElement(Banc, { newConv })))
  await attendre()
  return hote
}

const parId = (vue: HTMLElement, id: string): HTMLElement | null =>
  vue.querySelector(`[data-testid="${id}"]`)

const cliquer = async (el: Element | null): Promise<void> => {
  expect(el).not.toBeNull()
  act(() => (el as HTMLElement).click())
  await attendre()
}

/** Tape dans le champ comme au clavier : React n'entend que la valeur posée par le setter natif. */
async function taper(champ: HTMLInputElement, texte: string): Promise<void> {
  const poser = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  act(() => {
    poser?.call(champ, texte)
    champ.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await attendre()
}

/** Ouvre le menu des personnes et choisit celle-là, comme à la souris. */
async function choisir(vue: HTMLElement, compte: string): Promise<void> {
  if (parId(vue, 'chat-collegues')?.getAttribute('aria-expanded') !== 'true')
    await cliquer(parId(vue, 'chat-collegues'))
  await cliquer(parId(vue, `chat-collegue-${compte}`))
}

/** Une touche sur l'élément qui a le focus. */
async function touche(cle: string): Promise<void> {
  act(() => {
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: cle, bubbles: true }))
  })
  await attendre()
}

/** Les lignes de SA liste, dans l'ordre d'affichage. */
const filsDuCollegue = (vue: HTMLElement): string[] =>
  [...vue.querySelectorAll('[data-testid="chat-fils-collegue"] .conv-item')].map(
    (l) => `chat-fil-collegue-${l.getAttribute('data-conversation-id') ?? ''}`
  )

/** La ligne de SA liste pour ce fil. */
const ligne = (vue: HTMLElement, id: string): HTMLElement | null =>
  vue.querySelector(`[data-testid="chat-fils-collegue"] [data-conversation-id="${id}"]`)

/** Ses groupes tels qu'affichés : nom, compte, et les fils de chacun. */
function groupesAffiches(vue: HTMLElement): Array<{ nom: string; compte: string; fils: string[] }> {
  const groupes: Array<{ nom: string; compte: string; fils: string[] }> = []
  for (const el of vue.querySelector('[data-testid="chat-fils-collegue"]')?.children ?? []) {
    if (el.classList.contains('conv-group'))
      groupes.push({
        nom: el.querySelector('.conv-group-label')?.textContent ?? '',
        compte: el.querySelector('.conv-group-count')?.textContent ?? '',
        fils: []
      })
    else if (el.classList.contains('conv-item'))
      groupes.at(-1)?.fils.push(el.getAttribute('data-conversation-id') ?? '')
  }
  return groupes
}

afterEach(() => {
  act(() => racine?.unmount())
  hote?.remove()
  racine = null
  hote = null
  delete (window as unknown as { api?: Api }).api
  reinitialiserCollegueChoisi()
  importerFil.mockClear()
  envoyerFilAUnCollegue.mockClear()
  importerChezMoi.mockClear()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('liste des fils du chat : le menu des collègues', () => {
  it('sans filsDesCollegues (preload d’avant redémarrage), aucun menu : mes fils seuls', async () => {
    const vue = await monter()
    expect(parId(vue, 'chat-collegues')).toBeNull()
    expect(parId(vue, 'mon-fil-conv-1')).not.toBeNull()
  })

  it('aucun collègue qui partage un fil : aucun menu', async () => {
    poserApi({
      filsDesCollegues: vi.fn(async () => ({ ...INDEX, collegues: [INDEX.collegues[2]] }))
    })
    const vue = await monter()
    expect(parId(vue, 'chat-collegues')).toBeNull()
  })

  it('au-dessus de la recherche : un champ fermé sur « Moi », qui liste l’équipe', async () => {
    poserApi({ filsDesCollegues: vi.fn(async () => INDEX) })
    const vue = await monter()
    const barre = parId(vue, 'chat-collegues')
    expect(barre?.getAttribute('aria-haspopup')).toBe('listbox')
    expect(barre?.getAttribute('aria-expanded')).toBe('false')
    // Qui, puis un seul panneau : la recherche, le classement, la liste.
    const panneau = vue.querySelector('.est-liste')
    expect(barre?.closest('.est-personnes')?.nextElementSibling).toBe(panneau)
    expect(panneau?.firstElementChild).toBe(vue.querySelector('.conv-search')?.parentElement)
    expect(panneau?.children[1]).toBe(vue.querySelector('.conv-onglets'))
    expect(panneau?.children[2]).toBe(vue.querySelector('.conv-vues'))
    expect(barre?.querySelector('.choix-collegue-nom')?.textContent).toBe('Moi')
    // Fermé : aucune ligne de l'équipe à l'écran.
    expect(parId(vue, 'chat-collegue-alice')).toBeNull()

    await cliquer(barre)
    expect(barre?.getAttribute('aria-expanded')).toBe('true')
    const options = [...vue.querySelectorAll('[role="option"]')].map((o) =>
      o.getAttribute('data-testid')
    )
    // Moi en tête, puis les collègues qui partagent un fil ; partage coupé : pas de ligne.
    expect(options).toEqual(['chat-collegue-moi', 'chat-collegue-alice', 'chat-collegue-bruno'])
    expect(parId(vue, 'chat-collegue-moi')?.getAttribute('aria-selected')).toBe('true')
    expect(parId(vue, 'chat-collegue-alice')?.textContent).toContain('Alice Martin')
    // La couleur de la personne, celle de sa punaise sur le Board.
    const point = parId(vue, 'chat-collegue-alice')?.querySelector<HTMLElement>(
      '.choix-collegue-point'
    )
    expect(point?.style.getPropertyValue('--personne')).toBe('#e9bd4e')
    expect(parId(vue, 'chat-collegue-alice')?.title).toContain('3 fils partagés')
    // « Moi » d'office : mes fils, et le bouton reste le mien.
    expect(parId(vue, 'mon-fil-conv-1')).not.toBeNull()
    expect(filsDuCollegue(vue)).toEqual([])
    expect(vue.querySelector('.conv-new-title')?.textContent).toBe('Nouveau fil')
  })

  it('la jauge du quota de 5 h : la mienne au repos, celle de chacun dans la liste, jamais une périmée', async () => {
    poserApi({ filsDesCollegues: vi.fn(async () => INDEX) })
    const vue = await monter()
    const barre = parId(vue, 'chat-collegues')
    expect(barre?.querySelector('.choix-collegue-pc')?.textContent).toBe('37 %')
    expect(barre?.querySelector<HTMLElement>('.choix-collegue-jauge > i')?.style.width).toBe('37%')
    await cliquer(barre)
    expect(
      parId(vue, 'chat-collegue-alice')?.querySelector('.choix-collegue-pc')?.textContent
    ).toBe('62 %')
    expect(parId(vue, 'chat-collegue-alice')?.title).toContain('quota 5 h : 62 % restant')
    // Bruno a été mesuré il y a 6 h : sa fenêtre est finie, aucun chiffre plutôt qu'un faux.
    expect(parId(vue, 'chat-collegue-bruno')?.querySelector('.choix-collegue-jauge')).toBeNull()
    expect(parId(vue, 'chat-collegue-bruno')?.querySelector('.choix-collegue-pc')).toBeNull()
    // Choisie, Alice prend la place de « Moi » dans le champ, avec sa jauge.
    await cliquer(parId(vue, 'chat-collegue-alice'))
    expect(barre?.querySelector('.choix-collegue-nom')?.textContent).toBe('Alice Martin')
    expect(barre?.querySelector('.choix-collegue-pc')?.textContent).toBe('62 %')
    expect(barre?.getAttribute('aria-expanded')).toBe('false')
  })

  it('au clavier : flèche bas ouvre, les flèches parcourent, Entrée choisit, Échap referme', async () => {
    poserApi({ filsDesCollegues: vi.fn(async () => INDEX) })
    const vue = await monter()
    const barre = parId(vue, 'chat-collegues') as HTMLButtonElement
    act(() => barre.focus())
    await touche('ArrowDown')
    expect(barre.getAttribute('aria-expanded')).toBe('true')
    // La personne affichée prend le focus à l'ouverture.
    expect(document.activeElement).toBe(parId(vue, 'chat-collegue-moi'))
    await touche('ArrowDown')
    expect(document.activeElement).toBe(parId(vue, 'chat-collegue-alice'))
    await touche('Escape')
    expect(barre.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(barre)
    expect(etatLu(vue).compte).toBeNull()

    await touche('ArrowDown')
    await touche('End')
    expect(document.activeElement).toBe(parId(vue, 'chat-collegue-bruno'))
    await touche('Enter')
    expect(etatLu(vue).compte).toBe('bruno')
    expect(barre.getAttribute('aria-expanded')).toBe('false')
  })

  it('un collègue choisi : SES fils par projet, du plus récent au plus ancien', async () => {
    poserApi({ filsDesCollegues: vi.fn(async () => INDEX) })
    const vue = await monter()
    await choisir(vue, 'alice')
    await cliquer(parId(vue, 'chat-collegues'))
    expect(parId(vue, 'chat-collegue-alice')?.getAttribute('aria-selected')).toBe('true')
    expect(parId(vue, 'chat-collegue-moi')?.getAttribute('aria-selected')).toBe('false')
    await cliquer(parId(vue, 'chat-collegues'))
    expect(parId(vue, 'mon-fil-conv-1')).toBeNull()
    expect(filsDuCollegue(vue)).toEqual([
      'chat-fil-collegue-conv-10',
      'chat-fil-collegue-conv-12',
      'chat-fil-collegue-conv-11'
    ])
    expect(ligne(vue, 'conv-11')?.textContent).toContain('Export comptable')
    expect(vue.querySelector('.conv-new-title')?.textContent).toBe('Nouveau fil chez Alice Martin')
    expect(etatLu(vue).compte).toBe('alice')
  })

  /*
   * 2026-12-11 : « tout le reste que t'as oublié en oubliant de regarder l'existant ». Sa liste
   * avait ses propres lignes : ni perle d'état, ni groupes, projet et date à la place de la ligne
   * de détail. ENTRÉE QUI DOIT FAIRE ÉCHOUER CE TEST : une ligne qui n'est pas celle de mes fils,
   * des fils à plat sans groupe par projet, ou un geste de MES fils (glisser, ⋮)
   * offert sur les siens.
   */
  it('SA liste a mes groupes et mes lignes : un groupe par projet, la perle et le détail', async () => {
    poserApi({ filsDesCollegues: vi.fn(async () => INDEX) })
    const vue = await monter()
    await choisir(vue, 'alice')
    expect(groupesAffiches(vue)).toEqual([
      { nom: 'Factures', compte: '2', fils: ['conv-10', 'conv-12'] },
      { nom: 'Compta', compte: '1', fils: ['conv-11'] }
    ])
    const export_ = ligne(vue, 'conv-11')
    // La perle d'état de mes lignes, et leur ligne de détail : l'identifiant et le nombre de messages.
    expect(export_?.querySelector('.conv-state-slot .conversation-state')).not.toBeNull()
    expect(export_?.querySelector('.conv-meta')?.textContent).toContain('conv-11')
    expect(export_?.querySelector('.conv-meta')?.textContent).toContain('4 messages')
    // Ses identifiants désignent aussi mes fils : rien ne s'y glisse vers un de mes groupes.
    expect(export_?.getAttribute('draggable')).toBe('false')
    // Un groupe se replie comme les miens.
    await cliquer(vue.querySelector('[data-testid="conv-group-Factures"] .conv-group-head'))
    expect(groupesAffiches(vue)[0]).toEqual({ nom: 'Factures', compte: '2', fils: [] })
  })

  /*
   * « Ma vue » chez un collègue. ENTRÉE QUI DOIT FAIRE ÉCHOUER CE TEST : la vue « État » offerte sur
   * ses fils, alors que son index ne dit pas leur état (tous tomberaient dans « À reprendre »), ou
   * la liste restée par projet après un clic sur « Jour ».
   */
  it('SA liste se classe par projet ou par jour, jamais par état ; la mienne garde mon choix', async () => {
    poserApi({ filsDesCollegues: vi.fn(async () => INDEX) })
    const vue = await monter()
    const choix = (nom: string): HTMLButtonElement | null =>
      vue.querySelector(`[data-testid="conv-vues"] [data-vue="${nom}"]`)
    expect(choix('etat')?.getAttribute('aria-checked')).toBe('true')

    await choisir(vue, 'alice')
    // Le classement reste dans le panneau de la liste, au-dessus de SES fils.
    expect(vue.querySelector('.conv-vues')?.nextElementSibling).toBe(
      parId(vue, 'chat-fils-collegue')
    )
    expect(choix('etat')?.disabled).toBe(true)
    const quetes = vue.querySelector<HTMLButtonElement>('[data-onglet="quetes"]')
    expect(quetes?.disabled).toBe(true)
    expect(quetes?.title).toContain('Alice Martin')
    expect(choix('etat')?.title).toContain('Alice Martin')
    expect(choix('projet')?.getAttribute('aria-checked')).toBe('true')
    await choisir(vue, 'moi')
    expect(choix('etat')?.getAttribute('aria-checked')).toBe('true')

    await choisir(vue, 'alice')
    await cliquer(choix('jour'))
    expect(choix('jour')?.getAttribute('aria-checked')).toBe('true')
    expect(groupesAffiches(vue).map((g) => g.nom)).not.toContain('Factures')
    expect(groupesAffiches(vue).flatMap((g) => g.fils)).toEqual(['conv-10', 'conv-11', 'conv-12'])
  })

  /*
   * 2026-12-11 : « le menu Actions à droite de chaque conv aussi ». ENTRÉE QUI DOIT FAIRE ÉCHOUER
   * CE TEST : un fil de collègue sans ⋮, ou un ⋮ qui offre un geste de MON menu (renommer, ranger,
   * archiver, supprimer), qui partirait sur mon fil du même identifiant.
   */
  it('chaque fil de collègue a son menu ⋮ : ouvrir ou copier, jamais un geste sur mon fil', async () => {
    poserApi({ filsDesCollegues: vi.fn(async () => INDEX) })
    const vue = await monter()
    await choisir(vue, 'alice')
    await cliquer(ligne(vue, 'conv-11')?.querySelector('.conv-menu-trigger') ?? null)
    const menu = document.querySelector('[data-testid="conv-menu-collegue"]')
    expect(menu?.classList.contains('conv-menu-pop')).toBe(true)
    expect(
      [...(menu?.querySelectorAll('[role="menuitem"]') ?? [])].map((b) => b.textContent)
    ).toEqual(['↗Ouvrir son fil', '⤓Importer chez moi', '⧉Copier l’identifiant'])
    expect(menu?.getAttribute('title')).toContain('se fait sur son poste')
    await cliquer(document.querySelector('[data-testid="conv-menu-collegue-ouvrir"]'))
    expect(document.querySelector('[data-testid="conv-menu-collegue"]')).toBeNull()
    expect(etatLu(vue).selection).toEqual({
      compte: 'alice',
      conversationId: 'conv-11',
      nouveau: false
    })
  })

  /*
   * 2026-12-11 : « Importer chez moi » au menu ⋮ du fil d'un collègue copie son fil dans MA liste.
   * ENTRÉE QUI DOIT FAIRE ÉCHOUER CE TEST : une entrée absente, ou qui part sans le compte du
   * collègue et l'identifiant de SON fil.
   */
  it('« Importer chez moi » copie son fil dans ma liste, avec son compte et l’identifiant de son fil', async () => {
    poserApi({ filsDesCollegues: vi.fn(async () => INDEX) })
    const vue = await monter()
    await choisir(vue, 'alice')
    await cliquer(ligne(vue, 'conv-11')?.querySelector('.conv-menu-trigger') ?? null)
    await cliquer(document.querySelector('[data-testid="conv-menu-collegue-importer"]'))
    expect(document.querySelector('[data-testid="conv-menu-collegue"]')).toBeNull()
    expect(importerChezMoi).toHaveBeenCalledWith('alice', 'conv-11', 'Alice Martin')
  })

  it('le bouton Importer : « Moi », il importe ici ; un collègue choisi, le fil part chez lui', async () => {
    poserApi({ filsDesCollegues: vi.fn(async () => INDEX) })
    const vue = await monter()
    const bouton = (): HTMLElement | null => parId(vue, 'conv-importer-fil')
    expect(bouton()?.getAttribute('aria-label')).toBe('Importer un fil')
    await cliquer(bouton())
    expect(importerFil).toHaveBeenCalledTimes(1)
    expect(envoyerFilAUnCollegue).not.toHaveBeenCalled()
    await choisir(vue, 'alice')
    expect(bouton()?.getAttribute('aria-label')).toBe('Importer un fil chez Alice Martin')
    expect(bouton()?.getAttribute('title')).toContain('sans rien lui demander')
    await cliquer(bouton())
    expect(envoyerFilAUnCollegue).toHaveBeenCalledWith('alice', 'Alice Martin')
    expect(importerFil).toHaveBeenCalledTimes(1)
  })

  it('« Nouveau fil chez … » passe à la ligne au lieu de couper le nom ; le mien ne change pas', async () => {
    poserApi({ filsDesCollegues: vi.fn(async () => INDEX) })
    const vue = await monter()
    const bouton = (): string => vue.querySelector('.conv-new-row')?.className ?? ''
    expect(bouton()).not.toContain('chez-collegue')
    await choisir(vue, 'alice')
    expect(bouton()).toContain('chez-collegue')
    // happy-dom ne met rien en page : la règle qui lève la coupure se lit dans la feuille.
    const feuille = lireFeuille('components/ChatView.css').texte
    const regle = /\.conv-new-row\.chez-collegue \.conv-new-title \{([^}]*)\}/.exec(feuille)?.[1]
    expect(regle).toContain('white-space: normal')
    await choisir(vue, 'moi')
    expect(bouton()).not.toContain('chez-collegue')
  })

  it('SES lots se rangent sous leur chef, qui porte la pile, la jauge et le compte de mes chefs', async () => {
    poserApi({ filsDesCollegues: vi.fn(async () => AVEC_LOTS) })
    const vue = await monter()
    await choisir(vue, 'alice')
    expect(filsDuCollegue(vue)).toEqual([
      'chat-fil-collegue-conv-10',
      'chat-fil-collegue-conv-12',
      'chat-fil-collegue-conv-11'
    ])
    // Mêmes pièces que la ligne de mes fils chefs (ChatView.signe-super-conv.test.tsx).
    const chef = ligne(vue, 'conv-10')
    expect(chef?.classList.contains('conv-item--super')).toBe(true)
    expect(chef?.querySelector('.conv-sc-pile')).not.toBeNull()
    expect(
      [...(chef?.querySelectorAll('.conv-sc-seg') ?? [])].map((s) =>
        s.className.replace('conv-sc-seg ', '')
      )
    ).toEqual(['is-fini', 'is-question', 'is-afaire'])
    const compte = chef?.querySelector('.conv-sc-compte')
    expect(compte?.textContent).toBe('1/3')
    expect(compte?.getAttribute('title')).toBe('1 lots finis sur 3')
    const question = chef?.querySelector('.conv-sc-question')
    expect(question?.textContent).toBe('2 ?')
    expect(question?.getAttribute('title')).toBe(
      'Le lot 2 attend une réponse chez Alice Martin — l’ouvrir'
    )
    const seul = ligne(vue, 'conv-11')
    expect(seul?.classList.contains('conv-item--super')).toBe(false)
    expect(
      seul?.querySelector('.conv-sc-pile, .conv-sc-jauge, .conv-sc-compte, .conv-sc-question')
    ).toBeNull()
    // « 2 ? » ouvre le lot qui attend, chez elle, pas son chef.
    await cliquer(question as HTMLElement)
    expect(etatLu(vue).selection).toEqual({
      compte: 'alice',
      conversationId: 'conv-lot-2',
      nouveau: false
    })
    const champ = vue.querySelector('.conv-search input') as HTMLInputElement
    await taper(champ, 'lot')
    expect(filsDuCollegue(vue)).toEqual([
      'chat-fil-collegue-conv-lot-2',
      'chat-fil-collegue-conv-lot-1'
    ])
  })

  it('la recherche filtre SES fils sur le titre et sur le projet', async () => {
    poserApi({ filsDesCollegues: vi.fn(async () => INDEX) })
    const vue = await monter()
    await choisir(vue, 'alice')
    const champ = vue.querySelector('.conv-search input') as HTMLInputElement
    // Par le projet, sans les accents ni la casse.
    await taper(champ, 'FACTURES')
    expect(filsDuCollegue(vue)).toEqual(['chat-fil-collegue-conv-10', 'chat-fil-collegue-conv-12'])
    // Par le titre.
    await taper(champ, 'comptable')
    expect(filsDuCollegue(vue)).toEqual(['chat-fil-collegue-conv-11'])
    await taper(champ, 'introuvable')
    expect(filsDuCollegue(vue)).toEqual([])
    expect(vue.querySelector('.conv-search-empty')).not.toBeNull()
  })

  it('« Moi » rend mes fils ; rechoisir le même collègue le garde', async () => {
    poserApi({ filsDesCollegues: vi.fn(async () => INDEX) })
    const vue = await monter()
    await choisir(vue, 'bruno')
    expect(filsDuCollegue(vue)).toEqual(['chat-fil-collegue-conv-20'])
    await choisir(vue, 'moi')
    expect(filsDuCollegue(vue)).toEqual([])
    expect(parId(vue, 'mon-fil-conv-2')).not.toBeNull()
    expect(etatLu(vue).compte).toBeNull()
    await choisir(vue, 'bruno')
    await choisir(vue, 'bruno')
    expect(filsDuCollegue(vue)).toEqual(['chat-fil-collegue-conv-20'])
    expect(vue.querySelector('.conv-new-title')?.textContent).toBe('Nouveau fil chez Bruno')
  })

  it('un de ses fils cliqué devient la sélection collègue et sa ligne passe active ; « Moi » la lève', async () => {
    poserApi({ filsDesCollegues: vi.fn(async () => INDEX) })
    const vue = await monter()
    await choisir(vue, 'alice')
    await cliquer(ligne(vue, 'conv-11')?.querySelector('.conv-pick') ?? null)
    expect(etatLu(vue).selection).toEqual({
      compte: 'alice',
      conversationId: 'conv-11',
      nouveau: false
    })
    expect(ligne(vue, 'conv-11')?.className).toContain('active')
    expect(ligne(vue, 'conv-10')?.className).not.toContain('active')
    await choisir(vue, 'moi')
    expect(etatLu(vue).selection).toBeNull()
  })

  it('« Nouveau fil chez … » pose la sélection « nouveau » sans créer de fil chez moi', async () => {
    poserApi({ filsDesCollegues: vi.fn(async () => INDEX) })
    const newConv = vi.fn()
    const vue = await monter(newConv)
    await choisir(vue, 'alice')
    await cliquer(vue.querySelector('.conv-new-row'))
    expect(newConv).not.toHaveBeenCalled()
    expect(etatLu(vue).selection).toEqual({ compte: 'alice', conversationId: null, nouveau: true })
    expect(vue.querySelector('.conv-new-row')?.className).toContain('active')
    // Sous « Moi », le bouton reste le mien.
    await choisir(vue, 'moi')
    await cliquer(vue.querySelector('.conv-new-row'))
    expect(newConv).toHaveBeenCalledTimes(1)
  })

  it('relu toutes les 10 s tant que le chat est affiché, plus une fois caché', async () => {
    vi.useFakeTimers()
    // Le vrai signal « affiché » : la liste entre ou sort de l'écran (vue du chat masquée).
    let signaler: ((affiche: boolean) => void) | null = null
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(rappel: (entrees: { isIntersecting: boolean }[]) => void) {
          signaler = (affiche) => rappel([{ isIntersecting: affiche }])
        }
        observe = (): void => undefined
        disconnect = (): void => undefined
      }
    )
    const lire = vi.fn(async () => INDEX)
    poserApi({ filsDesCollegues: lire })
    await monter()
    expect(lire).toHaveBeenCalledTimes(1)
    await act(async () => vi.advanceTimersByTime(RELECTURE_DES_COLLEGUES_MS))
    expect(lire).toHaveBeenCalledTimes(2)
    act(() => signaler?.(false))
    await act(async () => vi.advanceTimersByTime(RELECTURE_DES_COLLEGUES_MS * 3))
    expect(lire).toHaveBeenCalledTimes(2)
    // De retour à l'écran : relu tout de suite, puis à la cadence.
    act(() => signaler?.(true))
    await attendre()
    expect(lire).toHaveBeenCalledTimes(3)
    await act(async () => vi.advanceTimersByTime(RELECTURE_DES_COLLEGUES_MS))
    expect(lire).toHaveBeenCalledTimes(4)
  })
})

/**
 * Les demandes reçues des collègues, en tête de la liste des fils. Entrées qui doivent faire échouer
 * ce bloc : une section posée sous la rangée des collègues, présente sans rien à traiter ; Accepter,
 * Refuser ou « Toujours accepter » qui partent sur une autre demande ; un clic sur « Dans votre fil
 * conv-NN » qui n'est pas un bouton au clavier, qui n'ouvre pas ce fil, ou qui laisse la liste sur le
 * collègue choisi ; « Dans un fil neuf » cliquable.
 */
describe('liste des fils du chat : les demandes reçues en tête', () => {
  const DEMANDE: DemandeRecue = {
    compte: 'alice',
    nom: 'Alice Martin',
    id: 'd-1',
    texte: 'Peux-tu relancer les tests ?',
    cible: { conversationId: 'conv-42' },
    creeA: '2026-12-10T09:00:00.000Z',
    recueA: Date.parse('2026-12-10T09:00:05.000Z')
  }
  const DEMANDE_PROJET: DemandeRecue = {
    compte: 'bruno',
    nom: 'Bruno',
    id: 'd-2',
    texte: 'Ouvre un fil sur la facturation.',
    cible: { nouveauFil: { projet: 'D:\\Factures' } },
    creeA: '2026-12-10T09:10:00.000Z',
    recueA: Date.parse('2026-12-10T09:10:05.000Z')
  }

  /** Le partage des collègues et les demandes reçues, comme le processus principal les rend. */
  function poserDemandes(demandes: DemandeRecue[], api: Partial<Api> = {}): void {
    poserApi({
      filsDesCollegues: vi.fn(async () => INDEX),
      demandesRecues: vi.fn(async () => ({ demandes, toutAccepter: false, autorises: [] })),
      onDemandesRecues: vi.fn(() => () => undefined),
      ...api
    })
  }

  const ecouteurs: Array<(e: Event) => void> = []
  afterEach(() => {
    for (const e of ecouteurs.splice(0)) window.removeEventListener('autowin:open-conversation', e)
  })

  /** Les ouvertures de fil demandées au chat, par l'événement que toute l'app emploie. */
  function ecouterOuvertures(): string[] {
    const ouverts: string[] = []
    const ecouter = (e: Event): void => {
      ouverts.push(String((e as CustomEvent<unknown>).detail))
    }
    ecouteurs.push(ecouter)
    window.addEventListener('autowin:open-conversation', ecouter)
    return ouverts
  }

  it('aucune demande : rien au-dessus du menu des collègues', async () => {
    poserDemandes([])
    const vue = await monter()
    expect(parId(vue, 'chat-collegues')).not.toBeNull()
    expect(parId(vue, 'equipe-demandes')).toBeNull()
  })

  it('une demande : en tête, au-dessus du menu des collègues et de la recherche', async () => {
    poserDemandes([DEMANDE])
    const vue = await monter()
    const section = parId(vue, 'equipe-demandes')
    expect(section).not.toBeNull()
    const suit = (el: Element | null): boolean =>
      Boolean(
        el && section && section.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING
      )
    expect(suit(vue.querySelector('.est-personnes'))).toBe(true)
    expect(suit(vue.querySelector('.conv-search'))).toBe(true)
    expect(parId(vue, 'equipe-demande-d-1')?.textContent).toContain('Peux-tu relancer les tests ?')
  })

  it('Accepter, Refuser et « Toujours accepter » partent sur la demande cliquée', async () => {
    const accepterDemande = vi.fn(async () => ({ ok: true as const, conversationId: 'conv-42' }))
    const refuserDemande = vi.fn(async () => ({ ok: true as const }))
    const autoriserSansDemander = vi.fn(async () => ({ ok: true as const, autorises: ['bruno'] }))
    poserDemandes([DEMANDE, DEMANDE_PROJET], {
      accepterDemande,
      refuserDemande,
      autoriserSansDemander
    })
    const vue = await monter()

    act(() => (parId(vue, 'equipe-demande-toujours-d-2') as HTMLInputElement).click())
    await attendre()
    expect(autoriserSansDemander).toHaveBeenCalledWith('bruno', true)

    await cliquer(parId(vue, 'equipe-demande-accepter-d-1'))
    expect(accepterDemande).toHaveBeenCalledWith('alice', 'd-1')
    expect(parId(vue, 'equipe-demande-d-1')).toBeNull()
    expect(parId(vue, 'equipe-demandes-retour')?.textContent).toContain('conv-42')

    await cliquer(parId(vue, 'equipe-demande-refuser-d-2'))
    expect(refuserDemande).toHaveBeenCalledWith('bruno', 'd-2')
    expect(parId(vue, 'equipe-demande-d-2')).toBeNull()
  })

  it('« Dans votre fil conv-42 » est un bouton au clavier : Entrée ouvre ce fil, la liste revient à mes fils', async () => {
    poserDemandes([DEMANDE, DEMANDE_PROJET])
    const ouverts = ecouterOuvertures()
    const vue = await monter()
    act(() => choisirCollegue('alice'))
    await attendre()
    expect(etatLu(vue).compte).toBe('alice')

    const cible = (id: string): Element | null =>
      parId(vue, `equipe-demande-${id}`)?.querySelector('.equipe-demande-cible') ?? null
    const bouton = cible('d-1')?.querySelector('button') as HTMLButtonElement
    expect(bouton?.textContent).toBe('Dans votre fil conv-42')
    // Un `<button type="button">` natif et actif : le navigateur le met dans l'ordre du Tab et
    // traduit Entrée en clic (happy-dom ne le fait pas, la capture d'écran réelle non plus).
    expect(bouton.tagName).toBe('BUTTON')
    expect(bouton.type).toBe('button')
    expect(bouton.disabled).toBe(false)
    expect(bouton.tabIndex).toBe(0)
    bouton.focus()
    expect(document.activeElement).toBe(bouton)
    await cliquer(bouton)
    expect(ouverts).toEqual(['conv-42'])
    expect(etatLu(vue).compte).toBeNull()

    // Un fil neuf n'existe pas encore : du texte seul, rien à ouvrir.
    expect(cible('d-2')?.textContent).toContain('Dans un fil neuf')
    expect(cible('d-2')?.querySelector('button')).toBeNull()
    await cliquer(cible('d-2'))
    // Ni le bloc autour du bouton, ni le texte de la demande n'ouvrent quoi que ce soit.
    await cliquer(cible('d-1'))
    await cliquer(parId(vue, 'equipe-demande-d-1')?.querySelector('.equipe-demande-texte') ?? null)
    expect(ouverts).toEqual(['conv-42'])
  })
})
