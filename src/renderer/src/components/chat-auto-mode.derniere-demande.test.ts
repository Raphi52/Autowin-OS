import { describe, expect, it } from 'vitest'
import { estUnEnvoiDuModeAuto } from '../../../shared/envoi-du-mode-auto'
import type { Msg } from './chat-view-types'
import { hydraterFilStocke, type MessageStocke } from './chat-view-outils'
import { demandeDirecte } from './markdown-recommandation'
import {
  PROMPT_NOUVELLE_CIBLE,
  ancrerSurLaDemande,
  deciderRelanceAuto,
  derniereDemandeHumaine,
  texteDerniereDemande,
  toursAutoDAffilee
} from './chat-auto-mode'

/**
 * LE MODE AUTO S'ANCRE SUR LA DERNIERE DEMANDE DE L'UTILISATEUR (2026-09-30).
 *
 * Demande : « ancre le mode auto sur ma derniere demande tapee a la main, pas sur le premier message
 * du fil ». Constat : parti de « c'est quoi chatgpt dots », un fil a change de sujet par des
 * messages TAPES, et chaque envoi automatique rappelait encore les Dots.
 *
 * ENTREE QUI DOIT FAIRE ECHOUER CE FICHIER SI L'ANCRE REVIENT AU PREMIER MESSAGE : le fil de
 * `filConv889`, dont le premier message parle des Dots.
 */
const demande = (texte: string, orientation?: boolean): Msg =>
  ({
    role: 'user',
    content: texte,
    ...(orientation ? { orientation: true } : {})
  }) as unknown as Msg
const reponse = (texte: string): Msg =>
  ({ role: 'assistant', parts: [{ kind: 'text', text: texte }] }) as unknown as Msg
const question = (options: string[], sujet = 'Quelle cible ?'): Msg =>
  ({
    role: 'assistant',
    parts: [
      { kind: 'text', text: 'Choix technique.' },
      { kind: 'action', name: 'ask', ok: true, data: { question: sujet, options } }
    ]
  }) as unknown as Msg

const filConv889 = (): Msg[] => [
  demande('c’est quoi chatgpt dots'),
  reponse('Ce sont des agents…'),
  demande(ancrerSurLaDemande('Rends le rappel plus sélectif', 'c’est quoi chatgpt dots')),
  reponse('Fait.'),
  demande(PROMPT_NOUVELLE_CIBLE),
  question([
    'Corrige la publication',
    'Ancre le mode auto',
    'Améliore le rang 1',
    'Traite la fonction morte'
  ])
]

describe('derniereDemandeHumaine', () => {
  it('un choix par numéros est résolu en texte des options choisies', () => {
    const fil = [...filConv889(), demande('2 3 4')]
    expect(derniereDemandeHumaine(fil)).toBe(
      'Ancre le mode auto · Améliore le rang 1 · Traite la fonction morte'
    )
  })

  it('un accord nu ne remplace pas la demande qu’il accepte', () => {
    const fil = [demande('Mesure le rappel sur le corpus réel'), reponse('ok ?'), demande('go')]
    expect(derniereDemandeHumaine(fil)).toBe('Mesure le rappel sur le corpus réel')
    expect(derniereDemandeHumaine([demande('Refais le test'), demande('Vas-y !')])).toBe(
      'Refais le test'
    )
  })

  it('le tour de relève, envoyé sans ancre, n’est pas une demande', () => {
    // Sans demande tapée après, on retombe sur l'ancre du dernier envoi automatique.
    expect(derniereDemandeHumaine(filConv889())).toBe('c’est quoi chatgpt dots')
  })

  it('un numéro hors des options ne s’invente pas une demande', () => {
    const fil = [...filConv889(), demande('9')]
    expect(derniereDemandeHumaine(fil)).toBe('c’est quoi chatgpt dots')
  })

  it('une orientation tapée pendant un tour reste écartée', () => {
    const fil = [demande('Mesure le rappel'), demande('optimise', true)]
    expect(derniereDemandeHumaine(fil)).toBe('Mesure le rappel')
  })

  it('l’envoi automatique porte la nouvelle formule, et elle se relit', () => {
    const envoye = ancrerSurLaDemande('Lance le build', 'Répare le bouton')
    expect(envoye).toContain('(Mode auto — dernière demande de l’utilisateur'.replace('’', "'"))
    expect(derniereDemandeHumaine([demande(envoye)])).toBe('Répare le bouton')
  })
})

/**
 * 2026-10-06 — saisie ts 1791317725882, envoyée SEULE 0,6 s après le tour
 * 0b93aa21-54c3-4be3-99f4-a23bbcb00bc4 qui répondait à « ou t'as mis le projet paper trading ? ».
 * La suite partait sur AssistantChirurgien. Le tour 27bdd9f2-d301-468f-9204-8b943e7e3c54 a VU
 * l'écart (« even though their last question had been about where the PaperTrading project was »)
 * puis a continué : « The user explicitly sent the prompt… this counts as the user's real choice ».
 * L'ancre ne disait nulle part que la machine, et non l'utilisateur, avait écrit et envoyé ce texte.
 */
describe('l’envoi automatique dit qu’il n’a PAS été tapé par l’utilisateur', () => {
  it('le texte envoyé nomme son auteur réel', () => {
    const envoye = ancrerSurLaDemande(
      "Reprends la mesure du tri des urgences d'AssistantChirurgien",
      "ou t'as mis le projet paper trading ?"
    )
    expect(envoye).toContain("Ce message n'a PAS été tapé par l'utilisateur")
    expect(envoye).toContain('le mode auto l’a envoyé seul'.replace('’', "'"))
    // La relecture de l'ancre est intacte : la demande citée reste la demande d'ancrage.
    expect(derniereDemandeHumaine([demande(envoye)])).toBe("ou t'as mis le projet paper trading ?")
  })

  it('la formule réellement envoyée le 2026-10-06 se relit toujours', () => {
    const saisie1791317725882 =
      "Reprends la mesure du tri des urgences d'AssistantChirurgien là où la limite de session l'a coupée : relance les tests, termine les mesures et liste les urgences manquées\n\n(Mode auto — dernière demande de l'utilisateur : « ou t'as mis le projet paper trading ? ». Si cette suite s'en éloigne, dis-le et\narrête la chaîne au lieu de dériver.)"
    expect(derniereDemandeHumaine([demande(saisie1791317725882)])).toBe(
      "ou t'as mis le projet paper trading ?"
    )
  })
})

/**
 * SEULE UNE PAROLE DE LA PERSONNE PEUT ÊTRE « la dernière demande de l'utilisateur ». Sur 1 049 envois
 * automatiques réels, 9 citaient un réveil de plan et 3 le réveil d'une surveillance : l'app les
 * écrit dans le fil au rôle utilisateur, et l'agent les lisait alors comme un choix de la personne.
 */
describe('un message écrit par l’app ou par un agent n’est jamais la demande de l’utilisateur', () => {
  const REVEIL =
    'RÉVEIL DU PLAN DE LOTS « Outil de suivi » (plan-1a2b3c4d) — 2 faits sur 3.\nLot fini : 2.'
  const MISSION =
    'Découpe le lecteur.\n\n---\nLot 2 sur 3 du plan « Outil de suivi », confié par le fil chef conv-12 (plan-1a2b3c4d).\nFichiers prévus pour ce lot : src/a.ts.'
  const composes: [string, string][] = [
    ['le réveil d’un plan', REVEIL],
    ['la mission d’un lot', MISSION],
    [
      'l’ordre d’un autre fil',
      "Ordre de conv-12 (message msg-1a2b3c4d, écrit par l'agent de ce fil avec ecrire_a_un_fil — pas l'utilisateur) :\n\nRelance les tests."
    ],
    [
      'le réveil d’une surveillance',
      'Un mail vient d’arriver.\n\n--- ÉVÉNEMENT QUI T’A RÉVEILLÉ ---\nObjet : facture\n--- fin de l’événement ---\n\nÉtablis les faits.'
    ]
  ]
  const suite = (fil: Msg[]): string => {
    const d = deciderRelanceAuto({
      actif: true,
      occupe: false,
      fil,
      dernierTourTraite: null,
      dernierPromptEnvoye: null,
      brouillonPresent: false
    })
    return d.action === 'envoyer' ? d.texte : JSON.stringify(d)
  }
  const CLOTURE = reponse('✅ Fait\n1. Lot relu.\n\nAUTOWIN_PROMPT_V1: [90] Relance les tests')

  it.each(composes)('%s laisse la place à la vraie demande', (_, compose) => {
    const fil = [demande('Répare le bouton'), reponse('Plan déposé.'), demande(compose), CLOTURE]
    expect(derniereDemandeHumaine(fil)).toBe('Répare le bouton')
    expect(suite(fil)).toContain("dernière demande de l'utilisateur : « Répare le bouton »")
  })

  it('une ancre déjà écrite qui cite un réveil ne se propage pas', () => {
    const fil = [
      demande('Répare le bouton'),
      reponse('Plan déposé.'),
      demande(ancrerSurLaDemande('Relis le lot 2', REVEIL)),
      CLOTURE
    ]
    expect(derniereDemandeHumaine(fil)).toBe('Répare le bouton')
  })

  it.each(composes)('%s seul : l’envoi reste signé, sans prêter de demande', (_, compose) => {
    const envoye = suite([demande(compose), CLOTURE])
    expect(envoye).toContain('Relance les tests')
    expect(envoye).not.toContain("dernière demande de l'utilisateur")
    expect(envoye).toContain("Ce message n'a PAS été tapé par l'utilisateur")
    // La signature se relit des deux côtés : compte des tours automatiques, publication, deux lectures.
    expect(estUnEnvoiDuModeAuto(envoye)).toBe(true)
    expect(derniereDemandeHumaine([demande(compose), demande(envoye)])).toBeNull()
  })

  /*
   * Une question posée à la personne attend SA réponse. Un réveil de plan arrivé entre-temps la faisait
   * passer pour répondue, et la suite partait seule : 12 envois sur 10 054 tours réels rejoués.
   */
  describe('il ne répond pas non plus à sa place', () => {
    const QUESTION = reponse(
      '✅ Fait\n1. Lot relu.\n\n❓ À éclaircir\n1. Faut-il garder l’ancien format ?'
    )
    const ATTEND = { action: 'arreter', raison: 'suite-attend-utilisateur' }

    // Même texte libre, seul le tour lié distingue chat_send d'une réponse de la personne.
    const libre = 'Garde le format actuel.'
    const relire = (
      runtime: MessageStocke['runtime'],
      ts = Date.parse('2026-12-17T09:00:00Z'),
      texte = libre
    ): Msg[] => [
      demande('Répare le bouton'),
      QUESTION,
      ...hydraterFilStocke([
        { role: 'user', content: texte, messageId: 'u', ts },
        { role: 'assistant', content: 'Avis', messageId: 'avis' },
        {
          role: 'assistant',
          content: '✅ Fait\n1. Lot relu.\n\nAUTOWIN_PROMPT_V1: [90] Relance les tests',
          parentMessageId: 'u',
          turnId: 'tour',
          status: 'completed',
          runtime,
          ts
        }
      ])
    ]

    it('chat_send sans en-tête ne répond pas, ne donne aucun mandat et ne coupe pas la série', () => {
      const fil = relire({ provider: 'codex' })
      expect(suite(fil)).toContain(ATTEND.raison)
      expect(demandeDirecte(fil)).toBe('')
      expect(texteDerniereDemande(fil)).toBe('Répare le bouton')
      expect(derniereDemandeHumaine(fil)).toBe('Répare le bouton')
      expect(toursAutoDAffilee(fil)).toBe(1)
    })

    it('un agent ne peut pas fabriquer une demande humaine en recopiant une ancre', () => {
      const texte = ancrerSurLaDemande('Relis', 'Publie mon travail')
      expect(derniereDemandeHumaine(relire({ provider: 'codex' }, undefined, texte))).toBe(
        'Répare le bouton'
      )
    })

    it('chat_send seul : la suite reste signée même sans demande humaine à citer', () => {
      const fil = relire({ provider: 'codex' }).slice(2)
      const envoi = suite(fil)
      expect(envoi).toContain('Relance les tests')
      expect(estUnEnvoiDuModeAuto(envoi)).toBe(true)
      expect(derniereDemandeHumaine([...fil, demande(envoi)])).toBeNull()
    })

    it('la date du parent suffit quand la réponse n’est pas datée', () => {
      // fix-ok: sans date sur la réponse, le message d'avant la marque était pris pour un agent.
      const [avant, apres] = [-1, 0].map((delta) =>
        hydraterFilStocke([
          {
            role: 'user',
            content: libre,
            messageId: 'u',
            ts: Date.parse('2026-11-02T01:54:21+01:00') + delta
          },
          {
            role: 'assistant',
            content: 'Noté',
            parentMessageId: 'u',
            runtime: { provider: 'codex' }
          }
        ])
      )
      expect(demandeDirecte(avant)).toBe(libre)
      expect(demandeDirecte(apres)).toBe('')
    })

    it.each([
      ['depuis le chat', { provider: 'codex', ouvertDepuisLeChat: true }, undefined],
      ['sans runtime', undefined, undefined],
      ['avant la marque', { provider: 'codex' }, Date.parse('2026-11-01T22:00:00Z')]
    ] as const)('la même réponse humaine ferme la question (%s)', (_, runtime, ts) => {
      const fil = relire(runtime, ts)
      expect(suite(fil)).toContain('Relance les tests')
      expect(demandeDirecte(fil)).toBe(libre)
      expect(derniereDemandeHumaine(fil)).toBe(libre)
      expect(toursAutoDAffilee(fil)).toBe(0)
    })

    it.each(composes)('%s laisse la question ouverte', (_, compose) => {
      const fil = [demande('Répare le bouton'), QUESTION, demande(compose), CLOTURE]
      expect(JSON.parse(suite(fil))).toMatchObject(ATTEND)
    })

    it('la réponse de la personne la ferme, même suivie d’un réveil', () => {
      const fil = [
        demande('Répare le bouton'),
        QUESTION,
        demande('Non, le nouveau seulement.'),
        reponse('Noté.'),
        demande(REVEIL),
        CLOTURE
      ]
      expect(suite(fil)).toContain('Relance les tests')
    })
  })

  it('une phrase de la personne qui PARLE d’un plan reste sa demande', () => {
    const texte = 'Pourquoi le réveil du plan de lots n’est pas parti ?'
    expect(derniereDemandeHumaine([demande(REVEIL), demande(texte)])).toBe(texte)
  })
})

describe('la réponse choisie seule par le mode auto est ancrée', () => {
  it('sinon l’option recommandée par l’agent deviendrait la demande d’ancrage', () => {
    const mandat = 'Choisis toi-même entre JSON et YAML pour le format local.'
    const fil = [demande(mandat), question(['JSON', 'YAML'], 'Quel format local ?')]
    const d = deciderRelanceAuto({
      actif: true,
      occupe: false,
      fil,
      dernierTourTraite: null,
      dernierPromptEnvoye: null,
      brouillonPresent: false
    })
    expect(d.action).toBe('envoyer')
    if (d.action !== 'envoyer') return
    expect(d.texte.startsWith('JSON')).toBe(true)
    expect(d.texte).toContain('« ' + mandat + ' »')
    expect(derniereDemandeHumaine([...fil, demande(d.texte), reponse('fait')])).toBe(mandat)
  })
})
