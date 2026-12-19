import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelQuotaWindow } from '../../shared/model-quotas'
import { describeAccounts, type ClaudeAccount } from '../providers/claude-accounts'
import type { MesureDeCompte } from './model-quotas'
import {
  configureReleveDesComptes,
  releverLesComptes,
  resetReleveDesComptesForTests,
  type MagasinsDeComptes,
  type SondesDeCompte
} from './quota-des-comptes'

const DEPART = Date.parse('2026-12-16T12:00:00Z')
const jamais = (): Promise<never> => new Promise(() => undefined)

function fenetre(usedPercent: number, resetsAt?: string): ModelQuotaWindow {
  return {
    id: 'five-hour',
    label: '5 h',
    usedPercent,
    remainingPercent: 100 - usedPercent,
    resetsAt
  }
}

function mesure(usedPercent: number): MesureDeCompte {
  return { fenetres: [fenetre(usedPercent)], mesureLe: DEPART }
}

function compte(id: string, email: string, orgName?: string): ClaudeAccount {
  return { id, email, orgName, addedAt: '', dir: id === 'default' ? undefined : `D:/comptes/${id}` }
}

function magasin(...accounts: ClaudeAccount[]): MagasinsDeComptes['claude'] {
  return { decrire: () => describeAccounts(accounts, accounts[0]?.id ?? 'default') }
}

function gemini(...emails: string[]): MagasinsDeComptes['agy'] {
  return {
    charge: () => ({
      activeId: emails[0] ?? '',
      accounts: emails.map((email, rang) => ({
        id: email.split('@')[0],
        displayName: email,
        tier: '',
        email,
        active: rang === 0
      })),
      addPending: false
    })
  }
}

/** Les comptes du critère : quatre Claude, un ChatGPT, deux Gemini. */
const SEPT_COMPTES: MagasinsDeComptes = {
  claude: magasin(
    compte('default', 'a@exemple.fr', 'Atelier'),
    compte('compte-2', 'b@exemple.fr', 'Atelier'),
    compte('compte-3', 'c@exemple.fr'),
    compte('compte-4', 'd@exemple.fr', 'Bureau')
  ),
  codex: magasin(compte('default', 'e@exemple.fr', 'Espace')),
  agy: gemini('f@exemple.fr', 'g@exemple.fr')
}

type SondesEspionnees = {
  [cle in keyof SondesDeCompte]: ReturnType<typeof vi.fn> & SondesDeCompte[cle]
}

function sondes(remplacements: Partial<SondesDeCompte> = {}): SondesEspionnees {
  const base: SondesDeCompte = {
    claudeConnecte: async () => true,
    codexConnecte: async () => true,
    agyInstalle: () => true,
    claude: async (dossier) => mesure(Number(dossier?.slice(-1) ?? 1) * 10),
    codex: async () => mesure(50),
    agy: async () => mesure(60),
    ...remplacements
  }
  return Object.fromEntries(
    Object.entries(base).map(([cle, sonde]) => [cle, vi.fn(sonde as () => unknown)])
  ) as SondesEspionnees
}

let journal: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  vi.useFakeTimers({ now: DEPART })
  journal = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

afterEach(() => {
  expect(vi.getTimerCount()).toBe(0)
  vi.useRealTimers()
  vi.restoreAllMocks()
  resetReleveDesComptesForTests()
})

const ditAuJournal = (): string[] => journal.mock.calls.map((ligne) => ligne.join(' '))

describe('releverLesComptes', () => {
  it('relève les quatre comptes Claude, le ChatGPT et les deux Gemini, chacun avec SA mesure', async () => {
    const espions = sondes()
    const comptes = await releverLesComptes({ magasins: SEPT_COMPTES, sondes: espions })

    const mesureLe = DEPART
    expect(comptes).toEqual([
      {
        fournisseur: 'claude',
        compte: 'default',
        nom: 'a@exemple.fr',
        organisation: 'Atelier',
        fenetres: [fenetre(10)],
        mesureLe
      },
      {
        fournisseur: 'claude',
        compte: 'compte-2',
        nom: 'b@exemple.fr',
        organisation: 'Atelier',
        fenetres: [fenetre(20)],
        mesureLe
      },
      {
        fournisseur: 'claude',
        compte: 'compte-3',
        nom: 'c@exemple.fr',
        fenetres: [fenetre(30)],
        mesureLe
      },
      {
        fournisseur: 'claude',
        compte: 'compte-4',
        nom: 'd@exemple.fr',
        organisation: 'Bureau',
        fenetres: [fenetre(40)],
        mesureLe
      },
      {
        fournisseur: 'codex',
        compte: 'default',
        nom: 'e@exemple.fr',
        organisation: 'Espace',
        fenetres: [fenetre(50)],
        mesureLe
      },
      { fournisseur: 'agy', compte: 'f', nom: 'f@exemple.fr', fenetres: [fenetre(60)], mesureLe },
      // agy n'a qu'une session : un compte rangé ne se mesure pas, il reste listé.
      { fournisseur: 'agy', compte: 'g', nom: 'g@exemple.fr' }
    ])
    expect(espions.agy).toHaveBeenCalledTimes(1)
    expect(ditAuJournal()).toEqual([])
  })

  it('ne sonde chaque compte qu’une fois par minute, appels simultanés compris', async () => {
    const espions = sondes({
      codex: async () => {
        throw new Error('CLI muet')
      }
    })
    const relever = (): ReturnType<typeof releverLesComptes> =>
      releverLesComptes({ magasins: SEPT_COMPTES, sondes: espions })
    const appels = (): number[] =>
      [espions.claude, espions.codex, espions.agy].map((espion) => espion.mock.calls.length)

    const [premier, jumeau] = await Promise.all([relever(), relever()])
    expect(jumeau).toEqual(premier)
    vi.setSystemTime(DEPART + 59_999)
    expect(await relever()).toEqual(premier)
    // Un échec compte comme une sonde : le compte en panne n'est ni resondé ni redit dans la minute.
    expect(appels()).toEqual([4, 1, 1])
    expect(ditAuJournal()).toHaveLength(1)

    vi.setSystemTime(DEPART + 60_000)
    await relever()
    expect(appels()).toEqual([8, 2, 2])
  })

  it('rend la main à 4 s quand une sonde ne répond pas, avec la mesure des autres', async () => {
    const espions = sondes({ claude: async (d) => (d?.endsWith('2') ? jamais() : mesure(5)) })
    let rendu: Awaited<ReturnType<typeof releverLesComptes>> | undefined
    void releverLesComptes({ magasins: SEPT_COMPTES, sondes: espions }).then((r) => (rendu = r))

    await vi.advanceTimersByTimeAsync(3_999)
    expect(rendu).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(rendu).toHaveLength(7)
    expect(rendu?.filter((c) => !c.fenetres).map((c) => c.compte)).toEqual(['compte-2', 'g'])
    expect(ditAuJournal()).toEqual([
      '[quotas] claude/compte-2 relevé sans mesure — pas de réponse en 4 s'
    ])

    // Elle ne retient pas une seconde fois l'appel suivant.
    const suivant = releverLesComptes({ magasins: SEPT_COMPTES, sondes: espions })
    await vi.advanceTimersByTimeAsync(0)
    await expect(Promise.race([suivant, Promise.resolve('en attente')])).resolves.toHaveLength(7)
  })

  it('sert au relevé suivant une mesure arrivée après le plafond, sans resonder', async () => {
    const espions = sondes({
      agy: () => new Promise((regler) => setTimeout(() => regler(mesure(60)), 5_000))
    })
    const relever = (): ReturnType<typeof releverLesComptes> =>
      releverLesComptes({ magasins: SEPT_COMPTES, sondes: espions })
    const premier = relever()
    await vi.advanceTimersByTimeAsync(5_000)
    expect((await premier).find((c) => c.compte === 'f')?.fenetres).toBeUndefined()
    expect((await relever()).find((c) => c.compte === 'f')?.fenetres).toEqual([fenetre(60)])
    expect(espions.agy).toHaveBeenCalledTimes(1)
  })

  it('le plafond couvre aussi une liste de comptes qui ne vient pas', async () => {
    const releve = releverLesComptes({
      magasins: SEPT_COMPTES,
      sondes: sondes({ codexConnecte: jamais })
    })
    await vi.advanceTimersByTimeAsync(4_000)
    await expect(releve).resolves.toEqual([])
    expect(ditAuJournal()).toEqual(['[quotas] liste des comptes illisible en 4 s'])
  })

  it('rend sans mesure un compte en panne, et le dit sans citer son adresse', async () => {
    const comptes = await releverLesComptes({
      magasins: SEPT_COMPTES,
      sondes: sondes({
        claude: async (dossier) => {
          if (dossier?.endsWith('3')) throw new Error('Claude /usage HTTP 500')
          return mesure(10)
        },
        // Une exception synchrone est une panne comme une autre.
        codex: () => {
          throw new Error('codex introuvable')
        }
      })
    })
    expect(comptes).toHaveLength(7)
    expect(comptes[2]).toEqual({ fournisseur: 'claude', compte: 'compte-3', nom: 'c@exemple.fr' })
    expect(comptes.filter((c) => c.fenetres)).toHaveLength(4)
    expect(ditAuJournal()).toEqual([
      '[quotas] codex/default relevé sans mesure — codex introuvable',
      '[quotas] claude/compte-3 relevé sans mesure — Claude /usage HTTP 500'
    ])
  })

  it('un magasin illisible ne prive pas l’appel des autres fournisseurs', async () => {
    const comptes = await releverLesComptes({
      magasins: {
        ...SEPT_COMPTES,
        agy: {
          charge: () => {
            throw new Error('état abîmé')
          }
        }
      },
      sondes: sondes()
    })
    expect(comptes.map((c) => c.fournisseur)).toEqual([...Array(4).fill('claude'), 'codex'])
    expect(ditAuJournal()).toEqual(['[quotas] liste de comptes illisible — état abîmé'])
  })

  it('ne sonde rien pour un compte seul, et sonde dès qu’un relais existe', async () => {
    const seul = {
      claude: magasin(compte('default', 'a@exemple.fr')),
      codex: magasin(compte('default', 'e@exemple.fr')),
      agy: gemini()
    }
    const sansChatGpt = sondes({ codexConnecte: async () => false })
    expect(await releverLesComptes({ magasins: seul, sondes: sansChatGpt })).toEqual([
      { fournisseur: 'claude', compte: 'default', nom: 'a@exemple.fr' }
    ])
    expect(sansChatGpt.claude).not.toHaveBeenCalled()

    const avecChatGpt = sondes()
    expect(await releverLesComptes({ magasins: seul, sondes: avecChatGpt })).toHaveLength(2)
    expect(avecChatGpt.claude).toHaveBeenCalledTimes(1)
    expect(avecChatGpt.codex).toHaveBeenCalledTimes(1)
  })

  it('écarte un compte déconnecté : un relais n’y aboutirait qu’à une demande de connexion', async () => {
    const espions = sondes({
      claudeConnecte: async (dossier) => dossier !== undefined,
      agyInstalle: () => false
    })
    const comptes = await releverLesComptes({ magasins: SEPT_COMPTES, sondes: espions })
    expect(comptes.map((c) => `${c.fournisseur}/${c.compte}`)).toEqual([
      'claude/compte-2',
      'claude/compte-3',
      'claude/compte-4',
      'codex/default'
    ])
    expect(espions.claude).not.toHaveBeenCalledWith(undefined)
    expect(espions.agy).not.toHaveBeenCalled()
  })

  it('ne mesure pas Gemini pendant l’ajout d’un compte : la session lue n’est plus la sienne', async () => {
    const espions = sondes()
    const agy = { charge: () => ({ ...SEPT_COMPTES.agy.charge(), addPending: true }) }
    const comptes = await releverLesComptes({ magasins: { ...SEPT_COMPTES, agy }, sondes: espions })
    expect(comptes).toHaveLength(7)
    expect(espions.agy).not.toHaveBeenCalled()
  })

  it('oublie une fenêtre repartie à zéro depuis sa mesure, garde celle qui court encore', async () => {
    const passee = fenetre(100, new Date(DEPART).toISOString())
    const courante = fenetre(40, new Date(DEPART + 1).toISOString())
    const relever = async (fenetres: ModelQuotaWindow[]): Promise<unknown> => {
      resetReleveDesComptesForTests()
      const codex = async (): Promise<MesureDeCompte> => ({ fenetres, mesureLe: DEPART - 1 })
      const releve = await releverLesComptes({ magasins: SEPT_COMPTES, sondes: sondes({ codex }) })
      return releve.find((c) => c.fournisseur === 'codex')
    }
    expect(await relever([passee, courante])).toMatchObject({
      fenetres: [courante],
      mesureLe: DEPART - 1
    })
    expect(await relever([passee])).not.toHaveProperty('fenetres')
  })

  it('transmet au tri le compte d’une autre personne, et lui seul', async () => {
    const magasins = {
      ...SEPT_COMPTES,
      claude: magasin(
        compte('default', 'a@exemple.fr', 'Atelier'),
        { ...compte('compte-2', 'b@exemple.fr', 'Atelier'), autrePersonne: true },
        compte('compte-3', 'c@exemple.fr')
      )
    }
    const comptes = await releverLesComptes({ magasins, sondes: sondes() })
    expect(comptes.filter((c) => c.autrePersonne).map((c) => c.compte)).toEqual(['compte-2'])
    expect(comptes.find((c) => c.compte === 'compte-3')).not.toHaveProperty('autrePersonne')
  })

  it('lit les magasins branchés au démarrage ; sans eux, le relevé est vide', async () => {
    const espions = sondes()
    expect(await releverLesComptes({ sondes: espions })).toEqual([])
    configureReleveDesComptes(SEPT_COMPTES)
    expect(await releverLesComptes({ sondes: espions })).toHaveLength(7)
  })
})
