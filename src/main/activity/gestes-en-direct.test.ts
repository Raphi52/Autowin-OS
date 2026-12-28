import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cloreLesGestes,
  ecritsParUnScript,
  noterGesteEnDirect,
  suivreLesGestes,
  type AttributionDesBrouillons,
  type SuiviDesGestes
} from './gestes-en-direct'

/*
 * Un tour part à 0 s. Les gestes et les fichiers sont datés en secondes depuis ce départ : seul l'ordre
 * des événements compte, jamais la vitesse de la machine.
 */
const DEPART = Date.now() - 60 * 60_000
const a = (secondes: number): number => DEPART + secondes * 1000
const MOI = 'conv-moi'
const AUTRE = 'conv-autre'

let depot: string
let suivi: SuiviDesGestes

beforeEach(() => {
  depot = realpathSync.native(mkdtempSync(join(tmpdir(), 'gestes-en-direct-')))
  suivi = demarrerLeTour()
})
afterEach(() => {
  suivi.fermer()
  for (const fil of [MOI, AUTRE]) cloreLesGestes(fil)
  rmSync(depot, { recursive: true, force: true })
})

function demarrerLeTour(secondes = 0): SuiviDesGestes {
  const horloge = vi.spyOn(Date, 'now').mockReturnValue(a(secondes))
  const ouvert = suivreLesGestes(MOI)
  horloge.mockRestore()
  return ouvert
}

/** Le début d'une commande de terminal, comme le flux de Claude le dit : libellé coupé, commande entière à côté. */
function lancer(fil: string, commande: string, debut: number, dossier = depot): void {
  noterGesteEnDirect(
    fil,
    {
      kind: 'provider-status',
      text: `Bash · ${commande.slice(0, 120)}`,
      data: { target: commande },
      at: a(debut)
    },
    dossier
  )
}
function finir(fil: string, duree: string, fin: number): void {
  noterGesteEnDirect(fil, {
    kind: 'provider-status',
    text: `Bash terminé - ${duree}`,
    at: a(fin)
  })
}
function ecrire(chemin: string, secondes: number): void {
  const fichier = join(depot, chemin)
  mkdirSync(dirname(fichier), { recursive: true })
  writeFileSync(fichier, 'contenu\n')
  utimesSync(fichier, a(secondes) / 1000, a(secondes) / 1000)
}
const attribuer = (...chemins: string[]): Promise<AttributionDesBrouillons> =>
  suivi.attribuer(depot, chemins)

describe('deux fils écrivent dans le même dossier partagé en même temps', () => {
  it('rejeu du 22/12/2026 : chaque fichier revient au fil dont la commande le nomme', async () => {
    const monTest = 'scripts/theme-tableaux.test.mjs'
    const sonTest = 'src/renderer/src/components/FilDUnCollegue.test.tsx'
    lancer(
      AUTRE,
      `cat > .autowin-tmp/ajout-test.py <<'EOF'\np='${sonTest}'\nEOF\npython .autowin-tmp/ajout-test.py && npx vitest run ${sonTest}`,
      100
    )
    lancer(MOI, `python - <<'E'\nsub('${monTest}',[("avant","apres")])\nE`, 130)
    ecrire(sonTest, 140)
    ecrire(monTest, 150)
    finir(MOI, '3 min 49 s', 359)

    expect(await attribuer(monTest, sonTest)).toEqual({ duFil: [monTest], douteux: [] })
  })

  it('un script qui ne nomme rien : à ce fil s’il tournait seul, douteux si un autre fil tournait aussi', async () => {
    lancer(MOI, 'node scripts/generer.mjs', 10)
    ecrire('src/seul.ts', 12)
    lancer(AUTRE, 'node scripts/autre.mjs', 15)
    ecrire('src/ensemble.ts', 20)
    finir(MOI, '11 s', 21)

    expect(await attribuer('src/seul.ts', 'src/ensemble.ts')).toEqual({
      duFil: ['src/seul.ts'],
      douteux: ['src/ensemble.ts']
    })
  })

  it('un fichier que les deux commandes nomment est douteux : il peut porter le travail de l’autre', async () => {
    lancer(AUTRE, "sed -i 's/a/b/' src/commun.ts", 5)
    finir(AUTRE, '1 s', 6)
    lancer(MOI, "sed -i 's/c/d/' src/commun.ts", 10)
    ecrire('src/commun.ts', 10)
    finir(MOI, '1 s', 11)

    expect(await attribuer('src/commun.ts')).toEqual({ duFil: [], douteux: ['src/commun.ts'] })
  })

  it('lire un fichier n’est pas l’écrire, même pendant qu’un autre fil l’écrit', async () => {
    lancer(MOI, 'grep -n fond src/lu.ts; cat src/lu.ts | head -40', 10)
    lancer(AUTRE, 'node scripts/generer.mjs', 10)
    ecrire('src/lu.ts', 11)

    expect(await attribuer('src/lu.ts')).toEqual({ duFil: [], douteux: [] })
  })

  it('une commande de l’autre fil partie AVANT ce tour compte encore si elle tourne ; finie avant, non', async () => {
    suivi.fermer()
    lancer(AUTRE, 'node scripts/vieux.mjs', -50)
    suivi = demarrerLeTour()
    lancer(MOI, 'node scripts/generer.mjs', 10)
    ecrire('src/a.ts', 12)
    finir(MOI, '3 s', 13)
    expect(await attribuer('src/a.ts')).toEqual({ duFil: [], douteux: ['src/a.ts'] })

    finir(AUTRE, '55 s', 5)
    expect(await attribuer('src/a.ts')).toEqual({ duFil: ['src/a.ts'], douteux: [] })
  })
})

describe('où travaille l’autre fil', () => {
  const copie = (): string => join(depot, '.autowin-data', 'autowin-os', 'copies-de-taches', AUTRE)

  it('dans sa copie, il nomme les mêmes fichiers sans écrire dans le dossier partagé', async () => {
    lancer(AUTRE, `sed -i 's/a/b/' src/a.ts`, 10, copie())
    lancer(AUTRE, `cd "${copie()}" && python - <<E\nopen('src/a.ts','w')\nE`, 10, copie())
    lancer(MOI, "python - <<E\nopen('src/a.ts','w')\nE", 10)
    ecrire('src/a.ts', 11)
    finir(MOI, '2 s', 12)

    expect(await attribuer('src/a.ts')).toEqual({ duFil: ['src/a.ts'], douteux: [] })
  })

  it('sur un autre projet, il ne compte que si sa commande vise ce dépôt', async () => {
    const ailleurs = join(tmpdir(), 'autre-projet')
    lancer(AUTRE, 'npx vitest run src/a.ts', 10, ailleurs)
    lancer(MOI, 'node scripts/generer.mjs', 10)
    ecrire('src/a.ts', 11)
    ecrire('src/b.ts', 21)
    finir(MOI, '15 s', 25)
    expect(await attribuer('src/a.ts')).toEqual({ duFil: ['src/a.ts'], douteux: [] })

    const versIci = depot
      .replaceAll('\\', '/')
      .replace(/^([A-Za-z]):/, (_, l) => `/${l.toLowerCase()}`)
    lancer(AUTRE, `cd ${versIci} && python - <<E\nopen('src/b.ts','w')\nE`, 20, ailleurs)
    expect(await attribuer('src/b.ts')).toEqual({ duFil: [], douteux: [] })
  })
})

describe('le moment de l’écriture', () => {
  it('une tâche de fond écrit après la fin de sa commande : nommé, donc douteux, jamais repris', async () => {
    lancer(MOI, 'npx vitest run src/x.test.ts &', 10)
    finir(MOI, '1 s', 11)
    ecrire('src/x.test.ts', 40)

    expect(await attribuer('src/x.test.ts')).toEqual({ duFil: [], douteux: ['src/x.test.ts'] })
  })

  it('un fichier changé quand rien ne tournait dans ce fil n’est ni à lui, ni signalé', async () => {
    lancer(MOI, 'node scripts/generer.mjs', 10)
    finir(MOI, '2 s', 12)
    ecrire('src/a-la-main.ts', 30)

    expect(await attribuer('src/a-la-main.ts')).toEqual({ duFil: [], douteux: [] })
  })

  it('deux commandes ensemble : la fin annoncée ferme celle dont la durée colle', async () => {
    lancer(MOI, 'node scripts/longue.mjs', 0)
    lancer(MOI, 'node scripts/courte.mjs', 50)
    finir(MOI, '2 s', 52)
    ecrire('src/par-la-longue.ts', 80)
    finir(MOI, '1 min 30 s', 90)
    ecrire('src/apres.ts', 120)

    expect(await attribuer('src/par-la-longue.ts', 'src/apres.ts')).toEqual({
      duFil: ['src/par-la-longue.ts'],
      douteux: []
    })
  })

  it('la commande qui fait ouvrir la copie est refusée : elle n’a rien écrit, même nommé pendant qu’elle attend', async () => {
    lancer(MOI, "sed -i 's/a/b/' src/a.ts", 10)
    ecrire('src/a.ts', 12)
    ecrire('src/a-la-main.ts', 15)

    // Elle attend encore l'ouverture : rien ne prouve qu'elle soit l'auteur.
    expect(await attribuer('src/a.ts', 'src/a-la-main.ts')).toEqual({
      duFil: [],
      douteux: ['src/a.ts', 'src/a-la-main.ts']
    })
  })

  it('un fichier supprimé n’a plus de date : seul le fil qui le nomme en répond', async () => {
    lancer(AUTRE, 'node scripts/autre.mjs', 5)
    lancer(MOI, 'rm src/parti.ts', 10)
    finir(MOI, '1 s', 11)

    expect(await attribuer('src/parti.ts', 'src/inconnu.ts')).toEqual({
      duFil: ['src/parti.ts'],
      douteux: ['src/inconnu.ts']
    })
  })

  it('un tour coupé sans ligne de fin ne garde rien d’ouvert', async () => {
    lancer(AUTRE, 'node scripts/autre.mjs', 5)
    cloreLesGestes(AUTRE, a(8))
    lancer(MOI, 'node scripts/generer.mjs', 10)
    ecrire('src/a.ts', 12)
    finir(MOI, '3 s', 13)

    expect((await attribuer('src/a.ts')).duFil).toEqual(['src/a.ts'])
  })
})

describe('ce que la commande nomme', () => {
  it.each([
    ['le nom à côté de son dossier', 'cd src/main && sed -i s/a/b/ index.ts', true],
    ['un chemin Windows', 'python fix.py src\\main\\index.ts', true],
    ['le nom seul, dossier inconnu', 'sed -i s/a/b/ index.ts', false],
    ['un nom plus long', 'python fix.py src/main/index.tsx src/main/mon-index.ts', false]
  ])('%s', async (_cas, commande, nomme) => {
    // L'autre fil tourne aussi, sans rien nommer : seul un fichier nommé revient à ce fil.
    lancer(AUTRE, 'node scripts/autre.mjs', 9)
    lancer(MOI, commande, 10)
    ecrire('src/main/index.ts', 11)
    finir(MOI, '2 s', 12)

    expect((await attribuer('src/main/index.ts')).duFil).toEqual(nomme ? ['src/main/index.ts'] : [])
  })

  it('les outils d’édition, le terminal de l’app et ceux des autres modèles comptent aussi', async () => {
    const statut = (text: string, secondes: number): void =>
      noterGesteEnDirect(MOI, { kind: 'provider-status', text, at: a(secondes) }, depot)
    statut(`Edit · ${join(depot, 'src', 'edit.ts')}`, 10)
    statut('write_to_file : src/agy.ts', 10)
    statut('apply_patch · src/codex.ts', 10)
    const run = { name: 'run', actionId: 'n:1' }
    noterGesteEnDirect(
      MOI,
      { kind: 'command', ...run, args: { command: 'touch src/run.ts' }, at: a(10) },
      depot
    )
    statut('Edit terminé - 2 s', 12)
    statut('write_to_file terminé', 12) // agy tait parfois la durée
    statut('apply_patch échoué - 2 s', 12)
    noterGesteEnDirect(MOI, { kind: 'result', ...run, at: a(12) })
    lancer(AUTRE, 'node scripts/autre.mjs', 9)
    const chemins = ['src/edit.ts', 'src/agy.ts', 'src/codex.ts', 'src/run.ts']
    for (const chemin of chemins) ecrire(chemin, 11)

    expect(await attribuer(...chemins)).toEqual({ duFil: chemins, douteux: [] })
  })
})

describe('fichiers prouvés à un autre fil, dont le tour court encore', () => {
  const SIEN = 'src/main/git/file-par-projet.ts'
  const SCRIPT = `python - <<'E'\nsub('${SIEN}',[("avant","apres")])\nE\nnpx vitest run`

  it('rejeu du 25/12/2026 : son script nomme le fichier, une longue commande de ce fil tournait à côté', async () => {
    lancer(MOI, 'cd /d/AutreProjet && git fetch && git commit -m "docs" -- art', 10)
    lancer(AUTRE, SCRIPT, 100)
    ecrire(SIEN, 102)
    finir(AUTRE, '3 min', 280)
    finir(MOI, '6 min 10 s', 380)
    expect(await suivi.ecritsParUnAutre(depot, [SIEN])).toEqual([SIEN])
  })

  it('rien n’est donné à l’autre dès que ce fil nomme aussi le fichier', async () => {
    lancer(MOI, `node corriger.mjs ${SIEN}`, 10)
    finir(MOI, '5 s', 15)
    lancer(AUTRE, SCRIPT, 100)
    ecrire(SIEN, 102)
    expect(await suivi.ecritsParUnAutre(depot, [SIEN])).toEqual([])
  })

  it('tester un fichier n’est pas l’écrire : le script muet de ce fil reste suspect', async () => {
    lancer(MOI, 'node scripts/generer.mjs', 100)
    lancer(AUTRE, `npx vitest run ${SIEN} > sortie.txt 2>&1`, 100)
    ecrire(SIEN, 102)
    expect(await suivi.ecritsParUnAutre(depot, [SIEN])).toEqual([])
  })

  it('un fichier écrit après la fin de son script, ou sans aucun auteur, reste sans auteur', async () => {
    lancer(AUTRE, SCRIPT, 100)
    finir(AUTRE, '5 s', 105)
    ecrire(SIEN, 200)
    ecrire('src/a-la-main.ts', 200)
    expect(await suivi.ecritsParUnAutre(depot, [SIEN, 'src/a-la-main.ts'])).toEqual([])
  })
})

describe('fichiers qu’un script node ou python de ce fil a écrits', () => {
  const PIECES = 'src/ville/ville-pieces.ts'
  const RETOUCHE = "const V = process.argv[2]\nwriteFileSync(V + 'ville-pieces.ts', p)\n"
  const PAR_NODE = 'node -e "fs.writeFileSync(' + "'" + PIECES + "'" + ', s)"'
  const poser = (chemin: string, contenu: string): void => {
    ecrire(chemin, 0)
    writeFileSync(join(depot, chemin), contenu)
  }
  const prouves = (...chemins: string[]): Promise<string[]> =>
    ecritsParUnScript(MOI, depot, chemins, a(0))

  it('rejeu du 28/12/2026 : seul le script nomme le fichier, l’autre fil tournait à côté', async () => {
    poser('.autowin-tmp/retouche.mjs', RETOUCHE)
    lancer(AUTRE, 'npx vitest run src/x.test.ts', 5)
    lancer(MOI, 'npx prettier -w b.ts; node .autowin-tmp/retouche.mjs src/ville/', 10)
    ecrire(PIECES, 30)
    ecrire('src/ville/du-voisin.ts', 31)
    finir(MOI, '30 s', 40)
    expect(await prouves(PIECES, 'src/ville/du-voisin.ts')).toEqual([PIECES])
  })

  it.each([
    ['node -e', PAR_NODE],
    ['python -', "python - <<'E'\nopen('" + PIECES + "','w', newline='')\nE"],
    [
      'script créé, joué puis effacé',
      "cat > r.py <<'E'\nPath('" + PIECES + "').write_bytes(s)\nE\npython r.py; rm r.py"
    ]
  ])('porté par la commande : %s', async (_cas, commande) => {
    lancer(MOI, commande, 10)
    ecrire(PIECES, 11)
    finir(MOI, '2 s', 12)
    expect(await prouves(PIECES)).toEqual([PIECES])
  })

  it('un script qui ne fait que lire le fichier ne l’a pas écrit', async () => {
    lancer(MOI, PAR_NODE.replace('writeFileSync', 'readFileSync'), 10)
    ecrire(PIECES, 11)
    finir(MOI, '2 s', 12)
    expect(await prouves(PIECES)).toEqual([])
  })

  it('écrit hors du passage du script : pas à lui', async () => {
    lancer(MOI, PAR_NODE, 10)
    finir(MOI, '2 s', 12)
    ecrire(PIECES, 60)
    expect(await prouves(PIECES)).toEqual([])
  })

  it.each([
    ['une commande qui le nomme', "sed -i 's/a/b/' " + PIECES],
    ['un script, qui seul le nomme', 'node .autowin-tmp/retouche.mjs src/ville/']
  ])('l’autre fil l’a écrit aussi, par %s : à personne', async (_cas, commande) => {
    poser('.autowin-tmp/retouche.mjs', RETOUCHE)
    lancer(AUTRE, commande, 5)
    finir(AUTRE, '2 s', 7)
    lancer(MOI, PAR_NODE, 10)
    ecrire(PIECES, 11)
    finir(MOI, '2 s', 12)
    expect(await prouves(PIECES)).toEqual([])
  })

  it('l’autre fil ne fait que le tester : il reste à ce fil', async () => {
    lancer(AUTRE, 'npx vitest run ' + PIECES, 5)
    lancer(MOI, PAR_NODE, 10)
    ecrire(PIECES, 11)
    finir(MOI, '2 s', 12)
    expect(await prouves(PIECES)).toEqual([PIECES])
  })
})

it('rend les commandes de ce fil telles qu’il les a tapées, jamais celles d’un autre', () => {
  lancer(MOI, 'cd /D/Projet && git commit -m "Ajout"', 10)
  lancer(AUTRE, 'git push', 20)
  expect(suivi.commandes()).toEqual([
    { texte: 'Bash · cd /D/Projet && git commit -m "Ajout"', dossier: depot }
  ])
})
