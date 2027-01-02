import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ActiveChatTurns } from './active-chat-turns'
import { RetenueDesDeparts, type DepartRetenu } from './retenue-des-departs'

const message = (conversationId: string, content = 'bonjour'): DepartRetenu => ({
  conversationId,
  messages: [{ role: 'user', content }]
})

describe('retenue des départs', () => {
  let dossier = ''
  let retenue: RetenueDesDeparts
  beforeEach(() => {
    dossier = join(mkdtempSync(join(tmpdir(), 'departs-')), 'retenus')
    retenue = new RetenueDesDeparts()
    retenue.brancher(dossier)
  })
  afterEach(() => rmSync(join(dossier, '..'), { recursive: true, force: true }))

  const relue = (): RetenueDesDeparts => {
    const autre = new RetenueDesDeparts()
    autre.brancher(dossier)
    return autre
  }

  it('sans retenue, un départ passe et rien ne s’écrit', async () => {
    expect(await retenue.passer(message('a'))).toBe(true)
    expect(existsSync(dossier)).toBe(false)
  })

  it('retenu, il attend ; relâché, il part et sa copie disparaît', async () => {
    retenue.retenir()
    const depart = retenue.passer(message('a'))
    expect(retenue.fils()).toEqual(['a'])
    expect(readdirSync(dossier)).toHaveLength(1)
    retenue.relacher()
    expect(await depart).toBe(true)
    expect(retenue.fils()).toEqual([])
    expect(readdirSync(dossier)).toEqual([])
  })

  it('arrêté avant de partir, il ne part ni maintenant ni après le redémarrage', async () => {
    retenue.retenir()
    const a = retenue.passer(message('a'))
    void retenue.passer(message('b'))
    expect(retenue.annuler('a')).toBe(true)
    expect(await a).toBe(false)
    expect(retenue.annuler('a')).toBe(false)
    expect(
      relue()
        .heritage()
        .map(({ depart }) => depart.conversationId)
    ).toEqual(['b'])
  })

  it('l’app rouverte retrouve les messages entiers, dans l’ordre, jusqu’à leur départ', () => {
    vi.useFakeTimers()
    try {
      retenue.retenir()
      void retenue.passer({ ...message('b', 'premier'), depuisLEcran: true })
      vi.advanceTimersByTime(5)
      void retenue.passer(message('a', 'second'))
    } finally {
      vi.useRealTimers()
    }
    const [premier, second] = relue().heritage()
    expect(premier.depart).toEqual({ ...message('b', 'premier'), depuisLEcran: true })
    expect(second.depart).toEqual(message('a', 'second'))
    premier.retirer()
    expect(relue().heritage()).toHaveLength(1)
    // Ceux du processus en cours ne sont pas un héritage : ils repartiraient deux fois.
    expect(retenue.heritage()).toEqual([])
  })

  it('la demande d’une personne part malgré la retenue, celle d’un agent dans un autre fil attend', async () => {
    retenue.retenir()
    const partie = await retenue.pourUnePersonne('a', async () => {
      void retenue.passer(message('b'))
      return retenue.passer(message('a'))
    })
    expect(partie).toBe(true)
    expect(retenue.fils()).toEqual(['b'])
    expect(readdirSync(dossier)).toHaveLength(1)
  })

  it('le laissez-passer ne vaut que pour cet envoi, même s’il échoue', async () => {
    retenue.retenir()
    const echec = retenue.pourUnePersonne('a', () => Promise.reject(new Error('fil inconnu')))
    await expect(echec).rejects.toThrow('fil inconnu')
    void retenue.passer(message('a'))
    expect(retenue.fils()).toEqual(['a'])
  })

  it('un fichier illisible est retiré, sans emporter les autres', () => {
    retenue.retenir()
    void retenue.passer(message('a'))
    writeFileSync(join(dossier, '0-casse.json'), '{')
    expect(relue().heritage()).toHaveLength(1)
    expect(readdirSync(dossier)).toHaveLength(1)
  })

  it('un message qui ne s’enregistre pas part tout de suite au lieu de risquer sa perte', async () => {
    writeFileSync(dossier, 'un fichier là où il faudrait un dossier')
    retenue.retenir()
    expect(await retenue.passer(message('a'))).toBe(true)
  })

  it('un fil retenu est occupé pour les autres, mais ne retarde pas le redémarrage', () => {
    const tours = new ActiveChatTurns()
    tours.departs.brancher(dossier)
    tours.departs.retenir()
    void tours.departs.passer(message('a'))
    expect(tours.isInFlight('a')).toBe(true)
    expect(tours.inFlightConversations()).toEqual([])
  })
})
