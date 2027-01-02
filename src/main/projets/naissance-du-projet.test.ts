import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { lireLaFiche } from '../../shared/fiche-projet'
import { AppCommandBus, CATALOG } from '../commands/commands'
import { CONSIGNE_PROJET_NEUF, buildChatPilotagePrompt } from '../consignes/chat-pilotage-prompt'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { memeCheminSurDisque } from '../fichiers/meme-chemin'
import { ConversationStore } from '../store/conversations'
import {
  emplacementsPossibles,
  faireNaitreLeProjet,
  nomDeDossierDuProjet,
  surNaissanceDeProjet,
  type ProjetNe
} from './naissance-du-projet'

const IDEE = 'j’aimerais une app pour suivre mes plantes'

let racine = ''
let projets = ''
beforeEach(() => {
  racine = realpathSync(mkdtempSync(join(tmpdir(), 'naissance-')))
  projets = join(racine, 'projets')
  mkdirSync(join(projets, 'ancien'), { recursive: true })
})
afterEach(() => {
  vi.unstubAllEnvs()
  supprimerArbre(racine)
})

const naitre = (
  options: Partial<Parameters<typeof faireNaitreLeProjet>[0]> = {}
): Promise<ProjetNe> =>
  faireNaitreLeProjet({
    conversationId: 'conv-1',
    nom: 'Suivi des plantes',
    idee: IDEE,
    emplacements: [projets],
    rattacher: () => undefined,
    ...options
  })

describe('le dossier du projet', () => {
  it('naît avec sa fiche et un historique local qui la contient', async () => {
    const { dossier } = await naitre()
    expect(dossier).toBe(join(projets, 'suivi-des-plantes'))
    const fiche = lireLaFiche(readFileSync(join(dossier, 'PROJET.md'), 'utf8'))
    expect(fiche.nom).toBe('Suivi des plantes')
    expect(fiche.idee).toContain(IDEE)
    const suivis = execFileSync('git', ['ls-tree', '--name-only', 'HEAD'], {
      cwd: dossier,
      encoding: 'utf8'
    })
    expect(suivis.trim()).toBe('PROJET.md')
  })

  it('un nom pris reçoit un suffixe, et le dossier déjà là, même vide, n’est pas touché', async () => {
    mkdirSync(join(projets, 'suivi-des-plantes'))
    const { dossier } = await naitre({ sansHistorique: true })
    expect(dossier).toBe(join(projets, 'suivi-des-plantes-2'))
    expect(readdirSync(join(projets, 'suivi-des-plantes'))).toEqual([])
  })

  it('deux naissances simultanées du même nom ont chacune leur dossier', async () => {
    const nes = await Promise.all([1, 2].map(() => naitre({ sansHistorique: true })))
    expect(new Set(nes.map((n) => n.dossier)).size).toBe(2)
  })

  it.each([
    ['l’historique', { creerHistorique: () => Promise.reject(new Error('git absent')) }],
    [
      'le rattachement',
      {
        sansHistorique: true,
        rattacher: () => {
          throw new Error('fil parti')
        }
      }
    ]
  ])('un échec pendant %s ne laisse aucun dossier', async (_, options) => {
    await expect(naitre(options)).rejects.toThrow('Rien n’est resté sur le disque')
    expect(readdirSync(projets)).toEqual(['ancien'])
  })

  it('refuse un emplacement dans un dépôt existant, et prend le suivant', async () => {
    mkdirSync(join(projets, 'ancien', '.git'))
    await expect(naitre({ emplacements: [join(projets, 'ancien')] })).rejects.toThrow(
      'hors d’un projet existant'
    )
    expect(readdirSync(join(projets, 'ancien'))).toEqual(['.git'])
    const { dossier } = await naitre({
      emplacements: [join(projets, 'ancien'), join(racine, 'disparu'), projets],
      sansHistorique: true
    })
    expect(dossier).toBe(join(projets, 'suivi-des-plantes'))
  })

  it.each([
    ['Suivi d’été & Cœur', 'suivi-d-ete-coeur'],
    ['../../ailleurs', 'ailleurs'],
    ['CON', 'projet-con'],
    ['🌱', 'projet'],
    ['a'.repeat(80), 'a'.repeat(40)]
  ])('« %s » donne le dossier %s', (nom, attendu) => {
    expect(nomDeDossierDuProjet(nom)).toBe(attendu)
  })
})

describe('l’emplacement', () => {
  const maison = (): string => join(racine, 'maison')

  it('est à côté du projet récent, puis dans Documents', () => {
    expect(
      emplacementsPossibles({ projetsRecents: [join(projets, 'ancien')], maison: maison() })
    ).toEqual([projets, join(maison(), 'Documents'), maison()])
  })

  it('sort du dépôt qui contient le projet récent', () => {
    mkdirSync(join(projets, 'ancien', '.git'))
    const sousDossier = join(projets, 'ancien', 'outils', 'x')
    expect(emplacementsPossibles({ projetsRecents: [sousDossier], maison: maison() })[0]).toBe(
      projets
    )
  })

  it('n’est jamais dans un dossier interdit ni dans les données de l’app', () => {
    const copie = join(racine, 'app', '.autowin-data', 'autowin-os', 'copies-de-taches', 'conv-1')
    expect(
      emplacementsPossibles({
        projetsRecents: [join(projets, 'ancien'), copie],
        interdits: [projets],
        maison: maison()
      })
    ).toEqual([join(maison(), 'Documents'), maison()])
  })
})

describe('projet_creer', () => {
  function monter(message = IDEE) {
    // Le dossier temporaire du poste est interdit ; ici il contient tout le test.
    vi.stubEnv('TEMP', join(racine, 'temp')).stubEnv('TMP', join(racine, 'temp'))
    vi.stubEnv('TMPDIR', join(racine, 'temp'))
    let horloge = 1000
    const conversations = new ConversationStore(() => horloge++)
    const ancien = conversations.create({ title: 'Ancien', provider: 'claude' })
    conversations.rangerDansDossier(ancien.id, join(projets, 'ancien'))
    const { id } = conversations.create({ title: 'Fil', provider: 'claude' })
    conversations.append(id, { role: 'user', content: message })
    const bus = new AppCommandBus(
      {
        conversations,
        executionWorkspace: join(projets, 'ancien'),
        autoCloseEnabled: () => true,
        gitApresFilActif: () => true
      } as never,
      () => undefined
    )
    const creer = (args = {}): ReturnType<typeof bus.exec> =>
      bus.exec('projet_creer', { nom: 'Suivi des plantes', ...args }, id)
    return { id, conversations, bus, creer }
  }

  it('rattache le fil, dit une phrase, prévient l’écouteur et garde les mots de l’utilisateur', async () => {
    const t = monter()
    const nes: ProjetNe[] = []
    const retirer = surNaissanceDeProjet((projet) => nes.push(projet))
    const r = await t.creer()
    retirer()
    expect(r).toMatchObject({ ok: true })
    const dossier = join(projets, 'suivi-des-plantes')
    const range = t.conversations.get(t.id)?.projectPath ?? ''
    expect(memeCheminSurDisque(range, dossier)).toBe(true)
    expect(nes).toEqual([
      expect.objectContaining({ conversationId: t.id, dossier, idee: IDEE, historique: true })
    ])
    const phrase = t.conversations.get(t.id)?.messages.findLast((m) => m.role === 'assistant')
    expect(phrase?.content).toContain('« Suivi des plantes »')
    expect(phrase?.content).toContain(dossier)
    expect(JSON.stringify(r.data)).toContain('ton terminal est resté dans l’ancien dossier')
    // La suite du MÊME tour : une commande de l'app écrit déjà dans le nouveau dossier.
    await t.bus.exec('create_file', { path: 'note.md', content: 'x\n' }, t.id)
    expect(existsSync(join(dossier, 'note.md'))).toBe(true)
  })

  it('refuse dans un fil qui a déjà un projet, sauf projet neuf demandé', async () => {
    const t = monter()
    t.conversations.rangerDansDossier(t.id, join(projets, 'ancien'))
    await expect(t.creer()).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining('déjà dans le projet')
    })
    expect(readdirSync(projets)).toEqual(['ancien'])
    await expect(t.creer({ neuf: true })).resolves.toMatchObject({ ok: true })
    expect(readdirSync(projets)).toContain('suivi-des-plantes')
  })

  it('un fil sans projet qui travaille dans sa copie reste un fil sans projet', async () => {
    const t = monter()
    t.conversations.passerDansLaCopie(t.id, {
      chemin: join(racine, 'copie'),
      depot: join(projets, 'ancien')
    })
    await expect(t.creer()).resolves.toMatchObject({ ok: true })
  })

  it('deux appels en parallèle ne font qu’un projet', async () => {
    const t = monter()
    const issues = await Promise.all([t.creer(), t.creer({ nom: 'Plantes' })])
    expect(issues.filter((r) => r.ok)).toHaveLength(1)
    expect(readdirSync(projets)).toHaveLength(2)
  })

  it('« sans commit » est respecté : le projet naît sans historique', async () => {
    const t = monter(`${IDEE}, sans commit`)
    await expect(t.creer()).resolves.toMatchObject({ ok: true, data: { historique: false } })
    expect(existsSync(join(projets, 'suivi-des-plantes', '.git'))).toBe(false)
  })

  it('sans fil, rien n’est créé', async () => {
    const t = monter()
    await expect(t.bus.exec('projet_creer', { nom: 'x' })).resolves.toMatchObject({ ok: false })
    expect(readdirSync(resolve(projets))).toEqual(['ancien'])
  })
})

describe('la consigne du chat', () => {
  it('dit quand créer, quand s’abstenir, et seulement si la commande existe', () => {
    expect(buildChatPilotagePrompt(CATALOG)).toContain(CONSIGNE_PROJET_NEUF)
    expect(buildChatPilotagePrompt([])).not.toContain('projet_creer')
    expect(CONSIGNE_PROJET_NEUF).toMatch(/AVANT tout code/u)
    // Le « quand s’abstenir » se lit dans la description de la commande, au moment de l’appeler.
    const commande = CATALOG.find((c) => c.name === 'projet_creer')
    expect(commande?.description).toMatch(
      /Jamais pour une question, un avis, un seul petit script/u
    )
    expect(commande?.description).toMatch(/UNE question à la fois/u)
  })
})
