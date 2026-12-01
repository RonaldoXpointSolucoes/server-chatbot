import { INITIAL_PREKEY_COUNT, MIN_PREKEY_COUNT } from '../Defaults'
import { type BinaryNode, getBinaryNodeChild, S_WHATSAPP_NET } from '../WABinary'
import type { ILogger } from './logger'
import { getPreKeyRefillCount } from './signal'

export type ServerEncryptNotificationResult =
	| { action: 'in_flight' }
	| { action: 'prekey_count'; count: number; uploaded: boolean; refillCount?: number }
	| { action: 'digest_ok' }
	| { action: 'digest_missing_uploaded' }
	| { action: 'digest_failed'; code?: number }
	| { action: 'pq_count_ignored' }
	| { action: 'unknown' }

export type ServerEncryptNotificationContext = {
	query: (node: BinaryNode) => Promise<BinaryNode | undefined>
	uploadPreKeys: (count?: number) => Promise<void>
	inFlightPreKeyLow: Set<string>
	logger: ILogger
}

/**
 * Handles `<notification type="encrypt" from="s.whatsapp.net">` safely across
 * `<count>`, `<pq_count>`, and `<digest>` variants without crashing when `<count>` is absent.
 */
export async function handleServerEncryptNotification(
	node: BinaryNode,
	ctx: ServerEncryptNotificationContext
): Promise<ServerEncryptNotificationResult> {
	const stanzaId = node.attrs.id
	if (stanzaId && ctx.inFlightPreKeyLow.has(stanzaId)) {
		return { action: 'in_flight' }
	}

	const countChild = getBinaryNodeChild(node, 'count')
	if (countChild?.attrs?.value !== undefined) {
		const count = +countChild.attrs.value
		const shouldUploadMorePreKeys = count < MIN_PREKEY_COUNT
		ctx.logger.debug({ count, shouldUploadMorePreKeys }, 'recv pre-key count')
		if (!shouldUploadMorePreKeys) {
			return { action: 'prekey_count', count, uploaded: false }
		}

		const refillCount = getPreKeyRefillCount(count)
		if (stanzaId) ctx.inFlightPreKeyLow.add(stanzaId)
		try {
			await ctx.uploadPreKeys(refillCount)
		} finally {
			if (stanzaId) ctx.inFlightPreKeyLow.delete(stanzaId)
		}

		return { action: 'prekey_count', count, uploaded: true, refillCount }
	}

	const digestChild = getBinaryNodeChild(node, 'digest')
	if (digestChild) {
		try {
			const res = await ctx.query({
				tag: 'iq',
				attrs: { to: S_WHATSAPP_NET, type: 'get', xmlns: 'encrypt' },
				content: [{ tag: 'digest', attrs: {} }]
			})
			if (getBinaryNodeChild(res, 'digest')) {
				ctx.logger.debug('server encrypt digest verification passed')
				return { action: 'digest_ok' }
			}

			if (stanzaId) ctx.inFlightPreKeyLow.add(stanzaId)
			try {
				await ctx.uploadPreKeys(INITIAL_PREKEY_COUNT)
			} finally {
				if (stanzaId) ctx.inFlightPreKeyLow.delete(stanzaId)
			}

			return { action: 'digest_missing_uploaded' }
		} catch (error) {
			const errObj = error as { output?: { statusCode?: number }; message?: string }
			ctx.logger.warn({ err: errObj?.message || error }, 'failed handling server encrypt digest notification')
			return { action: 'digest_failed', code: errObj?.output?.statusCode }
		}
	}

	if (getBinaryNodeChild(node, 'pq_count')) {
		ctx.logger.debug('ignoring pq_count encrypt notification')
		return { action: 'pq_count_ignored' }
	}

	ctx.logger.info({ node }, 'unknown server encrypt notification')
	return { action: 'unknown' }
}
