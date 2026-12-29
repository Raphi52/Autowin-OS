import '../fichiers/disque-en-memoire.test-helpers'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { AppCommandBus } from './commands'
import { configureAutowinAppDataBase } from '../app/app-data'
import { ConversationStore } from '../store/conversations'

/**
 * DEFAUT VECU (2026-08-26), second volet.
 *
 * Apres avoir donne a l orchestrateur de quoi CHERCHER dans les conversations, il restait aveugle a
 * son PROPRE travail : ses runs, ses traces causales, l activite de ses tours. Autowin les collecte
 * pourtant deja, en un seul appel — `collectAutowinKaizenEvidence` rassemble conversation, activite,
 * traces Brain, evenements causaux et RUN.md natifs.
 *
 * Mais ce dossier n etait atteignable QUE par une tache commencant par `/kaizen`, donc en LANCANT un
 * run complet : coûteux, delegue, asynchrone. L orchestrateur ne pouvait pas simplement REGARDER ce
 * qui s etait passe avant de decider. C est la meme forme que `conversation_read` avant le 18/08 --
 * branche pour l oeil et pour un pipeline, jamais pour le modele qui decide.
 *
 * Un agent cense decider s il delegue doit pouvoir s informer SANS deleguer. Sinon la seule facon de
 * savoir coute un run.
 *
 * ENTREE QUI DOIT FAIRE ECHOUER CE TEST SI LA COMMANDE EST FAUSSE : une conversation inconnue doit
 * ECHOUER franchement. Rendre un dossier vide laisserait conclure « il ne s est rien passe » alors
 * que l identifiant etait faux -- la conclusion inverse de celle qu une retrospective doit produire.
 */

function busAvecConversation(): AppCommandBus {
  let horloge = 1000
  const conversations = new ConversationStore(() => horloge++)
  const c = conversations.create({ title: 'Pastilles', provider: 'claude' })
  conversations.append(c.id, { role: 'user', content: 'remake les pastilles de couleurs' })
  conversations.append(c.id, { role: 'assistant', content: 'je differencie les trois etats' })
  return new AppCommandBus({ conversations } as never, () => undefined)
}

/*
 * SON PROPRE DOSSIER DE DONNEES. Dans celui que partagent tous les tests, `activity/conv-1.jsonl`
 * grossit a chaque passe (2,9 Mo mesures) : ce fichier le relisait page apres page, 12 s seul et
 * plus de 20 s sous charge, donc rouge par delai sans aucun defaut.
 */
let racine = ''
beforeAll(() => {
  racine = mkdtempSync(join(tmpdir(), 'autowin-retrospective-'))
  configureAutowinAppDataBase(racine)
})
afterAll(() => {
  configureAutowinAppDataBase(undefined)
  rmSync(racine, { recursive: true, force: true })
})

describe('retrospective : l orchestrateur peut regarder son propre travail', () => {
  it('figure dans le catalogue REELLEMENT rendu au modele', () => {
    const fiche = busAvecConversation()
      .catalog()
      .find((c) => c.name === 'retrospective')
    expect(fiche).toBeDefined()
    expect(fiche?.annotations?.readOnlyHint).toBe(true)
  })

  it('rend le dossier sans lancer le moindre run', async () => {
    const resultat = await busAvecConversation().exec('retrospective', { id: 'conv-1' })
    expect(resultat.ok).toBe(true)
    // Le dossier est rendu par pages de ~20 000 caracteres (retrospective-compacte.ts) : on les
    // demande toutes, et leur concatenation doit redonner l'objet complet.
    const premiere = resultat.data as { page: number; pages: number; dossier: string }
    expect(premiere.page).toBe(1)
    let complet = premiere.dossier
    for (let n = 2; n <= premiere.pages; n++) {
      const suite = await busAvecConversation().exec('retrospective', { id: 'conv-1', page: n })
      complet += (suite.data as { dossier: string }).dossier
    }
    const page = { dossier: complet }
    const data = JSON.parse(page.dossier) as {
      conversation: { messages: unknown[] }
      causalEvents: unknown[]
      runs: unknown[]
    }
    expect(data.conversation.messages.length).toBe(2)
    expect(Array.isArray(data.causalEvents)).toBe(true)
    expect(Array.isArray(data.runs)).toBe(true)
  })

  it('echoue franchement sur une conversation inconnue, au lieu de rendre un dossier vide', async () => {
    const resultat = await busAvecConversation().exec('retrospective', { id: 'conv-inexistante' })
    expect(resultat.ok).toBe(false)
  })
})
