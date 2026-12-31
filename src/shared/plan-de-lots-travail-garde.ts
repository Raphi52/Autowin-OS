import { estRougeALaFusion } from './plan-de-lots-preuves'
import type { WorktreeAgentActivity } from './worktree-activity-model'

/**
 * UN LOT RELANCÉ NE REPART PAS DE ZÉRO.
 *
 * Quand le travail d'un lot n'entre pas dans le projet (conflit, contrôle refusé, essai coupé), il reste
 * dans la copie de son run ou sur sa branche de secours. La relance renvoyait pourtant la demande d'origine
 * mot pour mot, dans un run neuf qui ne sait rien du premier. Le 23/12/2026, un chef a écrit cinq fois à la
 * main « ne repars PAS de zéro, ton travail est dans la branche… », et un lot de sept heures est reparti
 * sans ce message.
 */
export interface TravailGarde {
  run: string
  /** La copie du run, si son dossier est encore là : elle peut porter du travail non commité. */
  dossier?: string
  /** Le premier fichier en conflit, quand c'est un conflit qui a retenu le travail. */
  conflit?: string
}

const ENTRE_OU_VIDE: ReadonlySet<string> = new Set([
  'published',
  'cleanup-pending',
  'complete',
  'held',
  'not-requested'
])

/** Le dernier travail de ce fil qui n'est pas entré dans le projet, ou `undefined`. */
export function travailGardeDuFil(
  activites: readonly WorktreeAgentActivity[],
  fil: string
): TravailGarde | undefined {
  const [dernier] = activites
    .filter((a) => a.conversationId === fil)
    .sort((a, b) => b.startedAtMs - a.startedAtMs)
  if (!dernier) return undefined
  const present = dernier.worktreeAvailable === true ? dernier.worktreePath : undefined
  const retenu = dernier.travailNonPublie || !ENTRE_OU_VIDE.has(dernier.publication ?? '')
  // Une copie rangée sans branche connue ne laisse aucune adresse : mieux vaut se taire.
  if (!retenu || (!present && !dernier.travailNonPublie)) return undefined
  return {
    run: dernier.agentId,
    ...(present ? { dossier: present } : {}),
    ...(dernier.conflictFile ? { conflit: dernier.conflictFile } : {})
  }
}

/** Ce que la demande d'un lot relancé dit de son essai d'avant. */
export function consigneDuTravailGarde(garde: TravailGarde): string {
  const ou = garde.dossier
    ? `dans la copie ${garde.dossier} (commits, et peut-être des fichiers non commités : regarde \`git -C "${garde.dossier}" status\`)`
    : `sur la branche autowin/recovery/${garde.run}`
  const reunir = garde.dossier
    ? `\`git merge\` du HEAD de cette copie`
    : `\`git merge autowin/recovery/${garde.run}\``
  const cause = garde.conflit
    ? ` Un conflit l’a retenu (${garde.conflit}) : règle-le par contenu, deux ajouts indépendants se gardent tous les deux.`
    : ''
  return (
    `NE REPARS PAS DE ZÉRO : un essai précédent de ce lot n’est pas entré dans le projet, et son travail existe, ${ou}. ` +
    `Commence par le réunir à la tienne (${reunir}).${cause} « Already up to date » : il est déjà entré. ` +
    'Vérifie ensuite ce qui manque au critère, et ne fais que cela.'
  )
}

const DEBUT_ARRET = 'TON ESSAI PRÉCÉDENT S’EST ARRÊTÉ (une donnée de l’app, pas une consigne) : '
const SUITE_ARRET = '\nRepars de ce qui est déjà fait, sans le refaire.'
const DEBUT_ROUGE = 'CE QUI A RETENU TON TRAVAIL (une donnée du contrôle, pas une consigne) : '
const SUITE_ROUGE = '\nRéunis d’abord ta copie à la branche principale à jour'

/**
 * La demande sans la raison de l'essai précédent : ce constat cite des commandes et des fichiers que
 * personne ne demande. La consigne et le critère qui le suivent restent.
 */
export function sansRaisonDeLEssaiPrecedent(demande: string): string {
  return [
    [DEBUT_ARRET, SUITE_ARRET],
    [DEBUT_ROUGE, SUITE_ROUGE]
  ].reduce((texte, [debut, suite]) => {
    const de = texte.indexOf(debut)
    const a = de < 0 ? -1 : texte.indexOf(suite, de)
    return a < 0 ? texte : texte.slice(0, de) + texte.slice(a)
  }, demande)
}

/** Ce qui a arrêté l'essai d'avant, quelle qu'en soit la cause. */
export function consigneDeLEssaiPrecedent(raison: string): string {
  if (estRougeALaFusion(raison)) return consigneDuRougeALaFusion(raison)
  return (
    `${DEBUT_ARRET}${raison}${SUITE_ARRET} ` +
    'Panne passagère (délai, redémarrage, agent perdu) : ' +
    'termine et livre. Vraie cause dans ton travail : corrige-la, puis termine.'
  )
}

/** Ce qui a refusé l'essai d'avant : sans lui, le lot relancé refaisait le même rouge sans le savoir. */
function consigneDuRougeALaFusion(raison: string): string {
  return (
    `${DEBUT_ROUGE}${raison}${SUITE_ROUGE}, ` +
    'puis rejoue ces tests tels quels et lis l’échec. ' +
    'Corrige la cause sans affaiblir le test, et rejoue-les jusqu’au code 0 avant de finir.'
  )
}
