import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { join, resolve } from 'node:path'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import {
  installerGardeEcritureCodex,
  installerGardeNpmCodex,
  SCRIPT_GARDE_ECRITURE,
  verifierControlesCodex
} from './hooks-des-cli'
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
  it('ne présente pas une adresse inconnue comme une déconnexion', () => {
    expect(magasin().compteDuFil('default')?.nom).toBe('Adresse indisponible')
  })

  it('affiche la session observée dans la liste et dans le fil, même si un autre compte est actif', async () => {
    const comptes = magasin()
    const autre = await comptes.add()
    comptes.setIdentity(autre.id, { email: 'autre@example.com', subscriptionType: 'prolite' })
    comptes.switchTo(autre.id)
    const verifier = (nom: string) => {
      expect(comptes.decrire()).toMatchObject([
        { displayName: nom, active: false },
        { displayName: 'autre@example.com', tier: 'prolite', active: true }
      ])
      expect(comptes.compteDuFil('default')?.nom).toBe(nom)
    }

    comptes.actualiserIdentite('default', null)
    verifier('Déconnecté')
    comptes.actualiserIdentite('default', undefined)
    verifier('Adresse indisponible')
    comptes.actualiserIdentite('default', { type: 'chatgpt', email: 'moi@example.com' })
    verifier('moi@example.com')
    comptes.actualiserIdentite('default', undefined)
    verifier('moi@example.com')
    comptes.actualiserIdentite('default', { type: 'apiKey' })
    verifier('Clé API')
    comptes.actualiserIdentite('default', { type: 'chatgpt', email: ' ' })
    verifier('Adresse indisponible')
  })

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
  function poste() {
    const racine = mkdtempSync(join(tmpdir(), 'compte-codex-'))
    onTestFinished(() => rmSync(racine, { recursive: true, force: true }))
    const compte = join(racine, 'compte')
    mkdirSync(compte)
    const source = join(racine, 'hooks.json')
    const cible = join(compte, 'hooks.json')
    const dev = join(racine, 'scripts', 'garde-npm-modules.mjs')
    const paquet = join(racine, 'dist', 'win-unpacked', 'resources', 'app.asar.unpacked')
    const installe = join(paquet, 'scripts', 'garde-npm-modules.mjs')
    const existe = (p: string) => p.endsWith('.mjs') || existsSync(p)
    const actualiser = (script: string) =>
      recopierControlesCodex(compte, source, undefined, existe, script)
    const verifier = (fichierHooks: string, script: string) =>
      verifierControlesCodex({ fichierHooks, script, existe })
    return { racine, source, cible, dev, installe, actualiser, verifier }
  }

  it('conserve les délais propres à chaque garde en changeant deux fois de version', () => {
    const { racine, source, cible, dev, installe, actualiser, verifier } = poste()
    // Installation antérieure au suivi des origines, dans le dépôt dont provient le paquet.
    installerGardeNpmCodex(source, dev)
    installerGardeEcritureCodex(source, join(racine, 'scripts', SCRIPT_GARDE_ECRITURE))
    const initial = JSON.parse(readFileSync(source, 'utf8'))
    initial.hooks.PreToolUse[0].hooks[0].timeout = 20
    initial.hooks.PreToolUse[1].hooks[0].timeout = 0
    writeFileSync(source, JSON.stringify(initial))
    for (const script of [installe, dev]) {
      actualiser(script)
      // fix-ok: un délai personnalisé faisait passer de deux à quatre contrôles au changement
      // de version. Le compte hérité évolue indépendamment dès la première copie.
      for (const fichier of [source, cible]) {
        const { PreToolUse } = JSON.parse(readFileSync(fichier, 'utf8')).hooks
        expect(PreToolUse).toHaveLength(2)
        expect(PreToolUse[0].hooks[0].timeout).toBe(20)
        expect(PreToolUse[1].hooks[0].timeout).toBe(0)
        expect(verifier(fichier, script)).toEqual({ contourner: true })
      }
    }
  })

  // fix-ok: la copie reçue à la création du compte perdait l'origine des gardes au premier changement.
  it('un compte créé en développement reconnaît aussi une installation hors du dépôt', () => {
    const { racine, source, cible, dev, actualiser, verifier } = poste()
    const paquet = join(racine, 'installation', 'resources', 'app.asar.unpacked')
    const installe = join(paquet, 'scripts', 'garde-npm-modules.mjs')
    expect(actualiser(dev)).toBe(true)
    for (const script of [installe, dev]) {
      actualiser(script)
      expect(verifier(source, script)).toEqual({ contourner: true })
      expect(verifier(cible, script)).toEqual({ contourner: true })
    }
  })

  it.each([false, true])(
    'préserve deux commandes homonymes et refuse le lancement (origine connue du dépôt : %s)',
    (avecOrigine) => {
      const { racine, source, dev, installe, actualiser, verifier } = poste()
      if (avecOrigine) actualiser(dev)
      const tiers = join(racine, 'Tierce', 'scripts')
      const fichier = join(racine, 'tiers.json')
      installerGardeNpmCodex(fichier, join(tiers, 'garde-npm-modules.mjs'))
      installerGardeEcritureCodex(fichier, join(tiers, SCRIPT_GARDE_ECRITURE))
      const groupes = JSON.parse(readFileSync(fichier, 'utf8')).hooks.PreToolUse
      writeFileSync(source, JSON.stringify({ hooks: { PreToolUse: groupes } }))
      actualiser(installe)
      expect(JSON.parse(readFileSync(source, 'utf8')).hooks.PreToolUse).toEqual(
        expect.arrayContaining(groupes)
      )
      expect(verifier(source, installe).contourner).toBe(false)
    }
  )

  it('met à jour le compte actif malgré une erreur du compte par défaut', () => {
    const { source, cible, dev, installe, actualiser, verifier } = poste()
    actualiser(dev)
    const invalide = '{"description":42}'
    writeFileSync(source, invalide)
    const erreur = vi.spyOn(console, 'error').mockImplementation(() => {})
    onTestFinished(() => erreur.mockRestore())
    actualiser(installe)
    expect(erreur).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ message: expect.stringContaining('description') })
    )
    expect(readFileSync(source, 'utf8')).toBe(invalide)
    expect(verifier(source, installe).contourner).toBe(false)
    expect(verifier(cible, installe)).toEqual({ contourner: true })
  })

  it('un nouveau compte ne reçoit pas les contrôles invalides du compte par défaut', () => {
    const { source, cible, dev, actualiser } = poste()
    writeFileSync(source, '{"description":42}')
    const erreur = vi.spyOn(console, 'error').mockImplementation(() => {})
    onTestFinished(() => erreur.mockRestore())
    expect(actualiser(dev)).toBe(false)
    expect(erreur).toHaveBeenCalledOnce()
    expect(existsSync(cible)).toBe(false)
  })

  it('alterne développement et version installée sans cumuler les deux paires de contrôles', () => {
    const racine = mkdtempSync(join(tmpdir(), 'compte-codex-'))
    onTestFinished(() => rmSync(racine, { recursive: true, force: true }))
    const compte = join(racine, 'compte')
    mkdirSync(compte)
    const source = join(racine, 'hooks.json')
    const dev = join(racine, 'dev', 'scripts', 'garde-npm-modules.mjs')
    const installe = join(
      racine,
      'resources',
      'app.asar.unpacked',
      'scripts',
      'garde-npm-modules.mjs'
    )
    const existe = (p: string) =>
      p.endsWith('.mjs') || p === source || p === join(compte, 'hooks.json')
    const tiers = { hooks: [{ type: 'command', command: 'node autre.mjs' }] }
    const confiance = join(racine, 'confiance.json')
    writeFileSync(
      confiance,
      JSON.stringify({ controles: [{ evenement: 'Stop', command: 'node autre.mjs' }] })
    )
    writeFileSync(source, JSON.stringify({ hooks: { Stop: [tiers] } }))
    writeFileSync(join(compte, 'hooks.json'), '{}')
    for (const script of [dev, installe, dev, dev]) {
      recopierControlesCodex(compte, source, undefined, existe, script)
      for (const fichierHooks of [source, join(compte, 'hooks.json')]) {
        const { hooks } = JSON.parse(readFileSync(fichierHooks, 'utf8'))
        expect(hooks.PreToolUse).toHaveLength(2)
        expect(hooks.Stop).toEqual(fichierHooks === source ? [tiers] : undefined)
        expect(
          verifierControlesCodex({ fichierHooks, script, existe, controlesDeConfiance: confiance })
        ).toEqual({ contourner: true })
      }
    }
    const lire = () => JSON.parse(readFileSync(source, 'utf8')).hooks.PreToolUse
    const ancienne = JSON.parse(readFileSync(source, 'utf8'))
    for (const groupe of ancienne.hooks.PreToolUse) delete groupe.hooks[0].onFailure
    writeFileSync(source, JSON.stringify(ancienne))
    recopierControlesCodex(undefined, source, undefined, existe, installe)
    expect(lire()).toHaveLength(2)
    const paire = lire()
    expect(paire[0].hooks[0].command).toBe('node "' + installe + '"')
    // fix-ok: la seconde édition ajoutait deux groupes et les quatre bloquaient les deux versions.
    const original = [...ancienne.hooks.PreToolUse, ...paire]
    writeFileSync(source, JSON.stringify({ hooks: { PreToolUse: original } }))
    recopierControlesCodex(undefined, source, undefined, existe, installe)
    expect(lire()).toEqual(paire)

    // Un contrôle personnalisé ressemblant au nôtre reste visible et empêche le lancement.
    original[1].hooks[0].commandWindows = 'autre.exe'
    writeFileSync(source, JSON.stringify({ hooks: { PreToolUse: original } }))
    recopierControlesCodex(undefined, source, undefined, existe, installe)
    expect(lire()).toEqual(original)
    expect(
      verifierControlesCodex({ fichierHooks: source, script: installe, existe }).contourner
    ).toBe(false)
  })

  it('deux démarrages conservent les contrôles du compte et renforcent les anciens sans doublon', () => {
    const racine = mkdtempSync(join(tmpdir(), 'compte-codex-'))
    onTestFinished(() => rmSync(racine, { recursive: true, force: true }))
    const compte = join(racine, 'compte')
    mkdirSync(compte)
    const source = join(racine, 'hooks.json')
    const cible = join(compte, 'hooks.json')
    const npm = resolve(__dirname, '../../../scripts/garde-npm-modules.mjs')
    const tiers = { hooks: [{ type: 'command', command: 'node autre.mjs' }] }
    const ancien = {
      matcher: 'Bash',
      hooks: [{ type: 'command', command: 'node "' + npm + '"', timeout: 10 }]
    }
    writeFileSync(source, JSON.stringify({ hooks: { PreToolUse: [ancien] } }))
    writeFileSync(cible, JSON.stringify({ hooks: { PostToolUse: [tiers] } }))
    for (let i = 0; i < 2; i++) recopierControlesCodex(compte, source, undefined, undefined, npm)
    expect(JSON.parse(readFileSync(cible, 'utf8')).hooks.PostToolUse).toEqual([tiers])
    for (const f of [source, cible]) {
      const { PreToolUse } = JSON.parse(readFileSync(f, 'utf8')).hooks
      expect(PreToolUse).toHaveLength(2)
      expect(PreToolUse[0].hooks[0]).toMatchObject({
        onFailure: 'block',
        command: ancien.hooks[0].command
      })
      expect(PreToolUse[1].hooks[0]).toMatchObject({ onFailure: 'block' })
      expect(verifierControlesCodex({ fichierHooks: f, script: npm }).contourner).toBe(f === source)
    }
  })

  it('le hooks.json du poste est recopié dans le dossier du compte', () => {
    const copier = vi.fn()
    expect(
      recopierControlesCodex(
        'C:/comptes/compte-2',
        'C:/u/.codex/hooks.json',
        copier,
        (p) => p === 'C:/u/.codex/hooks.json'
      )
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
