import type { JSX } from 'react'

export default function OverviewTags({ tags }: { tags?: string[] }): JSX.Element | null {
  if (!tags?.length) return null
  return (
    <ul className="overview-tags" aria-label="Tags">
      {tags.map((tag, index) => (
        <li className="tag" key={index}>
          {tag}
        </li>
      ))}
    </ul>
  )
}
