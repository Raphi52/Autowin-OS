import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Le lecteur du LIEN OU CODE DE CONNEXION reçu par mail (`scripts/outlook-local-lien-connexion.ps1`).
 *
 * Né de conv-2257 (01/12/2026) : claude.ai connecte par un lien envoyé par mail, et l'agent rendait
 * la connexion à l'utilisateur alors que le mail arrive dans l'Outlook de ce poste. Gardes :
 *  - les deux propriétés de FICHIER des scripts Outlook (ASCII + BOM, liage tardif) ;
 *  - le SECRET ne sort jamais sur la sortie standard : seul `[bool]` du lien et du code y figure ;
 *  - l'EXTRACTION, jouée pour de vrai par `-Corps` (sans Outlook) : `&amp;` décodé, un lien coupé au
 *    premier blanc, un nombre loin du mot « code » ignoré.
 */
const chemin = join(__dirname, '..', '..', '..', 'scripts', 'outlook-local-lien-connexion.ps1')

describe('lecteur du lien de connexion recu par mail', () => {
  const octets = readFileSync(chemin)
  const script = octets.toString('utf8')
  const code = script
    .split(/\r?\n/)
    .filter((ligne) => !/^\s*#/.test(ligne))
    .join('\n')

  it('commence par un BOM UTF-8 et ne contient AUCUN caractere non ASCII', () => {
    expect([octets[0], octets[1], octets[2]]).toEqual([0xef, 0xbb, 0xbf])
    expect([...octets.subarray(3)].filter((octet) => octet > 0x7f)).toEqual([])
  })

  it('lie Outlook tardivement, jamais par New-Object -ComObject', () => {
    expect(code).toMatch(/\[Type\]::GetTypeFromProgID\(\s*'Outlook\.Application'\s*\)/)
    expect(code).not.toMatch(/New-Object\s+-ComObject/i)
  })

  it('n ecrit jamais la valeur du lien ou du code sur la sortie', () => {
    const sorties = code.split('\n').filter((ligne) => /Write-(Output|Host)/.test(ligne))
    expect(sorties.length).toBeGreaterThan(0)
    for (const ligne of sorties) {
      expect(ligne.replace(/\[bool\]\$r\.(lien|code)/g, '')).not.toMatch(/\$r\.(lien|code)|\$lien|\$code/)
    }
  })

  const jouer = (corps: string): { lien: string; code: string; sortie: string } => {
    const dossier = mkdtempSync(join(tmpdir(), 'lien-connexion-'))
    try {
      const out = join(dossier, 'r.json')
      const r = spawnSync(
        'powershell',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', chemin, '-Out', out, '-Corps', corps],
        { encoding: 'utf8' },
      )
      expect(r.status).toBe(0)
      return { ...JSON.parse(readFileSync(out, 'utf8')), sortie: r.stdout }
    } finally {
      rmSync(dossier, { recursive: true, force: true })
    }
  }

  it.runIf(process.platform === 'win32')('extrait le lien decode et le code proche du mot code, sans les afficher', () => {
    const r = jouer(
      '<a href="https://claude.ai/magic-link#jetons-secrets&amp;email=x">Se connecter</a> code de verification : 482913.',
    )
    expect(r.lien).toBe('https://claude.ai/magic-link#jetons-secrets&email=x')
    expect(r.code).toBe('482913')
    expect(r.sortie).not.toContain('jetons-secrets')
    expect(r.sortie).not.toContain('482913')
  })

  it.runIf(process.platform === 'win32')('ignore un nombre isole et un lien sans mot de connexion', () => {
    const r = jouer('Facture 2026 n 123456 : voir https://exemple.fr/facture total 99 EUR')
    expect(r.lien).toBe('')
    expect(r.code).toBe('')
  })
})
