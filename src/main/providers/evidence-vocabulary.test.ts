import { describe, expect, it } from 'vitest'
import {
  isShellMutation,
  isStateOracle,
  isStrictlyReadOnlyCommand,
  isVerificationCommand
} from './evidence-vocabulary'

describe('un test lancé compte comme test, quelle que soit sa forme', () => {
  it.each([
    'CI=1 npx vitest run src/a.test.ts',
    'CARGO_TARGET_DIR=x cargo test',
    'cargo +stable test',
    'npx playwright test',
    'npm run test:unit',
    'CARGO_TARGET_DIR="C:/mon dossier" RUSTFLAGS=-Awarnings cargo +stable-x86_64-pc-windows-gnu test -p a',
    'env A=1 B=2 cargo test',
    `bash -c 'CI=1 npx vitest run'`,
    'cd app && CI=1 npm test > sortie.txt 2>&1',
    'playwright test',
    'yarn test:unit'
  ])('%s', (commande) => {
    expect(isVerificationCommand(commande)).toBe(true)
    expect(isShellMutation(commande)).toBe(false)
  })
})

describe('ce qui ne teste rien ne compte toujours pas', () => {
  it.each([
    'sh c.sh',
    'sh c.sh test',
    'CI=1 sh c.sh',
    'CI=1 echo vitest',
    'CI=1',
    'SORTIE=$(echo vitest run)',
    'SORTIE=`echo vitest run`',
    'cargo +stable build',
    'cargo +stable',
    'npx playwright install',
    'npx playwright',
    'npm run testament',
    'npm run deploy:test'
  ])('%s', (commande) => {
    expect(isVerificationCommand(commande)).toBe(false)
  })
})

describe('une affectation en tête ne cache plus le verbe', () => {
  it('voit une écriture et un constat', () => {
    expect(isShellMutation('GIT_EDITOR=true git rebase --continue')).toBe(true)
    expect(isStateOracle('GIT_PAGER=cat git log -1')).toBe(true)
  })

  it('reste refusée par la lecture stricte', () => {
    expect(isStrictlyReadOnlyCommand('A=1 cat f.txt')).toBe(false)
    expect(isStrictlyReadOnlyCommand('cat f.txt')).toBe(true)
  })
})
