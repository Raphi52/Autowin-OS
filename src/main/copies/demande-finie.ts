import { existsSync } from 'node:fs'
import { messageDeCommit } from '../chat/chat-turn-publication'
import { estUneRepriseAutomatique } from '../chat/relance-taches-de-fond'
import { lireLaBaseDuFil, refDeDemandeFinie } from '../git/photo-du-code'
import { arbreDeLaCopie } from '../orchestration/garder-un-essai'
import { lireLangueReglee } from '../profil/langue-reglage'
import { defaultGitRunner, type GitRunner } from '../runs/run-autoclose'

/** Même budget que la photo du début de tour, prise en même temps : jamais bloquant. */
const DELAI_MAX_MS = 5_000

const AUTEUR = {
  GIT_AUTHOR_NAME: 'Autowin',
  GIT_AUTHOR_EMAIL: 'autowin@localhost',
  GIT_COMMITTER_NAME: 'Autowin',
  GIT_COMMITTER_EMAIL: 'autowin@localhost'
}

interface MessageDuFil {
  role: string
  content: string
  turnId?: string
  status?: string
}

interface Entree {
  copie: string | undefined
  conversationId: string
  /** Les messages du fil AVANT ce tour. */
  messages: readonly MessageDuFil[]
  /** Le texte qui lance ce tour. */
  demande: string | undefined
  /** Repris après un redémarrage : la copie porte déjà une partie de son travail. */
  tourRepris: boolean
  runGit?: GitRunner
  delaiMaxMs?: number
}

/**
 * L'ÉTAT DE LA COPIE À LA FIN DE LA DERNIÈRE DEMANDE FINIE, noté quand la suivante commence : si celle-ci est refusée,
 * la porte sait encore faire entrer la première seule. C'est un commit hors de la branche, posé sur la base du fil :
 * une base qui avance ensuite le périme sans ménage. Rend l'état valable pour ce tour, ou rien.
 *
 * Un tour coupé laisse un travail à moitié écrit, et une reprise lancée par l'app continue la même demande : ni l'un
 * ni l'autre ne finit une demande, l'état noté avant eux reste. Une panne ou un délai dépassé ne retient pas le tour.
 */
export async function noterLaDemandeFinie(entree: Entree): Promise<string | undefined> {
  const { copie, delaiMaxMs = DELAI_MAX_MS } = entree
  if (!copie || !existsSync(copie)) return undefined
  // Passé le délai, le tour écrit déjà : ce qui serait lu alors ne serait plus l'état fini.
  let tropTard = false
  let minuteur: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      noter(entree, copie, () => tropTard),
      new Promise<undefined>((rendre) => {
        minuteur = setTimeout(() => {
          tropTard = true
          rendre(undefined)
        }, delaiMaxMs)
      })
    ])
  } catch (erreur) {
    console.warn('[demande finie] état non noté :', erreur)
    return undefined
  } finally {
    clearTimeout(minuteur)
  }
}

async function noter(
  { conversationId, messages, demande, tourRepris, runGit }: Entree,
  copie: string,
  tropTard: () => boolean
): Promise<string | undefined> {
  const ref = refDeDemandeFinie(conversationId)
  if (!ref) return undefined
  const git = runGit ?? (await defaultGitRunner())
  const base = await lireLaBaseDuFil({ dossier: copie, conversationId, runGit: git })
  if (!base) return undefined
  const [sha, parent, arbreNote] = (
    await git(['for-each-ref', '--format=%(objectname) %(parent) %(tree)', ref], copie)
  )
    .trim()
    .split(' ')
  const notee = sha && parent === base ? sha : undefined

  const dernier = messages.findLast((m) => m.role === 'assistant' && m.turnId)
  if (tourRepris || estUneRepriseAutomatique(demande) || dernier?.status !== 'completed')
    return notee

  const arbre = await arbreDeLaCopie(copie, git)
  if (notee && arbreNote === arbre) return notee
  const fichiers = (await git(['diff', '--name-only', '--no-renames', '-z', base, arbre], copie))
    .split('\0')
    .filter(Boolean)
  if (fichiers.length === 0) {
    if (sha && !tropTard()) await git(['update-ref', '-d', ref, sha], copie)
    return undefined
  }
  // Le titre du commit qui la fera entrer : sa demande et son compte rendu, pas ceux d'une réparation.
  const debut = messages.findLastIndex(
    (m) => m.role === 'user' && !estUneRepriseAutomatique(m.content)
  )
  const titre = messageDeCommit(
    conversationId,
    messages[debut]?.content ?? '',
    messages.slice(debut + 1).find((m) => m.role === 'assistant' && m.turnId)?.content,
    fichiers,
    lireLangueReglee(),
    copie
  )
  const etat = (
    await git(
      ['-c', 'commit.gpgsign=false', 'commit-tree', arbre, '-p', base, '-m', titre.trim()],
      copie,
      { env: AUTEUR }
    )
  ).trim()
  if (tropTard()) return undefined
  await git(['update-ref', ref, etat], copie)
  return etat
}
