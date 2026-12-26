import {
  forwardRef,
  useEffect,
  useState,
  type ComponentPropsWithoutRef,
  type JSX,
  type ReactNode
} from 'react'
import { Icon } from './Icon.js'
import { IconButton } from './Button.js'

export type ControlSize = 'sm' | 'md' | 'lg'
export type ControlSurface = 'bg' | 'card' | 'control'

export interface InputProps extends Omit<ComponentPropsWithoutRef<'input'>, 'size'> {
  controlSize?: ControlSize
  surface?: ControlSurface
  mono?: boolean
  invalid?: boolean
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  {
    controlSize = 'md',
    surface = 'bg',
    mono = false,
    invalid = false,
    className = '',
    ...rest
  },
  ref
): JSX.Element {
  const classes = [
    'pf-input',
    controlSize !== 'md' ? `pf-input--${controlSize}` : '',
    surface === 'card'
      ? 'pf-input--surface-card'
      : surface === 'control'
        ? 'pf-input--surface-control'
        : '',
    mono ? 'pf-input--mono' : '',
    className
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <input
      ref={ref}
      className={classes}
      aria-invalid={invalid || rest['aria-invalid']}
      {...rest}
    />
  )
})

export interface SearchInputProps extends Omit<InputProps, 'type'> {
  value: string
  onValueChange: (value: string) => void
  onClear?: () => void
  wrapperClassName?: string
  clearLabel?: string
}

export const SearchInput = forwardRef<HTMLInputElement, SearchInputProps>(function SearchInput(
  {
    value,
    onValueChange,
    onClear,
    wrapperClassName = '',
    clearLabel = 'Clear search',
    onChange,
    ...rest
  },
  ref
): JSX.Element {
  return (
    <div className={wrapperClassName ? `pf-search ${wrapperClassName}` : 'pf-search'}>
      <Icon name="search" size={14} className="pf-search-icon" />
      <Input
        ref={ref}
        type="search"
        value={value}
        onChange={(event) => {
          onChange?.(event)
          onValueChange(event.target.value)
        }}
        {...rest}
      />
      {value.length > 0 && (
        <button
          type="button"
          className="pf-search-clear"
          aria-label={clearLabel}
          onClick={() => {
            onValueChange('')
            onClear?.()
          }}
        >
          <Icon name="close" size={12} />
        </button>
      )}
    </div>
  )
})

export interface PasswordInputProps extends Omit<InputProps, 'type'> {
  wrapperClassName?: string
  defaultVisible?: boolean
  toggleLabels?: { show: string; hide: string }
}

export const PasswordInput = forwardRef<HTMLInputElement, PasswordInputProps>(
  function PasswordInput(
    {
      wrapperClassName = '',
      defaultVisible = false,
      toggleLabels = { show: 'Show password', hide: 'Hide password' },
      disabled,
      ...rest
    },
    ref
  ): JSX.Element {
    const [visible, setVisible] = useState(defaultVisible)
    return (
      <div className={wrapperClassName ? `pf-password ${wrapperClassName}` : 'pf-password'}>
        <Input
          ref={ref}
          type={visible ? 'text' : 'password'}
          disabled={disabled}
          {...rest}
        />
        <IconButton
          icon={visible ? 'eyeOff' : 'eye'}
          variant="secondary"
          disabled={disabled}
          aria-label={visible ? toggleLabels.hide : toggleLabels.show}
          aria-pressed={visible}
          tooltip={visible ? toggleLabels.hide : toggleLabels.show}
          onClick={() => setVisible((v) => !v)}
        />
      </div>
    )
  }
)

export interface TextareaProps extends ComponentPropsWithoutRef<'textarea'> {
  surface?: ControlSurface
  mono?: boolean
  invalid?: boolean
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { surface = 'bg', mono = false, invalid = false, className = '', ...rest },
  ref
): JSX.Element {
  const classes = [
    'pf-textarea',
    surface === 'card'
      ? 'pf-textarea--surface-card'
      : surface === 'control'
        ? 'pf-textarea--surface-control'
        : '',
    mono ? 'pf-textarea--mono' : '',
    className
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <textarea
      ref={ref}
      className={classes}
      aria-invalid={invalid || rest['aria-invalid']}
      {...rest}
    />
  )
})

export interface SelectProps extends Omit<ComponentPropsWithoutRef<'select'>, 'size'> {
  controlSize?: 'sm' | 'md'
  surface?: ControlSurface
  autoWidth?: boolean
  invalid?: boolean
}

export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  {
    controlSize = 'md',
    surface = 'bg',
    autoWidth = false,
    invalid = false,
    className = '',
    ...rest
  },
  ref
): JSX.Element {
  const classes = [
    'pf-select',
    controlSize === 'sm' ? 'pf-select--sm' : '',
    surface === 'card'
      ? 'pf-select--surface-card'
      : surface === 'control'
        ? 'pf-select--surface-control'
        : '',
    autoWidth ? 'pf-select--auto' : '',
    className
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <select
      ref={ref}
      className={classes}
      aria-invalid={invalid || rest['aria-invalid']}
      {...rest}
    />
  )
})

export interface CheckboxProps extends Omit<ComponentPropsWithoutRef<'input'>, 'type'> {
  label?: ReactNode
  muted?: boolean
  wrapperClassName?: string
}

export const Checkbox = forwardRef<HTMLInputElement, CheckboxProps>(function Checkbox(
  { label, muted = false, wrapperClassName = '', ...rest },
  ref
): JSX.Element {
  const classes = ['pf-checkbox', muted ? 'pf-checkbox--muted' : '', wrapperClassName]
    .filter(Boolean)
    .join(' ')
  return (
    <label className={classes}>
      <input ref={ref} type="checkbox" {...rest} />
      {label !== undefined && <span>{label}</span>}
    </label>
  )
})

export interface SwitchProps
  extends Omit<ComponentPropsWithoutRef<'button'>, 'onChange' | 'role'> {
  checked: boolean
  onCheckedChange: (checked: boolean) => void
}

export const Switch = forwardRef<HTMLButtonElement, SwitchProps>(function Switch(
  { checked, onCheckedChange, className = '', onClick, ...rest },
  ref
): JSX.Element {
  return (
    <button
      ref={ref}
      type="button"
      role="switch"
      aria-checked={checked}
      className={`pf-switch${checked ? ' is-checked' : ''}${className ? ` ${className}` : ''}`}
      onClick={(event) => {
        onClick?.(event)
        if (!event.defaultPrevented) {
          onCheckedChange(!checked)
        }
      }}
      {...rest}
    >
      <span className="pf-switch-thumb" aria-hidden="true" />
    </button>
  )
})

export interface FieldProps {
  label?: ReactNode
  hint?: ReactNode
  error?: ReactNode
  htmlFor?: string
  className?: string
  children: ReactNode
}

export function Field({
  label,
  hint,
  error,
  htmlFor,
  className = '',
  children
}: FieldProps): JSX.Element {
  const Wrapper = htmlFor ? 'div' : 'label'
  return (
    <Wrapper className={className ? `pf-field ${className}` : 'pf-field'}>
      {label !== undefined &&
        (htmlFor ? (
          <label className="pf-field-label" htmlFor={htmlFor}>
            {label}
          </label>
        ) : (
          <span className="pf-field-label">{label}</span>
        ))}
      {children}
      {error ? (
        <span className="pf-field-error" role="alert">
          {error}
        </span>
      ) : hint ? (
        <span className="pf-field-hint">{hint}</span>
      ) : null}
    </Wrapper>
  )
}

export function FormGrid({
  className = '',
  children
}: {
  className?: string
  children: ReactNode
}): JSX.Element {
  return <div className={className ? `pf-form-grid ${className}` : 'pf-form-grid'}>{children}</div>
}

export interface ShortcutRecorderProps {
  value: string
  displayValue?: string
  placeholder?: string
  disabled?: boolean
  ariaLabel?: string
  className?: string
  onCapture: (event: KeyboardEvent) => string | null
  onChange: (nextShortcut: string) => void
}

export function ShortcutRecorder({
  value,
  displayValue,
  placeholder = 'Click to record…',
  disabled = false,
  ariaLabel = 'Keyboard shortcut',
  className = '',
  onCapture,
  onChange
}: ShortcutRecorderProps): JSX.Element {
  const [recording, setRecording] = useState(false)

  useEffect(() => {
    if (!recording) return
    const onKeyDown = (event: KeyboardEvent): void => {
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'Escape') {
        setRecording(false)
        return
      }
      const captured = onCapture(event)
      if (captured) {
        onChange(captured)
        setRecording(false)
      }
    }
    const onBlur = (): void => setRecording(false)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('blur', onBlur)
    }
  }, [recording, onCapture, onChange])

  return (
    <button
      type="button"
      className={className ? `pf-shortcut-btn ${className}` : 'pf-shortcut-btn'}
      aria-label={ariaLabel}
      aria-pressed={recording}
      disabled={disabled}
      onClick={() => setRecording((r) => !r)}
    >
      <span>{recording ? 'Press shortcut…' : displayValue || value || placeholder}</span>
      <Icon name="keyboard" size={14} />
    </button>
  )
}
