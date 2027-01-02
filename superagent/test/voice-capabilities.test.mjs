import assert from 'node:assert/strict'
import { test } from 'node:test'
import { voiceAccountState, voiceCapabilityStatus } from '../src/voice-capabilities.ts'

const version = () => '0.3.0-rc.1'
const model = { provider: 'account', model: 'chat' }
const context = services => ({ get: key => services[key] })
const selection = { providerId: 'cloud', language: 'auto', mode: 'explicit' }
const speech = () => ({ providers: [{ id: 'cloud', name: 'Cloud ASR', location: 'cloud',
  preparation: { phase: 'ready' }, languages: ['auto'] }], selection })

test('voice qualification reads public snapshots without synthesis, capture or transcription', () => {
  const service = { snapshot: speech, transcribe() { assert.fail('read-only qualification') } }
  const facts = voiceCapabilityStatus(context({ speechToText: service }), model, { authorized: true, paired: false }, version)
  assert.equal(facts.ready, false)
  assert.equal(facts.assessment.method, 'public-api-inspection')
  assert.equal(facts.assessment.calls, 0)
  assert.deepEqual(facts.mainModel, model)
  assert.equal(facts.recognition.provider.id, 'cloud')
  assert.equal(facts.recognition.ready, true)
  assert.equal(facts.recognition.provider.location, 'cloud')
  assert.ok(facts.blockers.some(item => item.code === 'DUPLEX_CONTRACT_MISSING'))
  assert.ok(facts.blockers.some(item => item.code === 'CALL_METERING_MISSING'))
  assert.equal(JSON.stringify(facts).includes('credentials'), false)
})

test('qualification follows current provider, model, authorization and missing manifests', () => {
  let snapshot = speech()
  const ctx = context({ speechToText: { snapshot: () => snapshot } })
  snapshot = { ...snapshot, providers: [{ ...snapshot.providers[0], preparation: { phase: 'unavailable', reason: 'sign-in-required' } }] }
  const facts = voiceCapabilityStatus(ctx, { ...model, model: 'other' }, { authorized: false, paired: true }, () => undefined)
  assert.equal(facts.ready, false)
  assert.equal(facts.mainModel.model, 'other')
  assert.equal(facts.paired, true)
  assert.equal(facts.recognition.ready, false)
  assert.equal(facts.recognition.reason, 'sign-in-required')
  for (const code of ['MAIN_COMMAND_REQUIRED', 'HOST_VERSION_UNKNOWN', 'RECOGNITION_NOT_READY']) {
    assert.ok(facts.blockers.some(item => item.code === code), code)
  }
  const unavailable = voiceCapabilityStatus(context({}), model, { authorized: true, paired: false }, version)
  assert.equal(unavailable.recognition.provider, null)
  assert.ok(unavailable.blockers.some(item => item.code === 'RECOGNITION_UNAVAILABLE'))
})

test('unknown service revisions remain unverified when provider snapshots are ready', () => {
  const facts = voiceCapabilityStatus(context({ speechToText: { snapshot: speech } }), model,
    { authorized: true, paired: false }, () => 'next')
  assert.ok(facts.blockers.some(item => item.code === 'HOST_VERSION_UNVERIFIED'))
  assert.equal(facts.ready, false)
})

test('account and speech provider readiness reveal only public facts and never imply call billing', async () => {
  const ctx = context({
    deepseekAccount: { getState: async () => ({ status: 'credential-stored', accountName: 'hidden' }) },
    textToSpeech: { snapshot: () => ({ selected: 'narrator', providers: [{ id: 'narrator', name: 'Narrator',
      location: 'cloud', availability: { phase: 'ready' }, diagnostics: 'hidden' }] }) },
  })
  assert.equal(await voiceAccountState(ctx), 'signed-in')
  assert.equal(await voiceAccountState(context({})), 'unknown')
  const status = voiceCapabilityStatus(ctx, undefined, { authorized: true, paired: false }, version)
  assert.equal(status.contract.streamedReplyAudio, true)
  assert.equal(status.contract.callUsage, false)
  assert.ok(status.blockers.some(item => item.code === 'MAIN_MODEL_REQUIRED'))
  assert.ok(!JSON.stringify(status).includes('hidden'))
})

test('the recognition and synthesis package versions are checked against the inspected DSH contract', () => {
  const packages = { '@deepseek-ai/dsh': '0.3.0-rc.1', '@deepseek-ai/dsh-experimental-speech-to-text': '0.3.0-rc.1',
    '@deepseek-ai/dsh-text-to-speech': 'next' }
  const facts = voiceCapabilityStatus(context({ speechToText: { snapshot: speech } }), model,
    { authorized: true, paired: false }, name => packages[name])
  assert.ok(facts.blockers.some(item => item.code === 'SYNTHESIS_VERSION_UNVERIFIED'))
  assert.ok(!facts.blockers.some(item => item.code === 'HOST_VERSION_UNVERIFIED'))
  assert.equal(facts.versions.recognition, '0.3.0-rc.1')
  assert.equal(facts.versions.synthesis, 'next')
})
