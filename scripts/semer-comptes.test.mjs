import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'
import { afterEach, describe, expect, it } from 'vitest'
import { ClaudeAccountsStore } from '../src/main/providers/claude-accounts.ts'
import { creerComptesCodex } from '../src/main/providers/codex-comptes.ts'
import { comptesActifs, retirerComptes, semerComptes } from './semer-comptes.mjs'
import { doitSemerDesComptes } from './ui-capture.mjs'

let dossiers = []
afterEach(() => {
  for (const dossier of dossiers) rmSync(dossier, { recursive: true, force: true })
  dossiers = []
})
const temporaire = () => {
  const dossier = mkdtempSync(join(tmpdir(), 'semer-comptes-'))
  dossiers.push(dossier)
  return dossier
}

describe('les comptes d’essai de la capture', () => {
  it('sont relus par les vrais magasins de l’app, et leur bascule se relit sur le disque', () => {
    const donnees = temporaire()
    expect(semerComptes(donnees)).toEqual({
      ok: true,
      actifs: { claude: 'fixture-vide', codex: 'default' }
    })
    const ecrire = { writeFile: (fichier, texte) => writeFileSync(fichier, texte, 'utf8') }
    const claude = new ClaudeAccountsStore(
      join(donnees, 'claude-accounts.json'),
      join(donnees, 'claude-accounts'),
      ecrire
    )
    expect(claude.decrire().map(({ displayName }) => displayName)).toEqual([
      'Compte par défaut',
      'vide@exemple.fr',
      'relais@exemple.fr'
    ])
    const codex = creerComptesCodex(
      join(donnees, 'codex-comptes.json'),
      join(donnees, 'codex-comptes'),
      ecrire
    )
    claude.switchTo('fixture-relais')
    codex.switchTo('fixture-presque-vide')
    expect(comptesActifs(donnees)).toEqual({
      claude: 'fixture-relais',
      codex: 'fixture-presque-vide'
    })
  })

  it('portent les identifiants des mesures d’essai de l’app, sinon ils s’affichent sans jauge', () => {
    const donnees = temporaire()
    semerComptes(donnees)
    // Ces mesures ne servent qu'à la capture, dans un module que ce test ne peut pas monter seul.
    const code = readFileSync(new URL('../src/main/ipc/models.ts', import.meta.url), 'utf8')
    const mesures = []
    const visiter = (noeud) => {
      if (ts.isPropertyAssignment(noeud) && noeud.name.text === 'compte')
        mesures.push(noeud.initializer.text)
      ts.forEachChild(noeud, visiter)
    }
    visiter(ts.createSourceFile('models.ts', code, ts.ScriptTarget.Latest))
    const semes = ['claude-accounts.json', 'codex-comptes.json'].flatMap((fichier) =>
      JSON.parse(readFileSync(join(donnees, fichier), 'utf8'))
        .accounts.map(({ id }) => id)
        .filter((id) => id !== 'default')
    )
    expect(semes).toHaveLength(3)
    for (const id of semes) expect(mesures).toContain(id)
  })

  it('ne remplacent jamais des comptes déjà là, et ne laissent rien après la capture', () => {
    const donnees = temporaire()
    semerComptes(donnees)
    expect(semerComptes(donnees).echec).toMatch(/^comptes-deja-la/)
    retirerComptes(donnees)
    expect(readdirSync(donnees)).toEqual([])
    expect(comptesActifs(donnees)).toEqual({ claude: null, codex: null })
  })
})

describe('--comptes', () => {
  it('sème pour l’instance cachée seulement : la fenêtre réelle garde ses vrais comptes', () => {
    expect(doitSemerDesComptes(['--view', 'chat', '--comptes'])).toBe(true)
    expect(doitSemerDesComptes(['--view', 'chat'])).toBe(false)
    expect(doitSemerDesComptes(['--comptes', '--fenetre-reelle'])).toBe(false)
  })
})
