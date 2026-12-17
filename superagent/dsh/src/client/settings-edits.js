import { createContext, useContext, useLayoutEffect, useRef, useState } from 'react'

export const SettingsEdits = createContext(null)

// A page owns validation and its command. The workspace can ask it to save, but
// never reads form values or serializes inputs from third-party sections.
export function useSettingsEdit(edit) {
  const context = useContext(SettingsEdits)
  const latest = useRef(edit)
  useLayoutEffect(() => { latest.current = edit })
  const active = Boolean(edit?.dirty || edit?.saving?.())
  useLayoutEffect(() => {
    if (!context || !active) return
    context.edits.add(latest)
    return () => { context.edits.delete(latest) }
  }, [context, active])
}

// Only opt-in, ordinary fields live for the duration of this instance's visit.
export function useSettingsDraft(name, initial) {
  const context = useContext(SettingsEdits)
  const key = `${context?.target}:${name}`
  const [value, setValue] = useState(() => context?.drafts.get(key) ?? initial)
  useLayoutEffect(() => { context?.drafts.set(key, value) }, [context, key, value])
  return [value, setValue]
}

// Keep the editor's own constraint validation and command path on Save and continue.
export function useSettingsForm({ submit, busy, valid = true }) {
  const form = useRef(null)
  const [dirty, setDirty] = useState(false)
  useSettingsEdit({ dirty, saving: () => busy, save: () => valid && form.current?.reportValidity() && submit() })
  return { ref: form, onChangeCapture: () => setDirty(true), onSubmit: submit }
}
