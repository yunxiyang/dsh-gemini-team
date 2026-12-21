export interface PolluxTask {
  readonly title: string
  readonly note?: string | undefined
  readonly active: boolean
}

function taskOf(value: unknown): PolluxTask | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const valueRecord = value as Record<string, unknown>
  if (typeof valueRecord.title !== 'string' || valueRecord.title.trim() === '') return null
  return {
    title: valueRecord.title.trim(),
    ...typeof valueRecord.note === 'string' && valueRecord.note.trim() !== ''
      ? { note: valueRecord.note.trim() }
      : {},
    active: valueRecord.active === true,
  }
}

/** Render the prompt-defined task list without treating its titles as Markdown. */
export function parsePolluxTaskList(content: string | undefined): PolluxTask[] {
  const value = content?.trim()
  if (!value) return []
  try {
    const parsed: unknown = JSON.parse(value.replace(/^```(?:json)?\s*\n?|\n?\s*```$/gi, '').trim())
    if (!Array.isArray(parsed)) return []
    return parsed.map(taskOf).filter((task): task is PolluxTask => task !== null)
  } catch {
    const tasks: PolluxTask[] = []
    let current: { title: string; note?: string; active: boolean } | null = null
    const flush = (): void => {
      if (current === null) return
      const title = current.title.replace(/^title:\s*/i, '').trim()
      if (title !== '') {
        const item: PolluxTask = { title, active: current.active }
        tasks.push(current.note === undefined ? item : { ...item, note: current.note })
      }
      current = null
    }
    for (const raw of value.split(/\r?\n/)) {
      const line = raw.trim().replace(/^[-*]\s+/, '')
      const match = /^(title|note|active)\s*:\s*(.*)$/i.exec(line)
      if (match === null) continue
      const [, field, text] = match
      if (field?.toLowerCase() === 'title') {
        flush()
        current = { title: text ?? '', active: false }
      } else if (current !== null && field?.toLowerCase() === 'note') {
        const note = (text ?? '').trim()
        if (note) current.note = note
        else delete current.note
      } else if (current !== null && field?.toLowerCase() === 'active') {
        current.active = (text ?? '').trim().toLowerCase() === 'true'
      }
    }
    flush()
    return tasks
  }
}
