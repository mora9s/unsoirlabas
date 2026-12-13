import type { Draft } from './journal'
import { dateParts } from './upcoming-trips'

// Only project a generated heading whose stored date and title still agree.
// A free memory describes the trip, not the location of a proposed stop.
export function memoryHeading(draft: Draft, destination?: string) {
  const date = draft.story.split('\n', 1)[0]
  const place = draft.id.startsWith('quick-free-') ? destination : draft.id.startsWith('quick-') && draft.plannedStep?.place
  if (!place || !dateParts(date) || draft.title !== `${place} · ${date}`) return null
  const dateLabel = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(date))
  return { place, date, dateLabel, story: draft.story.slice(date.length).replace(/^\n/, '') }
}
