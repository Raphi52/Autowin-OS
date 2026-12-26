import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { amorcer, bilan, clore, noter } from './rendement-leviers.mjs'

const T0 = Date.parse('2026-12-26T12:00:00Z')
let donnees
beforeEach(() => {
  donnees = mkdtempSync(join(tmpdir(), 'leviers-'))
  mkdirSync(join(donnees, 'activity'))
  writeFileSync(
    join(donnees, 'conversations.json'),
    JSON.stringify([
      {
        id: 'conv-1',
        messages: [
          { role: 'user', content: '/kaizen encore raté' },
          { role: 'assistant', content: 'non', turnId: 'a', status: 'failed' }
        ]
      }
    ])
  )
  writeFileSync(
    join(donnees, 'activity', 'conv-1.jsonl'),
    `${JSON.stringify({ ts: new Date(T0).toISOString(), kind: 'chat-usage', turnId: 'a', costUsd: 4, model: 'opus' })}\n`
  )
})
afterEach(() => rmSync(donnees, { recursive: true, force: true }))

it('relit les journaux passés une seule fois, avec les corrections et les échecs', async () => {
  expect(await amorcer(donnees)).toBe(1)
  expect(await amorcer(donnees)).toBe(0)
  const texte = await bilan(donnees, T0 + 1000)
  expect(texte).toContain('1 tours en 7 jours, 4.00 $')
  expect(texte).toContain('repris-par-kaizen : 1 tours, 4.00 $ (100 %)')
  expect(texte).toContain('tour-echoue : 1 tours')
})

it('un levier se note avec son retour arrière, ou pas du tout', async () => {
  const bon = { cause: 'tour-echoue', geste: 'coupe', membre: 'étape X', annuler: 'la remettre' }
  await expect(noter(donnees, { ...bon, annuler: '' })).rejects.toThrow('--annuler')
  await expect(noter(donnees, { ...bon, cause: 'toString' })).rejects.toThrow('--cause')
  expect(await noter(donnees, bon, T0)).toBe('L1')
  expect(await bilan(donnees, T0)).toContain('L1 · coupe « étape X » (tour-echoue) : a-l-essai')
  await clore(donnees, 'L1', 'retiré : aucun effet')
  expect(await bilan(donnees, T0)).toContain('retiré : aucun effet')
  await expect(clore(donnees, 'L9', 'x')).rejects.toThrow('inconnu')
})
