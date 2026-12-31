import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentPilot, type PilotEvent, type PilotProviderJournalLink } from './agent-pilot'
import { configureAutowinAppDataBase } from '../app/app-data'
import { AgyAdapter } from '../providers/agy'
import type { CompteMesure } from '../providers/bascule-auto'
import { configureClaudeActiveAccountId } from '../providers/claude-accounts'
import { attacherEvidenceALErreur } from '../providers/evidence-portee-par-erreur'
import { compte, refusClaude } from '../providers/fixtures/banc-de-relais'
import { fauxSpawn, SORTIE_QUOTA_EPUISE } from '../providers/fixtures/faux-agy'
import { ProviderRegistry } from '../providers/registry'
import type { demarrerServeurOutilsNoeudSkill } from '../skills/skill-node-mcp'
import type { LanceurCommandeSkill } from '../skills/skill-node-tools'
import { estMurDeQuota } from '../../shared/reprise-quota'
import type {
  ExecutionEvidence,
  Message,
  ProviderAdapter,
  ProviderCallError,
  SendOptions,
  SendResult,
  StreamChunk
} from '../providers/types'
import { estLigneDAttente } from '../../shared/attente-du-tour'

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
type Piece = NonNullable<Message['attachments']>[number]
type Appel = {
  fournisseur: string
  compte: string
  options: SendOptions
  contenu: string
  pieces: Piece[]
}
type Issue = SendResult | Error
type Banc = {
  pilote: AgentPilot
  registry: ProviderRegistry
  appels: Appel[]
  actifs: { claude: string; codex: string; agy: string }
  comptes: CompteMesure[]
}

const SESSION = "You've hit your session limit · resets 11:30am (Europe/Paris)"
const HEBDO = "You've hit your weekly limit · resets Dec 28, 4am (Europe/Paris)"
const VIDE = /^Compte « .+ » (?:presque )?vide \(.+\) → suite sur « .+ »$/

/**
 * Faux moteurs multi-comptes. `reponse` décide de chaque appel : une `Error` est levée APRÈS un premier
 * fragment affiché (la coupure en plein tour) ; un résultat est rendu tel quel.
 */
function monter(
  comptes: CompteMesure[],
  reponse: (appel: Appel, rang: number, outils?: LanceurCommandeSkill) => Issue | Promise<Issue>,
  relever?: () => CompteMesure[],
  ecritAvantLErreur: (appel: Appel) => boolean = () => true,
  /** Le fournisseur choisi pour le fil, et le vrai moteur qui remplace le faux de même nom. */
  {
    choisi = 'claude',
    moteur,
    captures,
    outilsDirects
  }: {
    choisi?: keyof Banc['actifs']
    moteur?: ProviderAdapter
    /** Ce que la n-ième commande du tour rend comme captures. */
    captures?: (rang: number) => Piece[]
    /** Ouvre aussi les outils directs : le modèle appelle alors ses commandes pendant sa réponse. */
    outilsDirects?: boolean
  } = {}
): Banc {
  const appels: Appel[] = []
  const actifs = { claude: 'A', codex: 'X', agy: 'G' }
  const banc = { comptes }
  const registry = new ProviderRegistry(
    undefined,
    undefined,
    (fournisseur) => actifs[fournisseur as keyof Banc['actifs']],
    undefined,
    (_fournisseur, id) => `${id}@exemple.fr`,
    {
      relever: async () => relever?.() ?? banc.comptes,
      amenerLaSession: async () => 'suivie'
    }
  )
  for (const id of ['claude', 'codex', 'agy'] as const) {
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
          contenu: messages[0]?.content ?? '',
          pieces: [...(messages[0]?.attachments ?? [])]
        }
        appels.push(appel)
        const issue = await reponse(appel, appels.length - 1, outils)
        if (issue instanceof Error) {
          if (ecritAvantLErreur(appel))
            yield { delta: 'Je commence le travail, je lis les fichiers…' } as StreamChunk
          throw issue
        }
        // Comme un vrai moteur : chaque outil s'annonce pendant l'appel, sa preuve vient avec la réponse.
        for (const { type, path, command } of issue.executionEvidence ?? [])
          yield { delta: '', status: `${type} : ${path ?? command}` }
        return { ...issue, provider: id }
      }
    })
  }
  if (moteur) registry.register(moteur)
  let outils: LanceurCommandeSkill | undefined
  const demarrer = (async (lanceur: LanceurCommandeSkill) => {
    outils = lanceur
    return { configMcp: () => '{}', nomsExposes: () => [], arreter: async () => undefined }
  }) as unknown as typeof demarrerServeurOutilsNoeudSkill
  let commandes = 0
  configureClaudeActiveAccountId(() => actifs.claude)
  const roles = {
    getBinding: vi.fn(() => ({ provider: choisi, model: 'opus-5', reasoningEffort: 'high' }))
  }
  const bus = {
    catalog: vi.fn(() => [{ name: 'get_state', description: 'etat', args: {} }]),
    snapshotForPrompt: vi.fn(async () => ({ tab: 'chat' })),
    exec: vi.fn(async () => {
      const attachments = captures?.(commandes++)
      return { ok: true, ...(attachments?.length ? { attachments } : {}) }
    })
  }
  return Object.assign(banc, {
    pilote: new AgentPilot(
      registry,
      roles as never,
      bus as never,
      undefined,
      undefined,
      undefined,
      outilsDirects ? { demarrer } : undefined
    ),
    registry,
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

const geste = (partiel: Partial<ExecutionEvidence>): ExecutionEvidence => ({
  type: 'Bash',
  kind: 'mutation',
  status: 'completed',
  ok: true,
  summary: '',
  ...partiel
})

const LIRE_L_ETAT = '<cmd>{"name":"get_state","args":{}}</cmd>'

/** Joue un tour ; rend ses événements, et son erreur s'il échoue. */
async function jouer(
  { pilote }: Banc,
  historique: Message[],
  plus: {
    iterations?: number
    surJournal?: (lien: PilotProviderJournalLink) => void
    /** Comme la fenêtre de chat : une clôture absente est redemandée, sans aucune commande. */
    exigerLaCloture?: boolean
  } = {}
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
      plus.surJournal,
      undefined,
      undefined,
      undefined,
      plus.exigerLaCloture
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
  evenements.flatMap((e) =>
    e.kind === 'provider-status' && e.text && !estLigneDAttente(e.text) ? [e.text] : []
  )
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

/**
 * LE RELAIS REPREND LE TOUR, PAS SEULEMENT L'APPEL. La première vraie bascule a eu lieu entre deux appels :
 * Gemini avait travaillé sept minutes, l'app redemandait une clôture, et le relais a répondu « le compte
 * rendu de mon passage précédent ne figure pas dans ce que j'ai sous les yeux ». La tâche était perdue.
 */
describe('chat() — le relais reçoit ce que le tour a déjà fait', () => {
  const nombreDe = (texte: string, cherche: string): number => texte.split(cherche).length - 1

  it('sortie réelle de Gemini au quota vidé : refus, mur jusqu’à son heure, tour fini sur Claude', async () => {
    const lances: string[][] = []
    const gemini = new AgyAdapter({
      bin: () => 'agy.exe',
      spawnFn: fauxSpawn(SORTIE_QUOTA_EPUISE, lances),
      appDataDirs: () => []
    })
    const depart = Date.now()
    const banc = monter(
      [compte('agy', 'G', 60), compte('claude', 'A', 10)],
      () => OK('sess-A'),
      undefined,
      undefined,
      { choisi: 'agy', moteur: gemini }
    )
    const { evenements, erreur } = await jouer(banc, fil('finis le lot 5'))

    expect(erreur).toBeUndefined()
    expect(parcours(banc)).toEqual(['claude/A'])
    expect(texteFinal(evenements)).toBe('voila la reponse')
    expect(avis(evenements)).toContain(
      'Compte « G@exemple.fr » vide (quota épuisé) → suite sur « A@exemple.fr »'
    )
    const affiche = evenements.filter((e) => e.kind === 'delta' || e.kind === 'think')
    expect(affiche.map((e) => e.text).join('')).not.toContain('quota reached')
    // Le coût de l'appel coupé reste compté, et ses gestes arrivent au relais avec leur code de sortie.
    expect(evenements.find((e) => e.kind === 'done')!.usage?.inputTokens).toBe(3_423_525)
    const { contenu } = banc.appels[0]
    expect(contenu).toContain('deux-lectures.ts')
    expect(contenu).toMatch(/npm run typecheck;.+→ code 0/)
    expect(contenu).toContain('finis le lot 5')

    const { refus } = await banc.registry.etatDesComptes()
    const retour = Number(refus.find((r) => r.fournisseur === 'agy')?.murJusqua)
    expect((retour - depart) / 60_000).toBeGreaterThan(28.5)
    expect((retour - depart) / 60_000).toBeLessThan(29.5)
    // Le mur tient : le tour suivant part droit sur Claude.
    await jouer(banc, fil('finis le lot 5', 'voila la reponse', 'et apres ?'))
    expect(lances).toHaveLength(1)
    expect(parcours(banc)).toEqual(['claude/A', 'claude/A'])
  })

  it('quota presque vide entre deux appels : la clôture redemandée part avec les gestes et le texte', async () => {
    const recit = 'J’ai corrigé le guide et contrôlé ses liens.'
    const banc = monter(
      [compte('agy', 'G', 60), compte('claude', 'A', 10)],
      ({ fournisseur }) => {
        if (fournisseur !== 'agy') return OK(undefined, '✅ Fait\n1. Guide corrigé.')
        banc.comptes = [compte('agy', 'G', 99.54099333845079), compte('claude', 'A', 10)]
        return {
          ...OK('sess-G', recit),
          executionEvidence: [
            geste({ type: 'edit_file', path: 'docs/guide.md' }),
            geste({ type: 'edit_file', path: 'docs/guide.md' }),
            geste({
              type: 'run_command',
              kind: 'verification',
              command: 'node scripts/liens.mjs docs/guide.md',
              exitCode: 1,
              ok: false
            }),
            geste({ type: 'read_file', kind: 'inspection', path: 'src/lu.ts' })
          ]
        }
      },
      undefined,
      undefined,
      { choisi: 'agy' }
    )
    const { evenements } = await jouer(banc, fil('corrige le guide'), {
      iterations: 3,
      exigerLaCloture: true
    })

    expect(parcours(banc).slice(0, 2)).toEqual(['agy/G', 'claude/A'])
    expect(avis(evenements)).toContain(
      'Compte « G@exemple.fr » presque vide (99 % sur Session) → suite sur « A@exemple.fr »'
    )
    const { contenu } = banc.appels[1]
    // La relance interne interdit les commandes : le relevé est tout ce que le relais peut citer.
    expect(contenu).toContain('SANS aucune commande')
    expect(contenu).toContain('edit_file : docs/guide.md (×2)')
    expect(contenu).toContain('run_command : node scripts/liens.mjs docs/guide.md → code 1')
    expect(contenu).not.toContain('src/lu.ts')
    expect(nombreDe(contenu, recit)).toBe(1)
  })

  it('bascule à la 2e itération : les gestes de la 1re, une seule fois, même après un second relais', async () => {
    const banc = monter(
      [compte('agy', 'G', 10), compte('claude', 'A', 10)],
      ({ fournisseur }, rang) => {
        if (fournisseur === 'agy') {
          banc.comptes = [compte('agy', 'G', 97), compte('claude', 'A', 10)]
          return {
            ...OK('sess-G', `Je pose le tag.${LIRE_L_ETAT}`),
            executionEvidence: [geste({ command: 'git tag v1.2', exitCode: 0 })]
          }
        }
        return rang === 1
          ? {
              ...OK(undefined, LIRE_L_ETAT),
              executionEvidence: [geste({ command: 'git tag v1.3' })]
            }
          : OK()
      },
      undefined,
      undefined,
      { choisi: 'agy' }
    )
    await jouer(banc, fil('pose les tags'), { iterations: 4 })

    expect(parcours(banc)).toEqual(['agy/G', 'claude/A', 'claude/A'])
    const [, premier, second] = banc.appels.map(({ contenu }) => contenu)
    expect(premier).toContain('Bash : git tag v1.2 → code 0')
    for (const cite of ['git tag v1.2', 'git tag v1.3', 'Je pose le tag.'])
      expect(nombreDe(second, cite)).toBe(1)
  })

  it('le compte choisi revenu en plein tour reçoit aussi ce que le relais a fait', async () => {
    const banc = monter(
      [compte('agy', 'G', 97), compte('claude', 'A', 10)],
      ({ fournisseur }) => {
        if (fournisseur === 'agy') return OK()
        banc.comptes = [compte('agy', 'G', 2), compte('claude', 'A', 10)]
        return {
          ...OK(undefined, LIRE_L_ETAT),
          executionEvidence: [geste({ command: 'git tag v1.2', exitCode: 0 })]
        }
      },
      undefined,
      undefined,
      { choisi: 'agy' }
    )
    await jouer(banc, fil('pose le tag'), { iterations: 3 })
    expect(parcours(banc)).toEqual(['claude/A', 'agy/G'])
    expect(banc.appels[0].contenu).not.toContain('Gestes déjà faits')
    expect(banc.appels[1].contenu).toContain('Bash : git tag v1.2 → code 0')
  })

  it('d’un compte Claude à l’autre, session copiée : le même message que sans relais', async () => {
    const tourDe = async (pourcent: number): Promise<Banc> => {
      const banc = monter(
        [compte('claude', 'A', 10), compte('claude', 'B', 10)],
        (_appel, rang) => {
          if (rang > 0) return OK('sess-A')
          banc.comptes = [compte('claude', 'A', pourcent), compte('claude', 'B', 10)]
          return {
            ...OK('sess-A', LIRE_L_ETAT),
            executionEvidence: [geste({ command: 'git tag v1.2', exitCode: 0 })]
          }
        }
      )
      await jouer(banc, fil('pose le tag'), { iterations: 3 })
      return banc
    }
    const sans = await tourDe(10)
    const avec = await tourDe(97)
    expect(parcours(sans)).toEqual(['claude/A', 'claude/A'])
    expect(parcours(avec)).toEqual(['claude/A', 'claude/B'])
    expect(avec.appels[1].options.resumeSessionId).toBe('sess-A')
    expect(avec.appels[1].contenu).toBe(sans.appels[1].contenu)
    expect(avec.appels[1].contenu).not.toContain('git tag v1.2')
  })
})

/**
 * LES PIÈCES SUIVENT LE TEXTE. Le fil entier repartait sans session, mais pas l'image qu'il cite : elle
 * n'était jointe qu'au premier appel du tour. Le compte qui prenait la suite, ou l'appel d'après, lisait
 * « reprends la maquette » sans maquette.
 */
describe('chat() — les pièces jointes suivent le fil chez le compte qui prend la suite', () => {
  const piece = (name: string, content: string, kind: Piece['kind'] = 'image'): Piece => ({
    name,
    mimeType: kind === 'image' ? 'image/png' : 'text/plain',
    kind,
    size: content.length,
    content
  })
  const MAQUETTE = piece('maquette.png', 'bWFxdWV0dGU=')
  const JOURNAL = piece('journal.log', 'ERREUR 42 — le tri plante', 'text')
  const demande = (...pieces: Piece[]): Message[] => [
    { role: 'user', content: 'reprends la maquette', attachments: pieces }
  ]
  const claudeEtChatGpt = (): CompteMesure[] => [
    compte('claude', 'A', 10),
    compte('codex', 'X', 10)
  ]
  const recues = ({ appels }: Banc): string[][] =>
    appels.map(({ pieces }) => pieces.map(({ name }) => name))

  it('compte vide au 2e appel du tour : ChatGPT reçoit l’image et le fichier, avec leur contenu', async () => {
    const banc = monter(claudeEtChatGpt(), ({ fournisseur }, rang) => {
      if (fournisseur === 'codex') return OK()
      return rang === 0 ? OK('sess-A', LIRE_L_ETAT) : refusClaude(SESSION)
    })
    const { erreur } = await jouer(banc, demande(MAQUETTE, JOURNAL), { iterations: 3 })

    expect(erreur).toBeUndefined()
    expect(parcours(banc)).toEqual(['claude/A', 'claude/A', 'codex/X'])
    expect(banc.appels[2].pieces).toEqual([MAQUETTE, JOURNAL])
    // La session de Claude les portait déjà : elles n'y sont pas repayées.
    expect(banc.appels[1].options.resumeSessionId).toBe('sess-A')
    expect(banc.appels[1].pieces).toEqual([])
  })

  it('compte vide au 1er appel : l’appel suivant de ChatGPT a encore l’image', async () => {
    const banc = monter(claudeEtChatGpt(), ({ fournisseur }, rang) => {
      if (fournisseur === 'claude') return refusClaude(SESSION)
      return OK(undefined, rang === 1 ? LIRE_L_ETAT : 'voila la reponse')
    })
    await jouer(banc, demande(MAQUETTE), { iterations: 3 })

    expect(parcours(banc)).toEqual(['claude/A', 'codex/X', 'codex/X'])
    for (const { pieces } of banc.appels) expect(pieces).toEqual([MAQUETTE])
  })

  it('une image d’un message précédent suit aussi, nommée comme telle', async () => {
    const banc = monter(claudeEtChatGpt(), ({ fournisseur }, rang) => {
      if (fournisseur === 'codex') return OK()
      return rang === 0 ? OK('sess-A', LIRE_L_ETAT) : refusClaude(SESSION)
    })
    const historique = [...demande(MAQUETTE), ...fil('', 'bien recu').slice(1), ...fil('la suite')]
    await jouer(banc, historique, { iterations: 3 })

    expect(banc.appels[2].pieces).toEqual([
      {
        ...MAQUETTE,
        name: 'maquette.png (jointe a un message precedent)',
        provenance: 'message-precedent'
      }
    ])
  })

  it('les captures rendues par les commandes du tour suivent le relais, les plus récentes d’abord', async () => {
    const banc = monter(
      claudeEtChatGpt(),
      ({ fournisseur }, rang) => {
        if (fournisseur === 'codex') return OK()
        return rang < 2 ? OK('sess-A', LIRE_L_ETAT) : refusClaude(SESSION)
      },
      undefined,
      undefined,
      { captures: (rang) => [piece(`capture-${rang}.png`, `Y2Fw${rang}`)] }
    )
    const historique: Message[] = [
      { role: 'user', content: 'le croquis', attachments: [piece('croquis.png', 'Y3JvcXVpcw==')] },
      { role: 'assistant', content: 'bien recu' },
      ...demande(MAQUETTE)
    ]
    await jouer(banc, historique, { iterations: 4 })

    const CROQUIS = 'croquis.png (jointe a un message precedent)'
    expect(recues(banc)).toEqual([
      ['maquette.png', CROQUIS],
      // La session porte les précédentes : seule la neuve part.
      ['capture-0.png'],
      ['capture-1.png'],
      ['maquette.png', 'capture-1.png', 'capture-0.png', CROQUIS]
    ])
  })

  it('la capture d’un outil direct, reçue dans la session du compte vide, suit le relais', async () => {
    const banc = monter(
      claudeEtChatGpt(),
      async ({ fournisseur }, _rang, outils) => {
        if (fournisseur === 'codex') return OK()
        await outils!.exec('get_state', {})
        return refusClaude(SESSION)
      },
      undefined,
      undefined,
      { outilsDirects: true, captures: () => [piece('ecran.png', 'ZWNyYW4=')] }
    )
    await jouer(banc, demande(MAQUETTE), { iterations: 2 })

    expect(recues(banc)).toEqual([['maquette.png'], ['maquette.png', 'ecran.png']])
  })

  it('jumeau : la capture d’un outil direct n’est pas rejointe tant que la session la porte', async () => {
    const banc = monter(
      [compte('claude', 'A', 10)],
      async (_appel, rang, outils) => {
        if (rang > 0) return OK('sess-A')
        await outils!.exec('get_state', {})
        return OK('sess-A', '<cmd>{"name":"get_state","args":{"page":2}}</cmd>')
      },
      undefined,
      undefined,
      {
        outilsDirects: true,
        captures: (rang) => [piece(`ecran-${rang}.png`, `ZWNy${rang}`)]
      }
    )
    await jouer(banc, demande(MAQUETTE), { iterations: 2 })

    expect(recues(banc)).toEqual([['maquette.png'], ['ecran-1.png']])
  })

  it('au plus 8 pièces, sans doublon : celles du message d’abord, puis les dernières captures', async () => {
    const banc = monter(
      claudeEtChatGpt(),
      ({ fournisseur }, rang) => {
        if (fournisseur === 'codex') return OK()
        return rang === 0 ? OK('sess-A', LIRE_L_ETAT) : refusClaude(SESSION)
      },
      undefined,
      undefined,
      {
        captures: () => [
          // L'agent a recapturé la même image que l'utilisateur, puis dix autres, la dernière deux fois.
          MAQUETTE,
          ...[...Array(10).keys(), 9].map((n) => piece(`capture-${n}.png`, `Y2Fw${n}`))
        ]
      }
    )
    await jouer(banc, demande(MAQUETTE, JOURNAL), { iterations: 3 })

    expect(recues(banc)[2]).toEqual([
      'maquette.png',
      'journal.log',
      ...[9, 8, 7, 6, 5, 4].map((n) => `capture-${n}.png`)
    ])
  })

  it('un fournisseur sans reprise reçoit ses pièces à chaque appel, sans aucun relais', async () => {
    const banc = monter(
      [compte('codex', 'X', 10)],
      (_appel, rang) => OK(undefined, rang === 0 ? LIRE_L_ETAT : 'voila la reponse'),
      undefined,
      undefined,
      { choisi: 'codex' }
    )
    await jouer(banc, demande(MAQUETTE), { iterations: 2 })
    expect(recues(banc)).toEqual([['maquette.png'], ['maquette.png']])
  })

  it('d’un compte Claude à l’autre, session copiée : aucune pièce renvoyée', async () => {
    const banc = monter([compte('claude', 'A', 10), compte('claude', 'B', 10)], (_appel, rang) => {
      if (rang > 0) return OK('sess-A')
      banc.comptes = [compte('claude', 'A', 97), compte('claude', 'B', 10)]
      return OK('sess-A', LIRE_L_ETAT)
    })
    await jouer(banc, demande(MAQUETTE), { iterations: 2 })

    expect(parcours(banc)).toEqual(['claude/A', 'claude/B'])
    expect(banc.appels[1].options.resumeSessionId).toBe('sess-A')
    expect(recues(banc)).toEqual([['maquette.png'], []])
  })

  it('retour au compte choisi en plein tour : il reçoit l’image que le relais avait', async () => {
    const banc = monter(
      [compte('claude', 'A', 97), compte('codex', 'X', 10)],
      ({ fournisseur }) => {
        if (fournisseur === 'claude') return OK('sess-A')
        banc.comptes = [compte('claude', 'A', 2, { mesureLe: Date.now() + 1 })]
        return OK(undefined, LIRE_L_ETAT)
      }
    )
    await jouer(banc, demande(MAQUETTE), { iterations: 2 })

    expect(parcours(banc)).toEqual(['codex/X', 'claude/A'])
    expect(banc.appels[1].pieces).toEqual([MAQUETTE])
  })

  it('session lâchée en plein tour, compte changé à la main : l’image repart avec le fil', async () => {
    const banc = monter([], (_appel, rang) => {
      if (rang > 0) return OK('sess-B')
      banc.actifs.claude = 'B'
      return OK('sess-A', LIRE_L_ETAT)
    })
    await jouer(banc, demande(MAQUETTE), { iterations: 2 })

    expect(banc.appels[1].compte).toBe('B')
    expect(banc.appels[1].options.resumeSessionId).toBeUndefined()
    expect(banc.appels[1].pieces).toEqual([MAQUETTE])
  })
})

describe('chat() — plus aucun compte : le tour s’arrête et le dit', () => {
  /*
   * Horloge figée la veille de Noël : `HEBDO` porte une date. À l'heure réelle, « Dec 28, 4am » devenait,
   * à partir du 27 décembre 11h30, un retour plus proche que « 11:30am », et l'app citait à raison l'autre refus.
   * `Date` seule : les minuteurs du tour restent réels.
   */
  // fix-ok: cause mesurée — rouge du 27/12 11h30 au 28/12 4h (Paris), vert à toute autre date simulée.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T08:00:00Z') })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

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
