import { describe, expect, it } from 'vitest'
import { erreurDeBoucle } from '../chat/coupe-boucle'
import type { Cible } from '../providers/bascule-auto'
import { attacherEvidenceALErreur } from '../providers/evidence-portee-par-erreur'
import { ProviderCallError, type ExecutionEvidence } from '../providers/types'
import type { ContexteDuTour } from './contexte-du-tour'
import { reprendreApresErreur, type RelaisDeLEnvoi } from './reprise-apres-erreur'

/** Le strict nécessaire du tour pour décider du rejeu : ce que la fonction lit avant de trancher. */
function tour(deja: { gestes?: ExecutionEvidence[]; textes?: string[] } = {}): {
  tour: ContexteDuTour
  evenements: Array<{ kind: string }>
} {
  const evenements: Array<{ kind: string }> = []
  const contexte = {
    etat: {
      sessionEnCours: undefined,
      repliApresRefusTente: false,
      tracesDuTour: deja.gestes ?? [],
      textesDuTour: deja.textes ?? []
    },
    emit: (e: { kind: string }) => evenements.push(e),
    provider: 'claude',
    signal: undefined,
    resumeSessionId: undefined,
    convo: []
  } as unknown as ContexteDuTour
  return { tour: contexte, evenements }
}

const relaisVierge = (): RelaisDeLEnvoi => ({
  refusees: new Set(),
  confiees: new Set(),
  premierEssai: 0,
  preuves: [],
  textes: []
})

const envoi = (error: unknown, relais = relaisVierge()) => ({
  error,
  i: 0,
  attempt: 0,
  streamId: 's',
  attemptStreamedPrefix: '',
  options: {},
  prompt: { system: '', user: '' },
  callStartedAt: 0,
  relais,
  promptObserve: true,
  repartirSansSession: () => undefined,
  partirSurLeRelais: (cible: Cible) => {
    relais.cible = cible
  }
})

describe('reprendreApresErreur — un compte vide passe la main', () => {
  const CIBLE: Cible = { fournisseur: 'codex', compte: 'X', nom: 'x@exemple.fr', raison: 'Relais' }
  const vide = (cible = CIBLE): ProviderCallError => {
    const erreur = new ProviderCallError(
      'Le compte « A » a son quota épuisé. La suite peut partir sur « x@exemple.fr ». Refus du fournisseur : limite',
      { retryable: false }
    )
    erreur.basculeVers = cible
    return erreur
  }

  it('une erreur non rejouable repart quand même, si le registre confie un relais', async () => {
    const relais = relaisVierge()
    const { tour: t } = tour()
    await expect(reprendreApresErreur(t, envoi(vide(), relais) as never)).resolves.toBe(1)
    expect(relais).toMatchObject({ cible: CIBLE, premierEssai: 1 })
  })

  it('la même cible deux fois sans un refus de plus : le tour s’arrête, sans promettre de suite', async () => {
    const relais = relaisVierge()
    const { tour: t } = tour()
    await reprendreApresErreur(t, envoi(vide(), relais) as never)
    const redite = vide()
    await expect(reprendreApresErreur(t, envoi(redite, relais) as never)).rejects.toBe(redite)
    expect(redite.message).toContain('le tour s’arrête')
    expect(redite.message).toContain('Refus du fournisseur : limite')
    expect(redite.message).not.toContain('La suite peut partir')
    // Jumeaux : un autre modèle du même compte est une autre cible, et un refus de plus rouvre la première.
    const voisin = vide({ ...CIBLE, modele: 'gpt-5.6' })
    await expect(reprendreApresErreur(t, envoi(voisin, relais) as never)).resolves.toBe(1)
    relais.refusees.add('un autre compte')
    await expect(reprendreApresErreur(t, envoi(vide(), relais) as never)).resolves.toBe(1)
  })

  it('un compte écarté sans être appelé ne laisse ni appel échoué ni nouvel essai dans la trace', async () => {
    const { tour: t, evenements } = tour()
    await reprendreApresErreur(t, { ...envoi(vide()), promptObserve: false } as never)
    expect(evenements).toEqual([])
    await reprendreApresErreur(t, envoi(vide()) as never)
    expect(evenements.map((e) => e.kind)).toEqual(['prompt-call', 'retry'])
  })
})

describe('reprendreApresErreur — le relevé laissé au relais', () => {
  const CIBLE: Cible = { fournisseur: 'claude', compte: 'A', raison: 'Relais' }
  const commande = (command: string, exitCode?: number): ExecutionEvidence => ({
    type: 'run_command',
    kind: 'verification',
    status: 'completed',
    ok: true,
    summary: '',
    command,
    ...(exitCode === undefined ? {} : { exitCode })
  })
  /** Le compte est vide : ce que le relais trouve dans le fil du tour. */
  async function releve(
    deja: Parameters<typeof tour>[0],
    coupes: Array<{ texte?: string; gestes?: ExecutionEvidence[] }> = [{}],
    convo: string[] = []
  ): Promise<string[]> {
    const { tour: t } = tour(deja)
    t.convo.push(...convo)
    const relais = relaisVierge()
    for (const [rang, { texte = '', gestes = [] }] of coupes.entries()) {
      const erreur = new ProviderCallError('compte vide', { retryable: false })
      erreur.basculeVers = { ...CIBLE, compte: `compte-${rang}` }
      attacherEvidenceALErreur(erreur, gestes)
      await reprendreApresErreur(t, {
        ...envoi(erreur, relais),
        attemptStreamedPrefix: texte
      } as never)
    }
    return t.convo
  }

  it('rien de fait ni d’écrit : aucun relevé', async () => {
    expect(await releve({})).toEqual([])
  })

  it('borne le relevé et dit combien de gestes manquent', async () => {
    const gestes = Array.from({ length: 45 }, (_, n) => commande(`npm run etape-${n}`, 0))
    const [texte, ...autres] = await releve({ gestes, textes: ['x'.repeat(50_000)] })
    expect(autres).toEqual([])
    expect(texte).toContain('gestes plus anciens omis : 5')
    expect(texte).not.toContain('etape-4 ')
    expect(texte).toContain('run_command : npm run etape-5 → code 0')
    expect(texte).toContain('run_command : npm run etape-44 → code 0')
    expect(texte.length).toBeLessThan(21_000)
    // Jumeau : à la borne exacte, rien n'est omis, et rien ne le prétend.
    expect((await releve({ gestes: gestes.slice(0, 40) }))[0]).not.toContain('omis')
  })

  it('une commande trop longue garde son code de sortie', async () => {
    const [texte] = await releve({ gestes: [commande(`node -e "${'a'.repeat(900)}"`, 3)] })
    expect(texte).toMatch(/a… → code 3$/m)
  })

  it('un geste échoué sans code connu le dit', async () => {
    const [texte] = await releve({
      gestes: [{ ...commande('npm ci'), ok: false, status: 'failed' }]
    })
    expect(texte).toContain('run_command : npm ci → échec')
  })

  it('un outil sans cible est nommé une seule fois', async () => {
    const geste = { type: 'call_mcp_tool', kind: 'other', status: 'completed', ok: true } as const
    const [texte] = await releve({
      gestes: [
        { ...geste, summary: 'call_mcp_tool' },
        { ...geste, type: 'verify', summary: 'suite complète' }
      ]
    })
    expect(texte).toContain('\n- call_mcp_tool\n- verify : suite complète')
  })

  it('deux comptes vidés de suite : un seul relevé, les gestes et les textes des deux', async () => {
    const convo = await releve({ gestes: [commande('git tag v1')] }, [
      { texte: 'Premier essai.', gestes: [commande('git tag v2')] },
      { texte: 'Second essai.', gestes: [commande('git tag v3')] }
    ])
    expect(convo).toHaveLength(1)
    for (const cite of [
      'git tag v1',
      'git tag v2',
      'git tag v3',
      'Premier essai.',
      'Second essai.'
    ])
      expect(convo[0].split(cite)).toHaveLength(2)
  })

  it('ne répète pas un texte que le fil du tour porte déjà', async () => {
    const dit = 'TU AS ÉMIS: Je regarde l’état.'
    const convo = await releve(
      { gestes: [commande('git tag v1')], textes: ['Je regarde l’état.', 'J’ai posé le tag.'] },
      [{}],
      [dit]
    )
    expect(convo[0]).toBe(dit)
    expect(convo[1]).not.toContain('Je regarde l’état.')
    expect(convo[1]).toContain('J’ai posé le tag.')
  })
})

describe('reprendreApresErreur — l’arrêt du coupe-circuit', () => {
  /*
   * conv-2368 (04/12/2026) : le coupe-circuit arrête le tour (8 refus de la copie de travail) ;
   * l'erreur, un simple `Error`, passait pour « ordinaire » et était rejouée aussitôt : le rejeu
   * a relu les mêmes fichiers, renvoyé les mêmes 8 modifications au même endroit, et s'est fait
   * couper pareil 86 s plus tard.
   */
  it('n’est pas rejoué : l’erreur remonte, aucun « retry »', async () => {
    const { tour: t, evenements } = tour()
    const boucle = erreurDeBoucle(
      "boucle détectée : 8 essais d'affilée sans un seul outil réussi — tour arrêté"
    )
    await expect(reprendreApresErreur(t, envoi(boucle) as never)).rejects.toBe(boucle)
    expect(evenements.map((e) => e.kind)).not.toContain('retry')
  })

  it('jumeau : la même phrase dans une erreur ordinaire reste rejouée une fois', async () => {
    const { tour: t, evenements } = tour()
    const ordinaire = new Error('boucle détectée : ancien format')
    await expect(reprendreApresErreur(t, envoi(ordinaire) as never)).resolves.toBe(1)
    expect(evenements.map((e) => e.kind)).toContain('retry')
  })
})
