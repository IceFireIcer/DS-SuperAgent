import { createElement as h, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CheckIcon, CloseIcon } from './icons.js'
import { t } from './i18n.js'

export function GroupEditor({ group, onSave, onCancel, disabled }) {
  const input = useRef(null)
  const [name, setName] = useState(group?.name ?? '')
  useLayoutEffect(() => { input.current.select(); input.current.focus() }, [])
  const valid = name.trim() && Array.from(name).length <= 80
  const save = () => {
    if (!disabled && valid) onSave(group ? { action: 'rename', groupId: group.id, name } : { action: 'create', name })
  }
  return h('div', { className: 'bt-conversation-edit', onKeyDown: event => {
    event.stopPropagation()
    if (disabled || event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Escape') { event.preventDefault(); onCancel() }
    if (event.key === 'Enter' && event.target === input.current) { event.preventDefault(); save() }
  } }, h('input', { ref: input, value: name, readOnly: disabled, 'aria-label': t('Conversation group name'),
    placeholder: t('Conversation group name'), onChange: event => setName(event.target.value) }),
  h('button', { type: 'button', className: 'bt-conversation-tool', 'aria-label': t('Save'), title: t('Save'),
    disabled: disabled || !valid, onClick: save }, h(CheckIcon)),
  h('button', { type: 'button', className: 'bt-conversation-tool', 'aria-label': t('Cancel'), title: t('Cancel'),
    disabled, onClick: onCancel }, h(CloseIcon)),
  Array.from(name).length > 80 ? h('span', { role: 'alert' }, t('Use up to 80 characters.')) : null)
}

export function DeleteGroup({ group, container, cancel, confirm }) {
  const title = useId()
  const text = useId()
  const dialog = useRef(null)
  useLayoutEffect(() => {
    const node = dialog.current
    if (node.showModal) node.showModal()
    else node.open = true
    node.querySelector('button').focus()
    return () => node.close?.()
  }, [])
  return createPortal(h('dialog', { ref: dialog, className: 'bt-conversation-confirm', 'aria-labelledby': title,
    'aria-describedby': text, onCancel: event => { event.preventDefault(); cancel() }, onKeyDown: event => {
      event.stopPropagation()
      if (event.key === 'Escape') { event.preventDefault(); cancel() }
    } },
  h('strong', { id: title }, t('Delete “{name}”?', { name: group.name })),
  h('p', { id: text }, group.count === 1 ? t('1 conversation will move to Ungrouped. Its work stays attached.')
    : t('{count} conversations will move to Ungrouped. Their work stays attached.', { count: group.count })),
  h('div', null, h('button', { className: 'bt-soft', type: 'button', onClick: cancel }, t('Cancel')),
    h('button', { className: 'bt-soft bt-danger', type: 'button', onClick: confirm }, t('Delete conversation group')))), container)
}

export function useOrganizationActions(organization, items, onOrganize, root) {
  const [pending, setPending] = useState(false)
  const [review, setReview] = useState(null)
  const [edit, setEdit] = useState(null)
  const [deleting, setDeleting] = useState(null)
  const focus = useRef(null)
  const lock = useRef(false)
  const feedback = useRef(null)
  useLayoutEffect(() => {
    if (pending || deleting) return
    if (review) { feedback.current?.focus(); return }
    const target = focus.current
    if (!target) return
    focus.current = null
    const nav = root.current
    if (!nav) return
    const { activeElement } = nav.ownerDocument
    if (activeElement !== document.body && !nav.contains(activeElement) && activeElement !== target.node) return
    const find = key => [...nav.querySelectorAll('[data-nav-key]')].find(node => node.dataset.navKey === key)
    const node = target.node?.isConnected && !target.node.closest('[hidden]') ? target.node : find(target.key)
    const destination = node ?? find(target.groupId) ?? find('view')
    destination?.focus({ preventScroll: Boolean(node && node === target.node) })
  }, [pending, deleting, review, edit])
  const editGroup = (group, node, revision = organization.revision) => {
    focus.current = null
    setEdit({ group, node, revision })
  }
  const cancelEdit = () => {
    focus.current = { node: edit.node, key: edit.group?.id ?? 'create' }
    setEdit(null)
  }
  const cancelDelete = () => {
    focus.current = { node: deleting.node, key: deleting.group.id }
    setDeleting(null)
  }
  const run = async intent => {
    if (lock.current) return
    lock.current = true
    setPending(true)
    setReview(null)
    try {
      const result = await onOrganize(intent.endpoint, intent.command)
      if (!result) return
      if (result.status === 'conflict') { setReview({ ...intent, conflict: true }); return }
      setEdit(null)
      focus.current = result.groupId ? { key: result.groupId } : intent.restore
    } catch (error) {
      setReview({ ...intent, error: t(error.message || 'Could not update conversations.') })
    } finally { lock.current = false; setPending(false) }
  }
  const change = (endpoint, payload, restore, label, revision = organization.revision) => {
    if (review || pending) return
    const command = { ...payload, commandId: crypto.randomUUID(), expectedRevision: revision }
    void run({ endpoint, command, restore, label })
  }
  const groupChange = (...args) => change('conversation-group', ...args)
  const saveEdit = payload => groupChange(payload, { key: payload.groupId }, payload.name, edit.revision)
  const confirmDelete = () => {
    const { group, revision } = deleting
    setDeleting(null)
    groupChange({ action: 'delete', groupId: group.id, count: group.count }, { key: 'ungrouped' },
      t('Delete “{name}”?', { name: group.name }), revision)
  }
  const retry = () => {
    if (!review.conflict) { void run(review); return }
    const command = { ...review.command, commandId: crypto.randomUUID(), expectedRevision: organization.revision }
    if (command.action === 'delete') {
      const group = organization.groups.find(item => item.id === command.groupId)
      setReview(null)
      if (group) setDeleting({ ...review.restore, group, revision: organization.revision, container: root.current.closest('[role="dialog"][aria-modal="true"]') ?? document.body })
      return
    }
    if (review.endpoint === 'conversation-reading') {
      const current = items.find(item => item.mainId === command.mainId)?.placement
      if (!current) return
      command.expectedRevision = current.readingRevision
      command.through = current.through
    }
    void run({ ...review, command, conflict: false })
  }
  const dismiss = () => {
    focus.current = edit ? { node: root.current.querySelector('.bt-conversation-edit input') } : review.restore
    if (edit) setEdit({ ...edit, revision: organization.revision })
    setReview(null)
  }
  const feedbackView = review ? h('div', { className: 'bt-conversation-review', role: 'alert',
    onKeyDown: event => { if (event.key === 'Escape') { event.stopPropagation(); dismiss() } } },
  h('span', null, review.conflict ? t('Conversations changed. Review the latest list before applying “{action}”.', { action: review.label }) : review.error),
  h('div', null, h('button', { type: 'button', className: 'bt-soft', ref: feedback, onClick: retry }, review.conflict ? t('Review and apply') : t('Retry')),
    h('button', { type: 'button', className: 'bt-soft', onClick: dismiss }, t('Cancel')))) : null
  const dialog = deleting ? h(DeleteGroup, { group: deleting.group, container: deleting.container, cancel: cancelDelete, confirm: confirmDelete }) : null
  return { pending, blocked: Boolean(pending || review || deleting), edit, editGroup, saveEdit, cancelEdit, setDeleting,
    feedbackView, dialog, change, groupChange }
}
