import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { configureAutowinAppDataBase } from '../app/app-data'
import {
  annoncerFermeture,
  cheminJournalArrets,
  journaliserCauseFermeture,
  oublierOrigineFermeture
} from '../app/journal-arrets'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { journaliserSaisie, lireSaisies, rattacherSaisieAuTour } from '../store/journal-saisie'
import { autorisationDuFil } from './git-apres-fil'

const fil = 'conv-9'
const demande = 'Corrige la fin du tour'
const consigne = 'Reprends la vérification et ne publie rien manuellement.'
const user = (content: string) => ({ role: 'user', content })

function source(messages: ReturnType<typeof user>[]) {
  return {
    autoCloseEnabled: () => true,
    gitApresFilActif: () => true,
    conversations: { get: () => ({ messages }) }
  }
}

describe('publication après une reprise de l’application', () => {
  let base: string
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'reprise-publication-'))
    configureAutowinAppDataBase(base)
  })
  afterEach(() => {
    configureAutowinAppDataBase(undefined)
    supprimerArbre(base)
  })

  it('une reprise ne donne pas un accord et ne retire pas celui du panneau', async () => {
    await journaliserSaisie({
      conversationId: fil,
      voie: 'message',
      texte: consigne,
      origine: 'redemarrage'
    })
    const seule = source([user(consigne)])
    expect(autorisationDuFil(seule, fil).demandesDuFil).toEqual([])
    expect(autorisationDuFil(seule, fil).refus).toBeDefined()
    const os = source([user(demande), user(consigne)])
    expect(autorisationDuFil(os, fil, { demande: consigne }).refus).toBeUndefined()
    expect(autorisationDuFil(os, fil).demande).toBe(demande)
    expect(autorisationDuFil({ ...os, gitApresFilActif: () => false }, fil).refus).toBeDefined()
  })

  it.each(['message', 'orientation'] as const)(
    'le même texte humain reste prioritaire (%s)',
    async (voie) => {
      await journaliserSaisie({ conversationId: fil, voie, texte: consigne })
      await journaliserSaisie({
        conversationId: fil,
        voie: 'message',
        texte: consigne,
        origine: 'redemarrage'
      })
      expect(autorisationDuFil(source([user(demande), user(consigne)]), fil).refus).toBeDefined()
    }
  )

  async function ancienTour(
    options: {
      cible?: string
      ok?: boolean
      texte?: string
      lie?: boolean
      arret?: string
      age?: number
    } = {}
  ) {
    const fermeture = Date.now() - (options.age ?? 5000)
    if (options.arret !== '') {
      annoncerFermeture(`restart_app (${options.arret ?? fil})`)
      journaliserCauseFermeture(cheminJournalArrets(base), new Date(fermeture))
      oublierOrigineFermeture()
    }
    const data = {
      conversationId: options.cible ?? fil,
      enFile: true,
      consigne: options.texte ?? consigne
    }
    const action = {
      kind: 'action',
      name: 'restart_app',
      at: fermeture - 2000,
      ok: options.ok ?? true,
      data
    }
    const avant = { role: 'assistant', content: '', messageId: 'avant', parts: [action] }
    const entree = { ...user(consigne), messageId: 'suite', parentMessageId: 'avant' }
    const suite = { role: 'assistant', content: '', parentMessageId: 'suite', turnId: 'tour' }
    await journaliserSaisie({ conversationId: fil, voie: 'message', texte: consigne })
    if (options.lie !== false) expect(await rattacherSaisieAuTour(fil, 'tour', consigne)).toBe(true)
    return [user(demande), avant, entree, suite]
  }

  it('retrouve la reprise non marquée, y compris au tour suivant, sans réécrire le journal', async () => {
    const messages = await ancienTour()
    const os = source(messages)
    expect(autorisationDuFil(os, fil, { demande: consigne }).refus).toBeUndefined()
    expect(autorisationDuFil(os, fil).demandesDuFil).toEqual([demande])
    messages.push(user('Continue'))
    expect(autorisationDuFil(os, fil).refus).toBeUndefined()
    expect(lireSaisies(fil)[0].origine).toBeUndefined()
    messages.push(user(consigne))
    expect(autorisationDuFil(os, fil).refus).toBeDefined()
  })

  it.each([
    { cible: 'conv-8' },
    { ok: false },
    { texte: 'Autre consigne' },
    { lie: false },
    { arret: '' },
    { arret: 'conv-8' },
    { age: 3600000 }
  ])('en cas de doute la restriction reste active (%j)', async (options) => {
    expect(autorisationDuFil(source(await ancienTour(options)), fil).refus).toBeDefined()
  })
})
