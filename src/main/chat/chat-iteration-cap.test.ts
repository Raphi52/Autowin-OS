import { describe, expect, it } from 'vitest'
import { argumentsDuPilote, bancDuTour } from './banc-du-tour-de-chat.test-helpers'
import { jouerLePilote, type Etape } from './banc-du-pilote.test-helpers'
import { CAP_ITERATIONS_TOUR } from '../agent-pilot/agent-pilot'

const lecture = (numero: number): Etape[] => [
  { texte: `<cmd>{"name":"read_file","args":{"path":"src/f${numero}.ts"}}</cmd>` }
]
const DEMANDE = 'corrige la fonction de tri'

/** Un tour dont le modèle lit un fichier de plus à chaque appel, sans jamais conclure. */
const tourSansConclusion = (cap: number, appels: Etape[][] = []) =>
  jouerLePilote({ demande: DEMANDE, appels, ensuite: lecture, cap })

/**
 * LE CAP D'ITÉRATIONS RELEVÉ N'ATTEIGNAIT JAMAIS L'APPLICATION.
 *
 * Mesuré en pilotant l'app le 2026-08-19 : un scout lancé dans le chat a rendu
 * « ⚠️ Le tour a échoué — Cap d'itérations (6) atteint sans réponse finale » et AUCUN tableau de
 * candidats. Or `AgentPilot.chat` documente son cap par défaut à 12, relevé de 6 le 2026-07-29 avec
 * un motif explicite : « la règle anti-abandon lui demande de CHERCHER, ESSAYER puis NETTOYER : il
 * faut de quoi le faire ».
 *
 * Le seul chemin de chat interactif passait `policy?.maxIterations ?? 6` : la police est absente
 * quand un humain tape dans le composer, donc le repli s'appliquait toujours et annulait
 * silencieusement le relèvement. Un défaut par valeur par défaut concurrente — la signature disait
 * 12, la production faisait 6, et le commentaire qui justifiait 12 décrivait un monde inexistant.
 */
describe('cap d’itérations — une seule valeur par défaut, celle qui est documentée', () => {
  /*
   * L'ASSERTION VERROUILLAIT UN CHIFFRE, PLUS UN COMPORTEMENT. Demande utilisateur du 2026-09-04 :
   * « ENLEVE CE PUTAIN DE BLOQUAGE DE BUDGET » — le compteur d'appels coupait des tours engagés
   * sans rien mesurer du coût réel. Ce qui reste exigé : le cap par défaut n'est JAMAIS plus serré
   * que les 12 documentés (il vaut 40 depuis l'integration du 2026-09-04, la depense reelle prenant
   * le relais du comptage d'appels).
   */
  it('le cap par défaut n’est jamais plus serré que les 12 documentés', () => {
    expect(CAP_ITERATIONS_TOUR).toBeGreaterThanOrEqual(12)
  })

  it('le chat interactif reçoit ce cap, une tâche garde le sien', async () => {
    const { lancer, chat, fil } = bancDuTour()
    const demande = [{ role: 'user' as const, content: 'Relis' }]
    await lancer(undefined, demande, fil)
    const tache = { background: true, readOnly: false, maxIterations: 3 }
    await lancer(undefined, demande, fil, undefined, undefined, tache)
    expect(chat.mock.calls.map((appel) => argumentsDuPilote(appel).maxIterations)).toEqual([
      CAP_ITERATIONS_TOUR,
      3
    ])
  })

  it('un tour lancé sans cap lit bien au-delà de douze fois, puis conclut', async () => {
    const appels = Array.from({ length: 20 }, (_, i) => lecture(i))
    const { envois, erreur } = await jouerLePilote({ demande: DEMANDE, appels, cap: undefined })
    expect(envois.length).toBeGreaterThan(20)
    expect(erreur).toBe('')
  })
})

/**
 * LE MESSAGE DE CAP MENTAIT SUR LE CHIFFRE QU'IL DONNE À DIAGNOSTIQUER.
 *
 * `grantRecoveryIteration` incrémente `iterationLimit` (jusqu'à huit motifs distincts : directive
 * tardive, tour muet, chiffre non vérifié, conclusion absente, échec taisé…). Mais l'erreur terminale
 * rapportait `maxIter`, la valeur INITIALE. Un tour qui avait réellement tourné neuf fois annonçait
 * donc « Cap d'itérations (6) » — et le seul nombre que l'utilisateur peut utiliser pour comprendre
 * ce qui s'est passé était faux.
 */
describe('message de cap — il rapporte le cap EFFECTIF', () => {
  it('un tour prolongé annonce le nombre d’appels réellement joués, pas son cap de départ', async () => {
    // Agir puis se taire est relancé : le tour y gagne un appel, et aucun texte ne peut servir de fin.
    // fix-ok: une phrase visible remplaçait l'erreur de cap ; le motif de relance est donc un tour muet
    const { envois, erreur } = await tourSansConclusion(3, [lecture(0), []])
    expect(envois.length).toBeGreaterThan(3)
    expect(erreur).toContain(`Cap d'itérations (${envois.length})`)
  })
})

/**
 * LE BUDGET DU TOUR N'ÉTAIT ANNONCÉ QU'AU DERNIER APPEL — trop tard pour changer de méthode.
 *
 * Mesuré le 2026-09-03 : douze itérations dépensées une par une en lecture, la seule
 * écriture tentée au douzième appel, et refusée. Le modèle n'a appris l'existence de son cap qu'en
 * 12/12, quand il ne pouvait plus que constater ce qu'il n'avait pas fait. Le manque n'est pas un
 * oubli du modèle : le moteur CONNAISSAIT le compte et ne le disait pas. L'annonce de mi-parcours
 * donne le reste ET le levier qui change quelque chose.
 */
describe('budget du tour — annoncé à mi-parcours, pas seulement au dernier appel', () => {
  it.each([6, 7])(
    'sur %i appels, elle tombe une fois, à mi-parcours, avec le levier',
    async (cap) => {
      const { envois } = await tourSansConclusion(cap)
      // Chaque envoi porte aussi les consignes d'avant : un total qui monte est une annonce de plus.
      const annonces = envois.map((envoi) => envoi.split('SYSTÈME — BUDGET DU TOUR').length - 1)
      expect(annonces).toEqual(envois.map((_, appel) => (appel < 3 ? 0 : 1)))
      // Le levier concret, plutôt qu'un appel à la prudence.
      expect(envois[3]).toContain('UN SEUL message')
      expect(envois.at(-1)).toContain('DERNIÈRE ITÉRATION')
    }
  )

  it('un tour de deux appels ne reçoit que la consigne de clôture', async () => {
    const { envois } = await tourSansConclusion(2)
    expect(envois).toHaveLength(2)
    expect(envois[1]).toContain('DERNIÈRE ITÉRATION')
    expect(envois.join('\n')).not.toContain('SYSTÈME — BUDGET DU TOUR')
  })
})
