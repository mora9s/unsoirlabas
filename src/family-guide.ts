import { stages } from './family-data'
import { daily } from './family-programme'
import type { FamilyState } from './family-store'

export const familyId = 'family-philippines-2027'
export const guideDates = daily.map(day => day.date)

// Read-only editorial context. Never manufacture a dated stop or rebind a
// memory to the first day of a stay when the selected day has no stop.
export function familyGuide(date: string, family?: FamilyState) {
  const day = family && daily.find(entry => entry.date === date)
  const stage = day && stages.find(item => item.id === day.stage)
  if (!day || !stage || !family) return null
  return { day, stage, planB: family.alternatives?.includes(date), note: family.dayNotes[date] }
}
