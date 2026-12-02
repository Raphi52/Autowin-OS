import { randomUUID } from 'node:crypto'
import type { CostSink } from '../dashboards/cost'
import { noterAppelCourt, signalerPanneAppelCourt } from '../orchestration/petites-taches-trace'
import type { ProviderRegistry } from '../providers/registry'
import type { RoleModelConfig } from '../profil/roles'
import type { DemandeUiGenerative, IssueUiGenerative } from '../../shared/ui-generative'

/**
 * UI GÉNÉRATIVE — le moteur : une demande entre, UNE page HTML sort.
 *
 * L'appel part sur le modèle des petites tâches (réglage du Routeur) : une page doit arriver vite,
 * et ce modèle se change sans toucher au code. Aucun outil : le modèle n'écrit que la page.
 *
 * La page s'affiche dans le même cadre isolé qu'un bloc ```html-interactif du chat (sans réseau, sans
 * accès à l'app) : la consigne lui donne donc les mêmes règles, et le même lien `#autowin-prompt`,
 * dont le libellé devient ici la demande de la page suivante.
 */

export const SYSTEME_UI_GENERATIVE = `Tu écris UNE page HTML qui répond à la demande de l'utilisateur. Elle s'affiche dans une vue d'Autowin OS, dans un cadre isolé.

Forme de ta réponse : SEULEMENT le code de la page, dans un unique bloc \`\`\`html, sans aucun texte avant ni après.

La page :
- autonome : HTML, CSS et JavaScript en ligne ; aucune ressource externe (ni script, ni police, ni image par adresse) : le cadre n'a pas de réseau. Dessine en SVG ou en <canvas> ;
- fond transparent (n'en peins pas) ; couleurs du thème par variables CSS : var(--text), var(--text-dim), var(--line), var(--gold-clair), var(--gold-doux), var(--ok), var(--warn), var(--err) ;
- classes déjà disponibles : aw-kicker (surtitre), aw-chiffre (chiffre clé), aw-discret (texte atténué), aw-chip (valeur en puce), aw-ok, aw-ko, aw-attention (statuts), aw-grille (colonnes fluides), et <hr class="aw-filet"> entre deux sections ;
- graphique : autowin.graphique('#zone', {type: 'barres'|'lignes'|'aires'|'secteurs'|'points', titre, categories, valeurs, unite}) dessine axes, légende et survol ;
- largeur fluide (100 %), corps de texte 14px, mise en page soignée et dense ;
- ni alert, ni confirm, ni prompt.

Navigation : chaque élément qui mène à une page suivante (voir le détail, ouvrir, comparer, filtrer…) est un lien <a href="#autowin-prompt">libellé</a>. Au clic, son libellé devient la demande de la page suivante : écris des libellés explicites et autonomes (« Détail de la commande 1042 », jamais « Voir »). Pour une demande composée par la page (un formulaire), appelle autowin.remplirSaisie(texte) dans le gestionnaire du clic.`

/** Le message envoyé au modèle : le chemin parcouru, la page d'où part le clic, puis la demande. */
export function messageDeLaDemande(d: DemandeUiGenerative): string {
  const parties: string[] = []
  if (d.chemin?.length) {
    parties.push(
      `Pages déjà vues, dans l'ordre :\n${d.chemin.map((c, i) => `${i + 1}. ${c}`).join('\n')}`
    )
  }
  if (d.pagePrecedente) {
    parties.push(`La page affichée, d'où vient le clic :\n\`\`\`html\n${d.pagePrecedente}\n\`\`\``)
    parties.push(`Clic de l'utilisateur : ${d.demande}\nÉcris la page suivante.`)
  } else {
    parties.push(`Demande : ${d.demande}`)
  }
  return parties.join('\n\n')
}

/**
 * Le HTML de la réponse : le contenu du bloc ```html. Une réponse coupée avant la clôture du bloc
 * garde ce qui est arrivé ; une réponse sans bloc est prise telle quelle.
 */
export function extraireHtml(texte: string): string {
  const bloc = /```(?:html)?[^\n]*\n([\s\S]*?)(?:```|$)/i.exec(texte)
  return (bloc ? bloc[1] : texte).trim()
}

export interface DependancesUiGenerative {
  registry: Pick<ProviderRegistry, 'send'>
  roles: Pick<RoleModelConfig, 'bindingDesPetitesTaches'>
  cost: CostSink
}

/** Une panne n'est jamais avalée : elle est nommée au journal ET rendue à la vue, qui l'affiche. */
export async function genererPageUi(
  deps: DependancesUiGenerative,
  demande: DemandeUiGenerative
): Promise<IssueUiGenerative> {
  const binding = deps.roles.bindingDesPetitesTaches()
  let reponse
  try {
    reponse = await deps.registry.send(
      binding.provider,
      [{ role: 'user', content: messageDeLaDemande(demande) }],
      {
        system: SYSTEME_UI_GENERATIVE,
        systemBlocks: [{ name: 'uiGenerative', chars: SYSTEME_UI_GENERATIVE.length }],
        model: binding.model,
        reasoningEffort: binding.reasoningEffort,
        toolProfile: 'sans-outil',
        requestId: randomUUID()
      }
    )
  } catch (erreur) {
    signalerPanneAppelCourt('uiGenerative', erreur)
    return { ok: false, erreur: erreur instanceof Error ? erreur.message : String(erreur) }
  }
  const html = extraireHtml(reponse.text ?? '')
  noterAppelCourt(deps.cost, { appel: 'uiGenerative', binding, res: reponse, issue: html })
  if (!html) return { ok: false, erreur: 'Le modèle a rendu une page vide.' }
  return { ok: true, html, modele: reponse.model ?? binding.model ?? binding.provider }
}
