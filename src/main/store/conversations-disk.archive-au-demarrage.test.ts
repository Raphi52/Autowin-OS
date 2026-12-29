import '../fichiers/disque-en-memoire.test-helpers'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { ConversationStore } from './conversations'
import {
  attendreEcrituresConversations,
  conversationArchiveDir,
  persistConversations
} from './conversations-disk'

const racine = mkdtempSync(join(tmpdir(), 'aos-archive-demarrage-'))
afterAll(() => rmSync(racine, { recursive: true, force: true }))
let compteur = 0
const nouveauChemin = (): string => join(racine, `cas-${++compteur}`, 'conversations.json')

const JOUR = 24 * 60 * 60 * 1000
const MAINTENANT = Date.parse('2026-10-14T12:00:00.000Z')

/** Un fil muet depuis un mois et un fil d'hier, écrits sur le disque. */
function monterCorpus(p: string): { vieux: string; recent: string } {
  let horloge = MAINTENANT - 30 * JOUR
  const store = new ConversationStore(() => horloge)
  persistConversations(store, p)
  const vieux = store.create({ title: 'Vieux fil', provider: 'claude' }).id
  store.append(vieux, { role: 'user', content: 'Question ancienne' })
  horloge = MAINTENANT - JOUR
  const recent = store.create({ title: 'Fil récent', provider: 'claude' }).id
  store.append(recent, { role: 'user', content: 'Question récente' })
  return { vieux, recent }
}

const idsDuSnapshot = (p: string): string[] =>
  (JSON.parse(readFileSync(p, 'utf8')) as Array<{ id: string }>).map((c) => c.id)

/** Redémarrage : un store neuf branché sur le même disque. */
function redemarrer(p: string): {
  store: ConversationStore
  persistance: ReturnType<typeof persistConversations>
} {
  const store = new ConversationStore(() => MAINTENANT)
  return { store, persistance: persistConversations(store, p) }
}

describe('archives au démarrage', () => {
  it('un fil ancien relu au démarrage et jamais retouché s’archive aussi', async () => {
    const p = nouveauChemin()
    const { vieux, recent } = monterCorpus(p)
    await attendreEcrituresConversations()

    const apres = redemarrer(p)
    expect(await apres.persistance.archiver(MAINTENANT)).toBe(1)
    await attendreEcrituresConversations()
    expect(idsDuSnapshot(p)).toEqual([recent])
    expect(existsSync(join(conversationArchiveDir(p), vieux + '.json'))).toBe(true)
  })

  it('un dossier d’archives illisible n’empêche pas d’ouvrir les conversations actives', async () => {
    const p = nouveauChemin()
    const { vieux, recent } = monterCorpus(p)
    await attendreEcrituresConversations()
    // Un fichier là où un dossier est attendu : il existe, et se lister échoue.
    writeFileSync(conversationArchiveDir(p), '')

    const apres = redemarrer(p)
    expect(await apres.persistance.archivesChargees).toBe(0)
    expect(
      apres.store
        .list()
        .map((c) => c.id)
        .sort()
    ).toEqual([vieux, recent].sort())
    await attendreEcrituresConversations()
  })
})
