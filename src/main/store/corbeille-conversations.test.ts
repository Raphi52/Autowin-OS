/**
 * La corbeille des conversations, sur un vrai disque : supprimer, redémarrer, restaurer rend le même
 * fil, ses messages et ses images. Un « redémarrage » est ici un magasin neuf branché sur les mêmes
 * fichiers.
 */
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { chatArtifactRoot, removeConversationArtifacts } from './chat-artifact-store'
import { ConversationStore } from './conversations'
import {
  attendreEcrituresConversations,
  conversationArchiveDir,
  persistConversations,
  type PersistanceConversations
} from './conversations-disk'
import { CorbeilleDesConversations, dossierDeCorbeille } from './corbeille-conversations'

const JOUR = 24 * 60 * 60 * 1000
const DEPART = Date.parse('2026-12-25T12:00:00Z')
const IMAGE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 255, 1, 2, 3])
const racine = mkdtempSync(join(tmpdir(), 'aos-corbeille-'))
// Une écriture encore en route recréerait un fichier pendant l'effacement du dossier.
afterAll(async () => {
  await attendreEcrituresConversations()
  rmSync(racine, { recursive: true, force: true })
})
let cas = 0

interface Poste {
  path: string
  heure: { maintenant: number }
  store: ConversationStore
  persistance: PersistanceConversations
  corbeille: CorbeilleDesConversations
  effaces: string[]
  redemarrer: () => Promise<Poste>
}

function demarrer(path: string, heure: { maintenant: number }): Poste {
  const store = new ConversationStore(() => heure.maintenant)
  const persistance = persistConversations(store, path)
  const effaces: string[] = []
  const corbeille = new CorbeilleDesConversations({
    store,
    path,
    maintenant: () => heure.maintenant,
    effacerFichiers: (id) => {
      effaces.push(id)
      removeConversationArtifacts(id, dirname(path))
    }
  })
  return {
    path,
    heure,
    store,
    persistance,
    corbeille,
    effaces,
    redemarrer: async () => {
      persistance()
      await attendreEcrituresConversations()
      const suivant = demarrer(path, heure)
      await suivant.persistance.archivesChargees
      return suivant
    }
  }
}

const poste = (): Poste => {
  const dossier = join(racine, `cas-${++cas}`)
  mkdirSync(dossier, { recursive: true })
  return demarrer(join(dossier, 'conversations.json'), { maintenant: DEPART })
}

/** Même nom de dossier que `chat-artifact-store.ts` : l'id, puis son empreinte. */
const cheminImage = (p: Poste, id: string): string => {
  const empreinte = createHash('sha256').update(id).digest('hex').slice(0, 16)
  return join(chatArtifactRoot(dirname(p.path)), `${id}-${empreinte}`, 'tour-1', 'image.png')
}

/** Un fil avec une question, une réponse finie et une image sur le disque. */
function filComplet(p: Poste, titre = 'Kodi'): string {
  const { id } = p.store.create({ title: titre, provider: 'claude' })
  p.store.beginTurn(id, { content: 'Question' }, { turnId: 'tour-1' })
  p.store.applyTurnEvent(id, 'tour-1', { kind: 'delta', streamId: '0:0', text: 'Réponse entière.' })
  p.store.applyTurnEvent(id, 'tour-1', { kind: 'done' })
  mkdirSync(dirname(cheminImage(p, id)), { recursive: true })
  writeFileSync(cheminImage(p, id), IMAGE)
  return id
}

const messages = (p: Poste, id: string): unknown => structuredClone(p.store.get(id)?.messages)
const ids = (p: Poste): string[] => p.store.listResumes().map((c) => c.id)
const copie = (p: Poste, id: string): string => join(dossierDeCorbeille(p.path), `${id}.json`)

/** Réécrit la date (ou autre chose) d'une copie déjà en corbeille. */
function retoucher(p: Poste, id: string, champs: Record<string, unknown>): void {
  const data = JSON.parse(readFileSync(copie(p, id), 'utf8'))
  writeFileSync(copie(p, id), JSON.stringify({ ...data, ...champs }))
}

describe('supprimer, redémarrer, restaurer', () => {
  it.each([
    ['actif', false],
    ['archivé', true]
  ])('rend un fil %s : même id, mêmes messages, même image', async (_nom, archive) => {
    let p = poste()
    const id = filComplet(p)
    if (archive) {
      expect(await p.persistance.archiver(DEPART + 5 * JOUR)).toBe(1)
      p = await p.redemarrer()
    }
    const avant = messages(p, id)

    expect(await p.corbeille.jeter(id)).toBe(true)
    p = await p.redemarrer()
    expect(ids(p)).not.toContain(id)
    expect(p.store.get(id)).toBeUndefined()
    expect(readFileSync(cheminImage(p, id)).equals(IMAGE)).toBe(true)

    expect(await p.corbeille.restaurer(id)).toEqual({ ok: true })
    expect(messages(p, id)).toEqual(avant)
    expect(p.store.get(id)?.title).toBe('Kodi')
    expect(existsSync(copie(p, id))).toBe(false)

    p = await p.redemarrer()
    expect(ids(p)).toEqual([id])
    expect(messages(p, id)).toEqual(avant)
    expect(readFileSync(cheminImage(p, id)).equals(IMAGE)).toBe(true)
    expect(p.effaces).toEqual([])
  })

  it('un fil sans message fait l’aller-retour', async () => {
    const p = poste()
    const { id } = p.store.create({ title: 'Vide', provider: 'claude' })
    await p.corbeille.jeter(id)
    expect(await p.corbeille.restaurer(id)).toEqual({ ok: true })
    expect(p.store.get(id)?.messages).toEqual([])
  })

  it('une réponse coupée par la suppression ne revient pas « en cours »', async () => {
    const p = poste()
    const { id } = p.store.create({ title: 'Coupé', provider: 'claude' })
    p.store.beginTurn(id, { content: 'Question' }, { turnId: 'tour-1' })
    await p.corbeille.jeter(id)
    await p.corbeille.restaurer(id)
    expect(p.store.get(id)?.messages.at(-1)?.status).toBe('interrupted')
  })

  it('une vieille marque « supprimé » n’efface pas le fil restauré puis réarchivé', async () => {
    let p = poste()
    const id = filComplet(p)
    await p.corbeille.jeter(id)
    mkdirSync(conversationArchiveDir(p.path), { recursive: true })
    writeFileSync(join(conversationArchiveDir(p.path), `${id}.supprime`), '')
    await p.corbeille.restaurer(id)
    expect(await p.persistance.archiver(DEPART + 5 * JOUR)).toBe(1)
    p = await p.redemarrer()
    p = await p.redemarrer()
    expect(ids(p)).toEqual([id])
    expect(p.store.get(id)?.messages).toHaveLength(2)
  })
})

describe('jamais nulle part', () => {
  it('une copie impossible laisse le fil en place et le dit', async () => {
    const p = poste()
    const id = filComplet(p)
    writeFileSync(dossierDeCorbeille(p.path), 'un fichier à la place du dossier')
    await expect(p.corbeille.jeter(id)).rejects.toThrow()
    expect(p.store.get(id)?.messages).toHaveLength(2)
  })

  it('un fil dont l’historique ne se relit pas n’est pas supprimé', async () => {
    let p = poste()
    const id = filComplet(p)
    await p.persistance.archiver(DEPART + 5 * JOUR)
    p = await p.redemarrer()
    writeFileSync(join(conversationArchiveDir(p.path), `${id}.json`), '{')
    await expect(p.corbeille.jeter(id)).rejects.toThrow(/illisible/)
    expect(ids(p)).toContain(id)
  })

  it('un message arrivé pendant la copie part avec elle', async () => {
    const p = poste()
    const id = filComplet(p)
    const revision = p.store.revision.bind(p.store)
    vi.spyOn(p.store, 'revision').mockImplementationOnce((fil) => {
      // Joué après la première photo du fil, pendant son écriture : elle ne contient pas ce message.
      queueMicrotask(() => p.store.append(id, { role: 'user', content: 'arrivé en route' }))
      return revision(fil)
    })
    expect(await p.corbeille.jeter(id)).toBe(true)
    await p.corbeille.restaurer(id)
    expect(p.store.get(id)?.messages.at(-1)?.content).toBe('arrivé en route')
  })

  it('tant que le fil restauré n’est pas écrit, sa copie reste', async () => {
    const p = poste()
    const id = filComplet(p)
    await p.corbeille.jeter(id)
    p.store.ecritureEnAttente = () => true
    expect(await p.corbeille.restaurer(id)).toEqual({ ok: true })
    expect(ids(p)).toContain(id)
    expect(existsSync(copie(p, id))).toBe(true)
  })

  it('un arrêt entre la copie et le retrait laisse le fil en double : il gagne, ses images restent', async () => {
    const p = poste()
    const id = filComplet(p)
    await p.corbeille.jeter(id)
    const texte = readFileSync(copie(p, id), 'utf8')
    await p.corbeille.restaurer(id)
    p.store.rename(id, 'Renommé depuis')
    writeFileSync(copie(p, id), texte)

    expect(await p.corbeille.restaurer(id)).toEqual({ ok: false, raison: 'deja-present' })
    expect(p.store.get(id)?.title).toBe('Renommé depuis')
    expect(existsSync(copie(p, id))).toBe(true)

    p.heure.maintenant += 31 * JOUR
    expect(await p.corbeille.purger()).toEqual([id])
    expect(p.effaces).toEqual([])
    expect(existsSync(cheminImage(p, id))).toBe(true)
    expect(ids(p)).toEqual([id])
  })
})

describe('identifiants', () => {
  it.each(['', 'conv-999999', '../conversations', 'a/b', '..\\conversations', 'x'.repeat(121)])(
    '%j : rien n’est touché, rien n’est écrit',
    async (id) => {
      const p = poste()
      const garde = filComplet(p)
      await p.persistance.archiver(DEPART)
      p.persistance()
      expect(await p.corbeille.jeter(id)).toBe(false)
      expect(await p.corbeille.restaurer(id)).toEqual({ ok: false, raison: 'absent' })
      expect(await p.corbeille.effacer(id)).toBe(false)
      expect(ids(p)).toEqual([garde])
      expect(existsSync(p.path)).toBe(true)
      expect(existsSync(dossierDeCorbeille(p.path))).toBe(false)
      expect(p.effaces).toEqual([])
    }
  )

  it('un double clic ne fait rien de plus et ne repousse pas la date', async () => {
    const p = poste()
    const id = filComplet(p)
    expect(await Promise.all([p.corbeille.jeter(id), p.corbeille.jeter(id)])).toEqual([true, false])
    p.heure.maintenant += 10 * JOUR
    expect(await p.corbeille.jeter(id)).toBe(false)
    expect((await p.corbeille.lister()).fils[0]).toMatchObject({
      supprimeLe: DEPART,
      joursRestants: 20
    })
    expect(await Promise.all([p.corbeille.restaurer(id), p.corbeille.restaurer(id)])).toEqual([
      { ok: true },
      { ok: false, raison: 'absent' }
    ])
    expect(ids(p)).toEqual([id])
  })
})

describe('lots', () => {
  it('vide, répété, inconnu', async () => {
    const p = poste()
    const id = filComplet(p)
    expect(await p.corbeille.jeterLot([])).toEqual({ removed: [], echecs: [] })
    expect(await p.corbeille.jeterLot([id, id, 'conv-inconnu'])).toEqual({
      removed: [id],
      echecs: []
    })
  })

  it('201 est refusé en entier, 200 passe', async () => {
    const p = poste()
    const id = filComplet(p)
    const inconnus = Array.from({ length: 200 }, (_, i) => `absente-${i}`)
    await expect(p.corbeille.jeterLot([id, ...inconnus])).rejects.toThrow(/trop grand/)
    expect(ids(p)).toEqual([id])
    expect((await p.corbeille.jeterLot([id, ...inconnus.slice(1)])).removed).toEqual([id])
  })

  it('un fil qui ne se copie pas reste, les autres partent', async () => {
    const p = poste()
    const [a, b, c] = ['A', 'B', 'C'].map((titre) => filComplet(p, titre))
    // Un dossier à la place du fichier : la copie de B ne peut pas prendre sa place.
    mkdirSync(join(copie(p, b), 'occupe'), { recursive: true })
    const issue = await p.corbeille.jeterLot([a, b, c])
    expect(issue.removed).toEqual([a, c])
    expect(issue.echecs).toEqual([{ id: b, raison: expect.any(String) }])
    expect(ids(p)).toEqual([b])
  })
})

describe('30 jours', () => {
  it('à 30 jours pile le fil reste ; 1 ms après, il part avec ses fichiers', async () => {
    const p = poste()
    const id = filComplet(p)
    await p.corbeille.jeter(id)
    for (const age of [29 * JOUR, 30 * JOUR]) {
      p.heure.maintenant = DEPART + age
      expect(await p.corbeille.purger()).toEqual([])
    }
    expect(existsSync(cheminImage(p, id))).toBe(true)
    p.heure.maintenant = DEPART + 30 * JOUR + 1
    expect(await p.corbeille.purger()).toEqual([id])
    expect(p.effaces).toEqual([id])
    expect(existsSync(cheminImage(p, id))).toBe(false)
    expect(existsSync(copie(p, id))).toBe(false)
  })

  it.each([
    ['manquante', undefined],
    ['en texte', '2020-01-01'],
    ['nulle', null],
    ['zéro', 0],
    ['négative', -1]
  ])('date %s : jamais effacé tout seul, restaurable', async (_nom, supprimeLe) => {
    const p = poste()
    const id = filComplet(p)
    await p.corbeille.jeter(id)
    retoucher(p, id, { supprimeLe })
    p.heure.maintenant += 400 * JOUR
    expect(await p.corbeille.purger()).toEqual([])
    const [fil] = (await p.corbeille.lister()).fils
    expect(fil).toEqual({ id, titre: 'Kodi', messages: 2 })
    expect(await p.corbeille.restaurer(id)).toEqual({ ok: true })
  })

  it('date future : pas de purge, au plus 30 jours affichés', async () => {
    const p = poste()
    const id = filComplet(p)
    await p.corbeille.jeter(id)
    retoucher(p, id, { supprimeLe: DEPART + 5 * JOUR })
    expect(await p.corbeille.purger()).toEqual([])
    expect((await p.corbeille.lister()).fils[0].joursRestants).toBe(30)
  })

  it('un effacement qui échoue garde la copie, et la purge suivante réessaie', async () => {
    const p = poste()
    const id = filComplet(p)
    await p.corbeille.jeter(id)
    let refus = true
    const corbeille = new CorbeilleDesConversations({
      store: p.store,
      path: p.path,
      maintenant: () => DEPART + 31 * JOUR,
      effacerFichiers: () => {
        if (refus) throw new Error('fichier tenu')
      }
    })
    const avertir = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    expect(await corbeille.purger()).toEqual([])
    avertir.mockRestore()
    expect(existsSync(copie(p, id))).toBe(true)
    refus = false
    expect(await corbeille.purger()).toEqual([id])
  })
})

describe('lister et effacer', () => {
  it('sans dossier, la corbeille est vide', async () => {
    expect(await poste().corbeille.lister()).toEqual({ fils: [], illisibles: [] })
  })

  it('un fichier abîmé est gardé et nommé, les autres restent visibles', async () => {
    const p = poste()
    const bon = filComplet(p, 'Bon')
    const deplace = filComplet(p, 'Déplacé')
    await p.corbeille.jeterLot([bon, deplace])
    writeFileSync(copie(p, 'conv-77'), '{"schema":')
    writeFileSync(copie(p, 'conv-78'), readFileSync(copie(p, deplace)))
    p.heure.maintenant += 31 * JOUR
    const { fils, illisibles } = await p.corbeille.lister()
    expect(fils.map((f) => f.id).sort()).toEqual([bon, deplace].sort())
    expect(illisibles.sort()).toEqual(['conv-77.json', 'conv-78.json'])
    expect(await p.corbeille.restaurer('conv-77')).toEqual({ ok: false, raison: 'illisible' })
    await p.corbeille.purger()
    expect(readdirSync(dossierDeCorbeille(p.path)).sort()).toEqual(['conv-77.json', 'conv-78.json'])
  })

  it('« Supprimer définitivement » efface tout de suite, une seule fois', async () => {
    const p = poste()
    const id = filComplet(p)
    await p.corbeille.jeter(id)
    expect(await p.corbeille.effacer(id)).toBe(true)
    expect(p.effaces).toEqual([id])
    expect(existsSync(cheminImage(p, id))).toBe(false)
    expect(await p.corbeille.effacer(id)).toBe(false)
  })
})
