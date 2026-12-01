import { jest } from '@jest/globals'
import P from 'pino'
import { createOfflineBatchController } from '../../Utils/offline-batch-controller'
import type { BinaryNode } from '../../WABinary'

const logger = P({ level: 'silent' })

function makeOfflineFrame(id: string, offline: string | null = '1'): BinaryNode {
	const attrs: Record<string, string> = { id }
	if (offline !== null) attrs.offline = offline
	return { tag: 'message', attrs }
}

describe('createOfflineBatchController', () => {
	beforeEach(() => {
		jest.useFakeTimers()
	})

	afterEach(() => {
		jest.useRealTimers()
	})

	it('requests an initial batch on preview and paginates every 100 offline stanzas until completion', async () => {
		let closed = false
		const sendBatchRequest = jest.fn<() => Promise<void>>().mockResolvedValue(undefined)
		const controller = createOfflineBatchController({
			sendBatchRequest,
			isClosed: () => closed,
			logger
		})

		await controller.onOfflinePreview()
		expect(sendBatchRequest).toHaveBeenCalledTimes(1)

		// Live stanzas (no offline attr) do not increment offline batch counter
		controller.onFrame(makeOfflineFrame('live-1', null))
		controller.onFrame(new Uint8Array([1, 2, 3]))
		expect(sendBatchRequest).toHaveBeenCalledTimes(1)

		// 99 offline stanzas: stay within current batch
		for (let i = 0; i < 99; i++) {
			controller.onFrame(makeOfflineFrame(`off-${i}`))
		}
		expect(sendBatchRequest).toHaveBeenCalledTimes(1)

		// 100th offline stanza triggers the next batch immediately
		controller.onFrame(makeOfflineFrame('off-99'))
		expect(sendBatchRequest).toHaveBeenCalledTimes(2)

		// Another 100 offline stanzas triggers a 3rd batch
		for (let i = 0; i < 100; i++) {
			controller.onFrame(makeOfflineFrame(`off2-${i}`))
		}
		expect(sendBatchRequest).toHaveBeenCalledTimes(3)

		// Completion stops timer and ignores any later offline-tagged frames
		controller.onOfflineComplete()
		jest.advanceTimersByTime(30_000)
		for (let i = 0; i < 100; i++) {
			controller.onFrame(makeOfflineFrame(`off3-${i}`))
		}
		expect(sendBatchRequest).toHaveBeenCalledTimes(3)

		controller.dispose()
	})

	it('retries requesting offline_batch every 10s until CB:ib,,offline or dispose', async () => {
		let closed = false
		const sendBatchRequest = jest.fn<() => Promise<void>>().mockResolvedValue(undefined)
		const controller = createOfflineBatchController({
			sendBatchRequest,
			isClosed: () => closed,
			logger
		})

		await controller.onOfflinePreview()
		expect(sendBatchRequest).toHaveBeenCalledTimes(1)

		await jest.advanceTimersByTimeAsync(10_000)
		expect(sendBatchRequest).toHaveBeenCalledTimes(2)

		await jest.advanceTimersByTimeAsync(10_000)
		expect(sendBatchRequest).toHaveBeenCalledTimes(3)

		closed = true
		controller.dispose()
		await jest.advanceTimersByTimeAsync(30_000)
		expect(sendBatchRequest).toHaveBeenCalledTimes(3)
	})
})
