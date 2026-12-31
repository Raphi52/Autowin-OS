import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import {
  FORMAT_DES_DEMANDES,
  TAILLE_MAX_D_UNE_DEMANDE,
  reponseLisible
} from '../../shared/fils-partages'
import {
  ENVOIS_PAR_HEURE_MAX,
  ENVOIS_SUIVIS_MAX,
  FICHIER_DES_COMPTES_AUTORISES,
  FICHIER_DES_DEMANDES_RECUES,
  JOURS_DE_VALIDITE,
  TEXTE_D_ENVOI_MAX,
  creerDemandesEntrePostes,
  ouvrirUnFilDuProjet,
  type DependancesDesDemandes,
  type EtatDesDemandesRecues
} from './demandes-entre-postes'

/** Ce qui se passe entre la lecture du journal et sa réécriture ; `null` = rien. */
const entreLectureEtEcriture = vi.hoisted(() => ({ geste: null as null | (() => Promise<void>) }))
vi.mock('./board-dossier', async (importOriginal) => {
  const vrai = await importOriginal<typeof import('./board-dossier')>()
  return {
    ...vrai,
    ecrireEntier: async (fichier: string, contenu: string): Promise<void> => {
      if (fichier.endsWith('demandes-recues.jsonl')) await entreLectureEtEcriture.geste?.()
      return vrai.ecrireEntier(fichier, contenu)
    }
  }
})

/** Le fichier que le poste n’arrive pas à supprimer (tenu, droits refusés) ; vide = aucun. */
const suppressionRefusee = vi.hoisted(() => ({ nom: '' }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const vrai = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...vrai,
    unlink: async (chemin: string): Promise<void> => {
      if (suppressionRefusee.nom && chemin.endsWith(suppressionRefusee.nom))
        throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })
      return vrai.unlink(chemin)
    }
  }
})

const temporaires: string[] = []
afterEach(() => {
  suppressionRefusee.nom = ''
  entreLectureEtEcriture.geste = null
  for (const d of temporaires.splice(0)) supprimerArbre(d)
})
const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'demandes-postes-'))
  temporaires.push(d)
  return d
}

/** Tous les fichiers sous `racine`, en chemins relatifs séparés par `/`. */
function fichiers(racine: string): string[] {
  const sortie: string[] = []
  const parcourir = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const chemin = join(d, e.name)
      if (e.isDirectory()) parcourir(chemin)
      else sortie.push(relative(racine, chemin).replace(/\\/g, '/'))
    }
  }
  parcourir(racine)
  return sortie.sort()
}

const JOUR = 86_400_000

/**
 * Un dossier de données où le poste a décoché « tout accepter » : la plupart des tests jouent les
 * gestes Accepter et Refuser, qui n'ont lieu que sur un poste qui demande son accord. Un réglage
 * déjà posé (redémarrage) est gardé.
 */
function donneesQuiDemandent(donnees = temp()): string {
  const fichier = join(donnees, FICHIER_DES_COMPTES_AUTORISES)
  if (!existsSync(fichier))
    writeFileSync(fichier, JSON.stringify({ comptes: [], toutAccepter: false }))
  return donnees
}

/**
 * Un poste : son sous-dossier du partage, son dossier de données, ses fils, et un `lancer` espion.
 * Deux postes partagent le même `partage` : c'est l'aller-retour entre deux Autowin. Sans
 * `toutAccepter: true`, il demande son accord (`donneesQuiDemandent`).
 */
function unPoste(
  partage: string,
  compte: string,
  options: Partial<DependancesDesDemandes> & {
    fils?: string[]
    donnees?: string
    toutAccepter?: boolean
  } = {}
) {
  const donnees = options.toutAccepter
    ? (options.donnees ?? temp())
    : donneesQuiDemandent(options.donnees)
  const fils = new Set(options.fils ?? [])
  const lancer = vi.fn(
    async (_id: string, _prompt: string) => ({ ok: true }) as { ok: boolean; error?: string }
  )
  const signalements: EtatDesDemandesRecues[] = []
  const poste = creerDemandesEntrePostes({
    ou: () => ({ dossier: partage, poste: compte }),
    nom: () => compte.charAt(0).toUpperCase() + compte.slice(1),
    donnees,
    filExiste: (id) => fils.has(id),
    ouvrirFil: (projet) => {
      if (projet !== 'D:\\Projet')
        return { ok: false, erreur: `Le projet « ${projet} » n'existe pas sur ce poste.` }
      fils.add('conv-neuf')
      return { ok: true, conversationId: 'conv-neuf' }
    },
    lancer,
    signaler: (etat) => signalements.push(etat),
    ...options
  })
  return {
    poste,
    lancer: (options.lancer as typeof lancer | undefined) ?? lancer,
    donnees,
    signalements
  }
}

/** Le fichier d'une demande valide d'`alice` pour `bob`, à piéger champ par champ. */
function demandeBrute(id: string, autre: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    format: FORMAT_DES_DEMANDES,
    id,
    de: { compte: 'alice', nom: 'Alice' },
    a: 'bob',
    creeA: new Date().toISOString(),
    texte: 'Relis le lot 3',
    cible: { conversationId: 'conv-7' },
    ...autre
  }
}

describe('demandes entre postes — aller-retour entre deux postes', () => {
  it('envoi → relève → accepter lance UN tour → la réponse « acceptee » est lue par l’expéditeur', async () => {
    const partage = temp()
    const alice = unPoste(partage, 'alice')
    const bob = unPoste(partage, 'bob', { fils: ['conv-7'] })

    const envoi = await alice.poste.envoyer('bob', 'Relis le lot 3', { conversationId: 'conv-7' })
    expect(envoi.ok).toBe(true)
    const id = envoi.ok ? envoi.id : ''
    // D1 : alice n'écrit que dans SON sous-dossier.
    expect(fichiers(partage)).toEqual([`alice/envois/bob/${id}.json`])
    expect((await alice.poste.mesEnvois()).envois).toMatchObject([
      { id, a: 'bob', statut: 'envoyee' }
    ])

    await bob.poste.relever()
    const recues = await bob.poste.recues()
    expect(recues.demandes).toMatchObject([
      {
        compte: 'alice',
        nom: 'Alice',
        id,
        texte: 'Relis le lot 3',
        cible: { conversationId: 'conv-7' }
      }
    ])
    // Arrivée signalée à la vue ; rien n'est parti sans accord.
    expect(bob.signalements.at(-1)?.demandes).toHaveLength(1)
    expect(bob.lancer).not.toHaveBeenCalled()

    const acceptee = await bob.poste.accepter('alice', id)
    expect(acceptee).toEqual({ ok: true, conversationId: 'conv-7' })
    expect(bob.lancer).toHaveBeenCalledTimes(1)
    expect(bob.lancer).toHaveBeenCalledWith(
      'conv-7',
      'Demande de Alice depuis son Autowin : Relis le lot 3'
    )
    // D1 : bob répond dans SON sous-dossier.
    const reponse = reponseLisible(
      readFileSync(join(partage, 'bob', 'reponses', 'alice', `${id}.json`), 'utf8')
    )
    expect(reponse).toMatchObject({ id, statut: 'acceptee', conversationId: 'conv-7' })
    expect((await bob.poste.recues()).demandes).toEqual([])

    expect((await alice.poste.mesEnvois()).envois).toMatchObject([
      { id, a: 'bob', statut: 'acceptee', conversationId: 'conv-7' }
    ])

    // Relevée encore, acceptée encore : une seule fois.
    await bob.poste.relever()
    expect(await bob.poste.accepter('alice', id)).toEqual({
      ok: false,
      erreur: 'Cette demande a déjà reçu une réponse.'
    })
    expect(bob.lancer).toHaveBeenCalledTimes(1)
  })

  it('un fil neuf du projet demandé ; un projet absent d’ici est refusé lisiblement et reste en attente', async () => {
    const partage = temp()
    const alice = unPoste(partage, 'alice')
    const bob = unPoste(partage, 'bob')

    const absent = await alice.poste.envoyer('bob', 'Ouvre un fil', {
      nouveauFil: { projet: 'E:\\Ailleurs' }
    })
    const present = await alice.poste.envoyer('bob', 'Ouvre un fil', {
      nouveauFil: { projet: 'D:\\Projet' }
    })
    await bob.poste.relever()
    const idAbsent = absent.ok ? absent.id : ''
    const idPresent = present.ok ? present.id : ''

    expect(await bob.poste.accepter('alice', idAbsent)).toEqual({
      ok: false,
      erreur: "Le projet « E:\\Ailleurs » n'existe pas sur ce poste."
    })
    expect(bob.lancer).not.toHaveBeenCalled()
    expect((await bob.poste.recues()).demandes.find((d) => d.id === idAbsent)?.erreur).toContain(
      'E:\\Ailleurs'
    )

    expect(await bob.poste.accepter('alice', idPresent)).toEqual({
      ok: true,
      conversationId: 'conv-neuf'
    })
    expect(bob.lancer).toHaveBeenCalledTimes(1)
    expect(bob.lancer).toHaveBeenCalledWith(
      'conv-neuf',
      'Demande de Alice depuis son Autowin : Ouvre un fil'
    )
  })

  it('refuser écrit « refusee », ne lance rien, et l’expéditeur le lit', async () => {
    const partage = temp()
    const alice = unPoste(partage, 'alice')
    const bob = unPoste(partage, 'bob', { fils: ['conv-7'] })
    const envoi = await alice.poste.envoyer('bob', 'Non merci', { conversationId: 'conv-7' })
    const id = envoi.ok ? envoi.id : ''
    await bob.poste.relever()

    expect(await bob.poste.refuser('alice', id)).toEqual({ ok: true })
    expect(bob.lancer).not.toHaveBeenCalled()
    expect((await alice.poste.mesEnvois()).envois).toMatchObject([{ id, statut: 'refusee' }])
    expect((await alice.poste.mesEnvois()).envois[0]).not.toHaveProperty('conversationId')
    expect(await bob.poste.accepter('alice', id)).toMatchObject({ ok: false })
    expect(bob.lancer).not.toHaveBeenCalled()
  })
})

describe('demandes entre postes — tout accepter, le réglage par défaut', () => {
  it('sans réglage, la demande d’un collègue part à la relève, une fois, et l’expéditeur le lit', async () => {
    const partage = temp()
    const alice = unPoste(partage, 'alice')
    const bob = unPoste(partage, 'bob', { fils: ['conv-7'], toutAccepter: true })
    expect((await bob.poste.recues()).toutAccepter).toBe(true)
    const envoi = await alice.poste.envoyer('bob', 'Vas-y', { conversationId: 'conv-7' })
    const id = envoi.ok ? envoi.id : ''

    await bob.poste.relever()
    await bob.poste.relever()
    expect(bob.lancer).toHaveBeenCalledTimes(1)
    expect(bob.lancer).toHaveBeenCalledWith('conv-7', 'Demande de Alice depuis son Autowin : Vas-y')
    expect((await bob.poste.recues()).demandes).toEqual([])
    expect((await alice.poste.mesEnvois()).envois).toMatchObject([{ id, statut: 'acceptee' }])
  })

  it('décoché, la demande attend l’accord, même après un redémarrage ; recoché, elle part', async () => {
    const partage = temp()
    const donnees = temp()
    const alice = unPoste(partage, 'alice')
    const bob = unPoste(partage, 'bob', { fils: ['conv-7'], donnees, toutAccepter: true })

    expect(await bob.poste.accepterToutSansDemander(false)).toEqual({
      ok: true,
      toutAccepter: false
    })
    // Rangé dans le dossier de données du poste, jamais sur le partage.
    expect(JSON.parse(readFileSync(join(donnees, FICHIER_DES_COMPTES_AUTORISES), 'utf8'))).toEqual({
      comptes: [],
      toutAccepter: false
    })
    expect(existsSync(join(partage, 'bob', FICHIER_DES_COMPTES_AUTORISES))).toBe(false)
    expect(bob.signalements.at(-1)?.toutAccepter).toBe(false)

    await alice.poste.envoyer('bob', 'Attends', { conversationId: 'conv-7' })
    const apres = unPoste(partage, 'bob', { fils: ['conv-7'], donnees, toutAccepter: true })
    await apres.poste.relever()
    await apres.poste.relever()
    expect(apres.lancer).not.toHaveBeenCalled()
    expect((await apres.poste.recues()).demandes).toHaveLength(1)

    expect(await apres.poste.accepterToutSansDemander(true)).toEqual({
      ok: true,
      toutAccepter: true
    })
    await apres.poste.relever()
    expect(apres.lancer).toHaveBeenCalledTimes(1)
  })

  it('changer un réglage ne perd pas l’autre ; une valeur qui n’est pas un booléen est refusée', async () => {
    const bob = unPoste(temp(), 'bob', { toutAccepter: true })
    await bob.poste.autoriserSansDemander('alice', true)
    await bob.poste.accepterToutSansDemander(false)
    await bob.poste.autoriserSansDemander('carol', true)
    expect(
      JSON.parse(readFileSync(join(bob.donnees, FICHIER_DES_COMPTES_AUTORISES), 'utf8'))
    ).toEqual({ comptes: ['alice', 'carol'], toutAccepter: false })
    expect(await bob.poste.accepterToutSansDemander('oui')).toMatchObject({ ok: false })
    expect((await bob.poste.recues()).toutAccepter).toBe(false)
  })

  it('un réglage illisible demande l’accord plutôt que de tout lancer', async () => {
    const partage = temp()
    const donnees = temp()
    writeFileSync(join(donnees, FICHIER_DES_COMPTES_AUTORISES), '{ pas du json')
    const alice = unPoste(partage, 'alice')
    const bob = unPoste(partage, 'bob', { fils: ['conv-7'], donnees, toutAccepter: true })
    await alice.poste.envoyer('bob', 'Lance-toi', { conversationId: 'conv-7' })
    await bob.poste.relever()
    expect(bob.lancer).not.toHaveBeenCalled()
    expect((await bob.poste.recues()).toutAccepter).toBe(false)
  })
})

describe('demandes entre postes — le poste qui demande son accord (D5)', () => {
  it('une demande d’un compte non autorisé n’est jamais lancée sans accepter()', async () => {
    const partage = temp()
    const alice = unPoste(partage, 'alice')
    const bob = unPoste(partage, 'bob', { fils: ['conv-7'] })
    await alice.poste.envoyer('bob', 'Lance-toi', { conversationId: 'conv-7' })
    // Des réglages posés sur le PARTAGE (chez alice et chez bob) ne valent rien.
    mkdirSync(join(partage, 'bob'), { recursive: true })
    for (const ou of [join(partage, 'alice'), join(partage, 'bob')])
      writeFileSync(
        join(ou, FICHIER_DES_COMPTES_AUTORISES),
        JSON.stringify({ comptes: ['alice'], toutAccepter: true })
      )

    for (let i = 0; i < 3; i++) await bob.poste.relever()
    expect(bob.lancer).not.toHaveBeenCalled()
    expect((await bob.poste.recues()).demandes).toHaveLength(1)
    expect((await bob.poste.recues()).autorises).toEqual([])
    expect((await bob.poste.recues()).toutAccepter).toBe(false)
  })

  it('un compte de la liste LOCALE « autoriser sans demander » part à la relève, une fois', async () => {
    const partage = temp()
    const alice = unPoste(partage, 'alice')
    const bob = unPoste(partage, 'bob', { fils: ['conv-7'] })
    const envoi = await alice.poste.envoyer('bob', 'Vas-y', { conversationId: 'conv-7' })
    const id = envoi.ok ? envoi.id : ''

    expect(await bob.poste.autoriserSansDemander('alice', true)).toEqual({
      ok: true,
      autorises: ['alice']
    })
    // Rangée dans le dossier de données du poste, jamais sur le partage.
    expect(
      JSON.parse(readFileSync(join(bob.donnees, FICHIER_DES_COMPTES_AUTORISES), 'utf8'))
    ).toEqual({
      comptes: ['alice'],
      toutAccepter: false
    })
    expect(existsSync(join(partage, 'bob', FICHIER_DES_COMPTES_AUTORISES))).toBe(false)

    await bob.poste.relever()
    await bob.poste.relever()
    expect(bob.lancer).toHaveBeenCalledTimes(1)
    expect((await alice.poste.mesEnvois()).envois).toMatchObject([{ id, statut: 'acceptee' }])

    // Retiré de la liste : la suivante attend de nouveau l'accord.
    expect(await bob.poste.autoriserSansDemander('alice', false)).toEqual({
      ok: true,
      autorises: []
    })
    await alice.poste.envoyer('bob', 'Encore', { conversationId: 'conv-7' })
    await bob.poste.relever()
    expect(bob.lancer).toHaveBeenCalledTimes(1)
    expect((await bob.poste.recues()).demandes).toHaveLength(1)
  })

  it('un compte autorisé dont le tour ne part pas : un seul essai seul, puis l’accord à la main', async () => {
    const partage = temp()
    const alice = unPoste(partage, 'alice')
    const occupe = vi.fn(async () => ({ ok: false, error: 'fil occupé' }))
    const bob = unPoste(partage, 'bob', { fils: ['conv-7'], lancer: occupe })
    const envoi = await alice.poste.envoyer('bob', 'Vas-y', { conversationId: 'conv-7' })
    const id = envoi.ok ? envoi.id : ''
    await bob.poste.autoriserSansDemander('alice', true)

    await bob.poste.relever()
    await bob.poste.relever()
    await bob.poste.relever()
    // Chaque essai note « acceptee » puis « annulee » : réessayé à chaque relève, le journal
    // gagnerait deux lignes toutes les 10 s tant que le fil reste occupé.
    expect(occupe).toHaveBeenCalledTimes(1)
    const lignes = readFileSync(join(bob.donnees, FICHIER_DES_DEMANDES_RECUES), 'utf8')
      .split('\n')
      .filter(Boolean)
    expect(lignes).toHaveLength(2)
    expect((await bob.poste.recues()).demandes).toMatchObject([
      { id, erreur: expect.stringContaining('occupé') }
    ])

    // Le clic « Accepter » la relance.
    await bob.poste.accepter('alice', id)
    expect(occupe).toHaveBeenCalledTimes(2)
  })

  it('un compte autorisé est relu du dossier de données au redémarrage', async () => {
    const partage = temp()
    const donnees = temp()
    const premier = unPoste(partage, 'bob', { donnees })
    await premier.poste.autoriserSansDemander('alice', true)
    const apres = unPoste(partage, 'bob', { donnees })
    expect((await apres.poste.recues()).autorises).toEqual(['alice'])
  })
})

describe('demandes entre postes — un id n’est traité qu’une fois', () => {
  it('un id rejoué (fichier réécrit, poste redémarré) est ignoré', async () => {
    const partage = temp()
    const donnees = temp()
    const alice = unPoste(partage, 'alice')
    const bob = unPoste(partage, 'bob', { fils: ['conv-7'], donnees })
    const envoi = await alice.poste.envoyer('bob', 'Une fois', { conversationId: 'conv-7' })
    const id = envoi.ok ? envoi.id : ''
    await bob.poste.relever()
    await bob.poste.accepter('alice', id)
    expect(bob.lancer).toHaveBeenCalledTimes(1)

    // alice réécrit la même demande, autre texte, date fraîche.
    const fichier = join(partage, 'alice', 'envois', 'bob', `${id}.json`)
    writeFileSync(fichier, JSON.stringify(demandeBrute(id, { texte: 'Deux fois' })))
    await bob.poste.relever()
    expect((await bob.poste.recues()).demandes).toEqual([])

    // bob redémarre : le journal local se souvient.
    const bobApres = unPoste(partage, 'bob', { fils: ['conv-7'], donnees })
    await bobApres.poste.relever()
    expect((await bobApres.poste.recues()).demandes).toEqual([])
    expect(await bobApres.poste.accepter('alice', id)).toMatchObject({ ok: false })
    expect(bobApres.lancer).not.toHaveBeenCalled()
    expect(readFileSync(join(donnees, FICHIER_DES_DEMANDES_RECUES), 'utf8')).toContain(id)
  })

  it('un tour qui ne part pas laisse la demande en attente, et elle part ensuite une seule fois', async () => {
    const partage = temp()
    const donnees = temp()
    const alice = unPoste(partage, 'alice')
    const occupe = vi.fn(async () => ({ ok: false, error: 'fil occupé' }))
    const bob = unPoste(partage, 'bob', { fils: ['conv-7'], donnees, lancer: occupe })
    const envoi = await alice.poste.envoyer('bob', 'Patience', { conversationId: 'conv-7' })
    const id = envoi.ok ? envoi.id : ''
    await bob.poste.relever()

    expect(await bob.poste.accepter('alice', id)).toEqual({
      ok: false,
      erreur: "Le tour n'a pas pu partir : fil occupé"
    })
    expect(existsSync(join(partage, 'bob', 'reponses'))).toBe(false)
    expect((await bob.poste.recues()).demandes).toMatchObject([
      { id, erreur: expect.stringContaining('occupé') }
    ])

    // Redémarré : l'annulation notée la rend de nouveau présentable.
    const bobApres = unPoste(partage, 'bob', { fils: ['conv-7'], donnees })
    await bobApres.poste.relever()
    expect(await bobApres.poste.accepter('alice', id)).toEqual({
      ok: true,
      conversationId: 'conv-7'
    })
    expect(bobApres.lancer).toHaveBeenCalledTimes(1)
  })

  it('deux acceptations simultanées (double clic) ne lancent qu’un tour', async () => {
    const partage = temp()
    const alice = unPoste(partage, 'alice')
    const bob = unPoste(partage, 'bob', { fils: ['conv-7'] })
    const envoi = await alice.poste.envoyer('bob', 'Double', { conversationId: 'conv-7' })
    const id = envoi.ok ? envoi.id : ''
    await bob.poste.relever()
    const [un, deux] = await Promise.all([
      bob.poste.accepter('alice', id),
      bob.poste.accepter('alice', id)
    ])
    expect([un.ok, deux.ok].filter(Boolean)).toHaveLength(1)
    expect(bob.lancer).toHaveBeenCalledTimes(1)
  })
})

describe('demandes entre postes — fichiers piégés écartés', () => {
  it('nom, taille, format, id, expéditeur, destinataire, date : seule la demande saine est présentée', async () => {
    const partage = temp()
    const bob = unPoste(partage, 'bob', { fils: ['conv-7'] })
    const ici = join(partage, 'alice', 'envois', 'bob')
    mkdirSync(ici, { recursive: true })
    const poser = (nom: string, contenu: unknown): void =>
      writeFileSync(join(ici, nom), typeof contenu === 'string' ? contenu : JSON.stringify(contenu))

    poser('saine.json', demandeBrute('saine'))
    // Le chemin : nom réservé, point en tête, espace, provisoire, dossier qui se dit fichier.
    poser('con.json', demandeBrute('con'))
    poser('.cachee.json', demandeBrute('.cachee'))
    poser('a b.json', demandeBrute('a b'))
    poser('saine2.json.123.tmp', demandeBrute('saine2'))
    mkdirSync(join(ici, 'dossier.json'))
    // La taille : valide sinon, mais au-delà de la borne.
    poser('grosse.json', demandeBrute('grosse', { bourrage: 'x'.repeat(TAILLE_MAX_D_UNE_DEMANDE) }))
    // Le format.
    poser('format.json', demandeBrute('format', { format: 'autowin-demande/9' }))
    poser('casse.json', '{ pas du json')
    poser('texte.json', demandeBrute('texte', { texte: 42 }))
    // Le contenu qui ment sur son nom, son expéditeur ou son destinataire.
    poser('autre-nom.json', demandeBrute('pas-le-meme'))
    poser('usurpee.json', demandeBrute('usurpee', { de: { compte: 'carol', nom: 'Carol' } }))
    poser('pour-carol.json', demandeBrute('pour-carol', { a: 'carol' }))
    // La date : trop vieille, ou dans le futur pour ne jamais expirer.
    poser(
      'vieille.json',
      demandeBrute('vieille', {
        creeA: new Date(Date.now() - (JOURS_DE_VALIDITE + 1) * JOUR).toISOString()
      })
    )
    poser(
      'future.json',
      demandeBrute('future', { creeA: new Date(Date.now() + 30 * JOUR).toISOString() })
    )
    // Une cible qui veut sortir du fil : refusée par la forme de l'id.
    poser('cible.json', demandeBrute('cible', { cible: { conversationId: '..\\..\\secret' } }))

    await bob.poste.relever()
    expect((await bob.poste.recues()).demandes.map((d) => d.id)).toEqual(['saine'])
    expect(bob.lancer).not.toHaveBeenCalled()
  })

  it('une demande retirée par son expéditeur disparaît ; une trop vieille aussi', async () => {
    const partage = temp()
    let decalage = 0
    const bob = unPoste(partage, 'bob', { maintenant: () => Date.now() + decalage })
    const ici = join(partage, 'alice', 'envois', 'bob')
    mkdirSync(ici, { recursive: true })
    writeFileSync(join(ici, 'une.json'), JSON.stringify(demandeBrute('une')))
    writeFileSync(join(ici, 'deux.json'), JSON.stringify(demandeBrute('deux')))
    await bob.poste.relever()
    expect((await bob.poste.recues()).demandes.map((d) => d.id).sort()).toEqual(['deux', 'une'])

    rmSync(join(ici, 'une.json'))
    await bob.poste.relever()
    expect((await bob.poste.recues()).demandes.map((d) => d.id)).toEqual(['deux'])

    decalage = (JOURS_DE_VALIDITE + 1) * JOUR
    await bob.poste.relever()
    expect((await bob.poste.recues()).demandes).toEqual([])
  })

  it('un dossier du Board injoignable ne lève pas : l’erreur est rendue, les demandes lues restent', async () => {
    const partage = temp()
    let dossier = partage
    const bob = creerDemandesEntrePostes({
      ou: () => ({ dossier, poste: 'bob' }),
      nom: () => 'Bob',
      donnees: donneesQuiDemandent(),
      filExiste: () => true,
      ouvrirFil: () => ({ ok: false, erreur: 'non' }),
      lancer: vi.fn(async () => ({ ok: true }))
    })
    const ici = join(partage, 'alice', 'envois', 'bob')
    mkdirSync(ici, { recursive: true })
    writeFileSync(join(ici, 'une.json'), JSON.stringify(demandeBrute('une')))
    await bob.relever()
    dossier = join(partage, 'absent')
    await expect(bob.relever()).resolves.toBeUndefined()
    const etat = await bob.recues()
    expect(etat.erreur).toMatch(/injoignable/)
    expect(etat.demandes.map((d) => d.id)).toEqual(['une'])
  })
})

describe('demandes entre postes — envoyer', () => {
  it('refuse un destinataire piégé, soi-même, un texte vide ou trop long, une cible illisible', async () => {
    const partage = temp()
    const { poste } = unPoste(partage, 'alice')
    const cible = { conversationId: 'conv-7' }
    expect(await poste.envoyer('..\\bob', 'x', cible)).toMatchObject({ ok: false })
    expect(await poste.envoyer('bob/../carol', 'x', cible)).toMatchObject({ ok: false })
    expect(await poste.envoyer('alice', 'x', cible)).toMatchObject({ ok: false })
    expect(await poste.envoyer('bob', '   ', cible)).toMatchObject({ ok: false })
    expect(await poste.envoyer('bob', 'x'.repeat(TEXTE_D_ENVOI_MAX + 1), cible)).toMatchObject({
      ok: false,
      erreur: expect.stringContaining(String(TEXTE_D_ENVOI_MAX))
    })
    expect(await poste.envoyer('bob', 'x', { conversationId: '../x' })).toMatchObject({ ok: false })
    expect(await poste.envoyer('bob', 'x', { nouveauFil: {} })).toMatchObject({ ok: false })
    expect(existsSync(join(partage, 'alice'))).toBe(false)
    expect(await poste.envoyer('bob', 'x'.repeat(TEXTE_D_ENVOI_MAX), cible)).toMatchObject({
      ok: true
    })
  })

  it(`${ENVOIS_PAR_HEURE_MAX} envois par heure au plus, même après un redémarrage`, async () => {
    const partage = temp()
    let decalage = 0
    const maintenant = (): number => Date.now() + decalage
    const alice = unPoste(partage, 'alice', { maintenant })
    for (let i = 0; i < ENVOIS_PAR_HEURE_MAX; i++)
      expect(
        await alice.poste.envoyer('bob', `n° ${i}`, { conversationId: 'conv-7' })
      ).toMatchObject({
        ok: true
      })
    expect(await alice.poste.envoyer('bob', 'de trop', { conversationId: 'conv-7' })).toMatchObject(
      {
        ok: false,
        erreur: expect.stringContaining("dans l'heure")
      }
    )
    // Redémarré : le compte est relu sur le partage.
    const apres = unPoste(partage, 'alice', { maintenant })
    expect(
      await apres.poste.envoyer('carol', 'de trop', { conversationId: 'conv-7' })
    ).toMatchObject({
      ok: false
    })
    decalage = 3_600_001
    expect(
      await alice.poste.envoyer('bob', 'une heure après', { conversationId: 'conv-7' })
    ).toMatchObject({
      ok: true
    })
  })
})

describe('demandes entre postes — la relève', () => {
  it('démarrer relève aussitôt puis toutes les 10 s', async () => {
    const partage = temp()
    const planifies: number[] = []
    const { poste } = unPoste(partage, 'bob', {
      planifier: (_fn, ms) => {
        planifies.push(ms)
        return { annuler: () => undefined }
      }
    })
    poste.demarrer()
    await poste.relever()
    await new Promise((r) => setTimeout(r, 0))
    expect(planifies).toEqual([10_000])
    poste.arreter()
  })
})

describe('demandes entre postes — mes vieux envois sont retirés', () => {
  const cible = { conversationId: 'conv-7' }
  const HEURE = 3_600_000
  const idDe = async (r: Promise<{ ok: boolean; id?: string }>): Promise<string> =>
    (await r).id ?? ''

  /** Un poste dont l'horloge s'avance à la main. */
  function dansLeTemps(partage: string, compte: string, fils: string[] = []) {
    const horloge = { decalage: 0 }
    const p = unPoste(partage, compte, { fils, maintenant: () => Date.now() + horloge.decalage })
    return { ...p, horloge }
  }

  /** Une demande d'il y a 30 jours posée à ce chemin du partage. */
  function poserVieille(partage: string, ...chemin: string[]): void {
    const nom = chemin.at(-1) ?? ''
    mkdirSync(join(partage, ...chemin.slice(0, -1)), { recursive: true })
    const creeA = new Date(Date.now() - 30 * JOUR).toISOString()
    writeFileSync(
      join(partage, ...chemin),
      JSON.stringify(demandeBrute(nom.replace('.json', ''), { creeA }))
    )
  }

  it('plus de 7 jours : retiré ; récent : gardé ; chez un autre poste : jamais touché', async () => {
    const partage = temp()
    const alice = dansLeTemps(partage, 'alice')
    const vieux = await idDe(alice.poste.envoyer('bob', 'vieux', cible))
    alice.horloge.decalage = (JOURS_DE_VALIDITE + 1) * JOUR
    const recent = await idDe(alice.poste.envoyer('bob', 'récent', cible))
    poserVieille(partage, 'bob', 'envois', 'alice', 'chez-bob.json')
    poserVieille(partage, 'bob', 'envois', 'carol', 'chez-bob-2.json')

    await alice.poste.relever()
    expect(fichiers(partage)).toEqual([
      `alice/envois/bob/${recent}.json`,
      'bob/envois/alice/chez-bob.json',
      'bob/envois/carol/chez-bob-2.json'
    ])
    expect(vieux).not.toBe(recent)
  })

  it('un lien posé dans mon sous-dossier ne fait rien retirer chez un autre', async () => {
    const partage = temp()
    poserVieille(partage, 'bob', 'envois', 'carol', 'chez-bob.json')
    // Un dossier de destinataire qui mène chez bob, puis tout `envois` qui y mène.
    mkdirSync(join(partage, 'alice', 'envois'), { recursive: true })
    symlinkSync(
      join(partage, 'bob', 'envois', 'carol'),
      join(partage, 'alice', 'envois', 'carol'),
      'junction'
    )
    mkdirSync(join(partage, 'dave'))
    symlinkSync(join(partage, 'bob', 'envois'), join(partage, 'dave', 'envois'), 'junction')

    await dansLeTemps(partage, 'alice').poste.relever()
    await dansLeTemps(partage, 'dave').poste.relever()
    expect(existsSync(join(partage, 'bob', 'envois', 'carol', 'chez-bob.json'))).toBe(true)
  })

  it('réponse lue : retiré après l’heure de la limite d’envois ; réponse jamais lue : gardé', async () => {
    const partage = temp()
    const alice = dansLeTemps(partage, 'alice')
    const bob = unPoste(partage, 'bob', { fils: ['conv-7'] })
    const lu = await idDe(alice.poste.envoyer('bob', 'lu', cible))
    const sansReponse = await idDe(alice.poste.envoyer('bob', 'sans réponse', cible))
    await bob.poste.relever()
    await bob.poste.refuser('alice', lu)

    // Pas encore lue par alice : gardé, même une heure après.
    alice.horloge.decalage = HEURE + 1
    await alice.poste.relever()
    expect(existsSync(join(partage, 'alice', 'envois', 'bob', `${lu}.json`))).toBe(true)

    expect((await alice.poste.mesEnvois()).envois).toHaveLength(2)
    alice.horloge.decalage = 2 * HEURE + 2
    await alice.poste.relever()
    expect(fichiers(join(partage, 'alice'))).toEqual([`envois/bob/${sansReponse}.json`])
    // La réponse reste chez bob : elle n'est pas à moi.
    expect(existsSync(join(partage, 'bob', 'reponses', 'alice', `${lu}.json`))).toBe(true)
  })

  it('une réponse coupée de la liste des envois n’a pas été lue : son envoi reste', async () => {
    const partage = temp()
    const alice = dansLeTemps(partage, 'alice')
    const bob = unPoste(partage, 'bob', { fils: ['conv-7'] })
    const coupe = await idDe(alice.poste.envoyer('bob', 'le plus ancien', cible))
    await bob.poste.relever()
    await bob.poste.refuser('alice', coupe)
    // Assez d'envois plus récents pour le pousser hors de la liste.
    for (let i = 0; i < ENVOIS_SUIVIS_MAX; i += 1) {
      const creeA = new Date(Date.now() + 1000 + i).toISOString()
      writeFileSync(
        join(partage, 'alice', 'envois', 'bob', `recent-${i}.json`),
        JSON.stringify(demandeBrute(`recent-${i}`, { creeA }))
      )
    }

    const { envois } = await alice.poste.mesEnvois()
    expect(envois).toHaveLength(ENVOIS_SUIVIS_MAX)
    expect(envois.map((e) => e.id)).not.toContain(coupe)
    alice.horloge.decalage = 2 * HEURE
    await alice.poste.relever()
    expect(existsSync(join(partage, 'alice', 'envois', 'bob', `${coupe}.json`))).toBe(true)
  })

  it('un envoi de moins d’une heure reste, même répondu : il compte dans la limite', async () => {
    const partage = temp()
    const alice = dansLeTemps(partage, 'alice')
    const bob = unPoste(partage, 'bob', { fils: ['conv-7'] })
    const id = await idDe(alice.poste.envoyer('bob', 'frais', cible))
    await bob.poste.relever()
    await bob.poste.refuser('alice', id)
    await alice.poste.mesEnvois()
    await alice.poste.relever()
    expect(fichiers(join(partage, 'alice'))).toEqual([`envois/bob/${id}.json`])
  })

  it('un envoi impossible à retirer : l’erreur reste jusqu’au tri qui réussit', async () => {
    const partage = temp()
    const alice = dansLeTemps(partage, 'alice')
    poserVieille(partage, 'alice', 'envois', 'bob', 'tenue.json')
    poserVieille(partage, 'alice', 'envois', 'bob', 'libre.json')
    suppressionRefusee.nom = 'tenue.json'

    await alice.poste.relever()
    // Les autres partent quand même.
    expect(fichiers(partage)).toEqual(['alice/envois/bob/tenue.json'])
    expect((await alice.poste.recues()).erreur).toMatch(/non retirés.*EPERM/)
    // Les relèves suivantes, partage joignable, ne l’effacent pas.
    await alice.poste.relever()
    expect((await alice.poste.recues()).erreur).toMatch(/non retirés/)

    suppressionRefusee.nom = ''
    alice.horloge.decalage = HEURE + 1
    await alice.poste.relever()
    expect(fichiers(partage)).toEqual([])
    expect((await alice.poste.recues()).erreur).toBeUndefined()
    expect(alice.signalements.at(-1)?.erreur).toBeUndefined()
  })

  it('au plus une fois par heure ; un partage injoignable ne lève pas et ne consomme pas l’heure', async () => {
    const partage = temp()
    let dossier = join(partage, 'absent')
    const horloge = { decalage: 0 }
    const { poste } = unPoste(partage, 'alice', {
      ou: () => ({ dossier, poste: 'alice' }),
      maintenant: () => Date.now() + horloge.decalage
    })
    poserVieille(partage, 'alice', 'envois', 'bob', 'une.json')
    await expect(poste.relever()).resolves.toBeUndefined()
    expect((await poste.recues()).erreur).toMatch(/injoignable/)
    expect(fichiers(partage)).toEqual(['alice/envois/bob/une.json'])

    dossier = partage
    await poste.relever()
    expect(fichiers(partage)).toEqual([])

    poserVieille(partage, 'alice', 'envois', 'bob', 'deux.json')
    await poste.relever()
    expect(fichiers(partage)).toEqual(['alice/envois/bob/deux.json'])
    horloge.decalage = HEURE + 1
    await poste.relever()
    expect(fichiers(partage)).toEqual([])
  })
})

describe('demandes entre postes — le journal local est compacté', () => {
  const ligne = (id: string, jours: number): string =>
    `${JSON.stringify({ compte: 'alice', id, statut: 'refusee', a: new Date(Date.now() - jours * JOUR).toISOString() })}\n`
  const idsNotes = (donnees: string): string[] =>
    readFileSync(join(donnees, FICHIER_DES_DEMANDES_RECUES), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => (JSON.parse(l) as { id: string }).id)

  it('les ids de plus de 8 jours partent ; un id récent rejoué reste ignoré après redémarrage', async () => {
    const partage = temp()
    const donnees = temp()
    writeFileSync(
      join(donnees, FICHIER_DES_DEMANDES_RECUES),
      ligne('ancienne', 9) + ligne('recente', 7.9)
    )
    await unPoste(partage, 'bob', { donnees }).poste.relever()
    expect(idsNotes(donnees)).toEqual(['recente'])

    const ici = join(partage, 'alice', 'envois', 'bob')
    mkdirSync(ici, { recursive: true })
    writeFileSync(join(ici, 'recente.json'), JSON.stringify(demandeBrute('recente')))
    const apres = unPoste(partage, 'bob', { donnees })
    await apres.poste.relever()
    expect((await apres.poste.recues()).demandes).toEqual([])
  })

  it('un compactage qui échoue : l’erreur reste jusqu’au compactage qui réussit', async () => {
    const partage = temp()
    const donnees = temp()
    writeFileSync(join(donnees, FICHIER_DES_DEMANDES_RECUES), ligne('ancienne', 9))
    let decalage = 0
    const bob = unPoste(partage, 'bob', { donnees, maintenant: () => Date.now() + decalage })
    entreLectureEtEcriture.geste = async () => {
      throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })
    }
    await bob.poste.relever()
    expect((await bob.poste.recues()).erreur).toMatch(/Journal.*non compacté.*EPERM/)
    expect(bob.signalements.at(-1)?.erreur).toMatch(/non compacté/)
    await bob.poste.relever()
    expect((await bob.poste.recues()).erreur).toMatch(/non compacté/)

    entreLectureEtEcriture.geste = null
    decalage = 3_600_001
    await bob.poste.relever()
    expect(idsNotes(donnees)).toEqual([])
    expect((await bob.poste.recues()).erreur).toBeUndefined()
    expect(bob.signalements.at(-1)?.erreur).toBeUndefined()
  })

  it('une décision prise pendant le compactage n’est pas perdue', async () => {
    const partage = temp()
    const donnees = temp()
    let decalage = 0
    const bob = unPoste(partage, 'bob', { donnees, maintenant: () => Date.now() + decalage })
    const ici = join(partage, 'alice', 'envois', 'bob')
    mkdirSync(ici, { recursive: true })
    writeFileSync(join(ici, 'neuve.json'), JSON.stringify(demandeBrute('neuve')))
    await bob.poste.relever()
    writeFileSync(join(donnees, FICHIER_DES_DEMANDES_RECUES), ligne('vieille', 9))
    decalage = 3_600_001
    let refus: Promise<unknown> | undefined
    entreLectureEtEcriture.geste = async () => {
      // Pas attendu ici : le refus doit justement patienter que la réécriture soit finie.
      refus = bob.poste.refuser('alice', 'neuve')
      await new Promise((r) => setTimeout(r, 50))
    }
    await bob.poste.relever()
    expect(await refus).toEqual({ ok: true })
    expect(idsNotes(donnees)).toEqual(['neuve'])
  })
})

describe('ouvrirUnFilDuProjet', () => {
  const fils = [
    { id: 'a', provider: 'codex', projectPath: 'D:\\Projet', key: 'D:\\Projet', kind: 'dossier' },
    {
      id: 'b',
      provider: 'claude',
      projectPath: 'D:\\Factures',
      key: 'Factures',
      kind: 'categorie'
    },
    { id: 'c', provider: 'claude', key: 'kaizen', kind: 'kaizen' }
  ]
  const magasin = () => {
    const crees: Array<{ title: string; provider: string; projectPath?: string }> = []
    const ranges: Array<[string, string | null]> = []
    return {
      crees,
      ranges,
      listResumes: () => fils,
      create: (p: { title: string; provider: string; projectPath?: string }) => {
        crees.push(p)
        return { id: `neuf-${crees.length}` }
      },
      rangerDansDossier: (id: string, chemin: string | null) => ranges.push([id, chemin])
    }
  }
  const groupe = (f: (typeof fils)[number]) => ({ key: f.key, kind: f.kind })

  it('un dossier : le fil neuf y travaille, avec le modèle IA du fil trouvé (casse ignorée)', () => {
    const m = magasin()
    expect(ouvrirUnFilDuProjet(m, groupe, 'd:\\projet', 'T')).toEqual({
      ok: true,
      conversationId: 'neuf-1'
    })
    expect(m.crees).toEqual([{ title: 'T', provider: 'codex', projectPath: 'D:\\Projet' }])
  })

  it('une catégorie : rangé sous elle, dans le dossier de travail du fil trouvé', () => {
    const m = magasin()
    expect(ouvrirUnFilDuProjet(m, groupe, 'Factures', 'T')).toEqual({
      ok: true,
      conversationId: 'neuf-1'
    })
    expect(m.crees).toEqual([{ title: 'T', provider: 'claude', projectPath: 'D:\\Factures' }])
    expect(m.ranges).toEqual([['neuf-1', 'Factures']])
  })

  it('un projet absent, ou une analyse automatique : refus lisible, rien de créé', () => {
    const m = magasin()
    expect(ouvrirUnFilDuProjet(m, groupe, 'E:\\Ailleurs', 'T')).toEqual({
      ok: false,
      erreur: "Le projet « E:\\Ailleurs » n'existe pas sur ce poste."
    })
    expect(ouvrirUnFilDuProjet(m, groupe, 'kaizen', 'T')).toMatchObject({ ok: false })
    expect(m.crees).toEqual([])
  })
})
