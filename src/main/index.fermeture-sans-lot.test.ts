/**
 * Une fermeture engagée garde les plans de lots en pause. `before-quit` coupe la relance du moteur
 * (`relanceMoteurHandle = null`) : si « redémarrage attendu » ne lisait que cette relance, il
 * repasserait à faux pendant la fermeture, et le rappel de pause d'un plan lancerait un lot dans
 * une app qui s'en va. Son fil serait créé, mais le plan qui le nomme ne serait pas posé sur disque
 * avant la sortie : au démarrage suivant, le lot repart dans un second fil et le premier reste vide.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const source = readFileSync(new URL('./index.ts', import.meta.url), 'utf8')

describe('fermeture de l’app et plans de lots', () => {
  it('le coordinateur lit la fermeture même après la coupure de la relance', () => {
    const liaison = readFileSync(new URL('./ipc/chat-plans-et-taches.ts', import.meta.url), 'utf8')
    expect(source).toContain('bus.fermetureEngagee = () => fermetureEngagee')
    // Les départs retenus avant un redémarrage comptent aussi : un lot lancé là serait relu « interrompu ».
    expect(liaison).toContain(
      'fermetureEngagee: () => (bus.fermetureEngagee?.() ?? false) || activeChatTurns.departs.active'
    )
  })

  it('before-quit engage la fermeture avant de couper la relance du moteur', () => {
    const avantQuitter = source.slice(source.indexOf("app.on('before-quit'"))
    const engagement = avantQuitter.indexOf('fermetureEngagee = true')
    expect(engagement).toBeGreaterThan(-1)
    expect(engagement).toBeLessThan(avantQuitter.indexOf('relanceMoteurHandle = null'))
    // Avant la sortie anticipée des terminaux : leur fermeture laisse passer des tours de boucle.
    expect(engagement).toBeLessThan(avantQuitter.indexOf('fermerTerminauxAvantSortie('))
  })
})
