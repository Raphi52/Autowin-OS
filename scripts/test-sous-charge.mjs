/**
 * REJOUER UN TEST PLUSIEURS FOIS DE SUITE, PROCESSEUR CHARGÉ — reproduit un test instable, puis prouve qu'il ne l'est plus.
 *
 * Un test qui dépend de l'heure passe seul et tombe quand d'autres suites tournent : un passage vert sur
 * un poste calme ne prouve donc rien. Ici, des processus de calcul occupent les cœurs pendant tous les
 * passages, et chaque passage rouge dit quel test est tombé et pourquoi.
 *
 * Les autres fils ne doivent pas en payer le prix : tout le lancement, tests compris, tourne sous la priorité
 * normale. Le test et les calculs se disputent les cœurs entre eux, et cèdent devant le reste du poste. Baisser
 * les seuls calculs ne chargerait plus rien : le test passerait devant eux. Et une seule série tourne à la fois.
 *
 * Usage : node scripts/test-sous-charge.mjs <fichier de test> [--passages 3] [--charge <processus>]
 *                                           [--test <motif du nom>]
 * `--charge` : nombre de processus de calcul (défaut : la moitié des cœurs, 4 au plus ; 0 = poste au repos).
 * `--test` : ne rejoue que les tests dont le nom contient ce motif (option `-t` de vitest).
 * Sortie 0 = tous les passages verts ; 1 = au moins un rouge ; 2 = mauvais appel, ou passage où aucun
 * test n'a tourné (un filtre qui ne trouve rien ne doit pas passer pour un vert).
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { availableParallelism, constants, setPriority, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { FILE_DE_LA_CHARGE, prendreUnePlace } from './places-de-tests.mjs'

const RACINE = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const USAGE =
  'Usage : node scripts/test-sous-charge.mjs <fichier de test> [--passages 3] [--charge <n>] [--test <motif>]'

/** Calcule par tranches de 200 ms, et s'arrête dès que ce script disparaît (son entrée se ferme). */
const CODE_DE_CHARGE = `process.stdin.on('end', () => process.exit(0)).resume()
const tranche = () => { const fin = Date.now() + 200; while (Date.now() < fin) Math.sqrt(fin); setImmediate(tranche) }
tranche()`

export function lireArguments(argv, coeurs = availableParallelism()) {
  const lu = {
    fichier: undefined,
    passages: 3,
    charge: Math.min(4, Math.ceil(coeurs / 2)),
    test: undefined
  }
  for (let i = 0; i < argv.length; i++) {
    const option = argv[i]
    if (option === '--passages' || option === '--charge') {
      const nombre = Number(argv[++i])
      const minimum = option === '--passages' ? 1 : 0
      if (!Number.isInteger(nombre) || nombre < minimum)
        return { erreur: `${option} attend un entier d'au moins ${minimum}` }
      lu[option.slice(2)] = nombre
    } else if (option === '--test') {
      lu.test = argv[++i]
      if (!lu.test) return { erreur: '--test attend un motif' }
    } else if (option.startsWith('--')) return { erreur: `option inconnue : ${option}` }
    else if (lu.fichier) return { erreur: 'un seul fichier de test à la fois' }
    else lu.fichier = option
  }
  return lu.fichier ? lu : { erreur: 'fichier de test absent' }
}

/** Première ligne du message, et la ligne du test qui l'a levé : « expected false to be true » ne dit pas laquelle. */
function motifDe(message) {
  const lignes = String(message ?? 'sans message').split('\n')
  const ou = lignes.map((l) => /([^\\/\s(]+\.test\.[a-z]+:\d+):\d+/.exec(l)?.[1]).find(Boolean)
  return lignes[0] + (ou ? ` (${ou})` : '')
}

/** Le rapport JSON de vitest → verts, rouges, et le motif de chaque rouge. */
export function lireRapport(rapport) {
  const fichiers = rapport?.testResults ?? []
  const tests = fichiers.flatMap((fichier) => fichier.assertionResults ?? [])
  const rouges = tests
    .filter((t) => t.status === 'failed')
    .map((t) => ({ test: t.title, motif: motifDe(t.failureMessages?.[0]) }))
  // Un fichier qui plante au chargement n'a aucun test : son message est au niveau du fichier.
  for (const fichier of fichiers) {
    if (fichier.status === 'failed' && !(fichier.assertionResults ?? []).length)
      rouges.push({ test: fichier.name, motif: motifDe(fichier.message) })
  }
  return { verts: tests.filter((t) => t.status === 'passed').length, rouges }
}

function lancerVitest({ fichier, test }) {
  const dossier = mkdtempSync(join(tmpdir(), 'test-sous-charge-'))
  const sortie = join(dossier, 'rapport.json')
  const args = [join(RACINE, 'node_modules', 'vitest', 'vitest.mjs'), 'run', fichier]
  args.push('--reporter=json', `--outputFile=${sortie}`, ...(test ? ['-t', test] : []))
  return new Promise((ok) => {
    const enfant = spawn(process.execPath, args, {
      cwd: RACINE,
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe']
    })
    let erreurs = ''
    enfant.stderr.on('data', (octets) => (erreurs += octets))
    enfant.on('close', () => {
      try {
        ok(lireRapport(JSON.parse(readFileSync(sortie, 'utf8'))))
      } catch {
        ok({ verts: 0, rouges: [], echec: erreurs.trim().split('\n')[0] || 'aucun rapport' })
      } finally {
        rmSync(dossier, { recursive: true, force: true })
      }
    })
  })
}

/** Occupe `nombre` cœurs ; rend la fonction qui les libère, finie quand tous sont sortis. */
export function chargerLeProcesseur(nombre) {
  const sorties = []
  const enfants = Array.from({ length: nombre }, () => {
    const enfant = spawn(process.execPath, ['-e', CODE_DE_CHARGE], {
      windowsHide: true,
      stdio: ['pipe', 'ignore', 'ignore']
    })
    sorties.push(new Promise((ok) => enfant.once('exit', ok)))
    return enfant
  })
  return async () => {
    for (const enfant of enfants) enfant.kill()
    return (await Promise.all(sorties)).length
  }
}

/** Une série à la fois, sous la priorité normale : les processus lancés ensuite héritent de cette priorité. */
export async function seFaireDiscret() {
  setPriority(0, constants.priority.PRIORITY_BELOW_NORMAL)
  // Une copie de l'environnement : la place de charge ne vaut pas place de test pour le vitest lancé ensuite.
  return prendreUnePlace({
    ...FILE_DE_LA_CHARGE,
    cibles: ['test sous charge'],
    env: { ...process.env }
  })
}

export async function principal(
  argv = process.argv.slice(2),
  sortie = console.log,
  { lancer = lancerVitest, charger = chargerLeProcesseur, discret = seFaireDiscret } = {}
) {
  const demande = lireArguments(argv)
  if (demande.erreur) {
    sortie(`${demande.erreur}\n${USAGE}`)
    return 2
  }
  const { passages, charge } = demande
  sortie(`${demande.fichier} · ${passages} passages · ${charge} processus de calcul à côté`)
  const place = await discret()
  const relacher = charger(charge)
  let reussis = 0
  let sansTest = 0
  try {
    for (let n = 1; n <= passages; n++) {
      const debut = Date.now()
      const { verts, rouges, echec } = await lancer(demande)
      const duree = `${((Date.now() - debut) / 1000).toFixed(1)} s`
      if (rouges.length) {
        sortie(`${n}/${passages} ROUGE (${duree})`)
        for (const r of rouges) sortie(`    ${r.test} — ${r.motif}`)
      } else if (!verts) {
        sansTest += 1
        sortie(`${n}/${passages} AUCUN TEST (${duree})${echec ? ` — ${echec}` : ''}`)
      } else {
        reussis += 1
        sortie(`${n}/${passages} vert (${duree}, ${verts} tests)`)
      }
    }
  } finally {
    await relacher()
    await place.liberer()
  }
  sortie(`Bilan : ${reussis} vert(s) sur ${passages}`)
  if (sansTest) return 2
  return reussis === passages ? 0 : 1
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exit(await principal())
}
