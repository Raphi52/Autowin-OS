import { describe, expect, it } from 'vitest'
import { estRefusDeConnexion } from '../../shared/refus-de-connexion'
import { describeChatTurnFailure } from './provider-failure-diagnosis'
import { ProviderRegistry } from './registry'
import { ProviderCallError, type ProviderAdapter } from './types'

/** L'erreur telle que l'adaptateur Claude la lève, relevée dans `turn-journals/`. */
const refus = (): ProviderCallError =>
  new ProviderCallError(
    "Claude a interrompu l'appel : Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign in again, or use `claude setup-token` and set CLAUDE_CODE_OAUTH_TOKEN for unattended jobs",
    { code: 'success', retryable: false }
  )

const NOMS: Record<string, string> = { default: 'Compte par défaut', 'compte-3': 'a@example.com' }

function registre(
  erreur: Error,
  choisi?: string
): { registry: ProviderRegistry; appels: () => number } {
  let appels = 0
  const claude: ProviderAdapter = {
    id: 'claude',
    async auth() {
      return true
    },
    // eslint-disable-next-line require-yield
    async *send() {
      appels += 1
      throw erreur
    }
  }
  const registry = new ProviderRegistry(
    undefined,
    undefined,
    () => 'default',
    () => (choisi ? { id: choisi, nom: NOMS[choisi] } : undefined),
    (_fournisseur, compte) => NOMS[compte]
  ).register(claude)
  return { registry, appels: () => appels }
}

const echec = async (registry: ProviderRegistry): Promise<Error> =>
  registry.send('claude', [{ role: 'user', content: 'relance' }]).then(
    () => Promise.reject(new Error('le tour aurait dû échouer')),
    (e: Error) => e
  )

/*
 * Deux comptes étaient connectés, un seul avait expiré. Le message anglais du CLI ne disait pas
 * lequel : chaque tour du fil échouait alors qu'un autre compte répondait au même moment.
 */
describe('connexion expirée : le tour dit quel compte est en cause', () => {
  it('compte actif : il est nommé, aucun autre n’est essayé', async () => {
    const { registry, appels } = registre(refus())
    const e = await echec(registry)
    expect(e.message).toMatch(/La connexion du compte « Compte par défaut » a expiré/)
    expect(e.message).toMatch(/sans changer de compte/)
    expect(appels()).toBe(1)
  })

  it('compte choisi pour le fil : c’est lui qui est nommé', async () => {
    const e = await echec(registre(refus(), 'compte-3').registry)
    expect(e.message).toMatch(/La connexion du compte « a@example\.com » a expiré/)
  })

  it('le refus d’origine reste cité : le bouton « Se reconnecter » et le plan de lots le relisent', async () => {
    const e = await echec(registre(refus()).registry)
    expect(estRefusDeConnexion(e.message)).toBe(true)
    expect(e).toBeInstanceOf(ProviderCallError)
    expect((e as ProviderCallError).retryable).toBe(false)
  })

  it('reconnecté, le compte repart tout de suite : aucun mur ne reste posé', async () => {
    const { registry, appels } = registre(refus())
    await echec(registry)
    await echec(registry)
    expect(appels()).toBe(2)
  })

  it('le message du fil finit par le geste à faire, en français', async () => {
    const e = await echec(registre(refus()).registry)
    const affiche = describeChatTurnFailure({ provider: 'claude', message: e.message })
    expect(affiche).toMatch(/→ .*« Se reconnecter »/)
  })

  it('refus du réseau (403) : le message ne prétend pas que la connexion a expiré', async () => {
    const cloudflare = 'Failed to authenticate. API Error: 403 Attention Required! | Cloudflare'
    const e = await echec(registre(new Error(cloudflare)).registry)
    expect(e.message).toMatch(/La connexion du compte « Compte par défaut » est refusée/)
    expect(e.message).not.toMatch(/a expiré/)
  })

  it('une autre panne garde son message', async () => {
    const e = await echec(registre(new Error('claude CLI exit 1')).registry)
    expect(e.message).toBe('claude CLI exit 1')
  })
})
