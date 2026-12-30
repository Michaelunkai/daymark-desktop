import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import './task-action-sheet.css'

/** Everything that can be done to a task without opening it, within thumb reach. */
export function TaskActionSheet({ actions, onClose, task }) {
  const sheetRef = useRef(null)
  const returnFocusRef = useRef(null)

  useEffect(() => {
    returnFocusRef.current = document.activeElement
    sheetRef.current?.querySelector('button')?.focus({ preventScroll: true })
    return () => returnFocusRef.current?.focus?.({ preventScroll: true })
  }, [])

  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation()
      onClose()
      return
    }
    if (!['ArrowDown', 'ArrowUp', 'Tab'].includes(event.key)) return
    const buttons = [...sheetRef.current.querySelectorAll('button:not(:disabled)')]
    const step = event.key === 'ArrowUp' || (event.key === 'Tab' && event.shiftKey) ? -1 : 1
    event.preventDefault()
    buttons[(buttons.indexOf(document.activeElement) + step + buttons.length) % buttons.length]?.focus()
  }

  return createPortal(
    <div className="action-sheet-overlay" onClick={(event) => event.target === event.currentTarget && onClose()}>
      <div aria-label={`Actions for ${task.title}`} aria-modal="true" className="action-sheet" onKeyDown={onKeyDown} ref={sheetRef} role="dialog">
        <p className="action-sheet__title" dir="auto">{task.title}</p>
        <div className="action-sheet__list">
          {actions.map(({ danger, disabled, icon, label, run }) => (
            <button
              className={danger ? 'is-danger' : ''}
              disabled={disabled}
              key={label}
              onClick={() => {
                onClose()
                run()
              }}
              type="button"
            >
              {icon}
              <span>{label}</span>
            </button>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  )
}

/** A "more" button that opens its actions in the sheet. Used where a phone has no room for single buttons. */
export function MoreActions({ actions, title }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button aria-haspopup="dialog" aria-label={`More actions for ${title}`} className="icon-button more-actions" onClick={() => setOpen(true)} type="button">
        <svg aria-hidden="true" fill="currentColor" height="20" viewBox="0 0 24 24" width="20">
          <circle cx="12" cy="5" r="1.8" />
          <circle cx="12" cy="12" r="1.8" />
          <circle cx="12" cy="19" r="1.8" />
        </svg>
      </button>
      {open ? <TaskActionSheet actions={actions} onClose={() => setOpen(false)} task={{ title }} /> : null}
    </>
  )
}
