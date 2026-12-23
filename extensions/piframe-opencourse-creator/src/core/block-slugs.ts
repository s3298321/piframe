/** Pick a unique readable slug or author ID independent of nodeId UUIDs. */
export function availableBlockSlug(base: string, used: Iterable<string | undefined>): string {
  const taken = new Set(used)
  let slug = base
  for (let suffix = 2; taken.has(slug); suffix += 1) {
    slug = `${base}-${suffix}`
  }
  return slug
}
