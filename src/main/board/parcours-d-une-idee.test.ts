/**
 * DE L'IDÉE AU PROJET FINI, joué sur de vrais fichiers ; seuls les modèles sont simulés. ENTRÉES QUI
 * DOIVENT FAIRE ÉCHOUER CES TESTS : une étape sautée ou doublée, après un redémarrage surtout ; une étape dite
 * finie que rien ne montre ; un second fil pour éclaircir ; une promesse qu'aucune quête ne sert ; un projet
 * dit fini sans recette ; une question tranchée reposée ; un ancien fichier mal relu ; un projet d'avant qui
 * change de comportement ; un départ alors que l'enchaînement est éteint.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjetDeLaCarte } from '../../shared/carte-des-besoins'
import { ficheInitiale, lireLaFiche } from '../../shared/fiche-projet'
import type { ProjetAQuetes } from '../../shared/quetes-proposees'
import type { MessageStockePourLaCarte } from './carte-des-besoins'
import {
  QUETE_ALLURE,
  QUETE_ECLAIRCIR,
  queteDeLaPromesse,
  queteDeRecette
} from './parcours-d-une-idee'
import {
  creerQuetesProposees,
  FICHIER_DES_PROPOSITIONS,
  type QuetesProposees
} from './quetes-proposees'

const ORIGINE = 'conv-1'
const FINI = 'Tout est fait.\n\nAUTOWIN_FIN_V1'
const CAPTURE = { kind: 'action', name: 'navigateur_capture', ok: true, data: { ok: true } }

let racine: string
let projet: string
let heure: number
let fils: Record<string, { occupe: boolean; messages: MessageStockePourLaCarte[] }>
let demandes: { conversationId: string; titre: string; rang: number; statut: string }[]
let bouges: string[]
let lances: { fil: string; message: string }[]
let etude: object[]
let situe: object
let consignes: { etude: string[]; recalage: string[] }
let quetes: QuetesProposees

const fiche = (): string => readFileSync(join(projet, 'PROJET.md'), 'utf8')
const ecrire = (texte: string): void => writeFileSync(join(projet, 'PROJET.md'), texte)
const remplir = (section: string, contenu: string): void =>
  ecrire(fiche().replace(new RegExp(`(## ${section}\\n\\n)[^\\n]*`, 'u'), `$1${contenu}`))

const redemarrer = (): void => {
  quetes = creerQuetesProposees({
    racine,
    lireLaCarte: async () => ({
      projets: demandes.length
        ? [
            {
              cle: projet,
              libelle: 'recettes',
              nature: 'dossier',
              demandes: [...demandes],
              derniereActivite: heure
            } as unknown as ProjetDeLaCarte
          ]
        : []
    }),
    demander: async (_dossier, consigne) => {
      consignes.etude.push(consigne)
      return `\`\`\`json\n${JSON.stringify({ ideal: 'Le carnet de la famille', quetes: etude })}\n\`\`\``
    },
    situer: async (_fil, consigne) => {
      consignes.recalage.push(consigne)
      return JSON.stringify(situe)
    },
    prendrePlace: () => true,
    fils: {
      prets: Promise.resolve(),
      ouvrir: () => {
        const id = `conv-${Object.keys(fils).length + 1}`
        fils[id] = { occupe: false, messages: [] }
        return id
      },
      lancer: async (fil, message) => {
        lances.push({ fil, message })
        fils[fil].messages.push({ role: 'user', content: message, ts: heure })
        fils[fil].occupe = true
        return { ok: true }
      },
      lire: (id) => {
        const fil = fils[id]
        if (!fil) return undefined
        const demande = fil.messages.findLast((m) => m.role === 'user')
        return {
          occupe: fil.occupe,
          question: false,
          ...(demande ? { demande: { ts: demande.ts!, texte: demande.content! } } : {}),
          dernier: fil.messages.at(-1) as never
        }
      },
      messages: (id) => fils[id]?.messages ?? [],
      dire: (id, texte) => {
        if (fils[id].messages.some((m) => m.content === texte)) return
        fils[id].messages.push({ role: 'assistant', content: texte, ts: heure })
      },
      bouges: () => bouges.splice(0)
    },
    seule: true,
    maintenant: () => heure,
    procedure: () => 'LA MÉTHODE'
  })
}
/** Un battement, puis l'étude qu'il a lancée, puis le battement qui la suit. */
const pas = async (): Promise<ProjetAQuetes> => {
  for (let i = 0; i < 3; i++) {
    heure += 60_000
    await quetes.avancer()
    await quetes.auRepos()
  }
  return (await quetes.chemin(projet))!
}
const repondre = (fil: string, content: string, statut?: string, parts: unknown[] = []): void => {
  heure += 60_000
  fils[fil].occupe = false
  fils[fil].messages.push({
    role: 'assistant',
    content,
    status: 'completed',
    ts: heure,
    turnId: `t${heure}`,
    parts: [...parts, { kind: 'text', text: content }]
  } as unknown as MessageStockePourLaCarte)
  if (statut)
    demandes.push({ conversationId: fil, titre: `Demande ${heure}`, rang: demandes.length, statut })
}
/** L'utilisateur écrit, l'agent répond, l'app relit. */
const ecrireDans = async (fil: string, texte: string, reponse: object): Promise<void> => {
  situe = { quetes: [], neuves: [], ...reponse }
  heure += 60_000
  fils[fil].messages.push({ role: 'user', content: texte, ts: heure })
  repondre(fil, 'Bien reçu.', 'fini')
  bouges.push(fil)
  await quetes.observer()
}
const titres = (vu: ProjetAQuetes): string[] => vu.quetes.map((q) => q.titre)
const filDe = (vu: ProjetAQuetes, titre: string): string =>
  vu.quetes.find((q) => q.titre === titre)!.suivi!.fil
const quete = (titre: string, promesses: string[], surplus: object = {}): object => ({
  titre,
  moment: 'coeur',
  pourquoi: 'Rien ne le fait encore.',
  etapes: ['Le faire', 'L’essayer'],
  effort: 'court',
  promesses,
  preuve: { fichier: 'PROJET.md', citation: 'Ma famille' },
  ...surplus
})
const rapport = (promesses: object[], surplus: object = {}): string =>
  `Vu.\n\n\`\`\`json\n${JSON.stringify({ promesses, defauts: [], corriges: [], ...surplus })}\n\`\`\``
const tenue = (id: string): object => ({
  id,
  resultat: 'tenue',
  geste: 'je le fais',
  vu: 'c’est là',
  capture: true
})

const naitre = (): Promise<void> =>
  quetes.naitre({ conversationId: ORIGINE, nom: 'Recettes', dossier: projet })
const eclaircir = (): void => {
  remplir('Pour qui', 'Ma famille')
  remplir('L’usage', 'Retrouver une recette en cuisine')
  remplir('Exclu', 'Pas de comptes')
  remplir(
    'Réussi quand',
    [
      '- R1 (à faire) : J’ajoute une recette → elle est dans la liste',
      '- R2 (à faire) : Je cherche « tarte » → seules les tartes restent',
      '- R3 (à faire) : Je ferme puis je rouvre → mes recettes sont encore là'
    ].join('\n')
  )
}
const choisirLAllure = (): void => {
  mkdirSync(join(projet, 'maquettes'), { recursive: true })
  writeFileSync(join(projet, 'maquettes', 'allure.png'), 'image')
  remplir('L’allure', 'Direction : carnet papier\nImage : maquettes/allure.png')
}
const direCommentLOuvrir = (): void => remplir('Pour l’essayer', 'Démarrage : npm start')
/** Jusqu'aux quêtes de construction, chaque étape tenue. */
const jusquALaConstruction = async (): Promise<ProjetAQuetes> => {
  await naitre()
  eclaircir()
  repondre(ORIGINE, FINI, 'fini')
  await pas()
  choisirLAllure()
  repondre(ORIGINE, FINI, 'fini')
  return pas()
}
const jusquALaRecette = async (): Promise<ProjetAQuetes> => {
  let vu = await jusquALaConstruction()
  direCommentLOuvrir()
  for (let i = 0; i < 5 && !vu.quetes.some((q) => q.sorte === 'recette'); i++) {
    for (const q of vu.quetes)
      if (q.suivi && fils[q.suivi.fil].occupe) repondre(q.suivi.fil, FINI, 'prouve')
    vu = await pas()
  }
  return vu
}

beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), 'aw-parcours-'))
  projet = join(racine, 'recettes')
  mkdirSync(projet)
  ecrire(ficheInitiale('Un carnet de recettes', 'Recettes'))
  heure = new Date(2027, 0, 12, 10).getTime()
  fils = {
    [ORIGINE]: {
      occupe: true,
      messages: [{ role: 'user', content: 'Je voudrais un carnet de recettes', ts: heure }]
    }
  }
  demandes = []
  bouges = []
  lances = []
  situe = { quetes: [], neuves: [] }
  consignes = { etude: [], recalage: [] }
  etude = [
    quete('Poser les bases', ['R3'], { moment: 'bases' }),
    quete('Ajouter une recette', ['R1'], { apres: ['Poser les bases'] })
  ]
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  redemarrer()
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(racine, { recursive: true, force: true })
})

describe('tout le parcours', () => {
  it.each([
    ['d’une traite', false],
    ['en redémarrant avant chaque étape', true]
  ])('mène une idée jusqu’au projet fini, %s', async (_nom, coupe) => {
    const suite = async (): Promise<ProjetAQuetes> => {
      if (coupe) redemarrer()
      const vu = await pas()
      if (coupe) redemarrer()
      return pas().then((apres) => {
        expect(titres(apres)).toEqual(titres(vu))
        return apres
      })
    }

    // L'idée : dans le chemin tout de suite, une seule quête, menée par le fil où elle a été écrite.
    await naitre()
    await naitre()
    let vu = (await quetes.ouvrir())[0]
    expect(vu).toMatchObject({ libelle: 'Recettes', enchaine: true, abouti: false })
    expect(vu.quetes).toMatchObject([{ moment: 'eclaircir', suivi: { fil: ORIGINE } }])

    // Les questions : dire « fini » ne suffit pas, la fiche décide.
    repondre(ORIGINE, FINI, 'fini')
    vu = await suite()
    expect(titres(vu)).toEqual(['Éclaircir ton idée'])
    expect(lances.at(-1)).toMatchObject({ fil: ORIGINE })
    expect(lances.at(-1)!.message).toContain('On ne sait pas pour qui c’est.')
    expect(lances.at(-1)!.message).toContain('eclaircir.md')
    eclaircir()
    repondre(ORIGINE, FINI, 'fini')

    // L'allure : avant toute construction, dans la même conversation.
    vu = await suite()
    expect(vu.quetes).toMatchObject([{ sorte: 'allure', suivi: { fil: ORIGINE } }])
    expect(lances.at(-1)!.message).toContain('allure.md')
    expect(consignes.etude).toEqual([])
    choisirLAllure()
    repondre(ORIGINE, FINI, 'fini')

    // L'étude : chaque promesse est servie, même celle qu'elle a oubliée.
    vu = await suite()
    expect(consignes.etude).toHaveLength(1)
    expect(consignes.etude[0]).toContain('R2 : Je cherche « tarte »')
    expect(titres(vu)).toEqual(['Poser les bases', 'Ajouter une recette', 'Tenir la promesse R2'])
    const bases = filDe(vu, 'Poser les bases')
    expect(lances.filter((l) => l.fil !== ORIGINE)).toHaveLength(1)
    expect(lances.at(-1)!.message).toContain('ouvre `maquettes/allure.png`')
    expect(lances.at(-1)!.message).toContain('promesse R3')

    // Les bases, puis le cœur.
    direCommentLOuvrir()
    repondre(bases, FINI, 'prouve')
    vu = await suite()
    repondre(filDe(vu, 'Ajouter une recette'), FINI, 'prouve')
    vu = await suite()
    expect(vu.abouti).toBe(false)
    repondre(filDe(vu, 'Tenir la promesse R2'), FINI, 'prouve')

    // La recette : un fil neuf, qui trouve un écart.
    vu = await suite()
    expect(vu.quetes).toMatchObject([{ sorte: 'recette' }])
    const recette = vu.quetes[0].suivi!.fil
    expect([ORIGINE, bases]).not.toContain(recette)
    expect(vu.abouti).toBe(false)
    repondre(
      recette,
      rapport([
        tenue('R1'),
        { id: 'R2', resultat: 'ecart', geste: 'je cherche « tarte »', vu: 'tout reste affiché' },
        tenue('R3')
      ]),
      'fini',
      [CAPTURE, CAPTURE]
    )
    vu = await suite()
    expect(vu.quetes).toHaveLength(1)
    expect(vu.quetes[0].titre).toMatch(/^Réparer R2/u)
    expect(vu.abouti).toBe(false)
    expect(lireLaFiche(fiche()).promesses.map((p) => p.etat)).toEqual([
      'prouve',
      'a-faire',
      'prouve'
    ])

    // Réparé : une nouvelle recette, qui ne reprend que l'écart.
    repondre(vu.quetes[0].suivi!.fil, FINI, 'prouve')
    vu = await suite()
    expect(vu.quetes).toMatchObject([{ sorte: 'recette' }])
    expect(vu.quetes[0].suivi!.fil).not.toBe(recette)
    repondre(vu.quetes[0].suivi!.fil, rapport([tenue('R2')]), 'fini', [CAPTURE])

    // Fini : dit une fois, là où l'idée a été écrite, et plus rien ne part.
    vu = await suite()
    expect(vu).toMatchObject({ abouti: true, quetes: [], enchaine: true })
    const remises = fils[ORIGINE].messages.filter((m) => m.content?.includes('Recettes est fini'))
    expect(remises).toHaveLength(1)
    const departs = lances.length
    await suite()
    expect(lances).toHaveLength(departs)
    expect(consignes.etude).toHaveLength(1)
    expect(new Set(lances.map((l) => l.message)).size).toBe(departs)
  })

  it('un départ interrompu reprend dans le même fil, sans second message', async () => {
    await jusquALaConstruction()
    const fichier = join(racine, FICHIER_DES_PROPOSITIONS)
    const gardees = JSON.parse(readFileSync(fichier, 'utf8'))
    const bases = gardees[projet].quetes.find(
      (q: { titre: string }) => q.titre === 'Poser les bases'
    )
    const nombre = Object.keys(fils).length

    // Fermée après l'ouverture du fil, avant l'envoi.
    bases.aEnvoyer = true
    fils[bases.fil] = { occupe: false, messages: [] }
    writeFileSync(fichier, JSON.stringify(gardees))
    const avant = lances.length
    redemarrer()
    await pas()
    expect(lances.slice(avant)).toMatchObject([{ fil: bases.fil }])

    // Fermée juste après l'envoi : il y est déjà.
    writeFileSync(fichier, JSON.stringify(gardees))
    fils[bases.fil].occupe = false
    repondre(bases.fil, FINI, 'prouve')
    redemarrer()
    await pas()
    expect(lances.filter((l) => l.fil === bases.fil)).toHaveLength(2)
    expect(Object.keys(fils).length).toBe(nombre + 1)
  })
})

describe('les étapes se contrôlent', () => {
  it('éteint, rien ne part, et l’utilisateur peut rallumer', async () => {
    await naitre()
    await quetes.enchainer(projet, false)
    eclaircir()
    repondre(ORIGINE, FINI, 'fini')
    const vu = await pas()
    expect(vu).toMatchObject({ enchaine: false })
    expect(lances).toEqual([])
    await quetes.enchainer(projet, true)
    expect(lances).toMatchObject([{ fil: ORIGINE }])
  })

  it('une question écrite sans boutons attend l’utilisateur, un arrêt sans question est relancé', async () => {
    await naitre()
    repondre(ORIGINE, 'Pour qui est ce carnet ?', 'fini')
    expect((await pas()).quetes).toMatchObject([{ suivi: { etat: 'a-toi' } }])
    expect(lances).toEqual([])
    repondre(ORIGINE, 'J’ai noté ta réponse.', 'fini')
    await pas()
    expect(lances).toMatchObject([{ fil: ORIGINE }])
  })

  it('l’allure n’est pas finie sans maquette rangée, et un projet sans écran s’en passe', async () => {
    await naitre()
    eclaircir()
    repondre(ORIGINE, FINI, 'fini')
    await pas()
    repondre(ORIGINE, FINI, 'fini')
    expect((await pas()).quetes).toMatchObject([{ sorte: 'allure' }])
    expect(lances.at(-1)!.message).toContain('L’allure n’est pas encore rangée')
    remplir('L’allure', 'Sans écran')
    repondre(ORIGINE, FINI, 'fini')
    expect(titres(await pas())).toContain('Poser les bases')
  })

  it('un projet sans écran ne reçoit pas l’étape de l’allure', async () => {
    await naitre()
    eclaircir()
    remplir('L’allure', 'Sans écran')
    repondre(ORIGINE, FINI, 'fini')
    expect(titres(await pas())).toContain('Poser les bases')
    expect(lances.some((l) => l.message.includes('allure.md'))).toBe(false)
  })

  it('une recette écartée ne déclare pas le projet fini', async () => {
    const vu = await jusquALaRecette()
    const recette = vu.quetes.find((q) => q.sorte === 'recette')!
    await quetes.ecarter(projet, recette.id)
    const apres = await pas()
    expect(apres).toMatchObject({ abouti: false, quetes: [] })
    expect(fils[ORIGINE].messages.some((m) => m.content?.includes('Recettes est fini'))).toBe(false)
  })

  it('une recette qui ne trouve pas comment l’ouvrir fait réparer cela, puis recommence', async () => {
    const vu = await jusquALaRecette()
    remplir('Pour l’essayer', '_À préciser_')
    repondre(vu.quetes[0].suivi!.fil, rapport(['R1', 'R2', 'R3'].map(tenue)), 'fini', [
      CAPTURE,
      CAPTURE,
      CAPTURE
    ])
    const apres = await pas()
    expect(apres).toMatchObject({ abouti: false, quetes: [{ moment: 'bases' }] })
    direCommentLOuvrir()
    repondre(apres.quetes[0].suivi!.fil, FINI, 'prouve')
    expect((await pas()).quetes).toMatchObject([{ sorte: 'recette' }])
  })

  it('ce que seul l’utilisateur peut essayer lui est remis, et son essai décide', async () => {
    const vu = await jusquALaRecette()
    const aToi = {
      id: 'R3',
      resultat: 'a-essayer',
      geste: 'ferme ton téléphone',
      vu: 'je n’en ai pas'
    }
    repondre(vu.quetes[0].suivi!.fil, rapport([tenue('R1'), tenue('R2'), aToi]), 'fini', [
      CAPTURE,
      CAPTURE
    ])
    expect(await pas()).toMatchObject({ abouti: true, aEssayer: 1 })
    expect(fils[ORIGINE].messages.at(-1)!.content).toContain('n’attend plus que toi')

    await ecrireDans(ORIGINE, 'Après fermeture, tout a disparu', {
      essais: [
        { id: 'R3', marche: false, vu: 'tout a disparu', extrait: 'tout a disparu' },
        // Il n'en a rien dit : sa promesse déjà tenue ne bouge pas.
        { id: 'R1', marche: true, vu: '', extrait: 'la liste est bonne' }
      ]
    })
    const repare = await pas()
    expect(titres(repare)).toEqual([expect.stringMatching(/^Réparer R3/u)])
    repondre(repare.quetes[0].suivi!.fil, FINI, 'prouve')
    const encore = await pas()
    repondre(encore.quetes[0].suivi!.fil, rapport([aToi]), 'fini')
    expect(await pas()).toMatchObject({ abouti: true, aEssayer: 1 })

    await ecrireDans(ORIGINE, 'ça marche !', {
      essais: [{ id: 'R3', marche: true, vu: '', extrait: 'ça marche' }]
    })
    const fin = await pas()
    expect(fin).toMatchObject({ abouti: true, quetes: [] })
    expect(fin.aEssayer).toBeUndefined()
    expect(fiche()).toMatch(/R3 \(prouvé\).*essayé par toi/u)
  })
})

describe('une envie écrite en route', () => {
  const ENVIE = 'Je voudrais aussi imprimer une recette'
  const neuve = {
    neuves: [
      {
        titre: 'Imprimer une recette',
        moment: 'coeur',
        pourquoi: 'Tu veux la poser à côté du four.',
        etapes: ['L’ajouter', 'L’essayer'],
        effort: 'court',
        extrait: 'imprimer une recette',
        promesse: 'Je touche « Imprimer » → la recette sort sur une page'
      }
    ]
  }

  it('entre dans la fiche et dans le chemin, une fois, sans rouvrir ce qui est tranché', async () => {
    await jusquALaConstruction()
    const avant = fiche()
    await ecrireDans(ORIGINE, ENVIE, neuve)
    redemarrer()
    bouges.push(ORIGINE)
    await quetes.observer()
    const vu = await pas()
    expect(titres(vu).filter((t) => t === 'Imprimer une recette')).toHaveLength(1)
    expect(fiche().match(/→ la recette sort sur une page/gu)).toHaveLength(1)
    expect(fiche()).toContain('En plus : « imprimer une recette »')
    for (const ligne of avant.split('\n').filter((l) => !l.includes('À préciser')))
      expect(fiche()).toContain(ligne)
    expect(vu.quetes.some((q) => q.moment === 'eclaircir')).toBe(false)
    expect(lances.find((l) => l.message.startsWith('Imprimer'))!.message).toContain('promesse R4')
  })

  it('remet un projet fini en chemin, jusqu’à une nouvelle recette', async () => {
    const vu = await jusquALaRecette()
    repondre(vu.quetes[0].suivi!.fil, rapport(['R1', 'R2', 'R3'].map(tenue)), 'fini', [
      CAPTURE,
      CAPTURE,
      CAPTURE
    ])
    expect((await pas()).abouti).toBe(true)
    await ecrireDans(ORIGINE, ENVIE, neuve)
    const repris = await pas()
    expect(repris).toMatchObject({ abouti: false })
    repondre(filDe(repris, 'Imprimer une recette'), FINI, 'prouve')
    const encore = await pas()
    expect(encore.quetes).toMatchObject([{ sorte: 'recette' }])
    repondre(encore.quetes[0].suivi!.fil, rapport([tenue('R4')]), 'fini', [CAPTURE])
    expect((await pas()).abouti).toBe(true)
    expect(consignes.etude).toHaveLength(1)
    expect(
      fils[ORIGINE].messages.filter((m) => m.content?.includes('Recettes est fini'))
    ).toHaveLength(1)
  })

  it('une réponse de l’entretien ne devient pas une quête', async () => {
    await naitre()
    await ecrireDans(ORIGINE, ENVIE, neuve)
    expect(consignes.recalage).toEqual([])
    expect(titres(await pas())).toEqual(['Éclaircir ton idée'])
  })
})

describe('les projets d’avant', () => {
  it('relit un ancien quetes-proposees.json sans rien perdre', async () => {
    const ancien = {
      [projet]: {
        ideal: 'Le carnet',
        enchaine: false,
        abouti: true,
        essaiLe: heure,
        etudieLe: heure,
        quetes: [
          { ...quete('Ancienne', []), id: 'a', proposeeLe: 1 },
          { ...quete('Refusée', []), id: 'b', proposeeLe: 1, choix: 'ecartee' },
          { ...quete('Faite', []), id: 'c', proposeeLe: 1, choix: 'finie', finieLe: 2, fil: 'x' },
          { ...quete('En route', []), id: 'd', proposeeLe: 1, choix: 'prise', fil: ORIGINE }
        ]
      }
    }
    const fichier = join(racine, FICHIER_DES_PROPOSITIONS)
    writeFileSync(fichier, JSON.stringify(ancien))
    redemarrer()
    const vu = (await quetes.chemin(projet))!
    expect(vu).toMatchObject({ ideal: 'Le carnet', abouti: true, enchaine: false, finies: 1 })
    expect(titres(vu)).toEqual(['En route', 'Ancienne'])
    demandes.push({ conversationId: 'x', titre: 'x', rang: 0, statut: 'prouve' })
    await quetes.ecarter(projet, 'a')
    const relu = JSON.parse(readFileSync(fichier, 'utf8'))[projet].quetes
    expect(relu.map((q: { id: string }) => q.id)).toEqual(['a', 'b', 'c', 'd'])
    expect(relu.slice(1, 3)).toEqual(ancien[projet].quetes.slice(1, 3))
  })

  it.each([
    ['sans PROJET.md', undefined],
    ['avec un PROJET.md écrit librement', '# Recettes\n\nUn carnet pour la famille.\n']
  ])('%s : ni allure, ni recette, l’étude dit la fin comme avant', async (_nom, texte) => {
    if (texte) ecrire(texte)
    else rmSync(join(projet, 'PROJET.md'))
    writeFileSync(join(projet, 'a.js'), 'const liste = []')
    demandes.push({ conversationId: 'conv-0', titre: 'x', rang: 0, statut: 'prouve' })
    const preuve = { fichier: 'a.js', citation: 'const liste' }
    etude = [
      quete('Choisir', [], { moment: 'eclaircir', preuve }),
      quete('Construire', [], { preuve })
    ]
    await quetes.enchainer(projet, true)
    let vu = await pas()
    repondre(filDe(vu, 'Choisir'), FINI, 'fini')
    vu = await pas()
    expect(lances.at(-1)!.message).toMatch(/^Construire/u)
    etude = []
    repondre(filDe(vu, 'Construire'), FINI, 'prouve')
    heure += 5 * 60 * 60_000
    vu = await pas()
    expect(vu).toMatchObject({ abouti: true, enchaine: false, quetes: [] })
    expect(lances).toHaveLength(2)
    if (texte) expect(fiche()).toBe(texte)
  })
})

it('les quêtes que l’app pose elle-même ont le pourquoi et le comment de chaque étape', () => {
  const promesse = queteDeLaPromesse({ id: 'R1', texte: 'x → y' } as never, [])
  for (const quete of [QUETE_ECLAIRCIR, QUETE_ALLURE, queteDeRecette(1), promesse]) {
    expect(quete.details, quete.titre).toHaveLength(quete.etapes.length)
    expect(quete.details!.every((d) => d.pourquoi && d.comment)).toBe(true)
  }
})
