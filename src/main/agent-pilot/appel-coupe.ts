// Un appel fini sur un compte vide pendant que l'app était fermée : ce que la suite du tour doit savoir et
// ne pas refaire. En direct, le fil du tour porte tout cela ; après un redémarrage il ne reste que le
// journal, et la session du compte vide n'est pas reprise ailleurs.
import { cleAppelNatif } from '../chat/chat-mcp'
import { motsUtilisateur } from '../chat/chat-turn-messages'
import type { CommandResult } from '../commands/commands'
import type { CommandSpec } from '../commands/types'
import { masquerSortie } from '../providers/sortie-masquee'
import type { AppelCoupe, Attachment } from '../providers/types'
import { resultatEnTexte } from '../skills/skill-node-mcp'
import { estUneLectureDuCatalogue, noterLAppel } from './appels-natifs'
import type { EtatDuTour } from './etat-du-tour'
import type { PilotEventVariant } from './evenements'

/** Une commande de l'app lancée par ce tour avant la coupure. */
export interface CommandeDuTour {
  actionId: string
  name: string
  args: Record<string, unknown>
  /** Absente : l'app s'est arrêtée avant son résultat. */
  issue?: { ok: boolean; data?: unknown }
}

/** L'appel coupé, et ce que le tour avait déjà dit, fait et reçu. */
export interface TourCoupe extends AppelCoupe {
  /** Tout ce que l'appel coupé avait écrit, affiché ou non. */
  texte: string
  /** Le texte des réponses précédentes du tour : il reste affiché. */
  dejaDit: string
  commandes: readonly CommandeDuTour[]
  /** Ce que l'utilisateur a ajouté pendant le tour. */
  consignes: readonly string[]
  /** Les captures des commandes, puis les pièces des consignes : la plus récente en dernier. */
  pieces?: Attachment[]
}

const COMMANDES_CITEES = 40
const ARGUMENTS_CITES = 600
const RESULTAT_CITE = 4_000

const borner = (texte: string, max: number): string =>
  texte.length > max ? `${texte.slice(0, max)}…` : texte

function ligneDeCommande({ name, args, issue }: CommandeDuTour): string {
  const appel = `${name} ${borner(JSON.stringify(args), ARGUMENTS_CITES)}`
  if (!issue)
    return `${appel} → issue inconnue, l'app s'est arrêtée pendant : vérifie avant de refaire`
  return `${appel} → ${issue.ok ? '' : 'ERREUR '}${borner(resultatEnTexte(issue.data), RESULTAT_CITE)}`
}

/** Remet dans le fil du tour ce que le redémarrage en a effacé. */
export function rappelDuTourCoupe(coupe: TourCoupe): string[] {
  const { dejaDit, commandes, consignes } = masquerSortie({
    dejaDit: coupe.dejaDit,
    commandes: coupe.commandes,
    consignes: coupe.consignes
  })
  return [
    ...(dejaDit ? [`TU AS ÉMIS: ${dejaDit}`] : []),
    ...(commandes.length
      ? [
          'RÉSULTATS des commandes déjà exécutées dans ce tour, à ne pas refaire :\n' +
            commandes.slice(-COMMANDES_CITEES).map(ligneDeCommande).join('\n')
        ]
      : []),
    ...consignes.map(
      (texte) =>
        `UTILISATEUR (DIRECTIVE INJECTÉE EN COURS DE TOUR — PRIORITAIRE): ${motsUtilisateur(texte)}`
    )
  ]
}

/**
 * UNE COMMANDE DÉJÀ FAITE NE L'EST PAS DEUX FOIS. Le nouveau modèle repart de la demande : il peut redemander
 * telle quelle une commande que l'appel coupé avait jouée. L'app lui ressert alors son résultat, une fois. Il
 * peut insister : une vérification relancée après une correction doit vraiment tourner. Une lecture, elle,
 * passe toujours, l'état a pu changer.
 */
export function reprendreLesCommandes(
  coupe: TourCoupe,
  tour: {
    etat: EtatDuTour
    catalogue: readonly CommandSpec[]
    iteration: number
    emit: (e: PilotEventVariant) => void
  }
): (nom: string, args: Record<string, unknown>) => CommandResult | undefined {
  const { etat, catalogue, iteration, emit } = tour
  const acquittees = new Map<string, NonNullable<CommandeDuTour['issue']>>()
  const numero = new RegExp(`^natif:${iteration}:(\\d+)$`)
  for (const { actionId, name, args, issue } of coupe.commandes) {
    noterLAppel(etat, name, args, catalogue)
    if (name === 'orchestrate') etat.orchestrationIssued = true
    // Le fil range chaque commande sous son numéro : repartir de zéro écraserait celles d'avant la coupure.
    const rang = numero.exec(actionId)?.[1]
    if (rang) etat.appelNatifIndex = Math.max(etat.appelNatifIndex, Number(rang) + 1)
    if (!issue || estUneLectureDuCatalogue(name, catalogue)) continue
    const cle = cleAppelNatif(name, args)
    acquittees.set(cle, issue)
    etat.executesParCanalNatif.add(cle)
  }
  return (nom, args) => {
    const cle = cleAppelNatif(nom, args)
    const issue = acquittees.get(cle)
    if (!issue) return undefined
    acquittees.delete(cle)
    emit({
      kind: 'provider-status',
      iteration,
      text: `${nom} : déjà exécutée avant le redémarrage, non rejouée`
    })
    const texte =
      'DÉJÀ EXÉCUTÉE dans ce tour, avant la coupure : rien n’a été relancé. Rappelle-la seulement si elle ' +
      `doit vraiment être refaite. Son résultat d’alors : ${resultatEnTexte(issue.data)}`
    return issue.ok ? { ok: true, data: texte } : { ok: false, error: texte }
  }
}
