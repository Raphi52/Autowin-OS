import {
  mkdtempSync,
  mkdirSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import type { ChatArtifact } from '../../shared/artifacts'
import { MAX_ARTIFACT_PREVIEW_BYTES } from '../store/chat-artifact-store'
import {
  cheminsVideoCites,
  cleDeVideo,
  imagesLivreesDuTour,
  videosLivreesDuTour
} from './videos-livrees'

/**
 * LA VIDÉO FABRIQUÉE PENDANT LE TOUR ARRIVE DANS LE LECTEUR SANS QU'ON LE DEMANDE (
 * 2026-10-11).
 *
 * Constat (~22:10) : l'agent rend `D:\Autowin\.autowin-tmp\pub\autowin-os-pub-v2.mp4`
 * par ffmpeg puis écrit seulement son chemin ; l'utilisateur doit taper « /kaizen tu dois me la
 * montrer dans un lecteur ». Une IMAGE lue arrive seule dans le fil (`claude.ts`, bloc image du
 * résultat d'outil) ; une vidéo n'y arrivait que par `show_video`, qu'il fallait penser à appeler.
 *
 * Pertinent = la réponse CITE une vidéo du dossier MODIFIÉE pendant le tour. Une vidéo ancienne
 * simplement nommée ne déclenche rien ; une vidéo déjà montrée ne revient pas.
 */

let racine: string
const debut = Date.now()
vi.mock('electron', () => ({
  app: {
    getPath: (nom: string) => {
      if (nom !== 'documents') throw new Error(nom)
      return join(racine, 'Documents')
    }
  }
}))
vi.mock('./video-ffprobe', () => ({ mesurerVideo: async () => ({ ok: true, fps: 30 }) }))

function video(rel: string, ancienne = false): string {
  const chemin = join(racine, rel)
  mkdirSync(join(chemin, '..'), { recursive: true })
  writeFileSync(chemin, 'octets')
  if (ancienne) {
    const passe = new Date(debut - 3_600_000)
    utimesSync(chemin, passe, passe)
  }
  return chemin
}

const preparerOk = vi.fn(async (args: Record<string, unknown>) => ({
  ok: true as const,
  artifact: {
    id: `carte-${String(args.path)}`,
    name: String(args.path).split(/[\\/]/).pop() ?? 'v.mp4',
    mimeType: 'video/mp4',
    kind: 'video',
    size: 6,
    createdAt: 1,
    path: String(args.path)
  } as ChatArtifact,
  resume: {}
}))

beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), 'videos-livrees-'))
  preparerOk.mockClear()
})
afterEach(() => supprimerArbre(racine))

describe('imagesLivreesDuTour', () => {
  it('écarte les anciennes images, les captures de travail, les commandes et les sorties du dossier', async () => {
    const ancienne = video('Documents/Autowin/Projet/ancienne.png', true)
    const capture = video('projet/capture.png')
    const voisine = video('Documents/Autowin-bis/privee.jpg')
    const commande = video('Documents/Autowin/Projet/commande.webp')
    const lien = join(racine, 'Documents/Autowin/lien')
    symlinkSync(join(racine, 'Documents/Autowin-bis'), lien, 'junction')
    const chemins = [
      ancienne,
      capture,
      voisine,
      join(lien, 'privee.jpg'),
      'https://exemple.net/photo.png'
    ]
    const texte =
      chemins.map((p) => `[Photo](${p})`).join('\n') +
      `<cmd>${JSON.stringify({ args: { text: `[Photo](${commande.replaceAll('\\', '/')})` } })}</cmd>`
    expect(await imagesLivreesDuTour(texte, debut)).toEqual([])
  })

  it('ne retient qu’une fois les images neuves, y compris les espaces et les chemins Windows', async () => {
    const a = video('Documents/Autowin/Mon projet/photo de groupe.png')
    const b = video('Documents/Autowin/Projet/portrait.JPG')
    const texte = `[Photo](${a.replaceAll('\\', '/')}) [Original](${a}) et \`${b}\``
    const cartes = await imagesLivreesDuTour(texte, debut)
    expect(cartes.map((c) => c.path)).toEqual([a, b])
    expect(cartes.every((c) => c.openInChat)).toBe(true)
  })

  it('borne la taille et le nombre des aperçus sans perdre les photos suivantes', async () => {
    const fichiers = ['vide', 'trop-grande', 'a', 'b', 'c', 'd', 'e'].map((nom) =>
      video(`Documents/Autowin/Projet/${nom}.png`)
    )
    truncateSync(fichiers[0], 0)
    truncateSync(fichiers[1], MAX_ARTIFACT_PREVIEW_BYTES + 1)
    const texte = fichiers.map((p) => `[Photo](${p})`).join('\n')
    expect((await imagesLivreesDuTour(texte, debut)).map((c) => c.path)).toEqual(
      fichiers.slice(2, 6)
    )
  })
})

describe('cheminsVideoCites — lire les chemins de vidéo dans une réponse', () => {
  it('trouve un chemin Windows en gras + code, un relatif, un chemin de shell /d/', () => {
    const texte =
      'La pub est prête : **`D:\\Autowin\\.autowin-tmp\\pub\\autowin-os-pub-v2.mp4`**.\n' +
      'Aperçu : artifacts/video-b6-clavier/film.webm, et /d/Autowin/out/essai.mov ; fin.'
    expect(cheminsVideoCites(texte)).toEqual([
      'D:\\Autowin\\.autowin-tmp\\pub\\autowin-os-pub-v2.mp4',
      'artifacts/video-b6-clavier/film.webm',
      'D:/Autowin/out/essai.mov'
    ])
  })

  it('ignore un nom sans extension vidéo, une image, et une ponctuation finale', () => {
    expect(cheminsVideoCites('voir planche.png, notes.txt et rendu.mp4.')).toEqual(['rendu.mp4'])
  })

  it('ne lit pas le chemin d’une commande <cmd> : show_video s’en charge déjà', () => {
    const texte =
      'Je la montre. <cmd>{"name":"show_video","args":{"path":"out/film.mp4"}}</cmd> Voilà.'
    expect(cheminsVideoCites(texte)).toEqual([])
  })

  it('dédoublonne un même chemin cité deux fois', () => {
    expect(cheminsVideoCites('`out/a.mp4` puis encore out/a.mp4')).toEqual(['out/a.mp4'])
  })
})

describe('videosLivreesDuTour — quelle vidéo montrer', () => {
  it('joint une seule fois la vidéo livrée par lien dans Documents/Autowin, hors du projet', async () => {
    const chemin = video('Documents/Autowin/Projet/PROJET.mp4')
    const lien = `🎬 **[Regarder PROJET](${chemin.replaceAll('\\', '/')})**`
    const projet = join(racine, 'projet')
    const vues = new Set<string>()
    const cartes = await videosLivreesDuTour(lien, projet, debut, vues)
    expect(cartes).toMatchObject([{ kind: 'video', source: { originalPath: chemin } }])
    expect(await videosLivreesDuTour(chemin, projet, debut, vues)).toEqual([])
  })

  it('écarte les anciennes vidéos, les voisins et les jonctions hors des livraisons', async () => {
    const ancienne = video('Documents/Autowin/Projet/ancienne.mp4', true)
    const voisine = video('Documents/Autowin-bis/privee.mp4')
    const ailleurs = video('Documents/Autre/film.mp4')
    const lien = join(racine, 'Documents/Autowin/lien')
    symlinkSync(join(racine, 'Documents/Autre'), lien, 'junction')
    const texte = [
      ancienne,
      voisine,
      ailleurs,
      join(lien, 'film.mp4'),
      '../Documents/Autre/film.mp4'
    ].join(' ')
    expect(
      await videosLivreesDuTour(texte, join(racine, 'projet'), debut, new Set(), preparerOk)
    ).toEqual([])
    expect(preparerOk).not.toHaveBeenCalled()
  })

  it('montre une vidéo du dossier modifiée pendant le tour', async () => {
    const chemin = video('out/pub.mp4')
    const cartes = await videosLivreesDuTour(
      `La pub est prête : \`${chemin}\``,
      racine,
      debut,
      new Set(),
      preparerOk
    )
    expect(cartes.map((c) => c.kind)).toEqual(['video'])
    expect(preparerOk).toHaveBeenCalledWith({ path: chemin }, racine)
  })

  it('ne montre PAS une vidéo ancienne simplement citée (la v1 « restée à côté »)', async () => {
    const ancienne = video('out/pub-v1.mp4', true)
    const cartes = await videosLivreesDuTour(
      `La v1 est restée à côté : ${ancienne}`,
      racine,
      debut,
      new Set(),
      preparerOk
    )
    expect(cartes).toEqual([])
    expect(preparerOk).not.toHaveBeenCalled()
  })

  it('résout un chemin relatif au dossier du tour', async () => {
    video('out/relatif.mp4')
    const cartes = await videosLivreesDuTour(
      'rendu : out/relatif.mp4',
      racine,
      debut,
      new Set(),
      preparerOk
    )
    expect(cartes).toHaveLength(1)
  })

  it('ne remontre pas une vidéo déjà montrée ce tour, et retient celle qu’il montre', async () => {
    const chemin = video('out/deja.mp4')
    const dejaMontrees = new Set([cleDeVideo(chemin)])
    expect(await videosLivreesDuTour(chemin, racine, debut, dejaMontrees, preparerOk)).toEqual([])

    const autre = video('out/neuve.mp4')
    const vues = new Set<string>()
    await videosLivreesDuTour(autre, racine, debut, vues, preparerOk)
    expect(vues.has(cleDeVideo(autre))).toBe(true)
    expect(await videosLivreesDuTour(autre, racine, debut, vues, preparerOk)).toEqual([])
  })

  it('laisse à show_video la vidéo qu’il montre dans la MÊME réponse (pas deux lecteurs)', async () => {
    const chemin = video('out/doublon.mp4')
    const texte = `Voici \`${chemin}\`. <cmd>${JSON.stringify({ name: 'show_video', args: { path: chemin } })}</cmd>`
    expect(await videosLivreesDuTour(texte, racine, debut, new Set(), preparerOk)).toEqual([])
    const relatif = `Voici out/doublon.mp4 <cmd>{"name":"show_video","args":{"path":"out/doublon.mp4"}}</cmd>`
    expect(await videosLivreesDuTour(relatif, racine, debut, new Set(), preparerOk)).toEqual([])
  })

  it('une préparation qui LÈVE ne fait pas échouer le tour : la vidéo suivante passe', async () => {
    const casse = video('out/casse.mp4')
    const bonne = video('out/bonne.mp4')
    const preparer = vi.fn(async (args: Record<string, unknown>) => {
      if (String(args.path) === casse) throw new Error('ffprobe a planté')
      return preparerOk(args)
    })
    const cartes = await videosLivreesDuTour(
      `${casse} ${bonne}`,
      racine,
      debut,
      new Set(),
      preparer
    )
    expect(cartes.map((c) => c.path)).toEqual([bonne])
  })

  it('un fichier absent ou un refus de show_video ne fait rien, sans lever', async () => {
    const refus = vi.fn(async () => ({ ok: false as const, raison: 'hors du dossier' }))
    const chemin = video('out/refusee.mp4')
    expect(
      await videosLivreesDuTour(`${chemin} et out/absente.mp4`, racine, debut, new Set(), refus)
    ).toEqual([])
    expect(refus).toHaveBeenCalledTimes(1)
  })

  it('borne à 3 cartes par réponse', async () => {
    const chemins = ['a', 'b', 'c', 'd', 'e'].map((n) => video(`out/${n}.mp4`))
    const cartes = await videosLivreesDuTour(
      chemins.join(' '),
      racine,
      debut,
      new Set(),
      preparerOk
    )
    expect(cartes).toHaveLength(3)
  })

  it('sans dossier de travail, ne montre rien', async () => {
    const chemin = video('out/x.mp4')
    expect(await videosLivreesDuTour(chemin, '', debut, new Set(), preparerOk)).toEqual([])
  })
})
