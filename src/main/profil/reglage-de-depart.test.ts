import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ImportedModel } from '../modeles/models'
import { amorcerReglageDeDepart } from './reglage-de-depart'
import type { Role, RoleBinding } from './roles'

const claude = (model: string, efforts: ImportedModel['reasoningEfforts']): ImportedModel => ({
  id: `claude/${model}`,
  provider: 'claude',
  model,
  label: model,
  reasoningEfforts: efforts,
  defaultReasoningEffort: efforts[0]
})
const CATALOGUE = [
  claude('claude-haiku-5-5', ['medium', 'low', 'max']),
  claude('claude-opus-5-6', ['high', 'low', 'medium', 'xhigh', 'max'])
]
const roles = {} as Record<Role, RoleBinding>

let dossier: string
let chemin: string
beforeEach(() => {
  dossier = mkdtempSync(join(tmpdir(), 'reglage-depart-'))
  chemin = join(dossier, 'agent-topology.json')
})
afterEach(() => rmSync(dossier, { recursive: true, force: true }))

const amorcer = (models: ImportedModel[]): ReturnType<typeof amorcerReglageDeDepart> =>
  amorcerReglageDeDepart({
    cheminTopologie: chemin,
    models,
    roles
  })

describe('réglage de départ d’un poste neuf', () => {
  it('poste neuf : écrit le profil « Défaut »', () => {
    const rendu = amorcer(CATALOGUE)
    const ecrit = JSON.parse(readFileSync(chemin, 'utf8'))
    expect(ecrit.orchestrator).toMatchObject({
      modelId: 'claude/claude-opus-5-6',
      reasoningEffort: 'xhigh'
    })
    expect(ecrit.subagents).toHaveLength(1)
    expect(ecrit.subagents[0]).toMatchObject({
      modelId: 'claude/claude-opus-5-6',
      reasoningEffort: 'xhigh'
    })
    expect(rendu).toEqual(ecrit)
  })

  it('poste déjà réglé : le fichier existant n’est pas réécrit', () => {
    writeFileSync(chemin, '{"mon":"reglage"}', 'utf8')
    const rendu = amorcer(CATALOGUE)
    expect(rendu).toBeNull()
    expect(readFileSync(chemin, 'utf8')).toBe('{"mon":"reglage"}')
  })

  it('une fois amorcé, un second passage ne touche plus à rien', () => {
    amorcer(CATALOGUE)
    const avant = readFileSync(chemin, 'utf8')
    const rendu = amorcer(CATALOGUE)
    expect(rendu).toBeNull()
    expect(readFileSync(chemin, 'utf8')).toBe(avant)
  })

  it('catalogue sans les modèles voulus : rien n’est écrit, le passage suivant réessaiera', () => {
    const codex: ImportedModel = {
      ...claude('gpt', ['medium']),
      id: 'codex/gpt',
      provider: 'codex'
    }
    const rendu = amorcer([codex])
    expect(rendu).toBeNull()
    expect(existsSync(chemin)).toBe(false)
  })

  it('chemin occupé par autre chose qu’un fichier absent : jamais écrasé', () => {
    mkdirSync(chemin)
    const rendu = amorcer(CATALOGUE)
    expect(rendu).toBeNull()
  })
})
