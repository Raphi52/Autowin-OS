// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DEBUT_DE_REPARATION,
  phraseDeLEnvoiRegle,
  phraseDuRefus,
  refusDePublication
} from '../../../shared/echec-publication'
import { suiviDeLaReparation } from './chat-message-keys'
import { ChatMessageRow } from './ChatMessageRow'
import type { Msg } from './chat-view-types'

const refus = { status: 'skipped', reason: 'tests-rouges' }
const app = (text: string, plus = {}): Msg =>
  ({
    role: 'assistant',
    parts: [{ kind: 'text', text }],
    status: 'completed',
    done: true,
    ...plus
  }) as unknown as Msg
const AVIS = app(phraseDuRefus(refusDePublication(refus, { reparation: true })!))
const REFUS = app(phraseDuRefus(refusDePublication(refus)!))
const LANCEE = { role: 'user', content: `${DEBUT_DE_REPARATION} (essai 1/3) : …` } as Msg
const REPONSE = app('Corrigé.', { turnId: 't2' })
const REPARE = phraseDeLEnvoiRegle({ status: 'committed' }, true)!

afterEach(() => {
  document.body.innerHTML = ''
})

describe('la suite de l’avis « Envoi en réparation »', () => {
  it.each<[string, Msg[], string | undefined]>([
    ['rien n’est parti', [AVIS], 'attente'],
    ['le tour tourne', [AVIS, LANCEE, app('', { turnId: 't2', done: false })], 'en-cours'],
    ['un avis de l’app ne finit pas le tour', [AVIS, LANCEE, app('⚠️ Copie')], 'en-cours'],
    ['le tour est fini', [AVIS, LANCEE, REPONSE], 'terminee'],
    [
      'le tour est coupé',
      [AVIS, LANCEE, app('', { turnId: 't2', status: 'interrupted' })],
      'arretee'
    ],
    ['l’envoi est passé', [AVIS, LANCEE, REPONSE, app(REPARE)], `resultat:${REPARE}`],
    ['un nouveau refus', [AVIS, LANCEE, REPONSE, AVIS], 'refusee'],
    ['un refus réglé plus tard', [REFUS, AVIS, REPONSE, app(REPARE)], `resultat:${REPARE}`],
    ['un refus encore vrai', [REFUS, REPONSE], undefined],
    ['une réponse ordinaire', [REPONSE], undefined]
  ])('%s', (_cas, fil, attendu) => {
    expect(suiviDeLaReparation(fil, 0)).toBe(attendu)
  })

  it('le résultat remplace l’attente, sur la ligne même de l’avis', async () => {
    const hote = document.createElement('div')
    document.body.appendChild(hote)
    const racine = createRoot(hote)
    const montrer = (fil: Msg[]): Promise<void> =>
      act(async () =>
        racine.render(
          createElement(ChatMessageRow, {
            message: AVIS,
            conversationId: 'A',
            suiviReparation: suiviDeLaReparation(fil, 0)
          } as never)
        )
      )
    const suivi = (): string | null | undefined =>
      hote.querySelector('[data-testid="suivi-reparation"]')?.textContent
    await montrer([AVIS])
    expect(suivi()).toContain('pas encore commencée')
    await montrer([AVIS, LANCEE, REPONSE, app(REPARE)])
    expect(suivi()).toBe(REPARE)
  })
})
