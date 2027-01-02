import type { Conv } from './chat-view-types'
import { sousAgentsDuFilNeuf } from './modele-sous-agents-memorise'
import type { EtapeAffichee, QueteAffichee } from './quetes-du-poste'
import { EVENEMENT_PREFILL } from './relais-prefill'

/**
 * Le message du fil neuf. Il reste en français quelle que soit la langue de l'app : c'est une consigne
 * pour l'agent. Le fil d'origine y est nommé, car un fil neuf ne sait rien de ce qui a déjà été fait.
 */
export function messageDeLaQuete(
  quete: Pick<QueteAffichee, 'titre' | 'conversationId'>,
  etapes: readonly Pick<EtapeAffichee, 'titre' | 'texte'>[]
): string {
  const textes = etapes.map((e) => e.texte ?? e.titre)
  const travail =
    textes.length === 1
      ? textes[0]
      : `Termine « ${quete.titre} ». Il reste :\n${textes.map((texte) => `- ${texte}`).join('\n')}`
  return (
    `${travail}\n\nC'est la suite de « ${quete.titre} », commencée dans ${quete.conversationId} : ` +
    `relis ce fil avant de commencer, pour ne pas refaire ce qui est fait. ` +
    `Prouve le résultat par une vérification rejouée.`
  )
}

/**
 * Ouvre un fil neuf et y envoie le travail : le clic EST la validation. Le fil naît dans le dossier du
 * fil d'origine, jamais dans sa copie de travail, qui disparaît avec lui. Rend l'identifiant du fil.
 */
export async function lancerDansUnFilNeuf(
  quete: Pick<QueteAffichee, 'titre' | 'conversationId'>,
  etapes: readonly Pick<EtapeAffichee, 'titre' | 'texte'>[],
  fils: readonly Conv[]
): Promise<string> {
  const origine = fils.find((f) => f.id === quete.conversationId)
  const provider = origine?.provider ?? (await window.api.roles()).orchestrator?.provider
  if (!provider) throw new Error('aucun modèle IA réglé')
  const projectPath = origine?.copieDuFil?.depot ?? origine?.projectPath
  const fil = await window.api.conversationsCreate({
    title: (etapes.length === 1 ? etapes[0].titre : quete.titre).slice(0, 80),
    category: provider,
    provider,
    ...(projectPath ? { projectPath } : {}),
    ...(await sousAgentsDuFilNeuf())
  })
  window.dispatchEvent(
    new CustomEvent(EVENEMENT_PREFILL, {
      detail: { conversationId: fil.id, prompt: messageDeLaQuete(quete, etapes), send: true }
    })
  )
  return fil.id
}
