import { describe, expect, it } from 'vitest'
import { sourceProcessPrincipal } from './app/source-process-principal.test-helpers'

/*
 * UN SEUL AGENT PAR FIL APRÈS UN REDÉMARRAGE (2026-10-11).
 *
 * Le câblage vit dans `index.ts`, qu'on ne peut pas démarrer sous test (Electron) : on épingle donc
 * les trois points du site d'appel réel. Le comportement de la réservation elle-même est prouvé par
 * `active-chat-turns.tour-repris.test.ts`, celui de l'écran par `ChatView.tour-repris-adopte.test.tsx`.
 */
const source = sourceProcessPrincipal()

function bloc(debut: string, longueur: number): string {
  const i = source.indexOf(debut)
  expect(i, `introuvable : ${debut}`).toBeGreaterThan(0)
  return source.slice(i, i + longueur)
}

/**
 * Le corps ENTIER d'une fonction déclarée à deux espaces de retrait : jusqu'à sa première ligne
 * `  }` (`  })` pour un canal). Une fenêtre de longueur fixe perdait la fin de `reprendreAppelChat`,
 * puis celle du canal d'envoi, dès qu'ils grandissaient.
 */
function fonction(debut: string, fermeture = '  }'): string {
  const i = source.indexOf(debut)
  expect(i, `introuvable : ${debut}`).toBeGreaterThan(0)
  const fin = source.indexOf(`\n${fermeture}\n`, i)
  expect(fin, `fin introuvable : ${debut}`).toBeGreaterThan(i)
  return source.slice(i, fin)
}

describe('index.ts — un tour repris bloque l’envoi d’un second tour', () => {
  it('la reprise réserve le fil comme tour REPRIS, pas comme tour ordinaire', () => {
    const reprise = bloc(
      'const reprendreAppelChat = (call: RecoverableChatProviderCall): void => {',
      600
    )
    expect(reprise).toContain(
      'activeChatTurns.setRecovered(call.conversationId, recoveryController, recoveryCompletion)'
    )
    expect(reprise).not.toContain('activeChatTurns.set(call.conversationId')
  })

  it('l’envoi normal refuse AVANT de lancer un tour quand un tour repris occupe le fil', () => {
    const envoi = fonction("ipcMain.handle('os:pilotChat',", '  })')
    const garde = envoi.indexOf('activeChatTurns.isRecovering(conversationId)')
    // Le premier appel lance le tour, même si sa promesse est conservée avant le retour.
    const lancement = envoi.indexOf('runPilotChat(')
    expect(garde).toBeGreaterThan(0)
    expect(lancement).toBeGreaterThan(garde)
    expect(envoi.slice(garde, lancement)).toContain('throw new Error(')
    // Une suite automatique mise de côté avant un redémarrage finit elle aussi par lancer un tour.
    // fix-ok: la mise de côté a quitté le canal d'envoi pour `retenirLaSuiteAuto` ; on suit l'appel.
    expect(envoi.indexOf('retenirLaSuiteAuto(')).toBeGreaterThan(garde)
    expect(envoi).not.toContain('.passer(')
    expect(fonction('async function retenirLaSuiteAuto(', '}')).toContain('departs.passer({')
  })

  it('les orientations tapées pendant la reprise sont rendues à l’écran à sa fin, même sans rejeu', () => {
    const reprise = fonction(
      'const reprendreAppelChat = (call: RecoverableChatProviderCall): void => {'
    )
    const fin = reprise.slice(reprise.indexOf('} finally {'))
    expect(fin).toContain('drainPendingDirectives(call.conversationId)')
    expect(fin).toContain("type: 'directives-orphelines'")
    expect(fin.indexOf('drainPendingDirectives')).toBeLessThan(fin.indexOf('resolveRecovery()'))
  })
})
