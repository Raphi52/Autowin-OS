import { describe, expect, it } from 'vitest'
import { argumentsDuPilote } from '../chat/tour-joue.test-helpers'
import { buildTurnMessageBlocks, buildTurnMessages } from '../chat/chat-turn-messages'
import {
  NOTE_REPRISE_APRES_ARRET,
  estUnTourArrete,
  noteRepriseApresArret
} from './reprise-apres-arret'

/**
 * 2026-10-25 : après un tour coupé juste après un résultat d'outil, le CLI insère à la
 * reprise « Continue from where you left off. » puis une réponse synthétique « No response
 * requested. » (83 cas relevés dans les sessions du poste). L'explication vivait dans la
 * constitution, relue à chaque tour ; elle part désormais avec le seul message qui suit un tour arrêté.
 */
describe('estUnTourArrete — lu dans le statut du store', () => {
  it.each(['cancelled', 'interrupted', 'failed'] as const)('retient un tour %s', (status) => {
    expect(estUnTourArrete({ role: 'assistant', status })).toBe(true)
  })

  it('jamais un tour terminé, en cours ou sans statut, ni un message utilisateur', () => {
    expect(estUnTourArrete({ role: 'assistant', status: 'completed' })).toBe(false)
    expect(estUnTourArrete({ role: 'assistant', status: 'streaming' })).toBe(false)
    expect(estUnTourArrete({ role: 'assistant' })).toBe(false)
    expect(estUnTourArrete({ role: 'user', status: 'cancelled' })).toBe(false)
    expect(estUnTourArrete(undefined)).toBe(false)
  })
})

describe('noteRepriseApresArret — seulement quand le DERNIER tour de l agent s est arrêté', () => {
  it('rend la note après un tour arrêté', () => {
    const note = noteRepriseApresArret([
      { role: 'user' },
      { role: 'assistant', arrete: true },
      { role: 'user' }
    ])
    expect(note).toBe(NOTE_REPRISE_APRES_ARRET)
    expect(note).toContain('« No response requested. »')
    expect(note).toContain('« Continue from where you left off. »')
    expect(note).toMatch(/ni de l'utilisateur ni de toi/u)
  })

  it('saute une consigne envoyée pendant le tour arrêté', () => {
    expect(
      noteRepriseApresArret([
        { role: 'assistant', arrete: true },
        { role: 'user', orientation: true },
        { role: 'user' }
      ])
    ).toBe(NOTE_REPRISE_APRES_ARRET)
  })

  it('rien quand le dernier tour est terminé, même si un tour plus ancien s est arrêté', () => {
    expect(
      noteRepriseApresArret([
        { role: 'assistant', arrete: true },
        { role: 'user' },
        { role: 'assistant' },
        { role: 'user' }
      ])
    ).toBe('')
  })

  it('rien quand le dernier message n est pas une demande, ou sans historique', () => {
    expect(noteRepriseApresArret([{ role: 'user' }, { role: 'assistant', arrete: true }])).toBe('')
    expect(noteRepriseApresArret([])).toBe('')
    expect(noteRepriseApresArret([{ role: 'user' }])).toBe('')
  })
})

describe('le message envoyé au modèle porte la note, juste avant la demande', () => {
  const history = [
    { role: 'user', content: 'lance le build' },
    { role: 'assistant', content: 'Je lance…', arrete: true },
    { role: 'user', content: 'reprends' }
  ]
  const base = {
    snapshot: {},
    brainContext: '',
    memoryEcho: '',
    history,
    lastUserMessage: 'reprends'
  }

  it('session reprise après un arrêt : la note précède la demande', () => {
    const blocs = buildTurnMessageBlocks({ ...base, resumeSessionId: 's' })
    const noms = blocs.map((b) => b.name)
    expect(noms).toContain('repriseApresArret')
    expect(noms.indexOf('repriseApresArret')).toBe(noms.indexOf('messageUtilisateur') - 1)
  })

  it('session reprise sans arrêt : aucune note', () => {
    const h = history.map(({ arrete: _arrete, ...m }) => m)
    const texte = buildTurnMessages({ ...base, history: h, resumeSessionId: 's' }).join('\n')
    expect(texte).not.toContain('No response requested')
  })

  it('session neuve (fil aplati par l app, sans ligne du CLI) : aucune note', () => {
    const texte = buildTurnMessages(base).join('\n')
    expect(texte).not.toContain('No response requested')
  })
})

/** L'interface n'envoie pas le statut d'un message : un vrai tour de chat le relit dans le store. */
describe('le drapeau arrete atteint le pilote', () => {
  it.each(['cancelled', 'completed'] as const)('dernière réponse « %s »', async (status) => {
    const [historique] = await argumentsDuPilote('reprends', (conversations, id) => {
      conversations.append(id, { role: 'user', content: 'lance le build' })
      conversations.append(id, { role: 'assistant', content: 'Je lance…' })
      const reponse = conversations.get(id)!.messages.at(-1)!
      reponse.status = status
    })
    expect(historique).toMatchObject([
      { role: 'user', content: 'lance le build' },
      { role: 'assistant', content: 'Je lance…' },
      { role: 'user', content: 'reprends' }
    ])
    expect((historique as Array<{ arrete?: boolean }>).map((m) => m.arrete === true)).toEqual([
      false,
      status === 'cancelled',
      false
    ])
  })
})
