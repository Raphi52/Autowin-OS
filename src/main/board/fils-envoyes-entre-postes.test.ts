import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ResultatImportDeFil } from '../../shared/export-de-fil'
import type { PaquetDeFil } from '../conversations/paquet-de-fil'
import {
  DOSSIER_DES_FILS_ENVOYES,
  FICHIER_DES_FILS_RECUS,
  TAILLE_MAX_D_UN_FIL_ENVOYE,
  creerFilsEnvoyesEntrePostes,
  type DependancesDesFilsEnvoyes
} from './fils-envoyes-entre-postes'

const JOUR_MS = 86_400_000
const MAINTENANT = Date.parse('2026-12-10T18:00:00.000Z')

/** Un faux fil exporté : du JSON en clair, que la fausse lecture reconnaît à son `format`. */
const paquet = (titre: string): Buffer =>
  Buffer.from(
    JSON.stringify({
      format: 'faux-paquet',
      poste: 'alice',
      depart: 'conv-1',
      conversations: [
        { id: 'conv-1', title: titre },
        { id: 'conv-2', title: 'Lot 1/1' }
      ],
      plans: []
    })
  )

const lire: DependancesDesFilsEnvoyes['lire'] = async (contenu) => {
  try {
    const o = JSON.parse(contenu.toString('utf8')) as { format?: unknown }
    return o.format === 'faux-paquet'
      ? { ok: true, paquet: o as unknown as PaquetDeFil }
      : { ok: false, erreur: 'ce fichier n’est pas un fil exporté par Autowin.' }
  } catch {
    return { ok: false, erreur: 'ce fichier n’est pas un fil exporté par Autowin.' }
  }
}

let racine: string
let board: string
beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), 'fils-envoyes-'))
  board = join(racine, 'board')
  mkdirSync(join(board, 'alice'), { recursive: true })
  mkdirSync(join(board, 'bruno'), { recursive: true })
})
afterEach(() => rmSync(racine, { recursive: true, force: true }))

/** Le poste `poste`, avec ses propres données locales ; `importer` simule l'import réussi. */
function poste(
  nom: string,
  extra: Partial<DependancesDesFilsEnvoyes> = {}
): {
  fils: ReturnType<typeof creerFilsEnvoyesEntrePostes>
  importer: ReturnType<typeof vi.fn>
  recu: ReturnType<typeof vi.fn>
} {
  const donnees = join(racine, `donnees-${nom}`)
  mkdirSync(donnees, { recursive: true })
  const importer = vi.fn(async (p: PaquetDeFil): Promise<ResultatImportDeFil> => ({
    ok: true,
    depart: `importe-${p.depart}`,
    fils: p.conversations.length,
    poste: p.poste,
    code: 'inconnu'
  }))
  const recu = vi.fn()
  const fils = creerFilsEnvoyesEntrePostes({
    ou: () => ({ dossier: board, poste: nom }),
    donnees,
    lire,
    importer,
    recu,
    maintenant: () => MAINTENANT,
    planifier: () => ({ annuler: () => undefined }),
    idAleatoire: () => `envoi-${Math.random().toString(36).slice(2, 10)}`,
    ...extra
  })
  return { fils, importer, recu }
}

const envoisDe = (de: string, a: string): string[] => {
  const dossier = join(board, de, DOSSIER_DES_FILS_ENVOYES, a)
  return existsSync(dossier) ? readdirSync(dossier) : []
}

describe('envoyer — le fil exporté déposé chez moi, pour le collègue', () => {
  it('écrit le fichier tel quel dans fils-envoyes\\<collègue>\\ et rend le titre du fil de départ', async () => {
    const { fils } = poste('alice')
    const contenu = paquet('Refonte de la facturation')
    const r = await fils.envoyer('bruno', contenu)
    expect(r).toEqual({
      ok: true,
      id: expect.any(String),
      titre: 'Refonte de la facturation',
      fils: 2
    })
    const deposes = envoisDe('alice', 'bruno')
    expect(deposes).toEqual([`${(r as { id: string }).id}.autowin-fil`])
    expect(
      readFileSync(join(board, 'alice', DOSSIER_DES_FILS_ENVOYES, 'bruno', deposes[0])).equals(
        contenu
      )
    ).toBe(true)
  })

  it('refuse sans dossier du Board, vers un compte piégé, vers moi, un fichier illisible ou trop gros', async () => {
    const sansDossier = creerFilsEnvoyesEntrePostes({
      ou: () => null,
      donnees: racine,
      lire,
      importer: async () => ({ ok: false, raison: 'jamais' })
    })
    expect((await sansDossier.envoyer('bruno', paquet('x'))).ok).toBe(false)
    const { fils } = poste('alice')
    expect((await fils.envoyer('..\\bruno', paquet('x'))).ok).toBe(false)
    expect((await fils.envoyer('ALICE', paquet('x'))).ok).toBe(false)
    expect(await fils.envoyer('bruno', Buffer.from('pas un fil'))).toEqual({
      ok: false,
      raison: 'ce fichier n’est pas un fil exporté par Autowin.'
    })
    const gros = Buffer.alloc(TAILLE_MAX_D_UN_FIL_ENVOYE + 1)
    expect((await fils.envoyer('bruno', gros)).ok).toBe(false)
    expect(envoisDe('alice', 'bruno')).toEqual([])
  })
})

describe('relever — chez le destinataire, le fil entre dans sa liste sans rien lui demander', () => {
  it('importe chaque fil reçu, le signale, et ne le réimporte jamais, même après un redémarrage', async () => {
    await poste('alice').fils.envoyer('bruno', paquet('Refonte de la facturation'))
    const bruno = poste('bruno')
    await bruno.fils.relever()
    expect(bruno.importer).toHaveBeenCalledTimes(1)
    expect(bruno.importer.mock.calls[0][0].depart).toBe('conv-1')
    expect(bruno.recu).toHaveBeenCalledWith({
      compte: 'alice',
      id: expect.any(String),
      titre: 'Refonte de la facturation',
      resultat: expect.objectContaining({ ok: true, depart: 'importe-conv-1' })
    })
    await bruno.fils.relever()
    expect(bruno.importer).toHaveBeenCalledTimes(1)
    // Un redémarrage : même dossier de données, nouvelle instance.
    const apres = poste('bruno')
    await apres.fils.relever()
    expect(apres.importer).not.toHaveBeenCalled()
    expect(readFileSync(join(racine, 'donnees-bruno', FICHIER_DES_FILS_RECUS), 'utf8')).toContain(
      '"compte":"alice"'
    )
  })

  it('n’importe ni le fil d’un autre destinataire, ni un fichier illisible, ni un envoi de plus de 7 jours', async () => {
    const alice = poste('alice').fils
    await alice.envoyer('carla', paquet('Pour Carla'))
    const dossier = join(board, 'alice', DOSSIER_DES_FILS_ENVOYES, 'bruno')
    mkdirSync(dossier, { recursive: true })
    writeFileSync(join(dossier, 'casse.autowin-fil'), 'illisible')
    writeFileSync(join(dossier, 'note.txt'), JSON.stringify({ format: 'faux-paquet' }))
    const vieux = join(dossier, 'vieux.autowin-fil')
    writeFileSync(vieux, paquet('Trop vieux'))
    const date = new Date(MAINTENANT - 8 * JOUR_MS)
    utimesSync(vieux, date, date)
    const bruno = poste('bruno')
    await bruno.fils.relever()
    expect(bruno.importer).not.toHaveBeenCalled()
    expect(bruno.recu).not.toHaveBeenCalled()
  })

  it('attend que l’import soit possible (plans de lots démarrés) avant de rien noter', async () => {
    await poste('alice').fils.envoyer('bruno', paquet('Plan à reprendre'))
    let pret = false
    const bruno = poste('bruno', { pret: () => pret })
    await bruno.fils.relever()
    expect(bruno.importer).not.toHaveBeenCalled()
    pret = true
    await bruno.fils.relever()
    expect(bruno.importer).toHaveBeenCalledTimes(1)
  })

  it('un import refusé est signalé avec sa raison, sans être retenté à chaque relève', async () => {
    await poste('alice').fils.envoyer('bruno', paquet('Refusé'))
    const bruno = poste('bruno', {
      importer: vi.fn(async (): Promise<ResultatImportDeFil> => ({
        ok: false,
        raison: 'disque plein'
      }))
    })
    await bruno.fils.relever()
    await bruno.fils.relever()
    expect(bruno.recu).toHaveBeenCalledTimes(1)
    expect(bruno.recu.mock.calls[0][0].resultat).toEqual({ ok: false, raison: 'disque plein' })
  })
})

describe('le ménage de mes envois', () => {
  it('retire de mon sous-dossier les envois de plus de 7 jours, garde les récents', async () => {
    const alice = poste('alice').fils
    await alice.envoyer('bruno', paquet('Récent'))
    const dossier = join(board, 'alice', DOSSIER_DES_FILS_ENVOYES, 'bruno')
    const vieux = join(dossier, 'vieux.autowin-fil')
    writeFileSync(vieux, paquet('Vieux'))
    const date = new Date(MAINTENANT - 8 * JOUR_MS)
    utimesSync(vieux, date, date)
    await alice.relever()
    expect(envoisDe('alice', 'bruno')).toHaveLength(1)
    expect(existsSync(vieux)).toBe(false)
  })
})
