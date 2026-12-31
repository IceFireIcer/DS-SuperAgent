import assert from 'node:assert/strict'

// Independent transaction queues model the product store and the native Session provider.
export function memoryStorage() {
  let data = new Map()
  let tail = Promise.resolve()
  return {
    transaction(instanceId, operation) {
      const result = tail.then(async () => {
        const draft = structuredClone(data)
        const rows = kind => {
          const name = JSON.stringify([instanceId, kind])
          if (!draft.has(name)) draft.set(name, new Map())
          return draft.get(name)
        }
        const value = await operation({
          instanceId,
          async get(kind, id) { return structuredClone(rows(kind).get(id)) },
          async insert(kind, id, record) {
            assert.equal(rows(kind).has(id), false, id)
            rows(kind).set(id, structuredClone(record))
          },
          async replace(kind, id, record) {
            if (!rows(kind).has(id)) return false
            rows(kind).set(id, structuredClone(record))
            return true
          },
          async remove(kind, id) { return rows(kind).delete(id) },
          async list(kind, limit) { return (await this.scan(kind, { limit })).items.map(entry => entry.value) },
          async scan(kind, { after, limit }) {
            const keys = [...rows(kind).keys()].sort().filter(id => after === undefined || id > after)
            const items = keys.slice(0, limit).map(id => ({ id, value: structuredClone(rows(kind).get(id)) }))
            return { items, cursor: keys.length > limit ? items.at(-1).id : undefined }
          },
        })
        data = draft
        return value
      })
      tail = result.catch(() => {})
      return result
    },
    async close() {},
  }
}
