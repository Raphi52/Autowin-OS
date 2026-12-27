import { describe, expect, it } from 'vitest'
import { remplacerContenuJoint } from './pieces-jointes-journal'

const image = 'iVBORw0KGgo'.repeat(400_000) // ~4,4 Mo, comme une capture

describe('remplacerContenuJoint', () => {
  it('retire le base64 d une image jointe (rejeu conv-331)', () => {
    const appel = {
      messages: [
        {
          role: 'user',
          content: 'ETAT DE L APP',
          attachments: [{ name: 'image.png', mimeType: 'image/png', kind: 'image', content: image }]
        }
      ]
    }
    const ligne = JSON.stringify(appel, remplacerContenuJoint)
    expect(ligne.length).toBeLessThan(500)
    expect(ligne).toContain('image.png')
    expect(ligne).toContain('piece jointe non journalisee')
  })

  it('retire aussi une piece jointe du journal causal, qui nomme son type `mediaType`', () => {
    const charge = { kind: 'attachment', name: 'a.xls', mediaType: 'application/vnd.ms-excel' }
    const ligne = JSON.stringify({ ...charge, content: image }, remplacerContenuJoint)
    expect(ligne.length).toBeLessThan(300)
    // Le meme champ sur un appel d'outil decrit un texte utile : il reste entier.
    const outil = { kind: 'tool-call', mediaType: 'application/json', content: 'x'.repeat(5_000) }
    expect(JSON.parse(JSON.stringify(outil, remplacerContenuJoint))).toEqual(outil)
  })

  it('garde intacts le texte du message et une piece jointe texte', () => {
    const long = 'x'.repeat(10_000)
    const appel = {
      content: long,
      attachments: [{ name: 'a.md', mimeType: 'text/markdown', content: long }]
    }
    expect(JSON.parse(JSON.stringify(appel, remplacerContenuJoint))).toEqual(appel)
  })
})
