import { describe, expect, it, vi } from 'vitest'
import { creerSuiviDesPublications, PLAFOND_PUBLICATION_MS } from './publications-en-vol'
import { sourceProcessPrincipal } from '../app/source-process-principal.test-helpers'

/**
 * LE REDÉMARRAGE ATTEND LA PUBLICATION D'UN TOUR FINI (maintenance du 2026-11-01).
 *
 * Vécu : le 31/10 à 23:33, puis le 01/11 à 07:25, la publication d'un tour fini a été coupée par un
 * redémarrage une minute plus tard. Ses fichiers sont restés non commités. Les deux chemins de
 * redémarrage doivent la voir : la relance au repos (`auRepos`) ET l'appel direct de `restart_app`
 * (`bus.conversationsEnVol`). Un correctif qui n'en couvrirait qu'un laisserait l'autre couper.
 */
describe('publications en vol', () => {
  it('une publication compte de son début à sa fin', () => {
    const suivi = creerSuiviDesPublications()
    const fin = suivi.debut('conv-1')
    expect(suivi.conversations()).toEqual(['conv-1'])
    fin()
    expect(suivi.conversations()).toEqual([])
  })

  it('deux publications du même fil : il reste occupé jusqu’à la seconde', () => {
    const suivi = creerSuiviDesPublications()
    const premiere = suivi.debut('conv-1')
    const seconde = suivi.debut('conv-1')
    expect(suivi.conversations()).toEqual(['conv-1'])
    premiere()
    expect(suivi.conversations()).toEqual(['conv-1'])
    seconde()
    expect(suivi.conversations()).toEqual([])
  })

  it('une publication bloquée n’interdit pas le redémarrage pour toujours', () => {
    let horloge = 1_000
    const suivi = creerSuiviDesPublications(() => horloge)
    suivi.debut('conv-1')
    horloge += PLAFOND_PUBLICATION_MS - 1
    expect(suivi.conversations()).toEqual(['conv-1'])
    horloge += 1
    expect(suivi.conversations()).toEqual([])
    // Elle n'a pourtant pas rendu son issue : la reprise au ménage la doublerait.
    expect(suivi.enCours('conv-1')).toBe(true)
  })

  it('« Laisser finir » : un envoi annoncé retient le redémarrage au-delà du plafond, pas les autres', async () => {
    let horloge = 1_000
    const suivi = creerSuiviDesPublications(() => horloge)
    const fin = suivi.debut('conv-1', Promise.resolve(true))
    suivi.debut('une-question', Promise.resolve(false))
    await Promise.resolve()
    suivi.laisserFinir()
    horloge += PLAFOND_PUBLICATION_MS + 1
    expect(suivi.conversations()).toEqual(['conv-1'])
    fin()
    expect(suivi.conversations()).toEqual([])
  })

  it('seule une publication qui porte un travail est annoncée, avec son rang', async () => {
    const prevenir = vi.fn()
    const suivi = creerSuiviDesPublications(() => 7, undefined, prevenir)
    suivi.debut('une-question', Promise.resolve(false))
    const finPremiere = suivi.debut('conv-1', Promise.resolve(true))
    suivi.debut('conv-2', Promise.resolve(true))
    expect(suivi.integrations()).toEqual([])
    await Promise.resolve()
    expect(suivi.integrations()).toEqual([
      { conversationId: 'conv-1', depuis: 7, avant: 0 },
      { conversationId: 'conv-2', depuis: 7, avant: 1 }
    ])
    expect(prevenir).toHaveBeenCalledTimes(2)
    finPremiere()
    expect(suivi.integrations()).toEqual([{ conversationId: 'conv-2', depuis: 7, avant: 0 }])
    expect(prevenir).toHaveBeenCalledTimes(3)
  })

  it('le rang ne compte que le même projet : deux projets ne s’attendent pas', async () => {
    const suivi = creerSuiviDesPublications(() => 7)
    suivi.debut('conv-1', Promise.resolve(true), 'autowin')
    suivi.debut('conv-2', Promise.resolve(true), 'jeu')
    suivi.debut('conv-3', Promise.resolve(true), 'autowin')
    await Promise.resolve()
    expect(suivi.integrations().map((i) => [i.conversationId, i.avant])).toEqual([
      ['conv-1', 0],
      ['conv-2', 0],
      ['conv-3', 1]
    ])
  })

  it('une publication close avant que son travail soit connu ne s’annonce pas après coup', async () => {
    const prevenir = vi.fn()
    const suivi = creerSuiviDesPublications(undefined, undefined, prevenir)
    suivi.debut('conv-1', Promise.resolve(true))()
    await Promise.resolve()
    expect(suivi.integrations()).toEqual([])
    expect(prevenir).not.toHaveBeenCalled()
  })
})

describe('câblage dans le processus principal', () => {
  const source = sourceProcessPrincipal().replace(/\r\n/g, '\n')

  it('la relance au repos attend les publications', () => {
    const auRepos = source.slice(
      source.indexOf('auRepos: () =>'),
      source.indexOf('annoncer: (text)')
    )
    expect(auRepos).toContain('conversationsOccupees()')
    expect(source).toMatch(
      /const conversationsOccupees = [\s\S]{0,160}publicationsEnVol\.conversations\(\)/
    )
  })

  it('« Quitter » et la mise à jour posent la même question, et « Laisser finir » est tenu', () => {
    const debut = source.indexOf('const demanderLaSortie = async')
    expect(debut).toBeGreaterThan(-1)
    expect(source.slice(debut, debut + 1_000)).toContain('publicationsEnVol.laisserFinir()')
    expect(source).toContain('sortieConfirmee: demanderLaSortie')
    expect(source).toContain('ctx.demanderLaSortie()')
  })

  it('restart_app voit les mêmes publications', () => {
    expect(source).toContain('bus.conversationsEnVol = conversationsOccupees')
  })

  /*
   * Vécu le 06/11/2026 : tour fini à 19:39:47, passe « publier les fils finis » à 19:41:55 qui
   * conclut « rien publié », puis la publication du même tour pousse son commit à 19:44:33. Deux
   * blocs git qui se contredisent dans le fil : la passe n'attendait que le TOUR, pas sa publication.
   */
  it('la passe git après un fil attend aussi la publication de ce fil', () => {
    const file = source.slice(source.indexOf('suiviGitApresFil.file = new FileGitApresFil({'))
    const occupe = file.slice(file.indexOf('filOccupe: (fil) =>'), file.indexOf('lireAmont:'))
    expect(occupe).toContain('publicationsEnVol.conversations().includes(fil)')
  })

  it('la publication du tour est comptée, et sa fin l’est quoi qu’il arrive', () => {
    const debut = source.indexOf('const finPublication = publicationsEnVol.debut(')
    // Sans ce constat, l'écran et « Quitter » ne sauraient pas qu'un travail entre dans son projet.
    expect(source.slice(debut, debut + 160)).toContain('os.tourLaisseDuTravail(')
    const lancement = source.indexOf('.publishChatTurn({')
    const fin = source.indexOf('.finally(finPublication)')
    expect(debut).toBeGreaterThan(-1)
    expect(debut).toBeLessThan(lancement)
    expect(fin).toBeGreaterThan(lancement)
  })
})
