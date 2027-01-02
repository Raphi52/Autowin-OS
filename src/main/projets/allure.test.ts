import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ficheInitiale, lireLaFiche } from '../../shared/fiche-projet'
import { allureDuProjet, consigneDeLAllure, type AllureDuProjet } from './allure'

let dossier: string

beforeEach(async () => {
  dossier = await mkdtemp(join(tmpdir(), 'allure-'))
})
afterEach(() => rm(dossier, { recursive: true, force: true }))

const poser = async (chemin: string, contenu = 'x'): Promise<void> => {
  await mkdir(dirname(join(dossier, chemin)), { recursive: true })
  await writeFile(join(dossier, chemin), contenu)
}
const lire = (allure: string): Promise<AllureDuProjet> =>
  allureDuProjet(lireLaFiche(`# Carnet\n\n## L’allure\n\n${allure}\n`), dossier)

const CHOISIE = 'Direction : carnet papier\nImage : maquettes/allure.png'

describe('allureDuProjet', () => {
  it('est due sur une fiche neuve', async () => {
    const fiche = lireLaFiche(ficheInitiale('garder les recettes de mamie', 'Carnet'))
    expect(await allureDuProjet(fiche, dossier)).toEqual({ etat: 'due', raison: 'jamais-choisie' })
  })

  it('reste due quand une direction est écrite sans image', async () => {
    expect(await lire('Direction : carnet papier')).toEqual({
      etat: 'due',
      raison: 'jamais-choisie'
    })
  })

  it('est faite quand l’image est dans le projet, avec ou sans son HTML', async () => {
    await poser('maquettes/allure.png')
    expect(await lire(CHOISIE)).toEqual({ etat: 'faite', image: 'maquettes/allure.png' })
    await poser('maquettes/allure.html')
    expect(await lire(CHOISIE)).toEqual({
      etat: 'faite',
      image: 'maquettes/allure.png',
      html: 'maquettes/allure.html'
    })
  })

  it('accepte un chemin écrit à la main, à la façon de Windows ou en entier', async () => {
    await poser('maquettes/allure.png')
    for (const image of [
      '.\\maquettes\\allure.png',
      `\`${join(dossier, 'maquettes', 'allure.png')}\``
    ])
      expect(await lire(`Image : ${image}`)).toEqual({
        etat: 'faite',
        image: 'maquettes/allure.png'
      })
  })

  it('redevient due quand l’image a disparu, même si le HTML est resté', async () => {
    await poser('maquettes/allure.html')
    expect(await lire(CHOISIE)).toEqual({
      etat: 'due',
      raison: 'image-disparue',
      image: 'maquettes/allure.png'
    })
  })

  it('ne compte ni une image vide, ni un dossier, ni une page, ni une image hors du projet', async () => {
    await poser('maquettes/vide.png', '')
    await mkdir(join(dossier, 'maquettes/dossier.png'))
    await poser('maquettes/allure.html')
    await poser('dehors/allure.png')
    const fiche = (image: string): ReturnType<typeof lireLaFiche> =>
      lireLaFiche(`## L’allure\nImage : ${image}`)
    for (const image of [
      'maquettes/vide.png',
      'maquettes/dossier.png',
      'maquettes/allure.html',
      '../dehors/allure.png',
      'https://exemple.fr/allure.png'
    ])
      expect(await allureDuProjet(fiche(image), join(dossier, 'maquettes'))).toMatchObject({
        etat: 'due',
        raison: 'image-disparue'
      })
  })

  it('est sans objet pour un projet sans écran, même si son résultat est une image', async () => {
    expect(await lire('Sans écran')).toEqual({ etat: 'sans-objet' })
    expect(await lire('Sans écran\n\nExemple du résultat : sortie/affiche.png')).toEqual({
      etat: 'sans-objet'
    })
  })

  it('suit la maquette rangée quand la direction parle d’un écran en moins', async () => {
    await poser('maquettes/allure.png')
    expect(
      await lire('Direction : sobre, sans écran de connexion\nImage : maquettes/allure.png')
    ).toMatchObject({ etat: 'faite' })
  })
})

describe('consigneDeLAllure', () => {
  it('donne la maquette à suivre et à comparer', () => {
    const consigne = consigneDeLAllure({
      etat: 'faite',
      image: 'maquettes/allure.png',
      html: 'maquettes/allure.html'
    })
    expect(consigne).toContain('`maquettes/allure.png`')
    expect(consigne).toContain('`maquettes/allure.html`')
    expect(consigne).toMatch(/à côté d’elle/)
  })

  it('ne cite pas un HTML absent', () => {
    expect(consigneDeLAllure({ etat: 'faite', image: 'maquettes/a.png' })).not.toContain('source')
  })

  it('n’ajoute rien quand il n’y a pas de maquette à suivre', () => {
    expect(consigneDeLAllure({ etat: 'sans-objet' })).toBe('')
    expect(consigneDeLAllure({ etat: 'due', raison: 'jamais-choisie' })).toBe('')
    expect(consigneDeLAllure({ etat: 'due', raison: 'image-disparue', image: 'a.png' })).toBe('')
  })
})
