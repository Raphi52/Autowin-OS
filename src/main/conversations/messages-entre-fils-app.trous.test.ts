import '../fichiers/disque-en-memoire.test-helpers'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  blocMessagesPourTour,
  cheminJournalMessagesFils,
  DOUBLON_MS,
  ecrireAUnFil,
  ENVOIS_MAX_PAR_HEURE,
  ioJournalNode,
  lireMesMessages,
  messagesAAfficher,
  PREUVE_MAX_MESSAGE_FIL,
  reveillerSurOrdre,
  TEXTE_MAX_MESSAGE_FIL,
  type ContexteFils
} from './messages-entre-fils-app'

const racines: string[] = []
afterEach(() => {
  for (const racine of racines.splice(0)) rmSync(racine, { recursive: true, force: true })
})
const T = 1_800_000_000_000

/** Un journal en mémoire, dont on peut casser la lecture ou la énième écriture. */
function banc(contexte: Partial<ContexteFils> = {}) {
  const etat = { texte: '', lecture: true, refusees: [] as number[], ecritures: 0 }
  const io = {
    lire: () => {
      if (!etat.lecture) throw new Error('disque absent')
      return etat.texte
    },
    ajouter: (_: string, ligne: string) => {
      etat.ecritures += 1
      if (etat.refusees.includes(etat.ecritures)) throw new Error('disque plein')
      etat.texte += `${ligne}\n`
    }
  }
  const ctx: ContexteFils = {
    dossierDe: (f) => ({ 'conv-1': 'Z:/a', 'conv-2': 'Z:/a', 'conv-3': 'Z:/b' })[f],
    estActif: (f) => ['conv-1', 'conv-2', 'conv-3', 'conv-4'].includes(f),
    filsActifs: () => ['conv-1', 'conv-2', 'conv-3', 'conv-4'],
    ...contexte
  }
  const envoyer = (
    args: Record<string, unknown> = {},
    de = 'conv-1',
    maintenant = T
  ): ReturnType<typeof ecrireAUnFil> =>
    ecrireAUnFil({ destinataire: 'conv-2', texte: 'bonjour', ...args }, { fil: de }, ctx, {
      journal: 'j',
      io,
      maintenant
    })
  const lignes = (): Array<Record<string, unknown>> =>
    etat.texte
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l))
  return { etat, io, envoyer, lignes }
}

describe('écrire à un autre fil', () => {
  it.each<[Record<string, unknown>, RegExp]>([
    [{ destinataire: ' ' }, /destinataire absent/],
    [{ destinataire: 3 }, /destinataire absent/],
    [{ destinataire: 'conv-1' }, /ton propre fil/],
    [{ destinataire: 'conv-9' }, /inconnu.*même dépôt : conv-2\.$/],
    [{ nature: 'cri' }, /nature « cri » inconnue/],
    [{ nature: 'ordre', destinataire: 'conv-3' }, /autre dossier/],
    [{ nature: 'ordre', destinataire: 'conv-4' }, /autre dossier \(inconnu\)/],
    [{ texte: ' ' }, /texte vide/],
    [{ texte: 3 }, /texte vide/],
    [{ texte: 'x'.repeat(TEXTE_MAX_MESSAGE_FIL + 1) }, /2001 caractères/],
    [{ preuve: 'x'.repeat(PREUVE_MAX_MESSAGE_FIL + 1) }, /preuve de 501/],
    [{ repondA: 'msg-0' }, /ne désigne aucun message/]
  ])('refusé avec sa raison, rien n’est écrit (%#)', (args, dit) => {
    const b = banc()
    expect(() => b.envoyer(args)).toThrow(dit)
    expect(b.etat.texte).toBe('')
  })

  it('sans fil d’origine, refusé ; sans voisin du même dépôt, il le dit', () => {
    expect(() => banc().envoyer({}, ' ')).toThrow(/aucun fil d'origine/)
    expect(() => banc().envoyer({ destinataire: 'conv-9' }, 'conv-3')).toThrow(/: aucun\.$/)
  })

  it('tout ce qui est donné est gardé, aux longueurs limites aussi', () => {
    const b = banc({ estLeChefDe: () => true })
    const texte = 'x'.repeat(TEXTE_MAX_MESSAGE_FIL)
    const preuve = 'y'.repeat(PREUVE_MAX_MESSAGE_FIL)
    const envoi = b.envoyer({ texte, preuve, nature: 'ordre' })
    expect(envoi).toMatchObject({ ok: true, a: 'conv-2', nature: 'ordre' })
    expect(b.lignes()).toEqual([
      {
        type: 'message',
        id: envoi.id,
        at: T,
        de: { fil: 'conv-1' },
        a: 'conv-2',
        nature: 'ordre',
        texte,
        preuve,
        duChef: true
      }
    ])
    b.envoyer()
    expect(b.lignes()[1]).toMatchObject({ nature: 'info' })
    expect(Object.keys(b.lignes()[1])).not.toContain('duChef')
    expect(Object.keys(b.lignes()[1])).not.toContain('preuve')
  })

  it('un plan commun permet l’ordre entre deux dépôts', () => {
    const b = banc({ lienDePlan: () => true })
    expect(b.envoyer({ nature: 'ordre', destinataire: 'conv-3' }).ok).toBe(true)
  })

  it('on ne répond qu’à un message reçu', () => {
    const b = banc()
    const { id } = b.envoyer()
    expect(() => b.envoyer({ repondA: id, texte: 'autre' })).toThrow(/adressé à conv-2/)
    b.envoyer({ destinataire: 'conv-1', repondA: id }, 'conv-2')
    expect(b.lignes()[1].repondA).toBe(id)
  })

  it('le même texte se refuse pendant dix minutes, au même destinataire seulement', () => {
    const b = banc()
    b.envoyer()
    expect(() => b.envoyer({}, 'conv-1', T + DOUBLON_MS - 1)).toThrow(/doublon/)
    expect(b.envoyer({ destinataire: 'conv-3' }).ok).toBe(true)
    expect(b.envoyer({ texte: 'autre' }).ok).toBe(true)
    expect(b.envoyer({}, 'conv-1', T + DOUBLON_MS).ok).toBe(true)
  })

  it('le plafond par heure tient au message près, puis se libère', () => {
    const b = banc()
    for (let i = 0; i < ENVOIS_MAX_PAR_HEURE; i++) b.envoyer({ texte: `n${i}` })
    expect(() => b.envoyer({ texte: 'trop' }, 'conv-1', T + 3_599_999)).toThrow(/Plafond atteint/)
    expect(b.envoyer({ texte: 'autre fil' }, 'conv-3').ok).toBe(true)
    expect(b.envoyer({ texte: 'plus tard' }, 'conv-1', T + 3_600_000).ok).toBe(true)
  })

  it('un journal qui ne se lit ou ne s’écrit pas se dit, avec sa cause', () => {
    const b = banc()
    b.etat.lecture = false
    expect(() => b.envoyer()).toThrow(/illisible \(disque absent\)/)
    b.etat.lecture = true
    b.etat.refusees = [1]
    expect(() => b.envoyer()).toThrow(/non écrit \(disque plein\)/)
  })
})

describe('recevoir ses messages', () => {
  it('chacun est livré une fois, en tête du tour ou à la demande', () => {
    const b = banc()
    b.envoyer({ texte: 'premier' })
    const o = { journal: 'j', io: b.io, maintenant: T }
    expect(blocMessagesPourTour('conv-2', o)).toContain('premier')
    expect(blocMessagesPourTour('conv-2', o)).toBe('')
    b.envoyer({ texte: 'second' })
    expect(lireMesMessages('conv-2', o)).toMatchObject({ ok: true, livres: 1, reste: 0 })
    expect(lireMesMessages('conv-2', o)).toEqual({
      ok: true,
      messages: 'aucun message',
      livres: 0,
      reste: 0
    })
    expect(blocMessagesPourTour(undefined, o)).toBe('')
    expect(blocMessagesPourTour(' ', o)).toBe('')
  })

  it('en panne, le tour continue sans message, la demande explicite dit la cause', () => {
    const b = banc()
    b.etat.lecture = false
    const o = { journal: 'j', io: b.io }
    expect(blocMessagesPourTour('conv-2', o)).toBe('')
    expect(messagesAAfficher('conv-2', o)).toEqual([])
    expect(() => lireMesMessages('conv-2', o)).toThrow(/illisible \(disque absent\)/)
    expect(() => lireMesMessages(' ', o)).toThrow(/aucun fil connu/)
  })
})

describe('les messages montrés dans le fil', () => {
  it('le sens, la remise, l’hypothèse et la limite', () => {
    const b = banc()
    const un = b.envoyer({ texte: 'un', nature: 'decouverte' }).id
    const deux = b.envoyer({ texte: 'deux', nature: 'decouverte', preuve: 'code 0' }).id
    b.envoyer({ texte: 'ailleurs', destinataire: 'conv-4' }, 'conv-3')
    const noter = (ids: unknown[], annule = false): void =>
      b.io.ajouter('j', JSON.stringify({ type: 'livre', fil: 'conv-2', ids, annule }))
    noter([un, deux, 3])
    noter([deux], true)
    b.etat.texte += `${JSON.stringify({ type: 'message', id: 'abîmé', a: 'conv-2' })}\n`
    const o = { journal: 'j', io: b.io }
    expect(messagesAAfficher('conv-2', o)).toEqual([
      {
        id: un,
        sens: 'recu',
        autreFil: 'conv-1',
        nature: 'decouverte',
        texte: 'un',
        at: T,
        livre: true,
        hypothese: true
      },
      {
        id: deux,
        sens: 'recu',
        autreFil: 'conv-1',
        nature: 'decouverte',
        texte: 'deux',
        at: T,
        livre: false,
        hypothese: false,
        preuve: 'code 0'
      }
    ])
    expect(messagesAAfficher('conv-1', { ...o, max: 1 })).toMatchObject([
      { id: deux, sens: 'envoye', autreFil: 'conv-2' }
    ])
    expect(messagesAAfficher(' ', o)).toEqual([])
    for (let i = 0; i < 20; i++) b.envoyer({ texte: `n${i}` })
    expect(messagesAAfficher('conv-1', o)).toHaveLength(20)
  })
})

describe('un ordre réveille le fil inactif', () => {
  const message = { id: 'msg-1', de: 'conv-1', a: 'conv-2', texte: 'fais-le' }
  const reveiller = (
    b: ReturnType<typeof banc>,
    deps: Partial<Parameters<typeof reveillerSurOrdre>[1]> = {}
  ): ReturnType<typeof reveillerSurOrdre> =>
    reveillerSurOrdre(message, {
      tourActif: () => false,
      lancer: async () => ({ ok: true, turnId: 't9' }),
      journal: 'j',
      io: b.io,
      maintenant: T,
      ...deps
    })
  const remise = { type: 'livre', at: T, fil: 'conv-2', ids: ['msg-1'], par: 'reveil' }

  it('lancé : la remise est notée avant, et le texte de l’ordre part signé', async () => {
    const b = banc()
    const lancer = vi.fn(async () => ({ ok: true, turnId: 't9' }))
    expect(await reveiller(b, { lancer })).toMatchObject({ reveil: 'lance', turnId: 't9' })
    expect(b.lignes()).toEqual([remise])
    expect(lancer).toHaveBeenCalledWith(
      'conv-2',
      expect.stringMatching(/^Ordre de conv-1[\s\S]*fais-le/)
    )
    expect('turnId' in (await reveiller(b, { lancer: async () => ({ ok: true }) }))).toBe(false)
  })

  it('occupé ou invérifiable : rien ne part, rien n’est noté', async () => {
    const b = banc()
    const lancer = vi.fn(async () => ({ ok: true }))
    expect(await reveiller(b, { tourActif: () => true, lancer })).toMatchObject({
      reveil: 'occupe'
    })
    expect(await reveiller(b, { tourActif: undefined, lancer })).toMatchObject({
      reveil: 'indisponible'
    })
    expect(await reveiller(b, { lancer: undefined })).toMatchObject({ reveil: 'indisponible' })
    expect(lancer).not.toHaveBeenCalled()
    expect(b.etat.texte).toBe('')
  })

  it.each<[string, () => Promise<{ ok: boolean; error?: string }>]>([
    ['quota', async () => ({ ok: false, error: 'quota' })],
    ['cause non renseignée', async () => ({ ok: false })],
    ['panne', () => Promise.reject(new Error('panne'))]
  ])('pas démarré (%s) : la remise est annulée et l’ordre attend', async (cause, lancer) => {
    const b = banc()
    const lu = await reveiller(b, { lancer })
    expect(lu.reveil).toBe('echec')
    expect(lu.detail).toContain(`(${cause}) : l’ordre reste en attente`)
    expect(b.lignes()).toEqual([remise, { ...remise, annule: true }])
  })

  it('journal en panne : aucun tour avant la note, et une annulation ratée se dit', async () => {
    const avant = banc()
    avant.etat.refusees = [1]
    const lancer = vi.fn(async () => ({ ok: true }))
    expect((await reveiller(avant, { lancer })).detail).toContain('non écrit (disque plein)')
    expect(lancer).not.toHaveBeenCalled()
    const apres = banc()
    apres.etat.refusees = [2]
    const lu = await reveiller(apres, { lancer: async () => ({ ok: false, error: 'quota' }) })
    expect(lu.reveil).toBe('echec')
    expect(lu.detail).toContain('renvoie-le')
  })
})

describe('le journal sur le disque', () => {
  it('absent, il se lit vide ; il se crée au premier ajout ; illisible, l’erreur remonte', () => {
    const racine = mkdtempSync(join(tmpdir(), 'autowin-trous-messages-'))
    racines.push(racine)
    const journal = cheminJournalMessagesFils(join(racine, 'neuf'))
    expect(ioJournalNode.lire(journal)).toBe('')
    ioJournalNode.ajouter(journal, 'a')
    ioJournalNode.ajouter(journal, 'b')
    expect(readFileSync(journal, 'utf8')).toBe('a\nb\n')
    const bouche = join(racine, 'dossier')
    mkdirSync(bouche)
    expect(() => ioJournalNode.lire(bouche)).toThrow()
  })
})
