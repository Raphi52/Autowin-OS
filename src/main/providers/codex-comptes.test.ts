import { afterEach, describe, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import {
  codexAccountEnv,
  codexActiveAccountId,
  codexNomDuCompte,
  configureComptesCodex,
  creerComptesCodex,
  identiteCodexLue,
  recopierControlesCodex,
  withCodexAccountEnv
} from './codex-comptes'

/** Plusieurs comptes ChatGPT : un dossier `CODEX_HOME` par compte, le défaut sans rien poser. */

const RACINE = join('C:', 'donnees', 'codex-comptes')

function magasin(): ReturnType<typeof creerComptesCodex> {
  return creerComptesCodex(join('C:', 'donnees', 'codex-comptes.json'), RACINE, {
    readFile: () => {
      throw new Error('absent')
    },
    writeFile: () => undefined,
    makeDir: () => undefined,
    removeDir: () => undefined,
    now: () => '2026-12-14T10:00:00.000Z'
  })
}

afterEach(() => {
  configureComptesCodex({ actif: () => undefined, nom: () => undefined })
})

describe('magasin des comptes ChatGPT', () => {
  it('le compte par défaut ne pose rien : Codex garde ~/.codex, comme avant', () => {
    expect(magasin().env()).toEqual({})
  })

  it('un compte ajouté pose CODEX_HOME sur SON dossier, jamais CLAUDE_CONFIG_DIR', async () => {
    const comptes = magasin()
    const ajoute = await comptes.add()
    comptes.switchTo(ajoute.id)
    expect(comptes.env()).toEqual({ CODEX_HOME: join(RACINE, 'compte-2') })
    expect(comptes.compteDuFil(ajoute.id)?.env).toEqual({ CODEX_HOME: join(RACINE, 'compte-2') })
  })

  it('un refus nomme ChatGPT, pas Claude', () => {
    expect(() => magasin().switchTo('inconnu')).toThrow('compte ChatGPT inconnu : inconnu')
  })
})

describe('env des lancements de Codex', () => {
  it('compte par défaut : l’env reçu reste tel quel, CODEX_HOME du poste compris', () => {
    const base = { PATH: 'p', CODEX_HOME: 'D:/codex-du-poste' }
    expect(withCodexAccountEnv(base, {})).toEqual(base)
  })

  it('compte ajouté : son dossier remplace celui de l’env reçu', () => {
    expect(withCodexAccountEnv({ PATH: 'p' }, { CODEX_HOME: 'C:/comptes/compte-2' })).toEqual({
      PATH: 'p',
      CODEX_HOME: 'C:/comptes/compte-2'
    })
  })

  it('suit le compte actif injecté, et un magasin en panne ne casse jamais un appel', () => {
    configureComptesCodex({
      actif: () => ({ id: 'compte-2', env: { CODEX_HOME: 'C:/comptes/compte-2' } }),
      nom: (id) => (id === 'compte-2' ? 'perso@example.com' : undefined)
    })
    expect(codexAccountEnv()).toEqual({ CODEX_HOME: 'C:/comptes/compte-2' })
    expect(codexActiveAccountId()).toBe('compte-2')
    expect(codexNomDuCompte('compte-2')).toBe('perso@example.com')

    configureComptesCodex({
      actif: () => {
        throw new Error('panne')
      },
      nom: () => {
        throw new Error('panne')
      }
    })
    expect(codexAccountEnv()).toEqual({})
    expect(codexActiveAccountId()).toBeUndefined()
    expect(codexNomDuCompte('compte-2')).toBeUndefined()
  })
})

describe('identité lue par account/read', () => {
  it('rend email, forfait et espace de travail d’un compte ChatGPT', () => {
    expect(
      identiteCodexLue({
        type: 'chatgpt',
        email: 'perso@example.com',
        planType: 'prolite',
        workspaceName: 'Perso'
      })
    ).toEqual({ email: 'perso@example.com', subscriptionType: 'prolite', orgName: 'Perso' })
  })

  it('sans session, ou par clé d’API, aucune identité ; un forfait « unknown » ne s’affiche pas', () => {
    expect(identiteCodexLue(null)).toBeUndefined()
    expect(identiteCodexLue({ type: 'apiKey' })).toBeUndefined()
    expect(identiteCodexLue({ type: 'chatgpt', email: 'a@b.c', planType: 'unknown' })).toEqual({
      email: 'a@b.c',
      subscriptionType: undefined,
      orgName: undefined
    })
  })
})

describe('contrôles personnels de Codex', () => {
  it('le hooks.json du poste est recopié dans le dossier du compte', () => {
    const copier = vi.fn()
    expect(
      recopierControlesCodex('C:/comptes/compte-2', 'C:/u/.codex/hooks.json', copier, () => true)
    ).toBe(true)
    expect(copier).toHaveBeenCalledWith(
      'C:/u/.codex/hooks.json',
      join('C:/comptes/compte-2', 'hooks.json')
    )
  })

  it('rien à copier pour le compte par défaut, ni sans hooks.json sur le poste', () => {
    const copier = vi.fn()
    expect(recopierControlesCodex(undefined, 'C:/u/.codex/hooks.json', copier, () => true)).toBe(
      false
    )
    expect(
      recopierControlesCodex('C:/comptes/compte-2', 'C:/u/.codex/hooks.json', copier, () => false)
    ).toBe(false)
    expect(copier).not.toHaveBeenCalled()
  })
})
