import type { Langue } from '../../../shared/langue'
import type { Conv } from './chat-view-types'
import { groupeDe } from './conversation-groups'
import { recenceUtilisateur, type ConversationSearchHit } from './conversation-search'
import { estNonVue, type ConversationsVues } from './conversation-seen'
import { signauxDuFil } from './lots-dans-la-liste'
import { cleEtatConversation } from './chat-view-model'

export type ProjetDuVolet = ReturnType<typeof groupeDe> & { aTraiter: number; total: number }
export type CibleVolet = 'tous' | 'en-cours' | 'classement' | ProjetDuVolet
export type SectionVolet = 'traiter' | 'actif' | 'termine'

type Contexte = {
  dossierParDefaut: string
  langue: Langue
  convStatusFilter: 'actives' | 'inactives' | 'toutes'
  conversationDateOrder: 'asc' | 'desc'
  activeId: string | null
  conversationsVues: ConversationsVues
  busyConversations: ReadonlySet<string>
  chefsActifs: ReadonlySet<string>
  chefsEnQuestion: ReadonlySet<string>
  lotsSousOnglets: ReadonlySet<string>
}

type FilDuVolet = {
  conversation: Conv
  projet: ProjetDuVolet
  section: SectionVolet
  snippet?: string
}

export interface IndexVolet {
  aTraiter: number
  enCours: number
  projets: ProjetDuVolet[]
  fils: ReadonlyMap<string, FilDuVolet>
  visibles: FilDuVolet[]
}

/** La cloche et les pastilles partent des fils, avant le raccourci « Récent » et la recherche.
 * Les lots ont un seul représentant, même si on peut les retrouver par leur numéro. */
export function indexDuVolet(convs: readonly Conv[], ctx: Contexte): IndexVolet {
  const projets = new Map<string, ProjetDuVolet>()
  const fils = new Map<string, FilDuVolet>()
  const visibles: FilDuVolet[] = []
  let aTraiter = 0
  let enCours = 0
  for (const c of convs) {
    if (
      ctx.convStatusFilter !== 'toutes' &&
      !!c.inactive !== (ctx.convStatusFilter === 'inactives')
    )
      continue
    const groupe = groupeDe(c, ctx.dossierParDefaut, ctx.langue)
    const projet = projets.get(groupe.key) ?? { ...groupe, aTraiter: 0, total: 0 }
    const etat = ctx.chefsEnQuestion.has(c.id)
      ? 'asking'
      : cleEtatConversation(
          signauxDuFil(
            c,
            ctx.busyConversations.has(c.id) || ctx.chefsActifs.has(c.id),
            c.id !== ctx.activeId && estNonVue(c, ctx.conversationsVues)
          )
        )
    const section: SectionVolet =
      etat === 'running'
        ? 'actif'
        : ['asking', 'failed', 'interrupted', 'unread', 'waiting'].includes(etat)
          ? 'traiter'
          : 'termine'
    const fil = { conversation: c, projet, section }
    fils.set(c.id, fil)
    if (ctx.lotsSousOnglets.has(c.id)) continue
    projets.set(groupe.key, projet)
    visibles.push(fil)
    projet.total++
    if (section === 'traiter') {
      projet.aTraiter++
      aTraiter++
    }
    if (section === 'actif') enCours++
  }
  const sens = ctx.conversationDateOrder === 'asc' ? 1 : -1
  visibles.sort(
    (a, b) => sens * (recenceUtilisateur(a.conversation) - recenceUtilisateur(b.conversation))
  )
  return {
    aTraiter,
    enCours,
    projets: [...projets.values()].sort((a, b) => a.label.localeCompare(b.label, ctx.langue)),
    fils,
    visibles
  }
}

export function sectionsDuVolet(
  index: IndexVolet,
  cible: CibleVolet,
  recherche: readonly ConversationSearchHit<Conv>[] | null
): Record<SectionVolet, FilDuVolet[]> {
  const sections: Record<SectionVolet, FilDuVolet[]> = { traiter: [], actif: [], termine: [] }
  const candidats = recherche
    ? recherche.flatMap(({ conversation, snippet }) => {
        const fil = index.fils.get(conversation.id)
        return fil ? [{ ...fil, snippet }] : []
      })
    : index.visibles
  for (const fil of candidats) {
    if (typeof cible === 'object' && fil.projet.key !== cible.key) continue
    if (cible === 'en-cours' && fil.section !== 'actif') continue
    sections[fil.section].push(fil)
  }
  return sections
}
