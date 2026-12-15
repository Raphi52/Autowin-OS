import {
  bornerJournalDActions,
  bornerLigneDAction,
  REASONING_MAX,
  type ChatTurnState
} from './chat-turn'
import { redactTrace } from './trace-redact'

/** En-tête des deux formats de skills/look/SKILL.md, parfois en gras dans le chat. */
export function estCompteRenduLook(texte: string): boolean {
  return /^\s*(?:#{1,6}\s+)?(?:\*\*)?vu le\b(?:\*\*)?\s*[:·—\d]/iu.test(texte)
}

type Blocs = Pick<ChatTurnState, 'reasoning' | 'lookDecode' | 'actionsLog'>

// Avant le journal d'actions du CLI, les fins d'outils étaient collées au texte sans
// séparateur. N'accepter que les libellés de l'ancien émetteur, jamais « … — terminé » seul.
const FIN_CODEX =
  /(?:"[^"\r\n]*(?:powershell|pwsh)\.exe" (?:-NoProfile )?-Command ['"]([\s\S]*?)['"]|(file_change|web_search|mcp_tool_call)) — (terminé|échec)/gi
const OUTILS: Record<string, string> = {
  file_change: 'apply_patch',
  web_search: 'WebSearch',
  mcp_tool_call: 'MCP'
}

/** Compatibilité de lecture uniquement. Le texte en mémoire et sur disque reste intact. */
export function relireBlocsCodex(
  message: Blocs & Partial<Pick<ChatTurnState, 'runtime' | 'parts'>>
): Blocs {
  if (message.runtime?.provider !== 'codex' || !message.lookDecode || message.actionsLog?.length)
    return message

  // Le premier outil après le chargement de look est habituellement le retour du chargeur
  // lui-même. Une observation qui cite le libellé d'un outil n'est pas un ancien journal.
  const premiere = message.lookDecode.search(FIN_CODEX)
  if (premiere < 0 || (premiere > 0 && message.lookDecode.length !== REASONING_MAX)) return message
  const pensees: string[] = []
  const observations: string[] = []
  const actions: string[] = []
  let cartes = message.parts?.filter((part) => part.kind === 'action').length ?? 0
  function ajouterAction(outil: string, resultat: string, commande?: string): void {
    const cible = commande ? ' - ' + String(redactTrace(commande)).replace(/[\r\n]+/g, ' ') : ''
    actions.push(
      bornerLigneDAction(outil + (resultat === 'échec' ? ' échoué' : ' terminé') + cible)
    )
  }
  function lire(texte: string, apresLook: boolean): void {
    function ranger(extrait: string): void {
      if (!extrait.trim()) return
      const bloc = apresLook && estCompteRenduLook(extrait) ? observations : pensees
      bloc.push(extrait.trim())
    }
    let debut = 0
    for (const fin of texte.matchAll(FIN_CODEX)) {
      // La borne garde la fin du texte. Ne pas attribuer à l'image la queue d'une
      // commande dont le préfixe et le nom de l'outil sont déjà perdus.
      if (debut === 0 && texte.length === REASONING_MAX && fin.index > 0) {
        const coupe = /^([\s\S]*?)['"] — (terminé|échec)/.exec(texte.slice(0, fin.index))
        if (coupe) {
          ajouterAction('Terminal', coupe[2]!, '…' + coupe[1])
          debut = coupe[0].length
        }
      }
      ranger(texte.slice(debut, fin.index))
      debut = fin.index + fin[0].length
      const [, commande, type, resultat] = fin
      // Les outils directs d'Autowin ont déjà leur carte dans la réponse.
      if (type === 'mcp_tool_call' && cartes > 0) {
        cartes--
        continue
      }
      ajouterAction(type ? OUTILS[type.toLowerCase()]! : 'PowerShell', resultat!, commande)
    }
    ranger(texte.slice(debut))
  }
  lire(message.reasoning ?? '', false)
  lire(message.lookDecode, true)
  return {
    reasoning: pensees.join('\n\n'),
    lookDecode: observations.join('\n\n'),
    actionsLog: bornerJournalDActions(actions)
  }
}
