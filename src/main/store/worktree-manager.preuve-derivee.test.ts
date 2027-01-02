import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { git, manager, nettoyerRacines, tempRepo } from './worktree-manager.test-helpers'

/** Vrais dépôts git en tmp : sous charge parallèle, le budget vitest par défaut est trop court. */
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

/**
 * LA RÉCIDIVE — corriger un DOSSIER au lieu d'une CLASSE.
 *
 * Le 2026-08-21, un run vert a bloqué sa propre publication : sa preuve vivait dans
 * `Audit/accueil-3d-anime.png`, un fichier ignoré, et la garde des « ignorés non régénérables » l'a
 * compté comme un livrable. Le correctif a ajouté `Audit/` à une liste d'exclusions écrite dossier
 * par dossier.
 *
 * Six jours plus tard, le 2026-08-27, un fil a écrit sa preuve dans
 * `artifacts/nuage-conv1425-v2.png` et s'est fait refuser TROIS fois (07:57:25, 07:57:40, 08:07:40),
 * pour 3,22 $ et zéro livraison. `.gitignore` liste `Audit/` en ligne 9 et `artifacts/` en ligne 10 :
 * deux dossiers de preuves, même rôle, lignes voisines — un seul était dans la liste.
 *
 * On arrête d'énumérer. La règle se DÉRIVE de ce que le dépôt DÉCLARE lui-même : un fichier qui vit
 * dans un dossier entièrement ignoré est dans une zone que l'auteur du projet a désignée comme
 * jetable ; il ne bloque pas la publication. Un fichier ignoré INDIVIDUELLEMENT, lui, a été nommé un
 * par un — c'est peut-être un vrai livrable, et il continue de bloquer.
 *
 * Le discriminant compte autant que le correctif : desserrer cette garde sans le vérifier
 * publierait des fichiers que personne n'a voulu committer.
 */
describe('WorktreeManager — la preuve se DÉRIVE, elle ne s’énumère plus', () => {
  afterEach(() => nettoyerRacines())

  function depotIgnorant(regles: string): string {
    const repo = tempRepo()
    writeFileSync(join(repo, '.gitignore'), regles)
    git(repo, 'add', '.gitignore')
    git(repo, 'commit', '-q', '-m', 'regles ignore')
    return repo
  }

  it('publie un run dont la preuve vit dans `artifacts/` — le cas exact de conv-1425', () => {
    // `artifacts/` n'a JAMAIS été dans la liste d'exclusions : c'est tout le défaut.
    const repo = depotIgnorant('node_modules\nout\nAudit/\nartifacts/\n')
    const wm = manager(repo)
    const path = wm.acquire('run-preuve-artifacts')
    writeFileSync(join(path, 'a.txt'), 'travail agent\n')
    mkdirSync(join(path, 'artifacts'), { recursive: true })
    writeFileSync(join(path, 'artifacts', 'nuage-conv1425-v2.png'), 'capture\n')

    expect(wm.finalize('run-preuve-artifacts')).toMatchObject({ outcome: 'merged' })
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toContain('travail agent')
  })

  it('publie aussi depuis un dossier ignoré que PERSONNE n’a prévu — la classe, pas le dossier', () => {
    // Le vrai test de la dérivation : un dossier ignoré dont aucun code d'Autowin n'a jamais entendu
    // parler. Une liste d'exclusions échouerait ici, par construction.
    const repo = depotIgnorant('node_modules\nout\npreuves-du-jour/\n')
    const wm = manager(repo)
    const path = wm.acquire('run-dossier-inedit')
    writeFileSync(join(path, 'a.txt'), 'travail agent\n')
    mkdirSync(join(path, 'preuves-du-jour'), { recursive: true })
    writeFileSync(join(path, 'preuves-du-jour', 'capture.png'), 'capture\n')

    expect(wm.finalize('run-dossier-inedit')).toMatchObject({ outcome: 'merged' })
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toContain('travail agent')
  })

  it('DISCRIMINANT — un fichier ignoré INDIVIDUELLEMENT bloque toujours', () => {
    // La garde reste une garde. Sans cette assertion, le correctif ci-dessus serait un recul
    // déguisé en progrès : on publierait des fichiers que personne n'a voulu committer.
    const repo = depotIgnorant('*.tmp\n')
    const wm = manager(repo)
    const path = wm.acquire('run-livrable-nomme')
    writeFileSync(join(path, 'result.tmp'), 'livrable ignoré\n')

    expect(wm.finalize('run-livrable-nomme')).toMatchObject({
      outcome: 'blocked',
      reason: 'ignored-deliverables',
      files: ['result.tmp']
    })
  })

  it('DISCRIMINANT — un fichier nommé à la racine bloque, même à côté d’un dossier jetable', () => {
    // Le cas mixte : la copie porte À LA FOIS une preuve jetable et un fichier nommé un par un.
    // Le refus doit tenir, et ne citer QUE le fichier qui le motive.
    const repo = depotIgnorant('artifacts/\nlivrable-*.pdf\n')
    const wm = manager(repo)
    const path = wm.acquire('run-mixte')
    mkdirSync(join(path, 'artifacts'), { recursive: true })
    writeFileSync(join(path, 'artifacts', 'preuve.png'), 'capture\n')
    writeFileSync(join(path, 'livrable-final.pdf'), 'le vrai livrable\n')

    expect(wm.finalize('run-mixte')).toMatchObject({
      outcome: 'blocked',
      reason: 'ignored-deliverables',
      files: ['livrable-final.pdf']
    })
  })

  /*
   * UN FICHIER IGNORÉ IDENTIQUE À CELUI DE LA BASE N'EST PAS UN LIVRABLE.
   *
   * Mesuré le 2026-12-25 : la copie d'un lot Uniwork (DoD cochée, 256 min) a fini rouge sur
   * `frontend/next-env.d.ts`, que Next.js régénère, identique octet pour octet à celui du projet.
   * Retirer la copie ne perd rien : la base garde les mêmes octets. Entrée qui ferait échouer ce
   * test si la règle était fausse : un `.env` modifié dans la copie, que la base n'a pas sous cette
   * forme — il doit toujours bloquer.
   */
  it('publie un run dont le fichier ignoré est identique à celui de la base ; jumeau modifié : bloque', () => {
    const repo = depotIgnorant('.env\nnext-env.d.ts\n')
    writeFileSync(join(repo, '.env'), 'PORT=3000\n')
    writeFileSync(join(repo, 'next-env.d.ts'), '/// <reference types="next" />\n')
    const wm = manager(repo)

    const identique = wm.acquire('run-env-identique')
    writeFileSync(join(identique, 'a.txt'), 'travail agent\n')
    writeFileSync(join(identique, '.env'), 'PORT=3000\n')
    writeFileSync(join(identique, 'next-env.d.ts'), '/// <reference types="next" />\n')
    expect(wm.finalize('run-env-identique')).toMatchObject({ outcome: 'merged' })
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toContain('travail agent')
    expect(readFileSync(join(repo, '.env'), 'utf8')).toBe('PORT=3000\n')

    const modifie = wm.acquire('run-env-modifie')
    writeFileSync(join(modifie, 'b.txt'), 'travail agent\n')
    writeFileSync(join(modifie, '.env'), 'PORT=4000\n')
    writeFileSync(join(modifie, 'next-env.d.ts'), '/// <reference types="next" />\n')
    expect(wm.finalize('run-env-modifie')).toMatchObject({
      outcome: 'blocked',
      reason: 'ignored-deliverables',
      files: ['.env']
    })
  })

  /*
   * CE QUE GODOT REFAIT DEPUIS UNE SOURCE PUBLIÉE N'EST PAS UN LIVRABLE. Un lot du jeu qui modifiait
   * `interface.csv` était refusé sur les `.translation` que l'import en tire. Le fichier `.import`,
   * dans git, dit lui-même ce qu'il produit : aucun nom d'extension n'est écrit ici.
   */
  describe('fichiers refaits par Godot à l’import', () => {
    const fiche = (source: string, produits: string[]): string =>
      `[remap]\n\nimporter="csv_translation"\n\n[deps]\n\nfiles=${JSON.stringify(produits)}\n\n` +
      `source_file="${source}"\ndest_files=${JSON.stringify(produits)}\n\n[params]\n\ncompress=1\n`

    function depotGodot(regles: string, racine = ''): string {
      const repo = depotIgnorant(regles)
      const dossier = join(repo, racine, 'traductions')
      mkdirSync(dossier, { recursive: true })
      writeFileSync(join(dossier, 'interface.csv'), 'cle,fr\nOUI,Oui\n')
      writeFileSync(
        join(dossier, 'interface.csv.import'),
        fiche('res://traductions/interface.csv', ['res://traductions/interface.fr.translation'])
      )
      git(repo, 'add', '-A')
      git(repo, 'commit', '-q', '-m', 'traductions')
      writeFileSync(join(dossier, 'interface.fr.translation'), 'ancien binaire\n')
      return repo
    }

    it.each(['', 'jeu'])('publie des traductions refaites (projet dans « %s »)', (racine) => {
      const repo = depotGodot('*.translation\n', racine)
      const wm = manager(repo)
      const path = wm.acquire('run-traductions')
      const dossier = join(path, racine, 'traductions')
      writeFileSync(join(dossier, 'interface.csv'), 'cle,fr\nOUI,Ouais\n')
      writeFileSync(join(dossier, 'interface.fr.translation'), 'nouveau binaire\n')

      expect(wm.finalize('run-traductions')).toMatchObject({ outcome: 'merged' })
      expect(readFileSync(join(repo, racine, 'traductions', 'interface.csv'), 'utf8')).toContain(
        'Ouais'
      )
    })

    it('DISCRIMINANT — un voisin que la fiche ne cite pas bloque toujours', () => {
      const wm = manager(depotGodot('*.translation\n'))
      const path = wm.acquire('run-traduction-a-la-main')
      writeFileSync(join(path, 'traductions', 'interface.fr.translation'), 'nouveau binaire\n')
      writeFileSync(join(path, 'traductions', 'a-la-main.translation'), 'seul exemplaire\n')

      expect(wm.finalize('run-traduction-a-la-main')).toMatchObject({
        outcome: 'blocked',
        reason: 'ignored-deliverables',
        files: ['traductions/a-la-main.translation']
      })
    })

    it('DISCRIMINANT — une source ignorée ne serait pas publiée : son produit bloque', () => {
      const wm = manager(depotGodot('*.translation\nprive.csv\n'))
      const path = wm.acquire('run-source-ignoree')
      const dossier = join(path, 'traductions')
      writeFileSync(join(dossier, 'prive.csv'), 'cle,fr\n')
      writeFileSync(
        join(dossier, 'prive.csv.import'),
        fiche('res://traductions/prive.csv', ['res://traductions/prive.fr.translation'])
      )
      writeFileSync(join(dossier, 'prive.fr.translation'), 'binaire\n')

      expect(wm.finalize('run-source-ignoree')).toMatchObject({
        outcome: 'blocked',
        reason: 'ignored-deliverables',
        files: ['traductions/prive.csv', 'traductions/prive.fr.translation']
      })
    })
  })

  /*
   * Godot copie une extension en `~<nom>` pour la charger et retire la copie en se fermant. Un Godot
   * coupé la laisse : un lot du jeu fini et testé était refusé pour elle seule.
   */
  describe('copie de travail d’une extension Godot', () => {
    const DOSSIER = 'addons/win64'
    // Plus d'un Mio, comme la vraie extension (4,1 Mio).
    const EXTENSION = Buffer.alloc(1536 * 1024, 7)

    function copieAvec(tilde: Buffer): { wm: ReturnType<typeof manager>; run: string } {
      const repo = depotIgnorant('addons/**/~*.dll*\n')
      mkdirSync(join(repo, DOSSIER), { recursive: true })
      writeFileSync(join(repo, DOSSIER, 'jeu.dll'), EXTENSION)
      git(repo, 'add', '-A')
      git(repo, 'commit', '-q', '-m', 'extension')
      const wm = manager(repo)
      const path = wm.acquire('run-extension')
      writeFileSync(join(path, 'livrable.txt'), 'fait\n')
      writeFileSync(join(path, DOSSIER, '~jeu.dll'), tilde)
      return { wm, run: 'run-extension' }
    }

    it('publie malgré la copie restée à côté de son original', () => {
      const { wm, run } = copieAvec(EXTENSION)
      expect(wm.finalize(run)).toMatchObject({ outcome: 'merged' })
    })

    it('DISCRIMINANT — un contenu différent de l’original bloque toujours', () => {
      const { wm, run } = copieAvec(Buffer.alloc(1536 * 1024, 8))
      expect(wm.finalize(run)).toMatchObject({
        outcome: 'blocked',
        reason: 'ignored-deliverables',
        files: [`${DOSSIER}/~jeu.dll`]
      })
    })
  })
})
