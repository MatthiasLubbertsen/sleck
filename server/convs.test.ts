import { describe, expect, it, vi } from 'vitest'
vi.mock('./config', () => ({ config: {} }))
const { bootConversations } = await import('./convs')

describe('bootConversations', () => {
  const boot = {
    channels: [{ id: 'C1', name: 'general' }, { id: 'C2', name: 'old', is_archived: true }, { id: 'M1', is_mpim: true }, { id: 'M2', is_mpim: true }],
    ims: [{ id: 'D1', user: 'U1', is_open: true }, { id: 'D2', user: 'U2' }, { id: 'D3', user: 'U3' }, { id: 'D4', is_open: true }],
    is_open: ['C1', 'M1', 'D2'],
  }
  it('keeps channels, open group DMs and open DMs', () => {
    expect(bootConversations(boot).map((c) => c.id)).toEqual(['C1', 'M1', 'D1', 'D2'])
    expect(bootConversations(boot).filter((c) => c.is_im).map((c) => c.id)).toEqual(['D1', 'D2'])
  })
  it('keeps every group DM when Slack leaves is_open out', () => {
    expect(bootConversations({ ...boot, is_open: undefined }).map((c) => c.id)).toEqual(['C1', 'M1', 'M2', 'D1'])
  })
  it('survives an empty answer', () => expect(bootConversations({})).toEqual([]))
})
