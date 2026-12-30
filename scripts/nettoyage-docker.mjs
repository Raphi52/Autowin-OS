/**
 * REND LA PLACE DES FICHIERS EFFACÉS DANS DOCKER, SANS L'ARRÊTER (fstrim), et note chaque passage.
 *
 *   node scripts/nettoyage-docker.mjs                 une passe maintenant
 *   node scripts/nettoyage-docker.mjs --releve [n]    les n derniers passages (24 par défaut)
 *
 * Le disque des conteneurs est monté sans `discard` : Windows ne sait pas qu'un fichier y a été effacé.
 * Chaque base de test supprimée laisse donc sa place occupée dans `docker_data.vhdx`, et la suivante
 * agrandit le fichier : 93 Go de plus en trois heures de tests, mesurés le 26/12/2026. Docker Desktop
 * fait ce nettoyage lui-même, mais seulement quand un conteneur ou une image est supprimé (journal
 * `log/vm`, composant « trim ») : une base effacée DANS un conteneur qui tourne ne le déclenche pas.
 *
 * `fstrim` rend ces blocs réutilisables : le fichier cesse de grossir, il ne RÉTRÉCIT pas. Le réduire
 * demande un compactage, Docker arrêté.
 *
 * L'app lance la passe toutes les heures (`src/main/index.ts`). Journal : `nettoyage-docker.jsonl`, dans
 * les données d'Autowin.
 */
import { execFile } from 'node:child_process'
import { appendFile, readFile, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

export const JOURNAL_DU_NETTOYAGE_DOCKER = 'nettoyage-docker.jsonl'

const DISTRIBUTION = 'docker-desktop'
const MONTAGE = '/mnt/docker-desktop-disk'
const HEURE_MS = 60 * 60_000
/** Assez tard pour ne rien ajouter au démarrage de l'app. */
const PREMIERE_PASSE_MS = 5 * 60_000
/** La passe prend 6 secondes ; au-delà de cinq minutes, WSL ne répond plus. */
const DELAI_MAX_MS = 5 * 60_000

/** Le fichier disque de Docker Desktop, à son emplacement d'installation. */
export function disqueDeDocker(env = process.env) {
  return env.LOCALAPPDATA
    ? join(env.LOCALAPPDATA, 'Docker', 'wsl', 'disk', 'docker_data.vhdx')
    : undefined
}

const tailleDe = (chemin) =>
  stat(chemin).then(
    (s) => s.size,
    () => undefined
  )

/**
 * Une passe. Rend la ligne écrite au journal, ou `null` sur un poste sans Docker Desktop.
 * `executer` a la forme d'`execFile` promis : l'app y met sa version qui ne fige pas la fenêtre.
 */
export async function passeDeNettoyageDocker({ executer, journal, disque = disqueDeDocker() }) {
  if (!disque || (await tailleDe(disque)) === undefined) return null
  const debut = Date.now()
  const wsl = async (...args) => {
    const { stdout } = await executer('wsl.exe', args, {
      timeout: DELAI_MAX_MS,
      windowsHide: true,
      env: { ...process.env, WSL_UTF8: '1' }
    })
    // Une version de WSL qui ignore WSL_UTF8 répond en UTF-16.
    return stdout.replaceAll('\0', '')
  }
  const noter = async (constat) => {
    const passe = { ts: new Date(debut).toISOString(), dureeMs: Date.now() - debut, ...constat }
    await appendFile(journal, `${JSON.stringify(passe)}\n`, 'utf8')
    return passe
  }

  // `wsl -d docker-desktop …` DÉMARRE la distribution si elle est arrêtée : on lit la liste avant. Sans
  // aucune distribution en marche, wsl sort en erreur, et c'est la même réponse.
  const enMarche = await wsl('--list', '--running', '--quiet').catch(() => '')
  if (!enMarche.split(/\r?\n/).some((nom) => nom.trim() === DISTRIBUTION))
    return noter({ issue: 'docker arrêté' })

  try {
    const df = await wsl('-d', DISTRIBUTION, 'df', '-k', MONTAGE)
    const rendu = await wsl('-d', DISTRIBUTION, 'fstrim', '-v', MONTAGE)
    const octets = /\((\d+) bytes\)/.exec(rendu)?.[1]
    if (!octets) throw new Error(`réponse de fstrim illisible : « ${rendu.trim()} »`)
    return await noter({
      issue: 'fait',
      fichierOctets: await tailleDe(disque),
      utiliseOctets: Number(df.trim().split('\n').at(-1).split(/\s+/)[2]) * 1024,
      renduOctets: Number(octets)
    })
  } catch (erreur) {
    return noter({ issue: 'échec', raison: String(erreur.stderr || erreur.message).trim() })
  }
}

/** Une passe peu après l'ouverture, puis toutes les heures ; la suivante s'arme quand l'autre a fini. */
export function demarrerLeNettoyageDocker(
  passe,
  dans = (suite, ms) => setTimeout(suite, ms).unref()
) {
  const tour = async () => {
    try {
      await passe()
    } catch (erreur) {
      console.warn('[docker] passe de nettoyage impossible :', erreur)
    }
    dans(tour, HEURE_MS)
  }
  dans(tour, PREMIERE_PASSE_MS)
}

const go = (octets) => (octets === undefined ? '—' : `${(octets / 1e9).toFixed(1)} Go`)

/** « 26/12 09:40  fait  fichier 173,4 Go · utilisé 150,0 Go · rendu 21,0 Go ». */
export function ligneDeReleve({ ts, issue, raison, fichierOctets, utiliseOctets, renduOctets }) {
  const quand = new Date(ts).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })
  if (issue !== 'fait') return `${quand}  ${issue}${raison ? ` : ${raison}` : ''}`
  return `${quand}  fait  fichier ${go(fichierOctets)} · utilisé ${go(utiliseOctets)} · rendu ${go(renduOctets)}`
}

async function principal(argv) {
  const depot = dirname(dirname(fileURLToPath(import.meta.url)))
  // Une copie de travail vit DANS les données de l'app : le journal reste celui de l'app.
  const racine = depot.split(/[\\/]\.autowin-data[\\/]/)[0]
  const journal = join(racine, '.autowin-data', 'autowin-os', JOURNAL_DU_NETTOYAGE_DOCKER)
  if (argv[0] === '--releve') {
    const lignes = (await readFile(journal, 'utf8')).trim().split('\n')
    for (const l of lignes.slice(-(Number(argv[1]) || 24)))
      console.log(ligneDeReleve(JSON.parse(l)))
    return
  }
  const passe = await passeDeNettoyageDocker({ executer: promisify(execFile), journal })
  console.log(passe ? ligneDeReleve(passe) : 'Docker Desktop n’est pas installé sur ce poste.')
  if (passe?.issue === 'échec') process.exitCode = 1
}

// L'app embarque ce module dans son programme compilé, où `import.meta.url` désigne ce programme et où
// une attente de premier niveau ne se compile pas : on reconnaît la ligne de commande au nom du script.
if (basename(process.argv[1] ?? '') === 'nettoyage-docker.mjs')
  principal(process.argv.slice(2)).catch((erreur) => {
    console.error(erreur.message)
    process.exitCode = 1
  })
