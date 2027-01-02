import { describe, expect, it } from 'vitest'
import { collectOrchestrationContext, sansRecopieDeLaTache } from './orchestration-context'

/**
 * Mesuré sur un lot réel : sa demande (20 000 caractères) était envoyée quatre fois à l'agent, et
 * l'ensemble regrossissait à chaque relance, relu à chacun de ses appels.
 */
const lignes = (de: number, a: number): string =>
  Array.from(
    { length: a - de + 1 },
    (_, i) => `- point ${de + i} : une consigne assez longue pour peser dans le message envoyé`
  ).join('\n')
const demande = `/build Refais la boutique\n\n${lignes(1, 60)}`
const compte = (texte: string, motif: string): number => texte.split(motif).length - 1

describe('la demande n’est pas recopiée dans le contexte d’un run', () => {
  it('le message qui porte la demande est remplacé par un renvoi', () => {
    const contexte = collectOrchestrationContext({
      task: demande,
      conversation: { id: 'c', messages: [{ role: 'user', content: demande }] }
    })
    expect(compte(contexte, '- point 30 :')).toBe(1)
    expect(contexte).toContain('UTILISATEUR: [')
    expect(contexte).toMatch(/déjà dans la tâche, non recopié : 61 lignes/)
  })

  it('un essai précédent ne garde que ce qui diffère de la tâche', () => {
    const precedent = `/build Refais la boutique\n\n${lignes(1, 30)}\nTon essai précédent a été REFUSÉ : il manque le prix.\n${lignes(31, 60)}`
    const contexte = collectOrchestrationContext({
      task: demande,
      conversation: {
        id: 'c',
        messages: [
          { role: 'user', content: precedent },
          { role: 'assistant', content: 'échec' },
          { role: 'user', content: demande }
        ]
      }
    })
    expect(contexte).toContain('il manque le prix')
    expect(compte(contexte, '- point 30 :')).toBe(1)
    expect(compte(contexte, '- point 45 :')).toBe(1)
  })

  it('ce qui diffère au bout d’un message démesuré n’est pas perdu par la coupe', () => {
    const longue = `Refais\n${lignes(1, 400)}`
    const contexte = collectOrchestrationContext({
      task: longue,
      conversation: {
        id: 'c',
        messages: [{ role: 'user', content: `${longue}\nEt garde le bouton bleu.` }]
      }
    })
    expect(contexte).toContain('Et garde le bouton bleu.')
  })

  it('une demande courte ou différente reste entière', () => {
    const contexte = collectOrchestrationContext({
      task: 'go',
      conversation: {
        id: 'c',
        messages: [
          { role: 'user', content: demande },
          { role: 'user', content: 'go' }
        ]
      }
    })
    expect(contexte).toContain('- point 60 :')
    expect(contexte).toContain('UTILISATEUR: go')
  })
})

describe('le contexte joint à côté de la tâche ne la répète pas', () => {
  const contexte = collectOrchestrationContext({ task: demande, conversation: { id: 'c' } })

  it('la ligne « Tâche: » devient un renvoi, le reste ne bouge pas', () => {
    const allege = sansRecopieDeLaTache(contexte, demande)
    expect(allege).toMatch(/^\[COLLECTE DE CONTEXTE/)
    expect(allege).not.toContain('- point 30 :')
    expect(allege).toContain('bloc « TÂCHE »')
    expect(allege).toContain('Conversation: c')
  })

  it('une autre tâche, ou une tâche courte, reste écrite', () => {
    expect(sansRecopieDeLaTache(contexte, `${demande} autre`)).toBe(contexte)
    const court = collectOrchestrationContext({ task: 'corrige' })
    expect(sansRecopieDeLaTache(court, 'corrige')).toBe(court)
    expect(sansRecopieDeLaTache('', demande)).toBe('')
  })
})
