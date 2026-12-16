import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AppCommandBus } from '../commands/commands'
import { sourceProcessPrincipal } from '../app/source-process-principal.test-helpers'
import { imagesJointesParChemin } from './images-jointes-par-chemin'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
)

let dossier: string
let capture: string
beforeEach(() => {
  dossier = mkdtempSync(join(tmpdir(), 'images-jointes-'))
  capture = join(dossier, 'capture.png')
  writeFileSync(capture, PNG)
})
afterEach(() => rmSync(dossier, { recursive: true, force: true }))

/** Un bus dont le lanceur note ce qu'il reçoit. */
function bus(): { b: AppCommandBus; lances: unknown[][] } {
  const lances: unknown[][] = []
  const os = {
    executionWorkspace: process.cwd(),
    conversations: { get: () => undefined, list: () => [] },
    registry: { ids: () => ['claude'] },
    roles: { all: () => ({}), getBinding: () => ({ provider: 'claude' }) },
    runsWithGate: () => [],
    budget: () => ({ spent: 0 })
  }
  const b = new AppCommandBus(os as never, () => undefined)
  b.conversationExiste = () => true
  b.lancerDansConversation = async (...args) => {
    lances.push(args)
    return { ok: true, turnId: 't' }
  }
  return { b, lances }
}

describe('imagesJointesParChemin', () => {
  it('rend la pièce telle que le champ de saisie la donne', () => {
    expect(imagesJointesParChemin(`${capture}\n`)).toEqual([
      {
        name: 'capture.png',
        mimeType: 'image/png',
        size: PNG.length,
        kind: 'image',
        content: PNG.toString('base64')
      }
    ])
  })

  it('absente ou vide : aucune image', () => {
    expect([undefined, null, '', ' \n '].map(imagesJointesParChemin)).toEqual([[], [], [], []])
  })

  it('refuse un chemin relatif, un autre fichier, une fausse image et un fichier absent', () => {
    const fausse = join(dossier, 'fausse.png')
    writeFileSync(fausse, 'du texte, pas une image')
    expect(() => imagesJointesParChemin('capture.png')).toThrow(/absolu/)
    expect(() => imagesJointesParChemin(join(dossier, 'notes.txt'))).toThrow(/png, jpg ou webp/)
    expect(() => imagesJointesParChemin(fausse)).toThrow(/pas celui d’une image/)
    expect(() => imagesJointesParChemin(join(dossier, 'absente.png'))).toThrow(/introuvable/)
  })
})

describe('chat_send avec images', () => {
  it('joint l’image au tour lancé et dit combien sont parties', async () => {
    const { b, lances } = bus()
    const r = await b.exec('chat_send', {
      message: 'regarde',
      conversationId: 'conv-1',
      images: capture
    })
    expect(r).toMatchObject({ ok: true, data: { envoye: true, imagesJointes: 1 } })
    expect(lances).toHaveLength(1)
    expect(lances[0][3]).toMatchObject([{ name: 'capture.png', kind: 'image' }])
  })

  it('image refusée, ou aucun fil visé : rien ne part', async () => {
    const { b, lances } = bus()
    const absente = await b.exec('chat_send', {
      message: 'x',
      conversationId: 'conv-1',
      images: join(dossier, 'absente.png')
    })
    const sansFil = await b.exec('chat_send', { message: 'x', images: capture })
    expect([absente.ok, sansFil.ok]).toEqual([false, false])
    expect(String(sansFil.error)).toContain('conversationId')
    expect(lances).toEqual([])
  })

  it('câblage : l’image va du lanceur jusqu’au message du tour', () => {
    const source = sourceProcessPrincipal()
    expect(source).toMatch(
      /bus\.lancerDansConversation = \(conversationId, prompt, binding, images\)/
    )
    expect(source).toMatch(
      /runPrompt\(\s*conversationId,\s*prompt,\s*binding,\s*undefined,\s*undefined,\s*images\s*\)/
    )
    expect(source).toMatch(/images\?\.length \? \{ attachments: \[\.\.\.images\] \} : \{\}/)
  })
})
