import { describe, expect, it } from 'vitest'
import { refusEcriturePythonCrlf } from './garde-python-crlf'

const code = (python: string): string => `python - <<'FIN'\n${python}\nFIN`
const refus = (commande: string): string | undefined => refusEcriturePythonCrlf(commande)

/** Écrire en mode texte change les fins de ligne en silence : la garde tient à la lecture exacte de l’appel. */
describe('quels appels Python réécrivent les fins de ligne', () => {
  it.each([
    [`open('a', 'w')`, `open(…, 'w')`],
    [`open('a', "a")`, `open(…, 'a')`],
    [`open('a', 'x')`, `open(…, 'x')`],
    [`open('a', 'r+')`, `open(…, 'r+')`],
    [`open('a', mode='w')`, `open(…, 'w')`],
    [`open(mode = 'w', file='a')`, `open(…, 'w')`],
    [`open('a', 'w', newline=None)`, `open(…, 'w')`],
    [`io.open('a', 'w')`, `open(…, 'w')`],
    [`chemin.open('w')`, `open(…, 'w')`],
    [`chemin.open(mode='w')`, `open(…, 'w')`],
    [`Path('a').open('w')`, `open(…, 'w')`],
    [`Path('a').write_text('x')`, 'Path.write_text()'],
    // Une virgule ou une parenthèse dans un texte ou un appel ne décale pas les arguments.
    [`open('a,b', 'w')`, `open(…, 'w')`],
    [`open('a)', 'w')`, `open(…, 'w')`],
    [`open('l\\'un, l\\'autre', 'w')`, `open(…, 'w')`],
    [`open(join('a', 'b'), 'w')`, `open(…, 'w')`],
    [`open(noms[f(1, 2)], 'w')`, `open(…, 'w')`],
    [`open('a')\nopen('b', 'w')`, `open(…, 'w')`],
    [`open('b', 'w'`, `open(…, 'w')`]
  ])('refusé : %s', (python, nomme) => {
    expect(refus(code(python))).toContain(`mode texte refusée (${nomme} sans newline=)`)
  })

  it.each([
    `open('a')`,
    `open('a', 'r')`,
    `open('a', 'wb')`,
    `open('a', 'w', newline='')`,
    `open('a', 'w', encoding='utf8', newline = "\\n")`,
    `chemin.open()`,
    `chemin.open('r')`,
    `Path('a').write_text('x', newline='')`,
    `gzip.open('a', 'w')`,
    `codecs.open('a', 'w')`,
    `open('a', mode)`,
    `open('a', 'zzz')`,
    `open('w')`,
    `open()`,
    `print('w')`
  ])('permis : %s', (python) => {
    expect(refus(code(python))).toBeUndefined()
  })

  it('une commande absente ne fait pas tomber la garde', () => {
    expect(refus(undefined as never)).toBeUndefined()
  })
})

describe('seul un texte réellement exécuté par Python compte', () => {
  const ECRIT = `open('a', 'w')`
  it.each([
    `python -c "${ECRIT}"`,
    `cd x && py -3 -c "${ECRIT}"`,
    `cat > s.py <<'F'\n${ECRIT}\nF\npython s.py`,
    `cat > s.py <<'F'\n${ECRIT}\nF\n./s.py`,
    `cat > outil <<'F'\n#!/usr/bin/env python\n${ECRIT}\nF\n./outil`,
    `cat > s.sh <<'F'\npython -c "${ECRIT}"\nF\nbash s.sh`,
    `cat <<'F' | python\n${ECRIT}\nF`,
    `cat > a.txt <<'F'\nrien\nF\npython - <<'G'\n${ECRIT}\nG`
  ])('refusé : %s', (commande) => {
    expect(refus(commande)).toContain(`open(…, 'w')`)
  })

  it.each([
    `echo "${ECRIT}"`,
    `cat > s.py <<'F'\n${ECRIT}\nF`,
    `cat > s.py <<'F'\n${ECRIT}\nF\npython autre.py`,
    `cat > s.py <<'F'\n${ECRIT}\nF\ncat s.py`,
    `cat > outil <<'F'\n#!/bin/sh\n${ECRIT}\nF\n./outil`,
    `cat > /dev/null <<'F'\n${ECRIT}\nF\npython null`,
    // La dernière ligne d’un texte écrit reste du texte, même quand Python sert ailleurs.
    `python lire.py\ncat > notes.md <<'F'\nun\n${ECRIT}\nF`,
    `python lire.py\ncat > notes.md <<'F'\n${ECRIT}\nun\nF`
  ])('permis : %s', (commande) => {
    expect(refus(commande)).toBeUndefined()
  })
})
