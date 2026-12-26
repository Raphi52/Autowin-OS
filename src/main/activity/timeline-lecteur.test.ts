import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LecteurDeTraces } from './timeline-lecteur'
import { guardDemandeDeTimeline } from '../ipc/garde-timeline'
import type { ActionDeTimeline, VersionDeFil } from '../../shared/timeline-multi-fils'

let dossier = ''
beforeEach(() => (dossier = mkdtempSync(join(tmpdir(), 'timeline-'))))
afterEach(() => rmSync(dossier, { recursive: true, force: true }))

const ligne = (id: string, s: number, type = 'retry'): string =>
  JSON.stringify({
    id,
    turnId: 't1',
    type,
    status: 'completed',
    timestamp: new Date(Date.UTC(2026, 11, 26, 10, 0, s)).toISOString(),
    payloads: [{ kind: 'error', content: `é ${id}` }]
  }) + '\n'
const fichier = (id: string): string => join(dossier, `${id}.jsonl`)

/** Joue l'écran : redemande tant qu'il reste, garde ses versions, fusionne les actions. */
function ecran(lecteur: LecteurDeTraces) {
  const connus: Record<string, VersionDeFil> = {}
  const fils = new Map<string, Map<string, ActionDeTimeline>>()
  return {
    fils,
    lire() {
      let reste: string[] | undefined
      const erreurs: string[] = []
      let pages = 0
      do {
        const page = lecteur.page({ debut: -Infinity, fin: Infinity, connus, reste })
        pages += 1
        if (page.presents)
          for (const id of fils.keys()) if (!page.presents.includes(id)) fils.delete(id)
        for (const f of page.fils) {
          connus[f.id] = f.version
          if (f.complet || !fils.has(f.id)) fils.set(f.id, new Map())
          for (const a of f.actions) fils.get(f.id)?.set(a.cle, a)
        }
        erreurs.push(...page.erreurs.map((e) => e.id))
        reste = page.reste
      } while (reste.length)
      return { pages, erreurs }
    }
  }
}

describe('lecteur des traces de tous les fils', () => {
  it('lit trois fils, puis seulement les octets ajoutés', () => {
    for (const id of ['conv-1', 'conv-2', 'conv-3'])
      writeFileSync(fichier(id), ligne('a', 1) + ligne('b', 2))
    const lecteur = new LecteurDeTraces(dossier)
    const vue = ecran(lecteur)
    vue.lire()
    expect([...vue.fils.values()].map((f) => f.size)).toEqual([2, 2, 2])
    const avant = lecteur.octetsLus
    const ajout = ligne('c', 3)
    appendFileSync(fichier('conv-2'), ajout)
    vue.lire()
    expect(lecteur.octetsLus - avant).toBe(Buffer.byteLength(ajout))
    expect(vue.fils.get('conv-2')?.size).toBe(3)
  })

  it('attend la fin d’une ligne en cours d’écriture', () => {
    const entiere = ligne('b', 2)
    writeFileSync(fichier('conv-1'), ligne('a', 1) + entiere.slice(0, 40))
    const vue = ecran(new LecteurDeTraces(dossier))
    vue.lire()
    expect(vue.fils.get('conv-1')?.size).toBe(1)
    appendFileSync(fichier('conv-1'), entiere.slice(40))
    vue.lire()
    expect(vue.fils.get('conv-1')?.size).toBe(2)
  })

  it('rend tout même avec un budget nul, un petit morceau et des pages de deux actions', () => {
    writeFileSync(
      fichier('conv-1'),
      Array.from({ length: 25 }, (_, i) => ligne(`a${i}`, i)).join('')
    )
    writeFileSync(fichier('conv-2'), ligne('a', 1))
    const vue = ecran(new LecteurDeTraces(dossier, { budgetMs: 0, actionsParPage: 2, morceau: 64 }))
    expect(vue.lire().pages).toBeGreaterThan(5)
    expect(vue.fils.get('conv-1')?.size).toBe(25)
    expect(vue.fils.get('conv-2')?.size).toBe(1)
  })

  it('oublie un fil supprimé et relit un fichier remplacé', () => {
    writeFileSync(fichier('conv-1'), ligne('a', 1) + ligne('b', 2))
    writeFileSync(fichier('conv-2'), ligne('a', 1))
    const vue = ecran(new LecteurDeTraces(dossier))
    vue.lire()
    rmSync(fichier('conv-2'))
    writeFileSync(fichier('conv-1'), ligne('z', 1))
    vue.lire()
    expect([...vue.fils.keys()]).toEqual(['conv-1'])
    expect([...(vue.fils.get('conv-1')?.keys() ?? [])]).toEqual(['z'])
  })

  it('nomme le fil illisible et garde les autres', () => {
    writeFileSync(fichier('conv-1'), ligne('a', 1))
    mkdirSync(fichier('conv-2'))
    const vue = ecran(new LecteurDeTraces(dossier))
    expect(vue.lire().erreurs).toEqual(['conv-2'])
    expect(vue.fils.get('conv-1')?.size).toBe(1)
  })

  it('un dossier absent n’a aucun fil', () => {
    const lecteur = new LecteurDeTraces(join(dossier, 'absent'))
    expect(lecteur.page({ debut: 0, fin: 1, connus: {} })).toMatchObject({ fils: [], presents: [] })
  })
})

describe('garde de la demande', () => {
  it('refuse un identifiant qui sortirait du dossier', () => {
    const base = { debut: 0, fin: Infinity, connus: {} }
    expect(guardDemandeDeTimeline(base)).toEqual(base)
    expect(() => guardDemandeDeTimeline({ ...base, reste: ['../secret'] })).toThrow(/identifiant/)
    expect(() => guardDemandeDeTimeline({ ...base, connus: { '..': {} } })).toThrow(/version/)
    expect(() => guardDemandeDeTimeline(null)).toThrow(/période/)
  })
})
