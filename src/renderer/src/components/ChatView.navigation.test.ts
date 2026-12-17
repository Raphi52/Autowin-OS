import { readFileSync } from 'node:fs'
// Le composant est découpé en fichiers voisins : la source lue les réunit.
import { lireSourceDuChatView } from './ChatView.source-complete'
import { describe, expect, it } from 'vitest'

const source = lireSourceDuChatView()
// Le composer est un composant a part : l invariant de Stop se lit sur les deux.
const composerSource = readFileSync(new URL('./ChatComposer.tsx', import.meta.url), 'utf8')

describe('navigation pendant une reponse', () => {
  it('ne propose plus le selecteur de permissions defectueux', () => {
    expect(source).not.toContain('Permissions de la conversation')
    expect(source).not.toContain('conversationsSetAuthorityMode')
  })

  it('laisse Nouveau accessible pendant la reflexion', () => {
    const newConversation = source.match(
      // Le className et le onClick portent desormais la variante mosaique : on ancre sur la classe
      // du bouton, pas sur sa forme exacte — l invariant teste est l absence de disabled={busy}.
      /<button\s+className=\{`conv-new-row[\s\S]*?<\/button>/
    )?.[0]

    expect(newConversation).toBeDefined()
    expect(newConversation).not.toContain('disabled={busy}')
    expect(newConversation).toContain('nouveau(true)')
    // Le rail porte le même geste, toujours à l'écran : les deux boutons passent par `nouveau`.
    const boutonDuRail = source.match(/<button\s+className="volet-nouveau"[\s\S]*?<\/button>/)?.[0]
    expect(boutonDuRail).toBeDefined()
    expect(boutonDuRail).not.toContain('disabled')
    expect(boutonDuRail).toContain('onClick={nouveau}')
    expect(source).toContain('nouveau={() => nouveau(false)}')
    const geste = source.match(
      /function nouveau\(dansProjet: boolean\): void \{[\s\S]*?\n\s{2}\}/
    )?.[0]
    expect(geste).toBeDefined()
    expect(geste).toContain('newConv()')
    expect(geste).not.toContain('busy')
    expect(source.match(/function newConv\(\): void \{[\s\S]*?\n\s{2}\}/)?.[0]).not.toContain(
      'if (busy) return'
    )
  })

  it('etiquette une nouvelle conversation avec le provider orchestrateur reel', () => {
    const creation = source.match(
      /const identity = await refreshRuntimeIdentity\(\)[\s\S]*?conversationsCreate\(\{[\s\S]*?\}\)/
    )?.[0]

    expect(creation).toBeDefined()
    expect(creation).toContain('category: identity.provider')
    expect(creation).toContain('provider: identity.provider')
    expect(creation).not.toMatch(/provider:\s*['"]claude['"]/)
    expect(source).toMatch(
      /if \(e\.scope === 'roles' \|\| e\.scope === 'claudeAccounts'\)\s+relireIdentite\(\)/
    )
    expect(source).toMatch(
      /const relireIdentite = \(\): void => \{\s*void refreshRuntimeIdentity\(\)/
    )
    expect(source).toContain('window.api.roles()')
    // Depuis le 2026-10-11, le sélecteur pose le modèle de LA conversation
    // (2026-11-04), il pose AUSSI l'orchestrateur d'Agents Studio, en un seul endroit.
    expect(source.match(/window\.api\.setRole\(\s*'orchestrator'/g)).toHaveLength(1)
    expect(source).toContain('window.api.conversationSetModel(')
  })

  it('synchronise le routage live avant de publier une nouvelle selection', () => {
    // Les deux corps vivent dans des modules voisins (chat-view-fil.ts, chat-view-gestes-mosaique.ts),
    // ChatView n'en garde que les relais : la fin du corps est l'accolade de la colonne 0.
    const load = source.match(
      /async function loadConv\(ctx: FilCtx, c: Conv[^)]*\): Promise<void> \{[\s\S]*?\n\}/
    )?.[0]
    const fresh = source.match(
      /function newConv\(ctx: GestesMosaiqueCtx\): void \{[\s\S]*?\n\}/
    )?.[0]

    expect(load).toBeDefined()
    expect(fresh).toBeDefined()
    expect(load!.indexOf('activeRef.current = c.id')).toBeGreaterThanOrEqual(0)
    expect(load!.indexOf('activeRef.current = c.id')).toBeLessThan(
      load!.indexOf('setActiveId(c.id)')
    )
    expect(fresh!.indexOf('activeRef.current = null')).toBeGreaterThanOrEqual(0)
    expect(fresh!.indexOf('activeRef.current = null')).toBeLessThan(
      fresh!.indexOf('setActiveId(null)')
    )
    expect(fresh).toContain('void refreshRuntimeIdentity(true)')
    expect(fresh!.indexOf('setActiveId(null)')).toBeLessThan(
      fresh!.indexOf('refreshRuntimeIdentity(true)')
    )
  })

  it('donne a Stop un bouton DEDIE, distinct du controle Envoyer/Reprendre/File', () => {
    // Ancien design : un bouton unique basculait en Stop quand le composer etait VIDE. C etait le
    // defaut — arreter exigeait d aller vider la barre de prompt, donc l action la plus urgente
    // dependait de ce qui etait tape. Nouvel invariant : l arret est un bouton DEDIE, conditionne au
    // seul `busy`, et le bouton principal ne fait plus qu une chose a la fois (Reprendre/File/Envoyer).
    // Depuis l extraction du composer, le bouton d envoi vit dans `ChatComposer` et
    // Stop reste rendu par `ChatView` (il ne depend que de `busy`). L invariant, lui, ne bouge pas.
    expect(source).toContain('data-testid="composer-stop"')
    expect(composerSource.match(/data-testid="composer-send"/g)).toHaveLength(1)
    expect(source.match(/data-testid="composer-send"/g)).toBeNull()
    expect(source).toContain('stopPilotTurn()')
    expect(source).toContain('resumePilotTurn()')
    // L'invariant : la File du composer appelle bien queueCurrentMessage() — celui du DERNIER rendu de
    // ChatView, lu dans `dernieres` : la saisie ne se redessine plus à chaque morceau de réponse.
    expect(source).toMatch(/onQueue=\{\(\) => dernieres\.current\.queueCurrentMessage\(\)\}/)
    // Le bouton principal ne fait qu une chose a la fois : Reprendre, File, ou Envoyer.
    expect(composerSource).toContain('props.onResume()')
    expect(composerSource).toContain('props.onQueue()')
    expect(composerSource).toContain('props.onSend()')
  })
})
