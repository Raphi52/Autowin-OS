import { describe, expect, it } from 'vitest'
import {
  adopterLeTourPersiste,
  completerAvecHistorique,
  filAffichable,
  type MessageAffichable
} from './fil-affichable'

const u = (content: string): MessageAffichable & { content: string } => ({
  role: 'user',
  content
})
const a = (content: string, done = true): MessageAffichable & { content: string } => ({
  role: 'assistant',
  content,
  done
})

describe('filAffichable', () => {
  it("ne RETRECIT pas le fil : un cache tronque ne cache plus l'historique du store", () => {
    // Cache amorce par un tour lance cote main, store complet.
    const store = [u('q1'), a('r1'), u('q2'), a('r2'), u('/kaizen'), a('', false)]
    const cacheTronque = [a('', false)]
    const rendu = filAffichable(cacheTronque, store)
    expect(rendu.map((m) => (m as { content: string }).content)).toEqual([
      'q1',
      'r1',
      'q2',
      'r2',
      '/kaizen',
      ''
    ])
  })

  it('garde la queue VIVANTE du cache, que le store ne connait pas encore', () => {
    const store = [u('q1'), a('r1')]
    const cache = [a('en vol', false)]
    expect(filAffichable(cache, store)).toEqual([u('q1'), a('r1'), a('en vol', false)])
  })

  it('un cache PLEIN gagne sur un store vide (conv-82)', () => {
    const cache = [u('q1'), a('r1')]
    expect(filAffichable(cache, [])).toEqual(cache)
  })

  it('un cache vide est une absence, pas un fil', () => {
    const store = [u('q1'), a('r1')]
    expect(filAffichable([], store)).toEqual(store)
    expect(filAffichable(undefined, store)).toEqual(store)
  })

  it('un cache plus court SANS tour en vol laisse le store faire foi', () => {
    const store = [u('q1'), a('r1'), u('q2'), a('r2')]
    expect(filAffichable([u('q1'), a('r1')], store)).toEqual(store)
  })
})

type Ligne = { role: string; content: string; done?: boolean; messageId?: string }

describe('completerAvecHistorique', () => {
  const h: Ligne[] = [
    { role: 'user', content: 'vieux', messageId: 'b1' },
    { role: 'assistant', content: 'vieille reponse', messageId: 'b2', done: true }
  ]

  it("recolle l'historique meme si le fil live porte deja un message utilisateur (conv-152)", () => {
    const live: Ligne[] = [
      { role: 'assistant', content: 'en vol', done: false },
      { role: 'user', content: 'tape pendant la lecture du store' },
      { role: 'assistant', content: '', done: false }
    ]
    expect(completerAvecHistorique(h, live)).toEqual([...h, ...live])
  })

  it('ne recolle pas DEUX fois : un identifiant persiste deja present suffit', () => {
    const live: Ligne[] = [...h, { role: 'assistant', content: 'en vol', done: false }]
    expect(completerAvecHistorique(h, live)).toBe(live)
  })

  it('un historique vide laisse le fil live intact', () => {
    const live: Ligne[] = [{ role: 'assistant', content: 'en vol', done: false }]
    expect(completerAvecHistorique([], live)).toBe(live)
  })
})

/*
 * REJEU (2026-10-23, « j'ai eu 2x le meme bloc ») : un tour lancé côté main (reprise
 * automatique) a posé UNE question, enregistrée UNE fois — et le fil l'a montrée DEUX fois. Le tour
 * a fini 25 ms après son premier événement : quand la lecture du store est revenue, sa copie
 * persistée était déjà CLOSE, donc gardée, et recollée devant l'amorce live du MÊME tour.
 */
type LigneDeTour = Ligne & { turnId?: string }

describe('un même tour ne se peint jamais deux fois (conv-1118)', () => {
  const reprise: LigneDeTour = { role: 'user', content: '[Reprise automatique] …', messageId: 'm5' }
  const persiste: LigneDeTour = {
    role: 'assistant',
    content: 'Ta demande peut se lire de deux façons…',
    messageId: 'm6',
    turnId: 'tour-2655',
    done: true
  }
  const amorce: LigneDeTour = {
    role: 'assistant',
    content: 'Ta demande peut se lire de deux façons…',
    turnId: 'tour-2655',
    done: true
  }

  it("completerAvecHistorique : la copie persistée du tour en vol n'est pas recollée devant son amorce", () => {
    const rendu = completerAvecHistorique([...h(), reprise, persiste], [amorce])
    expect(rendu.filter((m) => m.turnId === 'tour-2655')).toHaveLength(1)
    expect(rendu).toEqual([...h(), reprise, amorce])
  })

  it("filAffichable : la copie persistée CLOSE du tour en vol n'est pas peinte en plus de la queue vivante", () => {
    const enVol: LigneDeTour = { ...amorce, done: false }
    const rendu = filAffichable([enVol], [...h(), reprise, persiste])
    expect(rendu).toEqual([...h(), reprise, enVol])
  })

  it("un AUTRE tour persisté reste recollé : seul le tour de l'amorce est écarté", () => {
    const autre: LigneDeTour = { ...persiste, messageId: 'm4', turnId: 'tour-precedent' }
    expect(completerAvecHistorique([autre, reprise, persiste], [amorce])).toEqual([
      autre,
      reprise,
      amorce
    ])
  })

  function h(): LigneDeTour[] {
    return [{ role: 'user', content: 'vieux', messageId: 'b1' }]
  }
})

/*
 * 2026-11-21, « 2x le même bloc » sur un lot de plan : la carte « Orchestration » du tour en cours
 * peinte deux fois, l'une figée sur « en cours », l'autre vivante, un avis de l'app entre les deux.
 * La publication du run précédent avait posé « ⛔ Envoi refusé » dans le fil PENDANT le tour suivant :
 * sur le disque, l'avis est donc SOUS la copie du tour en vol, et la recherche de cette copie, qui ne
 * regardait que la fin du fil, s'arrêtait sur lui.
 */
describe('un avis de l’app posé sous le tour en vol', () => {
  type Bulle = MessageAffichable & { content: string }
  const demande = u('/build lot 9')
  const copie: Bulle = {
    role: 'assistant',
    content: '[a exécuté orchestrate]',
    done: false,
    turnId: 'T9'
  }
  const avis = a('⛔ Envoi refusé : rien n’a été envoyé vers son serveur.')
  const enDirect: Bulle = { role: 'assistant', content: 'carte vivante', done: false, turnId: 'T9' }

  it('ne peint le tour en vol qu’une fois, et garde l’avis', () => {
    const store = [u('q1'), a('r1'), demande, copie, avis]
    const cache = [u('q1'), a('r1'), demande, enDirect]
    const rendu = filAffichable(cache, store)
    expect(rendu).toEqual([u('q1'), a('r1'), demande, avis, enDirect])
  })

  it('même quand la bulle en direct ne porte pas encore son tour', () => {
    const sansTour: Bulle = { role: 'assistant', content: 'carte vivante', done: false }
    const rendu = filAffichable([demande, sansTour], [u('q1'), demande, copie, avis])
    expect(rendu).toEqual([u('q1'), demande, avis, sansTour])
  })

  it('la copie CLOSE du même tour, au-dessus de l’avis, n’est pas repeinte non plus', () => {
    const close: Bulle = { ...copie, done: true }
    const rendu = filAffichable([demande, enDirect], [u('q1'), demande, close, avis])
    expect(rendu).toEqual([u('q1'), demande, avis, enDirect])
  })

  it('un tour d’AVANT la dernière demande reste à sa place', () => {
    const ancien: Bulle = { role: 'assistant', content: 'ancien tour', done: true, turnId: 'T8' }
    const rendu = filAffichable([enDirect], [u('q1'), ancien, demande, copie, avis])
    expect(rendu).toEqual([u('q1'), ancien, demande, avis, enDirect])
  })
})

// 2026-10-25 : la bulle vide d'une adoption prend pour base le tour persiste du MEME tour.
describe('adopterLeTourPersiste', () => {
  type Bulle = MessageAffichable & { parts: string[]; providerStatus?: string }
  const amorce: Bulle = {
    role: 'assistant',
    done: false,
    turnId: 'T',
    parts: [],
    providerStatus: 'vivant'
  }
  const persiste: Bulle = {
    role: 'assistant',
    done: false,
    turnId: 'T',
    parts: ['réponse', 'orchestrate']
  }

  it('remplace la bulle vide par la copie non close du même tour, en gardant le direct', () => {
    const fil = adopterLeTourPersiste([{ role: 'user', parts: [] }, persiste], [amorce])
    expect(fil).toEqual([{ ...persiste, providerStatus: 'vivant' }])
  })

  it("laisse la bulle d'un AUTRE tour, ou sans tour, à sa place (même tableau)", () => {
    const autre: Bulle = { ...persiste, turnId: 'mort' }
    const sansTour: Bulle = { role: 'assistant', done: false, parts: [] }
    const fil = [amorce, sansTour]
    expect(adopterLeTourPersiste([autre], fil)).toBe(fil)
    expect(adopterLeTourPersiste([{ ...persiste, done: true }], fil)).toBe(fil)
  })
})

/*
 * Une consigne écrite pendant un tour fait ouvrir à `patchLast` une bulle SOUS elle : la bulle
 * du dessus ne reçoit jamais l'événement `done` et reste « non close » dans le cache. À la
 * réouverture, après deux tours lancés côté main, elle passait pour le tour en vol : la queue
 * recollait [bulle, consigne, suite] APRÈS le dernier tour, et le modèle relisait ce vieil échange
 * comme sa dernière réponse (« reprend » visait une recommandation périmée).
 */
describe('une bulle morte au-dessus d’une consigne n’est pas le tour en vol', () => {
  const contenus = (fil: Array<{ content: string }>): string[] => fil.map((m) => m.content)

  it('un tour clos plus bas prouve que la bulle du dessus est morte : rien n’est recollé', () => {
    const cache = [u('demande'), a('avant la consigne', false), u('consigne'), a('suite')]
    const store = [
      u('demande'),
      a('avant la consigne'),
      u('consigne'),
      a('suite'),
      u('réveil 1'),
      a('réponse 1'),
      u('réveil 2'),
      a('réponse 2')
    ]
    expect(contenus(filAffichable(cache, store))).toEqual(contenus(store))
  })

  it('jumeau : la consigne d’un tour ENCORE en vol garde sa queue vivante', () => {
    const cache = [u('demande'), a('avant la consigne', false), u('consigne'), a('suite', false)]
    const store = [u('q0'), a('r0'), u('demande'), a('avant la consigne', false), u('consigne')]
    expect(contenus(filAffichable(cache, store)).slice(-3)).toEqual([
      'avant la consigne',
      'consigne',
      'suite'
    ])
  })
})
