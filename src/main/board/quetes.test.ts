/**
 * LES QUÊTES SE REMPLISSENT SEULES. Chaque cas rejoue de vraies formes de clôture et dit l'entrée qui
 * doit le faire échouer : une étape qu'il faudrait cocher à la main, un reste périmé, un « rien » pris
 * pour une étape.
 */
import { describe, expect, it } from 'vitest'
import type { DemandeDeLaCarte, StatutDemande } from '../../shared/carte-des-besoins'
import { messageDeVerification } from '../../shared/quetes'
import { demandesDuFil, type MessageStockePourLaCarte } from './carte-des-besoins'
import {
  creerLecteurDeDemandes,
  FENETRE_DES_QUETES_MS,
  lireLaDemande,
  quetesDeLaCarte,
  titreCourt,
  type ConversationPourLesQuetes
} from './quetes'

const T0 = new Date(2027, 0, 2, 9, 0).getTime()
const MIN = 60_000

const cloture = (reste: string, suite = ''): string =>
  `✅ Fait\n1. Fait.\n\n📍 Maintenant\nEn place.\n\n⏳ Reste à faire\n${reste}\n\n👉 Recommandé\nRegarde.\n\n${suite}`
const user = (n: number, content: string): MessageStockePourLaCarte => ({
  role: 'user',
  content,
  messageId: `u${n}`,
  ts: T0 + n * MIN
})
const agent = (n: number, texte: string, compris?: string): MessageStockePourLaCarte => ({
  role: 'assistant',
  messageId: `a${n}`,
  ts: T0 + n * MIN,
  status: 'completed',
  content: '',
  parts: [
    ...(compris
      ? [
          {
            kind: 'text' as const,
            streamId: 'lectures:retenue',
            text: `Compréhension : « ${compris} »\n\n`
          }
        ]
      : []),
    { kind: 'text' as const, text: texte }
  ]
})
const fil = (
  messages: MessageStockePourLaCarte[],
  surplus: Partial<ConversationPourLesQuetes> = {}
): ConversationPourLesQuetes => ({ id: 'conv-1', title: 'Un fil', messages, ...surplus })

function quetes(
  conversation: ConversationPourLesQuetes,
  reglages: {
    fiches?: (string | undefined)[]
    statuts?: StatutDemande[]
    maintenant?: number
  } = {}
): ReturnType<typeof quetesDeLaCarte> {
  const demandes = demandesDuFil(conversation).map((d, i): DemandeDeLaCarte => ({
    ...d,
    ...(reglages.statuts?.[i] ? { statut: reglages.statuts[i] } : {}),
    ...((reglages.fiches ?? [])[i] === undefined ? {} : { fiche: reglages.fiches?.[i] })
  }))
  return quetesDeLaCarte({
    carte: {
      projets: [{ cle: 'p', libelle: 'Gestion Boucherie', nature: 'dossier', demandes }] as never
    },
    conversations: [conversation],
    maintenant: reglages.maintenant ?? T0 + 60 * MIN
  })
}

describe('les quêtes', () => {
  const un = [
    user(0, 'fais moi le truc des rendements'),
    agent(
      1,
      cloture(
        '- Prix et cadenas sur la ligne\n- Prix conseillé des pièces créées\n  - un détail\n- Taper tes parts de pièce à fondue',
        'AUTOWIN_PROMPT_V1: [80] Importe la matrice de commande.\nAUTOWIN_PROMPT_V1: [60] /grow sur la demande'
      ),
      'Corriger Rendements : glisser les pièces, et « poids » au premier clic.'
    )
  ]

  it('une demande devient une quête : étape cochée, reste à faire, part de l’utilisateur, idée', async () => {
    const [q] = await quetes(fil(un), { fiches: ['f'], statuts: ['prouve'] })
    expect(q.titre).toBe('Corriger Rendements : glisser les pièces')
    expect(q.projet).toBe('Gestion Boucherie')
    expect(q.etapes.map((e) => [e.titre, e.etat])).toEqual([
      ['Corriger Rendements : glisser les pièces', 'faite'],
      ['Prix et cadenas sur la ligne', 'a-faire'],
      ['Prix conseillé des pièces créées', 'a-faire'],
      ['Taper tes parts de pièce à fondue', 'a-toi']
    ])
    expect(q.idees.map((i) => i.texte)).toEqual(['Importe la matrice de commande.'])
  })

  it('chaque étape porte de quoi dire son pourquoi et son comment, sans les lignes de l’app', async () => {
    const texte = cloture('- Prix conseillé').replace(
      '1. Fait.',
      '1. **Glisser** une pièce marche.\n2. Grow — ajout : rien.'
    )
    const messages = [user(0, 'fais moi le truc des rendements'), agent(1, texte)]
    const [q] = await quetes(fil(messages), { fiches: ['f'], statuts: ['prouve'] })
    expect(q.etapes.map((e) => e.detail)).toEqual([
      { demande: 'fais moi le truc des rendements', fait: ['Glisser une pièce marche.'] },
      { origine: 'Fais moi le truc des rendements', situation: 'En place.' }
    ])
  })

  it('une étape laissée par un message de l’app se rattache à la demande de l’utilisateur', async () => {
    const messages = [
      ...un,
      user(5, 'RÉVEIL DU PLAN DE LOTS « x »'),
      agent(6, cloture('- Mesurer le gain'))
    ]
    const [q] = await quetes(fil(messages), { fiches: ['f', 'f'], statuts: ['prouve', 'prouve'] })
    expect(q.etapes.at(-1)?.detail?.origine).toBe('Corriger Rendements : glisser les pièces')
  })

  describe('/check rend son verdict à l’étape qu’il vérifie, sans en devenir une', () => {
    const suivi = (verification: string): ConversationPourLesQuetes =>
      fil([
        user(0, 'ajoute le bouton bleu'),
        agent(1, cloture('- Prix conseillé')),
        user(2, 'ajoute le bouton rouge'),
        agent(3, cloture('- Prix conseillé')),
        user(4, verification),
        agent(5, cloture('- Rien.'))
      ])
    const etats = async (
      verification: string,
      statut: StatutDemande,
      fiches: (string | undefined)[] = ['f', 'f']
    ): Promise<string[][]> =>
      (
        await quetes(suivi(verification), {
          fiches,
          statuts: ['sans-preuve', 'sans-preuve', statut]
        })
      ).map((q) => q.etapes.map((e) => `${e.titre} ${e.etat}`))

    it('seul, il vise la dernière demande ; nommée, une plus ancienne, même d’une autre quête', async () => {
      expect(await etats('/check', 'refuse')).toEqual([
        [
          'Ajoute le bouton bleu sans-preuve',
          'Ajoute le bouton rouge refusee',
          'Prix conseillé a-faire'
        ]
      ])
      const nomme = messageDeVerification('ajoute le bouton bleu')
      expect((await etats(nomme, 'en-cours'))[0].slice(0, 2)).toEqual([
        'Ajoute le bouton bleu en-cours',
        'Ajoute le bouton rouge sans-preuve'
      ])
      expect((await etats(nomme, 'refuse', ['bleu', 'rouge', 'neuve'])).flat()).toContain(
        'Ajoute le bouton bleu refusee'
      )
    })

    it('un test vert la coche ; un contrôle qui n’a rien rejoué la laisse à vérifier', async () => {
      const conversation = suivi('/check')
      const avec = (constat: string): ReturnType<typeof quetesDeLaCarte> =>
        quetesDeLaCarte({
          carte: {
            projets: [
              {
                cle: 'p',
                libelle: 'P',
                nature: 'dossier',
                demandes: demandesDuFil(conversation).map((d, i) => ({
                  ...d,
                  ...(i < 2 ? { statut: 'sans-preuve', fiche: 'f' } : { statut: 'prouve', constat })
                }))
              }
            ]
          } as never,
          conversations: [conversation],
          maintenant: T0 + 60 * MIN
        })
      const [verte] = await avec('npx vitest run a.test.ts → exit 0')
      expect(verte.etapes[1]).toMatchObject({ etat: 'faite', preuve: 'tests' })
      const [vide] = await avec('rien à vérifier — aucun fichier écrit')
      expect(vide.etapes[1]).toMatchObject({ etat: 'sans-preuve', preuve: 'aucune' })
    })
  })

  it('le tour suivant coche, retire ce qui est fait, ajoute le neuf et garde la date de l’ancien', async () => {
    const suite = [
      ...un,
      user(10, 'vas-y pour les prix'),
      agent(
        11,
        cloture('- Prix conseillé des pièces créées\n- Page ouverte : se met à jour seule'),
        'Poser les prix et le cadenas sur la ligne'
      )
    ]
    const [q] = await quetes(fil(suite), { fiches: ['f', 'f'], statuts: ['prouve', 'sans-preuve'] })
    expect(q.etapes.map((e) => [e.titre, e.etat])).toEqual([
      ['Corriger Rendements : glisser les pièces', 'faite'],
      ['Poser les prix et le cadenas sur la ligne', 'sans-preuve'],
      ['Prix conseillé des pièces créées', 'a-faire'],
      ['Page ouverte : se met à jour seule', 'a-faire']
    ])
    expect(q.etapes[2].quand).toBeLessThan(q.etapes[3].quand ?? 0)
    // Les idées d'une réponse dépassée ne reviennent pas.
    expect(q.idees).toEqual([])
  })

  it('« Rien » et ses variantes ne sont pas des étapes', async () => {
    for (const rien of [
      'Rien.',
      'Aucun reste sur ce sujet.',
      '- Rien de plus : tout est en ligne.',
      'Tout ce que tu as demandé est livré.'
    ]) {
      const { suites } = lireLaDemande([user(0, 'x'), agent(1, cloture(rien))], 0)
      expect(suites, rien).toEqual({ reste: [], aToi: [] })
    }
  })

  it('une question « À éclaircir » attend l’utilisateur', async () => {
    const texte = cloture('Rien.\n\n❓ À éclaircir\n1. Quel prix pour la bavette ?')
    const [q] = await quetes(fil([user(0, 'x'), agent(1, texte)]), { fiches: ['f'] })
    expect(q.etapes.at(-1)).toMatchObject({
      titre: 'Quel prix pour la bavette ?',
      etat: 'a-toi'
    })
  })

  it('un tour sans clôture ne vide pas ce qui reste', async () => {
    const suite = [...un, user(10, 'où en est-on ?'), agent(11, 'Presque fini.')]
    const [q] = await quetes(fil(suite), { fiches: ['f', 'f'] })
    expect(q.etapes.filter((e) => e.etat === 'a-faire')).toHaveLength(2)
  })

  it('la demande en cours, pas encore rangée, rejoint la quête de son fil ; une question non', async () => {
    const suite = [...un, user(10, 'la suite'), { ...agent(11, ''), status: 'streaming' as const }]
    const enCours = await quetes(fil(suite), { fiches: ['f'], statuts: ['prouve', 'en-cours'] })
    expect(enCours).toHaveLength(1)
    expect(enCours[0].etapes[1]).toMatchObject({ titre: 'La suite', etat: 'en-cours' })
    const question = await quetes(fil(suite), { fiches: ['f'], statuts: ['prouve', 'prouve'] })
    expect(question[0].etapes.filter((e) => e.etat === 'faite')).toHaveLength(1)
  })

  it('pendant le travail, l’étape en cours n’est pas répétée à venir, et les idées restent', async () => {
    const suite = [
      ...un,
      user(10, 'continue'),
      {
        ...agent(11, 'Je pose les prix.', 'Poser le prix conseillé des pièces créées'),
        status: 'streaming' as const
      }
    ]
    const [q] = await quetes(fil(suite), { fiches: ['f'], statuts: ['prouve', 'en-cours'] })
    expect(q.etapes.map((e) => [e.titre, e.etat])).toEqual([
      ['Corriger Rendements : glisser les pièces', 'faite'],
      ['Poser le prix conseillé des pièces créées', 'en-cours'],
      ['Prix et cadenas sur la ligne', 'a-faire'],
      ['Taper tes parts de pièce à fondue', 'a-toi']
    ])
    expect(q.idees).toHaveLength(1)
  })

  it('une reprise automatique n’est pas une étape, mais sa réponse dit ce qui reste', async () => {
    const suite = [
      ...un,
      user(10, '[Reprise automatique] Envoi refusé, réparation lancée'),
      agent(11, cloture('- Relire la fiche du produit'))
    ]
    const [q] = await quetes(fil(suite), { fiches: ['f', 'f'], statuts: ['prouve', 'prouve'] })
    expect(q.etapes.map((e) => e.titre)).toEqual([
      'Corriger Rendements : glisser les pièces',
      'Relire la fiche du produit'
    ])
  })

  it('un échec repris par la demande suivante ne bloque plus la quête ; le dernier, si', async () => {
    const suite = [...un, user(10, 'corrige'), agent(11, cloture('Rien.'))]
    const etats = async (statuts: StatutDemande[]): Promise<string[]> =>
      (await quetes(fil(suite), { fiches: ['f', 'f'], statuts }))[0].etapes.map((e) => e.etat)
    expect(await etats(['refuse', 'prouve'])).toEqual(['sans-preuve', 'faite'])
    expect(await etats(['prouve', 'refuse'])).toEqual(['faite', 'refusee'])
  })

  it('le titre donné à la main prime ; un fil de service et une vieille quête sont absents', async () => {
    const nomme = { origineTitre: 'utilisateur', title: 'Les rendements' }
    expect((await quetes(fil(un, nomme), { fiches: ['f'] }))[0].titre).toBe('Les rendements')
    expect(await quetes(fil(un, { enCoulisses: true }), { fiches: ['f'] })).toEqual([])
    const tard = T0 + FENETRE_DES_QUETES_MS + 2 * MIN
    expect(await quetes(fil(un), { fiches: ['f'], maintenant: tard })).toEqual([])
  })

  it('un titre se coupe à une articulation, jamais au milieu d’un mot', async () => {
    expect(titreCourt('/draft refais la page des prix')).toBe('Refais la page des prix')
    expect(titreCourt('Relis `a.ts` puis corrige')).toBe('Relis a.ts puis corrige')
    const coupe =
      'Mettre en ligne les corrections de Rendements (prix, cadenas, pièces) et vérifier le site'
    expect(titreCourt(coupe)).toBe('Mettre en ligne les corrections de Rendements')
    expect(
      titreCourt('Comparer par des mesures Claude et Autowin et (surtout) dire pourquoi c’est lent')
    ).toBe('Comparer par des mesures Claude et Autowin')
    const long = titreCourt(`${'mot '.repeat(40)}fin`)
    expect(long.length).toBeLessThanOrEqual(91)
    expect(long).toMatch(/mot…$/)
  })

  it.each([
    // Un peu plus long que visé : la phrase va jusqu'au bout au lieu de finir par « … ».
    [
      "Comprendre pourquoi l'interface met environ 9 s à s'exécuter au démarrage, puis réparer le test",
      "Comprendre pourquoi l'interface met environ 9 s à s'exécuter au démarrage"
    ],
    // Une annonce trop brève garde ce qu'elle annonce.
    [
      'Lancer kaizen sur cette conversation : trouver pourquoi l’agent a calé, puis corriger la cause',
      'Lancer kaizen sur cette conversation : trouver pourquoi l’agent a calé'
    ],
    // « Quand … » seul ne demande rien.
    [
      'Quand je fais un lot, avoir dans l’accueil un gros panda, et le voir bouger dès le lancement',
      'Quand je fais un lot, avoir dans l’accueil un gros panda'
    ],
    // Ni une énumération de numéros ni une citation ne se coupent en leur milieu.
    [
      'Vérifie que la réunion des lots 2, 3, 4 et 6 est bien entrée dans main, puis ferme le plan de lots',
      'Vérifie que la réunion des lots 2, 3, 4 et 6 est bien entrée dans main'
    ],
    [
      'Vérifie que le lot « Gestion Boucherie : demandes du 2026 » est fini, puis range sa copie de travail',
      'Vérifie que le lot « Gestion Boucherie : demandes du 2026 » est fini'
    ],
    ['/frame et /scout pour cadrer mes objectifs', 'Cadrer mes objectifs'],
    ['1. /git : trie les travaux non publiés', 'Trie les travaux non publiés'],
    ['C:\\Users\\x\\mon projet\\js\\page.js est instable', 'page.js est instable'],
    ['Corriger le test src/main/gel/gel-main.test.ts', 'Corriger le test gel-main.test.ts'],
    ['⛔ Envoi refusé : tests rouges', 'Envoi refusé : tests rouges'],
    ['<progress value="0" max="11"></progress> 0 / 11 décisions', '0 / 11 décisions'],
    ['conv-474 doit commiter trois fichiers', 'conv-474 doit commiter trois fichiers']
  ])('« %s » se titre « %s »', (texte, titre) => {
    expect(titreCourt(texte)).toBe(titre)
  })

  it('une quête partie d’une commande seule prend le nom de sa première étape lisible', async () => {
    const messages = [
      user(0, '/git'),
      agent(1, cloture('- Rien.')),
      user(10, 'Réparer la page des prix'),
      agent(11, cloture('- Rien.', 'AUTOWIN_BESOIN_V1: suite'), 'Réparer la page des prix')
    ]
    expect((await quetes(fil(messages), { fiches: ['f', 'f'] }))[0]!.titre).toBe(
      'Réparer la page des prix'
    )
  })

  it('un lot au nom coupé au milieu d’un mot le retrouve entier dans son message', async () => {
    const entier = 'Une file d’attente commune pour les tests de tous les fils'
    const messages = [user(0, `Corrige :\n1. **${entier}**`), agent(1, cloture('- Relire.'))]
    const titre = `Lot 2/5 — À cadrer — ${entier.slice(0, 56)} (+1)`
    expect((await quetes(fil(messages, { title: titre }), { fiches: ['f'] }))[0]!.titre).toBe(
      entier
    )
  })

  it('un fil qui n’a pas bougé n’est pas relu ; une réponse neuve l’est', async () => {
    const lire = creerLecteurDeDemandes()
    const avant = fil(un, { updatedAt: 1 })
    const lue = lire(avant, 0)
    expect(lire({ ...avant }, 0)).toBe(lue)
    expect(lire({ ...avant, updatedAt: 2 }, 0)).not.toBe(lue)
  })
})
