import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Msg } from './chat-view-types'
import { deciderRelanceAuto } from './chat-auto-mode'

/*
 * BANC PERMANENT DES REGLES D'ARRET (2026-09-22).
 *
 * POURQUOI. Les portes du mode auto sont des expressions de recherche sur du texte ECRIT PAR UN
 * MODELE. Un test ecrit a la main ne sonde que les phrases qu'on a imaginees : c'est ainsi que
 * « Voici le message du bandeau… » et « Rien de plus sur ce sujet… » sont passees en production et
 * ont coute des tours reels. Ce banc rejoue au contraire des CLOTURES REELLEMENT PRODUITES.
 *
 * CE QUE C'EST. `__corpus__/clotures-reelles.json` : 2685 clotures distinctes extraites des
 * conversations de ce poste, reduites a ce que les portes LISENT VRAIMENT — les rubriques « Fait »,
 * « Reste a faire », « Recommande » et la ligne de prompt suivant, coupees a 100 caracteres. La
 * rubrique « Maintenant » n'est jamais lue : elle n'y est pas.
 *
 * COMMENT IL PROTEGE. Il fige la REPARTITION des decisions. Une regle elargie fait monter les
 * arrets, une regle cassee les fait tomber : dans les deux cas ce test rougit et exige une
 * re-mesure CONSCIENTE plutot qu'une decouverte a l'usage. Les bornes sont volontairement etroites.
 *
 * SI TU LE FAIS ROUGIR : ne rattrape pas le chiffre, VERIFIE d'abord un echantillon des clotures
 * dont la decision a change, puis ajuste la borne en expliquant pourquoi dans le meme commit.
 */
const CORPUS: string[] = JSON.parse(
  fs.readFileSync(path.join(__dirname, '__corpus__', 'clotures-reelles.json'), 'utf8')
)

const humain = { role: 'user', content: 'go' } as Msg
function deciderSur(bloc: string): ReturnType<typeof deciderRelanceAuto> {
  return deciderRelanceAuto({
    actif: true,
    occupe: false,
    dernierTourTraite: null,
    dernierPromptEnvoye: null,
    brouillonPresent: false,
    fil: [
      humain,
      { role: 'assistant', content: bloc, parts: [{ kind: 'text', text: bloc }] } as unknown as Msg
    ]
  })
}
function decisionsDuCorpus(): {
  envoi: number
  raisons: Record<string, number>
  pauses: number[]
  attentes: number[]
} {
  const pauses: number[] = []
  const attentes: number[] = []
  const raisons: Record<string, number> = {}
  let envoi = 0
  for (const [indice, bloc] of CORPUS.entries()) {
    const d = deciderSur(bloc)
    if (d.action === 'arreter') raisons[d.raison] = (raisons[d.raison] ?? 0) + 1
    if (d.action === 'arreter' && d.raison === 'suite-attend-utilisateur') pauses.push(indice)
    if (d.action === 'programmer') attentes.push(indice)
    if (d.action === 'envoyer') envoi++
  }
  return { envoi, raisons, pauses, attentes }
}

describe('banc — les règles d’arrêt rejouées sur des clôtures réelles', () => {
  it('le corpus est bien là et n’a pas fondu', () => {
    expect(CORPUS.length).toBeGreaterThan(2500)
  })

  it('garde la répartition mesurée des décisions', () => {
    const { envoi, raisons, pauses, attentes } = decisionsDuCorpus()
    /*
     * BORNES ETROITES, ET C'EST LE BUT. Mesure du 2026-09-22 apres correction des 5 regles trop
     * larges : recommandation-rien 81, reste-rien 37, suite-differee 14, fait-rien 1.
     * Verification du garde-fou lui-meme : en elargissant l'ouverture de fin a « tout ce qui commence
     * par rien/aucun », le compte passe a 91 — avec des bornes a ±5 ce test ROUGIT, avec ±30 il ne
     * voyait rien. Une borne large est un banc qui dort.
     */
    expect(raisons['recommandation-rien']).toBeGreaterThanOrEqual(76)
    expect(raisons['recommandation-rien']).toBeLessThanOrEqual(86)
    expect(raisons['reste-rien']).toBeGreaterThanOrEqual(32)
    expect(raisons['reste-rien']).toBeLessThanOrEqual(42)
    // Un total identique pourrait masquer une attente perdue et un réveil indu.
    expect(attentes).toEqual([
      4, 134, 135, 143, 518, 868, 1187, 1188, 1189, 1524, 2023, 2090, 2163, 2397, 2463
    ])
    // La porte « Fait » est volontairement muette : ses lignes sont des constats, pas des fins.
    expect(raisons['fait-rien'] ?? 0).toBeLessThanOrEqual(5)
    // Chaque geste, son objet et les effets annoncés d'une exécution doivent être locaux.
    // Sur les 705 suites qui passaient encore après découpage, 53 attendent maintenant
    // (clics, exécutables, noms ou destinations non vérifiés). Deux descriptions de clic
    // dans des tests locaux repartent : elles ne commandent pas de cliquer.
    expect(envoi).toBe(654)
    expect(pauses).toHaveLength(1734)
    expect(pauses).toEqual(expect.arrayContaining([37, 109, 551, 851, 1068, 1703, 2509]))
    for (const indice of [545, 1866]) {
      expect(deciderSur(CORPUS[indice])).toMatchObject({ action: 'envoyer' })
    }
    // Chacune des 16 anciennes pauses reste obligatoire, indépendamment du nouveau total.
    expect(pauses).toEqual(
      expect.arrayContaining([
        24, 27, 479, 939, 1192, 1194, 1196, 1304, 1343, 1344, 1345, 1500, 1591, 1863, 2013, 2154
      ])
    )
  })

  it('la seizième attente ne tient qu’à un mot coupé par le corpus', () => {
    // Coupée à 150 caractères, elle finit sur « en fixant l'horloge au li ». « au li » peut être
    // quelqu'un : elle attend. Sa phrase entière se programme comme avant.
    const coupee = CORPUS[899]
    const fin = /au li(?=\n|$)/gu
    expect(coupee).toMatch(fin)
    expect(deciderSur(coupee)).toMatchObject({ action: 'arreter' })
    expect(deciderSur(coupee.replace(fin, 'au lieu de lire celle du poste'))).toMatchObject({
      action: 'programmer'
    })
  })
})
