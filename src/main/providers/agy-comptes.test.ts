import { describe, expect, it, vi } from 'vitest'
import {
  ComptesAgy,
  COMPTE_AGY_PAR_DEFAUT,
  lireEmailDuJournalAgy,
  lireEtatComptesAgy,
  sonderIdentiteAgy,
  type DependancesComptesAgy,
  type EtatComptesAgy,
  type IdentiteAgy
} from './agy-comptes'
import {
  CIBLES_SESSION_AGY,
  type CibleSessionAgy,
  type CoffreAgy,
  type ProcessusAgy
} from './agy-coffre-windows'

const MAINTENANT = '2026-12-13T10:00:00.000Z'
/** L'entrée d'agy 1.5.32, et celle d'agy 1.5.30. */
const CIBLE_SESSION_AGY = 'gemini:antigravity'
const ANCIENNE_CIBLE = 'gemini:antigravity-unified'
const ENTREE_DEFAUT = 'autowin-agy:default'
const ENTREE_2 = 'autowin-agy:compte-2'

/**
 * Faux coffre : chaque entrée porte une étiquette OPAQUE (« session-A ») qui tient lieu de contenu.
 * Les tests suivent où chaque session va, sans qu'aucun secret ni le vrai coffre n'interviennent.
 */
class FauxCoffre implements CoffreAgy {
  readonly entrees = new Map<string, string>()
  readonly gestes: string[] = []
  private retour: ((revenue: boolean) => void) | undefined
  echecCopie: Error | undefined

  async copier(source: string, cible: string): Promise<'copie' | 'source-absente'> {
    this.gestes.push(`copier ${source} -> ${cible}`)
    if (this.echecCopie) throw this.echecCopie
    const contenu = this.entrees.get(source)
    if (contenu === undefined) return 'source-absente'
    this.poser(cible, contenu)
    return 'copie'
  }
  /** Comme le vrai coffre : parmi les entrées d'agy présentes, la dernière écrite. */
  async trouverSession(): Promise<CibleSessionAgy | undefined> {
    return [...this.entrees.keys()]
      .reverse()
      .find((nom): nom is CibleSessionAgy =>
        (CIBLES_SESSION_AGY as readonly string[]).includes(nom)
      )
  }
  async supprimer(cible: string): Promise<'supprimee' | 'absente'> {
    this.gestes.push(`supprimer ${cible}`)
    return this.entrees.delete(cible) ? 'supprimee' : 'absente'
  }
  /** Une `Map` garde la place d'une clé réécrite : on la retire d'abord, pour que l'ordre soit celui des écritures. */
  poser(cible: string, contenu: string): void {
    this.entrees.delete(cible)
    this.entrees.set(cible, contenu)
  }
  attendreSession(): Promise<boolean> {
    return new Promise((resolve) => {
      this.retour = resolve
    })
  }
  /** La fenêtre `agy login` se referme : la session `contenu` apparaît (ou pas). */
  finirConnexion(contenu?: string, cible: CibleSessionAgy = CIBLE_SESSION_AGY): void {
    if (contenu) this.poser(cible, contenu)
    this.retour?.(contenu !== undefined)
  }
}

interface Banc {
  comptes: ComptesAgy
  coffre: FauxCoffre
  ecrits: string[]
  lancerConnexion: ReturnType<typeof vi.fn>
  rechargerCatalogue: ReturnType<typeof vi.fn>
  signaux: ReturnType<typeof vi.fn>
  horloge: { maintenant: string }
  /** L'identité que rend `agy models` + journal, pour la session posée dans l'entrée d'agy. */
  identites: Map<string, IdentiteAgy>
  processus: ProcessusAgy[]
}

function banc(
  etat: EtatComptesAgy | string | undefined,
  entrees: Record<string, string>,
  options: Partial<DependancesComptesAgy> = {}
): Banc {
  const coffre = new FauxCoffre()
  for (const [cible, contenu] of Object.entries(entrees)) coffre.entrees.set(cible, contenu)
  const ecrits: string[] = []
  const horloge = { maintenant: MAINTENANT }
  const identites = new Map<string, IdentiteAgy>()
  const processus: ProcessusAgy[] = []
  const lancerConnexion = vi.fn()
  const rechargerCatalogue = vi.fn(async () => [])
  const signaux = vi.fn()
  const comptes = new ComptesAgy('agy-comptes.json', {
    coffre,
    processusAgy: async () => [...processus],
    sonderIdentite: async () => {
      const entree = await coffre.trouverSession()
      const session = entree && coffre.entrees.get(entree)
      return session ? identites.get(session) : undefined
    },
    lancerConnexion,
    rechargerCatalogue,
    lireFichier: () => {
      if (etat === undefined) throw new Error('ENOENT')
      return typeof etat === 'string' ? etat : JSON.stringify(etat)
    },
    ecrireFichier: (_chemin, donnees) => {
      ecrits.push(donnees)
    },
    maintenant: () => horloge.maintenant,
    ...options
  })
  comptes.onChange(signaux)
  return {
    comptes,
    coffre,
    ecrits,
    lancerConnexion,
    rechargerCatalogue,
    signaux,
    horloge,
    identites,
    processus
  }
}

const DEUX_COMPTES: EtatComptesAgy = {
  version: 1,
  actifId: 'default',
  comptes: [
    { id: 'default', email: 'gratuit@exemple.test', niveau: 'gratuit', ajouteLe: MAINTENANT },
    { id: 'compte-2', email: 'paye@exemple.test', niveau: 'payant', ajouteLe: MAINTENANT }
  ]
}

describe('lireEtatComptesAgy — état illisible réparé, jamais une exception', () => {
  it.each([
    ['rien', undefined],
    ['un texte', 'pas un état'],
    ['une autre version', { version: 2, actifId: 'default', comptes: [] }],
    ['des comptes qui ne sont pas une liste', { version: 1, actifId: 'default', comptes: {} }]
  ])('%s → le seul compte par défaut', (_cas, brut) => {
    expect(lireEtatComptesAgy(brut, MAINTENANT)).toEqual({
      version: 1,
      actifId: 'default',
      comptes: [{ id: 'default', ajouteLe: MAINTENANT }]
    })
  })

  it('écarte les fiches invalides ou en double, remet le compte par défaut, rabat un actif inconnu', () => {
    const etat = lireEtatComptesAgy(
      {
        version: 1,
        actifId: 'fantome',
        comptes: [
          null,
          { id: "x'; Remove-Item" },
          { id: 'compte-2', email: 'b@exemple.test', niveau: 'ultra', ajouteLe: MAINTENANT },
          { id: 'compte-2', email: 'doublon@exemple.test' }
        ],
        ajoutEnAttente: { depuis: 'hier', precedentId: 'compte-2' }
      },
      MAINTENANT
    )
    expect(etat).toEqual({
      version: 1,
      actifId: 'default',
      comptes: [
        { id: 'default', ajouteLe: MAINTENANT },
        { id: 'compte-2', email: 'b@exemple.test', ajouteLe: MAINTENANT }
      ]
    })
  })

  it('garde un ajout en attente bien formé (jumeau accepté du cas précédent)', () => {
    const etat = lireEtatComptesAgy(
      { ...DEUX_COMPTES, ajoutEnAttente: { depuis: MAINTENANT, precedentId: 'compte-2' } },
      MAINTENANT
    )
    expect(etat.ajoutEnAttente).toEqual({ depuis: MAINTENANT, precedentId: 'compte-2' })
  })

  it('un fichier illisible au démarrage donne le compte par défaut, actif', async () => {
    const { comptes } = banc('{ pas du json', {})
    expect(comptes.charge()).toEqual({
      activeId: 'default',
      accounts: [
        {
          id: 'default',
          displayName: 'Compte par défaut',
          tier: '',
          email: undefined,
          active: true
        }
      ],
      addPending: false
    })
  })
})

describe('ComptesAgy.basculer', () => {
  it("range d'abord la session active, puis recopie celle du compte voulu dans l'entrée d'agy", async () => {
    const b = banc(DEUX_COMPTES, { [CIBLE_SESSION_AGY]: 'session-A', [ENTREE_2]: 'session-B' })
    b.identites.set('session-A', { email: 'gratuit@exemple.test', niveau: 'gratuit' })
    b.identites.set('session-B', { email: 'paye@exemple.test', niveau: 'payant' })

    const charge = await b.comptes.basculer('compte-2')
    await b.comptes.inactif()

    expect(b.coffre.gestes).toEqual([
      `copier ${CIBLE_SESSION_AGY} -> ${ENTREE_DEFAUT}`,
      `copier ${ENTREE_2} -> ${CIBLE_SESSION_AGY}`
    ])
    expect(b.coffre.entrees.get(ENTREE_DEFAUT)).toBe('session-A')
    expect(b.coffre.entrees.get(CIBLE_SESSION_AGY)).toBe('session-B')
    expect(charge.activeId).toBe('compte-2')
    expect(charge.accounts.find((compte) => compte.active)?.tier).toBe('payant')
    expect(b.rechargerCatalogue).toHaveBeenCalledTimes(1)
    expect(b.signaux).toHaveBeenCalled()
    expect(JSON.parse(b.ecrits.at(-1) ?? '{}').actifId).toBe('compte-2')
  })

  it("ne range jamais une session étrangère dans l'entrée du compte noté actif", async () => {
    // « Se reconnecter » a branché un AUTRE compte (email inconnu) à la place du compte par défaut.
    const b = banc(DEUX_COMPTES, {
      [CIBLE_SESSION_AGY]: 'session-X',
      [ENTREE_DEFAUT]: 'session-A',
      [ENTREE_2]: 'session-B'
    })
    b.identites.set('session-X', { email: 'autre@exemple.test', niveau: 'gratuit' })

    const charge = await b.comptes.basculer('compte-2')

    expect(b.coffre.entrees.get(ENTREE_DEFAUT)).toBe('session-A')
    expect(b.coffre.entrees.get('autowin-agy:compte-3')).toBe('session-X')
    expect(charge.accounts.map((compte) => compte.email)).toContain('autre@exemple.test')
    expect(b.coffre.entrees.get(CIBLE_SESSION_AGY)).toBe('session-B')
  })

  it("refuse un compte dont la session rangée manque, sans toucher l'entrée d'agy", async () => {
    const b = banc(DEUX_COMPTES, { [CIBLE_SESSION_AGY]: 'session-A' })
    b.identites.set('session-A', { email: 'gratuit@exemple.test' })

    await expect(b.comptes.basculer('compte-2')).rejects.toThrow(/introuvable dans le coffre/)
    expect(b.coffre.entrees.get(CIBLE_SESSION_AGY)).toBe('session-A')
    expect(b.comptes.charge().activeId).toBe('default')
  })

  it('refuse un compte inconnu', async () => {
    const b = banc(DEUX_COMPTES, {})
    await expect(b.comptes.basculer('compte-9')).rejects.toThrow(/compte Gemini inconnu/)
  })
})

describe('ComptesAgy — refus pendant un tour agy', () => {
  it('refuse la bascule tant qu’un agy tourne, et ne touche à rien', async () => {
    const b = banc(DEUX_COMPTES, { [CIBLE_SESSION_AGY]: 'session-A', [ENTREE_2]: 'session-B' })
    b.processus.push({ pid: 4242, commande: 'acp' })

    await expect(b.comptes.basculer('compte-2')).rejects.toThrow(
      /Changement de compte Gemini refusé : Gemini \(agy\) travaille encore \(1 processus : acp\)/
    )
    expect(b.coffre.gestes).toEqual([])
    expect(b.coffre.entrees.get(CIBLE_SESSION_AGY)).toBe('session-A')
    expect(b.comptes.charge().activeId).toBe('default')
  })

  it("refuse aussi l'ajout, sans retirer la session active ni ouvrir de connexion", async () => {
    const b = banc(DEUX_COMPTES, { [CIBLE_SESSION_AGY]: 'session-A' })
    b.processus.push({ pid: 1, commande: 'acp' }, { pid: 2, commande: 'usage' })

    await expect(b.comptes.ajouter()).rejects.toThrow(/2 processus : acp, usage/)
    expect(b.coffre.entrees.get(CIBLE_SESSION_AGY)).toBe('session-A')
    expect(b.lancerConnexion).not.toHaveBeenCalled()
  })

  it('refuse quand les processus ne peuvent pas être lus (jamais une bascule à l’aveugle)', async () => {
    const b = banc(
      DEUX_COMPTES,
      { [CIBLE_SESSION_AGY]: 'session-A', [ENTREE_2]: 'session-B' },
      {
        processusAgy: async () => {
          throw new Error('délai dépassé')
        }
      }
    )
    await expect(b.comptes.basculer('compte-2')).rejects.toThrow(/impossible de vérifier/)
    expect(b.coffre.gestes).toEqual([])
  })
})

describe('ComptesAgy.ajouter', () => {
  it('range la session, la retire, ouvre agy login, puis crée la fiche du compte revenu', async () => {
    const b = banc(undefined, { [CIBLE_SESSION_AGY]: 'session-A' })
    b.identites.set('session-A', { email: 'gratuit@exemple.test', niveau: 'gratuit' })
    b.identites.set('session-C', { email: 'paye@exemple.test', niveau: 'payant' })

    const pendant = await b.comptes.ajouter()

    expect(b.coffre.gestes).toEqual([
      `copier ${CIBLE_SESSION_AGY} -> ${ENTREE_DEFAUT}`,
      ...CIBLES_SESSION_AGY.map((cible) => `supprimer ${cible}`)
    ])
    expect(b.coffre.entrees.get(ENTREE_DEFAUT)).toBe('session-A')
    expect(b.coffre.entrees.has(CIBLE_SESSION_AGY)).toBe(false)
    expect(b.lancerConnexion).toHaveBeenCalledTimes(1)
    expect(pendant.addPending).toBe(true)

    b.coffre.finirConnexion('session-C')
    await vi.waitFor(() => expect(b.comptes.charge().addPending).toBe(false))
    await b.comptes.inactif()

    const apres = b.comptes.charge()
    expect(apres.activeId).toBe('compte-2')
    expect(apres.accounts).toEqual([
      {
        id: 'default',
        displayName: 'gratuit@exemple.test',
        tier: 'gratuit',
        email: 'gratuit@exemple.test',
        active: false
      },
      {
        id: 'compte-2',
        displayName: 'paye@exemple.test',
        tier: 'payant',
        email: 'paye@exemple.test',
        active: true
      }
    ])
    expect(b.coffre.entrees.get(ENTREE_2)).toBe('session-C')
    expect(b.rechargerCatalogue).toHaveBeenCalledTimes(1)
  })

  it("n'efface rien si la sauvegarde échoue", async () => {
    const b = banc(undefined, { [CIBLE_SESSION_AGY]: 'session-A' })
    b.coffre.echecCopie = new Error('coffre Windows (Copier) en échec')

    await expect(b.comptes.ajouter()).rejects.toThrow(/Copier/)
    expect(b.coffre.entrees.get(CIBLE_SESSION_AGY)).toBe('session-A')
    expect(b.coffre.gestes.some((geste) => geste.startsWith('supprimer'))).toBe(false)
    expect(b.lancerConnexion).not.toHaveBeenCalled()
    expect(b.comptes.charge().addPending).toBe(false)
  })

  it("n'efface rien si l'état des comptes ne peut pas être écrit", async () => {
    const b = banc(
      undefined,
      { [CIBLE_SESSION_AGY]: 'session-A' },
      {
        ecrireFichier: () => {
          throw new Error('disque plein')
        }
      }
    )
    await expect(b.comptes.ajouter()).rejects.toThrow(/disque plein/)
    expect(b.coffre.entrees.get(CIBLE_SESSION_AGY)).toBe('session-A')
    expect(b.lancerConnexion).not.toHaveBeenCalled()
  })

  it('rend la session d’avant quand la connexion est abandonnée', async () => {
    const b = banc(undefined, { [CIBLE_SESSION_AGY]: 'session-A' })
    await b.comptes.ajouter()

    b.horloge.maintenant = '2026-12-13T10:20:00.000Z'
    b.coffre.finirConnexion()
    await vi.waitFor(() => expect(b.comptes.charge().addPending).toBe(false))

    expect(b.coffre.entrees.get(CIBLE_SESSION_AGY)).toBe('session-A')
    expect(b.comptes.charge().activeId).toBe('default')
    expect(b.comptes.charge().accounts).toHaveLength(1)
  })

  it("retrouve la fiche d'un compte déjà connu au lieu d'en créer une seconde", async () => {
    const b = banc(DEUX_COMPTES, { [CIBLE_SESSION_AGY]: 'session-A', [ENTREE_2]: 'ancienne-B' })
    b.identites.set('session-A', { email: 'gratuit@exemple.test' })
    b.identites.set('session-B2', { email: 'PAYE@exemple.test', niveau: 'payant' })
    await b.comptes.ajouter()

    b.coffre.finirConnexion('session-B2')
    await vi.waitFor(() => expect(b.comptes.charge().addPending).toBe(false))

    expect(b.comptes.charge().accounts.map((compte) => compte.id)).toEqual(['default', 'compte-2'])
    expect(b.comptes.charge().activeId).toBe('compte-2')
    expect(b.coffre.entrees.get(ENTREE_2)).toBe('session-B2')
  })

  it('un second clic pendant la connexion rouvre la fenêtre sans rien ranger', async () => {
    const b = banc(undefined, { [CIBLE_SESSION_AGY]: 'session-A' })
    await b.comptes.ajouter()
    const gestes = b.coffre.gestes.length

    await b.comptes.ajouter()

    expect(b.lancerConnexion).toHaveBeenCalledTimes(2)
    expect(b.coffre.gestes).toHaveLength(gestes)
  })
})

describe("ComptesAgy — agy range sa session sous un nom qui change d'une version à l'autre", () => {
  it.each(CIBLES_SESSION_AGY)(
    "ajoute un compte quand agy écrit dans %s : l'ancien est rangé, le nouveau reçoit sa fiche",
    async (cible) => {
      const b = banc(undefined, { [cible]: 'session-A' })
      b.identites.set('session-A', { email: 'gratuit@exemple.test', niveau: 'gratuit' })
      b.identites.set('session-C', { email: 'paye@exemple.test', niveau: 'payant' })

      await b.comptes.ajouter()
      expect(b.coffre.entrees.get(ENTREE_DEFAUT)).toBe('session-A')
      expect(b.coffre.entrees.has(cible)).toBe(false)

      b.coffre.finirConnexion('session-C', cible)
      await vi.waitFor(() => expect(b.comptes.charge().addPending).toBe(false))
      expect(b.comptes.charge().accounts.map((compte) => compte.email)).toEqual([
        'gratuit@exemple.test',
        'paye@exemple.test'
      ])
      expect(b.coffre.entrees.get(ENTREE_2)).toBe('session-C')
    }
  )

  it.each(CIBLES_SESSION_AGY)(
    "rend la session dans %s, l'entrée où agy la lisait, pour une bascule comme pour un abandon",
    async (cible) => {
      const bascule = banc(DEUX_COMPTES, { [cible]: 'session-A', [ENTREE_2]: 'session-B' })
      bascule.identites.set('session-A', { email: 'gratuit@exemple.test' })
      await bascule.comptes.basculer('compte-2')
      expect(bascule.coffre.entrees.get(cible)).toBe('session-B')

      const abandon = banc(undefined, { [cible]: 'session-A' })
      await abandon.comptes.ajouter()
      // L'app a pu redémarrer entre-temps : l'entrée à rendre se relit dans l'état écrit.
      const repris = banc(abandon.ecrits.at(-1), { [ENTREE_DEFAUT]: 'session-A' })
      repris.horloge.maintenant = '2026-12-13T10:20:00.000Z'
      await repris.comptes.lister()
      expect(repris.coffre.entrees.get(cible)).toBe('session-A')
      expect(repris.coffre.entrees.size).toBe(2)
    }
  )

  it("range la session la plus récente quand les deux entrées existent, et n'en laisse aucune", async () => {
    const b = banc(undefined, {
      [ANCIENNE_CIBLE]: 'session-vieille',
      [CIBLE_SESSION_AGY]: 'session-A'
    })
    await b.comptes.ajouter()
    expect(b.coffre.entrees.get(ENTREE_DEFAUT)).toBe('session-A')
    // Une entrée oubliée passerait aussitôt pour le compte ajouté.
    expect([...b.coffre.entrees.keys()]).toEqual([ENTREE_DEFAUT])
  })

  it('refuse un ajout quand agy est connecté mais que sa session est introuvable (nom inconnu)', async () => {
    const b = banc(
      undefined,
      { 'gemini:nom-d-une-version-future': 'session-A' },
      { sonderIdentite: async () => ({ email: 'gratuit@exemple.test' }) }
    )
    await expect(b.comptes.ajouter()).rejects.toThrow(
      /gratuit@exemple\.test[\s\S]*introuvable dans le coffre Windows/
    )
    // Ouvrir la connexion ici ferait écraser par le nouveau compte la seule session de l'ancien.
    expect(b.lancerConnexion).not.toHaveBeenCalled()
    expect(b.comptes.charge().addPending).toBe(false)
  })
})

describe('ComptesAgy.retirer', () => {
  it("supprime la seule entrée du compte retiré, jamais celle qu'agy lit", async () => {
    const b = banc(DEUX_COMPTES, { [CIBLE_SESSION_AGY]: 'session-A', [ENTREE_2]: 'session-B' })

    const charge = await b.comptes.retirer('compte-2')

    expect(b.coffre.gestes).toEqual([`supprimer ${ENTREE_2}`])
    expect(b.coffre.entrees.get(CIBLE_SESSION_AGY)).toBe('session-A')
    expect(charge.accounts.map((compte) => compte.id)).toEqual(['default'])
  })

  it('refuse le compte actif et le compte par défaut', async () => {
    const b = banc({ ...DEUX_COMPTES, actifId: 'compte-2' }, { [CIBLE_SESSION_AGY]: 'session-B' })

    await expect(b.comptes.retirer('compte-2')).rejects.toThrow(/compte Gemini actif/)
    await expect(b.comptes.retirer(COMPTE_AGY_PAR_DEFAUT)).rejects.toThrow(/par défaut/)
    expect(b.coffre.gestes).toEqual([])
  })
})

describe('ComptesAgy.lister', () => {
  it("lit l'identité du compte actif quand elle manque, une fois", async () => {
    const b = banc(undefined, { [CIBLE_SESSION_AGY]: 'session-A' })
    b.identites.set('session-A', { email: 'gratuit@exemple.test', niveau: 'gratuit' })
    const sonde = vi.spyOn(b.identites, 'get')

    const charge = await b.comptes.lister()
    await b.comptes.lister()

    expect(charge.accounts[0]).toMatchObject({ email: 'gratuit@exemple.test', tier: 'gratuit' })
    expect(sonde).toHaveBeenCalledTimes(1)
    expect(b.coffre.gestes).toEqual([])
  })
})

describe("sonderIdentiteAgy — `agy models` puis le journal qu'il vient d'écrire", () => {
  const SORTIE_PAYANTE = [
    'Fetching available models...',
    'gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)',
    'gemini-4-neon-high\tGemini 4 Neon (High)'
  ].join('\n')

  it('rend le niveau et l’email du lancement', async () => {
    const identite = await sonderIdentiteAgy({
      bin: () => 'agy.exe',
      executer: async () => ({ stdout: SORTIE_PAYANTE, stderr: '' }),
      lireJournal: async () => ({
        texte:
          'I1213 server_oauth.go:314] applyAuthResult: email=paye@exemple.test, authMethod=consumer',
        modifieLe: 10_000
      }),
      maintenant: () => 10_000
    })
    expect(identite).toEqual({ email: 'paye@exemple.test', niveau: 'payant' })
  })

  it("ne croit pas un journal plus ancien que la sonde (compte d'avant une bascule)", async () => {
    const identite = await sonderIdentiteAgy({
      bin: () => 'agy.exe',
      executer: async () => ({ stdout: SORTIE_PAYANTE, stderr: '' }),
      lireJournal: async () => ({
        texte: 'applyAuthResult: email=ancien@exemple.test,',
        modifieLe: 1_000
      }),
      maintenant: () => 10_000
    })
    expect(identite).toEqual({ niveau: 'payant' })
  })

  it('rend undefined quand agy échoue ou manque', async () => {
    await expect(
      sonderIdentiteAgy({
        bin: () => 'agy.exe',
        executer: async () => {
          throw new Error('Please sign in')
        }
      })
    ).resolves.toBeUndefined()
    await expect(sonderIdentiteAgy({ bin: () => undefined })).resolves.toBeUndefined()
  })

  it('lit la DERNIÈRE identité appliquée du journal', () => {
    expect(
      lireEmailDuJournalAgy(
        'applyAuthResult: email=a@exemple.test, x\napplyAuthResult: email=b@exemple.test, y'
      )
    ).toBe('b@exemple.test')
    expect(lireEmailDuJournalAgy('applyAuthResult: email=, authMethod=')).toBeUndefined()
  })
})
