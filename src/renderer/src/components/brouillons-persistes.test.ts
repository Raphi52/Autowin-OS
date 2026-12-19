import { describe, expect, it, vi } from 'vitest'
import {
  CLE_BROUILLONS,
  lireBrouillons,
  lireBrouillonsComplets,
  lireConseilsActifs,
  lireSuitesCouncil,
  memoriserBrouillon,
  memoriserConseilActif,
  memoriserRefus,
  memoriserSuitesCouncil,
  protegerEnvoiCouncil,
  retirerEnvoiCouncil,
  oublierBrouillons
} from './brouillons-persistes'

function stockageFactice(initial: Record<string, string> = {}): {
  getItem: (cle: string) => string | null
  setItem: (cle: string, valeur: string) => void
} {
  const data = new Map(Object.entries(initial))
  return {
    getItem: (cle) => data.get(cle) ?? null,
    setItem: (cle, valeur) => void data.set(cle, valeur)
  }
}

it('isole la suite par fil et tentative, sans chemin local, reprise ni paramètre de commande', () => {
  const donnees = new Map<string, string>()
  vi.stubGlobal('sessionStorage', {
    get length() {
      return donnees.size
    },
    key: (i: number) => [...donnees.keys()][i],
    getItem: (cle: string) => donnees.get(cle),
    setItem: (cle: string, valeur: string) => donnees.set(cle, valeur),
    removeItem: (cle: string) => donnees.delete(cle)
  })
  try {
    const tentativeCouncil = crypto.randomUUID()
    const original = {
      name: 'avis.bin',
      mimeType: 'application/octet-stream',
      kind: 'file' as const,
      size: 3,
      content: 'AP+A'
    }
    const suite = {
      tentativeCouncil,
      apresConseil: true as const,
      id: 0,
      text: '  Suite  ',
      attachments: [original]
    }
    const piece = { ...original, chemin: 'chemin-confidentiel' }
    const entree = { ...suite, attachments: [piece], suiteDuModeAuto: true, commande: 'interdite' }
    expect(memoriserSuitesCouncil('A', [entree])).toBe(true)
    expect(
      memoriserSuitesCouncil('A', [suite, { ...suite, tentativeCouncil: crypto.randomUUID() }])
    ).toBe(false)
    expect(memoriserSuitesCouncil('A', [{ ...suite, text: '/council relancer' }])).toBe(false)
    const [cle, valeur] = [...donnees][0]
    expect(valeur).not.toMatch(/chemin-confidentiel|suiteDuModeAuto|commande/)
    donnees.set(cle.slice(0, -1) + 'B', valeur)
    expect(lireSuitesCouncil()).toEqual(new Map([['A', [suite]]]))
    expect(memoriserSuitesCouncil('A', [])).toBe(true)
    expect(donnees.has(cle)).toBe(false)
    expect(lireSuitesCouncil().size).toBe(0)
    const suivante = crypto.randomUUID()
    expect(memoriserConseilActif('B', 'invalide', true)).toBe(false)
    expect(memoriserConseilActif('B', tentativeCouncil, true)).toBe(true)
    expect(lireConseilsActifs()).toEqual(new Map([['B', tentativeCouncil]]))
    expect(lireSuitesCouncil().size).toBe(0)
    expect(memoriserConseilActif('B', suivante, true)).toBe(true)
    memoriserConseilActif('B', tentativeCouncil, false)
    expect(lireConseilsActifs()).toEqual(new Map([['B', suivante]]))
    memoriserConseilActif('B', suivante, false)
    expect(lireConseilsActifs().size).toBe(0)
  } finally {
    vi.unstubAllGlobals()
  }
})

describe('brouillons persistés', () => {
  const membres = ['sonnet', 'grok', 'luna'].map((model) => ({ provider: 'test', model }))
  const refus = { turnId: 'refus-1', membres, motif: 'Trop tard' }
  const enAttente = { ...refus, fil: 'A', saisie: '/council  Premier avis ?  ' }

  it('protège avant effacement et déplace seulement la tentative vers le fil créé', () => {
    const store = stockageFactice()
    const envoi = { ...enAttente, turnId: crypto.randomUUID(), motif: undefined }
    memoriserBrouillon('A', envoi.saisie, store)
    expect(protegerEnvoiCouncil(envoi, undefined, store)).toBe(true)
    expect(lireBrouillons(store)).toEqual({})
    expect(lireBrouillonsComplets(store).get('A')?.attente).toEqual([
      { ...envoi, enVerification: true }
    ])
    memoriserBrouillon('A', 'Autre brouillon', store)
    memoriserBrouillon('B', 'Brouillon du nouveau fil', store)
    expect(protegerEnvoiCouncil({ ...envoi, fil: 'B' }, 'A', store)).toBe(true)
    expect(lireBrouillonsComplets(store).get('A')?.attente).toBeUndefined()
    retirerEnvoiCouncil('B', 'autre', store)
    expect(lireBrouillonsComplets(store).get('B')?.attente).toHaveLength(1)
    retirerEnvoiCouncil('B', envoi.turnId, store)
    expect(lireBrouillons(store)).toEqual({ A: 'Autre brouillon', B: 'Brouillon du nouveau fil' })
    expect(lireBrouillonsComplets(store).get('B')?.attente).toBeUndefined()
  })

  it('refuse la mise en attente si le stockage rejette la sauvegarde', () => {
    const store = stockageFactice()
    memoriserBrouillon('A', enAttente.saisie, store)
    expect(
      protegerEnvoiCouncil({ ...enAttente, turnId: crypto.randomUUID() }, undefined, {
        ...store,
        setItem: () => {
          throw new Error('QuotaExceeded')
        }
      })
    ).toBe(false)
    expect(lireBrouillons(store)).toEqual({ A: enAttente.saisie })
  })

  it('garde plusieurs refus par fil sans doublon et transfère uniquement celui récupéré', () => {
    const store = stockageFactice()
    const second = { ...enAttente, turnId: 'refus-2', saisie: '/council Deuxième' }
    const autre = { ...enAttente, fil: 'B' }
    memoriserBrouillon('A', 'Plus récent', store)
    for (const c of [enAttente, second, autre, enAttente]) memoriserRefus(c, store)
    expect(lireBrouillons(store)).toEqual({ A: 'Plus récent' })
    expect(lireBrouillonsComplets(store).get('A')?.attente).toEqual([enAttente, second])
    memoriserBrouillon('A', '', store)
    expect(lireBrouillons(store)).toEqual({})
    memoriserBrouillon('A', { input: enAttente.saisie, conseil: { refus } }, store)
    memoriserBrouillon('A', enAttente.saisie + 'suite', store)
    expect(lireBrouillonsComplets(store).get('A')).toEqual({
      input: enAttente.saisie + 'suite',
      conseil: { refus },
      attente: [second]
    })
    memoriserBrouillon('A', '', store)
    expect(lireBrouillonsComplets(store).get('A')).toEqual({ input: '', attente: [second] })
    oublierBrouillons(['A'], store)
    expect([...lireBrouillonsComplets(store)]).toEqual([['B', { input: '', attente: [autre] }]])
  })

  it('isole les données invalides et ne réécrit jamais de contenu de pièce jointe', () => {
    const piece = { content: 'octets', thumbnail: 'miniature' }
    const store = stockageFactice({
      [CLE_BROUILLONS]: JSON.stringify({
        A: {
          input: enAttente.saisie,
          attachments: [piece],
          conseil: { choix: ['test/sonnet', 2, null], refus: { ...refus, membres: [piece] } },
          attente: [
            null,
            { ...enAttente, fil: 'B' },
            { ...enAttente, saisie: 'ordinaire' },
            { ...enAttente, saisie: '/council ' + 'x'.repeat(200_000) },
            { ...enAttente, membres: [membres[0], membres[1], membres[0]] },
            { ...enAttente, turnId: '' },
            { ...enAttente, turnId: 'x'.repeat(513) },
            { ...enAttente, membres: membres.map((m) => ({ ...m, ...piece })), ...piece }
          ]
        },
        B: { input: 'texte', conseil: { refus } },
        C: 'ancien'
      })
    })
    expect(lireBrouillonsComplets(store).get('A')).toEqual({
      input: enAttente.saisie,
      attente: [enAttente]
    })
    expect(lireBrouillonsComplets(store).get('B')).toEqual({ input: 'texte' })
    memoriserBrouillon('C', 'ancien complété', store)
    expect(store.getItem(CLE_BROUILLONS)).not.toMatch(/octets|miniature|attachments/)
    expect(lireBrouillons(store)).toEqual({ A: enAttente.saisie, B: 'texte', C: 'ancien complété' })
  })

  it('borne la liste des refus et préserve un siège vide au lieu de choisir pour lui', () => {
    const choix = ['test/sonnet', '', 'test/luna']
    const attente = Array.from({ length: 60 }, (_, i) => ({ ...enAttente, turnId: String(i) }))
    const store = stockageFactice({
      [CLE_BROUILLONS]: JSON.stringify({
        A: { input: enAttente.saisie, conseil: { choix }, attente }
      })
    })
    const a = lireBrouillonsComplets(store).get('A')
    expect(a?.conseil).toEqual({ choix })
    expect(a?.attente).toEqual(attente.slice(0, 32))
  })

  it('rend le texte tapé APRÈS un rechargement de fenêtre — le défaut corrigé', () => {
    const store = stockageFactice()
    memoriserBrouillon('conv-7', 'un message à moitié écrit', store)
    // Rechargement : la mémoire du renderer repart de zéro, seul le stockage subsiste.
    expect(lireBrouillons(store)['conv-7']).toBe('un message à moitié écrit')
  })

  it('garde les brouillons de conversations DIFFÉRENTES sans les mélanger', () => {
    const store = stockageFactice()
    memoriserBrouillon('conv-1', 'texte A', store)
    memoriserBrouillon('conv-2', 'texte B', store)
    expect(lireBrouillons(store)).toEqual({ 'conv-1': 'texte A', 'conv-2': 'texte B' })
  })

  it('oublie le brouillon dès que le composer est vidé (envoi)', () => {
    const store = stockageFactice()
    memoriserBrouillon('conv-1', 'parti', store)
    memoriserBrouillon('conv-1', '', store)
    expect(lireBrouillons(store)['conv-1']).toBeUndefined()
  })

  it('ignore une entrée corrompue sans perdre les autres', () => {
    const store = stockageFactice({
      [CLE_BROUILLONS]: JSON.stringify({ 'conv-1': 42, 'conv-2': 'survit' })
    })
    expect(lireBrouillons(store)).toEqual({ 'conv-2': 'survit' })
  })

  it('rend un objet vide sur un stockage illisible, sans lever', () => {
    const store = stockageFactice({ [CLE_BROUILLONS]: '{pas du json' })
    expect(lireBrouillons(store)).toEqual({})
  })

  it('oublie les conversations supprimées et laisse les autres intactes', () => {
    const store = stockageFactice()
    memoriserBrouillon('conv-1', 'A', store)
    memoriserBrouillon('conv-2', 'B', store)
    oublierBrouillons(['conv-1'], store)
    expect(lireBrouillons(store)).toEqual({ 'conv-2': 'B' })
  })

  it('n’explose pas quand l’écriture est refusée (quota)', () => {
    const store = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceeded')
      }
    }
    expect(() => memoriserBrouillon('conv-1', 'texte', store)).not.toThrow()
  })
})
