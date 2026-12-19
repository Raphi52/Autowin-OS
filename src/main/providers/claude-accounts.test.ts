import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import {
  ClaudeAccountsStore,
  DEFAULT_ACCOUNT_ID,
  accountDisplayName,
  accountEnv,
  compteRetenuDuFil,
  describeAccounts,
  parseIdentity,
  parseState
} from './claude-accounts'

function makeStore(initial?: string): {
  store: ClaudeAccountsStore
  written: () => string | undefined
  dirs: string[]
  removed: string[]
} {
  let file = initial
  const dirs: string[] = []
  const removed: string[] = []
  const store = new ClaudeAccountsStore('C:/state/accounts.json', 'C:/state/accounts', {
    readFile: () => {
      if (file === undefined) throw new Error('ENOENT')
      return file
    },
    writeFile: (_path, data) => {
      file = data
    },
    makeDir: (path) => void dirs.push(path),
    removeDir: (path) => void removed.push(path),
    now: () => '2026-08-06T00:00:00.000Z'
  })
  return { store, written: () => file, dirs, removed }
}

describe('ClaudeAccountsStore', () => {
  it('démarre sur le compte par défaut, qui n’injecte AUCUN env', () => {
    const { store } = makeStore()
    expect(store.active().id).toBe(DEFAULT_ACCOUNT_ID)
    // Le cœur de la non-régression : sans second compte, le spawn est identique à avant.
    expect(store.env()).toEqual({})
  })

  it('bascule vers un compte ajouté et injecte SON dossier', async () => {
    const { store, dirs } = makeStore()
    const added = await store.add('perso')
    expect(dirs).toContain(added.dir)
    store.switchTo(added.id)
    expect(store.env()).toEqual({ CLAUDE_CONFIG_DIR: added.dir })
  })

  it('revient au défaut, et l’env redevient vide', async () => {
    const { store } = makeStore()
    const added = await store.add()
    store.switchTo(added.id)
    store.switchTo(DEFAULT_ACCOUNT_ID)
    expect(store.env()).toEqual({})
  })

  it('persiste la bascule', async () => {
    const { store, written } = makeStore()
    const added = await store.add()
    store.switchTo(added.id)
    const reloaded = parseState(JSON.parse(written()!), 'now')
    expect(reloaded.activeId).toBe(added.id)
  })

  it('refuse de basculer vers un compte inconnu plutôt que de retomber en silence', () => {
    const { store } = makeStore()
    expect(() => store.switchTo('fantome')).toThrow(/inconnu/)
    expect(store.active().id).toBe(DEFAULT_ACCOUNT_ID)
  })

  it('interdit de supprimer le compte par défaut', () => {
    const { store } = makeStore()
    expect(() => store.remove(DEFAULT_ACCOUNT_ID)).toThrow(/défaut/)
  })

  it('supprimer le compte ACTIF rebascule sur le défaut au lieu de laisser un état sans sortie', async () => {
    const { store, removed } = makeStore()
    const added = await store.add()
    store.switchTo(added.id)
    store.remove(added.id)
    expect(store.active().id).toBe(DEFAULT_ACCOUNT_ID)
    expect(store.env()).toEqual({})
    expect(removed).toContain(added.dir)
  })

  it('donne des ids distincts à des comptes successifs', async () => {
    const { store } = makeStore()
    expect((await store.add()).id).not.toBe((await store.add()).id)
  })

  it('enregistre l’identité observée et l’utilise comme nom affiché', async () => {
    const { store } = makeStore()
    const added = await store.add()
    store.setIdentity(added.id, { email: 'autre@example.com', subscriptionType: 'max' })
    const account = store.find(added.id)!
    expect(accountDisplayName(account)).toBe('autre@example.com')
    expect(account.subscriptionType).toBe('max')
  })

  it('efface l’identité quand la sonde dit « non connecté » (pas de puce qui ment)', async () => {
    const { store } = makeStore()
    const added = await store.add()
    store.setIdentity(added.id, { email: 'x@y.fr', subscriptionType: 'team' })
    store.setIdentity(added.id, undefined)
    const account = store.find(added.id)!
    expect(account.email).toBeUndefined()
    expect(account.subscriptionType).toBeUndefined()
  })

  it('garde la marque « autre personne » à la relecture et à la sonde d’identité, et la retire sans trace', async () => {
    const { store, written } = makeStore()
    const added = await store.add()
    store.marquerAutrePersonne(added.id, true)
    store.setIdentity(added.id, { email: 'collegue@example.com', orgName: 'Équipe' })
    const relu = () =>
      parseState(JSON.parse(written()!), 'now').accounts.find((a) => a.id === added.id)!
    expect(relu().autrePersonne).toBe(true)
    expect(relu().email).toBe('collegue@example.com')
    store.marquerAutrePersonne(added.id, false)
    expect(relu()).not.toHaveProperty('autrePersonne')
    expect(() => store.marquerAutrePersonne('fantome', true)).toThrow(/inconnu/)
  })
})

describe('parseState — un état abîmé ne doit jamais casser un appel Claude', () => {
  it('retombe sur le défaut si le JSON n’a pas la bonne forme', () => {
    for (const raw of [null, 42, 'texte', {}, { version: 99 }, { version: 1, accounts: 'x' }]) {
      expect(parseState(raw, 'now').activeId).toBe(DEFAULT_ACCOUNT_ID)
    }
  })

  it('réinjecte le compte par défaut s’il a disparu du fichier', () => {
    const state = parseState(
      { version: 1, activeId: 'compte-2', accounts: [{ id: 'compte-2', addedAt: 'x' }] },
      'now'
    )
    expect(state.accounts.some((account) => account.id === DEFAULT_ACCOUNT_ID)).toBe(true)
    expect(state.activeId).toBe('compte-2')
  })

  it('ignore un activeId qui ne désigne aucun compte', () => {
    const state = parseState(
      { version: 1, activeId: 'disparu', accounts: [{ id: DEFAULT_ACCOUNT_ID, addedAt: 'x' }] },
      'now'
    )
    expect(state.activeId).toBe(DEFAULT_ACCOUNT_ID)
  })
})

describe('accountEnv', () => {
  it('n’injecte rien sans dossier — y compris pour un compte non défaut sans dir', () => {
    expect(accountEnv(undefined)).toEqual({})
    expect(accountEnv({ id: 'x', addedAt: 'x' })).toEqual({})
  })

  it('injecte CLAUDE_CONFIG_DIR quand le compte a un dossier', () => {
    expect(accountEnv({ id: 'x', dir: 'C:/a', addedAt: 'x' })).toEqual({
      CLAUDE_CONFIG_DIR: 'C:/a'
    })
  })
})

describe('describeAccounts — deux comptes, MÊME email, niveaux différents', () => {
  const base = { addedAt: 'x' }
  const sameMail = [
    { ...base, id: 'default', email: 'prenom.nom@example.com', subscriptionType: 'team' },
    { ...base, id: 'compte-2', email: 'prenom.nom@example.com', subscriptionType: 'max' }
  ]

  it('les distingue par le NIVEAU, sans alourdir le nom', () => {
    const described = describeAccounts(sameMail, 'default')
    // Le nom reste l'email pour les deux : c'est la pastille de niveau qui tranche.
    expect(described.map((account) => account.displayName)).toEqual([
      'prenom.nom@example.com',
      'prenom.nom@example.com'
    ])
    expect(described.map((account) => account.tier)).toEqual(['team', 'max'])
    // Et le couple (nom, niveau) est bien unique — c'est ce qui rend les puces utilisables.
    const keys = described.map((account) => `${account.displayName}|${account.tier}`)
    expect(new Set(keys).size).toBe(2)
  })

  it('marque l’actif', () => {
    expect(describeAccounts(sameMail, 'compte-2').map((a) => a.active)).toEqual([false, true])
  })

  it('va plus loin quand email ET niveau sont identiques : l’organisation tranche', () => {
    const described = describeAccounts(
      [
        { ...base, id: 'default', email: 'a@b.fr', subscriptionType: 'team', orgName: 'Acme' },
        { ...base, id: 'compte-2', email: 'a@b.fr', subscriptionType: 'team', orgName: 'Perso' }
      ],
      'default'
    )
    expect(described.map((account) => account.displayName)).toEqual([
      'a@b.fr (Acme)',
      'a@b.fr (Perso)'
    ])
  })

  it('en dernier recours, l’id — jamais deux puces au texte identique', () => {
    const described = describeAccounts(
      [
        { ...base, id: 'default', email: 'a@b.fr' },
        { ...base, id: 'compte-2', email: 'a@b.fr' }
      ],
      'default'
    )
    expect(new Set(described.map((account) => account.displayName)).size).toBe(2)
  })

  it('n’ajoute AUCUN suffixe quand les comptes sont déjà distincts', () => {
    const described = describeAccounts(
      [
        { ...base, id: 'default', email: 'pro@example.com', subscriptionType: 'team' },
        { ...base, id: 'compte-2', email: 'perso@gmail.com', subscriptionType: 'max' }
      ],
      'default'
    )
    expect(described.map((account) => account.displayName)).toEqual([
      'pro@example.com',
      'perso@gmail.com'
    ])
  })
})

describe('parseIdentity', () => {
  it('lit email, organisation et niveau d’une sortie réelle de `claude auth status`', () => {
    expect(
      parseIdentity(
        JSON.stringify({
          loggedIn: true,
          authMethod: 'claude.ai',
          email: 'prenom.nom@example.com',
          orgId: '1b869168',
          orgName: 'Acme',
          subscriptionType: 'team'
        })
      )
    ).toEqual({
      email: 'prenom.nom@example.com',
      orgName: 'Acme',
      subscriptionType: 'team'
    })
  })

  it('rend undefined quand le compte n’est pas connecté', () => {
    expect(parseIdentity(JSON.stringify({ loggedIn: false, authMethod: 'none' }))).toBeUndefined()
  })

  it('rend undefined sur une sortie illisible plutôt que d’inventer', () => {
    for (const raw of ['', 'pas du json', '{"loggedIn":"oui"}']) {
      expect(parseIdentity(raw)).toBeUndefined()
    }
  })
})

describe('persistance — un compte non écrit est un compte perdu', () => {
  function storeWithFailingWrite(): ClaudeAccountsStore {
    return new ClaudeAccountsStore('C:/state/accounts.json', 'C:/state/accounts', {
      readFile: () => {
        throw new Error('ENOENT')
      },
      writeFile: () => {
        throw new Error('EACCES: permission denied')
      },
      makeDir: () => undefined,
      removeDir: () => undefined,
      now: () => '2026-08-06T00:00:00.000Z'
    })
  }

  it('ADD échoue bruyamment quand l’état ne peut pas être écrit', async () => {
    // Vécu le 2026-08-07 : le compte apparaissait dans l’UI puis disparaissait a chaque
    // redemarrage, sans aucun signal — parce que l’echec d’ecriture etait avale en silence.
    const store = storeWithFailingWrite()
    await expect(store.add()).rejects.toThrow(/EACCES/)
  })

  it('l’echec d’ecriture est EXPOSE, jamais avale', async () => {
    const store = storeWithFailingWrite()
    // l’erreur est attendue ; ce qui compte ici c’est la trace laissee.
    await store.add().catch(() => undefined)
    expect(store.persistError).toMatch(/EACCES/)
  })

  it('une BASCULE reste fail-open (ne casse pas l’appel en cours) mais trace l’echec', () => {
    const store = storeWithFailingWrite()
    expect(() => store.switchTo(DEFAULT_ACCOUNT_ID)).not.toThrow()
    expect(store.persistError).toMatch(/EACCES/)
  })
})

describe('relocation du userData — le dossier d’un compte suit la racine courante', () => {
  // Vecu le 2026-08-07 : le passage au stockage PORTABLE a deplace le userData dans le depot,
  // mais `dir` etait fige en ABSOLU dans l’etat -> le compte pointait encore sur l’ancien
  // %APPDATA%, hors du nouveau userData. Un chemin absolu persiste ne survit pas a un demenagement.
  const stale = JSON.stringify({
    version: 1,
    activeId: 'compte-2',
    accounts: [
      { id: 'default', addedAt: '2026-08-06T00:00:00.000Z' },
      {
        id: 'compte-2',
        dir: 'C:/ancien-emplacement/autowin-os/claude-accounts/compte-2',
        addedAt: '2026-08-06T00:00:00.000Z'
      }
    ]
  })

  function storeAt(root: string): ClaudeAccountsStore {
    return new ClaudeAccountsStore('C:/nouveau/accounts.json', root, {
      readFile: () => stale,
      writeFile: () => undefined,
      makeDir: () => undefined,
      removeDir: () => undefined,
      now: () => '2026-08-06T00:00:00.000Z'
    })
  }

  it('re-enracine le dossier du compte sur la racine COURANTE', () => {
    const store = storeAt('C:/nouveau/claude-accounts')
    const account = store.current().accounts.find((it) => it.id === 'compte-2')
    expect(account?.dir).toBe(join('C:/nouveau/claude-accounts', 'compte-2'))
  })

  it('l’env injecte au spawn pointe sur la racine COURANTE, pas l’ancienne', () => {
    const store = storeAt('C:/nouveau/claude-accounts')
    expect(store.env().CLAUDE_CONFIG_DIR).toBe(join('C:/nouveau/claude-accounts', 'compte-2'))
    expect(store.env().CLAUDE_CONFIG_DIR).not.toContain('ancien-emplacement')
  })

  it('le compte par defaut n’acquiert JAMAIS de dossier (non-regression)', () => {
    const store = storeAt('C:/nouveau/claude-accounts')
    const def = store.current().accounts.find((it) => it.id === 'default')
    expect(def?.dir).toBeUndefined()
  })
})

describe('ClaudeAccountsStore.onActiveChange', () => {
  it('previent a chaque changement du compte actif, et seulement alors', async () => {
    const files = new Map<string, string>()
    const store = new ClaudeAccountsStore('/s/state.json', '/s/accounts', {
      readFile: (p) => {
        const v = files.get(p)
        if (v === undefined) throw new Error('absent')
        return v
      },
      writeFile: (p, d) => void files.set(p, d),
      makeDir: () => undefined,
      removeDir: () => undefined
    })
    const second = await store.add('B')
    const vus: string[] = []
    store.onActiveChange((id) => vus.push(id))
    store.switchTo(second.id)
    store.switchTo(second.id)
    store.switchTo(DEFAULT_ACCOUNT_ID)
    await store.add('C')
    expect(vus).toEqual([second.id, 'default'])
  })
})

describe('compteRetenuDuFil — un plan tourne sur le compte de son fil chef', () => {
  // Les fils réels de l'incident : le chef épinglé sur le compte pro, un lot créé sans choix.
  const choix: Record<string, string> = { 'conv-2206': DEFAULT_ACCOUNT_ID, 'conv-2216': 'compte-3' }
  const compteChoisi = (fil: string): string | undefined => choix[fil]
  const chefs: Record<string, string> = { 'conv-2211': 'conv-2206', 'conv-2225': 'conv-2206' }
  const chefDuLot = (fil: string): string | undefined => chefs[fil]

  it('un lot sans compte propre suit celui de son chef, pas le compte de l’application', () => {
    expect(compteRetenuDuFil('conv-2211', compteChoisi, chefDuLot)).toBe(DEFAULT_ACCOUNT_ID)
  })

  it('un lot qui a choisi son propre compte le garde', () => {
    const avecChoixDuLot = (fil: string): string | undefined =>
      fil === 'conv-2225' ? 'compte-3' : compteChoisi(fil)
    expect(compteRetenuDuFil('conv-2225', avecChoixDuLot, chefDuLot)).toBe('compte-3')
  })

  it('un fil hors plan garde son choix, ou rien (il suit alors le compte de l’application)', () => {
    expect(compteRetenuDuFil('conv-2216', compteChoisi, chefDuLot)).toBe('compte-3')
    expect(compteRetenuDuFil('conv-9999', compteChoisi, chefDuLot)).toBeUndefined()
  })

  it('un chef sans compte choisi ne force rien sur ses lots', () => {
    const sansChoix = (): string | undefined => undefined
    expect(compteRetenuDuFil('conv-2211', sansChoix, chefDuLot)).toBeUndefined()
  })
})
