import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { applyEdit, decideEdit, editDiff } from './edit-file-command'
import { AppCommandBus } from './commands'
import { supprimerArbre } from '../fichiers/fs-supprimer'

/**
 * TESTS DE REFUS D'ABORD — ce module est le seul de la journee qui donne le droit d'ECRIRE.
 *
 * Il n'existe que parce que l'agent sait desormais verifier son travail (`verify`). Les bornes ne
 * peuvent PAS etre deleguees a un outil du CLI : les patterns d'autorisation ont ete mesures
 * inoperants le meme jour (`--allowedTools "Bash(npm test)"` laissait passer `echo BONJOUR`). Donc
 * tout se joue ici.
 */
const WORKSPACE = 'C:/projet'
const file = (content: string) => (): string | null => content
const absent = (): string | null => null

describe('decideEdit — CONFINEMENT au workspace', () => {
  it('refuse une traversee de chemin', () => {
    for (const escape of [
      '../secret.txt',
      '../../Windows/System32/drivers/etc/hosts',
      'src/../../dehors.ts',
      'a/b/../../../evade.ts'
    ]) {
      const decision = decideEdit(
        { path: escape, oldText: 'a', newText: 'b' },
        WORKSPACE,
        file('a')
      )
      expect(decision.allowed).toBe(false)
      if (!decision.allowed) expect(decision.reason).toContain('hors du workspace')
    }
  })

  /*
   * MESURE (2026-09-02) : l'edition d'un fichier d'un AUTRE depot (D:\GIT\ContosoApp) a
   * ete refusee « chemin hors du workspace », alors que l'agent lisait ce depot depuis 20 tours.
   * Un chemin ABSOLU externe est donc recevable, et marque `externe`.
   */
  it('ACCEPTE un chemin absolu vers un autre depot, marque externe', () => {
    const decision = decideEdit(
      { path: 'D:/GIT/ContosoApp/Source/ULT_TT_INPI.cs', oldText: 'a', newText: 'b' },
      WORKSPACE,
      file('a')
    )
    expect(decision.allowed).toBe(true)
    if (decision.allowed) {
      expect(decision.externe).toBe(true)
      expect(decision.relativePath).toBe('D:/GIT/ContosoApp/Source/ULT_TT_INPI.cs')
    }
  })

  it('un chemin INTERIEUR n’est pas marque externe', () => {
    const decision = decideEdit(
      { path: 'C:/projet/src/app.ts', oldText: 'a', newText: 'b' },
      WORKSPACE,
      file('a')
    )
    expect(decision.allowed).toBe(true)
    if (decision.allowed) expect(decision.externe).toBe(false)
  })

  it('refuse encore les RACINES SYSTEME (elles ne sont le travail de personne)', () => {
    for (const path of ['C:/Windows/system.ini', 'C:/Program Files/app/config.txt', '/etc/hosts']) {
      const decision = decideEdit({ path, oldText: 'a', newText: 'b' }, WORKSPACE, file('a'))
      expect(decision.allowed).toBe(false)
      if (!decision.allowed) expect(decision.reason).toContain('racine système')
    }
  })

  it('refuse .git et les secrets AUSSI hors du workspace', () => {
    for (const path of ['D:/GIT/ContosoApp/.git/config', 'D:/GIT/ContosoApp/.env']) {
      const decision = decideEdit({ path, oldText: 'a', newText: 'b' }, WORKSPACE, file('a'))
      expect(decision.allowed).toBe(false)
      if (!decision.allowed) expect(decision.reason).toMatch(/protégé|sensible/)
    }
  })

  it('accepte un chemin absolu INTERIEUR au workspace', () => {
    const decision = decideEdit(
      { path: 'C:/projet/src/app.ts', oldText: 'a', newText: 'b' },
      WORKSPACE,
      file('a')
    )
    expect(decision.allowed).toBe(true)
  })

  it('refuse sans workspace resolu', () => {
    expect(
      decideEdit({ path: 'a.ts', oldText: 'a', newText: 'b' }, undefined, file('a')).allowed
    ).toBe(false)
  })
})

describe('decideEdit — FINS DE LIGNE Windows', () => {
  /*
   Un fichier CRLF refusait TOUT extrait de plusieurs lignes : l agent ecrit des sauts simples,
   le fichier en porte des doubles, et la recherche etait faite sur le texte brut. Mesure le
   2026-09-08 : deux editions rejetees de suite alors que le texte etait bien la.
  */
  const contenuWindows = ['const a = 1', 'const b = 2'].join('\r\n')

  it('accepte un extrait multi-lignes ecrit en sauts simples', () => {
    const decision = decideEdit(
      {
        path: 'a.ts',
        oldText: ['const a = 1', 'const b = 2'].join('\n'),
        newText: ['const a = 9', 'const b = 2'].join('\n')
      },
      WORKSPACE,
      file(contenuWindows)
    )
    expect(decision.allowed).toBe(true)
    if (!decision.allowed) return
    // Le remplacement porte la convention DU FICHIER : sinon l edition melangerait les deux.
    expect(decision.oldText).toContain('\r')
    expect(decision.newText).toContain('\r')
    expect(applyEdit(contenuWindows, decision.oldText, decision.newText)).toBe(
      ['const a = 9', 'const b = 2'].join('\r\n')
    )
  })

  it('laisse intact un fichier a sauts simples', () => {
    const decision = decideEdit(
      { path: 'a.ts', oldText: 'const a = 1', newText: 'const a = 9' },
      WORKSPACE,
      file(['const a = 1', 'const b = 2'].join('\n'))
    )
    expect(decision.allowed).toBe(true)
    if (!decision.allowed) return
    expect(decision.oldText).toBe('const a = 1')
  })
})

describe('decideEdit — ZONES INTERDITES', () => {
  it('refuse .git (corromprait le depot)', () => {
    const decision = decideEdit(
      { path: '.git/config', oldText: 'a', newText: 'b' },
      WORKSPACE,
      file('a')
    )
    expect(decision.allowed).toBe(false)
    if (!decision.allowed) expect(decision.reason).toContain('protégé')
  })

  it('refuse node_modules, dist et out', () => {
    for (const path of ['node_modules/pkg/index.js', 'dist/bundle.js', 'out/main/index.js']) {
      expect(decideEdit({ path, oldText: 'a', newText: 'b' }, WORKSPACE, file('a')).allowed).toBe(
        false
      )
    }
  })

  it('refuse les fichiers de secrets', () => {
    for (const path of ['.env', 'config/.env', 'auth.json', 'settings.local.json', 'keys/id_rsa']) {
      const decision = decideEdit({ path, oldText: 'a', newText: 'b' }, WORKSPACE, file('a'))
      expect(decision.allowed).toBe(false)
      if (!decision.allowed) expect(decision.reason).toMatch(/sensible|protégé/)
    }
  })
})

describe('decideEdit — REMPLACEMENT non ambigu', () => {
  it('refuse une chaine vide (elle correspondrait partout)', () => {
    expect(
      decideEdit({ path: 'a.ts', oldText: '', newText: 'x' }, WORKSPACE, file('abc')).allowed
    ).toBe(false)
  })

  it('refuse un texte INTROUVABLE', () => {
    const decision = decideEdit(
      { path: 'a.ts', oldText: 'absent', newText: 'x' },
      WORKSPACE,
      file('contenu')
    )
    expect(decision.allowed).toBe(false)
    if (!decision.allowed) expect(decision.reason).toContain('introuvable')
  })

  it('refuse un texte AMBIGU (present plusieurs fois)', () => {
    const decision = decideEdit(
      { path: 'a.ts', oldText: 'let x', newText: 'let y' },
      WORKSPACE,
      file('let x = 1\nlet x = 2')
    )
    expect(decision.allowed).toBe(false)
    if (!decision.allowed) expect(decision.reason).toContain('2 fois')
  })

  it('refuse de CREER un fichier', () => {
    const decision = decideEdit(
      { path: 'nouveau.ts', oldText: 'a', newText: 'b' },
      WORKSPACE,
      absent
    )
    expect(decision.allowed).toBe(false)
    if (!decision.allowed) expect(decision.reason).toContain('inexistant')
  })

  it('refuse un non-changement et des arguments invalides', () => {
    expect(
      decideEdit({ path: 'a.ts', oldText: 'a', newText: 'a' }, WORKSPACE, file('a')).allowed
    ).toBe(false)
    expect(decideEdit({ path: 42, oldText: 'a', newText: 'b' }, WORKSPACE, file('a')).allowed).toBe(
      false
    )
    expect(decideEdit({ path: 'a.ts', oldText: 'a' }, WORKSPACE, file('a')).allowed).toBe(false)
  })

  it('autorise le cas legitime : une occurrence unique', () => {
    const decision = decideEdit(
      { path: 'src/app.ts', oldText: 'const a = 1', newText: 'const a = 2' },
      WORKSPACE,
      file('// entete\nconst a = 1\n')
    )
    expect(decision.allowed).toBe(true)
    if (decision.allowed) expect(decision.relativePath).toBe('src/app.ts')
  })
})

describe('applyEdit / editDiff', () => {
  it('remplace UNIQUEMENT la premiere occurrence validee', () => {
    expect(applyEdit('a X b', 'X', 'Y')).toBe('a Y b')
  })

  it('ne touche a rien si le texte a disparu entre-temps', () => {
    expect(applyEdit('contenu', 'absent', 'x')).toBe('contenu')
  })

  it('rend un diff lisible', () => {
    const diff = editDiff('const a = 1', 'const a = 2')
    expect(diff).toContain('- const a = 1')
    expect(diff).toContain('+ const a = 2')
  })
})

/**
 * CABLAGE — ce point d'entree ECRIT sur disque : sa declaration doit dire la verite
 * (destructiveHint) et aucune ecriture ne doit pouvoir contourner la decision. Joue sur de vrais octets.
 */
describe('cablage de edit_file', () => {
  /** Un fichier fait de ces octets, et l'édition jouée dessus. */
  function surLeDisque(octets: Buffer | string, nom = 'module.cls') {
    const dossier = mkdtempSync(join(tmpdir(), 'autowin-edit-file-'))
    onTestFinished(() => supprimerArbre(dossier))
    const chemin = join(dossier, nom)
    writeFileSync(chemin, octets)
    const broadcast = vi.fn()
    const bus = new AppCommandBus({ executionWorkspace: dossier } as never, broadcast)
    return {
      broadcast,
      editer: (oldText: string, newText: string, path = nom) =>
        bus.runEditFile({ path, oldText, newText }, dossier),
      lire: () => readFileSync(chemin)
    }
  }

  it('est declaree DESTRUCTIVE (l’UI et l’agent doivent le savoir)', () => {
    const catalogue = new AppCommandBus({} as never, () => {}).catalog()
    const spec = catalogue.find((commande) => commande.name === 'edit_file')
    expect(spec?.annotations?.destructiveHint).toBe(true)
    expect(Object.keys(spec?.args ?? {})).toEqual(
      expect.arrayContaining(['path', 'oldText', 'newText'])
    )
  })

  it('remplace le seul extrait visé et rend un DIFF (le changement est visible, pas silencieux)', () => {
    const { editer, lire } = surLeDisque('a = 1\nb = 1\n')
    const rendu = editer('a = 1', 'a = 2')
    expect(rendu).toMatchObject({ allowed: true, path: 'module.cls' })
    expect(rendu.diff).toContain('- a = 1')
    expect(rendu.diff).toContain('+ a = 2')
    expect(lire().toString()).toBe('a = 2\nb = 1\n')
  })

  it.each([
    ['texte introuvable', 'absent', 'x', 'module.cls'],
    ['texte ambigu', '= 1', '= 2', 'module.cls'],
    ['chemin qui sort du dossier', 'a = 1', 'a = 2', '../module.cls'],
    ['caractère impossible à écrire', 'a = 1', 'a = 漢', 'module.cls']
  ])('AUCUNE ecriture sur un refus : %s', (_cas, ancien, nouveau, chemin) => {
    // Le « é » en un seul octet : le fichier n'est pas en UTF-8.
    const octets = Buffer.from("a = 1 ' équipe\r\nb = 1\r\n", 'latin1')
    const { editer, lire, broadcast } = surLeDisque(octets)
    const rendu = editer(ancien, nouveau, chemin)
    expect(rendu.allowed).toBe(false)
    expect(rendu.reason).toBeTruthy()
    expect(lire().equals(octets)).toBe(true)
    expect(broadcast).not.toHaveBeenCalled()
  })

  /**
   * RÉGRESSION (2026-08-07). `runEditFile` lisait ET écrivait en `'utf8'` codé en dur. Sur un dépôt
   * VB6 (sources en mono-octet), la lecture rendait « l'<?>quipe » au lieu de « l'équipe » — donc
   * `oldText` ne correspondait JAMAIS — et la réécriture aurait remplacé chaque accent du fichier
   * ENTIER par `EF BF BD`.
   */
  it.each([
    ['latin1', 'module.cls'],
    ['utf8', 'module.ts']
  ] as const)('préserve l’encodage du fichier : %s', (encodage, nom) => {
    const { editer, lire } = surLeDisque(
      Buffer.from('nom = "équipe"\r\nà garder\r\n', encodage),
      nom
    )
    expect(editer('"équipe"', '"été"').allowed).toBe(true)
    expect(lire().equals(Buffer.from('nom = "été"\r\nà garder\r\n', encodage))).toBe(true)
  })
})

/**
 * UN REFUS DOIT ENSEIGNER. Constate en usage reel (2026-07-29) : « texte introuvable » a fait
 * enchainer QUATRE tentatives a l'aveugle — l'agent devinait l'extrait de memoire et n'apprenait rien
 * de son echec. Ici, l'echec doit rendre les lignes REELLES pour qu'il corrige au coup suivant.
 */
describe('refus INSTRUCTIF (ce qui evite les 4 tentatives a l’aveugle)', () => {
  const CONTENT = ['export interface ScoutRow {', '  impact: string', '  effort: string', '}'].join(
    '\n'
  )

  it('un extrait presque juste rend la LIGNE REELLE avec son numero', () => {
    // L'agent croit se souvenir de « impact: number » alors que le fichier dit « string ».
    const decision = decideEdit(
      { path: 'a.ts', oldText: '  impact: number', newText: '  impact: string' },
      WORKSPACE,
      () => CONTENT
    )
    expect(decision.allowed).toBe(false)
    if (!decision.allowed) {
      expect(decision.reason).toContain('plus proches')
      expect(decision.reason).toContain('impact: string')
      expect(decision.reason).toMatch(/\d+:/) // un numero de ligne exploitable
    }
  })

  it('un extrait totalement etranger reste un refus SIMPLE (pas de bruit inutile)', () => {
    const decision = decideEdit(
      { path: 'a.ts', oldText: 'ZZZZ_totalement_absent', newText: 'x' },
      WORKSPACE,
      () => CONTENT
    )
    expect(decision.allowed).toBe(false)
    if (!decision.allowed) expect(decision.reason).toContain('relis-le')
  })

  it('un extrait AMBIGU liste les occurrences avec leurs numeros', () => {
    const twice = 'let x = 1\nautre\nlet x = 1\n'
    const decision = decideEdit(
      { path: 'a.ts', oldText: 'let x = 1', newText: 'let y = 1' },
      WORKSPACE,
      () => twice
    )
    expect(decision.allowed).toBe(false)
    if (!decision.allowed) {
      expect(decision.reason).toContain('2 fois')
      expect(decision.reason).toContain('1: let x = 1')
      expect(decision.reason).toContain('3: let x = 1')
    }
  })
})
