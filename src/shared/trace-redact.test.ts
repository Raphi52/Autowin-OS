import { describe, expect, it } from 'vitest'
import { redactTrace, redigerTexte } from './trace-redact'

const red = (v: unknown): string => JSON.stringify(redactTrace(v))

describe('redactTrace — familles de secrets couvertes', () => {
  it('masque un Bearer en texte libre (préfixe conservé)', () => {
    expect(red('Authorization: Bearer sk-abc123DEF456ghi')).toContain('Bearer [REDACTED]')
  })
  it('masque key=value / token: value', () => {
    expect(red('api_key=SECRETVALUE123')).toContain('[REDACTED]')
    expect(red('token: abcDEF123456')).toContain('[REDACTED]')
  })
  it('masque les préfixes connus (sk-, ghp_, xox, AKIA, AIza, JWT, PEM)', () => {
    for (const input of [
      'const token = "old-secret-123"',
      '{"apiKey":"new-secret-456"}',
      'password: "space secret"',
      'const token: string = "ACTUAL-SECRET-123"',
      '{"token":"prefix\\"ACTUAL-SECRET-456"}',
      'const password /* comment */ = "ACTUAL-SECRET-789"'
    ]) {
      expect(red(input)).toContain('[REDACTED]')
      expect(red(input)).not.toMatch(
        /old-secret-123|new-secret-456|space secret|ACTUAL-SECRET-[123456789]+/
      )
    }

    expect(red('sk-proj-ABCDEFGH12345678')).toContain('[REDACTED]')
    expect(red('ghp_ABCDEFGH12345678')).toContain('[REDACTED]')
    expect(red('AKIAIOSFODNN7EXAMPLE')).toContain('[REDACTED]')
    expect(red('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3.SflKxwRJSMeKKF2QT4')).toContain(
      '[REDACTED]'
    )
  })
  it('masque par CLÉ sensible (authorization, refreshToken, password, cookie…)', () => {
    const out = redactTrace({
      authorization: 'Bearer x',
      refreshToken: 'opaque-value',
      password: 'hunter2',
      nested: { apiKey: 'k' },
      list: [{ secret: 's' }]
    }) as Record<string, unknown>
    expect(out.authorization).toBe('[REDACTED]')
    expect(out.refreshToken).toBe('[REDACTED]')
    expect(out.password).toBe('[REDACTED]')
    expect((out.nested as Record<string, unknown>).apiKey).toBe('[REDACTED]')
    expect(red(out.list)).toContain('[REDACTED]')
  })
  it('ne touche pas au contenu non sensible', () => {
    expect(redactTrace({ title: 'ticket #1', count: 3 })).toEqual({ title: 'ticket #1', count: 3 })
  })
})

describe('redactTrace — LIMITE connue (résidu de defense-in-depth, PAS une garantie)', () => {
  it('un token OPAQUE (sans préfixe connu ni clé/format key=value) en TEXTE LIBRE N’EST PAS masqué', () => {
    // Documenté : la rédaction couvre les clés sensibles + motifs connus, pas un jeton arbitraire
    // interpolé dans une phrase. Règle d'accompagnement : ne JAMAIS interpoler un secret dans un
    // message d'erreur/log (le vrai garde-fou est en amont, pas ce filtre best-effort).
    const opaque = 'z9Q2mVt7Lp0Rx4Nk'
    expect(red(`échec auth, jeton brut ${opaque} rejeté`)).toContain(opaque)
  })
})

describe('identifiant collé en clair (conv-854, saisie ts 1790334398650)', () => {
  it('masque le mot de passe qui suit une adresse mail, garde le mail', () => {
    const out = redactTrace(
      'user@corp365.onmicrosoft.com Secr3t2026! je suis a l hopital'
    ) as string
    expect(out).toBe('user@corp365.onmicrosoft.com [REDACTED] je suis a l hopital')
  })
  it('ne touche pas un mot ordinaire après un mail', () => {
    expect(redactTrace('écris à user@corp.com merci')).toBe('écris à user@corp.com merci')
  })
  it('masque encore un mail collé derrière un séparateur (début de suite, pas milieu)', () => {
    expect(redactTrace('id=user@corp.fr Secr3t2026!')).toBe('id=user@corp.fr [REDACTED]')
  })
  /*
   * COÛT LINÉAIRE (2026-10-15) — le détail des gestes de l'agent passe ici avec des sorties d'outil
   * entières. Sans la garde de début de suite, 30 000 caractères sans « @ » coûtaient 568 ms au
   * processus principal (coût quadratique) ; avec elle, 0,1 ms. La borne laisse 100× de marge.
   */
  it('reste linéaire sur une longue suite sans espace ni « @ »', () => {
    const blob = 'x'.repeat(30_000)
    // Le coût est celui de la mesure la MOINS dérangée : un poste chargé peut suspendre l'une d'elles,
    // alors qu'un coût quadratique les alourdit toutes.
    const mesures = Array.from({ length: 5 }, () => {
      const debut = performance.now()
      expect(redactTrace(blob)).toBe(blob)
      return performance.now() - debut
    })
    expect(Math.min(...mesures)).toBeLessThan(50)
  })
})

/*
 * Un titre ou la première ligne d'une demande passe par `redigerTexte` : une clé collée dans le chat ne
 * doit pas remonter dans `ecarts.json` (mesuré : une clé OpenRouter complète y figurait). `gsk_` est le
 * préfixe des clés Groq, que le coffre ne couvre pas forcément.
 */
describe('redigerTexte — un texte libre sans clé', () => {
  it('masque une clé OpenRouter et une clé Groq, le reste ne bouge pas', () => {
    expect(
      redigerTexte(
        'clé sk-or-v1-FAUXFAUXFAUXFAUXFAUXFAUXFAUXFAUX puis gsk_FAUXFAUXFAUXFAUXFAUXFAUX'
      )
    ).toBe('clé [REDACTED] puis [REDACTED]')
  })

  it('ne touche pas un texte ordinaire', () => {
    expect(redigerTexte('écris à user@corp.com merci')).toBe('écris à user@corp.com merci')
  })
})

/*
 * MOT DE PASSE EN FRANÇAIS. Mesure du 2026-12-25 dans le journal des saisies : « mdp: » suivi d'une
 * valeur de 8 caractères n'était pas masqué, le motif ne connaissant que « password ». Sans
 * séparateur, seule une valeur qui MÊLE lettre et chiffre/symbole est masquée, comme pour le mail.
 */
describe('redigerTexte — mot de passe nommé en français', () => {
  it.each([
    ['mdp: Tr0ub4dor&3 merci', 'mdp: [REDACTED] merci'],
    ['le mot de passe = hunter2', 'le mot de passe = [REDACTED]'],
    ['Mot de passe : Azerty!2026', 'Mot de passe : [REDACTED]'],
    ['mon mdp Tr0ub4dor&3 pour le VPN', 'mon mdp [REDACTED] pour le VPN'],
    ['le mot de passe est Secr3t2026! voilà', 'le mot de passe est [REDACTED] voilà']
  ])('masque « %s »', (texte, attendu) => {
    expect(redigerTexte(texte)).toBe(attendu)
  })

  it.each([
    'mot de passe oublié, aide-moi',
    'le mdp du compte de test',
    'ajoute un champ mot de passe au formulaire',
    'password reset demandé'
  ])('TÉMOIN : ne touche pas « %s »', (texte) => {
    expect(redigerTexte(texte)).toBe(texte)
  })
})
