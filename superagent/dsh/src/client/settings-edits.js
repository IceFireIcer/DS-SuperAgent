import { createContext, useContext, useLayoutEffect, useRef, useState } from 'react'

export const SettingsEdits = createContext(null)

// Portalled choices belong to the trigger's form and don't fire a native change.
const formChanges = new WeakMap()

export function markSettingsFieldChanged(control) {
  formChanges.get(control?.form)?.()
}

// A page owns validation and its command. The workspace can ask it to save, but
// never reads form values or serializes inputs from third-party sections.
export function useSettingsEdit(edit, workspace) {
  const context = useContext(SettingsEdits)
  const registry = (workspace ?? context)?.edits
  const latest = useRef(edit)
  useLayoutEffect(() => { latest.current = edit })
  const active = Boolean(edit?.dirty || edit?.saving?.())
  useLayoutEffect(() => {
    if (!registry || !active) return
    registry.add(latest)
    return () => { registry.delete(latest) }
  }, [registry, active])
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
  const context = useContext(SettingsEdits)
  const form = useRef(null)
  const [dirty, setDirty] = useState(false)
  const revision = useRef(0)
  const submitting = useRef(false)
  const fieldsBeforeClick = useRef(null)
  const markChanged = () => {
    revision.current++
    setDirty(true)
  }
  // Adding or removing a row of fields (e.g. a knowledge base) fires no change event.
  const onClickCapture = event => {
    if (event.target.closest('.bt-choice-trigger, .bt-choice-menu')) return
    if (event.target.closest('button[type="button"]')) fieldsBeforeClick.current = event.currentTarget.elements.length
  }
  useLayoutEffect(() => {
    const node = form.current
    if (!node) return
    formChanges.set(node, markChanged)
    const before = fieldsBeforeClick.current
    fieldsBeforeClick.current = null
    if (before !== null && before !== node.elements.length) markChanged()
    return () => { formChanges.delete(node) }
  })
  const saving = () => busy || submitting.current
  const save = async event => {
    event?.preventDefault()
    if (saving() || !valid || !form.current?.checkValidity()) return false
    const submitted = revision.current
    submitting.current = true
    if (event) context?.setSaveFailed(false)
    try {
      if (!await submit(event) || revision.current !== submitted) return false
      setDirty(false)
      return true
    } catch (error) {
      if (!event) throw error
      if (form.current) context?.setSaveFailed(true)
      return false
    } finally {
      submitting.current = false
    }
  }
  useSettingsEdit({ dirty, saving, save })
  return { ref: form, onClickCapture, onChangeCapture: markChanged, onSubmit: save }
}
