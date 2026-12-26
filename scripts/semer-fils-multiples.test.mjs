import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LecteurDeTraces } from '../src/main/activity/timeline-lecteur.ts'
import { recoverableChatProviderCallForTurn } from '../src/main/runs/chat-provider-recovery.ts'
import { defautsDeConversation } from './semer-conversation.mjs'
import {
  FIL_EN_COURS,
  FIL_EN_ECHEC,
  FIL_REFUSE,
  retirerFilsMultiples,
  semerFilsMultiples
} from './semer-fils-multiples.mjs'
import { doitSemerDesFils } from './ui-capture.mjs'

let dossier
afterEach(() => rmSync(dossier, { recursive: true, force: true }))
const poser = () => {
  dossier = mkdtempSync(join(tmpdir(), 'semer-fils-'))
  return semerFilsMultiples(dossier)
}

describe('les fils d’essai de la capture', () => {
  it('sont relus par le vrai lecteur : quatorze fils, un ouvert, un en échec, un refusé', () => {
    expect(poser()).toMatchObject({ ok: true, fils: 14 })
    const lecteur = new LecteurDeTraces(join(dossier, 'causal-trace'))
    const page = lecteur.page({ debut: 0, fin: Infinity, connus: {} })
    expect(page.erreurs).toEqual([])
    expect(page.fils).toHaveLength(14)
    const actions = (id) => page.fils.find((f) => f.id === id).actions
    expect(actions(FIL_EN_COURS).filter((a) => a.ouverte)).toHaveLength(1)
    expect(actions(FIL_EN_ECHEC).filter((a) => a.etat === 'echec')).toHaveLength(3)
    expect(actions(FIL_REFUSE).filter((a) => a.etat === 'refus')).toHaveLength(1)
    expect(page.fils.reduce((n, f) => n + f.illisibles, 0)).toBe(0)
  })

  it('sont acceptés par l’app, et le fil en cours y est reconnu comme encore vivant', () => {
    poser()
    const fils = JSON.parse(readFileSync(join(dossier, 'conversations.json'), 'utf8'))
    expect(fils.flatMap(defautsDeConversation)).toEqual([])
    const racine = join(dossier, 'turn-journals')
    const vivants = fils.filter(({ id }) =>
      recoverableChatProviderCallForTurn(racine, id, `${id}-tour-1`)
    )
    expect(vivants.map(({ id }) => id)).toEqual([FIL_EN_COURS])
  })

  it('n’écrasent jamais une instance peuplée, et se retirent entièrement', () => {
    const rapport = poser()
    expect(semerFilsMultiples(dossier)).toMatchObject({ ok: false })
    retirerFilsMultiples(dossier, rapport)
    expect(existsSync(join(dossier, 'conversations.json'))).toBe(false)
    expect(readdirSync(join(dossier, 'causal-trace'))).toEqual([])
  })

  it('ne se posent que dans l’instance cachée', () => {
    expect(doitSemerDesFils(['--fils-multiples'])).toBe(true)
    expect(doitSemerDesFils(['--fils-multiples', '--fenetre-reelle'])).toBe(false)
    expect(doitSemerDesFils([])).toBe(false)
  })
})
