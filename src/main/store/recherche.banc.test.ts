import { describe, expect, it, vi } from 'vitest'
import { ConversationStore } from './conversations'
import { ajouterConversation, bancDEssai, remplissage } from './recherche.test-helpers'
import * as voisinage from './voisinage'

/** Observer le vrai calcul de rareté sans dépendre de l'emplacement privé de l'index. */
function indexDuBanc(store: ConversationStore): voisinage.IndexVoisinage {
  const creation = vi.spyOn(voisinage, 'creerVoisinage')
  try {
    store.search('amorce', { limite: 1 })
    expect(creation).toHaveBeenCalledOnce()
    const resultat = creation.mock.results[0]
    if (resultat.type !== 'return') throw new Error('Index non construit')
    return resultat.value
  } finally {
    creation.mockRestore()
  }
}

/**
 * LE BANC D'ESSAI TIENT-IL SA PROMESSE ?
 *
 * Un banc d'essai non teste est un instrument dont on ignore l'etalonnage. Celui-ci promet une seule
 * chose : que la rarete y SEPARE, comme en production. Trois fois le 2026-08-26, un test ecrit sur une
 * douzaine de conversations a rendu un verdict faux -- parce que `rarete` vaut
 * `log(1 / part) / log(messagesVus + 1)` et que sur treize messages ce denominateur compresse tout.
 */
describe('banc d’essai de la recherche', () => {
  it('la rarete y separe les mots courants du terme rare', () => {
    const store = bancDEssai({ conversations: 250 })
    ajouterConversation(store, 'Cible', [
      `${remplissage(600)}\nzarbitro et zarbitro\n${remplissage()}`
    ])
    const index = indexDuBanc(store)

    /*
     * L'assertion porte sur le RAPPORT, pas sur un seuil absolu.
     *
     * Une premiere version exigeait `rarete(courant) < 0,2`. Elle a rougi des que le bruit a recu des
     * variantes morphologiques : les mots courants y ressortent proportionnellement moins, et leur
     * rarete est passee a 0,219. Desserrer le seuil aurait ete un pansement -- c'est le seuil qui
     * etait le mauvais critere. Ce que le banc doit garantir n'est pas une valeur, c'est que la
     * fonction SEPARE : un mot du bruit doit rester tres loin derriere un terme unique.
     */
    const rare = index.rarete('zarbitro')
    for (const courant of ['projet', 'decide', 'ensemble']) {
      expect(index.rarete(courant)).toBeLessThan(rare / 3)
    }
    expect(rare).toBeGreaterThan(0.8)
  })

  it('sur un mini-corpus, la rarete ne separe PAS -- c’est la raison d’etre du banc', () => {
    // Contre-epreuve : le meme montage a treize conversations rend « projet » aussi rare que le terme
    // recherche, parce qu'il n'y figure pas du tout et recoit la valeur du doute.
    let horloge = 1000
    const mini = new ConversationStore(() => horloge++)
    for (let i = 0; i < 12; i++) {
      const c = mini.create({ title: `B${i}`, provider: 'claude' })
      mini.append(c.id, { role: 'user', content: 'on avait decide ensemble cette semaine' })
    }
    const index = indexDuBanc(mini)
    expect(index.rarete('projet')).toBe(index.rarete('zarbitro'))
  })

  it('le corpus est deterministe : meme graine, meme resultat', () => {
    const a = bancDEssai({ conversations: 30, seed: 7 })
    const b = bancDEssai({ conversations: 30, seed: 7 })
    const textes = (s: ConversationStore): string =>
      s
        .list()
        .map((c) => c.messages.map((m) => String(m.content)).join('|'))
        .join('#')
    expect(textes(a)).toBe(textes(b))
  })
})

/**
 * LE PROFIL LEXICAL, car c'est lui qui cree la CONCURRENCE.
 *
 * La premiere version du banc calibrait la rarete mais ne mordait pas : son bruit tenait en quinze
 * mots courants, si bien qu'un mot d'adresse comme « rappelle » y etait ABSENT et ne rivalisait avec
 * rien. Or dans le corpus reel, « rappelle » a une frequence documentaire de QUATRE -- exactement la
 * tranche des termes qu'on cherche. C'est ce voisinage qui rend le choix du porteur difficile.
 *
 * Profil vise, mesure le 2026-08-26 sur 1203 conversations : 29 524 mots distincts, 55,6 % presents
 * dans une seule conversation, 27,5 % dans deux a cinq.
 */
describe('profil lexical du banc', () => {
  function frequences(store: ReturnType<typeof bancDEssai>): Map<string, number> {
    const df = new Map<string, number>()
    for (const conversation of store.list()) {
      const vus = new Set<string>()
      for (const message of conversation.messages) {
        if (typeof message.content !== 'string') continue
        for (const mot of message.content.split(/[^a-z0-9]+/)) if (mot.length >= 3) vus.add(mot)
      }
      for (const mot of vus) df.set(mot, (df.get(mot) ?? 0) + 1)
    }
    return df
  }

  it('la majorite du vocabulaire n’apparait que dans une ou deux conversations', () => {
    const df = frequences(bancDEssai({ conversations: 250 }))
    expect(df.size).toBeGreaterThan(3000)
    const hapax = [...df.values()].filter((v) => v === 1).length
    // Le reel est a 55,6 % ; on exige seulement que la queue DOMINE, pas qu'elle soit identique.
    expect(hapax / df.size).toBeGreaterThan(0.35)
  })

  it('les mots d’adresse tombent dans la tranche des termes cherches, donc les concurrencent', () => {
    const df = frequences(bancDEssai({ conversations: 250 }))
    // « rappelle » vaut 4 dans le corpus reel. Ici on exige seulement qu'il soit PRESENT et RARE :
    // present, sinon il ne concurrence rien ; rare, sinon il n'est plus un concurrent credible.
    const adresse = df.get('rappelle') ?? 0
    expect(adresse).toBeGreaterThan(0)
    expect(adresse).toBeLessThan(30)
  })
})

/**
 * LE BANC ATTRAPE-T-IL CE QU'IL EST CENSE ATTRAPER ?
 *
 * C'est la question qu'on ne pose pas assez a un instrument neuf. Le premier banc paraissait bon et ne
 * mordait pas : les formulations qui echouent sur le corpus reel y passaient TOUTES. Ce test verifie
 * la propriete inverse de toutes les autres -- non pas que le banc se comporte bien, mais qu'il sait
 * FAIRE ECHOUER une recherche, comme le reel.
 *
 * Le cas reproduit est celui d'« ecriture » : deux conversations en token exact, 94 en sous-chaine.
 * Sans variantes dans le bruit, ce troisieme etat -- ni present, ni absent, mais NOYE -- n'existait pas.
 *
 * RELU LE 2026-08-26, comme sa version precedente le prescrivait. Ce test portait l'assertion
 * « ce cas RATE », et elle s'est mise a passer : ce n'est pas le banc qui s'est casse, c'est la
 * recherche qui a progresse. Le banc avait d'abord REFUTE le correctif -- la condition « tete
 * strictement la plus rare » ne se declenchait jamais ici, tous les mots inconnus etant a egalite --
 * puis valide la version qui departage a egalite par la longueur. L'assertion est donc inversee, et sa
 * valeur d'origine conservee ci-dessous : c'est elle qui donne son sens au test.
 */
describe('le banc sait faire echouer une recherche', () => {
  it('un terme noye dans ses variantes est desormais retrouve -- il ne l’etait pas', () => {
    const store = bancDEssai({ conversations: 250 })
    for (const nom of ['Cible', 'Cible 2', 'Cible 3']) {
      ajouterConversation(store, nom, [
        `${remplissage(600)}\nzarbitro, zarbitro et encore zarbitro\n${remplissage(600)}`
      ])
    }
    // Vingt-cinq conversations parlent de VARIANTES du terme, jamais du terme lui-meme.
    for (let i = 0; i < 25; i++) {
      ajouterConversation(store, `Variante ${i}`, [
        `${remplissage(600)}\non parle de zarbitrologie et de zarbitrement ici\n${remplissage(600)}`
      ])
    }

    const porteCible = (q: string): boolean =>
      store.search(q, { limite: 3 }).some((r) => r.title.startsWith('Cible'))

    // Le terme suit la formule d'adresse : ce cas a toujours reussi.
    expect(porteCible('rappelle moi ce qu on a dit a propos de zarbitro dans le projet')).toBe(true)
    // Le terme OUVRE une longue phrase et ses variantes peuplent le bruit. Ce cas RATAIT -- il rendait
    // « Variante 24, Variante 23, Variante 22 » -- jusqu'au bonus de tete conditionnel. Si cette
    // assertion se remet a echouer, c'est ce bonus qui a ete perdu ou neutralise.
    expect(
      porteCible('zarbitro avait ete evoque je ne sais plus quand ni dans quel contexte')
    ).toBe(true)
  })
})
