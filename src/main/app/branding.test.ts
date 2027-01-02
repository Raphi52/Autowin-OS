import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
// `main` = LE PROCESS PRINCIPAL, pas `index.ts` seul : le fenetrage et les gardes IPC en ont ete
// extraits le 2026-09-02, et un deplacement de code n'est pas une regression de marque.
import { sourceProcessPrincipal } from './source-process-principal.test-helpers'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = process.cwd()
const ALLOWED_LEGACY_FILE = 'src/shared/app-identity.ts'
// `.autowin-data` : depuis le stockage portable, les DONNÉES de l'app vivent dans le dépôt. Ce
// balayage cherche des traces de branding dans le CODE ; y inclure des conversations reviendrait à
// faire échouer le test sur ce qu'un modèle a écrit un jour, et non sur ce que le projet contient.
// `artifacts` : y vivent des COPIES completes du depot (worktrees de dogfood). Le balayage y
// retrouvait `src/shared/app-identity.ts` — le seul fichier ou ces constantes sont LEGITIMES —
// mais sous un chemin prefixe, donc hors de `ALLOWED_LEGACY_FILE` : 6 faux positifs sur 7, pour
// du code parfaitement conforme. Un garde qui crie sur des copies finit par n'etre plus lu.
const EXCLUDED = new Set([
  'node_modules',
  'out',
  'dist',
  'Audit',
  '.git',
  '.autowin-data',
  'artifacts',
  // Les worktrees des sessions Claude sont des COPIES du depot posees DANS l'arbre. Les scanner
  // faisait remonter 12 fausses violations le 2026-08-26 — le fichier de compatibilite legitime,
  // vu douze fois a travers quatre copies. Un garde qui accuse des copies de lui-meme n'accuse rien.
  '.claude'
])
const TEXT_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.mts',
  '.mjs',
  '.ps1',
  '.md',
  '.json',
  '.yml',
  '.yaml',
  '.html',
  '.out'
])
const forbidden = new RegExp(
  [['agentic', 'os'].join('[- _]?'), ['Agentic', 'OS'].join(''), ['AGENTIC', 'OS'].join('_')].join(
    '|'
  ),
  'i'
)

/*
 * Les fichiers DU PROJET, pas tout le disque : suivis, plus les nouveaux non ignores (le meme
 * perimetre que `gardes/separation-entreprise.test.ts`). Parcourir le disque faisait remonter les
 * copies du depot que les agents posent dans des dossiers ignores : la liste ci-dessus a grossi
 * trois fois pour cette seule raison, et `.autowin-tmp/` a fait echouer 13 lignes de plus le
 * 2026-11-06, toutes dans des copies de `src/shared/app-identity.ts`. Un dossier ignore par git ne
 * part jamais avec le projet ; `EXCLUDED` reste applique en plus pour `.claude/settings.json`, suivi.
 */
function estTexteDuProjet(rel: string): boolean {
  if (rel.split('/').some((segment) => EXCLUDED.has(segment))) return false
  const nom = rel.slice(rel.lastIndexOf('/') + 1)
  const dot = nom.lastIndexOf('.')
  return TEXT_EXTENSIONS.has(dot >= 0 ? nom.slice(dot) : '')
}

const TAILLE_MAX = 1_000_000

function git(args: string[], entree = ''): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const enfant = execFile(
      'git',
      args,
      { cwd: ROOT, encoding: 'buffer', maxBuffer: 1024 * 1024 * 1024 },
      (erreur, sortie) => (erreur ? reject(erreur) : resolve(sortie))
    )
    enfant.stdin?.on('error', () => undefined) // git mort avant la fin : l'echec arrive par `erreur`
    enfant.stdin?.end(entree)
  })
}

/** Le contenu de chaque empreinte demandee, lu par un seul `git cat-file --batch`. */
async function lireDansGit(empreintes: string[]): Promise<Map<string, Buffer>> {
  const contenus = new Map<string, Buffer>()
  if (!empreintes.length) return contenus
  const sortie = await git(['cat-file', '--batch'], empreintes.join('\n') + '\n')
  for (let debut = 0; debut < sortie.length;) {
    const fin = sortie.indexOf(10, debut)
    const entete = sortie.toString('latin1', debut, fin)
    const [empreinte, type, taille] = entete.split(' ')
    if (type !== 'blob') throw new Error(`git cat-file : ${entete}`)
    contenus.set(empreinte, sortie.subarray(fin + 1, fin + 1 + Number(taille)))
    debut = fin + 1 + Number(taille) + 1
  }
  return contenus
}

const lignes = (sortie: Buffer): string[] => sortie.toString('utf8').split('\0').filter(Boolean)

interface ContenuDuProjet {
  /** Identiques a l'index : chemin -> contenu que git detient deja. */
  dansGit: Map<string, Buffer>
  /** Modifies, nouveaux, ou que git ne sait pas garantir identiques a l'index. */
  surDisque: Set<string>
}

async function contenuDuProjet(): Promise<ContenuDuProjet> {
  // Menes ensemble, quitte a lire pour rien l'ancien contenu des fichiers modifies. `diff-files` et
  // non `ls-files -m`, qui controle les fichiers un a un : 30 s sur une copie pas encore en memoire.
  const modifies = git(['diff-files', '-z', '--name-only'])
  const nouveaux = git(['ls-files', '-z', '-o', '--exclude-standard'])
  const suivis = new Map<string, string>()
  const douteux: string[] = []
  const lecture = git(['ls-files', '-z', '-s', '-v']).then((index) => {
    for (const ligne of lignes(index)) {
      const tab = ligne.indexOf('\t')
      const rel = ligne.slice(tab + 1)
      if (!estTexteDuProjet(rel)) continue
      const [etat, mode, empreinte, etape] = ligne.slice(0, tab).split(' ')
      // « H » = suivi ordinaire. `assume-unchanged`, `skip-worktree`, un conflit ou un lien : git
      // n'y signale pas forcement un changement, donc le disque seul fait foi.
      if (etat === 'H' && etape === '0' && mode.startsWith('100')) suivis.set(rel, empreinte)
      else douteux.push(rel)
    }
    return lireDansGit([...new Set(suivis.values())])
  })
  const [contenus, ...changes] = await Promise.all([lecture, modifies, nouveaux])
  const surDisque = new Set([...changes.flatMap(lignes).filter(estTexteDuProjet), ...douteux])
  const dansGit = new Map<string, Buffer>()
  for (const [rel, empreinte] of suivis) {
    if (surDisque.has(rel)) continue
    const octets = contenus.get(empreinte)
    if (!octets) throw new Error(`contenu non rendu par git : ${rel}`)
    dansGit.set(rel, octets)
  }
  return { dansGit, surDisque }
}

interface Releve {
  lus: number
  octetsNuls: string[]
  anciennesMarques: string[]
}

/** Le contenu, ou `null` pour ce que le controle ne lit pas : dossier, fichier de plus de 1 Mo. */
async function lireSiActif(rel: string): Promise<Buffer | null> {
  const path = join(ROOT, rel)
  const info = await stat(path).catch(() => null) // supprime du disque mais encore indexe
  return info?.isFile() && info.size <= TAILLE_MAX ? readFile(path) : null
}

async function releverLeProjet(): Promise<Releve> {
  const releve: Releve = { lus: 0, octetsNuls: [], anciennesMarques: [] }
  const examiner = (rel: string, octets: Buffer): void => {
    releve.lus++
    if (octets.includes(0)) releve.octetsNuls.push(rel)
    const texte = octets.toString('utf8')
    // Le motif ne franchit pas une fin de ligne : absent du texte entier, il l'est de ses lignes.
    if (rel === ALLOWED_LEGACY_FILE || !forbidden.test(texte)) return
    texte.split(/\r?\n/).forEach((line, index) => {
      if (forbidden.test(line)) releve.anciennesMarques.push(`${rel}:${index + 1}: ${line.trim()}`)
    })
  }
  const { dansGit, surDisque } = await contenuDuProjet()
  for (const [rel, octets] of dansGit) if (octets.length <= TAILLE_MAX) examiner(rel, octets)
  const restants = [...surDisque]
  const lecteur = async (): Promise<void> => {
    for (let rel = restants.pop(); rel !== undefined; rel = restants.pop()) {
      const octets = await lireSiActif(rel)
      if (octets) examiner(rel, octets)
    }
  }
  await Promise.all(Array.from({ length: 16 }, lecteur))
  return releve
}

/*
 * Une seule lecture du projet pour les deux controles : chacun relisait tous les fichiers, l'un
 * apres l'autre, et approchait le delai du test des que le poste etait charge. Et le contenu vient
 * de git en un seul processus : ouvrir 5 400 fichiers un a un prenait a lui seul 8 a 15 s, et 30 s a froid.
 */
let releve: Promise<Releve> | undefined
const releveDuProjet = (): Promise<Releve> => (releve ??= releverLeProjet())

describe('identite Autowin OS', () => {
  it('conserve des sources textuelles sans octet NUL brut', async () => {
    const { lus, octetsNuls } = await releveDuProjet()
    expect(lus).toBeGreaterThan(0)
    expect(octetsNuls).toEqual([])
  })

  it('contains no legacy branding outside the single compatibility module', async () => {
    expect((await releveDuProjet()).anciennesMarques).toEqual([])
  })

  it('packages and initializes the canonical Autowin OS identity', () => {
    const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
      version: string
      author: string
      homepage?: string
    }
    const builder = readFileSync(join(ROOT, 'electron-builder.yml'), 'utf8')
    const prettierIgnore = readFileSync(join(ROOT, '.prettierignore'), 'utf8')
    const main = sourceProcessPrincipal()
    const appShell = readFileSync(join(ROOT, 'src/renderer/src/App.tsx'), 'utf8')
    expect(builder).toContain('appId: com.autowin.autowin-os')
    expect(builder).toContain('productName: Autowin OS')
    expect(builder).toContain('executableName: autowin-os')
    expect(builder).toContain('maintainer: Autowin OS')
    expect(builder).toContain("  - '!.autowin-data/**'")
    expect(prettierIgnore.split(/\r?\n/)).toContain('.autowin-data')
    expect(builder).not.toMatch(/example\.com|electronjs\.org/)
    expect(manifest.author).toBe('Autowin OS')
    expect(manifest.homepage).toBeUndefined()
    expect(appShell).toContain("import packageManifest from '../../../package.json'")
    expect(appShell).toContain(
      '{`v${packageManifest.version} · build ${buildNumber} · ${buildSha}`}'
    )
    expect(appShell).not.toContain('v0 · MVP')
    expect(main.indexOf("app.setPath('userData'")).toBeGreaterThanOrEqual(0)
    expect(main.indexOf("app.setPath('userData'")).toBeLessThan(
      main.indexOf("app.getPath('userData')")
    )
    expect(main).toMatch(
      /resolveAutomationInstanceMode\(\s*process\.argv,\s*process\.env,\s*app\.isPackaged\s*\)/
    )
    expect(main).toContain('const isolatedTestInstance = automationInstanceMode.isolated')
    expect(main).toContain("query: isolatedTestInstance ? { instance: 'test' } : undefined")
    // STOCKAGE PORTABLE : la racine n'est plus `%APPDATA%` mais le dossier de l'app. Cette assertion
    // verrouillait l'ancienne source ; elle verrouille désormais la nouvelle, et surtout le PIÈGE du
    // packagé — viser `app.getAppPath()` y pointerait dans l'asar, où aucune écriture n'est possible.
    expect(main).toContain(
      "portableAppDataBase(app.getAppPath(), dirname(app.getPath('exe')), app.isPackaged)"
    )
    expect(main).not.toContain("resolveAutowinAppDataBase(app.getPath('appData')")
  })

  it('aligne le headless et la preuve CDP sur le binaire et le preload canoniques', () => {
    const headless = readFileSync(join(ROOT, 'scripts/autowin-headless.ps1'), 'utf8')
    const proof = readFileSync(join(ROOT, 'scripts/autowin-cdp-proof.mjs'), 'utf8')
    const chat = readFileSync(join(ROOT, 'src/renderer/src/components/ChatView.tsx'), 'utf8')
    const observatory = readFileSync(
      join(ROOT, 'src/renderer/src/components/ObservatoryView.tsx'),
      'utf8'
    )

    // Le binaire par defaut n'est plus un chemin de machine en dur : il se resout depuis la
    // racine du depot APRES le bloc param, ou $PSScriptRoot n'est pas encore lie. L'assertion
    // porte donc sur la CIBLE canonique, pas sur le poste de qui a ecrit le test.
    expect(headless).toContain('$racineDepot = Split-Path -Parent $PSScriptRoot')
    expect(headless).toContain(
      "Join-Path (Join-Path (Join-Path $racineDepot 'dist') 'win-unpacked') 'autowin-os.exe'"
    )
    expect(headless).not.toContain('observatoire-final')
    expect(proof).toContain('window.api.authorizeDiagnostics()')
    expect(proof).not.toContain('authorizeHermesDiagnostics')
    expect(proof).toContain("process.argv.includes('--verify-navigation')")
    expect(proof).toContain('wizardDismissed')
    expect(proof).toContain('Délai CDP dépassé')
    // L'assertion portait sur `writeFileSync(jsonOutput` : elle nommait la MECANIQUE d'ecriture,
    // donc elle a casse quand la preuve est passee par `ecrireSousDepot` (ecriture bornee a la
    // racine du depot). Ce qui compte est que le JSON de preuve soit ECRIT, pas par quelle API.
    expect(proof).toContain('ecrireSousDepot(jsonOutput')
    expect(chat).toContain('data-testid="chat-view"')
    expect(observatory).toContain('data-testid="observatory-view"')
    for (const id of ['chat', 'workflows', 'knowledge', 'observatory', 'settings']) {
      expect(proof).toContain(`[data-testid="nav-${id}"]`)
      expect(proof).toContain(`[data-testid="${id}-view"]`)
    }
  })

  it('uses the transparent Autowin logo in the app shell while preserving packaging identity', () => {
    const appShell = readFileSync(join(ROOT, 'src/renderer/src/App.tsx'), 'utf8')
    const theme = readFileSync(join(ROOT, 'src/renderer/src/assets/theme.css'), 'utf8')
    const main = sourceProcessPrincipal()
    const runtimeIcon = readFileSync(join(ROOT, 'resources/icon.png'))
    const packagingIcon = readFileSync(join(ROOT, 'build/icon.png'))

    // Choix utilisateur du 2026-10-11 : la marque du rail porte le LOGO anneau, genere
    // par scripts/logo_anneau.py — « je garde mon spinner je veux juste changer le logo ici ». Il
    // remplace l'atome qu'y avait mis le choix du 2026-09-03 ; l'atome reste l'indicateur de
    // chargement partout ailleurs. Depuis le 2026-11-04, ce logo est EN RELIEF, comme l'anneau du
    // film de l'ecran « nouveau fil » : image animee generee par `scripts/logo_anneau_relief.py`.
    expect(appShell).toContain("import logoAnneau from './assets/autowin-logo-anneau-relief.webp'")
    expect(appShell).toContain('<img className="brand-logo" src={logoAnneau}')
    expect(appShell).not.toContain('<Spinner className="brand-logo"')
    expect(appShell).not.toContain('autowin-logo-transparent.png')
    expect(appShell).not.toContain('className="brand-dot"')
    expect(packagingIcon).toEqual(runtimeIcon)
    expect(readFileSync(join(ROOT, 'electron-builder.yml'), 'utf8')).toContain(
      'icon: build/icon.ico'
    )
    /*
     * LE FOND 2D EST LE FOND PAR DEFAUT, et ce test a deja porte l'exigence INVERSE.
     * Historique reel, en trois temps : (1) l'image `autowin-galaxy-bg-hq.png` peignait le `body`
     * sur toutes les vues ; (2) l'utilisateur l'a fait retirer au profit de la scene three.js
     * `DecorDeFond` (« enlever le fond d'ecran 2d et tout remplacer par du 3d ») -- ce test exigeait
     * alors son ABSENCE ; (3) le decor 3D a ete restreint a l'Accueil, sur demande egalement
     * (« laisse le que sur accueil comme avant »), ce qui laissait un aplat noir partout ailleurs.
     * L'image est donc revenue comme fond par defaut (commit 6570eede), et ce test est reste sur
     * l'exigence du temps 2 : ROUGE alors que le code respectait le dernier choix de l'utilisateur.
     *
     * Ce qui est verifie maintenant, c'est le choix COURANT : l'image peint le `body`, l'aplat
     * sombre reste dessous en repli tant qu'elle n'est pas chargee, et le decor 3D n'est monte que
     * sur l'Accueil (ou il recouvre l'image).
     */
    expect(theme).toContain("url('./autowin-galaxy-bg-hq.png')")
    expect(theme).toMatch(/body \{[\s\S]*?background:[^;]*#[0-9a-f]{6}\s*;/i)
    // Depuis 1b6b42c4 (2026-10-19, perf) le decor reste MONTE quelques minutes hors de l'Accueil
    // pour un retour en 106 ms, mais CACHE et sa boucle arretee : il n'est VISIBLE que sur
    // l'Accueil. On verifie ce choix-la (test aligne le 2026-10-22).
    // En mode Ville, la scene de la ville prend sa place : le village se repose aussi.
    expect(appShell).toContain(
      "<DecorDeFond actif={tab === 'accueil' && modeAccueil === 'village'} />"
    )
    expect(
      readFileSync(join(ROOT, 'src/renderer/src/components/DecorDeFond.tsx'), 'utf8')
    ).toContain("style={actif ? undefined : { display: 'none' }}")
    expect(main).not.toContain("process.platform === 'linux' ? { icon } : {}")
    expect(main).toContain("icon: process.env['AUTOWIN_OS_DEV'] === '1' ? devIcon : icon")
    expect(main).toMatch(/titleBarOverlay:\s*\{[\s\S]*?color:\s*'#00000000'/)
    expect(readFileSync(join(ROOT, 'src/renderer/src/assets/cosmic-outline.css'), 'utf8')).toMatch(
      /\.cosmic-outline \.chat-layout\s*\{[\s\S]*?background:\s*var\(--surface-page\)/
    )
  })
})
