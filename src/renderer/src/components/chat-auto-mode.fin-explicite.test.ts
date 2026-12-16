// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Msg } from './chat-view-types'
import { CLE_MODE_AUTO_CONVS } from './chat-auto-convs'
import { PROMPT_NOUVELLE_CIBLE, deciderRelanceAuto, signatureTour } from './chat-auto-mode'
import { retirerLignePromptSuivant, signalFinExplicite } from '../../../shared/prompt-suivant'

const { chatApi, conversation, installRafShim, mountChat } = await import('./ChatView.harness')
describe('ChatView — autorisation au moment de l’envoi', () => {
  beforeAll(installRafShim)
  let h: Awaited<ReturnType<typeof mountChat>> | undefined
  afterEach(async () => {
    await h?.unmount()
    h = undefined
    vi.restoreAllMocks()
    window.localStorage.clear()
  })

  async function monter(
    visible: boolean,
    messages: unknown[] = [],
    reprise = false,
    consigne?: string,
    tourEnCours = false
  ) {
    const pilotChat = vi.fn().mockResolvedValue({ ok: true })
    const fichierExiste = vi.fn<() => Promise<boolean>>().mockResolvedValue(true)
    let emettre!: (e: Record<string, unknown>) => void
    const minuteurs = new Map<number, () => void>()
    const observerMinuteurs = (): void => {
      const vrai = window.setTimeout.bind(window)
      let numero = 0
      vi.spyOn(window, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
        // Ne capturer que les sondes de fichier de cinq minutes. Le changement de fil
        // arme aussi des minuteurs indépendants du mode auto.
        if (ms === undefined || ms < 299_000 || ms > 300_000) return vrai(fn, ms)
        minuteurs.set(--numero, fn)
        return numero
      }) as typeof window.setTimeout)
      const annuler = window.clearTimeout.bind(window)
      vi.spyOn(window, 'clearTimeout').mockImplementation(((id?: number) => {
        if (id !== undefined && minuteurs.delete(id)) return
        annuler(id)
      }) as typeof window.clearTimeout)
    }
    if (reprise) observerMinuteurs()
    if (reprise) window.localStorage.setItem(CLE_MODE_AUTO_CONVS, JSON.stringify(['A']))
    const repriseEnAttente = vi.fn().mockResolvedValue(null)
    if (consigne)
      repriseEnAttente.mockResolvedValueOnce({ conversationId: 'A', consigne, poseeA: Date.now() })
    h = await mountChat(
      chatApi({
        pilotChat,
        fichierExiste,
        repriseEnAttente,
        ...(tourEnCours && { pilotChatActive: vi.fn().mockResolvedValue({ active: true }) }),
        conversations: vi
          .fn()
          .mockResolvedValue([conversation('A', messages), conversation('B', [])]),
        conversation: vi.fn(async (id: string) => conversation(id, id === 'A' ? messages : [])),
        onPilotEvent: vi.fn((cb) => {
          emettre = cb as typeof emettre
          return vi.fn()
        })
      })
    )
    if (visible || !reprise) await h.click('.conv-item .conv-pick')
    if (!reprise) await h.click('[data-testid="composer-auto-toggle"]')
    if (!visible && !reprise)
      await act(async () =>
        document.querySelectorAll<HTMLElement>('.conv-item .conv-pick')[1].click()
      )
    if (!reprise) observerMinuteurs()
    const terminer = async (text: string, streamId = 's', resoudre?: () => void) => {
      await act(async () => emettre({ conversationId: 'A', kind: 'delta', text, streamId }))
      await act(async () => {
        emettre({ conversationId: 'A', kind: 'done' })
        resoudre?.()
      })
    }
    const question = async (question: string, options: string[]) => {
      const commande = { conversationId: 'A', name: 'ask', actionId: '0:0' }
      const data = { question, options }
      await act(async () => emettre({ ...commande, kind: 'command', args: data }))
      await act(async () => emettre({ ...commande, kind: 'result', ok: true, data }))
    }
    return { pilotChat, fichierExiste, terminer, minuteurs, question, repriseEnAttente }
  }

  it.each([
    ['Résultat prêt.\nAUTOWIN_FIN_V1', 0],
    ['Veux-tu transmettre le rapport au client ?', 0],
    ['Reprise après chargement du projet.', 1]
  ] as const)(
    'au redémarrage, la consigne tient compte du dernier tour (%s)',
    async (texte, appels) => {
      const { pilotChat, repriseEnAttente, minuteurs } = await monter(
        false,
        [
          { role: 'user', content: 'Relis le dossier', ts: Date.now() },
          { role: 'assistant', content: texte }
        ],
        true,
        'Relis les notes du dossier.'
      )
      await act(async () => vi.waitFor(() => expect(repriseEnAttente).toHaveBeenCalledTimes(2)))
      expect(pilotChat).toHaveBeenCalledTimes(appels)
      expect(minuteurs.size).toBe(0)
    }
  )

  it.each([true, false])(
    'au démarrage, une fin interdit même la reprise gratuite (visible %s)',
    async (visible) => {
      const { pilotChat, minuteurs, fichierExiste } = await monter(
        visible,
        [
          { role: 'user', content: 'Relis les notes', ts: Date.now() },
          {
            role: 'assistant',
            content: '👉 Recommandé — quand fin.txt existe, relis les notes.\nAUTOWIN_FIN_V1'
          }
        ],
        true
      )
      expect(minuteurs.size).toBe(0)
      expect(fichierExiste).not.toHaveBeenCalled()
      expect(pilotChat).not.toHaveBeenCalled()
    }
  )

  it.each([
    ['Résultat prêt.\nAUTOWIN_FIN_V1', 0],
    ['Veux-tu transmettre le rapport au client ?', 0],
    ['Le chargement est terminé.', 1]
  ] as const)(
    'une consigne en file attend la réponse complète du tour encore actif (%s)',
    async (texte, appels) => {
      const { pilotChat, terminer, repriseEnAttente, minuteurs } = await monter(
        false,
        [{ role: 'user', content: 'Relis le dossier', ts: Date.now() }],
        true,
        'Relis les notes du dossier.',
        true
      )
      await act(async () => vi.waitFor(() => expect(repriseEnAttente).toHaveBeenCalledTimes(2)))
      expect(pilotChat).not.toHaveBeenCalled()
      await terminer(texte)
      expect(pilotChat).toHaveBeenCalledTimes(appels)
      expect(minuteurs.size).toBe(0)
    }
  )

  it.each([true, false])(
    'le même fil peut enchaîner deux textes de même longueur (visible %s)',
    async (visible) => {
      const { pilotChat, terminer } = await monter(visible)
      // Le second texte est la réponse à « Relis A ». Il arrive AVANT la résolution de pilotChat.
      let repondre!: () => void
      pilotChat.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            repondre = () => resolve({ ok: true })
          })
      )
      await terminer('AUTOWIN_PROMPT_V1: Relis A')
      await terminer('AUTOWIN_PROMPT_V1: Relis B', 'second', () => repondre())
      expect(pilotChat.mock.calls.map((c) => c[0].at(-1).content)).toEqual(['Relis A', 'Relis B'])
    }
  )

  it.each([true, false])(
    'une question Oui/Non ne vaut pas accord (visible %s)',
    async (visible) => {
      const { pilotChat, terminer, minuteurs, question } = await monter(visible)
      await question('Veux-tu transmettre le rapport au client ?', ['Oui', 'Non'])
      await terminer('AUTOWIN_PROMPT_V1: Quand fin.txt existe, relis-le.')
      expect(pilotChat).not.toHaveBeenCalled()
      expect(minuteurs.size).toBe(0)
    }
  )

  it.each([true, false])(
    'une fin annule aussi le choix délégué dans la vue (visible %s)',
    async (visible) => {
      const { pilotChat, terminer, minuteurs, question } = await monter(visible, [
        { role: 'user', content: 'Choisis entre JSON et YAML pour le format local.' }
      ])
      await question('Quel format local ?', ['JSON', 'YAML'])
      await terminer(
        'CIBLE: cache\nAUTOWIN_PROMPT_V1: Quand fin.txt existe, relis-le.\nAUTOWIN_FIN_V1'
      )
      expect(pilotChat).not.toHaveBeenCalled()
      expect(minuteurs.size).toBe(0)
    }
  )

  it.each([true, false])(
    'un choix local délégué ne part qu’une fois (visible %s)',
    async (visible) => {
      const { pilotChat, terminer, question } = await monter(visible, [
        { role: 'user', content: 'Choisis entre JSON et YAML pour le format local.' }
      ])
      await question('Quel format local ?', ['JSON', 'YAML'])
      await terminer('Deux formats possibles.')
      expect(pilotChat).toHaveBeenCalledTimes(1)
      expect(pilotChat.mock.calls[0][0].at(-1).content).toMatch(/^JSON\s+\(Mode auto/u)
    }
  )

  it.each([true, false])(
    'une question dans le texte suspend aussi une attente (visible %s)',
    async (visible) => {
      const { pilotChat, terminer, minuteurs } = await monter(visible)
      await terminer(
        'Veux-tu transmettre le rapport au client ?\nAUTOWIN_PROMPT_V1: Quand fin.txt existe, relis-le.'
      )
      expect(minuteurs.size).toBe(0)
      expect(pilotChat).not.toHaveBeenCalled()
    }
  )

  const PAGE =
    '```html-render\n<div>Veux-tu transmettre le rapport au client ?</div>\n```\nAUTOWIN_PROMPT_V1: '
  it.each(
    [
      'AUTOWIN_PROMPT_V1: [95] Relis le rapport et adresse-le au client',
      'AUTOWIN_PROMPT_V1: Relis le rapport puis invite le client au projet.',
      'AUTOWIN_PROMPT_V1: Modifie le mot de passe du compte client.',
      'AUTOWIN_PROMPT_V1: Quand fin.txt existe, relis le rapport puis adresse-le au client.',
      ...[
        'Relis le rapport puis Invite Paul.',
        'Relis le rapport puis ouvre https://localhost.exemple.fr.',
        'Relis le rapport et ajoute-le sur le site de la mairie.',
        'Relis ./transfert.py et exécute-le.',
        'Relis le rapport puis clique sur le bouton Envoyer.',
        'Lance le script qui prévient les mairies.',
        'Lance le script qui supprime les sauvegardes.',
        'Exécute le test qui vide la base.',
        'Relis le rapport, le client le recevra ensuite par mail.',
        'Lance le script « avertis les mairies ».',
        'Supprime le bouton et les sauvegardes.',
        'Exécute les tests et la migration.',
        'Lance le script qui zorbera le rapport.',
        'Exécute le script que le service utilisera pour les dossiers.'
      ].flatMap((suite) => [
        'AUTOWIN_PROMPT_V1: ' + suite,
        'AUTOWIN_PROMPT_V1: Quand fin.txt existe, ' + suite
      ]),
      PAGE + 'Relis le rapport.',
      PAGE + 'Quand fin.txt existe, relis le rapport.',
      PAGE.replace('?', '&#63;') + 'Relis le rapport.',
      PAGE.replace('?', '&#63;') + 'Quand fin.txt existe, relis le rapport.'
    ].flatMap((texte) => [[texte, true] as const, [texte, false] as const])
  )('la vue n’envoie ni ne programme rien pour %j (visible %s)', async (texte, visible) => {
    const { pilotChat, terminer, minuteurs, fichierExiste } = await monter(visible, [
      { role: 'user', content: 'Relis le rapport.' }
    ])
    await terminer(texte)
    expect(pilotChat).not.toHaveBeenCalled()
    expect(minuteurs.size).toBe(0)
    expect(fichierExiste).not.toHaveBeenCalled()
  })

  it.each(
    [
      'Corrige le test rouge de conversations.ts et rejoue npm run typecheck.',
      'Découpe la fonction send en trois fonctions testées.',
      'Rends le bouton « Relancer » visible sur le thème clair.',
      'Mesure les gels des sept derniers jours et corrige le premier appelant.',
      'Crée la démo des comptes-rendus de chantier.',
      'Lance le script qui vérifie les tests.'
    ].flatMap((suite) => [[suite, true] as const, [suite, false] as const])
  )('la vue programme puis envoie une fois « %s » (visible %s)', async (suite, visible) => {
    const { pilotChat, terminer, minuteurs } = await monter(visible, [
      { role: 'user', content: 'Relis le rapport.' }
    ])
    await terminer('AUTOWIN_PROMPT_V1: Quand fin.txt existe, ' + suite)
    expect(pilotChat).not.toHaveBeenCalled()
    expect(minuteurs.size).toBe(1)
    await terminer('AUTOWIN_PROMPT_V1: ' + suite, 'second')
    expect(pilotChat).toHaveBeenCalledTimes(1)
    expect(pilotChat.mock.calls[0][0].at(-1).content).toContain(suite)
    expect(minuteurs.size).toBe(0)
  })

  it.each([true, false])(
    'JUMEAU : deux gestes locaux partent, ou attendent leur fichier (visible %s)',
    async (visible) => {
      const { pilotChat, terminer, minuteurs } = await monter(visible, [
        { role: 'user', content: 'Relis le rapport.' }
      ])
      await terminer(
        'AUTOWIN_PROMPT_V1: Quand fin.txt existe, relis le rapport et corrige le test.'
      )
      expect(pilotChat).not.toHaveBeenCalled()
      expect(minuteurs.size).toBe(1)
      const [, sonde] = [...minuteurs][0]
      await terminer('AUTOWIN_PROMPT_V1: Relis le rapport puis corrige le test.', 'second')
      expect(pilotChat).toHaveBeenCalledTimes(1)
      // L'attente du tour précédent ne repart pas par-dessus la nouvelle suite.
      await act(async () => sonde())
      expect(pilotChat).toHaveBeenCalledTimes(1)
    }
  )

  it('ne lance pas le candidat du tableau si le tour se déclare terminé', async () => {
    const { pilotChat, terminer, minuteurs } = await monter(true, [
      { role: 'user', content: 'Traite et publie le candidat « Ligne choisie ».' }
    ])
    await terminer(
      [
        'CIBLE: 1',
        '',
        '| Score | Type | Quoi | Ancrage | Preuve |',
        '| ---: | --- | --- | --- | --- |',
        '| 92 | fix | Ligne choisie | src/a.ts:1 | aucun appelant |',
        '| 84 | new | Autre piste | src/b.ts:2 | test |',
        '',
        'AUTOWIN_FIN_V1'
      ].join('\n')
    )
    expect(h!.container.querySelector('[data-testid="candidats-pick"]')).not.toBeNull()
    expect(pilotChat).not.toHaveBeenCalled()
    expect(minuteurs.size).toBe(0)
  })

  it('l’affichage seul ne commande pas la recherche de nouvelles cibles', async () => {
    const { pilotChat, terminer } = await monter(true)
    await terminer('👉 Recommandé — rien')
    expect(pilotChat).not.toHaveBeenCalled()
  })

  it.each([true, false])(
    'une recherche explicitement demandée reste possible (visible %s)',
    async (visible) => {
      const { pilotChat, terminer } = await monter(visible, [
        { role: 'user', content: 'Propose-moi de nouvelles cibles.' }
      ])
      await terminer('👉 Recommandé — rien')
      expect(pilotChat).toHaveBeenCalledTimes(1)
      expect(JSON.stringify(pilotChat.mock.calls)).toContain('nouvelles cibles concrètes')
    }
  )

  it.each([true, false])(
    'une question humaine annule une attente déjà prévue (visible %s)',
    async (visible) => {
      const { pilotChat, terminer, minuteurs, question } = await monter(visible)
      await terminer('👉 Recommandé — quand fin.txt existe, relis les notes.')
      expect(minuteurs.size).toBe(1)
      await question('Veux-tu transmettre le rapport au client ?', ['Oui', 'Non'])
      await terminer('AUTOWIN_PROMPT_V1: Quand fin.txt existe, relis les notes.', 'question')
      expect(minuteurs.size).toBe(0)
      expect(pilotChat).not.toHaveBeenCalled()
    }
  )

  it.each([true, false])(
    'une fin annule la minuterie avant le premier réveil (visible %s)',
    async (visible) => {
      const { pilotChat, terminer, minuteurs, fichierExiste } = await monter(visible)
      await terminer('👉 Recommandé — quand fin.txt existe, relis les notes.')
      expect(minuteurs.size).toBe(1)
      await terminer('Terminé.\nAUTOWIN_FIN_V1', 'fin')
      expect(minuteurs.size).toBe(0)
      expect(fichierExiste).not.toHaveBeenCalled()
      expect(pilotChat).not.toHaveBeenCalled()
    }
  )

  it.each([true, false])(
    'une attente utile ne part qu’une fois même si le réveil est rejoué (visible %s)',
    async (visible) => {
      const { pilotChat, terminer, minuteurs } = await monter(visible)
      await terminer('👉 Recommandé — quand fin.txt existe, relis les notes.')
      expect(minuteurs.size).toBe(1)
      const [id, sonde] = [...minuteurs][0]
      minuteurs.delete(id)
      await act(async () => {
        sonde()
        sonde()
      })
      expect(pilotChat).toHaveBeenCalledTimes(1)
      expect(pilotChat.mock.calls[0][0].at(-1).content).toContain('relis les notes')
      expect(minuteurs.size).toBe(0)
    }
  )

  it.each([
    [true, true],
    [true, false],
    [false, true],
    [false, false]
  ])(
    'fin reçue pendant une vérification déjà partie (visible %s, présent %s)',
    async (visible, present) => {
      const { pilotChat, terminer, minuteurs, fichierExiste } = await monter(visible)
      let conclure!: (present: boolean) => void
      fichierExiste.mockImplementation(
        () =>
          new Promise((r) => {
            conclure = r
          })
      )
      await terminer('👉 Recommandé — quand fin.txt existe, relis les notes.')
      expect(minuteurs.size).toBe(1)
      const [id, sonde] = [...minuteurs][0]
      minuteurs.delete(id)
      await act(async () => {
        sonde()
      })
      expect(fichierExiste).toHaveBeenCalledTimes(1)
      await terminer('Terminé.\nAUTOWIN_FIN_V1', 'fin')
      await act(async () => conclure(present))
      expect(pilotChat).not.toHaveBeenCalled()
      expect(minuteurs.size).toBe(0)
    }
  )
})

const agent = (texte: string): Msg =>
  ({ role: 'assistant', content: texte, parts: [{ kind: 'text', text: texte }] }) as unknown as Msg
const base = {
  actif: true,
  occupe: false,
  dernierTourTraite: null,
  dernierPromptEnvoye: null,
  brouillonPresent: false
}

describe('mode auto — signal de fin explicite AUTOWIN_FIN_V1', () => {
  it.each([true, false])(
    'la fin prime même avec question, scout et attente (recherche %s)',
    (recherche) => {
      const t = agent(
        'CIBLE: cache\nAUTOWIN_PROMPT_V1: Quand fin.txt existe, relis-le.\nAUTOWIN_FIN_V1'
      )
      if (t.role !== 'assistant') throw Error()
      t.parts.push({
        kind: 'action',
        name: 'ask',
        ok: true,
        data: {
          question: 'Quel format local ?',
          options: ['JSON', 'YAML']
        }
      })
      const fil = [
        {
          role: 'user',
          content: 'Choisis toi-même entre JSON et YAML pour le format local.'
        } as Msg,
        t
      ]
      expect(
        deciderRelanceAuto({ ...base, fil, tourEstUnScout: true, proposerNouvelleCible: recherche })
      ).toMatchObject({ action: 'arreter', raison: 'fin-explicite' })
    }
  )

  it.each([
    '`AUTOWIN_FIN_V1`',
    // Sans ligne vide, le prompt suivant appartient encore au paragraphe cité.
    '> AUTOWIN_FIN_V1\n',
    '    AUTOWIN_FIN_V1',
    '~~~\nAUTOWIN_FIN_V1\n~~~'
  ])('une citation ne commande rien (%s)', (exemple) => {
    expect(
      deciderRelanceAuto({ ...base, fil: [agent(exemple + '\nAUTOWIN_PROMPT_V1: Relis A')] })
    ).toMatchObject({ action: 'envoyer', texte: 'Relis A' })
  })

  it('un prompt dans la continuation Markdown du paragraphe cité reste inerte', () => {
    const fil = [agent('> AUTOWIN_FIN_V1\nAUTOWIN_PROMPT_V1: Relis A')]
    expect(deciderRelanceAuto({ ...base, fil })).toMatchObject({
      action: 'attendre',
      raison: 'aucun-prompt'
    })
  })

  it('sans identifiant, distingue deux suites de même longueur et reconnaît une relecture', () => {
    const fil = [agent('AUTOWIN_PROMPT_V1: Relis A')]
    const dernierTourTraite = signatureTour(fil)
    if (fil[0].role !== 'assistant') throw Error()
    expect(signatureTour([{ ...fil[0], turnId: 'pending' }])).toBe(dernierTourTraite)
    expect(
      deciderRelanceAuto({ ...base, dernierTourTraite, fil: structuredClone(fil) })
    ).toMatchObject({ raison: 'deja-traite' })
    expect(
      deciderRelanceAuto({ ...base, dernierTourTraite, fil: [agent('AUTOWIN_PROMPT_V1: Relis B')] })
    ).toMatchObject({ action: 'envoyer', texte: 'Relis B' })
  })

  it('un tour identifié reste le même après relecture, même avec davantage d’historique', () => {
    const a = { ...agent('AUTOWIN_PROMPT_V1: Relis A'), turnId: 't' }
    if (a.role !== 'assistant') throw Error()
    expect(signatureTour([a])).toBe(
      signatureTour([agent('historique'), { ...a, messageId: 'persisté' }])
    )
    expect(signatureTour([a])).not.toBe(signatureTour([{ ...a, turnId: 't2' }]))
  })
  it('sans identifiant, relit la même question même si ses champs ont changé d’ordre', () => {
    const fil = (inverse: boolean, autre = false): Msg[] => {
      const question = 'Quel format local ?'
      const options = ['JSON', autre ? 'CSV' : 'YAML']
      const data = inverse ? { options, question } : { question, options }
      return [
        { role: 'assistant', parts: [{ kind: 'action', name: 'ask', ok: true, data }] } as Msg
      ]
    }
    expect(signatureTour(fil(false))).toBe(signatureTour(fil(true)))
    expect(signatureTour(fil(false))).not.toBe(signatureTour(fil(false, true)))
  })
  it('arrête sur la ligne de fin, même quand la rubrique ne dit pas « rien »', () => {
    const texte = ['✅ Fait', '- titres allongés', '👉 Recommandé — aucune suite, le travail est livré', 'AUTOWIN_FIN_V1'].join('\n')
    expect(deciderRelanceAuto({ ...base, fil: [agent(texte)] })).toMatchObject({
      action: 'arreter',
      raison: 'fin-explicite'
    })
  })
  it('passe avant un prompt suivant écrit par erreur', () => {
    const texte = ['👉 Recommandé — passer en terrain', 'AUTOWIN_PROMPT_V1: lance X', 'AUTOWIN_FIN_V1: livré'].join('\n')
    expect(deciderRelanceAuto({ ...base, fil: [agent(texte)] })).toMatchObject({ raison: 'fin-explicite' })
  })
  it("ne se déclenche ni dans un bloc de code ni au milieu d'une phrase", () => {
    expect(signalFinExplicite('```\nAUTOWIN_FIN_V1\n```')).toBe(false)
    expect(signalFinExplicite('écris AUTOWIN_FIN_V1 quand tu as fini')).toBe(false)
    expect(deciderRelanceAuto({ ...base, fil: [agent('👉 Recommandé — passer en terrain\nAUTOWIN_PROMPT_V1: lance X')] })).toMatchObject({ action: 'envoyer' })
  })
  it("reste invisible à l'affichage, y compris en cours d'écriture", () => {
    expect(retirerLignePromptSuivant('Fini.\nAUTOWIN_FIN_V1')).not.toContain('AUTOWIN_FIN')
    expect(retirerLignePromptSuivant('Fini.\nAUTOWIN_FI')).not.toContain('AUTOWIN_FI')
  })
})

/*
 * SUR LE FIL AFFICHÉ AUSSI, AUTOWIN_FIN_V1 ÉTEINT LE MODE AUTO (2026-11-05).
 *
 * Demande de l'utilisateur : « quand ya écris ça, ça doit arrêter le mode auto aussi ». La fin écrite
 * par Autowin (« passer à la prochaine demande ») le faisait déjà ; la ligne de fin du modèle, elle,
 * ne coupait que les fils d'arrière-plan : sur le fil affiché (`proposerNouvelleCible: true`), elle
 * envoyait la relève « propose-moi avec `ask` 2 à 10 nouvelles cibles », un tour payé de plus sur une
 * chaîne que l'agent venait de déclarer finie.
 */
describe('mode auto — AUTOWIN_FIN_V1 éteint aussi le fil affiché', () => {
  const affiche = { ...base, proposerNouvelleCible: true }
  const humain = { role: 'user', content: '/build ajoute la garde' } as unknown as Msg

  it('arrête, sans envoyer la relève « nouvelles cibles »', () => {
    const fil = [humain, agent('Garde ajoutée, tests verts.\n\nAUTOWIN_FIN_V1: livré')]
    const decision = deciderRelanceAuto({ ...affiche, fil })
    expect(decision).toMatchObject({ action: 'arreter', raison: 'fin-explicite' })
    expect(decision).not.toMatchObject({ texte: PROMPT_NOUVELLE_CIBLE })
  })

  it('arrête aussi quand la rubrique dit « rien » en plus de la ligne de fin', () => {
    const texte = 'Livré.\n\n⏳ Reste à faire : rien\nAUTOWIN_FIN_V1'
    expect(deciderRelanceAuto({ ...affiche, fil: [humain, agent(texte)] })).toMatchObject({
      action: 'arreter',
      raison: 'fin-explicite'
    })
  })

  it('jumeau : une fin écrite par le modèle sans la ligne garde sa relève (conv-307)', () => {
    const fil = [humain, agent('Livré.\n\n⏳ Reste à faire : rien')]
    expect(deciderRelanceAuto({ ...affiche, fil })).toMatchObject({
      action: 'envoyer',
      texte: PROMPT_NOUVELLE_CIBLE
    })
  })

  it('jumeau : la ligne citée dans un bloc de code ne coupe rien', () => {
    const fil = [humain, agent('Livré.\n\n```\nAUTOWIN_FIN_V1\n```\n\n⏳ Reste à faire : rien')]
    expect(deciderRelanceAuto({ ...affiche, fil })).toMatchObject({
      action: 'envoyer',
      texte: PROMPT_NOUVELLE_CIBLE
    })
  })
})
