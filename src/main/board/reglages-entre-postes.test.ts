import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  FORMAT_DES_REGLAGES,
  reglageLisible,
  type ModeleDuFilPartage
} from '../../shared/fils-partages'
import {
  FICHIER_DES_REGLAGES_RECUS,
  changementLisible,
  creerReglagesEntrePostes,
  type DependancesDesReglages
} from './reglages-entre-postes'

const temporaires: string[] = []
afterEach(() => {
  for (const d of temporaires.splice(0)) rmSync(d, { recursive: true, force: true })
})
const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'reglages-'))
  temporaires.push(d)
  return d
}

const MAINTENANT = Date.parse('2026-12-11T10:00:00.000Z')
const iso = (ms: number): string => new Date(ms).toISOString()
const OPUS: ModeleDuFilPartage = { provider: 'claude', model: 'claude-opus-5-5' }

/** Un poste `compte` sur le partage `board`, avec ses fils partagés et ce qu'il a appliqué. */
function poste(
  board: string,
  compte: string,
  options: Partial<DependancesDesReglages> & { partages?: Set<string> } = {}
): {
  reglages: ReturnType<typeof creerReglagesEntrePostes>
  appliques: unknown[]
  partages: Set<string>
  donnees: string
} {
  const appliques: unknown[] = []
  const partages = options.partages ?? new Set(['conv-1'])
  const donnees = options.donnees ?? temp()
  const reglages = creerReglagesEntrePostes({
    ou: () => ({ dossier: board, poste: compte }),
    nom: () => compte.toUpperCase(),
    donnees,
    filPartage: (id) => partages.has(id),
    appliquerModele: async (id, modele) => {
      appliques.push(['modele', id, modele])
    },
    appliquerCompte: (id, c) => {
      appliques.push(['compte', id, c])
    },
    maintenant: () => MAINTENANT,
    planifier: () => ({ annuler: () => undefined }),
    ...options
  })
  return { reglages, appliques, partages, donnees }
}

function partage(): string {
  const board = temp()
  mkdirSync(join(board, 'alice'))
  mkdirSync(join(board, 'bob'))
  return board
}

/** Le fichier qu'Alice (`de`) dépose pour un fil de Bob, écrit à la main. */
function deposer(board: string, contenu: Record<string, unknown>, de = 'alice'): void {
  const dossier = join(board, de, 'reglages', 'bob')
  mkdirSync(dossier, { recursive: true })
  writeFileSync(
    join(dossier, `${String(contenu.conversationId)}.json`),
    JSON.stringify({
      format: FORMAT_DES_REGLAGES,
      de: { compte: de, nom: de },
      a: 'bob',
      ...contenu
    })
  )
}

describe('changementLisible — ce que la vue demande', () => {
  it('un seul champ : un modèle, un compte, ou leur retour au défaut', () => {
    expect(changementLisible({ modele: OPUS })).toEqual({ modele: OPUS })
    expect(changementLisible({ modele: null })).toEqual({ modele: null })
    expect(changementLisible({ compte: 'compte-2' })).toEqual({ compte: 'compte-2' })
    expect(changementLisible({ compte: null })).toEqual({ compte: null })
  })

  it('refuse deux champs, un champ inconnu, un modèle ou un compte piégés', () => {
    expect(changementLisible({ modele: OPUS, compte: 'compte-2' })).toBeNull()
    expect(changementLisible({ projet: 'x' })).toBeNull()
    expect(changementLisible({ modele: { provider: '../claude' } })).toBeNull()
    expect(changementLisible({ compte: 'a\\b' })).toBeNull()
    expect(changementLisible('modele')).toBeNull()
  })
})

describe('envoyer — mon choix pour le fil d’un collègue', () => {
  it('écrit dans MON sous-dossier ; un second choix garde le premier champ', async () => {
    const board = partage()
    const { reglages } = poste(board, 'alice')
    expect(await reglages.envoyer('bob', 'conv-1', { modele: OPUS })).toEqual({ ok: true })
    expect(await reglages.envoyer('bob', 'conv-1', { compte: 'compte-2' })).toEqual({ ok: true })
    const fichier = join(board, 'alice', 'reglages', 'bob', 'conv-1.json')
    expect(reglageLisible(readFileSync(fichier, 'utf8'))).toEqual({
      format: FORMAT_DES_REGLAGES,
      de: { compte: 'alice', nom: 'ALICE' },
      a: 'bob',
      conversationId: 'conv-1',
      modele: { valeur: OPUS, a: iso(MAINTENANT) },
      compte: { valeur: 'compte-2', a: iso(MAINTENANT) }
    })
    expect(existsSync(join(board, 'bob', 'reglages'))).toBe(false)
  })

  it('refuse un collègue ou un fil piégés, moi-même, un changement illisible', async () => {
    const board = partage()
    const { reglages } = poste(board, 'alice')
    for (const [compte, id, changement] of [
      ['..\\bob', 'conv-1', { modele: OPUS }],
      ['bob', '../conv-1', { modele: OPUS }],
      ['ALICE', 'conv-1', { modele: OPUS }],
      ['bob', 'conv-1', { modele: OPUS, compte: 'x' }]
    ])
      expect((await reglages.envoyer(compte, id, changement)).ok).toBe(false)
    expect(existsSync(join(board, 'alice', 'reglages'))).toBe(false)
  })
})

describe('la relève — les choix d’un collègue appliqués à MES fils, sans demander', () => {
  it('applique une fois chaque choix, puis un choix plus récent du même champ', async () => {
    const board = partage()
    const { reglages: chezAlice } = poste(board, 'alice')
    await chezAlice.envoyer('bob', 'conv-1', { modele: OPUS })
    await chezAlice.envoyer('bob', 'conv-1', { compte: 'compte-2' })
    const bob = poste(board, 'bob')
    await bob.reglages.relever()
    expect(bob.appliques).toEqual([
      ['modele', 'conv-1', OPUS],
      ['compte', 'conv-1', 'compte-2']
    ])
    await bob.reglages.relever()
    expect(bob.appliques).toHaveLength(2)

    deposer(board, {
      conversationId: 'conv-1',
      modele: { valeur: OPUS, a: iso(MAINTENANT - 60_000) },
      compte: { valeur: null, a: iso(MAINTENANT + 60_000) }
    })
    await bob.reglages.relever()
    expect(bob.appliques.slice(2)).toEqual([['compte', 'conv-1', null]])
  })

  it('après un redémarrage, le journal empêche de rejouer un choix déjà appliqué', async () => {
    const board = partage()
    deposer(board, { conversationId: 'conv-1', modele: { valeur: OPUS, a: iso(MAINTENANT) } })
    const avant = poste(board, 'bob')
    await avant.reglages.relever()
    expect(avant.appliques).toHaveLength(1)
    expect(existsSync(join(avant.donnees, FICHIER_DES_REGLAGES_RECUS))).toBe(true)
    const apres = poste(board, 'bob', { donnees: avant.donnees })
    await apres.reglages.relever()
    expect(apres.appliques).toEqual([])
  })

  it('un fil que je ne partage pas n’est pas réglé, et l’est dès qu’il est partagé', async () => {
    const board = partage()
    deposer(board, { conversationId: 'conv-7', modele: { valeur: OPUS, a: iso(MAINTENANT) } })
    const bob = poste(board, 'bob')
    await bob.reglages.relever()
    expect(bob.appliques).toEqual([])
    bob.partages.add('conv-7')
    await bob.reglages.relever()
    expect(bob.appliques).toEqual([['modele', 'conv-7', OPUS]])
  })

  it('un choix refusé ici (modèle inconnu) est noté et ne repasse pas à chaque relève', async () => {
    const board = partage()
    deposer(board, { conversationId: 'conv-1', modele: { valeur: OPUS, a: iso(MAINTENANT) } })
    let essais = 0
    const bob = poste(board, 'bob', {
      appliquerModele: async () => {
        essais += 1
        throw new Error('modèle inconnu')
      }
    })
    await bob.reglages.relever()
    await bob.reglages.relever()
    expect(essais).toBe(1)
  })

  it('ignore un fichier qui ment sur son auteur, son destinataire ou son fil, et un choix périmé', async () => {
    const board = partage()
    const modele = { valeur: OPUS, a: iso(MAINTENANT) }
    deposer(board, { conversationId: 'conv-1', de: { compte: 'carol', nom: 'Carol' }, modele })
    const bob = poste(board, 'bob', { partages: new Set(['conv-1', 'conv-2', 'conv-3']) })
    await bob.reglages.relever()
    // Écrit chez Alice pour Bob, mais adressé à Carol.
    deposer(board, { conversationId: 'conv-2', a: 'carol', modele })
    // Le fichier `conv-3.json` qui dit régler `conv-1`.
    const dossier = join(board, 'alice', 'reglages', 'bob')
    writeFileSync(
      join(dossier, 'conv-3.json'),
      JSON.stringify({
        format: FORMAT_DES_REGLAGES,
        de: { compte: 'alice', nom: 'Alice' },
        a: 'bob',
        conversationId: 'conv-1',
        modele
      })
    )
    await bob.reglages.relever()
    // Choisi il y a 8 jours : son auteur l'a oublié.
    deposer(board, {
      conversationId: 'conv-1',
      modele: { valeur: OPUS, a: iso(MAINTENANT - 8 * 86_400_000) }
    })
    await bob.reglages.relever()
    expect(bob.appliques).toEqual([])
  })

  it('sans dossier du Board, ni envoi ni relève', async () => {
    const appliques: unknown[] = []
    const reglages = creerReglagesEntrePostes({
      ou: () => null,
      nom: () => 'Bob',
      donnees: temp(),
      filPartage: () => true,
      appliquerModele: async () => {
        appliques.push('modele')
      },
      appliquerCompte: () => {
        appliques.push('compte')
      }
    })
    await reglages.relever()
    expect(appliques).toEqual([])
    expect((await reglages.envoyer('alice', 'conv-1', { modele: OPUS })).ok).toBe(false)
  })
})
