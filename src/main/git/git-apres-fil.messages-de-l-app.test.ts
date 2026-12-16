import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { configureAutowinAppDataBase } from '../app/app-data'
import { composerPromptDeReparation, estUneReparationDuRefus } from '../chat/reparation-du-refus'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { autorisationDuFil, decisionGitApresFil } from './git-apres-fil'

const fil = 'conv-2596'
const INTERDITE = 'publication interdite par une demande du fil'
const reparation = composerPromptDeReparation('Ce fil change les mêmes lignes que main.')
const reveil =
  'RÉVEIL DU PLAN DE LOTS « RetAudWeb » (plan-47f5975b) — message de l’app, pas de l’utilisateur.\nSous le but : Pas de publication sur WEBAPP4, certificat bloquant.'

function source(...textes: string[]) {
  const messages = textes.map((content) => ({ role: 'user', content }))
  return {
    autoCloseEnabled: () => true,
    gitApresFilActif: () => true,
    conversations: { get: () => ({ messages }) }
  }
}

/*
 * Vécu le 2026-12-15 (conv-2596) : l'utilisateur n'avait rien interdit. Le message de réparation écrit
 * par Autowin dit au modèle « Ne commite pas et ne pousse pas » ; lu comme une demande humaine, il
 * fermait pour toujours l'envoi qu'il devait débloquer. Le réveil d'un plan faisait de même.
 */
describe('les messages écrits par Autowin n’interdisent pas de publier', () => {
  let base: string
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'messages-de-l-app-'))
    configureAutowinAppDataBase(base)
  })
  afterEach(() => {
    configureAutowinAppDataBase(undefined)
    supprimerArbre(base)
  })

  it.each([
    ['réparation d’un envoi refusé', reparation],
    ['réveil d’un plan de lots', reveil]
  ])('%s : le fil reste publiable', (_cas, automatique) => {
    const os = source('il a créé le DNS', automatique)
    expect(autorisationDuFil(os, fil).refus).toBeUndefined()
    expect(autorisationDuFil(os, fil, { demande: automatique }).refus).toBeUndefined()
  })

  it.each([
    ['avant', ['Ne publie rien', reparation, reveil]],
    ['après', [reparation, reveil, 'corrige, mais sans push']]
  ])('une interdiction de l’utilisateur prime toujours (%s)', (_cas, textes) => {
    expect(autorisationDuFil(source(...textes), fil).refus).toBe(INTERDITE)
  })

  it('un message d’Autowin seul ne vaut pas accord', () => {
    expect(autorisationDuFil(source(reparation), fil).refus).toBeDefined()
    expect(autorisationDuFil(source(reveil), fil).refus).toBeDefined()
  })

  it('le tour de réparation reste reconnu : une seule réparation par demande', () => {
    const os = source('corrige le tri', reparation)
    const { demande, lancePar } = autorisationDuFil(os, fil, { demande: reparation })
    expect(estUneReparationDuRefus(lancePar.at(-1))).toBe(true)
    // Le titre du commit, lui, reste la dernière parole de l'utilisateur.
    expect(demande).toBe('corrige le tri')
  })

  it('la passe de fin de fil suit la même règle', () => {
    const tour = { accord: true, deFond: false, demande: reveil, rapport: undefined }
    const raison = (demandesDuFil: string[]): unknown =>
      (decisionGitApresFil({ ...tour, demandesDuFil }) as { raison?: unknown }).raison
    expect(raison(['il a créé le DNS', reveil])).not.toBe('publication-interdite')
    expect(raison(['ne pousse rien', reveil])).toBe('publication-interdite')
  })
})
