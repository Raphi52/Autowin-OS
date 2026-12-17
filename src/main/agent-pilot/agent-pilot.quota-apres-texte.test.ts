import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentPilot, type PilotEvent, type PilotProviderJournalLink } from './agent-pilot'
import { configureAutowinAppDataBase } from '../app/app-data'
import type { CompteMesure } from '../providers/bascule-auto'
import { configureClaudeActiveAccountId } from '../providers/claude-accounts'
import { attacherEvidenceALErreur } from '../providers/evidence-portee-par-erreur'
import { compte, refusClaude } from '../providers/fixtures/banc-de-relais'
import { ProviderRegistry } from '../providers/registry'
import { estMurDeQuota } from '../../shared/reprise-quota'
import type {
  ExecutionEvidence,
  Message,
  ProviderCallError,
  SendOptions,
  SendResult,
  StreamChunk
} from '../providers/types'

/**
 * UN TOUR DE CHAT NE S'ARRÊTE PLUS POUR UN QUOTA TANT QU'UN COMPTE PEUT PRENDRE LA SUITE.
 *
 * Cas réel : `run-stdout/c6ba0030-384c-4095-ac84-c96af2026180.stdout.jsonl`, un appel de 31 min et
 * 96 blocs de texte, fini sur « You've hit your session limit · resets 11:30am » alors qu'un second
 * abonnement était libre. Le texte affiché empêche le registre de rejouer seul : c'est au tour de
 * l'effacer et de renvoyer le fil entier sur le compte suivant.
 *
 * Câblé sur le VRAI `ProviderRegistry` : c'est la jonction registre → tour qui est en cause.
 */
type Appel = {
  fournisseur: string
  compte: string
  options: SendOptions
  contenu: string
}
type Issue = SendResult | Error
type Banc = {
  pilote: AgentPilot
  appels: Appel[]
  actifs: { claude: string; codex: string }
  comptes: CompteMesure[]
}

const SESSION = "You've hit your session limit · resets 11:30am (Europe/Paris)"
const HEBDO = "You've hit your weekly limit · resets Dec 28, 4am (Europe/Paris)"
const VIDE = /^Compte « .+ » vide \(.+\) → suite sur « .+ »$/

/**
 * Faux moteurs multi-comptes. `reponse` décide de chaque appel : une `Error` est levée APRÈS un premier
 * fragment affiché (la coupure en plein tour) ; un résultat est rendu tel quel.
 */
function monter(
  comptes: CompteMesure[],
  reponse: (appel: Appel, rang: number) => Issue,
  relever?: () => CompteMesure[],
  ecritAvantLErreur: (appel: Appel) => boolean = () => true
): Banc {
  const appels: Appel[] = []
  const actifs = { claude: 'A', codex: 'X' }
  const banc = { comptes }
  const registry = new ProviderRegistry(
    undefined,
    undefined,
    (fournisseur) => actifs[fournisseur as 'claude' | 'codex'],
    undefined,
    (_fournisseur, id) => `${id}@exemple.fr`,
    {
      relever: async () => relever?.() ?? banc.comptes,
      amenerLaSession: async () => 'suivie'
    }
  )
  for (const id of ['claude', 'codex'] as const) {
    registry.register({
      id,
      honoursSessionResume: id === 'claude',
      auth: async () => true,
      async *send(messages: Message[], options: SendOptions = {}) {
        options.onJournal?.(`jeton-${appels.length}`, 'C:/journal.jsonl')
        const appel = {
          fournisseur: id,
          compte: options.compteImpose ?? actifs[id],
          options: { ...options },
          contenu: messages[0]?.content ?? ''
        }
        appels.push(appel)
        const issue = reponse(appel, appels.length - 1)
        if (issue instanceof Error) {
          if (ecritAvantLErreur(appel))
            yield { delta: 'Je commence le travail, je lis les fichiers…' } as StreamChunk
          throw issue
        }
        return { ...issue, provider: id }
      }
    })
  }
  configureClaudeActiveAccountId(() => actifs.claude)
  const roles = {
    getBinding: vi.fn(() => ({ provider: 'claude', model: 'opus-5', reasoningEffort: 'high' }))
  }
  const bus = {
    catalog: vi.fn(() => [{ name: 'get_state', description: 'etat', args: {} }]),
    snapshotForPrompt: vi.fn(async () => ({ tab: 'chat' })),
    exec: vi.fn(async () => ({ ok: true }))
  }
  return Object.assign(banc, {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    pilote: new AgentPilot(registry, roles as any, bus as any),
    appels,
    actifs
  })
}

const fil = (...tours: string[]): Message[] =>
  tours.map(
    (content, rang) => ({ role: rang % 2 === 0 ? 'user' : 'assistant', content }) as Message
  )

const OK = (sessionId?: string, text = 'voila la reponse'): SendResult =>
  ({ text, systemInjected: false, ...(sessionId ? { sessionId } : {}) }) as SendResult

const LIRE_L_ETAT = '<cmd>{"name":"get_state","args":{}}</cmd>'

/** Joue un tour ; rend ses événements, et son erreur s'il échoue. */
async function jouer(
  { pilote }: Banc,
  historique: Message[],
  plus: { iterations?: number; surJournal?: (lien: PilotProviderJournalLink) => void } = {}
): Promise<{ evenements: PilotEvent[]; erreur?: Error }> {
  const evenements: PilotEvent[] = []
  const erreur = await pilote
    .chat(
      historique,
      (e) => evenements.push(e),
      undefined,
      plus.iterations ?? 1,
      'conv-Q',
      undefined,
      undefined,
      undefined,
      'tour-Q',
      undefined,
      undefined,
      plus.surJournal
    )
    .then(
      () => undefined,
      (e: Error) => e
    )
  return { evenements, erreur }
}

const parcours = ({ appels }: Banc): string[] =>
  appels.map(({ fournisseur, compte: id }) => `${fournisseur}/${id}`)
/** Les lignes d'information du fil, celles que l'utilisateur lit. */
const avis = (evenements: PilotEvent[]): string[] =>
  evenements.flatMap((e) => (e.kind === 'provider-status' && e.text ? [e.text] : []))
const texteFinal = (evenements: PilotEvent[]): string | undefined =>
  evenements.find((e) => e.kind === 'done')?.text

beforeEach(() => {
  configureAutowinAppDataBase(mkdtempSync(join(tmpdir(), 'aos-quota-apres-texte-')))
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
})
afterEach(() => {
  vi.restoreAllMocks()
  configureClaudeActiveAccountId(() => undefined)
  configureAutowinAppDataBase(undefined)
})

describe('chat() — quota épuisé APRÈS du texte affiché : le tour finit sur un autre compte', () => {
  it('le 2e compte reprend le fil ENTIER, le texte coupé est effacé, la bascule est dite une fois', async () => {
    const banc = monter([compte('claude', 'A', 10), compte('claude', 'B', 10)], ({ compte: id }) =>
      id === 'A' ? refusClaude(SESSION) : OK('sess-B')
    )
    const { evenements, erreur } = await jouer(
      banc,
      fil('bonjour', 'ma reponse', 'et maintenant ?')
    )

    expect(erreur).toBeUndefined()
    expect(parcours(banc)).toEqual(['claude/A', 'claude/B'])
    expect(texteFinal(evenements)).toBe('voila la reponse')
    const [coupe, relais] = banc.appels
    expect(relais.options.compteImpose).toBe('B')
    expect(relais.options.model).toBe('opus-5')
    expect(relais.options.reasoningEffort).toBe('high')
    expect(relais.options.resumeSessionId).toBeUndefined()
    expect(relais.contenu).toContain('TOI: ma reponse')
    expect(relais.contenu).toContain('et maintenant ?')
    expect(coupe.options.compteImpose).toBeUndefined()
    expect(evenements).toContainEqual({ kind: 'stream-reset', streamId: '0:0', iteration: 0 })
    expect(avis(evenements)).toEqual([
      'Compte « A@exemple.fr » vide (quota épuisé) → suite sur « B@exemple.fr »'
    ])
    // La bascule ne vaut que pour cet appel : le compte actif n'a pas bougé.
    expect(banc.actifs.claude).toBe('A')
  })

  it('tout Claude vide → le tour finit sur ChatGPT, avec le fil entier et le modèle par défaut', async () => {
    const banc = monter(
      [compte('claude', 'A', 10), compte('claude', 'B', 10), compte('codex', 'X', 10)],
      ({ fournisseur }) => (fournisseur === 'claude' ? refusClaude(HEBDO) : OK('fil-codex'))
    )
    const liens: PilotProviderJournalLink[] = []
    const historique = fil('bonjour', 'ma reponse', 'et maintenant ?')
    const { evenements, erreur } = await jouer(banc, historique, {
      surJournal: (lien) => liens.push(lien)
    })

    expect(erreur).toBeUndefined()
    expect(parcours(banc)).toEqual(['claude/A', 'claude/B', 'codex/X'])
    const { options, contenu } = banc.appels[2]
    expect(options).toMatchObject({ compteImpose: 'X' })
    expect(options.model).toBeUndefined()
    expect(options.reasoningEffort).toBeUndefined()
    expect(options.resumeSessionId).toBeUndefined()
    expect(contenu).toContain('TOI: ma reponse')
    expect(avis(evenements)).toHaveLength(2)
    expect(avis(evenements)[1]).toMatch(/B@exemple\.fr.+→ suite sur « X@exemple\.fr »/)
    // L'appel repris après un redémarrage est relu au format du moteur qui l'a vraiment joué.
    expect(liens.map(({ provider }) => provider)).toEqual(['claude', 'claude', 'codex'])
    // Le fil de ChatGPT n'est pas une session Claude : le tour suivant renvoie tout le fil.
    banc.comptes = [compte('claude', 'A', 2, { mesureLe: Date.now() + 1 })]
    await jouer(banc, [...historique, ...fil('voila la reponse')].concat(fil('et apres ?')))
    expect(parcours(banc).at(-1)).toBe('claude/A')
    expect(banc.appels.at(-1)!.options.resumeSessionId).toBeUndefined()
    expect(banc.appels.at(-1)!.contenu).toContain('ma reponse')
  })

  it('le tour suivant repart sur le compte choisi, et y reprend la session du relais', async () => {
    const banc = monter([compte('claude', 'A', 10), compte('claude', 'B', 10)], (_appel, rang) =>
      rang === 0 ? refusClaude(SESSION) : OK('sess-B')
    )
    await jouer(banc, fil('bonjour'))
    banc.comptes = [compte('claude', 'A', 2, { mesureLe: Date.now() + 1 }), banc.comptes[1]]
    const { evenements } = await jouer(banc, fil('bonjour', 'voila la reponse', 'suite'))

    expect(parcours(banc)).toEqual(['claude/A', 'claude/B', 'claude/A'])
    expect(banc.appels[2].options.compteImpose).toBeUndefined()
    expect(banc.appels[2].options.resumeSessionId).toBe('sess-B')
    expect(avis(evenements)).toEqual([])
  })

  it('chaque itération redemande le compte choisi, et la même bascule n’est dite qu’une fois', async () => {
    let pourcent = 95
    const banc = monter(
      [],
      (_appel, rang) => OK(undefined, rang < 2 ? LIRE_L_ETAT : 'voila la reponse'),
      // La marge monte d'un relevé à l'autre : la phrase change, pas la bascule.
      () => [compte('claude', 'A', pourcent++), compte('codex', 'X', 10)]
    )
    const { evenements } = await jouer(banc, fil('bonjour', 'r', 'regarde l etat'), {
      iterations: 4
    })

    expect(parcours(banc)).toEqual(['codex/X', 'codex/X', 'codex/X'])
    expect(avis(evenements).filter((ligne) => VIDE.test(ligne))).toHaveLength(1)
    // Le fil entier à chaque fois : ChatGPT ne reprend aucune session.
    for (const { contenu } of banc.appels) expect(contenu).toContain('regarde l etat')
    expect(banc.appels[2].contenu).toContain('RÉSULTATS')
    // Un compte écarté d'avance n'a reçu aucun appel : le tour n'en consigne pas d'échoué.
    expect(evenements.filter((e) => e.kind === 'prompt-call').map((e) => e.status)).toEqual([
      'completed',
      'completed',
      'completed'
    ])
    expect(evenements.filter((e) => e.kind === 'prompt-call')[0].prompt?.provider).toBe('codex')
  })

  it('compte choisi de nouveau libre en plein tour : l’itération suivante y revient', async () => {
    const banc = monter([compte('claude', 'A', 10), compte('codex', 'X', 10)], (_appel, rang) => {
      if (rang === 0) return refusClaude(SESSION)
      if (rang === 1) {
        banc.comptes = [compte('claude', 'A', 2, { mesureLe: Date.now() + 1 })]
        return OK(undefined, LIRE_L_ETAT)
      }
      return OK('sess-A')
    })
    await jouer(banc, fil('regarde l etat'), { iterations: 3 })

    expect(parcours(banc)).toEqual(['claude/A', 'codex/X', 'claude/A'])
    const retour = banc.appels[2].options
    expect(retour).toMatchObject({ model: 'opus-5', reasoningEffort: 'high' })
    expect(retour.compteImpose).toBeUndefined()
  })

  it('le travail de la tentative coupée n’est ni refait ni oublié', async () => {
    const geste = (partiel: Partial<ExecutionEvidence>): ExecutionEvidence => ({
      type: 'Bash',
      kind: 'mutation',
      status: 'completed',
      ok: true,
      summary: '',
      ...partiel
    })
    const refus = refusClaude(SESSION, { inputTokens: 100, outputTokens: 10, costUsd: 0.2 })
    attacherEvidenceALErreur(refus, [
      geste({ command: 'git tag v1.2' }),
      geste({ type: 'Read', kind: 'inspection', path: 'src/lu.ts' })
    ])
    const banc = monter([compte('claude', 'A', 10), compte('claude', 'B', 10)], ({ compte: id }) =>
      id === 'A' ? refus : { ...OK(), usage: { inputTokens: 50, outputTokens: 5, costUsd: 0.1 } }
    )
    const { evenements } = await jouer(banc, fil('pose le tag'))

    const { contenu } = banc.appels[1]
    expect(contenu).toContain('git tag v1.2')
    expect(contenu).toContain('Je commence le travail, je lis les fichiers…')
    expect(contenu).not.toContain('src/lu.ts')
    const { usage } = evenements.find((e) => e.kind === 'done')!
    expect(usage).toMatchObject({ inputTokens: 150, outputTokens: 15, provider: 'claude' })
    expect(usage?.costUsd).toBeCloseTo(0.3)
  })

  it('un relais dont la connexion a expiré ne coupe pas le tour : le compte d’après prend la suite', async () => {
    const expiree = refusClaude('API Error: 401 OAuth access token has expired')
    const banc = monter(
      ['A', 'B', 'C'].map((id) => compte('claude', id, 10)),
      ({ compte: id }) => ({ A: refusClaude(SESSION), B: expiree })[id] ?? OK()
    )
    const { evenements, erreur } = await jouer(banc, fil('travaille'))
    expect(erreur).toBeUndefined()
    expect(parcours(banc)).toEqual(['claude/A', 'claude/B', 'claude/C'])
    expect(avis(evenements).at(-1)).toContain('connexion refusée')
  })

  it('jumeau : sans compte d’après, c’est la connexion expirée qui est dite', async () => {
    const banc = monter(
      ['A', 'B'].map((id) => compte('claude', id, 10)),
      ({ compte: id }) =>
        refusClaude(id === 'A' ? SESSION : 'API Error: 401 OAuth access token has expired')
    )
    const { erreur } = await jouer(banc, fil('travaille'))
    expect(parcours(banc)).toEqual(['claude/A', 'claude/B'])
    expect(erreur?.message).toContain('La connexion du compte « B@exemple.fr » a expiré')
  })

  it('relais déconnecté puis dernier compte vide : l’arrêt dit l’état de chacun', async () => {
    const banc = monter(
      ['A', 'B', 'C'].map((id) => compte('claude', id, 10)),
      ({ compte: id }) =>
        refusClaude(id === 'B' ? 'API Error: 401 OAuth access token has expired' : SESSION),
      undefined,
      // Un jeton expiré ne laisse passer aucun texte.
      ({ compte: id }) => id !== 'B'
    )
    const { erreur } = await jouer(banc, fil('travaille'))
    expect(parcours(banc)).toEqual(['claude/A', 'claude/B', 'claude/C'])
    expect(erreur?.message).toContain('« B@exemple.fr » n’est plus connecté')
    for (const id of ['A', 'C']) expect(erreur?.message).toContain(`« ${id}@exemple.fr » est vide`)
  })

  it('une jauge trop optimiste ne cache pas un compte presque vide : il finit la réponse', async () => {
    let horloge = Date.now()
    const banc = monter(
      [],
      ({ compte: id }) => (id === 'X' ? refusClaude(SESSION) : OK('sess-A')),
      // X refuse, mais son relevé suivant le dit encore libre ; A n'a plus que 3 %.
      () => [
        compte('claude', 'A', 97),
        compte('codex', 'X', 10, { mesureLe: (horloge += 1_000_000) })
      ]
    )
    const { evenements, erreur } = await jouer(banc, fil('travaille'))
    expect(erreur).toBeUndefined()
    expect(parcours(banc)).toEqual(['codex/X', 'claude/A'])
    expect(texteFinal(evenements)).toBe('voila la reponse')
  })

  it('2e compte à la limite d’Opus seulement : le tour y finit avec Sonnet', async () => {
    const banc = monter(
      [compte('claude', 'A', 10), compte('claude', 'B', 10)],
      ({ compte: id, options }) =>
        id === 'B' && options.model?.includes('sonnet')
          ? OK()
          : refusClaude(id === 'A' ? SESSION : "You've reached your Opus limit."),
      undefined,
      // Aucun texte affiché : le registre enchaîne seul, sans repasser par le tour.
      () => false
    )
    const { evenements, erreur } = await jouer(banc, fil('travaille'))
    expect(erreur).toBeUndefined()
    expect(parcours(banc)).toEqual(['claude/A', 'claude/B', 'claude/B'])
    expect(avis(evenements).at(-1)).toMatch(/Opus.+→ suite avec Sonnet sur « B@exemple\.fr »/)
  })

  it('un relais confié puis détourné avant d’être appelé reste à essayer', async () => {
    const banc = monter(
      [compte('claude', 'A', 10), compte('claude', 'B', 10), compte('codex', 'X', 97)],
      ({ compte: id, options }) => {
        if (id === 'X') return OK()
        // B ne refuse que des modèles : il reste proposé, sur un autre, avant ChatGPT presque vide.
        const modele = options.model?.includes('sonnet')
          ? 'Sonnet'
          : options.model
            ? 'Opus'
            : 'Fable'
        return refusClaude(id === 'A' ? SESSION : `You've reached your ${modele} limit.`)
      }
    )
    const { erreur } = await jouer(banc, fil('travaille'))
    expect(erreur).toBeUndefined()
    expect(parcours(banc).at(-1)).toBe('codex/X')
  })

  it('une panne passagère du relais garde son propre droit au rejeu', async () => {
    const banc = monter(
      [compte('claude', 'A', 10), compte('codex', 'X', 10)],
      (_appel, rang) => [refusClaude(SESSION), new Error('socket hang up')][rang] ?? OK()
    )
    const { erreur } = await jouer(banc, fil('travaille'))
    expect(erreur).toBeUndefined()
    expect(parcours(banc)).toEqual(['claude/A', 'codex/X', 'codex/X'])
  })
})

describe('chat() — plus aucun compte : le tour s’arrête et le dit', () => {
  it('tous refusent : chaque compte n’est appelé qu’une fois, et l’erreur les nomme', async () => {
    const banc = monter(
      [compte('claude', 'A', 10), compte('claude', 'B', 10), compte('codex', 'X', 10)],
      ({ compte: id }) => refusClaude(id === 'B' ? SESSION : HEBDO)
    )
    const { erreur } = await jouer(banc, fil('travaille'))
    expect(parcours(banc)).toEqual(['claude/A', 'claude/B', 'codex/X'])
    expect(erreur?.message).toContain('Tous les comptes possibles sont vides')
    for (const id of ['A', 'B', 'X']) expect(erreur?.message).toContain(`« ${id}@exemple.fr »`)
    // L'heure citée est celle du premier compte qui revient : la reprise automatique l'y relit.
    expect(erreur?.message).toContain('resets 11:30am')
  })

  it('une jauge qui dit toujours « libre » ne fait pas tourner le tour en rond', async () => {
    let horloge = Date.now()
    const banc = monter(
      [],
      () => refusClaude(SESSION),
      () => ['A', 'B'].map((id) => compte('claude', id, 10, { mesureLe: (horloge += 1_000_000) }))
    )
    const { erreur } = await jouer(banc, fil('travaille'))
    expect(parcours(banc)).toEqual(['claude/A', 'claude/B'])
    // Reconnu comme un quota, et sans promesse de suite : le fil repart seul à l'heure annoncée.
    expect(estMurDeQuota(erreur?.message)).toBe(true)
    expect(erreur?.message).toContain('resets 11:30am')
    expect(erreur?.message).not.toContain('La suite peut partir')
  })

  it('un seul compte : aucun rejeu, et l’erreur le nomme', async () => {
    const banc = monter([compte('claude', 'A', 10)], () => refusClaude(SESSION))
    const { evenements, erreur } = await jouer(banc, fil('bonjour', 'r', 'et maintenant ?'))
    expect(parcours(banc)).toEqual(['claude/A'])
    expect(evenements.some((e) => e.kind === 'retry')).toBe(false)
    expect((erreur as ProviderCallError).message).toContain('« A@exemple.fr »')
    expect(erreur?.message).toContain('choisis un autre compte')
  })
})

describe('chat() — compte changé à la main pendant le tour', () => {
  it('la session de A n’est pas réclamée sur B', async () => {
    // L'utilisateur choisit B pendant qu'un tour tourne : l'itération suivante partait sur B avec
    // `--resume` d'une session rangée chez A → « No conversation found ».
    const banc = monter([], (_appel, rang) => {
      if (rang === 0) {
        banc.actifs.claude = 'B'
        return OK('sess-A', LIRE_L_ETAT)
      }
      return OK('sess-B')
    })
    await jouer(banc, fil('bonjour', 'ma reponse', 'regarde l etat'), { iterations: 4 })

    expect(banc.appels.length).toBeGreaterThanOrEqual(2)
    expect(banc.appels[1].compte).toBe('B')
    expect(banc.appels[1].options.resumeSessionId).toBeUndefined()
    expect(banc.appels[1].contenu).toContain('TOI: ma reponse')
    expect(banc.appels[1].contenu).toContain('RÉSULTATS')
  })
})
