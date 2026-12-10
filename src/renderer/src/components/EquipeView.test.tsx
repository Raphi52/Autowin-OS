// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EnvoiSuivi, EtatDesDemandesRecues } from '../../../main/board/demandes-entre-postes'
import type { CibleDeLaDemande, FilPartage, FilsDesCollegues } from '../../../shared/fils-partages'
import { EquipeView, RELECTURE_EQUIPE_MS } from './EquipeView'

/**
 * La vue « Équipe » (plan « Vue Équipe », lot 2). Entrées qui doivent faire échouer ce fichier :
 *  - un bloc ```html-render```, ```html-interactif``` ou ```aw-…``` d'un fil partagé RENDU (un élément
 *    de son HTML présent dans la page, un cadre) au lieu d'être montré comme code ;
 *  - du HTML brut d'un message, une image distante ou un lien non http(s) devenus des éléments actifs ;
 *  - un partage injoignable, une lecture qui lève, aucun collègue ou un preload d'avant redémarrage
 *    rendus comme un écran vide ;
 *  - une relecture qui ne revient pas toutes les 10 s, ou qui continue la vue cachée ;
 *  - (lot 4) écrire depuis le fil ouvert ou « Nouveau fil chez … » vers une autre cible que celle
 *    affichée, l'état d'un envoi absent sous son champ, des demandes reçues invisibles dans la vue.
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
  envoyerDemandeAUnPoste?: (a: string, texte: string, cible: CibleDeLaDemande) => Promise<unknown>
  mesEnvois?: () => Promise<{ envois: EnvoiSuivi[]; erreur?: string }>
  demandesRecues?: () => Promise<EtatDesDemandesRecues>
  onDemandesRecues?: (cb: (etat: EtatDesDemandesRecues) => void) => () => void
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
  it('en haut, « Tous » puis un nom au feutre par collègue, sa couleur, ses fils en infobulle', async () => {
    poserApi({ filsDesCollegues: vi.fn(async () => INDEX), filDUnCollegue: vi.fn() })
    const vue = await monter()
    const rangee = parId(vue, 'equipe-collegues')
    // La rangée de noms de la Rivière du Board, au-dessus des colonnes et non dans l'une d'elles.
    expect(rangee?.className).toContain('riviere-personnes')
    expect(rangee?.closest('.equipe-corps')).toBeNull()
    expect(rangee?.textContent).toContain('Alice Martin')
    expect(parId(vue, 'equipe-collegue-tous')?.getAttribute('aria-pressed')).toBe('true')
    const alice = parId(vue, 'equipe-collegue-alice') as HTMLElement
    expect(alice.className).toContain('riviere-puce')
    expect(alice.style.getPropertyValue('--riviere-personne')).toBe('#e9bd4e')
    expect(alice.title).toContain('2 fils')
    expect(alice.title).toContain('Actif le')
    // Le singulier : « 1 fil », pas « 1 fils ».
    expect(parId(vue, 'equipe-collegue-bruno')?.title).toContain('1 fil')
    expect(parId(vue, 'equipe-collegue-bruno')?.title).not.toContain('1 fils')
    expect(parId(vue, 'equipe-collegue-carole')?.title).toContain('Partage coupé')
    // « Tous » d'office : les fils de toute l'équipe, du plus récent au plus ancien, chacun signé.
    const lignes = [...vue.querySelectorAll('[data-testid^="equipe-fil-conv-"]')].map((b) =>
      b.getAttribute('data-testid')
    )
    expect(lignes).toEqual(['equipe-fil-conv-10', 'equipe-fil-conv-11', 'equipe-fil-conv-20'])
    expect(parId(vue, 'equipe-fil-conv-20')?.textContent).toContain('Bruno')
    expect(parId(vue, 'equipe-fils')?.textContent).toContain('Factures')
    expect(vue.textContent).toContain('Fils de toute l’équipe')
    expect(parId(vue, 'equipe-bandeau')).toBeNull()
  })

  it('choisir un collègue ne garde que SES fils et raye les autres noms ; « Tous » les rend', async () => {
    poserApi({ filsDesCollegues: vi.fn(async () => INDEX), filDUnCollegue: vi.fn() })
    const vue = await monter()
    await cliquer(parId(vue, 'equipe-collegue-bruno'))
    expect(parId(vue, 'equipe-collegue-bruno')?.getAttribute('aria-pressed')).toBe('true')
    expect(parId(vue, 'equipe-collegue-alice')?.getAttribute('data-barre')).toBe('true')
    expect(parId(vue, 'equipe-fils')?.textContent).toContain('Site vitrine')
    expect(parId(vue, 'equipe-fils')?.textContent).not.toContain('Refonte de la facturation')
    await cliquer(parId(vue, 'equipe-collegue-carole'))
    expect(parId(vue, 'equipe-fils-vide')?.textContent).toContain('Carole a coupé le partage')
    await cliquer(parId(vue, 'equipe-collegue-tous'))
    expect(parId(vue, 'equipe-collegue-alice')?.getAttribute('data-barre')).toBeNull()
    expect(parId(vue, 'equipe-fils')?.textContent).toContain('Refonte de la facturation')
    expect(parId(vue, 'equipe-fils')?.textContent).toContain('Site vitrine')
  })

  it('ouvre un fil en lecture : messages en Markdown, auteur, champ d’écriture en bas', async () => {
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
    // Le fil lui-même ne s'édite pas : son seul champ, en bas, dépose une demande chez le collègue.
    // Ici sans canal d'envoi (preload d'avant redémarrage) : il dit de redémarrer.
    expect(parId(vue, 'equipe-lecture-pied')?.textContent).toContain('Redémarrez Autowin')
    expect(parId(vue, 'equipe-messages')?.querySelector('textarea, input')).toBeNull()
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

  it('ni titre ni phrase d’aide : la case « Partager mes fils » est au bout de la ligne des noms', async () => {
    poserApi({ filsDesCollegues: vi.fn(async () => INDEX), partagerMesFils: vi.fn() })
    const vue = await monter()
    expect(vue.querySelector('.view-topbar')).toBeNull()
    expect(vue.textContent).not.toContain('Relus toutes les 10 secondes')
    const barre = parId(vue, 'equipe-barre')
    expect(parId(vue, 'equipe-view')?.firstElementChild).toBe(barre)
    expect(barre?.contains(parId(vue, 'equipe-collegues'))).toBe(true)
    expect(barre?.contains(parId(vue, 'equipe-partage'))).toBe(true)
  })

  it('sans collègue, la case « Partager mes fils » reste affichée', async () => {
    poserApi({ filsDesCollegues: vi.fn(async () => ({ collegues: [], partage: INDEX.partage })) })
    const vue = await monter()
    expect(parId(vue, 'equipe-collegues')).toBeNull()
    expect(parId(vue, 'equipe-barre')?.contains(parId(vue, 'equipe-partage'))).toBe(true)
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

describe('vue Équipe : écrire chez un collègue (lot 4)', () => {
  it('titre « Fils d’Alice Martin » : « d’ » devant une voyelle', async () => {
    poserApi({ filsDesCollegues: vi.fn(async () => INDEX) })
    const vue = await monter()
    await cliquer(parId(vue, 'equipe-collegue-alice'))
    expect(vue.textContent).toContain('Fils d’Alice Martin')
    expect(vue.textContent).not.toContain('Fils de Alice')
    await cliquer(parId(vue, 'equipe-collegue-bruno'))
    expect(vue.textContent).toContain('Fils de Bruno')
  })

  it('le champ du fil ouvert écrit chez CE collègue, dans CE fil, et montre l’envoi', async () => {
    const envoyerDemandeAUnPoste = vi.fn(async () => ({ ok: true, id: 'e-9' }))
    poserApi({
      filsDesCollegues: vi.fn(async () => INDEX),
      filDUnCollegue: vi.fn(async () => FIL),
      envoyerDemandeAUnPoste,
      mesEnvois: vi.fn(async () => ({ envois: [] }))
    })
    const vue = await monter()
    await cliquer(parId(vue, 'equipe-fil-conv-10'))
    const pied = parId(vue, 'equipe-lecture-pied') as HTMLElement
    taper(pied.querySelector('[data-testid="equipe-ecrire-texte"]'), 'Vérifie aussi la remise')
    await cliquer(pied.querySelector('[data-testid="equipe-ecrire-envoyer"]'))
    expect(envoyerDemandeAUnPoste).toHaveBeenCalledWith('alice', 'Vérifie aussi la remise', {
      conversationId: 'conv-10'
    })
    // L'envoi apparaît aussitôt sous le champ, en attente de l'accord d'Alice.
    expect(parId(vue, 'equipe-envoi-e-9')?.textContent).toContain('En attente de son accord')
  })

  it('« Nouveau fil chez … » propose SES projets et écrit vers le projet choisi', async () => {
    const envoyerDemandeAUnPoste = vi.fn(async () => ({ ok: true, id: 'e-10' }))
    poserApi({
      filsDesCollegues: vi.fn(async () => INDEX),
      filDUnCollegue: vi.fn(async () => FIL),
      envoyerDemandeAUnPoste,
      mesEnvois: vi.fn(async () => ({ envois: [] }))
    })
    const vue = await monter()
    // Sous « Tous », aucun destinataire n'est choisi : pas de nouveau fil.
    expect(parId(vue, 'equipe-nouveau-fil')).toBeNull()
    await cliquer(parId(vue, 'equipe-collegue-alice'))
    const bouton = parId(vue, 'equipe-nouveau-fil')
    expect(bouton?.textContent).toContain('Nouveau fil chez Alice Martin')
    await cliquer(bouton)
    const liste = parId(vue, 'equipe-ecrire-projet') as HTMLSelectElement
    // Les projets des fils d'Alice, pas ceux de Bruno.
    expect([...liste.options].map((o) => o.value)).toEqual(['D:\\Compta', 'D:\\Factures'])
    taper(parId(vue, 'equipe-ecrire-texte'), 'Ouvre un fil sur la TVA')
    await cliquer(parId(vue, 'equipe-ecrire-envoyer'))
    expect(envoyerDemandeAUnPoste).toHaveBeenCalledWith('alice', 'Ouvre un fil sur la TVA', {
      nouveauFil: { projet: 'D:\\Compta' }
    })
    // Un collègue au partage coupé n'a aucun projet connu : pas de bouton.
    await cliquer(parId(vue, 'equipe-collegue-carole'))
    expect(parId(vue, 'equipe-nouveau-fil')).toBeNull()
  })

  it('un envoi accepté mène au fil ouvert chez le collègue', async () => {
    const filDUnCollegue = vi.fn(async () => FIL)
    poserApi({
      filsDesCollegues: vi.fn(async () => INDEX),
      filDUnCollegue,
      envoyerDemandeAUnPoste: vi.fn(),
      mesEnvois: vi.fn(async () => ({
        envois: [
          {
            id: 'e-1',
            a: 'alice',
            texte: 'Ouvre un fil',
            cible: { nouveauFil: { projet: 'D:\\Factures' } },
            creeA: '2026-12-10T08:00:00.000Z',
            statut: 'acceptee' as const,
            conversationId: 'conv-10',
            reponduA: '2026-12-10T08:05:00.000Z'
          }
        ]
      }))
    })
    const vue = await monter()
    await cliquer(parId(vue, 'equipe-collegue-alice'))
    await cliquer(parId(vue, 'equipe-nouveau-fil'))
    expect(parId(vue, 'equipe-envoi-e-1')?.textContent).toContain('Acceptée le')
    await cliquer(parId(vue, 'equipe-envoi-voir-e-1'))
    expect(filDUnCollegue).toHaveBeenLastCalledWith('alice', 'conv-10')
    expect(vue.querySelectorAll('[data-testid="equipe-message"]')).toHaveLength(2)
  })

  it('les demandes reçues s’affichent dans la vue, même sans collègue qui partage', async () => {
    poserApi({
      filsDesCollegues: vi.fn(async () => ({ collegues: [], partage: INDEX.partage })),
      demandesRecues: vi.fn(async () => ({
        demandes: [
          {
            compte: 'dora',
            nom: 'Dora',
            id: 'd-1',
            texte: 'Relance la recette',
            cible: { conversationId: 'conv-5' },
            creeA: '2026-12-10T09:00:00.000Z',
            recueA: Date.parse('2026-12-10T09:00:05.000Z')
          }
        ],
        autorises: []
      })),
      onDemandesRecues: vi.fn(() => () => {})
    })
    const vue = await monter()
    expect(parId(vue, 'equipe-demandes')?.textContent).toContain('Demandes reçues')
    expect(parId(vue, 'equipe-demande-d-1')?.textContent).toContain('de la part du dossier dora')
    expect(parId(vue, 'equipe-demande-accepter-d-1')).not.toBeNull()
    expect(parId(vue, 'equipe-demande-refuser-d-1')).not.toBeNull()
  })
})
