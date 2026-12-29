import { describe, expect, it } from 'vitest'
import { promesseOuverte } from './promesse-ouverte'

describe('promesseOuverte', () => {
  it('reste en attente, puis prend l’issue décidée de l’extérieur : la première seule compte', async () => {
    const { promise, resolve, reject } = promesseOuverte<string>()
    expect(await Promise.race([promise, Promise.resolve('en attente')])).toBe('en attente')
    resolve('réponse')
    reject(new Error('trop tard'))
    await expect(promise).resolves.toBe('réponse')
  })

  it('transmet un refus', async () => {
    const { promise, reject } = promesseOuverte<void>()
    reject(new Error('refusé'))
    await expect(promise).rejects.toThrow('refusé')
  })
})
