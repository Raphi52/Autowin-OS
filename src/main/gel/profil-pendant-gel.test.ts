import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { DOSSIER_DES_PROFILS, INDEX_DES_PROFILS } from './profil-pendant-gel'

/*
 * Le motif de « notre code » est celui du bundle en production ; l'enfant de ce test est un fichier
 * `enfant.mts`, donc le motif est passé en réglage. C'est le seul réglage qui change pour le test.
 */

/*
 * Le profileur ne voit que le thread PRINCIPAL du processus (`connectToMainThread`), et Vitest fait
 * tourner ce fichier dans un worker : le gel doit donc avoir lieu dans un processus à part, sur son
 * principal. L'enfant charge le vrai module, par `tsx` : le Node 20 du poste ne lit pas le TypeScript seul.
 *
 * LE GEL À GARDER DURE UN TEMPS DE CALCUL, PAS UN TEMPS D'HORLOGE. Poste chargé, V8 attend que Windows
 * donne la main à son fil d'échantillonnage : `Profiler.start` a tenu le principal jusqu'à 11 s, pour
 * 15 à 47 ms de calcul. Une boucle bornée par l'horloge était alors finie quand le profil commençait :
 * il ne couvrait rien, et il était jeté à raison (3 passages rouges sur 6). Un vrai gel est un travail
 * à finir ; mesuré en temps de calcul, celui-ci continue après l'attente.
 *
 * L'ARRÊT ATTEND LE PROFIL, PAS UN DÉLAI : `Profiler.stop` a pris 11 s dans la même mesure, et
 * l'instrument était coupé avant d'avoir écrit. Sans profil au bout d'une minute, l'essai est rouge.
 */
function jouerDansUnProcessusAPart(dir: string, corps: string): Promise<void> {
  const module = pathToFileURL(join(__dirname, 'profil-pendant-gel.ts')).href
  const script = join(dir, 'enfant.mts')
  writeFileSync(
    script,
    `import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { demarrerProfilPendantGel, lireNomDuGelProfile } from ${JSON.stringify(module)}
const dir = ${JSON.stringify(dir)}
const index = ${JSON.stringify(join(dir, DOSSIER_DES_PROFILS, INDEX_DES_PROFILS))}
const attendre = (ms) => new Promise((r) => setTimeout(r, ms))
async function attendreLeProfil(depuis) {
  const limite = Date.now() + 60_000
  while (Date.now() < limite) {
    const lignes = existsSync(index) ? readFileSync(index, 'utf8').trim().split(/\\n/) : []
    if (lignes.some((l) => l && Date.parse(JSON.parse(l).fin) > depuis)) return
    await attendre(100)
  }
}
${corps}`
  )
  return new Promise((ok, ko) =>
    execFile(
      process.execPath,
      ['--import', 'tsx', script],
      { timeout: 170_000 },
      (erreur, _sortie, erreurs) => (erreur ? ko(new Error(`${erreur.message}\n${erreurs}`)) : ok())
    )
  )
}

/**
 * Le code d'une fonction qui calcule environ `ms` de temps processeur, sans rendre la main ni rien
 * appeler : une horloge lue dans la boucle passait parfois en haut de la pile à sa place. La quantité
 * de travail est donc fixée d'avance, étalonnée par `tours` avant que l'instrument démarre.
 */
const calculDe = (nom: string, ms: number): string =>
  `function ${nom}() { let x = 0; for (let i = tours(${ms}); i > 0; i--) x += Math.sqrt(x + 1); return x }`

const ETALON = `
function etalon() { let x = 0; for (let i = 3e8; i > 0; i--) x += Math.sqrt(x + 1); return x }
// Node 20 ne mesure que le processus entier : rien d'autre n'y calcule pendant l'étalon.
const calcul = (depuis) => (process.threadCpuUsage ?? process.cpuUsage).call(process, depuis)
const depart = calcul()
etalon()
const cout = calcul(depart)
const tours = (ms) => Math.ceil((3e8 * ms * 1000) / (cout.user + cout.system))
`

/** Seuils raccourcis ; `gelGardeMs` est la règle de durée que les deux premiers tests encadrent. */
const demarrer = (gelGardeMs: number): string => `${ETALON}
const arreter = demarrerProfilPendantGel(dir, {
  battementMs: 50, tickMs: 50, silenceAvantProfilMs: 300, gelGardeMs: ${gelGardeMs}, couvertureMinMs: 300,
  motifNotreCode: 'enfant[.]mts$'
})
${calculDe('boucleQuiGeleExpres', 3_000)}
await attendre(500)
`

/* Le nom se lit dès le retour de la boucle, comme le détecteur le fait à son réveil. */
const GEL_COURT_PUIS_LONG = `${demarrer(1_500)}
function geleCourtExpres() { const fin = Date.now() + 700; let x = 0; while (Date.now() < fin) x += Math.sqrt(x + 1); return x }
geleCourtExpres()
await attendre(800)
const debutDuLong = Date.now()
boucleQuiGeleExpres()
const finDuLong = Date.now()
const nom = lireNomDuGelProfile() ?? null
writeFileSync(dir + '/vu.json', JSON.stringify({ nom, debutDuLong, finDuLong }))
await attendreLeProfil(debutDuLong)
arreter()
`

/*
 * Le même gel, avec un seuil qu'aucune lenteur du poste n'atteint. Un profil jeté ne laisse pas de
 * trace : c'est le NOM du gel suivant qui prouve que l'instrument en a fini avec le premier, puisqu'il
 * ne commence un gel qu'une fois le précédent traité.
 */
const MEME_GEL_SOUS_LE_SEUIL = `${demarrer(600_000)}
${calculDe('gelSuivant', 1_500)}
boucleQuiGeleExpres()
let nom
for (let essai = 0; essai < 10 && nom !== 'gelSuivant'; essai++) {
  await attendre(800)
  gelSuivant()
  nom = lireNomDuGelProfile()
}
writeFileSync(dir + '/vu.json', JSON.stringify({ nom }))
arreter()
`

describe('profil CPU pendant un gel du processus principal', () => {
  it('garde le profil du gel long, qui nomme la fonction, et jette le gel court', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'profil-gel-'))
    await jouerDansUnProcessusAPart(dir, GEL_COURT_PUIS_LONG)
    const vu = JSON.parse(readFileSync(join(dir, 'vu.json'), 'utf8'))

    const index = join(dir, DOSSIER_DES_PROFILS, INDEX_DES_PROFILS)
    expect(existsSync(index)).toBe(true)
    const lignes = readFileSync(index, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
    // Rien sous le seuil de garde, et le gel long gardé une seule fois.
    expect(lignes.filter((l) => l.gelMs < 1500)).toEqual([])
    const duLong = lignes.filter((l) => Date.parse(l.fin) > vu.debutDuLong)
    expect(duLong).toHaveLength(1)
    const [entree] = duLong
    expect(entree.schema).toBe('autowin.gel-profil/v1')
    expect(Date.parse(entree.fin)).toBeGreaterThan(Date.parse(entree.debut))

    const profil = JSON.parse(readFileSync(join(dir, DOSSIER_DES_PROFILS, entree.fichier), 'utf8'))
    expect(profil.samples.length).toBeGreaterThan(50)

    /*
     * Le NOM vient des relevés de pile, pas du profil : la boucle, compilée à la volée avant que le
     * profileur démarre, y sort sans nom (mesuré, voir l'en-tête du module). Retirer les relevés
     * rend ce test rouge.
     */
    const { piles } = JSON.parse(readFileSync(join(dir, DOSSIER_DES_PROFILS, entree.piles), 'utf8'))
    expect(entree.releves).toBe(piles.length)
    /*
     * Un relevé demandé pendant le gel peut être servi juste après sa fin, sur ce qui tourne alors
     * (vu : un minuteur de Node). Reçu avant la fin de la boucle, il a forcément été pris dedans :
     * ceux-là doivent TOUS la nommer.
     */
    const pendantLaBoucle = (piles as Array<{ a: string; frames: string[] }>).filter(
      (p) => Date.parse(p.a) <= vu.finDuLong
    )
    expect(pendantLaBoucle.length).toBeGreaterThanOrEqual(3)
    const sommets = pendantLaBoucle.map((p) => p.frames[0] ?? '')
    const etrangers = sommets.filter((f) => !/^boucleQuiGeleExpres .*enfant\.mts:\d+:\d+$/.test(f))
    expect(etrangers).toEqual([])
    // Position de DÉBUT de la fonction : tous les relevés de la même boucle donnent la même frame.
    expect(new Set(sommets).size).toBe(1)
    expect(JSON.stringify(piles)).not.toContain('geleCourtExpres')

    /*
     * LE NOM DU JOURNAL. fix-ok: le journal écrit « inconnu » pour les 10 gels profilés
     * (gels.jsonl, 06/11 10:57:00.222Z et suivants) parce que nommerOperationDuGel ne lit que
     * l'opération déclarée et l'accumulation, jamais le profil. Le détecteur doit donc lire le nom
     * pendant le gel, dans les relevés, et non après coup dans le classement.
     */
    expect(vu.nom).toBe('boucleQuiGeleExpres')
  }, 180_000)

  it('jette ce même gel quand il dure moins que le seuil : seule la durée décide', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'profil-gel-court-'))
    await jouerDansUnProcessusAPart(dir, MEME_GEL_SOUS_LE_SEUIL)
    expect(JSON.parse(readFileSync(join(dir, 'vu.json'), 'utf8')).nom).toBe('gelSuivant')
    expect(existsSync(join(dir, DOSSIER_DES_PROFILS))).toBe(false)
  }, 180_000)

  /*
   * AVEC LES RÉGLAGES RÉELS. Un gel de calcul de 6 s est gardé (sous l'ancien seuil de 10 s, il
   * était jeté). Son jumeau de même durée, bloqué hors JavaScript, ne laisse rien : le profileur ne
   * démarre qu'au retour. C'est pourquoi les gels « inconnu » de décembre n'ont aucun profil, et
   * pourquoi baisser le seuil seul ne les aurait pas nommés.
   */
  it('garde un gel de calcul de 6 s, et ne peut rien voir d’un blocage natif de 6 s', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'profil-gel-6s-'))
    await jouerDansUnProcessusAPart(
      dir,
      `${ETALON}
const arreter = demarrerProfilPendantGel(dir, { motifNotreCode: 'enfant[.]mts$' })
${calculDe('calculDeSixSecondes', 6_000)}
await attendre(1000)
execFileSync(process.execPath, ['-e', 'setTimeout(() => {}, 6000)'])
await attendre(2500)
const debutDuCalcul = Date.now()
calculDeSixSecondes()
await attendreLeProfil(debutDuCalcul)
arreter()
`
    )
    const racine = join(dir, DOSSIER_DES_PROFILS)
    const index = join(racine, INDEX_DES_PROFILS)
    expect(existsSync(index)).toBe(true)
    const lignes = readFileSync(index, 'utf8').trim().split('\n')
    expect(lignes).toHaveLength(1)
    expect(readFileSync(join(racine, JSON.parse(lignes[0]).piles), 'utf8')).toContain(
      'calculDeSixSecondes'
    )
  }, 180_000)
})
