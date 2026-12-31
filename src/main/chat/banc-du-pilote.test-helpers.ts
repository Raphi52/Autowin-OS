/**
 * LE VRAI PILOTE, modèle et commandes simulés : un test dit ce que le modèle répond à chaque appel, et
 * juge ce que l'app lui renvoie ensuite. C'est cet envoi, pas le code du pilote, qui dit si une garde a
 * mordu.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished, vi } from 'vitest'
import { AgentPilot, type PilotEvent } from '../agent-pilot/agent-pilot'
import { configureAutowinAppDataBase } from '../app/app-data'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { attendreFichier } from '../gel/ecriture-hors-fil'

// Photographier le dépôt avant et après chaque appel lance git : lent, et hors de ce que le banc juge.
vi.mock('../activity/trace-workspace-mutation', async (importer) => ({
  ...(await importer<typeof import('../activity/trace-workspace-mutation')>()),
  captureMutationTraceBase: async () => undefined
}))

/** Ce que le modèle rend pendant un appel : un signe d'outil natif, ou du texte. */
export type Etape = { status: string; statusTarget?: string } | { texte: string }

type Morceau = { delta: string; status?: string; statusTarget?: string }

/** Une boucle folle s'arrête sur une erreur lisible, pas sur la mémoire du poste. */
const APPELS_MAX = 60

interface TourJoue {
  /** Ce que l'app a envoyé au modèle, appel par appel. */
  envois: string[]
  systemes: string[]
  evenements: PilotEvent[]
  /** Le message d'erreur rendu à l'appelant, vide si le tour a conclu. */
  erreur: string
  /** Le nom des commandes exécutées. */
  commandes(): unknown[]
}

export async function jouerLePilote({
  demande,
  appels,
  ensuite = () => [{ texte: 'Fini.' }],
  ...reglage
}: {
  demande: string
  /** Les réponses du modèle, appel par appel. */
  appels: Etape[][]
  /** La réponse quand la liste est épuisée. */
  ensuite?: (appel: number) => Etape[]
  /** Le cap du tour ; `undefined` écrit en clair laisse celui de l'app. */
  cap?: number
}): Promise<TourJoue> {
  const cap = 'cap' in reglage ? reglage.cap : 4
  const racine = mkdtempSync(join(tmpdir(), 'autowin-banc-du-pilote-'))
  // Le pilote inscrit ses échecs dans un registre qui survit sur le disque.
  configureAutowinAppDataBase(racine)
  onTestFinished(async () => {
    // Une écriture de fond peut finir après le tour : effacer le dossier sous elle échouerait par hasard.
    await attendreFichier()
    configureAutowinAppDataBase(undefined)
    supprimerArbre(racine)
  })
  const restants = [...appels]
  const envois: string[] = []
  const systemes: string[] = []
  const evenements: PilotEvent[] = []
  const exec = vi.fn(async (..._appel: unknown[]) => ({ ok: true, data: {} }))
  const send = async (
    _fournisseur: string,
    messages: Array<{ content: string }>,
    options: { system?: string },
    onChunk?: (morceau: Morceau) => void
  ): Promise<{ text: string; provider: string }> => {
    envois.push(messages.map((m) => m.content).join('\n'))
    systemes.push(options.system ?? '')
    if (envois.length > APPELS_MAX) throw new Error('le tour simulé ne s’arrête pas')
    let text = ''
    for (const etape of restants.shift() ?? ensuite(envois.length)) {
      if ('texte' in etape) text += etape.texte
      onChunk?.('texte' in etape ? { delta: etape.texte } : { delta: '', ...etape })
    }
    return { text, provider: 'claude' }
  }
  const registry = {
    send,
    describePrompt: () => ({ provider: 'claude', transport: 'test', messages: [], options: {} })
  }
  const roles = { getBinding: () => ({ provider: 'claude', model: 'modele-test' }) }
  const bus = {
    catalog: () => ['ask', 'read_file'].map((name) => ({ name, args: {}, description: name })),
    snapshotForPrompt: async () => ({}),
    exec
  }
  const arguments_ = [undefined, cap, 'conv-banc', ...Array(10).fill(undefined), true] as never[]
  let erreur = ''
  await new AgentPilot(registry as never, roles as never, bus as never)
    .chat([{ role: 'user', content: demande }], (e) => evenements.push(e), ...arguments_)
    .catch((cause: Error) => void (erreur = cause.message))
  return {
    envois,
    systemes,
    evenements,
    erreur,
    commandes: () => exec.mock.calls.map((appel) => appel[0])
  }
}
