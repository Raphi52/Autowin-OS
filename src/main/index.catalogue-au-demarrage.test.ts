/**
 * Le catalogue relu du cache est remis aux rôles AVANT la découverte en ligne. Sinon
 * `os.roles.getCatalog()` reste vide tant qu'elle n'a pas répondu : un modèle valide est refusé à la
 * création d'un fil, et une tâche déléguée l'annonce à tort comme indisponible.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const source = readFileSync(new URL('./index.ts', import.meta.url), 'utf8')

describe('catalogue des modèles au démarrage', () => {
  it('le cache alimente les rôles dès sa lecture, avant la topologie et la découverte', () => {
    const lecture = source.indexOf('let agentModels = loadCachedImportedModels(')
    const remise = source.search(/^os\.roles\.setCatalog\(agentModels\)/mu)
    expect(lecture).toBeGreaterThan(-1)
    expect(remise).toBeGreaterThan(lecture)
    expect(remise).toBeLessThan(source.indexOf('agentTopology = loadAgentTopology('))
    expect(remise).toBeLessThan(source.indexOf('const agentModelsReady = modelCatalog.refresh('))
  })

  it('la création d’un fil attend la découverte et lit le catalogue vivant', () => {
    const module = readFileSync(
      new URL('./ipc/chat-conversations-et-board.ts', import.meta.url),
      'utf8'
    )
    const branchement = module.slice(module.indexOf('registerConversationsIpc({'))
    const deps = branchement.slice(0, branchement.indexOf('\n  })'))
    expect(deps).toContain('agentModelsReady,')
    expect(deps).toContain('lireModeles: () => ctx.agentModels')
  })
})
