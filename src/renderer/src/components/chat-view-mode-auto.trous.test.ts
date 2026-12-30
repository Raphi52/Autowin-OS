// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLE_MODE_AUTO_CONVS, EVT_ARMER_MODE_AUTO } from './chat-auto-convs'
import {
  CLE_SEUILS_CHAINE_AUTO,
  DELAI_SONDAGE_FICHIER,
  DELAI_SONDAGE_FIL,
  DUREE_MAX_SONDAGE_FICHIER,
  DUREE_MAX_SONDAGE_FIL
} from './chat-auto-mode'
import { monterCrochet, poserPont } from './chat-view-ctx.test-helpers'
import {
  avisAttenteAuto,
  optionsDeSuiteAuto,
  programmerAttenteAuto,
  useModeAutoDuChat,
  type AttenteAuto,
  type MinuteurAuto
} from './chat-view-mode-auto'
import { CLE_DOSSIER_NOUVEAU_FIL, texteFil } from './chat-view-outils'
import { CLE_TOURS_AUTO } from './tours-auto-persistes'

const DEBUT = 1_800_000_000_000
const attente = (plus: Partial<AttenteAuto> = {}): AttenteAuto =>
  ({ action: 'programmer', prompt: 'suite', echeance: DEBUT + 1000, ...plus }) as AttenteAuto

beforeEach(() => {
  vi.useFakeTimers({ now: DEBUT })
  window.localStorage.clear()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('envoi du mode auto', () => {
  it('garde le brouillon et l’origine, et ne vise un fil que s’il est nommé', () => {
    const base = { keepComposerDraft: true, automatique: true, suiteDuModeAuto: true }
    expect(optionsDeSuiteAuto()).toEqual(base)
    expect(optionsDeSuiteAuto('conv-1')).toEqual({ ...base, targetConversationId: 'conv-1' })
  })

  it('l’avis nomme le fichier, sinon le fil, sinon l’heure', () => {
    expect(avisAttenteAuto(attente({ fichier: 'a.txt', filAttendu: 'conv-9' }))).toBe(
      texteFil('auto.attendFichier', { fichier: 'a.txt' })
    )
    expect(avisAttenteAuto(attente({ filAttendu: 'conv-9' }))).toBe(
      texteFil('auto.attendFil', { fil: 'conv-9' })
    )
    const midi = new Date(2026, 11, 2, 12, 34).getTime()
    expect(avisAttenteAuto(attente({ echeance: midi }))).toMatch(/12.34/)
  })
})

describe('attente programmée', () => {
  const poser = (
    a: AttenteAuto,
    toujoursValide: () => boolean = () => true
  ): {
    registre: Map<string, MinuteurAuto>
    envoyer: ReturnType<typeof vi.fn>
    signaler: ReturnType<typeof vi.fn>
    relancer: (b?: AttenteAuto) => void
  } => {
    const registre = new Map<string, MinuteurAuto>()
    const envoyer = vi.fn()
    const signaler = vi.fn()
    const relancer = (b = a): void =>
      programmerAttenteAuto({
        id: 'conv-1',
        attente: b,
        registre,
        dossier: () => 'D:/projet',
        toujoursValide,
        envoyer,
        signaler
      })
    relancer()
    return { registre, envoyer, signaler, relancer }
  }

  it('une heure atteinte envoie une fois et libère le fil, pas avant', async () => {
    const p = poser(attente())
    expect(p.registre.has('conv-1')).toBe(true)
    await vi.advanceTimersByTimeAsync(999)
    expect(p.envoyer).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(p.envoyer).toHaveBeenCalledTimes(1)
    expect(p.signaler).not.toHaveBeenCalled()
    expect(p.registre.has('conv-1')).toBe(false)
  })

  it('une heure déjà passée part tout de suite', async () => {
    const p = poser(attente({ echeance: DEBUT - 5000 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(p.envoyer).toHaveBeenCalledTimes(1)
  })

  it('une attente devenue invalide se retire sans rien envoyer', async () => {
    const p = poser(attente(), () => false)
    await vi.advanceTimersByTimeAsync(1000)
    expect(p.envoyer).not.toHaveBeenCalled()
    expect(p.signaler).not.toHaveBeenCalled()
    expect(p.registre.has('conv-1')).toBe(false)
  })

  it('une attente remplacée ne part plus et n’efface pas la nouvelle', async () => {
    const p = poser(attente())
    p.relancer(attente({ echeance: DEBUT + 5000 }))
    await vi.advanceTimersByTimeAsync(1000)
    expect(p.envoyer).not.toHaveBeenCalled()
    expect(p.registre.has('conv-1')).toBe(true)
    await vi.advanceTimersByTimeAsync(4000)
    expect(p.envoyer).toHaveBeenCalledTimes(1)
  })

  it('le fichier se cherche dans le dossier du fil, à chaque pas, jusqu’à ce qu’il existe', async () => {
    const fichierExiste = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(undefined)
    poserPont({ fichierExiste })
    const p = poser(attente({ fichier: 'a.txt' }))
    await vi.advanceTimersByTimeAsync(1000)
    expect(fichierExiste).toHaveBeenCalledWith('a.txt', 'D:/projet')
    await vi.advanceTimersByTimeAsync(DELAI_SONDAGE_FICHIER - 1)
    expect(fichierExiste).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(fichierExiste).toHaveBeenCalledTimes(2)
    expect(p.envoyer).not.toHaveBeenCalled()
    fichierExiste.mockResolvedValue(true)
    await vi.advanceTimersByTimeAsync(DELAI_SONDAGE_FICHIER)
    expect(p.envoyer).toHaveBeenCalledTimes(1)
    expect(p.registre.has('conv-1')).toBe(false)
  })

  it('une lecture en erreur n’envoie rien, se note, et se rejoue au pas suivant', async () => {
    const note = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const fichierExiste = vi.fn().mockRejectedValueOnce(new Error('partage coupé'))
    poserPont({ fichierExiste })
    const p = poser(attente({ fichier: 'a.txt' }))
    await vi.advanceTimersByTimeAsync(1000)
    expect(p.envoyer).not.toHaveBeenCalled()
    expect(note).toHaveBeenCalledTimes(1)
    fichierExiste.mockResolvedValue(true)
    await vi.advanceTimersByTimeAsync(DELAI_SONDAGE_FICHIER)
    expect(p.envoyer).toHaveBeenCalledTimes(1)
  })

  it('un fil attendu libère l’envoi quand il n’est plus actif', async () => {
    const pilotChatActive = vi
      .fn()
      .mockResolvedValueOnce({ active: true })
      .mockResolvedValueOnce(undefined)
      .mockResolvedValue({ active: false })
    poserPont({ pilotChatActive })
    const p = poser(attente({ filAttendu: 'conv-9' }))
    await vi.advanceTimersByTimeAsync(1000)
    expect(pilotChatActive).toHaveBeenCalledWith('conv-9')
    await vi.advanceTimersByTimeAsync(DELAI_SONDAGE_FIL)
    expect(p.envoyer).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(DELAI_SONDAGE_FIL)
    expect(p.envoyer).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['fichier', { fichier: 'a.txt' }, 'auto.verifFichierIndisponible', { fichier: 'a.txt' }],
    ['fil', { filAttendu: 'conv-9' }, 'auto.verifFilIndisponible', { fil: 'conv-9' }]
  ] as const)('vérification du %s impossible ici : dit, jamais envoyé', async (_n, a, cle, v) => {
    poserPont({})
    const p = poser(attente(a))
    await vi.advanceTimersByTimeAsync(1000)
    expect(p.signaler).toHaveBeenCalledWith(texteFil(cle, v))
    expect(p.envoyer).not.toHaveBeenCalled()
    expect(p.registre.has('conv-1')).toBe(false)
  })

  it.each([
    [
      'fichier',
      { fichier: 'a.txt' },
      DUREE_MAX_SONDAGE_FICHIER,
      texteFil('auto.fichierToujoursAbsent', { fichier: 'a.txt', heures: 48 })
    ],
    [
      'fil',
      { filAttendu: 'conv-9' },
      DUREE_MAX_SONDAGE_FIL,
      texteFil('auto.filToujoursPasFini', { fil: 'conv-9', heures: 24 })
    ]
  ] as const)('attente du %s : abandonnée et dite à la durée maximale', async (_n, a, max, dit) => {
    poserPont({
      fichierExiste: () => Promise.resolve(false),
      pilotChatActive: () => Promise.resolve({ active: true })
    })
    const p = poser(attente(a))
    await vi.advanceTimersByTimeAsync(1000 + max - 1)
    expect(p.signaler).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(p.signaler).toHaveBeenCalledWith(dit)
    expect(p.envoyer).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('une attente annulée pendant la lecture ne part pas quand la réponse arrive', async () => {
    let repondre!: (v: boolean) => void
    poserPont({ fichierExiste: () => new Promise<boolean>((ok) => (repondre = ok)) })
    const p = poser(attente({ fichier: 'a.txt' }))
    await vi.advanceTimersByTimeAsync(1000)
    p.registre.delete('conv-1')
    repondre(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(p.envoyer).not.toHaveBeenCalled()
  })
})

describe('réglages du mode auto par fil', () => {
  const monter = (activeId: string | null = 'conv-1') =>
    monterCrochet(() => useModeAutoDuChat({ activeId }))

  it('relit les fils armés, sans les valeurs qui n’en sont pas', () => {
    window.localStorage.setItem(CLE_MODE_AUTO_CONVS, JSON.stringify(['conv-1', 4, null]))
    const h = monter()
    expect([...h.lire().autoConvs]).toEqual(['conv-1'])
    expect(h.lire().autoActif).toBe(true)
    expect(h.lire().autoArmePour('conv-2')).toBe(false)
    expect(h.lire().autoArmePour(null)).toBe(false)
    h.demonter()
  })

  it('un réglage illisible repart à vide ; l’ancien réglage global arme tous les fils', () => {
    window.localStorage.setItem(CLE_MODE_AUTO_CONVS, '{cassé')
    const h = monter()
    expect(h.lire().autoActif).toBe(false)
    h.demonter()
    window.localStorage.clear()
    window.localStorage.setItem('autowin.chat.modeAuto', '1')
    const g = monter(null)
    expect(g.lire().autoActif).toBe(true)
    expect(g.lire().autoArmePour('conv-77')).toBe(true)
    g.demonter()
  })

  it('un autre écran arme un fil sans toucher aux autres ; l’écoute cesse au démontage', () => {
    window.localStorage.setItem(CLE_MODE_AUTO_CONVS, JSON.stringify(['conv-1']))
    const retirer = vi.spyOn(window, 'removeEventListener')
    const h = monter()
    const armer = (detail: unknown): void =>
      act(() => {
        window.dispatchEvent(new CustomEvent(EVT_ARMER_MODE_AUTO, { detail }))
      })
    const avant = h.lire().autoConvs
    armer('conv-1')
    armer('')
    armer(12)
    expect(h.lire().autoConvs).toBe(avant)
    armer('conv-2')
    expect([...h.lire().autoConvs]).toEqual(['conv-1', 'conv-2'])
    expect(JSON.parse(window.localStorage.getItem(CLE_MODE_AUTO_CONVS)!)).toEqual([
      'conv-1',
      'conv-2'
    ])
    h.demonter()
    expect(retirer).toHaveBeenCalledWith(EVT_ARMER_MODE_AUTO, expect.any(Function))
  })

  it('éteindre un fil retire aussi le réglage global et sa relance programmée', () => {
    window.localStorage.setItem(CLE_MODE_AUTO_CONVS, JSON.stringify(['*', 'conv-1', 'conv-2']))
    const h = monter()
    const part = vi.fn()
    h.lire().autoProgrammeesRef.current.set('conv-1', { minuteur: window.setTimeout(part, 10) })
    h.lire().autoProgrammeesRef.current.set('conv-2', { minuteur: window.setTimeout(part, 10) })
    act(() => h.lire().desarmerAuto('conv-1'))
    expect([...h.lire().autoConvs]).toEqual(['conv-2'])
    expect([...h.lire().autoProgrammeesRef.current.keys()]).toEqual(['conv-2'])
    vi.advanceTimersByTime(10)
    expect(part).toHaveBeenCalledTimes(1)
    act(() => h.lire().desarmerAuto(null))
    expect([...h.lire().autoConvs]).toEqual(['conv-2'])
    h.demonter()
  })

  it('quitter le chat coupe toutes les relances programmées', () => {
    const h = monter()
    const registre = h.lire().autoProgrammeesRef.current
    const part = vi.fn()
    registre.set('conv-1', { minuteur: window.setTimeout(part, 10) })
    h.demonter()
    vi.advanceTimersByTime(20)
    expect(part).not.toHaveBeenCalled()
    expect(registre.size).toBe(0)
  })

  it('le dossier du prochain fil se retient ; un libellé sans chemin est ignoré', () => {
    window.localStorage.setItem(CLE_DOSSIER_NOUVEAU_FIL, 'Mes idées')
    const h = monter()
    expect(h.lire().dossierNouveauFil).toBeNull()
    expect(window.localStorage.getItem(CLE_DOSSIER_NOUVEAU_FIL)).toBeNull()
    act(() => h.lire().setDossierNouveauFil('D:\\projet'))
    expect(h.lire().dossierNouveauFilRef.current).toBe('D:\\projet')
    h.demonter()
    const g = monter()
    expect(g.lire().dossierNouveauFil).toBe('D:\\projet')
    act(() => g.lire().setDossierNouveauFil(null))
    expect(window.localStorage.getItem(CLE_DOSSIER_NOUVEAU_FIL)).toBeNull()
    g.demonter()
  })

  it('les choix du prochain fil se lisent aussitôt par les gestes en cours', () => {
    const h = monter()
    act(() => {
      h.lire().setAutoNouveauFil(true)
      h.lire().setModeleNouveauFil({ model: 'm' } as never)
      h.lire().setCompteNouveauFil('compte-2')
    })
    expect(h.lire().autoNouveauFilRef.current).toBe(true)
    expect(h.lire().modeleNouveauFilRef.current).toEqual({ model: 'm' })
    expect(h.lire().compteNouveauFilRef.current).toBe('compte-2')
    h.demonter()
  })

  it('le garde-fou reçoit le quota, les tours d’affilée du fil et les seuils réglés', () => {
    window.localStorage.setItem(CLE_TOURS_AUTO, JSON.stringify({ 'conv-1': 3 }))
    const h = monter()
    const defaut = h.lire().gardeChaine('conv-2')
    expect(defaut).toMatchObject({ quotaHebdoPct: null, toursAutoDAffilee: 0 })
    h.lire().quotaHebdoRef.current = 42
    expect(h.lire().gardeChaine('conv-1')).toMatchObject({
      quotaHebdoPct: 42,
      toursAutoDAffilee: 3
    })
    const [cle, valeur] = Object.entries(defaut.seuilsChaine).find(
      ([, v]) => typeof v === 'number'
    )!
    window.localStorage.setItem(
      CLE_SEUILS_CHAINE_AUTO,
      JSON.stringify({ ...defaut.seuilsChaine, [cle]: (valeur as number) - 1 })
    )
    expect(h.lire().gardeChaine('conv-1').seuilsChaine).toMatchObject({
      [cle]: (valeur as number) - 1
    })
    h.demonter()
  })
})
