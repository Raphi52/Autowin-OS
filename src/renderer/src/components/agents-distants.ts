export interface AgentDistant {
  id: string
  nom: string
  url: string
}

// Accès publics des services. L'identité et l'activité restent celles du site ouvert.
// https://help.openai.com/en/articles/20001530-getting-started-with-your-dot
// https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan
export const services: AgentDistant[] = [
  { id: 'dot', nom: 'Dot', url: 'https://chatgpt.com/dots' },
  { id: 'codex', nom: 'Codex Cloud', url: 'https://chatgpt.com/codex' }
]
export const cleAgents = 'autowin-agents-distants.v1'

/** Enregistrer l'adresse stable de l'agent, sans paramètres de connexion. */
export function adresseAgent(texte: string): string | null {
  if (!/^https:\/\//i.test(texte) || /[?#\\\s]/.test(texte) || !URL.canParse(texte)) return null
  const url = new URL(texte)
  return url.username || url.password ? null : url.href
}

export function lireAgents(): AgentDistant[] | null {
  try {
    const contenu: unknown = JSON.parse(localStorage.getItem(cleAgents) ?? '[]')
    if (!Array.isArray(contenu)) return null
    const ids = new Set<string>()
    const agents: AgentDistant[] = []
    for (const a of contenu) {
      if (
        typeof a?.id !== 'string' ||
        !/^[a-f0-9-]{36}$/.test(a.id) ||
        ids.has(a.id) ||
        typeof a.nom !== 'string' ||
        !a.nom.trim() ||
        a.nom.length > 64 ||
        typeof a.url !== 'string' ||
        adresseAgent(a.url) !== a.url
      )
        return null
      ids.add(a.id)
      agents.push({ id: a.id, nom: a.nom, url: a.url })
    }
    return agents
  } catch {
    // Stockage inaccessible ou JSON illisible : ne pas écraser la liste.
    return null
  }
}

export function filAgent(agent: AgentDistant): string {
  return 'agent-distant-' + agent.id
}
