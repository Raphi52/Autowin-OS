import { describe, expect, it } from 'vitest'
import { actionsOf, recapMessage, summarizeJournal, textOf } from './journal-replay'

const lit = (n: number): string => 'a'.repeat(n)
const commande = (item: object): string =>
  JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', ...item } })
const outil = (name: string, input?: object): string =>
  JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } })
const parole = (text: string): string =>
  JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } })

describe('journal relu — une ligne à la fois', () => {
  it('une commande coupée sans code dit « signal » ; réussie ou encore en cours, elle ne dit rien', () => {
    const lire = (item: object): string[] =>
      summarizeJournal([commande(item)]).diagnostics.map((d) => d.summary)
    expect(lire({ command: ' x ', status: 'failed' })).toEqual(['Commande en échec (signal) : x'])
    expect(lire({ exit_code: 2 })).toEqual(['Commande en échec (2) : commande inconnue'])
    expect(lire({ command: 'x', exit_code: 0, status: 'failed' })).toEqual([])
    expect(lire({ command: 'x', status: 'in_progress' })).toEqual([])
  })

  it('résumé et détail d’une commande : entiers jusqu’à leur borne, coupés juste après', () => {
    const debut = 'Commande en échec (1) : '
    const lire = (command: string, sortie = ''): { summary: string; detail: string } =>
      summarizeJournal([commande({ command, exit_code: 1, aggregated_output: sortie })])
        .diagnostics[0]
    const juste = lit(240 - debut.length)
    expect(lire(juste).summary).toBe(debut + juste)
    expect(lire(`${juste}b`).summary).toBe(`${debut}${juste}…`)
    const reste = 8_000 - `${debut}x\n\n`.length
    expect(lire('x', lit(reste)).detail).toBe(`${debut}x\n\n${lit(reste)}`)
    expect(lire('x', lit(reste + 1)).detail).toBe(`${debut}x\n\n${lit(reste)}…`)
  })

  it('erreur en clair : mêmes bornes, et la gravité vient de ses mots', () => {
    const lire = (message: string) => summarizeJournal([`t ERROR mod: ${message}`]).diagnostics[0]
    expect(lire(lit(240)).summary).toBe(lit(240))
    expect(lire(lit(241)).summary).toBe(`${lit(240)}…`)
    const reste = 2_000 - 't ERROR mod: '.length
    expect(lire(lit(reste)).detail).toHaveLength(2_000)
    expect(lire(lit(reste + 1)).detail).toMatch(/a…$/)
    expect(lire('access denied').classification).toBe('blockage')
    expect(lire('lent').classification).toBe('diagnostic')
  })

  it('une action se nomme par sa première cible non vide, coupée après 120 caractères', () => {
    expect(actionsOf(outil('Edit', { command: '  ', file_path: 'a  b' }))).toEqual(['Edit · a b'])
    expect(actionsOf(outil('Edit'))).toEqual(['Edit'])
    expect(actionsOf(outil('Bash', { command: lit(120) }))).toEqual([`Bash · ${lit(120)}`])
    expect(actionsOf(outil('Bash', { command: lit(121) }))).toEqual([`Bash · ${lit(120)}…`])
    expect(actionsOf(commande({ command: 'ls' }))).toEqual(['Bash · ls'])
    expect(actionsOf(commande({ command: ' ' }))).toEqual([])
  })

  it.each(['{', 'null', '12', '{"type":"autre"}'])('%s : ni texte ni action', (ligne) => {
    expect(textOf(ligne)).toBeUndefined()
    expect(actionsOf(ligne)).toEqual([])
  })
})

describe('message de reprise', () => {
  const message = (n: number): string =>
    recapMessage(
      summarizeJournal(Array.from({ length: n }, (_, i) => parole(`mot${i + 1}`))),
      false
    )!

  it('montre cinq messages ; au-delà, compte les anciens au singulier puis au pluriel', () => {
    expect(message(5)).toContain('mot1')
    expect(message(5)).not.toContain('non repris')
    expect(message(6)).toContain("(1 message plus ancien de l'agent non repris ici)")
    expect(message(6)).not.toContain('mot1')
    expect(message(7)).toContain("(2 messages plus anciens de l'agent non repris ici)")
  })

  it('un récapitulatif sans liste de messages montre son texte', () => {
    const recap = { ...summarizeJournal([parole('bonjour')]), messages: undefined }
    expect(recapMessage(recap, true)).toMatch(/travaille encore\.\n\nbonjour$/)
  })

  it('rien lu : aucun message ; un échec bien lu donne les compteurs, sans alerte de lecture', () => {
    expect(recapMessage(summarizeJournal(['', ' ']), false)).toBeUndefined()
    expect(summarizeJournal([]).coverage.structuredPercent).toBe(100)
    const echec = recapMessage(summarizeJournal([commande({ command: 'x', exit_code: 1 })]), false)
    expect(echec).toContain('Couverture structurée : 100 % (1/1) · 0 diagnostic(s) · 1 blocage(s)')
    expect(echec).not.toContain('⚠️')
    const illisible = recapMessage(summarizeJournal(['Wall time: 3', 'autre', '{}']), false)
    expect(illisible).toContain(
      '⚠️ 2 ligne(s) non structurée(s) : 1 bruit(s), 1 perte(s) de preuve.'
    )
    expect(illisible).toContain('33 % (1/3)')
  })
})
