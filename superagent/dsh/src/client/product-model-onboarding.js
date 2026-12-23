import { createElement as h, useEffect, useId, useRef, useState } from 'react'
import { MenuSelect } from './menu-select.js'
import { t } from './i18n.js'
import { modelReadiness } from './model-readiness.js'
import { SPRING_POP } from './motion.js'

export const DEEPSEEK_SIGN_IN_SLOT = 'settings.models.sign-in'

export function mainModelSetup(snapshot) {
  const state = modelReadiness(snapshot)
  if (state.roles.some(item => item.role === 'main' && item.ready)) return null
  const target = snapshot.providers.find(provider => provider.id === state.keyProvider)
  return { keyProvider: state.keyProvider, canChooseModel: state.modelCount > 0,
    ...(target?.endpoint ? { keyDestination: [target.name, target.api, target.endpoint].filter(Boolean).join(' · ') } : {}),
    ...(state.catalog === 'failed' && !state.expired ? { catalogFailed: true } : {}),
    ...(state.expired ? { expired: true } : {}),
    ...(!state.signedIn && snapshot.roles?.main?.model?.provider === 'deepseek-account' && state.modelCount ? { reconnect: true } : {}),
    ...(state.emptyAccount ? { emptyAccount: true } : {}),
    ...(state.signedIn ? { signedIn: true } : {}) }
}

export function SuperagentModelChoice(props) {
  return h(ModelChoice, { ...props, key: props.instanceId })
}

function ModelChoice({ setup, options = [], signIn, saveKey, chooseModel, refreshModels, focusMain, openModels, openCustomModels,
  openRoles, initialExpanded = false, readFailed }) {
  const [expanded, setExpanded] = useState(initialExpanded)
  const [editingKey, setEditingKey] = useState(false)
  const [visibleKey, setVisibleKey] = useState(false)
  const [progress, setProgress] = useState('idle')
  const [key, setKey] = useState('')
  const [error, setError] = useState(null)
  const keyTrigger = useRef(null)
  const keyInput = useRef(null)
  const retryButton = useRef(null)
  const restoreKeyTrigger = useRef(false)
  const editedProvider = useRef(null)
  const pending = useRef(false)
  const savedModel = useRef(false)
  const chooseTrigger = useRef(null)
  const live = useRef(true)
  const methodsId = useId()
  const busy = progress === 'saving' || progress === 'refreshing' || progress === 'checking'
  useEffect(() => {
    live.current = true
    return () => { live.current = false }
  }, [])
  useEffect(() => {
    if (!editingKey && restoreKeyTrigger.current) {
      restoreKeyTrigger.current = false
      keyTrigger.current?.focus()
    }
  }, [editingKey])
  useEffect(() => {
    if (!editingKey || setup.keyProvider === editedProvider.current) return
    setKey('')
    setVisibleKey(false)
    setError(null)
    editedProvider.current = null
    pending.current = false
    setProgress('idle')
    setEditingKey(false)
  }, [editingKey, setup.keyProvider])
  const cancelKey = () => {
    editedProvider.current = null
    setKey('')
    setVisibleKey(false)
    setError(null)
    restoreKeyTrigger.current = true
    setEditingKey(false)
  }
  const refresh = async (afterSave = true) => {
    setProgress(afterSave ? 'refreshing' : 'checking')
    let refreshed = false
    try { refreshed = await refreshModels() }
    catch { /* A failed read can be retried without writing a key. */ }
    finally { pending.current = false }
    if (!live.current) return
    if (!refreshed && afterSave) {
      setProgress('retry')
      return
    }
    setProgress(afterSave && !savedModel.current ? 'saved' : 'idle')
    savedModel.current = false
  }
  const select = async ref => {
    if (pending.current) return
    pending.current = true
    focusMain()
    setProgress('saving')
    setError(null)
    try {
      await chooseModel(ref)
      if (!live.current) return
      savedModel.current = true
      await refresh()
    } catch (failure) {
      if (!live.current) return
      const conflict = failure.code === 'CONFIG_REVISION_CONFLICT'
      setError(conflict ? 'The configuration changed elsewhere. Your edits are still here.' : failure.message)
      if (conflict) await refresh(false)
      else {
        pending.current = false
        setProgress('idle')
      }
    }
  }
  useEffect(() => {
    if (progress === 'retry') retryButton.current?.focus()
    else if ((error && !editingKey || expanded && setup.canChooseModel) && !busy) chooseTrigger.current?.focus()
  }, [progress, setup.canChooseModel, error, editingKey, expanded, busy])
  const retry = () => {
    if (pending.current) return
    pending.current = true
    if (retryButton.current?.matches(':focus')) focusMain()
    void refresh(progress === 'retry' || progress === 'saved')
  }
  const submit = async event => {
    event.preventDefault()
    if (pending.current || !key.trim() || !setup.keyProvider || setup.keyProvider !== editedProvider.current) return
    const form = event.currentTarget
    pending.current = true
    keyInput.current?.focus()
    setKey('')
    setVisibleKey(false)
    setProgress('saving')
    setError(null)
    try {
      await saveKey(setup.keyProvider, key)
    } catch {
      if (!live.current || editedProvider.current !== setup.keyProvider) return
      pending.current = false
      setProgress('idle')
      setError('Could not save the API key. Enter it again to retry.')
      return
    }
    if (!live.current || editedProvider.current !== setup.keyProvider) return
    if (form.contains(form.ownerDocument.activeElement)) focusMain()
    setEditingKey(false)
    setExpanded(false)
    await refresh()
  }
  const choice = (label, action, ref) => h('button', { className: 'bt-model-chip', type: 'button', disabled: busy, onClick: action, ref }, t(label))
  const toggleMethods = () => h('button', { className: 'bt-model-chip bt-model-primary', type: 'button',
    'aria-expanded': expanded, 'aria-controls': methodsId, onClick: () => setExpanded(!expanded) },
  t('Set up a model'))
  const showActions = !editingKey && progress !== 'retry' && !busy
  const failed = readFailed || setup.catalogFailed
  return h('div', { className: 'bt-superagent-model-dock' },
    showActions && (failed || setup.emptyAccount || setup.expired) ? h('div', { className: 'bt-model-chips' },
      h('p', { role: failed ? 'alert' : 'status', className: failed ? 'bt-main-error' : 'bt-main-status' },
        t(failed ? 'Could not check which models are available.' : setup.expired ? 'DeepSeek sign-in expired.' : 'No account models are available.')),
      (!setup.expired || readFailed) && choice('Retry', retry, retryButton)) : null,
    showActions && setup.canChooseModel && (setup.expired || setup.reconnect) && signIn && choice('Sign in to DeepSeek', signIn),
    showActions && error && h('div', { className: 'bt-model-chips' },
      h('p', { role: 'alert', className: 'bt-main-error' }, t(error)), choice('Open role settings', openRoles)),
    !readFailed && setup.canChooseModel && progress !== 'retry' ? h(MenuSelect, { ref: chooseTrigger, label: t('Choose a model'),
      className: 'bt-model-chip bt-model-primary', value: '', options, minWidth: 320, align: 'start', preferAbove: true,
      disabled: busy, onChange: select }) : showActions && !readFailed && toggleMethods(),
    h('div', { id: methodsId, className: 'bt-model-chips', role: 'group', 'aria-label': t('Model setup methods'),
      hidden: !showActions || !expanded || setup.canChooseModel || readFailed },
      signIn && !setup.signedIn ? choice('Sign in to DeepSeek', signIn) : null,
      setup.keyProvider && progress !== 'saved' ? choice('Enter a DeepSeek API key', () => {
        editedProvider.current = setup.keyProvider
        setProgress('idle')
        setEditingKey(true)
      }, keyTrigger) : null,
      choice(openCustomModels ? 'Open settings to set up a custom model' : 'Open Models settings', openCustomModels ?? openModels)),
    editingKey && setup.keyProvider ? h('form', { className: 'bt-q bt-main-model-key', onSubmit: event => { void submit(event) },
      onKeyDown: event => {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        event.preventDefault()
        event.stopPropagation()
        if (!busy) cancelKey()
      } },
      setup.keyDestination && h('div', { className: 'bt-set-hint' }, setup.keyDestination),
      h('label', { className: 'bt-q-field' }, t('{provider} API key', { provider: 'DeepSeek' }),
        h('input', { ref: keyInput, type: visibleKey ? 'text' : 'password', autoComplete: 'new-password', autoFocus: true, value: key, readOnly: busy,
          maxLength: 16384, onChange: event => setKey(event.target.value) })),
      error ? h('p', { role: 'alert', className: 'bt-main-error' }, t(error)) : null,
      h('div', { className: 'bt-q-foot' },
        h('button', { type: 'button', className: 'bt-q-btn', disabled: busy, onClick: () => setVisibleKey(!visibleKey) },
          t(visibleKey ? 'Hide API key' : 'Show API key')),
        h('button', { type: 'button', className: 'bt-q-btn', disabled: busy, onClick: cancelKey }, t('Cancel')),
        h('button', { type: 'submit', className: 'bt-q-submit', disabled: busy || !key.trim() }, t(busy ? 'Saving…' : 'Save key')))) : null,
    progress === 'refreshing' || progress === 'checking' ? h('p', { role: 'status', className: 'bt-main-status' },
      t(progress === 'refreshing' && !savedModel.current ? 'Provider key saved. Checking model setup…' : 'Loading model catalog…')) : null,
    progress === 'retry' ? h('div', { className: 'bt-model-chips' },
      h('p', { role: 'status', className: 'bt-main-status' }, t(savedModel.current
        ? 'Configuration saved. Could not refresh model settings.' : 'Provider key saved. Could not refresh model settings.')),
      choice('Retry', retry, retryButton)) : null)
}

export const MODEL_ONBOARDING_CSS = `
.bt-superagent-model-dock{flex:none;margin:0 auto;display:flex;flex-direction:column;align-items:flex-start;gap:8px;padding-block:8px;max-height:35vh;overflow:auto;animation:bt-model-appear ${SPRING_POP.duration}ms ${SPRING_POP.easing} backwards}
.bt-superagent-model-dock .bt-model-chips{display:flex;align-items:center;flex-wrap:wrap;gap:6px;max-width:100%}
.bt-superagent-model-dock .bt-model-chips[hidden]{display:none}
.bt-superagent-model-dock .bt-model-chip{min-height:30px;padding:5px 12px;border:.5px solid var(--bt-line-2);border-radius:var(--bt-radius-pill);background:var(--bt-main);color:var(--bt-ink);font:inherit;font-size:var(--bt-font-body);text-align:start;cursor:pointer}
.bt-superagent-model-dock .bt-model-chip:hover:not(:disabled,.bt-model-primary){background:var(--bt-hover)}
.bt-superagent-model-dock .bt-model-primary,.bt-superagent-model-dock .bt-model-primary:hover{background:var(--bt-accent);color:var(--bt-accent-ink);border-color:transparent}
.bt-superagent-model-dock :is(button,input):focus-visible{outline:2px solid var(--bt-accent);outline-offset:1px}
.bt-superagent-model-dock .bt-main-model-key{margin:0;width:100%;max-width:100%;box-sizing:border-box}
.bt-main-model-key input{display:block;margin-top:6px;width:100%;min-height:36px;padding-inline:8px;box-sizing:border-box;border:1px solid var(--bt-line);border-radius:var(--bt-radius-input);background:var(--bt-main);color:var(--bt-ink);font:inherit}
@keyframes bt-model-appear{from{opacity:0;translate:0 4px}}
body[data-bt-motion=quiet] :is(.bt-superagent-model-dock,.bt-main-model-key){animation:none}
@media(prefers-reduced-motion:reduce){:is(.bt-superagent-model-dock,.bt-main-model-key){animation:none}}
`
