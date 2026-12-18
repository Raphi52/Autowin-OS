import { afterEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { jetonsDeCauseParFichier, createDefaultHookBus } from './default-gate-hooks'
import type { HookContext } from './hook-bus'
import type { ExecutionEvidence } from '../providers/types'

/**
 * LE PRODUCTEUR DE JETONS DE CAUSE — ce qui manquait pour ARMER le fix-gate.
 *
 * `detectBlindFixLoop` (gates/hooks.ts:60) refuse un vert des `3` editions du MEME fichier sans
 * jeton de cause, et sa propre documentation nomme les trois jetons attendus : `CausalHypothesis`,
 * `fix-ok:`, `check:`. Mais `causeTokensByFile` n'avait AUCUN producteur : l'armer en l'etat aurait
 * bloque tout run iteratif sans qu'aucun jeton ne puisse le desarmer — un piege, pas un garde-fou.
 *
 * Deux sources reelles, toutes deux deja pratiquees dans ce depot :
 *  - le COMMENTAIRE depose dans le fichier corrige (`// fix-ok: ...`), visible dans le diff de la
 *    preuve de mutation — la forme majoritaire ici (20+ occurrences dans src/main) ;
 *  - le TEXTE du run, quand il nomme le fichier sur la meme ligne que son jeton.
 *
 * REGLE D ATTRIBUTION, deliberement etroite : un jeton ne desarme QUE les fichiers qu il NOMME.
 * Un `check:` isole ne vaut pas laissez-passer global — sinon une seule ligne desarme le hook
 * entier, et le garde-fou ne mord plus jamais.
 */
function mutation(paths: string[], extra: Partial<ExecutionEvidence> = {}): ExecutionEvidence {
  return {
    type: 'file_change',
    kind: 'mutation',
    status: 'ok',
    ok: true,
    summary: 'edition',
    paths,
    ...extra
  } as ExecutionEvidence
}

describe('jetonsDeCauseParFichier — la cause se DECLARE, elle ne se suppose pas', () => {
  it('lit un `fix-ok:` depose dans le diff du fichier mute', async () => {
    const evidence = [
      mutation(['src/main/boucle.ts'], {
        diff: '+  // fix-ok: cause mesuree hors modele, le compteur repartait a zero\n'
      })
    ]
    expect(await jetonsDeCauseParFichier(undefined, evidence, [])).toEqual({
      'src/main/boucle.ts': true
    })
  })

  it('accepte les trois jetons nommes par le hook, et eux seuls', async () => {
    for (const jeton of ['CausalHypothesis:', 'fix-ok:', 'check:']) {
      const ev = [mutation(['a.ts'], { diff: `+ // ${jeton} raison` })]
      expect(await jetonsDeCauseParFichier(undefined, ev, []), jeton).toEqual({ 'a.ts': true })
    }
    const muet = [mutation(['a.ts'], { diff: '+ // TODO: revoir ca plus tard' })]
    expect(await jetonsDeCauseParFichier(undefined, muet, [])).toEqual({})
  })

  it('lit un jeton du TEXTE du run quand il NOMME le chemin sur la meme ligne', async () => {
    const texte = 'CausalHypothesis: src/main/boucle.ts remet le compteur a zero a chaque tour.'
    expect(await jetonsDeCauseParFichier(texte, [], ['src/main/boucle.ts'])).toEqual({
      'src/main/boucle.ts': true
    })
  })

  it('lit un jeton qui nomme un chemin Windows ABSOLU (lettre de lecteur)', async () => {
    const texte = 'CausalHypothesis: D:/AutoWinOS/scripts/ui-capture.mjs — opt-in --instance-dediee.'
    expect(await jetonsDeCauseParFichier(texte, [], ['D:/AutoWinOS/scripts/ui-capture.mjs'])).toEqual({
      'D:/AutoWinOS/scripts/ui-capture.mjs': true
    })
  })

  it('lit un jeton qui nomme un fichier dont l extension contient un CHIFFRE (.ps1)', async () => {
    const texte = 'CausalHypothesis: resources/hdesk-tv.ps1 — delegue sans CharSet.Unicode.'
    expect(await jetonsDeCauseParFichier(texte, [], ['resources/hdesk-tv.ps1'])).toEqual({
      'resources/hdesk-tv.ps1': true
    })
  })

  // run-36461be778d0-1, reparations 1-4 : « 4 edits de D:/GIT/ContosoApp/.../PROC_SURVBOD.csproj »
  // — l'extension etait bornee a 5 caracteres, un `.csproj` (6) ne pouvait jamais etre nomme.
  it('lit un jeton qui nomme un fichier a extension LONGUE (.csproj)', async () => {
    const f = 'Z:/absent/BODACC/PROC_SURVBOD/PROC_SURVBOD.csproj' // hors disque : isole la source 2
    const texte = `CausalHypothesis: ${f} — projet deplace d'un dossier.`
    expect(await jetonsDeCauseParFichier(texte, [], [f])).toEqual({ [f]: true })
  })

  it('resout un nom de fichier SEUL quand un seul fichier edite le porte', async () => {
    const texte = 'fix-ok: boucle.ts — cause prouvee par le test rouge d abord.'
    expect(await jetonsDeCauseParFichier(texte, [], ['src/main/boucle.ts'])).toEqual({
      'src/main/boucle.ts': true
    })
  })

  it('refuse de trancher un nom AMBIGU porte par deux fichiers edites', async () => {
    const texte = 'fix-ok: index.ts corrige.'
    // Chemins SANS historique git : la source 3 lit le dernier changement REEL du fichier.
    // fix-ok: mesure le 2026-09-26 (run-0940cc5e0fcd-1) — avec 'src/main/index.ts', ce test echouait des qu'un `fix-ok:` venait d'etre ajoute au vrai src/main/index.ts (diff non commite, ou dernier commit sur n'importe quelle branche) : rouge dans la copie de travail, vert sur 8cae4db1.
    const edites = [
      'src/zz-sans-historique/main/index.ts',
      'src/zz-sans-historique/renderer/index.ts'
    ]
    expect(await jetonsDeCauseParFichier(texte, [], edites)).toEqual({})
  })

  it('reconnait un DOSSIER edite (cle porcelain sans extension) nomme sur la ligne', async () => {
    const texte = 'CausalHypothesis: .autowin-preuve/ — captures de preuve, pas un correctif.'
    expect(await jetonsDeCauseParFichier(texte, [], ['.autowin-preuve/', 'src/main/b.ts'])).toEqual({
      '.autowin-preuve/': true
    })
  })

  it('un jeton qui ne nomme AUCUN fichier ne desarme rien', async () => {
    const texte = 'check: npm test\nTout est vert, je cloture.'
    expect(await jetonsDeCauseParFichier(texte, [], ['src/main/boucle.ts'])).toEqual({})
  })

  it('le jeton ne vaut que pour la ligne : un chemin cite AILLEURS n est pas couvert', async () => {
    const texte = 'fix-ok: src/main/a.ts corrige.\nJ ai aussi touche src/main/b.ts au passage.'
    expect(await jetonsDeCauseParFichier(texte, [], ['src/main/a.ts', 'src/main/b.ts'])).toEqual({
      'src/main/a.ts': true
    })
  })
})

describe('fix-gate — ARME, et un run iteratif LEGITIME passe', () => {
  function ctx(evidence: ExecutionEvidence[], output?: string): HookContext {
    const echecVerif: ExecutionEvidence = {
      type: 'command_execution',
      kind: 'verification',
      status: 'failed',
      ok: false,
      command: 'npx vitest run',
      exitCode: 1,
      summary: 'test exit=1'
    }
    const retouches = Array.from({ length: 5 }, () => mutation(['src/main/boucle.ts']))
    return {
      event: 'pre-green',
      task: 'corrige le bug',
      cwd: 'D:\\depot',
      requireProof: true,
      evidenceOkCount: 1,
      evidence: [echecVerif, ...retouches, ...evidence],
      editsByFile: { 'src/main/boucle.ts': 6 },
      output,
      fichiersTouchesAvantLeRun: []
    }
  }
  const bus = (): ReturnType<typeof createDefaultHookBus> =>
    createDefaultHookBus(async () => ({ ok: true, exitCode: 0 }))

  it('BLOQUE un run qui edite 6 fois le meme fichier sans jamais nommer sa cause', async () => {
    const verdict = await bus().run('pre-green', ctx([mutation(['src/main/boucle.ts'])]))
    expect(verdict.reasons.join(' ')).toContain('fix-gate')
  })

  it('ne bloque PAS le meme run des qu il a depose son `fix-ok:` dans le fichier', async () => {
    const evidence = [
      mutation(['src/main/boucle.ts'], {
        diff: '+  // fix-ok: le compteur etait remis a zero par le listener, mesure hors modele\n'
      })
    ]
    const verdict = await bus().run('pre-green', ctx(evidence))
    expect(verdict.reasons.join(' ')).not.toContain('fix-gate')
  })

  /*
   * Tour 4dfe2821-f6da-4cd9-8cb8-7afba10d3df4 (puis ses reparations) : la ligne
   * `// fix-ok:` etait bien DANS src/main/orchestration/orchestrator.ts, et le refus « 6 edits sans cause
   * verifiee » revenait quand meme. La preuve de mutation reelle (workspace_delta) ne porte
   * jamais `diff` : seulement les empreintes des lignes ecrites. Le jeton se lit donc sur le
   * disque, et ne compte que si SA ligne fait partie des lignes ecrites par le run.
   */
  it('lit le `fix-ok:` ecrit par le run sur le DISQUE quand la preuve n a pas de diff', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { exactLineFingerprint } = await import('../fichiers/exact-line-fingerprint')
    const root = mkdtempSync(join(tmpdir(), 'autowin-jeton-disque-'))
    mkdirSync(join(root, 'src/main'), { recursive: true })
    const ancien = '// fix-ok: jeton d un AUTRE run, deja present'
    const neuf = '  // fix-ok: le repli manquait apres un refus du filtre'
    writeFileSync(join(root, 'src/main/boucle.ts'), `${ancien}\nconst x = 1\n${neuf}\n`)
    const reel = (lignes: string[]): ExecutionEvidence[] => [
      mutation(['src/main/boucle.ts'], {
        type: 'workspace_delta',
        workspaceRoot: root,
        writtenLineFingerprintsByPath: { 'src/main/boucle.ts': lignes.map(exactLineFingerprint) }
      })
    ]
    expect(await jetonsDeCauseParFichier(undefined, reel([neuf]), [])).toEqual({
      'src/main/boucle.ts': true
    })
    // Un jeton ancien, non ecrit par ce run, ne desarme rien.
    expect(await jetonsDeCauseParFichier(undefined, reel(['const x = 1']), [])).toEqual({})
  })

  it('ne bloque PAS non plus quand la cause est nommee dans le texte du run', async () => {
    const texte = 'CausalHypothesis: src/main/boucle.ts — le listener remet le compteur a zero.'
    const verdict = await bus().run('pre-green', ctx([mutation(['src/main/boucle.ts'])], texte))
    expect(verdict.reasons.join(' ')).not.toContain('fix-gate')
  })

  it('à la reprise de trois correctifs Codex, exige une cause par fichier et aucune pour le libellé', async () => {
    const fichiers = ['src/main/boucle.ts', 'src/main/voisine.ts']
    const ancien = mutation(fichiers, { path: fichiers.join(', ') })
    const preuves = [ancien, ancien, ancien]
    const premiere = 'CausalHypothesis: src/main/boucle.ts — le compteur repartait à zéro.'
    const seconde = 'CausalHypothesis: src/main/voisine.ts — la lecture doublait les entrées.'
    const refus = await bus().run('pre-green', ctx(preuves, premiere))
    expect(refus.blocked).toBe(true)
    expect(refus.reasons.join(' ')).toContain('3 édits de src/main/voisine.ts sans cause')
    expect(refus.reasons.join(' ')).not.toContain(ancien.path)

    const accord = await bus().run('pre-green', ctx(preuves, [premiere, seconde].join('\n')))
    expect(accord).toEqual({ blocked: false, reasons: [] })
  })
})

// tour 82a4f5d1-d92f-4d73-9f6f-cac70db65ecb (turnEvents 5:gate) : le refus fix-gate est revenu 2 fois
// et la reparation n'a pas su le lever. Boucle complete, sans modele : refus -> geste LU dans le refus -> jeton lu -> vert.
describe('fix-gate — la boucle refus -> geste dicte -> levee se referme', () => {
  it('appliquer a la lettre le geste nomme par le refus leve le refus', async () => {
    const { detectBlindFixLoop } = await import('../gates/hooks')
    const edits = { 'src/main/juge/objections-juge.ts': 4 }
    const [refus] = detectBlindFixLoop(edits, {})
    expect(refus).toBeDefined()
    const geste = /dépose dans (\S+) un commentaire `(fix-ok:)/.exec(refus.detail)
    expect(geste, refus.detail).not.toBeNull()
    const [, fichier, jeton] = geste!
    const preuve = [mutation([fichier], { diff: `+  // ${jeton} cause mesuree par le test rouge\n` })]
    const jetons = await jetonsDeCauseParFichier(undefined, preuve, Object.keys(edits))
    expect(detectBlindFixLoop(edits, jetons)).toEqual([])
  })
})

/**
 * SOURCE 3 — le jeton DEJA present dans le fichier edite.
 *
 * Mesure, tour 4e502786-4887-4101-85b3-ea2dee304091 : le refus fix-gate demandait
 * « depose dans src/main/gardes/root-execution-contract.ts un commentaire `fix-ok:` ». Le jeton a ete
 * depose (commit a9126f34), et le MEME refus est revenu au tour suivant : le compte d'edits est
 * CUMULE sur la session, alors que la source 1 ne credite le jeton que s'il fait partie des
 * lignes ecrites par CE run-ci. Un jeton depose a une reparation ne desarmait donc jamais la
 * suivante — la porte de sortie promise par le message du refus etait murée.
 */
/**
 * Un fichier NON SUIVI d'un dépôt jetable qui porte un `fix-ok:` — toutes ses lignes comptent comme
 * ajoutées. Lire le vrai `default-gate-hooks.ts` liait ces tests à son dernier commit : le rangement
 * de src/main, qui n’y change qu’un import, les faisait rougir.
 */
function fichierAvecJeton(): string {
  const dossier = realpathSync.native(mkdtempSync(join(tmpdir(), 'aw-jeton-')))
  execFileSync('git', ['init', '-q'], { cwd: dossier, windowsHide: true })
  const fichier = join(dossier, 'corrige.ts')
  writeFileSync(fichier, '// fix-ok: essai, la cause est nommee\nexport const x = 1\n', 'utf8')
  return fichier.split(sep).join('/')
}

describe('jetonsDeCauseParFichier — source 3 : le jeton deja dans le fichier edite', () => {
  it('credite un fichier edite qui porte deja son jeton sur disque', async () => {
    const cible = fichierAvecJeton()
    expect(await jetonsDeCauseParFichier(undefined, [], [cible])).toEqual({ [cible]: true })
  })
  it('ne credite pas un fichier edite sans jeton', async () => {
    expect(await jetonsDeCauseParFichier(undefined, [], ['package.json'])).toEqual({})
  })
  it('ignore un fichier introuvable sans lever', async () => {
    expect(await jetonsDeCauseParFichier(undefined, [], ['src/main/neant-xyz.ts'])).toEqual({})
  })
  it('credite le MEME fichier nomme par son chemin ABSOLU Windows (conv-597)', async () => {
    const cible = resolve(fichierAvecJeton()).split(sep).join('/')
    expect(await jetonsDeCauseParFichier(undefined, [], [cible])).toEqual({ [cible]: true })
  })
})

/**
 * SOURCE 3 DEPUIS UNE COPIE DE TRAVAIL, turnId 4e502786-4887-4101-85b3-ea2dee304091.
 * Les runs s'executent dans un worktree en HEAD detache ANTERIEUR au commit qui depose le jeton :
 * `git log -1 -- <fichier>` y renvoie l'ancien commit, le jeton reste invisible, et le meme refus
 * fix-gate revient a l'identique (4 reparations de suite).
 */
describe('jetonsDeCauseParFichier — source 3 depuis un worktree en HEAD detache', () => {
  it('credite un jeton depose par le dernier changement du depot, meme hors du HEAD local', async () => {
    const { mkdtempSync, writeFileSync: w, mkdirSync, realpathSync } = await import('node:fs')
    const { execFileSync } = await import('node:child_process')
    const { tmpdir } = await import('node:os')
    const base = mkdtempSync(resolve(realpathSync.native(tmpdir()), 'jeton-'))
    const repo = resolve(base, 'repo')
    mkdirSync(repo)
    const git = (...a: string[]): void => {
      execFileSync('git', a, { cwd: repo, stdio: 'ignore' })
    }
    git('init', '-b', 'main')
    git('config', 'user.email', 'a@b.c')
    git('config', 'user.name', 'test')
    w(resolve(repo, 'cible.ts'), 'export const x = 1\n')
    git('add', '-A')
    git('commit', '-m', 'avant')
    const avant = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim()
    w(resolve(repo, 'cible.ts'), '// fix-ok: cause mesuree\nexport const x = 1\n')
    git('add', '-A')
    git('commit', '-m', 'depose le jeton')
    const wt = resolve(base, 'wt')
    git('worktree', 'add', '--detach', wt, avant)
    const cible = resolve(wt, 'cible.ts').split(sep).join('/')
    expect(await jetonsDeCauseParFichier('', [], [cible])).toEqual({ [cible]: true })
  })
})

/**
 * LE CHEMIN RELATIF EST RELATIF À LA COPIE DU RUN, pas au dossier où tourne l'app. Lu dans ce dernier,
 * un `fix-ok:` déposé dans la copie restait invisible et le refus revenait sans issue ; à l'inverse, une
 * ligne de la version publiée pouvait couvrir des retouches de la copie qui n'en portent aucune.
 */
describe('fix-gate — le jeton se lit dans la copie du run', () => {
  afterEach(() => vi.restoreAllMocks())

  async function refusDansUneCopie(versions: { app: string; copie: string }): Promise<string> {
    const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'aw-jeton-copie-')))
    const [app, copie] = ['app', 'copie'].map((nom) => join(base, nom))
    const git = (cwd: string, ...args: string[]): void => {
      execFileSync('git', ['-c', 'user.email=a@b.c', '-c', 'user.name=test', ...args], {
        cwd,
        stdio: 'ignore',
        windowsHide: true
      })
    }
    git(base, 'init', '-q', '-b', 'main', app)
    writeFileSync(join(app, 'cible.ts'), 'export const x = 1\n')
    git(app, 'add', '-A')
    git(app, 'commit', '-q', '-m', 'depart')
    git(app, 'worktree', 'add', '-q', '--detach', copie)
    writeFileSync(join(app, 'cible.ts'), versions.app)
    writeFileSync(join(copie, 'cible.ts'), versions.copie)
    vi.spyOn(process, 'cwd').mockReturnValue(app)
    const echec = {
      type: 'command_execution',
      kind: 'verification',
      status: 'failed',
      ok: false,
      command: 'npx vitest run',
      exitCode: 1,
      summary: 'test exit=1'
    } as ExecutionEvidence
    const bus = createDefaultHookBus(async () => ({ ok: true, exitCode: 0 }))
    const verdict = await bus.run('pre-green', {
      task: 'corrige le bug',
      cwd: copie,
      requireProof: true,
      evidenceOkCount: 1,
      evidence: [echec, ...Array.from({ length: 4 }, () => mutation(['cible.ts']))],
      fichiersTouchesAvantLeRun: []
    })
    return verdict.reasons.join(' ')
  }
  const NUE = 'export const x = 2\n'
  const EXPLIQUEE = `// fix-ok: cause mesuree\n${NUE}`

  it('lit le jeton de la copie, absent du dossier de l app', async () => {
    expect(await refusDansUneCopie({ app: NUE, copie: EXPLIQUEE })).not.toContain('fix-gate')
  })

  it('refuse toujours des retouches sans jeton, même si le dossier de l app en porte un', async () => {
    expect(await refusDansUneCopie({ app: EXPLIQUEE, copie: NUE })).toContain(
      '4 édits de cible.ts sans cause'
    )
  })
})

/**
 * SOURCE 3 SUR UN FICHIER NON SUIVI — run-36461be778d0-1, reparations 1 a 3 : le refus fix-gate
 * visait D:/GIT/ContosoApp/.../BODACC/PROC_SURVBOD/PROC_SURVBOD.csproj, fichier DEPLACE donc
 * non suivi (`??`), qui portait deja son `fix-ok:` ligne 3. `git diff HEAD` ne montre rien d'un
 * fichier non suivi et `git log` n'a aucun commit : le jeton restait invisible, meme refus rejoue.
 */
describe('jetonsDeCauseParFichier — source 3 sur un fichier non suivi par git', () => {
  it('credite un fichier NON SUIVI qui porte son jeton', async () => {
    const { mkdtempSync, writeFileSync: w, realpathSync } = await import('node:fs')
    const { execFileSync } = await import('node:child_process')
    const { tmpdir } = await import('node:os')
    const repo = mkdtempSync(resolve(realpathSync.native(tmpdir()), 'jeton-nonsuivi-'))
    const git = (...a: string[]): void => {
      execFileSync('git', a, { cwd: repo, stdio: 'ignore' })
    }
    git('init', '-b', 'main')
    git('config', 'user.email', 'a@b.c')
    git('config', 'user.name', 'test')
    w(resolve(repo, 'autre.txt'), 'x\n')
    git('add', '-A')
    git('commit', '-m', 'init')
    w(resolve(repo, 'Projet.csproj'), '<Project>\n  <!-- fix-ok: cause mesuree -->\n</Project>\n')
    const cible = resolve(repo, 'Projet.csproj').split(sep).join('/')
    expect(await jetonsDeCauseParFichier('', [], [cible])).toEqual({ [cible]: true })
  })
  it('ne credite pas un fichier non suivi SANS jeton', async () => {
    const { mkdtempSync, writeFileSync: w, realpathSync } = await import('node:fs')
    const { execFileSync } = await import('node:child_process')
    const { tmpdir } = await import('node:os')
    const repo = mkdtempSync(resolve(realpathSync.native(tmpdir()), 'jeton-nonsuivi-'))
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore' })
    w(resolve(repo, 'Projet.csproj'), '<Project>\n</Project>\n')
    const cible = resolve(repo, 'Projet.csproj').split(sep).join('/')
    expect(await jetonsDeCauseParFichier('', [], [cible])).toEqual({})
  })

  /**
   * DOSSIER NON SUIVI — run « build-version-legere-0-defaut-laisse-mxtddvvu » (conv-2814) : `git
   * status` rend un dossier neuf sous la forme `tests/AnalyseDcaSignatureCheck/`, et la source 3
   * le lisait comme un fichier : « hook 'pre-green' a échoué: EISDIR », un travail vérifié refusé.
   */
  const depotAvecDossierNeuf = async (contenu: string): Promise<string> => {
    const { mkdirSync } = await import('node:fs')
    const repo = mkdtempSync(resolve(realpathSync.native(tmpdir()), 'jeton-dossier-'))
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore' })
    mkdirSync(resolve(repo, 'tests', 'Banc'), { recursive: true })
    writeFileSync(resolve(repo, 'tests', 'Banc', 'Program.cs'), contenu)
    return repo
  }
  it('lit un DOSSIER non suivi fichier par fichier et credite son jeton', async () => {
    const repo = await depotAvecDossierNeuf('// fix-ok: cause mesuree\nclass P {}\n')
    expect(await jetonsDeCauseParFichier('', [], ['tests/Banc/'], repo)).toEqual({
      'tests/Banc/': true
    })
  })
  it('ne credite pas un dossier non suivi SANS jeton, sans planter', async () => {
    const repo = await depotAvecDossierNeuf('class P {}\n')
    expect(await jetonsDeCauseParFichier('', [], ['tests/Banc/'], repo)).toEqual({})
  })
})
