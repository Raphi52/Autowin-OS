import { describe, expect, it } from 'vitest'
import { creerCoupeBoucle, erreurDeBoucle, sortieComparable } from './coupe-boucle'
import { ProviderCallError } from '../providers/types'

/** Le résultat d'un Read d'image tel que Claude le rend : un bloc image, aucun texte. */
const lectureDImage = (donnees: string): unknown => [
  { type: 'image', source: { type: 'base64', media_type: 'image/png', data: donnees } }
]

/*
 * Lot 2 du plan-9817a640 (13/11/2026) : photo → correction → nouvelle photo, au même chemin. Le
 * résultat d'un Read d'image n'a pas de texte : les 4 lectures d'images DIFFÉRENTES passaient pour
 * « le même résultat », et 73 minutes de travail ont été coupées en « boucle détectée ».
 */
describe('sortieComparable — ce que le coupe-circuit compare', () => {
  it('une photo refaite au même chemin n’est pas le même résultat', () => {
    const c = creerCoupeBoucle()
    const entree = { file_path: 'D:/jeu/qualite/cartes-portable.png' }
    for (let i = 0; i < 6; i++)
      expect(
        c.observer('Read', entree, false, sortieComparable(lectureDImage(`photo-${i}`)))
      ).toBeUndefined()
  })

  it('jumeau : la MÊME image relue 4 fois reste une boucle', () => {
    const c = creerCoupeBoucle()
    const entree = { file_path: 'D:/jeu/qualite/cartes-portable.png' }
    const meme = sortieComparable(lectureDImage('identique'))
    for (let i = 0; i < 3; i++) expect(c.observer('Read', entree, false, meme)).toBeUndefined()
    expect(c.observer('Read', entree, false, meme)).toMatch(/4 fois/)
  })

  it('garde le texte tel quel, et ajoute une empreinte courte par image', () => {
    expect(sortieComparable('sortie')).toBe('sortie')
    expect(
      sortieComparable([
        { type: 'text', text: 'a' },
        { type: 'text', text: 'b' }
      ])
    ).toBe('a\nb')
    const avecImage = sortieComparable([
      { type: 'text', text: 'vu' },
      ...(lectureDImage('x') as [])
    ])
    expect(avecImage).toMatch(/^vu\n\[image [0-9a-f]{16}\]$/)
    expect(sortieComparable(undefined)).toBe('')
  })
})

describe('coupeBoucle', () => {
  it('coupe au 4e appel identique au même résultat', () => {
    const c = creerCoupeBoucle()
    for (let i = 0; i < 3; i++)
      expect(c.observer('Bash', { command: 'ls' }, false, 'a')).toBeUndefined()
    expect(c.observer('Bash', { command: 'ls' }, false, 'a')).toMatch(/4 fois/)
  })

  it('ne coupe pas si le résultat change', () => {
    const c = creerCoupeBoucle()
    for (let i = 0; i < 10; i++)
      expect(c.observer('Bash', { command: 'ls' }, false, `r${i}`)).toBeUndefined()
  })

  it('coupe après 8 échecs d’affilée, un succès remet à zéro', () => {
    const c = creerCoupeBoucle()
    for (let i = 0; i < 7; i++) expect(c.observer('Read', { i }, true, `e${i}`)).toBeUndefined()
    expect(c.observer('Read', { ok: 1 }, false, 'ok')).toBeUndefined()
    for (let i = 0; i < 7; i++) expect(c.observer('Read', { j: i }, true, `x${i}`)).toBeUndefined()
    expect(c.observer('Read', { j: 99 }, true, 'x')).toMatch(/8 essais d'affilée/)
  })

  /*
   * conv-2368 (04/12/2026) : « supprime ce raccourci ». Le modèle envoie 8 Edit d'UN message vers
   * le dossier partagé du dépôt ; le garde de la copie de travail les refuse (« refais cette
   * modification sur …\copies-de-taches\conv-2368\… »). Le tour était coupé au 8e refus, avant que
   * le modèle en ait lu un seul — puis rejoué à l'identique, et recoupé.
   */
  const refusDeLaCopie = (fichier: string): string =>
    `PreToolUse:Edit hook error: 📂 Ce fil travaille dans sa copie D:\\copies-de-taches\\conv-2368, pas dans le dossier partagé D:\\depot. Refais cette modification sur ${fichier}`
  const editsDeConv2368 = [
    'Metier\\Actions.cs',
    'Metier\\Actions.cs',
    'Metier\\Actions.cs',
    'Metier\\Actions.cs',
    'Pont\\Barre.cs',
    'Pont\\Vue.cs',
    'Pont\\Palette.cs',
    'Pont\\Palette.cs'
  ]

  it('conv-2368 : 8 modifications d’UN message, toutes refusées, comptent UN essai — le modèle lit les refus', () => {
    const c = creerCoupeBoucle()
    editsDeConv2368.forEach((f, i) =>
      expect(
        c.observer('Edit', { file_path: `D:\\depot\\${f}`, i }, true, refusDeLaCopie(f), 'msg_lot')
      ).toBeUndefined()
    )
    // Le message suivant : il relit dans la copie et refait les modifications, qui passent.
    expect(c.observer('Read', { file_path: 'copie\\Metier\\Actions.cs' }, false, 'ok', 'msg_2')).toBeUndefined()
    expect(c.observer('Edit', { file_path: 'copie\\Metier\\Actions.cs' }, false, 'ok', 'msg_3')).toBeUndefined()
  })

  it('jumeau : 8 MESSAGES d’affilée dont tous les appels échouent restent une boucle', () => {
    const c = creerCoupeBoucle()
    for (let m = 0; m < 7; m++)
      for (let k = 0; k < 3; k++)
        expect(c.observer('Edit', { m, k }, true, `refus ${m}.${k}`, `msg_${m}`)).toBeUndefined()
    expect(c.observer('Edit', { m: 7 }, true, 'refus 7', 'msg_7')).toMatch(/8 essais d'affilée/)
  })

  it('un succès dans un message remet le compte à zéro, même au milieu de ses échecs', () => {
    const c = creerCoupeBoucle()
    for (let m = 0; m < 7; m++) c.observer('Edit', { m }, true, `refus ${m}`, `msg_${m}`)
    expect(c.observer('Read', { ok: 1 }, false, 'ok', 'msg_7')).toBeUndefined()
    expect(c.observer('Edit', { m: 7 }, true, 'refus 7', 'msg_7')).toBeUndefined()
    for (let m = 8; m < 14; m++) expect(c.observer('Edit', { m }, true, `refus ${m}`, `msg_${m}`)).toBeUndefined()
    expect(c.observer('Edit', { m: 14 }, true, 'refus 14', 'msg_14')).toMatch(/8 essais/)
  })

  /*
   * conv-2474 (11/12/2026) : « implémente 1234 », quatre thèmes à capturer. Pour CHAQUE thème, l'app
   * est refermée puis relancée sur le thème suivant, et le même geste de survol est rejoué
   * (bureau_cache_agir rend toujours « Geste envoyé (sans relecture de la fenêtre) »). Au 4e
   * thème, le tour était coupé en « boucle détectée » alors que le monde avait changé trois fois.
   */
  const AGIR = 'mcp__autowin__bureau_cache_agir'
  const survol = {
    gestes: [
      { x: 1169, y: 414 },
      { x: 1169, y: 414 },
      { touche: 'Tab', sansClic: true },
      { touche: 'Tab', sansClic: true }
    ]
  }
  const gesteEnvoye = '{"ok":true,"joues":4,"detail":"Geste envoyé (sans relecture de la fenêtre)."}'
  const capture = (n: string): string => `{"statut":"ok"}\n[image ${n}]`

  it('conv-2474 : le même geste rejoué après chaque relance de l’app n’est pas une boucle', () => {
    const c = creerCoupeBoucle()
    const themes = ['barbie', 'petale', 'rosenoir', 'framboise', 'cinquieme']
    themes.forEach((theme, i) => {
      expect(c.observer('mcp__autowin__bureau_cache_fermer', {}, false, `{"ferme":true,"pid":${100 + i}}`)).toBeUndefined()
      expect(
        c.observer('Bash', { command: `lancer-theme.ps1 -Theme ${theme}` }, false, `{"pid":${200 + i},"pret":true}`)
      ).toBeUndefined()
      expect(
        c.observer('mcp__autowin__bureau_cache_observer', { attendreTexte: 'A traiter' }, false, capture(`${theme}-repos`))
      ).toBeUndefined()
      expect(c.observer(AGIR, survol, false, gesteEnvoye)).toBeUndefined()
      expect(
        c.observer('mcp__autowin__bureau_cache_observer', { racine: 'Tout' }, false, capture(`${theme}-survol`))
      ).toBeUndefined()
    })
  })

  it('jumeau : le même geste avec seulement des CAPTURES entre deux reste une boucle', () => {
    const c = creerCoupeBoucle()
    for (let i = 0; i < 3; i++) {
      expect(c.observer(AGIR, survol, false, gesteEnvoye)).toBeUndefined()
      // L'écran bouge (horloge, animation) mais rien n'a été fait : une lecture ne remet pas à zéro.
      expect(
        c.observer('mcp__autowin__bureau_cache_observer', { racine: 'Tout' }, false, capture(`anime-${i}`))
      ).toBeUndefined()
    }
    expect(c.observer(AGIR, survol, false, gesteEnvoye)).toMatch(/4 fois/)
  })

  it('jumeau : deux appels d’action qui alternent sans rien produire de neuf restent une boucle', () => {
    const c = creerCoupeBoucle()
    let motif: string | undefined
    for (let i = 0; i < 8 && !motif; i++)
      motif =
        c.observer('Bash', { command: 'npm test' }, false, 'FAIL a.test.ts') ??
        c.observer('Edit', { file_path: 'a.ts', old_string: 'x', new_string: 'y' }, false, 'ok')
    expect(motif).toMatch(/4 fois/)
  })

  it('l’arrêt du coupe-circuit n’est pas rejouable : le rejeu refaisait la même boucle', () => {
    const e = erreurDeBoucle("boucle détectée : 8 essais d'affilée sans un seul outil réussi — tour arrêté")
    expect(e).toBeInstanceOf(ProviderCallError)
    expect(e.retryable).toBe(false)
    expect(e.code).toBe('boucle-detectee')
  })
})
