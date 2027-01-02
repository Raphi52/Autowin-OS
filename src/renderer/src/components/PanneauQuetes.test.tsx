// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EtapeDeQuete, Quete } from '../../../shared/quetes'
import type { Conv } from './chat-view-types'
import { PanneauQuetes } from './PanneauQuetes'
import type { VueDesFils } from './vue-des-fils'
import { CLE_CHOIX_DES_QUETES, lireChoixDesQuetes } from './quetes-du-poste'

/**
 * L'ONGLET « QUÊTES ». ENTRÉES QUI DOIVENT FAIRE ÉCHOUER CES TESTS : une étape finie qu'il faudrait
 * cocher à la main, un choix perdu au lancement suivant, une quête finie restée en tête, un fil de lot
 * affiché comme une quête, une idée écartée qui revient.
 */
const MAINTENANT = new Date(2027, 0, 12, 10, 45).getTime()
const MIN = 60_000
const JOUR = 24 * 60 * MIN

const etape = (titre: string, etat: EtapeDeQuete['etat'], surplus = {}): EtapeDeQuete => ({
  cle: titre.toLowerCase(),
  titre,
  etat,
  quand: MAINTENANT - 60 * MIN,
  conversationId: 'conv-1',
  ...(etat === 'faite' ? { preuve: 'tests' as const } : {}),
  ...surplus
})
const quete = (cle: string, titre: string, etapes: EtapeDeQuete[], surplus = {}): Quete => ({
  cle,
  titre,
  projet: 'Gestion Boucherie',
  conversationId: 'conv-1',
  etapes,
  idees: [],
  derniere: MAINTENANT - 60 * MIN,
  ...surplus
})
const QUETES: Quete[] = [
  quete(
    'rendements',
    'Rendements au premier clic',
    [
      etape('Glisser les pièces', 'faite'),
      etape('Prix et cadenas', 'faite', { quand: MAINTENANT - MIN }),
      etape('Prix conseillé', 'a-faire'),
      etape('Mise à jour seule', 'a-faire', { quand: MAINTENANT - MIN }),
      etape('Pièce à fondue', 'a-toi')
    ],
    { idees: [{ cle: 'matrice', texte: 'Importer la matrice', conversationId: 'conv-1' }] }
  ),
  quete(
    'imports',
    'Imports du magasin',
    [etape('Relevés', 'faite', { conversationId: 'conv-2' }), etape('Un seul point', 'a-faire')],
    { conversationId: 'conv-2', derniere: MAINTENANT - 9 * JOUR }
  ),
  quete('bloc', 'Bloc des lots', [etape('Liste cochée', 'faite', { conversationId: 'conv-3' })], {
    conversationId: 'conv-3'
  }),
  quete('lot', 'Un lot', [etape('Son travail', 'refusee', { conversationId: 'lot-1' })], {
    conversationId: 'lot-1'
  })
]
const fil = (id: string, surplus = {}): Conv =>
  ({ id, title: id, messages: [], updatedAt: 1, ...surplus }) as unknown as Conv
const LIENS = new Map([['lot-1', { chef: 'conv-1' }]]) as never

describe('PanneauQuetes', () => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  let racine: Root
  let boite: HTMLDivElement
  let lire: ReturnType<typeof vi.fn<() => Promise<Quete[]>>>
  beforeEach(() => {
    vi.useFakeTimers({ now: MAINTENANT })
    lire = vi.fn(async () => QUETES)
    Object.assign(window, { api: { quetes: lire } })
    boite = document.body.appendChild(document.createElement('div'))
    racine = createRoot(boite)
  })
  afterEach(async () => {
    await act(async () => racine.unmount())
    boite.remove()
    window.localStorage.clear()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })
  const afficher = async (
    fils: Conv[] = [fil('conv-1'), fil('conv-2')],
    vue: VueDesFils = 'etat'
  ): Promise<void> => {
    await act(async () =>
      racine.render(createElement(PanneauQuetes, { fils, liensDeLots: LIENS, vue }))
    )
    await act(async () => vi.advanceTimersByTimeAsync(5_000))
  }
  const partie = (id: string): HTMLElement | null => boite.querySelector(`[data-testid="${id}"]`)
  const ligne = (ou: string, titre: string): HTMLElement | undefined =>
    [...(partie(ou)?.querySelectorAll<HTMLElement>('li') ?? [])].find((l) =>
      l.textContent?.includes(titre)
    )
  const cliquer = async (ou: Element | null | undefined, texte: string): Promise<void> => {
    const bouton = [...(ou?.querySelectorAll('button') ?? [])].find(
      (b) => (b.getAttribute('aria-label') ?? b.textContent) === texte
    )
    if (!bouton) throw new Error(`bouton « ${texte} » absent`)
    await act(async () => bouton.click())
  }

  it('la principale en grand, ses étapes autour de « maintenant », les autres en lignes, les finies à part', async () => {
    await afficher()
    const p = partie('quete-principale')
    expect(p?.querySelector('.quete-titre')?.textContent).toBe('Rendements au premier clic')
    expect(p?.textContent).toContain('2 / 5 étapes · Gestion Boucherie')
    const frise = [...(p?.querySelectorAll('.quete-etape, .quete-maintenant') ?? [])].map(
      (e) => e.querySelector('.quete-nom')?.textContent ?? '—'
    )
    expect(frise).toEqual([
      'Glisser les pièces',
      'Prix et cadenas',
      '—',
      'Prix conseillé',
      'Mise à jour seule',
      'Pièce à fondue'
    ])
    const faite = ligne('quete-principale', 'Glisser')
    expect(faite?.querySelector('time')?.textContent).toBe('09:45')
    expect(faite?.textContent).toContain('tests verts')
    expect(ligne('quete-principale', 'Prix et cadenas')?.textContent).toContain('coché à l’instant')
    expect(ligne('quete-principale', 'Mise à jour')?.textContent).toContain('ajouté par Autowin')
    const secondaires = partie('quetes-secondaires')
    expect([...(secondaires?.querySelectorAll('summary') ?? [])].map((s) => s.textContent)).toEqual(
      ['Imports du magasin1 / 2Lancer']
    )
    expect(secondaires?.textContent).toContain('dort depuis 9 jours')
    expect(partie('quetes-finies')?.textContent).toContain('1 quête finie ce mois-ci')
    expect(boite.textContent).not.toContain('Un lot')
  })

  it('les secondaires suivent le classement de la liste : par état, par projet ou par jour', async () => {
    const suite = etape('Suite', 'a-faire')
    lire.mockResolvedValue([
      quete('tete', 'En tête', [etape('Un', 'faite'), suite]),
      quete('echec', 'Échouée', [etape('Un', 'refusee'), suite], { projet: 'Jeu' }),
      quete('ouverte', 'Ouverte', [etape('Un', 'faite'), suite], { derniere: MAINTENANT - JOUR }),
      quete('tourne', 'Lancée', [etape('Un', 'en-cours'), etape('Deux', 'a-toi')], {
        derniere: MAINTENANT - JOUR
      }),
      quete('attend', 'Bloquée', [etape('Un', 'faite'), etape('Deux', 'a-toi')], {
        projet: 'Jeu',
        derniere: MAINTENANT - JOUR
      })
    ])
    const groupes = (): string[][] =>
      [...(partie('quetes-secondaires')?.querySelectorAll('.quete-groupe') ?? [])].map((g) => [
        g.querySelector('h4')?.textContent ?? '',
        ...[...g.querySelectorAll('.quete-secondaire summary > span')].map(
          (s) => s.textContent ?? ''
        )
      ])
    await afficher(undefined, 'etat')
    expect(groupes()).toEqual([
      ['À toi1', 'Bloquée'],
      ['En cours1', 'Lancée'],
      ['À reprendre1', 'Échouée'],
      ['À poursuivre1', 'Ouverte']
    ])
    await afficher(undefined, 'projet')
    expect(groupes()).toEqual([
      ['Jeu2', 'Échouée', 'Bloquée'],
      ['Gestion Boucherie2', 'Ouverte', 'Lancée']
    ])
    await afficher(undefined, 'jour')
    expect(groupes()).toEqual([
      ['Aujourd’hui1', 'Échouée'],
      ['Hier3', 'Ouverte', 'Lancée', 'Bloquée']
    ])
    expect(partie('quete-principale')?.textContent).toContain('En tête')

    // Un classement choisi sous une longue quête principale amène ses groupes à l'écran.
    const cadre = partie('conv-quetes')!
    partie('quetes-secondaires')!.getBoundingClientRect = () => ({ top: 640 }) as DOMRect
    cadre.getBoundingClientRect = () => ({ top: 40 }) as DOMRect
    await afficher(undefined, 'jour')
    expect(cadre.scrollTop).toBe(0)
    await afficher(undefined, 'etat')
    expect(cadre.scrollTop).toBe(600)
  })

  it('une catégorie ou un groupe se replie en gardant son nom, et le reste au retour', async () => {
    await afficher()
    const entete = (ou: string, niveau: string): HTMLButtonElement =>
      partie(ou)!.querySelector<HTMLButtonElement>(`${niveau} button[aria-expanded]`)!
    await act(async () => entete('quetes-secondaires', 'h4').click())
    expect(partie('quetes-secondaires')?.querySelector('.quete-secondaire')).toBeNull()
    expect(partie('quetes-secondaires')?.querySelector('h4')?.textContent).toBe('À poursuivre1')
    await act(async () => entete('quete-principale', 'h3').click())
    expect(partie('quete-principale')?.querySelector('.quete-frise')).toBeNull()
    expect(partie('quete-principale')?.textContent).toContain('Rendements au premier clic')

    await act(async () => racine.unmount())
    racine = createRoot(boite)
    await afficher()
    expect(entete('quete-principale', 'h3').getAttribute('aria-expanded')).toBe('false')
    expect(entete('quetes-secondaires', 'h4').getAttribute('aria-expanded')).toBe('false')
    expect(entete('quetes-idees', 'h3').getAttribute('aria-expanded')).toBe('true')
    await act(async () => entete('quete-principale', 'h3').click())
    expect(partie('quete-principale')?.querySelector('.quete-frise')).not.toBeNull()
  })

  it('une étape s’ouvre sur son quoi, son pourquoi et son comment', async () => {
    const texte = 'Glisser les pièces d’une ligne à l’autre'
    const detail = { demande: 'fais glisser', fait: ['La pièce suit la souris.'] }
    lire.mockResolvedValue([
      quete('a', 'Rendements', [
        etape('Glisser les pièces', 'faite', { texte, detail, constat: 'npm test → exit 0' }),
        etape('Prix', 'a-faire', { detail: { origine: 'Glisser', situation: 'En place.' } })
      ])
    ])
    await afficher()
    const ouvrir = async (titre: string): Promise<(string | null)[]> => {
      await cliquer(ligne('quete-principale', titre), titre)
      const dds = ligne('quete-principale', titre)?.querySelectorAll('.quete-detail dd') ?? []
      return [...dds].map((d) => d.textContent)
    }
    expect(await ouvrir('Glisser les pièces')).toEqual([
      texte,
      'Tu l’as demandé : « fais glisser »',
      'La pièce suit la souris.'
    ])
    expect(await ouvrir('Prix')).toEqual([
      'Prix',
      'Reste de « Glisser ». En place.',
      'Pas encore commencé. « Lancer » ouvre un fil qui part de ce texte.'
    ])
    await cliquer(ligne('quete-principale', 'Prix'), 'Prix')
    expect(ligne('quete-principale', 'Prix')?.querySelector('.quete-detail')).toBeNull()
  })

  it('« voir le fil » ouvre le fil qui a coché l’étape', async () => {
    const ouverts: unknown[] = []
    const noter = (e: Event): void => void ouverts.push((e as CustomEvent).detail)
    window.addEventListener('autowin:open-conversation', noter)
    await afficher()
    await cliquer(ligne('quetes-secondaires', 'Relevés'), 'voir le fil')
    window.removeEventListener('autowin:open-conversation', noter)
    expect(ouverts).toEqual(['conv-2'])
  })

  it('un fil qui bouge fait relire les quêtes ; rien ne bouge, rien ne se relit', async () => {
    await afficher()
    expect(lire).toHaveBeenCalledTimes(1)
    await afficher()
    expect(lire).toHaveBeenCalledTimes(1)
    lire.mockResolvedValue([
      quete('rendements', 'Rendements au premier clic', [etape('Prix conseillé', 'faite')])
    ])
    await afficher([fil('conv-1', { updatedAt: 2 })])
    expect(lire).toHaveBeenCalledTimes(2)
    expect(partie('quete-principale')).toBeNull()
    expect(partie('quetes-finies')?.textContent).toContain('Rendements au premier clic')
  })

  it('garder une idée en fait une étape, l’écarter la fait disparaître, et l’app s’en souvient', async () => {
    await afficher()
    await cliquer(partie('quetes-idees'), 'garder')
    expect(partie('quetes-idees')).toBeNull()
    expect(ligne('quete-principale', 'Importer la matrice')?.dataset.etat).toBe('a-faire')
    expect(partie('quete-principale')?.textContent).toContain('2 / 6')
    await cliquer(ligne('quete-principale', 'Importer la matrice'), 'annuler')
    expect(boite.textContent).not.toContain('Importer la matrice')
    expect(
      Object.keys(lireChoixDesQuetes(localStorage.getItem(CLE_CHOIX_DES_QUETES)).ecartees)
    ).toEqual(['rendements|matrice'])
  })

  it('une idée gardée puis envoyée n’est plus à faire : son tour la remplace', async () => {
    await afficher()
    await cliquer(partie('quetes-idees'), 'garder')
    const [premiere, ...reste] = QUETES
    const suite = etape('Lire la matrice', 'faite', { message: 'matrice' })
    lire.mockResolvedValue([
      { ...premiere, idees: [], etapes: [suite, ...premiere.etapes] },
      ...reste
    ])
    await afficher([fil('conv-1', { updatedAt: 2 })])
    expect(ligne('quete-principale', 'Importer la matrice')).toBeUndefined()
    expect(ligne('quete-principale', 'Lire la matrice')?.dataset.etat).toBe('faite')
  })

  it('rien ne se coche à la main ; mettre une quête de côté ne la dit pas finie', async () => {
    window.localStorage.setItem(
      CLE_CHOIX_DES_QUETES,
      JSON.stringify({ cochees: { 'rendements|prix conseillé': MAINTENANT } })
    )
    await afficher()
    expect(ligne('quete-principale', 'Prix conseillé')?.dataset.etat).toBe('a-faire')
    expect(boite.querySelector('[aria-label^="Cocher"]')).toBeNull()

    await cliquer(partie('quetes-secondaires'), 'en faire la principale')
    expect(partie('quete-principale')?.textContent).toContain('Imports du magasin')
    await cliquer(partie('quete-principale'), 'mettre de côté')
    expect(partie('quete-principale')?.textContent).toContain('Rendements au premier clic')
    expect(partie('quetes-finies')?.textContent).not.toContain('Imports du magasin')
    await cliquer(partie('quetes-rangees'), 'rouvrir')
    expect(partie('quete-principale')?.textContent).toContain('Imports du magasin')
  })

  describe('vérifier', () => {
    let commande: ReturnType<typeof vi.fn<() => Promise<{ ok: boolean; error?: string }>>>
    beforeEach(() => {
      commande = vi.fn(async () => ({ ok: true }))
      Object.assign(window, { api: { quetes: lire, appCommand: commande } })
    })

    it('sans preuve, une quête reste à vérifier, et « Vérifier » envoie /check dans son fil', async () => {
      lire.mockResolvedValue([
        quete('a', 'Bouton bleu', [etape('Un', 'faite'), etape('Deux', 'sans-preuve')]),
        quete('b', 'Ancienne sans preuve', [etape('Un', 'sans-preuve'), etape('Deux', 'faite')])
      ])
      await afficher()
      expect(partie('quete-principale')?.textContent).toContain('1 / 2 étapes')
      expect(partie('quetes-finies')?.textContent).toContain('Ancienne sans preuve')
      await cliquer(partie('quete-principale'), 'Vérifier')
      expect(commande).toHaveBeenCalledWith('chat_send', {
        conversationId: 'conv-1',
        message: '/check « Deux »'
      })
    })

    it('chaque étape « fini, non vérifié » a son bouton, même quand il reste du travail ou que le fil est passé à autre chose', async () => {
      const sansPreuve = { preuve: 'aucune' as const }
      lire.mockResolvedValue([
        quete('a', 'Boutons', [
          etape('Bleu', 'sans-preuve', {
            ...sansPreuve,
            conversationId: 'conv-2',
            detail: { demande: 'fais le bouton bleu' }
          }),
          etape('Reprise', 'sans-preuve', { preuve: 'reprise' }),
          etape('Rouge', 'sans-preuve', { ...sansPreuve, quand: MAINTENANT - 2 * MIN }),
          etape('Vert', 'a-faire')
        ]),
        quete('b', 'Suivante', [etape('Autre', 'faite', { quand: MAINTENANT - MIN })])
      ])
      await afficher()
      expect(ligne('quete-principale', 'Rouge')?.textContent).not.toContain('coché')
      const boutons = [
        ...partie('quete-principale')!.querySelectorAll('[aria-label^="Vérifier «"]')
      ].map((b) => b.getAttribute('aria-label'))
      expect(boutons).toEqual(['Vérifier « Bleu »', 'Vérifier « Rouge »'])
      await cliquer(ligne('quete-principale', 'Bleu'), 'Vérifier « Bleu »')
      expect(commande).toHaveBeenCalledWith('chat_send', {
        conversationId: 'conv-2',
        message: '/check « fais le bouton bleu »'
      })
    })

    it('un envoi refusé se dit', async () => {
      commande.mockResolvedValue({ ok: false, error: 'ce fil travaille déjà' })
      lire.mockResolvedValue([quete('a', 'Bleu', [etape('Un', 'sans-preuve')])])
      await afficher()
      await cliquer(partie('quete-principale'), 'Vérifier')
      expect(boite.querySelector('[role="alert"]')?.textContent).toContain('ce fil travaille déjà')
    })
  })

  describe('lancer', () => {
    let creer: ReturnType<typeof vi.fn<(p: object) => Promise<{ id: string }>>>
    let envois: { conversationId: string; prompt: string; send: boolean }[]
    const noter = (e: Event): void => void envois.push((e as CustomEvent).detail)
    const FILS = [
      fil('conv-1', {
        provider: 'claude',
        projectPath: 'C:\\copie',
        copieDuFil: { depot: 'C:\\boucherie' }
      }),
      fil('conv-2', { provider: 'claude' })
    ]
    beforeEach(() => {
      envois = []
      creer = vi.fn(async () => ({ id: 'conv-9' }))
      Object.assign(window, { api: { quetes: lire, conversationsCreate: creer } })
      window.addEventListener('autowin:prefill-conversation', noter)
    })
    afterEach(() => window.removeEventListener('autowin:prefill-conversation', noter))

    it('un clic ouvre UN fil dans le dossier du projet et y envoie tout ce qui reste', async () => {
      await afficher(FILS)
      const bouton = partie('quete-principale')!.querySelector<HTMLElement>('.quete-lancer')!
      await act(async () => {
        bouton.click()
        bouton.click()
      })
      expect(creer).toHaveBeenCalledTimes(1)
      expect(creer.mock.calls[0][0]).toMatchObject({
        title: 'Rendements au premier clic',
        provider: 'claude',
        projectPath: 'C:\\boucherie'
      })
      expect(envois).toHaveLength(1)
      expect(envois[0]).toMatchObject({ conversationId: 'conv-9', send: true })
      expect(envois[0].prompt).toContain('- Prix conseillé\n- Mise à jour seule')
      expect(envois[0].prompt).not.toContain('Pièce à fondue')
      expect(envois[0].prompt).toContain('conv-1')
      expect(ligne('quete-principale', 'Prix conseillé')?.dataset.etat).toBe('en-cours')
      expect(partie('quete-principale')?.querySelector('.quete-lancer')).toBeNull()
    })

    it('une étape lancée suit son fil : cochée par sa preuve, jamais par le clic', async () => {
      await afficher(FILS)
      await cliquer(
        ligne('quete-principale', 'Prix conseillé'),
        'Lancer « Prix conseillé » dans un nouveau fil'
      )
      const suite = (etat: EtapeDeQuete['etat']): Quete =>
        quete('neuve', 'Suite du prix', [etape('Prix', etat, { conversationId: 'conv-9' })], {
          conversationId: 'conv-9'
        })
      for (const [i, etat] of (['sans-preuve', 'refusee', 'faite'] as const).entries()) {
        lire.mockResolvedValue([...QUETES, suite(etat)])
        await afficher([...FILS, fil('conv-9', { updatedAt: i + 2 })])
        expect(ligne('quete-principale', 'Prix conseillé')?.dataset.etat).toBe(etat)
      }
    })

    it('une étape qu’un lot traite déjà n’offre ni « lancer » ni « annuler », mais mène au fil du lot', async () => {
      const suivi = { etat: 'en-cours', preuve: 'en-cours', conversationId: 'conv-8' } as const
      lire.mockResolvedValue([
        quete('a', 'Mode auto', [
          etape('Le bouton', 'faite'),
          etape('Le lot 8 doit finir', 'a-faire', { quand: MAINTENANT - MIN, suivi })
        ])
      ])
      await afficher([fil('conv-1', { lastAssistantAsksUser: true })])
      const lot = ligne('quete-principale', 'Le lot 8 doit finir')
      expect(lot?.dataset.etat).toBe('en-cours')
      expect(lot?.textContent).toContain('Autowin y travaille')
      expect(lot?.textContent).not.toMatch(/lancer|annuler|ajouté par Autowin/)
      expect(partie('quete-principale')?.querySelector('.quete-lancer')).toBeNull()
      expect(ligne('quete-principale', 'Répondre à sa question')).toBeDefined()
      const ouverts: string[] = []
      const noterLeFil = (e: Event): void => void ouverts.push((e as CustomEvent).detail)
      window.addEventListener('autowin:open-conversation', noterLeFil)
      await cliquer(lot, 'voir le fil')
      window.removeEventListener('autowin:open-conversation', noterLeFil)
      expect(ouverts).toEqual(['conv-8'])
    })

    it('un fil neuf resté sans travail rend l’étape à lancer', async () => {
      await afficher(FILS)
      await cliquer(
        ligne('quete-principale', 'Prix conseillé'),
        'Lancer « Prix conseillé » dans un nouveau fil'
      )
      await act(async () => vi.advanceTimersByTimeAsync(3 * MIN))
      expect(ligne('quete-principale', 'Prix conseillé')?.dataset.etat).toBe('a-faire')
    })

    it('une quête secondaire se lance sans se déplier ; une idée lancée devient une étape', async () => {
      await afficher(FILS)
      await cliquer(partie('quetes-secondaires'), 'Lancer')
      expect(partie('quetes-secondaires')?.querySelector('details[open]')).toBeNull()
      await cliquer(partie('quetes-idees'), 'lancer')
      expect(envois.map((e) => e.prompt.split('\n')[0])).toEqual([
        'Un seul point',
        'Importer la matrice'
      ])
      expect(ligne('quete-principale', 'Importer la matrice')?.dataset.etat).toBe('en-cours')
    })

    it('un refus se dit, et rien n’est marqué lancé', async () => {
      creer.mockRejectedValue(new Error('disque plein'))
      await afficher(FILS)
      await cliquer(partie('quete-principale'), 'Lancer')
      expect(boite.querySelector('[role="alert"]')?.textContent).toContain('disque plein')
      expect(envois).toEqual([])
      expect(ligne('quete-principale', 'Prix conseillé')?.dataset.etat).toBe('a-faire')
    })
  })

  it('un fil qui attend une réponse le dit, même sans rubrique pour l’annoncer', async () => {
    await afficher([fil('conv-3', { lastAssistantAsksUser: true })])
    const attente = [...boite.querySelectorAll('li')].filter((l) =>
      l.textContent?.includes('Répondre à sa question')
    )
    expect(attente).toHaveLength(1)
    expect(attente[0].textContent).toContain('à toi')
  })

  it('une lecture ratée le dit et se retente ; un stockage illisible ne casse rien', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    window.localStorage.setItem(CLE_CHOIX_DES_QUETES, '{"finies":3,"gardees":{"a":[1]}')
    lire.mockRejectedValueOnce(new Error('coupé'))
    await afficher()
    expect(boite.textContent).toContain('Quêtes illisibles')
    await cliquer(boite, 'Réessayer')
    await act(async () => vi.advanceTimersByTimeAsync(5_000))
    expect(partie('quete-principale')).not.toBeNull()
  })
})
