import { jest } from '@jest/globals'
import P from 'pino'
import { INITIAL_PREKEY_COUNT } from '../../Defaults'
import { handleServerEncryptNotification } from '../../Utils/server-encrypt-notification'
import { type BinaryNode, S_WHATSAPP_NET } from '../../WABinary'

const logger = P({ level: 'silent' })

function makeEncryptNode(child?: BinaryNode, id = 'stanza-1'): BinaryNode {
	return {
		tag: 'notification',
		attrs: { from: S_WHATSAPP_NET, type: 'encrypt', id },
		content: child ? [child] : []
	}
}

describe('handleServerEncryptNotification', () => {
	it('refills pre-keys up to INITIAL_PREKEY_COUNT when server count is low', async () => {
		const uploadPreKeys = jest.fn<(count?: number) => Promise<void>>().mockResolvedValue(undefined)
		const query = jest.fn<(node: BinaryNode) => Promise<BinaryNode | undefined>>()
		const result = await handleServerEncryptNotification(
			makeEncryptNode({ tag: 'count', attrs: { value: '3' } }),
			{ query, uploadPreKeys, inFlightPreKeyLow: new Set(), logger }
		)

		expect(result).toEqual({
			action: 'prekey_count',
			count: 3,
			uploaded: true,
			refillCount: INITIAL_PREKEY_COUNT - 3
		})
		expect(uploadPreKeys).toHaveBeenCalledWith(INITIAL_PREKEY_COUNT - 3)
	})

	it('handles digest and pq_count notifications without throwing when <count> child is absent', async () => {
		const uploadPreKeys = jest.fn<(count?: number) => Promise<void>>().mockResolvedValue(undefined)
		const query = jest.fn<(node: BinaryNode) => Promise<BinaryNode | undefined>>().mockResolvedValue({
			tag: 'iq',
			attrs: {},
			content: [{ tag: 'digest', attrs: {} }]
		})
		const digestRes = await handleServerEncryptNotification(makeEncryptNode({ tag: 'digest', attrs: {} }), {
			query,
			uploadPreKeys,
			inFlightPreKeyLow: new Set(),
			logger
		})
		expect(digestRes).toEqual({ action: 'digest_ok' })
		expect(uploadPreKeys).not.toHaveBeenCalled()

		const pqRes = await handleServerEncryptNotification(
			makeEncryptNode({ tag: 'pq_count', attrs: { value: '10' } }),
			{ query, uploadPreKeys, inFlightPreKeyLow: new Set(), logger }
		)
		expect(pqRes).toEqual({ action: 'pq_count_ignored' })
	})
})
