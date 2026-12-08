// Karenz / B3: which direct config.modules writes are refused as an off-to-on switch.
import { describe, expect, it } from 'vitest'
import { councilSwitchEnablesIn, operatorModuleChangesIn } from './direct-writes'

describe('councilSwitchEnablesIn', () => {
  it('a council-switchable module that is off may not be written on', () => {
    expect(councilSwitchEnablesIn({ votes: true }, { votes: false })).toEqual(['votes'])
  })

  it('a module the council cannot switch and the platform does not hold off is a plain config write', () => {
    expect(councilSwitchEnablesIn({ board: true }, { board: false })).toEqual([])
  })

  it('a module the platform holds off may not be written on, switchable or not', () => {
    expect(councilSwitchEnablesIn({ board: true }, { board: false }, ['board'])).toEqual(['board'])
  })

  it('handover starts off and only the operator enables it (the platform enablement is followed): a direct write may not turn it on, with no platform row either', () => {
    expect(councilSwitchEnablesIn({ handover: true }, { handover: false })).toEqual(['handover'])
    expect(councilSwitchEnablesIn({ handover: true, board: true }, { handover: false, board: false })).toEqual(['handover'])
  })

  it('handover written off or left as it is is not refused, and a module that starts on and is followed (board) stays a plain write', () => {
    expect(councilSwitchEnablesIn({ handover: false }, { handover: true })).toEqual([])
    expect(councilSwitchEnablesIn({ handover: true }, { handover: true })).toEqual([])
    expect(councilSwitchEnablesIn({ board: true }, { board: false })).toEqual([])
  })

  it('writing a platform-held module off, or leaving it as it is, is not refused', () => {
    expect(councilSwitchEnablesIn({ board: false }, { board: false }, ['board'])).toEqual([])
    expect(councilSwitchEnablesIn({ board: true }, { board: true }, ['board'])).toEqual([])
    expect(councilSwitchEnablesIn({ files: true }, { files: false }, ['board'])).toEqual([])
  })
})

describe('operatorModuleChangesIn', () => {
  it('a change of an operator-enabled module is reported in both directions', () => {
    expect(operatorModuleChangesIn({ handover: true }, { handover: false })).toEqual(['handover'])
    expect(operatorModuleChangesIn({ handover: false }, { handover: true })).toEqual(['handover'])
  })

  it('an absent stored key reads as the manifest default (off), so writing off is no change', () => {
    expect(operatorModuleChangesIn({ handover: false }, {})).toEqual([])
    expect(operatorModuleChangesIn({ handover: true }, {})).toEqual(['handover'])
    expect(operatorModuleChangesIn({ handover: false }, undefined)).toEqual([])
  })

  it('leaving it as it is, not mentioning it, and any other module are no change', () => {
    expect(operatorModuleChangesIn({ handover: true }, { handover: true })).toEqual([])
    expect(operatorModuleChangesIn({ board: false }, { board: true, handover: true })).toEqual([])
    expect(operatorModuleChangesIn(undefined, { handover: true })).toEqual([])
  })
})
