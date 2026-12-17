import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { attacherEvidenceALErreur } from './evidence-portee-par-erreur'
import {
  compte,
  monterBanc,
  parcours,
  refusClaude,
  type Banc,
  type Reponse
} from './fixtures/banc-de-relais'
import { ProviderRegistry } from './registry'
import { encoderCheminCli, suivreSessionEntreComptes } from '../store/historique-cli-copie'
import { estMurDeQuota, instantDeRetourAnnonce } from '../../shared/reprise-quota'
import {
  ProviderCallError,
  type ExecutionEvidence,
  type Message,
  type ProviderAdapter,
  type SendOptions,
  type SendResult,
  type StreamChunk
} from './types'

/**
 * UN QUOTA ÉPUISÉ DOIT FERMER LA PORTE, PAS SEULEMENT ÊTRE BIEN NOMMÉ.
 *
 * Dépouillement des 1894 runs rouges le 2026-08-06 : **852 d'entre eux (70 % des échecs réels) ont pour
 * unique cause le mur de quota codex** — « You've hit your usage limit … try again at Aug 8th ».
 *
 * Le correctif du 2026-08-04 (`9cb3be8`) avait ajouté la SIGNATURE `usage-limit-reached` pour cesser de
 * relancer à l'intérieur d'un tour. Mais rien n'empêchait de LANCER un run neuf vers le même provider
 * mort : 285 runs ont heurté le mur APRÈS ce correctif, le dernier le 2026-08-05 à 16:29. Le message de
 * ce commit annonçait « bloque enfin le provider » — le code ne le faisait pas.
 *
 * Le registre est « le seul point par lequel l'app envoie un tour » : le disjoncteur y couvre d'un coup
 * le chat, les phases, le fan-out, le juge et la réparation.
 */

class FauxProvider implements ProviderAdapter {
  appels = 0
  /** Erreur à lever au prochain appel ; `undefined` = réussir. */
  erreur: Error | undefined

  constructor(readonly id: string) {}

  async auth(): Promise<boolean> {
    return true
  }

  // eslint-disable-next-line require-yield
  async *send(
    messages: Message[],
    options: SendOptions = {}
  ): AsyncGenerator<StreamChunk, SendResult, void> {
    void messages
    void options
    this.appels += 1
    if (this.erreur) throw this.erreur
    return { text: 'ok', provider: this.id, systemInjected: false }
  }
}

/** Le refus tel que le provider l'écrit vraiment, relevé dans les journaux de production. */
const MUR_DE_QUOTA = new Error(
  'codex exec échec exit-code=1 last-event={"type":"turn.failed","error":{"message":' +
    '"You\'ve hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more ' +
    'credits or try again at Aug 8th, 2026 7:20 AM."}}'
)

/** Un rate-limit PASSAGER : même HTTP 429, mais il se rétablit en secondes. */
const RATE_LIMIT = new Error('codex responses HTTP 429 — rate limit exceeded, retry after 20s')

const UN_TOUR = [{ role: 'user' as const, content: 'travaille' }]

describe('disjoncteur de quota provider', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-08-06T10:00:00Z'))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('après un mur de quota, l’appel suivant est REFUSÉ sans toucher l’adaptateur', async () => {
    const codex = new FauxProvider('codex')
    const registry = new ProviderRegistry().register(codex)

    codex.erreur = MUR_DE_QUOTA
    await expect(registry.send('codex', UN_TOUR)).rejects.toThrow()
    expect(codex.appels).toBe(1)

    // Le mur est maintenant connu : le second appel ne doit PAS repartir vers le provider.
    codex.erreur = undefined
    await expect(registry.send('codex', UN_TOUR)).rejects.toThrow(/quota/i)
    expect(codex.appels).toBe(1) // toujours 1 : rien n'a été lancé
  })

  it('le refus DIT pourquoi et jusqu’à quand — sinon il est indiscernable d’une panne', async () => {
    const codex = new FauxProvider('codex')
    const registry = new ProviderRegistry().register(codex)
    codex.erreur = MUR_DE_QUOTA
    await expect(registry.send('codex', UN_TOUR)).rejects.toThrow()

    await expect(registry.send('codex', UN_TOUR)).rejects.toThrow(/codex/)
    await expect(registry.send('codex', UN_TOUR)).rejects.toThrow(/quota/i)
  })

  it('un rate-limit PASSAGER n’ouvre PAS le disjoncteur — discriminant', async () => {
    const codex = new FauxProvider('codex')
    const registry = new ProviderRegistry().register(codex)

    codex.erreur = RATE_LIMIT
    await expect(registry.send('codex', UN_TOUR)).rejects.toThrow()

    // Bloquer là-dessus transformerait une attente de 20 s en panne de provider pour tout le run.
    codex.erreur = undefined
    await expect(registry.send('codex', UN_TOUR)).resolves.toMatchObject({ text: 'ok' })
    expect(codex.appels).toBe(2)
  })

  it('le mur d’un provider ne ferme pas la porte des AUTRES — discriminant', async () => {
    const codex = new FauxProvider('codex')
    const claude = new FauxProvider('claude')
    const registry = new ProviderRegistry().register(codex).register(claude)

    codex.erreur = MUR_DE_QUOTA
    await expect(registry.send('codex', UN_TOUR)).rejects.toThrow()

    await expect(registry.send('claude', UN_TOUR)).resolves.toMatchObject({ text: 'ok' })
    expect(claude.appels).toBe(1)
  })

  it('AUCUNE sonde automatique : le temps qui passe ne redéclenche aucun appel payant', async () => {
    const codex = new FauxProvider('codex')
    const registry = new ProviderRegistry().register(codex)

    codex.erreur = MUR_DE_QUOTA
    await expect(registry.send('codex', UN_TOUR)).rejects.toThrow()
    await expect(registry.send('codex', UN_TOUR)).rejects.toThrow(/quota/i)

    // Re-tester periodiquement si le quota est revenu COUTERAIT du quota, pour une verification que
    // personne n'a demandee. Meme six heures plus tard, rien ne repart de soi-meme : c'est l'utilisateur
    // qui leve le mur en relancant l'app, au moment ou il veut travailler.
    codex.erreur = undefined
    vi.setSystemTime(new Date('2026-08-06T16:00:00Z'))
    await expect(registry.send('codex', UN_TOUR)).rejects.toThrow(/quota/i)
    expect(codex.appels).toBe(1)
  })

  it('le refus dit COMMENT lever le mur — sinon il ressemble a une impasse', async () => {
    const codex = new FauxProvider('codex')
    const registry = new ProviderRegistry().register(codex)
    codex.erreur = MUR_DE_QUOTA
    await expect(registry.send('codex', UN_TOUR)).rejects.toThrow()

    await expect(registry.send('codex', UN_TOUR)).rejects.toThrow(/relancer l'app/i)
  })
})

/**
 * LE MUR DOIT ÊTRE PAR COMPTE, PAS PAR PROVIDER.
 *
 * Constaté le 2026-08-07 en cadrant le multi-comptes Claude : `quotaWalls` est indexé sur `route.id`,
 * l'id du PROVIDER. Deux abonnements Claude distincts (deux `CLAUDE_CONFIG_DIR`) partagent donc le
 * même mur — le quota épuisé de l'un condamne l'autre, alors que c'est exactement pour cela qu'on
 * paie deux abonnements. Le mur doit porter sur le COUPLE (provider, compte actif).
 */
describe('mur de quota — isolation par compte', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-08-07T10:00:00Z'))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('le quota épuisé d’un compte ne mure PAS l’autre compte', async () => {
    const claude = new FauxProvider('claude')
    let compteActif = 'compte-A'
    const registry = new ProviderRegistry(undefined, undefined, () => compteActif).register(claude)

    // Compte A épuise son quota : il est mure.
    claude.erreur = MUR_DE_QUOTA
    await expect(registry.send('claude', UN_TOUR)).rejects.toThrow()
    claude.erreur = undefined
    await expect(registry.send('claude', UN_TOUR)).rejects.toThrow(/quota/i)
    const appelsApresMurA = claude.appels

    // Bascule sur le compte B : son quota est INTACT, l'appel doit PARTIR.
    compteActif = 'compte-B'
    const resultat = await registry.send('claude', UN_TOUR)
    expect(resultat.text).toBe('ok')
    expect(claude.appels).toBe(appelsApresMurA + 1)
  })

  it('le mur du compte A tient toujours quand on y revient', async () => {
    const claude = new FauxProvider('claude')
    let compteActif = 'compte-A'
    const registry = new ProviderRegistry(undefined, undefined, () => compteActif).register(claude)

    claude.erreur = MUR_DE_QUOTA
    await expect(registry.send('claude', UN_TOUR)).rejects.toThrow()
    claude.erreur = undefined

    compteActif = 'compte-B'
    await registry.send('claude', UN_TOUR)

    // Retour sur A : le mur ne doit pas avoir ete efface par le passage sur B.
    compteActif = 'compte-A'
    await expect(registry.send('claude', UN_TOUR)).rejects.toThrow(/quota/i)
  })

  it('ChatGPT : le compte épuisé est nommé, le geste renvoie à Réglages, l’autre compte repart', async () => {
    const codex = new FauxProvider('codex')
    let compteActif = 'default'
    const registry = new ProviderRegistry(
      undefined,
      undefined,
      () => compteActif,
      undefined,
      (_fournisseur, compte) => (compte === 'default' ? 'pro@example.com' : undefined)
    ).register(codex)

    codex.erreur = MUR_DE_QUOTA
    await expect(registry.send('codex', UN_TOUR)).rejects.toThrow(
      /Tous les comptes possibles sont vides\. Le compte « pro@example\.com » a son quota épuisé.*bascule sur un autre compte ChatGPT dans Réglages/
    )
    codex.erreur = undefined
    compteActif = 'compte-2'
    await expect(registry.send('codex', UN_TOUR)).resolves.toMatchObject({ text: 'ok' })
  })

  it('sans resolveur de compte, le comportement d’avant est INCHANGÉ (non-régression)', async () => {
    const codex = new FauxProvider('codex')
    const registry = new ProviderRegistry().register(codex)
    codex.erreur = MUR_DE_QUOTA
    await expect(registry.send('codex', UN_TOUR)).rejects.toThrow()
    codex.erreur = undefined
    await expect(registry.send('codex', UN_TOUR)).rejects.toThrow(/quota/i)
    expect(codex.appels).toBe(1)
  })
})

/**
 * UN QUOTA ÉPUISÉ NE COUPE PLUS LE TRAVAIL TANT QU'UN COMPTE PEUT LE PORTER.
 *
 * Le registre joue lui-même tout relais invisible ; il confie les autres à l'appelant par
 * `basculeVers`. Deux rotations ont déjà été retirées : elles changeaient le compte actif de
 * l'application, sans le dire. Ici, chaque cas vérifie aussi ce qui ne bouge PAS.
 */
const HEBDO = "You've hit your weekly limit · resets Nov 12, 4am (Europe/Paris)"
const SESSION = "You've hit your session limit · resets 11:30pm (Europe/Paris)"
const LIMITE_OPUS = "You've reached your Opus limit. Switch to another model to continue."

describe('quota épuisé — relais vers un autre compte', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-09T18:27:00Z'))
    vi.spyOn(console, 'info').mockImplementation(() => undefined)
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  const CLAUDES = [compte('claude', 'A', 10), compte('claude', 'B', 20), compte('claude', 'C', 30)]
  const CHATGPT = compte('codex', 'X', 5)
  /** Les comptes nommés dans `refus` répondent ce texte ; les autres réussissent. */
  const monter = (
    refus: Record<string, string>,
    options: Parameters<typeof monterBanc>[0] = {}
  ): Banc =>
    monterBanc({
      comptes: [...CLAUDES, CHATGPT],
      repondre: ({ compte: id }) => (refus[id] ? { erreur: refusClaude(refus[id]) } : undefined),
      ...options
    })

  it('deux comptes vides d’affilée : chacun est essayé une fois, chaque saut se dit', async () => {
    const banc = monter({ A: HEBDO, B: SESSION })
    await expect(banc.envoyer({ model: 'claude-opus-5-5' })).resolves.toMatchObject({ text: 'ok' })
    expect(parcours(banc)).toEqual([
      'claude/A/claude-opus-5-5',
      'claude/B/claude-opus-5-5',
      'claude/C/claude-opus-5-5'
    ])
    expect(banc.bascules.map(({ phrase }) => phrase)).toEqual([
      'Compte « A@exemple.fr » vide (quota épuisé) → suite sur « B@exemple.fr »',
      'Compte « B@exemple.fr » vide (quota épuisé) → suite sur « C@exemple.fr »'
    ])
    expect(banc.etat.actifs.claude).toBe('A')
  })

  it('tous les comptes Claude vides : le relais ChatGPT est confié à l’appelant, jamais joué ici', async () => {
    const banc = monter({ A: HEBDO, B: HEBDO, C: HEBDO })
    const erreur = await banc.echec({ model: 'claude-opus-5-5' })

    expect(erreur).toBeInstanceOf(ProviderCallError)
    expect(erreur).toMatchObject({ code: 'success', retryable: false })
    expect(erreur.basculeVers).toMatchObject({ fournisseur: 'codex', compte: 'X' })
    expect(erreur.basculeVers).not.toHaveProperty('modele')
    expect(banc.appels.every(({ fournisseur }) => fournisseur === 'claude')).toBe(true)
    expect(banc.bascules.at(-1)?.vers.fournisseur).toBe('codex')

    // Les murs sont connus : le relais suivant est rendu sans lancer un seul moteur.
    const suivante = await banc.echec({ model: 'claude-opus-5-5' })
    expect(suivante).toBeInstanceOf(ProviderCallError)
    expect(suivante.basculeVers).toMatchObject({ fournisseur: 'codex' })
    expect(banc.appels).toHaveLength(3)
  })

  it('l’appelant rejoue sur ChatGPT avec le compte rendu : l’appel y reste', async () => {
    const banc = monter({})
    await banc.envoyer({ compteImpose: 'X' }, 'codex')
    expect(parcours(banc)).toEqual(['codex/X'])
  })

  it('aucune cible : tous les comptes sont dits vides, et la reprise lit le PREMIER retour', async () => {
    const banc = monter({ A: HEBDO, B: SESSION }, { comptes: CLAUDES.slice(0, 2) })
    const { message, basculeVers } = await banc.echec()

    expect(basculeVers).toBeUndefined()
    expect(message).toContain('Tous les comptes possibles sont vides')
    expect(message).toContain("« A@exemple.fr » a son quota épuisé jusqu'au jeudi 12 novembre")
    expect(message).toContain("« B@exemple.fr » est vide jusqu'au lundi 9 novembre")
    expect(message).not.toContain('sans changer de compte')
    expect(estMurDeQuota(message)).toBe(true)
    expect(instantDeRetourAnnonce(message)).toBe(Date.parse('2026-11-09T22:30:00Z'))
  })

  it('une jauge lue juste après le refus lève le mur sans faire mentir le message', async () => {
    const banc = monter(
      {},
      {
        comptes: [compte('claude', 'A')],
        repondre: () => {
          banc.comptes[0] = compte('claude', 'A', 99, { mesureLe: Date.now() + 1 })
          return { erreur: refusClaude(HEBDO) }
        }
      }
    )
    const { message } = await banc.echec()
    expect(message).toContain("« A@exemple.fr » a son quota épuisé jusqu'au jeudi 12 novembre")
  })

  it('tous au-dessus du seuil : les derniers pour cent servent plutôt que d’arrêter le tour', async () => {
    const banc = monter(
      { A: HEBDO },
      { comptes: [compte('claude', 'A', 10), compte('claude', 'B', 97)] }
    )
    await banc.envoyer()
    expect(parcours(banc)).toEqual(['claude/A', 'claude/B'])
  })

  it('appelant qui ne sait pas rejouer : il garde son compte presque vide jusqu’au vrai refus', async () => {
    const banc = monter({}, { comptes: [compte('claude', 'A', 97), CHATGPT] })
    await banc.envoyer({ onBascule: undefined })
    expect(parcours(banc)).toEqual(['claude/A'])

    // Le même appel, d'un appelant qui rejoue : le relais lui est confié avant la coupure.
    const erreur = await banc.echec()
    expect(erreur.basculeVers).toMatchObject({ fournisseur: 'codex' })
    expect(erreur.message).toContain('presque vide (97 % sur Session)')
    expect(estMurDeQuota(erreur.message)).toBe(false)
    // Jumeau : une jauge pleine ne laisse rien, « presque » serait faux.
    const plein = monter({}, { comptes: [compte('claude', 'A', 100), CHATGPT] })
    expect((await plein.echec()).message).toContain('est vide (100 % sur Session)')
  })

  it('un témoin de bascule en panne ne casse pas l’appel', async () => {
    const banc = monter({ A: HEBDO })
    const onBascule = (): never => {
      throw new Error('écran fermé')
    }
    await expect(banc.envoyer({ onBascule })).resolves.toMatchObject({ text: 'ok' })
  })

  it('un rate-limit PASSAGER ne pose aucun mur et ne change pas de compte', async () => {
    const banc = monter({ A: 'HTTP 429 — rate limit exceeded, retry after 20s' })
    await expect(banc.envoyer()).rejects.toThrow(/429/)
    await expect(banc.envoyer()).rejects.toThrow(/429/)
    expect(parcours(banc)).toEqual(['claude/A', 'claude/A'])
    expect(banc.bascules).toEqual([])
  })

  it('un compte de relais déconnecté est sauté ; celui de l’appel, lui, arrête le tour', async () => {
    const deconnecte = 'Failed to authenticate: this login reached its time limit'
    const saute = monter({ A: HEBDO, B: deconnecte })
    await saute.envoyer()
    expect(parcours(saute)).toEqual(['claude/A', 'claude/B', 'claude/C'])

    const arrete = monter({ A: deconnecte })
    expect((await arrete.echec()).message).toMatch(/La connexion du compte « A@exemple\.fr »/)
    expect(parcours(arrete)).toEqual(['claude/A'])
  })

  it('un appel annulé pendant son refus n’est pas relancé ailleurs', async () => {
    const stop = new AbortController()
    const repondre = (): Reponse => {
      stop.abort('Stop')
      return { erreur: refusClaude(HEBDO) }
    }
    const banc = monter({}, { comptes: CLAUDES, repondre })
    await expect(banc.envoyer({ signal: stop.signal })).rejects.toThrow()
    expect(banc.appels).toHaveLength(1)
  })

  it('le coût et les gestes du compte refusé ne disparaissent pas du résultat', async () => {
    const geste = (summary: string): ExecutionEvidence => ({
      type: 'command_execution',
      kind: 'mutation',
      status: 'completed',
      ok: true,
      summary
    })
    const refus = refusClaude(HEBDO, { inputTokens: 100, outputTokens: 10, costUsd: 0.2 })
    attacherEvidenceALErreur(refus, [geste('écrit a.ts')])
    const reussite = {
      usage: { inputTokens: 50, outputTokens: 5, costUsd: 0.1 },
      executionEvidence: [geste('écrit b.ts')]
    }
    const banc = monter(
      {},
      {
        comptes: CLAUDES,
        repondre: (_appel, rang) => (rang === 0 ? { erreur: refus } : { resultat: reussite })
      }
    )
    const { usage, executionEvidence } = await banc.envoyer()
    expect(usage).toMatchObject({ inputTokens: 150, outputTokens: 15 })
    expect(usage?.costUsd).toBeCloseTo(0.3)
    expect(executionEvidence?.map(({ summary }) => summary)).toEqual(['écrit a.ts', 'écrit b.ts'])
  })

  describe('limite d’un seul modèle', () => {
    it('même modèle sur un autre compte d’abord, puis le modèle voisin sur le compte de l’appel', async () => {
      const banc = monter(
        {},
        {
          comptes: [...CLAUDES.slice(0, 2), CHATGPT],
          repondre: ({ modele }) =>
            modele?.includes('opus') ? { erreur: refusClaude(LIMITE_OPUS) } : undefined
        }
      )
      await banc.envoyer({ model: 'claude-opus-5-5', reasoningEffort: 'high' })
      expect(parcours(banc)).toEqual([
        'claude/A/claude-opus-5-5',
        'claude/B/claude-opus-5-5',
        'claude/A/claude-sonnet-5-5'
      ])
      expect(banc.appels[2].options.reasoningEffort).toBe('high')
      expect(banc.appels[2].options.compteImpose).toBeUndefined()

      // Le compte reste ouvert aux autres modèles ; l'opus, lui, n'est plus retenté avant une heure.
      await banc.envoyer({ model: 'claude-sonnet-5-5' })
      await banc.envoyer({ model: 'claude-opus-5-5' })
      expect(parcours(banc).slice(3)).toEqual([
        'claude/A/claude-sonnet-5-5',
        'claude/A/claude-sonnet-5-5'
      ])
      vi.setSystemTime(Date.now() + 60 * 60_000)
      await banc.envoyer({ model: 'claude-opus-5-5' })
      expect(parcours(banc)[5]).toBe('claude/A/claude-opus-5-5')
    })

    it('modèle non demandé : le refus le nomme, et son voisin prend la suite', async () => {
      const banc = monter(
        {},
        {
          comptes: [CLAUDES[0]],
          repondre: ({ modele }) => (modele ? undefined : { erreur: refusClaude(LIMITE_OPUS) })
        }
      )
      await banc.envoyer()
      expect(parcours(banc)).toEqual(['claude/A', 'claude/A/sonnet'])
    })

    it('sans voisin ni autre compte, le refus garde son texte : il dit quel modèle changer', async () => {
      const refus = "You've reached your Sonnet limit. Switch to another model to continue."
      const banc = monter({ A: refus }, { comptes: [CLAUDES[0]] })
      const { message } = await banc.echec({ model: 'claude-sonnet-5-5' })
      expect(message).toBe(`Claude a interrompu l'appel : ${refus}`)
      expect(banc.appels).toHaveLength(1)
    })

    it('« context limit » n’est la limite d’aucun modèle : le compte ne change pas', async () => {
      const banc = monter({ A: "You've hit your context limit." })
      await expect(banc.envoyer({ model: 'claude-opus-5-5' })).rejects.toThrow(/context limit/)
      expect(banc.appels).toHaveLength(1)
    })
  })

  describe('fournisseurs sans relais propre', () => {
    const individuel = 'agy : Individual quota reached. Resets in 3h3m4s.'
    const GEMINIS = [compte('agy', 'G1', 10), compte('agy', 'G2')]

    it.each(['agy', 'grok'])('%s vide : la suite est confiée à Claude', async (fournisseur) => {
      const banc = monter(
        {},
        {
          comptes: [...GEMINIS, ...CLAUDES, CHATGPT],
          actifs: { claude: 'A', codex: 'X', agy: 'G1' },
          repondre: () => ({ erreur: new Error(individuel) })
        }
      )
      const erreur = await banc.echec({}, fournisseur)
      expect(erreur).toBeInstanceOf(ProviderCallError)
      expect(erreur.basculeVers).toMatchObject({ fournisseur: 'claude', compte: 'A' })
      expect(banc.appels).toHaveLength(1)
    })

    it('agy n’a qu’une session : son autre compte n’est jamais une cible', async () => {
      const banc = monter(
        {},
        {
          comptes: GEMINIS,
          actifs: { agy: 'G1' },
          repondre: () => ({ erreur: new Error(individuel) })
        }
      )
      expect((await banc.echec({}, 'agy')).message).toContain('dans Réglages, carte Gemini')
      expect(parcours(banc)).toEqual(['agy/G1'])
    })

    it('sans compte, la marge des autres n’est relevée qu’après un refus', async () => {
      const relever = vi.fn(async () => CLAUDES)
      const grok = new FauxProvider('grok')
      const registry = new ProviderRegistry(undefined, undefined, undefined, undefined, undefined, {
        relever,
        amenerLaSession: async () => 'suivie'
      }).register(grok)
      await registry.send('grok', UN_TOUR)
      expect(relever).not.toHaveBeenCalled()

      grok.erreur = new Error(individuel)
      await expect(registry.send('grok', UN_TOUR)).rejects.toHaveProperty('basculeVers.compte', 'A')
      expect(relever).toHaveBeenCalledTimes(1)
    })
  })

  describe('comptes libres : ce qui est suspendu doit-il encore attendre ?', () => {
    it('compte les Claude et ChatGPT qui répondraient, sans lancer aucun appel', async () => {
      const banc = monter({}, { comptes: [compte('agy', 'G1', 10), ...CLAUDES, CHATGPT] })
      expect(await banc.registry.comptesLibres()).toBe(CLAUDES.length + 1)
      expect(banc.appels).toEqual([])
    })

    it('un compte refusé, ou plein selon sa mesure, ne compte plus', async () => {
      const banc = monter(
        { A: HEBDO },
        { comptes: [compte('claude', 'A', 10), compte('claude', 'B', 100), CHATGPT] }
      )
      await banc.echec()
      expect(await banc.registry.comptesLibres()).toBe(1)

      banc.comptes = [compte('claude', 'A', 10), compte('claude', 'B', 100)]
      expect(await banc.registry.comptesLibres()).toBe(0)
    })

    it('sans relais branché, aucun', async () => {
      expect(await new ProviderRegistry().comptesLibres()).toBe(0)
    })
  })

  describe('session reprise', () => {
    it('le compte de relais reprend la session, une fois posée chez lui', async () => {
      const amenees: string[] = []
      const banc = monter(
        { A: HEBDO },
        {
          amenerLaSession: async (id, { resumeSessionId }) => {
            amenees.push(`${id}:${resumeSessionId}`)
            return 'suivie'
          }
        }
      )
      await banc.envoyer({ resumeSessionId: 's-1' })
      expect(banc.appels.map(({ compte: id, session }) => [id, session])).toEqual([
        ['A', 's-1'],
        ['B', 's-1']
      ])
      // Chez A aussi : un tour précédent a pu la continuer ailleurs.
      expect(amenees).toEqual(['A:s-1', 'B:s-1'])
    })

    it.each(['absente', 'echec'] as const)(
      'session %s chez le relais : l’appelant, qui a le fil entier, rejoue',
      async (suivi) => {
        const banc = monter({ A: HEBDO }, { amenerLaSession: async () => suivi })
        const erreur = await banc.echec({ resumeSessionId: 's-1' })
        expect(erreur.basculeVers).toMatchObject({ fournisseur: 'claude', compte: 'B' })
        expect(parcours(banc)).toEqual(['claude/A'])
      }
    )
  })
})

/** La même reprise, avec les vrais fichiers : le faux Claude relit sa session et y ajoute son tour. */
describe('session reprise d’un compte à l’autre, sur le disque', () => {
  it('le 2e compte reprend tout le fil, puis le compte choisi retrouve le tour fait ailleurs', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const cwd = join('D:', 'projet')
    const dossiers: Record<string, string> = {
      A: mkdtempSync(join(tmpdir(), 'compte-a-')),
      B: mkdtempSync(join(tmpdir(), 'compte-b-'))
    }
    const session = (id: string): string =>
      join(dossiers[id], 'projects', encoderCheminCli(cwd), 's-1.jsonl')
    mkdirSync(join(dossiers.A, 'projects', encoderCheminCli(cwd)), { recursive: true })
    writeFileSync(session('A'), 'tour 1\n')

    const lues: string[] = []
    const banc = monterBanc({
      comptes: [compte('claude', 'A', 10), compte('claude', 'B', 10)],
      repondre: ({ compte: id }, rang) => {
        lues.push(readFileSync(session(id), 'utf8'))
        if (rang === 0) return { erreur: refusClaude(HEBDO) }
        writeFileSync(session(id), `tour fait chez ${id}\n`, { flag: 'a' })
        return undefined
      },
      amenerLaSession: (id, { resumeSessionId }) =>
        suivreSessionEntreComptes({
          comptes: Object.values(dossiers),
          vers: dossiers[id],
          cwd,
          sessionId: resumeSessionId!
        })
    })
    await banc.envoyer({ resumeSessionId: 's-1' })
    banc.comptes[0] = compte('claude', 'A', 2, { mesureLe: Date.now() + 1 })
    await new Promise((regler) => setTimeout(regler, 10))
    await banc.envoyer({ resumeSessionId: 's-1' })

    expect(parcours(banc)).toEqual(['claude/A', 'claude/B', 'claude/A'])
    expect(lues).toEqual(['tour 1\n', 'tour 1\n', 'tour 1\ntour fait chez B\n'])
    vi.restoreAllMocks()
  })
})

/**
 * QUOTA ÉPUISÉ EN PLEIN TOUR, SANS AUCUN AUTRE COMPTE.
 *
 * Cas réel : un appel de 31 min et 96 blocs de texte, fini sur « You've hit your session limit ». Le texte
 * affiché est réel : il reste. Rien ne se rejoue (il serait doublé), et l'erreur nomme le compte épuisé.
 */
describe('quota épuisé après du texte, sans autre compte', () => {
  it('une bascule faite à la main pendant l’appel n’est pas écrasée : le message nomme le compte appelé', async () => {
    const banc = monterBanc({
      repondre: () => {
        banc.etat.actifs.claude = 'C'
        return { avant: { delta: 'Je commence…' }, erreur: refusClaude(SESSION) }
      }
    })
    const erreur = await banc.echec()
    expect(erreur).toBeInstanceOf(ProviderCallError)
    expect(erreur.message).toContain('« A@exemple.fr »')
    expect(erreur.message).not.toContain('C@exemple.fr')
    expect(banc.etat.actifs.claude).toBe('C')
    expect(banc.textes).toEqual(['Je commence…'])
    expect(parcours(banc)).toEqual(['claude/A'])
  })

  it('sans compte (autre fournisseur), le refus reste celui d’avant — inchangé', async () => {
    const banc = monterBanc({ actifs: {}, repondre: () => ({ erreur: refusClaude(HEBDO) }) })
    expect((await banc.echec({}, 'grok')).message).toBe(`Claude a interrompu l'appel : ${HEBDO}`)
  })
})
