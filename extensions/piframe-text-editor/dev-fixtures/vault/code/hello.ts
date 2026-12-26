export interface TaskItem {
  readonly id: string
  readonly title: string
  readonly completed: boolean
}

export function summarizeTasks(items: readonly TaskItem[]): {
  total: number
  completed: number
  remaining: number
} {
  const completed = items.filter((item) => item.completed).length
  return {
    total: items.length,
    completed,
    remaining: items.length - completed
  }
}

export const SAMPLE_TASKS: readonly TaskItem[] = [
  { id: 't-1', title: 'Isolate dev runtime', completed: true },
  { id: 't-2', title: 'Seed extension fixtures', completed: true },
  { id: 't-3', title: 'Verify hot reload in Settings', completed: false }
]
