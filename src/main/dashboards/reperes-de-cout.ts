/**
 * CE QUE LE FIL A DÉPENSÉ, servi à l'agent à chaque tour.
 *
 * Une dépense constatée, jamais un prix prévu : la médiane d'une exécution et d'un tour y figurait
 * aussi, et les agents en tiraient des montants annoncés à l'utilisateur, qui n'en veut aucun
 * (2026-12-29). Rien n'est bloqué (« ni budget ni blocage », `execution-supervisor.ts`).
 *
 * Tenu au fil de l'eau (une ligne de coût = O(1)) : le registre compte 24 000 lignes et l'état du
 * tour est calculé à CHAQUE tour, sur le fil qui sert l'interface.
 */
import type { TurnCost } from './cost'

/** Rôles du registre qui relèvent d'une exécution lancée par `orchestrate`, pas du tour de chat. */
const ROLES_EXECUTION = new Set(['subagent', 'judge', 'orchestrator'])

export const LEGENDE_REPERES_DE_COUT =
  'ceFil : dépensé par ce fil jusqu’ici, exécutions comprises (le tour en cours n’y entre qu’à la ' +
  'fin de chaque appel). Une dépense constatée : n’en tire aucune estimation ni budget.'

export interface ReperesDeCout {
  ceFil?: { depenseUsd: number; dontExecutionsUsd: number; toursDeChat: number }
  legende: string
}

interface CoutDuFil {
  depenseUsd: number
  dontExecutionsUsd: number
  toursDeChat: Set<string>
}

/** Arrondi lisible : au cent sous 10 $, au dollar au-delà (le détail n'aide pas à décider). */
function arrondi(usd: number): number {
  return usd >= 10 ? Math.round(usd) : Math.round(usd * 100) / 100
}

export class ReperesDeCoutEnCours {
  private readonly parFil = new Map<string, CoutDuFil>()

  ajouter(t: TurnCost): void {
    const usd = typeof t.costUsd === 'number' && Number.isFinite(t.costUsd) ? t.costUsd : 0
    if (!t.conversationId) return
    const fil = this.parFil.get(t.conversationId) ?? {
      depenseUsd: 0,
      dontExecutionsUsd: 0,
      toursDeChat: new Set<string>()
    }
    fil.depenseUsd += usd
    if (ROLES_EXECUTION.has(t.role ?? '')) fil.dontExecutionsUsd += usd
    if (t.role === 'supervisor' && t.turnId) fil.toursDeChat.add(t.turnId)
    this.parFil.set(t.conversationId, fil)
  }

  /**
   * Ce que ce fil a coûté jusqu'ici, exécutions comprises ; `undefined` s'il n'a aucune ligne au
   * registre. Lu par les plans de lots (dépense à chaque réveil du chef).
   */
  depenseDuFil(conversationId: string): number | undefined {
    return this.parFil.get(conversationId)?.depenseUsd
  }

  reperes(conversationId?: string): ReperesDeCout {
    const fil = conversationId ? this.parFil.get(conversationId) : undefined
    return {
      ...(fil
        ? {
            ceFil: {
              depenseUsd: arrondi(fil.depenseUsd),
              dontExecutionsUsd: arrondi(fil.dontExecutionsUsd),
              toursDeChat: fil.toursDeChat.size
            }
          }
        : {}),
      legende: LEGENDE_REPERES_DE_COUT
    }
  }
}
