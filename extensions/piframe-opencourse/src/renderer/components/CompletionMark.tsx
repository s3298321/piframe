import type { JSX } from 'react'

export default function CompletionMark({
  done,
  project = false
}: {
  done: boolean
  project?: boolean
}): JSX.Element {
  if (done) return <span className="check done" role="img" aria-label="Completed" />
  return <span className="check">{project ? '◇' : ''}</span>
}
