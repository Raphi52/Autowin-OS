import { randomUUID } from 'node:crypto'
import type { CostSink } from '../dashboards/cost'
import { noterAppelCourt, signalerPanneAppelCourt } from '../orchestration/petites-taches-trace'
import type { ProviderRegistry } from '../providers/registry'
import type { RoleModelConfig } from '../profil/roles'
import {
  extraireCode,
  type DemandeUiGenerative,
  type IssueUiGenerative
} from '../../shared/ui-generative'

/**
 * UI GÉNÉRATIVE — le moteur : une demande entre, UNE page React sort, morceau par morceau.
 *
 * L'appel part sur le modèle des petites tâches (réglage du Routeur) : une page doit arriver vite,
 * et ce modèle se change sans toucher au code. Aucun outil : le modèle n'écrit que la page.
 *
 * La page est un composant React, compilé et affiché dans une page isolée de l'app
 * (`page-react.html` : sans réseau, sans accès à l'app) PENDANT qu'il s'écrit. La consigne fixe
 * donc l'ordre du code : les sections dans l'ordre d'affichage, chacune autonome, puis `App`. Chaque
 * section apparaît dès qu'elle est complète (`src/renderer/scene-3d/compiler-jsx.mjs`).
 */

const CLOTURE = '```'

export const SYSTEME_UI_GENERATIVE = [
  "Tu écris UNE page en React qui répond à la demande de l'utilisateur. Elle s'affiche dans une vue d'Autowin OS, dans un cadre isolé, PENDANT que tu l'écris : chaque section apparaît dès que son code est complet.",
  '',
  `Forme de ta réponse : SEULEMENT le code, dans un unique bloc ${CLOTURE}jsx, sans aucun texte avant ni après.`,
  '',
  'Le code :',
  '- JSX et composants fonctions React 19. React et ses hooks sont déjà là (useState, useEffect, useMemo, useRef, useCallback, useReducer, Fragment) : AUCUN import, aucun export ;',
  "- dans l'ORDRE d'affichage, un composant par partie de la page, nommé Section… (SectionEntete, SectionChiffres, SectionDetail…) : sans props, autonome (ses données et son état dedans). Commence par une section courte, pour que la page apparaisse vite ;",
  "- un petit composant utilitaire (sans le préfixe Section) se déclare AVANT la première section qui s'en sert ;",
  "- en DERNIER : function App() { return <>…les sections dans l'ordre…</> } ;",
  '- chaque déclaration de premier niveau commence en colonne 0 ;',
  "- fond transparent (n'en peins pas) ; couleurs du thème par variables CSS : var(--text), var(--text-dim), var(--line), var(--gold-clair), var(--gold-doux), var(--ok), var(--warn), var(--err) ;",
  '- classes déjà disponibles (className) : aw-kicker (surtitre), aw-chiffre (chiffre clé), aw-discret (texte atténué), aw-chip (valeur en puce), aw-ok, aw-ko, aw-attention (statuts), aw-grille (colonnes fluides), et <hr className="aw-filet" /> entre deux sections ;',
  '- styles par style={{…}}, ou une balise <style> rendue par une section ;',
  "- graphique : dans un useEffect, autowin.graphique(ref.current, {type: 'barres'|'lignes'|'aires'|'secteurs'|'points', titre, categories, valeurs, unite}) dessine axes, légende et survol ;",
  '- largeur fluide (100 %), corps de texte 14px, mise en page soignée et dense ;',
  '- aucun réseau (ni fetch ni image par adresse) : dessine en SVG ; ni alert, ni confirm, ni prompt.',
  '',
  'Navigation : chaque élément qui mène à une page suivante (voir le détail, ouvrir, comparer, filtrer…) est un lien <a href="#autowin-prompt">libellé</a>. Au clic, son libellé devient la demande de la page suivante : écris des libellés explicites et autonomes (« Détail de la commande 1042 », jamais « Voir »). Pour une demande composée par la page (un formulaire), appelle autowin.remplirSaisie(texte) dans le gestionnaire du clic.'
].join('\n')

/** Le message envoyé au modèle : le chemin parcouru, la page d'où part le clic, puis la demande. */
export function messageDeLaDemande(d: DemandeUiGenerative): string {
  const parties: string[] = []
  if (d.chemin?.length) {
    parties.push(
      `Pages déjà vues, dans l'ordre :\n${d.chemin.map((c, i) => `${i + 1}. ${c}`).join('\n')}`
    )
  }
  if (d.pagePrecedente) {
    parties.push(
      `Le code de la page affichée, d'où vient le clic :\n${CLOTURE}jsx\n${d.pagePrecedente}\n${CLOTURE}`
    )
    parties.push(`Clic de l'utilisateur : ${d.demande}\nÉcris la page suivante.`)
  } else {
    parties.push(`Demande : ${d.demande}`)
  }
  return parties.join('\n\n')
}

export interface DependancesUiGenerative {
  registry: Pick<ProviderRegistry, 'send'>
  roles: Pick<RoleModelConfig, 'bindingDesPetitesTaches'>
  cost: CostSink
}

/** Une panne n'est jamais avalée : elle est nommée au journal ET rendue à la vue, qui l'affiche. */
export async function genererPageUi(
  deps: DependancesUiGenerative,
  demande: DemandeUiGenerative,
  /** Chaque morceau de la réponse, dans l'ordre : la vue affiche la page pendant qu'elle s'écrit. */
  surMorceau?: (texte: string) => void
): Promise<IssueUiGenerative> {
  const binding = deps.roles.bindingDesPetitesTaches()
  // L'aperçu en direct quand le modèle le donne (Claude ne rend sinon sa réponse qu'en bloc, à la
  // fin) ; sinon la réponse elle-même, si elle arrive déjà morceau par morceau. Jamais les deux :
  // la page serait écrite deux fois.
  let apercuRecu = false
  const relayer = surMorceau
    ? (morceau: { delta: string; apercu?: string }): void => {
        if (morceau.apercu) {
          apercuRecu = true
          surMorceau(morceau.apercu)
        } else if (morceau.delta && !apercuRecu) {
          surMorceau(morceau.delta)
        }
      }
    : undefined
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
        requestId: randomUUID(),
        ...(relayer ? { texteEnDirect: true } : {})
      },
      relayer
    )
  } catch (erreur) {
    signalerPanneAppelCourt('uiGenerative', erreur)
    return { ok: false, erreur: erreur instanceof Error ? erreur.message : String(erreur) }
  }
  const code = extraireCode(reponse.text ?? '')
  noterAppelCourt(deps.cost, { appel: 'uiGenerative', binding, res: reponse, issue: code })
  if (!code) return { ok: false, erreur: 'Le modèle a rendu une page vide.' }
  return { ok: true, code, modele: reponse.model ?? binding.model ?? binding.provider }
}
