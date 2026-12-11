import { describe, expect, it } from 'vitest'
import {
  DELAI_SANS_PRISE_MS,
  attenteRestante,
  catalogueDuCollegue,
  comptesDuCollegue,
  reglageAffiche,
  sansPrise,
  type ChoixEnAttente
} from './reglage-du-fil-collegue'

const OPUS = { provider: 'claude', model: 'claude-opus-5-5', reasoningEffort: 'xhigh' }
const SONNET = { provider: 'claude', model: 'claude-sonnet-5' }

describe('reglageAffiche — ce que l’en-tête de son fil montre', () => {
  it('ce que son index dit, sinon le défaut ; mon choix en attente passe devant', () => {
    expect(reglageAffiche({ modele: OPUS, compte: 'compte-2' }, {})).toEqual({
      modele: OPUS,
      compte: 'compte-2'
    })
    expect(reglageAffiche(undefined, {})).toEqual({ modele: null, compte: null })
    const attente: ChoixEnAttente = {
      modele: { valeur: null, a: 1 },
      compte: { valeur: 'default', a: 1 }
    }
    expect(reglageAffiche({ modele: OPUS, compte: 'compte-2' }, attente)).toEqual({
      modele: null,
      compte: 'default'
    })
  })
})

describe('attenteRestante — un choix sort de l’attente quand son index le montre', () => {
  it('le modèle et le compte, chacun pour soi ; un retour au défaut se voit à l’absence', () => {
    const attente: ChoixEnAttente = {
      modele: { valeur: SONNET, a: 1 },
      compte: { valeur: null, a: 1 }
    }
    expect(attenteRestante({ modele: OPUS, compte: 'compte-2' }, attente)).toBe(attente)
    expect(attenteRestante({ modele: SONNET, compte: 'compte-2' }, attente)).toEqual({
      compte: { valeur: null, a: 1 }
    })
    expect(attenteRestante({ modele: { ...SONNET } }, attente)).toEqual({})
  })

  it('un effort différent n’est pas le même modèle', () => {
    const attente: ChoixEnAttente = { modele: { valeur: OPUS, a: 1 } }
    expect(attenteRestante({ modele: { ...OPUS, reasoningEffort: 'high' } }, attente)).toBe(attente)
  })
})

describe('sansPrise — un choix que son Autowin ne prend pas se dit', () => {
  it('au-delà du délai, le plus ancien choix en attente le dit', () => {
    const attente: ChoixEnAttente = { compte: { valeur: 'default', a: 1_000 } }
    expect(sansPrise(attente, 1_000 + DELAI_SANS_PRISE_MS - 1)).toBe(false)
    expect(sansPrise(attente, 1_000 + DELAI_SANS_PRISE_MS)).toBe(true)
    expect(sansPrise({}, Number.MAX_SAFE_INTEGER)).toBe(false)
  })
})

describe('catalogueDuCollegue — les modèles que son poste accepte', () => {
  const catalogue = [
    { id: 'claude/opus', provider: 'claude', model: 'claude-opus-5-5' },
    { id: 'codex/gpt', provider: 'codex', model: 'gpt-5.6' }
  ]
  it('mes modèles de ses fournisseurs ; sans liste partagée, tout mon catalogue', () => {
    expect(catalogueDuCollegue(catalogue, ['claude']).map((m) => m.id)).toEqual(['claude/opus'])
    expect(catalogueDuCollegue(catalogue, undefined)).toBe(catalogue)
  })
})

describe('comptesDuCollegue — ses comptes, au format de mes puces', () => {
  it('son nom et son offre ; la puce choisie est celle du fil, sinon celle de son application', () => {
    const choix: string[] = []
    const comptes = comptesDuCollegue(
      {
        comptes: [
          { id: 'default', nom: 'Compte 1', offre: 'max' },
          { id: 'compte-2', nom: 'Compte 2' }
        ],
        actif: 'default'
      },
      null,
      { occupe: false, erreur: null, choisir: (id) => choix.push(id) }
    )
    expect(comptes).toMatchObject({
      accounts: [
        { id: 'default', displayName: 'Compte 1', tier: 'max' },
        { id: 'compte-2', displayName: 'Compte 2' }
      ],
      selectedId: undefined,
      activeId: 'default',
      busy: false,
      error: null
    })
    comptes?.onSelect('compte-2')
    expect(choix).toEqual(['compte-2'])
    expect(
      comptesDuCollegue({ comptes: [{ id: 'default', nom: 'Compte 1' }] }, 'default', {
        occupe: true,
        erreur: 'non envoyé',
        choisir: () => undefined
      })
    ).toMatchObject({ selectedId: 'default', busy: true, error: 'non envoyé' })
  })

  it('aucun compte partagé : pas de bloc', () => {
    expect(
      comptesDuCollegue(undefined, null, { occupe: false, erreur: null, choisir: () => undefined })
    ).toBeUndefined()
  })
})
