import type { JSX } from 'react'
import { Badge } from '@piframe/ui/react'

export default function OverviewTags({ tags }: { tags?: string[] }): JSX.Element | null {
  if (!tags?.length) return null
  return (
    <ul className="overview-tags" aria-label="Tags">
      {tags.map((tag, index) => (
        <li key={index}>
          <Badge>{tag}</Badge>
        </li>
      ))}
    </ul>
  )
}
