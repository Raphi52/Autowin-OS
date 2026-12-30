import { describe, expect, it, vi } from 'vitest'
import { Dictee, insererDictee, type DependancesDictee } from './composer-dictee'
import { DUREE_MAX_DICTEE_MS, TAUX_WHISPER } from './whisper-audio'

/** Un micro factice dont chaque branchement et chaque fermeture se comptent. */

function banc(plus: Partial<DependancesDictee> = {}, taux = TAUX_WHISPER) {
  type Bloc = { inputBuffer: { getChannelData(c: number): Float32Array } }
  const piste = { stop: vi.fn() }
  const source = { connect: vi.fn(), disconnect: vi.fn() }
  const noeud = {
    connect: vi.fn(),
    disconnect: vi.fn(),
    onaudioprocess: null as ((e: Bloc) => void) | null
  }
  const ctx = {
    sampleRate: taux,
    destination: { sortie: true },
    createMediaStreamSource: vi.fn(() => source),
    createScriptProcessor: vi.fn(() => noeud),
    close: vi.fn(() => Promise.resolve())
  }
  const transcrire = vi.fn((_wav: Uint8Array) => Promise.resolve('dicté'))
  const deps = {
    micro: () => Promise.resolve({ getTracks: () => [piste] }),
    contexte: () => ctx,
    transcrire,
    onTexte: vi.fn(),
    onApercu: vi.fn(),
    onNiveau: vi.fn(),
    ...plus
  } as unknown as DependancesDictee
  const dictee = new Dictee(deps)
  return {
    dictee,
    deps,
    piste,
    source,
    noeud,
    ctx,
    transcrire,
    pousser: (bloc: Float32Array) =>
      noeud.onaudioprocess?.({ inputBuffer: { getChannelData: () => bloc } })
  }
}
const parole = (n: number): Float32Array => new Float32Array(n).fill(0.3)
const silence = (n: number): Float32Array => new Float32Array(n)
const suites = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

describe('dictée — ouverture et fermeture du micro', () => {
  it('branche le micro jusqu’à la sortie, puis débranche et ferme tout à l’arrêt', async () => {
    const b = banc()
    expect(await b.dictee.demarrer()).toBe(true)
    expect(b.dictee.enCours).toBe(true)
    expect(b.source.connect).toHaveBeenCalledWith(b.noeud)
    expect(b.noeud.connect).toHaveBeenCalledWith(b.ctx.destination)
    expect(b.piste.stop).not.toHaveBeenCalled()
    await b.dictee.arreter()
    expect(b.dictee.enCours).toBe(false)
    for (const geste of [b.piste.stop, b.noeud.disconnect, b.source.disconnect, b.ctx.close])
      expect(geste).toHaveBeenCalledTimes(1)
    expect(b.noeud.onaudioprocess).toBeNull()
  })

  it('annuler ferme tout, sans transcrire', async () => {
    const b = banc()
    await b.dictee.demarrer()
    b.pousser(parole(1600))
    b.dictee.annuler()
    await suites()
    expect(b.piste.stop).toHaveBeenCalledTimes(1)
    expect(b.ctx.close).toHaveBeenCalledTimes(1)
    expect(b.transcrire).not.toHaveBeenCalled()
    expect(b.dictee.enCours).toBe(false)
  })

  it('déjà ouverte, elle n’ouvre pas un deuxième micro', async () => {
    const b = banc()
    await b.dictee.demarrer()
    expect(await b.dictee.demarrer()).toBe(true)
    expect(b.ctx.createScriptProcessor).toHaveBeenCalledTimes(1)
  })

  it('annulée pendant l’autorisation, elle referme le micro qui arrive', async () => {
    const piste = { stop: vi.fn() }
    let accorder!: (v: unknown) => void
    const b = banc({ micro: () => new Promise((ok) => (accorder = ok)) as never })
    const ouverture = b.dictee.demarrer()
    b.dictee.annuler()
    accorder({ getTracks: () => [piste] })
    expect(await ouverture).toBe(false)
    expect(piste.stop).toHaveBeenCalledTimes(1)
    expect(b.ctx.createMediaStreamSource).not.toHaveBeenCalled()
  })

  it('une panne après l’ouverture du micro le referme et laisse réessayer', async () => {
    const b = banc()
    b.ctx.createScriptProcessor.mockImplementationOnce(() => {
      throw new Error('audio indisponible')
    })
    expect(await b.dictee.demarrer()).toBe(false)
    expect(b.dictee.enCours).toBe(false)
    expect(b.piste.stop).toHaveBeenCalledTimes(1)
    expect(await b.dictee.demarrer()).toBe(true)
  })

  it('arrêter sans avoir démarré ne rend rien et ne touche pas l’aperçu', async () => {
    const b = banc()
    expect(await b.dictee.arreter()).toBe('')
    expect(b.deps.onApercu).not.toHaveBeenCalled()
  })
})

describe('dictée — ce qui part au moteur', () => {
  it('sans réglage de volume, le son reste celui du micro ; réglé, il est amplifié', async () => {
    const b = banc()
    await b.dictee.demarrer()
    b.pousser(parole(1600))
    expect(b.deps.onNiveau).toHaveBeenLastCalledWith(expect.closeTo(0.3, 2))
    const fort = banc({ gain: () => 2 })
    await fort.dictee.demarrer()
    fort.pousser(parole(1600))
    expect(fort.deps.onNiveau).toHaveBeenLastCalledWith(expect.closeTo(0.6, 2))
  })

  it('le bloc du micro est copié : le tampon recyclé ne change pas l’audio envoyé', async () => {
    const b = banc()
    await b.dictee.demarrer()
    const bloc = parole(1600)
    b.pousser(bloc)
    bloc.fill(0)
    await b.dictee.arreter()
    const envoye = b.transcrire.mock.calls[0]![0]
    expect(envoye.slice(44).some((octet) => octet !== 0)).toBe(true)
  })

  it('un taux inconnu retombe sur celui du moteur', async () => {
    const b = banc({}, 0)
    await b.dictee.demarrer()
    b.pousser(parole((TAUX_WHISPER * DUREE_MAX_DICTEE_MS) / 1000 - 1))
    expect(b.transcrire).not.toHaveBeenCalled()
    b.pousser(parole(1))
    b.pousser(silence(TAUX_WHISPER))
    await suites()
    expect(b.transcrire).toHaveBeenCalled()
  })

  it('une fin de phrase muette ou en panne rend un texte vide', async () => {
    const vide = banc()
    await vide.dictee.demarrer()
    expect(await vide.dictee.arreter()).toBe('')
    expect(vide.transcrire).not.toHaveBeenCalled()
    const casse = banc({ transcrire: () => Promise.reject(new Error('moteur')) })
    await casse.dictee.demarrer()
    casse.pousser(parole(1600))
    expect(await casse.dictee.arreter()).toBe('')
  })
})

describe('dictée — aperçu et phrases', () => {
  /** Une phrase finie : assez de parole, puis assez de silence. */
  const phrase = (b: ReturnType<typeof banc>): void => {
    b.pousser(parole(8000))
    b.pousser(silence(12000))
  }

  it('l’aperçu part à 1,5 s d’audio nouveau, pas un échantillon avant', async () => {
    const b = banc()
    await b.dictee.demarrer()
    b.pousser(parole(23999))
    await suites()
    expect(b.transcrire).not.toHaveBeenCalled()
    b.pousser(parole(1))
    await suites()
    expect(b.transcrire).toHaveBeenCalledTimes(1)
    expect(b.deps.onApercu).toHaveBeenCalledWith('dicté')
    b.pousser(parole(10))
    await suites()
    expect(b.transcrire).toHaveBeenCalledTimes(1)
  })

  it('un aperçu de même longueur remplace, un plus court ou vide non', async () => {
    const textes = ['abc', 'abd', 'ab', ' ']
    // Un taux plus bas espace moins les aperçus : quatre tiennent avant la coupe de la phrase.
    const b = banc({ transcrire: () => Promise.resolve(textes.shift() ?? '') })
    await b.dictee.demarrer()
    b.pousser(parole(24000))
    await suites()
    const vad = b.dictee as unknown as { apercuDepuis: number }
    vad.apercuDepuis = 0
    b.pousser(parole(1))
    await suites()
    expect(vi.mocked(b.deps.onApercu!).mock.calls).toEqual([['abc'], ['abd']])
    for (let i = 0; i < 2; i++) {
      vad.apercuDepuis = 0
      b.pousser(parole(1))
      await suites()
    }
    expect(b.deps.onApercu).toHaveBeenCalledTimes(2)
  })

  it('un aperçu raté ne coupe ni l’écoute ni l’aperçu suivant', async () => {
    const b = banc()
    b.transcrire.mockRejectedValueOnce(new Error('moteur occupé'))
    await b.dictee.demarrer()
    b.pousser(parole(24000))
    await suites()
    expect(b.dictee.enCours).toBe(true)
    phrase(b)
    await suites()
    expect(b.deps.onTexte).toHaveBeenCalledWith('dicté')
  })

  it('une phrase ratée est perdue seule : la suivante s’écrit', async () => {
    const b = banc()
    b.transcrire.mockRejectedValueOnce(new Error('moteur'))
    await b.dictee.demarrer()
    phrase(b)
    await suites()
    expect(b.deps.onTexte).not.toHaveBeenCalled()
    expect(b.dictee.aDejaEcrit).toBe(false)
    phrase(b)
    await suites()
    expect(vi.mocked(b.deps.onTexte!).mock.calls).toEqual([['dicté']])
    expect(b.dictee.aDejaEcrit).toBe(true)
  })

  it('une phrase vide n’écrit rien', async () => {
    const b = banc({ transcrire: () => Promise.resolve('  ') })
    await b.dictee.demarrer()
    phrase(b)
    await suites()
    expect(b.deps.onTexte).not.toHaveBeenCalled()
    expect(b.dictee.aDejaEcrit).toBe(false)
  })

  it('arrêter efface l’aperçu avant même la transcription de la fin', async () => {
    const b = banc()
    await b.dictee.demarrer()
    b.pousser(parole(1600))
    const fin = b.dictee.arreter()
    expect(vi.mocked(b.deps.onApercu!).mock.calls).toEqual([['']])
    expect(await fin).toBe('dicté')
  })
})

describe('insertion du texte dicté', () => {
  it('une position hors du texte se ramène à ses bords', () => {
    expect(insererDictee('abc', 'x', 99)).toEqual({ texte: 'abc x', caret: 5 })
    expect(insererDictee('abc', 'x', -4)).toEqual({ texte: 'x abc', caret: 1 })
    expect(insererDictee('abc', ' ', 99)).toEqual({ texte: 'abc', caret: 3 })
    expect(insererDictee('abc', ' ', -4)).toEqual({ texte: 'abc', caret: 0 })
    expect(insererDictee('a b', 'x', 2)).toEqual({ texte: 'a x b', caret: 3 })
  })
})
