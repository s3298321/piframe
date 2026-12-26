import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react'
import { Icon, Menu, type MenuItem } from '@piframe/ui/react'
import {
  EXTENSION_ID,
  OPENCOURSE_REL_ROOT,
  type ExtensionServicesApi
} from '../../shared/types'

const ASSOCIATIONS_SERVICE = 'organizer.associations'

export function formatOpenCourseAssociationReference(
  kind: 'course' | 'document',
  id: string
): string {
  const folder = kind === 'course' ? 'courses' : 'documents'
  return `${OPENCOURSE_REL_ROOT}/${folder}/${id}`
}

function matchesAssociationReference(
  kind: 'course' | 'document',
  storedReference: string,
  targetReference: string
): boolean {
  if (storedReference === targetReference) return true
  const prefix = `${OPENCOURSE_REL_ROOT}/${kind === 'course' ? 'courses' : 'documents'}/`
  const bareTarget = targetReference.startsWith(prefix)
    ? targetReference.slice(prefix.length)
    : targetReference
  const bareStored = storedReference.startsWith(prefix)
    ? storedReference.slice(prefix.length)
    : storedReference
  return bareStored === bareTarget
}

interface AssociationEntry {
  id: string
  source: string
  kind: string
  name: string
  reference: string
  addedAt: string
}

interface AssociationTarget {
  id: string
  title: string
  state: string
  strategicGoalId: string | null
  strategicGoalTitle: string | null
  private: boolean
  associations: AssociationEntry[]
}

interface ListTargetsResult {
  tacticals: AssociationTarget[]
}

export interface AssociateTacticalMenuProps {
  services?: ExtensionServicesApi
  kind: 'course' | 'document'
  reference: string
  name: string
  variant?: 'icon' | 'button'
  className?: string
  align?: 'left' | 'right'
}

export function AssociateTacticalMenu({
  services,
  kind,
  reference,
  name,
  variant = 'icon',
  className,
  align = 'right'
}: AssociateTacticalMenuProps): JSX.Element | null {
  const [available, setAvailable] = useState(false)
  const [targets, setTargets] = useState<AssociationTarget[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const aliveRef = useRef(true)
  const reqIdRef = useRef(0)
  const togglingRef = useRef<Set<string>>(new Set())

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])

  useEffect(() => {
    if (!services) {
      reqIdRef.current += 1
      setAvailable(false)
      setTargets(null)
      setLoading(false)
      setLoadError(false)
      return
    }
    let active = true
    let seenChange = false
    const unsubscribe = services.onChanged((list) => {
      if (!active) return
      seenChange = true
      const next = list.includes(ASSOCIATIONS_SERVICE)
      setAvailable(next)
      if (!next) {
        reqIdRef.current += 1
        setTargets(null)
        setLoading(false)
        setLoadError(false)
      }
    })
    void services
      .has(ASSOCIATIONS_SERVICE)
      .then((has) => {
        if (active && !seenChange) setAvailable(Boolean(has))
      })
      .catch(() => {
        if (active && !seenChange) setAvailable(false)
      })
    return () => {
      active = false
      unsubscribe()
    }
  }, [services])

  const refreshTargets = useCallback((): void => {
    if (!services || !available) return
    const reqId = ++reqIdRef.current
    setLoading(true)
    setLoadError(false)
    void services
      .call<ListTargetsResult>(ASSOCIATIONS_SERVICE, 'listTargets')
      .then((res) => {
        if (!aliveRef.current || reqId !== reqIdRef.current) return
        setTargets(Array.isArray(res?.tacticals) ? res.tacticals : [])
        setLoadError(false)
      })
      .catch(() => {
        if (!aliveRef.current || reqId !== reqIdRef.current) return
        setLoadError(true)
      })
      .finally(() => {
        if (!aliveRef.current || reqId !== reqIdRef.current) return
        setLoading(false)
      })
  }, [services, available])

  const toggleTactical = useCallback(
    (tactical: AssociationTarget, existing: AssociationEntry | undefined): void => {
      if (!services || !available || togglingRef.current.has(tactical.id)) return
      togglingRef.current.add(tactical.id)
      const op = existing
        ? services.call(ASSOCIATIONS_SERVICE, 'removeAssociation', {
            tacticalId: tactical.id,
            associationId: existing.id,
            source: EXTENSION_ID,
            kind,
            reference
          })
        : services.call(ASSOCIATIONS_SERVICE, 'addAssociation', {
            tacticalId: tactical.id,
            source: EXTENSION_ID,
            kind,
            name,
            reference
          })
      void op
        .catch(() => undefined)
        .finally(() => {
          togglingRef.current.delete(tactical.id)
          if (aliveRef.current) refreshTargets()
        })
    },
    [services, available, kind, name, reference, refreshTargets]
  )

  const items = useMemo<MenuItem[]>(() => {
    let children: MenuItem[]
    if (targets === null && loading) {
      children = [{ id: 'loading', label: 'Loading tactical goals…', disabled: true }]
    } else if (targets === null && loadError) {
      children = [{ id: 'error', label: 'Failed to load tactical goals', disabled: true }]
    } else if (!targets || targets.length === 0) {
      children = [{ id: 'empty', label: 'No tactical goals yet', disabled: true }]
    } else {
      const activeTacticals = targets.filter((t) => t.state !== 'done')
      const doneTacticals = targets.filter((t) => t.state === 'done')
      const toItem = (tactical: AssociationTarget, separatorBefore: boolean): MenuItem => {
        const existing = tactical.associations.find(
          (assoc) =>
            assoc.source === EXTENSION_ID &&
            assoc.kind === kind &&
            matchesAssociationReference(kind, assoc.reference, reference)
        )
        const label = tactical.strategicGoalTitle
          ? `${tactical.title} (${tactical.strategicGoalTitle})`
          : tactical.title
        return {
          id: `tactical:${tactical.id}`,
          label,
          checked: Boolean(existing),
          checkType: 'checkbox',
          ...(separatorBefore ? { separatorBefore: true } : {}),
          onSelect: () => toggleTactical(tactical, existing)
        }
      }
      children = [
        ...activeTacticals.map((tactical) => toItem(tactical, false)),
        ...doneTacticals.map((tactical, idx) =>
          toItem(tactical, idx === 0 && activeTacticals.length > 0)
        )
      ]
    }

    if (variant === 'button') {
      return children
    }

    return [
      {
        id: 'associate-to-tactical',
        label: 'Associate to tactical goal',
        icon: <Icon name="paperclip" size={14} />,
        children
      }
    ]
  }, [targets, loading, loadError, kind, reference, toggleTactical, variant])

  if (!services || !available) {
    return null
  }

  return (
    <div
      className={`oc-associate-menu-wrap${className ? ` ${className}` : ''}`}
      data-associate-menu=""
      onClick={(event) => {
        event.stopPropagation()
        const trigger = (event.target as Element | null)?.closest('.pf-menu-trigger')
        if (
          trigger &&
          event.currentTarget.contains(trigger) &&
          trigger.getAttribute('aria-expanded') !== 'true'
        ) {
          refreshTargets()
        }
      }}
      onKeyDown={(event) => {
        event.stopPropagation()
        const trigger = (event.target as Element | null)?.closest('.pf-menu-trigger')
        if (
          trigger &&
          event.currentTarget.contains(trigger) &&
          trigger.getAttribute('aria-expanded') !== 'true' &&
          (event.key === 'Enter' ||
            event.key === ' ' ||
            event.key === 'ArrowDown' ||
            event.key === 'ArrowUp')
        ) {
          refreshTargets()
        }
      }}
    >
      <Menu
        align={align}
        showCaret={variant === 'button'}
        className={variant === 'button' ? 'oc-associate-menu-btn' : 'oc-associate-menu-icon'}
        ariaLabel={variant === 'button' ? 'Associate to tactical goal' : `More actions for ${name}`}
        title={variant === 'button' ? 'Associate to tactical goal' : 'More actions'}
        label={
          variant === 'button' ? (
            <>
              <Icon name="paperclip" size={14} />
              <span>Associate to tactical goal</span>
            </>
          ) : (
            <Icon name="moreVertical" size={14} />
          )
        }
        items={items}
      />
    </div>
  )
}
