import { execFileSync, spawnSync } from 'node:child_process'
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { depotModele, initSansExemples } from './depot-modele.test-helpers'

/**
 * `.githooks/pre-commit` — REFUS d'un commit qui supprime un module encore importé par le commit.
 *
 * Rejeu de l'incident du 2026-10-17 (commit 06c5ede1) : l'index de l'arbre partagé portait
 * la suppression stagée de `conversation-router.ts`, l'importeur n'était
 * modifié que dans l'arbre de travail, et un `git add <autres fichiers> && git commit` a emporté la
 * suppression seule. Ces tests commitent VRAIMENT, à travers git et le hook du dépôt
 * (`core.hooksPath`), dans des dépôts jetables.
 */

const HOOKS = resolve(__dirname, '../../../.githooks')

const dossiers: string[] = []
afterEach(() => {
  for (const d of dossiers.splice(0)) supprimerArbre(d)
})

function envPropre(): NodeJS.ProcessEnv {
  const env = { ...process.env }
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[k]
  return env
}

function ecrireDans(racine: string, f: string, t: string): void {
  mkdirSync(join(racine, f, '..'), { recursive: true })
  writeFileSync(join(racine, f), t)
}

const copierLeDepotDeDepart = depotModele((racine) => {
  initSansExemples(racine)
  // Une écriture au lieu de cinq `git config` : ce dépôt neuf n'a encore aucun autre lecteur.
  appendFileSync(
    join(racine, '.git', 'config'),
    `[user]\n\temail = test@exemple.invalid\n\tname = test\n[core]\n\thooksPath = ${HOOKS.replaceAll('\\', '/')}\n\tautocrlf = false\n`
  )
  ecrireDans(racine, 'src/main/routeur.ts', 'export const routeur = 1\n')
  ecrireDans(
    racine,
    'src/main/index.ts',
    "import { routeur } from './routeur'\nexport const x = routeur\n"
  )
  ecrireDans(racine, 'src/main/autre.ts', 'export const autre = 2\n')
  for (const args of [
    ['add', '-A'],
    ['commit', '-q', '--no-verify', '-m', 'base']
  ]) {
    execFileSync('git', args, { cwd: racine, env: envPropre() })
  }
})

function depot(sousDossier?: string): {
  git: (...args: string[]) => ReturnType<typeof spawnSync>
  ecrire: (f: string, t: string) => void
  racine: string
} {
  const parent = mkdtempSync(join(tmpdir(), 'garde-commit-'))
  dossiers.push(parent)
  const racine = sousDossier ? join(parent, sousDossier) : parent
  mkdirSync(racine, { recursive: true })
  const git = (...args: string[]): ReturnType<typeof spawnSync> =>
    spawnSync('git', args, { cwd: racine, encoding: 'utf8', env: envPropre() })
  copierLeDepotDeDepart(racine)
  const ecrire = (f: string, t: string): void => ecrireDans(racine, f, t)
  return { git, ecrire, racine }
}

describe('.githooks/pre-commit : module supprimé encore importé', () => {
  it('REFUSE le commit qui emporte une suppression stagée sans son importeur (rejeu de 06c5ede1)', () => {
    const { git, ecrire } = depot()
    // Une autre session : suppression stagée, importeur modifié dans l'arbre de travail seulement.
    git('rm', '-q', 'src/main/routeur.ts')
    ecrire('src/main/index.ts', 'export const x = 0\n')
    // L'agent : ajoute SON fichier puis commite tout l'index.
    ecrire('src/main/autre.ts', 'export const autre = 3\n')
    git('add', 'src/main/autre.ts')
    const r = git('commit', '-m', 'kaizen')
    expect(r.status).not.toBe(0)
    expect(String(r.stderr)).toMatch(/src\/main\/routeur\.ts supprimé, mais src\/main\/index\.ts:1/)
    expect(String(git('rev-list', '--count', 'HEAD').stdout).trim()).toBe('1')
  })

  it('laisse passer le même travail commité par chemins nommés', () => {
    const { git, ecrire } = depot()
    git('rm', '-q', 'src/main/routeur.ts')
    ecrire('src/main/index.ts', 'export const x = 0\n')
    ecrire('src/main/autre.ts', 'export const autre = 3\n')
    const r = git('commit', '-q', '-m', 'kaizen', '--', 'src/main/autre.ts')
    expect(r.status, String(r.stderr)).toBe(0)
    expect(String(git('diff', '--cached', '--name-status').stdout)).toMatch(
      /^D\tsrc\/main\/routeur\.ts/m
    )
  })

  it('laisse passer la suppression commitée AVEC son importeur', () => {
    const { git, ecrire } = depot()
    git('rm', '-q', 'src/main/routeur.ts')
    ecrire('src/main/index.ts', 'export const x = 0\n')
    git('add', 'src/main/index.ts')
    const r = git('commit', '-q', '-m', 'retrait du routeur')
    expect(r.status, String(r.stderr)).toBe(0)
  })

  it("ne confond pas un simple homonyme : un autre module du même nom ailleurs n'est pas visé", () => {
    const { git, ecrire } = depot()
    ecrire('src/autre-dossier/routeur.ts', 'export const r = 1\n')
    ecrire('src/autre-dossier/usage.ts', "import { r } from './routeur'\nexport const u = r\n")
    git('add', '-A')
    git('commit', '-q', '--no-verify', '-m', 'homonyme')
    git('rm', '-q', 'src/main/routeur.ts')
    ecrire('src/main/index.ts', 'export const x = 0\n')
    git('add', 'src/main/index.ts')
    const r = git('commit', '-q', '-m', 'retrait')
    expect(r.status, String(r.stderr)).toBe(0)
  })

  it("ne s'applique pas dans une copie de travail d'agent (son index n'est pas partagé)", () => {
    const { git } = depot('agent__run-x-1')
    git('rm', '-q', 'src/main/routeur.ts')
    const r = git('commit', '-q', '-m', 'agent')
    expect(r.status, String(r.stderr)).toBe(0)
  })

  /*
   * L'ancien rangement des copies de fil (2026-11-05) : `retours-de-tour/essai__<fil>-<instant>-<rang>`,
   * avec son propre index, comme une copie d'agent. Le hook ne les reconnaissait pas.
   */
  it("ne s'applique pas dans une ancienne copie de fil essai__… (son index n'est pas partagé)", () => {
    const { git } = depot('retours-de-tour/essai__conv-1471-1793778602628-1')
    git('rm', '-q', 'src/main/routeur.ts')
    const r = git('commit', '-q', '-m', 'ancienne copie')
    expect(r.status, String(r.stderr)).toBe(0)
  })

  it("ne s'applique pas dans la copie de travail d'un fil (`copies-de-fil/<fil>`)", () => {
    const { git } = depot('copies-de-fil/conv-1710')
    git('rm', '-q', 'src/main/routeur.ts')
    const r = git('commit', '-q', '-m', 'travail du fil')
    expect(r.status, String(r.stderr)).toBe(0)
  })

  it('reste actif dans un dépôt dont le nom contient « essai__ » sans commencer par lui', () => {
    const { git } = depot('mon-essai__depot')
    git('rm', '-q', 'src/main/routeur.ts')
    const r = git('commit', '-m', 'retrait')
    expect(r.status).not.toBe(0)
    expect(String(r.stderr)).toMatch(/src\/main\/routeur\.ts supprimé/)
  })
})

/**
 * Règle du 2026-10-31 : une interface nouvelle suit les thèmes. Le chemin choisi ici n'est
 * dans aucun plancher : c'est un fichier nouveau, qui n'a droit à aucune couleur en dur.
 */
describe('.githooks/pre-commit : interface qui ne suivrait pas les thèmes', () => {
  const NOUVEAU = 'src/renderer/src/components/ZoneNeuveDuTest.css'

  it('REFUSE une feuille nouvelle qui écrit une couleur en dur', () => {
    const { git, ecrire } = depot()
    ecrire(NOUVEAU, '.zone { color: #fff; }\n')
    git('add', NOUVEAU)
    const r = git('commit', '-m', 'zone neuve')
    expect(r.status).not.toBe(0)
    expect(String(r.stderr)).toContain(`${NOUVEAU} : 1 couleur(s) en dur, 0 au plus`)
    expect(String(git('rev-list', '--count', 'HEAD').stdout).trim()).toBe('1')
  })

  it('laisse passer la même feuille écrite avec les jetons du thème', () => {
    const { git, ecrire } = depot()
    ecrire(NOUVEAU, '.zone { color: var(--text); }\n')
    git('add', NOUVEAU)
    const r = git('commit', '-q', '-m', 'zone neuve')
    expect(r.status, String(r.stderr)).toBe(0)
  })

  it("ne regarde que ce que le commit emporte, pas le travail d'à côté", () => {
    const { git, ecrire } = depot()
    // Une autre session a une feuille fautive dans l'arbre, non stagée ; ce commit ne la porte pas.
    ecrire(NOUVEAU, '.zone { color: #fff; }\n')
    ecrire('src/main/autre.ts', 'export const autre = 3\n')
    git('add', 'src/main/autre.ts')
    const r = git('commit', '-q', '-m', 'autre sujet')
    expect(r.status, String(r.stderr)).toBe(0)
  })

  it("ne s'applique pas dans une copie de travail d'agent", () => {
    const { git, ecrire } = depot('agent__run-x-1')
    ecrire(NOUVEAU, '.zone { color: #fff; }\n')
    git('add', NOUVEAU)
    const r = git('commit', '-q', '-m', 'agent')
    expect(r.status, String(r.stderr)).toBe(0)
  })
})

/**
 * Appel bloquant AU COMMIT (`scripts/appels-bloquants.mjs`) : un `execFileSync` de plus dans
 * `src/main` fige la fenêtre, comme le `git log` du Board le 2026-11-13 (120 s d'un bloc).
 */
describe('.githooks/pre-commit : appel bloquant dans le processus principal', () => {
  const NOUVEAU = 'src/main/lecture-neuve-du-test.ts'
  const BLOQUANT =
    "import { execFileSync } from 'node:child_process'\nexport const sha = (): string => execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' })\n"

  it('REFUSE un fichier nouveau qui lance git en execFileSync', () => {
    const { git, ecrire } = depot()
    ecrire(NOUVEAU, BLOQUANT)
    git('add', NOUVEAU)
    const r = git('commit', '-m', 'lecture neuve')
    expect(r.status).not.toBe(0)
    expect(String(r.stderr)).toContain(`${NOUVEAU} : 1 appel(s) bloquant(s), 0 au plus`)
    expect(String(git('rev-list', '--count', 'HEAD').stdout).trim()).toBe('1')
  })

  it('laisse passer le même fichier quand il ne fait que nommer la fonction (commentaire, test)', () => {
    const { git, ecrire } = depot()
    ecrire(
      NOUVEAU,
      '// un execFileSync ici figeait la fenêtre : lecture disque à la place\nexport const x = 1\n'
    )
    ecrire('src/main/lecture-neuve-du-test.test.ts', BLOQUANT)
    git('add', '-A')
    const r = git('commit', '-q', '-m', 'lecture neuve')
    expect(r.status, String(r.stderr)).toBe(0)
  })

  it("ne s'applique pas dans une copie de travail d'agent", () => {
    const { git, ecrire } = depot('agent__run-x-1')
    ecrire(NOUVEAU, BLOQUANT)
    git('add', NOUVEAU)
    const r = git('commit', '-q', '-m', 'agent')
    expect(r.status, String(r.stderr)).toBe(0)
  })
})

/**
 * Suppression récursive AU COMMIT (`scripts/suppressions-recursives.mjs`) : sous le moteur de l'app, `rmSync`
 * récursif échoue sur les fichiers en lecture seule de git et vide la cible d'une jonction.
 */
describe('.githooks/pre-commit : suppression récursive par rmSync', () => {
  const MENAGE =
    "import { rmSync } from 'node:fs'\nexport const vider = (d: string): void => rmSync(d, { recursive: true, force: true })\n"
  const CREE_UN_DEPOT = "export const commande = ['init', '-q']\n"

  it.each([
    ['un fichier du processus principal', 'src/main/menage-neuf.ts', MENAGE],
    ['un test qui crée un dépôt git', 'src/main/menage-neuf.test.ts', `${MENAGE}${CREE_UN_DEPOT}`]
  ])('REFUSE %s, et nomme la fonction à employer', (_cas, chemin, texte) => {
    const { git, ecrire } = depot()
    ecrire(chemin, texte)
    git('add', chemin)
    const r = git('commit', '-m', 'ménage')
    expect(r.status).not.toBe(0)
    expect(String(r.stderr)).toContain(`${chemin} : ligne 2`)
    expect(String(r.stderr)).toContain('supprimerArbre')
    expect(String(git('rev-list', '--count', 'HEAD').stdout).trim()).toBe('1')
  })

  it('laisse passer le retrait d un seul fichier, et le ménage d un test sans dépôt git', () => {
    const { git, ecrire } = depot()
    ecrire(
      'src/main/menage-neuf.ts',
      "import { rmSync } from 'node:fs'\nexport const oter = (f: string): void => rmSync(f, { force: true })\n"
    )
    ecrire('src/main/menage-neuf.test.ts', MENAGE)
    git('add', '-A')
    const r = git('commit', '-q', '-m', 'ménage')
    expect(r.status, String(r.stderr)).toBe(0)
  })
})

/**
 * Nom ou terme d'entreprise AU COMMIT. Le pré-envoi ne le voit qu'au moment de publier, quand il est déjà
 * dans l'historique ; le crochet doit donc le refuser dans le commit lui-même, dans le dossier principal ET
 * dans une copie de travail, dont les commits partent ensuite vers GitHub. Le profil est FICTIF (`acme`) et
 * non commité, comme sur le poste : `entreprise/` est ignoré par git.
 */
// fix-ok: .githooks/pre-commit — cause mesurée : la sortie réservée aux copies courait avant le contrôle des noms, et le crochet n'appelait pas scripts/separation-avant-push.mjs au commit
const PROFIL_FICTIF = JSON.stringify({
  nom: 'Acme',
  termesInterdits: [{ motif: 'zorglub', ignorerCasse: true }]
})
const AVEC_LE_TERME = "export const n = 'zorglub'\n"
const AVEC_LE_NOM = '// ACME\nexport const n = 1\n'
const PROPRE = 'export const n = 1\n'

function profilFictif(racine: string, contenu = PROFIL_FICTIF): void {
  mkdirSync(join(racine, 'entreprise', 'acme'), { recursive: true })
  writeFileSync(join(racine, 'entreprise', 'acme', 'identite.json'), contenu)
}

/** Le même environnement, sans les répertoires qui fournissent `node` dans le PATH. */
function envSansNode(): NodeJS.ProcessEnv {
  const env = envPropre()
  const cles = Object.keys(env).filter((cle) => cle.toUpperCase() === 'PATH')
  const dossiers = cles.flatMap((cle) => String(env[cle]).split(delimiter))
  for (const cle of cles) delete env[cle]
  env.PATH = dossiers
    .filter((d) => d && !existsSync(join(d, 'node.exe')) && !existsSync(join(d, 'node')))
    .join(delimiter)
  return env
}

const LIEUX: Array<[string, string | undefined]> = [
  ['dans le dossier principal', undefined],
  ['dans une copie de travail d agent', 'agent__run-x-1'],
  ['dans la copie de travail d un fil', 'copies-de-fil/fil-exemple']
]

describe.each(LIEUX)(
  '.githooks/pre-commit : nom ou terme d entreprise %s',
  (_lieu, sousDossier) => {
    it('REFUSE un fichier qui porte un terme interdit, et nomme le fichier', () => {
      const { git, ecrire, racine } = depot(sousDossier)
      profilFictif(racine)
      ecrire('src/main/note.ts', AVEC_LE_TERME)
      git('add', 'src/main/note.ts')
      const r = git('commit', '-m', 'ajout')
      expect(r.status).not.toBe(0)
      expect(String(r.stderr)).toMatch(/src\/main\/note\.ts \(contenu [0-9a-f]{8}\)/)
      expect(String(git('rev-list', '--count', 'HEAD').stdout).trim()).toBe('1')
    })

    it('REFUSE un nom d entreprise en majuscules, dans le contenu', () => {
      const { git, ecrire, racine } = depot(sousDossier)
      profilFictif(racine)
      ecrire('src/main/note.ts', AVEC_LE_NOM)
      git('add', 'src/main/note.ts')
      const r = git('commit', '-m', 'ajout')
      expect(r.status).not.toBe(0)
      expect(String(r.stderr)).toMatch(/src\/main\/note\.ts \(contenu/)
    })

    it('REFUSE un nom d entreprise dans le chemin, et le nomme', () => {
      const { git, ecrire, racine } = depot(sousDossier)
      profilFictif(racine)
      ecrire('src/main/acme-outils.ts', PROPRE)
      git('add', 'src/main/acme-outils.ts')
      const r = git('commit', '-m', 'ajout')
      expect(r.status).not.toBe(0)
      expect(String(r.stderr)).toMatch(/src\/main\/acme-outils\.ts \(chemin\)/)
    })

    it('laisse passer le même fichier propre', () => {
      const { git, ecrire, racine } = depot(sousDossier)
      profilFictif(racine)
      ecrire('src/main/note.ts', PROPRE)
      git('add', 'src/main/note.ts')
      const r = git('commit', '-q', '-m', 'ajout')
      expect(r.status, String(r.stderr)).toBe(0)
    })
  }
)

describe('.githooks/pre-commit : nom ou terme d entreprise, cas limites', () => {
  it('laisse passer le même terme quand le poste n a pas de profil (version publique)', () => {
    const { git, ecrire } = depot()
    ecrire('src/main/note.ts', AVEC_LE_TERME)
    git('add', 'src/main/note.ts')
    const r = git('commit', '-q', '-m', 'ajout')
    expect(r.status, String(r.stderr)).toBe(0)
  })

  it("ne regarde que ce que le commit emporte, pas le travail d'à côté", () => {
    const { git, ecrire, racine } = depot()
    profilFictif(racine)
    ecrire('src/main/note.ts', AVEC_LE_TERME)
    ecrire('src/main/autre.ts', 'export const autre = 3\n')
    git('add', 'src/main/autre.ts')
    const r = git('commit', '-q', '-m', 'autre sujet')
    expect(r.status, String(r.stderr)).toBe(0)
  })

  it('REFUSE aussi le commit par chemins nommés qui porte le terme', () => {
    const { git, ecrire, racine } = depot()
    profilFictif(racine)
    ecrire('src/main/autre.ts', AVEC_LE_TERME)
    const r = git('commit', '-q', '-m', 'autre', '--', 'src/main/autre.ts')
    expect(r.status).not.toBe(0)
    expect(String(r.stderr)).toMatch(/src\/main\/autre\.ts \(contenu/)
    expect(String(git('rev-list', '--count', 'HEAD').stdout).trim()).toBe('1')
  })

  it('un profil illisible ne refuse pas un commit propre, et le dit', () => {
    const { git, ecrire, racine } = depot()
    profilFictif(racine, '{ pas du json')
    ecrire('src/main/autre.ts', PROPRE)
    git('add', 'src/main/autre.ts')
    const r = git('commit', '-q', '-m', 'propre')
    expect(r.status, String(r.stderr)).toBe(0)
    // Le message du script (seul avertissement depuis le crochet) : il doit bien être là.
    expect(String(r.stderr)).toMatch(/Contrôle des noms d'entreprise non fait pour ce commit/)
    // Le commit passe : le message ne doit ni annoncer un échec (⛔), ni demander de refaire un commit déjà fait.
    expect(String(r.stderr)).not.toMatch(/⛔|refaire le commit/)
    expect(String(r.stderr)).toMatch(/envoi vers GitHub refusera/)
    // fix-ok: .githooks/pre-commit — cause mesurée : le crochet réaffichait le message du script (deux avertissements « non fait pour ce commit »).
    // Un seul avertissement : celui du script, qui nomme le profil.
    expect(
      (String(r.stderr).match(/non fait pour ce commit/g) ?? []).length,
      String(r.stderr)
    ).toBe(1)
  })

  it('sans node sur le PATH, un commit propre passe, et le dit', () => {
    const { racine, ecrire, git } = depot()
    profilFictif(racine)
    ecrire('src/main/autre.ts', PROPRE)
    git('add', 'src/main/autre.ts')
    const options = { cwd: racine, env: envSansNode(), encoding: 'utf8' } as const
    // Sous Windows, Git sait lancer le shell de ses crochets même si sh n'est pas dans le PATH.
    const sonde = spawnSync(
      'git',
      ['-c', 'alias.sonde-node=!command -v node || echo absent', 'sonde-node'],
      options
    )
    expect(sonde.error).toBeUndefined()
    expect(sonde.status, sonde.stderr).toBe(0)
    expect(sonde.stdout.trim(), 'node doit être introuvable avec ce PATH').toBe('absent')
    const r = spawnSync('git', ['commit', '-q', '-m', 'propre'], options)
    expect(r.status, String(r.stderr)).toBe(0)
    expect(String(r.stderr)).toMatch(/pré-envoi/)
  })

  // fix-ok: scripts/separation-avant-push.mjs — cause mesurée : l'import statique des règles faisait sortir Node en code 1 (ERR_MODULE_NOT_FOUND), que le crochet prend pour un refus.
  it('règles introuvables (identite-entreprise.mjs absent) : un commit propre passe, et le dit', () => {
    const { racine, ecrire, git } = depot()
    profilFictif(racine)
    // Un jeu d'outils où le script du contrôle est là, mais pas le module de ses règles.
    const outils = mkdtempSync(join(tmpdir(), 'garde-commit-outils-'))
    dossiers.push(outils)
    mkdirSync(join(outils, '.githooks'))
    mkdirSync(join(outils, 'scripts'))
    copyFileSync(join(HOOKS, 'pre-commit'), join(outils, '.githooks', 'pre-commit'))
    copyFileSync(
      resolve(HOOKS, '../scripts/separation-avant-push.mjs'),
      join(outils, 'scripts', 'separation-avant-push.mjs')
    )
    git('config', 'core.hooksPath', join(outils, '.githooks'))
    ecrire('src/main/autre.ts', PROPRE)
    git('add', 'src/main/autre.ts')
    const r = git('commit', '-q', '-m', 'propre')
    expect(r.status, String(r.stderr)).toBe(0)
    expect(String(r.stderr)).toMatch(/Contrôle des noms d'entreprise non fait pour ce commit/)
    expect(String(git('rev-list', '--count', 'HEAD').stdout).trim()).toBe('2')
  })
})

/**
 * Le MESSAGE du commit, contrôlé par `.githooks/commit-msg`. Le pré-commit ne peut pas le lire (il n'est pas
 * encore écrit) et le pré-envoi ne le voyait qu'au moment de publier, une fois le message dans l'historique :
 * un seul message fautif bloquait alors tout envoi vers GitHub, et le retirer demandait de réécrire l'historique.
 * Le fichier commité est PROPRE dans ces tests : un refus ne peut venir que du message.
 */
describe.each(LIEUX)(
  '.githooks/commit-msg : nom ou terme d entreprise dans le message %s',
  (_lieu, sousDossier) => {
    function preparer(): ReturnType<typeof depot> {
      const d = depot(sousDossier)
      profilFictif(d.racine)
      d.ecrire('src/main/note.ts', PROPRE)
      d.git('add', 'src/main/note.ts')
      return d
    }

    it('REFUSE un titre qui porte un terme interdit, et dit que c est le message', () => {
      const { git } = preparer()
      const r = git('commit', '-m', 'fix(note): reprise du cas Zorglub')
      expect(r.status).not.toBe(0)
      expect(String(r.stderr)).toMatch(/message du commit/)
      expect(String(git('rev-list', '--count', 'HEAD').stdout).trim()).toBe('1')
    })

    it('REFUSE un nom d entreprise dans le corps du message', () => {
      const { git } = preparer()
      const r = git('commit', '-m', 'fix(note): titre propre', '-m', 'Demandé par ACME.')
      expect(r.status).not.toBe(0)
      expect(String(r.stderr)).toMatch(/message du commit/)
      expect(String(git('rev-list', '--count', 'HEAD').stdout).trim()).toBe('1')
    })

    it('laisse passer un message propre', () => {
      const { git } = preparer()
      const r = git('commit', '-q', '-m', 'fix(note): titre propre')
      expect(r.status, String(r.stderr)).toBe(0)
    })
  }
)

describe('.githooks/commit-msg : cas limites', () => {
  /** Un message écrit dans un fichier hors du dépôt, comme celui qu'un éditeur rend à git. */
  function messageDansUnFichier(texte: string): string {
    const dossier = mkdtempSync(join(tmpdir(), 'garde-commit-message-'))
    dossiers.push(dossier)
    const fichier = join(dossier, 'MESSAGE')
    writeFileSync(fichier, texte)
    return fichier
  }

  it('laisse passer le même message quand le poste n a pas de profil (version publique)', () => {
    const { git, ecrire } = depot()
    ecrire('src/main/note.ts', PROPRE)
    git('add', 'src/main/note.ts')
    const r = git('commit', '-q', '-m', 'fix(note): reprise du cas Zorglub')
    expect(r.status, String(r.stderr)).toBe(0)
  })

  it('ignore les lignes de commentaire, que git retire du message', () => {
    const { git, ecrire, racine } = depot()
    profilFictif(racine)
    ecrire('src/main/note.ts', PROPRE)
    git('add', 'src/main/note.ts')
    const fichier = messageDansUnFichier('fix(note): titre propre\n\n# zorglub, en commentaire\n')
    const r = git('commit', '-q', '-F', fichier, '--cleanup=strip')
    expect(r.status, String(r.stderr)).toBe(0)
    expect(String(git('log', '-1', '--format=%B').stdout)).not.toMatch(/zorglub/i)
  })

  it('ignore le diff sous les ciseaux (commit -v) : un commit qui RETIRE le terme passe', () => {
    const { git, ecrire, racine } = depot()
    profilFictif(racine)
    ecrire('src/main/note.ts', AVEC_LE_TERME)
    git('add', 'src/main/note.ts')
    git('commit', '-q', '--no-verify', '-m', 'ancien terme')
    ecrire('src/main/note.ts', PROPRE)
    git('add', 'src/main/note.ts')
    // Un éditeur qui ne change rien : git écrit lui-même le diff (ligne « -… zorglub ») sous les ciseaux,
    // et ne coupe qu'après le crochet.
    const r = git(
      '-c',
      'core.editor=true',
      'commit',
      '-q',
      '-v',
      '-e',
      '-m',
      'fix(note): retrait du terme'
    )
    expect(r.status, String(r.stderr)).toBe(0)
    expect(String(git('log', '-1', '--format=%B').stdout).trim()).toBe(
      'fix(note): retrait du terme'
    )
  })
})
