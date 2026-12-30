import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import * as fs from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import {
  NOM_DEMANDE_DE_COPIE,
  NOM_REPONSE_DE_COPIE,
  VARIABLE_COPIE_A_LA_DEMANDE
} from '../../shared/copie-a-la-demande'
import {
  armerCopieALaDemande,
  armerCopieALaDemandeDuCli,
  inscrireCopieALaDemande
} from './copie-a-la-demande-app'

/**
 * LE GUET DE LA COPIE NE TIENT PAS LA FENÊTRE. Il regarde le disque toutes les 150 ms, par agent en
 * cours, tant que l'agent n'a rien écrit. En `existsSync`, chaque regard attendait le disque avec la
 * fenêtre : 162 appels, 77 s figées en deux jours (`gels.jsonl`, 2026-12-22).
 */
vi.mock('node:fs', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs')>()
  return { ...original, existsSync: vi.fn(original.existsSync) }
})

const nettoyer: Array<() => void | Promise<void>> = []
afterEach(async () => {
  for (const f of nettoyer.splice(0).reverse()) await f()
})

function banc(conversationId: string): {
  depot: string
  dossier: string
  ouvertures: () => number
} {
  const racine = mkdtempSync(join(tmpdir(), 'copie-sans-gel-'))
  nettoyer.push(() => supprimerArbre(racine))
  const depot = join(racine, 'depot')
  const dossier = join(racine, 'reglages')
  mkdirSync(depot)
  mkdirSync(dossier)
  let ouvertures = 0
  nettoyer.push(
    inscrireCopieALaDemande(conversationId, {
      depot,
      ouvrir: async () => {
        ouvertures++
        return { ok: true, chemin: join(racine, 'copie') }
      }
    })
  )
  return { depot, dossier, ouvertures: () => ouvertures }
}

const regards = (dossier: string): string[] =>
  vi
    .mocked(fs.existsSync)
    .mock.calls.map(([chemin]) => String(chemin))
    .filter((chemin) => chemin.startsWith(dossier))

describe('le guet de la copie à la demande — sans gel', () => {
  it('attend puis sert la demande sans un seul regard synchrone sur le disque', async () => {
    const b = banc('conv-guet')
    vi.mocked(fs.existsSync).mockClear()
    nettoyer.push(
      await armerCopieALaDemande({
        dossier: b.dossier,
        conversationId: 'conv-guet',
        cwd: b.depot,
        intervalleMs: 10
      })
    )
    await new Promise((r) => setTimeout(r, 120))
    expect(b.ouvertures()).toBe(0)

    writeFileSync(join(b.dossier, NOM_DEMANDE_DE_COPIE), '{}')
    const reponse = join(b.dossier, NOM_REPONSE_DE_COPIE)
    let recue = ''
    await attendreQue(async () => (recue = await readFile(reponse, 'utf8').catch(() => '')))
    expect(JSON.parse(recue).ok).toBe(true)
    // La demande est toujours là, sa réponse aussi : le guet ne rouvre rien.
    await new Promise((r) => setTimeout(r, 80))
    expect(b.ouvertures()).toBe(1)
    expect(regards(b.dossier)).toEqual([])
  })

  it('l’armement de Codex, Grok et agy ne regarde pas non plus le disque en bloquant', async () => {
    const b = banc('conv-cli')
    vi.mocked(fs.existsSync).mockClear()
    const arme = await armerCopieALaDemandeDuCli({ conversationId: 'conv-cli', cwd: b.depot })
    nettoyer.push(arme.arreter)
    expect(arme.env[VARIABLE_COPIE_A_LA_DEMANDE]).toBeTruthy()
    expect(regards(join(tmpdir(), 'autowin-copie-a-la-demande-'))).toEqual([])
  })
})
