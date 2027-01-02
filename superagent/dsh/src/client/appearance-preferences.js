import { createSource } from './sources.js'

export const DISPLAY_PREFERENCES = {
  colorMode: { label: 'Color mode', source: 'Host theme', choices: { light: 'Light mode', dark: 'Dark mode', system: 'Follow system' } },
  motion: { label: 'Animation', source: 'This browser', choices: { quiet: 'Quiet', normal: 'Normal', lively: 'Lively' } },
  fontSize: { label: 'Content font size', source: 'Host theme', min: 12, max: 18 },
}

const ISSUE_LABELS = {
  unknown: 'Unrecognized preference', invalid: 'Invalid preference value', ambiguous: 'Instruction is ambiguous',
  sensitive: 'Instruction includes a sensitive setting', unavailable: 'Preference or model is unavailable',
}

function validDisplayPreference(key, value) {
  if (typeof key !== 'string' || !Object.hasOwn(DISPLAY_PREFERENCES, key)) return false
  const field = DISPLAY_PREFERENCES[key]
  return field.choices ? typeof value === 'string' && Object.hasOwn(field.choices, value)
    : Number.isInteger(value) && value >= field.min && value <= field.max
}

const sameMainModel = (left, right) => Boolean(left && right && left.provider === right.provider && left.model === right.model)

export function createAppearanceEditor(ctx, local, { call, instanceId, mainModel } = {}) {
  const read = () => {
    const current = { motion: local.read().motion }
    try {
      const service = ctx.get('theme')
      const host = service?.getTheme?.()
      if (typeof service?.setTheme === 'function' && validDisplayPreference('colorMode', host?.preference)) current.colorMode = host.preference
      if (typeof service?.setFontSize === 'function' && validDisplayPreference('fontSize', host?.fontSizes?.text)) current.fontSize = host.fontSizes.text
    } catch { /* Local animation preferences also work while the host theme service is unavailable. */ }
    return current
  }
  const state = createSource({ current: read(), pending: {}, failures: {}, review: null, busy: false, undo: [], undoIssues: [] })
  const flights = new Map()
  let sequence = 0
  let lastSuccess = 0
  let disposed = false
  let proposalFlight
  const publish = patch => { if (!disposed) state.set({ ...state.getSnapshot(), ...patch }) }
  const refresh = () => publish({ current: read() })

  async function write(key, value, expected) {
    const before = read()[key]
    const result = { key, before, value }
    if (disposed || before === undefined || !validDisplayPreference(key, value)) return { ...result, status: 'unavailable' }
    if (expected !== undefined && before !== expected) return { ...result, status: 'conflict' }
    if (before === value) return { ...result, status: 'saved' }
    try {
      if (key === 'motion') local.write({ motion: value })
      else if (key === 'colorMode') await ctx.get('theme').setTheme(value)
      else await ctx.get('theme').setFontSize('text', value)
    } catch { /* A failed acknowledgement may follow a committed update. Always read back. */ }
    return { ...result, status: read()[key] === value ? 'saved' : 'failed' }
  }

  async function save(key, value, expected) {
    if (disposed || state.getSnapshot().busy || !validDisplayPreference(key, value)) return
    const order = ++sequence
    const earlier = flights.get(key)
    publish({ pending: { ...state.getSnapshot().pending, [key]: value }, failures: { ...state.getSnapshot().failures, [key]: undefined }, undoIssues: [] })
    // Theme services can acknowledge asynchronously. Per-field writes preserve the user's last choice.
    const operation = earlier ? earlier.then(() => write(key, value, expected)) : write(key, value, expected)
    flights.set(key, operation)
    const result = await operation
    if (result.status === 'saved' && result.before !== value && order > lastSuccess) {
      lastSuccess = order
      publish({ undo: [{ key, before: result.before, value }], undoIssues: [] })
    }
    if (flights.get(key) !== operation) return
    flights.delete(key)
    const pending = { ...state.getSnapshot().pending }
    delete pending[key]
    publish({ current: read(), pending, failures: { ...state.getSnapshot().failures,
      [key]: result.status === 'saved' ? undefined : result } })
  }

  function stage(key, value) {
    const { review, busy } = state.getSnapshot()
    if (!review || busy || !validDisplayPreference(key, value)) return
    const current = read()
    if (current[key] === undefined) return
    const next = { ...review }
    const item = review[key]
    const before = item?.status === 'draft' ? item.before : current[key]
    if (before === value) delete next[key]
    else next[key] = { key, before, value, selected: true, status: 'draft' }
    publish({ current, review: next })
  }

  async function apply() {
    const { review, busy } = state.getSnapshot()
    if (disposed || !review || busy || flights.size) return
    const rows = Object.values(review).filter(row => row.selected)
    const requestedStatus = rows.some(row => row.status === 'failed') ? 'failed' : 'draft'
    const selected = rows.filter(row => row.status === requestedStatus)
    if (!selected.length) return
    publish({ busy: true })
    const next = { ...review }
    const accepted = Object.values(review).filter(row => row.status === 'saved')
      .map(({ key, before, value }) => ({ key, before, value }))
    for (const row of selected) {
      if (disposed) return
      const result = await write(row.key, row.value, row.before)
      next[row.key] = { ...row, status: result.status }
      if (result.status === 'saved') accepted.push({ key: row.key, before: result.before, value: row.value })
    }
    publish({ busy: false, current: read(), review: next, proposal: null,
      ...(accepted.length ? { undo: accepted, undoIssues: [] } : {}) })
  }

  async function undo() {
    const { undo: rows, busy } = state.getSnapshot()
    if (disposed || busy || !rows.length || flights.size) return
    publish({ busy: true })
    const retry = []
    const issues = []
    for (const row of rows) {
      if (disposed) return
      const result = await write(row.key, row.before, row.value)
      if (result.status === 'saved') continue
      if (result.status !== 'conflict') retry.push(row)
      issues.push({ key: row.key, status: result.status })
    }
    publish({ busy: false, current: read(), review: null, proposal: null, undo: retry, undoIssues: issues })
  }

  function beginProposal() {
    const model = mainModel()
    if (!disposed && !state.getSnapshot().busy) publish({ proposal: { instruction: '', model, consented: false, status: 'draft', issues: [] } })
  }

  function updateInstruction(instruction) {
    const proposal = state.getSnapshot().proposal
    if (proposal && !state.getSnapshot().busy && instruction.length <= 500) {
      publish({ proposal: { ...proposal, instruction, status: 'draft', issues: [], empty: false } })
    }
  }

  function consentProposal(consented) {
    const proposal = state.getSnapshot().proposal
    if (proposal && !state.getSnapshot().busy) {
      publish({ proposal: { ...proposal, consented, status: 'draft' } })
    }
  }

  function confirmProposal() {
    const proposal = state.getSnapshot().proposal
    if (disposed || flights.size || !proposal?.consented || !proposal.instruction.trim() || proposal.instruction.length > 500 || !proposal.model) return
    const currentModel = mainModel()
    if (!sameMainModel(proposal.model, currentModel)) {
      publish({ proposal: { ...proposal, model: currentModel, consented: false, status: 'draft', issues: [ISSUE_LABELS.unavailable] } })
      return
    }
    publish({ proposal: { ...proposal, current: read(), status: 'confirm', issues: [], empty: false } })
  }

  async function generate() {
    const stateNow = state.getSnapshot()
    const currentProposal = stateNow.proposal
    if (disposed || stateNow.busy || !call || !currentProposal || currentProposal.status !== 'confirm' || !currentProposal.consented) return
    const { instruction, model } = currentProposal
    if (!sameMainModel(model, mainModel()) || instruction.length > 500) {
      publish({ proposal: { ...currentProposal, model: mainModel(), consented: false, status: 'draft', issues: [ISSUE_LABELS.unavailable] } })
      return
    }
    const controller = new AbortController()
    const requestId = crypto.randomUUID()
    const requestedValues = currentProposal.current
    const proposal = { controller, requestId }
    proposalFlight = proposal
    publish({ busy: true, proposal: { ...currentProposal, requestId, status: 'running' } })
    let value
    try {
      value = await call('appearance-propose', { instanceId, requestId, instruction, current: requestedValues,
        provider: model.provider, model: model.model }, controller.signal)
    } catch {
      if (!disposed && !controller.signal.aborted && proposalFlight === proposal) {
        proposalFlight = undefined
        publish({ busy: false, proposal: { ...currentProposal, requestId, status: 'failed' } })
      }
      return
    }
    if (disposed || controller.signal.aborted || proposalFlight !== proposal) return
    proposalFlight = undefined
    const currentModel = mainModel()
    if (!sameMainModel(model, currentModel)) {
      publish({ busy: false, proposal: { ...currentProposal, model: currentModel, consented: false,
        status: 'draft', issues: [ISSUE_LABELS.unavailable] } })
      return
    }
    const suggestions = { ...stateNow.review }
    const issues = []
    for (const issue of Array.isArray(value?.issues) ? value.issues : []) {
      if (Object.hasOwn(ISSUE_LABELS, issue)) issues.push(ISSUE_LABELS[issue])
    }
    for (const item of Array.isArray(value?.suggestions) ? value.suggestions : []) {
      if (!item || !Object.hasOwn(DISPLAY_PREFERENCES, item.key)) {
        if (!issues.includes(ISSUE_LABELS.unknown)) issues.push(ISSUE_LABELS.unknown)
        continue
      }
      if (!validDisplayPreference(item.key, item.value) || !Object.hasOwn(requestedValues, item.key)) {
        if (!issues.includes(ISSUE_LABELS.invalid)) issues.push(ISSUE_LABELS.invalid)
        continue
      }
      const before = requestedValues[item.key]
      if (before !== item.value) suggestions[item.key] = { key: item.key, before, value: item.value, selected: true, status: 'draft' }
    }
    const status = Object.keys(suggestions).length ? 'review' : 'draft'
    publish({ busy: false, proposal: { ...currentProposal, requestId, status, empty: status === 'draft', issues: [...new Set(issues)] },
      review: status === 'review' ? suggestions : stateNow.review })
  }

  function stopProposal() {
    const proposal = state.getSnapshot().proposal
    const current = proposalFlight
    if (!current || disposed) return
    proposalFlight = undefined
    current.controller.abort()
    void call('appearance-proposal-cancel', { instanceId, requestId: current.requestId }).catch(() => {})
    publish({ busy: false, proposal: { ...proposal, status: 'draft', issues: [] }, current: read() })
  }

  function refreshModel() {
    const { proposal } = state.getSnapshot()
    if (!proposal || proposal.status === 'review') return
    const model = mainModel()
    if (sameMainModel(proposal.model, model)) return
    stopProposal()
    publish({ proposal: { ...proposal, model, consented: false, status: 'draft', issues: [ISSUE_LABELS.unavailable] } })
  }

  return {
    getSnapshot: state.getSnapshot, subscribe: state.subscribe, save, stage, apply, undo,
    beginProposal, updateInstruction, consentProposal, confirmProposal, generate, stopProposal, refreshModel,
    dismissProposal() { if (!state.getSnapshot().busy) publish({ proposal: null }) },
    startReview() { if (!state.getSnapshot().busy) publish({ review: {}, proposal: null, current: read() }) },
    dismissReview() { if (!state.getSnapshot().busy) publish({ review: null, proposal: null }) },
    toggle(key) {
      const { review, busy } = state.getSnapshot()
      const row = review?.[key]
      if (!busy && row && row.status !== 'saved') publish({ review: { ...review, [key]: { ...row, selected: !row.selected } } })
    },
    connect() {
      disposed = false
      const stopLocal = local.subscribe(refresh)
      const stopTheme = ctx.on('theme/change', refresh)
      return () => {
        stopProposal()
        disposed = true
        stopLocal?.()
        stopTheme?.()
      }
    },
  }
}
