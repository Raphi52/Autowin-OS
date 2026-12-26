import { createHash } from 'node:crypto'
import { lstat, readFile, readlink } from 'node:fs/promises'
import { join } from 'node:path'
import { formeDuChemin } from '../fichiers/meme-chemin'
import type { GitRunner, VerificationAvantPublication } from '../runs/run-autoclose'
import { sansJournal, type PasserUneEtape } from './passages-de-controle'
import { projetsTouches, type TypageAvantPublication } from './typage-avant-publication'

type Indisponible = Extract<VerificationAvantPublication, { statut: 'non-verifie' }>
type Controle = 'typage' | 'tests' | 'copie'
export interface TravailEnAttente {
  repo: string
  copie?: string
  /**
   * Le contenu du travail, jamais sa base : le contrôle redevient disponible parce qu'un autre fil
   * publie, donc la branche a presque toujours avancé. La reprise rejoue tout sur la nouvelle tête.
   */
  empreinte: string
  controle: Controle
}

/** Une réussite du même outil dans le même dépôt réveille une seule fois les travaux en attente.
 * La suppression précède l'appel, pour qu'un contrôle de la reprise ne la réveille pas elle-même. */
class ReprisesDePublication {
  readonly #attente = new Map<
    string,
    { travail: TravailEnAttente; lancer: () => void; expiration: ReturnType<typeof setTimeout> }
  >()

  /** `renoncer` : l'heure est passée sans que le contrôle réponde. Une demande annulée ne l'appelle pas. */
  attendre(
    fil: string,
    travail: TravailEnAttente,
    lancer: () => void,
    renoncer?: () => void
  ): void {
    this.annuler(fil)
    // L'expiration libère la demande en mémoire. Seul un événement peut la relancer.
    const expiration = setTimeout(() => {
      this.annuler(fil)
      renoncer?.()
    }, 60 * 60_000)
    expiration.unref?.()
    this.#attente.set(fil, { travail, lancer, expiration })
  }

  annuler(fil: string): void {
    clearTimeout(this.#attente.get(fil)?.expiration)
    this.#attente.delete(fil)
  }

  disponible(repo: string, controle: Controle): void {
    for (const [fil, { travail, lancer }] of [...this.#attente]) {
      if (travail.controle !== controle || formeDuChemin(travail.repo) !== formeDuChemin(repo))
        continue
      this.annuler(fil)
      lancer()
    }
  }
}

export const reprisesDePublication = new ReprisesDePublication()

/** Ce que des contrôles ont jugé : ce travail, posé sur cette tête de branche. */
export interface EtatJuge {
  /** Empreinte du seul contenu : c'est elle qu'une reprise doit retrouver, pas la tête. */
  contenu: string
  tete: string
}

export async function etatDuTravail(
  repo: string,
  fichiers: readonly string[],
  git: GitRunner
): Promise<EtatJuge> {
  const tete = (await git(['rev-parse', 'HEAD'], repo)).trim()
  return { tete, contenu: await empreinteDuContenu(repo, fichiers) }
}

/** Les chemins seuls ne distinguent pas deux modifications successives du même fichier. */
async function empreinteDuContenu(repo: string, fichiers: readonly string[]): Promise<string> {
  const hash = createHash('sha256')
  for (const fichier of [...fichiers].sort()) {
    const chemin = join(repo, fichier)
    hash.update(JSON.stringify(fichier))
    const stat = await lstat(chemin).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e
      return undefined
    })
    if (!stat) hash.update('absent')
    else {
      const octets = stat.isSymbolicLink() ? await readlink(chemin) : await readFile(chemin)
      hash.update(String(stat.mode)).update(createHash('sha256').update(octets).digest())
    }
  }
  return hash.digest('hex')
}

async function mesurer<T>(
  nom: string,
  lancer: () => Promise<T | undefined>
): Promise<T | Indisponible> {
  try {
    return (await lancer()) ?? { statut: 'non-verifie', raison: nom + ' indisponible' }
  } catch (e) {
    return {
      statut: 'non-verifie',
      raison: nom + ' impossible : ' + (e instanceof Error ? e.message : String(e))
    }
  }
}

/**
 * La cause AVANT la commande : celle-ci peut citer des dizaines de chemins, et tout affichage qui
 * coupe le refus perdait alors le nom du test rouge.
 */
const refusRouge = (constat: string, cause: string, commande: string): string =>
  `${constat} : ${cause} (${commande})`

export interface PreuvesDePublication {
  typage: TypageAvantPublication
  verification?: VerificationAvantPublication
  manque?: Controle
  refus?: string
}

/**
 * La passe de rattrapage doit demander les mêmes preuves que le premier passage.
 *
 * CE QUI PART EN ÉTANT NOMMÉ — choix de l'utilisateur, à ne pas resserrer sans lui : une suite rouge
 * en lot mais verte seule (2026-10-01), un rouge ou une erreur de typage déjà au dernier commit, un
 * rouge venu du travail d'un autre fil (2026-10-11). Rien de tout cela n'est dû à ce qui part. Les
 * bloquer, le 2026-12-15, a retenu un travail vérifié pour un test instable sans rapport.
 */
export async function controlerAvantPublication(
  repo: string,
  fichiers: readonly string[],
  typer: () => Promise<TypageAvantPublication | undefined>,
  verifier: () => Promise<VerificationAvantPublication | undefined>,
  /** Chronomètre chaque étape et rend un vert déjà obtenu sur exactement le même travail. */
  passer: PasserUneEtape = sansJournal
): Promise<PreuvesDePublication> {
  const projets = projetsTouches(fichiers)
  const { resultat: typage, reutilise: typageReutilise } = await passer('typage', () =>
    mesurer('Typage', typer)
  )
  if (typage.statut === 'echec') {
    return {
      typage,
      refus: refusRouge('typage rouge', typage.erreurs.slice(0, 3).join(' ; '), typage.commande)
    }
  }
  if (typage.statut === 'non-verifie')
    return {
      typage,
      manque: typage.copieIndisponible ? 'copie' : 'typage',
      refus: 'Typage non vérifié : ' + typage.raison
    }
  if (projets.some((p) => typage.statut !== 'vert' || !typage.projets.includes(p)))
    return { typage, manque: 'typage', refus: 'Typage incomplet pour ' + projets.join(', ') }
  // Un vert réutilisé ne dit pas que l'outil répond de nouveau : il ne réveille personne.
  if (typage.statut === 'vert' && !typageReutilise) reprisesDePublication.disponible(repo, 'typage')
  const { resultat: verification, reutilise: testsReutilises } = await passer('tests', () =>
    mesurer('Tests', verifier)
  )
  const bilan = { typage, verification }
  if (verification.statut === 'echec')
    return {
      ...bilan,
      refus: refusRouge(
        'tests rouges',
        verification.testsEnEchec.join(', ') || verification.detail,
        verification.commande
      )
    }
  if (verification.statut === 'non-verifie')
    return {
      ...bilan,
      manque: verification.copieIndisponible ? 'copie' : 'tests',
      refus: 'Tests non vérifiés : ' + verification.raison
    }
  // Sans objet = établi fichier par fichier par la vérification, jamais déduit d'un simple silence.
  if (
    verification.statut === 'sans-objet' &&
    fichiers.every((f) => /\.md$/iu.test(f) || verification.sansTest?.includes(f))
  )
    return bilan
  if (
    verification.statut !== 'vert' ||
    !(verification.testsJoues > 0 || verification.suiteDuProjet)
  )
    return { ...bilan, manque: 'tests', refus: 'Aucun test applicable n’a été joué.' }
  if (!testsReutilises) reprisesDePublication.disponible(repo, 'tests')
  return bilan
}
