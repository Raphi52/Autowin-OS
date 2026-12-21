import { describe, expect, it } from 'vitest'
import { buildBrainOutcome } from './brain-query-command'

/**
 * Kaizen, saisie ts=1788375174361 (« kaizen t'aurais du reparer le brain »).
 * Le Brain a rendu status=unavailable SIX fois (18:57:46 -> 19:04:52) sur la meme question :
 * la note ne disait que « ne conclus pas au negatif », donc rien n'appelait la reparation.
 */
describe('brain_query — panne = tache, pas fin de route', () => {
  const note = buildBrainOutcome('q', '', 'unavailable').note ?? ''

  it('nomme la panne comme reparable', () => {
    expect(note).toMatch(/PANNE a reparer/)
    expect(note).toMatch(/Diagnostique le serveur Brain/)
  })

  it('interdit la relance a l’identique', () => {
    expect(note).toMatch(/MEME question a l'identique/)
  })

  it('ne touche pas les autres statuts', () => {
    expect(buildBrainOutcome('q', '', 'empty').note).not.toMatch(/PANNE/)
    expect(buildBrainOutcome('q', 'savoir').note).toBeUndefined()
  })
})

/**
 * Maintenance 2026-09-23. `retrieveBrain` calcule DEJA laquelle des six causes s'est produite
 * (`unavailableReason`, src/main/brain/brain-retrieval.ts:227-327) et son en-tete dit que le but etait
 * d'eviter « quatre sondes manuelles ». Mais la raison s'arretait a la frontiere : la note rendue
 * a l'agent ne la portait pas. Mesure du jour : `brain_query` a rendu `unavailable` sur un serveur
 * SAIN (`npm run brain:doctor` -> « CANAL UTILISABLE »), et il a fallu six lectures de code pour
 * retrouver une information que l'appel detenait deja.
 */
describe('brain_query — la note nomme LAQUELLE des causes', () => {
  it('rend la cause exacte au lieu de six hypotheses', () => {
    const sansJeton = buildBrainOutcome('q', '', 'unavailable', 'no-token')
    expect(sansJeton.unavailableReason).toBe('no-token')
    expect(sansJeton.note).toMatch(/aucun jeton/)
    expect(sansJeton.note).toMatch(/PANNE a reparer/)

    expect(buildBrainOutcome('q', '', 'unavailable', 'network').note).toMatch(/rien n’a repondu/)
    expect(buildBrainOutcome('q', '', 'unavailable', 'query-refused').note).toMatch(/refuse la requete/)
  })

  /*
   * conv-206 (2026-10-29), et deja deux fois avant (maintenance conv-159 : « 2 tentatives ratees de
   * recharger le jeton ») : la note disait « le reglage BRAIN_TOKEN manque (le recharger a chaud) ».
   * Ce nom n'existe pas (le jeton se lit dans AUTOWIN_BRAIN_TOKEN ou le fichier service-token,
   * brain-retrieval.ts `brainServiceToken`), et `reload_env` refuse le jeton : il rend `avant` et
   * `apres`, donc recharger un secret le ferait lire au modele. L'agent suivait la note, echouait,
   * et le tour etait relance sur cet echec.
   */
  it('sans jeton : nomme le vrai reglage et le vrai geste, jamais un rechargement a chaud', () => {
    const note = buildBrainOutcome('q', '', 'unavailable', 'no-token').note ?? ''
    expect(note).toMatch(/AUTOWIN_BRAIN_TOKEN/)
    expect(note).toMatch(/service-token/)
    expect(note).toMatch(/restart_app/)
    expect(note).not.toMatch(/recharger a chaud/)
    expect(note).not.toMatch(/(?<!AUTOWIN_)BRAIN_TOKEN/)
  })

  it('ne crie pas a la panne quand c’est la neutralisation de test', () => {
    const note = buildBrainOutcome('q', '', 'unavailable', 'test-mode').note ?? ''
    expect(note).toMatch(/pas une panne/i)
    expect(note).not.toMatch(/PANNE a reparer/)
  })

  it('reste inchangee quand aucune cause n’est transmise', () => {
    expect(buildBrainOutcome('q', '', 'unavailable').note).toMatch(/PANNE a reparer/)
  })
})
