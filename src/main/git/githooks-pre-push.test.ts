import { spawnSync } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { depotModele, initSansExemples } from './depot-modele.test-helpers'
import { DOSSIER_ENTREPRISE } from '../profil/identite-entreprise'

/**
 * `.githooks/pre-push` — REFUS de tout push vers GitHub dont un commit contient `entreprise/`.
 *
 * Pourquoi (2026-10-13) : ce qui est propre à l'entreprise vit dans `entreprise/` et ne
 * doit jamais atteindre le dépôt public. La version publique se construit sans ce dossier
 * (`scripts/export-public.mjs`), mais rien n'empêchait un `git push github main` direct de publier
 * tout l'arbre : le hook ne gardait que la branche par défaut, et seulement contre les agents.
 *
 * Ces tests poussent VRAIMENT, à travers git et le hook du dépôt (`core.hooksPath`), vers des dépôts
 * nus locaux. Le distant « GitHub » garde son adresse github.com dans la configuration et n'est
 * redirigé vers le disque que par `url.<chemin>.insteadOf` — exactement ce que git transmet au hook
 * dans ce cas (mesuré : `$2` reçoit l'adresse RÉÉCRITE, le nom du distant reste dans `$1`).
 * On pousse sur une branche de travail : la garde de la branche par défaut n'entre pas en jeu.
 */

const HOOKS = resolve(__dirname, '../../../.githooks')
const ADRESSE_PUBLIQUE = 'https://github.com/exemple/public.git'

const dossiers: string[] = []
afterEach(() => {
  for (const d of dossiers.splice(0)) supprimerArbre(d)
})

/** Environnement neutre : ni signal d'agent, ni exception, ni dépôt git hérité du lanceur. */
function envPropre(): NodeJS.ProcessEnv {
  const env = { ...process.env }
  for (const k of [
    'AUTOWIN_OS_WORKSPACE',
    'ALLOW_MAIN_PUSH',
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE'
  ]) {
    delete env[k]
  }
  return env
}

function git(
  cwd: string,
  args: string[],
  envEnPlus: NodeJS.ProcessEnv = {}
): { status: number | null; stdout: string; stderr: string } {
  const env = { ...envPropre(), ...envEnPlus }
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env, windowsHide: true })
  return { status: r.status, stdout: (r.stdout ?? '').trim(), stderr: r.stderr ?? '' }
}

function gitOk(cwd: string, args: string[]): string {
  const r = git(cwd, args)
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} → ${r.status}\n${r.stderr}`)
  return r.stdout
}

const copierLesDepotsDeDepart = depotModele((racine) => {
  for (const nu of ['public.git', 'interne.git']) {
    mkdirSync(join(racine, nu))
    initSansExemples(join(racine, nu), '--bare')
  }
  mkdirSync(join(racine, 'local'))
  initSansExemples(join(racine, 'local'))
})

/** Un dépôt local, un distant public (GitHub redirigé sur le disque) et un distant interne. */
function depots(): { local: string; publicNu: string; interneNu: string } {
  const racine = mkdtempSync(join(tmpdir(), 'autowin-prepush-'))
  dossiers.push(racine)
  const publicNu = join(racine, 'public.git')
  const interneNu = join(racine, 'interne.git')
  const local = join(racine, 'local')
  copierLesDepotsDeDepart(racine)
  const chemin = (p: string): string => p.replaceAll('\\', '/')
  // Une écriture au lieu de sept commandes git : ces dépôts neufs n'ont encore aucun autre lecteur.
  appendFileSync(
    join(local, '.git', 'config'),
    `[user]
\temail = test@example.com
\tname = Test
[core]
\tautocrlf = false
\thooksPath = ${chemin(HOOKS)}
[remote "github"]
\turl = ${ADRESSE_PUBLIQUE}
\tfetch = +refs/heads/*:refs/remotes/github/*
[url "${chemin(publicNu)}"]
\tinsteadOf = ${ADRESSE_PUBLIQUE}
[remote "origin"]
\turl = ${chemin(interneNu)}
\tfetch = +refs/heads/*:refs/remotes/origin/*
`
  )
  return { local, publicNu, interneNu }
}

function commit(local: string, fichiers: Record<string, string | null>, message: string): string {
  const ecrits: string[] = []
  for (const [chemin, contenu] of Object.entries(fichiers)) {
    const absolu = join(local, chemin)
    if (contenu === null) {
      gitOk(local, ['rm', '-q', '-r', chemin])
      continue
    }
    mkdirSync(resolve(absolu, '..'), { recursive: true })
    writeFileSync(absolu, contenu)
    ecrits.push(chemin)
  }
  if (ecrits.length > 0) gitOk(local, ['add', ...ecrits])
  gitOk(local, ['commit', '-q', '-m', message])
  return gitOk(local, ['rev-parse', 'HEAD'])
}

function refDistante(nu: string, branche: string): string | null {
  const r = git(nu, ['rev-parse', '--verify', '-q', `refs/heads/${branche}`])
  return r.status === 0 ? r.stdout : null
}

const PRIVE = `${DOSSIER_ENTREPRISE}/exemple/note.md`

describe('.githooks/pre-push — rien de entreprise/ vers GitHub', () => {
  it('refuse un push vers GitHub dont le commit contient entreprise/', () => {
    const { local, publicNu } = depots()
    commit(local, { 'a.txt': 'a\n', [PRIVE]: 'interne\n' }, 'avec le dossier prive')

    const r = git(local, ['push', 'github', 'HEAD:refs/heads/travail'])

    expect(r.status).not.toBe(0)
    expect(r.stderr).toContain(`${DOSSIER_ENTREPRISE}/`)
    expect(refDistante(publicNu, 'travail')).toBeNull()
  })

  it('refuse aussi quand le dossier a été ajouté puis retiré dans les commits poussés', () => {
    const { local, publicNu } = depots()
    commit(local, { 'a.txt': 'a\n' }, 'base')
    gitOk(local, ['push', '-q', 'github', 'HEAD:refs/heads/travail'])
    commit(local, { [PRIVE]: 'interne\n' }, 'ajout du dossier prive')
    commit(local, { [DOSSIER_ENTREPRISE]: null }, 'retrait du dossier prive')
    const publie = refDistante(publicNu, 'travail')

    const r = git(local, ['push', 'github', 'HEAD:refs/heads/travail'])

    expect(r.status).not.toBe(0)
    expect(refDistante(publicNu, 'travail')).toBe(publie)
  })

  it('laisse passer vers GitHub des commits qui ne contiennent pas entreprise/', () => {
    const { local, publicNu } = depots()
    const sha = commit(local, { 'a.txt': 'a\n', 'docs/b.md': 'b\n' }, 'public seulement')

    const r = git(local, ['push', 'github', 'HEAD:refs/heads/travail'])

    expect(r.status, r.stderr).toBe(0)
    expect(refDistante(publicNu, 'travail')).toBe(sha)
  })

  it('laisse passer entreprise/ vers le dépôt interne', () => {
    const { local, interneNu } = depots()
    const sha = commit(local, { 'a.txt': 'a\n', [PRIVE]: 'interne\n' }, 'avec le dossier prive')

    const r = git(local, ['push', 'origin', 'HEAD:refs/heads/travail'])

    expect(r.status, r.stderr).toBe(0)
    expect(refDistante(interneNu, 'travail')).toBe(sha)
  })

  it("ne s'arrête pas à un dossier voisin au nom proche", () => {
    const { local, publicNu } = depots()
    const sha = commit(
      local,
      { [`docs/${DOSSIER_ENTREPRISE}/x.md`]: 'x\n', [`${DOSSIER_ENTREPRISE}s.md`]: 'y\n' },
      'voisins'
    )

    const r = git(local, ['push', 'github', 'HEAD:refs/heads/travail'])

    expect(r.status, r.stderr).toBe(0)
    expect(refDistante(publicNu, 'travail')).toBe(sha)
  })
})

/**
 * `.githooks/pre-push` — REFUS de tout push vers GitHub qui envoie un nom ou un terme d'entreprise.
 *
 * Pourquoi (2026-11-03) : la garde `separation-entreprise.test.ts` ne jouait qu'avec
 * `npm test`, et quatre commentaires portant un terme métier sont partis sur le dépôt public. Le hook
 * applique maintenant les MÊMES règles (`scripts/identite-entreprise.mjs`) à ce que le push ENVOIE :
 * chaque fichier de chaque commit envoyé — même retiré au commit suivant, il part dans l'historique —
 * et chaque message de commit. Profil FICTIF, sur le disque et jamais commité, comme le vrai.
 */
describe('.githooks/pre-push — aucun nom ni terme d entreprise vers GitHub', () => {
  function avecProfil(
    local: string,
    profil: unknown = { termesInterdits: [{ motif: 'zorglub' }] }
  ): void {
    mkdirSync(join(local, DOSSIER_ENTREPRISE, 'acme'), { recursive: true })
    writeFileSync(
      join(local, DOSSIER_ENTREPRISE, 'acme', 'identite.json'),
      typeof profil === 'string' ? profil : JSON.stringify(profil)
    )
  }

  it('refuse un fichier qui contient un terme interdit, et nomme le fichier', () => {
    const { local, publicNu } = depots()
    // fix-ok: githooks-pre-push.test.ts — le crochet de commit refuse ce commit dès qu'il voit le profil (mesuré : « git commit -q -m note → 1 », nom acme[0]) ; le commit se fait donc avant le profil, et le pré-envoi reste le filet.
    commit(local, { 'docs/note.md': 'voir le serveur zorglub\n' }, 'note')
    avecProfil(local)

    const r = git(local, ['push', 'github', 'HEAD:refs/heads/travail'])

    expect(r.status).not.toBe(0)
    expect(r.stderr).toContain('docs/note.md')
    expect(refDistante(publicNu, 'travail')).toBeNull()
  })

  it('laisse passer le même push sans le terme', () => {
    const { local, publicNu } = depots()
    avecProfil(local)
    const sha = commit(local, { 'docs/note.md': 'voir le serveur\n' }, 'note')

    const r = git(local, ['push', 'github', 'HEAD:refs/heads/travail'])

    expect(r.status, r.stderr).toBe(0)
    expect(refDistante(publicNu, 'travail')).toBe(sha)
  })

  it('refuse un terme ajouté puis retiré dans les commits envoyés : il part dans l historique', () => {
    const { local, publicNu } = depots()
    commit(local, { 'a.txt': 'a\n' }, 'base')
    gitOk(local, ['push', '-q', 'github', 'HEAD:refs/heads/travail'])
    const publie = refDistante(publicNu, 'travail')
    commit(local, { 'a.txt': 'zorglub\n' }, 'ajout')
    commit(local, { 'a.txt': 'a\n' }, 'retrait')
    avecProfil(local)

    const r = git(local, ['push', 'github', 'HEAD:refs/heads/travail'])

    expect(r.status).not.toBe(0)
    expect(refDistante(publicNu, 'travail')).toBe(publie)
  })

  it('refuse un message de commit qui porte le nom de l entreprise', () => {
    const { local, publicNu } = depots()
    // Profil posé APRÈS le commit, comme pour les fichiers ci-dessous : `.githooks/commit-msg` refuse ce
    // message au commit ; l'envoi doit encore arrêter celui qui est entré sans contrôle (autre poste,
    // --no-verify, commit antérieur au crochet).
    commit(local, { 'a.txt': 'a\n' }, 'correctif pour ACME')
    avecProfil(local)

    const r = git(local, ['push', 'github', 'HEAD:refs/heads/travail'])

    expect(r.status).not.toBe(0)
    expect(r.stderr).toContain('message')
    expect(refDistante(publicNu, 'travail')).toBeNull()
  })

  it('refuse un chemin qui porte le nom de l entreprise', () => {
    const { local, publicNu } = depots()
    commit(local, { 'docs/acme-notes.md': 'notes\n' }, 'notes')
    avecProfil(local)

    const r = git(local, ['push', 'github', 'HEAD:refs/heads/travail'])

    expect(r.status).not.toBe(0)
    expect(r.stderr).toContain('docs/acme-notes.md')
    expect(refDistante(publicNu, 'travail')).toBeNull()
  })

  it('laisse passer le terme vers le dépôt interne : seul GitHub est public', () => {
    const { local, interneNu } = depots()
    const sha = commit(local, { 'docs/note.md': 'zorglub\n' }, 'note')
    avecProfil(local)

    const r = git(local, ['push', 'origin', 'HEAD:refs/heads/travail'])

    expect(r.status, r.stderr).toBe(0)
    expect(refDistante(interneNu, 'travail')).toBe(sha)
  })

  it('refuse quand un profil est illisible : la garde ne se désarme pas en silence', () => {
    const { local, publicNu } = depots()
    avecProfil(local, { termesInterdits: 'zorglub' })
    commit(local, { 'docs/note.md': 'propre\n' }, 'note')

    const r = git(local, ['push', 'github', 'HEAD:refs/heads/travail'])

    expect(r.status).not.toBe(0)
    expect(r.stderr).toContain('termesInterdits')
    expect(refDistante(publicNu, 'travail')).toBeNull()
  })
})

/**
 * Garde « agent » : le message de refus doit donner la marche à suivre DU DÉPÔT.
 *
 * Pourquoi (2026-10-22) : sur ce dépôt on pousse directement sur `main` avec
 * `ALLOW_MAIN_PUSH=1`, sans pull request. Le refus conseillait encore « 1 branche par sujet +
 * Pull Request » : un agent l'a suivi, a poussé une branche pour une PR qui ne devait pas exister,
 * puis a dû la supprimer. Le message est la seule consigne qu'un agent lit à ce moment-là.
 */
describe(".githooks/pre-push — push direct d'un agent sur main", () => {
  const AGENT = { AUTOWIN_OS_WORKSPACE: '1' }

  it('refuse sans ALLOW_MAIN_PUSH=1 et nomme le push direct comme marche à suivre, sans PR', () => {
    const { local, interneNu } = depots()
    commit(local, { 'a.txt': 'a\n' }, 'base')

    const r = git(local, ['push', 'origin', 'HEAD:refs/heads/main'], AGENT)

    expect(r.status).not.toBe(0)
    expect(refDistante(interneNu, 'main')).toBeNull()
    expect(r.stderr).toContain('ALLOW_MAIN_PUSH=1 git push')
    expect(r.stderr).not.toMatch(/pull request|feat\/<sujet>/i)
  })

  it('laisse passer le même push avec ALLOW_MAIN_PUSH=1', () => {
    const { local, interneNu } = depots()
    const sha = commit(local, { 'a.txt': 'a\n' }, 'base')

    const r = git(local, ['push', 'origin', 'HEAD:refs/heads/main'], {
      ...AGENT,
      ALLOW_MAIN_PUSH: '1'
    })

    expect(r.status, r.stderr).toBe(0)
    expect(refDistante(interneNu, 'main')).toBe(sha)
  })
})
