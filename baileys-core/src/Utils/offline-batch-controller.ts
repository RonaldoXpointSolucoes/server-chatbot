import type { BinaryNode } from '../WABinary'
import type { ILogger } from './logger'

export type OfflineBatchControllerOptions = {
	sendBatchRequest: () => Promise<void>
	isClosed: () => boolean
	logger: ILogger
	batchSize?: number
	retryIntervalMs?: number
}

/**
 * Coordinates paginated `<ib><offline_batch count="100"/></ib>` requests until
 * WhatsApp delivers the terminal `CB:ib,,offline` node.
 *
 * Without pagination, offline queues > 100 items stall indefinitely: WhatsApp
 * stops after the first 100 items, withholds `CB:ib,,offline`, and blocks live
 * real-time incoming messages until the next reconnect (#2926).
 */
export function createOfflineBatchController({
	sendBatchRequest,
	isClosed,
	logger,
	batchSize = 100,
	retryIntervalMs = 10_000
}: OfflineBatchControllerOptions) {
	let offlineStanzas = 0
	let offlineDone = false
	let requestInFlight = false
	let offlineTimer: NodeJS.Timeout | undefined

	const clearTimer = () => {
		if (offlineTimer) {
			clearInterval(offlineTimer)
			offlineTimer = undefined
		}
	}

	const requestBatch = async (reason: string, { skipIfInFlight = false } = {}) => {
		if (isClosed() || offlineDone) {
			return
		}

		if (skipIfInFlight && requestInFlight) {
			return
		}

		offlineStanzas = 0
		requestInFlight = true
		logger.debug({ reason }, 'requesting offline batch')
		try {
			await sendBatchRequest()
		} catch (error: any) {
			logger.warn({ err: error?.message || error, reason }, 'failed to request offline batch')
		} finally {
			requestInFlight = false
		}
	}

	const onOfflinePreview = async () => {
		offlineDone = false
		await requestBatch('offline preview')
		if (isClosed() || offlineDone) {
			return
		}

		clearTimer()
		offlineTimer = setInterval(() => {
			if (isClosed() || offlineDone) {
				clearTimer()
				return
			}

			void requestBatch('offline catch-up not finished yet', { skipIfInFlight: true })
		}, retryIntervalMs)
		offlineTimer.unref?.()
	}

	const onFrame = (frame: BinaryNode | Uint8Array) => {
		if (offlineDone || isClosed() || frame instanceof Uint8Array || frame.attrs?.offline === undefined) {
			return
		}

		offlineStanzas += 1
		if (offlineStanzas >= batchSize) {
			void requestBatch(`${batchSize} offline stanzas received`)
		}
	}

	const onOfflineComplete = () => {
		offlineDone = true
		clearTimer()
	}

	const dispose = () => {
		offlineDone = true
		clearTimer()
	}

	return {
		onOfflinePreview,
		onFrame,
		onOfflineComplete,
		dispose
	}
}
