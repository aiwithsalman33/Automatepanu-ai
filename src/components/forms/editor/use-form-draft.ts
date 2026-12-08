'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormView } from '@/lib/forms/forms-api'
import type { FormSchema, FormSettings, FormTheme } from '@/lib/forms/schema'

export interface Draft {
  title: string
  description: string | null
  schema: FormSchema
  settings: FormSettings
  theme: FormTheme
}

export type SaveState = 'saved' | 'unsaved' | 'saving' | 'error'

const DELAY_MS = 1000

/**
 * The editor's working copy of a form and its autosave: every change
 * marks the draft unsaved and, after a quiet second, PATCHes it. Saves
 * never overlap; a change made during a save is sent right after it.
 * Leaving the page with unsaved changes asks first.
 */
export function useFormDraft(formId: string, initial: FormView | null, onSaved: (form: FormView) => void) {
  const [draft, setDraft] = useState<Draft | null>(null)
  const [state, setState] = useState<SaveState>('saved')
  const [error, setError] = useState<string | null>(null)
  const pending = useRef<Draft | null>(null)
  const inFlight = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const savedCb = useRef(onSaved)
  useEffect(() => {
    savedCb.current = onSaved
  }, [onSaved])

  // Adopt the server copy once it arrives (not on every refresh: the user may be typing).
  const loadedId = useRef<string | null>(null)
  useEffect(() => {
    if (!initial || loadedId.current === initial.id) return
    loadedId.current = initial.id
    setDraft({
      title: initial.title,
      description: initial.description,
      schema: initial.schema,
      settings: initial.settings,
      theme: initial.theme,
    })
  }, [initial])

  const flush = useCallback(async () => {
    if (inFlight.current || !pending.current) return
    // A cleared title isn't saved (a form always has one); the rest is.
    const { title, ...rest } = pending.current
    const body = title.trim() ? { title, ...rest } : rest
    const sent = pending.current
    pending.current = null
    inFlight.current = true
    let failed = false
    setState('saving')
    try {
      const res = await fetch(`/api/forms/${formId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(typeof json.error === 'string' ? json.error : '')
      setError(null)
      savedCb.current(json.form as FormView)
      setState(pending.current ? 'unsaved' : 'saved')
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : null)
      setState('error')
      failed = true
      // Keep the newest copy; the next edit (or Publish) sends it again.
      pending.current ??= sent
    } finally {
      inFlight.current = false
      if (pending.current && !failed) {
        if (timer.current) clearTimeout(timer.current)
        timer.current = setTimeout(() => void flush(), DELAY_MS)
      }
    }
  }, [formId])

  const update = useCallback(
    (patch: Partial<Draft> | ((d: Draft) => Partial<Draft>)) => {
      setDraft((cur) => {
        if (!cur) return cur
        const next = { ...cur, ...(typeof patch === 'function' ? patch(cur) : patch) }
        pending.current = next
        return next
      })
      setState('unsaved')
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => void flush(), DELAY_MS)
    },
    [flush],
  )

  /** Save now (before Publish), and wait for it. */
  const saveNow = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current)
    while (inFlight.current) await new Promise((r) => setTimeout(r, 50))
    await flush()
    return !pending.current
  }, [flush])

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (pending.current || inFlight.current) {
        e.preventDefault()
        e.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', warn)
    return () => {
      window.removeEventListener('beforeunload', warn)
      if (timer.current) clearTimeout(timer.current)
    }
  }, [])

  return { draft, update, state, error, saveNow }
}
