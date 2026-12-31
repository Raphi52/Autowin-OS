// @vitest-environment happy-dom
/**
 * LIGNE « LECTURE RETENUE » (2026-10-23 : « affiche la ligne avec un style distinct,
 * texte atténué et petite étiquette « lecture », pour qu'elle se repère d'un coup d'œil avant la
 * réponse »). Le processus principal l'envoie dans son propre flux (`FLUX_LECTURE_RETENUE`) ; le
 * fil la fondait jusqu'ici dans la réponse, au même style qu'elle.
 *
 * Entrées qui feraient échouer une correction fausse :
 *  - la ligne encore fusionnée dans le bloc de la réponse (un seul `.msg-body`) ;
 *  - l'étiquette absente, ou « Lecture retenue : » répété à côté d'elle ;
 *  - la ligne prise pour la RÉPONSE (point bleu) d'un tour qui n'a rien écrit d'autre ;
 *  - deux textes ordinaires qui ne fusionnent plus (le découpage doit viser ce seul flux).
 */
import { describe, expect, it } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { ChatMessageRow } from './ChatMessageRow'
import { groupAssistantActivity } from './chat-view-model'
import { placeDeLaReponse } from './rail-du-tour'
import { FLUX_LECTURE_RETENUE } from '../../../shared/lecture-retenue'
import type { Msg } from './chat-view-types'
import type { ChatPart } from './chat-view-model'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const DEBUT = 1_790_000_000_000
// Le texte RÉEL émis (turn-journals, 2026-10-23), raccourci.
const ANNONCE =
  'Lecture retenue : « Ajouter à la rivière un sélecteur qui filtre les données » — si tu voulais plutôt « changer l’échelle de temps visible (zoom) », dis-le.\n\n'
const lecture: ChatPart = {
  kind: 'text',
  streamId: FLUX_LECTURE_RETENUE,
  text: ANNONCE,
  at: DEBUT + 6_000
}
const reponse: ChatPart = {
  kind: 'text',
  streamId: '0:0',
  text: 'Je ne modifie aucun fichier, comme demandé.',
  at: DEBUT + 9_000
}

async function rendre(
  parts: ChatPart[],
  fini = true,
  enPlus: Record<string, unknown> = {}
): Promise<Element> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  const message = {
    role: 'assistant',
    content: '',
    turnId: 't1',
    done: fini,
    status: fini ? 'completed' : 'running',
    debutDuTour: DEBUT,
    parts,
    ...enPlus
  }
  await act(async () => {
    root.render(
      createElement(ChatMessageRow, {
        message: message as unknown as Msg,
        conversationId: 'conv-test'
      } as never)
    )
  })
  const copie = host.querySelector('.msg.assistant')!.cloneNode(true) as Element
  await act(async () => root.unmount())
  host.remove()
  return copie
}

describe('ligne « Lecture retenue » dans le fil', () => {
  it('s’affiche à part, avant la réponse, sous une étiquette « compréhension »', async () => {
    const tour = await rendre([lecture, reponse])
    const ligne = tour.querySelector('[data-testid="lecture-retenue"]')
    expect(ligne, 'la ligne doit avoir son propre bloc').not.toBeNull()
    expect(ligne?.closest('.msg-body'), 'jamais dans le bloc de la réponse').toBeNull()
    expect(ligne?.querySelector('.msg-lecture-etiquette')?.textContent).toBe('compréhension')
    const texte = ligne?.querySelector('.msg-lecture-texte')?.textContent ?? ''
    // Ce qui a été compris, et rien d'autre (« mets juste ce qu'il a compris, point ») :
    // la ligne de cet ancien fil porte encore l'autre lecture, elle ne s'affiche plus.
    expect(texte).toBe('« Ajouter à la rivière un sélecteur qui filtre les données »')
    expect(texte).not.toContain('si tu voulais plutôt')
    expect(texte, 'l’étiquette dit déjà ce qu’est la ligne').not.toContain('Lecture retenue')
    // Pastille nacrée : la phrase comprise en gras, une coche dans l'étiquette.
    expect(ligne?.querySelector('.msg-lecture-sens')?.textContent).toBe(texte)
    expect(ligne?.querySelector('.msg-lecture-etiquette svg.msg-lecture-coche')).not.toBeNull()
    // La réponse reste un bloc ordinaire, APRÈS la ligne, et c'est elle le dernier point du rail.
    const blocs = [...tour.querySelectorAll('.msg-body, [data-testid="lecture-retenue"]')]
    expect(blocs.map((b) => b.getAttribute('data-testid') ?? 'reponse')).toEqual([
      'lecture-retenue',
      'reponse'
    ])
    expect(tour.querySelector('[data-nature="reponse"]')?.textContent).toContain(
      'Je ne modifie aucun fichier'
    )
    expect(tour.querySelector('[data-nature="reponse"] [data-testid="lecture-retenue"]')).toBeNull()
  })

  it('ne fait passer le reflet que pendant le tour, jamais sur un tour fini (conv-1280)', async () => {
    const enCours = await rendre([lecture, reponse], false)
    expect(enCours.querySelector('.msg-lecture-etiquette')?.hasAttribute('data-arrivee')).toBe(true)
    const fini = await rendre([lecture, reponse])
    expect(fini.querySelector('.msg-lecture-etiquette')?.hasAttribute('data-arrivee')).toBe(false)
  })

  it('se lit en tête du tour, au-dessus de Raisonnement, Actions et Étapes (conv-1280)', async () => {
    const action: ChatPart = {
      kind: 'action',
      actionId: 'a1',
      name: 'run',
      ok: true,
      at: DEBUT + 2_000
    }
    const tour = await rendre([action, lecture, reponse], true, {
      reasoning: 'Je lis la rivière.'
    })
    const ligne = tour.querySelector('[data-testid="lecture-retenue"]')
    const cadre = tour.querySelector('.thinking-block')
    expect(cadre, 'le bloc Raisonnement / Actions / Étapes doit être rendu').not.toBeNull()
    expect(ligne).not.toBeNull()
    // Avant le cadre du tour dans le document, et une seule fois (plus dans la suite du tour).
    expect(ligne!.compareDocumentPosition(cadre!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(tour.querySelectorAll('[data-testid="lecture-retenue"]')).toHaveLength(1)
    expect(tour.querySelector('.msg-turn [data-testid="lecture-retenue"]')).toBeNull()
  })

  it('ne fait pas disparaître le bloc du tour quand elle arrive avant le modèle (conv-631)', async () => {
    const avant = await rendre([], false)
    expect(avant.querySelector('.thinking-block')).not.toBeNull()
    const apres = await rendre([lecture], false)
    expect(apres.querySelector('[data-testid="lecture-retenue"]')).not.toBeNull()
    expect(apres.querySelector('.thinking-block'), 'le tour attend encore').not.toBeNull()
    // Témoin : tour coupé sans que le modèle ait rien fait, il n'y a rien à montrer.
    expect((await rendre([lecture])).querySelector('.thinking-block')).toBeNull()
  })

  it('n’est jamais prise pour la réponse d’un tour qui n’a rien écrit d’autre', async () => {
    const tour = await rendre([
      lecture,
      { kind: 'action', actionId: 'route:0', name: 'orchestrate', ok: true, at: DEBUT + 7_000 }
    ])
    expect(tour.querySelector('[data-testid="lecture-retenue"]')).not.toBeNull()
    expect(tour.querySelector('[data-nature="reponse"]')).toBeNull()
  })
})

describe('découpage des textes du tour', () => {
  it('sépare le seul flux de la lecture, et fusionne toujours les autres textes', () => {
    const blocs = groupAssistantActivity([
      lecture,
      reponse,
      { kind: 'text', streamId: '0:1', text: 'Suite de la réponse.' }
    ])
    expect(blocs).toHaveLength(2)
    expect(blocs[0]).toMatchObject({ kind: 'text', lectureRetenue: true, at: DEBUT + 6_000 })
    expect(blocs[1]).toMatchObject({ kind: 'text' })
    expect(blocs[1]).not.toHaveProperty('lectureRetenue')
    expect((blocs[1] as { text: string }).text).toBe(
      'Je ne modifie aucun fichier, comme demandé.\nSuite de la réponse.'
    )
    expect(placeDeLaReponse([blocs], true)).toEqual([0, 1])
    expect(placeDeLaReponse([[blocs[0]]], true)).toBeUndefined()
  })

  it('arrivée APRÈS le début de la réponse, elle se range en tête sans la couper (conv-1240)', () => {
    // Lue en parallèle du modèle : sur un tour rapide, la ligne arrive entre deux morceaux du texte.
    const blocs = groupAssistantActivity([
      reponse,
      { ...lecture, at: DEBUT + 10_000 },
      { kind: 'text', streamId: '0:0', text: 'Suite de la réponse.' }
    ])
    expect(blocs).toHaveLength(2)
    expect(blocs[0]).toMatchObject({ kind: 'text', lectureRetenue: true })
    expect((blocs[1] as { text: string }).text).toBe(
      'Je ne modifie aucun fichier, comme demandé.\nSuite de la réponse.'
    )
  })
})
