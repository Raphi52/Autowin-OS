import { commandeJouee } from '../../shared/chat-turn'
import { gesteDeLaLigne } from '../../shared/gestes-agent'
import type { Msg } from '../store/conversations'
import { referencesDesPiecesJointes } from '../store/pieces-jointes-orchestration'

/**
 * CE QU'UN TOUR A FAIT, EN COURT — le champ `fait` de `conversation_read`.
 *
 * Le texte d'une réponse ne nomme que les commandes en ÉCHEC (`flattenChatParts`, écrit pour
 * l'écran). Un agent qui relisait un fil ne voyait donc ni les commandes réussies, ni les fichiers
 * écrits, ni les tests, ni où ouvrir les images — alors que le message les porte tous. Mesuré le
 * 2026-12-17 : dans 49 tours de lecture sur 232, l'agent allait aussi fouiller les journaux du fil.
 */
export interface CeQuiAEteFait {
  /** « sql_query ×8 (1 échec), Bash ×60 » : commandes d'Autowin, puis gestes propres de l'agent. */
  commandes?: string
  /** Vide = rien d'écrit ; absent = inconnu, comme `Msg.fichiersEcrits`. */
  fichiersEcrits?: string[]
  /** « npm test → code 1, 0 » : la suite des codes dit le rouge puis le vert. */
  tests?: string[]
  /** Images et fichiers produits, avec leur chemin à ouvrir. */
  artefacts?: Array<{ name: string; chemin?: string; indisponible?: true }>
  /** Ce que la version courte laisse de côté, et comment le lire. */
  nonMontres?: string
}

/** Version courte : les plus récents seulement, car un tour peut porter 52 fichiers et 42 images. */
const FICHIERS_MAX = 12
const TESTS_MAX = 8
const ARTEFACTS_MAX = 8
const COMMANDE_DE_TEST_MAX = 200

type Issue = 'reussi' | 'echec' | 'interrompu'

function resumeDesCommandes(message: Msg): string {
  const comptes = new Map<string, Record<Issue, number>>()
  const noter = (nom: string, issue: Issue): void => {
    const compte = comptes.get(nom) ?? { reussi: 0, echec: 0, interrompu: 0 }
    compte[issue] += 1
    comptes.set(nom, compte)
  }
  for (const part of message.parts ?? []) {
    if (part.kind !== 'action') continue
    noter(part.name, part.interrupted ? 'interrompu' : part.ok === false ? 'echec' : 'reussi')
  }
  for (const ligne of message.actionsLog ?? []) {
    const geste = gesteDeLaLigne(ligne)
    // « PowerShell_2 » : le numéro ne fait que distinguer deux gestes simultanés du même outil.
    if (geste) noter(geste.nom.replace(/_\d+$/, ''), geste.ok ? 'reussi' : 'echec')
  }
  return [...comptes]
    .map(([nom, { reussi, echec, interrompu }]) => {
      const reserves = [
        ...(echec ? [`${echec} échec`] : []),
        ...(interrompu ? [`${interrompu} interrompu`] : [])
      ].join(', ')
      return `${nom} ×${reussi + echec + interrompu}${reserves ? ` (${reserves})` : ''}`
    })
    .join(', ')
}

function testsJoues(message: Msg): string[] {
  const codes = new Map<string, number[]>()
  for (const test of message.testsDuTerminal ?? []) {
    const commande = commandeJouee(test).slice(0, COMMANDE_DE_TEST_MAX)
    const suite = codes.get(commande) ?? []
    if (suite.at(-1) !== test.codeDeSortie) suite.push(test.codeDeSortie)
    codes.set(commande, suite)
  }
  return [...codes].map(([commande, suite]) => `${commande} → code ${suite.join(', ')}`)
}

/**
 * Le résumé d'un message, ou `undefined` quand il n'a rien lancé ni rien produit. `entier` lève les
 * plafonds : c'est la lecture d'UN message, vers laquelle `nonMontres` renvoie.
 */
export function ceQuiAEteFait(
  message: Msg,
  position: number,
  entier = false
): CeQuiAEteFait | undefined {
  const omis: string[] = []
  const garder = <T>(liste: readonly T[], plafond: number, nom: string): T[] => {
    if (entier || liste.length <= plafond) return [...liste]
    omis.push(`${liste.length - plafond} ${nom}(s)`)
    return liste.slice(-plafond)
  }
  const commandes = resumeDesCommandes(message)
  const fichiersEcrits =
    message.fichiersEcrits && garder(message.fichiersEcrits, FICHIERS_MAX, 'fichier')
  const tests = garder(testsJoues(message), TESTS_MAX, 'test')
  const produits = garder(
    (message.parts ?? []).flatMap((part) => (part.kind === 'artifact' ? [part.artifact] : [])),
    ARTEFACTS_MAX,
    'artefact'
  )
  // Même fonction que les pièces jointes de l'utilisateur : elle seule décide ce qui est lisible.
  const artefacts = referencesDesPiecesJointes({
    attachments: produits.map((artifact) => ({
      name: artifact.name,
      mimeType: artifact.mimeType,
      size: artifact.size,
      artifact
    }))
  }).map(({ name, chemin }) => (chemin ? { name, chemin } : { name, indisponible: true as const }))
  if (!commandes && !fichiersEcrits && !tests.length && !artefacts.length) return undefined
  return {
    ...(commandes ? { commandes } : {}),
    ...(fichiersEcrits ? { fichiersEcrits } : {}),
    ...(tests.length ? { tests } : {}),
    ...(artefacts.length ? { artefacts } : {}),
    ...(omis.length ? { nonMontres: `${omis.join(', ')} : relance avec message: ${position}` } : {})
  }
}
