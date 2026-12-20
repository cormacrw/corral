import { expect, test } from 'vitest'

// COR-552 throwaway: fails on purpose to show the ci check turning red. Removed in the next commit.
test('COR-552 deliberate failure', () => {
  expect('actual').toBe('expected')
})
