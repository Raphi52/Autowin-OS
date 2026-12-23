import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { lireDossierDuBoard } from '../src/main/board/board-dossier.ts'
import { creerDemandesEntrePostes } from '../src/main/board/demandes-entre-postes.ts'
import { creerLecteurDesFilsCollegues } from '../src/main/board/fils-partages.ts'
import {
  COMPTE_DU_COLLEGUE,
  REGLAGE_DU_PARTAGE,
  retirerCollegue,
  semerCollegue
} from './semer-collegue.mjs'
import { doitSemerUnCollegue } from './ui-capture.mjs'

let dossiers = []
afterEach(() => {
  for (const dossier of dossiers) rmSync(dossier, { recursive: true, force: true })
  dossiers = []
})
const temporaire = () => {
  const dossier = mkdtempSync(join(tmpdir(), 'semer-collegue-'))
  dossiers.push(dossier)
  return dossier
}

describe('le faux collègue de la capture', () => {
  it('est relu par les vrais lecteurs de l’app : son nom, ses fils, ses réglages', async () => {
    const donnees = temporaire()
    expect(semerCollegue(donnees).ok).toBe(true)
    // Le réglage mène au dossier local, jamais au partage de l'équipe.
    const dossier = lireDossierDuBoard(donnees)
    expect(dossier?.startsWith(donnees)).toBe(true)
    const lecteur = creerLecteurDesFilsCollegues({ ou: () => ({ dossier, poste: 'moi' }) })
    const { collegues } = await lecteur.lireIndex()
    expect(collegues).toHaveLength(1)
    expect(collegues[0]).toMatchObject({
      compte: COMPTE_DU_COLLEGUE,
      nom: 'Camille',
      modeleParDefaut: { provider: 'claude' },
      comptes: { actif: 'compte-1' }
    })
    expect(collegues[0].erreur).toBeUndefined()
    for (const f of collegues[0].fils) {
      const fil = await lecteur.lireFil(COMPTE_DU_COLLEGUE, f.conversationId)
      expect(fil?.messages, f.titre).toHaveLength(f.nbMessages)
    }
  })

  it('ne remplace jamais un partage déjà réglé', () => {
    const donnees = temporaire()
    const reglage = join(donnees, REGLAGE_DU_PARTAGE)
    writeFileSync(reglage, '{"dossier":"X"}')
    expect(semerCollegue(donnees)).toMatchObject({ ok: false })
    expect(readFileSync(reglage, 'utf8')).toBe('{"dossier":"X"}')
  })

  /*
   * Une capture a ainsi fait partir de vrais tours d'agent : l'app accepte par défaut les demandes des
   * collègues. ENTRÉE QUI DOIT FAIRE ÉCHOUER CE TEST : le réglage de l'accord absent de l'instance.
   */
  it('sa demande attend mon accord : aucun tour d’agent ne part de la capture', async () => {
    const donnees = temporaire()
    const { partage } = semerCollegue(donnees, {
      demande: true,
      conversationId: 'conv-7',
      moi: 'moi'
    })
    const lancer = vi.fn(async () => ({ ok: true }))
    const demandes = creerDemandesEntrePostes({
      ou: () => ({ dossier: partage, poste: 'moi' }),
      nom: () => 'Moi',
      donnees,
      filExiste: () => true,
      ouvrirFil: () => ({ ok: false, erreur: 'aucun fil neuf dans une capture' }),
      lancer
    })
    await demandes.relever()
    const etat = await demandes.recues()
    expect(etat.demandes.map((d) => [d.compte, d.id])).toEqual([[COMPTE_DU_COLLEGUE, 'demande-1']])
    expect(lancer).not.toHaveBeenCalled()
  })

  it('ne laisse rien derrière la capture', () => {
    const donnees = temporaire()
    semerCollegue(donnees, { demande: true })
    retirerCollegue(donnees)
    expect(readdirSync(donnees)).toEqual([])
  })
})

describe('--collegue', () => {
  it('sème pour l’instance cachée seulement : la fenêtre réelle garde ses vrais collègues', () => {
    expect(doitSemerUnCollegue(['--view', 'chat', '--collegue'])).toBe(true)
    expect(doitSemerUnCollegue(['--view', 'chat'])).toBe(false)
    expect(doitSemerUnCollegue(['--collegue', '--fenetre-reelle'])).toBe(false)
  })
})
