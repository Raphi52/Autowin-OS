// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { fileKind, MAX_INLINE_TEXT_BYTES } from './chat-attachments'

/** La taille limite est annoncée à l’utilisateur : un fichier de cette taille exacte se lit encore en texte. */
describe('un texte joint à la taille limite', () => {
  const texteDe = (taille: number, nom = 'notes.txt', type = 'text/plain'): File =>
    new File([new Uint8Array(taille)], nom, { type })

  it('pile à la limite, il est lu ; un octet de plus, il part comme un simple fichier', () => {
    expect(fileKind(texteDe(MAX_INLINE_TEXT_BYTES))).toBe('text')
    expect(fileKind(texteDe(MAX_INLINE_TEXT_BYTES + 1))).toBe('file')
    expect(fileKind(texteDe(MAX_INLINE_TEXT_BYTES, 'data.json', ''))).toBe('text')
  })

  it('un nom sans extension ne passe pas pour du texte', () => {
    expect(fileKind(texteDe(3, 'binaire', ''))).toBe('file')
  })
})
