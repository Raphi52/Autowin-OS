/**
 * ESSAYER LE PROJET, avec de vrais processus. ENTRÉES QUI DOIVENT FAIRE ÉCHOUER CES TESTS : une commande
 * lancée sans accord, un accord qui vaut pour une autre commande, un serveur encore là après l'arrêt du
 * fil, un fichier ouvert hors du projet, la page d'un autre programme montrée à la place de celle du projet.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'
import { attendreFichier } from '../gel/ecriture-hors-fil'
import { arreterLesTravauxDuFil } from '../gardes/arret-avant-suppression'
import type { EtatDeLEssai } from '../../shared/guide-du-projet'
import {
  adresseRepond,
  EssaisDeProjet,
  poserLesEssais,
  type OptionsDesEssais
} from './essayer-le-projet'

const FIL = 'conv-1'
let racine = ''
let dossier = ''
let ouverts: string[] = []
let essais: EssaisDeProjet
const creer = (surplus: Partial<OptionsDesEssais> = {}): EssaisDeProjet =>
  new EssaisDeProjet({
    fichierDesAccords: join(racine, 'accords.json'),
    ouvrirFichier: async (chemin) => {
      ouverts.push(chemin)
      return ''
    },
    ...surplus
  })
const demande = (
  essai: Partial<{ commande: string; adresse: string; fichier: string }>
): { commande: string; adresse: string; fichier: string } => ({
  commande: '',
  adresse: '',
  fichier: '',
  ...essai
})
const portLibre = (): Promise<number> =>
  new Promise((ok) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo
      s.close(() => ok(port))
    })
  })
const attendre = async (statut: EtatDeLEssai['statut']): Promise<EtatDeLEssai> => {
  await attendreQue(() => essais.etat(FIL).statut === statut)
  return essais.etat(FIL)
}

beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), 'essai-projet-'))
  dossier = join(racine, 'projet')
  mkdirSync(dossier)
  writeFileSync(
    join(dossier, 'serveur.cjs'),
    `const s = require('http').createServer((q, r) => r.end('<h1>Recettes</h1>'))
     s.listen(Number(process.argv[2]), '127.0.0.1', () => {
       if (process.argv[3]) console.log('pret sur http://127.0.0.1:' + process.argv[2])
     })`
  )
  ouverts = []
  essais = creer()
})
afterEach(async () => {
  await essais.arreterTout()
  poserLesEssais(null)
  await attendreFichier()
  rmSync(racine, { recursive: true, force: true })
})

describe('l’accord de l’utilisateur', () => {
  const ecrire = (nom: string): string =>
    `node -e "require('fs').writeFileSync('${nom}', process.cwd())"`

  it('montre la commande au premier lancement, sans la lancer ; acceptée, elle part dans le projet', async () => {
    const essai = demande({ commande: ecrire('a.txt') })
    expect(await essais.demarrer(FIL, dossier, essai)).toMatchObject({
      statut: 'accord',
      aAccepter: essai.commande,
      dossier,
      tourne: false
    })
    expect(existsSync(join(dossier, 'a.txt'))).toBe(false)
    await essais.demarrer(FIL, dossier, essai, essai.commande)
    await attendre('termine')
    expect(existsSync(join(dossier, 'a.txt'))).toBe(true)
  })

  it('ne redemande pas la même commande, même après un redémarrage ; changée, elle redemande', async () => {
    const essai = demande({ commande: ecrire('a.txt') })
    await essais.demarrer(FIL, dossier, essai, essai.commande)
    await attendre('termine')
    await attendreFichier()
    essais = creer()
    expect((await essais.demarrer(FIL, dossier, essai)).statut).not.toBe('accord')
    await attendre('termine')

    const changee = demande({ commande: ecrire('b.txt') })
    expect(await essais.demarrer(FIL, dossier, changee)).toMatchObject({
      statut: 'accord',
      aAccepter: changee.commande
    })
    // L'écran montrait encore l'ancienne : l'accepter ne vaut pas pour la nouvelle.
    expect((await essais.demarrer(FIL, dossier, changee, essai.commande)).statut).toBe('accord')
    expect(existsSync(join(dossier, 'b.txt'))).toBe(false)
  })

  it('un accord ne vaut que pour son dossier', async () => {
    const essai = demande({ commande: ecrire('a.txt') })
    await essais.demarrer(FIL, dossier, essai, essai.commande)
    await attendre('termine')
    expect((await essais.demarrer(FIL, racine, essai)).statut).toBe('accord')
  })

  it('refuse une commande qui cache des signes', async () => {
    const commande = 'echo bonjour \u202E && dir'
    expect(await essais.demarrer(FIL, dossier, demande({ commande }), commande)).toMatchObject({
      statut: 'echec',
      raison: 'illisible'
    })
  })

  it('montre en entier une commande de plusieurs lignes, et les joue toutes', async () => {
    const commande = `${ecrire('a.txt')}\n${ecrire('b.txt')}`
    const { aAccepter } = await essais.demarrer(FIL, dossier, demande({ commande }))
    expect(aAccepter).toBe(`${ecrire('a.txt')} && ${ecrire('b.txt')}`)
    await essais.demarrer(FIL, dossier, demande({ commande }), aAccepter)
    await attendre('termine')
    expect(existsSync(join(dossier, 'b.txt'))).toBe(true)
  })
})

describe('ce que l’essai montre', () => {
  it('la page de la fiche, dès qu’elle répond', async () => {
    const port = await portLibre()
    const essai = demande({
      commande: `node serveur.cjs ${port}`,
      adresse: `http://127.0.0.1:${port}`
    })
    await essais.demarrer(FIL, dossier, essai, essai.commande)
    expect(await attendre('ouvert')).toMatchObject({
      adresse: `http://127.0.0.1:${port}/`,
      tourne: true
    })
  })

  it('sans adresse dans la fiche, celle que la commande annonce', async () => {
    const port = await portLibre()
    const commande = `node serveur.cjs ${port} dire`
    await essais.demarrer(FIL, dossier, demande({ commande }), commande)
    expect((await attendre('ouvert')).adresse).toBe(`http://127.0.0.1:${port}/`)
  })

  it('pas la page d’un autre programme qui tenait déjà cette adresse', async () => {
    const autre: Server = createServer((_q, r) => r.end('autre'))
    await new Promise<void>((ok) => autre.listen(0, '127.0.0.1', ok))
    const { port } = autre.address() as AddressInfo
    essais = creer({ delaiMuetMs: 300 })
    const essai = demande({
      commande: 'node -e "setInterval(() => {}, 1000)"',
      adresse: `http://127.0.0.1:${port}`
    })
    await essais.demarrer(FIL, dossier, essai, essai.commande)
    expect(await attendre('echec')).toMatchObject({ raison: 'muet', tourne: true })
    await new Promise((ok) => autre.close(ok))
  })

  it('une commande qui échoue : son code et ses derniers mots', async () => {
    const commande = 'node -e "console.error(\'module absent\'); process.exit(3)"'
    await essais.demarrer(FIL, dossier, demande({ commande }), commande)
    expect(await attendre('echec')).toMatchObject({
      raison: 'commande',
      code: 3,
      tourne: false,
      lignes: ['module absent']
    })
  })

  it('une page du projet sans accord ; un programme seulement sur accord', async () => {
    writeFileSync(join(dossier, 'index.html'), '<h1>Recettes</h1>')
    writeFileSync(join(dossier, 'jeu.bat'), 'echo')
    const page = await essais.demarrer(FIL, dossier, demande({ fichier: 'index.html' }))
    expect(page).toMatchObject({ statut: 'ouvert', tourne: false })
    expect(page.adresse).toMatch(/^file:.*\/projet\/index\.html$/)

    const jeu = demande({ fichier: 'jeu.bat' })
    expect((await essais.demarrer(FIL, dossier, jeu)).statut).toBe('accord')
    expect(ouverts).toEqual([])
    expect((await essais.demarrer(FIL, dossier, jeu, 'jeu.bat')).statut).toBe('ouvert')
    expect(ouverts).toEqual([join(dossier, 'jeu.bat')])
  })

  it('jamais un fichier hors du projet', async () => {
    writeFileSync(join(racine, 'dehors.html'), 'non')
    for (const fichier of ['../dehors.html', join(racine, 'dehors.html')])
      expect(await essais.demarrer(FIL, dossier, demande({ fichier }))).toMatchObject({
        statut: 'echec',
        raison: 'fichier'
      })
  })

  it('un site lointain demande l’accord, et n’est pas ouvert à la place d’une commande', async () => {
    const adresse = 'https://exemple.test/'
    expect(await essais.demarrer(FIL, dossier, demande({ adresse }))).toMatchObject({
      statut: 'accord',
      aAccepter: adresse
    })
    expect(
      await essais.demarrer(FIL, dossier, demande({ commande: 'node x.js', adresse }))
    ).toMatchObject({ statut: 'accord', aAccepter: 'node x.js' })
  })
})

describe('l’arrêt', () => {
  const servir = async (): Promise<string> => {
    const port = await portLibre()
    const adresse = `http://127.0.0.1:${port}/`
    const essai = demande({ commande: `node serveur.cjs ${port}`, adresse })
    await essais.demarrer(FIL, dossier, essai, essai.commande)
    await attendre('ouvert')
    expect(await adresseRepond(adresse)).toBe(true)
    return adresse
  }

  it('à la fermeture de l’app, le serveur ne répond plus', async () => {
    const adresse = await servir()
    await essais.arreterTout()
    await attendreQue(async () => !(await adresseRepond(adresse)))
    expect(essais.etat(FIL).statut).toBe('arrete')
  })

  it('à la suppression du fil aussi', async () => {
    poserLesEssais(essais)
    const adresse = await servir()
    await arreterLesTravauxDuFil(FIL, { couperLeRun: () => false })
    await attendreQue(async () => !(await adresseRepond(adresse)))
    expect(essais.etat(FIL).statut).toBe('arrete')
  })

  it('demandé pendant le démarrage, la commande ne part pas', async () => {
    const commande = `node -e "require('fs').writeFileSync('trop-tard.txt', '')"`
    const depart = essais.demarrer(FIL, dossier, demande({ commande }), commande)
    await essais.arreter(FIL)
    expect((await depart).statut).toBe('arrete')
    await new Promise((ok) => setTimeout(ok, 500))
    expect(existsSync(join(dossier, 'trop-tard.txt'))).toBe(false)
  })
})
